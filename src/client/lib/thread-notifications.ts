import type { WsEvent } from '../../shared/types.js';
import { threadArtifact, type ThreadArtifactKind } from '../chat/threadListGroups.js';
import { enterThread } from '../chat/threadEntry.js';

/**
 * M50 (`n06k1lnp` „Powiadomienia systemowe”): the shell turns a
 * `thread:attention` event into a browser Notification. The event is not a
 * cache invalidation, so `useFileWatcher` hands it here at once, outside the
 * invalidation batcher (`wsmq8cpb`).
 */
export type ThreadAttentionEvent = Extract<WsEvent, { kind: 'thread:attention' }>;

/** Global preference (`l5stlocs`): no project suffix, envelope `{v:1, data:boolean}`. */
export const NOTIFICATIONS_PREF_KEY = 'c4s:settings:notifications';
const VERSION = 1;

/**
 * Reads the notifications preference from localStorage at the moment of the
 * call — so a change made in one tab works in every tab without a reload and
 * without a store field. Default `false`; a malformed or foreign-version
 * envelope reads as the default (like `themeStore`).
 */
export function readNotificationsPref(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(NOTIFICATIONS_PREF_KEY);
    if (raw === null) return false;
    const env = JSON.parse(raw) as { v?: unknown; data?: unknown };
    if (env?.v !== VERSION) return false;
    return env.data === true;
  } catch {
    return false;
  }
}

/**
 * Writes the notifications preference as `{v:1, data}` — the shared writer of
 * the `#appearance` Notifications element. Nothing else writes the key, so an
 * untouched browser keeps no key at all (default off).
 */
export function writeNotificationsPref(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, JSON.stringify({ v: VERSION, data: enabled }));
  } catch {
    /* quota or unavailable */
  }
}

const ARTIFACT_LABEL: Record<ThreadArtifactKind, string> = {
  plan: 'Plan',
  brief: 'Brief',
  patch: 'Patch',
};

function fileName(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

/** The identity of a notification: `projectId` + `threadId` + `settledAt`. */
export function threadAttentionIdentity(event: ThreadAttentionEvent): string {
  return `${event.projectId}:${event.threadId}:${event.settledAt}`;
}

/**
 * The body, line by line: the project name; the artifact line chosen by the
 * row artifact rule (omitted without pins); `Needs your answer` when an agent
 * question waits. No turn status word.
 */
export function threadAttentionBody(event: ThreadAttentionEvent): string {
  const lines = [event.projectName];
  const artifact = threadArtifact(event);
  if (artifact) lines.push(`${ARTIFACT_LABEL[artifact.kind]}: ${fileName(artifact.path)}`);
  if (event.awaitingInput) lines.push('Needs your answer');
  return lines.join('\n');
}

/**
 * Identities this tab already notified about. Module-level, so it is shared by
 * every socket of the tab: the workspace route frame gets one copy of an
 * `every-room` event per room, and only the first copy notifies. Bounded —
 * the oldest identity is forgotten once the cap is reached (a `Set` keeps
 * insertion order).
 */
const HANDLED_LIMIT = 500;
const handledIdentities = new Set<string>();

function rememberHandled(identity: string): void {
  handledIdentities.add(identity);
  while (handledIdentities.size > HANDLED_LIMIT) {
    const oldest = handledIdentities.values().next().value;
    if (oldest === undefined) break;
    handledIdentities.delete(oldest);
  }
}

/** Test hook: forget every handled identity. */
export function resetHandledThreadAttention(): void {
  handledIdentities.clear();
}

/**
 * M50 `n06k1lnp` (Kliknięcie): a click on the notification focuses the tab
 * that showed it, closes the notification and opens the thread by the rule
 * „Wejście do wątku” (M53 `wpls9upl`, `enterThread`) — in place when this tab
 * shows the project with a chat panel, otherwise in a new tab at
 * `/p/<P>/?thread=<W>`.
 */
export function openThreadFromNotification(
  notification: Pick<Notification, 'close'> | null,
  event: Pick<ThreadAttentionEvent, 'projectId' | 'threadId'>,
): void {
  if (typeof window !== 'undefined') {
    try {
      window.focus();
    } catch {
      // focusing is best effort
    }
  }
  try {
    notification?.close?.();
  } catch {
    // a notification already gone needs no closing
  }
  enterThread(event.projectId, event.threadId);
}

/**
 * Shows one system notification for the event when the preference is on and
 * the browser granted permission, unless this tab already showed one with the
 * same identity. The identity is also the Notification `tag`, so the browser
 * replaces another tab's notification of the same identity. Returns the
 * notification, or `null` when none was shown.
 */
export function notifyThreadAttention(event: ThreadAttentionEvent): Notification | null {
  if (typeof Notification === 'undefined') return null;
  const identity = threadAttentionIdentity(event);
  if (handledIdentities.has(identity)) return null;
  if (!readNotificationsPref()) return null;
  if (Notification.permission !== 'granted') return null;
  try {
    const shown = new Notification(event.title, {
      body: threadAttentionBody(event),
      tag: identity,
    });
    rememberHandled(identity);
    shown.onclick = () => {
      openThreadFromNotification(shown, event);
    };
    return shown;
  } catch {
    return null;
  }
}
