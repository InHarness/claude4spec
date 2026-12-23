import path from 'node:path';
import matter from 'gray-matter';
import type { GitShadow } from '../../shared/git.js';
import { isPlanArtifactKind } from '../../shared/runs.js';
import type { GitRepoRoot } from '../services/git.js';
import { homeRunsDir } from '../workspace/home-workspace.js';
import {
  EMPTY_REMOTE_RUN_TASK_COLUMNS,
  readRemoteRunTask,
  type RemoteRunOutcomeRow,
  type RemoteRunRegistry,
  type RemoteRunTaskColumns,
} from './remote-run-registry.js';
import type { RunRemoteHost } from './run-remote.js';
import { RUN_ID_PATTERN } from './run-id.js';
import { RUN_RECORD_FILE } from './run-record-proposals.js';
import {
  cancelRunOverHttp,
  getRunOverHttp,
  mapRunnerApiCode,
  type RunnerRunCall,
  type RunnerRunOutcome,
} from './runner-runs-client.js';

/**
 * M55 — `get_run` (spec-operation `get-run`) and `cancel_run` (spec-operation
 * `cancel-run`): read and cancel a Run ordered earlier with `run_remote`.
 *
 * Both take the host from the Runs registry (`gsw1z1h3`) and ask it
 * (`c4s-runner` endpoints `get-runs-run-id`, `post-runs-run-id-cancel`). The
 * runner's answer is mapped by the shared table of `veec5qxa`
 * (`mapRunnerApiCode`), except for the three situations that lead to the path
 * to the record in git (`g9939pj0`): `404 run_not_found`, `404 not_found`
 * (a host that lost `runs`) and no registry row. On that path the operation
 * runs `fetch()`, reads the Run record (`<home>/.claude4spec/runs/<runId>/run.json`,
 * `c4s-runner` dto `run-record`) from the result ref or, after the shadow was
 * accepted, from HEAD, answers from it and restores the registry row from the
 * record's `hostId`. Without a record it refuses — `RUN_UNTRACEABLE`,
 * `RUN_HOST_WITHOUT_RUNS` or `RUN_UNKNOWN` — and the wording says that a
 * missing record does not mean the Run never existed.
 *
 * The answer is concise and carries no logs: state, outcome, reason, handoff
 * and `resultRef`, as the runner (or the record) gives them, never rewritten.
 * An unknown reason is reported as the general outcome (`h6qxem12`). A state
 * this master does not know is reported verbatim, marked `stateUnknown`, with
 * no separate branch (`d8r8kkrd`).
 *
 * `get_run` reads the shadow `<runId>/work` (`zozdbd1a`) only when the
 * runner's answer carries `resultSha`: `fetch()`, then the ONE shadow list of
 * the repository (2.1.121, M28 `dadc3w49`, `88mvpxhp`) — common to every
 * project of the repository, read without going over the projects. The
 * shadow is `visible` when it is on that list, else not, with the list's
 * filter condition that rejected it; the project's type plays no part (M55
 * `x3t8r0bg`: a Remote Run's result is a shadow in every type of project).
 *
 * 2.1.68: `get_run` also gives `resultSha` and `parentRunId` as the runner
 * (or the record) gives them, a superseded shadow with `supersededBy` (the
 * children's runIds) and no plan hint for it; hints for the parent reasons.
 * 2.1.69: hints for `environment-failed` and `reserved-subject`; the latter
 * is a known reason, so it goes verbatim, not as the general outcome.
 * 2.1.109: hints for `no-handoff` and `handoff-invalid` — with a command
 * definition (`komenda`) the process writes the handoff, not a model turn.
 * 2.1.110 (M55 `0e8792bl`, `get-run` `zachowanie`): the handoff carries no
 * plan proposals any more — a `planProposals` field of the runner's handoff is
 * ignored — and the plan-marking hint is given only when the shadow did not
 * carry the input plan's flag of execution (`applied: true`).
 * Neither operation deletes a shadow ref (`1la4achf`): the automatic
 * retention of `refs/runs/<runId>/*` belongs to the master, which today
 * performs none — the protective rule of `28fe18e4` (never a ref of an
 * unaccepted continuation chain, nor of a parent whose child is unfinished or
 * unaccepted) binds any automatic deletion that comes later. 2.1.97: a human
 * rejecting a shadow (M56 `reject_shadow`) is outside that rule — it deletes
 * the refs of the rejected chain on the human's decision.
 *
 * 2.1.116 (M55 `d8r8kkrd`, `361n2mqb`, `j8svkkoq`): the workflow and the
 * artifact of a Remote Run come from the `task` of its record (or of the
 * runner's `run`, which echoes it) by the one reading rule
 * {@link readRemoteRunTask}. A record without a readable `task` restores a
 * row with empty workflow and artifact columns, and `get_run` then refuses
 * `RUN_RECORD_UNREADABLE` — as it does for a `run` answer it cannot read.
 * The answer carries `stopSignal` (`deadline` / `cancel`) and, for a `failed`
 * report, the report's `code` and `message`. The reason table gains
 * `prepare-failed` and `handoff-failed` and loses `c4s-failed` and
 * `trust-path-mismatch`.
 */

export type RunReadErrorCode =
  | 'RUN_UNKNOWN'
  | 'RUN_UNTRACEABLE'
  | 'RUN_RECORD_UNREADABLE'
  | 'RUN_HOST_WITHOUT_RUNS'
  | 'RUN_HOST_NOT_FOUND'
  | 'RUN_HOST_PROTOCOL_MISMATCH'
  | 'RUN_HOST_UNAUTHENTICATED'
  | 'RUN_HOST_ERROR'
  | 'RUN_HOST_UNREACHABLE'
  | 'GIT_UNAVAILABLE'
  /** 2.1.193 (`list-runs` „Rekord bez czekania na sieć”): only `list_runs` gives it, as a row's `readError`. */
  | 'RUN_RECORD_PENDING';

/**
 * `kodyBledow` of `get-run`, in the record's order. 2.1.116: `RUN_RECORD_UNREADABLE`
 * — a `run` answer or a record (one without `task` included) the master cannot read.
 */
export const GET_RUN_ERROR_CODES: readonly RunReadErrorCode[] = [
  'RUN_UNKNOWN',
  'RUN_UNTRACEABLE',
  'RUN_RECORD_UNREADABLE',
  'RUN_HOST_WITHOUT_RUNS',
  'RUN_HOST_NOT_FOUND',
  'RUN_HOST_UNAUTHENTICATED',
  'RUN_HOST_ERROR',
  'RUN_HOST_UNREACHABLE',
  'GIT_UNAVAILABLE',
];

/**
 * `kodyBledow` of `cancel-run`, in the record's order (`cancel_run` answers from any record, readable task or not).
 * 2.1.116 (`g9939pj0`): `RUN_HOST_PROTOCOL_MISMATCH` — the Remote Run's host has the status `protocol-mismatch`.
 */
