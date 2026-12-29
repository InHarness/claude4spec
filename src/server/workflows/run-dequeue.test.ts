/**
 * 2.2.43 — M66 "Wyjęcie z kolejki" (`xuqbgqkj`, `cghmo2ps`, `4x1gaif3`;
 * `wkck84tf`, `vig1wpm2`, `0inanmbo`, `1o5r047d`): the dequeue of the head of
 * a repository's start queue and the hand-over of the loop lock in one step.
 *
 * The loop runs for real over a temporary git repository and an in-memory
 * thread store; the start-queue store over an in-memory workspace DB and slot
 * DB. Role turns are stubs held at gates, so the test decides when a run
 * leaves `running`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitCommitResult } from '../../shared/git.js';
import { TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import { ChatService } from '../services/chat.js';
import { createWorkflowThread, type OpenThreadAndRunTurnInput } from '../services/server-turn.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, type StartedWorkflowRun, type WorkflowLoopDeps, type WorkflowThreadPort } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { readWorkflowRunFile } from './run-file.js';
import { DEQUEUE_RETRY_INTERVAL_MS, DEQUEUE_START_FAILED, WorkflowRunDequeue } from './run-dequeue.js';
import { WorkflowRunDispatch, WorkflowRunDispatchIndex, type WorkflowRunUpdateRead } from './run-dispatch.js';
import { runUpdateFromFile } from './run-agent-channel.js';
import {
  workflowInputExists,
  workflowRunDispatcherAdmission,
  workspaceAccessSourceOf,
  type WorkflowInputProject,
} from './run-dequeue-checks.js';
import type { AccessConfig } from '../config.js';
import { WorkflowRunQueue } from './run-queue.js';
import {
  headInDequeueOf,
  isRepositoryBusy,
  loopLockHolder,
  markHeadInDequeue,
  requestLoopRunStop,
  requestWorkflowRunStop,
  resetLoopLocksForTests,
  tryTakeLoopLock,
  workflowRunState,
  workflowRunStopState,
} from './run-state.js';
import {
  admitOrQueueWorkflowStart,
  WorkflowStartQueued,
  type DeferredWorkflowStart,
  type WorkflowStartProject,
  type WorkflowStartRequest,
} from './start.js';
import { DomainError } from '../services/tags.js';
import type { WorkflowDescriptionSource } from './workflow-candidates.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const PLANS_DIR = '.claude4spec/plans';
const inputOf = (id: string) => ({ kind: 'plans', projectId: 'p', path: `${id}.md` });

const role = (name: string, kind: WorkflowRole['kind']): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: kind === 'step-assessing' || kind === 'whole-assessing' ? { approve: 'next', changes: 'round' } : null,
});

const DECL: WorkflowDeclaration = {
  workflow: { name: 'demo-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => 'a' },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('executor', 'writing'), role('reviewer', 'whole-assessing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: { role: 'reviewer' }, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

let dir: string;
let db: Database.Database;
let ws: Database.Database;
let slot: Database.Database;
let chat: ChatService;
let queue: WorkflowRunQueue;
let dequeue: WorkflowRunDequeue;
/** Runs whose role turn was ordered, in order (by run id). */
let turnsOf: string[];
/** Gates a run's role turn waits at, by run id. */
let gates: Map<string, Promise<void>>;
/** Runs that started from the queue, in order. */
let startedFromQueue: StartedWorkflowRun[];
/** The deps the head's project context gives (beyond the base). */
let headOver: Partial<WorkflowLoopDeps>;
let headProject: () => WorkflowStartProject;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function project(over: Partial<WorkflowStartProject> = {}): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'p',
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: () => dir,
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL]),
    ...over,
  };
}

function runIdOfTurn(input: OpenThreadAndRunTurnInput): string {
  const pin = (input.thread as { workflowStepPin?: { runPath?: string } }).workflowStepPin;
  return (pin?.runPath ?? '').replace(/\.json$/, '');
}

/** The role turn: recorded, held at the run's gate, then it fails (`interrupted`) or asks (`waiting`). */
const turn =
  (ends: 'fail' | 'ask'): WorkflowLoopDeps['runTurn'] =>
  async (input) => {
    const id = runIdOfTurn(input);
    turnsOf.push(id);
    await gates.get(id);
    if (ends === 'ask') {
      return { threadId: `sub-${id}`, outcome: { status: 'error', code: 'ABORTED', message: 'Aborted' }, question: 'Which first?' };
    }
    throw new Error('stub turn: the run stops here');
  };

const threads = (): WorkflowThreadPort => ({
  findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
  create: (input) => createWorkflowThread(chat, input),
  markSettled: () => {},
});

/** The loop's deps of a start of project `p`, with the hand-over through the dequeue. */
function loopDeps(over: Partial<WorkflowLoopDeps> = {}): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results: new PendingWorkflowResults(),
    memory: new WorkflowLoopMemory(),
    workflowThreads: threads(),
    queue: { store: queue },
    handOverLock: (root, runId) => dequeue.handOver(root, runId),
    runTurn: turn('fail'),
    ...over,
  };
}

/** Admits a start of run `id` with `queue` at the busy repository; it must be queued. */
async function queueNew(id: string): Promise<DeferredWorkflowStart> {
  const queued = await admitOrQueueWorkflowStart(
    project(),
    { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf(id), queue: true },
    { registry: new Map([[DECL.workflow.name, DECL]]), queue: { store: queue } },
  );
  if (!('deferred' in queued)) throw new Error(`run ${id} was not queued`);
  return queued;
}

function gate(id: string): () => void {
  let open!: () => void;
  gates.set(id, new Promise<void>((resolve) => (open = resolve)));
  return open;
}

function runFile(id: string) {
  return readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, id);
}

async function startedFromQueueAs(id: string): Promise<StartedWorkflowRun> {
  await vi.waitFor(() => expect(startedFromQueue.map((s) => s.id)).toContain(id), { timeout: 10_000 });
  return startedFromQueue.find((s) => s.id === id)!;
}

beforeEach(() => {
  resetLoopLocksForTests();
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-dequeue-')));
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  gitIn('add', 'README.md');
  gitIn('commit', '-q', '-m', 'initial');
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  chat = new ChatService(db);
  ws = new Database(':memory:');
  runWorkspaceMigrations(ws);
  slot = new Database(':memory:');
  slot.pragma('foreign_keys = ON');
  runMigrations(slot);
  queue = new WorkflowRunQueue({ workspaceDb: () => ws, projectDb: () => slot, repoRootOf: (id) => (id === 'p' ? dir : null) });
  turnsOf = [];
  gates = new Map();
  startedFromQueue = [];
  headOver = {};
  headProject = () => project();
  dequeue = new WorkflowRunDequeue({
    store: queue,
    contextOf: (projectId) => (projectId === 'p' ? { project: headProject(), loopDeps: loopDeps(headOver) } : null),
    onStarted: (started) => startedFromQueue.push(started),
  });
});

