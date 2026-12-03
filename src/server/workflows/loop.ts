/**
 * 2.1.113 — M66 (Workflow Runs) — the loop (M66 `wkck84tf`, `4wjznbrz`,
 * `rj12047l`, `977hk73a`, `surkms5e`, `g7e2ozoz`, `2cfcivj6`, `st109le9`,
 * `6eai970x`, `cokrnwf0`).
 *
 * A server script; in one repository at most one runs (the loop lock of
 * `./run-state.ts`, taken by the admission of `./start.ts` and released here
 * on every exit). It knows nothing of any workflow beyond its declaration:
 *
 *  - **Role threads.** Every role step opens a fresh thread through the server
 *    function "open thread and run turn" (M05 `nue74ncb`) with the value of
 *    the role's `Typ kontekstu`, the `workflow_step_pin`
 *    `{ runPath, role, stepId?, partId? }`, the first message from the role's
 *    `Źródło instrukcji` and background tasks off. The result comes only
 *    through `submit_result` (`./role-results.ts`), never from the answer.
 *  - **Retries.** A turn that ends without a valid result gets at most
 *    {@link MAX_NUDGES} nudges in the same thread; then the step goes on in a
 *    fresh thread. After failed attempts beyond the `Rundy poprawek` limit the
 *    loop writes `waiting: no-valid-result`. A writing role's `stopped-early`
 *    runs the same step in a fresh thread.
 *  - **Rounds.** A step assessment's `round` verdict sends the step back to the
 *    writing role with the findings; a whole assessment's `round` adds a step
 *    `fix-<n>` with the open findings. Beyond the limit: `waiting: max-rounds`.
 *  - **Base posture.** Before a step: the scope is clean outside the run file
 *    and HEAD is the run's last commit; after a role: a change in the scope
 *    after a non-writing role, or a new commit after any role, is
 *    `waiting: unclear-state`. The engine undoes nothing.
 *  - **Commits.** `plan`, every step, `close` — each through the git service's
 *    commit of the given paths (M28 `xa4mrhx3`), under the repository lock,
 *    with the trailers `C4s-Workflow-Run` and `C4s-Step` (the close commit
 *    also `C4s-Done: true`). A failed commit is `waiting: unclear-state`.
 *    No git hook runs; ignored files never enter a commit. Save `plan` and
 *    `close`, no commit changes the run file alone: a step with no change in
 *    its scope goes back to its writing role (`waiting: unclear-state`). With
 *    the commit repository `kod` the lock and every commit concern the code
 *    repository of the Codebase project, never the input's project.
 *  - **Waiting and decisions.** One `waiting` per file; every answer enters
 *    `decisions[]` with `answeredBy: user`, and its effect follows the reason.
 *  - **Closing.** With the declaration's `done` condition met: the closing
 *    actions, `done: true`, the close commit. A failed `retried` action does
 *    not hold the closing; a resume of a `done` run runs it again and nothing else.
 *  - **Report.** Every exit composes the report in the runner's handoff shape.
 *
 * The run file carries no thread id and no commit SHA (M66 `h1ln6guh`).
 * After a server restart every step starts in a fresh thread.
 *
 * 2.1.114 (M66 `wkck84tf`, `4wjznbrz`) — the workflow thread. Every start,
 * new or resumed, makes sure the run has its workflow thread before the first
 * step ({@link ensureWorkflowThread}): a resume finds it by the `runPath` of
 * its run pin, and where this machine has none (the run came from another
 * machine, or the thread was deleted) — and at every new run — it founds one
 * through the server function "found a workflow thread without a turn" (M05
 * `c11y42w7`). The thread id goes back in the start's answer, never into the
 * run file. Every role step runs in a workflow sub-thread of it: the parent is
 * the workflow thread, with the step pin and background tasks off.
 *
 * 2.1.114 (M66 `4wjznbrz`, `2cfcivj6`) — a role's question in its turn (the
 * built-in question tool or an MCP elicitation) does not wait for a person in
 * the sub-thread: the server turn aborts on it (`endTurnOnQuestion`), and the
 * loop, with no nudge, writes `waiting: role-question` with the question's
 * text. The answer runs the step again in a fresh sub-thread, with the
 * question and the answer as its instruction.
 *
 * 2.1.114 (M66 `wkck84tf`, `stke4n4t`) — the stop and the checkpoint.
 * `stop_workflow` sets the stop marker of the loop's run in process
 * (`requestLoopRunStop` of `./run-state.ts`) and aborts the turn of the run's
 * sub-thread in progress ({@link WorkflowLoopDeps.abortSubThreadTurns}).
 * Before every step and before and after every turn the loop checks the
 * marker and whether its workflow thread exists; with the marker, or without
 * the thread, it leaves with no nudge, no new sub-thread and no `waiting`
 * written, drops the result of the interrupted turn and releases the lock as
 * at an interruption — the run reads `interrupted` and can be resumed.
 */
