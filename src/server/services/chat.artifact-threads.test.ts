import Database from 'better-sqlite3';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from './chat.js';
import { DomainError } from './tags.js';

/**
 * 0.1.139 M05: `ChatService.listThreadsByArtifact` — the single query behind
 * `GET /api/artifacts/:kind/:path/threads` for every artifact kind. These cases
 * pin the parts the brief made binding: the column whitelist, and a projection
 * that reports `hasSystemPrompt`/`messageCount` without dragging the
 * `initial_system_prompt` blob or a `GROUP BY` into the result.
 */
describe('ChatService.listThreadsByArtifact', () => {
  let db: Database.Database;
  let chat: ChatService;

  const seedThread = (
    id: string,
    cols: {
      title?: string | null;
      contextType?: string;
      briefPath?: string | null;
      planPath?: string | null;
      parentThreadId?: string | null;
      planMode?: number;
      systemPrompt?: string | null;
      ago?: string;
    } = {},
  ): void => {
    db.prepare(
      `INSERT INTO chat_thread
         (id, title, context_type, brief_path, plan_path, parent_thread_id, plan_mode,
          initial_system_prompt, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now', ?))`,
    ).run(
      id,
      cols.title ?? id,
      cols.contextType ?? 'chat',
      cols.briefPath ?? null,
      cols.planPath ?? null,
      cols.parentThreadId ?? null,
      cols.planMode ?? 0,
      cols.systemPrompt ?? null,
      cols.ago ?? '+0 hour',
    );
  };

  const seedMessages = (threadId: string, n: number): void => {
    for (let i = 0; i < n; i++) {
      db.prepare(
        `INSERT INTO chat_message (thread_id, role, content, created_at)
         VALUES (?, 'user', ?, datetime('now'))`,
      ).run(threadId, `m${i}`);
    }
  };

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    chat = new ChatService(db);
  });

  afterEach(() => db.close());

  it('rejects a threadColumn outside the whitelist instead of interpolating it', () => {
    expect(() =>
      chat.listThreadsByArtifact({
        // The one fragment that reaches SQL unbound — a caller must not be able
        // to steer it from a request.
        threadColumn: "id = id OR ''" as never,
        path: 'anything',
      }),
    ).toThrow(DomainError);
  });

  it('[ac:ac-get-api-artifacts-kind-path-threads-n] [section:vxt6l2bs] lists no workflow sub-thread, while a delegated thread pinned to the artifact stays on the list like any conversation', () => {
    seedThread('top', { planPath: 'p.md', ago: '-2 hour' });
    seedThread('delegated', { planPath: 'p.md', ago: '-1 hour' });
    db.prepare('UPDATE chat_thread SET delegated_by = ? WHERE id = ?').run('ws/other-project/caller', 'delegated');
    seedThread('workflow-child', { planPath: 'p.md', parentThreadId: 'top' });

    const rows = chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md' });

    expect(rows.map((r) => r.id)).toEqual(['delegated', 'top']);
  });

  it('orders by updated_at DESC, excludes workflow sub-threads, and flags only the freshest row', () => {
    seedThread('older', { planPath: 'p.md', ago: '-2 hour' });
    seedThread('newer', { planPath: 'p.md' });
    seedThread('banka', { planPath: 'p.md', parentThreadId: 'newer' });

    const rows = chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md' });

    expect(rows.map((r) => r.id)).toEqual(['newer', 'older']);
    expect(rows.map((r) => r.isLast)).toEqual([true, false]);
  });

  it('[ac:ac-get-api-artifacts-kind-path-threads-l] counts messages per row and carries hasSystemPrompt without the prompt itself', () => {
    seedThread('with-prompt', { planPath: 'p.md', systemPrompt: 'x'.repeat(1000), planMode: 1 });
    seedThread('bare', { planPath: 'p.md', ago: '-1 hour' });
    seedMessages('with-prompt', 3);

    const rows = chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md' });

    expect(rows[0]).toMatchObject({
      id: 'with-prompt',
      planMode: true,
      messageCount: 3,
      hasSystemPrompt: true,
    });
    expect(rows[1]).toMatchObject({ id: 'bare', planMode: false, messageCount: 0, hasSystemPrompt: false });
    // The blob stays out of the projection entirely — not merely unread.
    expect(rows[0]).not.toHaveProperty('initialSystemPrompt');
  });

  it('is heterogeneous for plan (any context_type may attach) and keyed only by the reference column', () => {
    seedThread('as-chat', { planPath: 'p.md', contextType: 'chat' });
    seedThread('as-reader', { planPath: 'p.md', contextType: 'pages_reader', ago: '-1 hour' });
    seedThread('other-plan', { planPath: 'other.md' });

    const rows = chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md' });

    expect(rows.map((r) => r.contextType).sort()).toEqual(['chat', 'pages_reader']);
  });

  it('resolves brief threads through the same query via brief_path', () => {
    seedThread('b1', { contextType: 'codebase_chat', briefPath: 'v1-to-v2.md' });
    seedThread('p1', { planPath: 'v1-to-v2.md' });

    const rows = chat.listThreadsByArtifact({ threadColumn: 'brief_path', path: 'v1-to-v2.md' });

    expect(rows.map((r) => r.id)).toEqual(['b1']);
  });

  it('orders ties deterministically so paging cannot repeat or skip a row', () => {
    // `updated_at` is whole-second, so a burst of attaches shares a timestamp.
    // Without the `id` tiebreaker SQLite may order the tie group differently
    // per statement, and a pager would see one thread twice and another never.
    for (const id of ['t-a', 't-b', 't-c', 't-d']) seedThread(id, { planPath: 'p.md' });

    const all = chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md' });
    const paged = [
      ...chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md', limit: 2 }),
      ...chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md', limit: 2, offset: 2 }),
    ];

    expect(paged.map((r) => r.id)).toEqual(all.map((r) => r.id));
    expect(new Set(paged.map((r) => r.id)).size).toBe(4);
  });

  it('pages with limit/offset, marking isLast only on the first page', () => {
    seedThread('a', { planPath: 'p.md' });
    seedThread('b', { planPath: 'p.md', ago: '-1 hour' });
    seedThread('c', { planPath: 'p.md', ago: '-2 hour' });

    const page1 = chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md', limit: 2 });
    const page2 = chat.listThreadsByArtifact({
      threadColumn: 'plan_path',
      path: 'p.md',
      limit: 2,
      offset: 2,
    });

    expect(page1.map((r) => r.id)).toEqual(['a', 'b']);
    expect(page2.map((r) => r.id)).toEqual(['c']);
    expect(page2[0]!.isLast).toBe(false);
  });
});

