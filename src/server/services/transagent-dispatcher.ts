/**
 * M46 — TransagentDispatcher: the one path of `runTransagent`.
 *
 * 2.1.193 (M46 `4sbakmtp`, `tr4nchld`, `tr4ndisp`): every call — without
 * `project`, with `project` equal to the current one, or with another project
 * of the workspace — runs a turn in a DELEGATED THREAD: a top-level
 * `chat_thread` of kind `agent`, without a parent, whose `delegated_by` is the
 * `<workspace>/<project>/<threadId>` address of the calling thread. The thread
 * lies in the project the turn runs in and stands on its lists like every
 * conversation. The cases differ only in:
 *
 *   - **permission** — another project requires that the access evaluation
 *     of the cell `threads:dispatch` toward the target passes (`call` mode,
 *     levels 1–5 of `access/evaluate.ts`; level 3 is the target's dispatch
 *     value, `access/target-level.ts`; else `ACCESS_DENIED` and nothing is
 *     created), and only then the release of the target's context (M31
 *     `bblc0pf2`, which evaluates nothing itself); the current project
 *     requires nothing. 2.2.8 (brief §5.4): `PROJECT_DELEGATION_DENIED` is gone,
 *     a project that may not dispatch toward the target is level 1 or 2 of the
 *     evaluation;
 *   - **magazine** — the thread is founded and its turn runs on the turn deps
 *     of the project it lies in.
 *
 * The dispatcher's four jobs, in this order (`tr4ndisp`):
 *   1. permission — the target project and, for another project, the access
 *      evaluation of `threads:dispatch` toward it, then the release of its
 *      context;
 *   2. when founding, the value of the discriminator and the `payload` keys
 *      (`exchr4q9`);
 *   3. run the turn — first message, the value with its artifact pin,
 *      `planMode`, model and level, background tasks off, the caller's abort
 *      signal, the delegation marker, the consumer (every delegation has a
 *      panel) and the turn limit equal to the 24 h backstop (`TURN_TIMEOUT_MS`),
 *      so the delegated turn arms its own idle clock (2.2.47, M05 `cfxw2emz`);
 *   4. render hints on the caller's stream (`transagent_started` /
 *      `transagent_completed`).
 * Every refusal of steps 1–2 lands before the turn: no thread, no binding.
 * 2.1.199 (`tr4ndisp` steps 3–5): when founding, after the target's posture
 * (`PLAN_MODE_UNAVAILABLE`) comes the caller's mode — from a turn in effective
 * plan mode the new thread must be in plan mode, else
 * `PLAN_MODE_DELEGATION_DENIED`; a continuation checks the delegated thread's
 * effective plan mode in the same step as the in-flight check (`dk7owafc`).
 *
 * A continuation (`threadId`) skips the value resolution — the thread has its
 * binding — but not the permission: a thread in another project is evaluated
 * again on every continuation; it runs the next turn IN THE SAME ROW and
 * returns the same id (`dk7owafc`). `contextType`, `payload` and `planMode` are
 * ignored there; the row gets no new pins and `delegated_by` does not change.
 *
 * At most ONE delegation is in flight at a time per caller turn (M46
 * `9w7zk9as`): `run()` is serialized per instance; sequential calls in the same
 * turn (a series) all go through.
 *
 * The answer is `{ project, threadId, turnMessageId, summary, artifact }`
 * (`oyrhae1t`); a failure after the thread was founded carries `project`,
 * `threadId` and `turnMessageId` ({@link TransagentTurnFailedError}), a refusal
 * before it carries no id.
 *
 * The delegated turn runs through the shared `runAgentTurn` (injected as
 * `runTurn`, bound to the deps of the project the thread lies in) rather than
 * through the headless server function: it runs with a consumer present (its
 * questions live in the delegated thread, seen by the caller's panel over the
 * nested live-join — M46 `vvdn9h5f`) and with the caller's abort signal.
 *
 * Abort paths (M46 `hpts6yqk`, `auumb53o`, `tizku246`): only a conscious abort
 * of the caller cascades; a disconnect of the caller does not fire its signal.
 * 2.2.18: a caller may be a workflow sub-thread — `stop_workflow` aborts its
 * turn, and that abort cascades here like any other conscious one; the
 * delegated thread stays and can be continued. Another project's context
 * released after the thread was founded ends the call `isError` with the
 * target thread's ids, never with a partial result.
 * An abort in the delegated thread itself, its idle clock and a non-abort error
 * all collapse to the caller's `isError` with the ids — the caller's turn goes
 * on. The source of an abort is read from the registry entry
 * (`cascadeReason`), not from the exception class.
 */

