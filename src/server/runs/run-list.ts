import type { GitShadow } from '../../shared/git.js';
import type { GitRepoRoot } from '../services/git.js';
import type { RemoteRunRow, RemoteRunShadowStatus } from '../../shared/runs.js';
import type { RemoteRunRow as RegistryRow } from './remote-run-registry.js';
import {
  RUN_RECORD_UNREADABLE_MESSAGE,
  RunReadError,
  askHost,
  lineageOf,
  readShadowFrom,
  readStoredOutcome,
  recordFilePath,
  recordPath,
  recordView,
  storedShadowView,
  storeOutcome,
  viewOf,
  type FetchedRepo,
  type RunReadDeps,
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
 * - **Record path.** A row the host no longer knows goes the path of
 *   `get_run` (`g9939pj0`) with its blocking `fetch()`, once per call.
 * - **Stored final state** (2.1.158, `1da8v4m7`). A row with a stored final
 *   state (`remote_run_outcome`) takes it and asks neither the host nor the
 *   record; a row read as `finished` from the source stores it once. A row
 *   with `readError` stores nothing.
 */

export type RunListErrorCode = 'INVALID_ARGS';

/** `kodyBledow` of `list-runs`. */
export const LIST_RUNS_ERROR_CODES: readonly RunListErrorCode[] = ['INVALID_ARGS'];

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
}

export interface ListRunsInput {
  /** Only rows strictly older than this runId. */
  before?: string;
  /** Only the row of this runId. */
  runId?: string;
  /** At most this many rows; a positive integer. */
  limit: number;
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

/** The registry part of a row: identity, project, workflow, artifact, parent and host. */
function baseRow(row: RegistryRow, records: RunListHostRecord[]): RemoteRunRow {
  const out: RemoteRunRow = { runId: row.runId, createdAt: row.createdAt, host: { hostId: row.hostId } };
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
  let fetched: Promise<FetchedRepo & { shadows: boolean }> | undefined;
  let shadowSide: Promise<ShadowGit> | undefined;
  let listed: Promise<GitShadow[] | null> | undefined;
  let forced: Promise<void> | undefined;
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
    fetched: () =>
      (fetched ??= (async () => {
        const r = await repo();
        if (!r) return { repo: null, shadows: false };
        // ASSUMPTION:dev-0007 — a fetch that fails does not refuse: rows are read from the local refs.
        const result = await deps.git.fetch();
        return { repo: r, homeRel: await homeRel(), shadows: result.status !== 'skipped' };
      })()),
    shadows: () =>
      (shadowSide ??= (async (): Promise<ShadowGit> => {
        const none: ShadowGit = { repo: null, upstream: false, started: false, markers: NO_MARKERS };
        const r = await repo();
        if (!r) return none;
        // The list never waits for the network: the fetch, if it starts, runs in the background.
        const result = await deps.git.fetchNonBlocking();
        if (result.status === 'skipped') return none;
        return { repo: r, upstream: result.status !== 'no-upstream', started: result.status === 'started', markers: await deps.git.fetchMarkers() };
      })()),
    /** The shadow list, read at most once per call, over the repository probed once by `repo()`. */
    listShadows: () => (listed ??= repo().then((r) => (r ? deps.git.listShadows(undefined, r) : null))),
    /** The forced fetch: at most once per call; one fetch settles every `pending` row. */
    force: () =>
      (forced ??= deps.git.fetchNonBlocking({ force: true }).then(
        () => undefined,
        () => undefined,
      )),
  };
}

type CallGit = ReturnType<typeof sharedGit>;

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

async function readRow(deps: RunListDeps, row: RegistryRow, out: RemoteRunRow, git: CallGit): Promise<void> {
  // 2.1.158 (`1da8v4m7`): a stored final state answers first — the host (reachable or not) and the record are not asked.
  const stored = readStoredOutcome(deps, row.runId);
  if (stored) {
    applyState(out, viewOf(row.runId, stored.source, stored.fields, stored.state), stored.fields);
    if (out.resultSha === undefined && stored.source !== 'record') return;
    const g = await git.shadows();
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
    if (out.resultSha !== undefined) {
      const g = await git.shadows();
      if (g.repo) {
        // The call's repository and `homeRel`: neither the record path nor the shadow read runs `detect()`.
        const recordAbs = await recordFilePath(deps, g.repo.rootPath, row.runId, { repo: g.repo, homeRel: await git.homeRel() });
        const view = await readShadowFrom(deps, row.runId, out.resultSha, recordAbs, git.listShadows, g.repo);
        await settleShadow(out, view, g, git);
      }
    }
    return;
  }
  const g = await git.fetched();
  // The call's repository and memoized `homeRel`: the record path runs neither `detect()` nor a per-row `workspaceHomePath`.
  const found = await recordPath(deps, row.runId, answer.trigger, { repo: g.repo, homeRel: g.homeRel });
  if (readRemoteRunTask(found.record.task) === null) throw new RunReadError('RUN_RECORD_UNREADABLE', RUN_RECORD_UNREADABLE_MESSAGE);
  const fields = found.record as unknown as Record<string, unknown>;
  const stateView = recordView(row.runId, found.record);
  applyState(out, stateView, fields);
  // 2.1.158 (`g9939pj0`, `1da8v4m7`): a found record also stores the final state.
  storeOutcome(deps, row.runId, 'record', stateView.state, fields);
  if (!g.shadows || !g.repo) return;
  const view: RunShadowView =
    found.from === 'head'
      ? { id: `${row.runId}/work`, visible: false, accepted: true }
      : await readShadowFrom(deps, row.runId, `refs/runs/${row.runId}/work`, null, git.listShadows, g.repo);
  const shadow = shadowStatusOf(view);
  if (shadow) out.shadow = shadow;
}

/** Drop the state fields of a row whose read was refused (dto `remote-run-row`: with `readError` no state). */
function clearState(out: RemoteRunRow): void {
  for (const key of ['state', 'outcome', 'reason', 'reasonHint', 'stopSignal', 'handoff', 'resultSha', 'shadow', ...TIME_FIELDS] as const) {
    delete out[key];
  }
}

export async function listRuns(deps: RunListDeps, input: ListRunsInput): Promise<ListRunsResult> {
  validate(input);
  if (deps.workspace().home === undefined) return { runs: [], total: 0 };
  const registry = deps.registry();
  const rows = registry.listWindow({ before: input.before ?? null, runId: input.runId ?? null, limit: input.limit });
  const total = registry.count();
  if (rows.length === 0) return { runs: [], total };
  const records = deps.hostRecords();
  const git = sharedGit(deps);
  const runs = await Promise.all(
    rows.map(async (row) => {
      const out = baseRow(row, records);
      try {
        await readRow(deps, row, out, git);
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
