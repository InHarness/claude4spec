/**
 * 2.1.129 — M66 (Workflow Runs) — the loop: the walk of the run's workflow
 * description graph (M66 `qkwk4tui`, `k9w6q5f0`, `rj12047l`, `977hk73a`,
 * `wkck84tf`, `7ngb3k54`, `vig1wpm2`, `4933sord`, `surkms5e`, `g7e2ozoz`,
 * `2cfcivj6`, `st109le9`, `z0cvx12z`).
 *
 * A server script; in one repository at most one runs (the loop lock of
 * `./run-state.ts`, taken by the admission of `./start.ts` and released here
 * on every exit). It executes the description the run file names — by its
 * release marker or a draft's copy (M66 `1pt9rpzs`) — and nothing else: the
 * walk of `./graph-walk.ts` moves the one active instance through the graph
 * and keeps `cursor` and `nodes` in step with every move (each move is written
 * to the run file at once); the loop runs the nodes the walk stops at.
 *
 * 2.1.142 (M66 `t7abl151`, `1juyomaa`): the loop names no node type. It runs
 * every instance through the executor of its type's entry
 * (`./node-types.ts`, {@link runNode}) and gives it the engine's services —
 * the node sub-thread for a type with the trait `opensSubthread`, „commit the
 * scope”, the run of a project command; what it does around an instance
 * (the node precondition, the snapshot of the tree, the answer's block, the
 * fresh sub-thread after a restart, the effect of an answer) reads the entry.
 * On a stop it interrupts the running instance through its executor. What
 * the types do is their cards' (M71, M72, M73); the engine's services:
 *
 *  - **the node sub-thread** (M66 `4wjznbrz`) — a workflow sub-thread of the
 *    run's workflow thread, pinned `{ runPath, node, path }`, opened with what
 *    the executor gave; the result comes only through `submit_result`. A turn
 *    without a valid result gets at most {@link MAX_NUDGES} nudges, then a
 *    fresh sub-thread; after {@link MAX_ATTEMPTS} attempts (or
 *    `stopped-early`s) the executor gets no result. A question of the agent
 *    aborts its turn and goes back to the executor; the reason of the
 *    `waiting` is the type's.
 *  - **„commit the scope”** (M66 `g7e2ozoz`) — the files changed since the
 *    run's last commit and the run file; no file an instance with a
 *    sub-thread changed — no commit.
 *  - **the run of a project command** (M68) — killable, its result noted for
 *    the body of the next commit.
 *  - **the closing** (M66 `st109le9`) — an instance of the kind `end`:
 *    `done: true`, `endReason` from the end reason its executor gave, the
 *    close commit of the run file alone. The end of the top-level graph
 *    through a port without an edge closes the same way, without a reason.
 *
 * 2.1.193 (M66 `2cfcivj6`, `1juyomaa`): before every instance the loop checks
 * the run conditions of its type (the entry's `runConditions`) against the
 * project the instance executes in; an unmet one is the engine's
 * `waiting: node-unrunnable` with the node, the project, the condition and the
 * missing value, and the executor is not called. Its answer checks the
 * conditions again.
 *
 * Every `waiting` — a reason a type contributes (its executor's, or of a port
 * without an edge) or the engine's own `unclear-state` and `node-unrunnable` — is committed at once
 * in the stop commit (2.1.176, M66 `g7e2ozoz`, {@link commitStop}): the run
 * file in its durable layer and, but at `unclear-state`, the work of the
 * agents. Every answer enters `decisions[]`, and its effect
 * follows its reason ({@link answerWaiting}); an answer on a tree without the
 * working layer (another machine, the next Remote Run) repeats from its start
 * the iteration of the container the waiting instance lies in.
 *
 * The checkpoint (M66 `4933sord`): before every node, after every turn and
 * after every check the loop checks the stop marker and whether its workflow
 * thread exists; with the marker (`stop_workflow`, a stop signal of `--wait`,
 * the cancel of a Remote Run), or without the thread, it leaves with no
 * nudge, no new sub-thread and no `waiting` written, but with the stop commit
 * carrying the files the interrupted instance changed (M66 `vig1wpm2`), and
 * the run reads `interrupted` once the loop lock is released after it.
 *
 * The node precondition (M66 `surkms5e`): HEAD is the run's last commit or its
 * descendant whose commits leave the run's files untouched; otherwise
 * `waiting: unclear-state` (a resume with HEAD moved is the admission's
 * refusal `WORKFLOW_HEAD_MOVED`, `./start.ts`).
 *
 * The run file carries no thread id and no commit SHA (M66 `h1ln6guh`). After
 * a server restart every instance with a node sub-thread starts in a fresh one.
 * The value of the context-type registry and the opening of a sub-thread come
 * from the executor of its type (M66 `8icfbtzp`); the loop names no value.
 *
 * 2.1.134 (M66 `vhzwphy5`, `0xhb15qq`): the loop alone writes the run file,
 * through the content-write primitive — the record store of the
 * `workflow-runs` root, taken from the project's live context at each write
 * ({@link persistWorkflowRunFile}), so every write is an
 * atomic swap with no visible temp file and reaches the interface as
 * `file:changed` with the origin `server`. The walk moves synchronously, so
 * the writes are queued in order ({@link write}) and the queue is drained
 * ({@link flushWrites}) before anything reads the file from the disk — a
 * turn of a context agent, a commit, the end of the run and its report — and
 * before every read of the tree (a snapshot, the files to commit, the node
 * precondition): no read of the tree runs while a write is in flight, so the
 * primitive's hidden temp file never enters a snapshot. A root without a
 * store (fixtures) is written at once, without the primitive.
 */
