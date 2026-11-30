/**
 * 2.1.103 — M65 (Brief Implementation), API (L4 `yll3aauz`): the router
 * `/api/implementations` (endpoints `get-api-implementations`,
 * `get-api-implementations-id`, `post-api-implementations`) over the real loop
 * (`startImplementation`) and real temporary git repositories.
 *
 * The role turns never reach a model: `runTurn` (M05 "open thread and run
 * turn") is a fake that plays each role and hands its result over the pending
 * results, as `submit_result` does. A role can be held open, so a test sees the
 * loop between the `202` and its first step.
 *
 * The last block mounts the router through the real project context: it exists
 * only where M65 is mounted (`code-write`, the Codebase type).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { implementationsRouter, type ImplementationsRouterDeps } from './implementations.js';
import {
  ANSWERED_BY_USER,
  ImplementationLoopLocks,
  ImplementationLoopMemory,
  finalReport,
  implementationState,
  specProjectPort,
  startImplementation,
  type ImplementationLoopDeps,
  type ImplementationRunEnd,
  type ImplementationSpecPort,
} from '../implementations/implementation-loop.js';
import { PendingRoleResults, type RoleResult } from '../implementations/role-results.js';
import {
  implementationAbsPath,
  implementationsRoot,
  readImplementationFile,
  type ImplementationsRoot,
} from '../implementations/implementation-file.js';
import { RootRegistry } from '../roots/registry.js';
import type { PlanDraftWave } from '../implementations/plan-validator.js';
import type { OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import type { SpecProjectReadsDeps } from '../code-spec-projects/spec-project-reads.js';
import { DomainError } from '../services/tags.js';
import { implementationAnswerBody, IMPLEMENTATION_RUN_STATE_UNKNOWN } from '../../shared/implementations.js';
import { listImplementationRuns, type ImplementationRunState } from '../runs/implementation-runs.js';
import { getRunState } from '../runs/run-read.js';
import {
  deadUrl,
  host as runnerHost,
  makeRunRemoteFixture,
  RunsApiStub,
  type RunRemoteFixture,
} from '../../../tests/helpers/run-remote-fixture.js';
import type {
  ImplementationDetail,
  ImplementationListRow,
  ImplementationPin,
  ImplementationRole,
  ImplementationRunRow,
  ImplementationSettings,
} from '../../shared/implementations.js';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';

// ── the repository ────────────────────────────────────────────────────────────

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeRepo(gitignore = 'node_modules/\n'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-impl-api-'));
  dirs.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, '.gitignore'), gitignore);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

/**
 * 2.1.107 — the `implementations` root of a `code-write` project at
 * `projectDir`, resolved from the registry by kind (M65 `on2dufms`).
 */
function implOf(projectDir: string): ImplementationsRoot {
  const registry = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }], {
    capabilities: new Set(['code-root', 'code-write']),
  });
  return implementationsRoot(projectDir, registry)!;
}

// ── the spec project, the roles, the loop ─────────────────────────────────────

const BRIEF = { projectId: 'app-spec', path: '2-1-102-to-2-1-103.md' };
const OTHER_BRIEF = { projectId: 'app-spec', path: '2-1-103-to-2-1-104.md' };
const ID = '2-1-102-to-2-1-103';
const BRIEFS = new Set([BRIEF.path, OTHER_BRIEF.path]);

function fakeSpec(): ImplementationSpecPort & { implemented: boolean } {
  const spec = {
    implemented: false,
    readBrief: async (ref: { projectId: string; path: string }) => {
      if (!BRIEFS.has(ref.path)) throw new DomainError('BRIEF_NOT_FOUND', `brief '${ref.path}' not found`);
      return { fromRelease: '2.1.102', toRelease: '2.1.103', implemented: spec.implemented };
    },
    createPatch: async () => ({ path: 'p.md' }),
    markBriefImplemented: async () => {
      spec.implemented = true;
    },
  };
  return spec;
}

function unitPlan(ids: string[]): PlanDraftWave[] {
  return [
    {
      id: 'w1',
      title: 'Wave w1',
      units: ids.map((id) => ({
        id,
        title: `Unit ${id}`,
        goal: `Goal of ${id}`,
        dependsOn: [],
        read: [{ kind: 'page' as const, path: 'pages/m65.md', sections: ['#x'] }],
        portions: [],
      })),
    },
  ];
}

interface RoleCall {
  pin: ImplementationPin;
  root: string;
  submit: (result: RoleResult) => void;
}

type RoleHandler = (call: RoleCall) => void | Promise<void>;

/** The builder's code: one file per implementation and unit, so no two units write the same content. */
function writeUnitCode(c: RoleCall): void {
  const impl = path.basename(c.pin.implementationPath, '.json');
  fs.writeFileSync(path.join(c.root, 'src', `${impl}-${c.pin.unitId}.ts`), `export const v = '${impl} ${c.pin.unitId}';\n`);
}