import type { ChatContextType } from '../../shared/entities.js';
import type { ImplementationCheck } from '../../shared/implementations.js';
import {
  STEP_CLOSE,
  STEP_PLAN,
  TRAILER_DONE,
  TRAILER_STEP,
  TRAILER_WORKFLOW_RUN,
  isWorkflowGroup,
  workflowStepsInOrder,
  type WorkflowFinding,
  type WorkflowPosition,
  type WorkflowRunFile,
  type WorkflowStep,
  type WorkflowStepNode,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import { runCheck as defaultRunCheck, type CheckRunResult, type RunCheckOptions } from '../implementations/check-runner.js';
import { projectlessGit, type GitServiceProjectless } from '../services/git.js';
import type {
  CreateWorkflowThreadInput,
  OpenThreadAndRunTurnInput,
  OpenThreadAndRunTurnResult,
} from '../services/server-turn.js';
import type { WorkflowAssessmentRef, WorkflowDeclaration, WorkflowRole, WorkflowStartContext } from './declaration.js';
import { commitScopePaths, dirtyScopePaths, postureAfterRole, scopeSnapshot, stepPrecondition, type ScopeSnapshot } from './posture.js';
import {
  failedWorkflowReport,
  workflowRunReportFromRepo,
  type WorkflowReportEnd,
  type WorkflowRunReport,
} from './report.js';
import {
  PENDING_WORKFLOW_RESULTS,
  workflowPinKey,
  type PendingWorkflowResults,
  type WorkflowRoleResult,
} from './role-results.js';
import { readWorkflowRunFile, workflowRunRelPath, writeWorkflowRunFile, type WorkflowRunsRoot } from './run-file.js';
import { headSha, runCommits, type WorkflowRunCommit } from './run-git.js';
import { loopRunOf, releaseLoopLock, type LoopRunHandle } from './run-state.js';
import {
  admitWorkflowStart,
  pendingRetriedActions,
  WorkflowStartRefusalError,
  type AdmittedWorkflowStart,
  type WorkflowStartDeps,
  type WorkflowStartProject,
  type WorkflowStartRequest,
} from './start.js';

/** A turn without a valid result gets at most this many nudges in the same thread (M66 `4wjznbrz`). */
export const MAX_NUDGES = 2;
/** `answeredBy` of a person's answer in `decisions[]`. */
export const ANSWERED_BY_USER = 'user';
/** The `waiting.at.step` of the whole assessment (it has no step of its own). */
export const WHOLE_ASSESSMENT_POSITION = 'review';
/** The prefix of the steps a whole assessment's `round` adds (`fix-<n>`). */
export const FIX_STEP_PREFIX = 'fix-';
/** The limit of rounds when the run's `settings` carry no usable value for the `Rundy poprawek` key. */
export const DEFAULT_MAX_ROUNDS = 3;

const NUDGE =
  'Your turn ended without a valid result. Call submit_result now with the result of your role, fixing what it refused if it did.';

// ── deps and results ──────────────────────────────────────────────────────────

/**
 * 2.1.114 (M66 `wkck84tf`): the thread store as the loop sees it — the lookup
 * of a run's workflow thread by its run pin and the founding of one.
 */
export interface WorkflowThreadPort {
  /**
   * The id of the workflow thread whose `workflow_run_pin.runPath` is `runPath`
   * on this machine, or `null` when there is none (the unique index on the
   * pin's `runPath` keeps at most one).
   */
  findByRunPath(runPath: string): string | null;
  /** M05 `c11y42w7`: founds a workflow thread without a turn; returns its id. */
  create(input: CreateWorkflowThreadInput): string;
  /**
   * 2.1.114 (M66 `wkck84tf`, the checkpoint): whether the thread `threadId`
   * still exists. Absent — the loop takes its workflow thread as existing.
   */
  exists?(threadId: string): boolean;
}

export interface WorkflowLoopDeps extends WorkflowStartDeps {
  /** M05 "open thread and run turn" — the server function of a turn ordered by a server process. */
  runTurn: (input: OpenThreadAndRunTurnInput) => Promise<OpenThreadAndRunTurnResult>;
  /** 2.1.114 (M66 `wkck84tf`): where the run's workflow thread is found or founded. */
  workflowThreads: WorkflowThreadPort;
  /**
   * 2.1.114 (`stop_workflow`, M66 `wkck84tf`): aborts the turn in progress of
   * every sub-thread of the workflow thread `workflowThreadId`. Absent — a stop
   * waits for the turn to end on its own and the loop exits after it.
   */
  abortSubThreadTurns?: (workflowThreadId: string) => void;
  git?: Pick<GitServiceProjectless, 'pathsClean' | 'commitPaths'>;
  results?: PendingWorkflowResults;
  /** Runs one check command of the `Checki` key in the commit repository. Default: the M65 check runner. */
  runCheck?: (check: ImplementationCheck, opts: RunCheckOptions) => Promise<CheckRunResult>;
  /** The first message's instruction of a role (`Źródło instrukcji`). Default {@link defaultRoleInstructions}. */
  instructionsOf?: (role: WorkflowRole, ctx: WorkflowStartContext) => string;
  /** Where a run's error is reported; the run itself never rejects. */
  log?: (message: string, err?: unknown) => void;
  memory?: WorkflowLoopMemory;
}

/** How a run ended. */
export type WorkflowRunEnd =
  | { state: 'done' }
  | { state: 'waiting'; reason: string }
  | {
      state: 'interrupted';
      error: string;
      /**
       * 2.1.114 (M66 `wkck84tf`): the loop left at a checkpoint — `stop` after
       * `stop_workflow`, `thread-gone` when its workflow thread no longer exists.
       * Absent — the run stopped on an error.
       */
      stopped?: LoopStopReason;
    };

/** 2.1.114: why the loop left at a checkpoint (M66 `wkck84tf`). */
export type LoopStopReason = 'stop' | 'thread-gone';

export interface StartedWorkflowRun {
  id: string;
  /** `<id>.json` — the `path` of the run in the runs root. */
  path: string;
  rootId: string;
  /**
   * 2.1.114 (dto `workflow-run-started-response`): the run's workflow thread on
   * this machine — founded at a new run, found by the run pin at a resume or
   * founded anew there.
   */
  threadId: string;
  /** The run, already going; resolves once the loop lock is released. Never rejects. */
  run: Promise<WorkflowRunEnd>;
  /** The report of the run's exit; resolves before {@link run}. Never rejects. */
  report: Promise<WorkflowRunReport>;
}

/**
 * What the process remembers about runs between their exits (lifetime
 * `proces`): the error a run stopped on — its report then reads `failed` —
 * and the verdicts and check results of steps in progress, for the body of
 * their commits. A restart forgets it.
 */
export class WorkflowLoopMemory {
  readonly failures = new Map<string, string>();
  readonly stepLog = new Map<string, string[]>();
  key(repoRoot: string, runId: string, stepId = ''): string {
    return `${repoRoot}\0${runId}\0${stepId}`;
  }
}

export const WORKFLOW_LOOP_MEMORY = new WorkflowLoopMemory();

/** The default first-message instruction of a role, from its `Źródło instrukcji`. */
export function defaultRoleInstructions(role: WorkflowRole): string {
  const src = role.instructions;
  if (src.kind === 'skill') {
    return `Start with load_skill_file("${src.slug}", "${src.mode}") and follow it.`;
  }
  return src.template;
}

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
  let handedOver = false;
  try {
    // Before the first step and before a new run's file is written: a failure here
    // ends the start with nothing written and the lock released.
    const threadId = ensureWorkflowThread(deps.workflowThreads, admitted);
    // 2.1.114 (M66 `stke4n4t`): the loop's run in process, with its stop marker; it goes with the lock.
    const handle = loopRunOf(repoRoot, id) ?? { runId: id, stopRequested: false, abortTurn: null };
    handle.abortTurn = deps.abortSubThreadTurns ? () => deps.abortSubThreadTurns!(threadId) : null;
    const ctx = prepare(admitted, deps, memory, threadId, handle);
    memory.failures.delete(memory.key(repoRoot, id));
    const ended = runLoop(ctx).then(async (end) => {
      // A stop at a checkpoint is no error: the run reads `interrupted`, not `failed`.
      if (end.state === 'interrupted' && !end.stopped) memory.failures.set(memory.key(repoRoot, id), end.error);
      return { end, report: await exitReport(ctx, end) };
    });
    const run = ended.then((x) => x.end).finally(() => releaseLoopLock(repoRoot, id));
    handedOver = true;
    return {
      id,
      path: workflowRunRelPath(id),
      rootId: admitted.runsRoot.rootId,
      threadId,
      run,
      report: ended.then((x) => x.report),
    };
  } finally {
    if (!handedOver) releaseLoopLock(repoRoot, id);
  }
}

/**
 * 2.1.114 (M66 `wkck84tf`): the run's workflow thread, made sure of before the
 * first step. A resume finds it by the `runPath` of its run pin; without one on
 * this machine — and at a new run — a thread is founded with the run pin
 * `{ runPath, workflow, input }`. A new run whose `runPath` already has a
 * thread (a run file removed by hand and started again) takes that thread: the
 * unique index on the pin's `runPath` allows no second one.
 *
 * 2.1.115 (M66 `vhzwphy5`): `threads` is the store of the project the run
 * starts in — with the commit repository `kod` the Codebase project — and so
 * are the role sub-threads `runTurn` founds under this thread; the input's
 * project (`input.projectId`) never holds either.
 */
