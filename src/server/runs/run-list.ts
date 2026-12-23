import type { GitShadow } from '../../shared/git.js';
import type { GitRepoRoot } from '../services/git.js';
import type { RemoteRunRow, RemoteRunShadowStatus } from '../../shared/runs.js';
import { WORKFLOW_RUN_STATES, type WorkflowRunState } from '../../shared/workflow-runs.js';
import { buildStageTree, parseOverviewProjection } from '../workflows/run-stage-tree.js';
import type { WorkflowDescriptionSource } from '../workflows/workflow-candidates.js';
import type { RemoteRunRow as RegistryRow } from './remote-run-registry.js';
import {
  RUN_RECORD_UNREADABLE_MESSAGE,
  RunReadError,
  askHost,
  lineageOf,
  mirrorSource,
  readShadowFrom,
  readStoredOutcome,
  recordFilePath,
  recordPath,
  recordView,
  storedShadowView,
  storeOutcome,
  viewOf,
  type RunReadDeps,
  type RunReadErrorCode,
  type MirrorSource,
  type RunReadGit,
  type RunShadowView,
  type RunView,
} from './run-read.js';
import { readRemoteRunTask } from './remote-run-registry.js';
import { getRunForListOverHttp } from './runner-runs-client.js';

/**
 * M55 — `list_runs` (spec-operation `list-runs`, 2.1.124): one window of the
 * workspace's Remote Runs, newest first, with the state of each and the status
 * of its shadow (dto `remote-run-row`).
 *
 * - **Window.** The registry rows by `run_id DESC`, with the cursor `before`
 *   and `limit` of the API layer; `runId` narrows to one row (`gsw1z1h3`).
 * - **State.** Read the way `get_run` reads it ({@link askHost}, then on `404`
 *   the path to the record in git, `g9939pj0`), for every row in parallel.
 *   Hosts are asked with the timeouts of the supervisor's single request
 *   (M54 `tc3bz2eq`, `getRunForListOverHttp`): no TCP connection in 2 s or no
 *   status and headers in 3 s is `RUN_HOST_UNREACHABLE` for that row.
 *   A host the runner-host supervisor knows as `unreachable` is not asked: its
 *   rows carry `RUN_HOST_UNREACHABLE`. A `protocol-mismatch` host is treated as
 *   `get_run` treats it.
 * - **Refusal of a row.** A {@link RunReadError} of one row becomes that row's
 *   `readError` (code and wording of `get_run`), never a refusal of the list.
 * - **Shadow** (2.1.158, `list-runs` `zachowanie`, M28 `awf7h6j1`). ONE
 *   `probeRepo()`, ONE non-blocking `fetchNonBlocking()` and ONE shadow list
 *   (M28 `dadc3w49`) per call, shared by every row with `resultSha`, read
 *   from the local refs — the list never waits for the network; the fetch's
 *   result reaches the screen by `git:status-changed`. The shadow's flags
 *   collapse to `shadow.status` (accepted → superseded → visible → filtered →
 *   missing), or `pending` (below).
 * - **Pending.** A row with `resultSha`, a detected repository, a branch with
 *   an upstream and no local result ref is `pending` while no fetch ended
 *   `fetched` since its `finishedAt` (the fetch markers). After the first such
 *   fetch the missing ref is `missing`.
 * - **Forced fetch.** A `pending` row with no fetch started since its
 *   `finishedAt` calls the non-blocking fetch with `force` — at most once per
 *   call, one fetch settles every `pending` row.
 * - **No repository.** Without a detected repository, or with the
 *   non-blocking fetch `skipped`, the rows carry no `shadow`; `no-upstream`
 *   gives the status from the local refs, `missing` instead of `pending`.
 * - **Record without waiting for the network** (2.1.193). A row the host no
 *   longer knows goes the path of `get_run` (`g9939pj0`), but step 1 is the
 *   call's ONE non-blocking fetch (shared with the shadow side) and the record
 *   is read from the local refs. A row without a record gets the final
 *   refusal of step 3 only after a decisive fetch — the last one that started
 *   after the dispatch (the runId's time) and ended `fetched`, with no fetch
 *   in flight after it; until then it is `RUN_RECORD_PENDING`. `skipped` and
 *   `no-upstream` act as in step 1 (no fetch can settle them). A row without a
 *   record and no fetch start since the dispatch spends the call's one forced
 *   fetch — the same budget as the `pending` shadows.
 * - **Without shadows** (`{ shadows: false }`, endpoint
 *   `get-api-workspace-workflow-runs`): no shadow list and no fetch forced for
 *   `pending` rows; the rows carry no `shadow`. The record path is unchanged.
 * - **Stored final state** (2.1.158, `1da8v4m7`). A row with a stored final
 *   state (`remote_run_outcome`) takes it and asks neither the host nor the
 *   record; a row read as `finished` from the source stores it once. A row
 *   with `readError` stores nothing.
 * - **Stages** (2.2.30, M55 `1btn7zo7`, `list-runs` „Etapy”). Only with the
 *   `runId` filter: `stages`, `progressAt` and `stagesStatus` from the mirror
 *   (the host's `run.progress` / `run.progressAt`, or the stored ones after
 *   the end) built by M66 (`buildStageTree`); `progress_requested` of the
 *   registry decides the status without a mirror. Before the build the trust
 *   rule checks the mirror against the registry (`workflowProject` = `workflow`,
 *   run `id` = `resume_id` / handoff `id` when known, `releaseSha` a release
 *   marker of that Workflow project); an untrusted mirror is `unreadable`.
 *   A mirror problem never gives
 *   `readError` and never changes the state fields; a row with `readError`
 *   has no stage fields. The unfiltered list never carries them.
 */

