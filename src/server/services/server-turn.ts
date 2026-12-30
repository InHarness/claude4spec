/**
 * 2.1.103 (M05 `nue74ncb`, `m65-requires-m05`) — a turn ordered by a process
 * running in the server: the server function "open thread and run turn".
 *
 * A process that drives agent steps itself — today only the brief
 * implementation loop (M65) — runs a turn through this function, with no HTTP
 * route and no client:
 *
 *   - **Founding.** It founds a thread of the given context-type value, with the
 *     artifact pin of that value, under the same validation as
 *     `POST /api/threads` (the value must be in THIS project's registry; the
 *     store keeps the pin invariant), or takes an existing thread to continue.
 *     A value whose thread is founded on an artifact file (`brief_path`,
 *     `patch_path`, `plan_path`) has its own founders and is refused here.
 *     At founding it also takes the optional step pin (`workflow_step_pin`,
 *     M66 `666gobpq`), written once and never changed.
 *   - **Parent.** At founding it takes an optional parent: the workflow thread
 *     of the run whose step the turn executes. A parent requires the step pin,
 *     and the founded row is a workflow sub-thread (M05 `6sj17ahs`). A parent
 *     that is not a `workflow` thread, or a parent without a step pin, ends the
 *     call with an error and founds no row.
 *   - **Delegation marker.** At founding it takes the delegation marker
 *     (`<workspace>/<project>/<threadId>` of the calling thread) and writes it to
 *     `chat_thread.delegated_by`, once: the row is a delegated thread (M05
 *     `ihs99qec`). The marker excludes the parent and the step pin; the
 *     combination ends the call with an error and founds no row.
 *   - **First message.** `prompt` is the content of the message the turn starts
 *     with; the workflow loop puts the step's instruction in it.
 *   - **Background tasks.** `disableBackgroundTasks` switches them off for the
 *     turn: it starts none. A workflow sub-thread — like every child thread —
 *     has them off regardless of the parameter (M44 `3f5ej79s`).
 *   - **No turn in a workflow thread.** A `workflow` thread (M05 `hnlgssmw`)
 *     has no turns: continuing one is refused with `WORKFLOW_THREAD_NO_TURN`.
 *   - **Turn.** It runs on the runtime of the headless turn (M05 `za3t91al`):
 *     `runAgentTurn` with the same posture, the groups taken away, the clocks,
 *     the active-turn registry and `STREAM_IN_PROGRESS` on a busy thread. A
 *     client may join such a turn live like any other — it is in
 *     `activeAdapters`.
 *   - **Result.** It returns the thread id and how the turn ended. The
 *     substantive result is taken by the process through its own server tools
 *     (`submit_result`), never from the answer's text.
 *
 * The CLI commands do not call it: the terminal's turn engine stays an HTTP client.
 *
 * M05 `c11y42w7` — next to it, the server function "found a workflow thread
 * without a turn" ({@link createWorkflowThread}): the progress thread of a
 * workflow run, founded by the process that drives the run, with no HTTP route.
 */
import { nanoid } from 'nanoid';
import type { UserInputRequest } from '@inharness-ai/agent-adapters';
import { readConfig } from '../config.js';
import { AgentTurnError, runAgentTurn, type AgentTurnDeps, type AgentTurnInput, type AgentTurnResult } from '../routes/agent-turn.js';
import { checkResumeConfigLock, isSessionInFlight } from '../routes/resume-lock.js';
import { createHeadlessUserInputHandler, HEADLESS_TURN_PROMPT_NOTE } from '../routes/headless-user-input.js';
import type { ReasoningLevel } from '../../core/agent/models.js';
import { resolveTurnModel, resolveTurnReasoning } from '../routes/reasoning.js';
import { ASK_TURN_TIMEOUT_MS } from '../../shared/agent-turn.js';
import type { ChatContextType, ChatThread } from '../../shared/entities.js';
import type { WorkflowRunPin, WorkflowStepPin } from '../../shared/workflow-runs.js';
import type { ChatService } from './chat.js';
import { assertRegisteredContextType } from './chat-context.js';
import { opensNewThread, rowsOfRegistry } from './context-types/registry.js';
import { DomainError } from './tags.js';
import { checkSelectableModel, type Model } from '../routes/models.js';