/** A gate a role awaits; `open()` lets it go on. */
function hold(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

interface Harness {
  root: string;
  /** The `implementations` root the loop writes and the router reads. */
  impl: ImplementationsRoot;
  spec: ReturnType<typeof fakeSpec>;
  locks: ImplementationLoopLocks;
  /** Every run the router ordered, in order. */
  runs: Promise<ImplementationRunEnd>[];
  turns: ImplementationRole[];
  app: express.Express;
}

function harness(opts: {
  root?: string;
  plan?: PlanDraftWave[];
  settings?: Partial<ImplementationSettings>;
  roles?: Partial<Record<ImplementationRole, RoleHandler>>;
  spec?: ImplementationSpecPort;
  impl?: (root: string) => ImplementationsRoot;
} = {}): Harness {
  const root = opts.root ?? makeRepo();
  const impl = opts.impl ? opts.impl(root) : implOf(root);
  const spec = fakeSpec();
  const plan = opts.plan ?? unitPlan(['u1']);
  const roles: Record<ImplementationRole, RoleHandler> = {
    planner: (c) => c.submit({ role: 'planner', waves: plan }),
    builder: (c) => {
      writeUnitCode(c);
      c.submit({ role: 'builder', status: 'finished', deviations: [] });
    },
    verifier: (c) => c.submit({ role: 'verifier', verdict: 'covered', findings: [] }),
    reviewer: (c) => c.submit({ role: 'reviewer', verdict: 'approve', findings: [] }),
    ...opts.roles,
  };
  const results = new PendingRoleResults();
  const locks = new ImplementationLoopLocks();
  const memory = new ImplementationLoopMemory();
  const turns: ImplementationRole[] = [];
  let n = 0;
  const threads = new Map<string, ImplementationPin>();
  const runTurn = async (input: OpenThreadAndRunTurnInput): Promise<OpenThreadAndRunTurnResult> => {
    let threadId: string;
    let pin: ImplementationPin;
    if ('threadId' in input.thread) {
      threadId = input.thread.threadId;
      pin = threads.get(threadId)!;
    } else {
      threadId = `t${++n}`;
      pin = input.thread.implementationPin!;
      threads.set(threadId, pin);
    }
    turns.push(pin.role);
    await roles[pin.role]({ pin, root, submit: (r) => results.submit(threadId, r) });
    return { threadId, outcome: { status: 'completed' } };
  };
  const settings: ImplementationSettings = { gates: 'none', review: true, maxRounds: 3, ...opts.settings };
  const deps: ImplementationLoopDeps = {
    projectId: 'code',
    codeRoot: root,
    implementations: impl,
    runTurn,
    spec: opts.spec ?? spec,
    defaults: () => settings,
    results,
    locks,
    memory,
    now: () => new Date('2026-11-25T10:00:00Z'),
  };
  const runs: Promise<ImplementationRunEnd>[] = [];
  const routerDeps: ImplementationsRouterDeps = {
    codeRoot: root,
    implementations: impl,
    start: async (input) => {
      const started = await startImplementation(deps, input);
      runs.push(started.run);
      return started;
    },
    state: (file) => implementationState(file, 'code', locks),
  };
  const app = express();
  app.use(express.json());
  app.use('/api/implementations', implementationsRouter(routerDeps));
  return { root, impl, spec, locks, runs, turns, app };
}

const post = (h: Harness, body: unknown) => request(h.app).post('/api/implementations').send(body as object);

async function runToEnd(h: Harness, body: unknown = { brief: BRIEF }): Promise<{ id: string; end: ImplementationRunEnd }> {
  const res = await post(h, body);
  expect(res.status).toBe(202);
  return { id: res.body.data.id, end: await h.runs[h.runs.length - 1]! };
}

// ── POST /api/implementations ────────────────────────────────────────────────

describe('POST /api/implementations', () => {
  it('[entity:post-api-implementations] `{ brief }` answers 202 with the id and the state before the loop takes its first step, and the run goes on without the request', async () => {
    const planner = hold();
    const h = harness({
      roles: {
        planner: async (c) => {
          await planner.wait;
          c.submit({ role: 'planner', waves: unitPlan(['u1']) });
        },
      },
    });
    const res = await post(h, { brief: BRIEF });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ data: { id: ID, state: 'running' } });
    // The answer came while the planner's turn is still open: no step is done,
    // the file holds no plan yet and no commit was made.
    const file = readImplementationFile(h.impl, ID)!;
    expect(file.waves).toEqual([]);
    expect(git(h.root, 'log', '--format=%s')).toBe('base\n');
    expect(h.locks.holder('code')).toBe(ID);

    planner.open();
    expect(await h.runs[0]).toEqual({ state: 'done' });
    expect(readImplementationFile(h.impl, ID)!.done).toBe(true);
  });

  it('[entity:post-api-implementations] `{ id }` resumes an interrupted implementation and `new: true` founds another one with a suffix', async () => {
    let fail = true;
    const h = harness({
      roles: {
        builder: (c) => {
          // The first run ends interrupted: the builder's turn throws.
          if (fail) throw new Error('server stopped');
          writeUnitCode(c);
          c.submit({ role: 'builder', status: 'finished', deviations: [] });
        },
      },
    });
    const first = await runToEnd(h);
    expect(first.end.state).toBe('interrupted');
    const list = await request(h.app).get('/api/implementations');
    expect(list.body.data[0].state).toBe('interrupted');

    fail = false;
    const resumed = await runToEnd(h, { id: ID });
    expect(resumed).toEqual({ id: ID, end: { state: 'done' } });

    const again = await runToEnd(h, { brief: BRIEF, new: true });
    expect(again).toEqual({ id: `${ID}-2`, end: { state: 'done' } });
  });

  it('[entity:post-api-implementations] refusals: 409 IMPLEMENTATION_DONE, 409 WORKTREE_NOT_CLEAN, 404 BRIEF_NOT_FOUND, 404 IMPLEMENTATION_NOT_FOUND, and 400 VALIDATION for a malformed body', async () => {
    const h = harness();
    await runToEnd(h);

    const done = await post(h, { brief: BRIEF });
    expect(done.status).toBe(409);
    expect(done.body.error.code).toBe('IMPLEMENTATION_DONE');
    const doneResume = await post(h, { id: ID });
    expect(doneResume.status).toBe(409);
    expect(doneResume.body.error.code).toBe('IMPLEMENTATION_DONE');

    const missingBrief = await post(h, { brief: { projectId: 'app-spec', path: 'nope.md' } });
    expect(missingBrief.status).toBe(404);
    expect(missingBrief.body.error.code).toBe('BRIEF_NOT_FOUND');

    for (const id of ['nope', '../escape']) {
      const missing = await post(h, { id });
      expect(missing.status, id).toBe(404);
      expect(missing.body.error.code).toBe('IMPLEMENTATION_NOT_FOUND');
    }

    fs.writeFileSync(path.join(h.root, 'src', 'dirty.ts'), 'export {};\n');
    const dirty = await post(h, { brief: OTHER_BRIEF });
    expect(dirty.status).toBe(409);
    expect(dirty.body.error.code).toBe('WORKTREE_NOT_CLEAN');
    fs.rmSync(path.join(h.root, 'src', 'dirty.ts'));

    for (const body of [
      {},
      { brief: BRIEF, id: ID },
      { brief: { projectId: 'app-spec' } },
      { brief: BRIEF, answer: 'yes' },
      { brief: BRIEF, new: 'yes' },
      { id: ID, new: true },
      { id: ID, answer: '  ' },
      { id: 7 },
    ]) {
      const bad = await post(h, body);
      expect(bad.status, JSON.stringify(body)).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION');
    }
    // No refusal ordered a run.
    expect(h.runs).toHaveLength(1);
  });

  it('[entity:post-api-implementations] 422 ANSWER_REQUIRED for a resume of a waiting implementation without an answer, 422 ANSWER_NOT_EXPECTED for an answer without waiting', async () => {
    const h = harness({ plan: unitPlan(['u1', 'u2']), settings: { gates: 'unit' } });
    const first = await runToEnd(h);
    expect(first.end).toEqual({ state: 'waiting', reason: 'gate' });

    const required = await post(h, { id: ID });
    expect(required.status).toBe(422);
    expect(required.body.error.code).toBe('ANSWER_REQUIRED');

    expect(await post(h, { id: ID, answer: 'go on' }).then((r) => r.status)).toBe(202);
    expect(await h.runs[1]).toEqual({ state: 'done' });

    // An interrupted implementation (no `waiting`) refuses an answer.
    const broken = harness({
      roles: {
        builder: () => {
          throw new Error('server stopped');
        },
      },
    });
    expect((await runToEnd(broken)).end.state).toBe('interrupted');
    expect(readImplementationFile(broken.impl, ID)!.waiting).toBeNull();
    const notExpected = await post(broken, { id: ID, answer: 'again' });
    expect(notExpected.status).toBe(422);
    expect(notExpected.body.error.code).toBe('ANSWER_NOT_EXPECTED');
  });
});

