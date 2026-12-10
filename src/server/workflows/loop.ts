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
 * to the run file at once); the loop runs the nodes the walk stops at:
 *
 *  - **`context-agent`** — a workflow sub-thread of the run's workflow thread,
 *    pinned `{ runPath, node, path }`, with the node's rendered prompt; the
 *    result comes only through `submit_result`. A turn without a valid result
 *    gets at most {@link MAX_NUDGES} nudges, then a fresh sub-thread; after
 *    {@link MAX_ATTEMPTS} attempts (or `stopped-early`s) `waiting:
 *    no-valid-result`. A question of the agent aborts its turn and writes
 *    `waiting: role-question`.
 *  - **`checks`** — the commands of the node's `kind` from the run's command
 *    set (`settings.commands`), one after another (M66 `rj12047l`).
 *  - **`commit`** — the files changed since the run's last commit and the run
 *    file; no file a context agent changed — the port `empty` (M66 `g7e2ozoz`).
 *  - **`wait`** — `waiting` with the node's `reason` and its rendered
 *    `question`; the answer is the node's data `{ answer }` and, with `gate`,
 *    picks the port `approve` or `reject` ({@link gateAnswerPort}).
 *  - **`end`** — the closing (M66 `st109le9`): `done: true`, `endReason` from
 *    the node's `reason`, the close commit of the run file alone. The end of
 *    the top-level graph through a port without an edge closes the same way,
 *    without a reason.
 *
 * Every `waiting` — of a `wait` node, of a port without an edge
 * (`checks-failed`, `max-rounds`, `no-changes`) or an engine reason — is
 * committed at once, the run file alone in its durable layer
 * ({@link commitWaiting}). Every answer enters `decisions[]`, and its effect
 * follows its reason ({@link answerWaiting}); an answer on a tree without the
 * working layer (another machine, the next Remote Run) repeats from its start
 * the iteration of the container the waiting instance lies in.
 *
 * The checkpoint (M66 `4933sord`): before every node, after every turn and
 * after every check the loop checks the stop marker and whether its workflow
 * thread exists; with the marker, or without the thread, it leaves with no
 * nudge, no new sub-thread and no `waiting` written, and the run reads
 * `interrupted`.
 *
 * The node precondition (M66 `surkms5e`): HEAD is the run's last commit or its
 * descendant whose commits leave the run's files untouched; otherwise
 * `waiting: unclear-state` (a resume with HEAD moved is the admission's
 * refusal `WORKFLOW_HEAD_MOVED`, `./start.ts`).
 *
 * The run file carries no thread id and no commit SHA (M66 `h1ln6guh`). After
 * a server restart every `context-agent` instance starts in a fresh sub-thread.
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
  TRAILER_DONE,
  TRAILER_STEP,
  TRAILER_WORKFLOW_RUN,
  WORKFLOW_ENGINE_WAITING_REASONS,
  type WorkflowFinding,
  type WorkflowInstancePath,
  type WorkflowRunFile,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import { runCommandSet } from '../implementations/run-commands.js';
