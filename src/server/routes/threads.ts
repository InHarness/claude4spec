import { Router } from 'express';
import { restError } from '../operations/envelope.js';
import { httpStatusForCode, STATUS_FOR_TURN_ERROR } from '../operations/error-codes.js';
import { nanoid } from 'nanoid';
import { readConfig } from '../config.js';
import {
  runAgentTurn,
  AgentTurnError,
  type AgentTurnDeps,
} from './agent-turn.js';
import { checkResumeConfigLock, isSessionInFlight } from './resume-lock.js';
import { checkSelectableModel, isAdaptiveAlias } from './models.js';
import { assertKnownContextType } from '../services/chat-context.js';
import {
  assertPlanModeAvailable,
  CONTEXT_TYPE_REGISTRY,
  consultationRowOf,
  defaultRowOf,
  newThreadRowOf,
  opensNewThread,
  rowOperationClasses,
  rowsOfRegistry,
} from '../services/context-types/registry.js';
import { ASK_TURN_TIMEOUT_MS } from '../../shared/agent-turn.js';
import { DEFAULT_MODEL } from '../../core/agent/run-agent.js';
import { finalizeAskAnswer, plansLeftByTurn, snapshotPlans } from '../services/ask-answer.js';
import { createHeadlessUserInputHandler, HEADLESS_TURN_PROMPT_NOTE } from './headless-user-input.js';
import type { ChatContextType, ChatThreadDetail } from '../../shared/entities.js';