export type RunListErrorCode = 'INVALID_ARGS';

/** The codes `list-runs` declares: `INVALID_ARGS` refuses the list, `RUN_RECORD_PENDING` (2.1.193) is a row's `readError`. */
export type ListRunsDeclaredCode = RunListErrorCode | Extract<RunReadErrorCode, 'RUN_RECORD_PENDING'>;

/** `kodyBledow` of `list-runs` — a closed type, so a mistyped code fails to compile. */
export const LIST_RUNS_ERROR_CODES: readonly ListRunsDeclaredCode[] = ['INVALID_ARGS', 'RUN_RECORD_PENDING'];

/** 2.1.193 (`list-runs` „Rekord bez czekania na sieć”): the wording of a row whose record was not fetched yet. */
export const RUN_RECORD_PENDING_MESSAGE = "Rekord tego Remote Runu nie został jeszcze pobrany z remote'u.";

/** The final refusals of step 3 of the record path (`g9939pj0`): a row without a record. */
const NO_RECORD_CODES: ReadonlySet<string> = new Set(['RUN_UNTRACEABLE', 'RUN_HOST_WITHOUT_RUNS', 'RUN_UNKNOWN']);

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The time a ULID carries (its first 10 characters), in ms; `null` for a value that is not one. */
export function ulidTimeMs(id: string): number | null {
  if (id.length < 10) return null;
  let t = 0;
  for (const ch of id.slice(0, 10).toUpperCase()) {
    const v = CROCKFORD.indexOf(ch);
    if (v < 0) return null;
    t = t * 32 + v;
  }
  return t;
}

export class RunListError extends Error {
  constructor(
    readonly code: RunListErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RunListError';
  }
}

/** A runner host record as the supervisor lists it (M54): its label and binding. */
export interface RunListHostRecord {
  label?: string;
  binding: { hostId: string; hostName: string } | null;
}

/** 2.1.158 (M28 `awf7h6j1`): the fetch markers of the repository — ISO times, `null` when none in this process. */
export interface RunListFetchMarkers {
  lastStartedAt: string | null;
  lastFetchedAt: string | null;
}

/** 2.1.158 (`list-runs` `zachowanie`): the git of `list_runs` — the read primitives plus the non-blocking fetch. */
export interface RunListGit extends RunReadGit {
  /**
   * M28 `awf7h6j1`: returns at once — `skipped`, `no-upstream`, `joined`,
   * `fresh`, `busy` or `started`; `force` skips the freshness guard.
   */
  fetchNonBlocking(opts?: { force?: boolean }): Promise<{ status: string }>;
  /** M28 `awf7h6j1`: the start of the last fetch that began and the end of the last one that ended `fetched`. */
  fetchMarkers(): Promise<RunListFetchMarkers>;
}

