import express, { Router, type ErrorRequestHandler } from 'express';
import {
  REMOTE_RUN_REQUEST_FIELDS,
  type RemoteRunRequest,
  type RunCancelResponse,
  type RunStartedResponse,
} from '../../shared/runs.js';
import { RunRemoteError, runRemote, type RunRemoteDeps, type RunRemoteErrorCode } from '../runs/run-remote.js';
import {
  cancelRun,
  RUN_UNKNOWN_MESSAGE,
  RunReadError,
  type RunReadDeps,
  type RunReadErrorCode,
} from '../runs/run-read.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.109 (endpoint `post-api-runs`) — the status of a refusal of `run_remote`
 * on the REST channel: `400` for `INVALID_ARGS`, `WORKFLOW_INPUT_INVALID`, `RUN_REJECTED` and the
 * refusals of the order's conditions (`GIT_UNAVAILABLE`, `RUN_NO_BRANCH`, `RUN_NO_UPSTREAM`
 * among them), `404` for the `*_NOT_FOUND` codes,
 * `409` for `RUN_GIT_BUSY` and `RUN_PUBLISH_FAILED` (a rejected push of the
 * current branch), `500` for `RUN_INTERNAL` and the host's errors. 2.1.129:
 * `422` for `WORKFLOW_NOT_RELEASED`, `WORKFLOW_DESCRIPTION_INVALID` and
 * `WORKFLOW_UNAVAILABLE` (the local start's reasons), `409` for
 * `RELEASE_CONTENT_UNAVAILABLE` and `RUN_WORKFLOW_RELEASE_NOT_PUSHED`.
 */
export const RUN_REMOTE_REST_STATUS: Record<RunRemoteErrorCode, 400 | 404 | 409 | 422 | 500> = {
  GIT_UNAVAILABLE: 400,
  RUN_NO_BRANCH: 400,
  RUN_WORKSPACE_WITHOUT_HOME: 400,
  RUN_PROJECT_OUTSIDE_HOME: 400,
  RUN_PROJECT_NOT_FOUND: 404,
  RUN_NO_HOST: 400,
  RUN_HOST_REQUIRED: 400,
  RUN_HOST_NOT_FOUND: 404,
  RUN_HOST_NOT_CONNECTED: 400,
  RUN_HOST_WITHOUT_RUNS: 400,
  RUN_HOST_WITHOUT_CONTINUATION: 400,
  RUN_PARENT_NOT_FOUND: 404,
  RUN_PARENT_WITHOUT_RESULT: 400,
  RUN_PARENT_RECIPE_MODIFIED: 400,
  RUN_PARENT_SUPERSEDED: 400,
  RUN_PARENT_ARTIFACT_MISSING: 400,
  RUN_RECORD_UNREADABLE: 400,
  // 2.1.149 (`yckf19t3`): continuation-only codes — the project route refuses `fromRunId` with
  // INVALID_ARGS first; the statuses follow the continuation route (`409`) and the engine (`422`).
  ANSWER_REQUIRED: 409,
  ANSWER_NOT_EXPECTED: 422,
  WORKFLOW_DONE: 409,
  WORKFLOW_INPUT_INVALID: 400,
  WORKFLOW_NOT_RELEASED: 422,
  RELEASE_CONTENT_UNAVAILABLE: 409,
  WORKFLOW_DESCRIPTION_INVALID: 422,
  WORKFLOW_UNAVAILABLE: 422,
  RUN_WORKFLOW_RELEASE_NOT_PUSHED: 409,
  RUN_C4S_VERSION_INCOMPATIBLE: 400,
  INVALID_ARGS: 400,
  RUN_NO_UPSTREAM: 400,
  RUN_PUBLISH_FAILED: 409,
  RUN_GIT_BUSY: 409,
  RUN_REJECTED: 400,
  RUN_HOST_UNAUTHENTICATED: 500,
  RUN_HOST_ERROR: 500,
  RUN_HOST_UNREACHABLE: 500,
  RUN_INTERNAL: 500,
};

/**
 * 2.1.111 (endpoint `post-api-runs-run-id-cancel`) — the status of a refusal
 * of `cancel_run` on the REST channel: `400` for `GIT_UNAVAILABLE`, `404` for
 * `RUN_UNKNOWN`, `RUN_UNTRACEABLE` and `RUN_HOST_NOT_FOUND`, `500` for the
 * host's errors (`RUN_HOST_ERROR`, `RUN_HOST_UNREACHABLE`,
 * `RUN_HOST_UNAUTHENTICATED`, `RUN_HOST_WITHOUT_RUNS`). 2.1.116: `409` for
 * `RUN_HOST_PROTOCOL_MISMATCH`.
 */
export const RUN_CANCEL_REST_STATUS: Record<RunReadErrorCode, 400 | 404 | 409 | 500> = {
  GIT_UNAVAILABLE: 400,
  RUN_UNKNOWN: 404,
  RUN_UNTRACEABLE: 404,
  RUN_HOST_NOT_FOUND: 404,
  RUN_HOST_PROTOCOL_MISMATCH: 409,
  RUN_HOST_ERROR: 500,
  RUN_HOST_UNREACHABLE: 500,
  RUN_HOST_UNAUTHENTICATED: 500,
  RUN_HOST_WITHOUT_RUNS: 500,
  // 2.1.116: a code of `get-run` only — `cancel_run` never refuses with it; kept for the shared type.
  RUN_RECORD_UNREADABLE: 500,
};

/** A refusal of the request's shape, before the operation runs. */
class InvalidRemoteRunRequest extends Error {}

/**
 * 2.1.116 (dto `remote-run-request`, M55 `7afo6tc0`) — the one shape of the
 * body: an object with exactly the DTO's fields. A field outside them —
 * `prompt`, `planPath`, `briefPath`, `specProjectId`, `agent`, `fromRunId`,
 * `instruction`, `projectId` and (2.1.121) `inputProjectId` included — is
 * refused; `workflow`, `artifact` and `host` are non-empty strings,
 * `timeoutMinutes` a number and `new` a boolean when given. The `{{resultFile}}`
 * marker in the artifact is the operation's refusal, with the same code.
 * 2.1.129: `settings`, when given, is an object of setting key to string; `draft`
 * and `releaseSha` are fields outside the DTO — refused like any other.
 */
export function parseRemoteRunRequest(body: unknown): RemoteRunRequest {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new InvalidRemoteRunRequest('the body must be a RemoteRunRequest object');
  }
  const b = body as Record<string, unknown>;
  const allowed = new Set<string>(REMOTE_RUN_REQUEST_FIELDS);
  const extra = Object.keys(b).filter((k) => !allowed.has(k));
  if (extra.length > 0) {
    throw new InvalidRemoteRunRequest(
      `POST /api/runs orders a first Remote Run of a workflow with its artifact — field(s) ${extra.map((k) => `\`${k}\``).join(', ')} not accepted`,
    );
  }
  for (const field of ['workflow', 'artifact', 'host'] as const) {
    if (typeof b[field] !== 'string' || (b[field] as string).trim() === '') {
      throw new InvalidRemoteRunRequest(`\`${field}\` must be a non-empty string`);
    }
  }
  if (b.timeoutMinutes !== undefined && (typeof b.timeoutMinutes !== 'number' || !Number.isFinite(b.timeoutMinutes))) {
    throw new InvalidRemoteRunRequest('`timeoutMinutes` must be a number');
  }
  if (b.new !== undefined && typeof b.new !== 'boolean') {
    throw new InvalidRemoteRunRequest('`new` must be a boolean');
  }
  if (
    b.settings !== undefined &&
    (b.settings === null ||
      typeof b.settings !== 'object' ||
      Array.isArray(b.settings) ||
      Object.values(b.settings as Record<string, unknown>).some((v) => typeof v !== 'string'))
  ) {
    throw new InvalidRemoteRunRequest('`settings` must be an object of setting key to string value');
  }
  return {
    workflow: b.workflow as string,
    artifact: b.artifact as string,
    ...(b.settings !== undefined ? { settings: { ...(b.settings as Record<string, string>) } } : {}),
    host: b.host as string,
    ...(b.timeoutMinutes !== undefined ? { timeoutMinutes: b.timeoutMinutes as number } : {}),
    ...(b.new !== undefined ? { new: b.new as boolean } : {}),
  };
}

