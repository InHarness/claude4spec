import fs from 'node:fs';
import path from 'node:path';
import type { GitCommitResult, GitPublishResult, GitUpstreamPathResult } from '../../shared/git.js';
import {
  STEP_START,
  TRAILER_STEP,
  TRAILER_WORKFLOW_RUN,
  WORKFLOW_RUN_SCHEMA_VERSION,
  WORKFLOW_RUN_SCHEMA_VERSION_PARAMS,
} from '../../shared/workflow-runs.js';
import { newWorkflowRunIdOf, workflowRunBaseId } from '../workflows/start.js';
import type { GitRepoRoot } from '../services/git.js';
import type { RunnerHostStatus } from '../../shared/runner-hosts.js';
import { REMOTE_RUN_TASK_VERSION, taskArtifactKindOf, type RemoteRunTask, type RemoteRunTaskArtifact } from '../../shared/runs.js';
import { ARTIFACT_ROOT_KIND, type ArtifactKind } from '../services/chat-artifacts.js';
import { resolveWorkflowInput, WorkflowInputRefusalError } from '../workflows/input-resolution.js';
import type { WorkflowDescriptionSource } from '../workflows/workflow-candidates.js';
import { readRemoteRunTask, remoteRunTaskColumns, type RemoteRunRegistry } from './remote-run-registry.js';
import { newRunId } from './run-id.js';
import type { RunContinuation, RunPrivate, RunRequest } from './run-request.js';
import { RUN_ID_PATTERN } from './run-id.js';
import { readRunRecordAt, runRecordPath } from './run-read.js';
import { sameProjectPath } from '../workspace/home-workspace.js';
import { mapRunnerApiCode, putRunOverHttp, type PutRun } from './runner-runs-client.js';

/**
 * M55 — `run_remote` (spec-operation `run-remote`): dispatch a Remote Run — a
 * run of a workflow — to a runner host and return before it finishes. 2.1.116:
 * one shape of the order for every workflow and every artifact kind. The steps
 * are `co15xdon`'s and `xispdfof`'s:
 *
 *  1. the input resolution by the workflow engine (M66 `zayvd1h0`): the
 *     workflow's name and the artifact give the artifact's kind and file;
 *     2.1.121: the artifact's project is always the Remote Run's project
 *     (`projectId`), which the module hands the engine. An input it does not
 *     resolve is `WORKFLOW_INPUT_INVALID`. The module tells no artifact kind
 *     and no workflow apart (`ffb3rhrs`);
 *  2. host selection (`hcdxxeja`);
 *  3. 2.1.121: the start commit of the run and the push of the current branch:
 *     M28 `commitProject` (`av612dpe`) — the whole project, no file of another
 *     project of the repository, with the start trailers (M66 `g7e2ozoz`) —
 *     then M28 `publishBranch` (`qq85qs6g`); `skipped` → `GIT_UNAVAILABLE`
 *     without a detected repository, else `RUN_NO_BRANCH` (HEAD detached or
 *     without commits), `no-upstream` → `RUN_NO_UPSTREAM`, `busy` →
 *     `RUN_GIT_BUSY`, `error` of the commit or the push (a rejected push
 *     included) → `RUN_PUBLISH_FAILED`, before any registry row; the start
 *     commit already made stays;
 *  4. the path on the upstream with M28 `checkPathOnUpstream` — the base sha
 *     and the cleared remote. No refusal gate: the artifact's file is on the
 *     upstream by construction of step 3, so `path-dirty` and `path-differs`
 *     refuse nothing (the base is then the upstream tip read by `upstreamTip`);
 *  5. the `projectId` of the order (`ffb3rhrs`): the parameter, else the
 *     thread's project; an id outside the workspace is `RUN_PROJECT_NOT_FOUND`;
 *  6. the check of the ONE minimal c4s version of every workflow
 *     ({@link REMOTE_RUN_MIN_C4S_VERSION}) against the environment recipe
 *     (`kcxoa7qg`); 2.2.47: with a known recipe also the bar of the project's
 *     config file version and, on a continuation, of the run file version, at
 *     the base sha ({@link FILE_VERSION_PARAMS_MIN_C4S_VERSION});
 *  7. the trust export into `private` (`jlgucjnq`): the plugin-trust export of
 *     the workspace home (M31 `yqlkq2xm`) — every project of the workspace
 *     with a trust granted on this machine — verbatim and always, also with
 *     an empty list; at most two `warnings` (projects with project-local
 *     plugins without a granted trust; a trust for another path than the
 *     project's path in `workspace.json` at the base sha);
 *  8. the registry INSERT (runId → hostId, and `parent_run_id` — null for a
 *     fresh Run, the parent's runId for a continuation; 2.1.73: the calling
 *     thread with its project, the project of step 5; 2.1.116: the workflow
 *     and the resolved artifact; the trust is not stored);
 *  9. `PUT /runs/{runId}` with `command` (`c4s run-workflow …`), `task` and
 *     `private` (`lejky9ov`) — the closed shape of the order (`e9ce6072`);
 * 10. `{ runId, host, warnings? }`.
 *
 * The conditions (`e9ce6072`) are checked after step 1, before the others. A refusal before
 * the `PUT` leaves no registry row. A host's `4xx` refusal deletes the row; a
 * network error at the `PUT` keeps it and answers `unconfirmed: true` — never
 * retried here. Every call mints a new runId. All of this holds for a fresh
 * order and for a continuation alike.
 *
 * 2.1.116 — a first order of any workflow, `brief-implementation` included,
 * takes the same path on every channel.
 *
 * 2.1.129 (M55 `co15xdon`, `e9ce6072`, `gwi3zty5`) — `workflow` is the id of a
 * Workflow project. Step 1 also resolves the description of its LATEST release
 * by the engine's reader (M66 `j50xaclv`): no release is
 * `WORKFLOW_NOT_RELEASED`, and `RELEASE_CONTENT_UNAVAILABLE` and
 * `WORKFLOW_DESCRIPTION_INVALID` carry the same reason as a local start
 * (2.1.193: no run condition of a node type is checked at the order); a Workflow project in another repository than the
 * workspace home is `RUN_PROJECT_OUTSIDE_HOME`. All of them come before the
 * host selection and the start commit. Step 4 gates on the release marker:
 * a marker that is no ancestor of the base sha is
 * `RUN_WORKFLOW_RELEASE_NOT_PUSHED`. The first order's argv carries
 * `--release-sha <marker>` and one `--set <key>=<value>` per given setting; a
 * continuation carries neither (`--resume` reads them from the run file). An
 * order with `draft` or `releaseSha` is `INVALID_ARGS`: a draft run is local
 * only.
 *
 * A continuation (`fromRunId`, `fdu51xri`) — 2.1.193: ordered on both channels
 * (`7afo6tc0`; REST through `POST /api/runs`) — resumes the workflow run of its
 * parent, in its own order of steps:
 *
 *  1. `fetch()` (`skipped` without a detected repository → `GIT_UNAVAILABLE`;
 *     any other failure is no refusal);
 *  2. the parent (`RUN_PARENT_*`, `RUN_RECORD_UNREADABLE`, before any registry
 *     row): its record read at the tip of its result ref, its `task` by THE
 *     one reading rule (`j8svkkoq`, {@link readRemoteRunTask}) and the `id` of
 *     its workflow run from its handoff (M66 `6eai970x`); 2.1.149 (`yckf19t3`):
 *     last, the handoff's `runState` against `instruction` (`WORKFLOW_DONE`,
 *     `ANSWER_REQUIRED`, `ANSWER_NOT_EXPECTED`);
 *  3. the base sha = the tip of the local `refs/runs/<parent>/work`;
 *  4. the host — the parent's by default, any explicit one allowed, each
 *     needing `run-continuation` (`hcdxxeja`);
 *  5. the push of the current branch with `publishBranch` (`0105vx9s`), mapped
 *     as step 3 of a first order and not moving the base sha; no publication
 *     and no path check on the upstream — the artifact's file of the parent's
 *     `task` is read at the base sha (`RUN_PARENT_ARTIFACT_MISSING` without
 *     it; a plan there may carry `applied: true`, which blocks nothing);
 *  6. the project of the parent's `task` (`RUN_PROJECT_NOT_FOUND` outside the
 *     workspace);
 *  7–8. the version check and the trust export at the base sha;
 *  9. the registry row with the parent's runId, the chain's orderer
 *     (2.1.193 `a7zq1uuk`) and the child's task;
 * 10. the `PUT` with the continuation's argv (`1ebjftvg`, `c4s run-workflow
 *     --resume <id> [--answer <instruction>] …`), the child's task — the
 *     parent's `projectId`, `workflow` and `artifact` with `resumeId` — and
 *     `continuation: { parentRunId }`.
 */

/** The codes of the `run-remote` record (`kodyBledow`). */
export type RunRemoteErrorCode =
  | 'GIT_UNAVAILABLE'
  | 'RUN_NO_BRANCH'
  | 'RUN_WORKSPACE_WITHOUT_HOME'
  | 'RUN_PROJECT_OUTSIDE_HOME'
  | 'RUN_PROJECT_NOT_FOUND'
  | 'RUN_NO_HOST'
  | 'RUN_HOST_REQUIRED'
  | 'RUN_HOST_NOT_FOUND'
  | 'RUN_HOST_NOT_CONNECTED'
  | 'RUN_HOST_WITHOUT_RUNS'
  | 'RUN_HOST_WITHOUT_CONTINUATION'
  | 'RUN_PARENT_NOT_FOUND'
  | 'RUN_NOT_DISPATCHED'
  | 'RUN_PARENT_WITHOUT_RESULT'
  | 'RUN_PARENT_RECIPE_MODIFIED'
  | 'RUN_PARENT_SUPERSEDED'
  | 'RUN_PARENT_ARTIFACT_MISSING'
  | 'RUN_RECORD_UNREADABLE'
  | 'ANSWER_REQUIRED'
  | 'ANSWER_NOT_EXPECTED'
  | 'WORKFLOW_DONE'
  | 'WORKFLOW_INPUT_INVALID'
  | 'WORKFLOW_NOT_RELEASED'
  | 'RELEASE_CONTENT_UNAVAILABLE'
  | 'WORKFLOW_DESCRIPTION_INVALID'
  | 'RUN_WORKFLOW_RELEASE_NOT_PUSHED'
  | 'RUN_C4S_VERSION_INCOMPATIBLE'
  | 'INVALID_ARGS'
  | 'RUN_NO_UPSTREAM'
  | 'RUN_PUBLISH_FAILED'
  | 'RUN_GIT_BUSY'
  | 'RUN_REJECTED'
  | 'RUN_HOST_UNAUTHENTICATED'
  | 'RUN_HOST_ERROR'
  | 'RUN_HOST_UNREACHABLE'
  | 'RUN_INTERNAL';

