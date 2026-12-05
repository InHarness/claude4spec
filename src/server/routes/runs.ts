import express, { Router, type ErrorRequestHandler } from 'express';
import {
  RUN_BRIEF_REQUEST_FIELDS,
  RUN_PLAN_REQUEST_FIELDS,
  type RunBriefRequest,
  type RunCancelResponse,
  type RunPlanRequest,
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
import { BRIEF_IMPLEMENTATION_AGENT } from '../runs/brief-implementation-agent.js';
import { PLAN_EXECUTION_AGENT } from '../runs/plan-execution-agent.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.109 (endpoint `post-api-runs`) — the status of a refusal of `run_remote`
 * on the REST channel: `400` for `INVALID_ARGS`, `RUN_REJECTED` and the
 * refusals of the order's conditions (`GIT_UNAVAILABLE`, `RUN_NO_BRANCH`, `RUN_NO_UPSTREAM`,
 * `RUN_PLAN_NOT_ON_UPSTREAM` among them), `404` for the `*_NOT_FOUND` codes,
 * `409` for `RUN_GIT_BUSY` and `RUN_PUBLISH_FAILED` (a rejected push of the
 * current branch), `500` for `RUN_INTERNAL` and the host's errors.
 */
export const RUN_REMOTE_REST_STATUS: Record<RunRemoteErrorCode, 400 | 404 | 409 | 500> = {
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
  RUN_PARENT_PROMPT_INPUT: 400,
  RUN_PARENT_RECIPE_MODIFIED: 400,
  RUN_PARENT_SUPERSEDED: 400,
  RUN_AGENT_NOT_FOUND: 404,
  RUN_C4S_VERSION_INCOMPATIBLE: 400,
  INVALID_ARGS: 400,
  PLAN_NOT_FOUND: 404,
  RUN_NO_UPSTREAM: 400,
  RUN_PLAN_NOT_ON_UPSTREAM: 400,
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
 * `RUN_HOST_UNAUTHENTICATED`, `RUN_HOST_WITHOUT_RUNS`).
 */
export const RUN_CANCEL_REST_STATUS: Record<RunReadErrorCode, 400 | 404 | 500> = {
  GIT_UNAVAILABLE: 400,
  RUN_UNKNOWN: 404,
  RUN_UNTRACEABLE: 404,
  RUN_HOST_NOT_FOUND: 404,
  RUN_HOST_ERROR: 500,
  RUN_HOST_UNREACHABLE: 500,
  RUN_HOST_UNAUTHENTICATED: 500,
  RUN_HOST_WITHOUT_RUNS: 500,
};

/** A refusal of the request's shape, before the operation runs. */
class InvalidRunBriefRequest extends Error {}

/**
 * The `RunBriefRequest` rule: an object with exactly the DTO's fields — a field
 * outside them (another input's `planPath`, `prompt`, `fromRunId`, `agent`,
 * `projectId`, …) is refused; `specProjectId`, `briefPath` and `host` are
 * non-empty strings, `timeoutMinutes` a number when given.
 */
export function parseRunBriefRequest(body: unknown): RunBriefRequest {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new InvalidRunBriefRequest('the body must be a RunBriefRequest object');
  }
  const b = body as Record<string, unknown>;
  const allowed = new Set<string>(RUN_BRIEF_REQUEST_FIELDS);
  const extra = Object.keys(b).filter((k) => !allowed.has(k));
  if (extra.length > 0) {
    throw new InvalidRunBriefRequest(
      `POST /api/runs orders only a brief input with agent '${BRIEF_IMPLEMENTATION_AGENT.name}' — field(s) ${extra.map((k) => `\`${k}\``).join(', ')} not accepted`,
    );
  }
  for (const field of ['specProjectId', 'briefPath', 'host'] as const) {
    if (typeof b[field] !== 'string' || (b[field] as string).trim() === '') {
      throw new InvalidRunBriefRequest(`\`${field}\` must be a non-empty string`);
    }
  }
  if (b.timeoutMinutes !== undefined && (typeof b.timeoutMinutes !== 'number' || !Number.isFinite(b.timeoutMinutes))) {
    throw new InvalidRunBriefRequest('`timeoutMinutes` must be a number');
  }
  return {
    specProjectId: b.specProjectId as string,
    briefPath: b.briefPath as string,
    host: b.host as string,
    ...(b.timeoutMinutes !== undefined ? { timeoutMinutes: b.timeoutMinutes as number } : {}),
  };
}