export function ensureWorkflowThread(
  threads: WorkflowThreadPort,
  admitted: Pick<AdmittedWorkflowStart, 'file' | 'decl'>,
): string {
  const runPath = workflowRunRelPath(admitted.file.id);
  const found = threads.findByRunPath(runPath);
  if (found) return found;
  return threads.create({
    title: workflowThreadTitle(admitted.decl.workflow.name, admitted.file.id),
    workflowRunPin: { runPath, workflow: admitted.file.workflow, input: admitted.file.input },
  });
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
 * from the file and the run's commits; an `interrupted` run whose last loop in
 * this process stopped on an error is `failed` with that error.
 */
export async function workflowRunReportOf(
  decl: WorkflowDeclaration | null,
  file: WorkflowRunFile,
  state: 'done' | 'waiting' | 'interrupted',
  repoRoot: string,
  memory: WorkflowLoopMemory = WORKFLOW_LOOP_MEMORY,
): Promise<WorkflowRunReport> {
  const failure = state === 'interrupted' ? memory.failures.get(memory.key(repoRoot, file.id)) : undefined;
  const end: WorkflowReportEnd = failure !== undefined ? { state: 'failed', error: failure } : { state };
  return workflowRunReportFromRepo(decl, file, end, repoRoot);
}

async function exitReport(ctx: RunCtx, end: WorkflowRunEnd): Promise<WorkflowRunReport> {
  try {
    const file = readWorkflowRunFile(ctx.runsRoot, ctx.id);
    if (!file) return failedWorkflowReport(`Workflow run ${ctx.id} failed: its run file is gone from the working tree.`);
    const reportEnd: WorkflowReportEnd =
      end.state === 'interrupted'
        ? end.stopped
          ? { state: 'interrupted' }
          : { state: 'failed', error: end.error }
        : { state: end.state };
    return await workflowRunReportFromRepo(ctx.decl, file, reportEnd, ctx.repoRoot);
  } catch (err) {
    ctx.deps.log?.(`workflow run ${ctx.id}: the report could not be composed`, err);
    return failedWorkflowReport(`Workflow run ${ctx.id}: the report could not be composed (${err instanceof Error ? err.message : String(err)}).`);
  }
}

// ── the run's context ─────────────────────────────────────────────────────────

/**
 * 2.1.114 (M66 `wkck84tf`): the loop leaves at a checkpoint — a stop, or its
 * workflow thread is gone. No nudge, no new sub-thread, no `waiting` written.
 */
class LoopStopped extends Error {
  constructor(readonly reason: LoopStopReason) {
    super(reason === 'stop' ? 'the run was stopped' : 'the run\'s workflow thread no longer exists');
    this.name = 'LoopStopped';
  }
}

/**
 * 2.1.114 (M66 `wkck84tf`): the checkpoint — before every step, before every
 * turn and after every turn the loop checks the stop marker and whether its
 * workflow thread exists, and leaves with {@link LoopStopped} otherwise.
 */
function checkpoint(ctx: RunCtx): void {
  if (ctx.handle.stopRequested) throw new LoopStopped('stop');
  const threads = ctx.deps.workflowThreads;
  if (threads.exists && !threads.exists(ctx.threadId)) throw new LoopStopped('thread-gone');
}

/** A stop of the loop on a question to the person. */
class StepWaiting extends Error {
  constructor(
    readonly reason: string,
    readonly at: WorkflowPosition,
    readonly question: string,
  ) {
    super(question);
    this.name = 'StepWaiting';
  }
}

interface RunCtx {
  deps: WorkflowLoopDeps;
  decl: WorkflowDeclaration;
  wctx: WorkflowStartContext;
  runsRoot: WorkflowRunsRoot;
  repoRoot: string;
  id: string;
  runPath: string;
  /** 2.1.114: the run's workflow thread — the parent of every role sub-thread. */
  threadId: string;
  /** 2.1.114: the loop's run in process, with its stop marker (M66 `stke4n4t`). */
  handle: LoopRunHandle;
  git: Pick<GitServiceProjectless, 'pathsClean' | 'commitPaths'>;
  results: PendingWorkflowResults;
  memory: WorkflowLoopMemory;
  /** `retry-close-actions`: a resume of a `done` run runs the pending `retried` actions and nothing else. */
  retryCloseOnly: boolean;
  /** The person's answer, as an additional instruction of the next role thread. */
  instruction: string | null;
  /** `unclear-state` answered: the current tree and HEAD are taken as expected once. */
  acceptState: boolean;
  /** The close commit failed and was answered: the closing actions already ran. */
  closeActionsRan: boolean;
  /** Per step: the index of the next step assessment. */
  assessIndex: Map<string, number>;
  /** The whole assessment passed in this loop. */
  wholePassed: boolean;
  /**
   * Steps whose own `Powody waiting` were already raised in this process: a
   * resume with the answer starts the step instead of asking again.
   */
  ownReasonsChecked: Set<string>;
  /**
   * An answer to a reason whose effect is `replan` (`Powody waiting`): the
   * planning role re-divides the steps that are not `committed` before the loop goes on.
   */
  replan: boolean;
  /** The steps the re-division keeps; set while the planning role re-divides. */
  replanCommitted: WorkflowStep[] | null;
}

/**
 * The context of an admitted start. A resume from `waiting` records the answer
 * in `decisions[]`, clears `waiting` and applies the reason's effect (M66 `2cfcivj6`).
 * A new run's file is written here, before the planning role.
 */
function prepare(
  admitted: AdmittedWorkflowStart,
  deps: WorkflowLoopDeps,
  memory: WorkflowLoopMemory,
  threadId: string,
  handle: LoopRunHandle,
): RunCtx {
  const { decl, ctx: wctx, runsRoot, file } = admitted;
  const ctx: RunCtx = {
    deps,
    decl,
    wctx,
    runsRoot,
    repoRoot: wctx.repoRoot,
    id: file.id,
    runPath: workflowRunRelPath(file.id),
    threadId,
    handle,
    git: deps.git ?? projectlessGit,
    results: deps.results ?? PENDING_WORKFLOW_RESULTS,
    memory,
    retryCloseOnly: admitted.start === 'retry-close-actions',
    instruction: null,
    acceptState: false,
    closeActionsRan: false,
    assessIndex: new Map(),
    wholePassed: false,
    ownReasonsChecked: new Set(),
    replan: false,
    replanCommitted: null,
  };

  if (admitted.start === 'new') {
    writeWorkflowRunFile(runsRoot, file);
    return ctx;
  }
  if (admitted.start === 'answer' && file.waiting && admitted.answer) {
    const w = file.waiting;
    const answer = admitted.answer;
    file.decisions.push({
      at: { ...w.at },
      reason: w.reason,
      question: w.question,
      answer,
      answeredAt: now(deps).toISOString(),
      answeredBy: ANSWERED_BY_USER,
    });
    file.waiting = null;
    switch (w.reason) {
      case 'gate':
        // The loop goes on to the next step.
        break;
      case 'max-rounds': {
        // The answer becomes a finding `from: user`, the round counter starts again, the writing role runs.
        if (w.at.step === WHOLE_ASSESSMENT_POSITION) {
          file.reviewRound = 0;
          addFixStep(file, [{ from: ANSWERED_BY_USER, text: answer }]);
        } else {
          const step = findStep(file, w.at.step);
          if (step) {
            step.findings.push({ from: ANSWERED_BY_USER, text: answer });
            step.round = 1;
            step.status = 'writing';
          }
          ctx.assessIndex.delete(w.at.step);
        }
        break;
      }
      case 'unclear-state':
        // The current tree and HEAD are taken as expected; the step repeats with the answer as its instruction.
        ctx.acceptState = true;
        ctx.instruction = answer;
        if (w.at.step === STEP_CLOSE) ctx.closeActionsRan = true;
        break;
      case 'no-valid-result':
        ctx.instruction = answer;
        break;
      case 'role-question':
        // 2.1.114 (M66 `2cfcivj6`): the step runs again in a fresh sub-thread, with the
        // role's question and the answer as its instruction.
        ctx.instruction = roleQuestionInstruction(w.question, answer);
        break;
      default: {
        // A workflow's own reason: its effect is the one sentence of `Powody waiting`.
        ctx.instruction = answer;
        const own = decl.waitingReasons.find((r) => r.reason === w.reason);
        if (own?.answerEffect === 'replan') {
          // The planning role re-divides the steps not `committed`, with the answer as its instruction.
          ctx.replan = true;
        } else {
          // The answer goes to the next role thread of the step as its instruction, and the
          // reason is not raised again before that step.
          ctx.ownReasonsChecked.add(w.at.step);
        }
        break;
      }
    }
    writeWorkflowRunFile(runsRoot, file);
  }
  return ctx;
}

/** 2.1.114: the instruction of a step repeated after `waiting: role-question` — the role's question and the answer. */
export function roleQuestionInstruction(question: string, answer: string): string {
  return `In an earlier attempt of this step the role asked: ${question}\nThe answer: ${answer}`;
}

function now(deps: WorkflowLoopDeps): Date {
  return deps.now ? deps.now() : new Date();
}

function log(ctx: RunCtx, message: string, err?: unknown): void {
  ctx.deps.log?.(`workflow run ${ctx.id}: ${message}`, err);
}

function read(ctx: RunCtx): WorkflowRunFile {
  const file = readWorkflowRunFile(ctx.runsRoot, ctx.id);
  if (!file) throw new Error(`workflow run ${ctx.id}: the run file disappeared from the working tree`);
  return file;
}

function write(ctx: RunCtx, file: WorkflowRunFile): void {
  writeWorkflowRunFile(ctx.runsRoot, file);
}

function findStep(file: WorkflowRunFile, stepId: string): WorkflowStep | null {
  return workflowStepsInOrder(file.steps).find((s) => s.id === stepId) ?? null;
}

function settingNumber(file: WorkflowRunFile, key: string, fallback: number): number {
  const v = file.settings[key];
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : fallback;
}

/** `Rundy poprawek`: the limit of rounds, from the run's `settings`. */
function maxRounds(ctx: RunCtx, file: WorkflowRunFile): number {
  return settingNumber(file, ctx.decl.stepRun.maxRoundsKey, DEFAULT_MAX_ROUNDS);
}

/**
 * An assessment runs unless the run's `settings` switch it off with its key:
 * the key is the assessment's switch (`planExecution.review`), so `false`
 * turns it off and `true` or no value leaves it on.
 */
function assessmentActive(file: WorkflowRunFile, ref: WorkflowAssessmentRef): boolean {
  if (!ref.disabledBy) return true;
  const v = file.settings[ref.disabledBy];
  return !(v === false || v === 'false');
}

function roleNamed(ctx: RunCtx, name: string): WorkflowRole {
  const role = ctx.decl.roles.find((r) => r.name === name);
  if (!role) throw new Error(`workflow ${ctx.decl.workflow.name}: no role ${name}`);
  return role;
}

/** The writing role of a step: the one its own field `role` names, else the first writing role. */
function writingRoleOf(ctx: RunCtx, step: WorkflowStep): WorkflowRole {
  const writers = ctx.decl.roles.filter((r) => r.kind === 'writing');
  const named = typeof step.fields.role === 'string' ? writers.find((r) => r.name === step.fields.role) : undefined;
  return named ?? writers[0]!;
}

function addFixStep(file: WorkflowRunFile, findings: WorkflowFinding[]): WorkflowStep {
  const ids = new Set(workflowStepsInOrder(file.steps).map((s) => s.id));
  let n = Math.max(1, file.reviewRound);
  while (ids.has(`${FIX_STEP_PREFIX}${n}`)) n++;
  const step: WorkflowStep = {
    id: `${FIX_STEP_PREFIX}${n}`,
    title: `Fixes after the whole assessment, round ${n}`,
    fields: {},
    status: 'pending',
    round: 0,
    baseSha: null,
    result: null,
    findings,
  };
  file.steps.push(step);
  return step;
}

// ── the loop ──────────────────────────────────────────────────────────────────

async function runLoop(ctx: RunCtx): Promise<WorkflowRunEnd> {
  // Let the start return before the first step (`202` before the loop acts).
  await Promise.resolve();
  try {
    for (;;) {
      // 2.1.114 (M66 `wkck84tf`): the checkpoint before every step.
      checkpoint(ctx);
      const end = await step(ctx);
      if (end) return end;
    }
  } catch (err) {
    if (err instanceof LoopStopped) return stopped(ctx, err.reason);
    // A stop that came while the loop was on its way to a `waiting`: no `waiting` is written.
    if (err instanceof StepWaiting && ctx.handle.stopRequested) return stopped(ctx, 'stop');
    if (err instanceof StepWaiting) {
      try {
        const file = read(ctx);
        file.waiting = { at: err.at, since: now(ctx.deps).toISOString(), reason: err.reason, question: err.question };
        write(ctx, file);
        return { state: 'waiting', reason: err.reason };
      } catch (writeErr) {
        return interrupted(ctx, writeErr);
      }
    }
    return interrupted(ctx, err);
  }
}

/** 2.1.114: the exit at a checkpoint — the lock is released as at an interruption, so the run reads `interrupted`. */
function stopped(ctx: RunCtx, reason: LoopStopReason): WorkflowRunEnd {
  const error =
    reason === 'stop'
      ? `Workflow run ${ctx.id} was stopped.`
      : `Workflow run ${ctx.id} stopped: its workflow thread no longer exists.`;
  log(ctx, error);
  return { state: 'interrupted', error, stopped: reason };
}

function interrupted(ctx: RunCtx, err: unknown): WorkflowRunEnd {
  log(ctx, 'the run stopped on an error', err);
  return { state: 'interrupted', error: err instanceof Error ? err.message : String(err) };
}

/** One step of the loop; an end when the run stops. */
async function step(ctx: RunCtx): Promise<WorkflowRunEnd | null> {
  const file = read(ctx);
  if (ctx.retryCloseOnly) {
    await runCloseActions(ctx, file, (a) => a.mode === 'retried');
    return { state: 'done' };
  }
  const commits = await runCommits(ctx.repoRoot, ctx.id);

  // `done` written but the close commit is missing (it failed, or the process stopped in between).
  if (file.done) {
    if (!commits.some((c) => c.step === STEP_CLOSE)) {
      await expectHeadUnlessAccepted(ctx, commits, file, { step: STEP_CLOSE });
      await closeCommit(ctx, file);
    }
    return { state: 'done' };
  }
  if (file.waiting) return { state: 'waiting', reason: file.waiting.reason };

  // Planning.
  if (file.steps.length === 0) {
    await expectHeadUnlessAccepted(ctx, commits, file, { step: STEP_PLAN });
    await planStep(ctx, file);
    return null;
  }
  if (!commits.some((c) => c.step === STEP_PLAN)) {
    await expectHeadUnlessAccepted(ctx, commits, file, { step: STEP_PLAN });
    await planCommit(ctx, file);
    return null;
  }
  if (ctx.replan) {
    await expectHeadUnlessAccepted(ctx, commits, file, { step: STEP_PLAN });
    await replanStep(ctx, file);
    return null;
  }

  // A step `committed` in the working file but absent from history: its commit failed or was cut off.
  const steps = workflowStepsInOrder(file.steps);
  const uncommittedCommit = steps.find((s) => s.status === 'committed' && !commits.some((c) => c.step === s.id));
  if (uncommittedCommit) {
    await expectHeadUnlessAccepted(ctx, commits, file, { step: uncommittedCommit.id });
    if (!file.waiting) {
      const gate = gateAfter(ctx, file, uncommittedCommit);
      if (gate) file.waiting = gate;
    }
    return stepCommit(ctx, file, uncommittedCommit);
  }

  const current = steps.find((s) => s.status !== 'committed');
  if (!current) return wholeAndClose(ctx, file, commits);

  const at: WorkflowPosition = { step: current.id };
  if (current.status === 'pending') {
    // The workflow's own reasons that hold before a step (`Powody waiting`): the step does not start.
    if (!ctx.ownReasonsChecked.has(current.id)) {
      for (const reason of ctx.decl.waitingReasons) {
        if (reason.holdsBeforeStep && (await reason.holdsBeforeStep(ctx.wctx, file, current))) {
          ctx.ownReasonsChecked.add(current.id);
          throw new StepWaiting(reason.reason, at, reason.question);
        }
      }
    }
    if (ctx.acceptState) ctx.acceptState = false;
    else await precondition(ctx, file, at);
    current.status = 'writing';
    current.round = 1;
    current.baseSha = await headSha(ctx.repoRoot);
    write(ctx, file);
    return null;
  }

  // A step in progress: HEAD must still be its base.
  if (ctx.acceptState) {
    ctx.acceptState = false;
    current.baseSha = await headSha(ctx.repoRoot);
    write(ctx, file);
  } else {
    await expectHead(ctx, current.baseSha ?? lastSha(commits, file), at);
  }
  if (current.status === 'writing') {
    await writingPhase(ctx, file, current, at);
    return null;
  }
  return assessingPhase(ctx, file, current, at);
}

function lastSha(commits: readonly WorkflowRunCommit[], file: WorkflowRunFile): string {
  return commits[0]?.sha ?? file.baseSha;
}

async function expectHead(ctx: RunCtx, expected: string, at: WorkflowPosition): Promise<void> {
  const head = await headSha(ctx.repoRoot);
  if (head !== expected) {
    throw new StepWaiting(
      'unclear-state',
      at,
      `HEAD is ${head ?? 'unborn'}, but the loop expected ${expected} — a commit outside the run? Take the current tree and HEAD as expected?`,
    );
  }
}

async function expectHeadUnlessAccepted(
  ctx: RunCtx,
  commits: readonly WorkflowRunCommit[],
  file: WorkflowRunFile,
  at: WorkflowPosition,
): Promise<void> {
  if (ctx.acceptState) {
    ctx.acceptState = false;
    return;
  }
  await expectHead(ctx, lastSha(commits, file), at);
}

/** The precondition of a step (M66 `surkms5e`), or `waiting: unclear-state`. */
async function precondition(ctx: RunCtx, file: WorkflowRunFile, at: WorkflowPosition): Promise<void> {
  const verdict = await stepPrecondition(ctx.decl, ctx.wctx, file, ctx.git);
  if (!verdict.ok) throw new StepWaiting('unclear-state', at, `${verdict.question} Take the current tree and HEAD as expected?`);
}

// ── role threads ──────────────────────────────────────────────────────────────

function pinOf(ctx: RunCtx, role: WorkflowRole, stepId?: string, partId?: string): WorkflowStepPin {
  return {
    runPath: ctx.runPath,
    role: role.name,
    ...(stepId !== undefined ? { stepId } : {}),
    ...(partId !== undefined ? { partId } : {}),
  };
}

/**
 * The role's instruction for one thread: the deps' override, else the
 * declaration's template filled by its own `render` (M63 `2yo19q7x`), else the
 * default of `Źródło instrukcji`. `instructionUsed` — the template put the
 * person's answer in itself.
 */
function roleInstructions(
  ctx: RunCtx,
  role: WorkflowRole,
  file: WorkflowRunFile,
  step: WorkflowStep | null,
  partId: string | undefined,
  instruction: string | null,
): { text: string; instructionUsed: boolean } {
  if (ctx.deps.instructionsOf) return { text: ctx.deps.instructionsOf(role, ctx.wctx), instructionUsed: false };
  const src = role.instructions;
  if (src.kind === 'template' && src.render) {
    return {
      text: src.render({ ctx: ctx.wctx, file, step, ...(partId !== undefined ? { partId } : {}), instruction }),
      instructionUsed: src.rendersInstruction === true && instruction !== null,
    };
  }
  return { text: defaultRoleInstructions(role), instructionUsed: false };
}

function rolePrompt(
  ctx: RunCtx,
  role: WorkflowRole,
  file: WorkflowRunFile,
  step: WorkflowStep | null,
  partId?: string,
  instructions: string = defaultRoleInstructions(role),
): string {
  const lines: string[] = [instructions, ''];
  lines.push(
    `You are the role \`${role.name}\` of workflow run \`${file.id}\` (workflow \`${file.workflow}\`), on the input ${file.input.kind} \`${file.input.path}\` of project \`${file.input.projectId}\`.`,
  );
  if (step) {
    lines.push(`Your step is \`${step.id}\`${step.title ? ` — ${step.title}` : ''}, round ${step.round}${partId ? `, part \`${partId}\`` : ''}. Read it with get_my_step.`);
    if (step.findings.length > 0) {
      lines.push('Findings on this step so far:');
      for (const f of step.findings) lines.push(`- (${f.from}) ${f.text}`);
    }
  }
  lines.push(`Hand your result with submit_result, in the shape of your role's result schema (\`${role.resultSchema.snippet}\`); check a draft with validate_result.`);
  return lines.join('\n');
}

const WITH_INSTRUCTION = (prompt: string, instruction: string | null) =>
  instruction ? `${prompt}\n\nAn additional instruction from the person: ${instruction}` : prompt;

/**
 * Runs one role step: a fresh pinned thread, at most {@link MAX_NUDGES}
 * nudges in it; without a valid result a failed attempt and a fresh thread;
 * after failed attempts beyond `Rundy poprawek`, `waiting: no-valid-result`.
 * A writing role's `stopped-early` runs the same step in a fresh thread.
 */
async function runRole(
  ctx: RunCtx,
  file: WorkflowRunFile,
  role: WorkflowRole,
  step: WorkflowStep | null,
  at: WorkflowPosition,
  partId?: string,
): Promise<WorkflowRoleResult> {
  const limit = maxRounds(ctx, file);
  let failed = 0;
  let stoppedEarly = 0;
  for (;;) {
    const instruction = ctx.instruction;
    ctx.instruction = null;
    const own = roleInstructions(ctx, role, file, step, partId, instruction);
    const prompt = WITH_INSTRUCTION(rolePrompt(ctx, role, file, step, partId, own.text), own.instructionUsed ? null : instruction);
    const outcome = await oneThread(ctx, file, role, pinOf(ctx, role, step?.id, partId), prompt, at);
    if ('waiting' in outcome) throw outcome.waiting;
    const result = outcome.result;
    if (result && !(role.kind === 'writing' && result.status === 'stopped-early')) return result;
    if (result) {
      stoppedEarly++;
      log(ctx, `${role.name} stopped early on ${at.step} (${stoppedEarly}); the same step in a fresh thread`);
      if (stoppedEarly > limit) {
        throw new StepWaiting('no-valid-result', at, `The ${role.name} stopped early ${stoppedEarly} times on step ${at.step}. How should the step go on?`);
      }
      continue;
    }
    failed++;
    if (failed > limit) {
      throw new StepWaiting('no-valid-result', at, `The ${role.name} gave no valid result in ${failed} attempts on step ${at.step}. How should the step go on?`);
    }
    log(ctx, `${role.name} attempt ${failed} on ${at.step} gave no valid result; a fresh thread`);
  }
}

async function oneThread(
  ctx: RunCtx,
  file: WorkflowRunFile,
  role: WorkflowRole,
  pin: WorkflowStepPin,
  prompt: string,
  at: WorkflowPosition,
): Promise<{ result: WorkflowRoleResult | null } | { waiting: StepWaiting }> {
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  const takeSnapshot = () => scopeSnapshot(scope, ctx.repoRoot, ctx.git);
  const before = await takeSnapshot();
  const key = workflowPinKey(ctx.repoRoot, pin);
  ctx.results.register(key, {
    decl: ctx.decl,
    role,
    ctx: role.kind === 'planning' && ctx.replanCommitted ? { ...ctx.wctx, replan: { committed: ctx.replanCommitted } } : ctx.wctx,
    pin,
    snapshot: role.kind === 'writing' ? before : null,
    takeSnapshot: role.kind === 'writing' ? takeSnapshot : null,
  });
  try {
    return await runThread(ctx, file, role, pin, prompt, at, before);
  } finally {
    ctx.results.unregister(key);
  }
}

async function runThread(
  ctx: RunCtx,
  file: WorkflowRunFile,
  role: WorkflowRole,
  pin: WorkflowStepPin,
  prompt: string,
  at: WorkflowPosition,
  before: ScopeSnapshot,
): Promise<{ result: WorkflowRoleResult | null } | { waiting: StepWaiting }> {
  const title = `${role.name} — ${ctx.id}${pin.stepId ? ` / ${pin.stepId}` : ''}${pin.partId ? ` / ${pin.partId}` : ''}`;
  // 2.1.114 (M66 `wkck84tf`): no new sub-thread after a stop or with the workflow thread gone.
  checkpoint(ctx);
  const turn = await afterTurn(ctx, ctx.deps.runTurn({
    // The value comes from the declaration, checked against the context-type registry at import (M66 `j50xaclv`).
    // `Przypięty artefakt` is `—` or `plan_path` = the input plan; the registry refuses any other (M66 `4wjznbrz`).
    thread: {
      contextType: role.contextType as ChatContextType,
      title,
      workflowStepPin: pin,
      // 2.1.114 (M66 `4wjznbrz`): a workflow sub-thread of the run's workflow thread.
      parentThreadId: ctx.threadId,
      ...(role.pinnedArtifact?.pin === 'plan_path'
        ? { planPath: ctx.wctx.input.path, planMode: role.pinnedArtifact.planMode }
        : {}),
    },
    prompt,
    disableBackgroundTasks: true,
    // 2.1.114 (M66 `4wjznbrz`): a role's question does not wait for a person in the sub-thread.
    endTurnOnQuestion: true,
  }));
  const threadId = turn.threadId;
  let outcome = turn.outcome;
  let question = turn.question;
  try {
    for (let nudges = 0; ; nudges++) {
      // 2.1.114 (M66 `wkck84tf`): the checkpoint after every turn — the result of the
      // interrupted turn is dropped (the `finally` discards it), with no nudge.
      checkpoint(ctx);
      const posture = await postureAfterRole(ctx.decl, ctx.wctx, file, role.kind, before, ctx.git);
      if (!posture.ok) return { waiting: new StepWaiting('unclear-state', at, `${posture.question} The loop undid nothing — take the current tree and HEAD as expected?`) };
      // 2.1.114 (M66 `4wjznbrz`): the turn was aborted on the role's question — no nudge, the
      // result of the aborted turn is dropped, and the run waits with the question.
      if (question !== undefined) return { waiting: new StepWaiting('role-question', at, question) };
      const result = ctx.results.take(threadId);
      if (result && result.role === role.name) return { result };
      if (outcome.status !== 'completed') {
        // The turn itself failed: no nudge into that thread — the attempt fails and the step goes on in a fresh one.
        log(ctx, `the ${role.name}'s turn ended with ${outcome.code} (${outcome.message}); a fresh attempt`);
        return { result: null };
      }
      if (nudges >= MAX_NUDGES) return { result: null };
      const nudged = await afterTurn(
        ctx,
        ctx.deps.runTurn({
          thread: { threadId },
          prompt: NUDGE,
          disableBackgroundTasks: true,
          endTurnOnQuestion: true,
        }),
      );
      outcome = nudged.outcome;
      question = nudged.question;
    }
  } finally {
    ctx.results.discard(threadId);
  }
}

/**
 * 2.1.114 (M66 `wkck84tf`): a turn that failed because the run was stopped or
 * its workflow thread was deleted under it (the turn of a deleted thread ends
 * as in every deleted thread) is the checkpoint's exit, not the run's error.
 */
async function afterTurn<T>(ctx: RunCtx, turn: Promise<T>): Promise<T> {
  try {
    return await turn;
  } catch (err) {
    checkpoint(ctx);
    throw err;
  }
}

// ── planning ──────────────────────────────────────────────────────────────────

async function planStep(ctx: RunCtx, file: WorkflowRunFile): Promise<void> {
  const planner = ctx.decl.roles.find((r) => r.kind === 'planning')!;
  const at: WorkflowPosition = { step: STEP_PLAN };
  const result = await runRole(ctx, file, planner, null, at);
  const fresh = read(ctx);
  // After validation and the plan commit the skeleton is immutable (M66 `rj12047l`).
  fresh.steps = result.steps ?? [];
  write(ctx, fresh);
  await planCommit(ctx, fresh);
}

/** The nodes of `steps` with only their `committed` steps; a group left empty is dropped. */
function committedNodes(steps: readonly WorkflowStepNode[]): WorkflowStepNode[] {
  return steps.flatMap((n): WorkflowStepNode[] => {
    if (isWorkflowGroup(n)) {
      const kept = n.steps.filter((s) => s.status === 'committed');
      return kept.length > 0 ? [{ ...n, steps: kept }] : [];
    }
    return n.status === 'committed' ? [n] : [];
  });
}

/** `id`, or `id-2`, `id-3`… — the first one `taken` does not hold. */
function freeId(id: string, taken: Set<string>): string {
  let candidate = id;
  for (let n = 2; taken.has(candidate); n++) candidate = `${id}-${n}`;
  taken.add(candidate);
  return candidate;
}

/**
 * The re-division after an answer to a reason whose effect is `replan`: the
 * planning role runs with the answer as its instruction; the steps already
 * `committed` stay as they are and the new division replaces every other one.
 * A new step whose id a kept step (or a group) holds gets `-2`, `-3`…; the
 * re-division enters the history as one more commit `plan`.
 */
async function replanStep(ctx: RunCtx, file: WorkflowRunFile): Promise<void> {
  const planner = ctx.decl.roles.find((r) => r.kind === 'planning')!;
  const at: WorkflowPosition = { step: STEP_PLAN };
  const committed = workflowStepsInOrder(file.steps).filter((s) => s.status === 'committed');
  ctx.replanCommitted = committed;
  let result: WorkflowRoleResult;
  try {
    result = await runRole(ctx, file, planner, null, at);
  } finally {
    ctx.replanCommitted = null;
  }
  ctx.replan = false;
  const fresh = read(ctx);
  const kept = committedNodes(fresh.steps);
  const taken = new Set<string>();
  for (const n of kept) {
    taken.add(n.id);
    if (isWorkflowGroup(n)) for (const s of n.steps) taken.add(s.id);
  }
  const added = (result.steps ?? []).map((n): WorkflowStepNode => {
    if (isWorkflowGroup(n)) return { ...n, id: freeId(n.id, taken), steps: n.steps.map((s) => ({ ...s, id: freeId(s.id, taken) })) };
    return { ...n, id: freeId(n.id, taken) };
  });
  fresh.steps = [...kept, ...added];
  write(ctx, fresh);
  const steps = workflowStepsInOrder(fresh.steps);
  await loopCommit(ctx, at, {
    paths: [commitScopePaths(ctx.decl, ctx.wctx, ctx.id).runFile],
    subject: `Re-plan of workflow run ${ctx.id}`,
    body: `Workflow ${ctx.decl.workflow.name}: ${committed.length} committed step(s) kept, ${steps.length - committed.length} step(s) divided again — ${steps
      .filter((s) => s.status !== 'committed')
      .map((s) => s.id)
      .join(', ')}.`,
    trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: STEP_PLAN },
  });
}

async function planCommit(ctx: RunCtx, file: WorkflowRunFile): Promise<void> {
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  const steps = workflowStepsInOrder(file.steps);
  await loopCommit(ctx, { step: STEP_PLAN }, {
    paths: [scope.runFile],
    subject: `Plan of workflow run ${ctx.id}`,
    body: `Workflow ${ctx.decl.workflow.name}: ${steps.length} step(s) — ${steps.map((s) => s.id).join(', ')}.`,
    trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: STEP_PLAN },
  });
}