describe('POST /api/implementations for a brief whose file name is not an id (rev-0002)', () => {
  it('[entity:post-api-implementations] a start of an existing brief named `brief v2 żółw.md` answers 422 BRIEF_FILE_NAME_INVALID naming the file name — not 404 — and writes nothing, orders no run', async () => {
    const odd = { projectId: 'app-spec', path: 'brief v2 żółw.md' };
    let read = 0;
    const spec: ImplementationSpecPort = {
      readBrief: async () => {
        read++;
        return { fromRelease: '2.1.102', toRelease: '2.1.103', implemented: false };
      },
      createPatch: async () => ({ path: 'p.md' }),
      markBriefImplemented: async () => {},
    };
    const h = harness({ spec });
    for (const body of [{ brief: odd }, { brief: odd, new: true }]) {
      const res = await post(h, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.error.code).toBe('BRIEF_FILE_NAME_INVALID');
      expect(res.body.error.message).toContain('brief v2 żółw');
      expect(res.body.error.hint).toContain('rename the brief file');
    }
    expect(fs.existsSync(path.join(h.root, '.claude4spec'))).toBe(false);
    expect(h.runs).toEqual([]);
    expect(h.turns).toEqual([]);
    expect(h.locks.isHeld('code')).toBe(false);
    // Refused before the brief was read.
    expect(read).toBe(0);

    // The id-addressed paths still answer 404 for a bad id.
    const resume = await post(h, { id: 'brief v2 żółw' });
    expect(resume.status).toBe(404);
    expect(resume.body.error.code).toBe('IMPLEMENTATION_NOT_FOUND');
  });
});

// ── the list view's signals (implementation-ui) ──────────────────────────────

describe('GET /api/implementations — what the list view reads', () => {
  it('[entity:implementations-list] the list body says whether git ignores .claude4spec/implementations/ and names the exception line, before any start (state `dir-ignored`)', async () => {
    const ignored = harness({ root: makeRepo('.claude4spec/\n') });
    const res = await request(ignored.app).get('/api/implementations');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], total: 0, dirIgnored: true, unignoreLine: '!.claude4spec/implementations/', runs: [] });

    const clean = harness();
    expect((await request(clean.app).get('/api/implementations')).body.dirIgnored).toBe(false);
  });
});

