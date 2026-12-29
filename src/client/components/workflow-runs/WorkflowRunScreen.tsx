/**
 * 2.2.8 (Brief §12.4, M66 L5 `k4f5501k` „Sloty”, M53 `oder1nd8`) — the item
 * screen of the „Workflow runs” tab of the chat list screen, i.e. the run
 * screen (`chatScreen = tab-item` on the tab, item key
 * `workspaceWorkflowRunItemKey`: `<where>:<projectId>:<id>`).
 *
 * - Header (the shell header's title, {@link WorkflowRunScreenTitle}): the
 *   workflow, the status icon and the state, and the time as in the tab's row.
 * - Body ({@link WorkflowRunScreen}): the input, project, „Where” and `Draft`;
 *   the start, `finishedAt` and the duration; `endReason` and `outcome`; with
 *   `readError` the label „Gone” or „State unknown”. For a Remote Run also
 *   `startedAt` and `deadline` from `GET /api/workspace/runs` filtered by
 *   `runId` (the M55 key of the Remote Run page, `['remote-runs', { runId }]`,
 *   with that key's thresholds).
 * - „Open page”: a local run opens ui-view `workflow-run-page` in its project
 *   (the router in this project, a document load in another one); a Remote Run
 *   opens ui-view `workspace-run` in a new tab — the workspace route's frame has
 *   no chat overlay. No Cancel, Continue or „Answer…”: they stay on the Remote
 *   Run page.
 * - The screen reads its row from the cache of the tab's windows
 *   (`['workspace-workflow-runs', …]`); it observes the first window, so the row
 *   is found also after F5, and the window that holds the row, so a row of an
 *   older window is polled and kept after the tab closes. A key that resolves
 *   to no run once both observed windows are read calls `onMissing` — the shell
 *   falls back to the list.
 * - 2.2.43 (M66 L5 „Sloty”, `hh5isgym`, `5mi1wft5`): a local run shows its
 *   start-queue position „Queued · {ahead} ahead”, and with a queue trace the
 *   refusal's code and message or „Cancelled” (the field „Queue”). The screen
 *   never shows an instance tree, so a new start without a file (`deferred`
 *   or `not-started`) reads like any other row.
 */
import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { WorkflowRunRow } from '../../../shared/entities.js';
import { ApiError, PROJECT_ID } from '../../lib/api-core.js';
import { navigateDocument } from '../../lib/document-nav.js';
import { formatServerDate } from '../../lib/server-time.js';
import { workspaceRunHref } from '../../lib/workspace-shadows.js';
import { workspaceRunsApi } from '../../lib/workspace-runs-api.js';
import {
  WORKSPACE_WORKFLOW_RUNS_PREFIX,
  workspaceWorkflowRunsApi,
  workspaceWorkflowRunsKey,
  type WorkspaceWorkflowRunsCursor,
} from '../../lib/workflow-runs-api.js';
import { ThreadStatusIcon } from '../../chat/ThreadStatusIcon.js';
import type { ChatTabItemScreenProps } from '../../chat/threadKindContributions.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { remoteRunKey, remoteRunsPollInterval } from '../workspace-runs/remote-runs-shared.js';
import {
  DRAFT_LABEL,
  WorkflowRunTimeCell,
  remoteRunTab,
  workflowRunDuration,
  workflowRunPageHref,
  workflowRunRowStatus,
  workflowRunStateLabel,
  workflowRunWhereLabel,
  workspaceWorkflowRunItemKey,
  workspaceWorkflowRunsPollInterval,
} from './WorkspaceWorkflowRunsTab.js';
import { WORKFLOW_RUN_STATE_COLOR } from './workflow-run-labels.js';
import { workflowRunQueueLine } from './WorkflowRunPage.js';

export const OPEN_RUN_PAGE_LABEL = 'Open page';

/** The parts of a run screen's item key; `null` for a key of no known shape. */
export function parseWorkspaceWorkflowRunItemKey(
  key: string,
): { where: 'local' | 'remote'; projectId: string; id: string } | null {
  const first = key.indexOf(':');
  const last = key.lastIndexOf(':');
  if (first <= 0 || last <= first || last === key.length - 1) return null;
  const where = key.slice(0, first);
  if (where !== 'local' && where !== 'remote') return null;
  return { where, projectId: key.slice(first + 1, last), id: key.slice(last + 1) };
}

