/**
 * M05 (`ibcgjj8y`, "Zleceniodawca i wiadomość zlecenia") — the delivery of a
 * dispatch message to the thread of the dispatcher.
 *
 * A thread that dispatched work running outside its turn gets a message back
 * at every "end" of that work and wakes up with it, as if a person wrote to it.
 * This module defines the dispatcher (`jv2cc0n7`) and delivers to it; it does
 * not know what a run is and observes nothing — when and with what content to
 * call the delivery is decided by the owner of the dispatched object.
 *
 * The delivery is a server function with no HTTP route and no client
 * (`7eom6hnt`). Its result (`gniy0q4i`) is one value:
 *
 *   - `turn` — the message started a turn (a server-ordered turn in the
 *     existing thread, M05 `nue74ncb`, with the message as its first message);
 *   - `queued` — it went to the queue of the running turn (M05 `c47xltl5`);
 *   - `held` — it waits after the wake limit (`c82l2zuv`);
 *   - `duplicate` — the event key was already delivered in the thread;
 *   - `thread-gone` — the thread does not exist;
 *   - `not-ready` — the dispatcher's project context is not ready; the caller
 *     retries. Nothing is written.
 *
 * `thread-gone` and `not-ready` are recorded by the caller: the journal hangs
 * on the thread and cascades with it.
 */
import type { ChatService, DispatchJournalEntry } from './chat.js';
import type { AgentTurnDeps } from '../routes/agent-turn.js';
import { DomainError } from './tags.js';
import { renderDispatchMessage, type DispatchMessageContent } from './dispatch-message.js';

/** M05 (`c82l2zuv`): at most this many consecutive turns from dispatch messages since the last message of a person. */
export const WAKE_LIMIT = 10;

export type DispatchDeliveryResult = 'turn' | 'queued' | 'held' | 'duplicate' | 'thread-gone' | 'not-ready';

/**
 * M05 (`jv2cc0n7`): the dispatcher — the project of the thread and a top-level
 * thread of that project, in the workspace of the database holding the record
 * of the dispatch. Written by the owner of the dispatched object next to it.
 */
export interface Dispatcher {
  project: string;
  threadId: string;
}

export interface DeliverDispatchInput {
  /** The thread of the dispatcher, in this project. */
  threadId: string;
  /** Set by the caller, unique for one "end" of one dispatch; opaque here. */
  eventKey: string;
  content: DispatchMessageContent;
}

/** What the delivery needs of one project context. */
export interface DispatchDeliveryDeps {
  chatService: ChatService;
  activeAdapters: AgentTurnDeps['activeAdapters'];
  /**
   * Starts the server-ordered turn in the existing thread whose first message
   * is already persisted (`openThreadAndRunTurn` with `firstMessagePersisted`).
   * `onTurnRegistered` is called once the turn stands in the active-turn
   * registry.
   */
  startTurn: (threadId: string, prompt: string, onTurnRegistered: () => void) => Promise<unknown>;
}

/**
 * Threads whose wake turn was chosen but is not yet in the active-turn
 * registry (the server-turn function awaits before it runs the turn). Per
 * registry, so two project contexts never share an entry. A delivery during
 * that window goes to the queue, which the starting turn drains after itself.
 */
const startingTurns = new WeakMap<object, Set<string>>();

function startingOf(registry: object): Set<string> {
  let set = startingTurns.get(registry);
  if (!set) startingTurns.set(registry, (set = new Set()));
  return set;
}

export const WAKE_LIMIT_WARNING =
  `Wake limit reached: this thread started ${WAKE_LIMIT} turns in a row from run updates without a message from a person. ` +
  'Further run updates wait here and are delivered with your next message.';

/**
 * M05 (`8yf0ktv2`, "Przebieg doręczenia"). Synchronous up to the choice and the
 * writes, so the choice between a turn and the queue is atomic with respect to
 * the active-turn registry: the message never lands in the queue of a turn that
 * has just ended. The turn itself runs on; its errors are logged.
 */
