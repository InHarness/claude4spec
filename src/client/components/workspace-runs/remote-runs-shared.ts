/**
 * 2.1.127 (M55 L5 `odxso9ah`, ui-view `workspace-runs` and `workspace-run`) —
 * what the Remote Runs list and the page of one Remote Run share: the query
 * keys, the poll interval, the classification of a row (non-terminal, „State
 * unknown”, „Gone”, the list filter), the host label and the labels of the
 * shadow `<runId>/work`.
 */
import { runnerHostName, type RunnerHostResponse } from '../../lib/runner-hosts.js';
import type { RemoteRunRow } from '../../lib/workspace-runs-api.js';
import type { WorkspaceRunsShow } from '../../lib/workspace-shadows.js';
import { workspaceShadowsHref } from '../../lib/workspace-shadows.js';
import { isPlanArtifactKind } from '../../../shared/runs.js';
import { encodeArtifactPath } from '../../lib/artifact-path.js';
import { hasPagesCapability } from '../../lib/capabilities.js';
import type { WorkspaceProject } from '../../lib/workspace.js';

/** The prefix of every Remote Runs query (invalidated after a cancel). */
export const REMOTE_RUNS_QUERY_KEY = ['remote-runs'] as const;

/** The key of one window of the list; the first window has no cursor. */
export function remoteRunsWindowKey(before: string | undefined) {
  return ['remote-runs', { before }] as const;
}

/** The key of one Remote Run read with the filter `runId` (the page of the Remote Run). */
export function remoteRunKey(runId: string) {
  return ['remote-runs', { runId }] as const;
}

/** Poll intervals of M55 L5 „Stan”. */
export const REMOTE_RUNS_ACTIVE_POLL_MS = 5_000;
export const REMOTE_RUNS_UNKNOWN_POLL_MS = 30_000;

/** The known non-terminal states — Cancel stands on them and they keep the 5 s poll. */
export const NON_TERMINAL_STATES: ReadonlySet<string> = new Set(['queued', 'preparing', 'running']);

/**
 * The `readError` codes of a Remote Run that is gone: the row is labelled
 * „Gone” with the `message` and is terminal. Every other code is
 * „State unknown”.
 */
export const GONE_READ_ERROR_CODES: ReadonlySet<string> = new Set([
  'RUN_UNTRACEABLE',
  'RUN_HOST_WITHOUT_RUNS',
  'RUN_UNKNOWN',
  'RUN_HOST_NOT_FOUND',
  'RUN_RECORD_UNREADABLE',
]);

/** Whether a row's state could not be read for a reason that may pass („State unknown”). */
export function isStateUnknown(row: RemoteRunRow): boolean {
  return !!row.readError && !GONE_READ_ERROR_CODES.has(row.readError.code);
}

/** Whether a row is in a known non-terminal state. */
export function isNonTerminal(row: RemoteRunRow): boolean {
  return !row.readError && !!row.state && NON_TERMINAL_STATES.has(row.state);
}

/** 2.1.158 — whether a row's shadow is still being checked (`shadow.status = pending`). */
export function isShadowPending(row: RemoteRunRow): boolean {
  return !row.readError && row.shadow?.status === 'pending';
}

/**
 * The poll interval of a set of rows: 5 s while a row is non-terminal, else
 * 30 s while a row is „State unknown” or (2.1.158) its shadow is `pending`,
 * else no polling (`false`).
 */
export function remoteRunsPollInterval(rows: readonly RemoteRunRow[] | undefined): number | false {
  if (!rows || rows.length === 0) return false;
  if (rows.some(isNonTerminal)) return REMOTE_RUNS_ACTIVE_POLL_MS;
  if (rows.some((row) => isStateUnknown(row) || isShadowPending(row))) return REMOTE_RUNS_UNKNOWN_POLL_MS;
  return false;
}

/**
 * 2.1.127 (ui-view `workspace-runs` → „Filtr”): whether a row passes the list
 * filter. `active` keeps the non-terminal rows and the „State unknown” ones;
 * `finished` keeps the rest („Gone”, and `finished` with `runState = waiting`
 * or 2.1.149 `interrupted` included); no filter (All) keeps every row.
 */
export function matchesRunsShow(row: RemoteRunRow, show: WorkspaceRunsShow | undefined): boolean {
  if (!show) return true;
  const active = isNonTerminal(row) || isStateUnknown(row);
  return show === 'active' ? active : !active;
}

/**
 * The host label of a row: the row's `label`, else its `hostName`, else the
 * label of the host record bound to `hostId` (`['runner-hosts']`), else `hostId`.
 */
export function hostLabelOf(row: RemoteRunRow, hosts: readonly RunnerHostResponse[] | undefined): string {
  if (row.host.label) return row.host.label;
  if (row.host.hostName) return row.host.hostName;
  const record = hosts?.find((h) => h.binding?.hostId === row.host.hostId);
  return record ? runnerHostName(record) : row.host.hostId;
}

