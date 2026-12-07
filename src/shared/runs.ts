/**
 * 2.1.109 (M55 `7afo6tc0`, `ffb3rhrs`) — the DTOs of `POST /api/runs`, the REST
 * channel of `run_remote`, from the window where the workflow engine starts
 * (`workflow-run-place`). Shared by the route and the client. 2.1.116: the
 * request DTOs of a brief and of a plan (`run-brief-request`,
 * `run-plan-request`) gave way to one shape, {@link RemoteRunRequest}.
 */

/**
 * 2.1.116 (M55 `7afo6tc0`, dto `remote-run-request`) — the body of an order of a
 * Remote Run from the window where the workflow engine starts (M66 `k4f5501k`).
 * One shape for every workflow and every artifact kind. The Remote Run's
 * project is the project of the route's prefix, so it is not a field. A field
 * outside {@link REMOTE_RUN_REQUEST_FIELDS} — `prompt`, `planPath`, `agent`,
 * `fromRunId` and `instruction` included — is refused with `INVALID_ARGS`, as is
 * an artifact path containing `{{resultFile}}`. 2.1.121: `inputProjectId` is no
 * field any more (the artifact lies in the Remote Run's project) and is refused
 * the same way.
 */
export interface RemoteRunRequest {
  /** The workflow's name from the workflow registry. */
  workflow: string;
  /**
   * The workflow's input artifact as the `inputs` field of its `c4s-workflow/1`
   * description takes it (code-snippet `schemat-opisu-workflow`), e.g. a plan's
   * file name. 2.1.122: only the wording of the reference changed — the
   * contract of the order is the same.
   */
  artifact: string;
  /** Local id of the runner host chosen in the window; the window always names it. */
  host: string;
  /** The Remote Run's time limit in minutes; omitted, the host's default. */
  timeoutMinutes?: number;
  /** `true` starts a new run of this input instead of resuming one; goes to `command` as `--new`. */
  new?: boolean;
}

/** The fields `RemoteRunRequest` admits — anything else is `INVALID_ARGS`. */
export const REMOTE_RUN_REQUEST_FIELDS = ['workflow', 'artifact', 'host', 'timeoutMinutes', 'new'] as const;

/** The version of the {@link RemoteRunTask} shape this master writes. */
export const REMOTE_RUN_TASK_VERSION = 1;

/**
 * 2.1.116 (M55, dto `remote-run-task`) — the `task` of an order to the runner
 * (`c4s-runner` dto `run-request`): explicit and versioned. The shape belongs
 * to the master; the runner carries it without reading it — verbatim into the
 * container's `run-context`, into the record's `run.json` and echoed in `run`.
 * It carries nothing that may not be committed to the Remote Run records
 * directory: no trust, no secrets. A continuation child's task copies
 * `projectId`, `workflow` and `artifact` from its parent's and adds `resumeId`.
 */
export interface RemoteRunTask {
  /** The version of the task shape, today `1`. */
  version: number;
  /** The Remote Run's project: the `id` of its `workspace.json` record. */
  projectId: string;
  /** The name of the workflow whose run the Remote Run executes. */
  workflow: string;
  /**
   * The workflow's input artifact, resolved by the workflow engine by the
   * `inputs` field of the workflow's `c4s-workflow/1` description (code-snippet
   * `schemat-opisu-workflow`). 2.1.122: the shape is unchanged.
   */
  artifact: RemoteRunTaskArtifact;
  /** Only in a continuation: the `id` of the run from the parent's report, resumed by `--resume`. */
  resumeId?: string;
}

/** The input artifact of a {@link RemoteRunTask}. */
export interface RemoteRunTaskArtifact {
  /** The artifact kind, e.g. `plan` or `brief`. */
  kind: string;
  /** The artifact's project: the `id` of its `workspace.json` record. */
  projectId: string;
  /** The artifact file's path relative to the root of its kind in the artifact's project; a plan: file name with `.md`, no `/`. */
  path: string;
}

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
  /**
   * 2.1.116 (M55 `jlgucjnq`): at most two trust warnings — projects of the
   * workspace with project-local plugins without a granted trust; a trust for
   * another path than the project's path in `workspace.json` at the base sha.
   * Worded as on the agent's channel; absent when there are none.
   */
  warnings?: string[];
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
