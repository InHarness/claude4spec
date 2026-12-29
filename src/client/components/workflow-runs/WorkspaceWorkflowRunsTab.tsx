/**
 * 2.1.161 (M66 L5 `k4f5501k` „Sloty”, M53 `dw2o8n3x` „Zakładka listy”) — the
 * „Workflow runs” tab of the chat list screen: one list of the rows of
 * `GET /api/workspace/workflow-runs` (endpoint `get-api-workspace-workflow-runs`,
 * dto `workflow-run-row`), newest first; a local run and a Remote Run in the
 * same columns — workflow, input, project, „Where” („Local” or the host label:
 * `label`, then `hostName`, then `hostId`), state, `Draft` and the start time.
 *
 * - A row with `readError` has „Gone” or „State unknown” in the state column,
 *   by the same rule of codes as ui-view `workspace-runs`
 *   (`GONE_READ_ERROR_CODES`).
 * - 2.2.8 (Brief §12.3): at the start of a row the shell's status icon
 *   (M53 `d9gykwf8`): the spinner „Working” for a local `running` or
 *   `deferred` (2.2.43) and a remote `queued`, `preparing` or `running`, the cloud „Needs input” for `waiting`,
 *   no icon otherwise. The time column shows the start relatively, with the
 *   full date and time in the tooltip; with „Working” it adds a live counter
 *   from `createdAt`, with `done` and `finishedAt` the duration
 *   `finishedAt − createdAt` — both in the turn clock's format and tick
 *   (M53 `txnkh796`, `ElapsedClock` / `formatElapsed`).
 * - Click: a row with `threadId` in the current project opens its workflow
 *   thread in the overlay; any other row calls `openTabItem` and opens the run
 *   screen of the tab in the panel (key: `workspaceWorkflowRunItemKey`).
 * - „Load older” reads the next window with the cursors `beforeLocal` and
 *   `beforeRun` computed from the loaded windows; a window shorter than the
 *   route's default is the end of the list. Only the NUMBER of windows is
 *   kept: the cursor of window k is computed at every render from the current
 *   rows of windows 0..k-1, and window k is read only once window k-1 has
 *   data. When polling shifts the first window, the key of the next window
 *   moves with it, so a row pushed out of window 1 is read by window 2 — the
 *   list has no gap.
 * - Polling while the tab is open (M55 `odxso9ah` thresholds): every 5 s while
 *   a row of the window is non-terminal (local `running` or `deferred`, remote
 *   `queued`, `preparing` or `running`; 2.2.43: `not-started` is terminal),
 *   every 30 s while a row is „State unknown” —
 *   runs of other projects and hosts bring no WS event to this project.
 * - Footer: „All workflow runs” (ui-view `workflow-runs-list`) and „All remote
 *   runs” (ui-view `workspace-runs`).
 * - 2.2.43 (M66 `hh5isgym`, `5mi1wft5`, `ewp8o2w6`): a `deferred` row has
 *   „Queued · {ahead} ahead” in the state column (from `queuePosition.ahead`),
 *   „Local” in „Where” and the action „Cancel” (`POST /api/workflow-runs/:id/stop`
 *   of the run's project), which invalidates the prefixes `['workflow-run']`,
 *   `['workflow-runs']` and `['workspace-workflow-runs']` right after the
 *   route answers. A `not-started` row has „Not started”, no icon, and the
 *   refusal's code or „Cancelled” in the tooltip; an entry refused at dequeue
 *   turns into it by polling alone (the transition writes no file and emits
 *   no WS event). A resume with a `refused` trace keeps the state from the
 *   file, with the refusal's code in the tooltip. A trace is never removed by
 *   hand: no row has such an action.
 */