export const RUN_READ_ERROR_CODES: readonly RunReadErrorCode[] = [
  'RUN_UNKNOWN',
  'RUN_UNTRACEABLE',
  'RUN_HOST_WITHOUT_RUNS',
  'RUN_HOST_NOT_FOUND',
  'RUN_HOST_PROTOCOL_MISMATCH',
  'RUN_HOST_UNAUTHENTICATED',
  'RUN_HOST_ERROR',
  'RUN_HOST_UNREACHABLE',
  'GIT_UNAVAILABLE',
];

export class RunReadError extends Error {
  constructor(
    readonly code: RunReadErrorCode,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'RunReadError';
  }
}

/** The refusal wordings of `get-run` (`zachowanie`), shared by `cancel-run`. */
/** 2.1.158 (`get-run` `zachowanie`): the refusal also says the master stored no final state. */
export const RUN_UNTRACEABLE_MESSAGE =
  'Runner już nie zna tego Remote Runu, Remote Run nie zostawił wyniku w gicie, a master nie zapamiętał jego stanu końcowego. Mógł zostać anulowany, przerwany albo odrzucony w przygotowaniu. Mógł też skończyć się awarią środowiska albo odrzuconym pushem. Host mógł go również usunąć po okresie retencji.';
export const RUN_UNKNOWN_MESSAGE = 'Master nie zna hosta tego Runu, a w gicie nie ma jego rekordu.';
/** 2.1.116 (`j8svkkoq`, `get-run` `zachowanie`): the refusal of a record or a `run` answer the master cannot read. */
export const RUN_RECORD_UNREADABLE_MESSAGE =
  'Master nie umie odczytać danych tego Remote Runu: rekord albo odpowiedź hosta nie niesie czytelnego zadania (`task`) w kształcie, który master obsługuje.';
export const RUN_HOST_WITHOUT_RUNS_MESSAGE =
  'Host tego Runu nie ma już API Runów (np. po restarcie bez Dockera), a Run nie zostawił wyniku w gicie. Brak rekordu nie znaczy, że Runu nie było: mógł zostać anulowany, przerwany albo odrzucony w przygotowaniu, skończyć się awarią środowiska albo odrzuconym pushem.';

/** `c4s-runner` dto `run`, field `reason`: the reasons this master knows (`h6qxem12`). */
export const KNOWN_RUN_REASONS: ReadonlySet<string> = new Set([
  'base-not-found',
  'workspace-not-found',
  'workspace-invalid',
  'plan-not-found',
  'project-not-found',
  'trust-path-mismatch',
  'recipe-not-found',
  'recipe-invalid',
  'prepare-failed',
  'c4s-failed',
  'environment-failed',
  'no-handoff',
  'handoff-invalid',
  'agent-failed',
  'recipe-modified',
  'push-rejected',
  // 2.1.68 — the reasons of a continuation's parent (`c4s-runner` M07 #h6qxem12, #i6rgoy6k).
  'parent-not-found',
  'parent-mismatch',
  'parent-recipe-modified',
  // 2.1.69 — a commit of the Run's agent took the subject reserved for the record commit (M55 `361n2mqb`).
  'reserved-subject',
  'timeout',
  'runner-restart',
  // 2.1.116 — the run ended with a `failed` report (M55 `361n2mqb`, M66 `6eai970x`).
  'handoff-failed',
]);

/**
 * M55 `361n2mqb`: the master's hint for the reasons of the table — the two
 * whose cause lies on the c4s side, 2.1.68 the three of a continuation's
 * parent and, 2.1.69, `environment-failed` (a failure of the Run's environment
 * on the host) and `reserved-subject` (a commit with the subject reserved for
 * the record commit); 2.1.109 `no-handoff` (the Run left no report) and
 * `handoff-invalid` (the report does not match the handoff format), whose cause
 * with a command definition lies in the process. The reason itself goes verbatim; the hint stands next to
 * it (`reasonHint`, mcp-tool `run-tools-get-run` `returns`); the row carries
 * only the master's hint, the reason's meaning stays with the runner. A reason
 * outside this table goes without a hint.
 */
export const RUN_REASON_HINTS: Readonly<Record<string, string>> = {
  // 2.1.116 (`361n2mqb`): `c4s-failed` and `trust-path-mismatch` left the table; `prepare-failed` joined it.
  'prepare-failed':
    "The machine did not meet the readiness conditions; the cause is in the Remote Run's log with the host's operator, the master does not carry it. Order the Remote Run again with a new runId once the environment recipe or the repository is fixed.",
  'parent-not-found':
    'This parent cannot be continued; order a new Run from the upstream, or a continuation of another Run of the chain.',
  'parent-mismatch':
    'Order the continuation again, with a new runId; if the refusal repeats, order a new Run from the upstream.',
  'parent-recipe-modified': 'The parent changed the environment recipe; order a new Run from the upstream.',
  'environment-failed':
    "The Run's environment failed on the host; the cause is in the Run's log with the host's operator. Order the Run again with a new runId once the failure was transient or the operator has fixed it.",
  // 2.1.116 (`361n2mqb`): the report is written by `run-workflow`; its `failed` code and message go beside the reason.
  'handoff-failed':
    "The run ended with a `failed` report; its cause is given by the report's code and message, reported beside the reason.",
  'no-handoff':
    "The Remote Run left no result file; `run-workflow` writes it, so the cause is in the Remote Run's log with the host's operator. Also check the recipe's `c4sVersion` against the minimal c4s version.",
  'handoff-invalid':
    "The result file does not match the handoff format or carries the value of the model secret; check the recipe's `c4sVersion` against the minimal c4s version.",
  'reserved-subject':
    "The Remote Run made a commit with the subject reserved for the record commit, so it left no result; check the recipe's `c4sVersion` and the process that made the commit before ordering it again with a new runId.",
};

/**
 * `c4s-runner` dto `run`, field `state`: the states this master knows. A state
 * outside this set is reported verbatim and marked `stateUnknown: true`
 * (`d8r8kkrd`, `get-run` `zachowanie`) — no separate branch: the shadow is
 * still read by `resultSha` alone (`zozdbd1a`).
 * ASSUMPTION:dev-5502 — the set and the marker's name are not in the specification.
 */
export const KNOWN_RUN_STATES: ReadonlySet<string> = new Set(['queued', 'preparing', 'running', 'finished']);

/**
 * The record file of a Run (`c4s-runner` dto `run-record`) — kept in
 * run-record-proposals.ts, shared with the shadow comparison and the shadow list.
 */
export { RUN_RECORD_FILE } from './run-record-proposals.js';

/**
 * The Run's handoff as `get_run` reports it. 2.1.110 (M55 `0e8792bl`): no
 * `planProposals` — the field is gone from the contract, and one a runner
 * still sends is not reported.
 */
export interface RunHandoff {
  summary: string;
  decisions: string[];
  conflicts: string[];
  commits: string[];
  /**
   * 2.1.124 (mcp-tool `run-tools-get-run` `returns`, M66 `6eai970x`): the state of the
   * workflow run at the loop's exit, as the report gives it; absent when the report has none.
   */
  runState?: string;
}

