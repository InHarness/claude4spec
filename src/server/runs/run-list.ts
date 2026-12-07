import type { GitShadow } from '../../shared/git.js';
import type { RemoteRunRow, RemoteRunShadowStatus } from '../../shared/runs.js';
import type { RemoteRunRow as RegistryRow } from './remote-run-registry.js';
import {
  RUN_RECORD_UNREADABLE_MESSAGE,
  RunReadError,
  askHost,
  lineageOf,
  readShadowFrom,
  recordFilePath,
  recordPath,
  recordView,
  viewOf,
  type FetchedRepo,
  type RunReadDeps,
  type RunShadowView,
  type RunView,
} from './run-read.js';
import { readRemoteRunTask } from './remote-run-registry.js';
import { getRunOverHttp } from './runner-runs-client.js';

/**
 * M55 — `list_runs` (spec-operation `list-runs`, 2.1.124): one window of the
 * workspace's Remote Runs, newest first, with the state of each and the status
 * of its shadow (dto `remote-run-row`).
 *
 * - **Window.** The registry rows by `run_id DESC`, with the cursor `before`
 *   and `limit` of the API layer; `runId` narrows to one row (`gsw1z1h3`).
 * - **State.** Read the way `get_run` reads it ({@link askHost}, then on `404`
 *   the path to the record in git, `g9939pj0`), for every row in parallel.
 *   A host the runner-host supervisor knows as `unreachable` is not asked: its
 *   rows carry `RUN_HOST_UNREACHABLE`. A `protocol-mismatch` host is treated as
 *   `get_run` treats it.
 * - **Refusal of a row.** A {@link RunReadError} of one row becomes that row's
 *   `readError` (code and wording of `get_run`), never a refusal of the list.
 * - **Shadow.** ONE `probeRepo()`, ONE `fetch()` and ONE shadow list
 *   (M28 `dadc3w49`) per call, shared by every row with `resultSha`; the
 *   shadow's flags collapse to `shadow.status` (accepted → superseded →
 *   visible → filtered → missing).
 * - **No repository.** Without a detected repository, or with `fetch()`
 *   `skipped`, the rows carry no `shadow`.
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

export interface RunListDeps extends RunReadDeps {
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

/** The git of one call: one probe, one fetch, one shadow list — each at most once, only when a row needs it. */
function sharedGit(deps: RunReadDeps) {
  let fetched: Promise<FetchedRepo & { shadows: boolean }> | undefined;
  let listed: Promise<GitShadow[] | null> | undefined;
  return {
    fetched: () =>
      (fetched ??= (async () => {
        const repo = await deps.git.probeRepo();
        if (!repo) return { repo: null, shadows: false };
        // ASSUMPTION:dev-0007 — a fetch that fails does not refuse: rows are read from the local refs.
        const result = await deps.git.fetch();
        return { repo, shadows: result.status !== 'skipped' };
      })()),
    listShadows: () => (listed ??= deps.git.listShadows()),
  };
}

async function readRow(deps: RunListDeps, row: RegistryRow, out: RemoteRunRow, git: ReturnType<typeof sharedGit>): Promise<void> {
  const host = deps.hosts().find((h) => h.hostId === row.hostId);
  if (host && host.status === 'unreachable') {
    throw new RunReadError('RUN_HOST_UNREACHABLE', RUN_HOST_KNOWN_UNREACHABLE_MESSAGE(host.name ?? host.id));
  }
  const answer = await askHost(deps, row.runId, deps.getRun ?? getRunOverHttp);
  if (answer.kind === 'unreadable') throw new RunReadError('RUN_RECORD_UNREADABLE', RUN_RECORD_UNREADABLE_MESSAGE, answer.message);
  if (answer.kind === 'run') {
    const view = viewOf(row.runId, 'host', answer.body, answer.body.state as string);
    applyState(out, view, answer.body);
    if (out.resultSha !== undefined) {
      const g = await git.fetched();
      if (g.repo && g.shadows) {
        const recordAbs = await recordFilePath(deps, g.repo.rootPath, row.runId);
        const shadow = shadowStatusOf(await readShadowFrom(deps, row.runId, out.resultSha, recordAbs, git.listShadows));
        if (shadow) out.shadow = shadow;
      }
    }
    return;
  }
  const g = await git.fetched();
  const found = await recordPath(deps, row.runId, answer.trigger, { repo: g.repo });
  if (readRemoteRunTask(found.record.task) === null) throw new RunReadError('RUN_RECORD_UNREADABLE', RUN_RECORD_UNREADABLE_MESSAGE);
  const fields = found.record as unknown as Record<string, unknown>;
  applyState(out, recordView(row.runId, found.record), fields);
  if (!g.shadows) return;
  const view: RunShadowView =
    found.from === 'head'
      ? { id: `${row.runId}/work`, visible: false, accepted: true }
      : await readShadowFrom(deps, row.runId, `refs/runs/${row.runId}/work`, null, git.listShadows);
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
