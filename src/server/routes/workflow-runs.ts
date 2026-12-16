import { Router, type Response } from 'express';
import { httpStatusForCode } from '../operations/error-codes.js';
import { errorHandler } from './errors.js';
import {
  WORKFLOW_REFUSALS,
  WORKFLOW_RUNS_DIR_UNIGNORE_LINE,
  type WorkflowRunDetail,
  type WorkflowRunDetailInstance,
  type WorkflowRunDiffResponse,
  type WorkflowInputRunRow,
  type WorkflowRunFile,
  type WorkflowRunInput,
  type WorkflowRunListRow,
  type WorkflowRunReportView,
  type WorkflowRunThread,
  type WorkflowRunState,
  type WorkflowRunsListResponse,
  type WorkflowRunStartResponse,
  type WorkflowRunStopResponse,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import { DomainError } from '../services/tags.js';
import type { WorkflowDescription } from '../workflows/description.js';
import { resolveResumedRunDescription } from '../workflows/run-description.js';
import { commitScopePaths } from '../workflows/posture.js';
import { runDiff, SCOPE_NOT_FOUND } from '../workflows/run-diff.js';
import { INVALID_ARGUMENT, overviewScope, runOverview } from '../workflows/run-overview.js';
import { MAX_ANCHORS_PER_CALL } from '../discovery/budget.js';
import {
  isValidWorkflowRunId,
  listWorkflowRunIds,
  readWorkflowRunFile,
  WorkflowRunFileError,
  WorkflowRunIdError,
  WorkflowRunUnsupportedError,
  workflowRunRelPath,
  type WorkflowRunsRoot,
} from '../workflows/run-file.js';
import { repoRelative, runCommits, runsDirIgnored, type WorkflowRunCommit } from '../workflows/run-git.js';
import { requestLoopRunStop, workflowRunState } from '../workflows/run-state.js';
import { workflowRunReportOf, type StartedWorkflowRun, type WorkflowLoopMemory } from '../workflows/loop.js';
import {
  WorkflowStartRefusalError,
  type WorkflowAnsweredBy,
  type WorkflowStartProject,
  type WorkflowStartRequest,
} from '../workflows/start.js';

/**
 * 2.1.113 — M66 (Workflow Runs), API (L4 `zr4pu38c`): the module's own router,
 * `własny router: /api/workflow-runs` (behind the project prefix). It is
 * mounted where the project's registry holds a root of the `workflow-runs`
 * kind. The module brings no entity type.
 *
 *  - `GET /` (`get-api-workflow-runs`) — the run files of the root, read from
 *    the working tree, each with its derived `state` (file + loop lock).
 *    2.1.129: a row is `{ id, workflowProject, draft?, input, state,
 *    endReason?, threadId?, commitCount }` — no workflow name, no step counts;
 *    `commitCount` is the number of `commit` node instances that ended with a
 *    commit (by the trailers). No database but `threadId`. The layer's window (`limit`/`offset`, 50, max 200).
 *    2.1.113: next to the rows, `runs` — the Runs whose input is a workflow
 *    input of this project, from the Runs registry with their state from the
 *    host (`deps.runs`); a host that does not answer gives a Run with the
 *    unknown state, never a refusal of the list. 2.1.114: each row with
 *    `threadId?`, the run's workflow thread on this machine (`deps.workflowThreadOf`).
 *  - `GET /:id` (`get-api-workflow-runs-id`) — the file without `settings`,
 *    its `state`, for every `commit` node instance that ended with a commit
 *    the SHA of that commit found by the trailers `C4s-Workflow-Run` +
 *    `C4s-Step` (the file holds no SHA), and, when the run is not `running`,
 *    its report (with `endReason?`). 2.1.114: with `threadId?` — the run's
 *    workflow thread found by its run pin, as in a row of the list — and
 *    `threads[]`, its workflow sub-threads found by their instance pin
 *    (2.1.129: `{ threadId, title, node, path, createdAt }`).
 *    2.1.134: with `view=operation` the route is the `rest` channel of
 *    `get-run-overview` (`../workflows/run-overview.ts`): `scope?` (repeatable,
 *    at most `MAX_ANCHORS_PER_CALL`) and `stat?`, no `threadId`/`threads[]`/SHAs.
 *    `scope`/`stat` without `view=operation`, or another `view`, → `400`; an
 *    empty or too long `scope` → `400 INVALID_ARGUMENT`; `404 SCOPE_NOT_FOUND`.
 *  - 2.1.129 `GET /:id/diff` (`get-api-workflow-runs-id-diff`, the `rest`
 *    channel of `get-run-diff`) — `scope?`, `stat?`, `fromPath?`; the same
 *    code as the `get_run_diff` tool (`../workflows/run-diff.ts`). `404
 *    WORKFLOW_RUN_NOT_FOUND`, `404 SCOPE_NOT_FOUND`.
 *
 * 2.1.129: the commit repository of a run is the one its description names
 * (`commitRepository`); the description is read as a resume reads it — by the
 * file's `releaseSha` in the context of its `workflowProject`, or its draft
 * copy. No code declaration of a workflow is read.
 *  - `POST /` (`post-api-workflow-runs`) — 2.1.129: `{ workflowProject, input,
 *    settings?, draft?, releaseSha?, new? }` starts a run of the Workflow project's
 *    description (`draft` and `releaseSha` together → `400 INVALID_ARGS`); a run file
 *    of another `$schemaVersion` than 3 is skipped by the list and answers
 *    `422 WORKFLOW_RUN_UNSUPPORTED` at its read and resume. Before 2.1.129 it was
 *    `{ workflow, input, new? }`, which now answers `400 VALIDATION`; it starts a
 *    run, `{ id }` resumes one, `{ id, answer }` resumes it with the answer to
 *    its `waiting`; `202` with the id before the loop's first step (the
 *    deviation of `Kody`, M66 `zr4pu38c`). 2.1.114: with the `threadId` of the
 *    run's workflow thread, which the start made sure of before the first step.
 *  - 2.1.114 `POST /:id/stop` (`post-api-workflow-runs-id-stop`, the REST
 *    channel of `stop_workflow`) — no body. With the run's loop running in this
 *    process: sets its stop marker and aborts the turn of its sub-thread in
 *    progress; the loop leaves at its next checkpoint and the run then reads
 *    `interrupted`. A run without a loop in process (`waiting`, `interrupted`,
 *    `done`) is left as it is. `200` with the state derived at the moment of
 *    the answer (`workflow-run-stop-response`); idempotent. `404
 *    WORKFLOW_RUN_NOT_FOUND` for an unknown run. The last segment is a verb —
 *    the deviation of `Ścieżki` (M66 `zr4pu38c`).
 *
 * The router decides nothing about a run: every refusal is the engine's
 * (`admitWorkflowStart`, M66 `1rjdg8u6`), thrown before the loop begins, with
 * its status — `409`, `422`, `404`, or a workflow's own status. The router
 * never writes the run file: the loop is its only writer, through the
 * content-write primitive (M66 `vhzwphy5`, M42 `544jcpq5`) — every write an
 * atomic swap, so a read here never sees a half-written file, and its change
 * reaches the interface as `file:changed` with the origin `server`, which
 * invalidates the run's queries keyed `(rootId, <id>.json)` (M66 `0xhb15qq`).
 */
export interface WorkflowRunsRouterDeps {
  /** The root of the `workflow-runs` kind: where the run files are read. */
  runsRoot: WorkflowRunsRoot;
  /**
   * The project as the engine sees it: its directory and roots (the commit
   * scope of the diff), the commit repositories, and the reader of the
   * Workflow projects' descriptions (2.1.129) that names a run's repository.
   */
  project: Pick<WorkflowStartProject, 'projectDir' | 'roots' | 'capabilities' | 'repoRootFor' | 'workflowSource' | 'remoteRunRecordsDir'>;
  /** `startWorkflowRun` bound to this project: returns before the loop's first step. */
  start: (request: WorkflowStartRequest) => Promise<StartedWorkflowRun>;
  /** The loop's process memory (the error an interrupted run stopped on); the engine's by default. */
  memory?: WorkflowLoopMemory;
  /**
   * 2.1.113 (`get-api-workflow-runs`): the Runs ordered with a workflow input of this project, read
   * in process (registry + the host's state). Absent — no Runs on this machine — the list has none.
   */
  runs?: () => Promise<WorkflowInputRunRow[]>;
  /**
   * ui-view `workflow-run-page`: the chat threads pinned to a run — those whose
   * `workflow_step_pin.runPath` is the run's file path (relative to the runs
   * root). Absent — no thread store — the detail lists none.
   */
  threadsOfRun?: (runPath: string) => Array<{ id: string; title: string | null; createdAt: string; pin: WorkflowStepPin }>;
  /**
   * 2.1.114 (`get-api-workflow-runs`, `get-api-workflow-runs-id`): the run's
   * workflow thread on this machine — the one whose `workflow_run_pin.runPath`
   * is the run's file path — or `null` when there is none. The only database
   * read of the list. Absent — no thread store — no row carries `threadId`.
   */
  workflowThreadOf?: (runPath: string) => string | null;
}

/** The engine's refusals that are not a start's: an unreadable file or id is a failure of the server. */
const STATUS_FOR_CODE: Readonly<Record<string, number>> = Object.freeze({ ...WORKFLOW_REFUSALS });

/** The layer's window (L4 `Paginacja`). */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * 2.1.129: the description a run executes, read as a resume reads it (the
 * file's `releaseSha`, or its draft copy), or the refusal of that read.
 */
type DescriptionRead = { ok: true; description: WorkflowDescription } | { ok: false; code: string; message: string };

/** A reader of run descriptions in one project's context; one reader reads one marker once. */
function describerFor(project: Pick<WorkflowStartProject, 'workflowSource'>): (file: WorkflowRunFile) => Promise<DescriptionRead> {
  const cache = new Map<string, Promise<DescriptionRead>>();
  return (file: WorkflowRunFile): Promise<DescriptionRead> => {
    const key = file.draft ? `draft\0${file.id}` : `${file.workflowProject}\0${file.releaseSha ?? ''}`;
    let read = cache.get(key);
    if (!read) {
      read = resolveResumedRunDescription(project.workflowSource, file).then(
        (r): DescriptionRead => (r.ok ? { ok: true, description: r.value.description } : { ok: false, code: r.refusal.code, message: r.refusal.message }),
        (err: unknown): DescriptionRead => ({ ok: false, code: 'RELEASE_CONTENT_UNAVAILABLE', message: err instanceof Error ? err.message : String(err) }),
      );
      cache.set(key, read);
    }
    return read;
  };
}

/** The commit repository the description names (`commitRepository`); `null` without a description or a repository. */
function repoRootOfRead(project: Pick<WorkflowStartProject, 'repoRootFor'>, read: DescriptionRead): string | null {
  return read.ok ? project.repoRootFor(read.description.commitRepository) : null;
}

/** The derived state (M66 `wkck84tf`); a run without a commit repository can hold no loop lock. */
function localRunState(file: WorkflowRunFile, repoRoot: string | null): WorkflowRunState {
  if (repoRoot) return workflowRunState(file, repoRoot);
  if (file.done) return 'done';
  if (file.waiting) return 'waiting';
  return 'interrupted';
}

/**
 * 2.1.161 (M66 `0funew1v`, Root iteration): where the local runs of ONE
 * project are read — its root of the `workflow-runs` kind, in its own context
 * (its description reader, its commit repositories, its thread store).
 */
export interface LocalWorkflowRunsSource {
  runsRoot: WorkflowRunsRoot;
  project: Pick<WorkflowStartProject, 'repoRootFor' | 'workflowSource'>;
  /** The run's workflow thread on this machine, in this project's database; absent — no thread store. */
  workflowThreadOf?: (runPath: string) => string | null;
  /**
   * Leave out a file whatever its read error (an I/O error such as `EACCES`
   * or `EISDIR` too), so one file never takes the other runs of the project
   * with it — the workspace's list (`get-api-workspace-workflow-runs`: an
   * unreadable run file leaves its row out and never refuses the list).
   * Absent — only a bad shape, unparsable text or another `$schemaVersion` is
   * left out, and an I/O error propagates.
   */
  skipUnreadableFiles?: boolean;
}

/** One local run as read from its project's runs root, with its derived state. */
export interface LocalWorkflowRun {
  file: WorkflowRunFile;
  state: WorkflowRunState;
  /** The commit repository the run's description names; `null` when it cannot be read or the project lacks it. */
  repoRoot: string | null;
  /** The run's workflow thread on this machine; absent when there is none. */
  threadId?: string;
}

/**
 * The file phase of the local runs of one project: the run files of its root,
 * read from the working tree in the order of the root's listing.
 *
 * A collection read never fails on one file: a file without the run file's
 * shape, an unparsable one, or one of another `$schemaVersion` than 3
 * (2.1.129, `WORKFLOW_RUN_UNSUPPORTED`) is left out, so the good ones stay
 * visible; its own `GET /:id` still answers with the refusal. With
 * `skipUnreadableFiles` an I/O error of one file leaves that file out too;
 * without it the error propagates.
 */
export function readLocalWorkflowRunFiles(source: Pick<LocalWorkflowRunsSource, 'runsRoot' | 'skipUnreadableFiles'>): WorkflowRunFile[] {
  const files: WorkflowRunFile[] = [];
  for (const id of listWorkflowRunIds(source.runsRoot)) {
    let file: WorkflowRunFile | null;
    try {
      file = readWorkflowRunFile(source.runsRoot, id);
    } catch (err) {
      if (err instanceof WorkflowRunFileError || err instanceof WorkflowRunUnsupportedError || err instanceof SyntaxError) continue;
      if (source.skipUnreadableFiles) continue;
      throw err;
    }
    if (file) files.push(file);
  }
  return files;
}

/**
 * The state phase of the local runs of one project: for each run file, in the
 * given order, the commit repository its description names, its derived state
 * (M66 `wkck84tf`) and its workflow thread on this machine.
 */
export async function deriveLocalWorkflowRuns(
  source: Pick<LocalWorkflowRunsSource, 'project' | 'workflowThreadOf'>,
  files: readonly WorkflowRunFile[],
  describe: (file: WorkflowRunFile) => Promise<DescriptionRead> = describerFor(source.project),
): Promise<LocalWorkflowRun[]> {
  const runs: LocalWorkflowRun[] = [];
  for (const file of files) {
    const repoRoot = repoRootOfRead(source.project, await describe(file));
    const threadId = source.workflowThreadOf?.(workflowRunRelPath(file.id)) ?? null;
    runs.push({ file, state: localRunState(file, repoRoot), repoRoot, ...(threadId ? { threadId } : {}) });
  }
  return runs;
}

/**
 * The local runs of one project, read from the working tree in the order of
 * the root's listing — the shared read of `GET /api/workflow-runs` and of the
 * workspace's list of workflow runs (`get-api-workspace-workflow-runs`): the
 * file phase (`readLocalWorkflowRunFiles`) followed by the state phase
 * (`deriveLocalWorkflowRuns`).
 */
export async function readLocalWorkflowRuns(
  source: LocalWorkflowRunsSource,
  describe: (file: WorkflowRunFile) => Promise<DescriptionRead> = describerFor(source.project),
): Promise<LocalWorkflowRun[]> {
  return deriveLocalWorkflowRuns(source, readLocalWorkflowRunFiles(source), describe);
}

export function workflowRunsRouter(deps: WorkflowRunsRouterDeps): Router {
  const router = Router();

  /** One request reads one marker once. */
  const describer = () => describerFor(deps.project);
  const repoRootOf = (read: DescriptionRead): string | null => repoRootOfRead(deps.project, read);
  /** `{ threadId }` when the run has a workflow thread on this machine, `{}` otherwise. */
  const threadIdOf = (runId: string): { threadId?: string } => {
    const threadId = deps.workflowThreadOf?.(workflowRunRelPath(runId)) ?? null;
    return threadId ? { threadId } : {};
  };
  const stateOf = localRunState;
  /**
   * Instance path → the SHA of the newest commit of the run whose `C4s-Step`
   * is that path: the commit of a `commit` node instance. The engine's own
   * commits (`start`, `waiting`, `close`) name no instance of `nodes`.
   */
  const commitShasOf = (file: WorkflowRunFile, commits: readonly WorkflowRunCommit[]): Map<string, string> => {
    const shas = new Map<string, string>();
    for (const c of commits) {
      if (c.step && Object.prototype.hasOwnProperty.call(file.nodes, c.step) && !shas.has(c.step)) shas.set(c.step, c.sha);
    }
    return shas;
  };

  /** The report of a run at a state other than `running`, in the shape of the runner's handoff. */
  const reportOf = async (
    read: DescriptionRead,
    file: WorkflowRunFile,
    state: Exclude<WorkflowRunState, 'running'>,
    repoRoot: string | null,
  ): Promise<WorkflowRunReportView> => {
    if (repoRoot && read.ok) {
      const report = await workflowRunReportOf(read.description, file, state, repoRoot, deps.memory);
      return {
        outcome: report.outcome,
        summary: report.summary,
        commits: report.commits,
        decisions: report.decisions,
        conflicts: report.conflicts,
        ...(report.endReason ? { endReason: report.endReason } : {}),
      };
    }
    // No commit repository to read: the description cannot be read, or names a repository the project lacks.
    return {
      outcome: 'failed',
      summary: read.ok
        ? `Workflow ${JSON.stringify(file.workflowProject)} of run ${file.id} commits to a ${read.description.commitRepository} repository, which this project does not have.`
        : `${read.code}: ${read.message}`,
      commits: [],
      decisions: [],
      conflicts: [],
      ...(file.done && file.endReason ? { endReason: file.endReason } : {}),
    };
  };

  router.get('/', async (req, res, next) => {
    try {
      const q = req.query as Record<string, unknown>;
      const limit = windowParam(q.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
      const offset = windowParam(q.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      if (limit === null) return refuse(res, 'VALIDATION', `\`limit\` must be an integer 1..${MAX_LIMIT}`);
      if (offset === null) return refuse(res, 'VALIDATION', '`offset` must be an integer ≥ 0');
      // The shared read of local runs leaves out a file it cannot read; its own
      // `GET /:id` still answers `500 WORKFLOW_RUN_FILE_INVALID`.
      const rows: WorkflowRunListRow[] = [];
      const local = await readLocalWorkflowRuns({
        runsRoot: deps.runsRoot,
        project: deps.project,
        workflowThreadOf: (runPath) => deps.workflowThreadOf?.(runPath) ?? null,
      });
      for (const { file, state, repoRoot, threadId } of local) {
        const commitCount = repoRoot ? commitShasOf(file, await runCommits(repoRoot, file.id)).size : 0;
        rows.push({
          id: file.id,
          workflowProject: file.workflowProject,
          ...(file.draft ? { draft: true as const } : {}),
          input: { ...file.input },
          createdAt: file.createdAt,
          state,
          ...(file.done && file.endReason ? { endReason: file.endReason } : {}),
          ...(threadId ? { threadId } : {}),
          commitCount,
        });
      }
      // 2.1.167 (`get-api-workflow-runs`): newest first by `createdAt`, a tie
      // broken by `id`, so the window holds the newest runs.
      rows.sort((a, b) => {
        const ta = Date.parse(a.createdAt);
        const tb = Date.parse(b.createdAt);
        if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
          if (ta !== tb) return tb - ta;
        } else if (a.createdAt !== b.createdAt) {
          return a.createdAt < b.createdAt ? 1 : -1;
        }
        return a.id === b.id ? 0 : a.id < b.id ? 1 : -1;
      });
      const runs = deps.runs ? await deps.runs() : [];
      // ui-view `workflow-runs-list`, state `dir-ignored`: git ignores the runs
      // root's directory in the repository that holds it — the view gives the
      // exception line for `.gitignore` (the start refuses the same). 2.1.115
      // (M66 `vhzwphy5`): in a Codebase project that is the code repository.
      // With both repositories nested, the deepest root that holds the
      // directory is the repository that holds it.
      const runsRepo = (['spec', 'code'] as const)
        .map((r) => deps.project.repoRootFor(r))
        .filter((r): r is string => r !== null && repoRelative(r, deps.runsRoot.dir) !== null)
        .sort((a, b) => b.length - a.length)[0];
      const dirIgnored = runsRepo ? await runsDirIgnored(runsRepo, deps.runsRoot.dir) : false;
      const body: WorkflowRunsListResponse = {
        data: rows.slice(offset, offset + limit),
        total: rows.length,
        runs,
        dirIgnored,
        unignoreLine: WORKFLOW_RUNS_DIR_UNIGNORE_LINE,
      };
      res.json(body);
    } catch (err) {
      handle(err, res, next);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const id = req.params.id!;
      const q = req.query as Record<string, unknown>;
      // 2.1.134 (endpoint `get-api-workflow-runs-id`): two views. `view=operation`
      // is the `rest` channel of `get-run-overview`; `scope`/`stat` belong to it only.
      if (q.view !== undefined && q.view !== 'operation') {
        return refuse(res, 'VALIDATION', '`view` takes only the value `operation` (`view=operation`); omit it for the default view', 400);
      }
      const operation = q.view === 'operation';
      if (!operation && (q.scope !== undefined || q.stat !== undefined)) {
        return refuse(res, 'VALIDATION', '`scope` and `stat` are parameters of `view=operation`; add `view=operation` or omit them', 400);
      }
      let scope: string[] | undefined;
      if (operation) {
        if (q.stat !== undefined && q.stat !== 'true' && q.stat !== 'false') {
          return refuse(res, 'VALIDATION', '`stat` must be `true` or `false`', 400);
        }
        if (q.scope !== undefined) {
          // Every `scope` value as sent, in order: the raw query string, not the
          // parser's object, which folds a long repetition into an index map.
          const raw = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?') + 1) : '';
          const given = new URLSearchParams(raw).getAll('scope');
          if (given.length === 0 || given.length > MAX_ANCHORS_PER_CALL || given.some((s) => s.trim() === '')) {
            return refuse(
              res,
              INVALID_ARGUMENT,
              `\`scope\` must be given 1..${MAX_ANCHORS_PER_CALL} times, each a non-empty instance path prefix, got ${given.length}`,
              400,
            );
          }
          scope = given;
        }
      }
      if (!isValidWorkflowRunId(id)) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const file = readWorkflowRunFile(deps.runsRoot, id);
      if (!file) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      // The refusals of `scope` come before the state and the report are read.
      if (operation) overviewScope(file, scope);
      const read = await describer()(file);
      const repoRoot = repoRootOf(read);
      const state = stateOf(file, repoRoot);
      if (operation) {
        const report = scope === undefined && state !== 'running' ? await reportOf(read, file, state, repoRoot) : undefined;
        const overview = runOverview(file, {
          ...(scope !== undefined ? { scope } : {}),
          stat: q.stat === 'true',
          channel: 'rest',
          state,
          ...(report !== undefined ? { report } : {}),
        });
        return res.json({ data: overview });
      }
      const shas = repoRoot ? commitShasOf(file, await runCommits(repoRoot, file.id)) : new Map<string, string>();
      const nodes: Record<string, WorkflowRunDetailInstance> = {};
      for (const [at, instance] of Object.entries(file.nodes)) {
        const sha = shas.get(at);
        nodes[at] = sha ? { ...instance, commitSha: sha } : { ...instance };
      }
      const threads: WorkflowRunThread[] = (deps.threadsOfRun?.(workflowRunRelPath(file.id)) ?? []).map((t) => ({
        threadId: t.id,
        title: t.title,
        node: t.pin.node,
        path: t.pin.path,
        createdAt: t.createdAt,
      }));
      // The file without `settings` (endpoint `get-api-workflow-runs-id`).
      const { settings, nodes: fileNodes, ...rest } = file;
      void settings;
      void fileNodes;
      const detail: WorkflowRunDetail = {
        ...rest,
        nodes,
        state,
        ...threadIdOf(file.id),
        threads,
      };
      if (state !== 'running') detail.report = await reportOf(read, file, state, repoRoot);
      res.json({ data: detail });
    } catch (err) {
      if (err instanceof DomainError && err.code === SCOPE_NOT_FOUND) return refuse(res, SCOPE_NOT_FOUND, err.message, 404);
      if (err instanceof DomainError && err.code === INVALID_ARGUMENT) return refuse(res, INVALID_ARGUMENT, err.message, 400);
      handle(err, res, next);
    }
  });

  /**
   * 2.1.129 (endpoint `get-api-workflow-runs-id-diff`): the `rest` channel of
   * `get-run-diff`, the same code as the `get_run_diff` tool. The current
   * instance is the file's `cursor`: its uncommitted changes count while it
   * lies in `scope`.
   */
  router.get('/:id/diff', async (req, res, next) => {
    try {
      const id = req.params.id!;
      if (!isValidWorkflowRunId(id)) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const q = req.query as Record<string, unknown>;
      for (const key of ['scope', 'stat', 'fromPath'] as const) {
        if (q[key] !== undefined && typeof q[key] !== 'string') return refuse(res, 'VALIDATION', `\`${key}\` must be given once, as a string`);
      }
      if (q.stat !== undefined && q.stat !== 'true' && q.stat !== 'false') return refuse(res, 'VALIDATION', '`stat` must be `true` or `false`');
      const file = readWorkflowRunFile(deps.runsRoot, id);
      if (!file) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const read = await describer()(file);
      if (!read.ok) return refuse(res, read.code, read.message);
      const repoRoot = deps.project.repoRootFor(read.description.commitRepository);
      if (!repoRoot) {
        return refuse(
          res,
          'WORKFLOW_NOT_FOUND',
          `Workflow ${JSON.stringify(file.workflowProject)} of run ${file.id} commits to a ${read.description.commitRepository} repository, which this project does not have.`,
        );
      }
      const scopePaths = commitScopePaths(
        null,
        { projectDir: deps.project.projectDir, roots: deps.project.roots, repoRoot, remoteRunRecordsDir: deps.project.remoteRunRecordsDir?.() ?? null },
        file.id,
      );
      const diff = await runDiff({
        repoRoot,
        runsRoot: { rootId: deps.runsRoot.rootId, dir: deps.runsRoot.dir },
        file,
        include: scopePaths.paths,
        ...(typeof q.scope === 'string' ? { scope: q.scope } : {}),
        currentPath: file.cursor,
        stat: q.stat === 'true',
        ...(typeof q.fromPath === 'string' && q.fromPath !== '' ? { fromPath: q.fromPath } : {}),
      });
      const body: WorkflowRunDiffResponse = {
        ...(diff.diff !== undefined ? { diff: diff.diff } : {}),
        files: diff.files,
        truncated: diff.truncated === true,
        ...(diff.truncated === true && diff.nextPath !== undefined ? { nextPath: diff.nextPath } : {}),
      };
      res.json({ data: body });
    } catch (err) {
      if (err instanceof DomainError && err.code === SCOPE_NOT_FOUND) return refuse(res, SCOPE_NOT_FOUND, err.message, 404);
      handle(err, res, next);
    }
  });

  router.post('/:id/stop', async (req, res, next) => {
    try {
      const id = req.params.id!;
      if (!isValidWorkflowRunId(id)) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const file = readWorkflowRunFile(deps.runsRoot, id);
      if (!file) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const repoRoot = repoRootOf(await describer()(file));
      // Only a loop running in this process holds the lock; without it nothing changes.
      if (repoRoot) requestLoopRunStop(repoRoot, file.id);
      const body: WorkflowRunStopResponse = { id: file.id, state: stateOf(file, repoRoot) };
      res.json({ data: body });
    } catch (err) {
      handle(err, res, next);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      // 2.1.114 (`c4s run-workflow`): an input without `kind` is fine — 2.1.129: the
      // engine takes the kind from the description the Workflow project's release holds.
      const request = startRequest(req.body);
      if (typeof request === 'string') return refuse(res, 'VALIDATION', request);
      // `draft` with `releaseSha` is the engine's refusal (400 INVALID_ARGS), passed on by `handle`.
      const started = await deps.start(request);
      // The state at the moment of the order: the loop already holds the lock.
      let state: WorkflowRunState = 'running';
      try {
        const file = readWorkflowRunFile(deps.runsRoot, started.id);
        if (file) state = stateOf(file, repoRootOf(await describer()(file)));
      } catch {
        // The loop writes the file through the primitive (an atomic swap); a read racing its
        // next write sees the file before or after it, and says nothing about the order.
      }
      // 2.1.114 (dto `workflow-run-started-response`): the workflow thread the start made sure of.
      const body: WorkflowRunStartResponse = { id: started.id, threadId: started.threadId, state };
      res.status(202).json({ data: body });
    } catch (err) {
      handle(err, res, next);
    }
  });

  router.use(errorHandler);
  return router;
}

/**
 * The body of `POST /`, or the reason it is malformed (`400 VALIDATION`).
 * 2.1.129: a new run names its Workflow project (`workflowProject`); the
 * input's `kind` is optional — the engine takes it from the description.
 */
function startRequest(raw: unknown): WorkflowStartRequest | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'the body must be an object: `{ workflowProject, input, settings?, draft?, releaseSha?, new? }`, `{ id }` or `{ id, answer }`';
  }
  const body = raw as Record<string, unknown>;
  if (body.workflow !== undefined) {
    return '`workflow` is no longer accepted: a workflow is addressed by its Workflow project — give `workflowProject`';
  }
  const hasWorkflow = body.workflowProject !== undefined;
  const hasId = body.id !== undefined;
  if (hasWorkflow === hasId) return 'give exactly one of `workflowProject` (a new run) and `id` (a resume)';
  if (hasWorkflow) {
    if (body.answer !== undefined) return '`answer` goes with `id` (a resume), not with `workflowProject`';
    if (body.answeredBy !== undefined) return '`answeredBy` goes with `id` and `answer`, not with `workflowProject`';
    if (typeof body.workflowProject !== 'string' || body.workflowProject === '') return '`workflowProject` must be a non-empty string';
    const input = inputOf(body.input, () => '');
    if (typeof input === 'string') return input;
    if (body.new !== undefined && typeof body.new !== 'boolean') return '`new` must be a boolean';
    if (body.draft !== undefined && typeof body.draft !== 'boolean') return '`draft` must be a boolean';
    if (body.releaseSha !== undefined && (typeof body.releaseSha !== 'string' || body.releaseSha === '')) {
      return '`releaseSha` must be a non-empty string';
    }
    if (body.settings !== undefined && (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings))) {
      return '`settings` must be an object of `key: value`';
    }
    return {
      kind: 'new',
      workflowProject: body.workflowProject,
      input,
      ...(body.settings !== undefined ? { settings: { ...(body.settings as Record<string, unknown>) } } : {}),
      ...(body.draft === true ? { draft: true } : {}),
      ...(typeof body.releaseSha === 'string' ? { releaseSha: body.releaseSha } : {}),
      ...(body.new === true ? { forceNew: true } : {}),
    };
  }
  if (typeof body.id !== 'string' || body.id === '') return '`id` must be a non-empty string';
  // M66 `7ngb3k54`: a resume takes the Workflow project, the release, the settings and the draft mode from the run file.
  for (const key of ['new', 'input', 'settings', 'draft', 'releaseSha'] as const) {
    if (body[key] !== undefined) return `\`${key}\` goes with \`workflowProject\` (a new run), not with \`id\``;
  }
  if (body.answer !== undefined && (typeof body.answer !== 'string' || body.answer.trim() === '')) {
    return '`answer` must be a non-empty string';
  }
  // 2.1.193 (M66 `2cfcivj6`): who answered — `user` (default) or `agent`. Its value and its
  // pairing with `answer` are refused by the admission (`400 INVALID_ARGS`), one rule for every channel.
  return {
    kind: 'resume',
    id: body.id,
    ...(typeof body.answer === 'string' ? { answer: body.answer } : {}),
    ...(body.answeredBy !== undefined ? { answeredBy: body.answeredBy as WorkflowAnsweredBy } : {}),
  };
}

