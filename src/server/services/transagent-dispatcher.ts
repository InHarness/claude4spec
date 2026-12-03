/**
 * 0.1.69 Transagents ("bańki") — TransagentDispatcher.
 *
 * A top-level chat thread delegates a unit of work to a hidden CHILD thread of the
 * same spec via the `runTransagent` MCP tool. The dispatcher:
 *   1. founds a NEW child thread on every call — `parent_thread_id` = the current
 *      thread, `spawned_by_tool_use_id` = this tool_use's id. A spawn takes
 *      `plan_mode` from the call and its binding per `contextType`; a
 *      continuation (0.2.111) is validated, then copies the referenced banka's
 *      binding, plan mode, config snapshot and `last_session_id`, and its turn
 *      resumes that session (unforked) while the referenced row stays untouched,
 *   2. emits `transagent_started` into the PARENT's stream so the parent panel
 *      can nested-live-join the child,
 *   3. runs a full child turn through the shared `runAgentTurn`,
 *   4. emits `transagent_completed` and returns only `{ threadId, summary }` to
 *      the parent LLM's context (the child's full transcript stays hidden).
 *
 * 2.1.18 (M46 `9w7zk9as`, `katalog-operacji-m46` krotność): at most ONE banka is
 * in flight at a time, but a parent turn may call again once the previous call
 * has returned — that is how a series of bubbles is composed (list → one
 * blocking call per queue item → re-list), with no `run_series` operation.
 * One dispatcher serves one parent turn, so `run()` is serialized per instance:
 * a call that arrives while another is still running founds nothing until the
 * previous one has returned. The blocking tool call makes that the normal case;
 * the serialization keeps the invariant even if the SDK ever dispatched two
 * `tool_use(runTransagent)` blocks of one assistant message concurrently.
 *
 * Built per chat request in `agent-turn.ts` with the parent's `model` /
 * `architectureConfig` (the child inherits credentials and the server-driven
 * fields from it) and a `runTurn` callback bound to the same `AgentTurnDeps`
 * (injected to avoid a value-level import cycle with agent-turn.ts).
 *
 * 2.1.108 (M46, mcp-tool `transagent-tools-runtransagent`): the child's MODEL and
 * REASONING LEVEL are never the parent's. A fresh banka runs on the call's
 * `model` / `effort`, or on the server's defaults when omitted; a continuation
 * runs on the referenced banka's turn-1 values, and an explicit value different
 * from them is `RESUME_CONFIG_LOCKED` before any row is founded. Both go through
 * the server's one resolution path (`routes/reasoning.ts`).
 */

import { nanoid } from 'nanoid';
import type { ChatThread } from '../../shared/entities.js';
import type {
  UserInputHandler,
  UserInputRequest,
  UserInputResponse,
} from '@inharness-ai/agent-adapters';
import type {
  ActiveAdapter,
  AgentTurnDeps,
  AgentTurnInput,
  AgentTurnResult,
  Model,
} from '../routes/agent-turn.js';
import { DomainError } from './tags.js';
import { assertPlanModeAvailable } from './context-types/registry.js';
import { checkResumeConfigLock, isSessionInFlight, type ResumeConfigLockError } from '../routes/resume-lock.js';
import { checkSelectableModel } from '../routes/models.js';
import { resolveTurnModel, resolveTurnReasoning, stripClientReasoningFields } from '../routes/reasoning.js';
import type { ReasoningLevel } from '../../core/agent/models.js';

/** The `contextType` values `runTransagent` knows (mcp-tool `transagent-tools-runtransagent`). */
export const TRANSAGENT_CONTEXT_TYPES = ['brief', 'chat', 'patch'] as const;

export type TransagentContextType = (typeof TRANSAGENT_CONTEXT_TYPES)[number];

/**
 * 2.1.88 (M46 `exchr4q9`) — the values the dispatcher accepts in ONE project:
 * its own closed branch set (`brief`, `chat`, `patch` — not a mirror of the
 * registry; the consultation value is left out on purpose) intersected with the
 * project's context type registry. `registry` absent (rigs) = every row, so the
 * whole closed set.
 */
export function admittedTransagentContextTypes(
  registry: readonly string[] | undefined,
): TransagentContextType[] {
  return TRANSAGENT_CONTEXT_TYPES.filter((t) => !registry || registry.includes(t));
}