import { useState, type KeyboardEvent, type MouseEvent } from 'react';
import { keepPreviousData, useQueries, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { WorkflowRunRow } from '../../../shared/entities.js';
import type { WorkflowRunQueueExitTrace, WorkflowRunQueuePosition } from '../../../shared/workflow-runs.js';
import { toast } from '../../ui/events.js';
import { ApiError, PROJECT_ID } from '../../lib/api-core.js';
import { formatRelative, formatServerDate, parseServerTime } from '../../lib/server-time.js';
import { workspaceRunsHref } from '../../lib/workspace-shadows.js';
import { ElapsedClock } from '../../chat/ElapsedClock.js';
import { formatElapsed } from '../../chat/elapsed.js';
import { ThreadStatusIcon, type ThreadRowStatus } from '../../chat/ThreadStatusIcon.js';
import {
  WORKSPACE_WORKFLOW_RUNS_WINDOW,
  invalidateWorkflowRunQueries,
  nextWorkspaceWorkflowRunsCursor,
  workflowRunsApi,
  workspaceWorkflowRunsApi,
  workspaceWorkflowRunsKey,
  type WorkspaceWorkflowRunsCursor,
} from '../../lib/workflow-runs-api.js';
import { useChatStore } from '../../state/chat.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import {
  GONE_LABEL,
  GONE_READ_ERROR_CODES,
  REMOTE_RUNS_ACTIVE_POLL_MS,
  REMOTE_RUNS_UNKNOWN_POLL_MS,
  STATE_UNKNOWN_LABEL,
} from '../workspace-runs/remote-runs-shared.js';
import { WORKFLOW_RUN_STATE_COLOR, WORKFLOW_RUN_STATE_LABEL } from './workflow-run-labels.js';

/** The tab's id (persisted as `chatListTab`) and label. */
export const WORKFLOW_RUNS_TAB_ID = 'workflow-runs';
export const WORKFLOW_RUNS_TAB_LABEL = 'Workflow runs';

export const WORKSPACE_WORKFLOW_RUNS_EMPTY = 'No workflow runs in this workspace.';
export const WORKSPACE_WORKFLOW_RUNS_LOAD_OLDER = 'Load older';
export const ALL_WORKFLOW_RUNS_LABEL = 'All workflow runs';
export const ALL_REMOTE_RUNS_LABEL = 'All remote runs';
export const LOCAL_WHERE_LABEL = 'Local';
export const DRAFT_LABEL = 'Draft';
/** 2.2.43 (M66 L5 „Sloty”): the queue action of a `deferred` row and the tooltip of a cancelled trace. */
export const CANCEL_QUEUED_RUN_LABEL = 'Cancel';
export const CANCELLING_QUEUED_RUN_LABEL = 'Cancelling…';
export const QUEUE_EXIT_CANCELLED_LABEL = 'Cancelled';

/** 2.2.43 (M66 L5 „Sloty”): the state of a `deferred` run with its position — „Queued · {ahead} ahead”. */
export function queuedAheadLabel(ahead: number): string {
  return `${WORKFLOW_RUN_STATE_LABEL.deferred} · ${ahead} ahead`;
}

/**
 * 2.2.43 (M66 L5 „Sloty”, `5mi1wft5`): the words of a run's state — „Queued ·
 * {ahead} ahead” for `deferred` („Queued” alone without a position), „Not
 * started” for `not-started`, the state verbatim otherwise.
 */
export function workflowRunQueueStateLabel(state: string, queuePosition?: WorkflowRunQueuePosition): string {
  if (state === 'deferred') return queuePosition ? queuedAheadLabel(queuePosition.ahead) : WORKFLOW_RUN_STATE_LABEL.deferred;
  if (state === 'not-started') return WORKFLOW_RUN_STATE_LABEL['not-started'];
  return state;
}

/**
 * 2.2.43 (M66 L5 „Sloty”, `5mi1wft5`): the tooltip of a run with a queue
 * trace. A `not-started` run: the refusal's code (with its message) or
 * „Cancelled”. A run with a file (a resume's trace): only a `refused` trace
 * has one, with the refusal's code; the state stays the file's.
 */
export function workflowRunQueueExitTooltip(state: string | undefined, queueExit: WorkflowRunQueueExitTrace | undefined): string | undefined {
  if (!queueExit) return undefined;
  if (queueExit.exit === 'cancelled') return state === 'not-started' ? QUEUE_EXIT_CANCELLED_LABEL : undefined;
  if (queueExit.code) return queueExit.message ? `${queueExit.code}: ${queueExit.message}` : queueExit.code;
  return queueExit.message;
}