export interface RunListDeps extends RunReadDeps {
  git: RunListGit;
  /** The runner host records of the supervisor (M54 `list()`), read per call. */
  hostRecords(): RunListHostRecord[];
  /**
   * 2.2.30 (M55 `1btn7zo7`): the reader of Workflow descriptions the stages build uses for a
   * Remote Run of the project `projectId` (the registry's project); without one — or `undefined`
   * for that project — every stage label is the node id.
   */
  workflowSource?(projectId: string | null): WorkflowDescriptionSource | undefined;
}

export interface ListRunsInput {
  /** Only rows strictly older than this runId. */
  before?: string;
  /** Only the row of this runId. */
  runId?: string;
  /** At most this many rows; a positive integer. */
  limit: number;
}

/** 2.1.193: how a caller reads the list. */
export interface ListRunsOptions {
  /**
   * `false` — no shadow list and no fetch forced for `pending` rows; the rows
   * carry no `shadow` (endpoint `get-api-workspace-workflow-runs`). Default `true`.
   */
  shadows?: boolean;
}

export interface ListRunsResult {
  runs: RemoteRunRow[];
  /** The number of Remote Runs in the registry. */
  total: number;
}

/** The wording of a row whose host the supervisor knows as unreachable. */
export const RUN_HOST_KNOWN_UNREACHABLE_MESSAGE = (hostName: string): string =>
  `runner host '${hostName}' is unreachable: the runner-host supervisor knows it as unreachable, so it was not asked`;

const STOP_SIGNALS: ReadonlySet<string> = new Set(['deadline', 'cancel']);
const TIME_FIELDS = ['startedAt', 'finishedAt', 'deadline'] as const;

/** `RunShadowView` → `shadow.status`, in the order accepted → superseded → visible → filtered → missing. */
export function shadowStatusOf(view: RunShadowView): RemoteRunRow['shadow'] | undefined {
  let status: RemoteRunShadowStatus;
  if (view.accepted) status = 'accepted';
  else if (view.supersededBy && view.supersededBy.length > 0) return { status: 'superseded', supersededBy: [...view.supersededBy] };
  else if (view.visible) status = 'visible';
  else if (view.filter !== undefined) status = 'filtered';
  else if (view.refMissing) status = 'missing';
  else return undefined;
  return { status };
}

function validate(input: ListRunsInput): void {
  if (!Number.isInteger(input.limit) || input.limit <= 0) throw new RunListError('INVALID_ARGS', '`limit` must be a positive integer');
  for (const key of ['before', 'runId'] as const) {
    const v = input[key];
    if (v !== undefined && (typeof v !== 'string' || v === '')) throw new RunListError('INVALID_ARGS', `\`${key}\` must be a non-empty string`);
  }
}

/**
 * 2.2.8 (dto `remote-run-row` `createdAt`, M55 `j8svkkoq`, `cfkuz5ub`): the
 * moment of the dispatch, read from the time the runId (a ULID) carries, as an
 * ISO time — also for a row restored from the record, whose registry column
 * `created_at` is the moment of the restoration, not of the dispatch. The
 * registry's `created_at` is the fallback only for a runId that does not decode.
 */
export function dispatchedAtOf(row: Pick<RegistryRow, 'runId' | 'createdAt'>): string {
  const ms = ulidTimeMs(row.runId);
  if (ms === null) return row.createdAt;
  const at = new Date(ms);
  return Number.isNaN(at.getTime()) ? row.createdAt : at.toISOString();
}

/** The registry part of a row: identity, dispatch moment, project, workflow, artifact, parent and host. */
function baseRow(row: RegistryRow, records: RunListHostRecord[]): RemoteRunRow {
  const out: RemoteRunRow = { runId: row.runId, createdAt: dispatchedAtOf(row), host: { hostId: row.hostId } };
  if (row.projectId !== null) out.projectId = row.projectId;
  if (row.workflow !== null) out.workflow = row.workflow;
  if (row.artifactKind !== null && row.artifactProjectId !== null && row.artifactPath !== null) {
    out.artifact = { kind: row.artifactKind, projectId: row.artifactProjectId, path: row.artifactPath };
  }
  if (row.parentRunId !== null) out.parentRunId = row.parentRunId;
  const record = records.find((r) => r.binding !== null && r.binding.hostId === row.hostId);
  if (record) {
    if (record.label !== undefined && record.label !== '') out.host.label = record.label;
    if (record.binding) out.host.hostName = record.binding.hostName;
  }
  return out;
}