/**
 * 2.1.116 (`get-run` `zachowanie`, M66 `6eai970x`): the handoff as `get_run`
 * reports it — for a report with `outcome: failed` also its `code` and
 * `message`, as the report gives them.
 */
export interface RunHandoffView extends RunHandoff {
  runState?: string;
  code?: string;
  message?: string;
}

/** The Run as both operations report it — no logs, no other runner field. */
export interface RunView {
  runId: string;
  /** Where the answer comes from: the runner host or the Run record in git. */
  source: 'host' | 'record';
  /** The runner's state, verbatim — also one this master does not know. */
  state: string;
  /** Present (`true`) only when `state` is not one of `KNOWN_RUN_STATES`: unknown to this master. */
  stateUnknown?: true;
  outcome?: string;
  /** Absent when the runner gave none, or gave one this master does not know (the general outcome). */
  reason?: string;
  /** The master's hint to `reason` (`361n2mqb`, {@link RUN_REASON_HINTS}); present only for a reason of that table. */
  reasonHint?: string;
  /** 2.1.116 (`d8r8kkrd`): what stopped the run — `deadline` or `cancel`, verbatim; absent when no signal went. */
  stopSignal?: string;
  handoff?: RunHandoffView;
  resultRef?: string;
}

/** 2.1.68 (`get-run` `zachowanie`): the Run's lineage and result as `get_run` reports them. */
export interface RunLineage {
  /** The runner's `resultSha` (`c4s-runner` dto `run`), verbatim; absent when the runner gave none. */
  resultSha?: string;
  /** The direct parent of a continuation Run — the runner's or the record's `parentRunId`; absent otherwise. */
  parentRunId?: string;
}

export interface RunShadowView {
  /** `<runId>/work`. */
  id: string;
  /**
   * 2.1.121 (mcp-tool `run-tools-get-run`): the shadow is on the repository's
   * one shadow list — reviewed on the workspace Shadows screen.
   */
  visible: boolean;
  /** When not visible and not accepted: the shadow-list filter condition that rejected it. */
  filter?: string;
  /** The shadow's tip is an ancestor of HEAD. */
  accepted: boolean;
  /** The result ref is not in the local repository even after `fetch()`. */
  refMissing?: true;
  /**
   * 2.1.68 (`zozdbd1a`, M28 `dadc3w49`): present only on a superseded shadow —
   * the runIds of the continuations that superseded it (`/work` cut off).
   */
  supersededBy?: string[];
}

export interface GetRunResult extends RunView, RunLineage {
  /** `null` when the Run left no result (`resultSha` absent) — the shadow is not read then. */
  shadow: RunShadowView | null;
  /**
   * The plan-marking hint (outcome `done`, the shadow accepted and not superseded, and — 2.1.110 —
   * the shadow did not carry the input plan's flag of execution); the operation marks nothing.
   */
  hint: string | null;
}

export type CancelRunResult = RunView;

/** The M28 primitives over the repository of the workspace home. */
export interface RunReadGit {
  probeRepo(): Promise<GitRepoRoot | null>;
  fetch(): Promise<{ status: string }>;
  /** With `precomputed` the repository already probed by the caller is used and `detect()` does not run. */
  workspaceHomePath(home: string, precomputed?: GitRepoRoot): Promise<string | null>;
  showFile(sha: string, absPath: string, precomputed?: GitRepoRoot): Promise<string | null>;
  /** With `precomputed` the repository already probed by the caller is used and `detect()` does not run. */
  isAncestorOfHead(sha: string, precomputed?: GitRepoRoot): Promise<boolean>;
  /**
   * 2.1.121 (M28 `dadc3w49`, `88mvpxhp`): the ONE shadow list of this
   * repository — the release-flag roots and the plans roots of every project
   * of the repository; `null` without a repository. With `precomputed` the
   * repository already probed by the caller is used and it is not probed again.
   */
  listShadows(repoRoot?: string, precomputed?: GitRepoRoot): Promise<GitShadow[] | null>;
  /** M28 `resolveShadow`: the shadow with its common ancestor with HEAD, `null` without one. */
  resolveShadow(id: string): Promise<unknown | null>;
}

export interface RunReadDeps {
  /** The workspace of this process, read per call. */
  workspace(): { name: string; home?: string };
  git: RunReadGit;
  /** Every runner host of the workspace (M54 `43dazlrg`), read per call. */
  hosts(): RunRemoteHost[];
  /** The Runs registry; opened only in a workspace with a home. */
  registry(): RemoteRunRegistry;
  getRun?: RunnerRunCall;
  cancelRun?: RunnerRunCall;
  /**
   * 2.1.110 (`get-run` `zachowanie`): the ABSOLUTE path of the plan file `planPath` in the plans
   * directory of the workspace project `projectId`; `null` for a project this workspace does not
   * have. Without it the input plan's flag is not read and the hint goes as before 2.1.110.
   */
  planFile?(projectId: string, planPath: string): string | null;
}

export const PLAN_HINT =
  'The Run is done and its shadow is accepted: the plan can now be marked as applied. get_run does not mark it.';

/** Shadow-list filter conditions (M28 `dadc3w49`), as reported for the repository's one list. */
export const FILTER_NO_COMMON_ANCESTOR = 'no common ancestor with HEAD';
export const FILTER_NO_RELEASE_CHANGE = 'changes no release-flag root of a project of the repository';

const fail = (code: RunReadErrorCode, message: string, hint?: string): never => {
  throw new RunReadError(code, message, hint);
};

export type RecordTrigger = 'run_not_found' | 'not_found' | 'no-row';

export interface RunRecord {
  hostId: string;
  outcome: string;
  reason?: string;
  handoff?: RunHandoff;
  resultRef?: string;
  /** 2.1.116: the order's task (dto `remote-run-task`), read only by {@link readRemoteRunTask}. */
  task?: unknown;
  parentRunId?: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pickHandoff(v: unknown): RunHandoffView | undefined {
  if (!isObject(v) || typeof v.summary !== 'string') return undefined;
  const strings = (a: unknown): string[] => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []);
  // 2.1.110 (M55 `0e8792bl`): a `planProposals` field of the handoff is not reported.
  const handoff: RunHandoffView = {
    summary: v.summary,
    decisions: strings(v.decisions),
    conflicts: strings(v.conflicts),
    commits: strings(v.commits),
  };
  // 2.1.124 (mcp-tool `run-tools-get-run` `returns`): the report's `runState`, verbatim, when it gives one.
  if (typeof v.runState === 'string' && v.runState !== '') handoff.runState = v.runState;
  // 2.1.116 (`get-run` `zachowanie`): a `failed` report also gives its code and message.
  if (v.outcome === 'failed') {
    if (typeof v.code === 'string' && v.code !== '') handoff.code = v.code;
    if (typeof v.message === 'string' && v.message !== '') handoff.message = v.message;
  }
  return handoff;
}

