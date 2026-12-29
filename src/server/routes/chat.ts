import { Router, type Response } from 'express';
import { restError } from '../operations/envelope.js';
import { httpStatusForCode, STATUS_FOR_TURN_ERROR } from '../operations/error-codes.js';
import { AgentTurnError } from '../../shared/agent-turn.js';
import { assertKnownContextType } from '../services/chat-context.js';
import {
  PLAN_MODE_UNAVAILABLE,
  assertPlanModeAvailable,
  defaultRowOf,
  planPostureOf,
  rowRestoredTools,
  rowsOfRegistry,
} from '../services/context-types/registry.js';
import { CLAUDE_CODE_TASK_TRACKING_TOOLS } from '@inharness-ai/agent-adapters/claude-code';
import { toolGatingProbeOptions } from '../services/agent-tool-posture.js';
import { resolveAgentExecutionScope } from '../services/agent-execution-scope.js';
import { nanoid } from 'nanoid';
import {
  architectureCapabilities,
  createConsoleObserver,
  getSessionResumeConstraints,
  probeToolGating,
  PLAN_MODE_DENY_GROUPS,
  type StreamObserver,
  type UserInputRequest,
  type UserInputResponse,
} from '@inharness-ai/agent-adapters';
import { readConfig } from '../config.js';
import type { Annotation } from '../../shared/entities.js';
import { DomainError } from '../services/tags.js';
import { QUEUE_LIMIT } from '../services/chat.js';
import {
  abortChildTurns,
  cancelPendingForRequest,
  markUserInputResolvedInReplay,
  emitUserInputResolved,
  runAgentTurn,
  stopThreadTurn,
  type ActiveAdapter,
  type AgentTurnDeps,
} from './agent-turn.js';
import { checkResumeConfigLock, isSessionInFlight } from './resume-lock.js';
import { checkSelectableModel, describeModels, type Model } from './models.js';
import { DEFAULT_EFFORT, DEFAULT_MODEL } from '../../core/agent/models.js';
import { resolveTurnModel, resolveTurnReasoning, stripClientReasoningFields } from './reasoning.js';

/**
 * The dev console observer handed to a chat turn; `null` outside dev.
 *
 * `showAdapterReady: false`: the library's own rendering of `adapter_ready`
 * prints the raw `sdkConfig` (host env included). The turn loop already logs
 * `[agent] adapter ready` in every mode through the app's allow-list
 * projection, so no deny-list (`sdkConfigExclude`) is kept here on purpose.
 */
export function buildConsoleObserver(mode: AgentTurnDeps['mode']): StreamObserver | null {
  if (mode !== 'dev') return null;
  return createConsoleObserver({
    thinking: true,
    subagents: true,
    usage: true,
    showAdapterReady: false,
    toolResultMaxLen: 20000,
  });
}