export const RUN_REMOTE_ERROR_CODES: readonly RunRemoteErrorCode[] = [
  'GIT_UNAVAILABLE',
  'RUN_NO_BRANCH',
  'RUN_WORKSPACE_WITHOUT_HOME',
  'RUN_PROJECT_OUTSIDE_HOME',
  'RUN_PROJECT_NOT_FOUND',
  'RUN_NO_HOST',
  'RUN_HOST_REQUIRED',
  'RUN_HOST_NOT_FOUND',
  'RUN_HOST_NOT_CONNECTED',
  'RUN_HOST_WITHOUT_RUNS',
  'RUN_HOST_WITHOUT_CONTINUATION',
  'RUN_PARENT_NOT_FOUND',
  'RUN_NOT_DISPATCHED',
  'RUN_PARENT_WITHOUT_RESULT',
  'RUN_PARENT_RECIPE_MODIFIED',
  'RUN_PARENT_SUPERSEDED',
  'RUN_PARENT_ARTIFACT_MISSING',
  'RUN_RECORD_UNREADABLE',
  'ANSWER_REQUIRED',
  'ANSWER_NOT_EXPECTED',
  'WORKFLOW_DONE',
  'WORKFLOW_INPUT_INVALID',
  'WORKFLOW_NOT_RELEASED',
  'RELEASE_CONTENT_UNAVAILABLE',
  'WORKFLOW_DESCRIPTION_INVALID',
  'RUN_WORKFLOW_RELEASE_NOT_PUSHED',
  'RUN_C4S_VERSION_INCOMPATIBLE',
  'INVALID_ARGS',
  'RUN_NO_UPSTREAM',
  'RUN_PUBLISH_FAILED',
  'RUN_GIT_BUSY',
  'RUN_REJECTED',
  'RUN_HOST_UNAUTHENTICATED',
  'RUN_HOST_ERROR',
  'RUN_HOST_UNREACHABLE',
  'RUN_INTERNAL',
];

/** A refusal of `run_remote`. `extra` carries the remedy: the host list, the refused field. */
export class RunRemoteError extends Error {
  constructor(
    readonly code: RunRemoteErrorCode,
    message: string,
    readonly hint?: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RunRemoteError';
  }
}

/** A host as `run_remote` sees it: the M54 in-process read plus the name it is shown under. */
export interface RunRemoteHost {
  id: string;
  name: string | null;
  url: string;
  token: string | null;
  status: RunnerHostStatus;
  hostId: string | null;
  capabilities: string[];
}

/** The M28 primitives the operation composes, over the thread's project repository. */
export interface RunRemoteGit {
  /** The detected repository, else `null` (`GitService.probeRepo`; M28: `git.enabled` is no gate). */
  probeRepo(): Promise<GitRepoRoot | null>;
  workspaceHomePath(home: string): Promise<string | null>;
  checkPathOnUpstream(relPath: string): Promise<GitUpstreamPathResult>;
  /** 2.1.121 (M28 `av612dpe`): the commit of the whole project on HEAD, without a marker, a push or hooks. */
  commitProject(opts: { subject: string; body?: string; trailers: Record<string, string> }): Promise<GitCommitResult | { status: 'busy' }>;
  showFile(sha: string, absPath: string, precomputed?: GitRepoRoot): Promise<string | null>;
  /** 2.1.68 (`fdu51xri` step 1): M28 `fetch()` — the upstream and the shadow namespace. */
  fetch(): Promise<{ status: string }>;
  /** 2.1.68: the tip of the local `refs/runs/<id>`, `null` without the ref. */
  shadowTip(id: string, precomputed?: GitRepoRoot): Promise<string | null>;
  /** 2.1.68: M28 `resolveShadow` — with `supersession: true`, `supersededBy` of a superseded shadow. */
  resolveShadow(id: string, precomputed?: GitRepoRoot, opts?: { supersession?: boolean }): Promise<{ supersededBy?: string[] } | null>;
  /** 2.1.68: the upstream's remote cleared of credentials, without a fetch or a path check. */
  upstreamRemoteUrl(): Promise<{ status: 'ok'; remote: string } | { status: 'skipped' } | { status: 'no-upstream' }>;
  /** 2.1.109 (M28 `qq85qs6g`): push the current branch to its upstream without a commit; never throws. */
  publishBranch(): Promise<GitPublishResult>;
  /**
   * 2.1.111 (`co15xdon` step 4): the upstream's cleared remote and its local
   * remote-tracking tip, without a fetch or a path check; never throws.
   */
  upstreamTip(): Promise<
    { status: 'ok'; remote: string; tipSha: string } | { status: 'skipped' } | { status: 'no-upstream' } | { status: 'error'; message: string }
  >;
  /**
   * 2.1.129 (`co15xdon` step 4): is `ancestor` an ancestor of (or equal to) `descendant`? Never
   * throws; any failure is `false`.
   */
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
}

/**
 * What a project directory asks a trust for (M55 `jlgucjnq`): its
 * project-local plugin packages. 2.1.116: the skill attachments need no
 * consent any more (M31 `44viw74p`).
 */
export interface RunConsentNeeds {
  plugins: boolean;
}

export interface RunRemoteDeps {
  /** The workspace of this process, read per call. */
  workspace(): { name: string; home?: string };
  /** The thread's project. */
  projectId: string;
  /**
   * The projects of the workspace (its `workspace.json` records, M31
   * `fzno8pd4`), each with the absolute directory of its plans
   * (`<project path>/.claude4spec/plans/`); read per call. 2.1.109: `briefsRoot`
   * — the absolute directory of a specification project's briefs; omitted, it
   * is the `briefs` directory next to `plansRoot`
   * (`<project path>/.claude4spec/briefs/`). 2.1.122: `workflowRunsRoot` — the
   * absolute directory of the project's `workflow-runs` root, where the run ids
   * already taken are read; omitted, it is the `workflow-runs` directory next
   * to `plansRoot` (`<project path>/.claude4spec/workflow-runs/`).
   */
  projects(): Array<{ id: string; plansRoot: string; briefsRoot?: string; workflowRunsRoot?: string }>;
  git: RunRemoteGit;
  /**
   * 2.1.121 (`co15xdon` step 3): the M28 `commitProject` of ANOTHER project of
   * the workspace — the start commit takes the whole project of the Remote Run,
   * which an explicit `projectId` may name. `null` (or omitted) when that
   * project has no git service in this process; the thread's own project uses
   * {@link git}.
   */
  projectGit?(projectId: string): Pick<RunRemoteGit, 'commitProject'> | null;
  /** Every runner host of the workspace (M54 `43dazlrg`), read per call. */
  hosts(): RunRemoteHost[];
  /** The Runs registry; opened only once a row is written (a registry workspace has no workspace DB). */
  registry(): RemoteRunRegistry;
  /**
   * 2.1.116 (`jlgucjnq`): the plugin-trust export of the workspace home (M31
   * `yqlkq2xm`, `pluginTrustExportOf` of the registry entry's `projectTrust`,
   * read raw), read per call — what the order's `private` carries verbatim.
   * Omitted = no trust on this machine (an export with an empty list).
   */
  trustExport?(): RunPrivate;
  /** What a project of the workspace asks a trust for, by its `id`. Omitted = nothing. */
  consentNeeds?(projectId: string): RunConsentNeeds;
  putRun?: PutRun;
  newRunId?: () => string;
  /**
   * 2.1.129 (`co15xdon` step 1, M66 `j50xaclv`): the reader of the workspace's Workflow
   * projects' descriptions the local start uses — here always the latest release's marker.
   * Absent — no Workflow project can be read: every first order is `WORKFLOW_INPUT_INVALID`.
   */
  workflowSource?: WorkflowDescriptionSource;
  /**
   * 2.1.129: the capabilities of a project of the workspace, by its `id` — the source of the
   * Remote Run's project's context-type registry the availability of a description is judged
   * against. `null` for a project it cannot tell; omitted (or `null`) — no capability is missing.
   */
  capabilitiesOf?(projectId: string): { has(name: string): boolean } | null;
}

export interface RunRemoteInput {
  /**
   * 2.1.116 (`ffb3rhrs`): the workflow — with `artifact`, the input of a first
   * order. Not with `fromRunId`. 2.1.129: the id of a Workflow project of the
   * workflow registry, run in the version of its latest release.
   */
  workflow?: string;
  /**
   * 2.1.129 (`gwi3zty5`): the values of the description's settings, key → value; each goes to
   * `command` as `--set <key>=<value>` (a number or a boolean as its string). The master does not
   * check them: the engine's start on the host does. Not with `fromRunId`.
   */
  settings?: Record<string, unknown>;
  /** 2.1.129 (`e9ce6072`): no field of any order — a draft run is local only; refused with `INVALID_ARGS`. */
  draft?: unknown;
  /** 2.1.129 (`e9ce6072`): no field of any order — the master resolves the marker; refused with `INVALID_ARGS`. */
  releaseSha?: unknown;
  /** 2.1.116: the workflow's input artifact as its `Wejście` declaration names it (e.g. a plan's file name). */
  artifact?: string;
  /**
   * 2.1.121 (M55 `ffb3rhrs`, `7afo6tc0`): no field of any order — refused with
   * `INVALID_ARGS`; the artifact's project is always the Remote Run's project.
   */
  inputProjectId?: unknown;
  /** 2.1.116: start a new run of this input instead of resuming one (`--new`). Not with `fromRunId`. */
  new?: boolean;
  projectId?: string;
  /**
   * 2.1.116: no field of any order — refused with `INVALID_ARGS`, as `prompt`
   * and `planPath` (a Remote Run executes only a workflow run; the Run agent
   * definitions are gone).
   */
  agent?: unknown;
  /** 2.1.116: no field of any order — refused with `INVALID_ARGS`. */
  prompt?: unknown;
  /** 2.1.116: no field of any order — refused with `INVALID_ARGS`. */
  planPath?: unknown;
  host?: string;
  timeoutMinutes?: number;
  /** 2.1.68: the runId of a finished Remote Run to continue (`fdu51xri`). Not with `workflow`, `artifact`, `projectId` or `new`. */
  fromRunId?: string;
  /**
   * 2.1.116 (`1ebjftvg`): the human's answer to the question the parent's
   * workflow run waits on, passed in `command` as `--answer`; empty or omitted,
   * the continuation only resumes. Only with `fromRunId`.
   */
  instruction?: string;
  /** The calling thread, written to the registry row; `null` from a window. */
  threadId?: string | null;
  /**
   * 2.1.193 (M55 `7afo6tc0`, `a7zq1uuk`, `1ebjftvg`): the channel of the call.
   * `rest` (the windows and `c4s run-remote`): a parent must belong to the
   * project of the route, a continuation inherits the parent row's thread, and
   * an answer goes with `--answered-by user`. `agent` (`run-tools`): a chain
   * must have been ordered from the turn's project (`RUN_NOT_DISPATCHED`), the
   * calling thread is written, and an answer goes with `--answered-by agent`.
   * Omitted: `agent` with a `threadId`, else `rest`.
   */
  channel?: RunRemoteChannel;
}

/** 2.1.193: the channel of a `run_remote` call. */
export type RunRemoteChannel = 'rest' | 'agent';

const channelOf = (input: RunRemoteInput): RunRemoteChannel =>
  input.channel ?? ((input.threadId ?? null) !== null ? 'agent' : 'rest');

export interface RunRemoteResult {
  runId: string;
  host: { id: string; name: string | null };
  /** Only when the order may not have reached the host (network error at the `PUT`). */
  unconfirmed?: true;
  /**
   * Only when not empty (`jlgucjnq`, 2.1.116): at most two warnings — the
   * projects of the workspace with project-local plugins without a granted
   * trust; a trust for another path than the project's path in
   * `workspace.json` at the base sha. The thread's agent relays them in chat.
   */
  warnings?: string[];
}

