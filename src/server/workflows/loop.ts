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
 *  - **Base posture.** Before a step: HEAD is the run's last commit (2.1.121:
 *    the tree need not be clean); after a role: a change in the tree after
 *    the planning role or a step's assessing role, or a new commit after any
 *    role, is `waiting: unclear-state`. The engine undoes nothing.
 *  - **Parts** (2.1.115, M66 `rj12047l`). At the level `część` the parts divide
 *    only the first pass of the writing role: one sub-thread per part, with
 *    `partId` in its pin; `stopped-early` repeats the same part. Checks, step
 *    assessments, rounds of fixes (one sub-thread without `partId`) and the
 *    one step commit — whose body carries every turn's result — are the step's.
 *  - **Checks** (2.1.115, M66 `rj12047l`). The commands of the `Checki` key run
 *    after the last part of the first pass and after every round of fixes,
 *    one after another, each executed by the project command executor (M68
 *    `0gigzc06`: project directory, `timeoutSeconds`, kill of the process
 *    tree). All `0` — the step assessments; the first red one — a finding
 *    `from: check` and a round of the writing role; `127` —
 *    `waiting: unclear-state`. A stop or the workflow thread gone only aborts
 *    the running check, and the checkpoint after it drops its result.
 *  - **Gates** (2.1.115, M66 `cokrnwf0`). At the levels of the `Bramki` key the
 *    loop stops `waiting: gate` after the commit — `krok`: after every step but
 *    the last; `grupa`: after the last step of every group but the last. The
 *    `waiting` is in the run file of that step's commit.
 *  - **Resume of an `interrupted` run** (2.1.115, M66 `surkms5e`). The step
 *    the run stopped in starts anew in a fresh sub-thread, from its first part,
 *    when no file changed since its snapshot (2.1.121: the run file's
 *    `treeSnapshot`); files changed since it — changes the interrupted role
 *    left — are `waiting: unclear-state`, and the step repeats on them only
 *    after the answer, its commit counted from the same snapshot. A resume without the workflow thread on this machine
 *    founds a new one ({@link ensureWorkflowThread}).
 *  - **Commits.** `plan`, every step, `close` — each through the git service's
 *    commit of the given paths (M28 `xa4mrhx3`), under the repository lock,
 *    with the trailers `C4s-Workflow-Run` and `C4s-Step` (the close commit
 *    also `C4s-Done: true`). A failed commit is `waiting: unclear-state`.
 *    No git hook runs; ignored files never enter a commit. Save `plan`,
 *    `waiting` and `close`, no commit changes the run file alone: a step with
 *    no file changed in its turn goes back to its writing role (`waiting:
 *    unclear-state`). 2.1.121 (M66 `g7e2ozoz`, `vhzwphy5`): the start commit
 *    of the whole project is the admission's (`./start.ts`); a step commit
 *    and the close commit carry the files changed in the turn — the tree's
 *    difference against the run file's `treeSnapshot`, taken before the
 *    step's first sub-thread or before the whole assessment's, in any project
 *    of the repository — and the run file. The snapshot is cleared at the
 *    commit that closes the turn; after a whole assessment's `round` it stays
 *    for the step `fix-<n>`. 2.1.116: every `waiting` that does not enter a step
 *    commit gets its own commit `C4s-Step: waiting` — the run file alone, in
 *    its durable layer ({@link commitWaiting}). The Remote Run records
 *    directory never enters a commit (M66 `0funew1v`). With
 *    the commit repository `kod` the lock and every commit concern the code
 *    repository of the Codebase project, never the input's project.
 *  - **Waiting and decisions.** One `waiting` per file; every answer enters
 *    `decisions[]` with `answeredBy: user`, and its effect follows the reason.
 *    2.1.116 (M66 `2cfcivj6`): an answer on a tree without its working layer
 *    (a fresh clone, the next Remote Run) restarts the first step that is not
 *    `committed`, with the answer as its instruction, at every reason.
 *  - **HEAD rule** (2.1.116, M66 `surkms5e`): HEAD is the run's last commit or
 *    its descendant whose commits touch neither the commit scope nor the run file.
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
 * 2.1.121 (M65 `6kzde6pu`) — a workflow's own reason the role raises
 * ({@link WorkflowWaitingReason.raisedByRole}): a role's question that starts
 * with that reason's name and a colon (`brief-empty: …`) writes `waiting`
 * with that reason instead of `role-question` ({@link roleQuestionReason}).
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
  END_REASON_STOPPED_AT_GATE,
  STEP_CLOSE,
  STEP_PLAN,
  STEP_WAITING,
  STEP_WHOLE,
  TRAILER_DONE,
  TRAILER_STEP,
  TRAILER_WORKFLOW_RUN,
  isWorkflowGroup,
  workflowStepsInOrder,
  type WorkflowFinding,
  type WorkflowGroup,
  type WorkflowPosition,
  type WorkflowRunFile,
  type WorkflowStep,
  type WorkflowStepNode,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import {
  CHECK_COMMAND_NOT_FOUND,
  runCheck as defaultRunCheck,
  type CheckRunResult,
  type RunCheckOptions,
} from './check-runner.js';
import { projectlessGit, type GitServiceProjectless } from '../services/git.js';
import type {
  CreateWorkflowThreadInput,
  OpenThreadAndRunTurnInput,
  OpenThreadAndRunTurnResult,
} from '../services/server-turn.js';
import type { WorkflowAssessmentRef, WorkflowDeclaration, WorkflowRole, WorkflowStartContext } from './declaration.js';
import { renderAllNodesPlaceholders, runFileNodeInstances } from './description.js';
import {
  commitScopePaths,
  filesChangedSince,
  headFollowsRun,
  postureAfterRole,
  scopeSnapshot,
  stepPrecondition,
  takeTreeSnapshot,
  type ScopeSnapshot,
} from './posture.js';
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
import {
  durableLayer,
  parseWorkflowRunFile,
  readWorkflowRunFile,
  serializeWorkflowRunFile,
  workflowRunRelPath,
  writeWorkflowRunFile,
  type WorkflowRunsRoot,
} from './run-file.js';
import { changedPaths, fileAtHead, headSha, runCommits, type WorkflowRunCommit, type WorkflowTreeReader } from './run-git.js';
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

/**
 * 2.1.122 (M66 `2cfcivj6`, `qkwk4tui`): the first words of an answer to a `gate` that choose its
 * port `reject` (`Reject.`, `Nie, zatrzymaj przebieg`, `no, stop here please`).
 */
