import express, { Router, type ErrorRequestHandler } from 'express';
import {
  REMOTE_RUN_CONTINUE_REQUEST_FIELDS,
  type RemoteRunContinueRequest,
  type RunCancelResponse,
  type RunStartedResponse,
} from '../../shared/runs.js';
import { listRuns, RunListError, type RunListDeps, type RunListGit } from '../runs/run-list.js';
import { cancelRun, RUN_UNKNOWN_MESSAGE, RunReadError, type RunReadErrorCode } from '../runs/run-read.js';
import { RunRemoteError, runRemote, type RunRemoteDeps, type RunRemoteErrorCode } from '../runs/run-remote.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { errorHandler } from './errors.js';
import { RUN_CANCEL_REST_STATUS, RUN_REMOTE_REST_STATUS } from './runs.js';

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
 * 2.1.149 (endpoint `post-api-workspace-runs-run-id-continue`) — the status of
 * a refusal of `run_remote` on the workspace's continuation route: `400` for
 * `INVALID_ARGS`, `GIT_UNAVAILABLE`, `RUN_REJECTED`, `RUN_NO_UPSTREAM` and
 * `RUN_NO_BRANCH`; `404` for `RUN_PARENT_NOT_FOUND`, `RUN_PROJECT_NOT_FOUND` and
 * `RUN_HOST_NOT_FOUND`; `409` for the parent's and the host's states
 * (`RUN_PARENT_WITHOUT_RESULT`, `RUN_PARENT_SUPERSEDED`,
 * `RUN_PARENT_RECIPE_MODIFIED`, `RUN_PARENT_ARTIFACT_MISSING`, `ANSWER_REQUIRED`,
 * `WORKFLOW_DONE`, `RUN_HOST_NOT_CONNECTED`, `RUN_HOST_WITHOUT_CONTINUATION`,
 * `RUN_C4S_VERSION_INCOMPATIBLE`), `RUN_GIT_BUSY` and `RUN_PUBLISH_FAILED`;
 * `500` for `RUN_RECORD_UNREADABLE`, `RUN_INTERNAL` and the host's errors
 * (`RUN_HOST_ERROR`, `RUN_HOST_UNREACHABLE`, `RUN_HOST_UNAUTHENTICATED`,
 * `RUN_HOST_WITHOUT_RUNS`). A code the endpoint does not name (the conditions
 * of any order) keeps the status of `post-api-runs`.
 */
export const RUN_CONTINUE_REST_STATUS: Record<RunRemoteErrorCode, 400 | 404 | 409 | 422 | 500> = {
  ...RUN_REMOTE_REST_STATUS,
  GIT_UNAVAILABLE: 400,
  INVALID_ARGS: 400,
  RUN_REJECTED: 400,
  RUN_NO_UPSTREAM: 400,
  RUN_NO_BRANCH: 400,
  RUN_PARENT_NOT_FOUND: 404,
  RUN_PROJECT_NOT_FOUND: 404,
  RUN_HOST_NOT_FOUND: 404,
  RUN_PARENT_WITHOUT_RESULT: 409,
  RUN_PARENT_SUPERSEDED: 409,
  RUN_PARENT_RECIPE_MODIFIED: 409,
  RUN_PARENT_ARTIFACT_MISSING: 409,
  ANSWER_REQUIRED: 409,
  WORKFLOW_DONE: 409,
  RUN_HOST_NOT_CONNECTED: 409,
  RUN_HOST_WITHOUT_CONTINUATION: 409,
  RUN_C4S_VERSION_INCOMPATIBLE: 409,
  RUN_GIT_BUSY: 409,
  RUN_PUBLISH_FAILED: 409,
  RUN_RECORD_UNREADABLE: 500,
  RUN_INTERNAL: 500,
  RUN_HOST_ERROR: 500,
  RUN_HOST_UNREACHABLE: 500,
  RUN_HOST_UNAUTHENTICATED: 500,
  RUN_HOST_WITHOUT_RUNS: 500,
};

/** A refusal of the continuation body's shape, before the operation runs. */
class InvalidContinueRequest extends Error {}

/**
 * 2.1.149 (dto `remote-run-continue-request`) — the body of a continuation: no
 * body, or an object with at most `timeoutMinutes` (a number). Any other field —
 * `instruction`, `host` and `fromRunId` included — is refused: the parent is the
 * route's parameter, the host the parent's, and this route never carries an answer.
 */