/** `workspace.json` of the home, relative to the home. */
const WORKSPACE_DESCRIPTION = '.claude4spec/workspace.json';

/** `c4s-runner` `modules/M05-workspace-environment.md` #fovr3uty: the recipe, relative to the workspace home. */
export const ENVIRONMENT_RECIPE_PATH = '.c4s-runner/environment.json';
/** The recipe `schemaVersion` this master knows (#bx9zc0kp). */
export const KNOWN_RECIPE_SCHEMA_VERSION = 1;
/** The capability value of the runner's Runs API. */
export const RUNS_CAPABILITY = 'runs';
/** 2.1.68 (`hcdxxeja`): the host capability a continuation needs (`c4s-runner` M03 #30ufu17m). */
export const RUN_CONTINUATION_CAPABILITY = 'run-continuation';
/**
 * 2.2.30 (`4lg02grk`): the host capability `--progress-file {{progressFile}}` needs. It is
 * optional: a host without it gets the order without the flag, never a refusal.
 */
export const RUN_PROGRESS_CAPABILITY = 'run-progress';

const fail = (code: RunRemoteErrorCode, message: string, hint?: string, extra?: Record<string, unknown>): never => {
  throw new RunRemoteError(code, message, hint, extra);
};

function realpathOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** `p` relative to `root` in posix form, or `null` when it lies outside. */
function relativeInside(root: string, p: string): string | null {
  const rel = path.relative(root, p);
  if (rel === '') return '.';
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) return null;
  return rel.split(path.sep).join('/');
}

function hostList(hosts: RunRemoteHost[]): Array<{ id: string; name: string | null }> {
  return hosts.map((h) => ({ id: h.id, name: h.name }));
}

const offersRuns = (h: RunRemoteHost) => h.capabilities.includes(RUNS_CAPABILITY);

/** `hcdxxeja`: a host named (or, for a continuation, inherited) must be connected and offer `runs`. */
function usableHost(host: RunRemoteHost): RunRemoteHost {
  if (host.status !== 'connected' || host.hostId === null || host.token === null) {
    return fail('RUN_HOST_NOT_CONNECTED', `runner host '${host.id}' is not connected (status: ${host.status})`);
  }
  if (!offersRuns(host)) return fail('RUN_HOST_WITHOUT_RUNS', `runner host '${host.id}' does not offer Runs`);
  return host;
}

/** `hcdxxeja`. */
function selectHost(hosts: RunRemoteHost[], requested: string | undefined): RunRemoteHost {
  if (requested !== undefined) {
    const host = hosts.find((h) => h.id === requested);
    if (!host) return fail('RUN_HOST_NOT_FOUND', `runner host '${requested}' does not exist`, undefined, { hosts: hostList(hosts) });
    return usableHost(host);
  }
  const candidates = hosts.filter((h) => h.status === 'connected' && h.hostId !== null && h.token !== null && offersRuns(h));
  if (candidates.length === 0) return fail('RUN_NO_HOST', 'no connected runner host offers Runs');
  if (candidates.length > 1) {
    return fail(
      'RUN_HOST_REQUIRED',
      'several connected runner hosts offer Runs — pass `host`',
      'choose one of `hosts` and pass its `id` as `host`',
      { hosts: hostList(candidates) },
    );
  }
  return candidates[0]!;
}

/**
 * 2.1.111 (`co15xdon` step 3, `0105vx9s`): a M28 `skipped` — the gate of a
 * detected repository and a named branch — is `GIT_UNAVAILABLE` when no
 * repository is detected (probed again: it may have gone since the
 * conditions), else `RUN_NO_BRANCH` (HEAD detached or without commits).
 */
async function skippedRefusal(git: RunRemoteGit): Promise<never> {
  if ((await git.probeRepo()) === null) return fail('GIT_UNAVAILABLE', 'no git repository is detected for the project');
  return fail(
    'RUN_NO_BRANCH',
    'HEAD is not on a named branch (detached, or a branch without commits)',
    'check out a branch with an upstream and order the Run again',
  );
}

/**
 * Step 4 (`co15xdon`): the results of the path check on the upstream that give
 * no base. `path-dirty` and `path-differs` never come here — the artifact's
 * file is on the upstream by construction of step 3, so they read the tip.
 */
async function upstreamRefusal(
  git: RunRemoteGit,
  result: Exclude<GitUpstreamPathResult, { status: 'on-upstream' | 'path-dirty' | 'path-differs' }>,
  what: string,
): Promise<never> {
  switch (result.status) {
    case 'skipped':
      return skippedRefusal(git);
    case 'no-upstream':
      return fail('RUN_NO_UPSTREAM', 'the current branch has no upstream');
    case 'busy':
      return fail('RUN_GIT_BUSY', 'the repository is busy — try again');
    case 'error':
      // ASSUMPTION:dev-0006 — a failed check (the fetch of the upstream's remote,
      // a git failure) is RUN_INTERNAL: the record names no code of its own for it.
      return fail('RUN_INTERNAL', `checking ${what} on the upstream failed: ${result.message}`);
  }
}

/** Step 3 (`co15xdon`): the result of the start commit; `committed` and `nothing-to-commit` go on to the push. */
async function startCommitRefusal(git: RunRemoteGit, result: GitCommitResult | { status: 'busy' }, what: string): Promise<void> {
  switch (result.status) {
    case 'committed':
    case 'nothing-to-commit':
      return;
    case 'skipped':
      return skippedRefusal(git);
    case 'busy':
      return fail('RUN_GIT_BUSY', 'the repository is busy — try again');
    case 'error':
      return fail('RUN_PUBLISH_FAILED', `${what} failed: ${result.message}`, result.recovery?.reason);
  }
}

/** Step 3 (`co15xdon`): the result of `publishBranch`; `what` names the publication in the message. */
async function publishRefusal(git: RunRemoteGit, result: GitPublishResult, what: string): Promise<void> {
  switch (result.status) {
    case 'published':
    case 'nothing-to-publish':
      return;
    case 'skipped':
      return skippedRefusal(git);
    case 'no-upstream':
      return fail('RUN_NO_UPSTREAM', 'the current branch has no upstream');
    case 'busy':
      return fail('RUN_GIT_BUSY', 'the repository is busy — try again');
    case 'error':
      return fail('RUN_PUBLISH_FAILED', `${what} failed: ${result.message}`, result.recovery.reason);
  }
}

