import { Router, type Response } from 'express';
import type { WorkflowRunRow } from '../../shared/entities.js';
import type { RemoteRunRow } from '../../shared/runs.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import { RunListError, type ListRunsInput } from '../runs/run-list.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { isValidWorkflowRunId, type WorkflowRunsRoot } from '../workflows/run-file.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { errorHandler } from './errors.js';
import {
  deriveLocalWorkflowRuns,
  readLocalWorkflowRunFiles,
  readQueuedWorkflowRuns,
  type LocalWorkflowRun,
  type LocalWorkflowRunsQueue,
  type LocalWorkflowRunsSource,
  type QueuedWorkflowRun,
} from './workflow-runs.js';
import { WORKSPACE_RUNS_DEFAULT_LIMIT, WORKSPACE_RUNS_MAX_LIMIT } from './workspace-runs.js';

/**
 * 2.1.161 — M66 (Workflow Runs), API (L4 `zr4pu38c`), Project Scoping (L10
 * `stke4n4t`): `własny router: /api/workspace/workflow-runs`, outside the
 * project prefix (endpoint `get-api-workspace-workflow-runs`, dto
 * `workflow-run-row`).
 *
 *  - `GET /` — one window of the workflow runs of the whole workspace, local
 *    runs and Remote Runs, newest first, in one row shape
 *    ({@link WorkflowRunRow}, M66 `anmj4ion` „Przebieg w dwóch miejscach”).
 *    Sources: the local runs of every project of the workspace, read from its
 *    root of the `workflow-runs` kind in that project's context, and the
 *    Remote Runs of `list_runs`, read in process.
 *  - **Window.** Rows by `createdAt` DESC, a tie broken by `id` (then by the
 *    project). `limit` keeps the layer's values (1–200, default 50). Two
 *    cursors instead of `offset`, because new runs would shift the window
 *    while polling: `beforeLocal` — the position `(createdAt, projectId, id)`
 *    of the oldest local run the client loaded, written
 *    `<createdAt>,<projectId>,<id>` — and `beforeRun` — the runId of the
 *    oldest Remote Run it loaded (`list_runs`' own cursor `before`). The route
 *    reads up to `limit` local runs older than `beforeLocal` and the
 *    `list_runs` window before `beforeRun`, merges both and answers the first
 *    `limit` rows; a row cut from one source comes back in the next window,
 *    since that source's cursor did not move past it. The end of the list is
 *    a window shorter than `limit`. A bad value is `400 INVALID_ARGS`.
 *  - **Skipped rows.** An unreadable run file, a file of another
 *    `$schemaVersion` than 3, or a project without the root leaves rows out and
 *    never refuses the list. A refused Remote Run read is the row's
 *    `readError`, as in `list_runs`.
 *  - **No deduplication** (open question #99): a Remote Run and a local run
 *    are rows of their own sources, never joined.
 *  - **No state** between requests (`stke4n4t`): every request reads the runs
 *    of every project again.
 *  - **State only for the window.** The run files of every project give the
 *    positions `(createdAt, projectId, id)`; the window is cut from them
 *    (`beforeLocal`, order, `limit`) before any state is derived, and only the
 *    runs in the window are derived — their description, commit repository,
 *    loop lock and workflow thread — each project's in its own context, the
 *    projects in parallel. A run whose state cannot be derived keeps its row
 *    with the state read from its file alone (no loop lock), so the window is
 *    never shortened by it.
 *  - **Both sources at once.** The local window and the `list_runs` window are
 *    read in parallel; the answer waits for the slower of the two.
 *  - **Names on demand.** A project's name is read only when one of its rows —
 *    local, or a Remote Run of it — is in the answer, at most once per request,
 *    and never kept between requests.
 *  - 2.2.43 (M66 `hh5isgym`, `5mi1wft5`; L10 `stke4n4t`): **the start queue.**
 *    The local sources include the entries of the start queue, read from the
 *    workspace's register; their payload is read in the context of the owner
 *    project. A run without a file with a live entry or a trace is a local row
 *    (`deferred` or `not-started`) of its owner (`projectId`), `createdAt` the
 *    moment its entry was admitted, `input` from the payload. A local row
 *    carries `queuePosition` or `queueExit`; a Remote Run's row never does.
 *    The window and its cursors are unchanged: a queued row takes its place
 *    by `(createdAt, projectId, id)` like a run file.
 */