/** Found a new thread of a value (with its pin), or continue an existing one. */
export type ServerTurnThread =
  | { threadId: string }
  | {
      contextType: ChatContextType;
      title?: string | null;
      /**
       * M05 `nue74ncb`, M66 `666gobpq`: the pin of a workflow sub-thread to a step
       * of a run (`chat_thread.workflow_step_pin`), written once at founding and
       * never changed. Absent ⇒ the thread is no workflow sub-thread.
       */
      workflowStepPin?: WorkflowStepPin | null;
      /**
       * M05 `nue74ncb` ("Rodzic"): the workflow thread of the run whose step this
       * turn executes. Requires `workflowStepPin`; the founded row is a workflow
       * sub-thread (`parent_thread_id`), with background tasks off. A parent that
       * is not a `workflow` thread is refused before any row is written.
       * Absent ⇒ a top-level thread.
       */
      parentThreadId?: string | null;
      /**
       * M05 `nue74ncb` ("Znacznik zlecenia"): the delegation marker — the
       * `<workspace>/<project>/<threadId>` address of the calling thread, also
       * when the caller lies in this project — written to
       * `chat_thread.delegated_by` of the founded row, once. The row is a
       * delegated thread (M05 `ihs99qec`): top-level, on every list. Excludes
       * `parentThreadId` and `workflowStepPin`: the combination ends the call
       * with an error and founds no row. Absent ⇒ no delegated thread.
       */
      delegatedBy?: string | null;
      /**
       * M63 `2yo19q7x` (`Przypięty artefakt` of a workflow role): the plan the
       * thread is pinned to (`chat_thread.plan_path`, relative to the `plans`
       * root), bound at founding. Only for a value whose `Wątek` column is
       * `plan_path`. Absent ⇒ no plan is pinned.
       */
      planPath?: string | null;
      /**
       * M66 `8icfbtzp` (`args.briefPath` ↔ `Wątek: brief_path`): the brief the
       * thread is pinned to (`chat_thread.brief_path`), bound at founding. Only
       * for a value whose `Wątek` column is `brief_path`. Absent ⇒ none.
       */
      briefPath?: string | null;
      /**
       * M66 `8icfbtzp` (`args.patchPath` ↔ `Wątek: patch_path`): the patch the
       * thread is pinned to (`chat_thread.patch_path`), bound at founding. Only
       * for a value whose `Wątek` column is `patch_path`. Absent ⇒ none.
       */
      patchPath?: string | null;
      /** `chat_thread.plan_mode` at founding. Absent ⇒ false. */
      planMode?: boolean;
    };