/** `h6qxem12`: an unknown reason is reported as the general outcome — the reason is left out. */
function knownReason(v: unknown): string | undefined {
  return typeof v === 'string' && KNOWN_RUN_REASONS.has(v) ? v : undefined;
}

export function viewOf(runId: string, source: RunView['source'], fields: Record<string, unknown>, state: string): RunView {
  const view: RunView = { runId, source, state };
  if (!KNOWN_RUN_STATES.has(state)) view.stateUnknown = true;
  if (typeof fields.outcome === 'string') view.outcome = fields.outcome;
  const reason = knownReason(fields.reason);
  if (reason !== undefined) view.reason = reason;
  if (reason !== undefined && Object.hasOwn(RUN_REASON_HINTS, reason)) view.reasonHint = RUN_REASON_HINTS[reason];
  // 2.1.116 (`d8r8kkrd`): the stop signal as the source gives it; absent when no signal went.
  if (typeof fields.stopSignal === 'string' && fields.stopSignal !== '') view.stopSignal = fields.stopSignal;
  const handoff = pickHandoff(fields.handoff);
  if (handoff) view.handoff = handoff;
  if (typeof fields.resultRef === 'string') view.resultRef = fields.resultRef;
  return view;
}

/**
 * The one reader of a Run record (`c4s-runner` dto `run-record`), shared by
 * `get_run` / `cancel_run` here and by the parent recognition of a
 * continuation (`run-remote.ts`, `fdu51xri` step 2). A record is a JSON object
 * with a string `hostId`; anything else is no record.
 *
 * `requireOutcome` is the one place the two readers differ: `get_run` answers
 * from the record and needs its `outcome` (a record without one is no record
 * for it), while the parent recognition reads only `hostId`, `input` and
 * `reason` and has never required `outcome` — keeping it a parameter keeps
 * both acceptances exactly as they were.
 */
export interface RunRecordFields {
  hostId: string;
  [field: string]: unknown;
}

export function parseRunRecord(text: string | null, opts: { requireOutcome: boolean }): RunRecordFields | null {
  if (text === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(v) || typeof v.hostId !== 'string') return null;
  if (opts.requireOutcome && typeof v.outcome !== 'string') return null;
  return v as RunRecordFields;
}

/** `<homeAbs>/runs/<runId>/run.json` — where a Run record lives inside the workspace home. */
export function runRecordPath(homeAbs: string, runId: string): string {
  return path.join(homeRunsDir(homeAbs), runId, RUN_RECORD_FILE);
}

/** The record at revision `rev` (a ref name, a sha or `HEAD`), parsed by {@link parseRunRecord}. */
export async function readRunRecordAt(
  showFile: (rev: string, absPath: string, precomputed?: GitRepoRoot) => Promise<string | null>,
  rev: string,
  recordAbs: string,
  repo: GitRepoRoot | undefined,
  opts: { requireOutcome: boolean },
): Promise<RunRecordFields | null> {
  return parseRunRecord(await showFile(rev, recordAbs, repo), opts);
}

/** `get_run` / `cancel_run` answer from the record, so its `outcome` is required. */
async function readFinishedRecordAt(deps: RunReadDeps, rev: string, recordAbs: string, repo: GitRepoRoot): Promise<RunRecord | null> {
  return (await readRunRecordAt((r, a, p) => deps.git.showFile(r, a, p), rev, recordAbs, repo, { requireOutcome: true })) as RunRecord | null;
}

/** The registry row's `hostId` — `null` without a home (no workspace DB) or for a runId the runner would never accept. */
function registeredHost(deps: RunReadDeps, runId: string): string | null {
  if (!recordAddressable(deps, runId)) return null;
  return deps.registry().hostOf(runId);
}

export interface FoundRecord {
  record: RunRecord;
  /** Read from the result ref, or — the shadow accepted — from HEAD. */
  from: 'ref' | 'head';
}

/** A Run record has an address only with a home (workspace DB) and a runId the runner would accept. */
function recordAddressable(deps: RunReadDeps, runId: string): boolean {
  return deps.workspace().home !== undefined && RUN_ID_PATTERN.test(runId);
}

/**
 * What a caller already knows about the repository: the repository it probed (`repo`) and/or the
 * workspace home's place in it (`homeRel`, as `workspaceHomePath` gives it — `null` for a home
 * outside the repository). With either one the read does not run `detect()` again.
 */
export interface PrecomputedRepo {
  repo?: GitRepoRoot | null;
  homeRel?: string | null;
}

/** The workspace home's place in the repository: the given `homeRel`, else M28 `workspaceHomePath` (over `repo` when given). */
async function homeRelOf(deps: RunReadDeps, home: string, pre?: PrecomputedRepo): Promise<string | null> {
  if (pre?.homeRel !== undefined) return pre.homeRel;
  return pre?.repo ? deps.git.workspaceHomePath(home, pre.repo) : deps.git.workspaceHomePath(home);
}

/**
 * The absolute path of `<home>/runs/<runId>/run.json` in the repository at `rootPath`; `null` when it has none.
 * With `pre` the already probed repository or the ready `homeRel` is used instead of `detect()`.
 */
export async function recordFilePath(
  deps: RunReadDeps,
  rootPath: string | null | undefined,
  runId: string,
  pre?: PrecomputedRepo,
): Promise<string | null> {
  const home = deps.workspace().home;
  if (!rootPath || home === undefined || !recordAddressable(deps, runId)) return null;
  const homeRel = await homeRelOf(deps, home, pre);
  return homeRel === null ? null : runRecordPath(path.join(rootPath, homeRel), runId);
}

/**
 * The repository already probed (and fetched) by the caller: 2.1.124 (`list-runs`) runs ONE
 * `probeRepo()` / `fetch()` per call for all its rows, so the record path reuses it — and, when
 * given, the home's place in it (`homeRel`), so `workspaceHomePath` does not run per row.
 */
export interface FetchedRepo {
  repo: GitRepoRoot | null;
  homeRel?: string | null;
}

/** `g9939pj0` steps 1–2: `fetch()`, then the record from the result ref, else from HEAD. */
async function readRecord(deps: RunReadDeps, runId: string, fetched?: FetchedRepo): Promise<FoundRecord | null> {
  const repo = fetched ? fetched.repo : await deps.git.probeRepo();
  if (!repo) return fail('GIT_UNAVAILABLE', 'git is disabled or the project is not in a repository — the Run record cannot be read');
  if (!recordAddressable(deps, runId)) return null;
  // ASSUMPTION:dev-0007 — a fetch that fails (no upstream, busy, network) does not refuse: the record is read from the local refs.
  if (!fetched) await deps.git.fetch();
  // With `fetched` the caller's repository (and `homeRel`, when given) replace `detect()`; `get_run` / `cancel_run` read as before.
  const recordAbs = await recordFilePath(deps, repo.rootPath, runId, fetched ? { repo, homeRel: fetched.homeRel } : undefined);
  if (recordAbs === null) return null;
  const fromRef = await readFinishedRecordAt(deps, `refs/runs/${runId}/work`, recordAbs, repo);
  if (fromRef) return { record: fromRef, from: 'ref' };
  const fromHead = await readFinishedRecordAt(deps, 'HEAD', recordAbs, repo);
  return fromHead ? { record: fromHead, from: 'head' } : null;
}