/** The labels of the shadow `<runId>/work` (ui-view `workspace-runs` → „Akcje i etykiety wiersza”). */
export const OPEN_SHADOW_LABEL = 'Open shadow';
export const SHADOW_ACCEPTED_LABEL = 'Accepted';
export const SHADOW_SUPERSEDED_LABEL = 'Superseded by';
export const SHADOW_FILTERED_LABEL = 'Shadow not listed';
export const SHADOW_MISSING_LABEL = 'No shadow (rejected or removed)';
/** 2.1.158 — `shadow.status = pending`: no Open shadow and no Continue. */
export const SHADOW_PENDING_LABEL = 'Checking shadow…';
export const GONE_LABEL = 'Gone';
export const STATE_UNKNOWN_LABEL = 'State unknown';

/** The action that opens the `remote-run-cancel` window. */
export const CANCEL_RUN_LABEL = 'Cancel';

/** Whether a row carries Cancel: a known state `queued`, `preparing` or `running`. */
export function isCancellable(row: RemoteRunRow): boolean {
  return isNonTerminal(row);
}

/** 2.1.149 — the action that opens the `remote-run-continue` window. */
export const CONTINUE_RUN_LABEL = 'Continue';

/** 2.1.149 — the stop labels of an interrupted Remote Run, by `stopSignal`. */
export const STOPPED_AT_TIME_LIMIT_LABEL = 'Stopped at time limit';
export const STOPPED_ON_CANCEL_LABEL = 'Stopped on cancel';
export const INTERRUPTED_LABEL = 'Interrupted';

/** The page's note on resuming an interrupted Remote Run (ui-view `workspace-run` → „Handoff”). */
export const RESUME_FROM_LAST_COMMIT_NOTE = 'Continuing resumes the run from its last commit; work after that commit is redone.';

/** Whether a row is a finished Remote Run whose workflow run was interrupted. */
export function isInterruptedHandoff(row: RemoteRunRow): boolean {
  return !row.readError && row.state === 'finished' && row.handoff?.runState === 'interrupted';
}

/**
 * 2.1.149 (ui-view `workspace-runs` → „Kolumny wiersza”) — the stop label of a
 * row: for an interrupted Remote Run „Stopped at time limit” (`deadline`),
 * „Stopped on cancel” (`cancel`) or „Interrupted” (no signal); otherwise the
 * `stopSignal` itself (empty without one, and with `readError`).
 */
export function stopLabelOf(row: RemoteRunRow): string {
  if (row.readError) return '';
  if (isInterruptedHandoff(row)) {
    if (row.stopSignal === 'deadline') return STOPPED_AT_TIME_LIMIT_LABEL;
    if (row.stopSignal === 'cancel') return STOPPED_ON_CANCEL_LABEL;
    return INTERRUPTED_LABEL;
  }
  return row.stopSignal ?? '';
}

/** The shadow statuses a continuation may resume from. */
const CONTINUABLE_SHADOW_STATUSES: ReadonlySet<string> = new Set(['visible', 'filtered', 'accepted']);

/** A finished Remote Run with a result a continuation can resume from, in a known project (the route's prefix). */
function hasContinuableResult(row: RemoteRunRow): boolean {
  return !!row.projectId && !!row.resultSha && !!row.shadow && CONTINUABLE_SHADOW_STATUSES.has(row.shadow.status);
}

/**
 * 2.1.149 — whether a Remote Run, by itself, carries Continue: `finished`,
 * `handoff.runState = interrupted`, a `resultSha`, and a shadow `visible`,
 * `filtered` or `accepted`; never with `readError`. A run stopped on a
 * question (`waiting`, 2.1.193: Answer… instead), with a superseded shadow or
 * (2.1.158) with a shadow still `pending` does not. 2.1.193: the row's project
 * is known — the continuation goes to its `POST /api/runs`.
 */
export function isContinuable(row: RemoteRunRow): boolean {
  return isInterruptedHandoff(row) && hasContinuableResult(row);
}

/** 2.1.193 (M55 L5 „Okna”) — the action that opens `remote-run-continue` on a run waiting on a question. */
export const ANSWER_RUN_LABEL = 'Answer…';

/**
 * 2.1.193 (ui-views `workspace-runs`, `workspace-run`) — whether a Remote Run,
 * by itself, carries Answer…: as Continue, but at `handoff.runState = waiting`.
 */
export function isAnswerable(row: RemoteRunRow): boolean {
  return isWaitingHandoff(row) && hasContinuableResult(row);
}

/**
 * 2.1.193 — the payload of the `remote-run-continue` window for a row carrying
 * Continue or Answer…: the row's project, the run state, the question
 * (`summary`), the stop signal, the parent's host and its limit.
 */