/** One project of the workspace as the list reads it. */
export interface WorkspaceWorkflowRunsProject {
  projectId: string;
  /**
   * The project's name (its `config.json` `name`, else its id). A function is
   * called only when a row of the project is in the answer, at most once per
   * request.
   */
  projectName: string | (() => string);
  /**
   * The file phase: the run files of the project's `workflow-runs` root, an
   * unreadable file or one of another `$schemaVersion` than 3 left out;
   * `null` — the project has no such root.
   */
  listRunFiles: () => Promise<WorkflowRunFile[] | null>;
  /**
   * The state phase, in the project's context: the local runs of the given
   * files, one per file, in their order.
   */
  deriveRuns: (files: readonly WorkflowRunFile[]) => Promise<LocalWorkflowRun[]>;
  /**
   * 2.2.43 (M66 `hh5isgym`): the project's runs without a file (none of
   * `fileIds`) that have a live start-queue entry or a trace, by the
   * workspace's register, the payload read in the project's context. Absent —
   * nothing is queued.
   */
  listQueuedRuns?: (fileIds: ReadonlySet<string>) => Promise<QueuedWorkflowRun[]>;
}

/** How a project's local runs are read: its file phase, its state phase and its queued runs. */
export type WorkspaceWorkflowRunsReader = Pick<WorkspaceWorkflowRunsProject, 'listRunFiles' | 'deriveRuns' | 'listQueuedRuns'>;

export interface WorkspaceWorkflowRunsRouterDeps {
  /** The projects of the workspace, read per request. */
  projects: () => ReadonlyArray<WorkspaceWorkflowRunsProject>;
  /** One window of `list_runs` (spec-operation `list-runs`), read in process. */
  listRemoteRuns: (input: ListRunsInput) => Promise<RemoteRunRow[]>;
  /** Where a project whose runs could not be read at all is reported; the list goes on without it. */
  log?: (message: string, err?: unknown) => void;
}

/** The position of a local run in the list: the `beforeLocal` cursor. */
export interface LocalRunPosition {
  createdAt: string;
  projectId: string;
  id: string;
}

class InvalidWindowQuery extends Error {}

/** One query value as a string; a repeated parameter (`?a=1&a=2`) is refused. */
function single(raw: unknown, name: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') throw new InvalidWindowQuery(`\`${name}\` must be given once`);
  return raw;
}

/** `<createdAt>,<projectId>,<id>` → the position; the time holds no comma and the run id none either. */
export function parseLocalCursor(raw: string): LocalRunPosition {
  const first = raw.indexOf(',');
  const last = raw.lastIndexOf(',');
  if (first <= 0 || last <= first + 1 || last === raw.length - 1) {
    throw new InvalidWindowQuery('`beforeLocal` must be `<createdAt>,<projectId>,<id>`');
  }
  const createdAt = raw.slice(0, first);
  const projectId = raw.slice(first + 1, last);
  const id = raw.slice(last + 1);
  if (Number.isNaN(Date.parse(createdAt))) throw new InvalidWindowQuery('`beforeLocal` must start with an ISO time');
  if (!isValidWorkflowRunId(id)) throw new InvalidWindowQuery('`beforeLocal` must end with a workflow run id');
  return { createdAt, projectId, id };
}

/** The cursor of a local row, as a client writes `beforeLocal`. */
export function localCursorOf(row: Pick<WorkflowRunRow, 'createdAt' | 'projectId' | 'id'>): string {
  return `${row.createdAt},${row.projectId},${row.id}`;
}