export interface OpenThreadAndRunTurnInput {
  thread: ServerTurnThread;
  /**
   * M05 `nue74ncb` ("Pierwsza wiadomość"): the content of the message the turn
   * starts with — the process puts the step's instruction in it.
   */
  prompt: string;
  /**
   * M05 `nue74ncb` ("Zadania w tle"): `true` switches background tasks off for
   * this turn — it starts none. Absent = the row's own policy. A workflow
   * sub-thread has them off regardless of this parameter.
   */
  disableBackgroundTasks?: boolean;
  /**
   * 2.1.108 (M05 `nue74ncb`): absent = the server's default model on the first turn of
   * the thread, the turn-1 model when continuing an existing thread.
   */
  model?: Model;
  /**
   * 2.1.108 (M05 `nue74ncb`, `rwyp2283`): the reasoning level, from the one set of
   * levels. Absent = `medium` on the first turn, the turn-1 level when continuing.
   */
  effort?: ReasoningLevel;
  /**
   * 2.2.47 (M05 `nswa9jpt` "Limit tury", `cfxw2emz`): the optional turn limit,
   * handed to the runtime as the adapter's `timeoutMs`. Absent = the limit of a
   * server-function turn with no limit given, `ASK_TURN_TIMEOUT_MS` (15 min) —
   * shorter than the idle budget, so such a turn arms no idle clock. A caller
   * passing the 24 h backstop (`TURN_TIMEOUT_MS`) gets a turn that arms it.
   */
  timeoutMs?: number;
  /**
   * 2.1.114 (M66 `4wjznbrz`): a question of the agent in the turn — the
   * built-in question tool or an MCP elicitation — ends the turn. The question
   * is declined and written to the thread as in every headless turn, then the
   * turn is aborted and the answer carries the question's text in
   * {@link OpenThreadAndRunTurnResult.question}. Absent = the agent is told to
   * act on its own recommendation and the turn goes on.
   */
  endTurnOnQuestion?: boolean;
  /**
   * M05 (`8yf0ktv2`): the first message is already in the thread — the delivery
   * of a dispatch message wrote its `user` row (origin `dispatch`) together with
   * the journal row. The turn sends `prompt` to the agent and writes no second
   * `user` row. Only for an existing thread.
   */
  firstMessagePersisted?: boolean;
  /**
   * Called once the turn stands in the active-turn registry — right after the
   * runner was invoked (the registry entry is added synchronously at its start).
   */
  onTurnRegistered?: () => void;
}

/** How the turn ended: completed, or the turn family's error code (`AGENT_ERROR`, `TIMEOUT`, `ABORTED`, …). */
export type ServerTurnOutcome = { status: 'completed' } | { status: 'error'; code: string; message: string };

export interface OpenThreadAndRunTurnResult {
  threadId: string;
  outcome: ServerTurnOutcome;
  /**
   * 2.1.114: with `endTurnOnQuestion`, the text of the question that ended the
   * turn (the turn's own outcome is then that of the abort). Absent = no question.
   */
  question?: string;
}

/**
 * The text of an agent's question: the `question` of each entry of
 * `questions[]`, one per line; without any, the request's `message`, then a
 * placeholder naming its origin.
 */
export function userInputQuestionText(request: UserInputRequest): string {
  const r = request as unknown as {
    questions?: Array<{ question?: unknown; header?: unknown }>;
    message?: unknown;
    origin?: unknown;
  };
  const lines = (Array.isArray(r.questions) ? r.questions : [])
    .map((q) => (typeof q?.question === 'string' ? q.question.trim() : ''))
    .filter((q) => q !== '');
  if (lines.length > 0) return lines.join('\n');
  if (typeof r.message === 'string' && r.message.trim() !== '') return r.message.trim();
  return `The agent asked a question (${typeof r.origin === 'string' ? r.origin : 'no text'}).`;
}

/** The one turn runner — `runAgentTurn`, replaceable only so the function can be exercised without a model. */
export type ServerTurnRunner = (deps: AgentTurnDeps, input: AgentTurnInput) => Promise<AgentTurnResult>;

/**
 * Founds the thread (or reads the one to continue). Refusals are `DomainError`s:
 * `VALIDATION` (a value outside the project registry, a value founded on an
 * artifact file, a broken pin — the store's own refusal) and `NOT_FOUND`.
 */
