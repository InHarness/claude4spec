import { Router, type Response } from 'express';
import type { WorkflowRunRow } from '../../shared/entities.js';
import type { RemoteRunRow } from '../../shared/runs.js';
import { RunListError, type ListRunsInput } from '../runs/run-list.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { isValidWorkflowRunId, type WorkflowRunsRoot } from '../workflows/run-file.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { errorHandler } from './errors.js';
import { readLocalWorkflowRuns, type LocalWorkflowRun, type LocalWorkflowRunsSource } from './workflow-runs.js';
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
 */

/** One project of the workspace as the list reads it. */
export interface WorkspaceWorkflowRunsProject {
  projectId: string;
  /** The project's name (its `config.json` `name`, else its id). */
  projectName: string;
  /** The project's local runs, read in its context; `null` — the project has no `workflow-runs` root. */
  readRuns: () => Promise<LocalWorkflowRun[] | null>;
}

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

/** A Remote Run as a {@link WorkflowRunRow}; `where` carries its host. */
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
  return row;
}

/** A local run of `project` as a {@link WorkflowRunRow}; `where.kind` is `local`. */
export function localWorkflowRunRow(run: LocalWorkflowRun, project: Pick<WorkspaceWorkflowRunsProject, 'projectId' | 'projectName'>): WorkflowRunRow {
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
    ...(run.threadId ? { threadId: run.threadId } : {}),
  };
}

/**
 * The local runs of a project read without its context (none is built now):
 * its root's files, the state derived without the loop lock and without a
 * workflow thread, since only a built context holds either.
 */
export function readRunsWithoutContext(runsRoot: WorkflowRunsRoot): Promise<LocalWorkflowRun[]> {
  const project: Pick<WorkflowStartProject, 'repoRootFor' | 'workflowSource'> = {
    repoRootFor: () => null,
    // Never called: the description reader below answers for it.
    workflowSource: undefined as unknown as WorkflowStartProject['workflowSource'],
  };
  return readLocalWorkflowRuns({ runsRoot, project, skipUnreadableFiles: true }, async () => ({
    ok: false,
    code: 'PROJECT_CONTEXT_UNAVAILABLE',
    message: 'the project has no built context',
  }));
}

/**
 * The local runs of a built project, in its context. A file that cannot be
 * read for any reason — I/O errors included — leaves only its own row out.
 */
export function readRunsInContext(source: LocalWorkflowRunsSource): Promise<LocalWorkflowRun[]> {
  return readLocalWorkflowRuns({ ...source, skipUnreadableFiles: true });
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
      const names = new Map(projects.map((p) => [p.projectId, p.projectName] as const));
      const nameOf = (projectId: string) => names.get(projectId) ?? projectId;

      // Each project in its own context; one that cannot be read leaves only its rows out.
      const perProject = await Promise.all(
        projects.map(async (project) => {
          try {
            const runs = await project.readRuns();
            return runs ? runs.map((run) => localWorkflowRunRow(run, project)) : [];
          } catch (err) {
            deps.log?.(`the workflow runs of project '${project.projectId}' could not be read`, err);
            return [];
          }
        }),
      );
      const local = perProject
        .flat()
        .filter((row) => beforeLocal === undefined || compareNewestFirst(row, beforeLocal) > 0)
        .sort(compareNewestFirst)
        .slice(0, limit);

      const remoteRuns = await deps.listRemoteRuns({ limit, ...(beforeRun !== undefined ? { before: beforeRun } : {}) });
      const remote = remoteRuns.map((run) => remoteWorkflowRunRow(run, nameOf));

      // No deduplication (#99): both sources keep their rows.
      const data: WorkflowRunRow[] = [...local, ...remote].sort(compareNewestFirst).slice(0, limit);
      return res.status(200).json({ data });
    } catch (err) {
      if (err instanceof RunListError) return refuse(res, err.message);
      return next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
