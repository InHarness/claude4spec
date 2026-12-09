import { Router, type Response } from 'express';
import { httpStatusForCode } from '../operations/error-codes.js';
import { errorHandler } from './errors.js';
import {
  isWorkflowGroup,
  workflowStepsInOrder,
  WORKFLOW_REFUSALS,
  WORKFLOW_RUNS_DIR_UNIGNORE_LINE,
  type WorkflowRunDetail,
  type WorkflowRunDetailStep,
  type WorkflowInputRunRow,
  type WorkflowRunFile,
  type WorkflowRunInput,
  type WorkflowRunListRow,
  type WorkflowRunRoleThread,
  type WorkflowRunState,
  type WorkflowRunsListResponse,
  type WorkflowRunStartResponse,
  type WorkflowRunStopResponse,
  type WorkflowStep,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration } from '../workflows/declaration.js';
import { findWorkflow, WORKFLOW_REGISTRY } from '../workflows/registry.js';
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
import { repoRelative, runCommits, runsDirIgnored } from '../workflows/run-git.js';
import { requestLoopRunStop, workflowRunState } from '../workflows/run-state.js';
import { workflowRunReportOf, type StartedWorkflowRun, type WorkflowLoopMemory } from '../workflows/loop.js';
import { WorkflowStartRefusalError, type WorkflowStartProject, type WorkflowStartRequest } from '../workflows/start.js';

/**
 * 2.1.113 — M66 (Workflow Runs), API (L4 `zr4pu38c`): the module's own router,
 * `własny router: /api/workflow-runs` (behind the project prefix). It is
 * mounted where the project's registry holds a root of the `workflow-runs`
 * kind. The module brings no entity type.
 *
 *  - `GET /` (`get-api-workflow-runs`) — the run files of the root, read from
 *    the working tree, each with its derived `state` (file + loop lock) and its
 *    step counts. No database. The layer's window (`limit`/`offset`, 50, max 200).
 *    2.1.113: next to the rows, `runs` — the Runs whose input is a workflow
 *    input of this project, from the Runs registry with their state from the
 *    host (`deps.runs`); a host that does not answer gives a Run with the
 *    unknown state, never a refusal of the list. 2.1.114: each row with
 *    `threadId?`, the run's workflow thread on this machine (`deps.workflowThreadOf`).
 *  - `GET /:id` (`get-api-workflow-runs-id`) — the file, its `state`, for every
 *    `committed` step the SHA of its commit found by the trailers
 *    `C4s-Workflow-Run` + `C4s-Step` (the file holds no SHA), and, when the run
 *    is not `running`, its report. 2.1.114: with `threadId?` — the run's
 *    workflow thread found by its run pin, as in a row of the list — and
 *    `threads[]`, its workflow sub-threads found by their step pin.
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
 * never writes the run file: the loop is its only writer.
 */