/** The envelope of a refusal: the operation's code, its message, hint and remedy (host list, refused field). */
function refuse(res: express.Response, code: RunRemoteErrorCode, message: string, hint?: string, extra?: Record<string, unknown>) {
  return res.status(RUN_REMOTE_REST_STATUS[code]).json({
    error: { code, message, ...(hint ? { hint } : {}), ...(extra ?? {}) },
  });
}

/** The envelope of a refusal of `cancel_run`: the operation's code, its message and hint. */
function refuseCancel(res: express.Response, code: RunReadErrorCode, message: string, hint?: string) {
  return res.status(RUN_CANCEL_REST_STATUS[code]).json({
    error: { code, message, ...(hint ? { hint } : {}) },
  });
}

/**
 * 2.1.116 (`cancel-run`, channel `rest`, M55 `92k7635u`): is `runId` a Remote
 * Run this route may cancel — a registry row whose Remote Run's project is the
 * project of the route, whatever its workflow and artifact? Without a
 * workspace home there is no registry, so no such Remote Run.
 */
function isProjectRemoteRun(projectId: string, read: RunReadDeps, runId: string): boolean {
  if (read.workspace().home === undefined || !RUN_ID_PATTERN.test(runId)) return false;
  return read.registry().get(runId)?.projectId === projectId;
}

