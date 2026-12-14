import { useQuery } from '@tanstack/react-query';
import { apiFetch, handle, unwrap } from './api-core.js';
import {
  WORKFLOW_RUNS_KIND,
  type WorkflowRunDetail,
  type WorkflowRunLockRow,
  type WorkflowRunDiffResponse,
  type WorkflowRunStartRequest,
  type WorkflowRunStartResponse,
  type WorkflowRunStopResponse,
  type WorkflowRunsListResponse,
} from '../../shared/workflow-runs.js';
import type { WorkflowRunRow } from '../../shared/entities.js';
import { systemRootId } from '../../shared/root-kinds.js';
import { rootKindOf } from './root-kind.js';

/**
 * 2.1.113 — M66 (Workflow Runs), UI (L5 `k4f5501k`): the client of the module's
 * own router `/api/workflow-runs` (project-scoped, through the current
 * project's prefix) and its query keys.
 *
 * `Stan > Zapytania`: `['workflow-runs', rootId]` — the list together with the
 * Runs of the same inputs; `['workflow-run', rootId, path]` — the detail,
 * `path` = `<id>.json`, the file's path in the root of the `workflow-runs`
 * kind. Event map: a `file:changed` in a root of kind `workflow-runs`
 * invalidates the prefixes `['workflow-run']` and `['workflow-runs']`.
 */

/** The id of the single root of the `workflow-runs` kind — looked up BY KIND, never spelled. */
export const WORKFLOW_RUNS_ROOT_ID: string = systemRootId(WORKFLOW_RUNS_KIND);

/** The prefix of every list query (any root); what the event map invalidates. */
export const WORKFLOW_RUNS_LIST_PREFIX = ['workflow-runs'] as const;
/** The prefix of every detail query (any root, any file); what the event map invalidates. */
export const WORKFLOW_RUN_DETAIL_PREFIX = ['workflow-run'] as const;

export function workflowRunsListQueryKey(rootId: string = WORKFLOW_RUNS_ROOT_ID) {
  return ['workflow-runs', rootId] as const;
}

/** The list's query key in the project's workflow runs root. */
export const WORKFLOW_RUNS_QUERY_KEY = workflowRunsListQueryKey();

/**
 * 2.1.139 (M17 L5 m17ui001 „Stan”, endpoint `get-api-workflow-run-locks`) —
 * the key of the read of the run that holds the loop lock in the current
 * project's repository (zero or one row). The create-release window reads it
 * afresh on every open and again after a `409 RELEASE_WORKFLOW_RUNNING`.
 */
export const WORKFLOW_RUN_LOCKS_KEY = ['workflow-run-locks'] as const;

/** The path of a run's file in its root: `<id>.json`. */
export function workflowRunFilePath(id: string): string {
  return `${id}.json`;
}

/** The detail's query key: the root's id and the file's path in that root. */
export function workflowRunQueryKey(rootId: string, path: string) {
  return ['workflow-run', rootId, path] as const;
}