/** 2.2.43: whether a row carries the „Cancel” of its queue entry — a local `deferred` run. */
export function workflowRunRowCancellable(row: Pick<WorkflowRunRow, 'where' | 'state' | 'readError'>): boolean {
  return row.where.kind === 'local' && !row.readError && row.state === 'deferred';
}

/**
 * 2.2.43 (M66 `ewp8o2w6`, L5 „Stan”): „Cancel” of a queued run — `POST
 * /api/workflow-runs/:id/stop` in the run's project; the prefixes
 * `['workflow-run']`, `['workflow-runs']` and `['workspace-workflow-runs']` are
 * invalidated right after the route answers; a refusal is a toast with the
 * route's (English) message.
 */
export function useCancelQueuedWorkflowRun(): { cancel: (id: string, projectId?: string) => Promise<void>; cancelling: string | null } {
  const qc = useQueryClient();
  const [cancelling, setCancelling] = useState<string | null>(null);
  async function cancel(id: string, projectId?: string) {
    if (cancelling) return;
    setCancelling(id);
    try {
      await workflowRunsApi.stop(id, projectId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setCancelling(null);
      invalidateWorkflowRunQueries(qc);
    }
  }
  return { cancel, cancelling };
}

/** The column order of a row (M66 L5 „Sloty”, the „Workflow runs” tab). */
export const WORKSPACE_WORKFLOW_RUN_COLUMNS = ['workflow', 'input', 'project', 'where', 'state', 'draft', 'started'] as const;

const REMOTE_NON_TERMINAL: ReadonlySet<string> = new Set(['queued', 'preparing', 'running']);

/** Whether a row's state could not be read for a reason that may pass („State unknown”). */
export function isWorkflowRunRowStateUnknown(row: WorkflowRunRow): boolean {
  return !!row.readError && !GONE_READ_ERROR_CODES.has(row.readError.code);
}

/** 2.2.43 (M66 L5 „Stan”): the local non-terminal states; `not-started` is terminal. */
const LOCAL_NON_TERMINAL: ReadonlySet<string> = new Set(['running', 'deferred']);

/**
 * Whether a row is in a non-terminal state: local `running` or `deferred`,
 * remote `queued`, `preparing` or `running`.
 */
export function isWorkflowRunRowNonTerminal(row: WorkflowRunRow): boolean {
  if (row.readError || !row.state) return false;
  if (row.where.kind === 'local') return LOCAL_NON_TERMINAL.has(row.state);
  return REMOTE_NON_TERMINAL.has(row.state);
}

/** The poll interval of one window: 5 s with a non-terminal row, else 30 s with a „State unknown” row, else off. */
export function workspaceWorkflowRunsPollInterval(rows: readonly WorkflowRunRow[] | undefined): number | false {
  if (!rows || rows.length === 0) return false;
  if (rows.some(isWorkflowRunRowNonTerminal)) return REMOTE_RUNS_ACTIVE_POLL_MS;
  if (rows.some(isWorkflowRunRowStateUnknown)) return REMOTE_RUNS_UNKNOWN_POLL_MS;
  return false;
}

/** The „Where” column: „Local”, or the host's `label`, then `hostName`, then `hostId`. */
export function workflowRunWhereLabel(row: WorkflowRunRow): string {
  if (row.where.kind === 'local') return LOCAL_WHERE_LABEL;
  return row.where.label || row.where.hostName || row.where.hostId;
}

/**
 * The row's status icon (M53 `d9gykwf8`): „Working” for a non-terminal row,
 * „Needs input” for `waiting`, none (`null`) otherwise.
 */
export function workflowRunRowStatus(row: WorkflowRunRow): Extract<ThreadRowStatus, 'working' | 'needs-input'> | null {
  if (isWorkflowRunRowNonTerminal(row)) return 'working';
  if (!row.readError && row.state === 'waiting') return 'needs-input';
  return null;
}

/**
 * The duration of a `done` row with `finishedAt`, in the turn clock's format;
 * `null` for any other row (then the time column shows the start alone).
 */
export function workflowRunDuration(row: WorkflowRunRow): string | null {
  if (row.readError || row.state !== 'done' || !row.finishedAt) return null;
  const start = parseServerTime(row.createdAt);
  const end = parseServerTime(row.finishedAt);
  if (start == null || end == null) return null;
  return formatElapsed(end - start);
}

/** The key of a row's item on the tab's run screen (`openTabItem(WORKFLOW_RUNS_TAB_ID, key)`). */
export function workspaceWorkflowRunItemKey(row: Pick<WorkflowRunRow, 'where' | 'projectId' | 'id'>): string {
  return `${row.where.kind}:${row.projectId}:${row.id}`;
}

/** The state column's text: the state, or „Gone” / „State unknown” for a row with `readError`. */
export function workflowRunStateLabel(row: WorkflowRunRow): string {
  if (row.readError) return isWorkflowRunRowStateUnknown(row) ? STATE_UNKNOWN_LABEL : GONE_LABEL;
  return row.state ? workflowRunQueueStateLabel(row.state, row.queuePosition) : '';
}

/** The state column's tooltip: the read error, or the queue trace's (2.2.43). */
export function workflowRunStateTooltip(row: WorkflowRunRow): string | undefined {
  if (row.readError) return `${row.readError.code}: ${row.readError.message}`;
  return workflowRunQueueExitTooltip(row.state, row.queueExit);
}

/** The page of a local run in its project, as a document address. */
export function workflowRunPageHref(projectId: string, id: string): string {
  return `/p/${encodeURIComponent(projectId)}/workflow-runs/${encodeURIComponent(id)}`;
}

/** The workflow runs list of the current project, as a document address. */
export function workflowRunsListHref(projectId: string = PROJECT_ID): string {
  return projectId ? `/p/${encodeURIComponent(projectId)}/workflow-runs` : '/workflow-runs';
}

/** Opens the page of a Remote Run in a new tab (a seam the tests replace); used by the run screen's „Open page”. */
export const remoteRunTab = {
  open(href: string): void {
    window.open(href, '_blank', 'noopener,noreferrer');
  },
};

const rowKey = workspaceWorkflowRunItemKey;

/**
 * The cursors of the windows that can be read now, from the CURRENT data of
 * the windows before each one (`dataOf` reads the window at a cursor): the
 * first window has none; window k's cursor is computed from the rows of
 * windows 0..k-1, and window k exists only once window k-1 has data. A window
 * shorter than the route's default is the end of the list: nothing after it.
 */
export function workspaceWorkflowRunsWindowCursors(
  windowCount: number,
  dataOf: (cursor: WorkspaceWorkflowRunsCursor) => readonly WorkflowRunRow[] | undefined,
): WorkspaceWorkflowRunsCursor[] {
  const cursors: WorkspaceWorkflowRunsCursor[] = [{}];
  const loaded: WorkflowRunRow[] = [];
  while (cursors.length < windowCount) {
    const data = dataOf(cursors[cursors.length - 1]!);
    if (!data) break;
    loaded.push(...data);
    if (data.length < WORKSPACE_WORKFLOW_RUNS_WINDOW) break;
    cursors.push(nextWorkspaceWorkflowRunsCursor(loaded));
  }
  return cursors;
}

/** The rows of the windows in order, each run once (windows may overlap after a shift). */
export function mergeWorkspaceWorkflowRunWindows(
  windows: readonly (readonly WorkflowRunRow[] | undefined)[],
): WorkflowRunRow[] {
  const seen = new Set<string>();
  const out: WorkflowRunRow[] = [];
  for (const data of windows) {
    for (const row of data ?? []) {
      const key = rowKey(row);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(row);
    }
  }
  return out;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export function WorkspaceWorkflowRunsTab() {
  const navigate = useNavigate();
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const openTabItem = useChatStore((s) => s.openTabItem);
  const qc = useQueryClient();
  // How many windows the user asked for („Load older” adds one). The cursors
  // are never kept: they follow the current data of the windows before them.
  const [windowCount, setWindowCount] = useState(1);
  const cursors = workspaceWorkflowRunsWindowCursors(
    windowCount,
    (cursor) => qc.getQueryData<WorkflowRunRow[]>(workspaceWorkflowRunsKey(cursor)),
  );

  // Every window is observed, so a change of any window's data re-renders this
  // component and the cursors above are computed again from the cache.
  const windows = useQueries({
    queries: cursors.map((cursor, k) => ({
      queryKey: workspaceWorkflowRunsKey(cursor),
      queryFn: () => workspaceWorkflowRunsApi.list(cursor),
      refetchInterval: (query: { state: { data?: WorkflowRunRow[] } }) => workspaceWorkflowRunsPollInterval(query.state.data),
      // An older window whose cursor moved keeps showing its rows until the
      // window at the new cursor is read.
      placeholderData: k > 0 ? keepPreviousData : undefined,
    })),
  });

  const rows = mergeWorkspaceWorkflowRunWindows(windows.map((w) => w.data));

  const first = windows[0];
  const last = windows[windows.length - 1];
  const loadingMore = windows.length > 1 && !!last && (last.isLoading || last.isPlaceholderData);
  const hasMore =
    windows.length === windowCount &&
    !!last?.data &&
    last.data.length >= WORKSPACE_WORKFLOW_RUNS_WINDOW &&
    !loadingMore &&
    !last.isError;

  const loadOlder = () => setWindowCount(windows.length + 1);
  const { cancel, cancelling } = useCancelQueuedWorkflowRun();

  const open = (row: WorkflowRunRow) => {
    if (row.where.kind === 'local' && row.projectId === PROJECT_ID && row.threadId) {
      setChatThreadId(row.threadId);
      return;
    }
    openTabItem(WORKFLOW_RUNS_TAB_ID, workspaceWorkflowRunItemKey(row));
  };

  let body;
  if (!first || first.isLoading) {
    body = (
      <div data-workspace-workflow-runs-state="loading" className="px-3 py-2">
        <LoadingState lines={4} height={14} />
      </div>
    );
  } else if (first.isError) {
    body = (
      <div
        data-workspace-workflow-runs-state="error"
        role="alert"
        className="px-3 py-2 text-[12px]"
        style={{ color: 'var(--c-danger, #b42318)' }}
      >
        {errorMessage(first.error)}
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div data-workspace-workflow-runs-state="empty" className="px-3 py-6 text-center text-[12.5px]" style={{ color: 'var(--c-muted)' }}>
        {WORKSPACE_WORKFLOW_RUNS_EMPTY}
      </div>
    );
  } else {
    body = (
      <div data-workspace-workflow-runs-rows="" className="flex flex-col">
        {rows.map((row) => (
          <WorkspaceWorkflowRunRowView
            key={rowKey(row)}
            row={row}
            onOpen={() => open(row)}
            cancelling={cancelling}
            onCancel={() => void cancel(row.id, row.projectId)}
          />
        ))}
        {last?.isError && windows.length > 1 && (
          <div role="alert" data-workspace-workflow-runs-more-error="" className="px-3 py-1 text-[12px]" style={{ color: 'var(--c-danger, #b42318)' }}>
            {errorMessage(last.error)}
          </div>
        )}
        {loadingMore && (
          <div className="px-3 py-1">
            <LoadingState lines={2} height={14} />
          </div>
        )}
        {hasMore && (
          <button
            type="button"
            data-workspace-workflow-runs-load-older=""
            onClick={loadOlder}
            className="self-start mx-3 my-2 text-[12px] underline"
            style={{ color: 'var(--c-ink)' }}
          >
            {WORKSPACE_WORKFLOW_RUNS_LOAD_OLDER}
          </button>
        )}
      </div>
    );
  }

  return (
    <div data-workspace-workflow-runs="" className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto nice-scroll py-1">{body}</div>
      <div
        data-workspace-workflow-runs-footer=""
        className="flex items-center gap-3 px-3 py-2 text-[12px]"
        style={{ borderTop: '1px solid var(--c-hair)' }}
      >
        <a
          href={workflowRunsListHref()}
          data-workspace-workflow-runs-all-local=""
          style={{ color: 'var(--c-ink)', textDecoration: 'underline' }}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            void navigate({ to: '/workflow-runs' } as never);
          }}
        >
          {ALL_WORKFLOW_RUNS_LABEL}
        </a>
        <a
          href={workspaceRunsHref()}
          data-workspace-workflow-runs-all-remote=""
          style={{ color: 'var(--c-ink)', textDecoration: 'underline' }}
        >
          {ALL_REMOTE_RUNS_LABEL}
        </a>
      </div>
    </div>
  );
}