// ── criteria checked through the endpoint ────────────────────────────────────

describe('M65 criteria on POST /api/implementations', () => {
  it('[ac:ac-przy-gates-unit-petla-po-commicie-kaz] with gates: unit the loop stops after the commit of every unit but the last with `waiting` reason `gate`, and the answer the implementation view sends resumes it from the next unit', async () => {
    const h = harness({ plan: unitPlan(['u1', 'u2', 'u3']), settings: { gates: 'unit' } });
    const units = () =>
      git(h.root, 'log', '--reverse', '--format=%(trailers:key=C4s-Unit,valueonly)')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
    const fileAtHead = () =>
      JSON.parse(git(h.root, 'show', `HEAD:.claude4spec/implementations/${ID}.json`)) as {
        waiting: { reason: string; at: { wave: string; unit?: string } } | null;
      };
    const builds = () => h.turns.filter((r) => r === 'builder').length;

    // (1) after u1's commit: `waiting` reason `gate`, at u1, inside u1's commit.
    expect((await runToEnd(h)).end).toEqual({ state: 'waiting', reason: 'gate' });
    expect(units()).toEqual(['plan', 'u1']);
    expect(fileAtHead().waiting).toMatchObject({ reason: 'gate', at: { wave: 'w1', unit: 'u1' } });
    expect(builds()).toBe(1);

    // (2) the view's answer (window `implementation-answer` → `{ id, answer }`)
    // resumes from u2 — u1 is not built again — and the gate stops after u2.
    const body = implementationAnswerBody(ID, 'Go on');
    expect(body).toEqual({ id: ID, answer: 'Go on' });
    const res = await post(h, body);
    expect(res.status).toBe(202);
    expect(await h.runs[1]).toEqual({ state: 'waiting', reason: 'gate' });
    expect(units()).toEqual(['plan', 'u1', 'u2']);
    expect(fileAtHead().waiting).toMatchObject({ reason: 'gate', at: { wave: 'w1', unit: 'u2' } });
    expect(builds()).toBe(2);

    // The last unit has no gate: the next answer runs u3 to the end.
    expect((await runToEnd(h, implementationAnswerBody(ID, 'Finish'))).end).toEqual({ state: 'done' });
    expect(units()).toEqual(['plan', 'u1', 'u2', 'u3']);
    expect(fileAtHead().waiting).toBeNull();
    expect(builds()).toBe(3);
  });

  it('[ac:ac-start-odmawia-implementations-dir-ign] a start answers 409 IMPLEMENTATIONS_DIR_IGNORED when `git check-ignore` takes .claude4spec/implementations/ as ignored, and writes nothing', async () => {
    const root = makeRepo('.claude4spec/\n');
    // The precondition of the criterion, as git itself sees it.
    expect(() => git(root, 'check-ignore', '-q', '.claude4spec/implementations/')).not.toThrow();
    const h = harness({ root });
    const res = await post(h, { brief: BRIEF });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IMPLEMENTATIONS_DIR_IGNORED');
    expect(res.body.error.hint).toContain('!.claude4spec/implementations/');
    expect(fs.existsSync(path.join(root, '.claude4spec'))).toBe(false);
    expect(h.runs).toEqual([]);
    expect(h.turns).toEqual([]);
    expect(h.locks.isHeld('code')).toBe(false);
  });

  it('[ac:ac-start-drugiej-petli-na-tym-samym-drze] a second start on the same working tree while the first loop runs answers 409 IMPLEMENTATION_RUNNING — for the same and for another implementation', async () => {
    const planner = hold();
    const h = harness({
      roles: {
        planner: async (c) => {
          await planner.wait;
          c.submit({ role: 'planner', waves: unitPlan(['u1']) });
        },
      },
    });
    const first = await post(h, { brief: BRIEF });
    expect(first.status).toBe(202);

    for (const body of [{ id: ID }, { brief: OTHER_BRIEF }, { brief: BRIEF, new: true }]) {
      const second = await post(h, body);
      expect(second.status, JSON.stringify(body)).toBe(409);
      expect(second.body.error.code).toBe('IMPLEMENTATION_RUNNING');
    }
    // Only the first loop runs; no second file appeared.
    expect(h.runs).toHaveLength(1);
    expect(fs.readdirSync(path.join(h.root, '.claude4spec', 'implementations'))).toEqual([`${ID}.json`]);

    planner.open();
    expect(await h.runs[0]).toEqual({ state: 'done' });
    // Once it stopped, a start is accepted again.
    expect((await post(h, { brief: OTHER_BRIEF })).status).toBe(202);
    await h.runs[1];
  });

  it('[ac:ac-start-dla-briefu-z-projektu-specyfika] a start for a brief of a spec project not confirmed on this machine answers 422 SPEC_PROJECT_NOT_CONFIRMED', async () => {
    // The production port over M64's gate: the spec project is declared and in
    // the workspace, but the code project holds no consent for it.
    const reads: SpecProjectReadsDeps = {
      currentProjectId: 'code',
      readSpecProjects: () => [BRIEF.projectId],
      workspaceProjects: () => [{ id: BRIEF.projectId }],
      states: () => new Map([[BRIEF.projectId, 'ready' as const]]),
      readyName: () => 'App spec',
      capabilitiesOfCopy: () => null,
      confirmedSpecProjects: () => [],
      currentPath: () => '/specs/app-spec',
      withReleasedSource: async () => {
        throw new Error('the gate must refuse before any read of the spec project');
      },
    };
    const h = harness({ spec: specProjectPort(reads) });
    const res = await post(h, { brief: BRIEF });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('SPEC_PROJECT_NOT_CONFIRMED');
    expect(fs.existsSync(path.join(h.root, '.claude4spec'))).toBe(false);
    expect(h.runs).toEqual([]);
  });

  it('[ac:ac-odpowiedz-na-waiting-trafia-do-dzienn] an answer to `waiting` sent as `{ id, answer }` enters `decisions` with answeredBy: user, and `waiting` is gone', async () => {
    const h = harness({ plan: unitPlan(['u1', 'u2']), settings: { gates: 'unit' } });
    await runToEnd(h);
    const waiting = readImplementationFile(h.impl, ID)!.waiting!;
    expect(waiting).toMatchObject({ reason: 'gate', at: { wave: 'w1', unit: 'u1' } });

    const res = await post(h, { id: ID, answer: 'Kontynuuj bez zmiany zakresu' });
    expect(res.status).toBe(202);
    // Already at the 202: the loop, holding the lock, wrote the decision and took `waiting` off.
    const answered = readImplementationFile(h.impl, ID)!;
    expect(answered.waiting).toBeNull();
    expect(answered.decisions).toEqual([
      {
        at: waiting.at,
        reason: 'gate',
        question: waiting.question,
        answer: 'Kontynuuj bez zmiany zakresu',
        answeredAt: '2026-11-25T10:00:00.000Z',
        answeredBy: ANSWERED_BY_USER,
      },
    ]);
    expect(ANSWERED_BY_USER).toBe('user');

    expect(await h.runs[1]).toEqual({ state: 'done' });
    // The detail reads it back, with no `waiting`.
    const detail = (await request(h.app).get(`/api/implementations/${ID}`)).body.data as ImplementationDetail;
    expect(detail.waiting).toBeNull();
    expect(detail.decisions.map((d) => [d.answer, d.answeredBy])).toEqual([['Kontynuuj bez zmiany zakresu', 'user']]);
  });
});

