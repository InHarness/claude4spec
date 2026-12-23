import type { WorkflowStageRow } from './workflow-runs.js';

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
 * the same way. 2.1.129 (M55 `7afo6tc0`, `e9ce6072`): `workflow` is the id of a
 * Workflow project, whose latest release's marker the order resolves; `draft`
 * and `releaseSha` are no fields (refused like any other), and a setting value
 * containing `{{resultFile}}` is refused as the artifact is.
 *
 * 2.1.193 (M55 `7afo6tc0`): the one shape of a first order (from the window or
 * `c4s run-remote`) AND of a continuation (`fromRunId`, from the windows of the
 * Remote Runs screens or the command). Without `fromRunId`, `workflow` and
 * `artifact` are required; with it, `workflow`, `artifact`, `settings` and
 * `new` are `INVALID_ARGS`, and `instruction` without it is `INVALID_ARGS`.
 * `host` is optional on every order.
 */
export interface RemoteRunRequest {
  /** 2.1.129: the id of the Workflow project from the workflow registry. Required without `fromRunId`, refused with it. */
  workflow?: string;
  /**
   * The workflow's input artifact as the `inputs` field of its `c4s-workflow/1`
   * description takes it (code-snippet `schemat-opisu-workflow`), e.g. a plan's
   * file name. 2.1.122: only the wording of the reference changed — the
   * contract of the order is the same. Required without `fromRunId`, refused with it.
   */
  artifact?: string;
  /**
   * 2.1.129: the values of the settings the description declares, key → value as a string; each
   * goes to `command` as `--set <key>=<value>`. A key not given takes the description's default.
   * The host's engine start checks them.
   */
  settings?: Record<string, string>;
  /**
   * Local id of the runner host. 2.1.193 (`hcdxxeja`): optional — omitted, a first order takes the
   * one connected host with `runs` (several: `RUN_HOST_REQUIRED`, none: `RUN_NO_HOST`), and a
   * continuation the parent's host. The start window always names it.
   */
  host?: string;
  /** The Remote Run's time limit in minutes; omitted, the host's default. */
  timeoutMinutes?: number;
  /** `true` starts a new run of this input instead of resuming one; goes to `command` as `--new`. Refused with `fromRunId`. */
  new?: boolean;
  /**
   * 2.1.193: the full runId of the parent Remote Run to continue. The parent must belong to the
   * project of the route's prefix, else `RUN_PARENT_NOT_FOUND`.
   */
  fromRunId?: string;
  /**
   * 2.1.193: the human's answer to the question the parent's workflow run waits on. Only with
   * `fromRunId`; required for a parent `waiting` (`ANSWER_REQUIRED`), refused otherwise
   * (`ANSWER_NOT_EXPECTED`). Carried as `--answer` with `--answered-by user`.
   */
  instruction?: string;
}

/** The fields `RemoteRunRequest` admits — anything else is `INVALID_ARGS`. */
export const REMOTE_RUN_REQUEST_FIELDS = [
  'workflow',
  'artifact',
  'settings',
  'host',
  'timeoutMinutes',
  'new',
  'fromRunId',
  'instruction',
] as const;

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
  /**
   * 2.1.129: the id of the Workflow project whose workflow the Remote Run executes. The task
   * carries neither the release's sha nor the settings: they go in `command`, and a
   * continuation reads them from the run file.
   */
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
  /**
   * The artifact kind: 2.1.129 (M66 `zayvd1h0`) the artifact-kind key of the
   * description's input, e.g. `plans`, `briefs` or `patches` (2.1.199); an
   * older task or registry row may still carry the singular kind (`plan`, `brief`).
   */
  kind: string;
  /** The artifact's project: the `id` of its `workspace.json` record. */
  projectId: string;
  /**
   * The artifact file's path relative to the root of its kind in the artifact's
   * project; a plan: file name with `.md`, no `/`; a patch: the patch file's
   * path relative to the `patches` root.
   */
  path: string;
}

/**
 * 2.1.129 (M66 `zayvd1h0`) — is the artifact kind of a Remote Run's task (or
 * of its registry row) a plan? Read by its root kind, as the order resolves
 * the artifact's root: the artifact-kind key `plans`, and the singular `plan`
 * of older tasks and rows.
 */
export function isPlanArtifactKind(kind: string | null | undefined): boolean {
  return kind === PLAN_ARTIFACT_KIND || kind === 'plan';
}

/** The artifact kind every writer puts in a task (and so in its registry row) for a plan: the artifact-kind key `plans`. */
export const PLAN_ARTIFACT_KIND = 'plans';

/**
 * The artifact kind a writer puts in a Remote Run's task: a plan — also the
 * legacy singular `plan` of an older parent's task — is written as `plans`
 * (M56 `1kvkuthm`); any other kind is written as given.
 */