/** The row of an item key among the cached windows of the tab, or `null`. */
export function findWorkspaceWorkflowRun(
  windows: ReadonlyArray<readonly WorkflowRunRow[] | undefined>,
  itemKey: string,
): WorkflowRunRow | null {
  for (const rows of windows) {
    for (const row of rows ?? []) if (workspaceWorkflowRunItemKey(row) === itemKey) return row;
  }
  return null;
}

/** The cursor of a cached window's key `['workspace-workflow-runs', { beforeLocal, beforeRun }]`. */
function cursorOfWindowKey(key: readonly unknown[]): WorkspaceWorkflowRunsCursor {
  const c = (key[1] ?? {}) as WorkspaceWorkflowRunsCursor;
  return { beforeLocal: c.beforeLocal, beforeRun: c.beforeRun };
}

/** One observed window of the tab, polled by the M55 thresholds (Brief §12.5). */
function useWorkspaceWorkflowRunsWindow(cursor: WorkspaceWorkflowRunsCursor) {
  return useQuery({
    queryKey: workspaceWorkflowRunsKey(cursor),
    queryFn: () => workspaceWorkflowRunsApi.list(cursor),
    refetchInterval: (query) => workspaceWorkflowRunsPollInterval(query.state.data),
  });
}

/**
 * The run of an item key, read from the tab's windows. The first window is
 * observed (read after F5, polled while the screen is open). Once the row is
 * found in a cached window, that window is observed too (`held`): it is polled
 * while the screen is open and is not garbage-collected after the tab closes,
 * so a row of an older window („Load older”) stays on the screen.
 */