/** `limit` (1–200, default 50), `beforeLocal` and `beforeRun` — a bad value is `INVALID_ARGS`, never replaced. */
export function parseWindowQuery(query: Record<string, unknown>): { limit: number; beforeLocal?: LocalRunPosition; beforeRun?: string } {
  const rawLimit = single(query.limit, 'limit');
  let limit = WORKSPACE_RUNS_DEFAULT_LIMIT;
  if (rawLimit !== undefined) {
    const n = /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > WORKSPACE_RUNS_MAX_LIMIT) {
      throw new InvalidWindowQuery(`\`limit\` must be an integer from 1 to ${WORKSPACE_RUNS_MAX_LIMIT}`);
    }
    limit = n;
  }
  const out: { limit: number; beforeLocal?: LocalRunPosition; beforeRun?: string } = { limit };
  const beforeLocal = single(query.beforeLocal, 'beforeLocal');
  if (beforeLocal !== undefined) out.beforeLocal = parseLocalCursor(beforeLocal);
  const beforeRun = single(query.beforeRun, 'beforeRun');
  if (beforeRun !== undefined) {
    if (!RUN_ID_PATTERN.test(beforeRun)) throw new InvalidWindowQuery('`beforeRun` must be a runId');
    out.beforeRun = beforeRun;
  }
  return out;
}

/**
 * The list's order: `createdAt` DESC, then `id` DESC, then `projectId` DESC.
 * Negative when `a` comes first (is newer). Times compare as instants; a value
 * that is not a time compares as text.
 */
export function compareNewestFirst(a: LocalRunPosition, b: LocalRunPosition): number {
  const ta = Date.parse(a.createdAt);
  const tb = Date.parse(b.createdAt);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
    if (ta !== tb) return tb - ta;
  } else if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? 1 : -1;
  }
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  if (a.projectId !== b.projectId) return a.projectId < b.projectId ? 1 : -1;
  return 0;
}

/**
 * dto `workflow-run-row`, field `state`: `running` → `running`; `finished` →
 * `handoff.runState`, else `done` (a `failed` report from before the loop
 * started, M66 `6eai970x`); before the engine starts (`queued`, `preparing`)
 * and a state the master does not know: verbatim (M55 `d8r8kkrd`).
 */
export function remoteRunState(row: Pick<RemoteRunRow, 'state' | 'handoff'>): string | undefined {
  if (row.state === undefined) return undefined;
  if (row.state === 'running') return 'running';
  if (row.state === 'finished') return row.handoff?.runState ?? 'done';
  return row.state;
}

/**
 * A Remote Run as a {@link WorkflowRunRow}; `where` carries its host.
 * `createdAt` is the row's `createdAt` — the dispatch moment decoded from the
 * runId; `finishedAt` comes from the row, never with `readError`.
 */
export function remoteWorkflowRunRow(run: RemoteRunRow, nameOf: (projectId: string) => string): WorkflowRunRow {
  const projectId = run.artifact?.projectId ?? run.projectId ?? '';
  const where: WorkflowRunRow['where'] = {
    kind: 'remote',
    hostId: run.host.hostId,
    ...(run.host.label !== undefined ? { label: run.host.label } : {}),
    ...(run.host.hostName !== undefined ? { hostName: run.host.hostName } : {}),
  };
  const row: WorkflowRunRow = { where, id: run.runId, projectId, projectName: nameOf(projectId), createdAt: run.createdAt };
  if (run.workflow !== undefined) row.workflowProject = run.workflow;
  if (run.artifact) row.input = { ...run.artifact };
  if (run.readError) {
    row.readError = { ...run.readError };
    return row;
  }
  const state = remoteRunState(run);
  if (state !== undefined) row.state = state;
  if (run.state === 'finished' && run.outcome !== undefined) row.outcome = run.outcome;
  const endReason = (run.handoff as { endReason?: unknown } | undefined)?.endReason;
  if (typeof endReason === 'string' && endReason !== '') row.endReason = endReason;
  if (typeof run.finishedAt === 'string' && run.finishedAt !== '') row.finishedAt = run.finishedAt;
  return row;
}

/** A local run of `project` as a {@link WorkflowRunRow}; `where.kind` is `local`. */
export function localWorkflowRunRow(run: LocalWorkflowRun, project: { projectId: string; projectName: string }): WorkflowRunRow {
  const { file } = run;
  return {
    where: { kind: 'local' },
    id: file.id,
    projectId: project.projectId,
    projectName: project.projectName,
    workflowProject: file.workflowProject,
    ...(file.draft ? { draft: true } : {}),
    input: { ...file.input },
    state: run.state,
    ...(file.done && file.endReason ? { endReason: file.endReason } : {}),
    createdAt: file.createdAt,
    // 2.2.8 — only a closed run carries it; a file without the field gives a row without it.
    ...(file.done && typeof file.finishedAt === 'string' && file.finishedAt !== '' ? { finishedAt: file.finishedAt } : {}),
    ...(run.threadId ? { threadId: run.threadId } : {}),
    ...(run.queuePosition ? { queuePosition: { ...run.queuePosition } } : {}),
    ...(run.queueExit ? { queueExit: { ...run.queueExit } } : {}),
  };
}