export function remoteRunContinueProps(row: RemoteRunRow, hostLabel: string) {
  const timeoutMinutes = parentTimeoutMinutes(row);
  return {
    runId: row.runId,
    projectId: row.projectId ?? '',
    runState: isWaitingHandoff(row) ? ('waiting' as const) : ('interrupted' as const),
    ...(row.handoff?.summary ? { summary: row.handoff.summary } : {}),
    ...(row.stopSignal ? { stopSignal: row.stopSignal } : {}),
    parentHostId: row.host.hostId,
    parentHostLabel: hostLabel,
    ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
  };
}

/**
 * 2.1.149 (ui-view `workspace-runs` → „Akcje i etykiety wiersza”) — the runIds
 * whose continuation is in progress among the loaded rows: the `parentRunId` of
 * each row in a non-terminal state or „State unknown”.
 */
export function parentsWithContinuationInProgress(rows: readonly RemoteRunRow[]): Set<string> {
  const out = new Set<string>();
  for (const row of rows) {
    if (row.parentRunId && (isNonTerminal(row) || isStateUnknown(row))) out.add(row.parentRunId);
  }
  return out;
}

/**
 * 2.1.149 (M55 `arzrwkiq`, L5 „Okna”) — the parent's time limit for the
 * `remote-run-continue` window: `deadline − startedAt` rounded to whole
 * minutes; `undefined` when either is missing or unreadable.
 */
export function parentTimeoutMinutes(row: RemoteRunRow): number | undefined {
  if (!row.deadline || !row.startedAt) return undefined;
  const ms = Date.parse(row.deadline) - Date.parse(row.startedAt);
  if (!Number.isFinite(ms)) return undefined;
  const minutes = Math.round(ms / 60_000);
  return minutes > 0 ? minutes : undefined;
}

/** Whether a row is a finished Remote Run whose workflow run waits on a question. */
export function isWaitingHandoff(row: RemoteRunRow): boolean {
  return !row.readError && row.state === 'finished' && row.handoff?.runState === 'waiting';
}

/** The address of the shadow `<runId>/work` on `/workspace/shadows`, the `ref` percent-encoded. */
export function remoteRunShadowHref(runId: string): string {
  return workspaceShadowsHref(`${runId}/work`);
}

/** The absolute address of a plan input, `/p/{projectId}/plans/{slug}` with `slug` = path without `.md`. */
export function remoteRunPlanHref(artifact: { projectId: string; path: string }): string {
  const slug = artifact.path.replace(/\.md$/, '');
  return `/p/${encodeURIComponent(artifact.projectId)}/plans/${encodeURIComponent(slug)}`;
}

/** 2.1.199 — whether a Remote Run's input artifact is a patch (artifact-kind key `patches`). */
export function isPatchArtifactKind(kind: string | null | undefined): boolean {
  return kind === 'patches';
}

/**
 * 2.1.199 (ui-views `workspace-runs`, `workspace-run`) — the absolute address of
 * a patch input, `/p/{projectId}/patches/{path}` with `path` = `artifact.path`
 * (relative to the `patches` root), each segment percent-encoded and `/` kept.
 */
export function remoteRunPatchHref(artifact: { projectId: string; path: string }): string {
  return `/p/${encodeURIComponent(artifact.projectId)}/patches/${encodeArtifactPath(artifact.path)}`;
}

/**
 * 2.1.199 (M66 `9n0avtp1`) — whether project `projectId` has the capability
 * `pages`, read from the workspace listing's capability set of its type. The
 * listing not read yet, a project it does not name, or a type it reports no
 * set for count as present — the fallback of {@link hasPagesCapability}.
 */
export function projectHasPages(projects: readonly WorkspaceProject[] | undefined, projectId: string): boolean {
  const project = projects?.find((p) => p.id === projectId);
  return hasPagesCapability(project?.capabilities);
}

/**
 * 2.1.199 — the address the input of a Remote Run links to, opened in a new
 * tab: the plan page for `plans` (and the legacy `plan`), the patch page for
 * `patches`; `undefined` for any other kind (the path stays plain text).
 * M66 `9n0avtp1`: without the capability `pages` in the artifact's project
 * (`pages: false`) the patch page is no target — the path stays plain text and
 * the row stays.
 */
export function remoteRunInputHref(
  artifact: { kind: string; projectId: string; path: string },
  opts: { pages?: boolean } = {},
): string | undefined {
  if (isPlanArtifactKind(artifact.kind)) return remoteRunPlanHref(artifact);
  if (isPatchArtifactKind(artifact.kind)) return opts.pages === false ? undefined : remoteRunPatchHref(artifact);
  return undefined;
}

/** A duration as `1h 02m`, `3m 05s` or `12s`; a negative one counts as zero. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}