/** `input`; without `kind` it takes `defaultKind()` (the declaration's `Wejście`). */
function inputOf(raw: unknown, defaultKind: () => string): WorkflowRunInput | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '`input` must be `{ kind?, projectId, path }`';
  const input = raw as Record<string, unknown>;
  if (input.kind !== undefined && (typeof input.kind !== 'string' || input.kind === '')) {
    return '`input.kind` must be a non-empty string';
  }
  for (const key of ['projectId', 'path'] as const) {
    if (typeof input[key] !== 'string' || input[key] === '') return `\`input.${key}\` must be a non-empty string`;
  }
  const kind = input.kind === undefined ? defaultKind() : (input.kind as string);
  return { kind, projectId: input.projectId as string, path: input.path as string };
}

/** `undefined`/`''` → the default; a value outside `[min, max]` or not an integer → `null`. */
function windowParam(raw: unknown, fallback: number, min: number, max: number): number | null {
  if (raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

function refuse(res: Response, code: string, message: string, status?: number) {
  return res
    .status(status ?? STATUS_FOR_CODE[code] ?? httpStatusForCode(code))
    .json({ error: { code, message } });
}

function handle(err: unknown, res: Response, next: (err: unknown) => void) {
  // The engine's refusals — and a workflow's own, with the status its declaration gives.
  if (err instanceof WorkflowStartRefusalError) return refuse(res, err.code, err.message, err.status);
  // 2.1.129 (M66 `vhzwphy5`): a run file of another `$schemaVersion` is neither read nor resumed.
  if (err instanceof WorkflowRunUnsupportedError) {
    return refuse(res, err.code, err.message, WORKFLOW_REFUSALS.WORKFLOW_RUN_UNSUPPORTED);
  }
  // A run file without the shape, or an id that reached here unchecked: a failure of the server.
  if (err instanceof WorkflowRunFileError || err instanceof WorkflowRunIdError) {
    return res.status(500).json({ error: { code: err.code, message: err.message } });
  }
  next(err);
}