function threadOf(deps: AgentTurnDeps, spec: ServerTurnThread): ChatThread {
  const chat = deps.chatService;
  if ('threadId' in spec) {
    const thread = chat.getThreadMeta(spec.threadId);
    if (!thread) throw new DomainError('NOT_FOUND', `thread ${spec.threadId} not found`);
    assertNoWorkflowThread(thread);
    assertRegisteredContextType(thread, deps.contextTypes);
    return thread;
  }
  // M05 `nue74ncb` ("Rodzic"): checked before anything is written, so a refusal founds no row.
  const parentThreadId = spec.parentThreadId ?? null;
  // M05 `nue74ncb` ("Znacznik zlecenia"): the marker excludes a parent and a step pin.
  const delegatedBy = spec.delegatedBy ?? null;
  if (delegatedBy !== null) {
    if (parentThreadId !== null) {
      throw new DomainError('VALIDATION', 'a delegation marker excludes a parent thread — a delegated thread is top-level');
    }
    if (spec.workflowStepPin) {
      throw new DomainError('VALIDATION', 'a delegation marker excludes workflowStepPin — a delegated thread is no workflow sub-thread');
    }
  }
  if (parentThreadId !== null) {
    if (!spec.workflowStepPin) {
      throw new DomainError('VALIDATION', 'a parent thread requires workflowStepPin — the founded row is a workflow sub-thread');
    }
    const parentKind = chat.getThreadKind(parentThreadId);
    if (parentKind === null) throw new DomainError('NOT_FOUND', `parent thread ${parentThreadId} not found`);
    if (parentKind !== 'workflow') {
      throw new DomainError(
        'VALIDATION',
        `parent thread ${parentThreadId} is not a workflow thread — a workflow sub-thread is a child of a thread_kind='workflow' thread`,
      );
    }
  }
  const rows = rowsOfRegistry(deps.contextTypes);
  const row = rows.find((r) => r.value === spec.contextType);
  if (!row) {
    throw new DomainError(
      'VALIDATION',
      `context_type '${spec.contextType}' is not a value of this project's context-type registry; expected one of ${rows.map((r) => r.value).join(', ')}`,
    );
  }
  // A workflow sub-thread is founded here with its step pin, whatever its value's
  // entry (2.1.115, M65 `pj3hrslu`: `brief_implementation` exists only as such a
  // sub-thread); a value that opens a plain new thread is founded as
  // `POST /api/threads` founds it. A value founded on an artifact file has its own founder.
  if (!spec.workflowStepPin && !opensNewThread(row)) {
    throw new DomainError(
      'VALIDATION',
      `context_type '${spec.contextType}' requires an existing artifact file — its thread is founded by the artifact kind's owner, not here`,
    );
  }
  if (spec.planPath && row.threadArtifact !== 'plan_path') {
    throw new DomainError('VALIDATION', `context_type '${spec.contextType}' carries no plan_path`);
  }
  if (spec.briefPath && row.threadArtifact !== 'brief_path') {
    throw new DomainError('VALIDATION', `context_type '${spec.contextType}' carries no brief_path`);
  }
  if (spec.patchPath && row.threadArtifact !== 'patch_path') {
    throw new DomainError('VALIDATION', `context_type '${spec.contextType}' carries no patch_path`);
  }
  return chat.createThread(spec.title ?? null, {
    contextType: row.value,
    ...(spec.workflowStepPin ? { workflowStepPin: spec.workflowStepPin } : {}),
    ...(parentThreadId !== null ? { parentThreadId } : {}),
    ...(delegatedBy !== null ? { delegatedBy } : {}),
    ...(spec.planPath ? { planPath: spec.planPath } : {}),
    ...(spec.briefPath ? { briefPath: spec.briefPath } : {}),
    ...(spec.patchPath ? { patchPath: spec.patchPath } : {}),
    ...(spec.planMode !== undefined ? { planMode: spec.planMode } : {}),
  });
}

/** M05 `hnlgssmw`: a `workflow` thread has no turns — the same refusal code as the turn routes. */
function assertNoWorkflowThread(thread: ChatThread): void {
  if (thread.kind === 'workflow') {
    throw new DomainError('WORKFLOW_THREAD_NO_TURN', `thread ${thread.id} is a workflow thread and has no turns`);
  }
}

export interface CreateWorkflowThreadInput {
  /** The thread's title. Absent ⇒ NULL. */
  title?: string | null;
  /**
   * M66 `666gobpq` (`chat_thread.workflow_run_pin`): the pin of the thread to
   * its run, written once, here, and never changed. At most one workflow thread
   * per run (the unique index on the pin's `runPath`).
   */
  workflowRunPin: WorkflowRunPin;
}

