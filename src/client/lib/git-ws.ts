import type { QueryKey } from '@tanstack/react-query';
import { useChatStore } from '../state/chat.js';
import { useGitOpsStore } from '../state/gitOps.js';
import { setGitFlashToast } from './git-flash.js';
import { SYNC_UPDATED_TOAST } from './git-results.js';
import { reloadProjectRoute } from './project-reload.js';

/** React Query key of `GET /api/git/status` (M28 "Stan → Zapytania"). */
export const GIT_STATUS_KEY = ['git-status'] as const;

/** 2.1.46 — React Query key of `GET /api/git/shadows` (M28 8i5qf0xx "Stan → Zapytania"). */
export const GIT_SHADOWS_KEY = ['git-shadows'] as const;

/** 2.1.158 — React Query key of `GET /api/git/log`, the History of the GIT page (M28 8i5qf0xx "Stan → Zapytania"). */
export const GIT_LOG_KEY = ['git-log'] as const;

/**
 * 2.2.40 — React Query key of `GET /api/git/changes`, the uncommitted files of
 * the workspace repository grouped by project (M28 8i5qf0xx "Stan → Zapytania").
 * Read ONLY by the GIT page; the rail's GIT button keeps reading `["git-status"]`.
 */
export const GIT_CHANGES_KEY = ['git-changes'] as const;

/**
 * 2.1.158 (M28 8i5qf0xx "Stan") — the keys `git:status-changed` invalidates:
 * `["git-status"]`, `["git-log"]`, `["git-shadows"]` and (2.2.40)
 * `["git-changes"]`. The same on a project route and on a workspace route;
 * only a project route reloads after `headChanged` (M50 `1bd92aq2`).
 */
export const GIT_STATUS_CHANGED_KEYS: readonly (readonly string[])[] = [
  GIT_STATUS_KEY,
  GIT_LOG_KEY,
  GIT_SHADOWS_KEY,
  GIT_CHANGES_KEY,
];

/**
 * 2.1.10 (M28 8i5qf0xx "Stan", M31 ic35jwy6) — the module's map
 * "WS event → query key":
 *
 * - `git:status-changed` → invalidate `["git-status"]`, so the client reads
 *   `GET /api/git/status` again, (2.1.158) `["git-log"]`, (2.1.46)
 *   `["git-shadows"]` — an accepted
 *   shadow leaves the list after the release commit, a shadow deleted on the
 *   remote after a Fetch — and (2.2.40) `["git-changes"]`, so the GIT page
 *   reads `GET /api/git/changes` again;
 * - the same event with `headChanged: true`, caused by ANOTHER client's
 *   operation → reload the project route. When THIS client's own sync
 *   moved HEAD, its response handler reloads instead; an own sync parks the
 *   "Updated from the remote" toast first, because the server's context reload
 *   (`project:disposed`) may reload this tab before the response arrives.
 *   2.1.47 — THIS client's own shadow acceptance (M17 L5 m17ui001) moves HEAD
 *   with its release commit and does not reload at all: its success is the
 *   toast and the List tab, and the acceptance itself invalidates what it
 *   changed. The event may arrive before or after the acceptance's answer;
 *   either way it is attributed to the acceptance (`claimHeadChange`), and
 *   each own operation absorbs one HEAD event only — the next one is another
 *   client's and reloads.
 *   2.1.64 — an event naming the thread open in this tab's chat (`threadId`:
 *   `run_remote` published its plan) comes from that thread's own turn and
 *   does not reload: a reload would cut the turn's stream mid-way. It claims
 *   no own operation. ASSUMPTION:dev-0008.
 */
export function handleGitStatusChanged(
  event: { headChanged: boolean; threadId?: string },
  deps: { queue(queryKey: QueryKey): void },
): void {
  for (const key of GIT_STATUS_CHANGED_KEYS) deps.queue([...key]);
  if (!event.headChanged) return;
  if (event.threadId !== undefined && event.threadId === useChatStore.getState().chatThreadId) return;
  const own = useGitOpsStore.getState().claimHeadChange();
  if (own === 'sync') {
    setGitFlashToast({ ...SYNC_UPDATED_TOAST });
    return;
  }
  // An own acceptance stays (no reload); only another client's HEAD move reloads.
  if (own === null) reloadProjectRoute();
}

/**
 * 2.1.47 (M28 8i5qf0xx) — the live-update socket reconnected after a drop.
 * The server does not replay `git:status-changed`, so an own HEAD-moving
 * operation that has its answer but not yet its event lost that event for
 * good: its mark is dropped (`dropAnswered`), and the next HEAD move —
 * another client's — reloads as the M31 contract says.
 */
export function handleLiveUpdateReconnected(): void {
  useGitOpsStore.getState().dropAnswered();
}