/**
 * `RESUME_CONFIG_LOCKED` for a banka continuation. `violations` rides along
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

export interface TransagentRunInput {
  parentThreadId: string;
  contextType: TransagentContextType;
  message: string;
  /** Per-contextType binding hints (e.g. `{ fromReleaseName, patchPath, suffix, planPath }`). */
  payload?: Record<string, unknown>;
  /**
   * 0.2.30: open the child banka in plan mode. TOP-LEVEL on purpose, never a
   * `payload` key — the split is "top-level = generic for the thread, `payload`
   * = specific to the context type", and `plan_mode` is a plain `chat_thread`
   * column shared by every context type (the one the UI toggle flips).
   *
   * NOT inherited from the parent thread: omitted ⇒ `false`, exactly like the
   * toggle on a hand-created new thread. Inheriting would be a regression — a
   * `contextType: 'patch'` banka spawned from a plan-mode parent would lose
   * `Write`/`Edit`/`Bash` and could no longer edit the spec, which is the only
   * reason it exists. A caller who wants inheritance passes the flag itself.
   */
  planMode?: boolean;
  /**
   * 0.2.111: resume the SESSION of an existing banka. The call still founds a new
   * child row of the caller, which inherits the banka's binding; the referenced
   * row is untouched.
   */
  threadId?: string;
  /**
   * 2.1.108: model alias of the child's turn. Fresh banka: this value, or the
   * server's default model when omitted — never the parent's. Continuation: omit
   * it; the banka's turn-1 model is used, and a different value is
   * `RESUME_CONFIG_LOCKED`.
   */
  model?: string;
  /**
   * 2.1.108: reasoning level of the child's turn, with the same rules as `model`
   * (the server's default level on a fresh banka, the banka's turn-1 level on a
   * continuation). `off` is refused for an adaptive-only model.
   */
  effort?: ReasoningLevel;
}

/** 2.1.108: the model and adapter config the child turn runs with. */
interface ChildTurnConfig {
  model: Model;
  architectureConfig: Record<string, unknown>;
}

/**
 * 0.2.30: the `chat_thread` columns that are generic across every context type,
 * resolved ONCE from the top-level call fields before the per-context branching
 * and spread verbatim into whichever create call the branch makes. Keeping them
 * in one object is what stops `plan_mode` from being restated (and drifting) in
 * each of the three bindings.
 */
interface GenericThreadColumns {
  parentThreadId: string;
  spawnedByToolUseId: string;
  planMode: boolean;
}

export interface TransagentRunResult {
  threadId: string;
  summary: string;
}

export interface TransagentDispatcherOpts {
  /**
   * Parent turn's model. 2.1.108: NOT inherited by the child — kept only for the
   * callers that build the dispatcher from the parent turn.
   */
  model: Model;
  /**
   * Parent turn's architectureConfig (carries custom_env / credentials and the
   * server-driven preset). 2.1.108: its reasoning fields are dropped for the
   * child, whose level is resolved on its own.
   */
  architectureConfig: Record<string, unknown>;
  /**
   * Resolves the parent's `tool_use(runTransagent)` id (fed race-free by the
   * agent-turn loop). The created child stores it as `spawned_by_tool_use_id`,
   * and it is echoed on `transagent_started`/`_completed` so the parent panel
   * (and F5 reconstruction) can correlate the child with its tool_use block.
   */
  takeToolUseId: () => Promise<string>;
  /** Bound `(input) => runAgentTurn(deps, input)` — injected to avoid an import cycle. */
  runTurn: (input: AgentTurnInput) => Promise<AgentTurnResult>;
  /**
   * 0.2.87 (M46): the parent turn has a human on the other end (it was started with
   * an `onUserInput` handler). Only then does the child get one — elicitation crosses
   * the thread boundary into the PARENT's panel. A headless parent (`/ask`) passes
   * `false`, and its child keeps no handler, exactly like the parent.
   */
  interactive?: boolean;
}

export class TransagentDispatcher {
  /**
   * 2.1.18 (M46): tail of this parent turn's banka chain — settles when the
   * banka in flight (if any) has returned. Never rejects.
   */
  private inFlight: Promise<void> = Promise.resolve();