export const workflowRunsApi = {
  /** `GET /api/workflow-runs` (`get-api-workflow-runs`): one page — the layer's max window. */
  async list(): Promise<WorkflowRunsListResponse> {
    return handle<WorkflowRunsListResponse>(await apiFetch('/api/workflow-runs?limit=200'));
  },
  /**
   * 2.1.139 — `GET /api/workflow-run-locks` (`get-api-workflow-run-locks`): the
   * run holding the repository's loop lock, also one of a sibling project; an
   * empty list when no run is `running`.
   */
  async locks(): Promise<WorkflowRunLockRow[]> {
    return (await unwrap<WorkflowRunLockRow[] | undefined>(await apiFetch('/api/workflow-run-locks'))) ?? [];
  },
  /** `GET /api/workflow-runs/:id` (`get-api-workflow-runs-id`). */
  async get(id: string): Promise<WorkflowRunDetail> {
    return unwrap<WorkflowRunDetail>(await apiFetch(`/api/workflow-runs/${encodeURIComponent(id)}`));
  },
  /**
   * 2.1.129 — `GET /api/workflow-runs/:id/diff` (`get-api-workflow-runs-id-diff`):
   * the diff of the run, or of the instances in `scope` (an instance path),
   * without the run file; `stat` gives the changed files only, `fromPath`
   * continues an answer that came back `truncated`. A refusal
   * (`WORKFLOW_RUN_NOT_FOUND`, `SCOPE_NOT_FOUND`) is an `ApiError`.
   */
  async diff(id: string, opts: { scope?: string; stat?: boolean; fromPath?: string } = {}): Promise<WorkflowRunDiffResponse> {
    const q = new URLSearchParams();
    if (opts.scope !== undefined) q.set('scope', opts.scope);
    if (opts.stat !== undefined) q.set('stat', String(opts.stat));
    if (opts.fromPath !== undefined && opts.fromPath !== '') q.set('fromPath', opts.fromPath);
    const qs = q.toString();
    return unwrap<WorkflowRunDiffResponse>(
      await apiFetch(`/api/workflow-runs/${encodeURIComponent(id)}/diff${qs ? `?${qs}` : ''}`),
    );
  },
  /**
   * `POST /api/workflow-runs` (`post-api-workflow-runs`): a start, a resume or a
   * resume with an answer. `202` before the loop's first step; a refusal is an
   * `ApiError` carrying the route's code and English message.
   */
  async start(body: WorkflowRunStartRequest): Promise<WorkflowRunStartResponse> {
    return unwrap<WorkflowRunStartResponse>(
      await apiFetch('/api/workflow-runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  },
  /**
   * 2.1.114 — `POST /api/workflow-runs/:id/stop` (`post-api-workflow-runs-id-stop`):
   * sets the run's stop marker and aborts the turn in progress; `200` with the
   * run's state at the moment of the answer. A refusal is an `ApiError`.
   */
  async stop(id: string): Promise<WorkflowRunStopResponse> {
    return unwrap<WorkflowRunStopResponse>(
      await apiFetch(`/api/workflow-runs/${encodeURIComponent(id)}/stop`, { method: 'POST' }),
    );
  },
};

/**
 * 2.1.161 (M66 L5 `k4f5501k` „Stan”, endpoint `get-api-workspace-workflow-runs`)
 * — the windows of the „Workflow runs” tab of the chat list screen: the
 * workflow runs of the whole workspace, local runs and Remote Runs in one row
 * shape ({@link WorkflowRunRow}), newest first. A WORKSPACE route: plain
 * `fetch`, never the project prefix.
 *
 * Key `['workspace-workflow-runs', { beforeLocal, beforeRun }]`; the first
 * window has neither cursor. „Load older” reads the next window with the
 * cursors computed from the loaded windows ({@link nextWorkspaceWorkflowRunsCursor}).
 */
export const WORKSPACE_WORKFLOW_RUNS_PREFIX = ['workspace-workflow-runs'] as const;

/** The two cursors of one window; an absent cursor is not sent. */
export interface WorkspaceWorkflowRunsCursor {
  /** `<createdAt>,<projectId>,<id>` of the oldest local run loaded. */
  beforeLocal?: string;
  /** The runId of the oldest Remote Run loaded. */
  beforeRun?: string;
}

/** The window size the route answers without `limit`; a shorter window is the end of the list. */
export const WORKSPACE_WORKFLOW_RUNS_WINDOW = 50;

export function workspaceWorkflowRunsKey(cursor: WorkspaceWorkflowRunsCursor = {}) {
  return ['workspace-workflow-runs', { beforeLocal: cursor.beforeLocal, beforeRun: cursor.beforeRun }] as const;
}

/** The address of one window read. */
export function workspaceWorkflowRunsUrl(cursor: WorkspaceWorkflowRunsCursor = {}): string {
  const params = new URLSearchParams();
  if (cursor.beforeLocal) params.set('beforeLocal', cursor.beforeLocal);
  if (cursor.beforeRun) params.set('beforeRun', cursor.beforeRun);
  const qs = params.toString();
  return qs ? `/api/workspace/workflow-runs?${qs}` : '/api/workspace/workflow-runs';
}

/** The `beforeLocal` cursor of a local row: `<createdAt>,<projectId>,<id>`. */
export function workspaceWorkflowRunLocalCursor(row: Pick<WorkflowRunRow, 'createdAt' | 'projectId' | 'id'>): string {
  return `${row.createdAt},${row.projectId},${row.id}`;
}

/**
 * The cursors of the next window from the loaded rows (newest first, windows in
 * order): `beforeLocal` from the last local row, `beforeRun` from the last
 * Remote Run. A source with no loaded row keeps no cursor — its rows are all
 * older than the loaded ones, so the next window reads them from the start.
 */
export function nextWorkspaceWorkflowRunsCursor(rows: readonly WorkflowRunRow[]): WorkspaceWorkflowRunsCursor {
  const out: WorkspaceWorkflowRunsCursor = {};
  for (const row of rows) {
    if (row.where.kind === 'local') out.beforeLocal = workspaceWorkflowRunLocalCursor(row);
    else out.beforeRun = row.id;
  }
  return out;
}

export const workspaceWorkflowRunsApi = {
  /** `GET /api/workspace/workflow-runs` — `200 { data }`; a bad cursor is an `ApiError` `INVALID_ARGS`. */
  async list(cursor: WorkspaceWorkflowRunsCursor = {}): Promise<WorkflowRunRow[]> {
    return (await unwrap<WorkflowRunRow[] | undefined>(await fetch(workspaceWorkflowRunsUrl(cursor)))) ?? [];
  },
};

/** The run row of a workflow thread: the list row whose `threadId` is the thread's id. */
export function workflowRunRowOfThread<T extends { threadId?: string }>(
  rows: readonly T[] | undefined,
  threadId: string,
): T | null {
  return (rows ?? []).find((r) => r.threadId === threadId) ?? null;
}

/**
 * 2.1.139 (M17 L5 m17ui001) — the read of the running run of the repository,
 * `['workflow-run-locks']`. Read afresh on every mount (`refetchOnMount:
 * 'always'`): the create-release window mounts on each open. A failed read is
 * not retried and blocks nothing — a creation without consent while a run is
 * running is refused anyway, and the window re-reads after the refusal.
 */
export function useWorkflowRunLocks() {
  return useQuery({
    queryKey: WORKFLOW_RUN_LOCKS_KEY,
    queryFn: () => workflowRunsApi.locks(),
    refetchOnMount: 'always',
    retry: false,
  });
}

/**
 * M66 L5 `Stan` — the event map's one entry: a `file:changed` whose `rootId`
 * is, in the project's registry, a root of kind `workflow-runs` → the two broad
 * prefixes. Matched by the root's KIND, never by its id or a path prefix.
 * 2.1.139 (M17 L5 m17ui001): and `['workflow-run-locks']` — only a speed-up of
 * the create-release window's prompt; the transition `running → interrupted`
 * writes no run file, so the refusal and its re-read keep the prompt right.
 * 2.1.161 (M66 L5 `k4f5501k` „Stan”): and `['workspace-workflow-runs']` — the
 * windows of the chat list's „Workflow runs” tab hold this project's runs too.
 */
export function workflowRunInvalidationFor(event: { kind: string; rootId?: unknown }): ReadonlyArray<readonly string[]> {
  if (event.kind !== 'file:changed' || typeof event.rootId !== 'string') return [];
  if (rootKindOf(event.rootId) !== WORKFLOW_RUNS_KIND) return [];
  return [WORKFLOW_RUN_DETAIL_PREFIX, WORKFLOW_RUNS_LIST_PREFIX, WORKSPACE_WORKFLOW_RUNS_PREFIX, WORKFLOW_RUN_LOCKS_KEY];
}