/** The state fields of the view, verbatim, plus `resultSha` and the times of the source. */
function applyState(out: RemoteRunRow, view: RunView, fields: Record<string, unknown>): void {
  out.state = view.state;
  if (view.outcome !== undefined) out.outcome = view.outcome;
  if (view.reason !== undefined) out.reason = view.reason;
  if (view.reasonHint !== undefined) out.reasonHint = view.reasonHint;
  if (view.stopSignal !== undefined && STOP_SIGNALS.has(view.stopSignal)) out.stopSignal = view.stopSignal as 'deadline' | 'cancel';
  if (view.handoff) out.handoff = { ...view.handoff };
  const lineage = lineageOf(fields);
  if (lineage.resultSha !== undefined) out.resultSha = lineage.resultSha;
  if (out.parentRunId === undefined && lineage.parentRunId !== undefined) out.parentRunId = lineage.parentRunId;
  for (const key of TIME_FIELDS) {
    const v = fields[key];
    if (typeof v === 'string' && v !== '') out[key] = v;
  }
}

/**
 * 2.1.158: the shadow side of one call — the repository (`null`: no shadow
 * status at all), whether its branch has an upstream (`no-upstream` gives no
 * `pending`), whether the call's non-blocking fetch started one, and the fetch
 * markers read after it.
 */
interface ShadowGit {
  repo: GitRepoRoot | null;
  upstream: boolean;
  started: boolean;
  markers: RunListFetchMarkers;
}

const NO_MARKERS: RunListFetchMarkers = { lastStartedAt: null, lastFetchedAt: null };

/** `a` is strictly earlier than `b`; `false` when either is not a time. */
function earlier(a: string, b: string): boolean {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return !Number.isNaN(ta) && !Number.isNaN(tb) && ta < tb;
}

/**
 * The git of one call — each step at most once, only when a row needs it: one
 * probe; the workspace home's place in the repository (`homeRel`, one
 * `workspaceHomePath` over the probed repository); the record path's blocking
 * `fetch()` (`get_run`'s, `g9939pj0`); the shadow side's non-blocking fetch
 * and markers (M28 `awf7h6j1`); one shadow list; and at most one forced fetch.
 * Every per-row read gets the probed repository, so no read runs `detect()`.
 */
function sharedGit(deps: RunListDeps) {
  let probed: Promise<GitRepoRoot | null> | undefined;
  let homeRelOf: Promise<string | null> | undefined;
  let nonBlocking: Promise<NonBlockingGit> | undefined;
  let listed: Promise<GitShadow[] | null> | undefined;
  let forced: Promise<string | null> | undefined;
  /** The status of the forced fetch once it answered; `started` / `joined` — a fetch is in flight. */
  let forcedStatus: string | null = null;
  const repo = () => (probed ??= deps.git.probeRepo());
  /** The home's place in the probed repository — `null` without a repository or a home, or for a home outside it. */
  const homeRel = () =>
    (homeRelOf ??= (async () => {
      const r = await repo();
      const home = deps.workspace().home;
      if (!r || home === undefined) return null;
      return deps.git.workspaceHomePath(home, r);
    })());
  return {
    repo,
    homeRel,
    /**
     * The call's ONE non-blocking fetch (M28 `awf7h6j1`) and the markers read
     * after it — shared by the shadow side and the record path. The list never
     * waits for the network: the fetch, if it starts, runs in the background.
     */
    nonBlocking: () =>
      (nonBlocking ??= (async (): Promise<NonBlockingGit> => {
        const r = await repo();
        if (!r) return { repo: null, status: 'skipped', markers: NO_MARKERS };
        const result = await deps.git.fetchNonBlocking().catch(() => ({ status: 'error' }));
        const markers = result.status === 'skipped' ? NO_MARKERS : await deps.git.fetchMarkers();
        return { repo: r, status: result.status, markers };
      })()),
    /** Whether a fetch of the repository is in flight after this call's own fetch or its forced one. */
    inFlight: (n: NonBlockingGit) =>
      IN_FLIGHT.has(n.status) || (forcedStatus !== null && IN_FLIGHT.has(forcedStatus)),
    /** The shadow list, read at most once per call, over the repository probed once by `repo()`. */
    listShadows: () => (listed ??= repo().then((r) => (r ? deps.git.listShadows(undefined, r) : null))),
    /**
     * The forced fetch: at most once per call; one fetch settles every
     * `pending` row and every row without a record.
     */
    force: () =>
      (forced ??= deps.git.fetchNonBlocking({ force: true }).then(
        (result) => (forcedStatus = result.status),
        () => null,
      )),
  };
}