/**
 * 2.2.43 (M66 `hh5isgym`): a run without a file — a queued new start or its
 * exit trace — as a local {@link WorkflowRunRow} of the entry's owner.
 */
export function queuedWorkflowRunRow(run: QueuedWorkflowRun, projectName: string): WorkflowRunRow {
  return {
    where: { kind: 'local' },
    id: run.id,
    projectId: run.projectId,
    projectName,
    ...(run.workflowProject ? { workflowProject: run.workflowProject } : {}),
    ...(run.draft ? { draft: true } : {}),
    ...(run.input ? { input: { ...run.input } } : {}),
    state: run.state,
    createdAt: run.createdAt,
    ...(run.queuePosition ? { queuePosition: { ...run.queuePosition } } : {}),
    ...(run.queueExit ? { queueExit: { ...run.queueExit } } : {}),
  };
}

/** The queued runs of a project's start queue, read now; a payload out of reach leaves the row without `input`. */
function listQueuedRunsOf(queue: LocalWorkflowRunsQueue): (fileIds: ReadonlySet<string>) => Promise<QueuedWorkflowRun[]> {
  return (fileIds) => Promise.resolve().then(() => readQueuedWorkflowRuns(queue, fileIds));
}

/**
 * The run files of a `workflow-runs` root as the workspace's list reads them:
 * a file that cannot be read for any reason — I/O errors included — or one of
 * another `$schemaVersion` than 3 leaves only itself out.
 */
function listRunFilesOf(runsRoot: WorkflowRunsRoot): Promise<WorkflowRunFile[]> {
  return Promise.resolve().then(() => readLocalWorkflowRunFiles({ runsRoot, skipUnreadableFiles: true }));
}

/**
 * The state of the given run files without a project context: no loop lock and
 * no workflow thread, since only a built context holds either — the state
 * read from the file alone (`done`, `waiting`, else `interrupted`).
 */
export function deriveRunsWithoutContext(files: readonly WorkflowRunFile[], queue?: LocalWorkflowRunsQueue): Promise<LocalWorkflowRun[]> {
  const project: Pick<WorkflowStartProject, 'repoRootFor' | 'workflowSource'> = {
    repoRootFor: () => null,
    // Never called: the description reader below answers for it.
    workflowSource: undefined as unknown as WorkflowStartProject['workflowSource'],
  };
  return deriveLocalWorkflowRuns({ project, ...(queue ? { queue } : {}) }, files, async () => ({
    ok: false,
    code: 'PROJECT_CONTEXT_UNAVAILABLE',
    message: 'the project has no built context',
  }));
}

/**
 * The local runs of a project read without its context (none is built now):
 * its root's files, the state derived by {@link deriveRunsWithoutContext}.
 * 2.2.43: with `queue`, its queue fields and its runs without a file, by the
 * workspace's register (the payload out of reach without a context).
 */
export function readRunsWithoutContext(runsRoot: WorkflowRunsRoot, queue?: LocalWorkflowRunsQueue): WorkspaceWorkflowRunsReader {
  return {
    listRunFiles: () => listRunFilesOf(runsRoot),
    deriveRuns: (files) => deriveRunsWithoutContext(files, queue),
    ...(queue ? { listQueuedRuns: listQueuedRunsOf(queue) } : {}),
  };
}

/**
 * The local runs of a built project, in its context: its root's files, and the
 * state of the given files with its description reader, commit repositories
 * and thread store.
 */
export function readRunsInContext(source: Omit<LocalWorkflowRunsSource, 'skipUnreadableFiles'>): WorkspaceWorkflowRunsReader {
  return {
    listRunFiles: () => listRunFilesOf(source.runsRoot),
    deriveRuns: (files) => deriveLocalWorkflowRuns(source, files),
    ...(source.queue ? { listQueuedRuns: listQueuedRunsOf(source.queue) } : {}),
  };
}