import { nanoid } from 'nanoid';
import type { ChatThread } from '../../shared/entities.js';
import type {
  UserInputHandler,
  UserInputRequest,
  UserInputResponse,
} from '@inharness-ai/agent-adapters';
import type {
  AgentTurnDeps,
  AgentTurnInput,
  AgentTurnResult,
  Model,
} from '../routes/agent-turn.js';
import { DomainError } from './tags.js';
import {
  assertPlanModeAvailable,
  contextTypeRowOf,
  dispatchRowsOf,
  effectivePlanMode,
  rowOfValue,
  rowsOfRegistry,
} from './context-types/registry.js';
import { PLAN_MODE_DELEGATION_DENIED } from '../operations/error-codes.js';
import type { DispatchTurnLevels } from '../workspace/project-addressing.js';
import type { ContextTypeRow } from './context-types/row.js';
import { checkResumeConfigLock, isSessionInFlight, type ResumeConfigLockError } from '../routes/resume-lock.js';
import { checkSelectableModel } from '../routes/models.js';
import { resolveTurnModel, resolveTurnReasoning, stripClientReasoningFields } from '../routes/reasoning.js';
import type { ReasoningLevel } from '../../core/agent/models.js';
import { createHeadlessUserInputHandler, HEADLESS_TURN_PROMPT_NOTE } from '../routes/headless-user-input.js';
import { TURN_TIMEOUT_MS } from '../../shared/agent-turn.js';

/**
 * A `contextType` value `runTransagent` may name: a value of the registry of
 * the project the thread lies in whose row has `Wejście: zlecenie` (explicitly
 * or through `domyślny`) — M46 `exchr4q9`, L15 `6jkqb2h4`.
 */
export type TransagentContextType = ContextTypeRow['value'];

/**
 * The delegation set of the whole code map (rigs without a project registry):
 * the rows with `Wejście: zlecenie` and the first row `domyślny`.
 */
export const TRANSAGENT_CONTEXT_TYPES: readonly TransagentContextType[] = dispatchRowsOf(rowsOfRegistry(undefined)).map(
  (r) => r.value,
);

/**
 * 2.1.193 (M46 `exchr4q9`) — the values the dispatcher accepts in ONE project:
 * the rows of the project's context type registry with `Wejście: zlecenie`,
 * explicitly or through `domyślny`. The module keeps no list of its own.
 * `registry` absent (rigs) = {@link TRANSAGENT_CONTEXT_TYPES}.
 */
export function admittedTransagentContextTypes(
  registry: readonly string[] | undefined,
): TransagentContextType[] {
  return dispatchRowsOf(rowsOfRegistry(registry)).map((r) => r.value);
}

/** M46 `79oksm6c`: the `payload` key of each `Wątek` column. */
const PAYLOAD_KEY_OF_ARTIFACT: Readonly<Record<NonNullable<ContextTypeRow['threadArtifact']>, string>> = {
  plan_path: 'planPath',
  patch_path: 'patchPath',
  brief_path: 'briefPath',
};

/**
 * `RESUME_CONFIG_LOCKED` for a continuation. `violations` rides along
 * structured — the same `[{ path, reason }]` the two HTTP entry points put in
 * their 409 body (`ResumeConfigLockError`).
 */
export class ResumeConfigLockedError extends DomainError {
  constructor(
    message: string,
    hint: string,
    readonly violations: ResumeConfigLockError['error']['violations'],
  ) {
    super('RESUME_CONFIG_LOCKED', message, hint);
    this.name = 'ResumeConfigLockedError';
  }
}

/**
 * M46 `oyrhae1t` ("Błąd po założeniu wątku"): the delegated turn failed after its
 * thread existed. The tool returns `isError` with the cause's code and these
 * ids, so the caller can pick the work up by continuing the thread.
 */
export class TransagentTurnFailedError extends Error {
  constructor(
    readonly failure: unknown,
    readonly project: string | null,
    readonly threadId: string,
    readonly turnMessageId: number | null,
  ) {
    super(failure instanceof Error ? failure.message : String(failure));
    this.name = 'TransagentTurnFailedError';
  }
}