const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Semver precedence of two exact versions (negative: `a` lower); `null` when either is not an exact version. */
export function compareVersions(a: string, b: string): number | null {
  const ma = EXACT_VERSION.exec(a);
  const mb = EXACT_VERSION.exec(b);
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(ma[i]) - Number(mb[i]);
    if (d !== 0) return d;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (pa === undefined || pb === undefined) return pa === pb ? 0 : pa === undefined ? 1 : -1;
  const ia = pa.split('.');
  const ib = pb.split('.');
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    const x = ia[i];
    const y = ib[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * 2.1.193 (`kcxoa7qg`) — the ONE minimal c4s version of a Remote Run, the same
 * for every workflow, binding unconditionally (also in a Remote Run without an
 * answer): the c4s release that brings the machine-readiness commands, the run
 * report with `id`, the stop signal, the resume in a following Remote Run,
 * `--new` and the `--answered-by` flag of a resume with an answer (the argv of
 * a continuation, {@link continuationCommand}); 2.2.30 also the `--progress-file`
 * flag of the stage mirror of `run-workflow`. The runner does not check it,
 * and a c4s too old for the commands of `prepare` or for `--answered-by` ends
 * the Remote Run `failed` — so the master refuses.
 *
 * ASSUMPTION:dev-11601 — the package version follows the specification
 * release it implements; `--answered-by` of `c4s run-workflow` arrives with
 * the release implementing specification 2.1.193, so that release is
 * numbered 2.1.193; no published release fixes the number yet.
 *
 * ASSUMPTION — 2.2.30 (`kcxoa7qg`): the specification names no number for the
 * c4s release that brings `run-workflow --progress-file`; by the same rule as
 * above (the package version follows the specification release it implements)
 * that release is taken to be 2.2.30.
 */
export const REMOTE_RUN_MIN_C4S_VERSION = '2.2.30';

/**
 * `kcxoa7qg` point 2: only a known `schemaVersion` with a readable `c4sVersion` lower than
 * {@link REMOTE_RUN_MIN_C4S_VERSION} refuses. Returns the pinned c4s version when the recipe has
 * the known `schemaVersion` and an exact `c4sVersion` — the bars of point 3 apply only then —
 * else `null` (no recipe, unreadable, unknown `schemaVersion`, no exact version: no refusal).
 */
function checkRecipeVersion(recipeText: string | null): string | null {
  if (recipeText === null) return null;
  let recipe: unknown;
  try {
    recipe = JSON.parse(recipeText);
  } catch {
    return null;
  }
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) return null;
  const { schemaVersion, c4sVersion } = recipe as Record<string, unknown>;
  if (schemaVersion !== KNOWN_RECIPE_SCHEMA_VERSION) return null;
  // An unreadable version is no refusal either.
  if (typeof c4sVersion !== 'string') return null;
  const order = compareVersions(c4sVersion, REMOTE_RUN_MIN_C4S_VERSION);
  if (order === null) return null;
  if (order < 0) {
    fail(
      'RUN_C4S_VERSION_INCOMPATIBLE',
      `the environment recipe pins c4s ${c4sVersion}, lower than ${REMOTE_RUN_MIN_C4S_VERSION}, the minimal c4s version of a Remote Run`,
      `raise \`c4sVersion\` in ${ENVIRONMENT_RECIPE_PATH} to at least ${REMOTE_RUN_MIN_C4S_VERSION}`,
    );
  }
  return c4sVersion;
}

/**
 * 2.2.47 (`kcxoa7qg` point 3, M26 `hozcm4w5`, M66 `vhzwphy5`): the first c4s release that reads a
 * file version — the release that introduced config `7` (`params` of a command) and run file `4`
 * (a frozen command set with `params`).
 *
 * ASSUMPTION — the specification names no number for that c4s release; it is taken to be 2.2.44,
 * the specification release that introduced both versions (by the rule of
 * {@link REMOTE_RUN_MIN_C4S_VERSION}: the release number follows the specification release).
 */
export const FILE_VERSION_PARAMS_MIN_C4S_VERSION = '2.2.44';

/** The config version from which `params` are read (M26 `hozcm4w5`, M68 `v38b9gxj`). */
const CONFIG_PARAMS_SCHEMA_VERSION = 7;

/**
 * 2.2.47 (`kcxoa7qg` point 3): file version → the first c4s release that reads it. A version
 * below the table's first entry, and every version below the one introduced with `params`, raises
 * no bar above {@link REMOTE_RUN_MIN_C4S_VERSION}; a version above the last entry takes the
 * last entry's release (the newest version this master knows the reader of).
 */
const CONFIG_VERSION_MIN_C4S: ReadonlyArray<readonly [number, string]> = [
  [CONFIG_PARAMS_SCHEMA_VERSION - 1, REMOTE_RUN_MIN_C4S_VERSION],
  [CONFIG_PARAMS_SCHEMA_VERSION, FILE_VERSION_PARAMS_MIN_C4S_VERSION],
];
const RUN_FILE_VERSION_MIN_C4S: ReadonlyArray<readonly [number, string]> = [
  [WORKFLOW_RUN_SCHEMA_VERSION, REMOTE_RUN_MIN_C4S_VERSION],
  [WORKFLOW_RUN_SCHEMA_VERSION_PARAMS, FILE_VERSION_PARAMS_MIN_C4S_VERSION],
];

/** The release of the highest table entry not above `version`, else the one minimal c4s version. */
function minC4sForFileVersion(table: ReadonlyArray<readonly [number, string]>, version: number): string {
  let bar = REMOTE_RUN_MIN_C4S_VERSION;
  for (const [v, release] of table) if (version >= v) bar = release;
  return bar;
}

/** The integer `$schemaVersion` of a JSON file's text, or `null` (no file, unreadable, none, not an integer). */
function fileSchemaVersionOf(text: string | null): number | null {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const version = (parsed as Record<string, unknown>).$schemaVersion;
  return typeof version === 'number' && Number.isInteger(version) ? version : null;
}

/**
 * 2.2.47 (`kcxoa7qg` point 3, couplings M55 → M26 and M55 → M66): the version of a file read at
 * the base sha raises the c4s bar — the recipe pinning `pinned`, older than the release that reads
 * that version, refuses with `RUN_C4S_VERSION_INCOMPATIBLE`. A file without `$schemaVersion`, or
 * unreadable, raises no bar.
 */
function checkFileVersionBar(
  pinned: string,
  what: string,
  text: string | null,
  table: ReadonlyArray<readonly [number, string]>,
): void {
  const version = fileSchemaVersionOf(text);
  if (version === null) return;
  const bar = minC4sForFileVersion(table, version);
  const order = compareVersions(pinned, bar);
  if (order !== null && order < 0) {
    fail(
      'RUN_C4S_VERSION_INCOMPATIBLE',
      `${what} at the base sha has $schemaVersion ${version}, which c4s reads from ${bar} — the environment recipe pins c4s ${pinned}`,
      `raise \`c4sVersion\` in ${ENVIRONMENT_RECIPE_PATH} to at least ${bar}`,
    );
  }
}

/** The project's path in a `workspace.json` text, or `null` (unreadable, off the shape, not listed). */
function projectPathIn(workspaceText: string | null, projectId: string): string | null {
  if (workspaceText === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(workspaceText);
  } catch {
    return null;
  }
  const projects = (parsed as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return null;
  const entry = projects.find(
    (p): p is { id: string; path: string } =>
      !!p && typeof p === 'object' && (p as { id?: unknown }).id === projectId && typeof (p as { path?: unknown }).path === 'string',
  );
  return entry ? entry.path : null;
}

/**
 * The two distinct warnings of `run_remote` (mcp-tool `run-tools-run-remote`,
 * `returns`, 2.1.116): the projects of the workspace with project-local
 * plugins without a granted trust, followed by their ids; a trust for another
 * path than the project's path in `workspace.json` at the base sha, with each
 * such project, its trusted path and its path there.
 */
export const TRUST_WARNING_PLUGINS = 'trust not sent: workspace projects with project-local plugins without local approval';
export interface TrustPathMismatch {
  projectId: string;
  /** The path the trust was given for. */
  path: string;
  /** The project's path in `workspace.json` at the base sha; `null` when it is not listed there. */
  basePath: string | null;
}
export const trustPathMismatchWarning = (mismatches: readonly TrustPathMismatch[]): string =>
  'trust not applied in the Remote Run: ' +
  mismatches
    .map(
      ({ projectId, path: trusted, basePath }) =>
        `the local approval of project '${projectId}' is for path '${trusted}', ` +
        (basePath === null
          ? `and the project is not in ${WORKSPACE_DESCRIPTION} at the base sha`
          : `not '${basePath}' as in ${WORKSPACE_DESCRIPTION} at the base sha`),
    )
    .join('; ') +
  ' — approve the current path on this machine and order a new Remote Run';

/** An empty plugin-trust export (M31 `yqlkq2xm`): what `private` carries without any trust on this machine. */
export const EMPTY_TRUST_EXPORT: RunPrivate = { version: 1, projects: [] };

/**
 * Step 7 (`jlgucjnq`, 2.1.116): the `private` of the order and the warnings.
 * `private` is the plugin-trust export of the workspace home, verbatim and
 * always — every project of the workspace with a trust granted on this
 * machine, never chosen by the workflow. A missing trust, or one for another
 * path, never refuses — the import in the container skips a pair whose path
 * differs from the clone's `workspace.json` (M31 `lmtqcc1y`) — and at most two
 * warnings say so:
 *
 *  - the projects of the workspace with project-local plugins (the reads of
 *    the local trust prompt, M01 `dsh8ezbz`) and no exported pair;
 *  - the exported pairs of projects of the workspace whose path is not the
 *    project's path in `workspace.json` at the base sha, compared in their
 *    canonical forms (M31 `44viw74p`, `sameProjectPath`).
 *
 * `readBaseWorkspace` reads `workspace.json` at the base sha; it is called
 * only when there is a pair to compare.
 */
async function trustOf(
  exported: RunPrivate,
  projectIds: readonly string[],
  needs: (projectId: string) => RunConsentNeeds,
  readBaseWorkspace: () => Promise<string | null>,
): Promise<{ private: RunPrivate; warnings: string[] }> {
  const warnings: string[] = [];
  const inWorkspace = new Set(projectIds);
  const trusted = new Set(exported.projects.map((p) => p.projectId));
  const untrusted = projectIds.filter((id) => !trusted.has(id) && needs(id).plugins);
  if (untrusted.length > 0) warnings.push(`${TRUST_WARNING_PLUGINS}: ${untrusted.join(', ')}`);
  const pairs = exported.projects.filter((p) => inWorkspace.has(p.projectId));
  if (pairs.length > 0) {
    const workspaceText = await readBaseWorkspace();
    const mismatches: TrustPathMismatch[] = [];
    for (const pair of pairs) {
      const basePath = projectPathIn(workspaceText, pair.projectId);
      if (basePath === null || !sameProjectPath(pair.path, basePath)) {
        mismatches.push({ projectId: pair.projectId, path: pair.path, basePath });
      }
    }
    if (mismatches.length > 0) warnings.push(trustPathMismatchWarning(mismatches));
  }
  return { private: exported, warnings };
}

/**
 * 2.1.116 (M55 `4nq84ypu`) — the `command` of a first order: `c4s
 * run-workflow <workflow> <artifact>`, `--new` when the caller asked for it
 * (2.1.121: no `--input-project` — the artifact lies in the project of
 * `--project`), and always `--wait`, `--project <projectId>` (the runner starts
 * `command` in the clone's home, which is no project) and `--handoff
 * {{resultFile}}` (the result file only `run-workflow --handoff` writes).
 *
 * 2.1.129 (M55 `gwi3zty5`): `<workflow>` is the id of the Workflow project,
 * followed by `--release-sha <sha>` — the marker of its latest release
 * resolved in step 1 — and one `--set <key>=<value>` per setting value the
 * caller gave, in the order given. Never `--draft`.
 */
export function firstOrderCommand(opts: {
  workflow: string;
  artifact: string;
  releaseSha: string;
  settings?: Readonly<Record<string, string>>;
  new?: boolean;
  projectId: string;
  /** 2.2.30 (`gwi3zty5`, `4lg02grk`): the host offers `run-progress` — append `--progress-file {{progressFile}}`. */
  progress?: boolean;
}): string[] {
  return [
    'c4s',
    'run-workflow',
    opts.workflow,
    opts.artifact,
    '--release-sha',
    opts.releaseSha,
    ...Object.entries(opts.settings ?? {}).flatMap(([key, value]) => ['--set', `${key}=${value}`]),
    ...(opts.new === true ? ['--new'] : []),
    '--wait',
    '--project',
    opts.projectId,
    '--handoff',
    RESULT_FILE_MARKER,
    ...(opts.progress === true ? ['--progress-file', PROGRESS_FILE_MARKER] : []),
  ];
}

/**
 * 2.1.116 (dto `remote-run-task`): the `task` of an order — the Remote Run's
 * project, the workflow and the artifact; for a continuation (`1ebjftvg`) also
 * `resumeId`, the `id` of the parent's workflow run it resumes. A plan's kind
 * is always written as `plans`, also when the parent's task carries the legacy
 * `plan` (M56 `1kvkuthm`).
 */
export function remoteRunTaskOf(projectId: string, workflow: string, artifact: RemoteRunTaskArtifact, resumeId?: string): RemoteRunTask {
  return {
    version: REMOTE_RUN_TASK_VERSION,
    projectId,
    workflow,
    artifact: { ...artifact, kind: taskArtifactKindOf(artifact.kind) },
    ...(resumeId !== undefined ? { resumeId } : {}),
  };
}

/**
 * 2.1.116 (M55 `1ebjftvg`) — the `command` of a continuation: `c4s
 * run-workflow --resume <id> [--answer <instruction>] --wait --project
 * <projectId> --handoff {{resultFile}}`, where `<id>` is the `id` of the
 * parent's workflow run from its handoff (M66 `6eai970x`). A non-empty
 * `instruction` goes as `--answer` and carries the human's answer; an empty
 * one gives the resume alone. 2.1.149: a non-empty `instruction` for a parent
 * not `waiting` is the master's refusal in step 2 (`yckf19t3`), so no child
 * exists to fail. 2.1.129: no `--release-sha` and no `--set` — `--resume` reads
 * the Workflow project, the marker and the settings from the run file, so the
 * child runs its parent's version of the description.
 * 2.1.193 (`1ebjftvg`): `--answer` always comes with `--answered-by <user|agent>`,
 * its value given by the channel; an empty `instruction` carries neither flag.
 */
export function continuationCommand(opts: {
  resumeId: string;
  instruction?: string;
  projectId: string;
  /** 2.1.193 (`1ebjftvg`): the author of the answer, by the channel — `user` on REST, `agent` on the agent's channel. */
  answeredBy?: 'user' | 'agent';
  /** 2.2.30 (`1ebjftvg`, `4lg02grk`): the host offers `run-progress` — append `--progress-file {{progressFile}}`. */
  progress?: boolean;
}): string[] {
  const answer = opts.instruction !== undefined && opts.instruction.trim() !== '' ? opts.instruction : undefined;
  return [
    'c4s',
    'run-workflow',
    '--resume',
    opts.resumeId,
    // 2.1.193 (`1ebjftvg`): a non-empty answer always goes with an explicit `--answered-by`.
    ...(answer !== undefined ? ['--answer', answer, '--answered-by', opts.answeredBy ?? 'agent'] : []),
    '--wait',
    '--project',
    opts.projectId,
    '--handoff',
    RESULT_FILE_MARKER,
    ...(opts.progress === true ? ['--progress-file', PROGRESS_FILE_MARKER] : []),
  ];
}

/** The parent of a continuation as `fdu51xri` step 2 recognizes it. */
interface ContinuationParent {
  runId: string;
  /** The tip of the local `refs/runs/<runId>/work` — the continuation's base sha (step 3). */
  tipSha: string;
  /** The parent's host: the registry row's `host_id`, else the record's `hostId` (`hcdxxeja`). */
  hostId: string;
  /** The `id` of the parent's workflow run, from the handoff of its record (M66 `6eai970x`). */
  resumeId: string;
  /**
   * The `task` of the parent's record (dto `remote-run-task`), read by THE one
   * reading rule (`j8svkkoq`) — the project, the workflow and the artifact the
   * child's task copies (`ffb3rhrs`).
   */
  task: { projectId: string; workflow: string; artifact: RemoteRunTaskArtifact };
}

/**
 * The parent's record, read by the shared reader of `run-read.ts`
 * (`readRunRecordAt`) without requiring `outcome`: recognition needs only
 * `hostId`, `handoff`, `task` and `reason`. It is read at the ref's tip sha —
 * the very sha that becomes the continuation's base — not by the ref's name.
 */
const readParentRecordAt = (deps: RunRemoteDeps, rev: string, recordAbs: string, repo: GitRepoRoot) =>
  readRunRecordAt((r, a, p) => deps.git.showFile(r, a, p), rev, recordAbs, repo, { requireOutcome: false });

/**
 * `fdu51xri` step 2 — the parent, in this order: not known (no registry row and
 * no record in this workspace's home — also a Run of another workspace) →
 * `RUN_PARENT_NOT_FOUND`; no local result ref (also a parent still running),
 * or a handoff without the `id` of its workflow run →
 * `RUN_PARENT_WITHOUT_RESULT`; a record without `task`, or with a `task` the
 * master cannot read (`j8svkkoq`) → `RUN_RECORD_UNREADABLE`; the record's
 * `reason` `recipe-modified` →
 * `RUN_PARENT_RECIPE_MODIFIED`; the parent's shadow with `supersededBy` (M28
 * `dadc3w49`, computed on demand — `resolveShadow(…, { supersession: true })`)
 * → `RUN_PARENT_SUPERSEDED`; 2.1.149 (`yckf19t3`): the `runState` of the
 * parent's handoff that does not allow this resume ({@link parentStateRefusal}).
 * A parent already accepted (its tip an ancestor of HEAD) is no refusal. Every
 * refusal comes before the registry row.
 */
async function recognizeParent(
  deps: RunRemoteDeps,
  repo: GitRepoRoot,
  homeAbs: string,
  parentRunId: string,
  instruction: string | undefined,
  channel: RunRemoteChannel,
): Promise<ContinuationParent> {
  const notFound = (): never =>
    fail(
      'RUN_PARENT_NOT_FOUND',
      `Run '${parentRunId}' is not known to this workspace: no registry row and no Run record in its home`,
      'pass the runId of a Run ordered from this workspace',
    );
  // A runId the runner would never accept names no Run of this master.
  if (!RUN_ID_PATTERN.test(parentRunId)) return notFound();
  const recordAbs = runRecordPath(homeAbs, parentRunId);
  const row = deps.registry().hostOf(parentRunId);
  const tipSha = await deps.git.shadowTip(`${parentRunId}/work`, repo);
  // The result ref exists iff its tip is the Run record (`c4s-runner` M07 #i6rgoy6k).
  const fromRef = tipSha !== null ? await readParentRecordAt(deps, tipSha, recordAbs, repo) : null;
  let fromHead: Awaited<ReturnType<typeof readParentRecordAt>> = null;
  if (row === null && fromRef === null) {
    // A record accepted into HEAD (the ref since gone) still makes the parent known.
    fromHead = await readParentRecordAt(deps, 'HEAD', recordAbs, repo);
    if (fromHead === null) return notFound();
  }
  // 2.1.193 (`yckf19t3` point 1, `7afo6tc0`): on REST a parent whose project is not the project of
  // the route is not found, as an unknown one. The project is the registry row's, else the record's
  // task's; a parent whose project cannot be told goes on (its task is refused further on).
  if (channel === 'rest') {
    const parentProject =
      deps.registry().get(parentRunId)?.projectId ?? readRemoteRunTask((fromRef ?? fromHead)?.task)?.projectId ?? null;
    if (parentProject !== null && parentProject !== deps.projectId) return notFound();
  }
  // 2.1.193 (`yckf19t3` point 2, `a7zq1uuk`): on the agent's channel only a chain ordered from the
  // turn's project — the parent's registry row with `thread_project_id` equal to it.
  if (channel === 'agent') {
    const orderer = deps.registry().threadOf(parentRunId);
    if (orderer === null || orderer.threadProjectId !== deps.projectId) {
      return fail(
        'RUN_NOT_DISPATCHED',
        `Remote Run '${parentRunId}' was not ordered from a thread of project '${deps.projectId}' — the agent continues only a chain ordered from its own project`,
        'ask the user to continue it from the Remote Runs screens or with `c4s run-remote --from-run`',
      );
    }
  }
  if (tipSha === null || fromRef === null) {
    return fail(
      'RUN_PARENT_WITHOUT_RESULT',
      `Run '${parentRunId}' has no result ref refs/runs/${parentRunId}/work in this repository — it may still be running, or it left no result`,
      'call get_run for its state; continue only a Run that left a result',
    );
  }
  // 2.1.116 (`fdu51xri` step 2, `1ebjftvg`): the continuation resumes the parent's workflow run by
  // the `id` of its report — a handoff without one is no result to continue from, at the same place
  // in the order as a missing result ref. An id the runner would substitute (the result-file marker)
  // is no readable id either.
  const handoff = fromRef.handoff as { id?: unknown } | null | undefined;
  const resumeId =
    handoff !== null && typeof handoff === 'object' && !Array.isArray(handoff) && typeof handoff.id === 'string' ? handoff.id.trim() : '';
  if (resumeId === '' || runnerMarkerIn(resumeId) !== undefined) {
    return fail(
      'RUN_PARENT_WITHOUT_RESULT',
      `the handoff of Remote Run '${parentRunId}' carries no id of its workflow run — there is no run to resume`,
      'call get_run for its state; continue only a Remote Run whose workflow run left its report',
    );
  }
  // 2.1.116 (`j8svkkoq`): the workflow, the artifact and the project come from the record's `task`,
  // by THE one reading rule. A record without `task`, with a `task` of an unknown version, or with a
  // task missing a field the child's task copies is a record the master cannot read for a continuation.
  const columns = readRemoteRunTask(fromRef.task);
  if (
    columns === null ||
    columns.projectId === null ||
    columns.workflow === null ||
    columns.artifactKind === null ||
    columns.artifactProjectId === null ||
    columns.artifactPath === null
  ) {
    return fail(
      'RUN_RECORD_UNREADABLE',
      `the record of Remote Run '${parentRunId}' carries no task this master can read — its workflow, artifact or project is unknown`,
      'order a new Remote Run with `workflow` and `artifact`',
    );
  }
  const task: ContinuationParent['task'] = {
    projectId: columns.projectId,
    workflow: columns.workflow,
    artifact: { kind: columns.artifactKind, projectId: columns.artifactProjectId, path: columns.artifactPath },
  };
  if (fromRef.reason === 'recipe-modified') {
    return fail(
      'RUN_PARENT_RECIPE_MODIFIED',
      `Run '${parentRunId}' changed the environment recipe (reason recipe-modified) — it cannot be continued`,
      'order a new Run from the upstream',
    );
  }
  // Supersession computed on demand against the shadow list of the thread's project (M28 `dadc3w49`, `ng0h4t5o`).
  const shadow = await deps.git.resolveShadow(`${parentRunId}/work`, repo, { supersession: true });
  if (shadow?.supersededBy && shadow.supersededBy.length > 0) {
    const children = shadow.supersededBy.map((id) => id.replace(/\/work$/, ''));
    return fail(
      'RUN_PARENT_SUPERSEDED',
      `the shadow of Run '${parentRunId}' is superseded by ${children.join(', ')}`,
      'continue the Run that superseded it',
      { supersededBy: children },
    );
  }
  parentStateRefusal(parentRunId, fromRef.handoff, instruction);
  return {
    runId: parentRunId,
    tipSha,
    hostId: row ?? fromRef.hostId,
    resumeId,
    task,
  };
}

/**
 * 2.1.149 (`fdu51xri` step 2, last point; `yckf19t3`) — the `runState` of the
 * parent's handoff, the same handoff the `id` came from, refuses in this order:
 * `done` → `WORKFLOW_DONE`; `waiting` without a non-empty `instruction` →
 * `ANSWER_REQUIRED` (the workspace route never carries one); a non-empty
 * `instruction` for a parent not `waiting` → `ANSWER_NOT_EXPECTED`. The codes
 * are the workflow engine's (M66 `35o2s4hr`). A handoff without `runState` is
 * no refusal here: the engine decides in the child. Before the registry row,
 * so no `failed` child supersedes the parent's shadow.
 */
export function parentStateRefusal(parentRunId: string, handoff: unknown, instruction: string | undefined): void {
  const raw =
    handoff !== null && typeof handoff === 'object' && !Array.isArray(handoff) ? (handoff as { runState?: unknown }).runState : undefined;
  const runState = typeof raw === 'string' && raw !== '' ? raw : undefined;
  if (runState === undefined) return;
  const hasAnswer = instruction !== undefined && instruction.trim() !== '';
  if (runState === 'done') {
    fail(
      'WORKFLOW_DONE',
      `the workflow run of Remote Run '${parentRunId}' is done — there is nothing to resume`,
      'order a new Remote Run with `workflow` and `artifact`',
    );
  }
  if (runState === 'waiting' && !hasAnswer) {
    fail(
      'ANSWER_REQUIRED',
      `the workflow run of Remote Run '${parentRunId}' is waiting on an answer — the continuation needs it as \`instruction\``,
      'pass the answer to the question the run is waiting on as `instruction`',
    );
  }
  if (runState !== 'waiting' && hasAnswer) {
    fail(
      'ANSWER_NOT_EXPECTED',
      `the workflow run of Remote Run '${parentRunId}' is not waiting on an answer (runState ${runState}) — it resumes without \`instruction\``,
      'continue it without `instruction`',
    );
  }
}

/** `hcdxxeja`, continuation: the parent's host by default, any explicit one; each needs `run-continuation`. */
function selectContinuationHost(hosts: RunRemoteHost[], requested: string | undefined, parentHostId: string): RunRemoteHost {
  let host: RunRemoteHost;
  if (requested !== undefined) {
    host = selectHost(hosts, requested);
  } else {
    const parentHost = hosts.find((h) => h.hostId === parentHostId);
    if (!parentHost) {
      return fail('RUN_HOST_NOT_FOUND', `no runner host record has hostId '${parentHostId}', the host of the parent Run`, 'pass `host`', {
        hosts: hostList(hosts),
      });
    }
    host = usableHost(parentHost);
  }
  if (!host.capabilities.includes(RUN_CONTINUATION_CAPABILITY)) {
    return fail(
      'RUN_HOST_WITHOUT_CONTINUATION',
      `runner host '${host.id}' does not offer Run continuation (no '${RUN_CONTINUATION_CAPABILITY}' in its capabilities)`,
    );
  }
  return host;
}

/** What both orders share once their own steps are done: the host, the base, the input. */
interface PreparedOrder {
  host: RunRemoteHost;
  repoUrl: string;
  baseSha: string;
  projectId: string;
  /** 2.1.116 (dto `remote-run-task`): the order's task — for a continuation, the parent's input. */
  task: RemoteRunTask;
  /** 2.1.116 (`4nq84ypu`): the order's argv. */
  command: string[];
  /** 2.2.30 (`4lg02grk`): the argv carries `--progress-file {{progressFile}}` (the host offers `run-progress`). */
  progress: boolean;
  continuation?: RunContinuation;
  /**
   * 2.2.47 (`kcxoa7qg` point 3): a continuation's run file of the resumed workflow run — absolute,
   * in the `workflow-runs` root of the Remote Run's project — read at the base sha for its version.
   */
  runFileAbs?: string;
}

/**
 * 2.1.116 (`co15xdon` step 1, `ffb3rhrs`) — the input of a first order as the
 * workflow engine resolved it: the Remote Run's project, the workflow and the
 * artifact (kind, project, path relative to the root of its kind).
 */
export interface ResolvedOrderInput {
  projectId: string;
  /** 2.1.129: the id of the Workflow project. */
  workflow: string;
  /** 2.1.129: the latest release of the Workflow project and its marker sha. */
  release: string | null;
  releaseSha: string;
  artifact: RemoteRunTaskArtifact;
}

/** The marker of the result file the runner substitutes everywhere in `command` (`4nq84ypu`). */
export const RESULT_FILE_MARKER = '{{resultFile}}';
/** 2.2.30 (`4lg02grk`): the optional marker of the stage-mirror file, substituted like {@link RESULT_FILE_MARKER}. */
export const PROGRESS_FILE_MARKER = '{{progressFile}}';
/** 2.2.30 (`gwi3zty5`): every marker the runner substitutes in `command`. */
const RUNNER_MARKERS = [RESULT_FILE_MARKER, PROGRESS_FILE_MARKER] as const;
/** The runner marker a caller's text holds, if any — a value with one is `INVALID_ARGS`. */
const runnerMarkerIn = (text: string): string | undefined => RUNNER_MARKERS.find((m) => text.includes(m));
const MARKERS_TEXT = RUNNER_MARKERS.map((m) => `\`${m}\``).join(' or ');

/** Every capability present: the context-type registry of a project whose capabilities are not told. */
const EVERY_CAPABILITY = { has: () => true };

const INPUT_HINT = 'name a Workflow project of the registry and an artifact its input takes';

/**
 * Step 1 (`co15xdon`): the input resolution of M66 (`zayvd1h0`) for the
 * project the Remote Run is ordered in; an input it does not resolve — a name
 * outside the workflow registry, an artifact off the declaration's `Wejście`
 * — is `WORKFLOW_INPUT_INVALID`, before any registry row. 2.1.121 (`ffb3rhrs`):
 * the artifact's project the module hands the engine is the Remote Run's
 * project, so the task's `artifact.projectId` equals its `projectId`.
 *
 * 2.1.129 (`co15xdon`, M66 `j50xaclv`): `workflow` is the id of a Workflow
 * project; its description is read from the marker of its LATEST release by
 * the engine's reader, with the local start's reasons —
 * `WORKFLOW_NOT_RELEASED`, `RELEASE_CONTENT_UNAVAILABLE`,
 * `WORKFLOW_DESCRIPTION_INVALID`; 2.1.193 (M66 `zayvd1h0`): no run condition
 * of a node type is checked here. An id that is no Workflow project of the workspace is an input the
 * engine does not resolve (`WORKFLOW_INPUT_INVALID`). The artifact's kind key
 * and file come from the description's one `inputs` entry.
 */
async function resolveOrderInput(
  deps: RunRemoteDeps,
  projectId: string,
  workflowProject: string,
  artifact: string,
): Promise<ResolvedOrderInput> {
  const capabilities = deps.capabilitiesOf?.(projectId) ?? EVERY_CAPABILITY;
  try {
    const input = await resolveWorkflowInput(
      { projectId, capabilities, ...(deps.workflowSource ? { source: deps.workflowSource } : {}) },
      { workflow: workflowProject, artifact, artifactProjectId: projectId },
    );
    return {
      projectId,
      workflow: workflowProject,
      release: input.release,
      releaseSha: input.releaseSha,
      artifact: { kind: input.kind, projectId: input.projectId, path: input.path },
    };
  } catch (err) {
    if (!(err instanceof WorkflowInputRefusalError)) throw err;
    const { code, message } = err;
    switch (code) {
      case 'WORKFLOW_NOT_RELEASED':
        return fail(code, message, 'release the Workflow project before it can run remotely');
      case 'RELEASE_CONTENT_UNAVAILABLE':
      case 'WORKFLOW_DESCRIPTION_INVALID':
        return fail(code, message);
      default:
        return fail('WORKFLOW_INPUT_INVALID', message, INPUT_HINT);
    }
  }
}

/**
 * 2.1.129 (`gwi3zty5`, `4nq84ypu`): the settings of a first order as the strings `--set` carries.
 * An object of keys to strings (a number or a boolean is taken as its string); a key that is
 * empty or holds `=`, and a key or value with a runner marker (2.2.30: `{{resultFile}}` or
 * `{{progressFile}}`), are `INVALID_ARGS`.
 */
function orderSettings(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('INVALID_ARGS', '`settings` must be an object of setting key to value');
  }
  const settings: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.trim() === '' || key.includes('=')) {
      fail('INVALID_ARGS', `the settings key ${JSON.stringify(key)} must be non-empty and without \`=\``);
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      fail('INVALID_ARGS', `the value of setting ${JSON.stringify(key)} must be a string`);
    }
    const text = String(value);
    if (runnerMarkerIn(key) !== undefined || runnerMarkerIn(text) !== undefined) {
      fail('INVALID_ARGS', `a setting must not contain ${MARKERS_TEXT} — the runner substitutes it in the order's command`);
    }
    settings[key] = text;
  }
  return settings;
}