import { CHECK_COMMAND_NOT_FOUND, runCheck as defaultRunCheck, type CheckRunResult, type RunCheckOptions } from './check-runner.js';
import { projectlessGit, type GitServiceProjectless } from '../services/git.js';
import type { CreateWorkflowThreadInput, OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import type { WorkflowDeclaration, WorkflowStartContext } from './declaration.js';
import { renderTemplate, type WorkflowDescription, type WorkflowDescriptionNode } from './description.js';
import {
  answerMaxRounds,
  enterAt,
  lastContextAgentBefore,
  leaveNode,
  nodeAt,
  repeatChecks,
  startWalk,
  type GraphWalk,
  type WalkDescription,
  type WalkStep,
} from './graph-walk.js';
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
import { changedPaths, fileAtHead, runCommits, type WorkflowTreeReader } from './run-git.js';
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
/** Attempts of one `context-agent` instance (fresh sub-threads without a valid result, or `stopped-early`) before `waiting: no-valid-result`. */
export const MAX_ATTEMPTS = 3;
/** `answeredBy` of a person's answer in `decisions[]`. */
export const ANSWERED_BY_USER = 'user';

/**
 * 2.1.122 (M66 `2cfcivj6`, `qkwk4tui`): the first words of an answer to a gate that choose its
 * port `reject` (`Reject.`, `Nie, zatrzymaj przebieg`, `no, stop here please`).
 */
export const GATE_REJECT_ANSWERS: readonly string[] = ['reject', 'rejected', 'stop', 'no', 'nope', 'nie', 'odrzuć', 'odrzucam', 'odrzucone', 'zatrzymaj', 'stój', 'koniec', 'zakończ', 'end', 'abort', 'cancel'];

/** The first words of an answer to a gate that choose its port `approve` (`approve`, `go on`, `Tak, dalej`). */
export const GATE_APPROVE_ANSWERS: readonly string[] = ['approve', 'approved', 'yes', 'y', 'ok', 'okay', 'go', 'continue', 'proceed', 'tak', 'dalej', 'kontynuuj', 'wdrażaj', 'zatwierdzam', 'zgoda', 'akceptuję'];

/** What a gate's question says about its two answers. */
export const GATE_ANSWER_HINT = 'Answer `approve` to go on, or `reject` to take the other way.';

/**
 * The port an answer to a `wait` node with `gate: true` picks, from its first word (any case,
 * punctuation aside): `reject`, `approve`, or `null` when the answer is neither — the gate then
 * asks again instead of guessing, so a refusal in other words never goes on silently.
 */
export function gateAnswerPort(answer: string): 'approve' | 'reject' | null {
  const first = answer.trim().toLowerCase().split(/[\s,.;:!?()"'`—–-]+/u).find((w) => w !== '') ?? '';
  if (GATE_REJECT_ANSWERS.includes(first)) return 'reject';
  if (GATE_APPROVE_ANSWERS.includes(first)) return 'approve';
  return null;
}

/** Whether an answer to a gate picks its port `reject`. */
export function isGateRejection(answer: string): boolean {
  return gateAnswerPort(answer) === 'reject';
}

const GATE_UNCLEAR_PREFIX = /^The answer [\s\S]*? neither approves nor rejects the gate\. /;

/** The question of a gate asked again after an answer that is neither `approve` nor `reject`. */
export function gateQuestionAgain(question: string, answer: string): string {
  return `The answer ${JSON.stringify(answer.trim())} neither approves nor rejects the gate. ${question.replace(GATE_UNCLEAR_PREFIX, '')}`;
}

/**
 * M66 `2cfcivj6`: the block the engine adds to the prompt of the first
 * `context-agent` that runs after an answer to an engine reason — the question
 * and the answer. There is no placeholder of the answer in the prompts.
 */
export function engineAnswerBlock(question: string, answer: string): string {
  return `The run waited with this question:\n${question}\n\nThe person's answer:\n${answer}`;
}

/**
 * M66 `2cfcivj6`: the reason of the `waiting` an agent's question writes — always
 * `role-question`: a workflow has no reasons of its own outside its `wait` nodes.
 */
export function roleQuestionReason(_workflow: unknown, _question: string): 'role-question' {
  return 'role-question';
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
}

export interface WorkflowLoopDeps extends WorkflowStartDeps {
  /** M05 "open thread and run turn" — the server function of a turn ordered by a server process. */
  runTurn: (input: OpenThreadAndRunTurnInput) => Promise<OpenThreadAndRunTurnResult>;
  /** Where the run's workflow thread is found or founded. */
  workflowThreads: WorkflowThreadPort;
  /** `stop_workflow`: aborts the turn in progress of every sub-thread of the workflow thread. */
  abortSubThreadTurns?: (workflowThreadId: string) => void;
  git?: Pick<GitServiceProjectless, 'commitPaths'> & WorkflowTreeReader;
  results?: PendingWorkflowResults;
  /** Runs one check command in the project directory. Default: the M68 command executor. */
  runCheck?: (check: ImplementationCheck, opts: RunCheckOptions) => Promise<CheckRunResult>;
  /**
   * The description the run executes. Default: read by the run file's
   * `releaseSha` through the project's `workflowSource`, or the draft's copy
   * (M66 `1pt9rpzs`).
   */
  describe?: (file: WorkflowRunFile) => Promise<WorkflowDescription> | WorkflowDescription;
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
 * restart forgets it. The snapshot before a `context-agent` instance is not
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
  let handedOver = false;
  try {
    const description = deps.describe ? await deps.describe(admitted.file) : admitted.description;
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
    memory.failures.delete(memory.key(repoRoot, id));
    const ended = runLoop(ctx).then(async (loopEnd) => {
      const end = await settledWrites(ctx, loopEnd);
      if (end.state === 'interrupted' && !end.stopped) memory.failures.set(memory.key(repoRoot, id), end.error);
      return { end, report: await exitReport(ctx, end) };
    });
    const run = ended.then((x) => x.end).finally(() => releaseLoopLock(repoRoot, id));
    handedOver = true;
    return { id, path: workflowRunRelPath(id), rootId: admitted.runsRoot.rootId, threadId, run, report: ended.then((x) => x.report) };
  } finally {
    if (!handedOver) releaseLoopLock(repoRoot, id);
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
  state: 'done' | 'waiting' | 'interrupted',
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

type WaitNode = Extract<WorkflowDescriptionNode, { type: 'wait' }>;

/**
 * M66 `2cfcivj6`, `qkwk4tui`: the `waiting` a `wait` node writes — its
 * `reason` and its `question` rendered at the instance; a gate's question
 * also names its two answers.
 */
export function waitNodeWaiting(walk: Pick<GraphWalk, 'description' | 'file'>, at: WorkflowInstancePath, node: WaitNode): { reason: string; question: string } {
  const question = renderTemplate(node.question, { description: walk.description, file: walk.file, at }).trim();
  return { reason: node.reason, question: node.gate ? `${question} ${GATE_ANSWER_HINT}`.trim() : question };
}

/**
 * M66 `2cfcivj6`: the answer to a `wait` node — its data `{ answer }`, and the
 * port `answer`, or with `gate: true` `approve` / `reject`. An answer to a gate
 * that is neither asks the same gate again.
 */
export function takeWaitAnswer(walk: GraphWalk, at: WorkflowInstancePath, node: WaitNode, answer: string, question: string): LoopStep {
  if (node.gate) {
    const port = gateAnswerPort(answer);
    if (port === null) return { kind: 'ask', at, reason: node.reason, question: gateQuestionAgain(question, answer) };
    return leaveNode(walk, at, port, { result: { answer } });
  }
  return leaveNode(walk, at, 'answer', { result: { answer } });
}

/** What an answer does to the loop besides its first move. */
export interface AnsweredWaiting {
  /** The block for the prompt of the first `context-agent` after the answer; `null` after a `wait` node's answer. */
  promptBlock: string | null;
  /** `unclear-state`: the current tree and HEAD are taken as expected once. */
  acceptState: boolean;
  /** A `wait` node's answer kept until the walk comes back to its instance (a repeated iteration). */
  waitAnswer: { at: WorkflowInstancePath; answer: string; question: string } | null;
  /** The first move of the walk after the answer. */
  move: () => LoopStep;
}

function isEngineReason(reason: string): boolean {
  return (WORKFLOW_ENGINE_WAITING_REASONS as readonly string[]).includes(reason);
}

function waitNodeAt(walk: Pick<GraphWalk, 'description'>, at: WorkflowInstancePath): WaitNode | null {
  try {
    const node = nodeAt(walk.description, at);
    return node.type === 'wait' ? node : null;
  } catch {
    return null;
  }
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
      if (nodeAt(walk.description, at).type !== 'end') return { kind: 'end' };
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
 *  - a `wait` node — the answer is its data and picks its port ({@link takeWaitAnswer});
 *  - `max-rounds` — the loop's count of repeats is reset and it starts its next pass;
 *  - `checks-failed` — the `checks` instance runs again;
 *  - `no-changes` — the last `context-agent` before the commit in the current
 *    iteration runs again in a fresh sub-thread, then the commit again;
 *  - `unclear-state` — the current tree and HEAD are taken as expected and the instance repeats;
 *  - `no-valid-result`, `role-question` — the instance starts anew (a fresh sub-thread).
 * An answer to an engine reason goes to the prompt of the first
 * `context-agent` that runs ({@link engineAnswerBlock}).
 *
 * With `freshTree` — no working layer in the tree — every reason repeats from
 * its start the iteration of the container the instance lies in, in the state
 * of the run's last commit ({@link restartCursorIteration}); a `wait` node's
 * answer is kept for its instance when the walk reaches it again.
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
  const atNode = waitNodeAt(walk, w.at);
  // The `waiting` of a `wait` node carries its own reason; an engine reason at its path is the engine's.
  const waitNode = atNode && (atNode.reason === w.reason || !isEngineReason(w.reason)) ? atNode : null;
  const promptBlock = waitNode === null ? engineAnswerBlock(w.question, answer) : null;
  const acceptState = waitNode === null && w.reason === 'unclear-state';

  if (opts.freshTree) {
    const restarted = restartCursorIteration({ ...walk.file, cursor: walk.file.cursor ?? w.at });
    walk.file = restarted;
    walk.onTransition?.(walk.file);
    return {
      promptBlock,
      acceptState,
      waitAnswer: waitNode ? { at: w.at, answer, question: w.question } : null,
      move: () => fromCursor(walk),
    };
  }

  if (waitNode) {
    const node = waitNode;
    return { promptBlock: null, acceptState: false, waitAnswer: null, move: () => takeWaitAnswer(walk, w.at, node, answer, w.question) };
  }
  const base = { promptBlock, acceptState, waitAnswer: null };
  switch (w.reason) {
    case 'max-rounds':
      return { ...base, move: () => answerMaxRounds(walk, w.at) };
    case 'checks-failed':
      return { ...base, move: () => repeatChecks(walk, w.at) };
    case 'no-changes':
      return {
        ...base,
        move: () => {
          const agent = lastContextAgentBefore(walk, w.at);
          return enterAt(walk, agent ?? w.at);
        },
      };
    default:
      // `unclear-state`, `no-valid-result`, `role-question`, and a reason the engine does not know.
      return { ...base, move: () => reenter(walk, w.at) };
  }
}

/**
 * M66 `st109le9`: the closing of the run in its file — `done: true`, the
 * `endReason` of the `end` node (`null` without one, as at the end of the
 * top-level graph through a port without an edge), the `end` instance `done`,
 * no cursor, no snapshot. Pure over `file`.
 */
export function markRunDone(file: WorkflowRunFile, endAt: WorkflowInstancePath | null, reason: string | null): void {
  if (endAt !== null) file.nodes[endAt] = { ...(file.nodes[endAt] ?? {}), status: 'done' };
  file.done = true;
  file.endReason = reason;
  file.cursor = null;
  file.treeSnapshot = null;
  file.instanceSnapshot = null;
}

/**
 * M66 `rj12047l`: the checks of `kind` — the commands of that kind of the
 * run's command set ({@link runCommandSet}, the set the run froze in its
 * `settings`), in the registry's order. A check's `name` is the command's `id`.
 */
export function checkCommandsOf(settings: Readonly<Record<string, unknown>> | null | undefined, kind: string): ImplementationCheck[] {
  return runCommandSet(settings as Record<string, unknown> | null | undefined)
    .filter((c) => c.kind === kind)
    .map((c) => ({ name: c.id, run: c.run, timeoutSeconds: c.timeoutSeconds }));
}

/**
 * The text of a red check's finding (M66 `rj12047l`): the command's `id`, its
 * exit code — or „limit czasu” past the time limit — and its cut output. Pure.
 */
export function workflowCheckFindingText(check: ImplementationCheck, result: Pick<CheckRunResult, 'exitCode' | 'timedOut' | 'output'>): string {
  const head = result.timedOut
    ? `Check '${check.name}' (\`${check.run}\`): time limit (limit czasu) — killed after ${check.timeoutSeconds} s, no exit code.`
    : `Check '${check.name}' (\`${check.run}\`): exit code ${result.exitCode ?? 'none'}.`;
  const output = result.output.trim() === '' ? '(no output)' : result.output;
  return `${head}\n\n${output}`;
}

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
  /** The answer's block for the prompt of the next `context-agent` (M66 `2cfcivj6`). */
  promptBlock: string | null;
  /** `unclear-state` answered: the current tree and HEAD are taken as expected once. */
  acceptState: boolean;
  /** A `wait` node's answer waiting for the walk to reach its instance again. */
  waitAnswer: { at: WorkflowInstancePath; answer: string; question: string } | null;
  /** Whether a context agent changed a file since the run's last commit; `null` — unknown (a resume). */
  agentChanged: boolean | null;
  /** The result line of every check since the run's last commit, for the body of the next commit. */
  checkLines: string[];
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
    agentChanged: admitted.start === 'new' ? false : null,
    checkLines: [],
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
    const answered = answerWaiting(ctx.walk, admitted.answer, { freshTree, now: now(deps) });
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
 * machine an interrupted `context-agent` instance does not go on on its
 * changes: the tree is compared with the snapshot taken before it; with no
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
  let agent = false;
  try {
    agent = nodeAt(walk.description, cursor).type === 'context-agent' && walk.file.nodes[cursor]?.status === 'running';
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
 * M66 `surkms5e`, `vhzwphy5`: the snapshot a resume compares the tree with
 * for the interrupted `context-agent` instance at `cursor` — the one taken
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
          if (step.node.type === 'end') {
            // An answer to `unclear-state` takes the tree and HEAD as expected: no precondition, no check of changes.
            const accepted = ctx.acceptState;
            await nodePrecondition(ctx, step.at);
            return await closeRun(ctx, step.at, step.node.reason ?? null, accepted);
          }
          step = await runNode(ctx, step);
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
        await commitWaiting(ctx, file);
        return { state: 'waiting', reason: file.waiting?.reason ?? err.reason };
      } catch (writeErr) {
        return interrupted(ctx, writeErr);
      }
    }
    return interrupted(ctx, err);
  }
}

/** The exit at a checkpoint — the lock is released as at an interruption, so the run reads `interrupted`. */
function stopped(ctx: RunCtx, reason: LoopStopReason): WorkflowRunEnd {
  const error = reason === 'stop' ? `Workflow run ${ctx.id} was stopped.` : `Workflow run ${ctx.id} stopped: its workflow thread no longer exists.`;
  log(ctx, error);
  return { state: 'interrupted', error, stopped: reason };
}

function interrupted(ctx: RunCtx, err: unknown): WorkflowRunEnd {
  log(ctx, 'the run stopped on an error', err);
  return { state: 'interrupted', error: err instanceof Error ? err.message : String(err) };
}

/**
 * M66 `g7e2ozoz`, `1pt9rpzs`: the commit `waiting` — every `waiting` is
 * committed right after it is written: the run file alone, in its DURABLE
 * layer with `waiting` and `decisions`, never the working layer and no file
 * the agents changed. The working layer goes back to the tree afterwards, so a
 * resume on this machine still finds it. A failed commit gives `waiting:
 * unclear-state` with the error (M66 `g7e2ozoz`), written and committed once
 * more; a second failure is logged and the run waits as written.
 */
async function commitWaiting(ctx: RunCtx, working: WorkflowRunFile): Promise<void> {
  const w = working.waiting!;
  const failed = await tryCommitWaiting(ctx, working);
  if (failed === null) return;
  log(ctx, `the commit of waiting failed: ${failed}`);
  if (w.reason !== 'unclear-state') {
    working.waiting = {
      at: w.at,
      since: now(ctx.deps).toISOString(),
      reason: 'unclear-state',
      question: `The commit of the waiting at ${w.at} (${w.reason}) failed: ${failed}. Its question was: ${w.question} Take the current tree and HEAD as expected and go on?`,
    };
  } else {
    working.waiting = { ...w, question: `The commit of this waiting failed: ${failed}. ${w.question}` };
  }
  write(ctx, working);
  const again = await tryCommitWaiting(ctx, working);
  if (again !== null) log(ctx, `the commit of waiting failed again: ${again}`);
}

/** One commit of the run file's durable layer for its `waiting`; the error's text, or `null` when it went in. */
async function tryCommitWaiting(ctx: RunCtx, working: WorkflowRunFile): Promise<string | null> {
  const w = working.waiting!;
  // A failed write is no failed commit: it leaves the loop `interrupted` (`runLoop`), never `unclear-state`.
  await flushWrites(ctx);
  write(ctx, durableLayer(working));
  try {
    await flushWrites(ctx);
  } catch (err) {
    write(ctx, working);
    throw err;
  }
  try {
    const result = await ctx.git.commitPaths(ctx.repoRoot, {
      paths: [scopeOf(ctx).runFile],
      subject: `Waiting of workflow run ${ctx.id}`,
      body: `Waiting at ${w.at} (${w.reason}): ${w.question}`,
      trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: STEP_WAITING },
    });
    return result.status === 'error' ? result.message : null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    write(ctx, working);
  }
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

/** One node the walk stopped at, run to its next move. */
async function runNode(ctx: RunCtx, step: Extract<WalkStep, { kind: 'node' }>): Promise<LoopStep> {
  await flushWrites(ctx);
  const { at, nodeId, node } = step;
  if (node.type === 'wait') {
    // A `wait` node's answer kept over a repeated iteration (M66 `2cfcivj6`).
    if (ctx.waitAnswer && ctx.waitAnswer.at === at) {
      const kept = ctx.waitAnswer;
      ctx.waitAnswer = null;
      return takeWaitAnswer(ctx.walk, at, node, kept.answer, kept.question);
    }
    const w = waitNodeWaiting(ctx.walk, at, node);
    return { kind: 'ask', at, reason: w.reason, question: w.question };
  }
  await nodePrecondition(ctx, at);
  await ensureTreeSnapshot(ctx, at);
  switch (node.type) {
    case 'context-agent':
      return runAgentNode(ctx, at, nodeId, node);
    case 'checks':
      return runChecksNode(ctx, at, node.kind);
    case 'commit':
      return runCommitNode(ctx, at, node);
    default:
      throw new Error(`workflow run ${ctx.id}: the loop does not run a ${node.type} node (${at})`);
  }
}

// ── context-agent ─────────────────────────────────────────────────────────────

export type AgentNode = Extract<WorkflowDescriptionNode, { type: 'context-agent' }>;

/** The prompt of one instance: the node's prompt rendered at it, the answer's block, and how to hand the result. */
function agentPrompt(ctx: RunCtx, at: WorkflowInstancePath, nodeId: string, node: AgentNode, block: string | null): string {
  const lines = [renderTemplate(node.prompt, { description: ctx.walk.description, file: ctx.walk.file, at }).trim()];
  if (block) lines.push('', block);
  lines.push(
    '',
    `You are the node \`${nodeId}\` of workflow run \`${ctx.id}\` (workflow project \`${ctx.walk.file.workflowProject}\`), instance \`${at}\`. Hand your result with submit_result, in the shape of the node's result schema; check a draft with validate_result.`,
  );
  return lines.join('\n');
}

/**
 * A `context-agent` instance (M66 `4wjznbrz`): a fresh pinned sub-thread, at
 * most {@link MAX_NUDGES} nudges in it; without a valid result a fresh
 * sub-thread; `stopped-early` the same instance in a fresh sub-thread; after
 * {@link MAX_ATTEMPTS} attempts `waiting: no-valid-result`. A `finished`
 * result is the instance's data and the walk leaves through `next`.
 */
async function runAgentNode(ctx: RunCtx, at: WorkflowInstancePath, nodeId: string, node: AgentNode): Promise<LoopStep> {
  let failed = 0;
  let stoppedEarly = 0;
  // M66 `2cfcivj6`: the answer's block belongs to this instance — every fresh sub-thread of it carries it.
  const block = ctx.promptBlock;
  ctx.promptBlock = null;
  for (;;) {
    const file = ctx.walk.file;
    const state = file.nodes[at] ?? { status: 'running' as const };
    file.nodes[at] = { ...state, status: 'running', attempt: (state.attempt ?? 0) + 1 };
    write(ctx, file);
    const outcome = await oneThread(ctx, at, nodeId, node, agentPrompt(ctx, at, nodeId, node, block));
    if ('waiting' in outcome) throw outcome.waiting;
    const result = outcome.result;
    if (result && result.status === 'finished') {
      file.instanceSnapshot = null;
      return leaveNode(ctx.walk, at, 'next', { result: result.result });
    }
    if (result) {
      // M66 `4wjznbrz`: the accepted result goes to the run file under the instance's path, `stopped-early` too.
      file.nodes[at] = { ...file.nodes[at]!, status: 'running', result: result.result };
      write(ctx, file);
      stoppedEarly++;
      log(ctx, `${at} stopped early (${stoppedEarly}); the same instance in a fresh sub-thread`);
      if (stoppedEarly >= MAX_ATTEMPTS) {
        throw new NodeWaiting('no-valid-result', at, `The agent of ${at} stopped early ${stoppedEarly} times. How should it go on?`);
      }
      continue;
    }
    failed++;
    if (failed >= MAX_ATTEMPTS) {
      throw new NodeWaiting('no-valid-result', at, `The agent of ${at} gave no valid result in ${failed} attempts. How should it go on?`);
    }
    log(ctx, `${at}: attempt ${failed} gave no valid result; a fresh sub-thread`);
  }
}

async function oneThread(
  ctx: RunCtx,
  at: WorkflowInstancePath,
  nodeId: string,
  node: AgentNode,
  prompt: string,
): Promise<{ result: WorkflowNodeResult | null } | { waiting: NodeWaiting }> {
  const pin: WorkflowStepPin = { runPath: ctx.runPath, node: nodeId, path: at };
  const scope = scopeOf(ctx);
  // M66 `surkms5e`, `vhzwphy5`: the snapshot before every `context-agent` instance, in the working layer of the run file;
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
    return await runThread(ctx, at, node, pin, prompt, before);
  } finally {
    ctx.results.unregister(key);
  }
}

async function runThread(
  ctx: RunCtx,
  at: WorkflowInstancePath,
  node: AgentNode,
  pin: WorkflowStepPin,
  prompt: string,
  before: ScopeSnapshot,
): Promise<{ result: WorkflowNodeResult | null } | { waiting: NodeWaiting }> {
  // No new sub-thread after a stop or with the workflow thread gone.
  checkpoint(ctx);
  const opening = agentThreadOpening(ctx.walk, ctx.threadId, ctx.id, at, node, pin, prompt);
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
      // M66 `4wjznbrz`: a question aborts the turn — no nudge, and the run waits with it.
      if (question !== undefined) return { waiting: new NodeWaiting(roleQuestionReason(null, question), at, question) };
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
 * M66 `4wjznbrz`, `8icfbtzp`: the opening of a `context-agent` instance's
 * sub-thread through the server turn function — the run's workflow thread as
 * its parent, the node's `contextType`, its `args` rendered at the instance
 * (camelCase keys of the value's `Wątek` column), `planMode`, `model` and
 * `effort` rendered (absent or empty — the server's default), the pin
 * `{ runPath, node, path }`, background tasks off and the rendered prompt as
 * the first message. `unsupportedArgs` — the keys of `args` the server turn
 * function does not take. Pure.
 */
export function agentThreadOpening(
  walk: Pick<GraphWalk, 'description' | 'file'>,
  workflowThreadId: string,
  runId: string,
  at: WorkflowInstancePath,
  node: AgentNode,
  pin: WorkflowStepPin,
  prompt: string,
): { input: OpenThreadAndRunTurnInput; unsupportedArgs: string[] } {
  const render = (template: string | undefined): string => (template === undefined ? '' : renderTemplate(template, { description: walk.description, file: walk.file, at }).trim());
  const args: Record<string, string> = {};
  for (const [key, value] of Object.entries(node.args ?? {})) args[key] = render(value);
  const unsupportedArgs = Object.keys(args).filter((k) => !THREAD_ARTIFACT_ARGS.has(k));
  const model = render(node.model);
  const effort = render(node.effort);
  return {
    input: {
      thread: {
        contextType: node.contextType as ChatContextType,
        title: `${pin.node} — ${runId} / ${at}`,
        workflowStepPin: pin,
        parentThreadId: workflowThreadId,
        ...(args.planPath ? { planPath: args.planPath } : {}),
        ...(args.briefPath ? { briefPath: args.briefPath } : {}),
        ...(args.patchPath ? { patchPath: args.patchPath } : {}),
        ...(node.planMode ? { planMode: true } : {}),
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
 * M66 `surkms5e`: after a `context-agent` — a new commit, or a changed file
 * after a node in plan mode, is a discrepancy (its text); a change after a
 * node without plan mode belongs to its turn and enters the next commit.
 */
async function postureAfterAgent(ctx: RunCtx, node: AgentNode, before: ScopeSnapshot): Promise<string | null> {
  await flushWrites(ctx);
  const after = await scopeSnapshot(scopeOf(ctx), ctx.repoRoot, ctx.git);
  if (after.head !== before.head) return `A new commit appeared during the agent's turn: HEAD moved from ${before.head ?? 'unborn'} to ${after.head ?? 'unborn'}.`;
  const changes = snapshotChanges(before, after);
  if (changes.length === 0) return null;
  if (node.planMode) return `The tree changed during a node in plan mode: ${changes.join(', ')}.`;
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
 * M66 `rj12047l`: the commands of `kind`, one after another. All `0` (or
 * none) — `pass`; the first other code or a time limit — the checks after it
 * do not run, a finding `from: check` and `fail`; `127` — `waiting:
 * unclear-state`. The checkpoint runs before and after every check.
 */
async function runChecksNode(ctx: RunCtx, at: WorkflowInstancePath, kind: string): Promise<LoopStep> {
  for (const check of checkCommandsOf(ctx.walk.file.settings, kind)) {
    checkpoint(ctx);
    const result = await runOneCheck(ctx, check);
    checkpoint(ctx);
    if (!result.timedOut && result.exitCode === 0) {
      ctx.checkLines.push(`Check ${check.name} (${at}): passed`);
      continue;
    }
    if (!result.timedOut && result.exitCode === CHECK_COMMAND_NOT_FOUND) {
      ctx.checkLines.push(`Check ${check.name} (${at}): exit code 127, program not found`);
      throw new NodeWaiting(
        'unclear-state',
        at,
        `The check ${check.name} ended with exit code 127: its program is missing (\`${check.run}\`). Install the program or fix the command, then answer to run the checks again?`,
      );
    }
    ctx.checkLines.push(`Check ${check.name} (${at}): failed, ${result.timedOut ? `time limit (limit czasu) of ${check.timeoutSeconds} s` : `exit code ${result.exitCode ?? 'none'}`}`);
    const finding: WorkflowFinding = {
      from: 'check',
      id: check.name,
      ...(result.exitCode !== null && !result.timedOut ? { exit: result.exitCode } : {}),
      text: workflowCheckFindingText(check, result),
    };
    return leaveNode(ctx.walk, at, 'fail', { findings: [finding] });
  }
  return leaveNode(ctx.walk, at, 'pass', { findings: [] });
}

/** One check, killable: a stop aborts it, and so does the workflow thread gone. A runner that throws gives a red result. */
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
    return await run(check, { cwd: ctx.wctx.projectDir, signal: controller.signal });
  } catch (err) {
    return { name: check.name, exitCode: null, timedOut: false, output: err instanceof Error ? err.message : String(err), truncated: false, durationMs: 0 };
  } finally {
    if (watch) clearInterval(watch);
    if (ctx.handle.abortCheck === abort) ctx.handle.abortCheck = null;
  }
}

// ── commit ────────────────────────────────────────────────────────────────────

type CommitNode = Extract<WorkflowDescriptionNode, { type: 'commit' }>;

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
 * The commit node (M66 `g7e2ozoz`): the files changed since the run's last
 * commit and the run file, the subject rendered, the body with every check's
 * result since then; trailer `C4s-Step: <instance path>`. No file a context
 * agent changed — no commit, the port `empty`. After the commit the snapshot
 * of the run's last commit is taken again.
 */
async function runCommitNode(ctx: RunCtx, at: WorkflowInstancePath, node: CommitNode): Promise<LoopStep> {
  const changed = await filesToCommit(ctx, at, node.exceptKinds);
  if (changed.length === 0 || ctx.agentChanged === false) return leaveNode(ctx.walk, at, 'empty');
  const walk = ctx.walk;
  const subject = commitSubject(renderTemplate(node.subject, { description: walk.description, file: walk.file, at }), `Commit ${at} of workflow run ${ctx.id}`);
  const body = ctx.checkLines.length > 0 ? ['Checks:', ...ctx.checkLines.map((l) => `- ${l}`)].join('\n') : `Commit ${at} of workflow run ${ctx.id}.`;
  // The move is made before the commit, so the commit carries the run file with the next instance; its checkpoint runs after the commit.
  const beforeNode = walk.beforeNode;
  walk.beforeNode = undefined;
  let next: LoopStep;
  try {
    next = leaveNode(walk, at, 'next');
  } finally {
    walk.beforeNode = beforeNode;
  }
  const snapshot = walk.file.treeSnapshot ?? null;
  walk.file.treeSnapshot = null;
  write(ctx, walk.file);
  const scope = scopeOf(ctx);
  try {
    await loopCommit(ctx, at, { paths: [...new Set([...changed, scope.runFile])], exclude: scope.excluded, subject, body, trailers: { [TRAILER_WORKFLOW_RUN]: ctx.id, [TRAILER_STEP]: at } });
  } catch (err) {
    walk.file.treeSnapshot = snapshot;
    write(ctx, walk.file);
    throw err;
  }
  ctx.agentChanged = false;
  ctx.checkLines = [];
  await flushWrites(ctx);
  const taken = await takeTreeSnapshot(scope, ctx.repoRoot, ctx.git);
  if (taken.ok) {
    walk.file.treeSnapshot = taken.snapshot;
    write(ctx, walk.file);
  }
  // M66 `4933sord`: the checkpoint before the next node, skipped by the move above. The cursor already
  // stands on the next instance, so a stop or a gone workflow thread here resumes into it anew.
  checkpoint(ctx);
  return next;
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
 * M66 `st109le9`: the end node `endAt` with its `reason`, or (both `null`) the
 * end of the top-level graph. An uncommitted change of the tree is `waiting:
 * unclear-state` (its answer takes the tree as expected and closes); otherwise
 * `done: true`, `endReason`, and the close commit of the run file alone.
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
  markRunDone(file, endAt, reason);
  write(ctx, file);
  try {
    await closeCommit(ctx, at);
  } catch (err) {
    // `done` is true only together with its close commit: a failed one leaves the run waiting.
    file.done = false;
    file.endReason = null;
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