afterEach(async () => {
  // Let every run still going end before the stores close.
  await Promise.allSettled(startedFromQueue.map((s) => s.run));
  resetLoopLocksForTests();
  db.close();
  ws.close();
  slot.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the hand-over when a run leaves running (M66 cghmo2ps, wkck84tf)', () => {
  it('[ac:ac-przyjeta-pozycja-kolejki-startow-rusz] [ac:ac-przejscie-przebiegu-a-w-waiting-wypus] [section:cghmo2ps] run A going `waiting` lets the queued head start with no further call: commit → settle → hand-over → delivery', async () => {
    const openA = gate('a');
    const seen: string[] = [];
    const a = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') },
      loopDeps({
        runTurn: turn('ask'),
        workflowThreads: { ...threads(), markSettled: () => seen.push(`settle:${loopLockHolder(dir)}`) },
        onLeftRunning: ({ id, end }) => seen.push(`left:${id}:${end.state}:${loopLockHolder(dir)}`),
      }),
    );
    const queued = await queueNew('b');
    expect(queued.deferred).toEqual({ ahead: 0 });
    expect(workflowRunState(null, dir, { queue, projectId: 'p', runId: 'b' })).toBe('deferred');

    openA();
    await expect(a.run).resolves.toMatchObject({ state: 'waiting' });
    // The thread settles while A still holds the lock; the dispatcher hears of A with the lock on B.
    expect(seen).toEqual(['settle:a', 'left:a:waiting:b']);

    const b = await startedFromQueueAs('b');
    // The live entry ended with the start; the run file of B is on disk.
    expect(queue.liveEntries()).toEqual([]);
    expect(headInDequeueOf(dir)).toBeNull();
    expect(runFile('b')).not.toBeNull();
    await expect(b.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turnsOf).toEqual(['a', 'b']);
    // An empty queue releases the lock plainly.
    expect(loopLockHolder(dir)).toBeNull();
  });

  it('[ac:ac-odpowiedz-na-waiting-przebiegu-a-wysl] the answer to A\'s `waiting`, sent at once by its dispatcher, queues behind the head that left earlier and runs after it', async () => {
    const openA = gate('a');
    const openB = gate('b');
    let answer: Promise<unknown> = Promise.resolve();
    const a = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') },
      loopDeps({
        runTurn: turn('ask'),
        // The dispatcher answers at once, as it wakes.
        onLeftRunning: () => {
          answer = startWorkflowRun(project(), { kind: 'resume', id: 'a', answer: 'Module M05 first.', queue: true }, loopDeps()).then(
            () => null,
            (e: unknown) => e,
          );
        },
      }),
    );
    await queueNew('b');
    openA();
    await a.run;
    const queuedAnswer = await answer;
    expect(queuedAnswer).toBeInstanceOf(WorkflowStartQueued);
    const queuedA = (queuedAnswer as WorkflowStartQueued).queued;
    expect(queuedA).toMatchObject({ id: 'a', kind: 'resume', start: 'answer' });
    // `ahead` counts B while its entry is still live (B in dequeue, before its start commit), and
    // not after: the answer is behind B either way.
    expect([0, 1]).toContain(queuedA.deferred.ahead);
    // B is the head in dequeue: it holds the lock, A's answer waits behind it.
    expect(loopLockHolder(dir)).toBe('b');
    expect(workflowRunState(runFile('a'), dir, { queue, projectId: 'p' })).toBe('deferred');

    openB();
    const b = await startedFromQueueAs('b');
    await b.run;
    const resumed = await startedFromQueueAs('a');
    await resumed.run;
    expect(startedFromQueue.map((s) => s.id)).toEqual(['b', 'a']);
    expect(runFile('a')!.decisions).toEqual([expect.objectContaining({ answer: 'Module M05 first.' })]);
    expect(queue.liveEntries()).toEqual([]);
  });

  it('[section:vig1wpm2] a stop hands the lock to the head in its step 3, after the settle', async () => {
    const openA = gate('a');
    const seen: string[] = [];
    const a = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') },
      loopDeps({
        runTurn: async (input) => {
          turnsOf.push(runIdOfTurn(input));
          await gates.get('a');
          requestLoopRunStop(dir, 'a');
          return { threadId: 'sub-a', outcome: { status: 'completed' } };
        },
        workflowThreads: { ...threads(), markSettled: () => seen.push(`settle:${loopLockHolder(dir)}`) },
        onLeftRunning: () => seen.push(`left:${loopLockHolder(dir)}`),
      }),
    );
    await queueNew('b');
    openA();
    await expect(a.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
    expect(seen).toEqual(['settle:a', 'left:b']);
    await (await startedFromQueueAs('b')).run;
  });

  it('[section:cghmo2ps] a failing hand-over at the exit of A still releases the lock and tells the dispatcher; a later take starts the head', async () => {
    const openA = gate('a');
    let contextFails = false;
    const left: string[] = [];
    const logged: string[] = [];
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: (projectId) => {
        if (contextFails) throw new Error('the project context cannot be read');
        return projectId === 'p' ? { project: headProject(), loopDeps: loopDeps(headOver) } : null;
      },
      log: (message) => logged.push(message),
      onStarted: (started) => startedFromQueue.push(started),
    });
    const a = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') },
      loopDeps({
        runTurn: turn('ask'),
        onLeftRunning: ({ id, end }) => left.push(`${id}:${end.state}:${loopLockHolder(dir)}`),
      }),
    );
    await queueNew('b');
    contextFails = true;
    openA();
    await expect(a.run).resolves.toMatchObject({ state: 'waiting' });
    expect(left).toEqual(['a:waiting:null']);
    expect(loopLockHolder(dir)).toBeNull();
    expect(logged.length).toBeGreaterThan(0);
    expect(startedFromQueue).toEqual([]);

    contextFails = false;
    expect(dequeue.tryDequeue(dir)).toBe(true);
    await (await startedFromQueueAs('b')).run;
  });

  it('[section:cghmo2ps] a hand-over that throws at the exit of running is logged, the lock released and the dispatcher told; the run never rejects', async () => {
    const openA = gate('a');
    const left: string[] = [];
    const logged: string[] = [];
    const a = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') },
      loopDeps({
        runTurn: turn('ask'),
        handOverLock: () => {
          throw new Error('the hand-over failed');
        },
        log: (message) => logged.push(message),
        onLeftRunning: ({ id }) => left.push(`${id}:${loopLockHolder(dir)}`),
      }),
    );
    openA();
    await expect(a.run).resolves.toMatchObject({ state: 'waiting' });
    expect(left).toEqual(['a:null']);
    expect(loopLockHolder(dir)).toBeNull();
    expect(logged.some((m) => m.includes('hand-over'))).toBe(true);
  });

  it('[section:cghmo2ps] a refusal that releases the lock without a loop hands it over too', async () => {
    let refuse!: (err: Error) => void;
    const refused = startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') },
      loopDeps({ describe: () => new Promise<never>((_, reject) => (refuse = reject)) }),
    );
    await vi.waitFor(() => expect(refuse).toBeTypeOf('function'));
    await queueNew('b');
    refuse(new Error('the description cannot be read'));
    await expect(refused).rejects.toThrow('the description cannot be read');
    const b = await startedFromQueueAs('b');
    await b.run;
    expect(runFile('a')).toBeNull();
  });
});