/**
 * The absolute directory of the root of an artifact kind in a project: the
 * project's `.claude4spec/<root kind>/`, with the directories the workspace
 * reading gives for the plans and the briefs. 2.1.129 (M66 `zayvd1h0`): a
 * first order's kind is the artifact-kind key of the description's input
 * (`plans`, `briefs`, `patches`); the task of an older parent may still carry
 * the singular kind (`plan`, `brief`, `patch`), read as its root kind.
 */
function artifactRootOf(project: ReturnType<RunRemoteDeps['projects']>[number], kind: string): string {
  const rootKind = Object.hasOwn(ARTIFACT_ROOT_KIND, kind) ? ARTIFACT_ROOT_KIND[kind as ArtifactKind] : kind;
  if (rootKind === 'plans') return project.plansRoot;
  if (rootKind === 'briefs' && project.briefsRoot !== undefined) return project.briefsRoot;
  return path.join(path.dirname(project.plansRoot), rootKind);
}

/**
 * 2.1.122 (M55 `co15xdon` step 3, M66 `1rjdg8u6`) — the id of the run a first
 * order starts, by the rule of a new run's id the local start uses
 * ({@link newWorkflowRunIdOf}): 2.1.129 the input artifact's file name without
 * its extension, and with `forceNew` the first free `<id>-2`, `<id>-3`, … among
 * the run files of the `workflow-runs` root of the Remote Run's project.
 */
