import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, API_BASE } from '../lib/api-core.js';
import { useEventStream, useMessageReducer, type ConnectedFrame } from '@inharness-ai/agent-chat';
import type { QueuedMessage, UsageStats, WireEvent } from '@inharness-ai/agent-chat';
import type { NormalizedMessage, TodoItem, UserInputRequest, UserInputResponse } from '@inharness-ai/agent-adapters';
import type {
  Annotation,
  ChatBackgroundTask,
  ChatMessage as ChatMessageRow,
  ChatSubagentTask,
  ChatThread,
  ChatThreadDetail,
} from '../../shared/entities.js';
import { isMainModelEvent } from '../../shared/agent-turn.js';
import { parseServerTime } from './elapsed.js';
import type { ChatModel, ChatThinking } from '../state/chat.js';
import { toast } from '../ui/events.js';
import { EMPTY_TOOL_RESULT_REPLAY, type ToolResultReplayState } from './ToolResultContent.js';
import { postUserInput } from './projectRoutes.js';

/**
 * claude4spec's own annotation on a replayed `user_input_request`, added by the
 * server when the question is no longer answerable — answered, cancelled, or
 * its in-memory `pendingInputs` entry gone with a restart. It never rides a LIVE
 * event: a live one is by definition still answerable.
 *
 * Kept as a separate type rather than widening the union member, because the
 * library's own `WireEvent` already carries a `user_input_request` variant and a
 * second one would only make every field access ambiguous.
 */
type ResolvedUserInputAnnotation = {
  resolved?: boolean;
  response?: UserInputResponse | null;
};

type WireEventExtended =
  | WireEvent
  | { type: 'user_input_request'; request: UserInputRequest }
  | { type: 'todo_list_updated'; items: TodoItem[]; isSubagent: boolean }
  // 0.1.69 Transagents: bracket markers for a hidden child banka turn. The panel
  // nested-live-joins GET /api/chat/stream/:childThreadId between these.
  // 2.1.193 (M46 `tr4n2pln`): `transagent_started` carries the delegated
  // thread's `project`, `threadId` and the turn marker `turnMessageId`.
  | {
      type: 'transagent_started';
      childThreadId: string;
      threadId?: string;
      project?: string | null;
      turnMessageId?: number | null;
      toolUseId: string;
      contextType: string;
    }
  | { type: 'transagent_completed'; childThreadId: string; toolUseId: string; status?: string; summary?: string }
  // M53: engine-backgrounded tasks (a `run_in_background` shell, a Monitor, a
  // workflow). agent-adapters 0.9.1 emits these instead of mislabelling the work
  // as `subagent_*`. agent-chat's reducer doesn't know them (unknown → identity),
  // so this panel is driven entirely from onEvent + custom state, transagent-style.
  | { type: 'background_task_started'; taskId: string; taskType: string; description: string }
  | {
      type: 'background_task_progress';
      taskId: string;
      taskType: string;
      description?: string;
      status?: string;
      outputFile?: string;
    }
  | {
      type: 'background_task_completed';
      taskId: string;
      taskType: string;
      status: string;
      outputFile?: string;
      summary?: string;
    }
  // Runtime shape of SSE `error` events is looser than the library's WireEvent:
  // adapter pass-through (agent-turn.ts) yields `{ error: <object>, phase }` with
  // NO `code`, while the server catch-block yields `{ error: string, code }`.
  | { type: 'error'; error: unknown; code?: string; phase?: string }
  // C21: the adapter's runtime warning — a filesystem scope degraded from a hard
  // OS sandbox to a soft one, an execute param this architecture ignores. The
  // library's reducer has no notion of it, so it is translated below.
  | { type: 'warning'; message: string };

/**
 * 0.1.69 Transagents: a child banka surfaced in the parent panel. Keyed by the
 * parent's `tool_use(runTransagent)` id; `childThreadId` drives the nested
 * live-join. `status` flips to 'completed'/'error' on `transagent_completed`.
 */
export interface TransagentEntry {
  toolUseId: string;
  /** The delegated thread the panel reads. */
  childThreadId: string;
  contextType: string;
  status: 'running' | 'completed' | 'error';
  /** 0.2.87: the child's summary, from `transagent_completed` (absent on error / reload). */
  summary?: string;
  /**
   * 2.1.193 (M46 `tqbxcoye`): the project the delegated thread lies in — the
   * panel's stream, history and answer routes go there. Absent / `null` = the
   * current project (an old delegation).
   */
  project?: string | null;
  /**
   * 2.1.193: id of the message row the delegated turn starts with — the panel
   * shows this turn only. Absent / `null` = the whole thread (an old delegation
   * had one thread per call).
   */
  turnMessageId?: number | null;
}

/**
 * M53: an engine-backgrounded task surfaced in the panel, keyed by `taskId`.
 * `status` is 'running' until a `background_task_completed` sets the terminal
 * value the engine reports (e.g. 'success' / 'failed'). Rebuilt live from the
 * `background_task_*` events and, on cold reload, from the persisted
 * `chat_background_task` rows.
 */
export interface BackgroundTaskEntry {
  taskId: string;
  taskType: string;
  description: string;
  status: string;
  outputFile: string | null;
  summary: string | null;
  /**
   * 0.2.114: epoch ms the work clock counts from — when this client received
   * `background_task_started`, or else the row's `created_at` (cold load).
   * First value wins: a reused `task_id` and a replayed `_started` after F5 keep
   * the earlier start. Null = unknown, no clock.
   */
  startedAt: number | null;
}

/**
 * 0.2.107: how a turn that was HOLDING on background work ended. A quiet close
 * (every task settled, `done`) leaves no ending at all; the other four are told
 * apart by the terminal SSE `error` code — `AdapterAbortError` alone would not
 * do it by itself — the code is what every consumer keys on.
 */
export type HoldEndingKind = 'user-abort' | 'idle-clock' | 'backstop-expired' | 'hold-expired' | 'failed';

export interface HoldEnding {
  kind: HoldEndingKind;
  /** Background tasks still running when the turn ended — abandoned now. */
  abandoned: number;
  /**
   * `hold-expired` only: the terminal error's message. The server builds it from
   * the turn's own abandoned-work counters — background tasks and subagent
   * delegations, each named on its own, or "no recognized cause" with neither —
   * because the library's hold-expired error carries no task list. The client's
   * registry knows background tasks only, so it cannot say this itself.
   */
  detail?: string;
}

/** Terminal SSE `error` code → hold ending. */
export function holdEndingKindFor(code: string | undefined): HoldEndingKind {
  switch (code) {
    case 'ABORTED':
      return 'user-abort';
    case 'IDLE_TIMEOUT':
      return 'idle-clock';
    case 'TIMEOUT':
      return 'backstop-expired';
    case 'BACKGROUND_HOLD_EXPIRED':
      return 'hold-expired';
    default:
      return 'failed';
  }
}

/** One line for the hold indicator once the turn is over. */
export function holdEndingLabel(ending: HoldEnding): string {
  const tasks = `${ending.abandoned} background task${ending.abandoned === 1 ? '' : 's'}`;
  switch (ending.kind) {
    case 'user-abort':
      return `stopped by you — ${tasks} abandoned`;
    case 'idle-clock':
      // 2.2.47 (M53 `ie5g78h8`): the fourth end state reads "Idle clock
      // interrupted the turn" and keeps the abandoned-task counter.
      return `Idle clock interrupted the turn — ${tasks} abandoned`;
    case 'backstop-expired':
      // 2.2.47 (M05 `y3k4hcxg` pt 3): no longer "only an idle-clock failure".
      return `turn backstop expired — ${tasks} abandoned`;
    case 'hold-expired':
      return ending.detail ?? `background hold cap expired — ${tasks} abandoned`;
    case 'failed':
      return `turn failed — ${tasks} abandoned`;
  }
}

/**
 * 0.2.109: the turn busy indicator. Shown only while the turn is PARKED — after
 * a non-terminal `result` and before `done` — because before the first
 * `result` the streaming answer is its own indicator.
 *
 * The two axes are read side by side, never merged into one number:
 * - `background` — the "waiting for N background tasks" spinner, N counting
 *   background tasks only;
 * - a live delegation has no spinner of its own: the `running` header of its
 *   <SubagentPanel /> is the indicator (collapsed or not). Both can be on
 *   screen at once;
 * - `neutral` — parked with neither: a "turn in progress" spinner, no count.
 */
export type TurnBusyIndicator = 'none' | 'background' | 'neutral';

export function turnBusyIndicator(input: {
  isParked: boolean;
  heldBackgroundTaskCount: number;
  liveDelegation: boolean;
}): TurnBusyIndicator {
  if (!input.isParked) return 'none';
  if (input.heldBackgroundTaskCount > 0) return 'background';
  if (input.liveDelegation) return 'none';
  return 'neutral';
}

/** Terminal-error codes that do NOT end the stream (agent-chat 0.4.0). */
const NON_TERMINAL_ERROR_CODES = new Set(['QUEUE_ERROR', 'USER_INPUT_ERROR']);

/**
 * 0.2.109: the next value of "is the turn parked", from one stream event.
 * `result` parks it; `turn_start` (a continuation or a new iteration), a
 * mid-turn `user_message`, a main-model event, `done` and a terminal `error`
 * unpark it. The main-model rule is the server's own (`isMainModelEvent`): the
 * continuation `turn_start` is withheld after a mid-turn push, so the model
 * speaking again must unpark on its own. A local derivation of the same stream
 * as `isStreaming` — a joiner replaying `turn_start` + events lands in the same
 * state as the tab that watched it live.
 */
export function nextParked(prev: boolean, event: { type: string; code?: string }): boolean {
  switch (event.type) {
    case 'result':
      return true;
    case 'turn_start':
    case 'user_message':
    case 'done':
      return false;
    case 'error':
      return NON_TERMINAL_ERROR_CODES.has(event.code ?? '') ? prev : false;
    default:
      return prev && !isMainModelEvent(event as { type: string } & Record<string, unknown>);
  }
}

/**
 * 0.2.114: the next start of the turn clock (epoch ms), from one stream event.
 * EVERY `turn_start` carries `turnStartedAt` — the start of the turn or of the
 * last merged dispatch — so no need to tell a merged dispatch (which resets it)
 * from a continuation (which inherits it): the server already did. A mid-turn
 * `user_message` never touches it. `done` and a terminal `error` clear it.
 */