/**
 * A project's reader resolved on first use and kept for the request: `resolve`
 * runs when the run files are first listed (a failure there is the project's
 * read failure); `null` — the project has no `workflow-runs` root.
 */
export function lazyWorkflowRunsReader(resolve: () => WorkspaceWorkflowRunsReader | null): WorkspaceWorkflowRunsReader {
  let reader: Promise<WorkspaceWorkflowRunsReader | null> | undefined;
  const readerOf = () => (reader ??= Promise.resolve().then(resolve));
  return {
    listRunFiles: async () => {
      const r = await readerOf();
      return r ? r.listRunFiles() : null;
    },
    deriveRuns: async (files) => {
      const r = await readerOf();
      return r ? r.deriveRuns(files) : deriveRunsWithoutContext(files);
    },
    listQueuedRuns: async (fileIds) => {
      const r = await readerOf();
      return r?.listQueuedRuns ? r.listQueuedRuns(fileIds) : [];
    },
  };
}

/**
 * One local run in the list before its state is derived: its file and its
 * project — or, 2.2.43, a run without a file read from the start queue, its
 * row already known.
 */
type LocalRunEntry =
  | { project: WorkspaceWorkflowRunsProject; file: WorkflowRunFile; queued?: undefined }
  | { project: WorkspaceWorkflowRunsProject; queued: QueuedWorkflowRun; file?: undefined };

function positionOf(entry: LocalRunEntry): LocalRunPosition {
  if (entry.queued) return { createdAt: entry.queued.createdAt, projectId: entry.project.projectId, id: entry.queued.id };
  return { createdAt: entry.file.createdAt, projectId: entry.project.projectId, id: entry.file.id };
}

/** A run with the state read from its file alone: no loop lock, no repository, no thread. */
async function runOfFileAlone(file: WorkflowRunFile): Promise<LocalWorkflowRun> {
  // `deriveRunsWithoutContext` answers one run per file and never fails on one.
  return (await deriveRunsWithoutContext([file]))[0]!;
}

/**
 * The state of one project's runs in the window, one run per file in their
 * order. When the project's state phase fails, each file is derived alone; a
 * file whose state still cannot be derived keeps its row with the state read
 * from the file alone, and the failure is reported.
 */
async function deriveWindowRuns(
  project: WorkspaceWorkflowRunsProject,
  files: readonly WorkflowRunFile[],
  log: WorkspaceWorkflowRunsRouterDeps['log'],
): Promise<LocalWorkflowRun[]> {
  try {
    const runs = await project.deriveRuns(files);
    if (runs.length === files.length) return runs;
  } catch {
    // Derived again file by file below, so one run never takes the others with it.
  }
  const runs: LocalWorkflowRun[] = [];
  for (const file of files) {
    try {
      const [run] = await project.deriveRuns([file]);
      if (run) {
        runs.push(run);
        continue;
      }
      throw new Error('no run was derived');
    } catch (err) {
      log?.(`the state of workflow run '${file.id}' of project '${project.projectId}' could not be derived`, err);
      runs.push(await runOfFileAlone(file));
    }
  }
  return runs;
}

/**
 * Up to `limit` local rows older than `beforeLocal`, newest first: the run
 * files of every project give the positions, the window is cut from them, and
 * only the runs in the window get their state — each project's in its own
 * context, the projects in parallel. A project whose files cannot be read is
 * reported and leaves only its rows out. The rows carry no project name yet:
 * the router names only the rows of its answer.
 */