import type { ImplementationCheck } from '../../shared/implementations.js';
import type { ChatContextType } from '../../shared/entities.js';
import {
  STEP_CLOSE,
  STEP_WAITING,
  STOP_INTERRUPTED,
  STOP_WAITING,
  TRAILER_DONE,
  TRAILER_STEP,
  TRAILER_STOP,
  TRAILER_WORKFLOW_RUN,
  type WorkflowStopKind,
  type WorkflowInstancePath,
  type WorkflowRunFile,
  type WorkflowRunState,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import { CHECK_COMMAND_NOT_FOUND, runCheck as defaultRunCheck, type CheckRunResult, type RunCheckOptions } from './check-runner.js';
import { projectlessGit, type GitServiceProjectless } from '../services/git.js';
import { contextTypeRowOf, projectContextTypeRows } from '../services/context-types/registry.js';
import type { ContextTypeRow } from '../services/context-types/row.js';
import type { CreateWorkflowThreadInput, OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import type { WorkflowDeclaration, WorkflowStartContext } from './declaration.js';
import { describedNodes, type WorkflowDescription, type WorkflowDescriptionNode } from './description.js';
import {
  answerInstance,
  applyNodeOutcome,
  decisionContextAt,
  enterAt,
  lastRepeatableBefore,
  leaveNode,
  nodeAt,
  startWalk,
  type GraphWalk,
  type WalkDescription,
  type WalkStep,
} from './graph-walk.js';
import {
  ENGINE_WAITING_REASON,
  ENGINE_WAITING_REASONS,
  NODE_UNRUNNABLE_REASON,
  nodeTreeEffect,
  nodeTypeEntry,
  nodeTypePorts,
  type WorkflowNodeOutcome,
  type WorkflowNodeRunProject,
  type WorkflowNodeServices,
  type WorkflowNodeTypeEntry,
  type WorkflowSubthreadOpening,
  type WorkflowSubthreadOutcome,
} from './node-types.js';
import {
  commitScopePaths,
  filesChangedSince,
  filesToCommitSince,
  scopeSnapshot,
  snapshotChanges,
  stepPrecondition,
  takeTreeSnapshot,
  type ScopeSnapshot,
  type WorkflowCommitScopePaths,
} from './posture.js';
import {
  failedWorkflowReport,
  workflowRunReportFromRepo,
  type WorkflowReportDescription,
  type WorkflowReportEnd,
  type WorkflowRunReport,
} from './report.js';
import { nodeResultSchema } from './result-schema.js';
import { PENDING_WORKFLOW_RESULTS, workflowPinKey, type PendingWorkflowResults, type WorkflowNodeResult } from './role-results.js';
import {
  durableLayer,
  parseWorkflowRunFile,
  readWorkflowRunFile,
  restartCursorIteration,
  serializeWorkflowRunFile,
  persistWorkflowRunFile,
  workflowRunRelPath,
  writeWorkflowRunFile,
  type WorkflowRunsRoot,
} from './run-file.js';
import { changedPaths, commitMessage, commitsChangedPaths, fileAtHead, runCommits, type WorkflowTreeReader } from './run-git.js';
import { loopRunOf, releaseLoopLock, type LoopRunHandle } from './run-state.js';
import {
  admitWorkflowStart,
  WorkflowStartRefusalError,
  type AdmittedWorkflowStart,
  type WorkflowStartDeps,
  type WorkflowStartProject,
  type WorkflowStartRequest,
} from './start.js';

/** A turn without a valid result gets at most this many nudges in the same sub-thread (M66 `4wjznbrz`). */
export const MAX_NUDGES = 2;
/** Attempts of one instance with a node sub-thread (fresh sub-threads without a valid result, or `stopped-early`) before the service hands the executor no result (M66 `4wjznbrz`). */
export const MAX_ATTEMPTS = 3;
/** `answeredBy` of a person's answer in `decisions[]`. */
export const ANSWERED_BY_USER = 'user';

// 2.1.142 (M66 `1juyomaa`): the gate answers are the `wait` type's executor's (`./node-types.ts`).
export { GATE_ANSWER_HINT, GATE_APPROVE_ANSWERS, GATE_REJECT_ANSWERS, gateAnswerPort, gateQuestionAgain, isGateRejection } from './node-types.js';

/**
 * M66 `2cfcivj6`: the block the engine adds to the prompt of the first
 * instance whose type has the trait `acceptsAnswer` that runs after an answer
 * its type does not take as the instance's data — the question and the
 * answer. There is no placeholder of the answer in the prompts.
 */
export function engineAnswerBlock(question: string, answer: string): string {
  return `The run waited with this question:\n${question}\n\nThe person's answer:\n${answer}`;
}

const NUDGE =
  'Your turn ended without a valid result. Call submit_result now with your result, fixing what it refused if it did.';

// ── deps and results ──────────────────────────────────────────────────────────

/** 2.1.114 (M66 `7ngb3k54`): the thread store as the loop sees it. */
export interface WorkflowThreadPort {
  /** The id of the workflow thread whose `workflow_run_pin.runPath` is `runPath` on this machine, or `null`. */
  findByRunPath(runPath: string): string | null;
  /** M05 `c11y42w7`: founds a workflow thread without a turn; returns its id. */
  create(input: CreateWorkflowThreadInput): string;
  /** The checkpoint (M66 `4933sord`): whether the thread still exists. Absent — it is taken as existing. */
  exists?(threadId: string): boolean;
  /**
   * M05 `64bwom2r`, M66 `wkck84tf`: the server function "mark workflow thread as
   * settled" — called once the run leaves `running` (`waiting`, `done` or
   * `interrupted`): 2.2.43 (M66 `cghmo2ps`) after the commit and BEFORE the
   * loop lock is released or handed over to the head of the start queue.
   */
  markSettled(threadId: string): void;
}

export interface WorkflowLoopDeps extends WorkflowStartDeps {
  /** M05 "open thread and run turn" — the server function of a turn ordered by a server process. */
  runTurn: (input: OpenThreadAndRunTurnInput) => Promise<OpenThreadAndRunTurnResult>;
  /** Where the run's workflow thread is found or founded. */
  workflowThreads: WorkflowThreadPort;
  /**
   * `stop_workflow`: aborts the turn in progress of every sub-thread of the workflow thread.
   * 2.2.18 (M46 `hpts6yqk`, `eexh96s5`): the abort of a sub-thread turn is a conscious abort
   * of a caller — a turn it delegated through `runTransagent` (in this or another project)
   * is aborted with it through the caller's signal; the delegated thread stays and can be
   * continued.
   */
  abortSubThreadTurns?: (workflowThreadId: string) => void;
  git?: Pick<GitServiceProjectless, 'commitPaths'> & WorkflowTreeReader;
  results?: PendingWorkflowResults;
  /** Runs one check command in the project directory. Default: the M68 command executor. */
  runCheck?: (check: ImplementationCheck, opts: RunCheckOptions) => Promise<CheckRunResult>;
  /**
   * 2.2.47 (M68 `0gigzc06`): whether POSIX `sh` is available, passed to the
   * check runner; tests fake a platform without it. Default: the executor's probe.
   */
  shAvailable?: () => boolean;
  /**
   * The description the run executes. Default: read by the run file's
   * `releaseSha` through the project's `workflowSource`, or the draft's copy
   * (M66 `1pt9rpzs`).
   */
  describe?: (file: WorkflowRunFile) => Promise<WorkflowDescription> | WorkflowDescription;
  /** Where a run's error is reported; the run itself never rejects. */
  log?: (message: string, err?: unknown) => void;
  memory?: WorkflowLoopMemory;
  /**
   * 2.1.193 (M66 `drq85i8v`): called once the start is admitted (the loop lock
   * is held), before anything of the run is written — the check of the
   * dispatch index (a resume through the agent's channel only of a run
   * dispatched from the turn's project). A throw refuses the start: the lock
   * is released and nothing of the run is written. It writes nothing itself.
   */
  checkAdmitted?: (admitted: { id: string; start: AdmittedWorkflowStart['start'] }) => void;
  /**
   * 2.1.193 (M66 `1o5r047d`): called once every step that may still refuse
   * the start is behind (the description read, the workflow thread made sure
   * of, the run file of a new run or of an answer on disk), with the loop lock
   * held and before the loop moves its first node — the dispatch index writes
   * the dispatcher of a new run, or the next `start_seq` of a resumed one,
   * here, so no transition of the run outruns the write and no refused start
   * leaves a row behind. A throw refuses the start and releases the lock.
   * 2.2.43 (M66 `4x1gaif3` step 11): at a resume of a head in dequeue it runs
   * first and answers `true` when the run's `start_seq` grew (it has an index
   * row) — the live entry ends at once; otherwise (no row) it ends as the loop
   * starts, so a failure before leaves the entry live.
   */
  onAdmitted?: (admitted: { id: string; start: AdmittedWorkflowStart['start'] }) => boolean | void;
  /**
   * 2.1.193 (M66 `0inanmbo`): called every time the run leaves `running`
   * (`waiting`, `interrupted` or `done`) — after the commit, after the
   * workflow thread is settled and after the loop lock is released or (2.2.43,
   * M66 `cghmo2ps`) handed over to the head of the start queue, so the state
   * read then is already derived and an immediate resume of the dispatcher
   * finds the repository busy and queues behind the head. Its failure is
   * logged, never thrown.
   */
  onLeftRunning?: (run: { id: string; end: WorkflowRunEnd }) => void;
}

/** How a run ended. */
export type WorkflowRunEnd =
  | { state: 'done' }
  | { state: 'waiting'; reason: string }
  | {
      state: 'interrupted';
      error: string;
      /** The loop left at a checkpoint — `stop`, or `thread-gone`. Absent — the run stopped on an error. */
      stopped?: LoopStopReason;
    };

/** Why the loop left at a checkpoint (M66 `4933sord`). */
export type LoopStopReason = 'stop' | 'thread-gone';

export interface StartedWorkflowRun {
  id: string;
  /** `<id>.json` — the `path` of the run in the runs root. */
  path: string;
  rootId: string;
  /** The run's workflow thread on this machine. */
  threadId: string;
  /** The run, already going; resolves once the loop lock is released. Never rejects. */
  run: Promise<WorkflowRunEnd>;
  /** The report of the run's exit; resolves before {@link run}. Never rejects. */
  report: Promise<WorkflowRunReport>;
}

/**
 * What the process remembers about runs between their exits (lifetime
 * `proces`): the error a run stopped on — its report then reads `failed`. A
 * restart forgets it. The snapshot before an instance with a sub-thread is not
 * here but in the run file's working layer (`instanceSnapshot`, M66
 * `vhzwphy5`, `surkms5e`), so a resume after a restart of the server reads it.
 */
export class WorkflowLoopMemory {
  readonly failures = new Map<string, string>();
  key(repoRoot: string, runId: string, at = ''): string {
    return `${repoRoot}\0${runId}\0${at}`;
  }
}

export const WORKFLOW_LOOP_MEMORY = new WorkflowLoopMemory();

// ── start ─────────────────────────────────────────────────────────────────────

/**
 * Starts a new run or resumes one. Every refusal ({@link WorkflowStartRefusalError})
 * is thrown before the loop begins; on success the loop runs on its own and
 * the call returns at once (the route answers `202`).
 */
export async function startWorkflowRun(
  project: WorkflowStartProject,
  request: WorkflowStartRequest,
  deps: WorkflowLoopDeps,
): Promise<StartedWorkflowRun> {
  const admitted = await admitWorkflowStart(project, request, deps);
  const { repoRoot } = admitted.ctx;
  const id = admitted.file.id;
  const memory = deps.memory ?? WORKFLOW_LOOP_MEMORY;
  // 2.2.43 (M66 `cghmo2ps`): every release of the lock — a refusal without a loop, or the
  // loop's exit — hands it over to the head of the start queue, or releases it plainly.
  // A failing hand-over never keeps the lock at a run that no longer runs: it is logged and
  // the lock is released plainly (a no-op when the hand-over already moved it on).
  const handOverLock = (): void => {
    try {
      (deps.handOverLock ?? releaseLoopLock)(repoRoot, id);
    } catch (err) {
      deps.log?.(`workflow run ${id}: the hand-over of the loop lock failed; releasing it`, err);
      releaseLoopLock(repoRoot, id);
    }
  };
  let handedOver = false;
  try {
    deps.checkAdmitted?.({ id, start: admitted.start });
    const description = deps.describe ? await deps.describe(admitted.file) : admitted.description;
    // 2.2.43 (M66 `4x1gaif3` step 11): a resume of a head in dequeue — its `start_seq` grows
    // first and its live entry ends, then the workflow thread and the run. A run without an
    // index row keeps its entry live until the loop starts.
    const dequeuedResume = deps.dequeue && admitted.start !== 'new' ? deps.dequeue : null;
    let entryEndsAtLoop = false;
    if (dequeuedResume) {
      const grewStartSeq = deps.onAdmitted?.({ id, start: admitted.start }) === true;
      if (grewStartSeq) dequeuedResume.endEntry();
      else entryEndsAtLoop = true;
    }
    // Before the first node and before a new run's file is written: a failure here
    // ends the start with nothing written and the lock released.
    const threadId = ensureWorkflowThread(deps.workflowThreads, admitted);
    const handle = loopRunOf(repoRoot, id) ?? { runId: id, stopRequested: false, abortTurn: null };
    handle.abortTurn = deps.abortSubThreadTurns ? () => deps.abortSubThreadTurns!(threadId) : null;
    // M66 `1pt9rpzs`, `2cfcivj6`: a resume on a tree without the working layer (a fresh
    // clone, the next Remote Run) starts from the run's last commit.
    const freshTree = admitted.start !== 'new' && (await workingLayerIsCommitted(admitted));
    const ctx = prepare(admitted, description, deps, memory, threadId, handle, freshTree);
    // The file of a new run, or of an answer, is on disk before the start returns.
    await flushWrites(ctx);
    // M66 `1o5r047d`: the dispatch index is written last, before the first node.
    if (!dequeuedResume) deps.onAdmitted?.({ id, start: admitted.start });
    memory.failures.delete(memory.key(repoRoot, id));
    // M66 `4x1gaif3`: a resume without an index row ends its live entry as the loop starts.
    if (entryEndsAtLoop) dequeuedResume!.endEntry();
    const ended = runLoop(ctx).then(async (loopEnd) => {
      const end = await settledWrites(ctx, loopEnd);
      if (end.state === 'interrupted' && !end.stopped) memory.failures.set(memory.key(repoRoot, id), end.error);
      return { end, report: await exitReport(ctx, end) };
    });
    // 2.2.43 (M66 `cghmo2ps`, `wkck84tf`, `0inanmbo`): the exit of `running` in order — the
    // commit (in the loop), the settle of the workflow thread, the hand-over of the lock to the
    // head of the start queue (or its plain release), the delivery to the dispatcher.
    const run = ended
      .then((x) => x.end)
      .then(
        (end) => {
          // M66 `wkck84tf`: the run left `running` — its workflow thread is settled (M05 `64bwom2r`).
          settleWorkflowThread(deps, threadId);
          handOverLock();
          // M66 `0inanmbo`: the dispatcher of the run (if any) is told — after the commit, the
          // settle and the release or hand-over of the lock.
          try {
            deps.onLeftRunning?.({ id, end });
          } catch (err) {
            deps.log?.(`workflow run ${id}: the delivery to its dispatcher failed`, err);
          }
          return end;
        },
        (err: unknown) => {
          handOverLock();
          throw err;
        },
      );
    handedOver = true;
    return { id, path: workflowRunRelPath(id), rootId: admitted.runsRoot.rootId, threadId, run, report: ended.then((x) => x.report) };
  } finally {
    // M66 `cghmo2ps`: a refusal that releases the lock without a loop hands it over too.
    if (!handedOver) handOverLock();
  }
}

/**
 * M66 `7ngb3k54`: the run's workflow thread, made sure of before the first
 * node. A resume finds it by the `runPath` of its run pin; without one on this
 * machine — and at a new run — a thread is founded with the run pin.
 */
export function ensureWorkflowThread(threads: WorkflowThreadPort, admitted: Pick<AdmittedWorkflowStart, 'file'>): string {
  const runPath = workflowRunRelPath(admitted.file.id);
  const found = threads.findByRunPath(runPath);
  if (found) return found;
  return threads.create({
    title: workflowThreadTitle(admitted.file.workflowProject, admitted.file.id),
    workflowRunPin: { runPath, workflow: admitted.file.workflowProject, input: admitted.file.input },
  });
}

/** Marks the run's workflow thread as settled; a failure is logged, never thrown — the run never rejects. */
function settleWorkflowThread(deps: Pick<WorkflowLoopDeps, 'workflowThreads' | 'log'>, threadId: string): void {
  try {
    deps.workflowThreads.markSettled(threadId);
  } catch (err) {
    deps.log?.(`marking workflow thread ${threadId} as settled failed`, err);
  }
}

/** The title of a run's workflow thread. */
export function workflowThreadTitle(workflow: string, runId: string): string {
  return `${workflow} — ${runId}`;
}

/** The report of a refused start: `failed`, with the refusal. */
export function refusedWorkflowStartReport(err: unknown): WorkflowRunReport {
  if (err instanceof WorkflowStartRefusalError) return failedWorkflowReport(`${err.code}: ${err.message}`);
  return failedWorkflowReport(err instanceof Error ? err.message : String(err));
}

/**
 * The report of a run that is not running, as the read of a run answers it:
 * an `interrupted` run whose last loop in this process stopped on an error is
 * `failed` with that error.
 */
export async function workflowRunReportOf(
  description: WorkflowReportDescription | null,
  file: WorkflowRunFile,
  state: Exclude<WorkflowRunState, 'running'>,
  repoRoot: string,
  memory: WorkflowLoopMemory = WORKFLOW_LOOP_MEMORY,
): Promise<WorkflowRunReport> {
  const failure = state === 'interrupted' ? memory.failures.get(memory.key(repoRoot, file.id)) : undefined;
  const end: WorkflowReportEnd = failure !== undefined ? { state: 'failed', error: failure } : { state };
  return workflowRunReportFromRepo(description, file, end, repoRoot);
}

async function exitReport(ctx: RunCtx, end: WorkflowRunEnd): Promise<WorkflowRunReport> {
  try {
    const file = readWorkflowRunFile(ctx.runsRoot, ctx.id);
    if (!file) return failedWorkflowReport(`Workflow run ${ctx.id} failed: its run file is gone from the working tree.`);
    const reportEnd: WorkflowReportEnd =
      end.state === 'interrupted' ? (end.stopped ? { state: 'interrupted' } : { state: 'failed', error: end.error }) : { state: end.state };
    return await workflowRunReportFromRepo(ctx.description, file, reportEnd, ctx.repoRoot);
  } catch (err) {
    ctx.deps.log?.(`workflow run ${ctx.id}: the report could not be composed`, err);
    return failedWorkflowReport(`Workflow run ${ctx.id}: the report could not be composed (${err instanceof Error ? err.message : String(err)}).`);
  }
}

// ── waiting and answers (pure over the walk) ──────────────────────────────────

/** A move of the loop: a move of the walk, or a `waiting` the loop writes itself. */
export type LoopStep = WalkStep | { kind: 'ask'; at: WorkflowInstancePath; reason: string; question: string };

/** A stop of the loop on a question to the person. */
export class NodeWaiting extends Error {
  constructor(
    readonly reason: string,
    readonly at: WorkflowInstancePath,
    readonly question: string,
  ) {
    super(question);
    this.name = 'NodeWaiting';
  }
}

/** A kept answer to the own `waiting` of an instance, taken by its executor when the walk reaches it again. */
export interface KeptAnswer {
  at: WorkflowInstancePath;
  answer: string;
  question: string;
  reason: string;
}

/** What an answer does to the loop besides its first move. */
export interface AnsweredWaiting {
  /** The block appended to the next turn of an instance whose type has the trait `acceptsAnswer`; `null` after an answer the executor took. */
  promptBlock: string | null;
  /** `unclear-state`: the current tree and HEAD are taken as expected once. */
  acceptState: boolean;
  /** An answer to an instance's own `waiting` kept until the walk comes back to its instance (a repeated iteration). */
  waitAnswer: KeptAnswer | null;
  /** The first move of the walk after the answer. */
  move: () => LoopStep;
}

/**
 * The effect of an answer to the `waiting` with `reason` at `at`, by the
 * entry of the instance's type (M66 `t7abl151`, `2cfcivj6`):
 *  - `engine` — the engine's own reason (`unclear-state`, `node-unrunnable`): the instance repeats;
 *  - a port of the type whose `waiting` has the reason — that port's `onAnswer`;
 *  - a reason the type contributes otherwise — the instance starts anew;
 *  - the instance's own `waiting` — its executor takes the answer (`executor`), or the instance repeats.
 */
type AnswerEffect = { kind: 'engine' } | { kind: 'port'; onAnswer: 'repeat-instance' | 'repeat-repeatable-before' | 'executor' } | { kind: 'type-reason' } | { kind: 'own'; executor: boolean };

function answerEffectAt(walk: Pick<GraphWalk, 'description'>, at: WorkflowInstancePath, reason: string): AnswerEffect {
  if (ENGINE_WAITING_REASONS.includes(reason)) return { kind: 'engine' };
  let node: WorkflowDescriptionNode;
  try {
    node = nodeAt(walk.description, at);
  } catch {
    return { kind: 'engine' };
  }
  const entry = nodeTypeEntry(node.type);
  if (!entry) return { kind: 'engine' };
  for (const p of nodeTypePorts(node)) {
    if (p.withoutEdge.kind === 'waiting' && p.withoutEdge.waitingReason === reason) return { kind: 'port', onAnswer: p.withoutEdge.onAnswer };
  }
  if (entry.waitingReasons.includes(reason)) return { kind: 'type-reason' };
  return { kind: 'own', executor: entry.executor.answer !== undefined };
}

/**
 * The move that enters the instance `at` again; an instance already `done`
 * that is no `end` node is where a closing waited (`unclear-state` at the end
 * of the top-level graph), and the walk closes again.
 */
function reenter(walk: GraphWalk, at: WorkflowInstancePath): LoopStep {
  const state = walk.file.nodes[at];
  if (state?.status === 'done') {
    try {
      if (nodeTypeEntry(nodeAt(walk.description, at).type)?.kind !== 'end') return { kind: 'end' };
    } catch {
      // A path out of the description: enter it and let the walk refuse it.
    }
  }
  return enterAt(walk, at);
}

/** Where the walk goes on from the file as it is: the cursor's instance again, or the entry. */
function fromCursor(walk: GraphWalk): LoopStep {
  return walk.file.cursor === null ? startWalk(walk) : reenter(walk, walk.file.cursor);
}

/**
 * M66 `2cfcivj6`: the answer to the run's `waiting`. It enters `decisions[]`,
 * `waiting` is cleared, and the effect follows the reason:
 *  - the instance's own `waiting` (a `wait` node) — its executor takes the
 *    answer ({@link answerInstance}): the answer is its data and picks its port;
 *  - a port `waiting` — the port's `onAnswer` in the entry: the instance runs
 *    again (`checks-failed`), the last instance before it whose type is
 *    `repeatableOnNoChanges` runs again in a fresh sub-thread (`no-changes`),
 *    or its executor takes the answer (`max-rounds`);
 *  - `unclear-state` — the current tree and HEAD are taken as expected and the instance repeats;
 *  - `node-unrunnable` — the instance is entered again, so its run conditions are checked again;
 *  - another reason of the type (`no-valid-result`, `role-question`) — the instance starts anew.
 * An answer its executor does not take goes to the next turn of the first
 * instance whose type has the trait `acceptsAnswer` ({@link engineAnswerBlock}).
 *
 * With `freshTree` — no working layer in the tree — every reason repeats from
 * its start the iteration of the container the instance lies in, in the state
 * of the run's last commit ({@link restartCursorIteration}); an answer to an
 * instance's own `waiting` is kept for it until the walk reaches it again.
 * `walk.file` is changed in place (replaced on `freshTree`).
 */
export function answerWaiting(walk: GraphWalk, answer: string, opts: { freshTree: boolean; now: Date; answeredBy?: string }): AnsweredWaiting {
  const w = walk.file.waiting;
  if (!w) throw new Error('the run is not waiting');
  walk.file.decisions.push({
    at: w.at,
    reason: w.reason,
    question: w.question,
    answer,
    answeredAt: opts.now.toISOString(),
    answeredBy: opts.answeredBy ?? ANSWERED_BY_USER,
  });
  walk.file.waiting = null;
  const effect = answerEffectAt(walk, w.at, w.reason);
  const own = effect.kind === 'own' && effect.executor;
  const promptBlock = own ? null : engineAnswerBlock(w.question, answer);
  const acceptState = !own && w.reason === ENGINE_WAITING_REASON;
  const answered = { answer, question: w.question, reason: w.reason };

  if (opts.freshTree) {
    const restarted = restartCursorIteration({ ...walk.file, cursor: walk.file.cursor ?? w.at });
    walk.file = restarted;
    walk.onTransition?.(walk.file);
    return {
      promptBlock,
      acceptState,
      waitAnswer: own ? { at: w.at, ...answered } : null,
      move: () => fromCursor(walk),
    };
  }

  if (own) return { promptBlock: null, acceptState: false, waitAnswer: null, move: () => answerInstance(walk, w.at, answered) };
  const base = { promptBlock, acceptState, waitAnswer: null };
  if (effect.kind === 'port') {
    switch (effect.onAnswer) {
      case 'executor':
        return { ...base, move: () => answerInstance(walk, w.at, answered) };
      case 'repeat-repeatable-before':
        return { ...base, move: () => enterAt(walk, lastRepeatableBefore(walk, w.at) ?? w.at) };
      case 'repeat-instance':
        return { ...base, move: () => enterAt(walk, w.at) };
    }
  }
  // `unclear-state`, another reason of the type, and a reason the engine does not know.
  return { ...base, move: () => reenter(walk, w.at) };
}

/**
 * M66 `st109le9`: the closing of the run in its file — `done: true`, the
 * `endReason` the executor of the instance of the kind `end` gave (`null`
 * without one, as at the end of the top-level graph through a port without an
 * edge), that instance `done`, `finishedAt` — the moment of the closing (ISO),
 * written only here, after `done` and `endReason` —
 * no cursor, no snapshot. Pure over `file`.
 */
export function markRunDone(file: WorkflowRunFile, endAt: WorkflowInstancePath | null, reason: string | null, finishedAt: Date): void {
  if (endAt !== null) file.nodes[endAt] = { ...(file.nodes[endAt] ?? {}), status: 'done' };
  file.done = true;
  file.endReason = reason;
  file.finishedAt = finishedAt.toISOString();
  file.cursor = null;
  file.treeSnapshot = null;
  file.instanceSnapshot = null;
}

// 2.1.142 (M66 `1juyomaa`): the commands of a `checks` instance are its type's executor's (`./node-types.ts`).
export { checkCommandsOf, workflowCheckFindingText } from './node-types.js';

/** The subject of a commit node: the rendered `subject`, one line, never starting with `run <runId>: ` (M56 `cd3mxjn7`). */
export function commitSubject(rendered: string, fallback: string): string {
  let subject = (rendered.split(/\r?\n/)[0] ?? '').trim();
  for (;;) {
    const stripped = subject.replace(/^run\s+\S+:\s*/i, '').trim();
    if (stripped === subject) break;
    subject = stripped;
  }
  return subject || fallback;
}

// ── the run's context ─────────────────────────────────────────────────────────

/** M66 `4933sord`: the loop leaves at a checkpoint — a stop, or its workflow thread is gone. */
class LoopStopped extends Error {
  constructor(readonly reason: LoopStopReason) {
    super(reason === 'stop' ? 'the run was stopped' : "the run's workflow thread no longer exists");
    this.name = 'LoopStopped';
  }
}

interface RunCtx {
  deps: WorkflowLoopDeps;
  wctx: WorkflowStartContext;
  runsRoot: WorkflowRunsRoot;
  repoRoot: string;
  id: string;
  runPath: string;
  threadId: string;
  handle: LoopRunHandle;
  git: Pick<GitServiceProjectless, 'commitPaths'> & WorkflowTreeReader;
  results: PendingWorkflowResults;
  memory: WorkflowLoopMemory;
  /** The walk over the run's description; `walk.file` is the run file the loop alone writes. */
  walk: GraphWalk;
  /** The run's whole description — the report reads its `outputs` (M66 `6eai970x`). */
  description: WorkflowDescription;
  /** The first move of the loop: a new run's entry, an answer's effect or a resume. */
  firstMove: () => Promise<LoopStep>;
  /** The answer's block for the next turn of an instance whose type has the trait `acceptsAnswer` (M66 `2cfcivj6`). */
  promptBlock: string | null;
  /** `unclear-state` answered: the current tree and HEAD are taken as expected once. */
  acceptState: boolean;
  /** An answer to an instance's own `waiting` waiting for the walk to reach its instance again. */
  waitAnswer: KeptAnswer | null;
  /** The move the service „commit the scope” made before its commit, taken when the executor leaves through that port. */
  premoved: { at: WorkflowInstancePath; port: string; step: LoopStep } | null;
  /** Whether an instance with a sub-thread changed a file since the run's last commit; `null` — unknown (a resume). */
  agentChanged: boolean | null;
  /**
   * The result line of every check since the run's last commit other than a stop commit, for the body of the
   * next commit; on a resume, read back from the stop commits since then ({@link recoverStopCommits}).
   */
  checkLines: string[];
  /** How many of {@link checkLines} a stop commit already carries; a later stop commit carries the rest. */
  checkLinesInStop: number;
  /**
   * 2.1.176 (M66 `g7e2ozoz`, M73 `jlp91gs6`): a stop commit since the run's last commit other than a stop
   * commit carries the agents' work — it counts as a change, so the service „commit the scope” commits even
   * with no file changed since that stop commit.
   */
  stopWork: boolean;
  /**
   * 2.1.176 (M66 `surkms5e`): the instance whose partial work the stop commit carries; its next sub-threads'
   * prompt gets one sentence saying the tree holds it. `null` — none.
   */
  partialWorkAt: WorkflowInstancePath | null;
  /** 2.1.134: the queued writes of the run file through the record store, in order ({@link write}). */
  writes: Promise<void>;
  /** The first queued write that failed, until {@link flushWrites} throws it. */
  writeFailure: { error: unknown } | null;
}

/** M66 `4933sord`: the checkpoint — the stop marker and the workflow thread. */
function checkpoint(ctx: RunCtx): void {
  if (ctx.handle.stopRequested) throw new LoopStopped('stop');
  const threads = ctx.deps.workflowThreads;
  if (threads.exists && !threads.exists(ctx.threadId)) throw new LoopStopped('thread-gone');
}

/**
 * M66 `1pt9rpzs`: whether the run file in the tree is exactly the one of the
 * run's last commit — the durable layer with no working layer over it, as in a
 * fresh clone or the next Remote Run. A read that fails counts as a working
 * layer present.
 */
async function workingLayerIsCommitted(admitted: Pick<AdmittedWorkflowStart, 'ctx' | 'file'>): Promise<boolean> {
  try {
    const scope = commitScopePaths(null, admitted.ctx, admitted.file.id);
    const committed = await fileAtHead(admitted.ctx.repoRoot, scope.runFile);
    if (committed === null) return false;
    return serializeWorkflowRunFile(parseWorkflowRunFile(committed)) === serializeWorkflowRunFile(admitted.file);
  } catch {
    return false;
  }
}

/**
 * The context of an admitted start and its first move: a new run's file is
 * written and the walk enters the description's `entry`; an answer goes
 * through {@link answerWaiting}; a resume of an `interrupted` run follows
 * {@link resumeInterrupted}.
 */
function prepare(
  admitted: AdmittedWorkflowStart,
  description: WorkflowDescription,
  deps: WorkflowLoopDeps,
  memory: WorkflowLoopMemory,
  threadId: string,
  handle: LoopRunHandle,
  freshTree: boolean,
): RunCtx {
  const { ctx: wctx, runsRoot, file } = admitted;
  const walkDescription: WalkDescription = description;
  const ctx: RunCtx = {
    deps,
    wctx,
    runsRoot,
    repoRoot: wctx.repoRoot,
    id: file.id,
    runPath: workflowRunRelPath(file.id),
    threadId,
    handle,
    git: deps.git ?? { commitPaths: projectlessGit.commitPaths, changedPaths },
    results: deps.results ?? PENDING_WORKFLOW_RESULTS,
    memory,
    walk: { description: walkDescription, file },
    description,
    firstMove: async () => startWalk(ctx.walk),
    promptBlock: null,
    acceptState: false,
    waitAnswer: null,
    premoved: null,
    agentChanged: admitted.start === 'new' ? false : null,
    checkLines: [],
    checkLinesInStop: 0,
    stopWork: false,
    partialWorkAt: null,
    writes: Promise.resolve(),
    writeFailure: null,
  };
  ctx.walk.onTransition = (f) => write(ctx, f);
  ctx.walk.beforeNode = () => checkpoint(ctx);

  if (admitted.start === 'new') {
    write(ctx, file);
    return ctx;
  }
  if (admitted.start === 'answer' && file.waiting && admitted.answer) {
    const answered = answerWaiting(ctx.walk, admitted.answer, {
      freshTree,
      now: now(deps),
      ...(admitted.answeredBy ? { answeredBy: admitted.answeredBy } : {}),
    });
    ctx.promptBlock = answered.promptBlock;
    ctx.acceptState = answered.acceptState;
    ctx.waitAnswer = answered.waitAnswer;
    ctx.firstMove = async () => answered.move();
    write(ctx, ctx.walk.file);
    if (freshTree) log(ctx, 'answered on a tree without its working layer: the iteration of the waiting instance repeats from its start');
    return ctx;
  }
  if (admitted.start === 'resume') ctx.firstMove = () => resumeInterrupted(ctx, freshTree);
  return ctx;
}

/**
 * M66 `surkms5e`, `1pt9rpzs`: the first move of a resumed `interrupted` run.
 * Without the working layer the run starts from its last commit: the
 * iteration of the cursor's container repeats from its start. On the same
 * machine an interrupted instance with a sub-thread does not go on on its
 * changes: the tree is compared with the snapshot of the stop commit (2.1.176,
 * which replaces the one before the instance) or, after a stop without one, with
 * the snapshot taken before it; with no
 * file changed it starts anew in a fresh sub-thread, with files changed the
 * run waits with `unclear-state`, whose answer repeats it on those changes.
 */
async function resumeInterrupted(ctx: RunCtx, freshTree: boolean): Promise<LoopStep> {
  const walk = ctx.walk;
  if (freshTree) {
    walk.file = restartCursorIteration(walk.file);
    write(ctx, walk.file);
    log(ctx, 'resumed without the working layer: the iteration of the cursor repeats from its start');
    return fromCursor(walk);
  }
  const cursor = walk.file.cursor;
  if (cursor === null) return startWalk(walk);
  // M66 `t7abl151`: an instance whose type opens a sub-thread starts after a restart in a fresh one.
  let agent = false;
  try {
    agent = nodeTypeEntry(nodeAt(walk.description, cursor).type)?.traits.opensSubthread != null && walk.file.nodes[cursor]?.status === 'running';
  } catch {
    agent = false;
  }
  if (agent) {
    const scope = scopeOf(ctx);
    const snapshot = interruptedInstanceSnapshot(walk.file, cursor);
    const changed = await filesChangedSince(snapshot, scope, ctx.repoRoot, ctx.git);
    if (!changed.ok) {
      return { kind: 'ask', at: cursor, reason: 'unclear-state', question: `The run was interrupted in ${cursor}, and the tree could not be compared with its snapshot: ${changed.message}. Repeat the instance on the current tree, taking it and HEAD as expected?` };
    }
    if (changed.paths.length > 0) {
      return {
        kind: 'ask',
        at: cursor,
        reason: 'unclear-state',
        question: `The run was interrupted in ${cursor}. Files changed since its snapshot: ${changed.paths.join(', ')}. Repeat the instance on the current tree, taking it and HEAD as expected?`,
      };
    }
    log(ctx, `resumed after an interruption: ${cursor} starts anew in a fresh sub-thread`);
  }
  return reenter(walk, cursor);
}

/**
 * 2.1.176 (M66 `g7e2ozoz`, `1pt9rpzs`, M73 `jlp91gs6`): what a resume or an
 * answer takes over from the stop commits made since the run's last commit
 * other than a stop commit (a commit `waiting` of a run before 2.1.176 counts
 * as one without work): the check result lines they carry, oldest first, for
 * the body of the next commit of the service „commit the scope”; and, when
 * one of them carries a file besides the run file, the agents' work — it
 * counts as a change, and the instance it names gets the sentence about its
 * partial work. A history that cannot be read is logged and taken as no stop
 * commit.
 */
async function recoverStopCommits(ctx: RunCtx): Promise<void> {
  try {
    const commits = await runCommits(ctx.repoRoot, ctx.id);
    const stops: { sha: string; step: string | null }[] = [];
    for (const c of commits) {
      if (c.stop === null && c.step !== STEP_WAITING) break;
      if (c.stop !== null) stops.push(c);
    }
    if (stops.length === 0) return;
    const runFile = scopeOf(ctx).runFile;
    const lines: string[] = [];
    let workAt: WorkflowInstancePath | null = null;
    let work = false;
    for (const c of stops.reverse()) {
      lines.push(...stopCommitCheckLines(await commitMessage(ctx.repoRoot, c.sha)));
      const files = (await commitsChangedPaths(ctx.repoRoot, [c.sha])).filter((p) => p !== runFile);
      if (files.length > 0) {
        work = true;
        workAt = c.step;
      }
    }
    ctx.checkLines = lines;
    ctx.checkLinesInStop = lines.length;
    if (work) {
      ctx.stopWork = true;
      ctx.agentChanged = true;
      ctx.partialWorkAt = workAt;
      log(ctx, `resumed from a stop commit carrying the work of ${workAt ?? 'an instance'}`);
    }
  } catch (err) {
    log(ctx, 'the stop commits of the run could not be read', err);
  }
}

/** The check result lines in the body of a stop commit: the `- ` lines under `Checks:`. Pure. */
export function stopCommitCheckLines(message: string): string[] {
  const out: string[] = [];
  let inChecks = false;
  for (const raw of message.split('\n')) {
    const line = raw.trimEnd();
    if (line === 'Checks:') {
      inChecks = true;
      continue;
    }
    if (!inChecks) continue;
    if (!line.startsWith('- ')) break;
    out.push(line.slice(2));
  }
  return out;
}

/** 2.1.176 (M66 `surkms5e`): the sentence a resumed instance gets when the tree holds its partial work. */
export const PARTIAL_WORK_SENTENCE =
  'The tree already contains partial work of this instance from its interrupted attempt, committed in the run\'s stop commit; build on it or correct it rather than starting over.';

/**
 * M66 `surkms5e`, `vhzwphy5`: the snapshot a resume compares the tree with
 * for the interrupted instance with a sub-thread at `cursor` — the one taken
 * before it, from the working layer of the run file, so a restart of the
 * server does not lose it; without one (the instance never reached its
 * sub-thread), the snapshot of the run's last commit. Pure.
 */
export function interruptedInstanceSnapshot(file: WorkflowRunFile, cursor: WorkflowInstancePath): Record<string, string> {
  const own = file.instanceSnapshot;
  return own && own.at === cursor ? own.files : (file.treeSnapshot ?? {});
}

function now(deps: WorkflowLoopDeps): Date {
  return deps.now ? deps.now() : new Date();
}

function log(ctx: RunCtx, message: string, err?: unknown): void {
  ctx.deps.log?.(`workflow run ${ctx.id}: ${message}`, err);
}

/**
 * The loop's write of the run file (M66 `vhzwphy5`). In a project context, a
 * copy of the file as it is now is queued behind the earlier writes and goes
 * through the record store the project's live context holds at that write
 * (M42 `544jcpq5`, origin `server`) — never one kept from the start, since
 * the run outlives a rebuilt context; a failure is kept for
 * {@link flushWrites}. Without a store resolver (fixtures) the file is
 * written at once, without the primitive.
 */
function write(ctx: RunCtx, file: WorkflowRunFile): void {
  if (!ctx.runsRoot.storeOf) {
    writeWorkflowRunFile(ctx.runsRoot, file);
    return;
  }
  const copy = structuredClone(file);
  ctx.writes = ctx.writes
    .then(async () => {
      await persistWorkflowRunFile(ctx.runsRoot, copy);
    })
    .catch((error: unknown) => {
      ctx.writeFailure ??= { error };
    });
}

/** Waits until every queued write of the run file has settled; throws the first that failed. */
async function flushWrites(ctx: RunCtx): Promise<void> {
  await ctx.writes;
  const failure = ctx.writeFailure;
  if (failure) {
    ctx.writeFailure = null;
    throw failure.error;
  }
}

/** The end of the loop once its writes have settled; a write that failed makes it `interrupted`. */
async function settledWrites(ctx: RunCtx, end: WorkflowRunEnd): Promise<WorkflowRunEnd> {
  try {
    await flushWrites(ctx);
    return end;
  } catch (err) {
    return interrupted(ctx, err);
  }
}

/**
 * The commit scope of the run (M66 `g7e2ozoz`): a run of a description has no
 * declared paths — the whole tree of the commit repository, the run file and
 * the records directory left out.
 */
function scopeOf(ctx: RunCtx): WorkflowCommitScopePaths {
  return commitScopePaths(null, ctx.wctx, ctx.id);
}

// ── the loop ──────────────────────────────────────────────────────────────────

async function runLoop(ctx: RunCtx): Promise<WorkflowRunEnd> {
  // Let the start return before the first node (`202` before the loop acts).
  await Promise.resolve();
  try {
    const file = ctx.walk.file;
    // `done` written but the close commit is missing (it failed, or the process stopped in between).
    if (file.done) {
      const commits = await runCommits(ctx.repoRoot, ctx.id);
      if (!commits.some((c) => c.step === STEP_CLOSE)) await closeCommit(ctx, file.cursor ?? ctx.walk.description.entry);
      return { state: 'done' };
    }
    if (file.waiting) return { state: 'waiting', reason: file.waiting.reason };
    // 2.1.176: a resume or an answer starts from the stop commit — its work and its checks count.
    if (ctx.agentChanged === null) await recoverStopCommits(ctx);
    checkpoint(ctx);
    let step = await ctx.firstMove();
    for (;;) {
      switch (step.kind) {
        case 'end': {
          // M66 `surkms5e`: the closing step at the end of the top-level graph runs the node precondition too;
          // an answer to `unclear-state` takes the tree and HEAD as expected and skips it once.
          const accepted = ctx.acceptState;
          await nodePrecondition(ctx, ctx.walk.file.cursor ?? ctx.walk.description.entry);
          return await closeRun(ctx, null, null, accepted);
        }
        case 'waiting':
        case 'ask':
          throw new NodeWaiting(step.reason, step.at, step.question);
        case 'node': {
          const next = await runNode(ctx, step);
          if (next.kind === 'closed') return next.end;
          step = next;
          break;
        }
      }
    }
  } catch (err) {
    if (err instanceof LoopStopped) return stopped(ctx, err.reason);
    // A stop that came while the loop was on its way to a `waiting`: no `waiting` is written.
    if (err instanceof NodeWaiting && ctx.handle.stopRequested) return stopped(ctx, 'stop');
    if (err instanceof NodeWaiting) {
      try {
        const file = ctx.walk.file;
        file.waiting = { at: err.at, since: now(ctx.deps).toISOString(), reason: err.reason, question: err.question };
        file.cursor = err.at;
        write(ctx, file);
        await commitWaitingStop(ctx, file);
        return { state: 'waiting', reason: file.waiting?.reason ?? err.reason };
      } catch (writeErr) {
        return interrupted(ctx, writeErr);
      }
    }
    return interrupted(ctx, err);
  }
}

/**
 * The exit at a checkpoint (M66 `4933sord`, `vig1wpm2`): the stop commit with
 * the work of the interrupted instance, then the lock is released as at an
 * interruption, so the run reads `interrupted`. A failed stop commit turns
 * into `waiting: unclear-state` committed with the run file alone
 * ({@link commitStop}).
 */
async function stopped(ctx: RunCtx, reason: LoopStopReason): Promise<WorkflowRunEnd> {
  const error = reason === 'stop' ? `Workflow run ${ctx.id} was stopped.` : `Workflow run ${ctx.id} stopped: its workflow thread no longer exists.`;
  log(ctx, error);
  try {
    const file = ctx.walk.file;
    const at = file.cursor ?? ctx.walk.description.entry;
    const failed = await commitStop(ctx, file, { stop: STOP_INTERRUPTED, at, reason, body: `${error} Interrupted at ${at}.`, withWork: true });
    if (failed === null) return { state: 'interrupted', error, stopped: reason };
    log(ctx, `the stop commit failed: ${failed}`);
    file.waiting = {
      at,
      since: now(ctx.deps).toISOString(),
      reason: 'unclear-state',
      question: `The stop commit of the run interrupted at ${at} (${reason}) failed: ${failed}. Take the current tree and HEAD as expected and go on?`,
    };
    file.cursor = at;
    write(ctx, file);
    const again = await commitStop(ctx, file, waitingStop(file));
    if (again !== null) log(ctx, `the stop commit of the run file alone failed too: ${again}`);
    return { state: 'waiting', reason: 'unclear-state' };
  } catch (err) {
    return interrupted(ctx, err);
  }
}

function interrupted(ctx: RunCtx, err: unknown): WorkflowRunEnd {
  log(ctx, 'the run stopped on an error', err);
  return { state: 'interrupted', error: err instanceof Error ? err.message : String(err) };
}

/**
 * M66 `g7e2ozoz`, `2cfcivj6`: the stop commit of a `waiting`, right after it
 * is written — the run file in its durable layer with `waiting` and
 * `decisions` and, at every reason but `unclear-state`, the work of the
 * agents. A failed one with the agents' work turns into `waiting:
 * unclear-state` committed with the run file alone; when that fails too, the
 * failure is logged and no further `waiting` is made. A failed one at
 * `unclear-state` carries the error in its question, committed once more.
 */
async function commitWaitingStop(ctx: RunCtx, working: WorkflowRunFile): Promise<void> {
  const w = working.waiting!;
  const failed = await commitStop(ctx, working, waitingStop(working));
  if (failed === null) return;
  log(ctx, `the stop commit of the waiting failed: ${failed}`);
  if (w.reason !== 'unclear-state') {
    working.waiting = {
      at: w.at,
      since: now(ctx.deps).toISOString(),
      reason: 'unclear-state',
      question: `The stop commit of the waiting at ${w.at} (${w.reason}) failed: ${failed}. Its question was: ${w.question} Take the current tree and HEAD as expected and go on?`,
    };
  } else {
    working.waiting = { ...w, question: `The stop commit of this waiting failed: ${failed}. ${w.question}` };
  }
  write(ctx, working);
  const again = await commitStop(ctx, working, waitingStop(working));
  if (again !== null) log(ctx, `the stop commit of the waiting failed again: ${again}`);
}

/** What one stop commit carries and says. */
interface StopCommit {
  stop: WorkflowStopKind;
  /** The instance path of `C4s-Step`: `at` of the `waiting`, or the `cursor` of the interruption. */
  at: WorkflowInstancePath;
  /** The reason of the `waiting`, or the cause of the exit at the checkpoint. */
  reason: string;
  body: string;
  /** Whether the files to commit enter it; `false` — the run file alone (`unclear-state`). */
  withWork: boolean;
}

/** The stop commit of the `waiting` the file carries: the agents' work but at `unclear-state` (M66 `g7e2ozoz`). */
function waitingStop(file: WorkflowRunFile): StopCommit {
  const w = file.waiting!;
  return { stop: STOP_WAITING, at: w.at, reason: w.reason, body: `Waiting at ${w.at} (${w.reason}): ${w.question}`, withWork: w.reason !== 'unclear-state' };
}

/** The subject of a stop commit (M66 `g7e2ozoz`): `Zatrzymanie: <reason> w <path>`, never starting with `run <runId>: `. */
export function stopCommitSubject(reason: string, at: WorkflowInstancePath): string {
  return commitSubject(`Zatrzymanie: ${reason} w ${at}`, `Zatrzymanie w ${at}`);
}

/**
 * M66 `g7e2ozoz`: the root kinds a stop commit leaves out — the union of
 * `exceptKinds` of every node of the type `commit` in the description,
 * containers' bodies included. Pure.
 */
export function stopCommitExceptKinds(description: Pick<WorkflowDescription, 'nodes'>): string[] {
  const kinds = new Set<string>();
  for (const { node } of describedNodes(description)) {
    if (node.type !== 'commit') continue;
    for (const kind of node.exceptKinds ?? []) kinds.add(kind);
  }
  return [...kinds];
}

/**
 * One stop commit (M66 `g7e2ozoz`, `wkck84tf`) under the git lock of
 * `commitPaths`: the run file in its DURABLE layer and, `withWork`, the files
 * to commit counted as in the service „commit the scope” against the snapshot
 * of the run's last commit — no ignored file, no directory of Remote Run
 * records, no root of a kind in {@link stopCommitExceptKinds} (those stay in
 * the tree). A tree without changes gives the run file alone. Trailers
 * `C4s-Workflow-Run`, `C4s-Step: <at>` and `C4s-Stop`. The working layer goes
 * back to the tree afterwards, its snapshot of the run's last commit moved on
 * for the paths this commit carries ({@link stopCommitSnapshot}). Returns the error's text, or `null` when it went in
 * (or there was nothing to commit). A failed write of the run file throws: it
 * leaves the loop `interrupted`, never `unclear-state`.
 */
async function commitStop(ctx: RunCtx, working: WorkflowRunFile, stop: StopCommit): Promise<string | null> {
  await flushWrites(ctx);
  const scope = scopeOf(ctx);
  let work: string[] = [];
  if (stop.withWork) {
    const changed = await filesToCommitSince(working.treeSnapshot ?? {}, scope, ctx.wctx, stopCommitExceptKinds(ctx.description), ctx.git);
    if (!changed.ok) return `the tree could not be read: ${changed.message}`;
    work = changed.paths;
  }
  write(ctx, durableLayer(working));
  try {
    await flushWrites(ctx);
  } catch (err) {
    write(ctx, working);
    throw err;
  }
  // The check lines no earlier stop commit carries: a resume reads them back from every stop commit (`recoverStopCommits`).
  const newChecks = stop.withWork ? ctx.checkLines.slice(ctx.checkLinesInStop) : [];
  const checks = newChecks.length > 0 ? ['', 'Checks:', ...newChecks.map((l) => `- ${l}`)] : [];
  let failure: string | null = null;
  let committed = false;
  try {
    const result = await ctx.git.commitPaths(ctx.repoRoot, {
      paths: [...new Set([...work, scope.runFile])],
      exclude: scope.excluded,
      subject: stopCommitSubject(stop.reason, stop.at),
      body: [stop.body, ...checks].join('\n'),
      trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: stop.at, [TRAILER_STOP]: stop.stop },
    });
    if (result.status === 'error') failure = result.message;
    else if (result.status === 'committed') committed = true;
    else log(ctx, `the stop commit at ${stop.at} found nothing to commit`);
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  }
  write(ctx, working);
  if (!committed) return failure;
  if (stop.withWork) ctx.checkLinesInStop = ctx.checkLines.length;
  // M66 `vhzwphy5`: the snapshot of the run's last commit moves on only for the paths this commit carries; a
  // path it left in the tree (a root of the union of `exceptKinds`) keeps its entry, so a later commit node that
  // does not except that root still sees it changed.
  await flushWrites(ctx);
  const taken = await takeTreeSnapshot(scope, ctx.repoRoot, ctx.git);
  if (taken.ok) working.treeSnapshot = working.treeSnapshot ? stopCommitSnapshot(working.treeSnapshot, taken.snapshot, work) : taken.snapshot;
  // M66 `surkms5e`: a resume compares the tree with the snapshot of the stop commit — the whole tree right after
  // it — not with the one taken before the instance, whose changes this commit now carries.
  if (stop.withWork) working.instanceSnapshot = taken.ok ? { at: stop.at, files: taken.snapshot } : null;
  write(ctx, working);
  return null;
}

/**
 * 2.1.176 (M66 `vhzwphy5`, `g7e2ozoz`): the snapshot of the run's last commit
 * after a stop commit — `before` with the entries of the paths the stop commit
 * carried (`committed`) taken from `after` (the tree's snapshot right after
 * it; a path absent there is unchanged against the new HEAD and loses its
 * entry); every other path keeps its entry of `before`. Pure.
 */
export function stopCommitSnapshot(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
  committed: readonly string[],
): Record<string, string> {
  const next: Record<string, string> = { ...before };
  for (const p of committed) {
    if (p in after) next[p] = after[p]!;
    else delete next[p];
  }
  return Object.fromEntries(Object.keys(next).sort().map((k) => [k, next[k]!]));
}

/** A run of a description has no code declaration: the whole tree, no `Postura` rules (M66 `g7e2ozoz`, `surkms5e`). */
const NO_DECLARATION: Pick<WorkflowDeclaration, 'commitScope' | 'posture'> = {
  commitScope: { subject: () => '', beforeStepCommit: null },
  posture: [],
};

/** M66 `surkms5e`: the precondition of a node, or `waiting: unclear-state`; an answer to `unclear-state` skips it once. */
async function nodePrecondition(ctx: RunCtx, at: WorkflowInstancePath): Promise<void> {
  // No read of the tree while a write of the run file is in flight.
  await flushWrites(ctx);
  if (ctx.acceptState) {
    ctx.acceptState = false;
    return;
  }
  const verdict = await stepPrecondition(NO_DECLARATION, ctx.wctx, ctx.walk.file, ctx.git);
  if (!verdict.ok) throw new NodeWaiting('unclear-state', at, `${verdict.question} Take the current tree and HEAD as expected?`);
}

/**
 * The snapshot of the tree at the run's last commit (M66 `vhzwphy5`), in the
 * working layer; taken where the file has none (a new run, or a tree from the
 * run's last commit). A tree that cannot be read is `waiting: unclear-state`.
 */
async function ensureTreeSnapshot(ctx: RunCtx, at: WorkflowInstancePath): Promise<void> {
  const file = ctx.walk.file;
  if (file.treeSnapshot) return;
  await flushWrites(ctx);
  const taken = await takeTreeSnapshot(scopeOf(ctx), ctx.repoRoot, ctx.git);
  if (!taken.ok) throw new NodeWaiting('unclear-state', at, `The tree could not be read for its snapshot: ${taken.message}. Take the current tree and HEAD as expected?`);
  file.treeSnapshot = taken.snapshot;
  write(ctx, file);
}

/** The end of the loop reached through an instance whose executor ended the run. */
type ClosedRun = { kind: 'closed'; end: WorkflowRunEnd };

/**
 * One node the walk stopped at, run to its next move through its type's
 * executor (M66 `t7abl151`, `1juyomaa`). The node precondition runs before
 * every node, whatever its type (M66 `surkms5e`); what else the loop does
 * around it reads the entry: the snapshot of the tree for one that changes or commits it or opens a
 * sub-thread, the answer's block for one with the trait `acceptsAnswer`; the
 * outcome is applied by the walk, an `end` closes the run.
 */
async function runNode(ctx: RunCtx, step: Extract<WalkStep, { kind: 'node' }>): Promise<LoopStep | ClosedRun> {
  await flushWrites(ctx);
  const { at, nodeId, node } = step;
  const entry = nodeTypeEntry(node.type);
  if (!entry) throw new Error(`workflow run ${ctx.id}: the type ${String(node.type)} of ${at} is not in the registry of node types`);
  // An answer to the instance's own `waiting` kept over a repeated iteration (M66 `2cfcivj6`).
  if (ctx.waitAnswer && ctx.waitAnswer.at === at && entry.executor.answer) {
    const kept = ctx.waitAnswer;
    ctx.waitAnswer = null;
    return answerInstance(ctx.walk, at, { answer: kept.answer, question: kept.question, reason: kept.reason });
  }
  const effect = nodeTreeEffect(node, contextTypeRowOf);
  const subthread = entry.traits.opensSubthread !== null;
  // An answer to `unclear-state` takes the tree and HEAD as expected: no precondition, no check of changes at the end.
  const accepted = ctx.acceptState;
  // M66 `surkms5e`: the node precondition before every node, whatever its type.
  await nodePrecondition(ctx, at);
  if (subthread || effect === 'changes' || effect === 'commits') await ensureTreeSnapshot(ctx, at);
  // 2.1.193 (M66 `2cfcivj6`, `1juyomaa`): the run conditions of the type before the instance; an unmet one
  // is `waiting: node-unrunnable` — the executor is not called, and its stop commit carries the work before it.
  const unmet = unmetRunCondition(ctx, at, nodeId, node, entry);
  if (unmet) {
    await ensureTreeSnapshot(ctx, at);
    throw unmet;
  }
  const outcome = await executeInstance(ctx, at, nodeId, node, entry);
  if (outcome.kind === 'end') return { kind: 'closed', end: await closeRun(ctx, at, outcome.reason, accepted) };
  const premoved = ctx.premoved;
  ctx.premoved = null;
  if (premoved && premoved.at === at && outcome.kind === 'port' && outcome.port === premoved.port) return premoved.step;
  return applyNodeOutcome(ctx.walk, at, outcome);
}

/**
 * 2.1.193 (M66 `2cfcivj6`): the project the instances of the run execute in,
 * as the run conditions read it — its id and its context-type registry, by
 * the project's capabilities (every capability when the start gave none).
 */
export function runConditionProject(wctx: Pick<WorkflowStartContext, 'projectId' | 'capabilities'>): WorkflowNodeRunProject {
  const rows = new Map<string, ContextTypeRow>(projectContextTypeRows(wctx.capabilities).map((r) => [r.value as string, r]));
  return { projectId: wctx.projectId, contextTypeRow: (value) => rows.get(value) };
}

/**
 * 2.1.193 (M66 `2cfcivj6`): the question of `waiting: node-unrunnable` — the
 * node, the project of execution, the condition and the missing value. Pure.
 */
export function nodeUnrunnableQuestion(input: { nodeId: string; at: WorkflowInstancePath; projectId: string; condition: string; value: string; message: string }): string {
  return (
    `Node ${input.nodeId} (${input.at}) cannot run in project ${input.projectId}: its run condition ${input.condition} is not met — ${input.message}. ` +
    `Missing value: ${input.value}. Answer once the project has it, and the run conditions are checked again.`
  );
}

/**
 * 2.1.193 (M66 `2cfcivj6`, `1juyomaa`, L23 `k2ed75wr`): the first unmet run
 * condition of the instance `at`'s type, against the project the instance
 * executes in, as `waiting: node-unrunnable`; `null` when every one holds.
 */
function unmetRunCondition(ctx: RunCtx, at: WorkflowInstancePath, nodeId: string, node: WorkflowDescriptionNode, entry: WorkflowNodeTypeEntry): NodeWaiting | null {
  if (entry.runConditions.length === 0) return null;
  const project = runConditionProject(ctx.wctx);
  for (const condition of entry.runConditions) {
    const [first] = condition.check(node as unknown as Readonly<Record<string, unknown>>, project);
    if (!first) continue;
    log(ctx, `${at}: the run condition ${condition.id} is not met in project ${project.projectId} (${first.message})`);
    return new NodeWaiting(
      NODE_UNRUNNABLE_REASON,
      at,
      nodeUnrunnableQuestion({ nodeId, at, projectId: project.projectId, condition: condition.id, value: first.value ?? first.path, message: first.message }),
    );
  }
  return null;
}

/**
 * M66 `1juyomaa`: the instance `at` through its executor — the instance path,
 * the node's fields resolved, the read of the run and the engine's services;
 * on the stop signal the engine interrupts it through its executor
 * (`handle.interruptInstance`, M66 `vig1wpm2`).
 */
async function executeInstance(ctx: RunCtx, at: WorkflowInstancePath, nodeId: string, node: WorkflowDescriptionNode, entry: WorkflowNodeTypeEntry): Promise<WorkflowNodeOutcome> {
  const controller = new AbortController();
  const interrupt = () => {
    if (!controller.signal.aborted) controller.abort();
    try {
      entry.executor.interrupt?.(at);
    } catch (err) {
      log(ctx, `the interruption of ${at} failed`, err);
    }
  };
  ctx.handle.interruptInstance = interrupt;
  if (ctx.handle.stopRequested) interrupt();
  // M66 `2cfcivj6`: the answer's block belongs to the first instance whose type accepts an answer.
  const block = entry.traits.acceptsAnswer ? ctx.promptBlock : null;
  if (entry.traits.acceptsAnswer) ctx.promptBlock = null;
  const services: WorkflowNodeServices = {
    commitScope: (scope) => commitScope(ctx, at, scope),
    runCommand: (command, signal) => runOneCheck(ctx, at, command, signal),
    ...(entry.traits.opensSubthread !== null
      ? { openSubthread: (opening: WorkflowSubthreadOpening) => runSubthread(ctx, at, nodeId, node, opening, block) }
      : {}),
  };
  try {
    return await entry.executor.execute({ ...decisionContextAt(ctx.walk, at, node, { kind: 'enter' }), services, signal: controller.signal });
  } finally {
    if (ctx.handle.interruptInstance === interrupt) ctx.handle.interruptInstance = null;
  }
}

// ── the node sub-thread (trait `opensSubthread`) ────────────────────────────────────────────

/**
 * 2.1.176 (M66 `4wjznbrz`) — the fixed instruction of the result's form the
 * engine appends to the first message of every node sub-thread, one for every
 * value of the registry: the result goes through `submit_result` in the shape of
 * the result schema, `validate_result` tries a draft without handing it over,
 * an undoable task is a question, never a prose answer. It takes precedence
 * over a value's domain rules about the form of an answer, which do not repeat it.
 */
export const SUBMIT_RESULT_INSTRUCTION =
  "Hand your result with submit_result, in the shape of the node's result schema; check a draft with validate_result, which never hands it over. When you cannot do the task, ask your question instead of submitting a result. Do not answer in prose: a prose answer is no result. This instruction takes precedence over any rule of your context about the form of an answer.";

/** The prompt of one instance: the node's prompt rendered at it, the answer's block, and how to hand the result. */
function agentPrompt(ctx: RunCtx, at: WorkflowInstancePath, nodeId: string, prompt: string, block: string | null): string {
  const lines = [prompt.trim()];
  if (block) lines.push('', block);
  if (ctx.partialWorkAt === at) lines.push('', PARTIAL_WORK_SENTENCE);
  lines.push(
    '',
    `You are the node \`${nodeId}\` of workflow run \`${ctx.id}\` (workflow project \`${ctx.walk.file.workflowProject}\`), instance \`${at}\`. ${SUBMIT_RESULT_INSTRUCTION}`,
  );
  return lines.join('\n');
}

/**
 * The service „node sub-thread” (M66 `4wjznbrz`) of an instance whose type
 * opens one: a fresh pinned sub-thread, at most {@link MAX_NUDGES} nudges in
 * it; without a valid result a fresh sub-thread; `stopped-early` the same
 * instance in a fresh sub-thread; after {@link MAX_ATTEMPTS} attempts
 * no result for the executor. Resolves with the `finished` result, the
 * agent's question or no result; the reason of a `waiting` is the type's. Every
 * sub-thread of the instance carries the answer's `block`. The value and the
 * opening come from the type's executor (M66 `8icfbtzp`); of the node the
 * engine reads only its entry's tree effect.
 */
async function runSubthread(
  ctx: RunCtx,
  at: WorkflowInstancePath,
  nodeId: string,
  node: WorkflowDescriptionNode,
  opening: WorkflowSubthreadOpening,
  block: string | null,
): Promise<WorkflowSubthreadOutcome> {
  let failed = 0;
  let stoppedEarly = 0;
  for (;;) {
    const file = ctx.walk.file;
    const state = file.nodes[at] ?? { status: 'running' as const };
    file.nodes[at] = { ...state, status: 'running', attempt: (state.attempt ?? 0) + 1 };
    write(ctx, file);
    const outcome = await oneThread(ctx, at, nodeId, node, opening, agentPrompt(ctx, at, nodeId, opening.prompt, block));
    if ('waiting' in outcome) throw outcome.waiting;
    // M66 `4wjznbrz`: the agent's question goes back to the executor; the reason of its `waiting` is the type's.
    if ('question' in outcome) return { kind: 'question', question: outcome.question };
    const result = outcome.result;
    if (result && result.status === 'finished') {
      file.instanceSnapshot = null;
      if (ctx.partialWorkAt === at) ctx.partialWorkAt = null;
      return { kind: 'finished', result: result.result };
    }
    if (result) {
      // M66 `4wjznbrz`: the accepted result goes to the run file under the instance's path, `stopped-early` too.
      file.nodes[at] = { ...file.nodes[at]!, status: 'running', result: result.result };
      write(ctx, file);
      stoppedEarly++;
      log(ctx, `${at} stopped early (${stoppedEarly}); the same instance in a fresh sub-thread`);
      if (stoppedEarly >= MAX_ATTEMPTS) return { kind: 'no-result', attempts: stoppedEarly, stoppedEarly };
      continue;
    }
    failed++;
    // M66 `4wjznbrz`: no valid result after the fresh sub-threads goes back to the executor; the reason is the type's.
    if (failed >= MAX_ATTEMPTS) return { kind: 'no-result', attempts: failed, stoppedEarly };
    log(ctx, `${at}: attempt ${failed} gave no valid result; a fresh sub-thread`);
  }
}

/** What one sub-thread of an instance gave: a result (or none), the agent's question, or the engine's own `waiting` (`unclear-state`). */
type ThreadOutcome = { result: WorkflowNodeResult | null } | { question: string } | { waiting: NodeWaiting };

async function oneThread(
  ctx: RunCtx,
  at: WorkflowInstancePath,
  nodeId: string,
  node: WorkflowDescriptionNode,
  opening: WorkflowSubthreadOpening,
  prompt: string,
): Promise<ThreadOutcome> {
  // 2.2.18 (M72 `0n2vkgtm`, M44 `sf7rtxwi`): the pin carries the node's `enableTransagent: false` — the
  // workflow sub-thread modifier then subtracts `threads:dispatch` too.
  const pin: WorkflowStepPin = {
    runPath: ctx.runPath,
    node: nodeId,
    path: at,
    ...(opening.enableTransagent === false ? { enableTransagent: false as const } : {}),
  };
  const scope = scopeOf(ctx);
  // M66 `surkms5e`, `vhzwphy5`: the snapshot before every instance with a sub-thread, in the working layer of the run file;
  // the writes queued before it (the instance's `attempt`) settle first, so no temp file of theirs is in it.
  await flushWrites(ctx);
  const before = await scopeSnapshot(scope, ctx.repoRoot, ctx.git);
  ctx.walk.file.instanceSnapshot = { at, files: { ...before.files } };
  write(ctx, ctx.walk.file);
  // The agent's tools read the run file: it is on disk before the turn.
  await flushWrites(ctx);
  const key = workflowPinKey(ctx.repoRoot, pin);
  ctx.results.register(key, { pin, projectDir: ctx.wctx.projectDir, resultSchema: nodeResultSchema(ctx.walk.description, nodeId) });
  try {
    return await runThread(ctx, at, node, opening, pin, prompt, before);
  } finally {
    ctx.results.unregister(key);
  }
}

async function runThread(
  ctx: RunCtx,
  at: WorkflowInstancePath,
  node: WorkflowDescriptionNode,
  subthread: WorkflowSubthreadOpening,
  pin: WorkflowStepPin,
  prompt: string,
  before: ScopeSnapshot,
): Promise<ThreadOutcome> {
  // No new sub-thread after a stop or with the workflow thread gone.
  checkpoint(ctx);
  const opening = agentThreadOpening(ctx.threadId, ctx.id, at, subthread, pin, prompt);
  for (const key of opening.unsupportedArgs) log(ctx, `${at}: the opening argument ${key} is not taken by the server turn function; the sub-thread opens without it`);
  const turn = await afterTurn(ctx, ctx.deps.runTurn(opening.input));
  const threadId = turn.threadId;
  let outcome = turn.outcome;
  let question = turn.question;
  try {
    for (let nudges = 0; ; nudges++) {
      // M66 `4933sord`: the checkpoint after every turn — the result of the interrupted turn is dropped.
      checkpoint(ctx);
      const posture = await postureAfterAgent(ctx, node, before);
      if (posture) return { waiting: new NodeWaiting('unclear-state', at, `${posture} The loop undid nothing — take the current tree and HEAD as expected?`) };
      // M66 `4wjznbrz`: a question aborts the turn — no nudge; its text goes back to the executor.
      if (question !== undefined) return { question };
      const result = ctx.results.take(threadId);
      if (result && result.path === at) return { result };
      if (outcome.status !== 'completed') {
        log(ctx, `the turn of ${at} ended with ${outcome.code} (${outcome.message}); a fresh attempt`);
        return { result: null };
      }
      if (nudges >= MAX_NUDGES) return { result: null };
      const nudged = await afterTurn(ctx, ctx.deps.runTurn({ thread: { threadId }, prompt: NUDGE, disableBackgroundTasks: true, endTurnOnQuestion: true }));
      outcome = nudged.outcome;
      question = nudged.question;
    }
  } finally {
    ctx.results.discard(threadId);
  }
}

/** The `args` keys the server turn function takes: the camelCase names of the `Wątek` columns (M66 `8icfbtzp`). */
const THREAD_ARTIFACT_ARGS: ReadonlySet<string> = new Set(['planPath', 'briefPath', 'patchPath']);

/**
 * M66 `4wjznbrz`, `8icfbtzp`: the opening of an instance's node sub-thread
 * through the server turn function — the run's workflow thread as its parent,
 * the value and the opening the type's executor gave (`subthread`, resolved at
 * the instance: `args` as camelCase keys of the value's `Wątek` column,
 * `planMode`, `model` and `effort` — absent or empty, the server's default),
 * the pin `{ runPath, node, path }` with the turn-dispatch setting (its
 * `enableTransagent: false`, 2.2.18), background tasks off and `prompt` as the
 * first message. `unsupportedArgs` — the keys of `args` the server turn
 * function does not take. The engine names no value. Pure.
 */
export function agentThreadOpening(
  workflowThreadId: string,
  runId: string,
  at: WorkflowInstancePath,
  subthread: WorkflowSubthreadOpening,
  pin: WorkflowStepPin,
  prompt: string,
): { input: OpenThreadAndRunTurnInput; unsupportedArgs: string[] } {
  const args: Record<string, string> = { ...(subthread.args ?? {}) };
  const unsupportedArgs = Object.keys(args).filter((k) => !THREAD_ARTIFACT_ARGS.has(k));
  const model = (subthread.model ?? '').trim();
  const effort = (subthread.effort ?? '').trim();
  return {
    input: {
      thread: {
        contextType: subthread.contextType as ChatContextType,
        title: `${pin.node} — ${runId} / ${at}`,
        workflowStepPin: pin,
        parentThreadId: workflowThreadId,
        ...(args.planPath ? { planPath: args.planPath } : {}),
        ...(args.briefPath ? { briefPath: args.briefPath } : {}),
        ...(args.patchPath ? { patchPath: args.patchPath } : {}),
        ...(subthread.planMode ? { planMode: true } : {}),
      },
      prompt,
      disableBackgroundTasks: true,
      endTurnOnQuestion: true,
      ...(model ? { model: model as NonNullable<OpenThreadAndRunTurnInput['model']> } : {}),
      ...(effort ? { effort: effort as NonNullable<OpenThreadAndRunTurnInput['effort']> } : {}),
    },
    unsupportedArgs,
  };
}

/**
 * M66 `surkms5e`: after a node sub-thread — a new commit, or a changed file
 * after a node whose entry's tree effect is `untouched`, is a discrepancy (its
 * text); a change after a node that changes the tree belongs to its turn and
 * enters the next commit.
 */
async function postureAfterAgent(ctx: RunCtx, node: WorkflowDescriptionNode, before: ScopeSnapshot): Promise<string | null> {
  await flushWrites(ctx);
  const after = await scopeSnapshot(scopeOf(ctx), ctx.repoRoot, ctx.git);
  if (after.head !== before.head) return `A new commit appeared during the agent's turn: HEAD moved from ${before.head ?? 'unborn'} to ${after.head ?? 'unborn'}.`;
  const changes = snapshotChanges(before, after);
  if (changes.length === 0) return null;
  // M66 `t7abl151`: the tree effect of the node's entry — a node that leaves the tree untouched (plan mode, from the
  // node or from its value's posture pinned to plan mode, M72 `0n2vkgtm`) changed it.
  if (nodeTreeEffect(node, contextTypeRowOf) === 'untouched') return `The tree changed during a node in plan mode: ${changes.join(', ')}.`;
  ctx.agentChanged = true;
  return null;
}

/** A turn that failed because the run was stopped or its workflow thread deleted is the checkpoint's exit. */
async function afterTurn<T>(ctx: RunCtx, turn: Promise<T>): Promise<T> {
  try {
    return await turn;
  } catch (err) {
    checkpoint(ctx);
    throw err;
  }
}

// ── checks ────────────────────────────────────────────────────────────────────

/** How often a running check looks whether the run's workflow thread still exists. */
const CHECK_THREAD_POLL_MS = 1_000;

/**
 * The service „run a project command” (M66 `rj12047l`, M68): one command,
 * killable — by the executor's `signal` (its interruption on a stop), and by
 * the workflow thread gone. The checkpoint runs before and after it; its
 * result line is kept for the body of the next commit. A runner that throws
 * gives a red result.
 */
async function runOneCheck(ctx: RunCtx, at: WorkflowInstancePath, check: ImplementationCheck, signal: AbortSignal): Promise<CheckRunResult> {
  checkpoint(ctx);
  const result = await runKillable(ctx, check, signal);
  checkpoint(ctx);
  if (result.refused) ctx.checkLines.push(`Check ${check.name} (${at}): refused before start, ${result.refused.code}: ${result.refused.message}`);
  else if (!result.timedOut && result.exitCode === 0) ctx.checkLines.push(`Check ${check.name} (${at}): passed`);
  else if (!result.timedOut && result.exitCode === CHECK_COMMAND_NOT_FOUND) ctx.checkLines.push(`Check ${check.name} (${at}): exit code 127, program not found`);
  else ctx.checkLines.push(`Check ${check.name} (${at}): failed, ${result.timedOut ? `time limit (limit czasu) of ${check.timeoutSeconds} s` : `exit code ${result.exitCode ?? 'none'}`}`);
  return result;
}

async function runKillable(ctx: RunCtx, check: ImplementationCheck, signal: AbortSignal): Promise<CheckRunResult> {
  const run = ctx.deps.runCheck ?? defaultRunCheck;
  const controller = new AbortController();
  const abort = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  if (signal.aborted) abort();
  signal.addEventListener('abort', abort, { once: true });
  const threads = ctx.deps.workflowThreads;
  const watch = threads.exists
    ? setInterval(() => {
        try {
          if (!threads.exists!(ctx.threadId)) abort();
        } catch {
          // The next look tries again.
        }
      }, CHECK_THREAD_POLL_MS)
    : null;
  watch?.unref?.();
  try {
    if (ctx.handle.stopRequested) abort();
    // M73 `kd2voqf2`: no values, no deadline, no retention — the executor inserts the defaults and applies the full `timeoutSeconds`.
    return await run(check, { cwd: ctx.wctx.projectDir, signal: controller.signal, ...(ctx.deps.shAvailable ? { shAvailable: ctx.deps.shAvailable } : {}) });
  } catch (err) {
    return { name: check.name, exitCode: null, timedOut: false, output: err instanceof Error ? err.message : String(err), truncated: false, durationMs: 0 };
  } finally {
    signal.removeEventListener('abort', abort);
    if (watch) clearInterval(watch);
  }
}

// ── commit ────────────────────────────────────────────────────────────────────

/**
 * The files changed since the run's last commit (M66 `g7e2ozoz`), in any
 * project of the commit repository, the roots of `exceptKinds` aside (they
 * stay in the tree).
 */
async function filesToCommit(ctx: RunCtx, at: WorkflowInstancePath, exceptKinds: readonly string[] = []): Promise<string[]> {
  await flushWrites(ctx);
  const changed = await filesToCommitSince(ctx.walk.file.treeSnapshot ?? {}, scopeOf(ctx), ctx.wctx, exceptKinds, ctx.git);
  if (!changed.ok) throw new NodeWaiting('unclear-state', at, `The tree could not be read at ${at}: ${changed.message}. Take the current tree and HEAD as expected?`);
  return changed.paths;
}

/**
 * The service „commit the scope” (M66 `g7e2ozoz`): the files changed since
 * the run's last commit and the run file, the rendered subject, the body with
 * every check's result since then; trailer `C4s-Step: <path of the instance
 * that asked>`. No file an instance whose type opens a sub-thread changed —
 * no commit, `null`; a file left only by an instance without that trait waits
 * for the next commit that is made. The instance leaves
 * through `leaveThrough` before the commit, so the commit carries the run
 * file with the next instance (the move is kept for {@link runNode}); after
 * the commit the snapshot of the run's last commit is taken again.
 */
async function commitScope(
  ctx: RunCtx,
  at: WorkflowInstancePath,
  scopeOfCommit: { subject: string; exceptKinds?: readonly string[]; leaveThrough: string },
): Promise<{ sha: string } | null> {
  const changed = await filesToCommit(ctx, at, scopeOfCommit.exceptKinds);
  // M73 `jlp91gs6`: the work a stop commit already carries counts as a change.
  if ((changed.length === 0 && !ctx.stopWork) || ctx.agentChanged === false) return null;
  const walk = ctx.walk;
  const subject = commitSubject(scopeOfCommit.subject, `Commit ${at} of workflow run ${ctx.id}`);
  const body = ctx.checkLines.length > 0 ? ['Checks:', ...ctx.checkLines.map((l) => `- ${l}`)].join('\n') : `Commit ${at} of workflow run ${ctx.id}.`;
  // The move is made before the commit, so the commit carries the run file with the next instance; its checkpoint runs after the commit.
  const beforeNode = walk.beforeNode;
  walk.beforeNode = undefined;
  let next: LoopStep;
  try {
    next = leaveNode(walk, at, scopeOfCommit.leaveThrough);
  } finally {
    walk.beforeNode = beforeNode;
  }
  const snapshot = walk.file.treeSnapshot ?? null;
  walk.file.treeSnapshot = null;
  write(ctx, walk.file);
  const scope = scopeOf(ctx);
  let sha: string | null;
  try {
    sha = await loopCommit(ctx, at, { paths: [...new Set([...changed, scope.runFile])], exclude: scope.excluded, subject, body, trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: at } });
  } catch (err) {
    walk.file.treeSnapshot = snapshot;
    write(ctx, walk.file);
    throw err;
  }
  ctx.agentChanged = false;
  ctx.checkLines = [];
  ctx.checkLinesInStop = 0;
  ctx.stopWork = false;
  ctx.partialWorkAt = null;
  await flushWrites(ctx);
  const taken = await takeTreeSnapshot(scope, ctx.repoRoot, ctx.git);
  if (taken.ok) {
    walk.file.treeSnapshot = taken.snapshot;
    write(ctx, walk.file);
  }
  // M66 `4933sord`: the checkpoint before the next node, skipped by the move above. The cursor already
  // stands on the next instance, so a stop or a gone workflow thread here resumes into it anew.
  checkpoint(ctx);
  ctx.premoved = { at, port: scopeOfCommit.leaveThrough, step: next };
  return { sha: sha ?? '' };
}