describe('the steps of a dequeue (M66 4x1gaif3, xuqbgqkj)', () => {
  it('[section:xuqbgqkj] the take at a free lock starts the head; a held lock makes nothing happen', async () => {
    tryTakeLoopLock(dir, 'x', 'p');
    await queueNew('b');
    expect(dequeue.tryDequeue(dir)).toBe(false);
    expect(loopLockHolder(dir)).toBe('x');
    // A plain release (no dequeue at hand), then the trigger of a ready context.
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: () => ({ project: project(), loopDeps: loopDeps() }),
      onStarted: (s) => startedFromQueue.push(s),
    });
    resetLoopLocksForTests();
    expect(dequeue.tryDequeue(dir)).toBe(true);
    // The lock is held for the head, with its marker, before any step of the dequeue.
    expect(loopLockHolder(dir)).toBe('b');
    expect(headInDequeueOf(dir)).toMatchObject({ mark: null });
    await (await startedFromQueueAs('b')).run;
  });

  it('[section:4x1gaif3] step 10 finds the cancel mark: the entry leaves `cancelled`, with no start commit and no run file, and the lock moves on', async () => {
    const commitProject = vi.fn(async (): Promise<GitCommitResult> => ({ status: 'nothing-to-commit' }) as GitCommitResult);
    headProject = () => project({ commitProject });
    tryTakeLoopLock(dir, 'x', 'p');
    const b = await queueNew('b');
    const exited: string[] = [];
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: () => ({ project: headProject(), loopDeps: loopDeps() }),
      onStarted: (s) => startedFromQueue.push(s),
      onExited: (e) => exited.push(`${e.runId}:${e.exit}`),
    });
    expect(dequeue.handOver(dir, 'x')).toBe(true);
    // `stop` comes before step 10.
    expect(markHeadInDequeue(dir, b.entryId, 'cancel')).toBe('cancel');
    await vi.waitFor(() => expect(exited).toEqual(['b:cancelled']));
    expect(commitProject).not.toHaveBeenCalled();
    expect(runFile('b')).toBeNull();
    expect(startedFromQueue).toEqual([]);
    expect(queue.lastEntryOf('p', 'b')).toMatchObject({ exit: 'cancelled' });
    expect(headInDequeueOf(dir)).toBeNull();
    expect(loopLockHolder(dir)).toBeNull();
  });

  it('[section:4x1gaif3] step 10 sets „start decided”; a new start\'s entry ends after its start commit', async () => {
    const seen: string[] = [];
    const commitProject = vi.fn(async (opts: { trailers: Record<string, string> }): Promise<GitCommitResult> => {
      const marker = headInDequeueOf(dir);
      seen.push(`commit:${opts.trailers[TRAILER_WORKFLOW_RUN]}:${marker?.mark}:${queue.liveEntryOf('p', 'b') !== null}`);
      return { status: 'nothing-to-commit' } as GitCommitResult;
    });
    headProject = () => project({ commitProject });
    tryTakeLoopLock(dir, 'x', 'p');
    await queueNew('b');
    dequeue.handOver(dir, 'x');
    const b = await startedFromQueueAs('b');
    expect(seen).toEqual(['commit:b:start-committed:true']);
    expect(queue.liveEntryOf('p', 'b')).toBeNull();
    await b.run;
  });

  it('[section:4x1gaif3] a head refused while its entry is live leaves `refused`, and the lock moves to the next head in the same step', async () => {
    headProject = () =>
      project({
        commitProject: async (opts) =>
          (opts.trailers[TRAILER_WORKFLOW_RUN] === 'b'
            ? { status: 'error', message: 'the commit failed' }
            : { status: 'nothing-to-commit' }) as GitCommitResult,
      });
    tryTakeLoopLock(dir, 'x', 'p');
    await queueNew('b');
    await queueNew('c');
    dequeue.handOver(dir, 'x');
    const c = await startedFromQueueAs('c');
    expect(queue.lastEntryOf('p', 'b')).toMatchObject({ exit: 'refused' });
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: DEQUEUE_START_FAILED });
    expect(runFile('b')).toBeNull();
    await c.run;
    expect(startedFromQueue.map((s) => s.id)).toEqual(['c']);
  });
});

describe('a queued resume (M66 1o5r047d, 4x1gaif3 step 11)', () => {
  it('[ac:ac-pozycja-kolejki-ktorej-watek-zlecenio] an entry whose dispatcher\'s thread was deleted starts normally: start_seq grows, then the entry ends, then the run', async () => {
    const first = await startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') }, loopDeps());
    await first.run;
    const dispatch = new WorkflowRunDispatch({ db: () => ws } as unknown as ConstructorParameters<typeof WorkflowRunDispatch>[0]);
    // The dispatcher's thread no longer exists.
    dispatch.index.recordDispatch('p', 'a', { project: 'spec', threadId: 'deleted-thread' });
    const seen: string[] = [];
    headOver = {
      onAdmitted: ({ id, start }) => {
        const grew = dispatch.onAdmitted('p', id, start);
        seen.push(`admitted:${id}:${start}:live=${queue.liveEntryOf('p', id) !== null}`);
        return grew;
      },
    };
    tryTakeLoopLock(dir, 'x', 'p');
    const queued = await admitOrQueueWorkflowStart(project(), { kind: 'resume', id: 'a', queue: true }, { queue: { store: queue } });
    expect(queued).toMatchObject({ id: 'a', kind: 'resume', start: 'resume' });
    expect(dispatch.index.get('p', 'a')).toMatchObject({ startSeq: 1 });

    dequeue.handOver(dir, 'x');
    const resumed = await startedFromQueueAs('a');
    expect(seen).toEqual(['admitted:a:resume:live=true']);
    expect(dispatch.index.get('p', 'a')).toMatchObject({ startSeq: 2 });
    expect(queue.liveEntryOf('p', 'a')).toBeNull();
    expect(resumed.threadId).toBe(first.threadId);
    await expect(resumed.run).resolves.toMatchObject({ state: 'interrupted' });
  });

  it('[section:4x1gaif3] a resume of a run without an index row keeps its entry live until the loop starts: a failure before (the workflow thread) leaves it `refused`, not gone without a trace', async () => {
    const first = await startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') }, loopDeps());
    await first.run;
    const dispatch = new WorkflowRunDispatch({ db: () => ws } as unknown as ConstructorParameters<typeof WorkflowRunDispatch>[0]);
    const seen: string[] = [];
    const exited: string[] = [];
    headOver = {
      onAdmitted: ({ id, start }) => dispatch.onAdmitted('p', id, start),
      workflowThreads: {
        findByRunPath: () => null,
        create: () => {
          seen.push(`create:live=${queue.liveEntryOf('p', 'a') !== null}`);
          throw new Error('the workflow thread cannot be founded');
        },
        markSettled: () => {},
      },
    };
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: (projectId) => (projectId === 'p' ? { project: headProject(), loopDeps: loopDeps(headOver) } : null),
      onStarted: (s) => startedFromQueue.push(s),
      onExited: (e) => exited.push(`${e.runId}:${e.exit}`),
    });
    tryTakeLoopLock(dir, 'x', 'p');
    await admitOrQueueWorkflowStart(project(), { kind: 'resume', id: 'a', queue: true }, { queue: { store: queue } });
    expect(dispatch.index.get('p', 'a')).toBeNull();

    dequeue.handOver(dir, 'x');
    await vi.waitFor(() => expect(exited).toEqual(['a:refused']));
    expect(seen).toEqual(['create:live=true']);
    expect(queue.lastEntryOf('p', 'a')).toMatchObject({ exit: 'refused' });
    expect(queue.payloadOf('p', 'a')).toMatchObject({ refusalCode: DEQUEUE_START_FAILED });
    expect(startedFromQueue).toEqual([]);
    expect(headInDequeueOf(dir)).toBeNull();
    expect(loopLockHolder(dir)).toBeNull();
  });

  it('[section:4x1gaif3] a resume of a run without an index row ends its entry as the loop starts', async () => {
    const first = await startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') }, loopDeps());
    await first.run;
    const seen: string[] = [];
    headOver = {
      onAdmitted: ({ id }) => {
        seen.push(`admitted:live=${queue.liveEntryOf('p', id) !== null}`);
        return false;
      },
      runTurn: async (input) => {
        seen.push(`turn:live=${queue.liveEntryOf('p', 'a') !== null}`);
        return turn('fail')(input);
      },
    };
    tryTakeLoopLock(dir, 'x', 'p');
    await admitOrQueueWorkflowStart(project(), { kind: 'resume', id: 'a', queue: true }, { queue: { store: queue } });
    dequeue.handOver(dir, 'x');
    const resumed = await startedFromQueueAs('a');
    expect(queue.liveEntryOf('p', 'a')).toBeNull();
    expect(headInDequeueOf(dir)).toBeNull();
    await expect(resumed.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(seen).toEqual(['admitted:live=true', 'turn:live=false']);
  });
});