function startRunIdOf(deps: RunRemoteDeps, projectId: string, artifact: RemoteRunTaskArtifact, forceNew: boolean): string {
  const project = deps.projects().find((p) => p.id === projectId);
  const dir = project ? (project.workflowRunsRoot ?? path.join(path.dirname(project.plansRoot), 'workflow-runs')) : null;
  if (dir === null) return workflowRunBaseId(artifact);
  return newWorkflowRunIdOf(artifact, { rootId: 'workflow-runs', dir }, forceNew);
}

export async function runRemote(deps: RunRemoteDeps, input: RunRemoteInput): Promise<RunRemoteResult> {
  // Addressing (mcp-tool `run-tools-run-remote` logic).
  let task: ResolvedOrderInput | null = null;
  let settings: Record<string, string> | undefined;
  // 2.1.116 (spec-operation `run-remote`, "Wejścia odrzucane"): a Remote Run executes only a workflow
  // run — a prompt, a plan path and an agent definition are no input of any order.
  for (const field of ['prompt', 'planPath', 'agent'] as const) {
    if (input[field] !== undefined) {
      fail('INVALID_ARGS', `\`${field}\` is not a field of a Remote Run order — name the workflow in \`workflow\` and its input in \`artifact\``);
    }
  }
  // 2.1.129 (`e9ce6072`): a Remote Run executes only the description of a release, whose marker
  // the master resolves — a draft run is local only, and no caller names the marker.
  for (const field of ['draft', 'releaseSha'] as const) {
    if (input[field] !== undefined) {
      fail(
        'INVALID_ARGS',
        `\`${field}\` is not a field of a Remote Run order — a Remote Run runs the latest release of the Workflow project; a draft run is local only`,
      );
    }
  }
  // 2.1.121 (`ffb3rhrs`): the artifact's project is always the Remote Run's project — no field names another one.
  if (input.inputProjectId !== undefined) {
    fail(
      'INVALID_ARGS',
      "`inputProjectId` is not a field of a Remote Run order — the artifact's project is the Remote Run's project (`projectId`)",
    );
  }
  if (input.timeoutMinutes !== undefined && (typeof input.timeoutMinutes !== 'number' || !Number.isFinite(input.timeoutMinutes))) {
    fail('INVALID_ARGS', '`timeoutMinutes` must be a number');
  }
  if (input.fromRunId !== undefined) {
    const extra = (['workflow', 'artifact', 'settings', 'projectId', 'new'] as const).filter((k) => input[k] !== undefined);
    if (input.instruction !== undefined && (typeof input.instruction !== 'string' || runnerMarkerIn(input.instruction) !== undefined)) {
      fail('INVALID_ARGS', `\`instruction\` must be a string without ${MARKERS_TEXT} — the runner substitutes it in the order's command`);
    }
    if (extra.length > 0) {
      fail(
        'INVALID_ARGS',
        `\`fromRunId\` takes the workflow, the artifact, the project and the settings from the parent — not together with ${extra.map((k) => `\`${k}\``).join(', ')}`,
      );
    }
  } else {
    if (input.instruction !== undefined) fail('INVALID_ARGS', '`instruction` is only for a continuation — pass it with `fromRunId`');
    for (const field of ['workflow', 'artifact'] as const) {
      const value = input[field];
      if (typeof value !== 'string' || value.trim() === '') {
        fail('INVALID_ARGS', `\`${field}\` must be a non-empty string — a Remote Run takes a workflow and its input artifact`);
      }
    }
    // `4nq84ypu`, 2.2.30 `gwi3zty5`: the runner substitutes its markers also inside a longer string of `command`.
    if (runnerMarkerIn(input.artifact!) !== undefined) {
      fail('INVALID_ARGS', `the artifact must not contain ${MARKERS_TEXT} — the runner substitutes it in the order's command`);
    }
    if (input.new !== undefined && typeof input.new !== 'boolean') fail('INVALID_ARGS', '`new` must be a boolean');
    // 2.1.129 (`gwi3zty5`): the settings as `--set` strings; the marker in one is INVALID_ARGS.
    settings = orderSettings(input.settings);
    // Step 1 (`co15xdon`): the input resolution by M66, before the conditions and any registry row.
    // Any workflow of the registry is ordered the same way — the module tells none apart (`ffb3rhrs`).
    // 2.1.129: with the description and the marker of the Workflow project's latest release.
    task = await resolveOrderInput(deps, input.projectId ?? deps.projectId, input.workflow!, input.artifact!);
  }

  // Conditions (`e9ce6072`).
  const repo = await deps.git.probeRepo();
  // 2.1.111 (`e9ce6072`): a detected repository is the gate — `git.enabled` is none.
  if (!repo) fail('GIT_UNAVAILABLE', 'no git repository is detected for the project');
  const workspace = deps.workspace();
  if (workspace.home === undefined) {
    fail('RUN_WORKSPACE_WITHOUT_HOME', `workspace '${workspace.name}' has no home directory — a registry workspace cannot dispatch Runs`);
  }
  const home = await deps.git.workspaceHomePath(workspace.home!);
  if (home === null) fail('RUN_PROJECT_OUTSIDE_HOME', 'the project and the workspace home are not in one repository');
  const rootPath = repo!.rootPath;
  if (!rootPath) return fail('GIT_UNAVAILABLE', 'the project is not in a repository');
  // The workspace home's directory, for every read at the base sha.
  const homeAbs = path.join(rootPath, home === '.' ? '' : home!);

  const order =
    input.fromRunId !== undefined
      ? await prepareContinuation(deps, input, repo!, homeAbs, input.fromRunId)
      : await prepareOrder(deps, input, task!, settings, rootPath, workspace.name);

  // The one minimal c4s version against the recipe at the base sha (`kcxoa7qg` point 2).
  const recipeAbs = path.join(homeAbs, ENVIRONMENT_RECIPE_PATH);
  const pinned = checkRecipeVersion(await deps.git.showFile(order.baseSha, recipeAbs, repo!));
  // 2.2.47 (`kcxoa7qg` point 3, `xispdfof` step 6, `fdu51xri` step 7): with a known recipe the
  // versions of the project's config file and, on a continuation, of the run file, both at the base
  // sha, raise the bar — before the registry row and any `PUT`.
  if (pinned !== null) {
    const runProject = deps.projects().find((p) => p.id === order.projectId);
    if (runProject) {
      const configAbs = path.join(path.dirname(runProject.plansRoot), 'config.json');
      checkFileVersionBar(
        pinned,
        `the config file .claude4spec/config.json of project '${order.projectId}'`,
        await deps.git.showFile(order.baseSha, configAbs, repo!),
        CONFIG_VERSION_MIN_C4S,
      );
    }
    if (order.runFileAbs !== undefined) {
      checkFileVersionBar(
        pinned,
        `the run file ${path.basename(order.runFileAbs)} of the resumed workflow run`,
        await deps.git.showFile(order.baseSha, order.runFileAbs, repo!),
        RUN_FILE_VERSION_MIN_C4S,
      );
    }
  }

  // Step 7 (`jlgucjnq`): the trust export of the workspace home into `private`, verbatim and always.
  const trust = await trustOf(
    deps.trustExport?.() ?? EMPTY_TRUST_EXPORT,
    deps.projects().map((p) => p.id),
    (id) => deps.consentNeeds?.(id) ?? { plugins: false },
    () => deps.git.showFile(order.baseSha, path.join(homeAbs, WORKSPACE_DESCRIPTION), repo!),
  );

  // Step 9 (`lejky9ov`, `e9ce6072`): the closed shape — no key outside `RUN_REQUEST_KEYS`.
  const body: RunRequest = {
    repo: order.repoUrl,
    home: home!,
    baseSha: order.baseSha,
    command: order.command,
    task: order.task,
    private: trust.private,
    // `arzrwkiq` (2.1.116): a given value passes unchanged; without one no field — the host's default.
    ...(input.timeoutMinutes !== undefined ? { timeoutMinutes: input.timeoutMinutes } : {}),
    ...(order.continuation !== undefined ? { continuation: order.continuation } : {}),
  };

  // Registry — runId → hostId (and the parent of a continuation); the trust stays out of it (`jlgucjnq`).
  // 2.1.73 (`gsw1z1h3`): one INSERT also writes the calling thread with its project (never inherited
  // from the parent's row). 2.1.116 (`fdu51xri` step 9): for a continuation the project, the workflow
  // and the artifact come from the parent's `task` (steps 2 and 6), with the child's `resumeId`.
  // 2.1.116 (`gsw1z1h3`, `xispdfof` step 8): the plan and brief columns gave way to the task columns —
  // the order's `task` as it is (the workflow and the input artifact: kind, project, path), whatever
  // the workflow and the artifact kind; an order from a window has no thread.
  const { host } = order;
  const runId = (deps.newRunId ?? newRunId)();
  const registry = deps.registry();
  // 2.1.193 (`a7zq1uuk`): a continuation inherits the chain's orderer — on REST the thread pair of
  // the parent's row (none for a parent ordered from a window or restored from a record), on the
  // agent's channel the calling thread with its project.
  let threadId = input.threadId ?? null;
  let threadProjectId = threadId !== null ? deps.projectId : null;
  if (channelOf(input) === 'rest') {
    const inherited = order.continuation ? registry.threadOf(order.continuation.parentRunId) : null;
    threadId = inherited?.threadId ?? null;
    threadProjectId = inherited?.threadProjectId ?? null;
  }
  registry.insert({
    runId,
    hostId: host.hostId!,
    parentRunId: order.continuation?.parentRunId ?? null,
    threadId,
    threadProjectId,
    ...remoteRunTaskColumns(order.task),
    // 2.2.30 (`ewyyt9a2`): whether the order's argv carries `--progress-file {{progressFile}}`.
    progressRequested: order.progress ? 1 : 0,
  });
  const result: RunRemoteResult = {
    runId,
    host: { id: host.id, name: host.name },
    ...(trust.warnings.length > 0 ? { warnings: trust.warnings } : {}),
  };

  // PUT — once; this operation never retries it.
  const outcome = await (deps.putRun ?? putRunOverHttp)({ url: host.url, token: host.token! }, runId, body);
  if (outcome.kind === 'accepted') return result;
  if (outcome.kind === 'network') return { ...result, unconfirmed: true };

  const { status, error } = outcome;
  if (status >= 400 && status < 500) registry.delete(runId);
  const message = error.message ?? `runner host answered HTTP ${status}${error.code ? ` ${error.code}` : ''}`;
  if (error.code === 'invalid_request') {
    return fail('RUN_REJECTED', message, undefined, error.field !== null ? { field: error.field } : undefined);
  }
  if (error.code === 'conflict') {
    // A fresh runId never names a known Run, so this is the master's own fault; never retried with this runId.
    return fail('RUN_INTERNAL', `runner host reports a conflict for the new runId ${runId}: ${message}`);
  }
  return fail(mapRunnerApiCode(error.code), message);
}