/** A commit of the loop; a failed one is `waiting: unclear-state` (M66 `g7e2ozoz`). */
async function loopCommit(
  ctx: RunCtx,
  at: WorkflowInstancePath,
  opts: { paths: string[]; exclude?: string[]; subject: string; body: string; trailers: Record<string, string> },
): Promise<string | null> {
  // The commit takes the run file from the disk: every queued write first.
  await flushWrites(ctx);
  const result = await ctx.git.commitPaths(ctx.repoRoot, opts);
  if (result.status === 'committed') return result.sha;
  if (result.status === 'nothing-to-commit') {
    throw new NodeWaiting('unclear-state', at, `The loop's commit at ${at} found nothing to commit. Take the current tree and HEAD as expected and go on?`);
  }
  throw new NodeWaiting('unclear-state', at, `The loop's commit at ${at} failed: ${result.message}. Take the current tree and HEAD as expected and commit again?`);
}

// ── closing ───────────────────────────────────────────────────────────────────

/**
 * M66 `st109le9`: the instance `endAt` of the kind `end` with the end reason
 * its executor gave, or (both `null`) the
 * end of the top-level graph. An uncommitted change of the tree is `waiting:
 * unclear-state` (its answer takes the tree as expected and closes); otherwise
 * `done: true`, `endReason`, `finishedAt`, and the close commit of the run file alone.
 */
