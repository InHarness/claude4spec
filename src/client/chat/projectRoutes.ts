import { API_BASE, PROJECT_ID, apiFetch } from '../lib/api-core.js';
import { toast } from '../ui/events.js';

/**
 * 2.1.193 (M46 `gle09pfg`, deviation „Prefiks projektu”): a delegated thread
 * may lie in another project of the workspace. Its stream, its history and the
 * answer route of its agent questions are reachable only through the routes of
 * that project — these helpers pick the prefix. `null` / absent / the current
 * id = the current project.
 */

/** Whether a project id names the project this document serves. */
export function isCurrentProject(project: string | null | undefined): boolean {
  return project == null || project === '' || PROJECT_ID === '' || project === PROJECT_ID;
}

/** The API base of the project a thread lies in. */
export function projectApiBase(project: string | null | undefined): string {
  return isCurrentProject(project) ? API_BASE : `/api/projects/${encodeURIComponent(project as string)}`;
}

/**
 * `fetch` of a project route: `path` is relative to the project's API base
 * (`/threads/<id>`, `/chat/user-input`). The current project goes through
 * `apiFetch`, another one through its own prefix.
 */
export function projectFetch(project: string | null | undefined, path: string, init?: RequestInit): Promise<Response> {
  if (isCurrentProject(project)) return apiFetch(`/api${path}`, init);
  return fetch(`${projectApiBase(project)}${path}`, init);
}

const endpointsCache = new Map<string, ChatEndpoints>();

export interface ChatEndpoints {
  chat: string;
  abort: string;
  streamByThread: (tid: string) => string;
  queue: (tid: string) => string;
  queueItem: (tid: string, mid: string) => string;
  queueClear: (tid: string) => string;
}

function buildEndpoints(base: string): ChatEndpoints {
  return {
    chat: `${base}/chat`,
    abort: `${base}/chat/abort`,
    streamByThread: (tid: string) => `${base}/chat/stream/${encodeURIComponent(tid)}`,
    queue: (tid: string) => `${base}/chat/queue/${encodeURIComponent(tid)}`,
    queueItem: (tid: string, mid: string) =>
      `${base}/chat/queue/${encodeURIComponent(tid)}/${encodeURIComponent(mid)}`,
    queueClear: (tid: string) => `${base}/chat/queue/${encodeURIComponent(tid)}`,
  };
}

/**
 * The chat transport endpoints of a project. Stable per project: the library's
 * `useEventStream` memoizes on the identity of `streamByThread`.
 */
export function chatEndpointsFor(project: string | null | undefined): ChatEndpoints {
  const base = projectApiBase(project);
  let found = endpointsCache.get(base);
  if (!found) {
    found = buildEndpoints(base);
    endpointsCache.set(base, found);
  }
  return found;
}

/**
 * The document URL that opens a thread of another project in a new tab:
 * `/p/<project>/?thread=<id>` — the overlay of that project picks the
 * parameter up (`threadFromLocation`).
 */
export function foreignThreadHref(project: string, threadId: string): string {
  return `/p/${encodeURIComponent(project)}/?thread=${encodeURIComponent(threadId)}`;
}

/** The `thread` search parameter of a foreign-thread link, or `null`. */
export function threadFromLocation(search: string): string | null {
  const value = new URLSearchParams(search).get('thread');
  return value && value.trim() !== '' ? value : null;
}

/** How posting an answer to an agent question ended. */
export type UserInputPostOutcome = 'sent' | 'gone' | 'failed';

/**
 * `POST …/chat/user-input` through `send`. `gone` (`404`): the question is no
 * longer open — answered from the other place it is seen in (M53 `m05subag`)
 * or ended with its turn — so the card goes away with a warning, not an error.
 */
export async function postUserInput(
  send: (init: RequestInit) => Promise<Response>,
  body: { requestId: string; response: unknown; threadId: string | null },
): Promise<UserInputPostOutcome> {
  try {
    const res = await send({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 404) {
      toast.warning('This question is no longer open — it was already answered or its turn ended.');
      return 'gone';
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      toast.error(`Failed to send answer: ${err.error?.message ?? res.statusText}`);
      return 'failed';
    }
    return 'sent';
  } catch (e) {
    toast.error(`Network error: ${(e as Error).message}`);
    return 'failed';
  }
}