// ── writing ───────────────────────────────────────────────────────────────────

async function writingPhase(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep, at: WorkflowPosition): Promise<void> {
  const role = writingRoleOf(ctx, step);
  // In the first round every pending part is written on its own; later rounds take the step as a whole.
  const parts = step.round <= 1 && step.parts && step.parts.length > 0 ? step.parts.filter((p) => p.status !== 'done') : null;
  const targets: Array<string | undefined> = parts && parts.length > 0 ? parts.map((p) => p.id) : parts ? [] : [undefined];
  for (const partId of targets) {
    const result = await runRole(ctx, file, role, step, partId ? { step: step.id, part: partId } : at, partId);
    const fresh = read(ctx);
    const s = findStep(fresh, step.id);
    if (!s) throw new Error(`workflow run ${ctx.id}: step ${step.id} disappeared from the run file`);
    s.result = result.result;
    if (partId) {
      const p = s.parts?.find((x) => x.id === partId);
      if (p) p.status = 'done';
    }
    write(ctx, fresh);
    Object.assign(step, s);
  }
  const fresh = read(ctx);
  const s = findStep(fresh, step.id)!;
  await runChecks(ctx, fresh, s);
  s.status = 'assessing';
  ctx.assessIndex.set(s.id, 0);
  write(ctx, fresh);
}