/**
 * `g9939pj0` steps 2–3: answer from the record and restore the row, or refuse.
 * With `fetched` the repository is not probed and `fetch()` does not run again.
 */
export async function recordPath(deps: RunReadDeps, runId: string, trigger: RecordTrigger, fetched?: FetchedRepo): Promise<FoundRecord> {
  const found = await readRecord(deps, runId, fetched);
  if (!found) {
    if (trigger === 'run_not_found') return fail('RUN_UNTRACEABLE', RUN_UNTRACEABLE_MESSAGE);
    if (trigger === 'not_found') return fail('RUN_HOST_WITHOUT_RUNS', RUN_HOST_WITHOUT_RUNS_MESSAGE);
    return fail('RUN_UNKNOWN', RUN_UNKNOWN_MESSAGE);
  }
  const registry = deps.registry();
  if (registry.hostOf(runId) === null) {
    // 2.1.68 (`gsw1z1h3`): a row restored from the record takes `parent_run_id` from its `parentRunId`.
    // 2.1.73: and `project_id` / `plan_path` from the input of the Run's OWN record (also for a
    // continuation — never the parent's); the record knows no thread, so `thread_*` stay NULL.
    // 2.1.116 (`j8svkkoq`): the workflow and the artifact from the `task` of the OWN record, by the one
    // reading rule; a record without a readable task gives empty columns — never a refused restoration.
    registry.insert({
      runId,
      hostId: found.record.hostId,
      parentRunId: parentOf(found.record),
      threadId: null,
      threadProjectId: null,
      ...(readRemoteRunTask(found.record.task) ?? EMPTY_REMOTE_RUN_TASK_COLUMNS),
    });
  }
  return found;
}

/**
 * 2.1.158 (M55 `1da8v4m7`, `mvlrtwrl`): a final state remembered in
 * `remote_run_outcome`, as a read takes it — `fields` carries `outcome`,
 * `reason`, `stopSignal`, `handoff` (the report object), `resultSha` and the
 * times, each only when stored.
 */
export interface StoredOutcome {
  source: RunView['source'];
  state: string;
  fields: Record<string, unknown>;
  /**
   * 2.2.30 (`1da8v4m7`, `fmkwqu3h`): the stored stages mirror (`run.progress`) as JSON text,
   * verbatim — never parsed or checked here; `null` when none was stored (always for `source = record`).
   */
  progress: string | null;
  /** 2.2.30: the moment of that mirror (`run.progressAt`); `null` together with `progress`. */
  progressAt: string | null;
}

const OUTCOME_TEXT_FIELDS = ['outcome', 'reason', 'stopSignal', 'resultSha', 'startedAt', 'finishedAt', 'deadline'] as const;

/** A stored row the master can read, else `null` (unreadable). Only `finished` is ever stored. */
function parseOutcomeRow(row: RemoteRunOutcomeRow): StoredOutcome | null {
  if (row.state !== 'finished') return null;
  const source = row.source === 'host' || row.source === 'record' ? row.source : null;
  if (source === null) return null;
  const fields: Record<string, unknown> = {};
  if (row.handoff !== null) {
    let handoff: unknown;
    try {
      handoff = JSON.parse(row.handoff);
    } catch {
      return null;
    }
    if (!isObject(handoff)) return null;
    fields.handoff = handoff;
  }
  for (const key of OUTCOME_TEXT_FIELDS) {
    const v = row[key];
    if (typeof v === 'string' && v !== '') fields[key] = v;
  }
  // 2.2.30 (`mvlrtwrl`): `progress` never makes the row unreadable — it is kept as text and only
  // a later stages build may find it unreadable. Rows from before migration 009 carry NULL.
  const progress = source === 'record' || typeof row.progress !== 'string' || row.progress === '' ? null : row.progress;
  const progressAt = progress !== null && typeof row.progressAt === 'string' && row.progressAt !== '' ? row.progressAt : null;
  return { source, state: row.state, fields, progress, progressAt };
}

/**
 * 2.2.30 (`1da8v4m7`, `fmkwqu3h`): a source's `run.progress` as the JSON text stored verbatim —
 * a string is taken as the raw text, any other value is `JSON.stringify`-ed, its content not
 * checked; `null` when the source carries none (never `''`).
 */
function progressText(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v === '' ? null : v;
  try {
    const text = JSON.stringify(v);
    return typeof text === 'string' && text !== '' ? text : null;
  } catch {
    // ASSUMPTION:dev-0007 — a value that has no JSON text (impossible for a parsed HTTP body) is stored as none.
    return null;
  }
}

/**
 * 2.2.30 (M55 `1btn7zo7`, `1da8v4m7`): where the stages mirror of a Remote Run comes from, with the
 * run state given to the build. `progress` is the mirror verbatim — the host's `run.progress` as the
 * host sent it, or the stored JSON text; a string is the mirror's JSON text. Never validated here.
 */
export interface MirrorSource {
  progress: unknown;
  /** The mirror's moment (`run.progressAt`); `null` when the source gives none. */
  progressAt: string | null;
  /** `run.state` of the host, or the stored state. */
  state: string;
}

/**
 * The mirror source of a Remote Run: for a host's `run` answer (non-terminal) its `progress`,
 * `progressAt` and `state`; for a stored final state the stored `progress` / `progressAt` and
 * state — the source is not asked. `progress` is `null` when there is no mirror.
 */
export function mirrorSource(from: { body: Record<string, unknown> } | { stored: StoredOutcome }): MirrorSource {
  if ('stored' in from) {
    return { progress: from.stored.progress, progressAt: from.stored.progressAt, state: from.stored.state };
  }
  const { body } = from;
  const progress = body.progress === undefined ? null : body.progress;
  const progressAt = progress !== null && typeof body.progressAt === 'string' && body.progressAt !== '' ? body.progressAt : null;
  return { progress, progressAt, state: typeof body.state === 'string' ? body.state : '' };
}

/**
 * 2.1.158 (`1da8v4m7`): the stored final state of a Remote Run, read BEFORE the
 * host and the record. A row the master cannot read is deleted and the read
 * goes to the source as if nothing were stored (`mvlrtwrl`).
 */
export function readStoredOutcome(deps: RunReadDeps, runId: string): StoredOutcome | null {
  if (!recordAddressable(deps, runId)) return null;
  const registry = deps.registry();
  const row = registry.getOutcome(runId);
  if (row === null) return null;
  const parsed = parseOutcomeRow(row);
  if (parsed === null) registry.deleteOutcome(runId);
  return parsed;
}

/**
 * 2.1.158 (`1da8v4m7`, `mvlrtwrl`): a read that got `finished` from the source
 * stores it, once — an existing row is never overwritten, a row is written only
 * next to a registry row. Called only on a read that succeeded: a row with
 * `readError` is never stored.
 */