  constructor(
    private deps: AgentTurnDeps,
    private opts: TransagentDispatcherOpts,
  ) {}

  /**
   * 0.2.87 (M46): elicitation across the thread boundary. A question raised by the
   * child renders in the PARENT's panel — it is emitted on the parent's stream (so
   * the POST client and every live-joiner see it, replay included), persisted as a
   * `user_input_request` row of the parent thread, and parked in `pendingInputs`
   * under its own `requestId`. `POST /api/chat/user-input` answers it by that id,
   * unchanged. The pending entry is bound to the PARENT's request id, so a
   * conscious abort of the parent (`cancelPendingForRequest`) rejects it too.
   *
   * Every relayed id is recorded in `relayed`: the child's own turn end sweeps only
   * its OWN request id, so `run()` cancels whatever the child left unanswered —
   * otherwise a child that times out / errors / is aborted alone would leave a live
   * card in the parent whose answer goes nowhere until the parent turn ends.
   */
  private relayUserInputToParent(
    parentThreadId: string,
    parentAdapter: ActiveAdapter,
    relayed: Set<string>,
  ): UserInputHandler {
    return (request: UserInputRequest): Promise<UserInputResponse> => {
      relayed.add(request.requestId);
      parentAdapter.emit({ type: 'user_input_request', request });
      this.deps.chatService.addMessage(
        parentThreadId,
        'user_input_request',
        JSON.stringify(request),
        null,
        request.requestId,
      );
      return new Promise<UserInputResponse>((resolve, reject) => {
        this.deps.pendingInputs.set(request.requestId, {
          resolve,
          reject,
          requestIdsForRequest: parentAdapter.requestId,
        });
      });
    };
  }