export function parseContinueRequest(body: unknown): RemoteRunContinueRequest {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new InvalidContinueRequest('the body must be a RemoteRunContinueRequest object');
  }
  const b = body as Record<string, unknown>;
  const allowed = new Set<string>(REMOTE_RUN_CONTINUE_REQUEST_FIELDS);
  const extra = Object.keys(b).filter((k) => !allowed.has(k));
  if (extra.length > 0) {
    throw new InvalidContinueRequest(
      `POST /api/workspace/runs/:runId/continue resumes the Remote Run of the route on its host, without an answer — field(s) ${extra
        .map((k) => `\`${k}\``)
        .join(', ')} not accepted`,
    );
  }
  if (b.timeoutMinutes !== undefined && (typeof b.timeoutMinutes !== 'number' || !Number.isFinite(b.timeoutMinutes))) {
    throw new InvalidContinueRequest('`timeoutMinutes` must be a number');
  }
  return b.timeoutMinutes !== undefined ? { timeoutMinutes: b.timeoutMinutes as number } : {};
}

/** The hint of `ANSWER_REQUIRED` on this route, which carries no answer: the agent's channel does. */
const ANSWER_REQUIRED_ROUTE_HINT =
  'the run waits on an answer to its question — give the answer to a chat agent, which continues the Remote Run with it';

function refuseContinue(res: express.Response, code: RunRemoteErrorCode, message: string, hint?: string, extra?: Record<string, unknown>) {
  const routeHint = code === 'ANSWER_REQUIRED' ? ANSWER_REQUIRED_ROUTE_HINT : hint;
  return res.status(RUN_CONTINUE_REST_STATUS[code]).json({
    error: { code, message, ...(routeHint ? { hint: routeHint } : {}), ...(extra ?? {}) },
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
 *   the list is empty.
 * - `POST /:runId/cancel` (endpoint `post-api-workspace-runs-run-id-cancel`) —
 *   the REST channel of `cancel_run` for ANY Remote Run of the registry,
 *   whatever its project. `RUN_UNKNOWN` only for a Remote Run with neither a
 *   registry row nor a record in git; the refusals take the statuses of
 *   `post-api-runs-run-id-cancel` ({@link RUN_CANCEL_REST_STATUS}).
 * - 2.1.149 (M55 `7afo6tc0`, `92k7635u`) `POST /:runId/continue` (endpoint
 *   `post-api-workspace-runs-run-id-continue`, given `continueDeps`) — the
 *   REST channel of `run_remote` for a continuation WITHOUT an answer: the
 *   parent is the route's Remote Run, the host the parent's, the body at most
 *   `timeoutMinutes` ({@link parseContinueRequest}); the window has no thread.
 *   A parent `waiting` is `409 ANSWER_REQUIRED` (`yckf19t3`). `201 { data:
 *   RunStartedResponse }` with the child's runId when the host accepted the
 *   order, or when a network error left it unconfirmed. `continueDeps` gives
 *   `null` when no built project gives a repository: `400 GIT_UNAVAILABLE`.
 */
export function workspaceRunsRouter(
  deps: RunListDeps | (() => RunListDeps),
  continueDeps?: () => RunRemoteDeps | null,
): Router {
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

  if (continueDeps) {
    router.post('/:runId/continue', express.json(), async (req, res, next) => {
      let request: RemoteRunContinueRequest;
      try {
        request = parseContinueRequest(req.body);
      } catch (err) {
        if (err instanceof InvalidContinueRequest) return refuseContinue(res, 'INVALID_ARGS', err.message);
        return next(err);
      }
      try {
        const remote = continueDeps();
        if (remote === null) return refuseContinue(res, 'GIT_UNAVAILABLE', 'no git repository is detected for the workspace');
        // `fdu51xri`: the parent of the route, its host, no `instruction` — the command resumes without
        // `--answer` (`1ebjftvg`); the window has no thread.
        const result = await runRemote(remote, {
          fromRunId: req.params.runId,
          ...(request.timeoutMinutes !== undefined ? { timeoutMinutes: request.timeoutMinutes } : {}),
          threadId: null,
        });
        const data: RunStartedResponse = {
          runId: result.runId,
          host: result.host,
          ...(result.unconfirmed ? { unconfirmed: true } : {}),
          ...(result.warnings !== undefined && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
        };
        return res.status(201).json({ data });
      } catch (err) {
        if (err instanceof RunRemoteError) return refuseContinue(res, err.code, err.message, err.hint, err.extra);
        return next(err);
      }
    });
  }

  // A body `express.json` cannot parse is a request outside the DTO: `400 INVALID_ARGS`.
  const bodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
    const type = (err as { type?: unknown } | null)?.type;
    if (typeof type === 'string' && type.startsWith('entity.') && !res.headersSent) {
      return refuseContinue(res, 'INVALID_ARGS', (err as Error).message);
    }
    return next(err);
  };
  router.use(bodyErrors);
  router.use(errorHandler);
  return router;
}
