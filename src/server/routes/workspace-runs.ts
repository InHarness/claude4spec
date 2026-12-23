import express, { Router } from 'express';
import type { RunCancelResponse } from '../../shared/runs.js';
import { listRuns, RunListError, type RunListDeps, type RunListGit } from '../runs/run-list.js';
import { cancelRun, RUN_UNKNOWN_MESSAGE, RunReadError, type RunReadErrorCode } from '../runs/run-read.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { errorHandler } from './errors.js';
import { RUN_CANCEL_REST_STATUS } from './runs.js';

/** L4 `Paginacja`: `limit` 50 by default, 200 at most; the cursor is `before` (M55 `eqw9gsqt`). */
export const WORKSPACE_RUNS_DEFAULT_LIMIT = 50;
export const WORKSPACE_RUNS_MAX_LIMIT = 200;

/**
 * The git of a process with no built project: no repository. Rows read from
 * the host keep their state and carry no `shadow`; the record path refuses
 * with `GIT_UNAVAILABLE`, as `get_run` does without a repository. 2.1.158:
 * the non-blocking fetch is `skipped` and no fetch ever happened.
 */
export const NO_REPOSITORY_RUN_GIT: RunListGit = {
  probeRepo: async () => null,
  fetch: async () => ({ status: 'skipped' }),
  fetchNonBlocking: async () => ({ status: 'skipped' }),
  fetchMarkers: async () => ({ lastStartedAt: null, lastFetchedAt: null }),
  workspaceHomePath: async () => null,
  showFile: async () => null,
  isAncestorOfHead: async () => false,
  listShadows: async () => null,
  resolveShadow: async () => null,
};

class InvalidListQuery extends Error {}

/** One query value as a string; a repeated parameter (`?a=1&a=2`) is refused. */
function single(raw: unknown, name: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new InvalidListQuery(`\`${name}\` must be given once`);
  return raw;
}

/** `limit` (1–200, default 50), `before` and `runId` (runIds) — a bad value is `INVALID_ARGS`, never replaced. */
export function parseListQuery(query: Record<string, unknown>): { limit: number; before?: string; runId?: string } {
  const rawLimit = single(query.limit, 'limit');
  let limit = WORKSPACE_RUNS_DEFAULT_LIMIT;
  if (rawLimit !== undefined) {
    const n = /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > WORKSPACE_RUNS_MAX_LIMIT) {
      throw new InvalidListQuery(`\`limit\` must be an integer from 1 to ${WORKSPACE_RUNS_MAX_LIMIT}`);
    }
    limit = n;
  }
  const out: { limit: number; before?: string; runId?: string } = { limit };
  for (const key of ['before', 'runId'] as const) {
    const v = single(query[key], key);
    if (v === undefined) continue;
    if (!RUN_ID_PATTERN.test(v)) throw new InvalidListQuery(`\`${key}\` must be a runId`);
    out[key] = v;
  }
  return out;
}

function refuseCancel(res: express.Response, code: RunReadErrorCode, message: string, hint?: string) {
  return res.status(RUN_CANCEL_REST_STATUS[code]).json({
    error: { code, message, ...(hint ? { hint } : {}) },
  });
}

/**
 * 2.1.124 (M55 `eqw9gsqt`, `92k7635u`) — `własny router: /api/workspace/runs`,
 * outside the project prefix: the Remote Runs registry lies in the workspace
 * DB and covers every project of the workspace.
 *
 * - `GET /` (endpoint `get-api-workspace-runs`) — the REST channel of
 *   `list_runs`: `limit` (1–200, default 50), the cursor `before` and the
 *   filter `runId`; a bad value is `400 INVALID_ARGS`. `200 { data, total }`,
 *   a row's refused read being the row's `readError`. Without a workspace home
 *   the list is empty. 2.2.30: the stage fields of a row (`stages`,
 *   `progressAt`, `stagesStatus`) come only with the `runId` filter.
 * - `POST /:runId/cancel` (endpoint `post-api-workspace-runs-run-id-cancel`) —
 *   the REST channel of `cancel_run` for ANY Remote Run of the registry,
 *   whatever its project. `RUN_UNKNOWN` only for a Remote Run with neither a
 *   registry row nor a record in git; the refusals take the statuses of
 *   `post-api-runs-run-id-cancel` ({@link RUN_CANCEL_REST_STATUS}).
 *
 * 2.1.193 (M55 `7afo6tc0`, `eqw9gsqt`): the workspace's continuation route
 * (`POST /:runId/continue`) is gone — a continuation, with or without an
 * answer, goes through the project route `POST /api/runs` with `fromRunId`,
 * called with the project of the Remote Run's row.
 */
export function workspaceRunsRouter(deps: RunListDeps | (() => RunListDeps)): Router {
  const router = Router();
  const resolveDeps = typeof deps === 'function' ? deps : () => deps;

  router.get('/', async (req, res, next) => {
    let input: ReturnType<typeof parseListQuery>;
    try {
      input = parseListQuery(req.query as Record<string, unknown>);
    } catch (err) {
      if (err instanceof InvalidListQuery) return res.status(400).json({ error: { code: 'INVALID_ARGS', message: err.message } });
      return next(err);
    }
    try {
      const { runs, total } = await listRuns(resolveDeps(), input);
      return res.status(200).json({ data: runs, total });
    } catch (err) {
      if (err instanceof RunListError) return res.status(400).json({ error: { code: err.code, message: err.message } });
      return next(err);
    }
  });

  router.post('/:runId/cancel', async (req, res, next) => {
    const runId = req.params.runId;
    try {
      const read = resolveDeps();
      // Without a home there is no registry and no record address; a runId the runner would never
      // accept has neither a row nor a record.
      if (read.workspace().home === undefined || !RUN_ID_PATTERN.test(runId)) {
        return refuseCancel(res, 'RUN_UNKNOWN', RUN_UNKNOWN_MESSAGE);
      }
      // No project gate: a Remote Run without a row goes the record path, which gives
      // `RUN_UNKNOWN` only when there is no record either.
      const view = await cancelRun(read, { runId });
      const data: RunCancelResponse = {
        runId: view.runId,
        state: view.state,
        ...(view.outcome !== undefined ? { outcome: view.outcome } : {}),
        ...(view.reason !== undefined ? { reason: view.reason } : {}),
      };
      return res.status(200).json({ data });
    } catch (err) {
      if (err instanceof RunReadError) return refuseCancel(res, err.code, err.message, err.hint);
      return next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