  /**
   * 2.1.18 (M46): one banka in flight at a time, any number of them in a row.
   * The call waits for the previous banka of this parent turn to return before
   * it takes its tool_use id or founds anything, so two bubbles never run side
   * by side, while sequential calls in the same turn (a series) all go through.
   * A previous banka's failure does not stop the next call — whether a series
   * goes on after an `isError` is the parent's decision.
   *
   * ASSUMPTION:dev-0008 — a call arriving while a banka is in flight waits for it
   * rather than being refused; the spec only says it cannot happen by construction.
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
    const { parentThreadId, contextType, message } = input;
    const payload = input.payload ?? {};

    // The parent's tool_use id (race-free via the agent-turn loop). Used as the
    // child's spawned_by_tool_use_id and echoed on the bracketing events.
    const toolUseId = await this.opts.takeToolUseId();

    // 2.1.88 (M46 `exchr4q9`): the dispatcher admits only the intersection of
    // its own closed branch set and the PROJECT's context type registry. A value
    // outside the closed set — any future registry value included — and a value
    // of the set whose row the project registry lacks (its row requires a
    // capability the project has not) are refused in ONE validation step
    // (`VALIDATION` → `INVALID_ARGS`) before anything is founded: no brief file,
    // no child row, no child turn, and never a silent fall into a default branch.
    // The dispatcher reads no capability itself — only the registry
    // (`AgentTurnDeps.contextTypes`; absent in rigs = every row).
    const admitted = admittedTransagentContextTypes(this.deps.contextTypes);
    if (!(admitted as readonly string[]).includes(contextType)) {
      throw new DomainError(
        'VALIDATION',
        `contextType '${String(contextType)}' is not available in this project; expected one of ${admitted.join(', ')}`,
      );
    }

    // 1. Found the child thread. 0.2.111 (M46): EVERY call founds a new row as a
    //    child of the calling thread — a continuation too — so each tool_use owns
    //    exactly one row (its panel shows exactly the work it ordered, and the
    //    caller's abort / delete always cascades to it).
    let child: ChatThread;
    let turnConfig: ChildTurnConfig;
    if (input.threadId) {
      //    Continuation: validated first — every refusal lands BEFORE the INSERT,
      //    so a refused call leaves no row behind. Then the new row takes the
      //    referenced banka's binding, plan mode, config snapshot and session;
      //    `input.payload` and `input.planMode` are ignored, and the referenced
      //    row is only read, never updated.
      const validated = await this.validateContinuation(input, contextType);
      const banka = validated.banka;
      turnConfig = validated.turnConfig;
      child = this.deps.chatService.createContinuationThread(banka.id, {
        parentThreadId,
        spawnedByToolUseId: toolUseId,
      });
    } else {
      // 0.2.90 — the conditional requirement is validated BEFORE branching, in
      // the same step as an out-of-set value: a `patch` call without
      // `payload.patchPath` is refused before any child thread exists, because a
      // child with an empty patch_path would break
      // `context_type='patch' ⇒ patch_path IS NOT NULL`.
      if (contextType === 'patch' && !(typeof payload.patchPath === 'string' && payload.patchPath)) {
        throw new DomainError('VALIDATION', "contextType='patch' requires payload.patchPath");
      }
      // Generic step, before the per-context branching: the columns every
      // context type shares, taken straight from the top-level call fields.
      // `plan_mode` comes from the call ONLY here, on a spawn.
      // 2.1.89 (M46 `20ik4oi7`, M05 `yazwev1g`): for a value with posture
      // `niedostępna`, `planMode: true` is `PLAN_MODE_UNAVAILABLE` — refused here,
      // before the per-context branching founds anything (no brief file, no row).
      assertPlanModeAvailable(contextType, input.planMode);
      // 2.1.108: model and level of a fresh banka — the call's, or the server's
      // defaults; never the parent's. Refused here (`VALIDATION` → `INVALID_ARGS`),
      // before anything is founded.
      turnConfig = this.resolveChildTurnConfig(input, null);
      const generic: GenericThreadColumns = {
        parentThreadId,
        spawnedByToolUseId: toolUseId,
        planMode: input.planMode ?? false,
      };
      child = await this.createChild(contextType, message, payload, generic);
    }

    const parentAdapter = this.deps.activeAdapters.get(parentThreadId);

    // 2. Bracket the child run with events on the PARENT's stream so the parent
    //    panel renders a nested child marker (and a joiner reconstructs it from
    //    the replay buffer — these types are in REPLAY_EVENT_TYPES).
    parentAdapter?.emit({
      type: 'transagent_started',
      childThreadId: child.id,
      toolUseId,
      contextType,
      timestamp: new Date().toISOString(),
    });

    const relayed = new Set<string>();
    try {
      // 3. Run the child turn. The child renders via its own stream entry
      //    (GET /api/chat/stream/:childThreadId), not the parent transport.
      //    runAgentTurn registers activeAdapters[child.id] (with parentThreadId
      //    from the row) so the parent can nested-join — and gives the child its
      //    OWN idle clock (0.2.107). The parent's clock needs nothing from here:
      //    to the library the bubble is an open `runTransagent` tool_use, which
      //    stops the parent's idle clock until its tool_result.
      //    `onEvent` is a no-op — the child's events reach neither the parent's
      //    model context (that gets only `{ threadId, summary }`) nor the
      //    parent's SSE (the panel has its own source).
      const result = await this.opts.runTurn({
        thread: child,
        prompt: message,
        model: turnConfig.model,
        architectureConfig: turnConfig.architectureConfig,
        requestId: nanoid(12),
        consoleObserver: null,
        onEvent: () => {},
        ...(this.opts.interactive && parentAdapter
          ? { onUserInput: this.relayUserInputToParent(parentThreadId, parentAdapter, relayed) }
          : {}),
      });

      // 4. Completion — return only the summary to the parent LLM's context.
      parentAdapter?.emit({
        type: 'transagent_completed',
        childThreadId: child.id,
        toolUseId,
        status: 'completed',
        // 0.2.87 (M46): the completion marker carries the same summary the parent LLM gets.
        summary: result.answer,
        timestamp: new Date().toISOString(),
      });
      return { threadId: child.id, summary: result.answer };
    } catch (err) {
      // Child failure collapses upward as the parent's tool_result isError
      // (handled by the MCP wrapper), and the parent's turn carries on. That
      // includes a child stopped by its OWN idle clock (`IDLE_TIMEOUT`), which
      // `runAgentTurn` has already mapped from `AdapterIdleTimeoutError`.
      // Still bracket-close the panel.
      parentAdapter?.emit({
        type: 'transagent_completed',
        childThreadId: child.id,
        toolUseId,
        status: 'error',
        timestamp: new Date().toISOString(),
      });
      throw err;
    } finally {
      if (parentAdapter) this.cancelRelayedInputs(relayed, parentAdapter);
    }
  }

  /**
   * Rejects the child's still-unanswered relayed questions and marks them resolved in
   * the parent's replay buffer, so neither a live-joiner nor F5 renders a dead card.
   * Mirrors `cancelPendingForRequest` for ids rather than a request id (not imported:
   * a value import of `agent-turn.ts` would close the cycle `runTurn` is injected to avoid).
   */
  private cancelRelayedInputs(relayed: Set<string>, parentAdapter: ActiveAdapter): void {
    for (const inputId of relayed) {
      const pending = this.deps.pendingInputs.get(inputId);
      if (!pending) continue;
      this.deps.pendingInputs.delete(inputId);
      pending.reject(new Error('child turn ended'));
      const events = parentAdapter.replay?.events ?? [];
      for (let i = 0; i < events.length; i++) {
        const current = events[i];
        if (current?.type !== 'user_input_request') continue;
        if ((current as { request?: { requestId?: string } }).request?.requestId !== inputId) continue;
        events[i] = { ...current, resolved: true, response: null };
      }
    }
  }