/** The Workflow project `DECL` as it changes between an admission and its dequeue. */
interface LiveWorkflow {
  /** Releases, oldest first; the last one is the latest. */
  releases: Array<{ name: string; sha: string; description: Record<string, unknown> }>;
  /** The description in the working tree; `null` — no description file there. */
  draft: Record<string, unknown> | null;
  /** The Workflow project left the workspace. */
  gone: boolean;
}

const SHA_V1 = 'a'.repeat(40);
const SHA_V2 = 'b'.repeat(40);

function liveWorkflow(): LiveWorkflow {
  return {
    releases: [{ name: 'v1', sha: SHA_V1, description: testWorkflowDescription(DECL, { description: 'Release v1.' }) }],
    draft: testWorkflowDescription(DECL, { description: 'Draft at admission.' }),
    gone: false,
  };
}

function liveSource(w: LiveWorkflow): WorkflowDescriptionSource {
  return {
    async read(workflowProject, version) {
      if (w.gone || workflowProject !== DECL.workflow.name) return { kind: 'not-found' };
      if (version.kind === 'draft') {
        return {
          kind: 'read',
          release: null,
          releaseSha: null,
          file: w.draft ? { kind: 'ok', content: JSON.stringify(w.draft), truncated: false } : { kind: 'path-not-found' },
        };
      }
      const release = version.kind === 'sha' ? w.releases.find((r) => r.sha.startsWith(version.sha)) : w.releases[w.releases.length - 1];
      if (!release) throw new DomainError('RELEASE_CONTENT_UNAVAILABLE', `${version.kind === 'sha' ? version.sha : 'latest'} is no marker`);
      return { kind: 'read', release: release.name, releaseSha: release.sha, file: { kind: 'ok', content: JSON.stringify(release.description), truncated: false } };
    },
  };
}