async function localWindow(
  projects: ReadonlyArray<WorkspaceWorkflowRunsProject>,
  limit: number,
  beforeLocal: LocalRunPosition | undefined,
  log: WorkspaceWorkflowRunsRouterDeps['log'],
): Promise<NamedLater[]> {
  const perProject = await Promise.all(
    projects.map(async (project): Promise<LocalRunEntry[]> => {
      try {
        const files = await project.listRunFiles();
        if (!files) return [];
        const entries: LocalRunEntry[] = files.map((file) => ({ project, file }));
        // 2.2.43 (M66 `hh5isgym`): the project's runs without a file, by the start queue.
        if (project.listQueuedRuns) {
          try {
            const queued = await project.listQueuedRuns(new Set(files.map((file) => file.id)));
            for (const run of queued) entries.push({ project, queued: run });
          } catch (err) {
            log?.(`the start queue of project '${project.projectId}' could not be read`, err);
          }
        }
        return entries;
      } catch (err) {
        log?.(`the workflow runs of project '${project.projectId}' could not be read`, err);
        return [];
      }
    }),
  );
  const window = perProject
    .flat()
    .filter((entry) => beforeLocal === undefined || compareNewestFirst(positionOf(entry), beforeLocal) > 0)
    .sort((a, b) => compareNewestFirst(positionOf(a), positionOf(b)))
    .slice(0, limit);

  // The window's run files grouped by project, in window order within each group.
  const groups = new Map<WorkspaceWorkflowRunsProject, Array<{ entry: LocalRunEntry; file: WorkflowRunFile }>>();
  for (const entry of window) {
    if (!entry.file) continue;
    const item = { entry, file: entry.file };
    const group = groups.get(entry.project);
    if (group) group.push(item);
    else groups.set(entry.project, [item]);
  }
  const runs = new Map<LocalRunEntry, LocalWorkflowRun>();
  await Promise.all(
    [...groups].map(async ([project, items]) => {
      const derived = await deriveWindowRuns(
        project,
        items.map((item) => item.file),
        log,
      );
      for (const [k, item] of items.entries()) runs.set(item.entry, derived[k] ?? (await runOfFileAlone(item.file)));
    }),
  );
  // Every file entry of the window is in one group, so every one has its run; a queued run is its own row.
  return window.map((entry) => ({
    row: entry.queued
      ? queuedWorkflowRunRow({ ...entry.queued, projectId: entry.project.projectId }, '')
      : localWorkflowRunRow(runs.get(entry)!, { projectId: entry.project.projectId, projectName: '' }),
    project: entry.project,
  }));
}

/** A row of the answer before its project name is read; `project` — the project it is named after, if known. */
interface NamedLater {
  row: WorkflowRunRow;
  project: WorkspaceWorkflowRunsProject | undefined;
}

function refuse(res: Response, message: string) {
  return res.status(400).json({ error: { code: 'INVALID_ARGS', message } });
}

export function workspaceWorkflowRunsRouter(deps: WorkspaceWorkflowRunsRouterDeps): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    let query: ReturnType<typeof parseWindowQuery>;
    try {
      query = parseWindowQuery(req.query as Record<string, unknown>);
    } catch (err) {
      if (err instanceof InvalidWindowQuery) return refuse(res, err.message);
      return next(err);
    }
    try {
      const { limit, beforeLocal, beforeRun } = query;
      const projects = deps.projects();
      const byId = new Map(projects.map((p) => [p.projectId, p] as const));
      // Each project's name read at most once per request, only for the rows answered.
      const names = new Map<WorkspaceWorkflowRunsProject, string>();
      const nameOf = ({ row, project }: NamedLater): string => {
        if (!project) return row.projectId;
        let name = names.get(project);
        if (name === undefined) {
          name = typeof project.projectName === 'function' ? project.projectName() : project.projectName;
          names.set(project, name);
        }
        return name;
      };

      // Both sources at once. Each project in its own context; one that cannot
      // be read leaves only its rows out.
      const [local, remoteRuns] = await Promise.all([
        localWindow(projects, limit, beforeLocal, deps.log),
        Promise.resolve().then(() => deps.listRemoteRuns({ limit, ...(beforeRun !== undefined ? { before: beforeRun } : {}) })),
      ]);
      const remote = remoteRuns.map((run): NamedLater => {
        const row = remoteWorkflowRunRow(run, () => '');
        return { row, project: byId.get(row.projectId) };
      });

      // No deduplication (#99): both sources keep their rows.
      const answered = [...local, ...remote].sort((a, b) => compareNewestFirst(a.row, b.row)).slice(0, limit);
      const data: WorkflowRunRow[] = answered.map((entry) => {
        entry.row.projectName = nameOf(entry);
        return entry.row;
      });
      return res.status(200).json({ data });
    } catch (err) {
      if (err instanceof RunListError) return refuse(res, err.message);
      return next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