// ── GET ──────────────────────────────────────────────────────────────────────

describe('GET /api/implementations', () => {
  it('[entity:get-api-implementations] lists the implementations of the working tree: id, brief { projectId, path }, the computed state and the committed / all unit counts', async () => {
    const h = harness({ plan: unitPlan(['u1', 'u2']), settings: { gates: 'unit' } });
    const empty = await request(h.app).get('/api/implementations');
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ data: [], total: 0, dirIgnored: false, unignoreLine: '!.claude4spec/implementations/', runs: [] });

    await runToEnd(h);
    const res = await request(h.app).get('/api/implementations');
    expect(res.status).toBe(200);
    const rows = res.body.data as ImplementationListRow[];
    expect(res.body.total).toBe(1);
    expect(rows).toEqual([
      { id: ID, brief: { projectId: BRIEF.projectId, path: BRIEF.path }, state: 'waiting', committedUnits: 1, totalUnits: 2 },
    ]);

    await runToEnd(h, { id: ID, answer: 'go on' });
    const done = (await request(h.app).get('/api/implementations')).body.data as ImplementationListRow[];
    expect(done[0]).toMatchObject({ state: 'done', committedUnits: 2, totalUnits: 2 });
  });

  it('[entity:get-api-implementations] `running` while the loop holds the lock; the layer window `limit`/`offset` applies and a bad one is 400 VALIDATION', async () => {
    const planner = hold();
    const h = harness({
      roles: {
        planner: async (c) => {
          await planner.wait;
          c.submit({ role: 'planner', waves: unitPlan(['u1']) });
        },
      },
    });
    await post(h, { brief: BRIEF });
    const running = (await request(h.app).get('/api/implementations')).body.data as ImplementationListRow[];
    expect(running).toEqual([{ id: ID, brief: BRIEF, state: 'running', committedUnits: 0, totalUnits: 0 }]);
    planner.open();
    await h.runs[0];
    await runToEnd(h, { brief: OTHER_BRIEF });

    const page = await request(h.app).get('/api/implementations').query({ limit: '1', offset: '1' });
    expect(page.status).toBe(200);
    expect(page.body.total).toBe(2);
    expect((page.body.data as ImplementationListRow[]).map((r) => r.id)).toEqual(['2-1-103-to-2-1-104']);
    for (const query of [{ limit: '0' }, { limit: '201' }, { offset: '-1' }, { limit: 'x' }]) {
      const bad = await request(h.app).get('/api/implementations').query(query);
      expect(bad.status, JSON.stringify(query)).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION');
    }
  });
});