async function closeRun(ctx: RunCtx, endAt: WorkflowInstancePath | null, reason: string | null, accepted: boolean): Promise<WorkflowRunEnd> {
  const file = ctx.walk.file;
  const at = endAt ?? file.cursor ?? ctx.walk.description.entry;
  if (!accepted) {
    const changed = await filesToCommit(ctx, at);
    if (changed.length > 0) {
      throw new NodeWaiting('unclear-state', at, `The run reached its end with uncommitted changes: ${changed.join(', ')}. Take the current tree as expected and close the run?`);
    }
  }
  const cursor = file.cursor;
  markRunDone(file, endAt, reason, now(ctx.deps));
  write(ctx, file);
  try {
    await closeCommit(ctx, at);
  } catch (err) {
    // `done` is true only together with its close commit: a failed one leaves the run waiting.
    file.done = false;
    file.endReason = null;
    delete file.finishedAt;
    file.cursor = cursor;
    write(ctx, file);
    throw err;
  }
  return { state: 'done' };
}

/** The close commit (M66 `g7e2ozoz`, `st109le9`): the run file alone, `C4s-Step: close` and `C4s-Done: true`. */
async function closeCommit(ctx: RunCtx, at: WorkflowInstancePath): Promise<void> {
  const file = ctx.walk.file;
  await loopCommit(ctx, at, {
    paths: [scopeOf(ctx).runFile],
    subject: `Close of workflow run ${ctx.id}`,
    body: `Workflow ${file.workflowProject} is done${file.endReason ? `; end reason: ${file.endReason}` : ''}.`,
    trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: STEP_CLOSE, [TRAILER_DONE]: 'true' },
  });
}