  /**
   * 0.2.111 (M46): the checks a continuation must pass before its row is founded,
   * IN THIS ORDER — the first mismatch refuses the call and no `chat_thread` row
   * is created:
   *   1. `threadId` exists (`NOT_FOUND`) and names a child row, not a top-level
   *      thread (`VALIDATION` → `INVALID_ARGS`): a top-level thread carries no
   *      banka binding, and taking over its session as a hidden child would pull
   *      the user's conversation out of every list. Whose child it is does NOT
   *      matter — a banka born in another top-level thread of this spec can be
   *      continued; the new row gets the caller as its parent regardless.
   *      2.1.114 (M05 `2wvhusb1`): the child row must be a banka by its marker —
   *      a workflow sub-thread is refused the same way (`VALIDATION`).
   *   2. `contextType` equals the banka's (`VALIDATION`) — a continuation cannot
   *      switch the binding.
   *   3. the banka's brief / patch file still exists (`NOT_FOUND`). A dangling
   *      `plan_path` passes: a plan degrades gracefully.
   *   4. no row in flight is resuming this banka's session (`STREAM_IN_PROGRESS`),
   *      read from the live-adapter registry. Not queued: a queue would eat the
   *      parent's idle-clock margin.
   *   5. the turn's config matches the banka's snapshot (`RESUME_CONFIG_LOCKED`) —
   *      the third entry point of the shared resume guard. 2.1.108: the turn's
   *      model and level are the call's explicit `model` / `effort`, else the
   *      banka's turn-1 values — so only an explicit different value is refused.
   */
  private async validateContinuation(
    input: TransagentRunInput,
    contextType: TransagentContextType,
  ): Promise<{ banka: ChatThread; turnConfig: ChildTurnConfig }> {
    const threadId = input.threadId as string;
    const banka = this.deps.chatService.getThreadMeta(threadId);
    if (!banka) throw new DomainError('NOT_FOUND', `banka thread '${threadId}' not found`);
    if (!banka.parentThreadId) {
      throw new DomainError(
        'VALIDATION',
        `thread '${threadId}' is a top-level thread, not a banka — only a child thread can be continued`,
      );
    }
    // M46 / M05 (`2wvhusb1`): a child row is a banka only by its marker
    // (`spawned_by_tool_use_id`). A workflow sub-thread (`workflow_step_pin`) —
    // or a row carrying neither or both markers — is no banka: its session
    // belongs to a workflow step, not to a transagent call.
    const childKind = this.deps.chatService.getChildThreadKind(threadId);
    if (childKind !== 'banka') {
      throw new DomainError(
        'VALIDATION',
        childKind === 'workflow-subthread'
          ? `thread '${threadId}' is a workflow sub-thread, not a banka — only a banka can be continued`
          : `thread '${threadId}' is not a banka — only a banka can be continued`,
      );
    }

    if (banka.contextType !== contextType) {
      throw new DomainError(
        'VALIDATION',
        `contextType '${contextType}' does not match banka '${threadId}' (context type '${banka.contextType}') — a continuation cannot switch the binding`,
      );
    }

    if (banka.contextType === 'brief' && banka.briefPath) {
      await this.assertArtifactExists('brief', banka.briefPath, () =>
        this.deps.briefService.getBrief(banka.briefPath as string),
      );
    }
    if (banka.contextType === 'patch' && banka.patchPath) {
      await this.assertArtifactExists('patch', banka.patchPath, () =>
        this.deps.patchService.getPatch(banka.patchPath as string),
      );
    }

    if (isSessionInFlight(this.deps.activeAdapters, banka.id, banka.lastSessionId)) {
      throw new DomainError(
        'STREAM_IN_PROGRESS',
        `banka '${threadId}' has a turn in flight on its session — wait for it to finish; the call is not queued`,
      );
    }

    const snapshotJson = this.deps.chatService.getInitialArchitectureConfig(banka.id);
    const lastSessionId = banka.lastSessionId ?? null;
    const turnConfig = this.resolveChildTurnConfig(input, { snapshotJson, lastSessionId });
    const lock = checkResumeConfigLock({
      snapshotJson,
      lastSessionId,
      model: turnConfig.model,
      architectureConfig: turnConfig.architectureConfig,
      cwd: this.deps.cwd,
      roots: this.deps.roots,
      capabilities: this.deps.capabilities,
    });
    if (lock) {
      const fields = lock.error.violations.map((v) => v.path).join(', ');
      throw new ResumeConfigLockedError(
        // Not `lock.error.message`: that text tells a human to "start a new
        // conversation"; the agent's remedy is the hint below.
        `Model, reasoning and filesystem scope are locked for banka '${threadId}''s session. Changed: ${fields}.`,
        'Spawn a fresh banka (omit `threadId`) to run this work with the current config.',
        lock.error.violations,
      );
    }

    return { banka, turnConfig };
  }