describe('the steps 1–8 of a dequeue, read at the moment of the dequeue (M66 4x1gaif3, vzidc3ls, 5mi1wft5)', () => {
  let wf: LiveWorkflow;
  let exited: string[];

  /** Admits a new start of run `id` with `queue` at the busy repository, reading `wf`. */
  async function queueLive(id: string, over: Partial<Extract<WorkflowStartRequest, { kind: 'new' }>> = {}): Promise<DeferredWorkflowStart> {
    const queued = await admitOrQueueWorkflowStart(
      project({ workflowSource: liveSource(wf) }),
      { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf(id), queue: true, ...over },
      { queue: { store: queue } },
    );
    if (!('deferred' in queued)) throw new Error(`run ${id} was not queued`);
    return queued;
  }

  function useDequeue(over: Partial<ConstructorParameters<typeof WorkflowRunDequeue>[0]> = {}): void {
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: (projectId) => (projectId === 'p' ? { project: headProject(), loopDeps: loopDeps(headOver) } : null),
      onStarted: (s) => startedFromQueue.push(s),
      onExited: (e) => exited.push(`${e.runProjectId}/${e.runId}:${e.exit}`),
      ...over,
    });
  }

  const stateOf = (id: string) => workflowRunState(runFile(id), dir, { queue, projectId: 'p', runId: id });

  beforeEach(() => {
    wf = liveWorkflow();
    exited = [];
    headProject = () => project({ workflowSource: liveSource(wf) });
    useDequeue();
    tryTakeLoopLock(dir, 'x', 'p');
  });

  it('[ac:ac-nowy-start-z-kolejki-czyta-najnowsze] [section:qwbhaeet] a new start from the queue reads the Workflow project\'s latest release as of the dequeue, not of the admission', async () => {
    await queueLive('b');
    wf.releases.push({ name: 'v2', sha: SHA_V2, description: testWorkflowDescription(DECL, { description: 'Release v2.' }) });
    dequeue.handOver(dir, 'x');
    const b = await startedFromQueueAs('b');
    expect(runFile('b')).toMatchObject({ release: 'v2', releaseSha: SHA_V2 });
    await b.run;
  });

  it('[section:4x1gaif3] a queued start with an explicit releaseSha reads that marker at the dequeue, not the latest release', async () => {
    await queueLive('b', { releaseSha: SHA_V1 });
    wf.releases.push({ name: 'v2', sha: SHA_V2, description: testWorkflowDescription(DECL, { description: 'Release v2.' }) });
    dequeue.handOver(dir, 'x');
    const b = await startedFromQueueAs('b');
    expect(runFile('b')).toMatchObject({ release: 'v1', releaseSha: SHA_V1 });
    await b.run;
  });

  it('[ac:ac-start-roboczy-z-kolejki-kopiuje-opis] a draft start from the queue copies the description of the working tree as of the dequeue into the run file', async () => {
    await queueLive('b', { draft: true });
    wf.draft = testWorkflowDescription(DECL, { description: 'Draft at dequeue.' });
    dequeue.handOver(dir, 'x');
    const b = await startedFromQueueAs('b');
    const file = runFile('b')!;
    expect(file.draft).toBe(true);
    expect(file.description).toMatchObject({ description: 'Draft at dequeue.' });
    expect(file.release).toBeUndefined();
    await b.run;
  });

  it('[ac:ac-start-roboczy-z-kolejki-ktorego-opisu] a draft start whose description is gone from the working tree at the dequeue leaves `not-started` with WORKFLOW_DESCRIPTION_INVALID', async () => {
    await queueLive('b', { draft: true });
    wf.draft = null;
    dequeue.handOver(dir, 'x');
    await vi.waitFor(() => expect(exited).toEqual(['p/b:refused']));
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: 'WORKFLOW_DESCRIPTION_INVALID' });
    expect(runFile('b')).toBeNull();
    expect(stateOf('b')).toBe('not-started');
    expect(loopLockHolder(dir)).toBeNull();
  });

  it('[ac:ac-ustawienie-niezgodne-z-opisem-wydanym] a setting that fits the release of the admission but not the one released after it leaves `not-started` with WORKFLOW_SETTING_INVALID', async () => {
    const settings = { mode: { type: 'string', default: 'a', enum: ['a', 'b'] } };
    wf.releases = [{ name: 'v1', sha: SHA_V1, description: testWorkflowDescription(DECL, { settings }) }];
    await queueLive('b', { settings: { mode: 'b' } });
    wf.releases.push({ name: 'v2', sha: SHA_V2, description: testWorkflowDescription(DECL, { settings: { mode: { type: 'string', default: 'a', enum: ['a'] } } }) });
    dequeue.handOver(dir, 'x');
    await vi.waitFor(() => expect(exited).toEqual(['p/b:refused']));
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: 'WORKFLOW_SETTING_INVALID' });
    expect(stateOf('b')).toBe('not-started');
    expect(runFile('b')).toBeNull();
  });

  it('[ac:ac-pozycja-ktorej-projekt-workflow-znikn] [ac:ac-pozycja-z-okna-odrzucona-przy-wyjeciu] an entry from the window whose Workflow project left the workspace after its admission leaves `not-started` with WORKFLOW_NOT_FOUND, and its trace stays', async () => {
    await queueLive('b');
    wf.gone = true;
    dequeue.handOver(dir, 'x');
    await vi.waitFor(() => expect(exited).toEqual(['p/b:refused']));
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: 'WORKFLOW_NOT_FOUND' });
    expect(queue.payloadOf('p', 'b')?.refusalMessage).toContain(DECL.workflow.name);
    // The trace stays in the table: the run reads `not-started`, no live entry, no file.
    expect(queue.lastEntryOf('p', 'b')).toMatchObject({ kind: 'start', exit: 'refused', workflowProjectId: DECL.workflow.name });
    expect(queue.liveEntryOf('p', 'b')).toBeNull();
    expect(runFile('b')).toBeNull();
    expect(stateOf('b')).toBe('not-started');
  });

  it('[ac:ac-pozycja-projektu-usunietego-z-workspa] [section:5mi1wft5] the entry of a project removed from the workspace leaves `refused` without touching its payload (PROJECT_NOT_IN_WORKSPACE is derived at delivery), and the next head starts', async () => {
    const present = new Set(['p', 'q']);
    // Each project has its own slot DB, as in the workspace.
    const slotQ = new Database(':memory:');
    slotQ.pragma('foreign_keys = ON');
    runMigrations(slotQ);
    queue = new WorkflowRunQueue({
      workspaceDb: () => ws,
      projectDb: (id) => (id === 'q' ? slotQ : slot),
      repoRootOf: (id) => (present.has(id) ? dir : null),
    });
    const gone = queue.admit({
      runProjectId: 'q',
      runId: 'gone',
      kind: 'start',
      workflowProjectId: DECL.workflow.name,
      payload: { input: inputOf('gone'), createdBy: 'user' },
    });
    expect(queue.aheadOf(gone)).toBe(0);
    await queueLive('c');
    present.delete('q');
    // The entry of the removed project stays at the head of its repository queue.
    expect(queue.headOf(dir)?.id).toBe(gone.id);
    useDequeue({
      contextOf: (projectId) =>
        projectId === 'p' ? { project: headProject(), loopDeps: loopDeps(headOver) } : { unavailable: 'not-in-workspace' },
    });
    dequeue.handOver(dir, 'x');
    const c = await startedFromQueueAs('c');
    expect(exited).toEqual(['q/gone:refused']);
    expect(queue.lastEntryOf('q', 'gone')).toMatchObject({ exit: 'refused' });
    expect(queue.payloadOf('q', 'gone')).toMatchObject({ refusalCode: null, refusalMessage: null });
    await c.run;
    slotQ.close();
  });

  it('[section:vzidc3ls] a head whose project context needs activation leaves with PROJECT_NOT_READY; one in `building` waits and keeps its place', async () => {
    await queueLive('b');
    let context: 'building' | 'needs-activation' = 'building';
    useDequeue({
      contextOf: () => (context === 'building' ? null : { unavailable: 'not-ready', message: 'The project p needs activation.' }),
    });
    expect(dequeue.handOver(dir, 'x')).toBe(false);
    expect(loopLockHolder(dir)).toBeNull();
    expect(queue.liveEntryOf('p', 'b')).not.toBeNull();
    context = 'needs-activation';
    expect(dequeue.tryDequeue(dir)).toBe(true);
    expect(exited).toEqual(['p/b:refused']);
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: 'PROJECT_NOT_READY', refusalMessage: 'The project p needs activation.' });
    expect(loopLockHolder(dir)).toBeNull();
  });

  it('[section:4x1gaif3] step 3: the dispatcher\'s access checked anew at the dequeue refuses ACCESS_DENIED', async () => {
    await queueLive('b');
    const checked: string[] = [];
    useDequeue({
      admitDispatcher: (entry) => {
        checked.push(entry.runId);
        throw new DomainError('ACCESS_DENIED', 'The dispatcher project may not dispatch workflow runs in p any more.');
      },
    });
    dequeue.handOver(dir, 'x');
    await vi.waitFor(() => expect(exited).toEqual(['p/b:refused']));
    expect(checked).toEqual(['b']);
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: 'ACCESS_DENIED' });
    expect(stateOf('b')).toBe('not-started');
  });

  it('[section:4x1gaif3] step 3: the run project\'s workflow:dispatch checked anew at the dequeue refuses ACCESS_DENIED, also for a queued resume', async () => {
    resetLoopLocksForTests();
    const first = await startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') }, loopDeps());
    await first.run;
    tryTakeLoopLock(dir, 'x', 'p');
    await admitOrQueueWorkflowStart(project(), { kind: 'resume', id: 'a', queue: true }, { queue: { store: queue } });
    const asked: string[] = [];
    headProject = () =>
      project({
        workflowSource: liveSource(wf),
        admitWorkflowDispatch: (workflowProject) => {
          asked.push(workflowProject);
          throw new DomainError('ACCESS_DENIED', `workflow:dispatch toward ${workflowProject} is denied.`);
        },
      });
    dequeue.handOver(dir, 'x');
    await vi.waitFor(() => expect(exited).toEqual(['p/a:refused']));
    expect(asked).toEqual([DECL.workflow.name]);
    expect(queue.payloadOf('p', 'a')).toMatchObject({ refusalCode: 'ACCESS_DENIED' });
    // The trace of a resume leaves the state of the file.
    expect(stateOf('a')).toBe('interrupted');
  });

  it('[section:4x1gaif3] step 3: with a dispatch index row, the dispatcher project\'s workflow-runs:dispatch toward the run project is evaluated anew — the relation entry taken back after the admission refuses ACCESS_DENIED; a dispatcher equal to the run project is not checked', async () => {
    const index = new WorkflowRunDispatchIndex(() => ws);
    // The Agent project's type has the cell `pick` toward others: only its relation turns it on.
    let agentAccess: AccessConfig | undefined = { p: { allow: ['workflow-runs:dispatch'] } };
    const asked: string[] = [];
    const sourceOf = workspaceAccessSourceOf({
      workspaceProjects: () => [
        { id: 'p', cwd: dir },
        { id: 'agent', cwd: dir, projectType: 'agent' },
      ],
      typeOfCopy: (copy) => ({
        capabilities: new Set(['workflow-runs']),
        others: copy === 'agent' ? { 'workflow-runs:dispatch': 'pick' } : {},
      }),
      readAccess: () => agentAccess,
    });
    const admitDispatcher = workflowRunDispatcherAdmission({
      dispatchRowOf: (runProjectId, runId) => index.get(runProjectId, runId),
      sourceOf: (projectId) => {
        asked.push(projectId);
        return sourceOf(projectId);
      },
    });
    await queueLive('b');
    index.recordDispatch('p', 'b', { project: 'agent', threadId: 'agent-thread' });
    await queueLive('c');
    index.recordDispatch('p', 'c', { project: 'p', threadId: 'own-thread' });
    // Before the take-back the dispatcher passes.
    expect(() => admitDispatcher(queue.liveEntryOf('p', 'b')!)).not.toThrow();
    asked.length = 0;
    agentAccess = undefined;
    useDequeue({ admitDispatcher });
    dequeue.handOver(dir, 'x');
    const c = await startedFromQueueAs('c');
    expect(exited).toEqual(['p/b:refused']);
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: 'ACCESS_DENIED' });
    expect(queue.payloadOf('p', 'b')?.refusalMessage).toContain('workflow-runs:dispatch');
    expect(stateOf('b')).toBe('not-started');
    // Only the foreign dispatcher was evaluated; `c`, dispatched from `p` itself, was not.
    expect(asked).toEqual(['agent']);
    await c.run;
  });

  it('[ac:ac-po-wyjsciu-glowy-bez-startu-nastepna] [section:vzidc3ls] [section:35o2s4hr] after a head leaves without start (WORKFLOW_INPUT_NOT_FOUND: its input file removed after the admission) the next ready head holds the lock with no moment the lock is free', async () => {
    const plansDir = path.join(dir, PLANS_DIR);
    fs.mkdirSync(plansDir, { recursive: true });
    fs.writeFileSync(path.join(plansDir, 'b.md'), '# b\n');
    fs.writeFileSync(path.join(plansDir, 'c.md'), '# c\n');
    const plansRoot = { id: 'plans', kind: 'plans', dir: PLANS_DIR };
    headOver = {
      inputExists: workflowInputExists((projectId) =>
        projectId === 'p'
          ? { projectDir: dir, roots: { byKind: (kind: string) => (kind === 'plans' ? [plansRoot] : []) } as unknown as WorkflowInputProject['roots'] }
          : null,
      ),
    };
    const b = await queueLive('b');
    const c = await queueLive('c');
    // The input of `b` is gone from its project between the admission and the dequeue.
    fs.rmSync(path.join(plansDir, 'b.md'));
    const atExit: string[] = [];
    useDequeue({
      onExited: (e) => {
        exited.push(`${e.runProjectId}/${e.runId}:${e.exit}`);
        // In the same process step as the exit: the lock is already the next head's.
        atExit.push(`${loopLockHolder(dir)}:${headInDequeueOf(dir)?.entryId === c.entryId}`);
      },
    });
    dequeue.handOver(dir, 'x');
    const started = await startedFromQueueAs('c');
    expect(exited).toEqual(['p/b:refused']);
    expect(atExit).toEqual(['c:true']);
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: 'WORKFLOW_INPUT_NOT_FOUND' });
    expect(queue.entry(b.entryId)).toMatchObject({ exit: 'refused' });
    await started.run;
    expect(startedFromQueue.map((s) => s.id)).toEqual(['c']);
  });
});