function stepLog(ctx: RunCtx, stepId: string): string[] {
  const key = ctx.memory.key(ctx.repoRoot, ctx.id, stepId);
  let lines = ctx.memory.stepLog.get(key);
  if (!lines) {
    lines = [];
    ctx.memory.stepLog.set(key, lines);
  }
  return lines;
}

/** The commands of the `Checki` key, from the run's `settings`. */
function checksOf(ctx: RunCtx, file: WorkflowRunFile): ImplementationCheck[] {
  const key = ctx.decl.stepRun.checksKey;
  if (!key) return [];
  const raw = file.settings[key];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c): ImplementationCheck[] => {
    if (typeof c === 'string' && c.trim()) return [{ name: c, run: c, timeoutSeconds: 600 }];
    if (c && typeof c === 'object' && typeof (c as ImplementationCheck).run === 'string') {
      const o = c as Partial<ImplementationCheck>;
      return [{ name: o.name ?? o.run!, run: o.run!, timeoutSeconds: typeof o.timeoutSeconds === 'number' ? o.timeoutSeconds : 600 }];
    }
    return [];
  });
}

/** Runs the checks after the writing role; their results go to the step commit's body, failures to the findings. */
async function runChecks(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep): Promise<void> {
  const checks = checksOf(ctx, file);
  if (checks.length === 0) return;
  const run = ctx.deps.runCheck ?? defaultRunCheck;
  const lines = stepLog(ctx, step.id);
  for (const check of checks) {
    let result: CheckRunResult;
    try {
      result = await run(check, { cwd: ctx.repoRoot });
    } catch (err) {
      result = { name: check.name, exitCode: null, timedOut: false, output: err instanceof Error ? err.message : String(err), truncated: false, durationMs: 0 };
    }
    const ok = result.exitCode === 0 && !result.timedOut;
    const status = result.timedOut ? 'timed out' : `exit ${result.exitCode ?? '?'}`;
    lines.push(`Check ${check.name} (round ${step.round}): ${ok ? 'passed' : `failed, ${status}`}`);
    if (!ok) {
      step.findings.push({ from: 'check', text: `${check.name} ${status} in round ${step.round}:\n${result.output}` });
    }
  }
}