/**
 * M05 `c11y42w7` — the server function "found a workflow thread without a turn".
 * Called by the process running in the server that drives a workflow run, with
 * no HTTP route and no client.
 *
 *   - **Founding.** A row of kind `workflow` under the kind invariant (M05
 *     `4paokjdg`): no context type, no parent, no artifact paths; it takes the
 *     title and the run pin.
 *   - **No turn.** It starts no turn, writes no message and adds no entry to
 *     the active-turn registry.
 *   - **Announcement.** The founding goes through `ChatService.createThread`,
 *     which announces `thread:changed { change: 'created' }` in the project
 *     room (M05 `h0bp59vl`). The thread does not stand on the thread list
 *     (`GET /api/threads` carries only `agent` threads, M05 `vxt6l2bs`).
 *   - **Result.** The thread id.
 *
 * Refusals are `DomainError('VALIDATION')` (a broken pin — the store's own
 * refusal). A second thread for the same run breaks the unique index on the
 * pin's `runPath` and throws; no row is written.
 */
export function createWorkflowThread(chat: ChatService, input: CreateWorkflowThreadInput): string {
  const thread = chat.createThread(input.title ?? null, {
    threadKind: 'workflow',
    workflowRunPin: input.workflowRunPin,
  });
  return thread.id;
}

/**
 * M05 `64bwom2r` — the server function "mark workflow thread as settled".
 * Called by the process that drives a workflow run when the run leaves
 * `running` (`waiting`, `done` or `interrupted`), with no HTTP route and no
 * client. Writes `last_settled_at` = now, which feeds the thread's unread state
 * (M05 `7jn1p21d`), and bumps `updated_at`, and announces
 * `thread:changed { change: 'turn-settled' }`, as a turn settle does. Starts no
 * turn, writes no message and leaves the active-turn registry alone.
 *
 * A thread that no longer exists (deleted during the run) is a no-op; a thread
 * that is not a `workflow` thread is refused with `DomainError('VALIDATION')`.
 */
export function markWorkflowThreadSettled(chat: ChatService, threadId: string): void {
  const kind = chat.getThreadKind(threadId);
  if (kind === null) return;
  if (kind !== 'workflow') {
    throw new DomainError('VALIDATION', `thread ${threadId} is not a workflow thread`);
  }
  chat.settleTurn(threadId);
}