/**
 * 2.1.113 — the `RunPlanRequest` rule: an object with exactly the DTO's fields —
 * a field outside them (`briefPath`, `prompt`, `fromRunId`, `agent`,
 * `projectId`, …) is refused; `planPath` and `host` are non-empty strings,
 * `timeoutMinutes` a number when given.
 */
export function parseRunPlanRequest(body: unknown): RunPlanRequest {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new InvalidRunBriefRequest('the body must be a RunPlanRequest object');
  }
  const b = body as Record<string, unknown>;
  const allowed = new Set<string>(RUN_PLAN_REQUEST_FIELDS);
  const extra = Object.keys(b).filter((k) => !allowed.has(k));
  if (extra.length > 0) {
    throw new InvalidRunBriefRequest(
      `POST /api/runs orders a plan input only with agent '${PLAN_EXECUTION_AGENT.name}' — field(s) ${extra.map((k) => `\`${k}\``).join(', ')} not accepted`,
    );
  }
  for (const field of ['planPath', 'host'] as const) {
    if (typeof b[field] !== 'string' || (b[field] as string).trim() === '') {
      throw new InvalidRunBriefRequest(`\`${field}\` must be a non-empty string`);
    }
  }
  if (b.timeoutMinutes !== undefined && (typeof b.timeoutMinutes !== 'number' || !Number.isFinite(b.timeoutMinutes))) {
    throw new InvalidRunBriefRequest('`timeoutMinutes` must be a number');
  }
  return {
    planPath: b.planPath as string,
    host: b.host as string,
    ...(b.timeoutMinutes !== undefined ? { timeoutMinutes: b.timeoutMinutes as number } : {}),
  };
}

/**
 * The inputs a mount of the route takes (2.1.113). 2.1.115 (M55 `7afo6tc0`): both come from the window
 * where the workflow engine starts — `brief` in a Codebase project (the window opened by `Implement` at a
 * brief), `plan` from the plan's screen.
 */
export interface RunOrderInputs {
  brief: boolean;
  plan: boolean;
}

/** One order of the REST channel: a brief or a plan. */
export type RunOrderRequest = { kind: 'brief'; request: RunBriefRequest } | { kind: 'plan'; request: RunPlanRequest };

/**
 * 2.1.113 (M55 `7afo6tc0`, endpoint `post-api-runs`): the body is one of two
 * shapes — `RunBriefRequest` (with `briefPath`) or `RunPlanRequest` (with
 * `planPath`); both paths together, a body with neither, and a shape the mount
 * does not take are `INVALID_ARGS`.
 */