export interface TransagentRunInput {
  /** The calling thread — the address `delegated_by` carries. */
  callerThreadId: string;
  /**
   * The value of a new delegated thread; omitted = the row `domyślny` of the
   * project the thread lies in. Ignored on continuation.
   */
  contextType?: string;
  message: string;
  /**
   * 2.1.193 (M46 `4sbakmtp`): the project the turn runs in; omitted or equal to
   * the current project = this project.
   */
  project?: string;
  /** Keys of the value's `Wątek` column (`planPath`, `patchPath`). Ignored on continuation. */
  payload?: Record<string, unknown>;
  /**
   * `plan_mode` of a NEW delegated thread (M46 `20ik4oi7`). Top-level, not a
   * `payload` key; never inherited from the caller; omitted ⇒ `false`.
   * Ignored on continuation.
   */
  planMode?: boolean;
  /** A delegated thread to continue, in the same row. */
  threadId?: string;
  /**
   * 2.1.108 (M46 `lcxa5ufm`): model alias of a new delegated thread — this value
   * or the server's default, never the caller's. On continuation the thread's
   * snapshot; a different value is `RESUME_CONFIG_LOCKED`.
   */
  model?: string;
  /** The reasoning level, with the same rules as `model`. */
  effort?: ReasoningLevel;
}

/** M46 `oyrhae1t`: the artifact of the thread after the turn, relative to its project. */
export interface TransagentArtifact {
  kind: 'plan' | 'patch' | 'brief';
  path: string;
}

export interface TransagentRunResult {
  /** The project the delegated thread lies in (`null` only in rigs without a project id). */
  project: string | null;
  threadId: string;
  /** Id of the message row the delegated turn starts with. */
  turnMessageId: number | null;
  summary: string;
  artifact: TransagentArtifact | null;
}

/** 2.1.108: the model and adapter config the delegated turn runs with. */
interface DelegatedTurnConfig {
  model: Model;
  architectureConfig: Record<string, unknown>;
}

export interface TransagentDispatcherOpts {
  /** Caller turn's model. Not inherited by the delegated turn. */
  model: Model;
  /**
   * Caller turn's architectureConfig (credentials, server-driven preset). Its
   * reasoning fields are dropped for the delegated turn, whose level is
   * resolved on its own.
   */
  architectureConfig: Record<string, unknown>;
  /**
   * Resolves the caller's `tool_use(runTransagent)` id (fed race-free by the
   * agent-turn loop). Echoed on `transagent_started` / `_completed` so the
   * caller's panel can correlate the delegated turn with its tool_use block.
   */
  takeToolUseId: () => Promise<string>;
  /**
   * `(deps, input) => runAgentTurn(deps, input)` — injected to avoid an import
   * cycle. `deps` are those of the project the delegated thread lies in.
   */
  runTurn: (deps: AgentTurnDeps, input: AgentTurnInput) => Promise<AgentTurnResult>;
  /**
   * 2.1.193 (M46 `tr4ndisp`): the abort signal of the caller's turn — a
   * conscious abort of the caller aborts the delegated turn.
   */
  abortSignal?: AbortSignal;
  /**
   * The calling turn is headless (`POST /api/threads/:id/ask`): nobody stands
   * behind it who could open the panel and answer. A question of the delegated
   * turn then gets the headless route's `decline` at once instead of being
   * parked in `pendingInputs` — a parked question would stand the delegated
   * turn's idle clock and hold the headless caller until its timeout
   * (`input.headless`: "a transagent child must not be made interactive by it").
   */
  callerHeadless?: boolean;
  /**
   * 2.1.199 (M05 `snotvxlk`, M46 `tr4ndisp` step 4): the EFFECTIVE plan mode of
   * the calling turn, fixed once at its start by the turn handler. Every
   * decision by the caller's plan mode reads this value, never the live
   * `chat_thread.plan_mode` column: toggling the caller's thread mid-turn
   * changes nothing until the next turn. Absent (rigs) = `false`.
   */
  callerPlanMode?: boolean;
  /**
   * 2.2.8 (M46 `tr4ndisp` step 1, M77 `v11xnvt3`): the calling turn's levels 4
   * and 5 — its row cells and modifier filter — for the evaluation of
   * `threads:dispatch` toward another project. Absent (rigs) = those levels
   * are not asked.
   */
  callerAccess?: DispatchTurnLevels;
}

