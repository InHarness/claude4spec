/**
 * 2.2.43 — M66 "Kolejka startów" (`be15nmos`, `yevhwzus`, `35o2s4hr`, `brh9rhj1`;
 * L10 `stke4n4t`): the admission of a start at a busy repository.
 *
 * The admission runs over temporary git repositories and the start-queue
 * store over an in-memory workspace DB and in-memory slot DBs. The repository
 * is busy when its loop lock is held OR its queue has a live entry; with
 * `queue` the start becomes an entry at the end of the repository queue
 * (`deferred: { ahead }`, no start commit, no run file), without it
 * `409 WORKFLOW_RUNNING`. A live entry of the run refuses
 * `409 WORKFLOW_RUN_DEFERRED` before the lock; a run holding the lock with no
 * live entry refuses `409 WORKFLOW_RUNNING`, also with `queue`. A loop in a
 * Remote Run container never queues.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { GitCommitResult } from '../../shared/git.js';
import { TRAILER_STEP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { WorkflowRunQueue } from './run-queue.js';
import { WorkflowRunDispatch, WorkflowRunDispatchIndex } from './run-dispatch.js';
import { loopLockHolder, resetLoopLocksForTests, tryTakeLoopLock, tryTakeLoopLockForHead } from './run-state.js';
import {
  admitOrQueueWorkflowStart,
  admitWorkflowStart,
  WorkflowStartQueued,
  WorkflowStartRefusalError,
  type DeferredWorkflowStart,
  type WorkflowStartDeps,
  type WorkflowStartProject,
  type WorkflowStartRequest,
} from './start.js';
import { TEST_WORKFLOW_RELEASE, TEST_WORKFLOW_RELEASE_SHA, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const PROJECT_DIR = 'app';
const RUN_ID = 'b';
const INPUT = { kind: 'brief', projectId: 'app', path: 'b.md' };

const role = (name: string, kind: WorkflowRole['kind']): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: null,
});

const DECL: WorkflowDeclaration = {
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: null, gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

let tmp: string;
/** The commit repository of project `app`. */
let repo: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function initRepo(dir: string, projectDir: string): void {
  fs.mkdirSync(path.join(dir, projectDir, RUNS_DIR), { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, projectDir, 'README.md'), '# project\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
}

function head(dir: string): string {
  return git(dir, 'rev-parse', 'HEAD').trim();
}

function rootsOf(): WorkflowStartProject['roots'] {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  return {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
}

const commitProject = () =>
  vi.fn(async (): Promise<GitCommitResult> => ({ status: 'nothing-to-commit' }));

function project(over: Partial<WorkflowStartProject> = {}): WorkflowStartProject {
  return {
    projectId: 'app',
    projectDir: path.join(repo, PROJECT_DIR),
    roots: rootsOf(),
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? repo : null),
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL]),
    commitProject: commitProject(),
    ...over,
  };
}

interface QueueHarness {
  queue: WorkflowRunQueue;
  ws: Database.Database;
  slot: (projectId: string) => Database.Database;
}

function queueHarness(roots: () => Record<string, string>): QueueHarness {
  const ws = new Database(':memory:');
  runWorkspaceMigrations(ws);
  const slots = new Map<string, Database.Database>();
  const slot = (projectId: string): Database.Database => {
    let d = slots.get(projectId);
    if (!d) {
      d = new Database(':memory:');
      d.pragma('foreign_keys = ON');
      runMigrations(d);
      slots.set(projectId, d);
    }
    return d;
  };
  const queue = new WorkflowRunQueue({
    workspaceDb: () => ws,
    projectDb: slot,
    repoRootOf: (id) => roots()[id] ?? null,
  });
  return { queue, ws, slot };
}

let h: QueueHarness;

const deps = (over: Partial<WorkflowStartDeps> = {}): WorkflowStartDeps => ({
  registry: new Map([[DECL.workflow.name, DECL]]),
  queue: { store: h.queue },
  ...over,
});

const NEW = (over: Partial<Extract<WorkflowStartRequest, { kind: 'new' }>> = {}): WorkflowStartRequest => ({
  kind: 'new',
  workflowProject: DECL.workflow.name,
  input: INPUT,
  ...over,
});