export function storeOutcome(
  deps: RunReadDeps,
  runId: string,
  source: RunView['source'],
  state: string,
  fields: Record<string, unknown>,
): void {
  if (state !== 'finished' || !recordAddressable(deps, runId)) return;
  const text = (key: string): string | null => {
    const v = fields[key];
    return typeof v === 'string' && v !== '' ? v : null;
  };
  // 2.2.30 (`1da8v4m7`): the host's mirror goes in verbatim, like the handoff; a record carries none.
  const progress = source === 'record' ? null : progressText(fields.progress);
  const progressAt = progress === null ? null : text('progressAt');
  try {
    deps.registry().insertOutcome({
      runId,
      state,
      outcome: text('outcome'),
      reason: text('reason'),
      stopSignal: text('stopSignal'),
      handoff: isObject(fields.handoff) ? JSON.stringify(fields.handoff) : null,
      resultSha: text('resultSha'),
      startedAt: text('startedAt'),
      finishedAt: text('finishedAt'),
      deadline: text('deadline'),
      source,
      progress,
      progressAt,
    });
  } catch {
    // ASSUMPTION:dev-0007 — the stored state is a read trail, not the truth: a failed write does not fail the read.
  }
}

/**
 * 2.1.158 (`get-run` `zachowanie`): the shadow of a Remote Run answered from
 * its stored state, in a repository the caller already probed (and fetched).
 * With `resultSha` the shadow is read at it — a Run the host and git forgot
 * then gives a missing ref. A state stored from a record without `resultSha`
 * is read as the record path reads it: the result ref, else (accepted) HEAD,
 * else a missing ref. `null` when there is nothing to read the shadow at.
 */
export async function storedShadowView(
  deps: RunReadDeps,
  runId: string,
  stored: StoredOutcome,
  repo: GitRepoRoot,
  listShadows: () => Promise<GitShadow[] | null>,
  homeRel?: string | null,
): Promise<{ shadow: RunShadowView; tip: string } | null> {
  const id = `${runId}/work`;
  const recordAbs = await recordFilePath(deps, repo.rootPath, runId, { repo, homeRel });
  const sha = stored.fields.resultSha;
  if (typeof sha === 'string' && sha !== '') return { shadow: await readShadowFrom(deps, runId, sha, recordAbs, listShadows, repo), tip: sha };
  if (stored.source !== 'record' || recordAbs === null) return null;
  const ref = `refs/runs/${runId}/work`;
  if ((await deps.git.showFile(ref, recordAbs, repo)) !== null) {
    return { shadow: await readShadowFrom(deps, runId, ref, null, listShadows, repo), tip: ref };
  }
  if ((await deps.git.showFile('HEAD', recordAbs, repo)) !== null) return { shadow: { id, visible: false, accepted: true }, tip: 'HEAD' };
  return { shadow: { id, visible: false, accepted: false, refMissing: true }, tip: ref };
}

/** The record's `parentRunId` when it is a runId-shaped string; `null` otherwise. */
function parentOf(fields: { parentRunId?: unknown }): string | null {
  return typeof fields.parentRunId === 'string' && fields.parentRunId !== '' ? fields.parentRunId : null;
}

/** 2.1.68: `resultSha` and `parentRunId` as the source gives them — never rewritten, absent when not given. */
export function lineageOf(fields: Record<string, unknown>): RunLineage {
  const lineage: RunLineage = {};
  if (typeof fields.resultSha === 'string' && fields.resultSha !== '') lineage.resultSha = fields.resultSha;
  const parent = parentOf(fields);
  if (parent !== null) lineage.parentRunId = parent;
  return lineage;
}

export function recordView(runId: string, record: RunRecord): RunView {
  // A record exists only for a finished Run whose result reached the remote.
  return viewOf(runId, 'record', record as unknown as Record<string, unknown>, 'finished');
}

export type HostAnswer =
  | { kind: 'run'; body: Record<string, unknown> }
  | { kind: 'record'; trigger: RecordTrigger }
  /** A `2xx` answer that is no readable `run`; `message` names the host. */
  | { kind: 'unreadable'; message: string };

/** 2.1.116 (`g9939pj0`, `cancel-run` `zachowanie`): the refusal of a host whose protocol this master does not speak. */
export const RUN_HOST_PROTOCOL_MISMATCH_MESSAGE = (hostName: string): string =>
  `runner host '${hostName}' has the status protocol-mismatch: this master does not ask it about the Remote Run`;

/**
 * Ask the registered host; the three record-path situations come back as `record`.
 * 2.1.116 (`g9939pj0`): with `refuseProtocolMismatch` (`cancel_run`) a host of status
 * `protocol-mismatch` is not asked — the call refuses `RUN_HOST_PROTOCOL_MISMATCH`.
 */
export async function askHost(
  deps: RunReadDeps,
  runId: string,
  call: RunnerRunCall,
  opts: { refuseProtocolMismatch?: boolean } = {},
): Promise<HostAnswer> {
  const hostId = registeredHost(deps, runId);
  if (hostId === null) return { kind: 'record', trigger: 'no-row' };
  const host = deps.hosts().find((h) => h.hostId === hostId);
  if (!host) return fail('RUN_HOST_NOT_FOUND', `no runner host record has hostId '${hostId}', the host of Run ${runId}`);
  if (opts.refuseProtocolMismatch && host.status === 'protocol-mismatch') {
    return fail('RUN_HOST_PROTOCOL_MISMATCH', RUN_HOST_PROTOCOL_MISMATCH_MESSAGE(host.name ?? host.id));
  }
  if (host.token === null) {
    // ASSUMPTION:dev-0007 — a host whose token cannot be read is refused as unauthenticated: no request can carry it.
    return fail('RUN_HOST_UNAUTHENTICATED', `the token of runner host '${host.id}' cannot be read`);
  }
  const outcome: RunnerRunOutcome = await call({ url: host.url, token: host.token }, runId);
  if (outcome.kind === 'network') return fail('RUN_HOST_UNREACHABLE', `runner host '${host.id}' is unreachable: ${outcome.message}`);
  if (outcome.kind === 'error') {
    const { code, message } = outcome.error;
    if (code === 'run_not_found') return { kind: 'record', trigger: 'run_not_found' };
    if (code === 'not_found') return { kind: 'record', trigger: 'not_found' };
    return fail(mapRunnerApiCode(code), message ?? `runner host answered HTTP ${outcome.status}${code ? ` ${code}` : ''}`);
  }
  if (!isObject(outcome.body) || typeof outcome.body.state !== 'string') {
    return { kind: 'unreadable', message: `runner host '${host.id}' answered HTTP ${outcome.status} without a Run` };
  }
  // 2.1.116 (`d8r8kkrd`): a `run` echoing a task the master cannot read is no readable answer.
  if (Object.hasOwn(outcome.body, 'task') && readRemoteRunTask(outcome.body.task) === null) {
    return { kind: 'unreadable', message: `runner host '${host.id}' answered with a Run whose task this master cannot read` };
  }
  return { kind: 'run', body: outcome.body };
}