function useWorkspaceWorkflowRun(itemKey: string) {
  const qc = useQueryClient();
  const first = useWorkspaceWorkflowRunsWindow({});
  const entries = qc.getQueriesData<WorkflowRunRow[]>({ queryKey: WORKSPACE_WORKFLOW_RUNS_PREFIX });
  const located = entries.find(([, data]) => findWorkspaceWorkflowRun([data], itemKey) !== null);
  const heldRef = useRef<{ itemKey: string; cursor: WorkspaceWorkflowRunsCursor } | null>(null);
  if (located) heldRef.current = { itemKey, cursor: cursorOfWindowKey(located[0]) };
  else if (heldRef.current && heldRef.current.itemKey !== itemKey) heldRef.current = null;
  const held = useWorkspaceWorkflowRunsWindow(heldRef.current?.cursor ?? {});
  const row = findWorkspaceWorkflowRun([first.data, held.data, ...entries.map(([, data]) => data)], itemKey);
  const settled = !!first.data && !first.isFetching && !!held.data && !held.isFetching;
  return { row, first, settled };
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

function stateColorOf(row: WorkflowRunRow): string {
  return !row.readError && row.state && row.state in WORKFLOW_RUN_STATE_COLOR
    ? WORKFLOW_RUN_STATE_COLOR[row.state as keyof typeof WORKFLOW_RUN_STATE_COLOR]
    : 'var(--c-muted)';
}

const MUTED = { color: 'var(--c-muted)' } as const;

/** The shell header's title of the run screen: workflow, status icon, state and time. */
export function WorkflowRunScreenTitle({ itemKey }: { itemKey: string }) {
  const { row } = useWorkspaceWorkflowRun(itemKey);
  const parsed = parseWorkspaceWorkflowRunItemKey(itemKey);
  if (!row) {
    return <span data-workflow-run-screen-title="">{parsed?.id ?? itemKey}</span>;
  }
  const status = workflowRunRowStatus(row);
  return (
    <span data-workflow-run-screen-title="" className="flex items-baseline gap-2 min-w-0">
      {status && <ThreadStatusIcon status={status} />}
      <span data-header="workflow" className="font-mono font-semibold truncate">
        {row.workflowProject ?? row.id}
      </span>
      <span
        data-header="state"
        data-read-error={row.readError?.code}
        className="shrink-0 font-mono text-[11.5px]"
        style={{ color: stateColorOf(row) }}
      >
        {workflowRunStateLabel(row)}
      </span>
      <span data-header="time" className="ml-auto shrink-0 text-[11.5px] font-normal" style={MUTED}>
        <WorkflowRunTimeCell row={row} working={status === 'working'} />
      </span>
    </span>
  );
}

/** One `label: value` line; an empty value leaves the line out. */
function Field({ label, name, children }: { label: string; name: string; children: ReactNode }) {
  if (children === undefined || children === null || children === '') return null;
  return (
    <div className="flex flex-wrap gap-2" data-field={name}>
      <span style={MUTED}>{label}</span>
      <span data-field-value="" className="break-words min-w-0">
        {children}
      </span>
    </div>
  );
}

const dateTime = (iso: string | undefined) => (iso ? formatServerDate(iso, { time: true, fallback: iso }) : undefined);

/** `startedAt` and `deadline` of a Remote Run, from the M55 key of its page. */
function RemoteRunTimes({ runId }: { runId: string }) {
  const query = useQuery({
    queryKey: remoteRunKey(runId),
    queryFn: () => workspaceRunsApi.list({ runId }),
    refetchInterval: (q) => remoteRunsPollInterval(q.state.data?.data),
  });
  if (query.isLoading) {
    return (
      <div data-remote-run-times="loading">
        <LoadingState lines={2} height={12} />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div data-remote-run-times="error" role="alert" style={{ color: 'var(--c-danger, #b42318)' }}>
        {errorMessage(query.error)}
      </div>
    );
  }
  const remote = query.data?.data.find((r) => r.runId === runId);
  return (
    <div data-remote-run-times="" className="flex flex-col gap-1">
      <Field label="Started" name="startedAt">
        {dateTime(remote?.startedAt)}
      </Field>
      <Field label="Deadline" name="deadline">
        {dateTime(remote?.deadline)}
      </Field>
    </div>
  );
}

/** The body of the run screen (the tab's `ItemScreen.Body`). */
export function WorkflowRunScreen({ itemKey, onMissing }: ChatTabItemScreenProps) {
  const navigate = useNavigate();
  const { row, first, settled } = useWorkspaceWorkflowRun(itemKey);
  const missing = !row && settled;

  useEffect(() => {
    if (missing) onMissing();
  }, [missing, onMissing]);

  if (!row) {
    if (first.isError) {
      return (
        <div data-workflow-run-screen="error" role="alert" className="px-3 py-2 text-[12px]" style={{ color: 'var(--c-danger, #b42318)' }}>
          {errorMessage(first.error)}
        </div>
      );
    }
    return (
      <div data-workflow-run-screen="loading" className="px-3 py-2">
        <LoadingState lines={4} height={14} />
      </div>
    );
  }

  const openPage = () => {
    if (row.where.kind === 'remote') {
      remoteRunTab.open(workspaceRunHref(row.id));
      return;
    }
    if (row.projectId === PROJECT_ID) {
      void navigate({ to: '/workflow-runs/$id', params: { id: row.id } } as never);
      return;
    }
    navigateDocument(workflowRunPageHref(row.projectId, row.id));
  };

  const duration = workflowRunDuration(row);
  // 2.2.43: the queue position or the queue trace — local runs only; a Remote Run row never carries them.
  const queueLine = row.where.kind === 'local' && !row.readError ? workflowRunQueueLine(row) : null;
  return (
    <div data-workflow-run-screen="" data-where={row.where.kind} className="flex-1 min-h-0 overflow-y-auto nice-scroll px-3 py-2 flex flex-col gap-1 text-[12px]" style={{ color: 'var(--c-ink)' }}>
      {row.readError && (
        <div data-read-error={row.readError.code} title={`${row.readError.code}: ${row.readError.message}`} className="font-mono" style={MUTED}>
          {workflowRunStateLabel(row)}
        </div>
      )}
      <Field label="Input" name="input">
        {row.input?.path}
      </Field>
      <Field label="Project" name="project">
        {row.projectName}
      </Field>
      <Field label="Where" name="where">
        {workflowRunWhereLabel(row)}
      </Field>
      <Field label="Queue" name="queue">
        {queueLine}
      </Field>
      <Field label="Draft" name="draft">
        {row.draft ? <Badge label={DRAFT_LABEL} mono small foreground="var(--c-yellow-ink)" /> : null}
      </Field>
      <Field label="Start" name="start">
        {dateTime(row.createdAt)}
      </Field>
      <Field label="Finished" name="finishedAt">
        {dateTime(row.finishedAt)}
      </Field>
      <Field label="Duration" name="duration">
        {duration}
      </Field>
      <Field label="End reason" name="endReason">
        {row.endReason}
      </Field>
      <Field label="Outcome" name="outcome">
        {row.outcome}
      </Field>
      {row.where.kind === 'remote' && <RemoteRunTimes runId={row.id} />}
      <div className="pt-2">
        <button
          type="button"
          data-workflow-run-open-page=""
          onClick={openPage}
          className="text-[12px] underline"
          style={{ color: 'var(--c-ink)' }}
        >
          {OPEN_RUN_PAGE_LABEL}
        </button>
      </div>
    </div>
  );
}