/** A live entry of another run of the repository, admitted directly in the store. */
function queuedElsewhere(runId = 'x'): number {
  return h.queue.admit({ runProjectId: 'app', runId, kind: 'start', workflowProjectId: DECL.workflow.name, payload: { input: INPUT, createdBy: 'user' } }).id;
}

/** The run file of `RUN_ID`, committed, as an `interrupted` run. */
function existingRun(): void {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflowProject: DECL.workflow.name,
    source: { release: TEST_WORKFLOW_RELEASE, releaseSha: TEST_WORKFLOW_RELEASE_SHA },
    input: { ...INPUT, kind: 'briefs' },
    createdBy: 'user',
    baseSha: head(repo),
    settings: {},
  });
  writeWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(repo, PROJECT_DIR, RUNS_DIR) }, file);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'run file', '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: plan`);
}

async function refusalOf(p: Promise<unknown>): Promise<WorkflowStartRefusalError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(WorkflowStartRefusalError);
  return err as WorkflowStartRefusalError;
}

function runFileExists(id = RUN_ID): boolean {
  return readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(repo, PROJECT_DIR, RUNS_DIR) }, id) !== null;
}

beforeEach(() => {
  resetLoopLocksForTests();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-start-queue-')));
  repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  initRepo(repo, PROJECT_DIR);
  h = queueHarness(() => ({ app: repo }));
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('admission at a busy repository (M66 yevhwzus)', () => {
  it('[ac:ac-start-przy-trwajacym-przebiegu-w-tym] a start without `queue` while the loop lock is taken refuses 409 WORKFLOW_RUNNING and queues nothing', async () => {
    tryTakeLoopLock(repo, 'other');
    const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW(), deps()));
    expect(err.code).toBe('WORKFLOW_RUNNING');
    expect(err.status).toBe(409);
    expect(h.queue.liveEntries()).toEqual([]);
    expect(loopLockHolder(repo)).toBe('other');
  });

  it('[section:yevhwzus] a start with `queue` while the lock is taken is an entry at the end of the queue: deferred { ahead }, the payload written, no lock, no start commit, no run file', async () => {
    tryTakeLoopLock(repo, 'other');
    const p = project();
    const first = (await admitOrQueueWorkflowStart(p, NEW({ queue: true, settings: {} }), deps())) as DeferredWorkflowStart;
    expect(first).toMatchObject({ id: RUN_ID, kind: 'start', start: 'new', deferred: { ahead: 0 } });
    expect(h.queue.liveEntryOf('app', RUN_ID)).toMatchObject({ id: first.entryId, kind: 'start', workflowProjectId: DECL.workflow.name });
    expect(h.queue.payloadOf('app', RUN_ID)).toMatchObject({ input: INPUT, settings: {}, draft: false, releaseSha: null, createdBy: 'user' });
    expect(p.commitProject).not.toHaveBeenCalled();
    expect(runFileExists()).toBe(false);
    expect(loopLockHolder(repo)).toBe('other');

    const second = (await admitOrQueueWorkflowStart(p, NEW({ queue: true, input: { ...INPUT, path: 'c.md' } }), deps())) as DeferredWorkflowStart;
    expect(second).toMatchObject({ id: 'c', deferred: { ahead: 1 } });
    expect(h.queue.repositoryQueue(repo).map((e) => e.runId)).toEqual([RUN_ID, 'c']);
  });

  it('[section:yevhwzus] admitWorkflowStart throws WorkflowStartQueued carrying the deferred start, not a refusal', async () => {
    tryTakeLoopLock(repo, 'other');
    const err = await admitWorkflowStart(project(), NEW({ queue: true }), deps()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(WorkflowStartQueued);
    expect((err as WorkflowStartQueued).queued).toMatchObject({ id: RUN_ID, deferred: { ahead: 0 } });
  });

  it('[ac:ac-start-z-polem-queue-przy-wolnej-bloka] a start with `queue` at a free lock and a non-empty queue goes to the end of the queue', async () => {
    queuedElsewhere('x');
    const queued = (await admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps())) as DeferredWorkflowStart;
    expect(queued.deferred).toEqual({ ahead: 1 });
    expect(h.queue.repositoryQueue(repo).map((e) => e.runId)).toEqual(['x', RUN_ID]);
    expect(loopLockHolder(repo)).toBeNull();
  });

  it('[ac:ac-start-bez-pola-queue-przy-wolnej-blok] a start without `queue` at a free lock and a non-empty queue refuses 409 WORKFLOW_RUNNING', async () => {
    queuedElsewhere('x');
    const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW(), deps()));
    expect(err.code).toBe('WORKFLOW_RUNNING');
    expect(h.queue.repositoryQueue(repo).map((e) => e.runId)).toEqual(['x']);
    expect(loopLockHolder(repo)).toBeNull();
  });

  it('a free lock and an empty queue take the lock, with or without `queue`', async () => {
    const admitted = await admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps());
    expect('deferred' in admitted).toBe(false);
    expect(loopLockHolder(repo)).toBe(RUN_ID);
    expect(h.queue.liveEntries()).toEqual([]);
  });

  it('[ac:ac-drugie-przyjecie-dla-przebiegu-z-zywa] a second admission for a run with a live entry refuses 409 WORKFLOW_RUN_DEFERRED, with or without `queue`, and writes no second entry', async () => {
    tryTakeLoopLock(repo, 'other');
    await admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps());
    for (const queue of [true, false]) {
      const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW({ queue }), deps()));
      expect(err.code).toBe('WORKFLOW_RUN_DEFERRED');
      expect(err.status).toBe(409);
    }
    expect(h.queue.liveEntries()).toHaveLength(1);
  });

  it('[ac:ac-drugie-przyjecie-dla-przebiegu-z-zywa] a queued resume of a run with a file refuses a second resume or answer WORKFLOW_RUN_DEFERRED, also at a free lock', async () => {
    existingRun();
    tryTakeLoopLock(repo, 'other');
    const queued = (await admitOrQueueWorkflowStart(project(), { kind: 'resume', id: RUN_ID, queue: true }, deps())) as DeferredWorkflowStart;
    expect(queued).toMatchObject({ kind: 'resume', start: 'resume' });
    expect(h.queue.liveEntryOf('app', RUN_ID)?.workflowProjectId).toBeNull();
    resetLoopLocksForTests();
    const err = await refusalOf(admitOrQueueWorkflowStart(project(), { kind: 'resume', id: RUN_ID, queue: true }, deps()));
    expect(err.code).toBe('WORKFLOW_RUN_DEFERRED');
    expect(loopLockHolder(repo)).toBeNull();
  });

  it('[ac:ac-start-przebiegu-ktory-trzyma-blokade] a start of the run that holds the loop lock with no live entry refuses 409 WORKFLOW_RUNNING, also with `queue`, and is never queued', async () => {
    existingRun();
    tryTakeLoopLock(repo, RUN_ID);
    for (const request of [
      { kind: 'resume', id: RUN_ID, queue: true },
      { kind: 'resume', id: RUN_ID, answer: 'yes', answeredBy: 'agent', queue: true },
      NEW({ queue: true }),
    ] as WorkflowStartRequest[]) {
      const err = await refusalOf(admitOrQueueWorkflowStart(project(), request, deps()));
      expect(err.code).toBe('WORKFLOW_RUNNING');
    }
    expect(h.queue.liveEntries()).toEqual([]);
    expect(loopLockHolder(repo)).toBe(RUN_ID);
  });

  it('[ac:ac-start-dla-glowy-w-trakcie-wyjecia-kto] a start for the head in dequeue that holds the lock refuses 409 WORKFLOW_RUN_DEFERRED, not WORKFLOW_RUNNING', async () => {
    const entryId = h.queue.admit({
      runProjectId: 'app',
      runId: RUN_ID,
      kind: 'start',
      workflowProjectId: DECL.workflow.name,
      payload: { input: INPUT, createdBy: 'user' },
    }).id;
    expect(tryTakeLoopLockForHead(repo, { runId: RUN_ID, entryId })).toBe(true);
    for (const queue of [true, false]) {
      const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW({ queue }), deps()));
      expect(err.code).toBe('WORKFLOW_RUN_DEFERRED');
    }
    // Also with no queue store at hand: the marker of the head in dequeue decides.
    const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps({ queue: null })));
    expect(err.code).toBe('WORKFLOW_RUN_DEFERRED');
    expect(h.queue.liveEntries()).toHaveLength(1);
  });

  it('[ac:ac-drugi-start-w-petli-w-kontenerze-remo] in a Remote Run container a second start at a taken lock refuses 409 WORKFLOW_RUNNING, also with `queue`', async () => {
    tryTakeLoopLock(repo, 'other');
    const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps({ remoteRun: true })));
    expect(err.code).toBe('WORKFLOW_RUNNING');
    expect(h.queue.liveEntries()).toEqual([]);
  });

  it('[section:be15nmos] a draft start is queued as a start from a release is, keeping `draft` in the payload', async () => {
    tryTakeLoopLock(repo, 'other');
    const queued = (await admitOrQueueWorkflowStart(project(), NEW({ queue: true, draft: true }), deps())) as DeferredWorkflowStart;
    expect(queued).toMatchObject({ kind: 'start', deferred: { ahead: 0 } });
    expect(h.queue.payloadOf('app', RUN_ID)?.draft).toBe(true);
  });

  it('[section:yevhwzus] the refusals independent of the lock fall before it, also at a busy repository with `queue`', async () => {
    tryTakeLoopLock(repo, 'other');
    const unknown = await refusalOf(admitOrQueueWorkflowStart(project(), { kind: 'resume', id: 'nope', queue: true }, deps()));
    expect(unknown.code).toBe('WORKFLOW_RUN_NOT_FOUND');
    const notDispatched = await refusalOf(
      admitOrQueueWorkflowStart(
        project(),
        NEW({ queue: true }),
        deps({
          checkAdmission: () => {
            throw new WorkflowStartRefusalError('WORKFLOW_RUN_NOT_DISPATCHED', 409, 'not dispatched from here');
          },
        }),
      ),
    );
    expect(notDispatched.code).toBe('WORKFLOW_RUN_NOT_DISPATCHED');
    const withoutQueue = await refusalOf(
      admitOrQueueWorkflowStart(
        project(),
        NEW(),
        deps({
          checkAdmission: () => {
            throw new WorkflowStartRefusalError('WORKFLOW_RUN_NOT_DISPATCHED', 409, 'not dispatched from here');
          },
        }),
      ),
    );
    expect(withoutQueue.code).toBe('WORKFLOW_RUN_NOT_DISPATCHED');
    expect(h.queue.liveEntries()).toEqual([]);
  });

  it('[section:yevhwzus] the dispatch index row of a queued new start is written in the same step, after the entry; a failed write removes the entry', async () => {
    tryTakeLoopLock(repo, 'other');
    const index = new WorkflowRunDispatchIndex(() => h.ws);
    const seen: string[] = [];
    await admitOrQueueWorkflowStart(
      project(),
      NEW({ queue: true }),
      deps({
        queue: {
          store: h.queue,
          onQueued: (q) => {
            seen.push(`${q.id}:${h.queue.liveEntryOf('app', q.id)?.id === q.entryId}`);
            index.recordDispatch('app', q.id, { project: 'spec', threadId: 't-1' });
          },
        },
      }),
    );
    expect(seen).toEqual([`${RUN_ID}:true`]);
    expect(index.get('app', RUN_ID)).toMatchObject({ dispatcherProjectId: 'spec', startSeq: 1, closedAt: null });

    const failing = await admitOrQueueWorkflowStart(
      project(),
      NEW({ queue: true, input: { ...INPUT, path: 'c.md' } }),
      deps({
        queue: {
          store: h.queue,
          onQueued: () => {
            throw new Error('index down');
          },
        },
      }),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(failing).toBeInstanceOf(Error);
    expect(h.queue.liveEntryOf('app', 'c')).toBeNull();
    expect(h.queue.payloadOf('app', 'c')).toBeNull();
  });
});