/** The results of the non-blocking fetch that leave a fetch of the repository in flight. */
const IN_FLIGHT: ReadonlySet<string> = new Set(['started', 'joined']);

/** The call's non-blocking fetch: the probed repository, its result and the markers read after it. */
interface NonBlockingGit {
  repo: GitRepoRoot | null;
  status: string;
  markers: RunListFetchMarkers;
}

/** The shadow side of the call, from its one non-blocking fetch. */
async function shadowGit(git: ReturnType<typeof sharedGit>): Promise<ShadowGit> {
  const n = await git.nonBlocking();
  if (!n.repo || n.status === 'skipped') return { repo: null, upstream: false, started: false, markers: NO_MARKERS };
  return { repo: n.repo, upstream: n.status !== 'no-upstream', started: n.status === 'started', markers: n.markers };
}

/**
 * 2.1.193 (`list-runs` „Rekord bez czekania na sieć”): whether a row without a
 * record in the local refs may get the final refusal of step 3. `skipped` and
 * `no-upstream` settle at once, as in step 1. Otherwise the decisive fetch is
 * the last one that started after the dispatch (the runId's time, else the
 * row's `createdAt`) and ended `fetched`, with no fetch in flight after it.
 * When the row has no fetch start since the dispatch, the call's one forced
 * fetch is spent and the row stays pending.
 */
async function recordSettled(row: RegistryRow, git: ReturnType<typeof sharedGit>): Promise<boolean> {
  const n = await git.nonBlocking();
  if (n.status === 'skipped' || n.status === 'no-upstream') return true;
  const dispatched = ulidTimeMs(row.runId) ?? Date.parse(row.createdAt);
  const at = (iso: string | null): number | null => {
    if (iso === null) return null;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : t;
  };
  const startedAt = at(n.markers.lastStartedAt);
  const fetchedAt = at(n.markers.lastFetchedAt);
  const after = (t: number | null) => t !== null && (Number.isNaN(dispatched) || t >= dispatched);
  // Decisive only when the fetch that ended `fetched` is known to have started after the dispatch: the last
  // fetch that began is that one (`lastStartedAt <= lastFetchedAt`) and `lastStartedAt` follows the dispatch.
  // When a later start ended otherwise (`lastStartedAt > lastFetchedAt`), the start of the `fetched` one is
  // unknown, so the row stays pending.
  const lastBeganFetched = startedAt !== null && fetchedAt !== null && startedAt <= fetchedAt;
  if (!git.inFlight(n) && lastBeganFetched && after(startedAt) && after(fetchedAt)) return true;
  // A `busy` result is no start; `error` is, so after it the ordinary freshness threshold holds.
  if (n.status !== 'started' && !after(startedAt)) await git.force();
  return false;
}

type CallGit = ReturnType<typeof sharedGit>;

/** The per-call read: the shared git and the options. */
interface CallContext {
  git: CallGit;
  shadows: boolean;
  /** 2.2.30: the call is filtered by `runId`, so its row carries the stage fields. */
  stages: boolean;
}

/** The only terminal state of a Remote Run (`1da8v4m7`). */
const TERMINAL_STATE = 'finished';

/**
 * The run state handed to the stages build: the host's `running` is `running`; any other state
 * is not, so a `running` instance shows `interrupted` (M66 `r3tnjzdv`). A finished run takes its
 * report's `runState` when it is a workflow run state, else `interrupted`.
 * ASSUMPTION: the spec gives the build "`run.state` or the stored state" (`1btn7zo7`) while the
 * build reads only whether that state is `running`; the mapping of the other runner states is ours.
 */