export interface WorkflowRunsRouterDeps {
  /** The root of the `workflow-runs` kind: where the run files are read. */
  runsRoot: WorkflowRunsRoot;
  /** The project as the engine sees it: capabilities and the commit repositories. */
  project: Pick<WorkflowStartProject, 'capabilities' | 'repoRootFor'>;
  /** `startWorkflowRun` bound to this project: returns before the loop's first step. */
  start: (request: WorkflowStartRequest) => Promise<StartedWorkflowRun>;
  /** The workflow registry; the engine's by default. */
  registry?: ReadonlyMap<string, WorkflowDeclaration>;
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

export function workflowRunsRouter(deps: WorkflowRunsRouterDeps): Router {
  const router = Router();
  const registry = deps.registry ?? WORKFLOW_REGISTRY;

  const declOf = (file: WorkflowRunFile): WorkflowDeclaration | null =>
    findWorkflow(file.workflow, deps.project.capabilities, registry);
  const repoRootOf = (decl: WorkflowDeclaration | null): string | null =>
    decl ? deps.project.repoRootFor(decl.workflow.commitRepository) : null;
  /** The derived state; a run of a workflow the project does not have can hold no loop lock. */
  /** `{ threadId }` when the run has a workflow thread on this machine, `{}` otherwise. */
  const threadIdOf = (runId: string): { threadId?: string } => {
    const threadId = deps.workflowThreadOf?.(workflowRunRelPath(runId)) ?? null;
    return threadId ? { threadId } : {};
  };
  const stateOf = (file: WorkflowRunFile, repoRoot: string | null): WorkflowRunState => {
    if (repoRoot) return workflowRunState(file, repoRoot);
    if (file.done) return 'done';
    if (file.waiting) return 'waiting';
    return 'interrupted';
  };

  router.get('/', async (req, res, next) => {
    try {
      const q = req.query as Record<string, unknown>;
      const limit = windowParam(q.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
      const offset = windowParam(q.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      if (limit === null) return refuse(res, 'VALIDATION', `\`limit\` must be an integer 1..${MAX_LIMIT}`);
      if (offset === null) return refuse(res, 'VALIDATION', '`offset` must be an integer ≥ 0');
      // A collection read never fails on one file: a file without the run
      // file's shape is left out, so the good ones stay visible; its own
      // `GET /:id` still answers `500 WORKFLOW_RUN_FILE_INVALID`.
      const rows: WorkflowRunListRow[] = [];
      for (const id of listWorkflowRunIds(deps.runsRoot)) {
        let file: WorkflowRunFile | null;
        try {
          file = readWorkflowRunFile(deps.runsRoot, id);
        } catch (err) {
          // 2.1.129: a run file of another `$schemaVersion` is not read (`WORKFLOW_RUN_UNSUPPORTED`).
          if (err instanceof WorkflowRunFileError || err instanceof WorkflowRunUnsupportedError || err instanceof SyntaxError) continue;
          throw err;
        }
        if (!file) continue;
        const steps = workflowStepsInOrder(file.steps);
        rows.push({
          id: file.id,
          workflowProject: file.workflowProject,
          ...(file.draft ? { draft: true as const } : {}),
          ...(file.done && file.endReason ? { endReason: file.endReason } : {}),
          workflow: file.workflow,
          input: { ...file.input },
          state: stateOf(file, repoRootOf(declOf(file))),
          committedSteps: steps.filter((s) => s.status === 'committed').length,
          totalSteps: steps.length,
          ...threadIdOf(file.id),
        });
      }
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
      if (!isValidWorkflowRunId(id)) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const file = readWorkflowRunFile(deps.runsRoot, id);
      if (!file) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const decl = declOf(file);
      const repoRoot = repoRootOf(decl);
      const state = stateOf(file, repoRoot);
      // `C4s-Step` → the SHA of the newest commit of that step.
      const shas = new Map<string, string>();
      if (repoRoot) {
        for (const c of await runCommits(repoRoot, file.id)) {
          if (c.step && !shas.has(c.step)) shas.set(c.step, c.sha);
        }
      }
      const withSha = (s: WorkflowStep): WorkflowRunDetailStep => ({
        ...s,
        commitSha: s.status === 'committed' ? (shas.get(s.id) ?? null) : null,
      });
      const threads: WorkflowRunRoleThread[] = (deps.threadsOfRun?.(workflowRunRelPath(file.id)) ?? []).map((t) => ({
        threadId: t.id,
        title: t.title,
        role: t.pin.role,
        ...(t.pin.stepId !== undefined ? { stepId: t.pin.stepId } : {}),
        ...(t.pin.partId !== undefined ? { partId: t.pin.partId } : {}),
        createdAt: t.createdAt,
      }));
      const detail: WorkflowRunDetail = {
        ...file,
        steps: file.steps.map((n) => (isWorkflowGroup(n) ? { ...n, steps: n.steps.map(withSha) } : withSha(n))),
        state,
        ...threadIdOf(file.id),
        threads,
      };
      if (state !== 'running') {
        detail.report = repoRoot
          ? // The run's description reaches the report with u14; until then no outputs lists.
            await workflowRunReportOf(null, file, state, repoRoot, deps.memory)
          : {
              // No commit repository to read: a workflow this project does not have.
              outcome: 'failed',
              summary: `Workflow ${JSON.stringify(file.workflow)} of run ${file.id} is not in the workflow registry.`,
              commits: [],
              decisions: [],
              conflicts: [],
            };
      }
      res.json({ data: detail });
    } catch (err) {
      handle(err, res, next);
    }
  });

  router.post('/:id/stop', (req, res, next) => {
    try {
      const id = req.params.id!;
      if (!isValidWorkflowRunId(id)) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const file = readWorkflowRunFile(deps.runsRoot, id);
      if (!file) return refuse(res, 'WORKFLOW_RUN_NOT_FOUND', `Workflow run ${id} not found.`);
      const repoRoot = repoRootOf(declOf(file));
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
        if (file) state = stateOf(file, repoRootOf(declOf(file)));
      } catch {
        // The loop writes the file; a read racing its write says nothing about the order.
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
  return { kind: 'resume', id: body.id, ...(typeof body.answer === 'string' ? { answer: body.answer } : {}) };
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
  // 2.1.129: `WORKFLOW_UNAVAILABLE` carries the node and the missing value, as on the list of workflows.
  if (err instanceof WorkflowStartRefusalError) {
    if (err.details) return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.details } });
    return refuse(res, err.code, err.message, err.status);
  }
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