export class TransagentDispatcher {
  /** Tail of this caller turn's delegation chain. Never rejects. */
  private inFlight: Promise<void> = Promise.resolve();

  constructor(
    private deps: AgentTurnDeps,
    private opts: TransagentDispatcherOpts,
  ) {}

  /**
   * 2.1.193 (M46 `vvdn9h5f`, `l9e7uepe`): the delegated turn runs with a
   * consumer present, in the current and in another project, so it does not
   * decline questions. A question — from the question tool or an MCP
   * elicitation — lives in the DELEGATED thread, as in any conversation: the
   * adapter's `user_input_request` event enters that turn's replay buffer (the
   * caller's panel sees it over the nested live-join, the delegated thread
   * opened by the user sees it on its own stream), the request is persisted as a
   * row of the delegated thread, and it is parked in the `pendingInputs` of the
   * project the thread lies in under the delegated turn's request id — so the
   * answer route of THAT project answers it from either place, and every end of
   * the delegated turn (abort included) cancels it. Nothing crosses into the
   * caller's stream or store.
   */
  private delegatedUserInput(targetDeps: AgentTurnDeps, threadId: string, requestId: string): UserInputHandler {
    return (request: UserInputRequest): Promise<UserInputResponse> => {
      targetDeps.chatService.addMessage(threadId, 'user_input_request', JSON.stringify(request), null, request.requestId);
      const pending = new Promise<UserInputResponse>((resolve, reject) => {
        targetDeps.pendingInputs.set(request.requestId, { resolve, reject, requestIdsForRequest: requestId });
      });
      // M05 (`1ia670sq`, `7jn1p21d`): the agent's question settles the turn, as
      // in `POST /api/chat` — the thread watched from afar turns unread.
      try {
        targetDeps.chatService.settleTurn?.(threadId);
      } catch (settleErr) {
        console.error('[transagent] settleTurn on agent question failed', settleErr);
      }
      return pending;
    };
  }