/** `zozdbd1a`: where the shadow `<runId>/work` stands, after `fetch()`. `tip` is `resultSha` or the result ref. */
async function readShadow(deps: RunReadDeps, runId: string, tip: string, recordAbs: string | null): Promise<RunShadowView> {
  return readShadowFrom(deps, runId, tip, recordAbs, () => deps.git.listShadows());
}

/**
 * {@link readShadow} over a given shadow list: 2.1.124 (`list-runs`) reads the repository's ONE
 * shadow list once per call and shares it between all its rows. With `repo` (probed by the caller)
 * the ancestry and the record at the tip are read without `detect()`.
 */
export async function readShadowFrom(
  deps: RunReadDeps,
  runId: string,
  tip: string,
  recordAbs: string | null,
  listShadows: () => Promise<GitShadow[] | null>,
  repo?: GitRepoRoot,
): Promise<RunShadowView> {
  const id = `${runId}/work`;
  const accepted = repo ? await deps.git.isAncestorOfHead(tip, repo) : await deps.git.isAncestorOfHead(tip);
  if (accepted) return { id, visible: false, accepted: true };
  // The result ref exists iff its tip is the Run record: no record at the tip → the ref did not reach this repository.
  if (recordAbs !== null && (await (repo ? deps.git.showFile(tip, recordAbs, repo) : deps.git.showFile(tip, recordAbs))) === null) {
    return { id, visible: false, accepted: false, refMissing: true };
  }
  // 2.1.121 (M28 `dadc3w49`): the repository's ONE shadow list, without going over the projects.
  const listed = await listShadows();
  if (listed === null) return { id, visible: false, accepted: false };
  const entry = listed.find((s) => s.id === id);
  if (entry) {
    // 2.1.68 (`zozdbd1a`): a superseded shadow carries the children's runIds (`/work` cut off).
    const supersededBy = [...new Set((entry.supersededBy ?? []).map((child) => child.replace(/\/work$/, '')))];
    return supersededBy.length > 0 ? { id, visible: true, accepted: false, supersededBy } : { id, visible: true, accepted: false };
  }
  // Not an ancestor of HEAD (checked above): with a common ancestor the release-root diff filter rejected it.
  const resolved = await deps.git.resolveShadow(id);
  return { id, visible: false, accepted: false, filter: resolved !== null ? FILTER_NO_RELEASE_CHANGE : FILTER_NO_COMMON_ANCESTOR };
}

async function recordAbsPath(deps: RunReadDeps, runId: string): Promise<string | null> {
  const repo = await deps.git.probeRepo();
  return recordFilePath(deps, repo?.rootPath, runId);
}

/** `applied` of a plan file's front matter is `true`; `false` for a missing file or an unreadable header. */
function planApplied(text: string | null): boolean {
  if (text === null) return false;
  const m = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return false;
  try {
    // `{}` as options bypasses gray-matter's string-keyed cache (shared mutable objects).
    const data = matter(`---\n${m[1] ?? ''}\n---\n`, {}).data as unknown;
    return isObject(data) && data.applied === true;
  } catch {
    return false;
  }
}

/** The artifact of a Remote Run as the plan hint reads it: the task columns of {@link readRemoteRunTask} or of the registry row. */
type RunArtifact = Pick<RemoteRunTaskColumns, 'artifactKind' | 'artifactProjectId' | 'artifactPath'>;

/**
 * 2.1.110 (`get-run` `zachowanie`, M63 `6nyj9gs2`): did the shadow carry the
 * input plan's flag of execution? The Remote Run's artifact is a plan (2.1.116:
 * kind `plan` in its `task`); its file has `applied: true` at the shadow's tip
 * `tip` and not at the Run's `baseSha` (when the source gives one). A plan
 * whose file cannot be located, or a source without `planFile`, carried none.
 */
async function shadowCarriedPlanFlag(deps: RunReadDeps, artifact: RunArtifact, tip: string, baseSha: unknown): Promise<boolean> {
  if (!deps.planFile) return false;
  const projectId = artifact.artifactProjectId ?? null;
  const planPath = artifact.artifactPath ?? null;
  if (projectId === null || planPath === null) return false;
  const abs = deps.planFile(projectId, planPath);
  if (abs === null) return false;
  try {
    if (!planApplied(await deps.git.showFile(tip, abs))) return false;
    if (typeof baseSha !== 'string' || baseSha === '') return true;
    return !planApplied(await deps.git.showFile(baseSha, abs));
  } catch {
    // ASSUMPTION:dev-0007 — a plan file that cannot be read counts as not carried: the hint goes as before.
    return false;
  }
}

async function planHint(
  deps: RunReadDeps,
  view: RunView,
  shadow: RunShadowView | null,
  artifact: RunArtifact | null,
  baseSha: unknown,
  tip: string,
): Promise<string | null> {
  // 2.1.68: no hint for a superseded shadow.
  if (view.outcome !== 'done' || !shadow?.accepted || shadow.supersededBy) return null;
  // 2.1.116 (`get-run` `zachowanie`): only for a plan artifact in the task — 2.1.129 kind `plans`, `plan` in older tasks.
  if (!artifact || !isPlanArtifactKind(artifact.artifactKind)) return null;
  // 2.1.110: no hint when the shadow carried the input plan's flag — accepting it marked the plan.
  if (await shadowCarriedPlanFlag(deps, artifact, tip, baseSha)) return null;
  return PLAN_HINT;
}

/**
 * The artifact of a host's `run` answer: its echoed `task` when it carries one
 * (`askHost` already refused an unreadable one), else the registry row's
 * artifact columns.
 */
function hostAnswerArtifact(deps: RunReadDeps, runId: string, body: Record<string, unknown>): RunArtifact | null {
  if (Object.hasOwn(body, 'task')) return readRemoteRunTask(body.task);
  return deps.registry().get(runId);
}

/**
 * 2.1.158 (`get-run` `zachowanie`): `get_run` from the stored final state —
 * neither the host nor the record is asked; `source` is the stored one. The
 * shadow is not stored, so the blocking `fetch()` still runs before it is read.
 */
async function getRunFromStored(deps: RunReadDeps, runId: string, stored: StoredOutcome): Promise<GetRunResult> {
  const view = viewOf(runId, stored.source, stored.fields, stored.state);
  const row = deps.registry().get(runId);
  const lineageFields = row?.parentRunId ? { ...stored.fields, parentRunId: row.parentRunId } : stored.fields;
  let read: { shadow: RunShadowView; tip: string } | null = null;
  const repo = await deps.git.probeRepo();
  if (repo && (typeof stored.fields.resultSha === 'string' || stored.source === 'record')) {
    await deps.git.fetch();
    read = await storedShadowView(deps, runId, stored, repo, () => deps.git.listShadows());
  }
  // ASSUMPTION:dev-0007 — git unavailable: the stored state is still reported, with `shadow: null`.
  const shadow = read?.shadow ?? null;
  const hint = read ? await planHint(deps, view, shadow, row, undefined, read.tip) : null;
  return { ...view, ...lineageOf(lineageFields), shadow, hint };
}