export function parseRunOrderRequest(body: unknown, inputs: RunOrderInputs = { brief: true, plan: true }): RunOrderRequest {
  const b = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const hasBrief = b !== null && b.briefPath !== undefined;
  const hasPlan = b !== null && b.planPath !== undefined;
  if (hasBrief && hasPlan) {
    throw new InvalidRunBriefRequest('`briefPath` and `planPath` name two inputs — POST /api/runs takes one');
  }
  if (hasPlan) {
    if (!inputs.plan) throw new InvalidRunBriefRequest('this project orders no Run with a plan input — `planPath` not accepted');
    return { kind: 'plan', request: parseRunPlanRequest(body) };
  }
  if (!inputs.brief) {
    // A plan-only mount: the body must be a RunPlanRequest, so its rule names what is missing.
    return { kind: 'plan', request: parseRunPlanRequest(body) };
  }
  return { kind: 'brief', request: parseRunBriefRequest(body) };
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
 * 2.1.111 (`cancel-run`, channel `rest`): is `runId` a Run this route may
 * cancel — a registry row with a `brief` input whose Run's project is the
 * Codebase project of the route? Without a workspace home there is no
 * registry, so no such Run.
 */
function isProjectBriefRun(projectId: string, read: RunReadDeps, runId: string): boolean {
  if (read.workspace().home === undefined || !RUN_ID_PATTERN.test(runId)) return false;
  return read
    .registry()
    .listArtifactRuns(projectId)
    .some((row) => row.runId === runId && row.artifactKind === 'brief');
}

/**
 * 2.1.109 (M55 `7afo6tc0`, endpoint `post-api-runs`) — the REST channel of
 * `run_remote`, mounted at `/api/runs` behind the project prefix of a Codebase
 * project. It takes only the `brief` input with the fixed agent
 * `brief-implementation`; the Run's project is the project of the route
 * (`deps.projectId`), and the window has no thread. `201 { data:
 * RunStartedResponse }` when the host accepted the order, or when a network
 * error left it unconfirmed (`unconfirmed: true`); the route does not wait for
 * the Run. A refusal carries the operation's code in the envelope, with the
 * status of {@link RUN_REMOTE_REST_STATUS}; a body outside `RunBriefRequest`
 * (malformed JSON included) is `400 INVALID_ARGS`. 2.1.111: only a FIRST order
 * — a continuation (`fromRunId`) goes through the agent's channel alone and is
 * refused here with `INVALID_ARGS`, as any field outside `RunBriefRequest`.
 *
 * 2.1.113 (M55 `7afo6tc0`, dto `run-plan-request`): the route also takes a
 * first order with the `plan` input and the agent `plan-execution`, from the
 * window where the workflow engine starts; the Run's project is the route's
 * project and the plan's path is relative to its plans directory. `inputs`
 * says which of the two shapes the mount takes; a prompt, a continuation and a
 * body with `briefPath` and `planPath` together stay `INVALID_ARGS`.
 *
 * 2.1.115 (M55 `7afo6tc0`, dto `run-brief-request`): both shapes come from the
 * window where the workflow engine starts (`workflow-run-place`) — the brief
 * when the `Implement` action at a brief opens it. The order does not change;
 * the state of a brief Run is read from the workflow-runs list with its Runs
 * (`get-api-workflow-runs`), not from the implementation list.
 *
 * 2.1.111 (endpoint `post-api-runs-run-id-cancel`, given `readDeps`) —
 * `POST /:runId/cancel`, the REST channel of `cancel_run`: only a Run whose
 * registry row has a `brief` input and the route's project as the Run's
 * project; any other Run, and a Run without a row, is `404 RUN_UNKNOWN`. No
 * body. `200 { data: RunCancelResponse }` — also when repeated and for a Run
 * already finished (the Run unchanged).
 */
export function runsRouter(
  deps: RunRemoteDeps | (() => RunRemoteDeps),
  readDeps?: RunReadDeps | (() => RunReadDeps),
  inputs: RunOrderInputs = { brief: true, plan: true },
): Router {
  const router = Router();
  const resolveDeps = typeof deps === 'function' ? deps : () => deps;
  const resolveReadDeps = readDeps === undefined ? null : typeof readDeps === 'function' ? readDeps : () => readDeps;

  if (resolveReadDeps) {
    router.post('/:runId/cancel', async (req, res, next) => {
      const runId = req.params.runId;
      try {
        const read = resolveReadDeps();
        if (!isProjectBriefRun(resolveDeps().projectId, read, runId)) {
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
    let order: RunOrderRequest;
    try {
      order = parseRunOrderRequest(req.body, inputs);
    } catch (err) {
      if (err instanceof InvalidRunBriefRequest) return refuse(res, 'INVALID_ARGS', err.message);
      return next(err);
    }
    const { request } = order;
    try {
      const result = await runRemote(
        resolveDeps(),
        order.kind === 'brief'
          ? {
              specProjectId: order.request.specProjectId,
              briefPath: order.request.briefPath,
              host: request.host,
              agent: BRIEF_IMPLEMENTATION_AGENT.name,
              ...(request.timeoutMinutes !== undefined ? { timeoutMinutes: request.timeoutMinutes } : {}),
              threadId: null,
            }
          : {
              // 2.1.113 (dto `run-plan-request`): the plan of the route's project, run by `plan-execution`.
              planPath: order.request.planPath,
              host: request.host,
              agent: PLAN_EXECUTION_AGENT.name,
              ...(request.timeoutMinutes !== undefined ? { timeoutMinutes: request.timeoutMinutes } : {}),
              threadId: null,
            },
      );
      const data: RunStartedResponse = {
        runId: result.runId,
        host: result.host,
        ...(result.unconfirmed ? { unconfirmed: true } : {}),
      };
      return res.status(201).json({ data });
    } catch (err) {
      if (err instanceof RunRemoteError) return refuse(res, err.code, err.message, err.hint, err.extra);
      return next(err);
    }
  });

  // A body `express.json` cannot parse is a request outside both DTOs: `400 INVALID_ARGS`.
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