  /**
   * 2.1.18 (M46): one delegation in flight at a time, any number of them in a
   * row. A previous delegation's failure does not stop the next call.
   *
   * ASSUMPTION:dev-0008 — a call arriving while a delegation is in flight waits
   * for it rather than being refused; the spec only says it cannot happen by
   * construction.
   */
  async run(input: TransagentRunInput): Promise<TransagentRunResult> {
    const previous = this.inFlight;
    let release!: () => void;
    this.inFlight = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await previous;
      return await this.runOne(input);
    } finally {
      release();
    }
  }

  private async runOne(input: TransagentRunInput): Promise<TransagentRunResult> {
    const toolUseId = await this.opts.takeToolUseId();
    const currentProject = this.deps.projectId ?? null;
    const target =
      typeof input.project === 'string' && input.project !== '' && input.project !== currentProject
        ? input.project
        : null;
    if (target === null) return this.runIn(this.deps, currentProject, input, toolUseId);

    // 1. Permission (M46 `tr4ndisp` step 1, `4sbakmtp`, `dk7owafc`): first ONE
    //    access evaluation of `threads:dispatch` toward the target (`call` mode,
    //    `ACCESS_DENIED`), on founding and on every continuation alike; only
    //    then the release of the target's context, which evaluates nothing.
    //    Both refuse before anything is founded.
    const reader = this.deps.crossProjectReader;
    if (!reader) {
      throw new DomainError('PROJECT_NOT_READY', `the context of project '${target}' cannot be released here`);
    }
    reader.admitDispatch(target, 'threads', this.opts.callerAccess);
    // The release signal fires when the target's context leaves service during
    // the call (`PROJECT_NOT_READY` / `disposed`): it aborts the delegated turn,
    // so no turn keeps running on a disposed project's deps. `forDelegatedTurn`
    // then rejects without waiting for the turn; once the thread was founded,
    // the call ends `isError` with its ids (`oyrhae1t`) — never a partial
    // result, because the release does not outlive the call (M46 `eexh96s5`).
    let inner: Promise<TransagentRunResult> | null = null;
    try {
      return await reader.forDelegatedTurn(target, (context, releaseSignal) => {
        const targetDeps = context.agentTurnDeps;
        if (!targetDeps) {
          return Promise.reject(new DomainError('PROJECT_NOT_READY', `project '${target}' runs no agent turns`));
        }
        inner = this.runIn(targetDeps, target, input, toolUseId, releaseSignal);
        return inner;
      });
    } catch (err) {
      if (inner === null || err instanceof TransagentTurnFailedError) throw err;
      // The context was released mid-call: wait for the aborted turn to settle.
      // Once the thread was founded the call fails with the release refusal as
      // its cause and the founded thread's ids, even when the turn still ended:
      // no partial result is answered (M46 `eexh96s5`); the delegated thread
      // stays in the target and can be continued.
      const settled = await (inner as Promise<TransagentRunResult>).then(
        (result) => ({ result }),
        (innerErr: unknown) => ({ innerErr }),
      );
      if ('result' in settled) {
        const { project, threadId, turnMessageId } = settled.result;
        throw new TransagentTurnFailedError(err, project, threadId, turnMessageId);
      }
      if (settled.innerErr instanceof TransagentTurnFailedError) {
        const { project, threadId, turnMessageId } = settled.innerErr;
        throw new TransagentTurnFailedError(err, project, threadId, turnMessageId);
      }
      throw err;
    }
  }

  /** `<workspace>/<project>/` of the calling thread — the prefix every marker of this project starts with. */
  private callerProjectPrefix(): string {
    return `${this.deps.workspaceName ?? 'workspace'}/${this.deps.projectId ?? 'project'}/`;
  }

  /**
   * Founds the delegated thread (or validates the continuation) in the project
   * it lies in, then runs its turn there.
   */
  private async runIn(
    targetDeps: AgentTurnDeps,
    project: string | null,
    input: TransagentRunInput,
    toolUseId: string,
    releaseSignal?: AbortSignal,
  ): Promise<TransagentRunResult> {
    let thread: ChatThread;
    let turnConfig: DelegatedTurnConfig;
    if (input.threadId) {
      const validated = await this.validateContinuation(targetDeps, input);
      thread = validated.thread;
      turnConfig = validated.turnConfig;
    } else {
      // 1. The value and the `payload` keys (`exchr4q9`), then the posture
      //    (`dk09yhmb`) and the turn config (`lcxa5ufm`) — all before founding.
      const row = this.resolveRow(targetDeps, input.contextType);
      const binding = await this.resolveBinding(targetDeps, row, input.payload ?? {});
      assertPlanModeAvailable(row.value, input.planMode);
      // 4. The caller's mode (`tr4ndisp` step 4, `iab5mauq`): from a turn in
      //    effective plan mode the new thread is founded only in plan mode —
      //    `planMode: true` or a value whose posture is pinned on `true`.
      if (this.opts.callerPlanMode === true && !effectivePlanMode(row, input.planMode === true)) {
        throw new DomainError(
          PLAN_MODE_DELEGATION_DENIED,
          `the calling turn is in plan mode, so a new delegated thread must be founded in plan mode — '${row.value}' without planMode: true would not be (rule plan-mode-delegation)`,
          'pass planMode: true, or consult the project with `ask`; a thread outside plan mode is founded by the user or after leaving plan mode',
        );
      }
      turnConfig = this.resolveTurnConfig(input, null);
      const title =
        binding.patchPath !== undefined
          ? `Transagent: ${binding.patchPath}`
          : input.message.slice(0, 60) + (input.message.length > 60 ? '...' : '');
      thread = targetDeps.chatService.createThread(title || 'Transagent', {
        contextType: row.value,
        delegatedBy: `${this.callerProjectPrefix()}${input.callerThreadId}`,
        planMode: input.planMode ?? false,
        ...binding,
      });
    }

    const callerAdapter = this.deps.activeAdapters.get(input.callerThreadId);
    const delegatedRequestId = nanoid(12);
    let turnMessageId: number | null = null;
    // The caller's conscious abort and, for another project, the release of
    // its context both abort the delegated turn.
    const signals = [this.opts.abortSignal, releaseSignal].filter((s): s is AbortSignal => s !== undefined);
    const abortSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    try {
      // 3. The turn, on the deps of the project the thread lies in. Its events
      //    reach neither the caller's model context nor the caller's SSE — the
      //    panel joins the delegated thread's own stream. The caller's idle
      //    clock stands: to the library this is an open `runTransagent` tool_use.
      const before = targetDeps.chatService.latestMessageId(thread.id);
      const turn = this.opts.runTurn(targetDeps, {
        thread,
        prompt: input.message,
        model: turnConfig.model,
        architectureConfig: turnConfig.architectureConfig,
        requestId: delegatedRequestId,
        consoleObserver: null,
        onEvent: () => {},
        // M46 `oyrhae1t`: the delegated turn starts no background tasks.
        disableBackgroundTasks: true,
        // 2.2.47 (M46 `tr4ndisp` step 6, M05 `nswa9jpt`, `cfxw2emz`): the turn
        // limit equal to the 24 h backstop, so the delegated turn — whose limit
        // exceeds the idle budget — arms ITS OWN idle clock and dies by it
        // (`IDLE_TIMEOUT` → the caller's `isError` with the ids, M46 `tizku246`).
        timeoutMs: TURN_TIMEOUT_MS,
        ...(abortSignal ? { abortSignal } : {}),
        ...(this.opts.callerHeadless ? { headless: true, agentPromptNote: HEADLESS_TURN_PROMPT_NOTE } : {}),
        onUserInput: this.opts.callerHeadless
          ? createHeadlessUserInputHandler({
              chat: targetDeps.chatService,
              threadId: thread.id,
              activeAdapters: targetDeps.activeAdapters,
            })
          : this.delegatedUserInput(targetDeps, thread.id, delegatedRequestId),
      });
      // The turn's first message row is written synchronously as the turn starts.
      const latest = targetDeps.chatService.latestMessageId(thread.id);
      turnMessageId = latest > before ? latest : null;

      // 4. Render hints on the caller's stream (in REPLAY_EVENT_TYPES).
      callerAdapter?.emit({
        type: 'transagent_started',
        childThreadId: thread.id,
        threadId: thread.id,
        project,
        turnMessageId,
        toolUseId,
        contextType: thread.contextType,
        timestamp: new Date().toISOString(),
      });

      const result = await turn;
      const summary = result.answer;
      const artifact = artifactOf(targetDeps.chatService.getThreadMeta(thread.id) ?? thread);
      callerAdapter?.emit({
        type: 'transagent_completed',
        childThreadId: thread.id,
        threadId: thread.id,
        project,
        turnMessageId,
        toolUseId,
        status: 'completed',
        summary,
        timestamp: new Date().toISOString(),
      });
      return { project, threadId: thread.id, turnMessageId, summary, artifact };
    } catch (err) {
      // The delegated turn's failure collapses upward as the caller's
      // tool_result `isError`, with the ids — the caller's turn carries on.
      callerAdapter?.emit({
        type: 'transagent_completed',
        childThreadId: thread.id,
        threadId: thread.id,
        project,
        turnMessageId,
        toolUseId,
        status: 'error',
        timestamp: new Date().toISOString(),
      });
      throw new TransagentTurnFailedError(err, project, thread.id, turnMessageId);
    } finally {
      // Questions still open when the delegated turn ended get no answer. The
      // turn's own end already cancels them; this is the backstop for a turn
      // that failed before it registered.
      for (const [inputId, pending] of targetDeps.pendingInputs) {
        if (pending.requestIdsForRequest !== delegatedRequestId) continue;
        targetDeps.pendingInputs.delete(inputId);
        pending.reject(new Error('delegated turn ended'));
      }
    }
  }

  /**
   * M46 `exchr4q9`: the row of the value a new delegated thread is founded in,
   * from the registry of the project it lies in. Omitted = the row `domyślny`.
   * A value outside the delegation set — also one the project's registry lacks
   * — is `VALIDATION` (→ `INVALID_ARGS`), never a fall into a default branch.
   */
  private resolveRow(targetDeps: AgentTurnDeps, contextType: string | undefined): ContextTypeRow {
    const rows = rowsOfRegistry(targetDeps.contextTypes);
    const admitted: readonly string[] = admittedTransagentContextTypes(targetDeps.contextTypes);
    const value = contextType ?? rows.find((r) => r.entry.includes('default'))?.value;
    const row = value ? (rows.find((r) => r.value === value) ?? contextTypeRowOf(value)) : undefined;
    if (!value || !row || !admitted.includes(value)) {
      throw new DomainError(
        'VALIDATION',
        contextType === undefined
          ? `the default context type of the project is not open to delegation; pass contextType, one of ${admitted.join(', ')}`
          : `contextType '${contextType}' is not open to delegation in this project; expected one of ${admitted.join(', ')}`,
      );
    }
    return row;
  }

  /**
   * M46 `exchr4q9`, `79oksm6c`: the `payload` keys of a new delegated thread.
   * Only the key of the value's `Wątek` column is allowed (`VALIDATION` for any
   * other); the artifact it names must exist (`NOT_FOUND`); a value whose
   * column requires anchoring (`patch`) without the key is `VALIDATION`. All
   * before anything is founded. Branches on the row's fields, never on the
   * value's name.
   */
  private async resolveBinding(
    targetDeps: AgentTurnDeps,
    row: ContextTypeRow,
    payload: Record<string, unknown>,
  ): Promise<{ planPath?: string; patchPath?: string; briefPath?: string }> {
    const column = row.threadArtifact;
    const allowedKey = column ? PAYLOAD_KEY_OF_ARTIFACT[column] : null;
    for (const key of Object.keys(payload)) {
      if (key !== allowedKey) {
        throw new DomainError(
          'VALIDATION',
          allowedKey
            ? `payload key '${key}' is not a key of context type '${row.value}'; expected only '${allowedKey}'`
            : `context type '${row.value}' takes no payload keys; got '${key}'`,
        );
      }
    }
    const raw = allowedKey ? payload[allowedKey] : undefined;
    if (raw === undefined || raw === null) {
      if (column && row.threadAnchoring === 'required') {
        throw new DomainError('VALIDATION', `contextType='${row.value}' requires payload.${allowedKey}`);
      }
      return {};
    }
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new DomainError('VALIDATION', `payload.${allowedKey} must be a non-empty string`);
    }
    switch (column) {
      case 'plan_path':
        // A file that is not a plan is refused as a wrong argument, not attached.
        await assertArtifactExists('plan', raw, () => targetDeps.planService.assertPlanExists(raw), true);
        return { planPath: raw };
      case 'patch_path':
        await assertArtifactExists('patch', raw, () => targetDeps.patchService.getPatch(raw, { full: true }));
        return { patchPath: raw };
      case 'brief_path':
        await assertArtifactExists('brief', raw, () => targetDeps.briefService.getBrief(raw, { full: true }));
        return { briefPath: raw };
      default:
        return {};
    }
  }

  /**
   * M46 `dk7owafc`: the checks a continuation passes before its turn, IN THIS
   * ORDER — the first mismatch refuses the call and no turn runs:
   *   1. `threadId` exists in the project the thread lies in (`NOT_FOUND`);
   *   2. its `delegated_by` starts with `<workspace>/<project>/` of the caller
   *      (`VALIDATION` → `INVALID_ARGS`) — a user's conversation, a workflow
   *      sub-thread and a thread delegated from another project fail it;
   *   3. the thread's patch file still exists (`NOT_FOUND`); a dangling
   *      `plan_path` passes;
   *   4. no turn runs in the thread (`STREAM_IN_PROGRESS`), not queued, and —
   *      for a caller in effective plan mode — the thread is in effective plan
   *      mode (`PLAN_MODE_DELEGATION_DENIED`, rule `plan-mode-delegation`). The
   *      returned row is the one this step checked, and the turn runs on it
   *      (its plan mode comes from that row), so toggling the thread between
   *      the check and the turn start opens no race;
   *   5. the turn config matches the thread's snapshot (`RESUME_CONFIG_LOCKED`).
   */
  private async validateContinuation(
    targetDeps: AgentTurnDeps,
    input: TransagentRunInput,
  ): Promise<{ thread: ChatThread; turnConfig: DelegatedTurnConfig }> {
    const threadId = input.threadId as string;
    const thread = targetDeps.chatService.getThreadMeta(threadId);
    if (!thread) throw new DomainError('NOT_FOUND', `delegated thread '${threadId}' not found`);
    if (!(thread.delegatedBy ?? '').startsWith(this.callerProjectPrefix())) {
      throw new DomainError(
        'VALIDATION',
        `thread '${threadId}' was not delegated from this project — only a thread whose delegated_by starts with '${this.callerProjectPrefix()}' can be continued`,
      );
    }

    if (thread.patchPath) {
      const patchPath = thread.patchPath;
      await assertArtifactExists('patch', patchPath, () => targetDeps.patchService.getPatch(patchPath, { full: true }));
    }

    if (isSessionInFlight(targetDeps.activeAdapters, thread.id, thread.lastSessionId) || targetDeps.activeAdapters.has(thread.id)) {
      throw new DomainError(
        'STREAM_IN_PROGRESS',
        `delegated thread '${threadId}' has a turn in flight — wait for it to finish; the call is not queued`,
      );
    }
    if (this.opts.callerPlanMode === true) {
      const row = rowOfValue(thread.contextType);
      const threadPlanMode = row ? effectivePlanMode(row, thread.planMode) : thread.planMode;
      if (!threadPlanMode) {
        throw new DomainError(
          PLAN_MODE_DELEGATION_DENIED,
          `the calling turn is in plan mode and delegated thread '${threadId}' is not — it cannot be continued from here (rule plan-mode-delegation)`,
          'delegate a new thread with planMode: true, or consult the project with `ask`',
        );
      }
    }

    const snapshotJson = targetDeps.chatService.getInitialArchitectureConfig(thread.id);
    const lastSessionId = thread.lastSessionId ?? null;
    const turnConfig = this.resolveTurnConfig(input, { snapshotJson, lastSessionId });
    const lock = checkResumeConfigLock({
      snapshotJson,
      lastSessionId,
      model: turnConfig.model,
      architectureConfig: turnConfig.architectureConfig,
      cwd: targetDeps.cwd,
      roots: targetDeps.roots,
      capabilities: targetDeps.capabilities,
    });
    if (lock) {
      const fields = lock.error.violations.map((v) => v.path).join(', ');
      throw new ResumeConfigLockedError(
        `Model, reasoning and filesystem scope are locked for delegated thread '${threadId}''s session. Changed: ${fields}.`,
        'Omit `model` / `effort` to continue on the thread\'s own, or delegate a new thread (omit `threadId`) to run this work with the current config.',
        lock.error.violations,
      );
    }

    return { thread, turnConfig };
  }

  /**
   * 2.1.108 (M46 `lcxa5ufm`, M05 `rwyp2283`) — the delegated turn's model and
   * adapter config, through the server's one resolution path, never from the
   * caller: a new thread takes the call's `model` / `effort` or the server's
   * defaults; a continuation takes the snapshot for an absent value, and an
   * explicit one is compared by the resume guard. Refusals are `VALIDATION`.
   */
  private resolveTurnConfig(
    input: Pick<TransagentRunInput, 'model' | 'effort'>,
    resume: { snapshotJson: string | null; lastSessionId: string | null } | null,
  ): DelegatedTurnConfig {
    const snapshotJson = resume?.snapshotJson ?? null;
    const lastSessionId = resume?.lastSessionId ?? null;
    const model = resolveTurnModel({ requested: input.model, snapshotJson, lastSessionId });
    if (!resume) {
      const notSelectable = checkSelectableModel({ model, snapshotJson: null, lastSessionId: null });
      if (notSelectable) throw new DomainError('VALIDATION', notSelectable.error.message);
    }
    const reasoning = resolveTurnReasoning({ requested: input.effort, model, snapshotJson, lastSessionId });
    if (!reasoning.ok) throw new DomainError('VALIDATION', reasoning.body.error.message);
    return {
      model: model as Model,
      architectureConfig: {
        ...stripClientReasoningFields(this.opts.architectureConfig),
        ...reasoning.config,
      },
    };
  }
}

