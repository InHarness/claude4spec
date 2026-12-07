/**
 * 2.1.124 (M55 L5 `odxso9ah`, L4 `eqw9gsqt`) — the client of
 * `/api/workspace/runs`, read by the workspace screen `/workspace/runs`
 * (ui-view `workspace-runs`). A workspace route set: plain `fetch`, never the
 * project prefix — the Remote Runs registry lies in the workspace DB and the
 * list covers every project of the workspace.
 */
import type { RemoteRunRow, RunCancelResponse } from '../../shared/runs.js';
import { handle, unwrap } from './api-core.js';

export type { RemoteRunRow, RunCancelResponse };

const BASE = '/api/workspace/runs';

/** The query of one window: the cursor `before`, the filter `runId`, and `limit` (1–200, default 50 on the route). */
export interface WorkspaceRunsListQuery {
  before?: string;
  runId?: string;
  limit?: number;
}

/** One window of the list, `{ data, total }` of the route. */
export interface WorkspaceRunsPage {
  data: RemoteRunRow[];
  total: number;
}

/** The query string of a list read; an absent field is not sent. */
export function workspaceRunsListUrl(query: WorkspaceRunsListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.before) params.set('before', query.before);
  if (query.runId) params.set('runId', query.runId);
  const qs = params.toString();
  return qs ? `${BASE}?${qs}` : BASE;
}

export const workspaceRunsApi = {
  /**
   * Endpoint `get-api-workspace-runs` — `200 { data, total }`; a row whose
   * state could not be read carries its `readError`. A bad query value is an
   * `ApiError` `INVALID_ARGS`.
   */
  async list(query: WorkspaceRunsListQuery = {}): Promise<WorkspaceRunsPage> {
    return handle<WorkspaceRunsPage>(await fetch(workspaceRunsListUrl(query)));
  },

  /**
   * Endpoint `post-api-workspace-runs-run-id-cancel` — no body:
   * `200 { data: RunCancelResponse }`, for a Remote Run of any project of the
   * workspace. A refusal is an `ApiError` carrying the operation's code and
   * its English message (the toast shows `message`).
   */
  async cancel(runId: string): Promise<RunCancelResponse> {
    return unwrap<RunCancelResponse>(
      await fetch(`${BASE}/${encodeURIComponent(runId)}/cancel`, { method: 'POST' }),
    );
  },
};