export function deliverDispatchMessage(deps: DispatchDeliveryDeps, input: DeliverDispatchInput): DispatchDeliveryResult {
  const chat = deps.chatService;
  const thread = chat.getThreadMeta(input.threadId);
  if (!thread) return 'thread-gone';
  if (thread.kind === 'workflow' || thread.parentThreadId !== null || thread.delegatedBy !== null) {
    // M05 (`jv2cc0n7`): neither a child thread nor a delegated thread is ever a dispatcher.
    throw new DomainError('VALIDATION', `thread ${thread.id} is not a top-level thread that can dispatch work`);
  }
  if (typeof input.eventKey !== 'string' || input.eventKey === '') {
    throw new DomainError('VALIDATION', 'eventKey must be a non-empty string');
  }
  // Duplicate: no effects at all.
  if (chat.hasDispatchEvent(thread.id, input.eventKey)) return 'duplicate';

  const text = renderDispatchMessage(input.content);
  const entry: DispatchJournalEntry = {
    eventKey: input.eventKey,
    sourceKind: input.content.sourceKind,
    sourceProjectId: input.content.project,
    sourceRunId: input.content.runId,
    payloadJson: JSON.stringify(input.content),
  };

  const starting = startingOf(deps.activeAdapters);
  const active = deps.activeAdapters.get(thread.id);

  // Wake limit: the message waits, the thread gets a `warning` row and the unread marker.
  if (chat.countWakeTurns(thread.id) >= WAKE_LIMIT) {
    if (!chat.recordDispatchHeld(thread.id, entry, WAKE_LIMIT_WARNING)) return 'duplicate';
    // The unread marker is a settle. A turn running (or starting) in the thread
    // settles on its own end and sets the marker then — a settle now would tell
    // the client the turn ended while it runs. The `warning` row is announced
    // by `recordDispatchHeld` either way.
    if (!active && !starting.has(thread.id)) {
      try {
        chat.settleTurn(thread.id);
      } catch (err) {
        console.error('[dispatch] marking the thread unread failed', err);
      }
    }
    return 'held';
  }

  if (active || starting.has(thread.id)) {
    const queued = chat.recordDispatchQueued(thread.id, text, entry);
    if (!queued) return 'duplicate';
    active?.emit({ type: 'queue_updated', queued: chat.listQueued(thread.id) });
    return 'queued';
  }

  const message = chat.recordDispatchTurnMessage(thread.id, text, thread.planMode, entry);
  if (!message) return 'duplicate';
  starting.add(thread.id);
  let registered = false;
  const release = (): void => {
    starting.delete(thread.id);
  };
  const onTurnRegistered = (): void => {
    registered = true;
    release();
  };
  void deps
    .startTurn(thread.id, text, onTurnRegistered)
    .catch((err: unknown) => {
      release();
      if (registered) {
        console.error(`[dispatch] wake turn in thread ${thread.id} failed`, err);
        return;
      }
      handleRefusedWakeTurn(deps, thread.id, message.id, input.eventKey, text, err);
    })
    .finally(release);
  return 'turn';
}

export const WAKE_TURN_REFUSED_PREFIX = 'The run update above could not wake this thread: ';

/**
 * The wake turn was refused before it stood in the active-turn registry
 * (model or effort, a locked resume config, a credential failure, or a turn
 * of a person that started in the meantime). The message is already in the
 * history and the journal, so it must not vanish silently:
 *
 *   - another turn runs in the thread now (`STREAM_IN_PROGRESS`) — the message
 *     moves to that turn's queue (journal `queued`), as if it had arrived
 *     while that turn ran;
 *   - otherwise the thread gets a `warning` row saying the wake did not happen,
 *     and the unread marker, so a person sees it.
 */
function handleRefusedWakeTurn(
  deps: DispatchDeliveryDeps,
  threadId: string,
  messageId: number,
  eventKey: string,
  text: string,
  err: unknown,
): void {
  const chat = deps.chatService;
  try {
    const code = err instanceof DomainError ? err.code : null;
    const active = deps.activeAdapters.get(threadId);
    if (code === 'STREAM_IN_PROGRESS' && active) {
      const queued = chat.requeueDispatchTurnMessage(threadId, messageId, eventKey, text);
      if (queued) {
        active.emit({ type: 'queue_updated', queued: chat.listQueued(threadId) });
        return;
      }
    }
    if (!chat.getThreadMeta(threadId)) return;
    const reason = err instanceof Error ? err.message : String(err);
    chat.addMessage(threadId, 'warning', JSON.stringify({ message: `${WAKE_TURN_REFUSED_PREFIX}${reason}` }));
    if (!deps.activeAdapters.has(threadId) && !startingOf(deps.activeAdapters).has(threadId)) chat.settleTurn(threadId);
  } catch (handleErr) {
    console.error(`[dispatch] wake turn in thread ${threadId} was refused and could not be recorded`, err, handleErr);
  }
}

/** The part of a project context the workspace-level delivery reads. */
export interface DispatchDeliveryTarget {
  deliverDispatchMessage?: (input: DeliverDispatchInput) => DispatchDeliveryResult;
}

/**
 * The delivery to a dispatcher of any project of the workspace: the project's
 * live context, without waiting, building or activating. No ready context (or
 * one without the delivery) is `not-ready`, and nothing is written.
 */
export function deliverToDispatcher(
  liveContextOf: (projectId: string) => DispatchDeliveryTarget | null,
  dispatcher: Dispatcher,
  eventKey: string,
  content: DispatchMessageContent,
): DispatchDeliveryResult {
  const ctx = liveContextOf(dispatcher.project);
  if (!ctx?.deliverDispatchMessage) return 'not-ready';
  return ctx.deliverDispatchMessage({ threadId: dispatcher.threadId, eventKey, content });
}