export function nextTurnStartedAt(
  prev: number | null,
  // `turnStartedAt` is outside the library's closed `turn_start` type; the full
  // JSON still reaches us, and the reducer ignores the field.
  e: { type: string; code?: unknown; turnStartedAt?: unknown },
): number | null {
  switch (e.type) {
    case 'turn_start':
      return typeof e.turnStartedAt === 'string' ? (parseServerTime(e.turnStartedAt) ?? prev) : prev;
    case 'done':
      return null;
    case 'error':
      return typeof e.code === 'string' && NON_TERMINAL_ERROR_CODES.has(e.code) ? prev : null;
    default:
      return prev;
  }
}

/**
 * 2.1.193 (M53 `yekka16t`, `gen9181n`): the origin of the `user` row a
 * `turn_start` opens, or null when it opens none or names none. A merged
 * dispatch carries `origin` (outside the library's closed type) and a fresh
 * `userMessageId`; a continuation reuses the previous `userMessageId` (and
 * inherits `origin`), so it opens no row.
 */
export function liveTurnStartOrigin(
  e: { type: string; userMessageId?: unknown; origin?: unknown },
  lastUserMessageId: string | null,
): 'human' | 'dispatch' | null {
  if (e.type !== 'turn_start') return null;
  if (typeof e.userMessageId === 'string' && e.userMessageId === lastUserMessageId) return null;
  return e.origin === 'dispatch' || e.origin === 'human' ? e.origin : null;
}

/**
 * 2.1.193 (M53 `yekka16t`, `gen9181n`): writes the origins of the `user` rows
 * the stream opened live into the per-user-row list. The reducer has already
 * appended their bubbles, so they are the last `pending.length` of the
 * `userCount` user messages; a gap (a row the list never heard of) is `human`.
 */
export function applyLiveUserOrigins(
  prev: ReadonlyArray<'human' | 'dispatch'>,
  userCount: number,
  pending: ReadonlyArray<'human' | 'dispatch'>,
): Array<'human' | 'dispatch'> {
  const next = prev.slice();
  while (next.length < userCount) next.push('human');
  pending.forEach((origin, i) => {
    const idx = userCount - pending.length + i;
    if (idx >= 0) next[idx] = origin;
  });
  return next;
}

/**
 * M53 (F5 / cold reload): a persisted `chat_background_task` row as a panel
 * entry. 0.2.114: the work clock starts at the row's `created_at` (raw SQLite,
 * UTC) — the client did not see this task's `background_task_started`.
 */
export function backgroundTaskEntryFromRow(t: ChatBackgroundTask): BackgroundTaskEntry {
  return {
    taskId: t.taskId,
    taskType: t.taskType,
    description: t.description,
    status: t.status,
    outputFile: t.outputFile,
    summary: t.summary,
    startedAt: parseServerTime(t.createdAt),
  };
}

/**
 * 0.2.114: the subagent clock's fallback starts, from the persisted
 * `chat_subagent_task` rows (raw SQLite `created_at`, UTC). A `task_id` reused
 * by a `SendMessage` resume keeps its FIRST `created_at` — the row's identity,
 * not the clock's, so the clock counts from the first entry.
 */
export function startMapFromRows(rows: ReadonlyArray<{ taskId: string; createdAt: string }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const ms = parseServerTime(r.createdAt);
    if (ms != null && !out.has(r.taskId)) out.set(r.taskId, ms);
  }
  return out;
}

/**
 * Toast for a terminal SSE `error`, or null for none. ABORTED stays silent (the
 * user pressed Stop); an idle stop is a warning, not an error; the backstop gets
 * its own wording because the server message does not say what it means. Since
 * 2.2.47 (M05 `y3k4hcxg` pt 3) a backstop TIMEOUT means one of three things:
 * the server clock failed, a tool call never returned, or the turn limit caught
 * up with a hold — not only an idle-clock failure.
 */
export function terminalErrorToast(
  code: string | undefined,
  formatted: string,
): { level: 'warning' | 'error'; message: string } | null {
  switch (code) {
    case 'ABORTED':
      return null;
    case 'IDLE_TIMEOUT':
      // The server message carries the idle budget that ran out.
      return { level: 'warning', message: formatted };
    case 'TIMEOUT':
      return {
        level: 'error',
        message:
          'Turn backstop expired — the server clock failed, a tool call never returned, or the turn limit caught up with a background hold.',
      };
    case 'TOOL_POLICY_REFUSED':
      // The turn refused to START: the stream is this error and `done`, nothing
      // else. Said as a refusal, so it does not read as a turn that died midway
      // — and `done` closes the turn, so no bubble is left waiting for content.
      return { level: 'error', message: `Turn refused — ${formatted}` };
    case 'ARTIFACT_MISSING':
      // 2.2.8 (M36 `m36bind01`): a thread with required anchoring whose artifact
      // is gone refuses to start, like a policy refusal — one `error`, then `done`.
      return { level: 'error', message: `Turn refused — ${formatted}` };
    default:
      return { level: 'error', message: formatted };
  }
}

/**
 * Upsert a background-task entry by taskId: apply `make` to the existing entry,
 * or seed a new one from `make(null)` when the taskId is not present yet. Every
 * background_task_* handler routes through this so an out-of-order progress /
 * completed event (replay buffer, completed-only fast task) inserts rather than
 * being silently dropped.
 */
function upsertBackgroundTask(
  prev: BackgroundTaskEntry[],
  taskId: string,
  make: (existing: BackgroundTaskEntry | null) => BackgroundTaskEntry,
): BackgroundTaskEntry[] {
  return prev.some((t) => t.taskId === taskId)
    ? prev.map((t) => (t.taskId === taskId ? make(t) : t))
    : [...prev, make(null)];
}

/**
 * `background_task_started` → the entry turns `running`. 0.2.114: its work clock
 * starts at `now` (receipt) only when the entry has no start yet — FIRST WINS,
 * so a `_started` replayed after F5 keeps the cold load's `created_at`, and a
 * reused `task_id` keeps counting from its first entry.
 */
export function applyBackgroundTaskStarted(
  prev: BackgroundTaskEntry[],
  ev: { taskId: string; taskType: string; description: string },
  now: number,
): BackgroundTaskEntry[] {
  return upsertBackgroundTask(prev, ev.taskId, (e) => ({
    taskId: ev.taskId,
    taskType: ev.taskType,
    description: ev.description,
    status: 'running',
    outputFile: e?.outputFile ?? null,
    summary: e?.summary ?? null,
    startedAt: e?.startedAt ?? now,
  }));
}

/**
 * M53 `4333l1ew`: the open thread's history fetch — `loading` until the history of
 * THIS thread is in, `error` after a network error or an error answer other than
 * the detail read's `404`, `ready` otherwise (also a new thread, which has none).
 */
export type HistoryStatus = 'loading' | 'error' | 'ready';

export interface UseChatOptions {
  serverUrl?: string;
  threadId: string | null;
  onThreadCreated?: (threadId: string) => void;
  onThreadMissing?: () => void;
  /** Selected alias; `null` until the config is known → the server applies its default. */
  model: ChatModel | null;
  /**
   * The thinking control's level, sent as `effort` of the turn request — `'off'` too,
   * as an explicit value (2.1.108, M53 `fpo8oq66`). `null` = not known yet (config
   * still loading) → the field is omitted and the server applies its default.
   */
  thinking: ChatThinking | null;
  planMode: boolean;
  /**
   * M53 (D4): fired when the server clears the thread's queue (Stop/abort or
   * explicit clear). Carries the cleared texts so the composer can restore them
   * (the reducer only drops the chips — composer text is component-owned).
   */
  onQueueCleared?: (texts: string[]) => void;
}

// M31: stala modulowa — useEventStream memoizuje po tozsamosci
// endpoints.streamByThread; inline obiekt per render zmienial tozsamosc
// joinStream i zapetlal efekt ladowania watku (Maximum update depth).
export const CHAT_ENDPOINTS = {
  chat: `${API_BASE}/chat`,
  abort: `${API_BASE}/chat/abort`,
  streamByThread: (tid: string) => `${API_BASE}/chat/stream/${encodeURIComponent(tid)}`,
  // M05 queue endpoints (project-prefixed via API_BASE).
  queue: (tid: string) => `${API_BASE}/chat/queue/${encodeURIComponent(tid)}`,
  queueItem: (tid: string, mid: string) =>
    `${API_BASE}/chat/queue/${encodeURIComponent(tid)}/${encodeURIComponent(mid)}`,
  queueClear: (tid: string) => `${API_BASE}/chat/queue/${encodeURIComponent(tid)}`,
};