describe('the head\'s project context: waiting, readiness and PROJECT_NOT_READY (M66 vzidc3ls, cghmo2ps, qwnu3zlx; L10 stke4n4t)', () => {
  type ContextState = 'building' | 'ready' | 'needs-activation';
  let context: ContextState;
  let exited: string[];
  let tick: (() => void) | null;
  let intervals: number[];
  let cleared: number;

  function useDequeue(over: Partial<ConstructorParameters<typeof WorkflowRunDequeue>[0]> = {}): void {
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: (projectId) => {
        if (projectId !== 'p') return { unavailable: 'not-in-workspace' };
        if (context === 'building') return null;
        if (context === 'needs-activation') return { unavailable: 'not-ready', message: 'The project p is not ready (needs-activation).' };
        return { project: headProject(), loopDeps: loopDeps(headOver) };
      },
      onStarted: (s) => startedFromQueue.push(s),
      onExited: (e) => exited.push(`${e.runProjectId}/${e.runId}:${e.exit}`),
      timers: {
        setInterval: (fn, ms) => {
          tick = fn;
          intervals.push(ms);
          return intervals.length;
        },
        clearInterval: () => {
          tick = null;
          cleared += 1;
        },
      },
      ...over,
    });
  }

  const stateOf = (id: string) => workflowRunState(runFile(id), dir, { queue, projectId: 'p', runId: id });

  beforeEach(() => {
    context = 'building';
    exited = [];
    tick = null;
    intervals = [];
    cleared = 0;
    useDequeue();
    tryTakeLoopLock(dir, 'x', 'p');
  });

  it('[ac:ac-glowa-czekajaca-na-kontekst-projektu] [section:vzidc3ls] [section:stke4n4t] a head whose project context is in build holds no lock: the release is plain, the repository key goes to the 60 s retry queue, and its live entry keeps the repository busy', async () => {
    const b = await queueNew('b');
    expect(dequeue.handOver(dir, 'x')).toBe(false);
    // No lock, no marker of a head in dequeue: the head waits for its context.
    expect(loopLockHolder(dir)).toBeNull();
    expect(headInDequeueOf(dir)).toBeNull();
    expect(queue.liveEntryOf('p', 'b')?.id).toBe(b.entryId);
    expect(stateOf('b')).toBe('deferred');
    // The repository's key is in the retry queue, every 60 s.
    expect(dequeue.isWaiting(dir)).toBe(true);
    expect(dequeue.waitingCount()).toBe(1);
    expect(intervals).toEqual([DEQUEUE_RETRY_INTERVAL_MS]);
    expect(DEQUEUE_RETRY_INTERVAL_MS).toBe(60_000);
    // The live entry of the head keeps the repository busy: a foreign start queues behind it, or is refused without `queue`.
    expect(isRepositoryBusy(dir, queue)).toBe(true);
    const c = await queueNew('c');
    expect(c.deferred.ahead).toBe(1);
    const refused = await admitOrQueueWorkflowStart(
      project(),
      { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('d') },
      { registry: new Map([[DECL.workflow.name, DECL]]), queue: { store: queue } },
    ).then(
      () => null,
      (err: unknown) => err as { code?: string },
    );
    expect(refused?.code).toBe('WORKFLOW_RUNNING');
    // A retry round while the context is still in build changes nothing.
    tick!();
    expect(loopLockHolder(dir)).toBeNull();
    expect(dequeue.isWaiting(dir)).toBe(true);
    expect(startedFromQueue).toEqual([]);
  });

  it('[ac:ac-gotowosc-kontekstu-projektu-glowy-bie] [section:cghmo2ps] the readiness of the head\'s context takes the free lock for the head before the dequeue checks the start conditions; with the lock held it does nothing', async () => {
    await queueNew('b');
    const seenAtCheck: Array<string | null> = [];
    useDequeue({
      admitDispatcher: () => {
        seenAtCheck.push(loopLockHolder(dir));
      },
    });
    dequeue.handOver(dir, 'x');
    expect(dequeue.isWaiting(dir)).toBe(true);
    // Another run took the lock meanwhile: the readiness does nothing, its release triggers the next dequeue.
    tryTakeLoopLock(dir, 'y', 'p');
    context = 'ready';
    dequeue.contextChanged('p');
    expect(loopLockHolder(dir)).toBe('y');
    expect(queue.liveEntryOf('p', 'b')).not.toBeNull();
    expect(seenAtCheck).toEqual([]);
    // At a free lock the readiness takes it for the head in one step, then the dequeue checks.
    dequeue.handOver(dir, 'y');
    expect(loopLockHolder(dir)).toBe('b');
    expect(seenAtCheck).toEqual(['b']);
    expect(dequeue.isWaiting(dir)).toBe(false);
    const started = await startedFromQueueAs('b');
    await started.run;
  });

  it('[ac:ac-gotowosc-kontekstu-projektu-glowy-bie] [section:vzidc3ls] the readiness trigger alone starts a waiting head at a free lock, and the retry queue stops once nothing waits', async () => {
    await queueNew('b');
    dequeue.handOver(dir, 'x');
    expect(loopLockHolder(dir)).toBeNull();
    context = 'ready';
    dequeue.contextChanged('p');
    expect(loopLockHolder(dir)).toBe('b');
    expect(dequeue.waitingCount()).toBe(0);
    // The round the readiness ran finds nothing waiting any more and stops the timer.
    expect(cleared).toBe(1);
    expect(tick).toBeNull();
    const started = await startedFromQueueAs('b');
    await started.run;
  });

  it('[ac:ac-pozycja-za-glowa-ktorej-projekt-jest] [section:vzidc3ls] an entry behind a head whose project is in build does not start before it: retry rounds keep both waiting, and on readiness the head starts first', async () => {
    await queueNew('b');
    await queueNew('c');
    dequeue.handOver(dir, 'x');
    tick!();
    tick!();
    expect(loopLockHolder(dir)).toBeNull();
    expect(queue.headOf(dir)?.runId).toBe('b');
    expect(queue.liveEntryOf('p', 'c')).not.toBeNull();
    expect(startedFromQueue).toEqual([]);
    expect(stateOf('c')).toBe('deferred');
    context = 'ready';
    tick!();
    expect(loopLockHolder(dir)).toBe('b');
    const b = await startedFromQueueAs('b');
    await b.run;
    // `b` ended (interrupted): the lock went to `c` only after it.
    const c = await startedFromQueueAs('c');
    expect(startedFromQueue.map((s) => s.id)).toEqual(['b', 'c']);
    await c.run;
  });

  it('[ac:ac-glowa-kolejki-ktorej-projekt-po-resta] [section:qwnu3zlx] [section:vzidc3ls] after a restart the head whose project needs activation leaves `not-started` with PROJECT_NOT_READY, without activating anything, and the lock goes on', async () => {
    await queueNew('b');
    // The restart: no loop runs, every lock is free; the project's background build ended «needs activation».
    resetLoopLocksForTests();
    context = 'needs-activation';
    expect(dequeue.tryDequeue(dir)).toBe(true);
    expect(exited).toEqual(['p/b:refused']);
    expect(queue.payloadOf('p', 'b')).toMatchObject({ refusalCode: 'PROJECT_NOT_READY' });
    expect(stateOf('b')).toBe('not-started');
    expect(loopLockHolder(dir)).toBeNull();
    expect(dequeue.isWaiting(dir)).toBe(false);
  });

  it('[ac:ac-glowa-kolejki-ktorej-projekt-po-resta] [section:vzidc3ls] a head whose project offers no slot for its payload (no ready context) still leaves `not-started` with PROJECT_NOT_READY as a trace, and the next head of another ready project starts', async () => {
    await queueNew('b');
    // The slot of the run's project is reachable only through a ready context.
    const noSlot = new WorkflowRunQueue({
      workspaceDb: () => ws,
      projectDb: () => {
        throw new Error('the project p has no ready context');
      },
      repoRootOf: (id) => (id === 'p' ? dir : null),
    });
    resetLoopLocksForTests();
    context = 'needs-activation';
    useDequeue({ store: noSlot });
    expect(dequeue.tryDequeue(dir)).toBe(true);
    expect(exited).toEqual(['p/b:refused']);
    expect(queue.liveEntryOf('p', 'b')).toBeNull();
    expect(stateOf('b')).toBe('not-started');
    expect(loopLockHolder(dir)).toBeNull();
  });

  it('[section:stke4n4t] close() stops the retry queue and forgets the waiting repositories', async () => {
    await queueNew('b');
    dequeue.handOver(dir, 'x');
    expect(dequeue.waitingCount()).toBe(1);
    dequeue.close();
    expect(dequeue.waitingCount()).toBe(0);
    expect(cleared).toBe(1);
  });
});