export function taskArtifactKindOf(kind: string): string {
  return isPlanArtifactKind(kind) ? PLAN_ARTIFACT_KIND : kind;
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

/**
 * 2.1.124 (dto `remote-run-row`): the status of the shadow `<runId>/work`, collapsed from the flags of `get_run`'s shadow.
 * 2.1.158: `pending` — the result is known and no fetch of the remote refs has finished since the Remote Run ended;
 * a missing repository never gives `pending`.
 */
export type RemoteRunShadowStatus = 'visible' | 'filtered' | 'accepted' | 'superseded' | 'missing' | 'pending';

/**
 * 2.2.30 (dto `remote-run-row`, field `stages`, M55 `1btn7zo7`): one stage of a Remote Run — a row
 * of the stage tree the M66 build (`r3tnjzdv`) made from the run's mirror, in execution order.
 */
export type RemoteRunStage = WorkflowStageRow;

/**
 * 2.2.30 (dto `remote-run-row`, field `stagesStatus`, M55 `1btn7zo7`): `present` — the build gave
 * stages; `pending` — non-terminal, `progress_requested` = 1, no mirror yet; `not-requested` —
 * `progress_requested` = 0; `unreadable` — the mirror is unreadable or the build refused it;
 * `missing` — finished or restored from the record, `progress_requested` not 0, no mirror.
 */
export type RemoteRunStagesStatus = 'present' | 'pending' | 'not-requested' | 'unreadable' | 'missing';

/** 2.1.124 (dto `remote-run-row`, field `handoff`): the report of the workflow run, as `get_run` gives it. */
export interface RemoteRunHandoff {
  summary: string;
  decisions: string[];
  conflicts: string[];
  commits: string[];
  /** The state of the workflow run at the loop's exit (M66 `6eai970x`). */
  runState?: string;
  /** For a `failed` report: its code. */
  code?: string;
  /** For a `failed` report: its message. */
  message?: string;
}

/**
 * 2.1.124 (M55, dto `remote-run-row`, spec-operation `list-runs`) — one row of
 * the workspace's Remote Run list: a row of the Remote Run registry joined
 * with the state read from the host or from the Run record in git and with the
 * shadow's status. The state, outcome, reason, `stopSignal`, handoff and time
 * fields carry the names and values of the `get_run` answer, verbatim. With
 * `readError` the row has no state fields. 2.2.30: the stage fields (`stages`,
 * `progressAt`, `stagesStatus`) only on the list filtered by `runId`.
 */
export interface RemoteRunRow {
  /** The Remote Run's runId, a ULID minted by the master. */
  runId: string;
  /**
   * When the Remote Run was ordered: the time encoded in `runId` (a ULID). Not
   * the registry's `created_at` column — for a row restored from the record that
   * column is the moment of the restoration.
   */
  createdAt: string;
  /** The Remote Run's project, from the registry row. */
  projectId?: string;
  /** The workflow's name, from the registry row; absent for a row restored from a record without `task`. */
  workflow?: string;
  /** The input artifact, from the registry row. */
  artifact?: { kind: string; projectId: string; path: string };
  /** The parent's runId of a continuation. */
  parentRunId?: string;
  /** The Remote Run's host; `label` and `hostName` come from the host record matched by `binding.hostId`. */
  host: { hostId: string; label?: string; hostName?: string };
  /** The Remote Run's state, verbatim. */
  state?: string;
  /** The outcome of a finished Remote Run. */
  outcome?: string;
  /** The outcome's reason, verbatim. */
  reason?: string;
  /** The master's hint to the reason (M55 `361n2mqb`). */
  reasonHint?: string;
  /** What stopped the run; absent when no signal went. */
  stopSignal?: 'deadline' | 'cancel';
  /** The workflow run's report, with `runState`, as in `get_run`. */
  handoff?: RemoteRunHandoff;
  /** The sha of the shadow's tip. */
  resultSha?: string;
  /** When the run started, from the state `preparing`. */
  startedAt?: string;
  /** When the run finished. */
  finishedAt?: string;
  /** The Remote Run's deadline, from the state `preparing`. */
  deadline?: string;
  /** The status of the shadow `<runId>/work`; absent without `resultSha` and without a detected repository. */
  shadow?: { status: RemoteRunShadowStatus; supersededBy?: string[] };
  /** The refusal of reading this row, with the code and wording of `get_run`. */
  readError?: { code: string; message: string };
  /**
   * 2.2.30 (M55 `1btn7zo7`): the Remote Run's stages, in execution order. Only on the list filtered
   * by `runId` and only with `stagesStatus = present`; never in `get_run`, never with `readError`.
   */
  stages?: RemoteRunStage[];
  /** 2.2.30: the moment of the mirror the `stages` were built from (`run.progressAt` or the stored one). Only with the `runId` filter. */
  progressAt?: string;
  /** 2.2.30 (M55 `1btn7zo7`): the status of the stages. Only with the `runId` filter; absent with `readError` and in the other cases. */
  stagesStatus?: RemoteRunStagesStatus;
}