/**
 * 2.1.109 (M55 `7afo6tc0`, endpoint `post-api-runs`) — the REST channel of
 * `run_remote`, mounted at `/api/runs` behind the project prefix of a project
 * where the workflow engine starts. The Run's project is the project of the
 * route (`deps.projectId`), and the window has no thread. `201 { data:
 * RunStartedResponse }` when the host accepted the order, or when a network
 * error left it unconfirmed (`unconfirmed: true`); the route does not wait for
 * the Run. A refusal carries the operation's code in the envelope, with the
 * status of {@link RUN_REMOTE_REST_STATUS}; a body outside `RemoteRunRequest`
 * (malformed JSON included) is `400 INVALID_ARGS`. 2.1.111: only a FIRST order
 * — a continuation (`fromRunId`) goes through the agent's channel alone and is
 * refused here with `INVALID_ARGS`, as any field outside `RemoteRunRequest`.
 * The state of a brief Run is read from the workflow-runs list with its Runs
 * (`get-api-workflow-runs`), not from the implementation list.
 *
 * 2.1.116 (M55 `7afo6tc0`, dto `remote-run-request`): ONE shape of a first
 * order for every workflow and every artifact kind — the workflow, the
 * artifact, optionally the artifact's project, the host, the time limit and
 * `new` ({@link parseRemoteRunRequest}); the master resolves the input with the
 * workflow engine. The Remote Run's project is the route's project; no agent
 * definition is named. The answer carries the trust `warnings`.
 *
 * 2.1.111 (endpoint `post-api-runs-run-id-cancel`, given `readDeps`) —
 * `POST /:runId/cancel`, the REST channel of `cancel_run`. 2.1.116: any
 * Remote Run whose registry row has the route's project as the Remote Run's
 * project; a Remote Run of another project, and one without a row, is
 * `404 RUN_UNKNOWN`. No body. `200 { data: RunCancelResponse }`: the first
 * call in `running` returns the Remote Run still `running` (the grace
 * period), a second one stops it hard; a finished Remote Run comes back
 * unchanged.
 */
export function runsRouter(
  deps: RunRemoteDeps | (() => RunRemoteDeps),
  readDeps?: RunReadDeps | (() => RunReadDeps),
): Router {
  const router = Router();
  const resolveDeps = typeof deps === 'function' ? deps : () => deps;
  const resolveReadDeps = readDeps === undefined ? null : typeof readDeps === 'function' ? readDeps : () => readDeps;

  if (resolveReadDeps) {
    router.post('/:runId/cancel', async (req, res, next) => {
      const runId = req.params.runId;
      try {
        const read = resolveReadDeps();
        if (!isProjectRemoteRun(resolveDeps().projectId, read, runId)) {
          return refuseCancel(res, 'RUN_UNKNOWN', RUN_UNKNOWN_MESSAGE);
        }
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
  }

  router.post('/', express.json(), async (req, res, next) => {
    let request: RemoteRunRequest;
    try {
      request = parseRemoteRunRequest(req.body);
    } catch (err) {
      if (err instanceof InvalidRemoteRunRequest) return refuse(res, 'INVALID_ARGS', err.message);
      return next(err);
    }
    try {
      // The route's project is the Remote Run's project; the window has no thread.
      const result = await runRemote(resolveDeps(), { ...request, threadId: null });
      const data: RunStartedResponse = {
        runId: result.runId,
        host: result.host,
        ...(result.unconfirmed ? { unconfirmed: true } : {}),
        ...(result.warnings !== undefined && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
      };
      return res.status(201).json({ data });
    } catch (err) {
      if (err instanceof RunRemoteError) return refuse(res, err.code, err.message, err.hint, err.extra);
      return next(err);
    }
  });

  // A body `express.json` cannot parse is a request outside the DTO: `400 INVALID_ARGS`.
  const bodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
    const type = (err as { type?: unknown } | null)?.type;
    if (typeof type === 'string' && type.startsWith('entity.') && !res.headersSent) {
      return refuse(res, 'INVALID_ARGS', (err as Error).message);
    }
    return next(err);
  };
  router.use(bodyErrors);
  router.use(errorHandler);
  return router;
}