describe('stop_workflow on the head in dequeue (M66 ewp8o2w6, 4x1gaif3 step 10, vig1wpm2, 4933sord)', () => {
  const DISPATCHER = { project: 'spec', threadId: 'thread-1' };

  /** The dispatch index with a recording delivery, over the test's workspace DB and queue. */
  function recordingDispatch(readRunUpdate: (runId: string) => WorkflowRunUpdateRead = () => ({ kind: 'gone' })) {
    const delivered: Array<{ eventKey: string; content: { state?: string; reason?: string } }> = [];
    const dispatch = new WorkflowRunDispatch({
      db: () => ws,
      readRunUpdate: async (_runProjectId: string, runId: string) => readRunUpdate(runId),
      deliver: (_dispatcher: unknown, eventKey: string, content: { state?: string; reason?: string }) => {
        delivered.push({ eventKey, content });
        return 'turn';
      },
      queue: () => queue,
    } as unknown as ConstructorParameters<typeof WorkflowRunDispatch>[0]);
    return { dispatch, delivered };
  }

  it('[ac:ac-anulowanie-glowy-przed-startem-przesa] [ac:ac-anulowanie-glowy-przed-startem-przesa-2] [section:ewp8o2w6] [section:4x1gaif3] a stop on the head before its decided start answers `cancelled: true`; step 10 lets the entry leave `cancelled`, with no start commit, and the dispatcher hears `not-started` with `cancelled`', async () => {
    const { dispatch, delivered } = recordingDispatch();
    const commitProject = vi.fn(async (): Promise<GitCommitResult> => ({ status: 'nothing-to-commit' }) as GitCommitResult);
    headProject = () => project({ commitProject });
    tryTakeLoopLock(dir, 'x', 'p');
    const b = await queueNew('b');
    dispatch.onQueued('p', { id: 'b', start: 'new' }, DISPATCHER);
    const exited: string[] = [];
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: () => ({ project: headProject(), loopDeps: loopDeps() }),
      onStarted: (s) => startedFromQueue.push(s),
      onExited: (e, refusal) => {
        exited.push(`${e.runId}:${e.exit}`);
        void dispatch.onQueueExit(e, refusal);
      },
    });
    expect(dequeue.handOver(dir, 'x')).toBe(true);
    expect(headInDequeueOf(dir)).toMatchObject({ entryId: b.entryId, mark: null });
    // The stop comes before step 10: the cancel mark, in one step with the check.
    expect(requestWorkflowRunStop(dir, 'b', { queue, projectId: 'p' })).toEqual({ cancelled: true });
    expect(workflowRunStopState(null, dir, { queue, projectId: 'p', runId: 'b' })).toBe('not-started');

    await vi.waitFor(() => expect(exited).toEqual(['b:cancelled']));
    // No start commit, no run file, no loop.
    expect(commitProject).not.toHaveBeenCalled();
    expect(runFile('b')).toBeNull();
    expect(startedFromQueue).toEqual([]);
    expect(queue.lastEntryOf('p', 'b')).toMatchObject({ exit: 'cancelled' });
    expect(headInDequeueOf(dir)).toBeNull();
    expect(loopLockHolder(dir)).toBeNull();
    await vi.waitFor(() => expect(delivered).toHaveLength(1));
    expect(delivered[0]!.eventKey).toBe(`local:p:b:q${b.entryId}:not-started`);
    expect(delivered[0]!.content).toMatchObject({ state: 'not-started', reason: 'cancelled' });
    dispatch.close();
  });

  it('[ac:ac-anulowanie-glowy-przed-startem-przesa] [section:4x1gaif3] a head of a queued resume cancelled before step 10 leaves `cancelled` without bumping `start_seq`; the run stays as its file says', async () => {
    const first = await startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: inputOf('a') }, loopDeps());
    await first.run;
    const { dispatch } = recordingDispatch();
    dispatch.index.recordDispatch('p', 'a', DISPATCHER);
    const commitsBefore = gitIn('rev-list', '--count', 'HEAD').trim();
    const admitted: string[] = [];
    headOver = {
      onAdmitted: ({ id, start }) => {
        admitted.push(id);
        return dispatch.onAdmitted('p', id, start);
      },
    };
    const exited: string[] = [];
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: (projectId) => (projectId === 'p' ? { project: headProject(), loopDeps: loopDeps(headOver) } : null),
      onStarted: (s) => startedFromQueue.push(s),
      onExited: (e) => exited.push(`${e.runId}:${e.exit}`),
    });
    tryTakeLoopLock(dir, 'x', 'p');
    await admitOrQueueWorkflowStart(project(), { kind: 'resume', id: 'a', queue: true }, { queue: { store: queue } });
    expect(dispatch.index.get('p', 'a')).toMatchObject({ startSeq: 1 });

    dequeue.handOver(dir, 'x');
    expect(requestWorkflowRunStop(dir, 'a', { queue, projectId: 'p' })).toEqual({ cancelled: true });
    await vi.waitFor(() => expect(exited).toEqual(['a:cancelled']));
    expect(admitted).toEqual([]);
    expect(dispatch.index.get('p', 'a')).toMatchObject({ startSeq: 1 });
    expect(gitIn('rev-list', '--count', 'HEAD').trim()).toBe(commitsBefore);
    expect(startedFromQueue).toEqual([]);
    expect(workflowRunStopState(runFile('a'), dir, { queue, projectId: 'p', runId: 'a' })).toBe('interrupted');
    dispatch.close();
  });

  it('[ac:ac-stop-workflow-na-glowie-po-starcie-pr] [ac:ac-przebieg-zatrzymany-po-starcie-przesa] [section:ewp8o2w6] [section:vig1wpm2] [section:4933sord] [section:0inanmbo] a stop past the decided start answers `deferred` with `cancelTooLate`, no `cancelled`; the run starts, stops `interrupted` at its first checkpoint and its dispatcher hears `interrupted`', async () => {
    // The run's update read from its file, as the server reads it for a run no loop runs.
    const { dispatch, delivered } = recordingDispatch((id) => runUpdateFromFile('p', runFile(id)));
    const stops: unknown[] = [];
    const marks: Array<string | null> = [];
    const commitProject = vi.fn(async (): Promise<GitCommitResult> => {
      // After step 10, before the start commit lands: the entry is still live, the start decided.
      marks.push(headInDequeueOf(dir)?.mark ?? null);
      const outcome = requestWorkflowRunStop(dir, 'b', { queue, projectId: 'p' });
      stops.push({ ...outcome, state: workflowRunStopState(null, dir, { queue, projectId: 'p', runId: 'b' }) });
      return { status: 'nothing-to-commit' } as GitCommitResult;
    });
    headProject = () => project({ commitProject });
    const left: string[] = [];
    headOver = {
      onAdmitted: ({ id, start }) => dispatch.onAdmitted('p', id, start),
      onLeftRunning: ({ id, end }) => {
        left.push(`${id}:${end.state}`);
        void dispatch.onLeftRunning('p', id);
      },
    };
    const exited: string[] = [];
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: (projectId) => (projectId === 'p' ? { project: headProject(), loopDeps: loopDeps(headOver) } : null),
      onStarted: (s) => startedFromQueue.push(s),
      onExited: (e) => exited.push(`${e.runId}:${e.exit}`),
    });
    tryTakeLoopLock(dir, 'x', 'p');
    await queueNew('b');
    dispatch.onQueued('p', { id: 'b', start: 'new' }, DISPATCHER);
    dequeue.handOver(dir, 'x');

    const b = await startedFromQueueAs('b');
    expect(marks).toEqual(['start-committed']);
    expect(stops).toEqual([{ cancelTooLate: true, state: 'deferred' }]);
    await expect(b.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
    // Stopped at the first checkpoint: no role turn ran.
    expect(turnsOf).toEqual([]);
    expect(left).toEqual(['b:interrupted']);
    // The run did start: no exit without start, no `not-started`.
    expect(exited).toEqual([]);
    expect(queue.lastEntryOf('p', 'b')).toBeNull();
    expect(workflowRunState(runFile('b'), dir, { queue, projectId: 'p' })).toBe('interrupted');
    expect(loopLockHolder(dir)).toBeNull();
    // The dispatcher hears the plain `interrupted` of the run's first start — not `not-started`, not `cancelled`.
    await vi.waitFor(() => expect(delivered).toHaveLength(1));
    expect(delivered[0]!.eventKey).toBe('local:p:b:1:interrupted');
    expect(delivered[0]!.content).toMatchObject({ state: 'interrupted' });
    expect(delivered[0]!.content.reason).toBeUndefined();
    expect(delivered.some((d) => d.content.state === 'not-started')).toBe(false);
    dispatch.close();
  });
});