export async function openThreadAndRunTurn(
  deps: AgentTurnDeps,
  input: OpenThreadAndRunTurnInput,
  run: ServerTurnRunner = runAgentTurn,
): Promise<OpenThreadAndRunTurnResult> {
  if (!input.prompt.trim()) throw new DomainError('VALIDATION', 'prompt required');
  if (input.firstMessagePersisted && !('threadId' in input.thread)) {
    throw new DomainError('VALIDATION', 'firstMessagePersisted requires an existing thread');
  }
  const chat = deps.chatService;
  // 2.1.108 (M05 `nue74ncb`): model and level resolved by the same server path as the
  // HTTP turn routes — the defaults on the first turn, the turn-1 values on a
  // continuation. Checked here, before a thread is founded, so a refusal founds nothing.
  const existing = 'threadId' in input.thread ? chat.getThreadMeta(input.thread.threadId) : null;
  const preSnapshotJson = existing ? chat.getInitialArchitectureConfig(existing.id) : null;
  const preLastSessionId = existing?.lastSessionId ?? null;
  const model = resolveTurnModel({ requested: input.model, snapshotJson: preSnapshotJson, lastSessionId: preLastSessionId });
  const notSelectable = checkSelectableModel({ model, snapshotJson: preSnapshotJson, lastSessionId: preLastSessionId });
  if (notSelectable) throw new DomainError('VALIDATION', notSelectable.error.message);
  const reasoning = resolveTurnReasoning({
    requested: input.effort,
    model,
    snapshotJson: preSnapshotJson,
    lastSessionId: preLastSessionId,
  });
  if (!reasoning.ok) throw new DomainError('VALIDATION', reasoning.body.error.message);

  const thread = threadOf(deps, input.thread);
  // The same architecture config as the headless turn: the level-mapped reasoning
  // fields, and the server wins on `claude_usePreset`.
  const architectureConfig: Record<string, unknown> = {
    ...reasoning.config,
    claude_usePreset: readConfig(deps.cwd).agent.claudeUsePreset,
  };
  const credential = await deps.agentCredentialService.getDecrypted();
  if (credential) architectureConfig.custom_env = { ANTHROPIC_API_KEY: credential.apiKey };

  const resumeLock = checkResumeConfigLock({
    snapshotJson: chat.getInitialArchitectureConfig(thread.id),
    lastSessionId: thread.lastSessionId,
    model,
    architectureConfig,
    cwd: deps.cwd,
    roots: deps.roots,
    capabilities: deps.capabilities,
  });
  if (resumeLock) throw new DomainError(resumeLock.error.code, resumeLock.error.message);
  // One stream per thread (per session), shared with `POST /api/chat` and the headless turn.
  if (isSessionInFlight(deps.activeAdapters, thread.id, thread.lastSessionId)) {
    throw new DomainError(
      'STREAM_IN_PROGRESS',
      'Thread already streaming',
      'join the running turn over the resume stream, or abort it first with POST /api/chat/abort/:threadId',
    );
  }

  // M05 `nue74ncb`, M44 `3f5ej79s`: off on the caller's request, and always in a
  // workflow sub-thread — like in every child thread.
  const disableBackgroundTasks =
    input.disableBackgroundTasks === true || thread.parentThreadId !== null || chat.getWorkflowStepPin(thread.id) !== null;

  // No human on the other end: every question is declined at the moment it is written.
  const decline = createHeadlessUserInputHandler({ chat, threadId: thread.id, activeAdapters: deps.activeAdapters });
  // 2.1.114 (M66 `4wjznbrz`): with `endTurnOnQuestion` the first question also ends the turn.
  let question: string | undefined;
  const onUserInput: typeof decline = input.endTurnOnQuestion
    ? async (request) => {
        const response = await decline(request);
        if (question === undefined) {
          question = userInputQuestionText(request);
          const entry = deps.activeAdapters.get(thread.id);
          try {
            entry?.adapter.abort();
          } catch {
            // An abort that fails leaves the turn to end on its own; the question is still reported.
          }
        }
        return response;
      }
    : decline;
  const withQuestion = (result: OpenThreadAndRunTurnResult): OpenThreadAndRunTurnResult =>
    question !== undefined ? { ...result, question } : result;

  try {
    const turn = run(deps, {
      thread,
      prompt: input.prompt,
      ...(input.firstMessagePersisted ? { userMessagePersisted: true } : {}),
      model: model as Model,
      architectureConfig,
      requestId: nanoid(12),
      consoleObserver: null,
      onEvent: () => {},
      onUserInput,
      headless: true,
      agentPromptNote: HEADLESS_TURN_PROMPT_NOTE,
      // M05 `nswa9jpt`: the given turn limit, else 15 min for a server-function turn.
      timeoutMs: input.timeoutMs ?? ASK_TURN_TIMEOUT_MS,
      ...(disableBackgroundTasks ? { disableBackgroundTasks: true } : {}),
    });
    try {
      input.onTurnRegistered?.();
    } catch (hookErr) {
      console.error('[server-turn] onTurnRegistered failed', hookErr);
    }
    await turn;
    return withQuestion({ threadId: thread.id, outcome: { status: 'completed' } });
  } catch (err) {
    if (err instanceof AgentTurnError) {
      return withQuestion({ threadId: thread.id, outcome: { status: 'error', code: err.code, message: err.message } });
    }
    throw err;
  }
}