export const GATE_REJECT_ANSWERS: readonly string[] = ['reject', 'rejected', 'stop', 'no', 'nope', 'nie', 'odrzuć', 'odrzucam', 'odrzucone', 'zatrzymaj', 'stój', 'koniec', 'zakończ', 'end', 'abort', 'cancel'];

/** The first words of an answer to a `gate` that choose its port `approve` (`approve`, `go on`, `Tak, dalej`). */
export const GATE_APPROVE_ANSWERS: readonly string[] = ['approve', 'approved', 'yes', 'y', 'ok', 'okay', 'go', 'continue', 'proceed', 'tak', 'dalej', 'kontynuuj', 'wdrażaj', 'zatwierdzam', 'zgoda', 'akceptuję'];

/** What a gate's question says about its two answers. */
export const GATE_ANSWER_HINT = 'Answer `approve` to go on, or `reject` to end the run here.';

/**
 * The port an answer to `waiting: gate` picks, from its first word (any case, punctuation
 * aside): `reject`, `approve`, or `null` when the answer is neither — the gate then asks again
 * instead of guessing, so a refusal in other words never goes on silently.
 */
export function gateAnswerPort(answer: string): 'approve' | 'reject' | null {
  const first = answer.trim().toLowerCase().split(/[\s,.;:!?()"'`—–-]+/u).find((w) => w !== '') ?? '';
  if (GATE_REJECT_ANSWERS.includes(first)) return 'reject';
  if (GATE_APPROVE_ANSWERS.includes(first)) return 'approve';
  return null;
}

/** Whether an answer to `waiting: gate` rejects the gate (port `reject`). */
export function isGateRejection(answer: string): boolean {
  return gateAnswerPort(answer) === 'reject';
}

const GATE_UNCLEAR_PREFIX = /^The answer [\s\S]*? neither approves nor rejects the gate\. /;

/** The question of a gate asked again after an answer that is neither `approve` nor `reject`. */
export function gateQuestionAgain(question: string, answer: string): string {
  return `The answer ${JSON.stringify(answer.trim())} neither approves nor rejects the gate. ${question.replace(GATE_UNCLEAR_PREFIX, '')}`;
}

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
  git?: Pick<GitServiceProjectless, 'commitPaths'> & WorkflowTreeReader;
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
  /**
   * 2.1.115 (M66 `rj12047l`): per step, the round whose writing role already
   * ended before its checks ran. A check with code `127` leaves the step
   * `writing` and the run `waiting: unclear-state`; the answer then runs the
   * checks again without repeating the writing role. Any other start forgets it.
   */
  readonly writtenRound = new Map<string, number>();
  key(repoRoot: string, runId: string, stepId = ''): string {
    return `${repoRoot}\0${runId}\0${stepId}`;
  }
  /** Forgets the written rounds of every step of one run. */
  forgetWrittenRounds(repoRoot: string, runId: string): void {
    const prefix = this.key(repoRoot, runId, '');
    for (const k of [...this.writtenRound.keys()]) if (k.startsWith(prefix)) this.writtenRound.delete(k);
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
    // 2.1.116 (M66 `2cfcivj6`): an answer with no working layer in the tree — a fresh clone, the
    // next Remote Run — restarts the first step that is not `committed`.
    const freshTree = admitted.start === 'answer' && (await workingLayerIsCommitted(admitted));
    const ctx = prepare(admitted, deps, memory, threadId, handle, freshTree);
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
    title: workflowThreadTitle(admitted.file.workflowProject, admitted.file.id),
    // 2.1.129 (M66 `666gobpq`): the pin's `workflow` is the id of the Workflow project.
    workflowRunPin: { runPath, workflow: admitted.file.workflowProject, input: admitted.file.input },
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
  git: Pick<GitServiceProjectless, 'commitPaths'> & WorkflowTreeReader;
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
  /**
   * 2.1.115 (M66 `surkms5e`): the start resumes an `interrupted` run. The
   * first step of the loop that finds a step in progress does not go on with
   * it on its changes: with no file changed since the step's snapshot
   * (2.1.121) the step starts anew in a fresh sub-thread, from its first part;
   * with files changed since it the run waits with `unclear-state`. Consumed
   * by the first step of the loop.
   */
  resumeInterrupted: boolean;
  /**
   * 2.1.115 (M66 `surkms5e`, `2cfcivj6`): the step whose `unclear-state` came from a
   * resume of an `interrupted` run with files changed since the step's snapshot, now answered. The step then
   * starts anew on the changes in the tree — as on a clean scope — instead of
   * going on with its interrupted phase. Consumed by the step that sees it.
   */
  restartAnsweredStep: string | null;
  /**
   * 2.1.122 (M66 `2cfcivj6`): an answer to `waiting: gate` that is neither `approve` nor
   * `reject` — the gate is asked again, at the same place, before the loop does anything else.
   */
  gateAgain: { at: WorkflowPosition; question: string } | null;
}

/**
 * 2.1.116 (M66 `1pt9rpzs`, `2cfcivj6`): whether the run file in the tree is
 * exactly the one of the run's last commit — the durable layer with no working
 * layer over it. So it is in a fresh clone or the next Remote Run, which start
 * from the run's last commit (each `waiting` is committed); on the machine the
 * run waited on, a step in progress leaves its working layer in the tree. A
 * read that fails counts as a working layer present.
 */
async function workingLayerIsCommitted(admitted: Pick<AdmittedWorkflowStart, 'decl' | 'ctx' | 'file'>): Promise<boolean> {
  try {
    const scope = commitScopePaths(admitted.decl, admitted.ctx, admitted.file.id);
    const committed = await fileAtHead(admitted.ctx.repoRoot, scope.runFile);
    if (committed === null) return false;
    return serializeWorkflowRunFile(parseWorkflowRunFile(committed)) === serializeWorkflowRunFile(admitted.file);
  } catch {
    return false;
  }
}

/**
 * The context of an admitted start. A resume from `waiting` records the answer
 * in `decisions[]`, clears `waiting` and applies the reason's effect (M66 `2cfcivj6`).
 * A new run's file is written here, before the planning role.
 *
 * 2.1.116 (M66 `2cfcivj6`): with `freshTree` — an answer with no working layer
 * in the tree, on another machine or in the next Remote Run — the effects that
 * assume the tree of the machine the run waited on do not apply: at every
 * reason, `unclear-state` and `max-rounds` included, the first step that is not
 * `committed` restarts in a fresh sub-thread with the answer as its
 * instruction. A `gate` goes on to the next step as everywhere, and a
 * `max-rounds` of the whole assessment (no step of its own) adds its fix step.
 */
function prepare(
  admitted: AdmittedWorkflowStart,
  deps: WorkflowLoopDeps,
  memory: WorkflowLoopMemory,
  threadId: string,
  handle: LoopRunHandle,
  freshTree = false,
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
    git: deps.git ?? { commitPaths: projectlessGit.commitPaths, changedPaths },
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
    resumeInterrupted: admitted.start === 'resume',
    restartAnsweredStep: null,
    gateAgain: null,
  };

  // 2.1.115: only the answer to `unclear-state` (a check that ended with `127`) runs the
  // checks again without the writing role; every other start writes the step anew.
  if (freshTree || !(admitted.start === 'answer' && file.waiting?.reason === 'unclear-state')) {
    memory.forgetWrittenRounds(ctx.repoRoot, ctx.id);
  }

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
    if (freshTree && w.reason !== 'gate' && !(w.reason === 'max-rounds' && w.at.step === WHOLE_ASSESSMENT_POSITION)) {
      prepareFreshTreeAnswer(ctx, file, w, answer);
      writeWorkflowRunFile(runsRoot, file);
      return ctx;
    }
    switch (w.reason) {
      case 'gate':
        // 2.1.122 (M66 `qkwk4tui`, `st109le9`): the port `reject` ends the run — `done` with
        // `endReason: stopped-at-gate` and the close commit; `approve` goes on to the next step;
        // an answer that is neither asks the gate again rather than guess.
        switch (gateAnswerPort(answer)) {
          case 'reject':
            file.done = true;
            file.endReason = END_REASON_STOPPED_AT_GATE;
            break;
          case 'approve':
            break;
          default:
            ctx.gateAgain = { at: { ...w.at }, question: gateQuestionAgain(w.question, answer) };
            break;
        }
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
        // The question of an interrupted step on a dirty scope: the step repeats anew after the answer.
        if (w.question.startsWith(INTERRUPTED_STEP_QUESTION)) ctx.restartAnsweredStep = w.at.step;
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
        const own = decl.waitingReasons.find((r) => r.reason === w.reason);
        // 2.1.121: a reason the role raised with its question goes back with the question, as a role question does.
        ctx.instruction = own?.raisedByRole ? roleQuestionInstruction(w.question, answer) : answer;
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

/**
 * 2.1.116 (M66 `2cfcivj6`): the answer on a tree with no working layer. The
 * durable layer has every step that is not `committed` back at `pending`, so
 * the first of them starts from scratch in a fresh sub-thread; the answer is
 * its instruction (after `role-question` together with the role's question).
 * An answer to `unclear-state` takes the current tree and HEAD as expected; a
 * workflow's own reason keeps its `replan` effect, any other own reason is not
 * raised again before that step.
 */
function prepareFreshTreeAnswer(ctx: RunCtx, file: WorkflowRunFile, w: NonNullable<WorkflowRunFile['waiting']>, answer: string): void {
  const first = workflowStepsInOrder(file.steps).find((s) => s.status !== 'committed') ?? null;
  const raisedByRole = w.reason === 'role-question' || ctx.decl.waitingReasons.some((r) => r.reason === w.reason && r.raisedByRole === true);
  ctx.instruction = raisedByRole ? roleQuestionInstruction(w.question, answer) : answer;
  switch (w.reason) {
    case 'unclear-state':
      ctx.acceptState = true;
      if (w.at.step === STEP_CLOSE) ctx.closeActionsRan = true;
      break;
    case 'max-rounds':
    case 'no-valid-result':
    case 'role-question':
      break;
    default: {
      const own = ctx.decl.waitingReasons.find((r) => r.reason === w.reason);
      if (own?.answerEffect === 'replan') ctx.replan = true;
      else {
        ctx.ownReasonsChecked.add(w.at.step);
        if (first) ctx.ownReasonsChecked.add(first.id);
      }
      break;
    }
  }
  log(ctx, `answered on a tree without its working layer: ${first ? `step ${first.id} restarts` : 'the run goes on'} with the answer as its instruction`);
}

/**
 * 2.1.121 (M65 `6kzde6pu`): the reason of `waiting` a role's question writes —
 * a workflow's own reason the role raises when the question starts with its
 * name followed by a colon (`brief-empty: …`), `role-question` otherwise.
 */
export function roleQuestionReason(decl: Pick<WorkflowDeclaration, 'waitingReasons'>, question: string): string {
  const head = question.trimStart();
  const own = decl.waitingReasons.find((r) => r.raisedByRole === true && head.startsWith(`${r.reason}:`));
  return own ? own.reason : 'role-question';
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
 * the key is the assessment's switch (`review` of `plan-execution`), so `false`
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
        await commitWaiting(ctx, file).catch((commitErr: unknown) => log(ctx, 'the commit of waiting failed', commitErr));
        return { state: 'waiting', reason: err.reason };
      } catch (writeErr) {
        return interrupted(ctx, writeErr);
      }
    }
    return interrupted(ctx, err);
  }
}