describe('the listen after a restart (M66 qwnu3zlx, cghmo2ps)', () => {
  it('[ac:ac-po-restarcie-serwera-glowa-kolejki-st] [ac:ac-po-restarcie-glowa-kolejki-trzyma-blo] [section:qwnu3zlx] [section:cghmo2ps] after listen each repository queue takes the free lock for its head and dequeues it without a new call; the head holds the lock before its start commit', async () => {
    const holders: Array<string | null> = [];
    const commitProject = vi.fn(async (): Promise<GitCommitResult> => {
      holders.push(loopLockHolder(dir));
      return { status: 'nothing-to-commit' } as GitCommitResult;
    });
    headProject = () => project({ commitProject });
    tryTakeLoopLock(dir, 'x', 'p');
    await queueNew('b');
    await queueNew('c');
    // The restart: no loop runs, every lock is free, no head is in dequeue (the marker is not restored).
    resetLoopLocksForTests();
    expect(headInDequeueOf(dir)).toBeNull();
    dequeue = new WorkflowRunDequeue({
      store: queue,
      contextOf: (projectId) => (projectId === 'p' ? { project: headProject(), loopDeps: loopDeps(headOver) } : null),
      onStarted: (s) => startedFromQueue.push(s),
    });
    // Two projects of one repository name the same root: one queue, one take.
    expect(dequeue.dequeueAfterListen([dir, dir])).toBe(1);
    expect(loopLockHolder(dir)).toBe('b');
    expect(headInDequeueOf(dir)).toMatchObject({ mark: null });
    expect(commitProject).not.toHaveBeenCalled();

    const b = await startedFromQueueAs('b');
    expect(holders[0]).toBe('b');
    await b.run;
    // The next head follows by the usual hand-over.
    await (await startedFromQueueAs('c')).run;
    expect(startedFromQueue.map((s) => s.id)).toEqual(['b', 'c']);
    expect(loopLockHolder(dir)).toBeNull();
  });

  it('[section:qwnu3zlx] [section:cghmo2ps] a lock already held after listen makes nothing happen; a head whose context is in build waits without the lock', async () => {
    tryTakeLoopLock(dir, 'x', 'p');
    await queueNew('b');
    expect(dequeue.dequeueAfterListen([dir])).toBe(0);
    expect(loopLockHolder(dir)).toBe('x');
    resetLoopLocksForTests();
    dequeue = new WorkflowRunDequeue({ store: queue, contextOf: () => null, timers: { setInterval: () => 'h', clearInterval: () => {} } });
    expect(dequeue.dequeueAfterListen([dir])).toBe(0);
    expect(loopLockHolder(dir)).toBeNull();
    expect(dequeue.isWaiting(dir)).toBe(true);
    dequeue.close();
  });
});