/** M46 `oyrhae1t`: the artifact column of the thread row after the turn. */
function artifactOf(thread: ChatThread): TransagentArtifact | null {
  if (thread.planPath) return { kind: 'plan', path: thread.planPath };
  if (thread.patchPath) return { kind: 'patch', path: thread.patchPath };
  if (thread.briefPath) return { kind: 'brief', path: thread.briefPath };
  return null;
}

/**
 * Refuses a MISSING artifact (`NOT_FOUND`). Any other read failure (a malformed
 * frontmatter, an I/O error) passes — the file exists, and the turn tolerates
 * the same read failure — unless `strict`, where a domain refusal other than a
 * missing file is `VALIDATION` (the path names a file that is not the kind).
 */
async function assertArtifactExists(
  kind: string,
  path: string,
  read: () => Promise<unknown>,
  strict = false,
): Promise<void> {
  try {
    await read();
  } catch (err) {
    const missing = err instanceof DomainError ? /NOT_FOUND$/.test(err.code) : isFileNotFound(err);
    if (missing) throw new DomainError('NOT_FOUND', `${kind} '${path}' does not exist`);
    if (strict && err instanceof DomainError) {
      throw new DomainError('VALIDATION', `payload path '${path}' is not a ${kind}: ${err.message}`);
    }
  }
}

function isFileNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT';
}