describe('run ids at admission, reserved by live entries (M66 pr0fkjmd, brh9rhj1)', () => {
  /** A `not-started` trace of `RUN_ID`: a new start's entry refused at dequeue. */
  function notStartedTrace(): number {
    const id = h.queue.admit({ runProjectId: 'app', runId: RUN_ID, kind: 'start', workflowProjectId: DECL.workflow.name, payload: { input: INPUT, createdBy: 'user' } }).id;
    h.queue.markExit(id, 'refused', { code: 'WORKFLOW_NOT_RELEASED', message: 'gone' });
    return id;
  }

  it('[ac:ac-start-bez-new-wejscia-ktorego-ostatni] a start without `new` of an input whose run is a live entry refuses 409 WORKFLOW_RUN_DEFERRED with that id and place, writing no second entry and resuming nothing', async () => {
    tryTakeLoopLock(repo, 'other');
    queuedElsewhere('x');
    const queued = (await admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps())) as DeferredWorkflowStart;
    expect(queued).toMatchObject({ id: RUN_ID, deferred: { ahead: 1 } });
    for (const queue of [true, false]) {
      const p = project();
      const err = await refusalOf(admitOrQueueWorkflowStart(p, NEW({ queue }), deps()));
      expect(err.code).toBe('WORKFLOW_RUN_DEFERRED');
      expect(err.status).toBe(409);
      expect(err.deferred).toEqual({ id: RUN_ID, ahead: 1 });
      expect(err.message).toContain(RUN_ID);
      expect(p.commitProject).not.toHaveBeenCalled();
    }
    expect(h.queue.repositoryQueue(repo).map((e) => e.runId)).toEqual(['x', RUN_ID]);
    expect(runFileExists()).toBe(false);
  });

  it('[ac:ac-start-bez-new-wejscia-ktorego-ostatni-2] a start without `new` of an input whose run is a `not-started` trace is a new start with the same id, which replaces the trace', async () => {
    notStartedTrace();
    const admitted = await admitOrQueueWorkflowStart(project(), NEW(), deps());
    expect('deferred' in admitted).toBe(false);
    expect(admitted).toMatchObject({ start: 'new', file: { id: RUN_ID } });
    expect(loopLockHolder(repo)).toBe(RUN_ID);
    // The trace is gone, its payload with it.
    expect(h.queue.lastEntryOf('app', RUN_ID)).toBeNull();
    expect(h.queue.payloadOf('app', RUN_ID)).toBeNull();
  });

  it('[ac:ac-start-bez-new-wejscia-ktorego-ostatni-2] queued at a busy repository, the new start keeps the id and its live entry replaces the trace', async () => {
    const traceId = notStartedTrace();
    tryTakeLoopLock(repo, 'other');
    const queued = (await admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps())) as DeferredWorkflowStart;
    expect(queued).toMatchObject({ id: RUN_ID, kind: 'start', start: 'new' });
    expect(h.queue.entry(traceId)).toBeNull();
    expect(h.queue.lastEntryOf('app', RUN_ID)).toMatchObject({ id: queued.entryId, exit: null });
    expect(h.queue.payloadOf('app', RUN_ID)).toMatchObject({ refusalCode: null });
  });

  it('[ac:ac-start-z-new-przy-zakolejkowanym-przeb] a start with `new` beside a queued run of the input gets the next suffix, after the reserved one', async () => {
    tryTakeLoopLock(repo, 'other');
    const first = (await admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps())) as DeferredWorkflowStart;
    expect(first.id).toBe(RUN_ID);
    const second = (await admitOrQueueWorkflowStart(project(), NEW({ queue: true, forceNew: true }), deps())) as DeferredWorkflowStart;
    expect(second).toMatchObject({ id: `${RUN_ID}-2`, deferred: { ahead: 1 } });
    const third = (await admitOrQueueWorkflowStart(project(), NEW({ queue: true, forceNew: true }), deps())) as DeferredWorkflowStart;
    expect(third.id).toBe(`${RUN_ID}-3`);
    expect(h.queue.repositoryQueue(repo).map((e) => e.runId)).toEqual([RUN_ID, `${RUN_ID}-2`, `${RUN_ID}-3`]);
  });

  it('[ac:ac-start-z-new-przy-zakolejkowanym-przeb] run files and live entries are both taken: a file `b` and a queued `b-2` give `b-3`', async () => {
    existingRun();
    h.queue.admit({ runProjectId: 'app', runId: `${RUN_ID}-2`, kind: 'start', workflowProjectId: DECL.workflow.name, payload: { input: INPUT, createdBy: 'user' } });
    tryTakeLoopLock(repo, 'other');
    const queued = (await admitOrQueueWorkflowStart(project(), NEW({ queue: true, forceNew: true }), deps())) as DeferredWorkflowStart;
    expect(queued.id).toBe(`${RUN_ID}-3`);
  });

  it('[section:pr0fkjmd] a trace reserves no id: a start with `new` takes the base id the trace held', async () => {
    notStartedTrace();
    const admitted = await admitOrQueueWorkflowStart(project(), NEW({ forceNew: true }), deps());
    expect(admitted).toMatchObject({ file: { id: RUN_ID } });
    expect(h.queue.lastEntryOf('app', RUN_ID)).toBeNull();
  });

  it('[section:pr0fkjmd] live entries of another project reserve nothing in this one', async () => {
    h.queue.admit({ runProjectId: 'elsewhere', runId: RUN_ID, kind: 'start', workflowProjectId: DECL.workflow.name, payload: { input: INPUT, createdBy: 'user' } });
    const admitted = await admitOrQueueWorkflowStart(project(), NEW({ forceNew: true }), deps());
    expect(admitted).toMatchObject({ file: { id: RUN_ID } });
  });
});