// ── assessing ─────────────────────────────────────────────────────────────────

async function assessingPhase(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep, at: WorkflowPosition): Promise<WorkflowRunEnd | null> {
  const assessments = ctx.decl.stepRun.stepAssessments.filter((a) => assessmentActive(file, a));
  for (let i = ctx.assessIndex.get(step.id) ?? 0; i < assessments.length; i++) {
    const role = roleNamed(ctx, assessments[i]!.role);
    const result = await runRole(ctx, file, role, step, at);
    const verdict = result.verdict!;
    const findings = result.findings ?? [];
    const fresh = read(ctx);
    const s = findStep(fresh, step.id)!;
    s.findings.push(...findings.map((text) => ({ from: role.name, text })));
    stepLog(ctx, step.id).push(`${role.name}, round ${s.round}: ${verdict}${findings.length > 0 ? ` (${findings.length} finding(s))` : ''}`);
    if (role.verdicts?.[verdict] === 'round') {
      if (s.round + 1 > maxRounds(ctx, fresh)) {
        write(ctx, fresh);
        throw new StepWaiting(
          'max-rounds',
          at,
          `Step ${step.id} reached the limit of ${maxRounds(ctx, fresh)} rounds and ${role.name} still asks for another one. How should the step go on?`,
        );
      }
      s.round += 1;
      s.status = 'writing';
      ctx.assessIndex.delete(step.id);
      write(ctx, fresh);
      return null;
    }
    ctx.assessIndex.set(step.id, i + 1);
    write(ctx, fresh);
    Object.assign(step, s);
  }
  ctx.assessIndex.delete(step.id);
  const fresh = read(ctx);
  const s = findStep(fresh, step.id)!;
  return commitStepNow(ctx, fresh, s, at);
}