export function threadsRouter(deps: AgentTurnDeps): Router {
  const router = Router();
  const chat = deps.chatService;
  // M31: per-project adapter registry via agentDeps.
  const { activeAdapters } = deps;

  router.get('/', (req, res, next) => {
    try {
      // P2: default-limited list (last 20, updated_at DESC). The client paginates
      // via offset and infers "more" from `data.length === limit`. Default limit
      // applies even when the param is omitted, so the endpoint never dumps all rows.
      const limitRaw = Number(req.query.limit);
      const offsetRaw = Number(req.query.offset);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 20;
      const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
      res.json({ data: chat.listThreads(limit, offset) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', (req, res, next) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title : null;
      // 2.1.88 (M05 `6vum1iqz`, `create-thread-request`): the value comes from
      // THIS project's context-type registry. `context_type` takes only a value
      // whose row has `Wejście: nowy wątek` (`domyślny` contains it) — a value
      // without it (a brief/patch thread, founded on an existing artifact file)
      // has its own founders. `entry: "consultation"` founds a consultation
      // thread: the server picks the `Wejście: konsultacja` value itself and
      // records the origin once, on the row. The two exclude each other.
      const rows = rowsOfRegistry(deps.contextTypes);
      const rawCt: unknown = req.body?.context_type;
      const rawEntry: unknown = req.body?.entry;
      if (rawEntry !== undefined && rawCt !== undefined) {
        return res
          .status(400)
          .json(
            restError(
              'VALIDATION',
              '`entry` and `context_type` exclude each other: a consultation thread gets its value from the project registry',
              'send either `entry: "consultation"` or `context_type`',
            ),
          );
      }
      if (rawEntry !== undefined) {
        if (rawEntry !== 'consultation') {
          return res
            .status(400)
            .json(restError('VALIDATION', `entry '${String(rawEntry)}' is not known; the only value is 'consultation'`));
        }
        const row = consultationRowOf(rows);
        if (!row) {
          return res
            .status(httpStatusForCode('PROJECT_WITHOUT_CONSULTATION'))
            .json(
              restError(
                'PROJECT_WITHOUT_CONSULTATION',
                'this project does not take consultations: its context-type registry has no value with entry "consultation"',
              ),
            );
        }
        return res
          .status(201)
          .json({ data: chat.createThread(title, { contextType: row.value, consultation: true }) });
      }
      if (rawCt !== undefined) {
        const row = typeof rawCt === 'string' ? newThreadRowOf(rows, rawCt) : null;
        if (!row) {
          const known = typeof rawCt === 'string' && rows.some((r) => r.value === rawCt);
          const opens = rows
            .filter(opensNewThread)
            .map((r) => r.value);
          return res.status(400).json({
            error: {
              code: 'VALIDATION',
              message: known
                ? `context_type '${rawCt}' requires an existing artifact file — its thread is founded by the artifact kind's owner (POST /api/artifacts/:kind/:path/threads) or the bubble dispatcher, not here`
                : `context_type '${String(rawCt)}' is not a value of this project's context-type registry; a new thread opens with one of ${opens.join(', ')}`,
            },
          });
        }
        return res.status(201).json({ data: chat.createThread(title, { contextType: row.value }) });
      }
      res.status(201).json({ data: chat.createThread(title, { contextType: defaultRowOf(rows).value }) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', (req, res, next) => {
    try {
      const limit = req.query.limit ? Math.max(1, Number(req.query.limit)) : undefined;
      const offset = req.query.offset ? Math.max(0, Number(req.query.offset)) : undefined;
      const result = chat.getThread(req.params.id, limit, offset);
      if (!result) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'thread not found' } });
      // `isLive` (czy tura serwerowa wciąż trwa — klient decyduje, czy wznawiać przez
      // `joinStream`, zamiast zgadywać po `status` wierszy, który dla czystej tury
      // tekstowej nie istnieje aż do flush na granicy) przyjeżdża już w `result.thread`:
      // liczy je `hydrateThread()`, więc to samo pole widzi też lista `GET /api/threads`.
      // 0.2.52: the four DETAIL-ONLY collections are attached HERE, never in
      // `hydrateThread()` — `GET /api/threads` must not carry them and must not
      // touch their tables. See {@link ChatThreadDetail}.
      const data: ChatThreadDetail = {
        ...result.thread,
        messages: result.messages,
        subagentTasks: result.subagentTasks,
        backgroundTasks: result.backgroundTasks,
        // M05: pending queue (position ASC) — restores chips after F5/restart.
        queuedMessages: chat.listQueued(req.params.id),
        // 0.2.87 (M46): F5 reconstruction of transagent panels from the column pair.
        childThreads: chat.listChildThreads(req.params.id),
      };
      res.json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/system-prompt', (req, res, next) => {
    try {
      const thread = chat.getThreadMeta(req.params.id);
      if (!thread) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'thread not found' } });
      }
      const initialSystemPrompt = chat.getInitialSystemPrompt(req.params.id);
      res.json({ data: { initialSystemPrompt } });
    } catch (err) {
      next(err);
    }
  });

  // M05 `m05ask`: headless synchroniczna tura agenta. W odroznieniu od
  // `POST /api/chat` (SSE) blokuje zadanie do konca tury i zwraca skolapsowany
  // kontrakt `{ threadId, answer, messages }` (0.1.79: `messages` to wszystkie
  // wiadomosci tury w jednym batchu — `runAgent({ output: 'full' })` je czyta,
  // `'final'` ignoruje). Generyczny po `context_type` — runtime budowany tym
  // samym `runAgentTurn`, ktory zasila `POST /api/chat`.
  router.post('/:id/ask', async (req, res, next) => {
    try {
      const message = typeof req.body?.message === 'string' ? req.body.message : '';
      if (!message.trim()) {
        return res.status(400).json({ error: { code: 'VALIDATION', message: 'message required' } });
      }

      // Endpoint NIE tworzy watku — `:id` musi juz istniec.
      const thread = chat.getThreadMeta(req.params.id);
      if (!thread) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'thread not found' } });
      }
      // 0.2.87 (M44): unknown `context_type` is an application error, never a `chat` fall-back.
      assertKnownContextType(thread);

      /**
       * Opcjonalny `model` z body. Kontrakt endpointa to pass-through: wolacz
       * idacy przez `runAgent` niesie w body juz konkretna wartosc, bo default
       * rozwiazal sie tam. Wczesniej stal tu WLASNY literal (wycofany alias
       * mid-tier), rozjezdzajacy sie z defaultem runtime'u — dwa defaulty
       * jednej operacji, zaleznie od tego, ktorymi drzwiami wolacz wszedl.
       *
       * Teraz jest tu `DEFAULT_MODEL` importowany z `runAgent`, wiec zadanie
       * bez `model` dostaje dokladnie to, co rozwiazalby runtime. Nie jest to
       * literalny brak defaultu (specka opisuje handler, ktory go nie
       * przypisuje), i to jest swiadome: `input.model` trafia do snapshotu
       * session-lock tury-1 (`setInitialArchitectureConfig`), na ktorym stoi
       * immutability modelu przy wznowieniu. `undefined` w tym snapshocie
       * zdjeloby ten lock — czyli zlamaloby kontrakt, ktorego ta zmiana nie
       * dotyka — wiec stala jest tu wezszym zlem niz dziura w snapshocie.
       *
       * Merge `architectureConfig` jak w `POST /api/chat` — serwer wygrywa
       * wylacznie na `claude_usePreset`.
       */
      const model = typeof req.body?.model === 'string' ? req.body.model : DEFAULT_MODEL;
      // 0.2.108: the selectable list is enforced before anything else touches `model`
      // — asked-for or pinned by the turn-1 snapshot, outside the list = 400.
      const snapshotJson = chat.getInitialArchitectureConfig(thread.id);
      const notSelectable = checkSelectableModel({
        model,
        snapshotJson,
        lastSessionId: thread.lastSessionId,
      });
      if (notSelectable) return res.status(400).json(notSelectable);
      const clientArchitectureConfig =
        req.body?.architectureConfig && typeof req.body.architectureConfig === 'object'
          ? (req.body.architectureConfig as Record<string, unknown>)
          : {};
      const architectureConfig: Record<string, unknown> = {
        ...clientArchitectureConfig,
        claude_usePreset: readConfig(deps.cwd).agent.claudeUsePreset,
      };
      // Opcjonalny `effort` z body → `architectureConfig.claude_effort` (ten sam slownik
      // reasoning co `POST /api/chat`). Bez defaultu tutaj — rozwiazywany w `runAgent`.
      // Wstrzykiwany PRZED guardem resume, wiec wznowienie z innym `effort` = 409.
      const effortArg = typeof req.body?.effort === 'string' ? req.body.effort : undefined;
      if (effortArg !== undefined) {
        if (!(['low', 'medium', 'high'] as readonly string[]).includes(effortArg)) {
          return res.status(400).json({ error: { code: 'VALIDATION', message: 'invalid effort' } });
        }
        // Server-side mirror of `thinkingToConfig` (src/client/state/chat.ts), with one
        // deliberate divergence: `claude_effort` is ALWAYS set (both branches), not omitted
        // for non-adaptive models — the claude-code adapter forwards `claude_effort` to
        // `Options.effort` unconditionally regardless of thinking mode, so keeping it here
        // for non-adaptive models is harmless and intentional, not a bug to "fix" later.
        architectureConfig.claude_effort = effortArg;
        // Class read programmatically — `resolveModel` first, then membership of the
        // resolved id in `ADAPTIVE_THINKING_ONLY`. Adaptive-only: no fixed budget at
        // any level (thinking cannot be switched off for such a model anyway).
        if (isAdaptiveAlias(model)) {
          architectureConfig.claude_thinking = 'adaptive';
        } else {
          architectureConfig.claude_thinking = 'enabled';
          architectureConfig.claude_thinking_budget = (
            { low: 2048, medium: 8192, high: 24000 } as const
          )[effortArg as 'low' | 'medium' | 'high'];
        }
      }
      // M05 0.1.62: own ANTHROPIC API key — same injection as `POST /api/chat`. When set,
      // decrypt and inject per-turn into `custom_env`; the SDK prefers it over the local
      // OAuth. No row ⇒ local Claude Code login (unchanged). Not in RESUME_CONFIG_LOCKED.
      const credential = await deps.agentCredentialService.getDecrypted();
      if (credential) {
        const existingEnv =
          clientArchitectureConfig.custom_env && typeof clientArchitectureConfig.custom_env === 'object'
            ? (clientArchitectureConfig.custom_env as Record<string, unknown>)
            : {};
        architectureConfig.custom_env = { ...existingEnv, ANTHROPIC_API_KEY: credential.apiKey };
      }

      // M05 session-lock: ten sam invariant co `POST /api/chat`. Defensywny backstop dla
      // nie-UI konsumentow (`c4s ask`, skrypty) — resume z innym modelem/reasoningiem = 409.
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

      // Gating one-stream-per-thread — wspoldzielony rejestr z `POST /api/chat`.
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

      // 2.1.9 (M11 `m11askrul`): a consultation turn reports the plan it left by
      // its project-relative path and never leaks the project directory — see
      // `ask-answer.ts`. The snapshot is taken before the turn starts writing.
      // 2.1.88 (M05 `za3t91al`): "consultation turn" = a turn of a consultation
      // THREAD (`chat_thread.consultation`), not of a value — the same value
      // opened by a user gets its answer unchanged.
      const isConsultation = chat.isConsultationThread(thread.id);
      // 2.1.89 (M11 `6exnmup9`, MCP `c4s-tools-ask`): only a consultation whose
      // value can plan (`Klasy operacji` ∋ `plan`) reports a plan. A value that
      // cannot — `code_reader`, the consultation of a Codebase project — only
      // answers: no plan line, whatever the plans directory holds.
      const threadRow = CONTEXT_TYPE_REGISTRY[thread.contextType as ChatContextType];
      const consultationPlans = isConsultation && !!threadRow && rowOperationClasses(threadRow).has('plan');
      const plansBefore = isConsultation ? snapshotPlans(consultationPlans ? deps.planService : undefined) : undefined;

      const result = await runAgentTurn(deps, {
        thread,
        prompt: message,
        model,
        architectureConfig,
        requestId: nanoid(12),
        consoleObserver: null,
        // Headless: stream kolapsowany serwerowo, brak transportu eventow.
        onEvent: () => {},
        // 2.1.66 (M05 `dhf17oo0`): no consumer can answer here and `c4s` has no
        // answer route, so the route itself answers every question — `decline` at
        // the moment it is written, both written to the thread, nothing parked.
        onUserInput: createHeadlessUserInputHandler({ chat, threadId: thread.id, activeAdapters }),
        headless: true,
        // The decline has no text field in the adapter (dev-0508), so the guidance
        // "act on your own recommendation" rides on the prompt the agent receives.
        agentPromptNote: HEADLESS_TURN_PROMPT_NOTE,
        // Headless-only bound: no human is present to keep a stuck turn alive,
        // so this route (unlike interactive POST /api/chat) opts into a timeout.
        timeoutMs: ASK_TURN_TIMEOUT_MS,
      });

      if (isConsultation && plansBefore) {
        // One flag for both snapshots and the reporting: a value that cannot
        // plan lists no plans after the turn and reports none.
        const plansAfter = snapshotPlans(consultationPlans ? deps.planService : undefined);
        result.answer = finalizeAskAnswer({
          answer: result.answer,
          projectDir: deps.cwd,
          plansRootDir: consultationPlans ? deps.planService?.rootDir : undefined,
          plansLeft: consultationPlans ? plansLeftByTurn(plansBefore, plansAfter) : [],
        });
      }

      res.json(result);
    } catch (err) {
      if (err instanceof AgentTurnError) {
        // Per-code status (0.2.50). This used to be a single
        // `AGENT_UNAVAILABLE ? 503 : 500` ternary, which collapsed every other
        // turn failure into 500 — so a hold-cap expiry was indistinguishable
        // from an internal error by status, which is exactly what the two new
        // codes exist to prevent.
        const status = STATUS_FOR_TURN_ERROR[err.code] ?? 500;
        return res.status(status).json({ error: { code: err.code, message: err.message } });
      }
      next(err);
    }
  });

  router.delete('/:id', (req, res, next) => {
    try {
      res.json({ data: chat.deleteThread(req.params.id) });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', (req, res, next) => {
    try {
      const { title, planMode } = req.body ?? {};
      const hasTitle = typeof title === 'string';
      const hasPlanMode = typeof planMode === 'boolean';
      if (!hasTitle && !hasPlanMode) {
        return res.status(400).json({ error: { code: 'VALIDATION', message: 'title or planMode required' } });
      }
      // 2.1.89 (M05 `yazwev1g`, dto `patch-thread-request`): `planMode: true` on a thread
      // whose value has posture `niedostępna` is `400 PLAN_MODE_UNAVAILABLE`, checked
      // before ANY write — neither the flag nor a title in the same body is stored.
      if (hasPlanMode) {
        const current = chat.getThreadMeta(req.params.id);
        if (current) assertPlanModeAvailable(current.contextType, planMode);
      }
      if (hasTitle) chat.updateTitle(req.params.id, title);
      if (hasPlanMode) chat.updateThreadSettings(req.params.id, { planMode });
      const thread = chat.getThreadMeta(req.params.id);
      if (!thread) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'thread not found' } });
      res.json({ data: thread });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