/**
 * M05 — child threads (`parent_thread_id IS NOT NULL`), i.e. workflow
 * sub-threads (`4paokjdg`, `6sj17ahs`): hidden from every list and counter, and
 * gone with their parent. Real SQLite with `foreign_keys = ON`, as production
 * opens the handle (`db/index.ts`).
 */
describe('ChatService — child threads (M05)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let runSeq = 0;
  /** A workflow thread — the only kind of parent a child thread may have. */
  const workflowThread = (title: string) =>
    chat.createThread(title, {
      threadKind: 'workflow',
      workflowRunPin: { runPath: `runs/${title}-${++runSeq}.json`, workflow: 'w', input: null },
    });
  const step = (path: string) => ({ runPath: 'runs/r.json', node: 'builder', path });

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
  });
  afterEach(() => db.close());

  const threadIds = (): string[] =>
    (db.prepare(`SELECT id FROM chat_thread ORDER BY id`).all() as { id: string }[]).map((r) => r.id);

  it('a child thread is excluded from EVERY thread list and counter: the user list, the brief Threads panel, the per-brief threadCount, the plan last thread and the patch threads', () => {
    const top = chat.createThread('top');
    const brief = chat.createThread('brief', { contextType: 'codebase_chat', briefPath: 'b.md' });
    const patch = chat.createThread('patch', { contextType: 'patch', patchPath: 'p.md' });
    const wf = workflowThread('run');
    chat.attachPlanToThread(top.id, 'plan.md');
    // One child per artifact, each a sub-thread of the workflow thread, each the freshest row.
    const kids = [
      chat.createThread('kid-chat', { parentThreadId: wf.id, workflowStepPin: step('a'), planPath: 'plan.md' }),
      chat.createThread('kid-brief', { contextType: 'codebase_chat', briefPath: 'b.md', parentThreadId: wf.id, workflowStepPin: step('b') }),
      chat.createThread('kid-patch', { contextType: 'patch', patchPath: 'p.md', parentThreadId: wf.id, workflowStepPin: step('c') }),
    ];
    db.prepare(`UPDATE chat_thread SET updated_at = datetime('now', '+1 hour') WHERE parent_thread_id IS NOT NULL`).run();
    const kidIds = new Set(kids.map((k) => k.id));

    // The user's list.
    const listed = chat.listThreads(100, 0).map((t) => t.id);
    expect(listed.sort()).toEqual([top.id, brief.id, patch.id].sort());
    // The brief's Threads panel and its threadCount hydration.
    expect(chat.listThreadsByArtifact({ threadColumn: 'brief_path', path: 'b.md' }).map((r) => r.id)).toEqual([brief.id]);
    expect(chat.threadCountForBrief('b.md')).toBe(1);
    // The plan's last (and oldest) thread, and its count.
    expect(chat.findLastThreadIdForPlan('plan.md')).toBe(top.id);
    expect(chat.findOldestThreadIdForPlan('plan.md')).toBe(top.id);
    expect(chat.threadCountForPlan('plan.md')).toBe(1);
    expect(chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'plan.md' }).map((r) => r.id)).toEqual([top.id]);
    // The patch's threads.
    expect(chat.listThreadsByArtifact({ threadColumn: 'patch_path', path: 'p.md' }).map((r) => r.id)).toEqual([patch.id]);
    expect(chat.threadCountForPatch('p.md')).toBe(1);
    // The children exist — they are filtered, not missing.
    for (const id of kidIds) expect(chat.getThreadMeta(id)?.parentThreadId).toBe(wf.id);
  });

  it('deleting a workflow thread cascades to ALL its sub-threads, leaving no orphan child row', () => {
    const parent = workflowThread('parent');
    const other = workflowThread('other');
    const a = chat.createThread('a', { parentThreadId: parent.id, workflowStepPin: step('a') });
    const b = chat.createThread('b', { contextType: 'patch', patchPath: 'p.md', parentThreadId: parent.id, workflowStepPin: step('b') });
    const otherKid = chat.createThread('other-kid', { parentThreadId: other.id, workflowStepPin: step('o') });
    chat.addMessage(a.id, 'user', JSON.stringify({ text: 'hi' }));

    chat.deleteThread(parent.id);

    for (const id of [parent.id, a.id, b.id]) expect(chat.getThreadMeta(id)).toBeNull();
    // No orphan: no row points at a parent that no longer exists, and the children's messages went too.
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM chat_thread WHERE parent_thread_id IS NOT NULL AND parent_thread_id NOT IN (SELECT id FROM chat_thread)`).get(),
    ).toEqual({ n: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = ?`).get(a.id)).toEqual({ n: 0 });
    // Another parent's family is untouched.
    expect(threadIds()).toEqual([other.id, otherKid.id].sort());
  });

  it('the sweep is ON DELETE CASCADE on chat_thread.parent_thread_id, while brief_path / patch_path / plan_path carry no FK and cascade nothing', () => {
    // The schema: exactly one self-FK, on parent_thread_id, with CASCADE.
    const fks = db.prepare(`PRAGMA foreign_key_list(chat_thread)`).all() as Array<{
      table: string;
      from: string;
      to: string;
      on_delete: string;
    }>;
    expect(fks.filter((f) => f.from === 'parent_thread_id')).toEqual([
      expect.objectContaining({ table: 'chat_thread', to: 'id', on_delete: 'CASCADE' }),
    ]);
    for (const col of ['brief_path', 'patch_path', 'plan_path']) {
      expect(fks.some((f) => f.from === col), col).toBe(false);
    }

    // Behaviour: the children go with the parent; threads that share its artifact paths stay.
    const parent = workflowThread('parent');
    const kid = chat.createThread('kid', { contextType: 'codebase_chat', briefPath: 'b.md', parentThreadId: parent.id, workflowStepPin: step('k') });
    chat.attachPlanToThread(kid.id, 'plan.md');
    const sameBrief = chat.createThread('same-brief', { contextType: 'codebase_chat', briefPath: 'b.md' });
    const samePlan = chat.createThread('same-plan');
    chat.attachPlanToThread(samePlan.id, 'plan.md');
    const samePatch = chat.createThread('same-patch', { contextType: 'patch', patchPath: 'p.md' });

    chat.deleteThread(parent.id);

    expect(chat.getThreadMeta(kid.id)).toBeNull();
    expect(threadIds()).toEqual([sameBrief.id, samePlan.id, samePatch.id].sort());
    expect(chat.getThreadMeta(samePlan.id)?.planPath).toBe('plan.md');
  });

  it('[ac:ac-threadcount-per-brief-i-panel-threads] [section:vxt6l2bs] threadCount per brief and the brief Threads panel count the same set: top-level threads with this brief pinned (brief_path = :path AND parent_thread_id IS NULL)', () => {
    const a = chat.createThread('a', { contextType: 'codebase_chat', briefPath: 'b.md' });
    const b = chat.createThread('b', { contextType: 'codebase_chat', briefPath: 'b.md' });
    chat.createThread('no-brief', { contextType: 'codebase_chat' });
    chat.createThread('other', { contextType: 'codebase_chat', briefPath: 'other.md' });
    chat.createThread('kid', { contextType: 'codebase_chat', briefPath: 'b.md', parentThreadId: workflowThread('run').id, workflowStepPin: step('k') });
    // A malformed row (manual DB edit, brief_path on a non-codebase_chat thread) is still pinned to the brief.
    db.prepare(`INSERT INTO chat_thread (id, title, context_type, brief_path) VALUES (?, ?, ?, ?)`).run(
      'malformed',
      'malformed',
      'chat',
      'b.md',
    );

    const panel = chat.listThreadsByArtifact({ threadColumn: 'brief_path', path: 'b.md' }).map((r) => r.id);
    expect(panel.sort()).toEqual([a.id, b.id, 'malformed'].sort());
    expect(chat.threadCountForBrief('b.md')).toBe(panel.length);
  });

  it('[ac:ac-watek-z-brief-path-not-null-ale-conte] [section:gll5xhtr] brief_path is set only on a codebase_chat thread; clearing it repairs a malformed thread and touches no other column', () => {
    expect(() => chat.createThread('x', { contextType: 'chat', briefPath: 'b.md' })).toThrow(DomainError);
    expect(() => chat.createThread('y', { contextType: 'patch', patchPath: 'p.md', briefPath: 'b.md' })).toThrow(DomainError);
    expect(chat.createThread('z', { contextType: 'codebase_chat' }).briefPath).toBeNull();

    db.prepare(`INSERT INTO chat_thread (id, title, context_type, brief_path) VALUES (?, ?, ?, ?)`).run(
      'malformed',
      'keep me',
      'chat',
      'b.md',
    );
    chat.clearBriefPath('malformed');
    expect(chat.getThreadMeta('malformed')).toMatchObject({ briefPath: null, contextType: 'chat', title: 'keep me' });
    expect(() => chat.clearBriefPath('nope')).toThrow(DomainError);
  });
});