  /**
   * 2.1.108 (M46, M05 `rwyp2283`) — the child turn's model and adapter config,
   * through the server's one resolution path, never from the parent:
   *
   * - fresh banka (`resume` null): the call's `model`, else `DEFAULT_MODEL`,
   *   checked against the selectable list; the call's `effort`, else
   *   `DEFAULT_EFFORT`, mapped by the shared recipe (`off` refused for an
   *   adaptive-only model);
   * - continuation: an absent value is the banka's turn-1 value from its
   *   snapshot; an explicit one is taken as given and the resume guard compares
   *   it. The selectable check is not repeated here — the turn-1 model is what
   *   the session runs on, and an explicit other model is refused by the guard.
   *
   * The parent's architectureConfig contributes everything except its reasoning
   * fields (credentials, preset, environment). Refusals are `VALIDATION`.
   */
  private resolveChildTurnConfig(
    input: Pick<TransagentRunInput, 'model' | 'effort'>,
    resume: { snapshotJson: string | null; lastSessionId: string | null } | null,
  ): ChildTurnConfig {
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

  /**
   * Refuses only a MISSING file. Any other read failure (a malformed frontmatter, an
   * I/O error) passes: the file exists, and `runAgentTurn` tolerates the same read
   * failure (it warns and runs without the snapshot) — an existence check must not
   * turn it into an undocumented refusal code.
   */
  private async assertArtifactExists(
    kind: 'brief' | 'patch',
    path: string,
    read: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await read();
    } catch (err) {
      // 2.1.13: a brief read answers `BRIEF_NOT_FOUND` (its catalog rows' code);
      // a patch read still answers the generic `NOT_FOUND`.
      const missing =
        err instanceof DomainError ? err.code === 'NOT_FOUND' || err.code === 'BRIEF_NOT_FOUND' : isFileNotFound(err);
      if (missing) {
        throw new DomainError('NOT_FOUND', `the banka's ${kind} '${path}' no longer exists`);
      }
    }
  }