/**
 * 2.1.116 (M66 `g7e2ozoz`, `1pt9rpzs`): the commit `waiting` — every `waiting`
 * that does not enter a step commit is committed right after it is written. The
 * commit holds the run file alone, in its DURABLE layer with `waiting` and
 * `decisions` ({@link durableLayer}; a step counts as committed only with its
 * commit in history), never the working layer, and no change of the commit
 * scope. The working layer goes back to the tree afterwards, so a resume on
 * this machine still finds it; a resume elsewhere — a fresh clone, the next
 * Remote Run — starts from this commit. A failed commit leaves the run waiting
 * as written (the `waiting` is in the tree) and is logged.
 */
async function commitWaiting(ctx: RunCtx, working: WorkflowRunFile): Promise<void> {
  const commits = await runCommits(ctx.repoRoot, ctx.id);
  const committedSteps = new Set(commits.map((c) => c.step).filter((s): s is string => s !== null));
  const durable = durableLayer(working, committedSteps);
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  const w = working.waiting!;
  write(ctx, durable);
  try {
    const result = await ctx.git.commitPaths(ctx.repoRoot, {
      paths: [scope.runFile],
      subject: `Waiting of workflow run ${ctx.id}`,
      body: `Waiting at ${w.at.step}${w.at.part ? `/${w.at.part}` : ''} (${w.reason}): ${w.question}`,
      trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: STEP_WAITING },
    });
    if (result.status === 'error') log(ctx, `the commit of waiting failed: ${result.message}`);
  } catch (err) {
    log(ctx, 'the commit of waiting failed', err);
  } finally {
    write(ctx, working);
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
  // 2.1.122: an unclear answer to a gate — the same gate is asked again (written and committed as any `waiting`).
  if (ctx.gateAgain) {
    const again = ctx.gateAgain;
    ctx.gateAgain = null;
    throw new StepWaiting('gate', again.at, again.question);
  }
  const file = read(ctx);
  if (ctx.retryCloseOnly) {
    await runCloseActions(ctx, file, (a) => a.mode === 'retried');
    return { state: 'done' };
  }
  // 2.1.115: only the first step of a resumed loop sees the interrupted step.
  const resuming = ctx.resumeInterrupted;
  ctx.resumeInterrupted = false;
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
  // 2.1.122: a step committed through its commit node's port `empty` has no commit by design.
  const uncommittedCommit = steps.find((s) => s.status === 'committed' && s.committedEmpty !== true && !commits.some((c) => c.step === s.id));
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

  // 2.1.115 (M66 `surkms5e`, `2cfcivj6`): the answer to the `unclear-state` of an interrupted
  // step on a dirty scope takes the tree and HEAD as expected, and the step starts anew on
  // those changes.
  if (ctx.restartAnsweredStep !== null) {
    const answered = ctx.restartAnsweredStep;
    ctx.restartAnsweredStep = null;
    if (answered === current.id) {
      ctx.acceptState = false;
      await restartStep(ctx, file, current);
      return null;
    }
  }

  // 2.1.115 (M66 `surkms5e`): a resume of an `interrupted` run on this machine does not go on
  // with the interrupted step on its changes in the tree.
  if (resuming && !ctx.acceptState) {
    await restartInterruptedStep(ctx, file, current, at);
    return null;
  }

  // A step in progress: HEAD must still be its base.
  if (ctx.acceptState) {
    ctx.acceptState = false;
    current.baseSha = await headSha(ctx.repoRoot);
    write(ctx, file);
  } else {
    // 2.1.116 (M66 `g7e2ozoz`): a commit `waiting` made during the step (the run file alone)
    // is the run's last commit now, above the step's base.
    const newest = commits[0];
    const expected = newest?.step === STEP_WAITING ? newest.sha : (current.baseSha ?? lastSha(commits, file));
    await expectHead(ctx, expected, at);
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
  // 2.1.116 (M66 `surkms5e`): HEAD is `expected` or its descendant whose commits leave the
  // run's files untouched (2.1.121: the run file and the files the run committed) — a general rule.
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  if (!(await headFollowsRun(scope, ctx.repoRoot, expected, ctx.id))) {
    const head = await headSha(ctx.repoRoot);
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

/** The opening of the `unclear-state` question of an interrupted step with files changed since its snapshot; its answer restarts the step. */
const INTERRUPTED_STEP_QUESTION = 'The run was interrupted in step';

/**
 * 2.1.115 (M66 `surkms5e`, `wkck84tf`): the step an `interrupted` run stopped
 * in, at the resume on the same machine. 2.1.121: the loop compares the tree
 * with the interrupted step's snapshot (`treeSnapshot` of the run file's
 * working layer, M66 `vhzwphy5`). Files changed since it — the changes the
 * interrupted role left — are `waiting: unclear-state` with the step's status
 * unchanged, and the step repeats on those changes only after the person's
 * answer takes the tree as expected (M66 `2cfcivj6`;
 * {@link RunCtx.restartAnsweredStep}); the snapshot stays, so the step's
 * commit then carries the files changed since that same snapshot. With none
 * the step starts anew at once ({@link restartStep}). A file changed before
 * the run, or in another project before the step, is no change here. The
 * precondition of a step (HEAD) holds too. The engine undoes nothing.
 */
async function restartInterruptedStep(ctx: RunCtx, file: WorkflowRunFile, current: WorkflowStep, at: WorkflowPosition): Promise<void> {
  const verdict = await stepPrecondition(ctx.decl, ctx.wctx, file, ctx.git);
  if (!verdict.ok) {
    throw new StepWaiting(
      'unclear-state',
      at,
      `${INTERRUPTED_STEP_QUESTION} ${current.id}. ${verdict.question} Repeat the step on the current tree, taking it and HEAD as expected?`,
    );
  }
  // Without a snapshot (a run file of an older version) every path changed against HEAD counts.
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  const changed = await filesChangedSince(file.treeSnapshot ?? {}, scope, ctx.repoRoot, ctx.git);
  if (!changed.ok) {
    throw new StepWaiting(
      'unclear-state',
      at,
      `${INTERRUPTED_STEP_QUESTION} ${current.id}. The tree could not be compared with the step's snapshot: ${changed.message}. Repeat the step on the current tree, taking it and HEAD as expected?`,
    );
  }
  if (changed.paths.length > 0) {
    throw new StepWaiting(
      'unclear-state',
      at,
      `${INTERRUPTED_STEP_QUESTION} ${current.id}. Files changed since the step's snapshot: ${changed.paths.join(', ')}. Repeat the step on the current tree, taking it and HEAD as expected?`,
    );
  }
  await restartStep(ctx, file, current);
}

/**
 * The interrupted step starts anew: status `writing`, round 1, every part
 * `pending` again, no result, its base the current HEAD — the writing role
 * then runs in a fresh sub-thread, from the first part. What the process
 * remembers of the interrupted attempt goes too: the lines of its turns and
 * checks for the step commit's body, and the findings of its rounds (the
 * person's own findings, and the findings a fix step was made with, stay).
 */
async function restartStep(ctx: RunCtx, file: WorkflowRunFile, current: WorkflowStep): Promise<void> {
  log(ctx, `resumed after an interruption: step ${current.id} starts anew in a fresh sub-thread`);
  current.status = 'writing';
  current.round = 1;
  current.result = null;
  if (current.parts) for (const p of current.parts) p.status = 'pending';
  if (!current.id.startsWith(FIX_STEP_PREFIX)) {
    current.findings = current.findings.filter((f) => f.from === ANSWERED_BY_USER);
  }
  current.baseSha = await headSha(ctx.repoRoot);
  ctx.assessIndex.delete(current.id);
  const key = ctx.memory.key(ctx.repoRoot, ctx.id, current.id);
  ctx.memory.writtenRound.delete(key);
  ctx.memory.stepLog.delete(key);
  write(ctx, file);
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
    const rendered = roleInstructions(ctx, role, file, step, partId, instruction);
    // 2.1.122 (M66 `metjxutm`): `{{all.nodes.<id>.<field>}}` — the results of the instances finished before
    // this thread, read from the run file as it is now (the `file` handed in may predate the last results).
    const current = readWorkflowRunFile(ctx.runsRoot, ctx.id) ?? file;
    const own = { ...rendered, text: renderAllNodesPlaceholders(rendered.text, runFileNodeInstances(ctx.decl.roles, current)) };
    const prompt = WITH_INSTRUCTION(rolePrompt(ctx, role, file, step, partId, own.text), own.instructionUsed ? null : instruction);
    const outcome = await oneThread(ctx, file, role, pinOf(ctx, role, step?.id, partId), prompt, at);
    if ('waiting' in outcome) throw outcome.waiting;
    const result = outcome.result;
    if (result && !(role.kind === 'writing' && result.status === 'stopped-early')) return result;
    if (result) {
      stoppedEarly++;
      // Every turn's result goes to the step commit's body, a `stopped-early` included.
      if (step) stepLog(ctx, step.id).push(writingTurnLine(role, step.round, partId, result));
      log(ctx, `${role.name} stopped early on ${at.step}${partId ? ` / ${partId}` : ''} (${stoppedEarly}); the same ${partId ? 'part' : 'step'} in a fresh thread`);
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
      // 2.1.121 (M66 `surkms5e`): the whole assessment's changes belong to its turn — no discrepancy.
      const posture = await postureAfterRole(ctx.decl, ctx.wctx, file, role.kind, before, ctx.git, {
        wholeAssessment: at.step === WHOLE_ASSESSMENT_POSITION,
      });
      if (!posture.ok) return { waiting: new StepWaiting('unclear-state', at, `${posture.question} The loop undid nothing — take the current tree and HEAD as expected?`) };
      // 2.1.114 (M66 `4wjznbrz`): the turn was aborted on the role's question — no nudge, the
      // result of the aborted turn is dropped, and the run waits with the question.
      if (question !== undefined) return { waiting: new StepWaiting(roleQuestionReason(ctx.decl, question), at, question) };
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

/**
 * The writing role of a step (M66 `rj12047l`, level `część`). The parts divide
 * the FIRST pass only: in round 1 every part not yet `done` gets its own
 * sub-thread, with `partId` in the `workflow_step_pin`, one after another — a
 * `finished` in a part that is not the last starts the next part, and a
 * `stopped-early` repeats the same part in a fresh sub-thread ({@link runRole}).
 * Checks and step assessments run only after the last part. A round of fixes
 * (round 2 and on) — and a round 1 whose parts are all `done` already, e.g.
 * after an answer to `max-rounds` — takes the whole step in one sub-thread
 * without `partId`. Rounds, assessments and the commit stay on the step: a
 * step with parts ends with one step commit.
 */
async function writingPhase(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep, at: WorkflowPosition): Promise<void> {
  // 2.1.121 (M66 `vhzwphy5`): the snapshot of the tree before the step's first sub-thread;
  // a later round, or a fix step after a whole assessment's `round`, keeps the one it finds.
  await ensureTreeSnapshot(ctx, file, at);
  const role = writingRoleOf(ctx, step);
  const writtenKey = ctx.memory.key(ctx.repoRoot, ctx.id, step.id);
  // The answer to a check's `127`: the writing role of this round already ended, only the checks run again.
  const alreadyWritten = ctx.memory.writtenRound.get(writtenKey) === step.round;
  ctx.memory.writtenRound.delete(writtenKey);
  const pendingParts = !alreadyWritten && step.round <= 1 && step.parts ? step.parts.filter((p) => p.status !== 'done') : [];
  const firstPassOfParts = pendingParts.length > 0;
  const targets: Array<string | undefined> = alreadyWritten ? [] : firstPassOfParts ? pendingParts.map((p) => p.id) : [undefined];
  for (const partId of targets) {
    const result = await runRole(ctx, file, role, step, partId ? { step: step.id, part: partId } : at, partId);
    const fresh = read(ctx);
    const s = findStep(fresh, step.id);
    if (!s) throw new Error(`workflow run ${ctx.id}: step ${step.id} disappeared from the run file`);
    // The parts of the first pass add up to the step's result; a whole-step turn replaces it.
    s.result = partId ? mergePartResult(s.result, result.result) : result.result;
    if (partId) {
      const p = s.parts?.find((x) => x.id === partId);
      if (p) p.status = 'done';
    }
    stepLog(ctx, step.id).push(writingTurnLine(role, s.round, partId, result));
    write(ctx, fresh);
    Object.assign(step, s);
  }
  // 2.1.115 (M66 `rj12047l`): the checks run only here — after the last part of the first
  // pass, or after a whole-step round — never after a part that is not the last. The step
  // stays `writing` while they run.
  const fresh = read(ctx);
  const s = findStep(fresh, step.id)!;
  ctx.memory.writtenRound.set(writtenKey, s.round);
  let outcome: ChecksOutcome;
  try {
    outcome = await runChecks(ctx, fresh, s, at);
  } catch (err) {
    // Only a check's `127` (`waiting: unclear-state`) keeps the written round for the answer.
    if (!(err instanceof StepWaiting && err.reason === 'unclear-state')) ctx.memory.writtenRound.delete(writtenKey);
    throw err;
  }
  ctx.memory.writtenRound.delete(writtenKey);
  if (!outcome.ok) {
    // A red check: its finding and one more round of the writing role (the whole step); the status stays `writing`.
    s.findings.push(outcome.finding);
    ctx.assessIndex.delete(s.id);
    const limit = maxRounds(ctx, fresh);
    if (s.round + 1 > limit) {
      write(ctx, fresh);
      throw new StepWaiting(
        'max-rounds',
        at,
        `Step ${s.id} reached the limit of ${limit} rounds and its check ${outcome.check} is still red. How should the step go on?`,
      );
    }
    s.round += 1;
    write(ctx, fresh);
    Object.assign(step, s);
    return;
  }
  // All checks `0`, or no checks at all: the step assessments (without them, the commit).
  s.status = 'assessing';
  ctx.assessIndex.set(s.id, 0);
  write(ctx, fresh);
}

/**
 * The step's result after one more part of the first pass: the part's keys
 * over the earlier parts' ones, save arrays, which add up (e.g. the
 * deviations of every part). Pure.
 */
export function mergePartResult(previous: Record<string, unknown> | null, next: Record<string, unknown>): Record<string, unknown> {
  if (!previous) return { ...next };
  const out: Record<string, unknown> = { ...previous };
  for (const [k, v] of Object.entries(next)) {
    const before = out[k];
    out[k] = Array.isArray(before) && Array.isArray(v) ? [...before, ...v] : v;
  }
  return out;
}

/** The line of one writing turn in the step commit's body. */
function writingTurnLine(role: WorkflowRole, round: number, partId: string | undefined, result: Pick<WorkflowRoleResult, 'status' | 'confirmNoChanges'>): string {
  const where = `round ${round}${partId !== undefined ? `, part ${partId}` : ''}`;
  return `${role.name}, ${where}: ${result.status ?? 'finished'}${result.confirmNoChanges ? ' (no changes confirmed)' : ''}`;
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

/** How often a running check looks whether the run's workflow thread still exists. */
const CHECK_THREAD_POLL_MS = 1_000;

/** The checks of a step: all `0` (or none), or the first red one with its finding. */
type ChecksOutcome = { ok: true } | { ok: false; check: string; finding: WorkflowFinding };

/**
 * 2.1.115 (M66 `rj12047l`, `wkck84tf`): the checks of the `Checki` key after
 * the writing role — one after another, each executed by the project command
 * executor (2.1.117, M68 `0gigzc06`: the project directory, the time limit,
 * the kill of the process tree and the cut output are the executor's). Every
 * result goes to the step commit's body. 2.1.117 (M66 `cokrnwf0`) — the
 * guarantees, one by one:
 *  - no commands of the `Checki` kind in the run's command set — no check runs
 *    and the step goes straight to its assessments (without them, its commit);
 *  - all checks `0` — the same;
 *  - the first check that ends with `127`, i.e. its program is missing —
 *    `waiting: unclear-state`, the step's status unchanged, no finding;
 *  - the first check with any other code, or past its time limit — the checks
 *    after it do not run, and the step gets a finding `from: check` carrying
 *    the command's `id`, its exit code (or „limit czasu”) and its cut output,
 *    and a round of the writing role;
 *  - the result of every check that ran goes to the step commit's body.
 * There is no check at the base: a check red already at the base's HEAD shows
 * up here, in the step's first check, after the writing role.
 *
 * A stop of the run, or its workflow thread gone, during a check only aborts
 * the running check — what the abort means for the command is the executor's
 * (M66 `vig1wpm2`); the checkpoint after the check drops its result and the
 * loop leaves, so the run reads `interrupted`.
 */
async function runChecks(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep, at: WorkflowPosition): Promise<ChecksOutcome> {
  const checks = checksOf(ctx, file);
  // No commands of the kind in the run's command set: straight to the step assessments.
  if (checks.length === 0) return { ok: true };
  const lines = stepLog(ctx, step.id);
  for (const check of checks) {
    checkpoint(ctx);
    const result = await runOneCheck(ctx, check);
    // 2.1.115 (M66 `wkck84tf`): the checkpoint after every check — the result of an aborted check is dropped.
    checkpoint(ctx);
    if (!result.timedOut && result.exitCode === 0) {
      lines.push(`Check ${check.name} (round ${step.round}): passed`);
      continue;
    }
    if (!result.timedOut && result.exitCode === CHECK_COMMAND_NOT_FOUND) {
      lines.push(`Check ${check.name} (round ${step.round}): exit code 127, program not found`);
      throw new StepWaiting(
        'unclear-state',
        at,
        `The check ${check.name} of step ${step.id} ended with exit code 127: its program is missing (\`${check.run}\`). Install the program or fix the command, then answer to run the checks again?`,
      );
    }
    lines.push(`Check ${check.name} (round ${step.round}): failed, ${result.timedOut ? `time limit (limit czasu) of ${check.timeoutSeconds} s` : `exit code ${result.exitCode ?? 'none'}`}`);
    return { ok: false, check: check.name, finding: { from: 'check', text: workflowCheckFindingText(step.round, check, result) } };
  }
  return { ok: true };
}

/**
 * One check, killable: a stop of the run aborts it through the handle's
 * `abortCheck`, and the workflow thread gone aborts it at the next look. A
 * runner that throws gives a red result, never the run's error.
 */
async function runOneCheck(ctx: RunCtx, check: ImplementationCheck): Promise<CheckRunResult> {
  const run = ctx.deps.runCheck ?? defaultRunCheck;
  const controller = new AbortController();
  const abort = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  ctx.handle.abortCheck = abort;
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
    // 2.1.117 (M68 `0gigzc06`): the command runs in the project directory, which may be a subdirectory of the repository.
    return await run(check, { cwd: ctx.wctx.projectDir, signal: controller.signal });
  } catch (err) {
    return { name: check.name, exitCode: null, timedOut: false, output: err instanceof Error ? err.message : String(err), truncated: false, durationMs: 0 };
  } finally {
    if (watch) clearInterval(watch);
    if (ctx.handle.abortCheck === abort) ctx.handle.abortCheck = null;
  }
}

/**
 * The text of a red check's finding (M66 `rj12047l`): the command's `id` (the
 * check's name), its exit code — or „limit czasu” past the time limit — and
 * its output as the executor cut it. Pure.
 */
export function workflowCheckFindingText(round: number, check: ImplementationCheck, result: Pick<CheckRunResult, 'exitCode' | 'timedOut' | 'output'>): string {
  const head = result.timedOut
    ? `Check '${check.name}' (\`${check.run}\`), round ${round}: time limit (limit czasu) — killed after ${check.timeoutSeconds} s, no exit code.`
    : `Check '${check.name}' (\`${check.run}\`), round ${round}: exit code ${result.exitCode ?? 'none'}.`;
  const output = result.output.trim() === '' ? '(no output)' : result.output;
  return `${head}\n\n${output}`;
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

/** A gate level of the settings, in the engine's names (`krok` → `step`, `grupa` → `group`). */
function gateLevel(level: string): string {
  const l = level.trim().toLowerCase();
  return l === 'krok' ? 'step' : l === 'grupa' ? 'group' : l;
}

/**
 * The gate after a step's commit (M66 `cokrnwf0`): `waiting: gate` when the
 * step's level is in the run's `Bramki` — at the level `krok` after every step
 * but the last, at the level `grupa` after the last step of every group but
 * the last. The caller writes it into the run file before the step commit, so
 * `waiting: gate` enters the commit of the step the gate stands after.
 */
function gateAfter(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep): WorkflowRunFile['waiting'] {
  const key = ctx.decl.stepRun.gatesKey;
  if (!key) return null;
  const raw = file.settings[key];
  // 2.1.115: a workflow whose key holds its own words maps them to the levels itself (M65: `wave`, `unit`).
  const own = ctx.decl.stepRun.gateLevels;
  const levels: string[] = own
    ? [...own(raw)]
    : (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : typeof raw === 'string' ? raw.split(',') : []).map(gateLevel);
  const steps = workflowStepsInOrder(file.steps);
  const isLast = steps[steps.length - 1]?.id === step.id;
  let hit = levels.includes('step') && !isLast;
  let what = `step ${step.id}`;
  let gatedGroup: WorkflowGroup | null = null;
  if (!hit && levels.includes('group')) {
    const group = file.steps.find((n) => isWorkflowGroup(n) && n.steps.some((x) => x.id === step.id));
    if (group && isWorkflowGroup(group) && group.steps[group.steps.length - 1]?.id === step.id && !isLast) {
      hit = true;
      what = `group ${group.id}`;
      gatedGroup = group;
    }
  }
  if (!hit) return null;
  // 2.1.122 (M66 `qkwk4tui`): the workflow's own question (its `wait` node's), and always the two
  // answers the gate takes, so a person knows how to end the run here.
  const ownQuestion = ctx.decl.stepRun.gateQuestion?.(file, step, gatedGroup)?.trim();
  return {
    at: { step: step.id },
    since: new Date().toISOString(),
    reason: 'gate',
    question: `${ownQuestion || `The ${what} is committed. Go on with the next step?`} ${GATE_ANSWER_HINT}`,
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
 * 2.1.121 (M66 `vhzwphy5`): writes the snapshot of the tree into the run
 * file's working layer, unless it already holds one. A tree that cannot be
 * read is `waiting: unclear-state`.
 */
async function ensureTreeSnapshot(ctx: RunCtx, file: WorkflowRunFile, at: WorkflowPosition): Promise<void> {
  if (file.treeSnapshot) return;
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  const taken = await takeTreeSnapshot(scope, ctx.repoRoot, ctx.git);
  if (!taken.ok) {
    throw new StepWaiting('unclear-state', at, `The tree could not be read for the snapshot before the turn: ${taken.message}. Take the current tree and HEAD as expected?`);
  }
  file.treeSnapshot = taken.snapshot;
  write(ctx, file);
}

/**
 * 2.1.121 (M66 `g7e2ozoz`): the files changed in the turn — the tree's
 * difference against the run file's `treeSnapshot`, in any project of the
 * repository, ignored files, the run file and the records directory aside.
 * Without a snapshot (a run file of an older version) every path changed
 * against HEAD counts.
 */
async function filesChangedInTurn(
  ctx: RunCtx,
  at: WorkflowPosition,
): Promise<string[]> {
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  const changed = await filesChangedSince(read(ctx).treeSnapshot ?? {}, scope, ctx.repoRoot, ctx.git);
  if (!changed.ok) {
    throw new StepWaiting('unclear-state', at, `The tree could not be read before the commit at ${at.step}: ${changed.message}. Take the current tree and HEAD as expected and commit again?`);
  }
  return changed.paths;
}

/**
 * 2.1.115 (M66 `g7e2ozoz`): the loop never makes a commit that changes only
 * the run file, save the plan commit and the close commit. A step with no
 * file changed in its turn (2.1.121: against the tree snapshot) is not
 * committed: it goes back to its writing role for one more round and the run
 * waits with `unclear-state` — the answer becomes the writing role's
 * instruction. Ignored files are no change (`changedPaths` never names them),
 * nor is a file changed before the run started that the turn left as it was.
 *
 * The round limit holds here too: when one more round would pass `Rundy
 * poprawek`, the step goes back to `writing` without a new round and the run
 * waits with `max-rounds`. That is the way out for a step that really changes
 * nothing (a writing role's `finished` with `confirmNoChanges`): the loop never
 * commits the run file alone, so such a step cannot end by itself — a person's
 * answer (to `unclear-state` or `max-rounds`) tells the writing role what to
 * change, or the person stops the run.
 *
 * 2.1.122 (M65 `zz8f1kjj`): a workflow whose step commit node leads on from its
 * port `empty` (`stepRun.emptyStepPassesOn`) gets `null` instead — the step
 * passes on without a commit and without `waiting`.
 */
async function expectStepChanges(ctx: RunCtx, stepId: string, at: WorkflowPosition): Promise<string[] | null> {
  const changed = await filesChangedInTurn(ctx, at);
  if (changed.length > 0) return changed;
  if (ctx.decl.stepRun.emptyStepPassesOn === true) return null;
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
        `Step ${stepId} reached the limit of ${limit} rounds and still changed no file in its turn; the loop makes no commit of the run file alone. How should the step go on?`,
      );
    }
    // A round above the first takes the step as a whole, its parts included.
    s.round = Math.max(1, s.round) + 1;
    write(ctx, fresh);
  }
  throw new StepWaiting(
    'unclear-state',
    at,
    `Step ${stepId} changed no file in its turn, and the loop makes no commit of the run file alone. The step goes back to its writing role with your answer as its instruction — what should it change?`,
  );
}

/** The commit of a step: the files changed in the step's turn (2.1.121) and the run file. */
async function stepCommit(ctx: RunCtx, file: WorkflowRunFile, step: WorkflowStep): Promise<WorkflowRunEnd | null> {
  const changed = await expectStepChanges(ctx, step.id, { step: step.id });
  if (changed === null) return emptyStepPasses(ctx, step);
  await turnCommit(ctx, { step: step.id }, changed, {
    subject: stepSubject(ctx, file, step),
    body: stepBody(ctx, step),
    trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: step.id },
  });
  ctx.memory.stepLog.delete(ctx.memory.key(ctx.repoRoot, ctx.id, step.id));
  const after = read(ctx);
  return after.waiting ? { state: 'waiting', reason: after.waiting.reason } : null;
}

/**
 * 2.1.122 (M65 `zz8f1kjj`, the port `empty` of the step's commit node): a step
 * whose turn changed no file is `committed` with `committedEmpty` and no commit
 * of its own; the run goes on to the next step without `waiting`. The tree
 * snapshot of the turn goes, as at a commit. A gate written after the step
 * still stands: it is committed as every `waiting` that enters no step commit.
 */
async function emptyStepPasses(ctx: RunCtx, step: WorkflowStep): Promise<WorkflowRunEnd | null> {
  const fresh = read(ctx);
  const s = findStep(fresh, step.id);
  if (s) {
    s.status = 'committed';
    s.committedEmpty = true;
  }
  fresh.treeSnapshot = null;
  write(ctx, fresh);
  ctx.memory.stepLog.delete(ctx.memory.key(ctx.repoRoot, ctx.id, step.id));
  log(ctx, `step ${step.id} changed no file in its turn; it passes on without a commit`);
  if (!fresh.waiting) return null;
  await commitWaiting(ctx, fresh).catch((err: unknown) => log(ctx, 'the commit of waiting failed', err));
  return { state: 'waiting', reason: fresh.waiting.reason };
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
  if (verdicts.length > 0) parts.push(['Turns:', ...verdicts.map((l) => `- ${l}`)].join('\n'));
  if (step.findings.length > 0) {
    parts.push(['Findings:', ...step.findings.map((f) => `- (${f.from}) ${f.text.split('\n')[0]}`)].join('\n'));
  }
  if (checks.length > 0) parts.push(['Checks:', ...checks.map((l) => `- ${l}`)].join('\n'));
  if (parts.length === 0) parts.push(`Step ${step.id}, round ${step.round}.`);
  return parts.join('\n\n');
}

/**
 * 2.1.121 (M66 `g7e2ozoz`, `vhzwphy5`): the commit that closes a turn — the
 * files changed in it and the run file. The run file enters it without its
 * `treeSnapshot` (working layer only); a failed commit puts the snapshot back,
 * so the repeated commit counts the same files.
 */
async function turnCommit(
  ctx: RunCtx,
  at: WorkflowPosition,
  changed: readonly string[],
  opts: { subject: string; body: string; trailers: Record<string, string> },
): Promise<string | null> {
  const scope = commitScopePaths(ctx.decl, ctx.wctx, ctx.id);
  const current = read(ctx);
  const snapshot = current.treeSnapshot ?? null;
  if (snapshot) {
    current.treeSnapshot = null;
    write(ctx, current);
  }
  try {
    return await loopCommit(ctx, at, {
      paths: [...new Set([...changed, scope.runFile])],
      exclude: scope.excluded,
      ...opts,
    });
  } catch (err) {
    if (snapshot) {
      const back = read(ctx);
      back.treeSnapshot = snapshot;
      write(ctx, back);
    }
    throw err;
  }
}

/** A commit of the loop; a failed one is `waiting: unclear-state`. */
async function loopCommit(
  ctx: RunCtx,
  at: WorkflowPosition,
  opts: { paths: string[]; exclude?: string[]; subject: string; body: string; trailers: Record<string, string> },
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
  // 2.1.122: a whole assessment with its own commit passed already when that commit is in history.
  if (!ctx.wholePassed && ctx.decl.stepRun.wholeAssessmentCommit && file.wholeResult && commits.some((c) => c.step === STEP_WHOLE)) {
    ctx.wholePassed = true;
  }
  if (whole && assessmentActive(file, whole) && !ctx.wholePassed) {
    if (ctx.acceptState) ctx.acceptState = false;
    else await precondition(ctx, file, at);
    // 2.1.121 (M66 `vhzwphy5`, `g7e2ozoz`): the snapshot before the whole assessment's sub-thread;
    // its turn's files enter the close commit, or the commit of the step `fix-<n>`.
    await ensureTreeSnapshot(ctx, file, at);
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
    // 2.1.121 (M65 `1wchm3xq`): the result that led on stays in the file, for the report.
    fresh.wholeResult = { ...result.result };
    write(ctx, fresh);
    ctx.wholePassed = true;
    // 2.1.122 (M65 `zz8f1kjj`, node `auditCommit`): the whole assessment's own commit — the run
    // file with its result and the files changed in its turn.
    const wholeCommit = ctx.decl.stepRun.wholeAssessmentCommit;
    if (wholeCommit) {
      const changed = await filesChangedInTurn(ctx, at);
      await turnCommit(ctx, at, changed, {
        subject: wholeCommit.subject(fresh),
        body: `The whole assessment ${role.name} of workflow ${ctx.decl.workflow.name}: ${verdict}.`,
        trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: STEP_WHOLE },
      });
    }
    return null;
  }

  if (!ctx.decl.closing.done(file)) {
    throw new StepWaiting('unclear-state', { step: STEP_CLOSE }, 'Every step is committed, but the workflow\'s done condition does not hold. How should the run go on?');
  }
  if (ctx.acceptState) ctx.acceptState = false;
  else await expectHead(ctx, lastSha(commits, file), { step: STEP_CLOSE });
  // 2.1.121 (M66 `g7e2ozoz`): the closing actions' changes enter the close commit —
  // a run without a whole assessment takes its snapshot here, before them.
  await ensureTreeSnapshot(ctx, read(ctx), { step: STEP_CLOSE });
  await runFinalRole(ctx, file);
  if (!ctx.closeActionsRan) {
    await runCloseActions(ctx, file, () => true);
    ctx.closeActionsRan = true;
  }
  const fresh = read(ctx);
  fresh.done = true;
  // 2.1.122 (M66 `st109le9`): the `reason` of the `end` node the run reaches.
  const endReason = ctx.decl.closing.endReason?.(fresh) ?? null;
  if (endReason) fresh.endReason = endReason;
  write(ctx, fresh);
  await closeCommit(ctx, fresh);
  return { state: 'done' };
}

/**
 * 2.1.122 (M66 `st109le9`, M65 `zz8f1kjj`): the context agent that closes the work
 * ({@link WorkflowDeclaration.closing}`.finalRole`) — run when its condition holds and its
 * operation is not done yet, in a sub-thread at the position `close`; its turn's files enter the
 * close commit. An operation still not done after its turn is `waiting: no-changes`, whose answer
 * runs the role again in a fresh sub-thread with the answer as its instruction.
 */
async function runFinalRole(ctx: RunCtx, file: WorkflowRunFile): Promise<void> {
  const final = ctx.decl.closing.finalRole;
  if (!final || !final.when(file)) return;
  if (await final.done(ctx.wctx, file)) return;
  const at: WorkflowPosition = { step: STEP_CLOSE };
  await runRole(ctx, read(ctx), roleNamed(ctx, final.role), null, at);
  if (!(await final.done(ctx.wctx, read(ctx)))) throw new StepWaiting('no-changes', at, final.question(file));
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

/**
 * The close commit: the run file with `done: true` and (2.1.121, M66
 * `g7e2ozoz`) the files changed in the turn that closes the run — the whole
 * assessment's turn with the verdict `dalej` and the closing actions — against
 * the run file's snapshot (taken before the whole assessment, or before the
 * closing actions when there is none).
 */
async function closeCommit(ctx: RunCtx, file: WorkflowRunFile): Promise<void> {
  try {
    const changed = await filesChangedInTurn(ctx, { step: STEP_CLOSE });
    const committed = workflowStepsInOrder(file.steps).filter((s) => s.status === 'committed').length;
    await turnCommit(ctx, { step: STEP_CLOSE }, changed, {
      // 2.1.122 (M65 `zz8f1kjj`): the subject of the declaration's last `commit` node, when it names one.
      subject: ctx.decl.closing.subject?.(file) ?? `Close of workflow run ${ctx.id}`,
      body: `Workflow ${ctx.decl.workflow.name} is done: ${committed} step(s) committed${file.endReason ? `; end reason: ${file.endReason}` : ''}.`,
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