const MUTED = { color: 'var(--c-muted)' } as const;

/**
 * The time column: the start relatively, the full date and time in the
 * tooltip; a live counter from `createdAt` while „Working”, the duration with
 * `done` and `finishedAt`.
 */
export function WorkflowRunTimeCell({ row, working }: { row: WorkflowRunRow; working: boolean }) {
  const duration = working ? null : workflowRunDuration(row);
  return (
    <span
      data-column="started"
      title={formatServerDate(row.createdAt, { time: true, fallback: row.createdAt })}
      className="ml-auto shrink-0 inline-flex items-baseline gap-1.5"
    >
      <span data-started-relative="">{formatRelative(row.createdAt, Date.now(), { fallback: row.createdAt })}</span>
      {working && <ElapsedClock startMs={parseServerTime(row.createdAt)} className="font-mono" />}
      {duration != null && (
        <span data-run-duration="" className="font-mono tabular-nums">
          {duration}
        </span>
      )}
    </span>
  );
}

/**
 * One row: the columns of a local run and of a Remote Run are the same. The
 * row is a `role="button"` element, not a `<button>`, because a `deferred` row
 * holds the nested „Cancel” button.
 */
function WorkspaceWorkflowRunRowView({
  row,
  onOpen,
  cancelling,
  onCancel,
}: {
  row: WorkflowRunRow;
  onOpen: () => void;
  cancelling: string | null;
  onCancel: () => void;
}) {
  const stateLabel = workflowRunStateLabel(row);
  const stateColor =
    !row.readError && row.state && row.state in WORKFLOW_RUN_STATE_COLOR
      ? WORKFLOW_RUN_STATE_COLOR[row.state as keyof typeof WORKFLOW_RUN_STATE_COLOR]
      : 'var(--c-muted)';
  const status = workflowRunRowStatus(row);
  const cancellable = workflowRunRowCancellable(row);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen();
    }
  };
  const onCancelClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onCancel();
  };
  return (
    <div
      role="button"
      tabIndex={0}
      data-workspace-workflow-run={row.id}
      data-where={row.where.kind}
      data-project={row.projectId}
      data-state={row.readError ? undefined : row.state}
      onClick={onOpen}
      onKeyDown={onKeyDown}
      className="w-full text-left px-3 py-1.5 flex flex-col gap-0.5 text-[12px] cursor-pointer hover:bg-[var(--c-hover)]"
      style={{ color: 'var(--c-ink)' }}
    >
      <span className="flex items-baseline gap-2 min-w-0">
        {status && <ThreadStatusIcon status={status} />}
        <span data-column="workflow" className="font-mono font-semibold truncate">
          {row.workflowProject ?? ''}
        </span>
        <span data-column="draft">{row.draft ? <Badge label={DRAFT_LABEL} mono small foreground="var(--c-yellow-ink)" /> : null}</span>
        <span
          data-column="state"
          data-read-error={row.readError?.code}
          data-queue-exit={row.readError ? undefined : row.queueExit?.exit}
          title={workflowRunStateTooltip(row)}
          className="ml-auto shrink-0 font-mono text-[11.5px]"
          style={{ color: stateColor }}
        >
          {stateLabel}
        </span>
        {cancellable && (
          <button
            type="button"
            data-workspace-workflow-run-cancel={row.id}
            disabled={cancelling != null}
            onClick={onCancelClick}
            className="shrink-0 rounded px-1.5 text-[11.5px] underline"
            style={{ color: 'var(--c-ink)', opacity: cancelling != null ? 0.4 : 1 }}
          >
            {cancelling === row.id ? CANCELLING_QUEUED_RUN_LABEL : CANCEL_QUEUED_RUN_LABEL}
          </button>
        )}
      </span>
      <span className="flex items-baseline gap-2 min-w-0 text-[11.5px]" style={MUTED}>
        <span data-column="input" className="truncate">
          {row.input?.path ?? ''}
        </span>
        <span data-column="project" className="shrink-0">
          {row.projectName}
        </span>
        <span data-column="where" className="shrink-0">
          {workflowRunWhereLabel(row)}
        </span>
        <WorkflowRunTimeCell row={row} working={status === 'working'} />
      </span>
    </div>
  );
}