  /**
   * Context-type registry: how to materialize a child thread per `contextType`.
   *   - brief → create a brief file against the current state (an OPEN `to` end:
   *     to_release:null, from=payload.fromReleaseName ?? latest) then a child
   *     brief thread. The channel is reserved for that window shape, which is
   *     described by the window itself — there is no provenance label to set.
   *   - patch → child patch thread (requires payload.patchPath).
   *   - chat  → plain child chat thread, optionally already attached to an
   *     EXISTING plan (payload.planPath); omitted ⇒ plan_path NULL and the
   *     child creates its own plan on its first `update_plan`.
   *
   * Each branch spreads `generic` (parent_thread_id, spawned_by_tool_use_id,
   * plan_mode) and adds ONLY its own binding fields — the generic columns are
   * decided by the caller, once, for all three.
   */
  private async createChild(
    contextType: TransagentContextType,
    message: string,
    payload: Record<string, unknown>,
    generic: GenericThreadColumns,
  ): Promise<ChatThread> {
    if (contextType === 'brief') {
      // `createBrief` expands an OMITTED `fromReleaseName` to the latest release
      // — no need to resolve it here too. It must stay `undefined` and not
      // `null`: `null` is a different window (open at the start), and with
      // `to: null` it would be no window at all → VALIDATION.
      const fromReleaseName =
        typeof payload.fromReleaseName === 'string' ? payload.fromReleaseName : undefined;
      const suffix = typeof payload.suffix === 'string' ? payload.suffix : undefined;
      const content = typeof payload.content === 'string' ? payload.content : undefined;
      const { briefPath } = await this.deps.briefService.createBrief({
        fromReleaseName,
        toReleaseName: null,
        content,
        suffix,
      });
      const { threadId } = this.deps.briefService.createThreadForBrief({
        path: briefPath,
        ...generic,
      });
      const child = this.deps.chatService.getThreadMeta(threadId);
      if (!child) throw new DomainError('INTERNAL', 'child brief thread disappeared after create');
      return child;
    }

    if (contextType === 'patch') {
      const patchPath = typeof payload.patchPath === 'string' ? payload.patchPath : null;
      if (!patchPath) {
        throw new DomainError('VALIDATION', "contextType='patch' requires payload.patchPath");
      }
      return this.deps.chatService.createThread(`Transagent: ${patchPath}`, {
        contextType: 'patch',
        patchPath,
        ...generic,
      });
    }

    // chat — plain child thread; title seeded from the message.
    const planPath = await this.resolveChatPlanPath(payload);
    const title = message.slice(0, 60) + (message.length > 60 ? '...' : '');
    return this.deps.chatService.createThread(title || 'Transagent', {
      contextType: 'chat',
      ...(planPath !== null ? { planPath } : {}),
      ...generic,
    });
  }

  /**
   * `contextType='chat'`'s only payload key: the plan the child starts attached
   * to. Three outcomes, and the two refusals are the point of it existing —
   * `payload` is typed `z.record(z.string(), z.unknown())` at the tool boundary,
   * so nothing upstream rejects a malformed or dangling key and a silently
   * dropped `planPath` is exactly the bug this replaced (the child looked as if
   * the parent had never named a plan).
   *
   *   - key absent (or explicitly null) → `null`: nothing is passed to
   *     `createThread`, `plan_path` stays NULL, and the child upserts its own
   *     plan. This is the default path and must not change.
   *   - key present but not a string → `VALIDATION`.
   *   - key present as a string → validated through the ONE shared gate,
   *     {@link PlanService.assertPlanExists}, so this and
   *     `POST /api/plans/:planId/create-thread` cannot disagree about what
   *     counts as a plan. A dangling path is `VALIDATION`, never an attach.
   *
   * Every refusal is raised HERE, before any thread is created, so a bad path
   * leaves no orphan child behind. `VALIDATION` is the repo-wide service code;
   * the MCP wrapper renames it to this tool's documented `INVALID_ARGS`.
   */
  private async resolveChatPlanPath(payload: Record<string, unknown>): Promise<string | null> {
    const raw = payload.planPath;
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new DomainError('VALIDATION', 'payload.planPath must be a non-empty string');
    }
    try {
      await this.deps.planService.assertPlanExists(raw);
    } catch (err) {
      if (err instanceof DomainError) {
        throw new DomainError(
          'VALIDATION',
          `payload.planPath '${raw}' is not an existing plan: ${err.message}`,
        );
      }
      throw err;
    }
    return raw;
  }
}

function isFileNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT';
}