function buildStateOf(state: string, out: RemoteRunRow): WorkflowRunState {
  if (state === 'running') return 'running';
  const runState = out.handoff?.runState;
  if (runState !== undefined && runState !== 'running' && (WORKFLOW_RUN_STATES as readonly string[]).includes(runState)) {
    return runState as WorkflowRunState;
  }
  return 'interrupted';
}

/** The `id` of the raw handoff of the source (the workflow run's id), when it carries one. */
export function handoffIdOf(fields: Record<string, unknown>): string | undefined {
  const handoff = fields.handoff;
  if (handoff === null || typeof handoff !== 'object' || Array.isArray(handoff)) return undefined;
  const id = (handoff as Record<string, unknown>).id;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/**
 * 2.2.30 (M55 `1btn7zo7`, zasada zaufania): whether the untrusted mirror (already read by
 * `parseOverviewProjection`) may be built. `workflowProject` and the run input come from the
 * registry, never from the mirror: the mirror's `workflowProject` must equal the registry's
 * `workflow`; its run `id` must equal the registry's `resume_id` and the handoff's `id`, each
 * when known; its `releaseSha` must be a release marker of the registry's Workflow project —
 * resolved through the description source (`releaseOfMarker`, the same reading a resume of
 * `releaseSha` uses). Anything else — or no way to resolve the marker — is not trusted.
 */
async function mirrorTrusted(
  source: WorkflowDescriptionSource | undefined,
  row: RegistryRow,
  body: Record<string, unknown>,
  handoffId: string | undefined,
): Promise<boolean> {
  const workflow = row.workflow;
  if (workflow === null || body.workflowProject !== workflow) return false;
  if (row.resumeId !== null && body.id !== row.resumeId) return false;
  if (handoffId !== undefined && body.id !== handoffId) return false;
  const releaseSha = body.releaseSha;
  if (typeof releaseSha !== 'string' || releaseSha === '' || source === undefined) return false;
  try {
    const read = await source.read(workflow, { kind: 'sha', sha: releaseSha });
    return read.kind === 'read' && read.releaseSha === releaseSha;
  } catch {
    // RELEASE_CONTENT_UNAVAILABLE: the SHA is no marker of the project's releases (or it cannot be read now).
    return false;
  }
}

/**
 * 2.2.30 (M55 `1btn7zo7`): the stage fields of a row read with the `runId` filter. `mirror` is the
 * mirror source (`null` for a row read from the record in git, which carries no mirror);
 * `restored` marks a row whose state comes from the record; `handoffId` is the `id` of the
 * source's handoff, when known. The mirror is read (size, envelope, shape), checked by the trust
 * rule ({@link mirrorTrusted}) and only then built by M66, with the registry's Workflow project
 * given to the description source. An untrusted mirror and a refused build are `unreadable` —
 * never `readError`, and the state fields stay as they are (also for a stale `progressAt`).
 */
async function applyStages(
  deps: RunListDeps,
  row: RegistryRow,
  out: RemoteRunRow,
  mirror: MirrorSource | null,
  restored: boolean,
  handoffId?: string,
): Promise<void> {
  const progress = mirror?.progress ?? null;
  if (mirror !== null && progress !== null) {
    let content: string | undefined;
    try {
      content = typeof progress === 'string' ? progress : JSON.stringify(progress);
    } catch {
      content = undefined;
    }
    if (typeof content !== 'string') {
      out.stagesStatus = 'unreadable';
      return;
    }
    try {
      const parsed = parseOverviewProjection(content);
      const source = deps.workflowSource?.(row.projectId);
      if (!parsed.ok || !(await mirrorTrusted(source, row, parsed.body, handoffId))) {
        out.stagesStatus = 'unreadable';
        return;
      }
      // The Workflow project is the registry's, never the mirror's (equal here after the trust rule).
      const workflow = row.workflow!;
      const registrySource: WorkflowDescriptionSource | undefined = source && { read: (_mirrored, version) => source.read(workflow, version) };
      const built = await buildStageTree({ kind: 'projection', content, state: buildStateOf(mirror.state, out) }, registrySource);
      if (!built.ok) {
        out.stagesStatus = 'unreadable';
        return;
      }
      out.stages = built.rows;
      if (mirror.progressAt !== null) out.progressAt = mirror.progressAt;
      out.stagesStatus = 'present';
    } catch {
      out.stagesStatus = 'unreadable';
    }
    return;
  }
  const requested = row.progressRequested;
  if (requested === 0) {
    out.stagesStatus = 'not-requested';
    return;
  }
  const finished = restored || out.state === TERMINAL_STATE;
  if (finished) out.stagesStatus = 'missing';
  else if (requested === 1) out.stagesStatus = 'pending';
  // Otherwise (a non-terminal run with `progress_requested` NULL and no mirror): no stage fields.
}

/**
 * `list-runs` `zachowanie` (2.1.158): the shadow status of a row from its
 * view over the local refs. A missing result ref of a row with `resultSha`, in
 * a repository whose branch has an upstream, is `pending` while no fetch ended
 * `fetched` since the row's `finishedAt`; then, when no fetch started since
 * `finishedAt` either, the call forces one (at most once).
 */
async function settleShadow(out: RemoteRunRow, view: RunShadowView, g: ShadowGit, git: CallGit): Promise<void> {
  if (view.refMissing && out.resultSha !== undefined && g.upstream) {
    const finishedAt = out.finishedAt;
    const fetchedAt = g.markers.lastFetchedAt;
    const pending = fetchedAt === null || (finishedAt !== undefined && earlier(fetchedAt, finishedAt));
    if (pending) {
      out.shadow = { status: 'pending' };
      const startedAt = g.markers.lastStartedAt;
      const noStartSinceEnd = startedAt === null || (finishedAt !== undefined && earlier(startedAt, finishedAt));
      // A `busy` result is no start; `error` is, so after it the ordinary freshness threshold holds.
      if (!g.started && noStartSinceEnd) await git.force();
      return;
    }
  }
  const shadow = shadowStatusOf(view);
  if (shadow) out.shadow = shadow;
}

async function readRow(deps: RunListDeps, row: RegistryRow, out: RemoteRunRow, ctx: CallContext): Promise<void> {
  const { git } = ctx;
  // 2.1.158 (`1da8v4m7`): a stored final state answers first — the host (reachable or not) and the record are not asked.
  const stored = readStoredOutcome(deps, row.runId);
  if (stored) {
    applyState(out, viewOf(row.runId, stored.source, stored.fields, stored.state), stored.fields);
    // 2.2.30 (`1btn7zo7`): after the end the mirror is the stored one; a state from the record has none.
    if (ctx.stages) await applyStages(deps, row, out, mirrorSource({ stored }), stored.source === 'record', handoffIdOf(stored.fields));
    if (!ctx.shadows || (out.resultSha === undefined && stored.source !== 'record')) return;
    const g = await shadowGit(git);
    if (!g.repo) return;
    const read = await storedShadowView(deps, row.runId, stored, g.repo, git.listShadows, await git.homeRel());
    if (read) await settleShadow(out, read.shadow, g, git);
    return;
  }
  const host = deps.hosts().find((h) => h.hostId === row.hostId);
  if (host && host.status === 'unreachable') {
    throw new RunReadError('RUN_HOST_UNREACHABLE', RUN_HOST_KNOWN_UNREACHABLE_MESSAGE(host.name ?? host.id));
  }
  // M54 `tc3bz2eq`: the list asks with the supervisor's single-request bounds (connect 2 s, headers 3 s),
  // not `get_run`'s 15 s — a slow host gives its row RUN_HOST_UNREACHABLE and the other rows are not held.
  const answer = await askHost(deps, row.runId, deps.getRun ?? getRunForListOverHttp);
  if (answer.kind === 'unreadable') throw new RunReadError('RUN_RECORD_UNREADABLE', RUN_RECORD_UNREADABLE_MESSAGE, answer.message);
  if (answer.kind === 'run') {
    const view = viewOf(row.runId, 'host', answer.body, answer.body.state as string);
    applyState(out, view, answer.body);
    // 2.1.158 (`1da8v4m7`): the first `finished` from the host is stored.
    storeOutcome(deps, row.runId, 'host', view.state, answer.body);
    // 2.2.30 (`1btn7zo7`): the host's `run.progress` / `run.progressAt` and `run.state`.
    if (ctx.stages) await applyStages(deps, row, out, mirrorSource({ body: answer.body }), false, handoffIdOf(answer.body));
    if (ctx.shadows && out.resultSha !== undefined) {
      const g = await shadowGit(git);
      if (g.repo) {
        // The call's repository and `homeRel`: neither the record path nor the shadow read runs `detect()`.
        const recordAbs = await recordFilePath(deps, g.repo.rootPath, row.runId, { repo: g.repo, homeRel: await git.homeRel() });
        const view = await readShadowFrom(deps, row.runId, out.resultSha, recordAbs, git.listShadows, g.repo);
        await settleShadow(out, view, g, git);
      }
    }
    return;
  }
  // 2.1.193 („Rekord bez czekania na sieć”): step 1 is the call's non-blocking fetch; the record is read from the local refs.
  const n = await git.nonBlocking();
  // The call's repository and memoized `homeRel`: the record path runs neither `detect()` nor a per-row `workspaceHomePath`.
  let found: Awaited<ReturnType<typeof recordPath>>;
  try {
    found = await recordPath(deps, row.runId, answer.trigger, { repo: n.repo, homeRel: await git.homeRel() });
  } catch (err) {
    // The final refusals of step 3 fall only after the decisive fetch; until then the row is pending.
    if (err instanceof RunReadError && NO_RECORD_CODES.has(err.code) && !(await recordSettled(row, git))) {
      throw new RunReadError('RUN_RECORD_PENDING', RUN_RECORD_PENDING_MESSAGE);
    }
    throw err;
  }
  if (readRemoteRunTask(found.record.task) === null) throw new RunReadError('RUN_RECORD_UNREADABLE', RUN_RECORD_UNREADABLE_MESSAGE);
  const fields = found.record as unknown as Record<string, unknown>;
  const stateView = recordView(row.runId, found.record);
  applyState(out, stateView, fields);
  // 2.1.158 (`g9939pj0`, `1da8v4m7`): a found record also stores the final state.
  storeOutcome(deps, row.runId, 'record', stateView.state, fields);
  // 2.2.30 (`1btn7zo7`, `j8svkkoq`): the record carries no mirror — a restored row is `missing` unless not requested.
  if (ctx.stages) await applyStages(deps, row, out, null, true);
  if (!ctx.shadows || n.status === 'skipped' || !n.repo) return;
  const view: RunShadowView =
    found.from === 'head'
      ? { id: `${row.runId}/work`, visible: false, accepted: true }
      : await readShadowFrom(deps, row.runId, `refs/runs/${row.runId}/work`, null, git.listShadows, n.repo);
  const shadow = shadowStatusOf(view);
  if (shadow) out.shadow = shadow;
}

/** Drop the state and stage fields of a row whose read was refused (dto `remote-run-row`: with `readError` neither). */
function clearState(out: RemoteRunRow): void {
  for (const key of [
    'state',
    'outcome',
    'reason',
    'reasonHint',
    'stopSignal',
    'handoff',
    'resultSha',
    'shadow',
    ...TIME_FIELDS,
    'stages',
    'progressAt',
    'stagesStatus',
  ] as const) {
    delete out[key];
  }
}

export async function listRuns(deps: RunListDeps, input: ListRunsInput, options: ListRunsOptions = {}): Promise<ListRunsResult> {
  validate(input);
  if (deps.workspace().home === undefined) return { runs: [], total: 0 };
  const registry = deps.registry();
  const rows = registry.listWindow({ before: input.before ?? null, runId: input.runId ?? null, limit: input.limit });
  const total = registry.count();
  if (rows.length === 0) return { runs: [], total };
  const records = deps.hostRecords();
  const ctx: CallContext = { git: sharedGit(deps), shadows: options.shadows !== false, stages: input.runId !== undefined };
  const runs = await Promise.all(
    rows.map(async (row) => {
      const out = baseRow(row, records);
      try {
        await readRow(deps, row, out, ctx);
      } catch (err) {
        if (!(err instanceof RunReadError)) throw err;
        clearState(out);
        out.readError = { code: err.code, message: err.message };
      }
      return out;
    }),
  );
  return { runs, total };
}
