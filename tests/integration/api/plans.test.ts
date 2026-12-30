import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestApp, type TestApp } from '../../helpers/test-app.js';
import { systemRootId } from '../../../src/shared/root-kinds.js';
import { M10_PROMPT_BLOCKS } from '../../../src/server/services/system-prompt/blocks/m10-plan.js';
import type { PromptContext } from '../../../src/server/services/system-prompt/types.js';

/** Writes a plan `.md` file + captures its file_version + indexes it — mirrors artifacts.test.ts's writeArtifact. */
async function seedPlan(
  t: TestApp,
  slug: string,
  title: string,
  body: string,
  extraFrontmatter: Record<string, unknown> = {},
): Promise<string> {
  const relPath = `${slug}.md`;
  await t.plansPages.write(relPath, {
    frontmatter: {
      type: 'plan',
      title,
      created_at: new Date().toISOString(),
      created_by: 'user',
      ...extraFrontmatter,
    },
    body,
  });
  await t.frontmatterIndexer.indexPage(systemRootId('plans'), relPath);
  await t.pageVersions.recordVersion(relPath, 'create', 'filesystem', undefined, t.plansSerializer, systemRootId('plans'));
  return relPath;
}

function seedThread(t: TestApp, id: string, opts: { planPath?: string; parentThreadId?: string } = {}): void {
  t.db
    .prepare(
      `INSERT INTO chat_thread (id, title, context_type, plan_path, parent_thread_id, created_at, updated_at)
       VALUES (?, ?, 'chat', ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(id, id, opts.planPath ?? null, opts.parentThreadId ?? null);
}

// 0.1.127: plan listing moved to the generic M36 family (GET /api/plans is
// gone, see brief 0-1-126-to-0-1-127) — no `total` on the generic list; since
// 2.1.27 it windows with limit/offset only when asked (as brief's). threadCount/
// lastThreadId (ac-planservice-listplans-search-limit) are PlanService-level
// concerns not surfaced on the generic wire shape — covered directly against
// the service in tests/integration/db/plans.test.ts instead.
describe('GET /api/artifacts/plan', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('[ac:ac-get-api-plans-zwraca-planslistrespon] lists plans and supports title search', async () => {
    await seedPlan(t, 'alpha-rollout-plan', 'Alpha rollout plan', 'first');
    await seedPlan(t, 'beta-migration-plan', 'Beta migration plan', 'second');
    await seedPlan(t, 'untitled', 'untitled', 'untitled body');

    const all = await request(t.app).get('/api/artifacts/plan');
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(3);

    const searched = await request(t.app).get('/api/artifacts/plan').query({ search: 'beta' });
    expect(searched.body.data).toHaveLength(1);
    expect(searched.body.data[0].frontmatter.title).toBe('Beta migration plan');
  });

  // 0.2.14 — three states on the wire: omit / true / false. `all` is the
  // ABSENCE of the parameter, never a literal value of it.
  it('filters by ?applied=, counting a plan with no `applied` key as false', async () => {
    await seedPlan(t, 'done-plan', 'Done plan', 'body', { applied: true });
    await seedPlan(t, 'todo-plan', 'Todo plan', 'body', { applied: false });
    await seedPlan(t, 'legacy-plan', 'Legacy plan', 'body'); // pre-0.2.14: no key at all

    const all = await request(t.app).get('/api/artifacts/plan');
    expect(all.body.data).toHaveLength(3);

    const applied = await request(t.app).get('/api/artifacts/plan').query({ applied: 'true' });
    expect(applied.body.data.map((d: { path: string }) => d.path)).toEqual(['done-plan.md']);

    const pending = await request(t.app).get('/api/artifacts/plan').query({ applied: 'false' });
    expect(pending.body.data.map((d: { path: string }) => d.path).sort()).toEqual([
      'legacy-plan.md',
      'todo-plan.md',
    ]);

    const bogus = await request(t.app).get('/api/artifacts/plan').query({ applied: 'all' });
    expect(bogus.status).toBe(400);
    expect(bogus.body.error.code).toBe('VALIDATION');
  });

  // 2.1.27 — this route is `list_plans`' rest rendering (rest: direct) and the
  // `/plans` page's list (M10 `m10api00`); the order is the operation's.
  it('[entity:list-plans] rest rendering: GET /api/artifacts/plan filters by `applied`, orders by the immutable frontmatter `created_at` ascending with ties by path, and windows with limit / offset after the filter — rows carry no plan content', async () => {
    // Written newest-created first, so the file / version order is the reverse of the expected one.
    await seedPlan(t, 'zeta', 'Zeta', 'SECRET-BODY', { created_at: '2026-10-03T00:00:00.000Z', applied: false });
    await seedPlan(t, 'beta', 'Beta', 'body', { created_at: '2026-10-02T00:00:00.000Z', applied: true });
    await seedPlan(t, 'alpha', 'Alpha', 'body', { created_at: '2026-10-02T00:00:00.000Z' }); // no `applied` key → false
    await seedPlan(t, 'omega', 'Omega', 'body', { created_at: '2026-10-01T00:00:00.000Z', applied: false });

    const paths = (res: { body: { data: Array<{ path: string }> } }) => res.body.data.map((d) => d.path);

    const all = await request(t.app).get('/api/artifacts/plan');
    expect(all.status).toBe(200);
    // created_at ascending; alpha / beta share a created_at → by path.
    expect(paths(all)).toEqual(['omega.md', 'alpha.md', 'beta.md', 'zeta.md']);
    expect(JSON.stringify(all.body)).not.toContain('SECRET-BODY');

    const pending = await request(t.app).get('/api/artifacts/plan').query({ applied: 'false' });
    expect(paths(pending)).toEqual(['omega.md', 'alpha.md', 'zeta.md']);
    const applied = await request(t.app).get('/api/artifacts/plan').query({ applied: 'true' });
    expect(paths(applied)).toEqual(['beta.md']);

    // The window is taken over the filtered, ordered list.
    const page = await request(t.app).get('/api/artifacts/plan').query({ applied: 'false', limit: '2', offset: '1' });
    expect(paths(page)).toEqual(['alpha.md', 'zeta.md']);
    const first = await request(t.app).get('/api/artifacts/plan').query({ limit: '1' });
    expect(paths(first)).toEqual(['omega.md']);

    // A repeat answers the same order (idempotent read, stable sort).
    expect(paths(await request(t.app).get('/api/artifacts/plan'))).toEqual(paths(all));

    const badWindow = await request(t.app).get('/api/artifacts/plan').query({ limit: '-1' });
    expect(badWindow.status).toBe(400);
    expect(badWindow.body.error.code).toBe('VALIDATION');
  });

  it('[entity:list-plans] the order is created_at, not the last change: editing a plan does not move it', async () => {
    await seedPlan(t, 'early', 'Early', 'v1', { created_at: '2026-09-01T00:00:00.000Z' });
    const late = await seedPlan(t, 'late', 'Late', 'v1', { created_at: '2026-09-02T00:00:00.000Z' });
    // A newer version of the later-created plan — the most recently changed one,
    // which a most-recently-changed order would list first.
    await t.plansPages.write(late, {
      frontmatter: { type: 'plan', title: 'Late', created_at: '2026-09-02T00:00:00.000Z', created_by: 'user' },
      body: 'v2',
    });
    await t.frontmatterIndexer.indexPage(systemRootId('plans'), late);
    await t.pageVersions.recordVersion(late, 'update', 'filesystem', undefined, t.plansSerializer, systemRootId('plans'));

    const res = await request(t.app).get('/api/artifacts/plan');
    expect(res.body.data.map((d: { path: string }) => d.path)).toEqual(['early.md', 'late.md']);
  });
});

// 0.2.14 — the plan's frontmatter endpoint, and the two rules that are local
// to kind `plan`: `applied` joins `title` as mutable, and a frontmatter-only
// write captures no `file_version` row.
describe('PATCH /api/artifacts/plan/:path/frontmatter', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('toggles `applied` both ways without moving the plan version', async () => {
    const relPath = await seedPlan(t, 'toggle-plan', 'Toggle plan', 'body');
    const before = await request(t.app).get(`/api/artifacts/plan/${relPath}/versions`);
    const versionCountBefore = before.body.data.length;

    const on = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { applied: true } });
    expect(on.status).toBe(200);
    expect(on.body.data.frontmatter.applied).toBe(true);

    // The user's undo path — the only one there is.
    const off = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { applied: false } });
    expect(off.status).toBe(200);
    expect(off.body.data.frontmatter.applied).toBe(false);

    const after = await request(t.app).get(`/api/artifacts/plan/${relPath}/versions`);
    expect(after.body.data).toHaveLength(versionCountBefore);
  });

  // 0.2.104 — the first frontmatter write on a plan without the key adds it,
  // even when that write only renames the plan.
  it('a title-only write on a plan with no `applied` key adds `applied: false`', async () => {
    const relPath = await seedPlan(t, 'legacy-plan', 'Legacy plan', 'body'); // no key at all
    const res = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { title: 'Renamed legacy plan' } });
    expect(res.status).toBe(200);
    expect(res.body.data.path).toBe(relPath); // the address survives the rename
    const raw = await t.plansPages.read(relPath);
    expect(raw.frontmatter.applied).toBe(false);
    expect(raw.frontmatter.title).toBe('Renamed legacy plan');
  });

  // 2.1.101 — the `mark-plan-applied` record's `restEndpoints` names this route
  // (`patch-api-artifacts-kind-path-frontmatter`): its `rest` cell is `direct` on it.
  it('[entity:mark-plan-applied] rest rendering (restEndpoints → patch-api-artifacts-kind-path-frontmatter): PATCH { applied: true } sets the flag in the frontmatter only, no new plan version, a repeat leaves the same bytes; an unknown path is 404 PLAN_NOT_FOUND, a non-boolean `applied` 400 INVALID_ARGUMENT', async () => {
    const relPath = await seedPlan(t, 'rest-mark-plan', 'Rest mark plan', 'UNCHANGED-BODY');
    const versionsBefore = (await request(t.app).get(`/api/artifacts/plan/${relPath}/versions`)).body.data.length;

    const on = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { applied: true } });
    expect(on.status).toBe(200);
    expect(on.body.data.frontmatter.applied).toBe(true);
    const raw = await t.plansPages.read(relPath);
    expect(raw.frontmatter.applied).toBe(true);
    expect(raw.frontmatter.title).toBe('Rest mark plan');
    expect(raw.body).toContain('UNCHANGED-BODY');

    const again = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { applied: true } });
    expect(again.status).toBe(200);
    expect(again.body.data.frontmatter.applied).toBe(true);
    expect(again.body.data.hash).toBe(on.body.data.hash);

    const versionsAfter = (await request(t.app).get(`/api/artifacts/plan/${relPath}/versions`)).body.data.length;
    expect(versionsAfter).toBe(versionsBefore);

    const unknown = await request(t.app)
      .patch('/api/artifacts/plan/no-such-plan.md/frontmatter')
      .send({ frontmatter: { applied: true } });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('PLAN_NOT_FOUND');

    const bad = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { applied: 'yes' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_FIELD_VALUE');
    expect(bad.body.error.message).toContain('applied');
    expect(bad.body.error.message).toContain('"yes"');
  });

  it('400s IMMUTABLE_FIELD on a key outside {title, applied}', async () => {
    const relPath = await seedPlan(t, 'guarded-plan', 'Guarded plan', 'body');
    const res = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { created_by: 'someone-else' } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IMMUTABLE_FIELD');
  });
});

// 2.1.13 (M10 thread isolation) — the REST renderings of the plan rows are
// external channels: an unknown `path` is PLAN_NOT_FOUND, a version off the
// plan's axis INVALID_ARGUMENT — the codes the catalog rows declare for `rest`.
describe('plan rows — REST renderings answer with the rows\' codes', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('[entity:katalog-operacji-m10#list_plan_versions] rest rendering: GET /api/artifacts/plan/<path>/versions lists a known plan, and an unknown path is 404 PLAN_NOT_FOUND (not an empty list)', async () => {
    const relPath = await seedPlan(t, 'versioned-plan', 'Versioned plan', 'body');
    const known = await request(t.app).get(`/api/artifacts/plan/${relPath}/versions`);
    expect(known.status).toBe(200);
    expect(known.body.data.map((v: { version: number }) => v.version)).toEqual([1]);

    const unknown = await request(t.app).get('/api/artifacts/plan/no-such-plan.md/versions');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('PLAN_NOT_FOUND');
    expect(unknown.body.error.hint).toContain(relPath);
  });

  it('[entity:katalog-operacji-m10#get_plan_version] rest rendering: GET /api/artifacts/plan/<path>/versions/:version reads a snapshot; an unknown path is PLAN_NOT_FOUND, a version off the axis INVALID_ARGUMENT (never VERSION_NOT_FOUND / VALIDATION)', async () => {
    const relPath = await seedPlan(t, 'snapshot-plan', 'Snapshot plan', 'first body');
    const v1 = await request(t.app).get(`/api/artifacts/plan/${relPath}/versions/1`);
    expect(v1.status).toBe(200);
    expect(v1.body.data.version).toBe(1);
    expect(JSON.stringify(v1.body.data)).toContain('first body');

    const unknown = await request(t.app).get('/api/artifacts/plan/no-such-plan.md/versions/1');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('PLAN_NOT_FOUND');

    const past = await request(t.app).get(`/api/artifacts/plan/${relPath}/versions/7`);
    expect(past.status).toBe(400);
    expect(past.body.error.code).toBe('INVALID_ARGUMENT');

    const notANumber = await request(t.app).get(`/api/artifacts/plan/${relPath}/versions/abc`);
    expect(notANumber.status).toBe(400);
    expect(notANumber.body.error.code).toBe('INVALID_ARGUMENT');
  });

  it('[entity:katalog-operacji-m10#mark_plan_applied] rest rendering: PATCH /api/artifacts/plan/<path>/frontmatter { applied } — an unknown path is PLAN_NOT_FOUND, a non-boolean applied INVALID_FIELD_VALUE (M36 `7kzxldee`)', async () => {
    const relPath = await seedPlan(t, 'flag-plan', 'Flag plan', 'body');
    const unknown = await request(t.app)
      .patch('/api/artifacts/plan/no-such-plan.md/frontmatter')
      .send({ frontmatter: { applied: true } });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('PLAN_NOT_FOUND');

    const bad = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { applied: 'yes' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_FIELD_VALUE');
    expect(bad.body.error.message).toContain('applied');
    expect(bad.body.error.message).toContain('"yes"');

    const ok = await request(t.app)
      .patch(`/api/artifacts/plan/${relPath}/frontmatter`)
      .send({ frontmatter: { applied: true } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.frontmatter.applied).toBe(true);
  });

  it('[entity:katalog-operacji-m10#update_plan] rest rendering: PUT /api/artifacts/plan/<path>/content on an unknown path is PLAN_NOT_FOUND', async () => {
    const res = await request(t.app)
      .put('/api/artifacts/plan/no-such-plan.md/content')
      .send({ content: '---\ntype: plan\ntitle: X\n---\nbody\n', expectedHash: 'whatever' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PLAN_NOT_FOUND');
  });
});

// 0.2.104 — the plan page's Save carries the hash its edit was based on; a
// write that landed meanwhile (the agent's) must surface as a 409, not be
// silently overwritten.
describe('PUT /api/artifacts/plan/:path/content', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('refuses a stale expectedHash with 409 PLAN_CONFLICT carrying the current hash', async () => {
    const relPath = await seedPlan(t, 'shared-plan', 'Shared plan', 'first body');
    const base = await request(t.app).get(`/api/artifacts/plan/${relPath}`);
    const baseHash = base.body.data.hash as string;
    // Keep the file's own frontmatter — its immutable keys may not change.
    const raw = base.body.data.content as string;
    const frontmatter = raw.slice(0, raw.indexOf('\n---', 3) + 5);

    const agentWrite = await request(t.app)
      .put(`/api/artifacts/plan/${relPath}/content`)
      .send({ content: `${frontmatter}agent body\n`, expectedHash: baseHash });
    expect(agentWrite.status).toBe(200);

    const staleSave = await request(t.app)
      .put(`/api/artifacts/plan/${relPath}/content`)
      .send({ content: `${frontmatter}user body\n`, expectedHash: baseHash });
    expect(staleSave.status).toBe(409);
    expect(staleSave.body.error.code).toBe('PLAN_CONFLICT');
    expect(staleSave.body.currentHash).toBe(agentWrite.body.data.hash);
  });
});

// 0.1.139: `GET /api/plans/:slug/threads` is GONE — listing an artifact's
// threads is generic across brief/patch/plan (one endpoint, one
// `ChatService.listThreadsByArtifact` query resolved through
// `chatArtifact(kind).threadColumn`, derived from the subjects with
// `artifact: yes` in `chat-artifacts.ts`).
describe('GET /api/artifacts/plan/:path/threads', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('returns the plan threads (ArtifactThreadListItem) DESC by updated_at, excluding child threads', async () => {
    const planPath = await seedPlan(t, 'p2-plan', 'P2 plan', 'body');
    t.db
      .prepare(
        `INSERT INTO chat_thread (id, title, context_type, plan_path, parent_thread_id, created_at, updated_at)
         VALUES ('th-old',   'old',   'chat', ?, NULL,      datetime('now','-2 hour'), datetime('now','-2 hour')),
                ('th-new',   'new',   'chat', ?, NULL,      datetime('now'),           datetime('now')),
                ('th-child', 'child', 'chat', ?, 'th-new',  datetime('now'),           datetime('now'))`,
      )
      .run(planPath, planPath, planPath);

    const res = await request(t.app).get(`/api/artifacts/plan/${encodeURIComponent(planPath)}/threads`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((x: { id: string }) => x.id)).toEqual(['th-new', 'th-old']);
    expect(res.body.data[0]).toEqual({
      id: 'th-new',
      title: 'new',
      contextType: 'chat',
      planMode: false,
      messageCount: 0,
      hasSystemPrompt: false,
      updatedAt: expect.any(String),
      // Freshest row of the first page — the "open last thread" shortcut.
      isLast: true,
    });
    expect(res.body.data[1].isLast).toBe(false);
  });

  it('returns an empty list for a missing plan (no invariant to enforce — attach is optional)', async () => {
    const res = await request(t.app).get('/api/artifacts/plan/does-not-exist.md/threads');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });
});

// 0.1.138: `POST /api/plans/:slug/execute` (modes new-session/continue) is gone
// — create-thread is now the ONLY "run a plan" path, and the execution prompt
// lives client-side as an editable composer draft (PlanPage's Run plan /
// Analyse plan). The backend generates no firstMessage and never flips
// chat_thread.plan_mode.
describe('POST /api/plans/:slug/create-thread', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('creates a new thread attached to the plan and returns { threadId }', async () => {
    const planPath = await seedPlan(t, 'runnable-plan', 'Runnable plan', 'do the thing');

    const res = await request(t.app).post(`/api/plans/${encodeURIComponent(planPath)}/create-thread`);
    expect(res.status).toBe(201);
    expect(res.body.data.threadId).toEqual(expect.any(String));

    const row = t.db
      .prepare(`SELECT plan_path, plan_mode FROM chat_thread WHERE id = ?`)
      .get(res.body.data.threadId) as { plan_path: string; plan_mode: number };
    expect(row.plan_path).toBe(planPath);
    // No server-side plan_mode toggle on plan execution — the flag only moves
    // through PATCH /api/threads/:id and POST /api/chat.
    expect(row.plan_mode).toBe(0);
  });

  it('always creates a NEW thread, never reuses the attached one', async () => {
    const planPath = await seedPlan(t, 'twice-plan', 'Twice plan', 'body');

    const first = await request(t.app).post(`/api/plans/${encodeURIComponent(planPath)}/create-thread`);
    const second = await request(t.app).post(`/api/plans/${encodeURIComponent(planPath)}/create-thread`);
    expect(first.body.data.threadId).not.toBe(second.body.data.threadId);

    const threads = await request(t.app).get(`/api/artifacts/plan/${encodeURIComponent(planPath)}/threads`);
    expect(threads.body.data).toHaveLength(2);
  });

  it('404s on the removed POST /api/plans/:slug/execute', async () => {
    const planPath = await seedPlan(t, 'gone-plan', 'Gone plan', 'body');
    const res = await request(t.app)
      .post(`/api/plans/${encodeURIComponent(planPath)}/execute`)
      .send({ mode: 'new-session' });
    expect(res.status).toBe(404);
  });
});

describe('GET /api/plans/by-anchor/:anchor', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  it('resolves a plan heading anchor to { planPath, threadId }', async () => {
    const planPath = await seedPlan(t, 'anchored-plan', 'Anchored plan', '<!-- anchor: abcd1234 -->\n## Section\n\nbody');
    seedThread(t, 'th-1', { planPath });

    const res = await request(t.app).get('/api/plans/by-anchor/abcd1234');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ planPath, threadId: 'th-1' });
  });

  it('resolves with threadId null when the plan has no thread', async () => {
    const planPath = await seedPlan(t, 'lonely-plan', 'Lonely plan', '<!-- anchor: deadbeef -->\n## S\n\nx');
    const res = await request(t.app).get('/api/plans/by-anchor/deadbeef');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ planPath, threadId: null });
  });

  it('404s for an unknown anchor', async () => {
    await seedPlan(t, 'some-plan', 'Some plan', '<!-- anchor: abcd1234 -->\n## S\n\nx');
    const res = await request(t.app).get('/api/plans/by-anchor/99999999');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('does not leak plans through a LIKE-wildcard anchor', async () => {
    await seedPlan(t, 'some-plan', 'Some plan', '<!-- anchor: abcd1234 -->\n## S\n\nx');
    const res = await request(t.app).get('/api/plans/by-anchor/%25'); // decodes to "%"
    expect(res.status).toBe(404);
  });
});

/**
 * 2.1.29 (M11 → M10) — `c4s agent --plan <planPath>` founds its thread through
 * the generic attach route with `:kind=plan`. These pin the server half of
 * that contract; the CLI half (validation, prefix, run-turn) lives in
 * `src/core/agent/run-agent.test.ts`.
 */
describe('POST /api/artifacts/plan/:path/threads (the `c4s agent --plan` attach)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.cleanup());

  const attach = (planPath: string) =>
    request(t.app).post(`/api/artifacts/plan/${encodeURIComponent(planPath)}/threads`).send({});

  it('[ac:ac-c4s-agent-msg-plan-planpath-zwraca-th] founds an executor chat thread on the plan (plan_mode 0, plan_path set) that the plan threads list carries', async () => {
    const planPath = await seedPlan(t, 'auth-refactor', 'Auth refactor', 'do it');

    const res = await attach(planPath);
    expect(res.status).toBe(200);
    const threadId = res.body.data.threadId as string;
    expect(threadId).toEqual(expect.any(String));

    const row = t.db
      .prepare(`SELECT context_type, plan_mode, plan_path, parent_thread_id FROM chat_thread WHERE id = ?`)
      .get(threadId);
    expect(row).toEqual({ context_type: 'chat', plan_mode: 0, plan_path: planPath, parent_thread_id: null });

    const list = await request(t.app).get(`/api/artifacts/plan/${encodeURIComponent(planPath)}/threads`);
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(threadId);
  });

  it('[ac:ac-plan-ze-sciezka-nieistniejacego-planu] 404s for a path naming no plan, founding no thread', async () => {
    const before = (t.db.prepare(`SELECT COUNT(*) AS n FROM chat_thread`).get() as { n: number }).n;
    const res = await attach('does-not-exist.md');
    expect(res.status).toBe(404);
    expect((t.db.prepare(`SELECT COUNT(*) AS n FROM chat_thread`).get() as { n: number }).n).toBe(before);
  });

  it('[ac:ac-plan-na-planie-z-applied-true-zaklada] founds a thread on an applied plan without refusing it', async () => {
    const planPath = await seedPlan(t, 'done-plan', 'Done plan', 'body', { applied: true });
    const res = await attach(planPath);
    expect(res.status).toBe(200);
    expect(res.body.data.threadId).toEqual(expect.any(String));
  });

  it('[ac:ac-prompt-systemowy-pierwszej-tury-watku] the founded thread resolves to its plan, which renders as <current_plan path="<planPath>">', async () => {
    const planPath = await seedPlan(t, 'prompt-plan', 'Prompt plan', 'body');
    const threadId = (await attach(planPath)).body.data.threadId as string;

    // The turn runtime asks exactly this (`agent-turn.ts`: planService.getByThread)
    // and hands the result to M10's block.
    const plan = await t.mcpSurfaceDeps('chat').planService.getByThread(threadId, { full: true });
    expect(plan?.path).toBe(planPath);
    const block = M10_PROMPT_BLOCKS.find((b) => b.name === 'current_plan')!;
    const rendered = block.render({ currentPlan: plan } as unknown as PromptContext);
    expect(rendered).toContain(`<current_plan path="${planPath}"`);
  });

  it('[ac:ac-mark-plan-applied-wywolane-w-watku-z] mark_plan_applied in the founded thread sets applied: true on that plan', async () => {
    const planPath = await seedPlan(t, 'close-plan', 'Close plan', 'body');
    const threadId = (await attach(planPath)).body.data.threadId as string;

    const planService = t.mcpSurfaceDeps('chat').planService;
    // `mark_plan_applied` is a thin wrapper over this call (plan-tools.ts).
    const res = await planService.setAppliedByThread(threadId, { applied: true });
    expect(res.path).toBe(planPath);
    expect((await planService.getByPath(planPath)).frontmatter.applied).toBe(true);
  });
});