export function chatRouter(deps: AgentTurnDeps): Router {
  const router = Router();
  // M31: per-project registries arrive via agentDeps (one pair per context).
  const { activeAdapters, pendingInputs } = deps;

  // Clear a thread's queue and broadcast `queue_cleared` to live-join clients.
  // The aborting client reads `clearedTexts` from the response (its own SSE is
  // closing) and restores the texts into the composer (D4).
  const clearThreadQueue = (active: ActiveAdapter, threadId: string): string[] => {
    const clearedTexts = deps.chatService.clearQueued(threadId);
    if (clearedTexts.length > 0) active.emit({ type: 'queue_cleared', texts: clearedTexts });
    return clearedTexts;
  };

  /**
   * Last gate before a buffered event goes out to a joining client.
   *
   * A `user_input_request` is answerable only while its `pendingInputs` entry
   * lives, and that map is in-memory: after a server restart, an abort, or a
   * rejected promise, NOTHING behind the question is still listening. Replaying
   * such an event unannotated hands the client an interactive card that hides
   * the composer and answers `404` on submit.
   *
   * `markUserInputResolvedInReplay` annotates the buffer at each resolution
   * site; this check is the backstop that does not depend on every one of those
   * sites having remembered to. Live-and-still-answerable requests pass through
   * untouched — a joiner SHOULD be able to answer those.
   */
  const toReplayWireEvent = (ev: unknown): unknown => {
    const event = ev as { type: string; request?: { requestId?: string }; resolved?: boolean };
    if (event.type !== 'user_input_request') return ev;
    const inputRequestId = event.request?.requestId;
    if (inputRequestId && pendingInputs.has(inputRequestId)) return ev;
    if (event.resolved) return ev;
    return { ...(ev as object), resolved: true, response: null };
  };

  // 0.1.69 Transagents: a CONSCIOUS abort cascades to children — the shared
  // `abortChildTurns` (agent-turn.ts), also used when the idle clock ends a turn.
  const cascadeAbortChildren = (abortedThreadId: string): void =>
    abortChildTurns(activeAdapters, pendingInputs, abortedThreadId);

  const consoleObserver = buildConsoleObserver(deps.mode);

  // claude4spec eksponuje wylacznie architekture `claude-code` (lokalny CLI, sesja subskrypcyjna).
  // Endpoint przeniesiony z /api/config (kolizja z M01 app config) na /api/chat/config.
  /**
   * 2.2.41 (M05 `bm9htlri`): the plan preset asked of the probe the way a turn
   * asks it — under the project's soft file scope (its deny-list is never empty)
   * and with the `autoApproveTools` a turn of the project's default value hands
   * the adapter (task-tracking core + that row's restorations; MCP prefixes play
   * no part in the built-in gating).
   */
  const planModeEnforceable = (): boolean => {
    const scope = resolveAgentExecutionScope({ cwd: deps.cwd, roots: deps.roots, capabilities: deps.capabilities });
    const defaultRow = defaultRowOf(rowsOfRegistry(deps.contextTypes));
    const options = toolGatingProbeOptions({
      allowedPaths: scope.allowedPaths,
      disallowedPaths: scope.disallowedPaths,
      autoApproveTools: [...new Set<string>([...CLAUDE_CODE_TASK_TRACKING_TOOLS, ...rowRestoredTools(defaultRow)])],
    });
    return probeToolGating('claude-code', PLAN_MODE_DENY_GROUPS, options).every((report) => report.enforceable);
  };

  router.get('/config', (_req, res) => {
    res.json({
      architectures: {
        'claude-code': {
          /**
           * 0.2.108 — the selectable list as a server contract, with the metadata the
           * alias alone does not carry: `resolvedId` (from `resolveModel`), `adaptive`
           * (membership of the RESOLVED id in `ADAPTIVE_THINKING_ONLY`) and
           * `contextWindow` (the usage badge's denominator). Narrowed and ordered here,
           * not in the picker, so every consumer sees one list; the client renders it
           * as received and infers nothing from an alias name.
           *
           * Served rather than imported by the client because the package's main
           * entry pulls `fs/promises` / `os` / `path` — the client imports TYPES only.
           */
          models: describeModels(),
          default: DEFAULT_MODEL,
        },
      },
      defaultArchitecture: 'claude-code',
      // 2.1.108 (M05 `rwyp2283`, dto `chat-config-response`): the default reasoning level
      // — the thinking control's initial choice in a new thread. Served for the same
      // reason the model list is: the client keeps no copy of the default.
      defaultEffort: DEFAULT_EFFORT,
      // M05 session-lock: fields frozen for the lifetime of a session. Sourced from the
      // adapter helper so the UI lock is NOT hardcoded — new immutable fields in the package
      // propagate automatically. Server-side because the package's main entry pulls the agent
      // runtime (not browser-safe), so the client reads the declared list from here.
      sessionResumeConstraints: getSessionResumeConstraints('claude-code'),
      /**
       * 0.2.50 — can plan mode actually be ENFORCED here?
       *
       * `planMode` is the library's preset taking away `file-write` + `shell`
       * (`PLAN_MODE_DENY_GROUPS`), handed to the adapter on its own next to the
       * turn's `keepToolGroups`, and a group that the architecture cannot enforce
       * makes the turn refuse to start (`TOOL_POLICY_REFUSED`). Offering the toggle in that case would
       * hand the user a switch whose only effect is to break their next turn, so
       * the client renders it unavailable instead.
       *
       * Server-side for the same reason as `sessionResumeConstraints` above: the
       * package's main entry pulls the agent runtime and is not browser-safe.
       *
       * On `claude-code` this is always true — every tool group is enforceable,
       * though only at `soft` strength (a model-behaviour gate, not a sandbox).
       */
      planModeEnforceable: planModeEnforceable(),
      /**
       * The plan posture of the project's default value — what a first message
       * (no thread yet) is founded in. The composer reads it before a thread
       * exists, so a project whose default value has no plan mode
       * (`code_reader`) never offers the toggle only to get 400
       * PLAN_MODE_UNAVAILABLE back.
       */
      defaultPlanPosture: planPostureOf(defaultRowOf(rowsOfRegistry(deps.contextTypes))),
    });
  });

  router.post('/', async (req, res, next) => {
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : '';
      const threadId = typeof req.body?.threadId === 'string' ? req.body.threadId : undefined;
      // 2.1.108 (M05 `rwyp2283`, `ganrww5i`): the model is resolved by the server —
      // asked-for, else the turn-1 model on a resuming turn, else `DEFAULT_MODEL` on the
      // first turn. Validated against the selectable list below, before dispatch.
      const existingThread = threadId ? deps.chatService.getThreadMeta(threadId) : undefined;
      // M05 (`hnlgssmw`): a `workflow` thread has no turns — refused before a
      // stream opens, a flag is written or anything else is resolved.
      if (existingThread?.kind === 'workflow') return refuseWorkflowThread(res, existingThread.id);
      const snapshotJson = existingThread
        ? deps.chatService.getInitialArchitectureConfig(existingThread.id)
        : null;
      const model = resolveTurnModel({
        requested: req.body?.model,
        snapshotJson,
        lastSessionId: existingThread?.lastSessionId ?? null,
      });
      const currentPage = typeof req.body?.currentPage === 'string' ? req.body.currentPage : null;
      const currentPageRootId =
        typeof req.body?.currentPageRootId === 'string' ? req.body.currentPageRootId : null;
      const annotations = Array.isArray(req.body?.annotations) ? (req.body.annotations as Annotation[]) : [];
      // M05 / M01 `c0nf1g4a`: `claude_usePreset` jest server-driven (per-query read
      // `.claude4spec/config.json` → `agent.claudeUsePreset`, brak pola = `false` od 0.2.112).
      // 2.1.108 (M05 `72e4sljl`): pola reasoningu (`claude_thinking`, `claude_thinking_budget`,
      // `claude_effort`) NIE przychodza juz z body — klient przysyla poziom w `effort`, a
      // serwer mapuje go jednym przepisem wspolnym z `POST /api/threads/:id/ask`. Pozostale
      // pola `architectureConfig` z UI — merge, serwer wygrywa na presecie i env.
      const clientArchitectureConfig =
        req.body?.architectureConfig && typeof req.body.architectureConfig === 'object'
          ? (req.body.architectureConfig as Record<string, unknown>)
          : {};
      // The level-mapped fields are added below, once the model is known selectable.
      const architectureConfig: Record<string, unknown> = {
        ...stripClientReasoningFields(clientArchitectureConfig),
        claude_usePreset: readConfig(deps.cwd).agent.claudeUsePreset,
      };
      // M05 0.1.62: own ANTHROPIC API key. When set, decrypt and inject per-turn into
      // `custom_env` — the SDK gives `ANTHROPIC_API_KEY` precedence over the local OAuth,
      // so no toggle is needed. No row ⇒ no injection ⇒ local Claude Code login (unchanged).
      // Per-turn, no `process.env` mutation. `custom_env` is NOT in RESUME_CONFIG_LOCKED,
      // so it also applies on resumed turns.
      let credential: { apiKey: string } | null;
      try {
        credential = await deps.agentCredentialService.getDecrypted();
      } catch (err) {
        // 0.2.87: keyring decrypt failure → 503 AGENT_UNAVAILABLE, answered before SSE opens.
        if (err instanceof AgentTurnError) {
          return res
            .status(STATUS_FOR_TURN_ERROR[err.code] ?? 500)
            .json({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
      if (credential) {
        const existingEnv =
          clientArchitectureConfig.custom_env && typeof clientArchitectureConfig.custom_env === 'object'
            ? (clientArchitectureConfig.custom_env as Record<string, unknown>)
            : {};
        architectureConfig.custom_env = { ...existingEnv, ANTHROPIC_API_KEY: credential.apiKey };
      }
      const planModeArg =
        typeof req.body?.planMode === 'boolean' ? (req.body.planMode as boolean) : undefined;

      if (annotations.length > 10) return res.status(400).json({ error: { code: 'VALIDATION', message: 'max 10 annotations' } });
      for (const a of annotations) {
        if (typeof a.text !== 'string' || a.text.length > 2000) return res.status(400).json({ error: { code: 'VALIDATION', message: 'annotation text too long (max 2000)' } });
        if (a.comment && a.comment.length > 1000) return res.status(400).json({ error: { code: 'VALIDATION', message: 'annotation comment too long (max 1000)' } });
      }
      if (!prompt.trim() && annotations.length === 0) {
        return res.status(400).json({ error: { code: 'VALIDATION', message: 'prompt or annotations required' } });
      }

      // 0.2.108: the selectable list is enforced — a model outside it (asked for, or
      // pinned by the turn-1 snapshot) is a 400 before dispatch, not a silent fallback.
      // Checked BEFORE a thread is created, so a refused request leaves no empty thread.
      const notSelectable = checkSelectableModel({
        model,
        snapshotJson,
        lastSessionId: existingThread?.lastSessionId ?? null,
      });
      if (notSelectable) return res.status(400).json(notSelectable);

      // 2.1.108 (M05 `rwyp2283`): `effort` from the one set of levels; `off` for an
      // adaptive-only model is a 400 before dispatch — and before a thread is created,
      // so a refused request leaves nothing behind. The level is mapped onto the adapter
      // fields by the recipe shared with `POST /api/threads/:id/ask` (M05 `72e4sljl`);
      // absent → `medium` on the first turn, the turn-1 fields on a resuming turn
      // (M05 `ganrww5i`). The server-driven preset and env stay as merged above.
      const reasoning = resolveTurnReasoning({
        requested: req.body?.effort,
        model,
        snapshotJson,
        lastSessionId: existingThread?.lastSessionId ?? null,
      });
      if (!reasoning.ok) return res.status(400).json(reasoning.body);
      Object.assign(architectureConfig, reasoning.config);

      // 2.1.89 (M05 `yazwev1g`, dto `chat-request` `planMode`): in a thread of a value
      // with posture `niedostępna` (an existing one, or the `domyślny` value a new
      // thread would get), `planMode: true` is `400 PLAN_MODE_UNAVAILABLE` — before a
      // thread is created, the flag is written or the turn starts.
      try {
        assertPlanModeAvailable(
          existingThread?.contextType ?? defaultRowOf(rowsOfRegistry(deps.contextTypes)).value,
          planModeArg,
        );
      } catch (err) {
        if (err instanceof DomainError && err.code === PLAN_MODE_UNAVAILABLE) {
          return res.status(httpStatusForCode(PLAN_MODE_UNAVAILABLE)).json(restError(err.code, err.message, err.hint));
        }
        throw err;
      }

      // 2.1.88 (M53 `m05seedthr`, M44 `zvy49ysg`): a thread the UI opens without a
      // type — a plain new conversation, a seeded thread (`startSeededThread`) — is
      // founded with the PROJECT registry's `Wejście: domyślny` value.
      let thread =
        existingThread ??
        deps.chatService.createThread(null, { contextType: defaultRowOf(rowsOfRegistry(deps.contextTypes)).value });
      // 0.2.87 (M44): an unknown discriminator is an application error, before anything runs.
      assertKnownContextType(thread);

      if (planModeArg !== undefined && planModeArg !== thread.planMode) {
        thread = deps.chatService.updateThreadSettings(thread.id, { planMode: planModeArg });
      }

      // M05 session-lock: model, reasoning i (0.2.8) zakres FS sa immutable na turze
      // wznawiajacej. Backstop dla nie-UI konsumentow i wyscigu (zmiana modelu miedzy
      // fetchem a sendem). MUSI byc przed `setupSse` (po flush naglowkow SSE nie
      // ustawimy juz statusu 409). Wspolny helper z `POST /api/threads/:id/ask`.
      const resumeLock = checkResumeConfigLock({
        snapshotJson,
        lastSessionId: thread.lastSessionId,
        model,
        architectureConfig,
        cwd: deps.cwd,
        roots: deps.roots,
        capabilities: deps.capabilities,
      });
      if (resumeLock) return res.status(409).json(resumeLock);

      // One-stream-per-thread guard. Klient powinien dolaczyc przez GET /api/chat/stream/:threadId
      // albo abortowac poprzedni stream przez POST /api/chat/abort.
      // 0.2.111: per SESSION — a banka continuation row may be resuming this row's session.
      if (isSessionInFlight(activeAdapters, thread.id, thread.lastSessionId)) {
        // 0.2.15: status and shape from the shared table, not a literal here.
        // `STREAM_IN_PROGRESS` is the turn family's concurrency guard — stateful
        // where page/plan writes are hash-based — and a second turn on a live
        // thread is REJECTED rather than queued.
        return res
          .status(httpStatusForCode('STREAM_IN_PROGRESS'))
          .json(
            restError(
              'STREAM_IN_PROGRESS',
              'Thread already streaming',
              'join the running turn over the resume stream, or abort it first with POST /api/chat/abort/:threadId',
            ),
          );
      }

      setupSse(res);
      // clientGone flag: po `res.on('close')` (np. switch wątku → disconnect SSE)
      // przestajemy pisać do res, ale `runAgentTurn` leci dalej — adapter dożywa
      // do końca, eventy persystują w DB, a kolejny GET resume po powrocie na
      // wątek znajdzie aktywny `activeAdapters[threadId]`.
      let clientGone = false;
      const send = (event: string, data: unknown) => {
        if (clientGone || res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${event}\n`);
          res.write(`data: ${JSON.stringify(data)}\n\n`);
        } catch {
          clientGone = true;
        }
      };
      const heartbeat = startHeartbeat(res, () => clientGone);
      // `res.on('close')` (NIE req) — canonical pattern z agent-chat/server/handler.ts.
      res.on('close', () => {
        clientGone = true;
        clearInterval(heartbeat);
      });

      const requestId = nanoid(12);
      const turnThread = thread;
      const onUserInput = (uinput: UserInputRequest): Promise<UserInputResponse> => {
        send('user_input_request', { type: 'user_input_request', request: uinput });
        deps.chatService.addMessage(
          turnThread.id,
          'user_input_request',
          JSON.stringify(uinput),
          null,
          uinput.requestId,
        );
        const pendingPromise = new Promise<UserInputResponse>((resolve, reject) => {
          pendingInputs.set(uinput.requestId, {
            resolve,
            reject,
            requestIdsForRequest: requestId,
          });
        });
        // M05 (`1ia670sq`, `7jn1p21d`): writing the agent's question settles the
        // turn, though it still lives — the thread watched from afar turns unread.
        try {
          deps.chatService.settleTurn(turnThread.id);
        } catch (settleErr) {
          console.error('[chat] settleTurn on agent question failed', settleErr);
        }
        return pendingPromise;
      };

      try {
        await runAgentTurn(deps, {
          thread: turnThread,
          prompt,
          annotations,
          model: model as Model, // selectable — checked by `checkSelectableModel` above
          currentPage,
          currentPageRootId,
          architectureConfig,
          requestId,
          consoleObserver,
          // Transport SSE — `runAgentTurn` zasila tez emitter dla GET /stream/:threadId.
          onEvent: (event) => send(event.type, event),
          onUserInput,
        });
      } catch {
        // `runAgentTurn` juz wyemitowalo SSE `event: error` — nie propagujemy
        // dalej (response jest SSE; errorHandler probowalby pisac JSON).
      } finally {
        clearInterval(heartbeat);
        if (!res.writableEnded) {
          try {
            res.end();
          } catch {
            // socket already torn down by client disconnect — ignore
          }
        }
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/abort', (req, res) => {
    const requestId = req.body?.requestId;
    if (typeof requestId !== 'string') return res.status(400).json({ error: { code: 'VALIDATION', message: 'requestId required' } });
    // activeAdapters jest keyed by threadId, wiec szukamy wartosci z matching requestId.
    let found: ActiveAdapter | null = null;
    let foundThreadId: string | null = null;
    for (const [tid, entry] of activeAdapters.entries()) {
      if (entry.requestId === requestId) {
        found = entry;
        foundThreadId = tid;
        break;
      }
    }
    if (!found || !foundThreadId) return res.json({ data: { aborted: false }, clearedTexts: [] });
    cancelPendingForRequest(pendingInputs, requestId, activeAdapters);
    found.adapter.abort();
    cascadeAbortChildren(foundThreadId);
    res.json({ data: { aborted: true }, clearedTexts: clearThreadQueue(found, foundThreadId) });
  });

  /**
   * Abort per threadId — used when the client joined only over resume-SSE and
   * has no requestId. There is exactly one active turn per threadId.
   *
   * 0.2.13 — the catalog's `abort_turn` operation, addressed BY THREAD rather
   * than by request. Reachability from outside is REQUIRED rather than a
   * convenience, because `ask` blocks its caller: without it, a caller whose
   * turn overruns its timeout has no way out. A CLI caller, an external
   * orchestrator and a resume-SSE client all hold a `threadId` from the start
   * response and nothing else.
   *
   * Two outcomes that used to be one. Both answered `{ aborted: false }`:
   *
   *   - the thread exists and simply has no turn running — an IDEMPOTENT no-op,
   *     which is the contract (aborting twice must not be an error);
   *   - the thread does not exist at all — a caller bug, and reporting it as a
   *     successful no-op meant a typo'd id looked like a completed abort.
   *
   * Now the second is `404 THREAD_NOT_FOUND` and the first is unchanged.
   *
   * The `requestId`-addressed variant above is deliberately left alone: it
   * searches the live adapter map by a value that only exists WHILE a turn runs,
   * so it has no thread to have found or not found.
   */
  router.post('/abort/:threadId', (req, res, next) => {
    try {
      const { threadId } = req.params;
      /**
       * The live adapter is consulted FIRST, and the thread row only after.
       *
       * Order matters here in a way that is easy to get backwards. `activeAdapters`
       * and `chat_thread` can disagree: `DELETE /api/threads/:id` removes the row
       * without touching the adapter map or aborting anything, so a turn can still
       * be streaming — and still writing to the specification — for a thread that
       * no longer exists. Checking the row first would answer that request
       * `404 THREAD_NOT_FOUND` and leave the orphaned turn running with no kill
       * switch at all, since a resume-SSE or CLI caller holds only a threadId and
       * cannot reach the requestId-addressed variant.
       *
       * So: if something is running under this id, stop it, whatever the database
       * thinks. The row lookup exists only to tell the two NON-aborting outcomes
       * apart.
       */
      const stopped = stopThreadTurn(activeAdapters, pendingInputs, deps.chatService, threadId);
      if (stopped) return res.json({ data: { aborted: true }, clearedTexts: stopped.clearedTexts });
      // Nothing running. Now the two outcomes that used to be one: a thread that
      // exists and is simply idle (idempotent no-op) versus one that never did
      // (a caller bug, which reporting as success made invisible).
      const meta = deps.chatService.getThreadMeta(threadId);
      if (!meta) {
        throw new DomainError('THREAD_NOT_FOUND', `thread '${threadId}' not found`);
      }
      // M05 (`hnlgssmw`, operation `abort_turn`): a `workflow` thread has no turns,
      // so aborting one is a refusal, not an idempotent no-op. Stopping the work of
      // its sub-threads is not a turn abort and does not go through this route.
      if (meta.kind === 'workflow') return refuseWorkflowThread(res, threadId);
      res.json({ data: { aborted: false }, clearedTexts: [] });
    } catch (err) {
      next(err);
    }
  });

  // --- M05: message queue (composer stays unlocked during a live turn) -------
  //
  // Mutations broadcast `queue_updated` / `queue_cleared` via `active.emit`,
  // which reaches the original POST client AND live-join clients.

  // Enqueue a message typed during a live turn. Tries a mid-turn push when the
  // architecture supports it; otherwise the row waits for after-turn merged
  // dispatch (no lost-message window).
  router.post('/queue/:threadId', (req, res) => {
    const { threadId } = req.params;
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : '';
    if (!prompt.trim()) {
      return res.status(400).json({ error: { code: 'VALIDATION', message: 'prompt required' } });
    }
    const annotations = Array.isArray(req.body?.annotations) ? (req.body.annotations as Annotation[]) : null;
    const currentPage = typeof req.body?.currentPage === 'string' ? req.body.currentPage : null;

    const active = activeAdapters.get(threadId);
    if (!active) {
      // M05 (`hnlgssmw`): a `workflow` thread never has a turn to queue into —
      // its own refusal, not NO_ACTIVE_STREAM, and no queue row is written.
      if (deps.chatService.getThreadMeta(threadId)?.kind === 'workflow') {
        return refuseWorkflowThread(res, threadId);
      }
      // Klient użyje wtedy zwykłego POST /api/chat.
      return res.status(409).json({ error: { code: 'NO_ACTIVE_STREAM', message: 'no active stream for thread' } });
    }
    if (deps.chatService.countQueued(threadId) >= QUEUE_LIMIT) {
      return res.status(400).json({ error: { code: 'QUEUE_FULL', message: `queue is full (max ${QUEUE_LIMIT})` } });
    }

    const annotationsJson = annotations && annotations.length > 0 ? JSON.stringify(annotations) : null;
    const row = deps.chatService.enqueueQueued(threadId, prompt, annotationsJson, currentPage);

    // Mid-turn push when supported. On success the adapter emits `user_message`
    // (persisted + forwarded by the turn loop) → drop the row to avoid double
    // delivery. On false, leave the row for after-turn merged dispatch.
    if (architectureCapabilities('claude-code').midTurnPush && active.adapter.pushMessage) {
      let pushed = false;
      try {
        pushed = active.adapter.pushMessage(prompt);
      } catch {
        pushed = false;
      }
      if (pushed) deps.chatService.removeQueued(threadId, row.id);
    }

    const queued = deps.chatService.listQueued(threadId);
    active.emit({ type: 'queue_updated', queued });
    return res.status(202).json({ queued });
  });

  // Clear the whole queue for a thread.
  router.delete('/queue/:threadId', (req, res) => {
    const { threadId } = req.params;
    const clearedTexts = deps.chatService.clearQueued(threadId);
    const active = activeAdapters.get(threadId);
    if (clearedTexts.length > 0 && active) {
      active.emit({ type: 'queue_cleared', texts: clearedTexts });
    }
    return res.json({ clearedTexts });
  });

  // Cancel a single queued message by id. 404 when already delivered (tolerated race).
  router.delete('/queue/:threadId/:messageId', (req, res) => {
    const { threadId, messageId } = req.params;
    const removed = deps.chatService.removeQueued(threadId, messageId);
    if (!removed) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'queued message not found' } });
    }
    const queued = deps.chatService.listQueued(threadId);
    const active = activeAdapters.get(threadId);
    if (active) active.emit({ type: 'queue_updated', queued });
    return res.json({ queued });
  });

  // GET /api/chat/stream/:threadId — dolaczenie do zywego streamu po F5 / switch watku.
  // Protokol `useEventStream.joinStream` z @inharness-ai/agent-chat: brak aktywnej tury → 404
  // (klient pokazuje pelna historie z DB). Aktywna tura → `connected` (z `requestId`, zeby
  // `abort()` dzialal tez dla wznawiajacego), potem `turn_start` (reducer re-aktywuje wiadomosc
  // asystenta), replay bufora bieżącej tury, a na koncu nasluch live z emittera.
  router.get('/stream/:threadId', (req, res) => {
    const threadId = req.params.threadId;
    const active = activeAdapters.get(threadId);
    if (!active) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'no active stream for thread' } });
    }

    setupSse(res);
    let clientGone = false;
    const send = (event: string, data: unknown) => {
      if (clientGone || res.writableEnded || res.destroyed) return;
      try {
        res.write(`event: ${event}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      } catch {
        clientGone = true;
      }
    };
    const heartbeat = startHeartbeat(res, () => clientGone);

    // Handler jest w pelni synchroniczny (brak await), wiec snapshot bufora + attach
    // listenera sa atomowe wzgledem petli runu — zaden event nie zginie ani sie nie zdubluje.
    // Ksztalt identyczny jak `connected` z POST /api/chat — `{ requestId, threadId }`.
    // Pole `live` bylo reliktem sprzed przejscia na 404: zawsze `true`, wiec nie nioslo
    // zadnej informacji, a jedynym sygnalem "brak tury" jest teraz kod 404 powyzej.
    send('connected', {
      requestId: active.requestId,
      threadId,
      // Present ONLY when true, so its presence is always information. The
      // client shows "replay incomplete; full content once the turn ends".
      ...(active.replay.truncated ? { replayTruncated: true as const } : {}),
    });
    send('turn_start', active.replay.turnStart);
    for (const ev of active.replay.events.slice()) {
      send((ev as { type: string }).type, toReplayWireEvent(ev));
    }
    // M05: hydrate the joiner's queue chips with the current snapshot.
    send('queue_updated', { type: 'queue_updated', queued: deps.chatService.listQueued(threadId) });

    let listener: (event: unknown) => void = () => {};
    const cleanup = () => {
      clearInterval(heartbeat);
      active.emitter.off('event', listener);
    };
    listener = (event: unknown) => {
      try {
        const ev = event as { type: string };
        send(ev.type, ev);
        if (ev.type === 'done') {
          cleanup();
          if (!res.writableEnded) {
            try { res.end(); } catch { /* socket gone */ }
          }
        }
      } catch (listenerErr) {
        cleanup();
        clientGone = true;
        console.error('[chat] resume listener error', listenerErr);
      }
    };
    active.emitter.on('event', listener);
    res.on('close', () => {
      clientGone = true;
      cleanup();
    });
  });

  router.post('/user-input', (req, res) => {
    const inputRequestId = typeof req.body?.requestId === 'string' ? req.body.requestId : null;
    const response = req.body?.response as UserInputResponse | undefined;
    if (!inputRequestId || !response || typeof response.action !== 'string') {
      return res.status(400).json({ error: { code: 'VALIDATION', message: 'requestId and response required' } });
    }
    const threadId = typeof req.body?.threadId === 'string' ? req.body.threadId : null;
    // M05 (`hnlgssmw`): a `workflow` thread has no turn asking anything — refused
    // before a pending question is consumed or an answer is written.
    if (threadId && deps.chatService.getThreadMeta(threadId)?.kind === 'workflow') {
      return refuseWorkflowThread(res, threadId);
    }
    const pending = pendingInputs.get(inputRequestId);
    if (!pending) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'no pending input for that requestId' } });
    }
    pendingInputs.delete(inputRequestId);
    // M05 (`h0bp59vl`): the thread whose turn goes on with this answer — the
    // registry entry of the request the question was parked under.
    let resumedThreadId: string | null = null;
    for (const [tid, entry] of activeAdapters.entries()) {
      if (entry.requestId === pending.requestIdsForRequest) {
        resumedThreadId = tid;
        break;
      }
    }
    if (threadId) {
      try {
        deps.chatService.addMessage(
          threadId,
          'user_input_response',
          JSON.stringify(response),
          null,
          inputRequestId,
        );
      } catch {
        // thread may have been deleted; ignore persistence failure, still resolve
      }
    }
    pending.resolve(response);
    // The turn's replay buffer still holds this question as if it were unanswered.
    // Annotate it now, or the next joiner (an F5, a thread switch back) gets the
    // interactive card again — over the composer, and dead on submit.
    // 2.1.193 (M53 `m05subag`): it also tells every live viewer of the turn
    // (`user_input_resolved`) — the delegated thread and the caller's panel close
    // the card on it, an MCP elicitation included. A question the buffer no
    // longer holds still gets the signal on the turn it was parked under.
    const foundInReplay = markUserInputResolvedInReplay(activeAdapters, inputRequestId, response);
    if (!foundInReplay && resumedThreadId) {
      const resumed = activeAdapters.get(resumedThreadId);
      if (resumed) emitUserInputResolved(resumed, inputRequestId);
    }
    // M05 (`h0bp59vl`): the answer resumes the turn — `turn-started` (a child
    // thread announces nothing).
    if (resumedThreadId) {
      try {
        deps.chatService.announceTurnStarted(resumedThreadId);
      } catch (announceErr) {
        console.error('[chat] announceTurnStarted on answer failed', announceErr);
      }
    }
    res.json({ data: { ok: true } });
  });

  return router;
}