/**
 * 2.1.116 (`ffb3rhrs`, `e9ce6072`): the artifact's file of a resolved input —
 * the Remote Run's project in the workspace (else `RUN_PROJECT_NOT_FOUND`;
 * 2.1.121: it is also the artifact's project), the file in the root of the artifact's kind in the
 * artifact's project (else `WORKFLOW_INPUT_INVALID`, ASSUMPTION:dev-11602: an
 * artifact whose file is not there is an input the master cannot publish, so it
 * is refused as one the engine does not resolve), and the paths of both the
 * Remote Run's project and the file relative to the repository root (outside
 * the repository of the workspace home: `RUN_PROJECT_OUTSIDE_HOME`, before any
 * registry row — the file would not be in the clone).
 */
function artifactFileOf(
  projects: ReturnType<RunRemoteDeps['projects']>,
  task: ResolvedOrderInput,
  rootPath: string,
  workspaceName: string,
): { repoPath: string } {
  const project =
    projects.find((p) => p.id === task.projectId) ??
    fail(
      'RUN_PROJECT_NOT_FOUND',
      `project '${task.projectId}' is not in workspace '${workspaceName}'`,
      'pass the `id` of a project of the workspace as `projectId`, or omit it for the current project',
    );
  // 2.1.121 (`ffb3rhrs`): the artifact lies in the Remote Run's project.
  const artifactProject = project;
  const repoRoot = realpathOrSelf(rootPath);
  // The Remote Run's project: its directory holds `.claude4spec/plans/`.
  if (relativeInside(repoRoot, realpathOrSelf(path.dirname(path.dirname(project.plansRoot)))) === null) {
    fail('RUN_PROJECT_OUTSIDE_HOME', `project '${project.id}' is not in the repository of the workspace home`);
  }
  const rootDir = artifactRootOf(artifactProject, task.artifact.kind);
  const fileAbs = path.join(rootDir, task.artifact.path);
  // Realpaths on both sides: a symlink inside the root that points outside it is refused.
  const found =
    relativeInside(realpathOrSelf(rootDir), realpathOrSelf(fileAbs)) !== null && fs.existsSync(fileAbs) && fs.statSync(fileAbs).isFile();
  if (!found) {
    fail(
      'WORKFLOW_INPUT_INVALID',
      `${task.artifact.kind} '${task.artifact.path}' not found in project '${task.artifact.projectId}'`,
      `name an existing ${task.artifact.kind} of project '${task.artifact.projectId}' as \`artifact\``,
    );
  }
  const repoPath = relativeInside(repoRoot, realpathOrSelf(fileAbs));
  if (repoPath === null) {
    return fail('RUN_PROJECT_OUTSIDE_HOME', `the ${task.artifact.kind} '${task.artifact.path}' is not in the repository of the workspace home`);
  }
  return { repoPath };
}

/**
 * `co15xdon` steps 2–4 and `xispdfof` step 5 of an order without a parent: the
 * project and the artifact's file of the resolved input, the host, the start
 * commit of the whole project of the run (2.1.121) and the push of the current
 * branch, the path on
 * the upstream (the base sha and the cleared remote; no refusal gate) and the
 * input. One path for every workflow and every artifact kind.
 */