export function useChat({ serverUrl = '', threadId, onThreadCreated, onThreadMissing, model: selectedModel, thinking, planMode, onQueueCleared }: UseChatOptions) {
  // The reducer only uses the alias as a label; '' until the config is known.
  const model = selectedModel ?? '';
  const { state, sendUserMessage, handleWireEvent, restoreMessages, clear } = useMessageReducer(
    'claude-code',
    model,
  );
  // The thread-load effect reads the label and `restoreMessages` (whose identity follows
  // `model`) through refs, NOT through its deps: the alias now changes on its own — ''
  // → the served default when the config arrives, a stale alias → the default, a
  // session-locked thread's alias restored — and a model change must never tear down and
  // refetch the thread (disconnecting its live stream, or ping-ponging with the
  // restore/fallback effects in `<ChatOverlay />` into an endless refetch).
  const modelLabelRef = useRef(model);
  modelLabelRef.current = model;
  const restoreMessagesRef = useRef(restoreMessages);
  restoreMessagesRef.current = restoreMessages;

  // Ref so `onEvent`'s identity stays stable (it feeds useEventStream's memo).
  const onQueueClearedRef = useRef(onQueueCleared);
  useEffect(() => {
    onQueueClearedRef.current = onQueueCleared;
  }, [onQueueCleared]);

  const currentThreadIdRef = useRef<string | null>(threadId);
  const loadingThreadRef = useRef<string | null>(null);
  // threadId utworzony przez biezacy stream (implicit-create przy threadId=null).
  // Sygnal dla efektu load-thread, ze zmiana threadId NIE jest switchem watku
  // i nie wolno robic teardownu trwajacej tury.
  const createdByActiveStreamRef = useRef<string | null>(null);
  /**
   * M53 `4333l1ew`: a thread just founded by „New conversation” (`markThreadFresh`).
   * It has no history to fetch, so the thread-load effect opens it straight in a
   * non-loading state (empty), without the skeleton.
   */
  const freshThreadRef = useRef<string | null>(null);
  /**
   * M53 `4333l1ew`: the history fetch state, keyed by the thread it describes. A
   * state recorded for another thread means nothing for the current one — see
   * `historyStatus` below.
   */
  const [historyState, setHistoryState] = useState<{ threadId: string | null; status: HistoryStatus }>({
    threadId: null,
    status: 'ready',
  });
  /**
   * M53 `03dshmgx` „Wysłanie”: settles the promise of the `sendMessage` in
   * flight — `true` once the server accepted the turn (its `connected` frame),
   * `false` when the request failed before that. Idempotent; null = none pending.
   */
  const sendAcceptRef = useRef<((accepted: boolean) => void) | null>(null);
  const isStreamingRef = useRef(false);
  /** C21: makes each synthetic warning block's toolUseId unique within a session. */
  const warningSeqRef = useRef(0);
  /**
   * Background tasks that already have a carrier block in the transcript. The
   * event family is upsert-shaped (any variant can arrive first), so placement
   * has to be idempotent on its own rather than trusting `_started` to be unique.
   */
  const seenBackgroundTaskIdsRef = useRef<Set<string>>(new Set());
  /**
   * Request ids whose read-only history card is already on screen — either
   * synthesized from a resolved replay event, or restored from persisted rows
   * that the joiner's history slice happened to keep (see the thread-load effect).
   * Either way the replay branch must not build a second card for them. Cleared
   * wherever `pendingUserInputs` is, since both describe the same turn.
   */
  const synthesizedUserInputsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    isStreamingRef.current = state.isStreaming;
  }, [state.isStreaming]);

  const [pendingUserInputs, setPendingUserInputs] = useState<UserInputRequest[]>([]);
  const [currentTodoItems, setCurrentTodoItems] = useState<TodoItem[] | null>(null);
  const [userPlanModes, setUserPlanModes] = useState<boolean[]>([]);
  const [userAnnotations, setUserAnnotations] = useState<Annotation[][]>([]);
  /**
   * 2.1.193 (M53 `yekka16t`, M05 `h7z5ejrq`): the origin of every `user` row of
   * the full history — `dispatch` renders the "Run update" bar instead of a
   * person's message. Indexed like `userPlanModes`; it comes with the history,
   * so the bar survives a reload. A message sent in this tab is `human`.
   */
  const [userOrigins, setUserOrigins] = useState<Array<'human' | 'dispatch'>>([]);
  /**
   * Origins of `user` rows the stream opened live (a merged `turn_start` with
   * `origin`), not yet written into `userOrigins`. The reducer appends the
   * row's bubble when it takes the event, so the effect below writes them at
   * the indices of the last user messages — see {@link applyLiveUserOrigins}.
   */
  const pendingLiveOriginsRef = useRef<Array<'human' | 'dispatch'>>([]);
  /** The `userMessageId` of the last `turn_start` seen: a continuation reuses it and opens no row. */
  const lastTurnUserMessageIdRef = useRef<string | null>(null);
  // Live, per-response usage. Trzy zrodla aktualizacji (w priorytecie):
  // 1) `assistant_message` event SSE → progress w trakcie tury (per asystent message)
  // 2) hydrate z `chat_thread.last_usage_json` przy loadThread / refetch (F5, switch)
  // Reducer w @inharness-ai/agent-chat sam ustawia `state.usage` na koncowy `result.usage`
  // (session-cumulative), ale serwer zapisuje per-turn snapshot do DB i live update tu —
  // dlatego return uzywa liveUsage z priorytetem nad state.usage.
  const [liveUsage, setLiveUsage] = useState<UsageStats | null>(null);
  // Live last-turn context window utilization (agent-chat 0.1.1: pole `contextSize`
  // na evencie `result`, nadpisywane — NIE sumować). Hydrate z `chat_thread.last_context_size`
  // (lub fallback z usage.inputTokens+outputTokens dla starych wątków pre-024).
  // Reducer wystawia `state.contextSize` na każdym `result`, ale `rowsToChatMessages`
  // nie populate `ChatMessage.contextSize` — RESTORE branch reducera nie odbuduje
  // wartości z DB. Stąd duplikujemy wzorzec `liveUsage` z dedykowanym fallbackiem.
  const [liveContextSize, setLiveContextSize] = useState<number | null>(null);
  // Flaga „join w toku" — true od momentu wykrycia żywej tury (`isLive`) do zamknięcia
  // resume-streamu (`joinStream` resolve). UI używa jej zamiennie ze `state.isStreaming`
  // żeby pokazać „streaming…" badge i Stop button także w oknie zanim dotrze `turn_start`
  // (reducer sam ustawi isStreaming dopiero po `turn_start`).
  const [isResuming, setIsResuming] = useState(false);
  // 0.1.69 Transagents: child banki surfaced in this panel (keyed by tool_use id).
  const [transagents, setTransagents] = useState<TransagentEntry[]>([]);
  // M53: engine-backgrounded tasks surfaced in this panel (keyed by taskId).
  const [backgroundTasks, setBackgroundTasks] = useState<BackgroundTaskEntry[]>([]);
  const backgroundTasksRef = useRef<BackgroundTaskEntry[]>(backgroundTasks);
  backgroundTasksRef.current = backgroundTasks;
  // 0.2.107: how the last held turn ended (null = no hold, or a quiet close).
  const [holdEnding, setHoldEnding] = useState<HoldEnding | null>(null);
  /**
   * A terminal `error` ends the hold. The server marks leftover tasks
   * `abandoned` in the database only — no SSE follows — so the local entries are
   * flipped here too, or the "waiting for N" spinner would outlive the turn.
   */
  const endHold = useCallback((code: string | undefined, message?: string) => {
    const running = backgroundTasksRef.current.filter((t) => t.status === 'running').length;
    // The hold cap always ends a HOLD — also one kept only by a delegation, with
    // no background task of ours running — so its ending is shown regardless.
    const holdExpired = code === 'BACKGROUND_HOLD_EXPIRED';
    if (running === 0 && !holdExpired) return;
    setHoldEnding({
      kind: holdEndingKindFor(code),
      abandoned: running,
      ...(holdExpired && message ? { detail: message } : {}),
    });
    if (running === 0) return;
    setBackgroundTasks((prev) =>
      prev.map((t) => (t.status === 'running' ? { ...t, status: 'abandoned' } : t)),
    );
  }, []);
  // Any turn that starts streaming retires the previous ending — including one
  // this tab did not `send` (joined from another tab, merged-queue dispatch).
  // Clearing only in `send` let a stale "stopped by you" line reappear under a
  // later turn that closed quietly.
  useEffect(() => {
    if (state.isStreaming) setHoldEnding(null);
  }, [state.isStreaming]);
  // 0.2.109: between a non-terminal `result` and `done` (see `nextParked`).
  const [isParked, setIsParked] = useState(false);
  /**
   * 0.2.114: start of the turn clock (epoch ms; see `nextTurnStartedAt`). The
   * sending tab never gets the turn's first `turn_start`, so it counts from its
   * own send until one arrives; a joiner has none (no clock) until the replayed
   * `turn_start` lands.
   */
  const [turnStartedAt, setTurnStartedAt] = useState<number | null>(null);
  /**
   * 0.2.114: subagent work-clock starts by taskId — receipt of `subagent_started`,
   * or else the `chat_subagent_task.created_at` of a cold load. First wins.
   */
  const [subagentStartedAt, setSubagentStartedAt] = useState<ReadonlyMap<string, number>>(() => new Map());
  /**
   * 0.2.109: the assistant message the open iteration's `turn_start` opened. A
   * mid-turn `user_message` finalizes that message and opens another, so
   * `msg.isStreaming` alone would call a delegation still running in the
   * finalized one "interrupted" — see `openTurnMessageIds`.
   */
  const [openTurnAssistantId, setOpenTurnAssistantId] = useState<string | null>(null);
  // Active thread metadata sourced from GET /api/threads/:id (the same fetch that
  // loads messages below). The header/model-lock controls read it from here instead
  // of the paginated thread list, so they stay correct for threads beyond page 1.
  const [activeThreadMeta, setActiveThreadMeta] = useState<ChatThread | null>(null);
  /**
   * 2.1.87 M53: `tool_result`s the replay buffer degraded (`truncated: true`,
   * empty `summary` — the reducer keeps neither the flag nor any content). The
   * card shows the truncation marker for them until `done`; then the full rows
   * are fetched from thread history into `overrides`. The ref mirrors
   * `degraded` so the `done` branch reads it without a stale closure.
   */
  const [toolResultReplay, setToolResultReplay] = useState<ToolResultReplayState>(EMPTY_TOOL_RESULT_REPLAY);
  const degradedResultIdsRef = useRef<Set<string>>(new Set());

  const loadDegradedResults = useCallback(async () => {
    const tid = currentThreadIdRef.current;
    const ids = degradedResultIdsRef.current;
    if (!tid || ids.size === 0) return;
    try {
      const res = await apiFetch(`${serverUrl}/api/threads/${tid}`);
      if (!res.ok || currentThreadIdRef.current !== tid) return;
      const payload = (await res.json()) as { data: ChatThreadDetail };
      const found = degradedOverridesFromRows(payload.data.messages, ids);
      if (found.size === 0) return;
      setToolResultReplay((prev) => ({ degraded: prev.degraded, overrides: new Map([...prev.overrides, ...found]) }));
    } catch {
      // Best effort: the marker stays, and a reload reads the same rows.
    }
  }, [serverUrl]);

  const onEvent = useCallback(
    (event: WireEvent) => {
      setIsParked((prev) => nextParked(prev, event as { type: string; code?: string }));
      setTurnStartedAt((prev) => nextTurnStartedAt(prev, event));
      if (event.type === 'turn_start') {
        setOpenTurnAssistantId(event.assistantMessageId);
        // 2.1.193 (M53 `yekka16t`, `gen9181n`): a `turn_start` that opens a new
        // `user` row and names its origin — a dispatch message delivered while
        // the tab has the thread open renders as the "Run update" bar at once.
        const origin = liveTurnStartOrigin(event, lastTurnUserMessageIdRef.current);
        lastTurnUserMessageIdRef.current = (event as { userMessageId?: string }).userMessageId ?? null;
        if (origin) pendingLiveOriginsRef.current = [...pendingLiveOriginsRef.current, origin];
      }
      if (event.type === 'subagent_started') {
        const { taskId } = event;
        setSubagentStartedAt((prev) => (prev.has(taskId) ? prev : new Map(prev).set(taskId, Date.now())));
      }
      const ext = event as WireEventExtended;
      if (ext.type === 'tool_result' && (ext as { truncated?: unknown }).truncated === true) {
        const id = ext.toolUseId;
        degradedResultIdsRef.current = new Set(degradedResultIdsRef.current).add(id);
        setToolResultReplay((prev) => ({ degraded: degradedResultIdsRef.current, overrides: prev.overrides }));
      }
      if (ext.type === 'done' && degradedResultIdsRef.current.size > 0) void loadDegradedResults();
      // 2.1.193 (M53 `m05subag`): a question of a delegated turn is seen in the
      // caller's panel and in the delegated thread, and the first answer, from
      // either place, closes it in both — the other place learns it from the
      // stream (`questionClosedBy`).
      const closedQuestion = questionClosedBy(ext as { type: string; toolUseId?: unknown; requestId?: unknown });
      if (closedQuestion !== null) {
        setPendingUserInputs((prev) => retirePendingQuestions(prev, closedQuestion));
      }
      // A signal only: nothing for the transcript reducer.
      if ((ext as { type: string }).type === USER_INPUT_RESOLVED_EVENT) return;
      if (ext.type === 'transagent_started') {
        const { toolUseId, contextType } = ext;
        const childThreadId = ext.threadId ?? ext.childThreadId;
        const anchor = {
          childThreadId,
          project: ext.project ?? null,
          turnMessageId: typeof ext.turnMessageId === 'number' ? ext.turnMessageId : null,
        };
        setTransagents((prev) =>
          prev.some((t) => t.toolUseId === toolUseId)
            ? prev.map((t) => (t.toolUseId === toolUseId ? { ...t, ...anchor, status: 'running' } : t))
            : [...prev, { toolUseId, contextType, status: 'running', ...anchor }],
        );
        return;
      }
      if (ext.type === 'transagent_completed') {
        const { toolUseId, summary } = ext;
        const status: TransagentEntry['status'] = ext.status === 'error' ? 'error' : 'completed';
        setTransagents((prev) =>
          prev.map((t) =>
            t.toolUseId === toolUseId ? { ...t, status, ...(summary !== undefined ? { summary } : {}) } : t,
          ),
        );
        return;
      }
      // M53: background-task lifecycle. Every variant UPSERTS by taskId — progress
      // and completed can legitimately arrive before `started` (replay-buffer
      // ordering, or a completed-only fast task), so a plain map that dropped the
      // update on a missing entry would lose the task. Kept out of the lib reducer
      // (early return) — it has no background-task block; this panel is custom.
      /**
       * Place the block IN THE TURN — same synthetic-carrier trick as
       * WARNING_TOOL_NAME, for the same reason: `UIContentBlock` is the
       * library's and a new variant is not ours to add, but a tool call is a
       * block the reducer already orders for us.
       *
       * Called from ALL THREE lifecycle variants, not just `_started`, because
       * `_started` is not guaranteed to be seen: the replay buffer is reset at
       * every merged-dispatch `turn_start`, so a client joining during a
       * continuation turn replays the `_completed` of a task that started in the
       * previous iteration and never its `_started`. Placing only there left
       * such a task in the registry — counted by the hold spinner — with no
       * panel ever rendered for it.
       *
       * Idempotent on taskId: a second carrier would render the panel twice.
       */
      const placeBackgroundTaskCarrier = (taskId: string) => {
        if (seenBackgroundTaskIdsRef.current.has(taskId)) return;
        seenBackgroundTaskIdsRef.current.add(taskId);
        handleWireEvent({
          type: 'tool_use',
          toolUseId: `bgtask-${taskId}`,
          toolName: BACKGROUND_TASK_TOOL_NAME,
          input: { taskId },
          isSubagent: false,
        });
      };

      if (ext.type === 'background_task_started') {
        const now = Date.now();
        setBackgroundTasks((prev) => applyBackgroundTaskStarted(prev, ext, now));
        placeBackgroundTaskCarrier(ext.taskId);
        return;
      }
      if (ext.type === 'background_task_progress') {
        const { taskId, taskType, description, status, outputFile } = ext;
        setBackgroundTasks((prev) =>
          upsertBackgroundTask(prev, taskId, (e) => ({
            taskId,
            taskType,
            description: description ?? e?.description ?? '',
            status: status ?? e?.status ?? 'running',
            outputFile: outputFile ?? e?.outputFile ?? null,
            summary: e?.summary ?? null,
            startedAt: e?.startedAt ?? null,
          })),
        );
        placeBackgroundTaskCarrier(taskId);
        return;
      }
      if (ext.type === 'background_task_completed') {
        const { taskId, taskType, status, outputFile, summary } = ext;
        setBackgroundTasks((prev) =>
          upsertBackgroundTask(prev, taskId, (e) => ({
            taskId,
            taskType,
            description: e?.description ?? '',
            status,
            outputFile: outputFile ?? e?.outputFile ?? null,
            summary: summary ?? e?.summary ?? null,
            startedAt: e?.startedAt ?? null,
          })),
        );
        placeBackgroundTaskCarrier(taskId);
        return;
      }
      if (ext.type === 'user_input_request') {
        /**
         * A RESOLVED request is history, not a prompt. It reaches us only from
         * the replay buffer of a turn that is still running (F5, or a thread
         * switch away and back) — the question was already answered, so putting
         * it back in `pendingUserInputs` would hide the composer behind a card
         * whose submit answers `404 no pending input for that requestId`.
         *
         * It cannot simply be dropped either: a mid-turn joiner restores
         * persisted history only up to BEFORE the last user message, so the
         * `user_input_request` / `user_input_response` rows of the running turn
         * never arrive — this event is the only trace of the question the
         * current transcript will get. So synthesize the same pair of blocks
         * `rowsToChatMessages` builds from those rows, exactly the way the
         * `warning` branch below synthesizes its carrier `tool_use`.
         *
         * The `uir-` prefix is not cosmetic. The adapter uses
         * `requestId === ctx.toolUseID`, so an unprefixed id would collide with
         * the REAL `AskUserQuestion` tool_use/tool_result pair already in the
         * stream, and <BlockRenderer />'s first-match pairing would cross the
         * two.
         */
        const annotation = ext as ResolvedUserInputAnnotation;
        if (annotation.resolved) {
          const { requestId } = ext.request;
          if (synthesizedUserInputsRef.current.has(requestId)) return;
          synthesizedUserInputsRef.current.add(requestId);
          setPendingUserInputs((prev) => prev.filter((r) => r.requestId !== requestId));
          handleWireEvent({
            type: 'tool_use',
            toolUseId: `uir-${requestId}`,
            toolName: USER_INPUT_TOOL_NAME,
            input: ext.request,
            isSubagent: false,
          });
          if (annotation.response) {
            handleWireEvent({
              type: 'tool_result',
              toolUseId: `uir-${requestId}`,
              summary: JSON.stringify(annotation.response),
              isSubagent: false,
            });
          }
          return;
        }
        setPendingUserInputs((prev) =>
          prev.some((r) => r.requestId === ext.request.requestId) ? prev : [...prev, ext.request],
        );
        return;
      }
      /**
       * `items` is ALWAYS a complete snapshot — do not add a client-side merge.
       *
       * The per-item vs whole-replacement distinction is real, but it is the
       * ADAPTER's job and it already does it: `TodoWrite` rebuilds the list from
       * its input, while the `TaskCreate`/`TaskGet`/`TaskUpdate`/`TaskList`
       * family goes through `mergeTaskToolInputIntoSnapshot` against the
       * adapter's own `lastTodoSnapshot`. By the time the event reaches us both
       * paths have collapsed into one full list, so merging again here would
       * apply the same update twice.
       *
       * The `Task*` tool calls themselves never arrive as `tool_use`: the
       * adapter rewrites that content block into a `todoList` block, which is
       * also why no `tool_result` echo needs suppressing on this side.
       */
      if (ext.type === 'todo_list_updated' && !ext.isSubagent) {
        setCurrentTodoItems(ext.items.length > 0 ? ext.items : null);
      }
      if (ext.type === 'assistant_message') {
        const msg = (ext as { message: NormalizedMessage }).message;
        if (!msg.subagentTaskId && msg.usage) {
          setLiveUsage(msg.usage);
        }
      }
      if (ext.type === 'result') {
        const cs = (ext as { contextSize?: number }).contextSize;
        if (typeof cs === 'number') setLiveContextSize(cs);
      }
      // M53 (D4): restore cleared queue texts into the composer. Arrives both
      // from the SSE broadcast and synthesized by useEventStream.abort. The
      // reducer (below) drops the chips; the composer text is component-owned.
      if (ext.type === 'queue_cleared') {
        const texts = (ext as { texts?: string[] }).texts ?? [];
        if (texts.length > 0) onQueueClearedRef.current?.(texts);
      }
      // Surface SSE `error` events as a toast. Without this, adapter pass-through
      // errors (e.g. AdapterInitError, phase:'init') only set the reducer's
      // `state.error` — which nothing renders — so the turn dies silently.
      // The network-failure toast lives in `onError`; this is its SSE-event peer.
      // Skip ABORTED (user pressed Stop) to avoid noise on intentional cancels.
      // 0.2.107: IDLE_TIMEOUT / TIMEOUT get their own wording (`terminalErrorToast`).
      if (ext.type === 'error') {
        const formatted = formatStreamError(ext);
        const t = terminalErrorToast(ext.code, formatted);
        if (t) toast[t.level](t.message);
        endHold(ext.code, formatted);
      }
      /**
       * C21: `warning` reaches the transcript by being translated into a
       * synthetic `tool_use`, exactly as `user_input_request` is
       * (USER_INPUT_TOOL_NAME). The reducer and `UIContentBlock` are the
       * library's, so a new block variant is not ours to add — but a tool call
       * IS a block the reducer already places in order, live, and that ordering
       * is the whole point: a warning rendered after the turn tells you the
       * guarantee weakened at some unspecified moment.
       *
       * The persisted row (role `warning`) rebuilds this same block on reload,
       * so one renderer serves both paths.
       */
      if (ext.type === 'warning') {
        warningSeqRef.current += 1;
        // The field names are the library's (`toolUseId`/`toolName`), not the
        // adapter's (`id`/`name`): the reducer copies them verbatim, so a cast
        // over the wrong names silently produced `toolName: undefined`, missed
        // the WARNING_TOOL_NAME branch in <BlockRenderer /> and crashed the whole
        // overlay inside <ToolCard />. No cast here on purpose — it is what makes
        // the compiler catch this drift next time.
        handleWireEvent({
          type: 'tool_use',
          toolUseId: `warning-${warningSeqRef.current}`,
          toolName: WARNING_TOOL_NAME,
          input: { message: ext.message },
          isSubagent: false,
        });
        return;
      }
      handleWireEvent(event);
    },
    [handleWireEvent, endHold, loadDegradedResults],
  );
  const onError = useCallback(
    (error: Error) => {
      // A send not yet accepted by the server has failed.
      sendAcceptRef.current?.(false);
      setIsParked(false);
      setTurnStartedAt(null);
      handleWireEvent({ type: 'error', error: error.message, code: 'NETWORK_ERROR' });
      toast.error(`Chat stream disconnected: ${error.message}`);
    },
    [handleWireEvent],
  );
  const onConnected = useCallback(
    (_requestId: string, tid: string, frame: ConnectedFrame) => {
      // M53 `03dshmgx`: the server accepted the message of the pending send.
      sendAcceptRef.current?.(true);
      // Guard: ignoruj `connected` ze streamow ktorych watek juz nie jest aktywny
      // w UI (uzytkownik przelaczyl sie zanim doszedl event z poprzedniego streamu).
      if (currentThreadIdRef.current && tid !== currentThreadIdRef.current) return;
      currentThreadIdRef.current = tid;
      /**
       * M53 `oo8qeekf` — the joined turn's replay buffer blew its budget, so the
       * replay that follows is an INCOMPLETE picture of the turn so far. The
       * server sets `replayTruncated` (only when true) on the live-join's
       * `connected` frame; agent-chat hands the whole frame here. Told once, as
       * a toast, rather than rendered inline: the gap is in the transcript we
       * are about to draw, so there is no single place in it to point at — and
       * the full content does come back from `chat_message` once the turn ends.
       */
      if (frame.replayTruncated === true) {
        toast.warning('Replay incomplete — full content will load once the turn finishes.');
      }
      if (tid && tid !== threadId) {
        createdByActiveStreamRef.current = tid;
        // The thread the running turn just founded: no history to fetch, its
        // first message is already on screen — never the loading state.
        setHistoryState({ threadId: tid, status: 'ready' });
        onThreadCreated?.(tid);
      }
    },
    [onThreadCreated, threadId],
  );

  const {
    startStream,
    joinStream,
    abort: abortStream,
    disconnect: disconnectStream,
    queueMessage: queueMessageRaw,
    cancelQueued: cancelQueuedRaw,
    clearQueue: clearQueueRaw,
  } = useEventStream({
    serverUrl,
    // M31: local transport targets the project-prefixed API. An explicit peer
    // serverUrl keeps the library defaults (`${serverUrl}/api/chat…`).
    ...(serverUrl === '' ? { endpoints: CHAT_ENDPOINTS } : {}),
    onEvent,
    onError,
    onConnected,
  });

  const sendMessage = useCallback(
    async (
      prompt: string,
      annotations: Annotation[] = [],
      currentPage?: string | null,
      currentPageRootId?: string | null,
      /**
       * 2.2.41 (M53 `xx8ptm4w`): a plan-mode state for THIS turn only, instead of
       * the hook's `planMode` (the popover choice) — a seeded thread's first turn.
       */
      turn?: { planMode?: boolean },
    ): Promise<boolean> => {
      if (state.isStreaming) return false;
      const turnPlanMode = typeof turn?.planMode === 'boolean' ? turn.planMode : planMode;
      if (!prompt.trim() && annotations.length === 0) return false;

      // Nowa tura przejmuje transport — `startStream` sam abortuje ewentualny join z F5.
      setIsResuming(false);
      setHoldEnding(null);
      setTurnStartedAt(Date.now());

      sendUserMessage(
        prompt.trim() ? prompt : `(${annotations.length} annotation${annotations.length === 1 ? '' : 's'} attached)`,
      );
      setUserPlanModes((prev) => [...prev, turnPlanMode]);
      setUserAnnotations((prev) => [...prev, annotations]);
      setUserOrigins((prev) => [...prev, 'human']);

      const body = {
        prompt,
        threadId: currentThreadIdRef.current ?? undefined,
        architecture: 'claude-code',
        // No alias yet (config still loading) → omit it; the server applies DEFAULT_MODEL.
        ...(selectedModel ? { model: selectedModel } : {}),
        planMode: turnPlanMode,
        // The level, never adapter fields: the server maps it (M05 `72e4sljl`). `off`
        // is sent as `effort: 'off'`, not as an absent field.
        ...(thinking ? { effort: thinking } : {}),
        ...(annotations.length ? { annotations } : {}),
        ...(currentPage ? { currentPage } : {}),
        ...(currentPageRootId ? { currentPageRootId } : {}),
      } as Parameters<typeof startStream>[0] & {
        annotations?: Annotation[];
        currentPage?: string;
        currentPageRootId?: string;
        effort?: ChatThinking;
        planMode?: boolean;
      };

      // M53 `03dshmgx` „Wysłanie”: resolve as soon as the server accepts the
      // turn (`connected`), or with `false` when the request fails before that —
      // the composer keeps its text and draft until then. A send still pending
      // from before is settled as not accepted.
      sendAcceptRef.current?.(false);
      let settled = false;
      let resolveAccepted!: (accepted: boolean) => void;
      const accepted = new Promise<boolean>((resolve) => {
        resolveAccepted = resolve;
      });
      const settle = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (sendAcceptRef.current === settle) sendAcceptRef.current = null;
        resolveAccepted(ok);
      };
      sendAcceptRef.current = settle;
      // The stream runs for the whole turn; ending without `connected` = not accepted.
      startStream(body).then(
        () => settle(false),
        () => settle(false),
      );
      return accepted;
    },
    [state.isStreaming, sendUserMessage, startStream, selectedModel, thinking, planMode],
  );

  // Stop działa dla obu trybów: `abortStream` (z @inharness-ai/agent-chat) POST-uje
  // `/api/chat/abort` z `requestId` zapamiętanym z eventu `connected` — zarówno dla
  // startStream, jak i joinStream. Serwer abortuje adapter → emituje error/done →
  // join feeduje je do reducera (finalize). Lokalny dispatch ABORTED daje natychmiastowy feedback.
  const abort = useCallback(() => {
    abortStream();
    setIsResuming(false);
    handleWireEvent({ type: 'error', error: 'Request aborted', code: 'ABORTED' });
    // Dispatched straight to the reducer, not through `onEvent` — and the aborted
    // SSE delivers no `done` — so `nextParked` never sees this terminal error.
    setIsParked(false);
    setTurnStartedAt(null);
    endHold('ABORTED');
    setPendingUserInputs([]);
    synthesizedUserInputsRef.current = new Set();
  }, [abortStream, handleWireEvent, endHold]);

  // M53: enqueue a message typed during a live turn. Returns true on success so
  // the caller can clear the composer; on failure the message stays put.
  const queueMessage = useCallback(
    async (prompt: string): Promise<boolean> => {
      const tid = currentThreadIdRef.current;
      if (!tid || !prompt.trim()) return false;
      try {
        await queueMessageRaw(tid, { prompt });
        return true;
      } catch (e) {
        toast.error(`Failed to queue message: ${(e as Error).message}`);
        return false;
      }
    },
    [queueMessageRaw],
  );

  // Cancel a single queued message; the UI updates from the SSE `queue_updated`.
  const cancelQueued = useCallback(
    (messageId: string) => {
      const tid = currentThreadIdRef.current;
      if (tid) void cancelQueuedRaw(tid, messageId);
    },
    [cancelQueuedRaw],
  );

  // Clear the whole queue; the server broadcasts `queue_cleared` (texts restored).
  const clearQueue = useCallback(() => {
    const tid = currentThreadIdRef.current;
    if (tid) void clearQueueRaw(tid);
  }, [clearQueueRaw]);

  const submitUserInput = useCallback(
    async (requestId: string, response: UserInputResponse) => {
      const threadIdForPost = currentThreadIdRef.current;
      const outcome = await postUserInput((init) => apiFetch(`${serverUrl}/api/chat/user-input`, init), {
        requestId,
        response,
        threadId: threadIdForPost,
      });
      if (outcome !== 'failed') setPendingUserInputs((prev) => prev.filter((r) => r.requestId !== requestId));
    },
    [serverUrl],
  );

  /**
   * M53 `4333l1ew` / `oo8qeekf`: fetch one thread's history and restore it. Called
   * by the thread-load effect and by `retryHistory` (which skips the effect's
   * teardown and its `loadingThreadRef` guard). Every write is guarded by
   * `currentThreadIdRef.current === tid`: the answer for a thread left in the
   * meantime neither ends the current thread's loading state nor brings its
   * messages into the current thread's list.
   */
  const loadThreadHistory = async (tid: string): Promise<void> => {
    const isCurrent = () => currentThreadIdRef.current === tid;
    try {
      const res = await apiFetch(`${serverUrl}/api/threads/${tid}`);
      // Race-guard: szybki A->B->A albo nowa tura wystartowana w trakcie fetcha.
      // Jezeli ref nie wskazuje juz na ten threadId — nie nadpisuj stanu.
      if (!res.ok) {
        if (isCurrent()) {
          clear();
          setCurrentTodoItems(null);
          setLiveUsage(null);
          setLiveContextSize(null);
          if (res.status === 404) {
            // The detail read's `404` belongs to the chat store's rule (M53
            // `m7finw6e`), never to the history error state.
            setHistoryState({ threadId: tid, status: 'ready' });
            onThreadMissing?.();
          } else {
            setHistoryState({ threadId: tid, status: 'error' });
          }
        }
        return;
      }
      if (!isCurrent()) return;
      // 0.2.52: `ChatThreadDetail` — the detail projection's own shape. The four
      // collections are REQUIRED here (the handler always attaches them, empty
      // array included) and absent from `GET /api/threads`, which is why they
      // are not fields on `ChatThread` itself.
      const payload = (await res.json()) as { data: ChatThreadDetail };
      // The body may land after a switch, too.
      if (!isCurrent()) return;
      const thread = payload.data;
      setActiveThreadMeta(thread);
      const subagentTasks = thread.subagentTasks;
      const bgTasks = thread.backgroundTasks;
      const queuedMessages = thread.queuedMessages;
      const fullMessages = rowsToChatMessages(thread.messages, subagentTasks, bgTasks);
      // Per-user metadata z PELNEJ historii — kolejnosc renderowanych user-messages
      // (sliced + dolozona przez turn_start) odpowiada pelnej liscie.
      setCurrentTodoItems(thread.currentTodoItems ?? null);
      setUserPlanModes(thread.messages.filter((m) => m.role === 'user').map((m) => m.planMode));
      setUserOrigins(thread.messages.filter((m) => m.role === 'user').map((m) => (m.origin === 'dispatch' ? 'dispatch' : 'human')));
      setUserAnnotations(
        thread.messages
          .filter((m) => m.role === 'user')
          .map((m) => parseContent(m.content).annotations ?? []),
      );
      setLiveUsage(thread.usage ?? null);
      setLiveContextSize(thread.contextSize ?? null);
      // 0.1.69 Transagents (F5): rebuild COMPLETED child panels from persisted
      // runTransagent tool_use+tool_result rows. In-flight children are not
      // reconstructed here — the live join replays `transagent_started` which
      // re-adds them via onEvent.
      setTransagents(reconstructTransagents(thread.messages));
      // M53 (F5 / cold reload): rebuild the background-task panel from persisted
      // rows. In-flight ('running') entries dedup against the live replay's
      // `background_task_started` (onEvent upserts by taskId).
      // Seed the carrier-dedup set from the rows `rowsToChatMessages` just
      // placed carriers for. Without this, a live `background_task_progress`
      // for a task still running across the reload would place a SECOND
      // carrier and render its panel twice.
      seenBackgroundTaskIdsRef.current = new Set(bgTasks.map((t) => t.taskId));
      // 0.2.114: the subagent clock's fallback start — before `joinStream`, so a
      // `subagent_started` replayed after F5 does not restart it at reload time.
      setSubagentStartedAt(startMapFromRows(subagentTasks));
      setBackgroundTasks(bgTasks.map(backgroundTaskEntryFromRow));

      // Zywa tura serwerowa, ktorej ta karta nie streamuje → wznow przez joinStream.
      // Przywracamy historie SPRZED biezacej tury (przed ostatnim user-message); turn_start
      // + replay z serwera odbuduja biezaca ture na zywo (bez duplikacji user message).
      if (thread.isLive && !isStreamingRef.current) {
        const rows = thread.messages;
        let lastUserIdx = -1;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i]?.role === 'user') {
            lastUserIdx = i;
            break;
          }
        }
        const slicedRows = lastUserIdx >= 0 ? rows.slice(0, lastUserIdx) : rows;
        const slicedMessages = rowsToChatMessages(slicedRows, subagentTasks, bgTasks);
        /**
         * The slice does not always cut ABOVE the running turn's questions.
         * A message pushed into a live session persists a `user` row mid-turn
         * (`agent-turn.ts`, the `user_message` case) WITHOUT re-seeding the
         * replay buffer — unlike the merged-queue dispatch, which resets it.
         * So when the agent asked a question, the user answered it and then
         * queued a message, the cut lands at the PUSHED row and the answered
         * question's rows are restored as history — while the replay buffer
         * still carries the same question, annotated.
         *
         * Claiming those request ids here means the replay branch in `onEvent`
         * leaves them to the restored history rather than synthesizing a second
         * identical card beside it.
         */
        for (const row of slicedRows) {
          if (row.role === 'user_input_request' && row.toolId) {
            synthesizedUserInputsRef.current.add(row.toolId);
          }
        }
        restoreMessagesRef.current(slicedMessages, thread.lastSessionId ?? undefined, 'claude-code', modelLabelRef.current, queuedMessages);
        // The history from before the turn is in: loading ends here, not after
        // the join (which lasts until the turn ends).
        setHistoryState({ threadId: tid, status: 'ready' });
        setIsResuming(true);
        // Fire-and-forget: fetch+restore konczy sie szybko (zwalnia loadingThreadRef),
        // a join trwa do konca tury. Kontynuacja po resolve obsluguje wyscig — tura
        // skonczyla sie zanim dolaczylismy → joinStream zwraca false (404) → pelna historia.
        void joinStream(tid).then((joined) => {
          if (!isCurrent()) return;
          setIsResuming(false);
          if (!joined) {
            restoreMessagesRef.current(fullMessages, thread.lastSessionId ?? undefined, 'claude-code', modelLabelRef.current, queuedMessages);
          }
        });
      } else {
        restoreMessagesRef.current(fullMessages, thread.lastSessionId ?? undefined, 'claude-code', modelLabelRef.current, queuedMessages);
        setHistoryState({ threadId: tid, status: 'ready' });
      }
    } catch {
      if (isCurrent()) {
        clear();
        setCurrentTodoItems(null);
        setLiveUsage(null);
        setLiveContextSize(null);
        setHistoryState({ threadId: tid, status: 'error' });
      }
    } finally {
      if (loadingThreadRef.current === tid) loadingThreadRef.current = null;
    }
  };
  // The effect and `retryHistory` call it through a ref, so its identity is no dep.
  const loadThreadHistoryRef = useRef(loadThreadHistory);
  loadThreadHistoryRef.current = loadThreadHistory;

  // Load thread history when threadId changes
  useEffect(() => {
    // Watek dopiero co utworzony przez aktywny stream (threadId: null -> tid).
    // Reducer juz streamuje pierwsza ture — NIE wolno robic clear()/disconnect().
    // Nie ma historii do pobrania: stan nie-ladujacy, wiadomosc z sendUserMessage zostaje.
    if (createdByActiveStreamRef.current && createdByActiveStreamRef.current === threadId) {
      createdByActiveStreamRef.current = null;
      currentThreadIdRef.current = threadId;
      loadingThreadRef.current = null;
      setHistoryState({ threadId, status: 'ready' });
      return;
    }
    // Posprzataj po poprzednim watku zanim cokolwiek zaladujemy:
    // - disconnectStream() zamyka lokalny SSE (POST oraz ewentualny join) BEZ abortu serwera;
    //   server-side adapter zyje dalej, a powrot na ten watek wznowi go przez joinStream.
    //   Stop button uzywa abort() — tam celowo zatrzymujemy ture po obu stronach.
    // - clear() zresetuje reducer (state.isStreaming -> false), dzieki czemu staleResponse
    //   przestanie blokowac load nowego watku.
    disconnectStream();
    setIsResuming(false);
    clear();
    setPendingUserInputs([]);
    synthesizedUserInputsRef.current = new Set();
    setCurrentTodoItems(null);
    setUserPlanModes([]);
    setUserAnnotations([]);
    setUserOrigins([]);
    pendingLiveOriginsRef.current = [];
    lastTurnUserMessageIdRef.current = null;
    setLiveUsage(null);
    setLiveContextSize(null);
    setTransagents([]);
    setBackgroundTasks([]);
    setSubagentStartedAt(new Map());
    setTurnStartedAt(null);
    setHoldEnding(null);
    // Carrier blocks live in the transcript we are about to replace, so the
    // "already placed" memory has to go with it — otherwise re-entering a thread
    // would suppress every block it placed the first time.
    seenBackgroundTaskIdsRef.current = new Set();
    degradedResultIdsRef.current = new Set();
    setToolResultReplay(EMPTY_TOOL_RESULT_REPLAY);
    setActiveThreadMeta(null);

    currentThreadIdRef.current = threadId;
    if (!threadId) return;
    // M53 `4333l1ew`: a thread founded by „New conversation” has no history —
    // empty at once, no loading state. Its metadata (header) is still read.
    if (freshThreadRef.current === threadId) {
      freshThreadRef.current = null;
      loadingThreadRef.current = null;
      setHistoryState({ threadId, status: 'ready' });
      void (async () => {
        try {
          const res = await apiFetch(`${serverUrl}/api/threads/${threadId}`);
          if (!res.ok || currentThreadIdRef.current !== threadId) return;
          const payload = (await res.json()) as { data: ChatThreadDetail };
          if (currentThreadIdRef.current === threadId) setActiveThreadMeta(payload.data);
        } catch {
          // Metadata only: the header falls back to the thread list.
        }
      })();
      return () => {
        disconnectStream();
        setIsResuming(false);
      };
    }
    // M53 `4333l1ew`: the loading state is set synchronously on every opening,
    // before the in-flight guard (StrictMode's second run keeps it).
    setHistoryState({ threadId, status: 'loading' });
    if (loadingThreadRef.current === threadId) return;
    loadingThreadRef.current = threadId;

    void loadThreadHistoryRef.current(threadId);

    return () => {
      disconnectStream();
      setIsResuming(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, serverUrl, clear, onThreadMissing, joinStream, disconnectStream]);

  /**
   * M53 `4333l1ew`: Retry of the history error state — back to loading and read
   * the current thread again. No teardown of a running stream, no in-flight guard.
   */
  const retryHistory = useCallback(() => {
    const tid = currentThreadIdRef.current;
    if (!tid) return;
    setHistoryState({ threadId: tid, status: 'loading' });
    void loadThreadHistoryRef.current(tid);
  }, []);

  /**
   * M53 `4333l1ew`: mark a thread just founded by „New conversation”, before it
   * becomes the active thread — it opens empty, without the loading state.
   */
  const markThreadFresh = useCallback((id: string) => {
    freshThreadRef.current = id;
    setHistoryState({ threadId: id, status: 'ready' });
  }, []);

  useEffect(() => {
    setPendingUserInputs([]);
    synthesizedUserInputsRef.current = new Set();
    setIsParked(false);
    setOpenTurnAssistantId(null);
  }, [threadId]);

  // Writes the origins of the rows the stream opened live, once the reducer
  // has placed their bubbles (see `pendingLiveOriginsRef`).
  useEffect(() => {
    const pending = pendingLiveOriginsRef.current;
    if (pending.length === 0) return;
    pendingLiveOriginsRef.current = [];
    const userCount = state.messages.filter((m) => m.role === 'user').length;
    setUserOrigins((prev) => applyLiveUserOrigins(prev, userCount, pending));
  }, [state.messages]);

  const heldBackgroundTaskCount = backgroundTasks.filter((t) => t.status === 'running').length;
  // Every message from the open iteration's `turn_start` onward, while streaming
  // — plus the streaming message itself, which covers the window before it.
  const openTurnStart = state.isStreaming && openTurnAssistantId
    ? state.messages.findIndex((m) => m.id === openTurnAssistantId)
    : -1;
  const openTurnMessageIds = new Set(
    state.messages
      .filter((m, i) => m.isStreaming || (openTurnStart >= 0 && i >= openTurnStart))
      .map((m) => m.id),
  );
  // A live delegation = a `running` subagent card anywhere in the open turn —
  // not only in its last message, which a mid-turn push replaces.
  const liveDelegation = state.messages.some(
    (m) =>
      openTurnMessageIds.has(m.id) &&
      m.blocks.some((b) => b.type === 'subagent' && b.status === 'running'),
  );

  // A state recorded for another thread says nothing about this one: an opened
  // thread without its own state yet is loading; no thread at all has no history.
  const historyStatus: HistoryStatus = !threadId
    ? 'ready'
    : historyState.threadId === threadId
      ? historyState.status
      : 'loading';

  return {
    messages: state.messages,
    /** M53 `4333l1ew`: the history fetch state of the current thread. */
    historyStatus,
    /** M53 `4333l1ew`: Retry of the history error state — reads the current thread again. */
    retryHistory,
    /** M53 `4333l1ew`: a thread founded by „New conversation” opens empty, without loading. */
    markThreadFresh,
    /** 2.1.87: degraded replay results and their post-turn content, for `ToolResultReplayContext`. */
    toolResultReplay,
    isStreaming: state.isStreaming,
    isResuming,
    error: state.error,
    usage: liveUsage ?? state.usage,
    contextSize: liveContextSize ?? state.contextSize,
    sendMessage,
    abort,
    pendingUserInputs,
    submitUserInput,
    currentTodoItems,
    userPlanModes,
    userAnnotations,
    userOrigins,
    // M53: the queue (over the M05 queue routes)
    queuedMessages: state.queuedMessages,
    queueMessage,
    cancelQueued,
    clearQueue,
    // 0.1.69 Transagents
    transagents,
    // M53: engine-backgrounded tasks
    backgroundTasks,
    /**
     * How many background tasks the turn is currently waiting on — the "hold".
     *
     * Derived from OUR OWN registry (started minus completed), never from
     * adapter data: `result.backgroundTasks` (forwarded as-is) is a snapshot
     * the continuation's `result` does not retract, and
     * `AdapterBackgroundHoldExpiredError` carries no task list. Counts
     * background tasks ONLY — never subagent delegations. Feeds the
     * "waiting for N background tasks" spinner via `busyIndicator`.
     */
    heldBackgroundTaskCount,
    /** 0.2.109: the turn is parked — after a non-terminal `result`, before `done`. */
    isParked,
    /** 0.2.114: start of the turn clock shown by the streaming bubble (null = no clock). */
    turnStartedAt,
    /** 0.2.114: subagent work-clock starts by taskId (<SubagentPanel /> header). */
    subagentStartedAt,
    /** 0.2.109: ids of the messages that belong to the still-open turn (`turnOpen`). */
    openTurnMessageIds,
    /** 0.2.109: which busy indicator the parked turn shows (`turnBusyIndicator`). */
    busyIndicator: turnBusyIndicator({ isParked, heldBackgroundTaskCount, liveDelegation }),
    /**
     * 0.2.107: the hold indicator's terminal state — which of the four endings
     * (user abort, idle clock, backstop, hold cap) closed a held turn. Null
     * while holding, and after a quiet close.
     */
    holdEnding,
    // P2: active thread metadata (from GET /api/threads/:id), list-independent.
    activeThreadMeta,
  };
}

/**
 * 2.1.193 (M53 `m05subag`): which live questions a stream event closes — the
 * question it answers, or every one. An agent question blocks its turn until it
 * is answered, so the paired `tool_result` of a model-tool question
 * (`requestId === toolUseId`) closes it, and `done` closes whatever is left.
 * This is how the place a question was NOT answered from learns that it was:
 * the caller's panel and the delegated thread both watch the same stream.
 * An MCP elicitation has no `tool_result` under its own id, so the server
 * also emits `user_input_resolved` with the `requestId` whenever a question is
 * answered or cancelled — that closes it too, whatever its source.
 * `null` = the event closes nothing.
 */
export const USER_INPUT_RESOLVED_EVENT = 'user_input_resolved';

export function questionClosedBy(event: {
  type: string;
  toolUseId?: unknown;
  requestId?: unknown;
}): string | 'all' | null {
  if (event.type === 'done') return 'all';
  if (event.type === USER_INPUT_RESOLVED_EVENT) {
    return typeof event.requestId === 'string' ? event.requestId : null;
  }
  if (event.type === 'tool_result' && typeof event.toolUseId === 'string') return event.toolUseId;
  return null;
}

/** `pending` without the questions `closed` names; the same array when none is. */
export function retirePendingQuestions(pending: UserInputRequest[], closed: string | 'all'): UserInputRequest[] {
  if (pending.length === 0) return pending;
  if (closed === 'all') return [];
  return pending.some((r) => r.requestId === closed) ? pending.filter((r) => r.requestId !== closed) : pending;
}

/** 0.1.69: name of the runTransagent tool as persisted in tool_use rows. */
export const TRANSAGENT_TOOL_NAME = 'mcp__transagent-tools__runTransagent';

/**
 * 2.1.193 (M46 `tqbxcoye`): the anchor a `runTransagent` tool_result carries —
 * `project`, `threadId` and `turnMessageId` of the delegated turn, in the answer
 * and in an `isError` after the thread was founded. `null` when the result names
 * no thread (a refusal before founding, an old failed delegation).
 */
export function transagentAnchorOf(
  resultContent: string,
): { isError: boolean; threadId: string | null; project: string | null; turnMessageId: number | null } {
  let isError = false;
  let body: unknown = null;
  try {
    const row = JSON.parse(resultContent) as { isError?: unknown; summary?: unknown };
    isError = row.isError === true;
    body = typeof row.summary === 'string' ? JSON.parse(row.summary) : row.summary;
  } catch {
    /* not JSON — no anchor */
  }
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return {
    isError,
    threadId: typeof b.threadId === 'string' && b.threadId !== '' ? b.threadId : null,
    project: typeof b.project === 'string' && b.project !== '' ? b.project : null,
    turnMessageId: typeof b.turnMessageId === 'number' ? b.turnMessageId : null,
  };
}

/** The `contextType` of a persisted `tool_use(runTransagent)` row's input, if any. */
function transagentContextTypeOf(toolUseContent: string): string | null {
  try {
    const parsed = JSON.parse(toolUseContent) as { input?: { contextType?: unknown } };
    const value = parsed.input?.contextType;
    return typeof value === 'string' && value !== '' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Rebuild the panels of FINISHED delegations from the caller's persisted rows.
 *
 * 2.1.193 (M46 `tqbxcoye`): after the turn the panel's anchor is the call's
 * `tool_result`, whose answer carries `project`, `threadId` and the turn marker
 * `turnMessageId` — the panel reads that one turn of the delegated thread, in
 * the project it lies in. An old delegation's result carries `threadId` without
 * `project` (the current project) and without a marker (the whole thread: it had
 * one thread per call). A result naming no thread stays a plain tool card that
 * shows its error. The panel's `contextType` comes from the call's own
 * `input.contextType`, `'default'` when absent.
 * Calls without a tool_result are in flight and left to the live
 * `transagent_started` replay.
 */
export function reconstructTransagents(rows: ChatMessageRow[]): TransagentEntry[] {
  const out: TransagentEntry[] = [];
  for (const row of rows) {
    if (row.role !== 'tool_use' || row.toolName !== TRANSAGENT_TOOL_NAME || !row.toolId) continue;
    const result = rows.find((r) => r.role === 'tool_result' && r.toolId === row.toolId);
    if (!result) continue; // in-flight — handled by live replay
    const anchor = transagentAnchorOf(result.content);
    // A result naming no thread (a refusal before founding, an old failed
    // delegation) stays the plain tool card, which shows the error.
    if (anchor.threadId === null) continue;
    out.push({
      toolUseId: row.toolId,
      childThreadId: anchor.threadId,
      contextType: transagentContextTypeOf(row.content) ?? 'default',
      status: anchor.isError ? 'error' : 'completed',
      project: anchor.project,
      turnMessageId: anchor.turnMessageId,
    });
  }
  return out;
}

/**
 * 2.1.193 (M46 `tqbxcoye`, M53 `oo8qeekf`): the delegated thread's history
 * narrowed to the turn of the marker — from the row `turnMessageId` (the turn's
 * first row) up to the next `user` row, where the next turn begins. Without a
 * marker the whole history (an old delegation).
 *
 * Known limitation: the rows carry no turn boundary of their own. A message
 * queued into the delegated thread WHILE the delegated turn runs is delivered as
 * the turn's merged dispatch and persisted as a `user` row inside that same
 * turn; the slice ends there, so the panel rebuilt from history (after the turn,
 * after F5) shows the delegated turn up to that message and not the merged
 * continuation behind it. The live panel (nested live-join) is not affected, and
 * the whole turn stays readable in the delegated thread itself. Telling a merged
 * dispatch apart from the next turn would need a turn boundary in the rows.
 */
export function sliceDelegatedTurn(rows: ChatMessageRow[], turnMessageId: number | null | undefined): ChatMessageRow[] {
  if (turnMessageId == null) return rows;
  const start = rows.findIndex((r) => r.id >= turnMessageId);
  if (start < 0) return [];
  let end = rows.length;
  for (let i = start + 1; i < rows.length; i++) {
    if (rows[i]!.role === 'user') {
      end = i;
      break;
    }
  }
  return rows.slice(start, end);
}

// --- Format SSE `error` events into a human-readable toast message ---

// Adapter error class name → friendly prefix (from @inharness-ai/agent-adapters).
const ERROR_NAME_LABEL: Record<string, string> = {
  AdapterInitError: 'Failed to start agent',
  AdapterTimeoutError: 'Agent timed out',
  AdapterAbortError: 'Agent aborted',
  AdapterError: 'Agent error',
};

// Node syscall error codes (error.cause.code) → friendly reason.
const CAUSE_CODE_LABEL: Record<string, string> = {
  EEXIST: 'resource already exists',
  ENOENT: 'not found',
  EACCES: 'permission denied',
};

/**
 * Build a toast message from an SSE `error` event. Handles both wire shapes:
 *  - catch-block: `{ error: string, code }` → use the string as-is.
 *  - adapter pass-through: `{ error: { name, adapter, cause }, phase }` →
 *    compose from the known fields. Always returns something readable — never
 *    `"[object Object]"`.
 */
function formatStreamError(event: { error?: unknown }): string {
  const raw = event.error;

  // 1) String payload (server catch-block path), e.g. the AGENT_UNAVAILABLE hint.
  if (typeof raw === 'string' && raw.trim()) return raw;

  // 2) Object payload (adapter pass-through).
  if (raw && typeof raw === 'object') {
    const err = raw as { name?: string; adapter?: string; message?: string; cause?: unknown };
    let msg = err.name ? ERROR_NAME_LABEL[err.name] ?? 'Agent error' : 'Agent error';
    if (err.adapter) msg += ` (${err.adapter})`;

    const cause = err.cause as { code?: string } | undefined;
    if (cause && typeof cause === 'object' && typeof cause.code === 'string') {
      msg += `: ${CAUSE_CODE_LABEL[cause.code] ?? cause.code}`;
    } else if (err.message) {
      msg += `: ${err.message}`;
    }
    return msg;
  }

  // 3) Hard fallback.
  return 'Agent error';
}

// --- Convert persisted chat_message rows into UI ChatMessage[] ---

interface PersistedContent {
  text?: string;
  thinking?: boolean;
  input?: unknown;
  summary?: string;
  isError?: boolean;
  annotations?: Annotation[];
}

export const USER_INPUT_TOOL_NAME = '__user_input__';
/** C21: not a real tool — the carrier for an adapter warning inside the transcript. */
export const WARNING_TOOL_NAME = '__warning__';
/**
 * 0.2.50: not a real tool either — the carrier that puts the "Background tasks"
 * block AT TURN LEVEL, in stream order, instead of in a flat list appended after
 * the whole conversation.
 *
 * It is a block of the turn rather than a child of the `tool_use` card that
 * spawned the task, because the contract gives no `toolUseId` on the
 * `background_task_*` family — there is nothing to nest it under. Correlating
 * heuristically (by taskType, by ordering, by parsing the Bash command) was
 * considered and rejected.
 *
 * The block carries only the `taskId`; the mutable state (status, outputFile,
 * summary) is looked up live from the hook's registry at render time, since
 * `_progress` and `_completed` keep arriving after the block is placed.
 */
export const BACKGROUND_TASK_TOOL_NAME = '__background_task__';

function parseContent(raw: string): PersistedContent {
  try {
    return JSON.parse(raw) as PersistedContent;
  } catch {
    return { text: raw };
  }
}

function parseRaw(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * 2.1.87 M53: the persisted content (`summary`) of the given degraded tool
 * results, by `toolUseId` — the same string the live stream would have carried.
 */
export function degradedOverridesFromRows(
  rows: ReadonlyArray<ChatMessageRow>,
  ids: ReadonlySet<string>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of rows) {
    if (row.role !== 'tool_result' || !row.toolId || !ids.has(row.toolId)) continue;
    try {
      const parsed = JSON.parse(row.content) as { summary?: unknown };
      if (typeof parsed.summary === 'string' && parsed.summary) out.set(row.toolId, parsed.summary);
    } catch {
      // A malformed row stays degraded.
    }
  }
  return out;
}

export function rowsToChatMessages(
  rows: ChatMessageRow[],
  subagentTasks: ChatSubagentTask[],
  backgroundTasks: ChatBackgroundTask[] = [],
): import('@inharness-ai/agent-chat').ChatMessageType[] {
  type UIBlock = import('@inharness-ai/agent-chat').UIContentBlock;
  type UIMsg = import('@inharness-ai/agent-chat').ChatMessageType;
  type SubagentBlock = Extract<UIBlock, { type: 'subagent' }>;

  const tasksById = new Map<string, ChatSubagentTask>();
  for (const t of subagentTasks) tasksById.set(t.taskId, t);

  const msgs: UIMsg[] = [];
  let currentAssistant: UIMsg | null = null;
  let subagentBlocks = new Map<string, SubagentBlock>();

  const startAssistant = (ts: string) => {
    currentAssistant = {
      id: `msg-${msgs.length}`,
      role: 'assistant',
      blocks: [],
      timestamp: ts,
      isStreaming: false,
    };
    msgs.push(currentAssistant);
    subagentBlocks = new Map();
  };

  const getOrCreateSubagent = (taskId: string, ts: string): SubagentBlock => {
    const existing = subagentBlocks.get(taskId);
    if (existing) return existing;
    const task = tasksById.get(taskId);
    const nested: UIMsg = {
      id: `sub-${taskId}`,
      role: 'assistant',
      blocks: [],
      timestamp: ts,
      isStreaming: false,
    };
    const block: SubagentBlock = {
      type: 'subagent',
      taskId,
      toolUseId: task?.toolUseId ?? '',
      description: task?.description ?? 'Subagent',
      status: task?.status ?? 'completed',
      summary: task?.summary ?? undefined,
      messages: [nested],
    };
    subagentBlocks.set(taskId, block);
    currentAssistant!.blocks.push(block);
    return block;
  };

  const appendToContainer = (block: UIBlock, taskId: string | null, ts: string) => {
    if (taskId) {
      const sub = getOrCreateSubagent(taskId, ts);
      const nested = sub.messages[0];
      if (nested) nested.blocks.push(block);
    } else {
      currentAssistant!.blocks.push(block);
    }
  };

  /**
   * Background tasks live in `chat_background_task`, NOT in `chat_message`, so
   * unlike every other block on this list they have no row to be reached from.
   * Without an explicit pass they simply never render after a reload: the live
   * `onEvent` branch places their carrier, a cold load has no events, and the
   * hydrated `backgroundTasks` state would sit there referenced by nothing.
   *
   * Anchored by `createdAt` against the row stream, which is the closest thing
   * to the position the carrier had when it was placed live.
   */
  const pendingBgTasks = [...backgroundTasks].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
  );
  let nextBgTask = 0;

  const flushBackgroundTasksBefore = (timestamp: string) => {
    while (nextBgTask < pendingBgTasks.length && pendingBgTasks[nextBgTask]!.createdAt <= timestamp) {
      const task = pendingBgTasks[nextBgTask++]!;
      if (!currentAssistant) startAssistant(task.createdAt);
      // The same synthetic carrier the live branch in `onEvent` produces, down
      // to the `bgtask-` id prefix, so a reload renders the panel identically.
      currentAssistant!.blocks.push({
        type: 'toolUse',
        toolUseId: `bgtask-${task.taskId}`,
        toolName: BACKGROUND_TASK_TOOL_NAME,
        input: { taskId: task.taskId },
        collapsed: true,
      });
    }
  };

  for (const row of rows) {
    const parsed = parseContent(row.content);
    // Before the row, so a task that started between two rows lands between
    // them rather than after everything.
    if (row.role !== 'user') flushBackgroundTasksBefore(row.createdAt);

    if (row.role === 'user') {
      currentAssistant = null;
      subagentBlocks = new Map();
      const block: UIBlock = { type: 'text', text: parsed.text ?? '', isStreaming: false };
      msgs.push({
        id: `msg-${msgs.length}`,
        role: 'user',
        blocks: [block],
        timestamp: row.createdAt,
        isStreaming: false,
      });
      continue;
    }

    if (!currentAssistant) startAssistant(row.createdAt);

    const taskId = row.subagentTaskId ?? null;

    switch (row.role) {
      case 'assistant': {
        const block: UIBlock = parsed.thinking
          ? { type: 'thinking', text: parsed.text ?? '', isStreaming: false, collapsed: true }
          : { type: 'text', text: parsed.text ?? '', isStreaming: false };
        appendToContainer(block, taskId, row.createdAt);
        break;
      }
      case 'tool_use': {
        const block: UIBlock = {
          type: 'toolUse',
          toolUseId: row.toolId ?? '',
          toolName: row.toolName ?? 'unknown',
          input: parsed.input,
          collapsed: true,
        };
        appendToContainer(block, taskId, row.createdAt);
        break;
      }
      case 'tool_result': {
        const block: UIBlock = {
          type: 'toolResult',
          toolUseId: row.toolId ?? '',
          content: parsed.summary ?? '',
          isError: parsed.isError ?? false,
          collapsed: true,
        };
        appendToContainer(block, taskId, row.createdAt);
        break;
      }
      case 'user_input_request': {
        const block: UIBlock = {
          type: 'toolUse',
          toolUseId: row.toolId ?? '',
          toolName: USER_INPUT_TOOL_NAME,
          input: parseRaw(row.content),
          collapsed: true,
        };
        currentAssistant!.blocks.push(block);
        break;
      }
      case 'user_input_response': {
        const block: UIBlock = {
          type: 'toolResult',
          toolUseId: row.toolId ?? '',
          content: row.content,
          isError: false,
          collapsed: true,
        };
        currentAssistant!.blocks.push(block);
        break;
      }
      case 'warning': {
        // The same synthetic block the live branch in `onEvent` produces, so a
        // reload renders the warning identically to the moment it arrived.
        const block: UIBlock = {
          type: 'toolUse',
          toolUseId: `warning-row-${row.id}`,
          toolName: WARNING_TOOL_NAME,
          input: parseRaw(row.content),
          collapsed: true,
        };
        currentAssistant!.blocks.push(block);
        break;
      }
    }
  }

  // Anything left started after the last persisted row.
  flushBackgroundTasksBefore('\uffff');

  return msgs;
}