describe('two projects of one repository — the lock is told by the pair (project, run) (brief §1.1)', () => {
  const OTHER_DIR = 'other';

  beforeEach(() => {
    fs.mkdirSync(path.join(repo, OTHER_DIR, RUNS_DIR), { recursive: true });
    h = queueHarness(() => ({ app: repo, other: repo }));
  });

  const other = (): WorkflowStartProject => project({ projectId: 'other', projectDir: path.join(repo, OTHER_DIR) });

  it('[ac:ac-start-przebiegu-ktory-trzyma-blokade] the same run id holding the lock in project A does not refuse a start with `queue` in project B: it is an entry of the queue', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID, 'app')).toBe(true);
    const queued = (await admitOrQueueWorkflowStart(other(), NEW({ queue: true }), deps())) as DeferredWorkflowStart;
    expect(queued).toMatchObject({ id: RUN_ID, kind: 'start', deferred: { ahead: 0 } });
    expect(h.queue.liveEntryOf('other', RUN_ID)?.id).toBe(queued.entryId);
    expect(h.queue.liveEntryOf('app', RUN_ID)).toBeNull();
    // In project A the run that holds the lock still refuses WORKFLOW_RUNNING.
    const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps()));
    expect(err.code).toBe('WORKFLOW_RUNNING');
  });

  it('[ac:ac-start-przebiegu-ktory-trzyma-blokade] in project A, the run that holds the lock (taken with its project) refuses WORKFLOW_RUNNING also with `queue`', async () => {
    expect(tryTakeLoopLock(repo, RUN_ID, 'app')).toBe(true);
    const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps()));
    expect(err.code).toBe('WORKFLOW_RUNNING');
    expect(h.queue.liveEntries()).toEqual([]);
  });

  it('[ac:ac-start-dla-glowy-w-trakcie-wyjecia-kto] the head in dequeue of project A does not refuse WORKFLOW_RUN_DEFERRED to the same run id of project B', async () => {
    const entryId = h.queue.admit({
      runProjectId: 'app',
      runId: RUN_ID,
      kind: 'start',
      workflowProjectId: DECL.workflow.name,
      payload: { input: INPUT, createdBy: 'user' },
    }).id;
    // Taken without naming the project: the entry decides whose head it is.
    expect(tryTakeLoopLockForHead(repo, { runId: RUN_ID, entryId })).toBe(true);
    const queued = (await admitOrQueueWorkflowStart(other(), NEW({ queue: true }), deps())) as DeferredWorkflowStart;
    expect(queued).toMatchObject({ id: RUN_ID, deferred: { ahead: 1 } });
    expect(h.queue.repositoryQueue(repo).map((e) => `${e.runProjectId}/${e.runId}`)).toEqual([`app/${RUN_ID}`, `other/${RUN_ID}`]);
    // Project A's own run is the head: WORKFLOW_RUN_DEFERRED.
    const err = await refusalOf(admitOrQueueWorkflowStart(project(), NEW({ queue: true }), deps()));
    expect(err.code).toBe('WORKFLOW_RUN_DEFERRED');
  });

  it('the dispatch hook takes the deferred start as the admission hands it', async () => {
    tryTakeLoopLock(repo, 'x', 'app');
    const dispatch = new WorkflowRunDispatch({ db: () => h.ws } as unknown as ConstructorParameters<typeof WorkflowRunDispatch>[0]);
    const index = dispatch.index;
    await admitOrQueueWorkflowStart(
      other(),
      NEW({ queue: true }),
      deps({ queue: { store: h.queue, onQueued: (q) => dispatch.onQueued('other', q, { project: 'spec', threadId: 't-1' }) } }),
    );
    expect(index.get('other', RUN_ID)).toMatchObject({ dispatcherProjectId: 'spec', startSeq: 1 });
  });
});