async function prepareOrder(
  deps: RunRemoteDeps,
  input: RunRemoteInput,
  task: ResolvedOrderInput,
  settings: Record<string, string> | undefined,
  rootPath: string,
  workspaceName: string,
): Promise<PreparedOrder> {
  // The projects and the file, before anything leaves the machine: the file is what steps 3–4
  // publish and check (ASSUMPTION:dev-5501, kept: step 5 — the order's `projectId` — is checked
  // here, with the artifact's project).
  const { repoPath } = artifactFileOf(deps.projects(), task, rootPath, workspaceName);
  // 2.1.129 (`co15xdon` step 1, `e9ce6072`): the Workflow project lies in the repository of the
  // workspace home, or the engine on the host could not read its description from the marker's
  // tree — before the host selection and the start commit.
  const workflowProjectEntry = deps.projects().find((p) => p.id === task.workflow);
  if (
    workflowProjectEntry &&
    relativeInside(realpathOrSelf(rootPath), realpathOrSelf(path.dirname(path.dirname(workflowProjectEntry.plansRoot)))) === null
  ) {
    fail('RUN_PROJECT_OUTSIDE_HOME', `Workflow project '${task.workflow}' is not in the repository of the workspace home`);
  }
  const { projectId, artifact } = task;

  // 2. Host.
  const host = selectHost(deps.hosts(), input.host);

  // 3. 2.1.121 (`co15xdon`): the start commit of the run — the whole project, by M28
  // `commitProject` (`av612dpe`), with the start trailers of M66 `g7e2ozoz` — then the push of
  // the current branch (M28 `qq85qs6g`), before any registry row. An uncommitted artifact is no
  // refusal: the start commit takes it. A refusal of the push leaves the start commit in history.
  const what = `${artifact.kind} file '${repoPath}'`;
  // 2.1.122 (`co15xdon` step 3, M66 `1rjdg8u6`): the run's id by the same rule of a new run's id
  // as the local start — the input's file name without its extension, and with `new` the first
  // free `-2`, `-3` among the project's run files — so the start trailers name the run the runner's
  // `c4s run-workflow` (with `--new` when `new`) then executes.
  const runId = startRunIdOf(deps, projectId, artifact, input.new === true);
  const trailers: Record<string, string> = { [TRAILER_WORKFLOW_RUN]: runId, [TRAILER_STEP]: STEP_START };
  // The project of the run (`projectId`), not necessarily the thread's: its own `commitProject`.
  // ASSUMPTION:dev-12101 — a project without a git service in this process (its context not built)
  // cannot be committed as a whole, so the order is refused like a failed commit, before the push.
  const committer = projectId === deps.projectId ? deps.git : (deps.projectGit?.(projectId) ?? null);
  if (committer === null) {
    fail(
      'RUN_PUBLISH_FAILED',
      `the start commit of project '${projectId}' cannot be made: the project is not open in this process`,
      'open the project once, then order the Remote Run again',
    );
  }
  await startCommitRefusal(
    deps.git,
    await committer!.commitProject({ subject: `${task.workflow}: start ${artifact.path}`, trailers }),
    `the start commit of ${what}`,
  );
  await publishRefusal(deps.git, await deps.git.publishBranch(), `pushing the current branch with ${what}`);

  // 4. The path on the upstream — the base sha and the cleared remote (`co15xdon`). No refusal
  // gate: `path-dirty` and `path-differs` are no refusal (the file is on the upstream by
  // construction of step 3), the base is then the upstream tip the check just fetched.
  const upstream = await deps.git.checkPathOnUpstream(repoPath);
  let base: { remote: string; tipSha: string };
  if (upstream.status === 'on-upstream') {
    base = { remote: upstream.remote, tipSha: upstream.tipSha };
  } else if (upstream.status === 'path-dirty' || upstream.status === 'path-differs') {
    const tip = await deps.git.upstreamTip();
    if (tip.status === 'ok') base = { remote: tip.remote, tipSha: tip.tipSha };
    else if (tip.status === 'error') return fail('RUN_INTERNAL', `reading the upstream of the current branch failed: ${tip.message}`);
    else return upstreamRefusal(deps.git, tip, what);
  } else {
    return upstreamRefusal(deps.git, upstream, what);
  }
  // 4. 2.1.129 (`co15xdon`): the gate is the release marker of step 1 — a clone of the base would
  // not hold the tree the engine reads the description from.
  if (!(await deps.git.isAncestor(task.releaseSha, base.tipSha))) {
    return fail(
      'RUN_WORKFLOW_RELEASE_NOT_PUSHED',
      `the marker ${task.releaseSha}${task.release ? ` of release ${task.release}` : ''} of Workflow project '${task.workflow}' is not an ancestor of the base sha ${base.tipSha}`,
      'push the branch that holds the release of the Workflow project, then order the Remote Run again',
    );
  }

  // 5. The order's `task` and `command` (`4nq84ypu`): the Remote Run's project, the workflow and the
  // artifact as resolved (its path relative to the root of its kind) — the master recomputes nothing;
  // the argv names the artifact as the caller gave it (2.1.121: in the project of `--project`).
  // 2.2.30 (`4lg02grk`): `--progress-file {{progressFile}}` only to a host offering `run-progress`.
  const progress = host.capabilities.includes(RUN_PROGRESS_CAPABILITY);
  return {
    host,
    repoUrl: base.remote,
    baseSha: base.tipSha,
    projectId,
    task: remoteRunTaskOf(projectId, task.workflow, artifact),
    command: firstOrderCommand({
      workflow: task.workflow,
      artifact: input.artifact!,
      releaseSha: task.releaseSha,
      ...(settings !== undefined ? { settings } : {}),
      ...(input.new === true ? { new: true } : {}),
      projectId,
      progress,
    }),
    progress,
  };
}

/**
 * `fdu51xri` steps 1–6 of a continuation: `fetch()`, the parent, the base sha
 * (the tip of the parent's local result ref), the host, the push of the current
 * branch (2.1.109, `0105vx9s`) — no publication of the artifact and no path
 * check on the upstream — the artifact's file of the parent's `task` read at
 * the base sha, the project of the parent's `task`; the child's task and the
 * continuation's argv (2.1.116, `1ebjftvg`). The module tells no workflow and
 * no artifact kind apart (`ffb3rhrs`).
 */
async function prepareContinuation(
  deps: RunRemoteDeps,
  input: RunRemoteInput,
  repo: GitRepoRoot,
  homeAbs: string,
  parentRunId: string,
): Promise<PreparedOrder> {
  // 1. A fetch that fails (busy, network, no upstream) is no refusal (2.1.69):
  // the parent is recognized from the local refs, as `get_run` reads them.
  // 2.1.111 (`fdu51xri` step 2): only `skipped` without a detected repository refuses
  // (`GIT_UNAVAILABLE`); `skipped` on HEAD without a named branch does not.
  const fetched = await deps.git.fetch();
  if (fetched.status === 'skipped' && (await deps.git.probeRepo()) === null) {
    fail('GIT_UNAVAILABLE', 'no git repository is detected for the project');
  }
  // 2–3. The parent and the base sha.
  const channel = channelOf(input);
  const parent = await recognizeParent(deps, repo, homeAbs, parentRunId, input.instruction, channel);
  // 4. The host.
  const host = selectContinuationHost(deps.hosts(), input.host, parent.hostId);
  // 2.1.109 (`0105vx9s`): the push of the current branch without a commit, mapped as step 3 of an
  // order; a rejected push refuses before the registry row. The base stays the parent's tip.
  await publishRefusal(deps.git, await deps.git.publishBranch(), 'pushing the current branch');
  // 5. The order's `repo` is the cleared remote of the current branch's upstream, as for any
  // order (M28 `xp56ebqc`) — without a fetch or a path check; no upstream is RUN_NO_UPSTREAM.
  // A `repo` outside the host's gateway repositories is the runner's synchronous rejection
  // with the field `repo` — RUN_REJECTED, mapped at the `PUT` like any order's.
  const upstream = await deps.git.upstreamRemoteUrl();
  if (upstream.status === 'skipped') await skippedRefusal(deps.git);
  if (upstream.status === 'no-upstream') fail('RUN_NO_UPSTREAM', 'the current branch has no upstream');
  // 5. The artifact's project of the parent's `task` names the directory the artifact is read in
  // (ASSUMPTION:dev-11604: outside the workspace it is RUN_PROJECT_NOT_FOUND, as the Remote Run's
  // project of step 6 — there is no root to read the artifact in).
  const { task } = parent;
  const projects = deps.projects();
  const artifactProject = projects.find((p) => p.id === task.artifact.projectId);
  if (!artifactProject) {
    fail(
      'RUN_PROJECT_NOT_FOUND',
      `artifact project '${task.artifact.projectId}' of the parent Remote Run '${parentRunId}' is not in this workspace`,
    );
  }
  // 5. No publication: the artifact's file of the parent's `task` is read at the base sha (`0105vx9s`) —
  // with the changes the parent brought in (M56 `zafy2bde`); a plan there may carry `applied: true` — no
  // refusal: only its presence is checked. M55 itself never marks a plan (`1la4achf`).
  const rootDir = artifactRootOf(artifactProject!, task.artifact.kind);
  const fileAbs = path.join(rootDir, task.artifact.path);
  const inside = relativeInside(rootDir, fileAbs) !== null && fileAbs !== rootDir;
  if (!inside || (await deps.git.showFile(parent.tipSha, fileAbs, repo)) === null) {
    fail(
      'RUN_PARENT_ARTIFACT_MISSING',
      `${task.artifact.kind} '${task.artifact.path}' of project '${task.artifact.projectId}', the artifact of the parent Remote Run '${parentRunId}', is not in its result (${parent.tipSha})`,
      'order a new Remote Run with `workflow` and `artifact`',
    );
  }
  // 6. The Remote Run's project of the parent's `task`.
  if (!projects.some((p) => p.id === task.projectId)) {
    fail('RUN_PROJECT_NOT_FOUND', `project '${task.projectId}' of the parent Remote Run '${parentRunId}' is not in this workspace`);
  }
  // 2.1.116 (`1ebjftvg`, `ffb3rhrs`): the child's task copies the parent's `projectId`, `workflow` and
  // `artifact` and adds `resumeId`; `command` resumes the parent's workflow run by its `id`, with a
  // non-empty `instruction` as the answer. `continuation` is only `{ parentRunId }` (`e9ce6072`).
  const continuation: RunContinuation = { parentRunId };
  // 2.2.30 (`1ebjftvg`, `4lg02grk`): `--progress-file {{progressFile}}` only to a host offering `run-progress`.
  const progress = host.capabilities.includes(RUN_PROGRESS_CAPABILITY);
  // 2.2.47 (`kcxoa7qg` point 3, coupling M55 → M66): the run file `<resumeId>.json` of the resumed
  // run, in the `workflow-runs` root of the Remote Run's project (the rule of `startRunIdOf`).
  const runProject = projects.find((p) => p.id === task.projectId)!;
  const runsDir = runProject.workflowRunsRoot ?? path.join(path.dirname(runProject.plansRoot), 'workflow-runs');
  const runFileAbs = path.join(runsDir, `${parent.resumeId}.json`);
  return {
    ...(relativeInside(runsDir, runFileAbs) !== null ? { runFileAbs } : {}),
    host,
    repoUrl: (upstream as { status: 'ok'; remote: string }).remote,
    baseSha: parent.tipSha,
    projectId: task.projectId,
    task: remoteRunTaskOf(task.projectId, task.workflow, task.artifact, parent.resumeId),
    command: continuationCommand({
      resumeId: parent.resumeId,
      ...(input.instruction !== undefined ? { instruction: input.instruction } : {}),
      projectId: task.projectId,
      answeredBy: channel === 'rest' ? 'user' : 'agent',
      progress,
    }),
    progress,
    continuation,
  };
}

/**
 * The M54 in-process read of every host (`43dazlrg`), with the name each is
 * shown under (its label, else the host's own name from the binding). Sends
 * nothing to any host.
 */
export function runHostsFromSupervisor(supervisor: {
  readHosts(): Array<Omit<RunRemoteHost, 'name'>>;
  list(): Array<{ record: { id: string; label?: string; binding: { hostName: string } | null } }>;
}): RunRemoteHost[] {
  const names = new Map(supervisor.list().map(({ record }) => [record.id, record.label ?? record.binding?.hostName ?? null]));
  return supervisor.readHosts().map((h) => ({ ...h, name: names.get(h.id) ?? null }));
}