/** The gate after a step's commit: `waiting: gate` when the step's level is in the run's `Bramki`. */
function gateAfter(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep): WorkflowRunFile['waiting'] {
  const key = ctx.decl.stepRun.gatesKey;
  if (!key) return null;
  const raw = file.settings[key];
  const levels = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : typeof raw === 'string' ? [raw] : [];
  const steps = workflowStepsInOrder(file.steps);
  const isLast = steps[steps.length - 1]?.id === step.id;
  let hit = levels.includes('step') && !isLast;
  let what = `step ${step.id}`;
  if (!hit && levels.includes('group')) {
    const group = file.steps.find((n) => isWorkflowGroup(n) && n.steps.some((x) => x.id === step.id));
    if (group && isWorkflowGroup(group) && group.steps[group.steps.length - 1]?.id === step.id && !isLast) {
      hit = true;
      what = `group ${group.id}`;
    }
  }
  if (!hit) return null;
  return {
    at: { step: step.id },
    since: new Date().toISOString(),
    reason: 'gate',
    question: `The ${what} is committed. Go on with the next step?`,
  };
}

async function commitStepNow(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep, at: WorkflowPosition): Promise<WorkflowRunEnd | null> {
  // The check for changes in the commit scope runs in stepCommit, after the
  // action before the commit: that action may itself be what makes the change.
  const before = ctx.decl.commitScope.beforeStepCommit;
  if (before) {
    let outcome: { ok: true } | { ok: false; message: string };
    try {
      outcome = await before.run(ctx.wctx, file, step.id);
    } catch (err) {
      outcome = { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    if (!outcome.ok) {
      if (before.onFailure === 'unclear-state') {
        throw new StepWaiting('unclear-state', at, `The action before the commit of step ${step.id} (${before.description}) failed: ${outcome.message}. How should the step go on?`);
      }
      log(ctx, `the action before the commit of step ${step.id} failed (${outcome.message}); the step is committed`);
      stepLog(ctx, step.id).push(`Action before commit (${before.description}) failed: ${outcome.message}`);
    }
  }
  step.status = 'committed';
  const gate = gateAfter(ctx, file, step);
  if (gate) file.waiting = { ...gate, since: now(ctx.deps).toISOString() };
  write(ctx, file);
  return stepCommit(ctx, file, step);
}

/**
 * 2.1.115 (M66 `g7e2ozoz`): the loop never makes a commit that changes only
 * the run file, save the plan commit and the close commit. A step whose
 * commit scope holds no change outside the run file is not committed: it goes
 * back to its writing role for one more round and the run waits with
 * `unclear-state` — the answer becomes the writing role's instruction. Ignored
 * files are no change (`pathsClean` never names them).
 *
 * The round limit holds here too: when one more round would pass `Rundy
 * poprawek`, the step goes back to `writing` without a new round and the run
 * waits with `max-rounds`. That is the way out for a step that really changes
 * nothing (a writing role's `finished` with `confirmNoChanges`): the loop never
 * commits the run file alone, so such a step cannot end by itself — a person's
 * answer (to `unclear-state` or `max-rounds`) tells the writing role what to
 * change, or the person stops the run.
 */
async function expectStepChanges(ctx: RunCtx, stepId: string, at: WorkflowPosition): Promise<void> {
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  const changed = await dirtyScopePaths(scope, { repoRoot: ctx.repoRoot, git: ctx.git });
  if (!changed.ok) {
    throw new StepWaiting('unclear-state', at, `The commit scope could not be read before the commit of step ${stepId}: ${changed.message}. Take the current tree and HEAD as expected and commit again?`);
  }
  if (changed.paths.length > 0) return;
  const fresh = read(ctx);
  const s = findStep(fresh, stepId);
  if (s) {
    s.status = 'writing';
    ctx.assessIndex.delete(stepId);
    // A gate set together with `committed` belongs to a commit that is not made.
    if (fresh.waiting?.reason === 'gate' && fresh.waiting.at.step === stepId) fresh.waiting = null;
    const limit = maxRounds(ctx, fresh);
    if (Math.max(1, s.round) + 1 > limit) {
      write(ctx, fresh);
      throw new StepWaiting(
        'max-rounds',
        at,
        `Step ${stepId} reached the limit of ${limit} rounds and still left no change in the commit scope outside the run file; the loop makes no commit of the run file alone. How should the step go on?`,
      );
    }
    // A round above the first takes the step as a whole, its parts included.
    s.round = Math.max(1, s.round) + 1;
    write(ctx, fresh);
  }
  throw new StepWaiting(
    'unclear-state',
    at,
    `Step ${stepId} left no change in the commit scope outside the run file, and the loop makes no commit of the run file alone. The step goes back to its writing role with your answer as its instruction — what should it change?`,
  );
}

/** The commit of a step: the commit scope's changes since its base and the run file. */
async function stepCommit(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep): Promise<WorkflowRunEnd | null> {
  await expectStepChanges(ctx, step.id, { step: step.id });
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  await loopCommit(ctx, { step: step.id }, {
    paths: scope.paths,
    subject: stepSubject(ctx, file, step),
    body: stepBody(ctx, step),
    trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: step.id },
  });
  ctx.memory.stepLog.delete(ctx.memory.key(ctx.repoRoot, ctx.id, step.id));
  const after = read(ctx);
  return after.waiting ? { state: 'waiting', reason: after.waiting.reason } : null;
}

/** The subject from the declaration's `Temat`: one line, never starting with `run <runId>: ` (M56 `cd3mxjn7`). */
export function stepSubject(ctx: { decl: Pick<WorkflowDeclaration, 'commitScope'>; id: string }, file: WorkflowRunFile, step: WorkflowStep): string {
  let subject = '';
  try {
    subject = ctx.decl.commitScope.subject(file, step.id);
  } catch {
    subject = '';
  }
  subject = (subject.split(/\r?\n/)[0] ?? '').trim();
  for (;;) {
    const stripped = subject.replace(/^run\s+\S+:\s*/i, '').trim();
    if (stripped === subject) break;
    subject = stripped;
  }
  return subject || `Step ${step.id} of workflow run ${ctx.id}`;
}

function stepBody(ctx: RunCtx, step: WorkflowStep): string {
  const parts: string[] = [];
  const log = ctx.memory.stepLog.get(ctx.memory.key(ctx.repoRoot, ctx.id, step.id)) ?? [];
  const verdicts = log.filter((l) => !l.startsWith('Check '));
  const checks = log.filter((l) => l.startsWith('Check '));
  if (verdicts.length > 0) parts.push(['Verdicts:', ...verdicts.map((l) => `- ${l}`)].join('\n'));
  if (step.findings.length > 0) {
    parts.push(['Findings:', ...step.findings.map((f) => `- (${f.from}) ${f.text.split('\n')[0]}`)].join('\n'));
  }
  if (checks.length > 0) parts.push(['Checks:', ...checks.map((l) => `- ${l}`)].join('\n'));
  if (parts.length === 0) parts.push(`Step ${step.id}, round ${step.round}.`);
  return parts.join('\n\n');
}

/** A commit of the loop; a failed one is `waiting: unclear-state`. */
async function loopCommit(
  ctx: RunCtx,
  at: WorkflowPosition,
  opts: { paths: string[]; subject: string; body: string; trailers: Record<string, string> },
): Promise<string | null> {
  const result = await ctx.git.commitPaths(ctx.repoRoot, opts);
  if (result.status === 'committed') return result.sha;
  if (result.status === 'nothing-to-commit') {
    throw new StepWaiting('unclear-state', at, `The loop's commit at ${at.step} found nothing to commit. Take the current tree and HEAD as expected and go on?`);
  }
  throw new StepWaiting('unclear-state', at, `The loop's commit at ${at.step} failed: ${result.message}. Take the current tree and HEAD as expected and commit again?`);
}

// ── whole assessment and closing ──────────────────────────────────────────────

async function wholeAndClose(ctx: RunCtx, file: WorkflowRunFile, commits: readonly WorkflowRunCommit[]): Promise<WorkflowRunEnd | null> {
  const at: WorkflowPosition = { step: WHOLE_ASSESSMENT_POSITION };
  const whole = ctx.decl.stepRun.wholeAssessment;
  if (whole && assessmentActive(file, whole) && !ctx.wholePassed) {
    if (ctx.acceptState) ctx.acceptState = false;
    else await precondition(ctx, file, at);
    const role = roleNamed(ctx, whole.role);
    const result = await runRole(ctx, file, role, null, at);
    const verdict = result.verdict!;
    const findings = (result.findings ?? []).map((text) => ({ from: role.name, text }));
    const fresh = read(ctx);
    if (role.verdicts?.[verdict] === 'round') {
      if (fresh.reviewRound + 1 > maxRounds(ctx, fresh)) {
        throw new StepWaiting(
          'max-rounds',
          at,
          `The whole assessment reached the limit of ${maxRounds(ctx, fresh)} rounds and ${role.name} still asks for another one: ${findings.map((f) => f.text).join('; ') || 'no findings'}. How should the run go on?`,
        );
      }
      fresh.reviewRound += 1;
      addFixStep(fresh, findings);
      write(ctx, fresh);
      return null;
    }
    ctx.wholePassed = true;
    return null;
  }

  if (!ctx.decl.closing.done(file)) {
    throw new StepWaiting('unclear-state', { step: STEP_CLOSE }, 'Every step is committed, but the workflow\'s done condition does not hold. How should the run go on?');
  }
  if (ctx.acceptState) ctx.acceptState = false;
  else await expectHead(ctx, lastSha(commits, file), { step: STEP_CLOSE });
  if (!ctx.closeActionsRan) {
    await runCloseActions(ctx, file, () => true);
    ctx.closeActionsRan = true;
  }
  const fresh = read(ctx);
  fresh.done = true;
  write(ctx, fresh);
  await closeCommit(ctx, fresh);
  return { state: 'done' };
}

/** Runs the closing actions `which` selects, in order; a failed one does not hold the closing. */
async function runCloseActions(
  ctx: RunCtx,
  file: WorkflowRunFile,
  which: (a: WorkflowDeclaration['closing']['actions'][number]) => boolean,
): Promise<void> {
  const pending = ctx.retryCloseOnly ? new Set(pendingRetriedActions(ctx.decl, file)) : null;
  for (const action of ctx.decl.closing.actions) {
    if (!which(action)) continue;
    if (pending && !pending.has(action.name)) continue;
    if (!pending && !action.when(file)) continue;
    try {
      const r = await action.run(ctx.wctx, file);
      if (!r.ok) log(ctx, `the closing action ${action.name} (${action.mode}) failed: ${r.message}`);
    } catch (err) {
      log(ctx, `the closing action ${action.name} (${action.mode}) failed`, err);
    }
  }
}

async function closeCommit(ctx: RunCtx, file: WorkflowRunFile): Promise<void> {
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  try {
    await loopCommit(ctx, { step: STEP_CLOSE }, {
      paths: scope.paths,
      subject: `Close of workflow run ${ctx.id}`,
      body: `Workflow ${ctx.decl.workflow.name} is done: ${workflowStepsInOrder(file.steps).length} step(s) committed.`,
      trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: STEP_CLOSE, [TRAILER_DONE]: 'true' },
    });
  } catch (err) {
    // `done` is true only together with its close commit: a failed one leaves the run waiting.
    const fresh = read(ctx);
    fresh.done = false;
    write(ctx, fresh);
    throw err;
  }
}