describe('admission in a Codebase project — the lock of the code repository (M66 yevhwzus, stke4n4t)', () => {
  let codeRepo: string;
  let specRepo: string;

  beforeEach(() => {
    codeRepo = path.join(tmp, 'code-repo');
    specRepo = path.join(tmp, 'spec-repo');
    fs.mkdirSync(codeRepo);
    fs.mkdirSync(specRepo);
    initRepo(codeRepo, '.');
    initRepo(specRepo, 'spec');
    h = queueHarness(() => ({ app: repo, codebase: codeRepo, spec: specRepo }));
  });

  const codebase = (): WorkflowStartProject =>
    project({
      projectId: 'codebase',
      projectDir: codeRepo,
      repoRootFor: (repository) => (repository === 'code' ? codeRepo : repository === 'spec' ? specRepo : null),
    });
  const CODE_NEW = (queue?: boolean): WorkflowStartRequest => NEW({ input: { kind: 'brief', projectId: 'spec', path: 'b.md' }, ...(queue ? { queue } : {}) });

  it('[ac:ac-start-przebiegu-w-projekcie-codebase] a start without `queue` while a run of the same code repository holds the loop lock refuses 409 WORKFLOW_RUNNING', async () => {
    tryTakeLoopLock(codeRepo, 'neighbour');
    const err = await refusalOf(admitOrQueueWorkflowStart(codebase(), CODE_NEW(), deps()));
    expect(err.code).toBe('WORKFLOW_RUNNING');
    expect(loopLockHolder(codeRepo)).toBe('neighbour');
  });

  it('[ac:ac-start-przebiegu-w-projekcie-codebase] with `queue` the start is an entry of the code repository queue', async () => {
    tryTakeLoopLock(codeRepo, 'neighbour');
    const queued = (await admitOrQueueWorkflowStart(codebase(), CODE_NEW(true), deps())) as DeferredWorkflowStart;
    expect(queued.deferred).toEqual({ ahead: 0 });
    expect(h.queue.repositoryQueue(codeRepo).map((e) => `${e.runProjectId}/${e.runId}`)).toEqual([`codebase/${RUN_ID}`]);
    expect(h.queue.repositoryQueue(specRepo)).toEqual([]);
  });

  it('[section:stke4n4t] the lock of the input project\'s spec repository does not make the code repository busy: the start takes the code repository\'s lock', async () => {
    tryTakeLoopLock(specRepo, 'spec-run');
    const admitted = await admitOrQueueWorkflowStart(codebase(), CODE_NEW(), deps());
    expect('deferred' in admitted).toBe(false);
    expect(loopLockHolder(codeRepo)).toBe(RUN_ID);
    expect(loopLockHolder(specRepo)).toBe('spec-run');
  });
});
