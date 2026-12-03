/**
 * 2.1.109 (M55 `7afo6tc0`, `ffb3rhrs`) — the DTOs of `POST /api/runs`, the REST
 * channel of `run_remote`: an order of a Run implementing a brief, from the
 * `Implement` window of a Codebase project. Shared by the route and the client.
 * 2.1.115 (dto `run-brief-request`): the order comes from the window where the
 * workflow engine starts (`workflow-run-place`), opened by the `Implement`
 * action at a brief.
 */

/**
 * dto `run-brief-request`. The Run's project is the Codebase project of the
 * route's prefix and the agent is fixed (`brief-implementation`), so neither is
 * a field. 2.1.113: a body with `planPath` is an order of a plan
 * (`RunPlanRequest`); `briefPath` and `planPath` together, and a field outside
 * this list (`prompt`, `fromRunId`, `agent` included), are refused with
 * `INVALID_ARGS`.
 */
export interface RunBriefRequest {
  /** `id` of the specification project of `workspace.json` holding the brief. */
  specProjectId: string;
  /** The brief's path in the specification project `specProjectId`. */
  briefPath: string;
  /** Local id of the runner host chosen in the window; the window always names it. */
  host: string;
  /** The Run's time limit in minutes; omitted, the agent definition's limit. */
  timeoutMinutes?: number;
}

/** The fields `RunBriefRequest` admits — anything else is `INVALID_ARGS`. */
export const RUN_BRIEF_REQUEST_FIELDS = ['specProjectId', 'briefPath', 'host', 'timeoutMinutes'] as const;

/**
 * 2.1.113 — dto `run-plan-request`: an order of a Run executing a plan, from the
 * window where the workflow engine is started (M66 `k4f5501k`). The Run's project
 * is the project of the route's prefix and the agent follows from the input kind
 * (`plan-execution`), so neither is a field. A field outside this list —
 * `briefPath`, `prompt`, `fromRunId`, `agent` included — is refused with
 * `INVALID_ARGS`; a body with `briefPath` and `planPath` together as well.
 */
export interface RunPlanRequest {
  /** The plan's path, relative to the plans directory of the route's project. */
  planPath: string;
  /** Local id of the runner host chosen in the window; the window always names it. */
  host: string;
  /** The Run's time limit in minutes; omitted, the agent definition's limit. */
  timeoutMinutes?: number;
}

/** The fields `RunPlanRequest` admits — anything else is `INVALID_ARGS`. */
export const RUN_PLAN_REQUEST_FIELDS = ['planPath', 'host', 'timeoutMinutes'] as const;

/**
 * dto `run-started-response` — back when the host accepted the order, or when a
 * network error left it unconfirmed; it does not wait for the Run.
 */
export interface RunStartedResponse {
  /** The runId the master minted. */
  runId: string;
  /** The order's host: its local id and name. */
  host: { id: string; name: string | null };
  /** `true` when the order did not reach the host for a network error; the Run's state is settled later. */
  unconfirmed?: boolean;
}

/**
 * 2.1.111 (dto `run-cancel-response`, endpoint `post-api-runs-run-id-cancel`) —
 * the Run after `POST /api/runs/:runId/cancel`: cancelled or, when it had
 * already finished, unchanged. `state`, `outcome` and `reason` go as the runner
 * (`c4s-runner` dto `run`) or the Run record (dto `run-record`) gives them,
 * never rewritten.
 */
export interface RunCancelResponse {
  /** The runId of the cancelled Run. */
  runId: string;
  /** The Run's state after the call, verbatim from the runner or the record. */
  state: string;
  /** The Run's outcome, when it has finished. */
  outcome?: string;
  /** The outcome's reason, when the runner or the record gives one. */
  reason?: string;
}