/**
 * M05 (`hnlgssmw`): the one refusal of every turn route on a `workflow` thread —
 * `409 WORKFLOW_THREAD_NO_TURN`, answered before a stream opens.
 */
export function refuseWorkflowThread(res: Response, threadId: string): Response {
  return res
    .status(httpStatusForCode('WORKFLOW_THREAD_NO_TURN'))
    .json(
      restError(
        'WORKFLOW_THREAD_NO_TURN',
        `thread '${threadId}' is a workflow thread and has no turns`,
        'a workflow thread shows the progress of a workflow run; talk to the agent in an agent thread',
      ),
    );
}

function setupSse(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream');
  // 2.1.0: behind a reverse proxy events must arrive as emitted, not batched —
  // `no-transform` forbids re-encoding/compression buffering, `X-Accel-Buffering`
  // turns nginx's response buffering off for this response.
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
}

/**
 * SSE keepalive interval (0.2.50: 15s → 20s).
 *
 * Written as a bare SSE COMMENT (`:` + blank line), deliberately not an event:
 * a comment never reaches the client's event mapper or the library reducer, so
 * it cannot be mistaken for turn activity. It guarantees exactly one thing —
 * "this server process is alive" — and specifically NOT "work is progressing".
 * Long silences are normal now that a turn can hold for background work.
 *
 * A future `hold_heartbeat` event (carrying `heldForMs`, `backgroundTasks[]`)
 * replaces this, it will be side-band too — see `shared/agent-turn.ts`.
 */
const SSE_HEARTBEAT_MS = 20_000;

/** Periodyczny komentarz SSE (`:\n\n`) — utrzymuje połączenie podczas długiego
 *  „thinking" bez zdarzeń, żeby proxy/load-balancer nie ubiło bezczynnego socketu.
 *  Zwraca timer; caller MUSI go wyczyścić w `res.on('close')`/`finally`. */
function startHeartbeat(res: Response, isGone: () => boolean): ReturnType<typeof setInterval> {
  return setInterval(() => {
    if (isGone() || res.writableEnded || res.destroyed) return;
    try {
      res.write(':\n\n');
    } catch {
      /* socket gone — close handler wyczyści timer */
    }
  }, SSE_HEARTBEAT_MS);
}