export async function getRun(deps: RunReadDeps, input: { runId: string }): Promise<GetRunResult> {
  const { runId } = input;
  // 2.1.158 (`1da8v4m7`): a stored final state answers first — the host and the record are not asked.
  const stored = readStoredOutcome(deps, runId);
  if (stored) return getRunFromStored(deps, runId, stored);
  const answer = await askHost(deps, runId, deps.getRun ?? getRunOverHttp);
  // 2.1.116 (`d8r8kkrd`): a `run` answer the master cannot read.
  if (answer.kind === 'unreadable') return fail('RUN_RECORD_UNREADABLE', RUN_RECORD_UNREADABLE_MESSAGE, answer.message);
  if (answer.kind === 'run') {
    const view = viewOf(runId, 'host', answer.body, answer.body.state as string);
    // 2.1.158 (`1da8v4m7`): the first `finished` from the host is stored.
    storeOutcome(deps, runId, 'host', view.state, answer.body);
    let shadow: RunShadowView | null = null;
    if (typeof answer.body.resultSha === 'string' && answer.body.resultSha !== '') {
      if (await deps.git.probeRepo()) {
        await deps.git.fetch();
        shadow = await readShadow(deps, runId, answer.body.resultSha, await recordAbsPath(deps, runId));
      }
      // ASSUMPTION:dev-0007 — git unavailable: the host's state is still reported, with `shadow: null`.
    }
    const artifact = hostAnswerArtifact(deps, runId, answer.body);
    const hint = await planHint(deps, view, shadow, artifact, answer.body.baseSha, answer.body.resultSha as string);
    return { ...view, ...lineageOf(answer.body), shadow, hint };
  }
  // The row is restored from the record before the refusal of an unreadable task (`j8svkkoq`).
  const found = await recordPath(deps, runId, answer.trigger);
  const task = readRemoteRunTask(found.record.task);
  if (task === null) return fail('RUN_RECORD_UNREADABLE', RUN_RECORD_UNREADABLE_MESSAGE);
  const view = recordView(runId, found.record);
  // 2.1.158 (`g9939pj0`, `1da8v4m7`): a found record also stores the final state (the row was restored above).
  storeOutcome(deps, runId, 'record', view.state, found.record as unknown as Record<string, unknown>);
  const shadow =
    found.from === 'head'
      ? { id: `${runId}/work`, visible: false, accepted: true }
      : await readShadow(deps, runId, `refs/runs/${runId}/work`, null);
  const recordFields = found.record as unknown as Record<string, unknown>;
  // The shadow's tip: the record's `resultSha`, else the result ref, else (the ref gone after the acceptance) HEAD.
  const tip =
    typeof recordFields.resultSha === 'string' && recordFields.resultSha !== ''
      ? recordFields.resultSha
      : found.from === 'ref'
        ? `refs/runs/${runId}/work`
        : 'HEAD';
  return {
    ...view,
    ...lineageOf(recordFields),
    shadow,
    hint: await planHint(deps, view, shadow, task, recordFields.baseSha, tip),
  };
}

/**
 * 2.1.109 (M65 `4e4yjrq8`, endpoint `get-api-implementations`): the state of
 * one Run and nothing more, for the badge of the implementation list. It asks
 * the registered host as `get_run` does, but never runs `fetch()`, never reads
 * the shadow and never restores a registry row: the list is read every few
 * seconds and must not depend on git or on the Runs' results. When the host
 * no longer knows the Run, the record is read from the LOCAL result ref, else
 * from HEAD — no fetch; without a record (or without git) it throws, and the
 * list gives that Run the unknown state.
 *
 * 2.1.115 (M55 `x3t8r0bg`, `92k7635u`): the badge at a brief reads the state
 * of its Run from the workflow-runs list with its Runs
 * (`get-api-workflow-runs`, `listWorkflowInputRuns`), which reads it here —
 * `get_run` still has no REST channel.
 */
export async function getRunState(deps: RunReadDeps, input: { runId: string }): Promise<{ state: string; outcome?: string }> {
  const { runId } = input;
  const answer = await askHost(deps, runId, deps.getRun ?? getRunOverHttp);
  if (answer.kind === 'unreadable') return fail('RUN_HOST_ERROR', answer.message);
  if (answer.kind === 'run') {
    const state = answer.body.state as string;
    return typeof answer.body.outcome === 'string' ? { state, outcome: answer.body.outcome } : { state };
  }
  const repo = await deps.git.probeRepo();
  if (!repo) return fail('GIT_UNAVAILABLE', 'git is disabled or the project is not in a repository — the Run record cannot be read');
  const recordAbs = await recordFilePath(deps, repo.rootPath, runId);
  const record =
    recordAbs === null
      ? null
      : ((await readFinishedRecordAt(deps, `refs/runs/${runId}/work`, recordAbs, repo)) ??
        (await readFinishedRecordAt(deps, 'HEAD', recordAbs, repo)));
  if (!record) {
    if (answer.trigger === 'run_not_found') return fail('RUN_UNTRACEABLE', RUN_UNTRACEABLE_MESSAGE);
    if (answer.trigger === 'not_found') return fail('RUN_HOST_WITHOUT_RUNS', RUN_HOST_WITHOUT_RUNS_MESSAGE);
    return fail('RUN_UNKNOWN', RUN_UNKNOWN_MESSAGE);
  }
  // A record exists only for a finished Run.
  return { state: 'finished', outcome: record.outcome };
}

/**
 * `cancel_run` (spec-operation `cancel-run`). 2.1.116 (M55 `92k7635u`): the
 * cancel is two-phase on the runner's side and the master maps it verbatim —
 * before the run starts (`queued`, `preparing`) the Remote Run ends `cancelled`
 * at once; the first call in `running` asks the runner to stop the run with a
 * grace period and returns the Remote Run still `running` (no "cancelling"
 * field, not a failure); a second call in the grace period stops it hard
 * (`cancelled`, no record, no push). A finished Remote Run comes back
 * unchanged. A host of status `protocol-mismatch` is not asked (`g9939pj0`).
 */
export async function cancelRun(deps: RunReadDeps, input: { runId: string }): Promise<CancelRunResult> {
  const { runId } = input;
  const answer = await askHost(deps, runId, deps.cancelRun ?? cancelRunOverHttp, { refuseProtocolMismatch: true });
  // `RUN_RECORD_UNREADABLE` is not a code of `cancel-run`: an unreadable answer stays the host's error.
  if (answer.kind === 'unreadable') return fail('RUN_HOST_ERROR', answer.message);
  if (answer.kind === 'run') return viewOf(runId, 'host', answer.body, answer.body.state as string);
  // With a record the Run is finished and stays unchanged.
  const found = await recordPath(deps, runId, answer.trigger);
  return recordView(runId, found.record);
}