describe('GET /api/implementations carries the Runs implementing this project\'s briefs (2.1.109, M65 4e4yjrq8)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  const RUN_A = '01jimpla000000000000000000';
  const RUN_B = '01jimplb000000000000000000';
  const RUN_GONE = '01jimplc000000000000000000';
  const RUN_OTHER_PROJECT = '01jimpld000000000000000000';
  const RUN_PLAN = '01jimple000000000000000000';

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(runnerHost('a', await stub.listen()));
    fx.hosts.push(runnerHost('b', await deadUrl()));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  /** The router as the project context wires it: the registry and the in-process `get_run`. */
  function appWithRuns(h: Harness, homeless = false, finalStates?: Map<string, ImplementationRunState>) {
    const readDeps = fx.readDeps({ homeless });
    const app = express();
    app.use(
      '/api/implementations',
      implementationsRouter({
        codeRoot: h.root,
        implementations: h.impl,
        start: async () => {
          throw new Error('not used');
        },
        state: (file) => implementationState(file, 'code', h.locks),
        runs: () =>
          listImplementationRuns({
            projectId: 'code',
            workspace: readDeps.workspace,
            registry: readDeps.registry,
            hosts: readDeps.hosts,
            read: (runId) => getRunState(readDeps, { runId }),
            ...(finalStates ? { finalStates } : {}),
          }),
      }),
    );
    return app;
  }

  it('[entity:get-api-implementations] [ac:ac-badge-briefu-z-runem-implementacji-po] beside the rows, `runs`: every Run with a brief whose project is this project, with runId, brief, host and the state read from its host in process; a Run of another project and a plan Run are not listed', async () => {
    const h = harness();
    await runToEnd(h);
    fx.registry.insert({ runId: RUN_A, hostId: 'h_a', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    fx.registry.insert({ runId: RUN_OTHER_PROJECT, hostId: 'h_a', projectId: 'docs', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    fx.registry.insert({ runId: RUN_PLAN, hostId: 'h_a', threadId: 't1', threadProjectId: 'code', projectId: 'code', planPath: 'p1.md' });
    stub.reply = (req) => ({ status: 200, body: { runId: req.url.split('/').pop(), state: 'running' } });

    const res = await request(appWithRuns(h)).get('/api/implementations');
    expect(res.status).toBe(200);
    expect((res.body.data as ImplementationListRow[]).map((r) => r.id)).toEqual([ID]);
    const runs = res.body.runs as ImplementationRunRow[];
    expect(runs).toEqual([
      {
        runId: RUN_A,
        brief: { projectId: 'app-spec', path: 'b1.md' },
        host: { hostId: 'h_a', id: 'a', name: 'name-a' },
        state: 'running',
        createdAt: expect.any(String),
      },
    ]);
    // The state comes from the in-process read of the Run on its host — one GET per listed Run.
    expect(stub.requests.map((r) => [r.method, r.url])).toEqual([['GET', `/runs/${RUN_A}`]]);

    // A finished Run carries its outcome, before its result comes back to the code.
    stub.reply = (req) => ({ status: 200, body: { runId: req.url.split('/').pop(), state: 'finished', outcome: 'done' } });
    const finished = (await request(appWithRuns(h)).get('/api/implementations')).body.runs as ImplementationRunRow[];
    expect(finished[0]).toMatchObject({ runId: RUN_A, state: 'finished', outcome: 'done' });
  });

  it('[entity:get-api-implementations] a host that does not answer, or is no longer known, gives its Run the unknown state — never a refusal of the list', async () => {
    const h = harness();
    fx.registry.insert({ runId: RUN_A, hostId: 'h_a', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    fx.registry.insert({ runId: RUN_B, hostId: 'h_b', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b2.md' });
    fx.registry.insert({ runId: RUN_GONE, hostId: 'h_gone', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b3.md' });
    stub.reply = (req) => ({ status: 200, body: { runId: req.url.split('/').pop(), state: 'queued' } });

    const res = await request(appWithRuns(h)).get('/api/implementations');
    expect(res.status).toBe(200);
    const runs = [...(res.body.runs as ImplementationRunRow[])].sort((x, y) => x.runId.localeCompare(y.runId));
    expect(runs.map((r) => [r.runId, r.brief.path, r.host, r.state])).toEqual([
      [RUN_A, 'b1.md', { hostId: 'h_a', id: 'a', name: 'name-a' }, 'queued'],
      [RUN_B, 'b2.md', { hostId: 'h_b', id: 'b', name: 'name-b' }, IMPLEMENTATION_RUN_STATE_UNKNOWN],
      [RUN_GONE, 'b3.md', { hostId: 'h_gone', id: null, name: null }, IMPLEMENTATION_RUN_STATE_UNKNOWN],
    ]);
  });

  it('[entity:get-api-implementations] a Run seen in a final state is not asked about again: its state is kept across list reads', async () => {
    const h = harness();
    fx.registry.insert({ runId: RUN_A, hostId: 'h_a', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    stub.reply = (req) => ({ status: 200, body: { runId: req.url.split('/').pop(), state: 'finished', outcome: 'done' } });
    const finalStates = new Map<string, ImplementationRunState>();

    const first = (await request(appWithRuns(h, false, finalStates)).get('/api/implementations')).body.runs as ImplementationRunRow[];
    expect(first[0]).toMatchObject({ runId: RUN_A, state: 'finished', outcome: 'done' });
    expect(stub.requests).toHaveLength(1);

    const second = (await request(appWithRuns(h, false, finalStates)).get('/api/implementations')).body.runs as ImplementationRunRow[];
    expect(second[0]).toMatchObject({ runId: RUN_A, state: 'finished', outcome: 'done' });
    expect(stub.requests).toHaveLength(1);
  });

  it('[entity:get-api-implementations] without a workspace home (no Runs registry) and without the `runs` dependency the list answers with `runs: []`', async () => {
    const h = harness();
    fx.registry.insert({ runId: RUN_A, hostId: 'h_a', projectId: 'code', briefProjectId: 'app-spec', briefPath: 'b1.md' });
    const homeless = await request(appWithRuns(h, true)).get('/api/implementations');
    expect(homeless.status).toBe(200);
    expect(homeless.body.runs).toEqual([]);
    expect(stub.requests).toEqual([]);
    expect((await request(h.app).get('/api/implementations')).body.runs).toEqual([]);
  });
});

describe('GET /api/implementations with a stray name and a corrupt file (rev-0001)', () => {
  it('[entity:get-api-implementations] a `*.json` whose name is not an id is not listed and a file without the shape is left out: the list still answers 200 with every good implementation', async () => {
    const h = harness();
    await runToEnd(h);
    const dir = h.impl.dir;
    fs.writeFileSync(path.join(dir, 'notes v2.json'), '{}\n');
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json\n');
    fs.writeFileSync(path.join(dir, 'wrong-shape.json'), JSON.stringify({ id: 'wrong-shape', waves: 'x' }));

    const res = await request(h.app).get('/api/implementations');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect((res.body.data as ImplementationListRow[]).map((r) => [r.id, r.state])).toEqual([[ID, 'done']]);

    // The corrupt file's own detail still says what is wrong with it.
    const broken = await request(h.app).get('/api/implementations/broken');
    expect(broken.status).toBe(500);
    expect(broken.body.error.code).toBe('IMPLEMENTATION_FILE_INVALID');
  });
});

describe('GET /api/implementations/:id', () => {
  it('[entity:get-api-implementations-id] the detail: waves, units, portions, statuses, `waiting`, `decisions`, the computed state, and for every committed unit the sha found by its trailers', async () => {
    const h = harness({ plan: unitPlan(['u1', 'u2']), settings: { gates: 'unit' } });
    await runToEnd(h);
    const res = await request(h.app).get(`/api/implementations/${ID}`);
    expect(res.status).toBe(200);
    const detail = res.body.data as ImplementationDetail;
    const file = readImplementationFile(h.impl, ID)!;
    expect(detail.id).toBe(ID);
    expect(detail.state).toBe('waiting');
    expect(detail.brief).toEqual(file.brief);
    expect(detail.settings).toEqual(file.settings);
    expect(detail.waiting).toEqual(file.waiting);
    expect(detail.decisions).toEqual([]);
    expect(detail.waves.map((w) => w.id)).toEqual(['w1']);
    const [u1, u2] = detail.waves[0]!.units;
    expect([u1!.id, u1!.status, u2!.id, u2!.status]).toEqual(['u1', 'committed', 'u2', 'pending']);
    expect(u1!.portions).toEqual(file.waves[0]!.units[0]!.portions);

    // The sha is the commit carrying C4s-Implementation: <id> and C4s-Unit: u1.
    const sha = git(h.root, 'log', '--format=%H', '--grep=^C4s-Unit: u1$', 'HEAD').trim();
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(git(h.root, 'log', '-1', '--format=%B', sha)).toContain(`C4s-Implementation: ${ID}`);
    expect(u1!.commitSha).toBe(sha);
    expect(u2!.commitSha).toBeNull();
    // The file itself holds no sha.
    expect(fs.readFileSync(implementationAbsPath(h.impl, ID), 'utf8')).not.toContain(sha);
  });

  it('[entity:get-api-implementations-id] 2.1.109 — `report` (the final report) is there when the state is not `running`, and absent while the loop runs', async () => {
    const planner = hold();
    const h = harness({
      plan: unitPlan(['u1', 'u2']),
      settings: { gates: 'unit' },
      roles: {
        planner: async (c) => {
          await planner.wait;
          c.submit({ role: 'planner', waves: unitPlan(['u1', 'u2']) });
        },
      },
    });
    await post(h, { brief: BRIEF });
    const running = (await request(h.app).get(`/api/implementations/${ID}`)).body.data as ImplementationDetail;
    expect(running.state).toBe('running');
    expect(running).not.toHaveProperty('report');
    planner.open();
    await h.runs[0];

    const waiting = (await request(h.app).get(`/api/implementations/${ID}`)).body.data as ImplementationDetail;
    expect(waiting.state).toBe('waiting');
    const u1Sha = git(h.root, 'log', '--format=%H', '--grep=^C4s-Unit: u1$', 'HEAD').trim();
    expect(waiting.report).toEqual({
      outcome: 'partial',
      summary: expect.stringContaining(waiting.waiting!.question),
      commits: [u1Sha],
      decisions: [],
      conflicts: [],
    });

    await runToEnd(h, { id: ID, answer: 'go on' });
    const done = (await request(h.app).get(`/api/implementations/${ID}`)).body.data as ImplementationDetail;
    expect(done.state).toBe('done');
    expect(done.report!.outcome).toBe('done');
    expect(done.report!.commits).toHaveLength(2);
    expect(done.report!.commits[0]).toBe(u1Sha);
  });

  it('[entity:get-api-implementations-id] 2.1.109 — the report of an implementation whose last run stopped on an error is `failed` through the loop\'s `report`; without it, `interrupted` is `partial`', async () => {
    let fail = true;
    const h = harness({
      roles: {
        builder: (c) => {
          if (fail) throw new Error('server stopped');
          writeUnitCode(c);
          c.submit({ role: 'builder', status: 'finished', deviations: [] });
        },
      },
    });
    const first = await runToEnd(h);
    expect(first.end.state).toBe('interrupted');
    // The harness router has no `report` dep: the report follows from the state alone.
    const plain = (await request(h.app).get(`/api/implementations/${ID}`)).body.data as ImplementationDetail;
    expect(plain.state).toBe('interrupted');
    expect(plain.report!.outcome).toBe('partial');

    // A router wired as the project context wires it: the loop's `finalReport` over its memory.
    const memory = new ImplementationLoopMemory();
    memory.failures.set(`code/${ID}`, 'server stopped');
    const app = express();
    app.use(
      '/api/implementations',
      implementationsRouter({
        codeRoot: h.root,
        implementations: h.impl,
        start: async () => {
          throw new Error('not used');
        },
        state: (file) => implementationState(file, 'code', h.locks),
        report: (file, state, shas) => finalReport('code', file, state, shas, memory),
      }),
    );
    const failed = (await request(app).get(`/api/implementations/${ID}`)).body.data as ImplementationDetail;
    expect(failed.report).toMatchObject({ outcome: 'failed', summary: expect.stringContaining('server stopped'), conflicts: [] });
    fail = false;
  });

  it('[entity:get-api-implementations-id] 404 IMPLEMENTATION_NOT_FOUND for an unknown id and for an id that is not a file name', async () => {
    const h = harness();
    // A lone `..` segment never reaches the route: the client's URL parser resolves
    // `/api/implementations/..` to `/api/` (a dot segment), so the traversal case is
    // sent as one encoded segment, `..%2Fx`, which the route decodes to `../x`.
    for (const id of ['nope', '../x', 'a/b', 'a..b']) {
      const res = await request(h.app).get(`/api/implementations/${encodeURIComponent(id)}`);
      expect(res.status, id).toBe(404);
      expect(res.body.error.code).toBe('IMPLEMENTATION_NOT_FOUND');
    }
  });
});

describe('the reads take the root of the `implementations` kind (2.1.107, M65 on2dufms)', () => {
  it('[section:on2dufms] [entity:get-api-implementations] [entity:get-api-implementations-id] the list and the detail read the files from the resolved root wherever it lies — not from `<code root>/.claude4spec/implementations` — and `dirIgnored` asks git about that root', async () => {
    const elsewhere = (root: string): ImplementationsRoot => ({ rootId: 'impl-elsewhere', dir: path.join(root, 'records', 'impl') });
    const h = harness({ impl: elsewhere });
    await runToEnd(h);
    expect(fs.existsSync(path.join(h.root, '.claude4spec'))).toBe(false);
    expect(fs.readdirSync(h.impl.dir)).toEqual([`${ID}.json`]);

    const list = await request(h.app).get('/api/implementations');
    expect(list.status).toBe(200);
    expect((list.body.data as ImplementationListRow[]).map((r) => [r.id, r.state])).toEqual([[ID, 'done']]);
    expect(list.body.dirIgnored).toBe(false);
    const detail = await request(h.app).get(`/api/implementations/${ID}`);
    expect(detail.status).toBe(200);
    expect((detail.body.data as ImplementationDetail).id).toBe(ID);

    // A file at the old place is no implementation of this project.
    fs.mkdirSync(path.join(h.root, '.claude4spec', 'implementations'), { recursive: true });
    fs.copyFileSync(implementationAbsPath(h.impl, ID), path.join(h.root, '.claude4spec', 'implementations', 'stray.json'));
    expect((await request(h.app).get('/api/implementations')).body.total).toBe(1);
    expect((await request(h.app).get('/api/implementations/stray')).status).toBe(404);

    // Git ignoring the old place says nothing about the root; ignoring the root's directory does.
    const ignoredOld = harness({ root: makeRepo('.claude4spec/\n'), impl: elsewhere });
    expect((await request(ignoredOld.app).get('/api/implementations')).body.dirIgnored).toBe(false);
    const ignoredRoot = harness({ root: makeRepo('records/\n'), impl: elsewhere });
    expect((await request(ignoredRoot.app).get('/api/implementations')).body.dirIgnored).toBe(true);
  });
});

// ── the mount (completes implementation-data: the routes depend on `code-write`) ──

describe('/api/implementations is mounted only where M65 is (code-write)', () => {
  let codebase: PluginTestApp;
  let spec: PluginTestApp;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    codebase = await createPluginTestApp([], {
      projectType: 'codebase',
      beforeBuild: (cwd) => {
        git(cwd, 'init', '-q');
        fs.writeFileSync(path.join(cwd, '.gitignore'), 'node_modules/\n');
      },
    });
    spec = await createPluginTestApp([]);
  }, 120_000);

  afterAll(async () => {
    await codebase?.cleanup();
    await spec?.cleanup();
  });

  it('[entity:get-api-implementations] a Codebase project (code-write) answers GET /api/implementations; a spec project has no such route', async () => {
    const ok = await request(codebase.app).get(`${codebase.baseUrl}/implementations`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ data: [], total: 0, dirIgnored: false, unignoreLine: '!.claude4spec/implementations/', runs: [] });

    const absent = await request(spec.app).get(`${spec.baseUrl}/implementations`);
    expect(absent.status).toBe(404);
    const absentPost = await request(spec.app).post(`${spec.baseUrl}/implementations`).send({ brief: BRIEF });
    expect(absentPost.status).toBe(404);
  });
});
