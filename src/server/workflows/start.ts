/**
 * 2.1.113 — M66 (Workflow Runs) — the admission of a start: the engine's
 * refusals (M66 `1rjdg8u6`) and the first part of a new start's order — the
 * loop lock, the cleanliness of the scope through `changedPaths`, and, with
 * `commit bazowy` and a dirty scope, the commit `C4s-Step: base`. What follows
 * (the planning role, the skeleton's validation, the plan commit) is the
 * loop's.
 *
 * Refusals:
 *  - `409 WORKFLOW_RUNNING` — the loop lock of the repository is taken;
 *  - `409 WORKFLOW_DONE` — the run is `done` with no pending `retried` closing action;
 *  - `409 WORKFLOW_DIR_IGNORED` — the runs root's directory is ignored by git;
 *  - `409 WORKFLOW_DIRTY_TREE` — the scope is dirty and the declaration says `odmowa`;
 *  - `409 WORKFLOW_HEAD_MOVED` — a resume with a HEAD that breaks the HEAD rule (2.1.116, M66
 *    `surkms5e`): neither the run's last commit nor its descendant whose commits since then
 *    leave the commit scope and the run file untouched (not an answer to `waiting:
 *    unclear-state`, which takes the current HEAD as expected);
 *  - `422 WORKFLOW_NOT_FOUND` — a name outside the project's workflow registry;
 *  - `422 ANSWER_REQUIRED` — a resume of a `waiting` run without an answer;
 *  - `422 ANSWER_NOT_EXPECTED` — an answer to a run without `waiting`;
 *  - `404 WORKFLOW_RUN_NOT_FOUND` — a resume of an unknown run;
 *  - a workflow's own refusals with the status from its `Odmowy startu`.
 *
 * On success the loop lock is HELD for the admitted run; the caller hands it to
 * the loop, which releases it on every exit ({@link releaseLoopLock}).
 */
import { projectlessGit, type GitServiceProjectless } from '../services/git.js';
import {
  STEP_BASE,
  TRAILER_STEP,
  TRAILER_WORKFLOW_RUN,
  WORKFLOW_REFUSALS,
  type WorkflowEngineRefusalCode,
  type WorkflowRunFile,
  type WorkflowRunInput,
} from '../../shared/workflow-runs.js';
import type { RootRegistry } from '../roots/registry.js';
import type { WorkflowDeclaration, WorkflowStartContext } from './declaration.js';
import { stepRunSettingKeys } from './declaration.js';
import { commitScopePaths, dirtyScopePaths, headFollowsRun } from './posture.js';
import { findWorkflow, WORKFLOW_REGISTRY } from './registry.js';
import {
  isValidWorkflowRunId,
  listWorkflowRunIds,
  newWorkflowRunFile,
  readWorkflowRunFile,
  workflowRunsRoot,
  type WorkflowRunsRoot,
} from './run-file.js';
import { changedPaths, headSha, lastRunCommit, repoRelative, runsDirIgnored, type WorkflowTreeReader } from './run-git.js';
import { releaseLoopLock, resumeTransition, tryTakeLoopLock, workflowRunState, type WorkflowStartKind } from './run-state.js';

/** A refusal of a start: the engine's code with its status, or a workflow's own code with the declared status. */
export class WorkflowStartRefusalError extends Error {
  constructor(
    readonly code: WorkflowEngineRefusalCode | string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'WorkflowStartRefusalError';
  }
}

function refuse(code: WorkflowEngineRefusalCode, message: string): never {
  throw new WorkflowStartRefusalError(code, WORKFLOW_REFUSALS[code], message);
}

/** The project a start runs in. */
export interface WorkflowStartProject {
  projectId: string;
  projectDir: string;
  roots: Pick<RootRegistry, 'byKind' | 'list'>;
  capabilities: { has(name: string): boolean };
  /**
   * Absolute root of the commit repository the declaration names (`specyfikacja` | `kod`);
   * `null` when the project has none — the workflow then does not exist there
   * (`422 WORKFLOW_NOT_FOUND`). `kod` is the code repository of a Codebase project.
   */
  repoRootFor(repository: WorkflowDeclaration['workflow']['commitRepository']): string | null;
  /** The value of a settings key of the project (L17 runtime), read at start. */
  readSetting(key: string): unknown;
  /**
   * 2.1.116 (M66 `0funew1v`): the absolute directory of the workspace's Remote Run
   * records, from the description of the home directory (M31 `t97gncju`); `null` or
   * absent without a home. It stays outside the commit scope and the cleanliness check.
   */
  remoteRunRecordsDir?(): string | null;
}

/**
 * The body of a start: a new run `{ workflow, input, new? }`, or a resume `{ id, answer? }`.
 * `input.projectId` names the project of the input artifact, which may be another project
 * than the one the run starts in (e.g. a brief of a spec project for a run in a Codebase
 * project, `c4s run-workflow --input-project`); the run file keeps it as given.
 */
export type WorkflowStartRequest =
  | { kind: 'new'; workflow: string; input: WorkflowRunInput; forceNew?: boolean; createdBy?: string }
  | { kind: 'resume'; id: string; answer?: string | null };

/** An admitted start: the loop lock is held for `file.id`. */
export interface AdmittedWorkflowStart {
  decl: WorkflowDeclaration;
  ctx: WorkflowStartContext;
  runsRoot: WorkflowRunsRoot;
  file: WorkflowRunFile;
  /** `new` — a fresh run (the loop goes on with the planning role); otherwise the resume transition. */
  start: 'new' | WorkflowStartKind;
  /** The answer of a resume from `waiting`. */
  answer: string | null;
  /** The SHA of the `C4s-Step: base` commit made at a new start, when one was made. */
  baseCommit: string | null;
}

export interface WorkflowStartDeps {
  git?: Pick<GitServiceProjectless, 'commitPaths'> & WorkflowTreeReader;
  registry?: ReadonlyMap<string, WorkflowDeclaration>;
  now?: () => Date;
}

/** The id of a NEW run of `input`: the declaration's id, or with `forceNew` the first free `<id>-2`, `<id>-3`, …. */
export function nextWorkflowRunId(baseId: string, existingIds: Iterable<string>, forceNew: boolean): string {
  const taken = new Set(existingIds);
  if (!forceNew || !taken.has(baseId)) return baseId;
  for (let n = 2; ; n++) {
    const candidate = `${baseId}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Pending `retried` closing actions of a `done` run: those whose condition still holds. */
export function pendingRetriedActions(decl: WorkflowDeclaration, file: WorkflowRunFile): string[] {
  return decl.closing.actions.filter((a) => a.mode === 'retried' && a.when(file)).map((a) => a.name);
}

/**
 * Admits a start or a resume, or throws {@link WorkflowStartRefusalError}. On
 * success the loop lock is held for the run.
 */
export async function admitWorkflowStart(
  project: WorkflowStartProject,
  request: WorkflowStartRequest,
  deps: WorkflowStartDeps = {},
): Promise<AdmittedWorkflowStart> {
  const git = deps.git ?? { commitPaths: projectlessGit.commitPaths, changedPaths };
  const registry = deps.registry ?? WORKFLOW_REGISTRY;

  const runsRoot = workflowRunsRoot(project.projectDir, project.roots);
  if (!runsRoot) throw new Error(`workflow engine: the project ${project.projectId} has no root of kind 'workflow-runs'`);

  // Which run, which workflow.
  let existing: WorkflowRunFile | null = null;
  let workflowName: string;
  let input: WorkflowRunInput;
  if (request.kind === 'resume') {
    if (!isValidWorkflowRunId(request.id)) refuse('WORKFLOW_RUN_NOT_FOUND', `Workflow run ${request.id} not found.`);
    existing = readWorkflowRunFile(runsRoot, request.id);
    if (!existing) refuse('WORKFLOW_RUN_NOT_FOUND', `Workflow run ${request.id} not found.`);
    workflowName = existing.workflow;
    input = existing.input;
  } else {
    workflowName = request.workflow;
    input = request.input;
  }

  const decl = findWorkflow(workflowName, project.capabilities, registry);
  if (!decl) refuse('WORKFLOW_NOT_FOUND', `Workflow ${JSON.stringify(workflowName)} is not in the workflow registry.`);

  // 2.1.115 (M66 `vhzwphy5`, `g7e2ozoz`): the commit repository the declaration names. With
  // `kod` it is the code repository of the Codebase project the run starts in — the loop lock,
  // the cleanliness of the scope and every commit of the run concern it, never the repository of
  // the input's project. The runs root of THIS project must lie in that repository, so a run file
  // can enter its commits. A project without that repository, or whose runs root lies outside
  // it, does not have the workflow.
  const repoRoot = project.repoRootFor(decl.workflow.commitRepository);
  if (!repoRoot || repoRelative(repoRoot, runsRoot.dir) === null) {
    refuse(
      'WORKFLOW_NOT_FOUND',
      repoRoot
        ? `Workflow ${JSON.stringify(workflowName)} commits to the ${decl.workflow.commitRepository} repository of project ${project.projectId}, but its workflow runs directory lies outside that repository.`
        : `Workflow ${JSON.stringify(workflowName)} commits to a ${decl.workflow.commitRepository} repository, which project ${project.projectId} does not have.`,
    );
  }
  const ctx: WorkflowStartContext = {
    projectId: project.projectId,
    projectDir: project.projectDir,
    roots: project.roots,
    repoRoot,
    input,
    remoteRunRecordsDir: project.remoteRunRecordsDir?.() ?? null,
  };

  // A new start of an input whose run already exists (no `new: true`) resumes that run.
  let runId: string;
  if (request.kind === 'new') {
    const baseId = decl.workflow.runId(input);
    runId = nextWorkflowRunId(baseId, listWorkflowRunIds(runsRoot), request.forceNew === true);
    existing = readWorkflowRunFile(runsRoot, runId);
  } else {
    runId = existing!.id;
  }

  if (await runsDirIgnored(repoRoot, runsRoot.dir)) {
    refuse('WORKFLOW_DIR_IGNORED', 'The workflow runs directory is ignored by git, so a run file could not be committed.');
  }

  // State of an existing run → the transition, or a refusal.
  let start: AdmittedWorkflowStart['start'] = 'new';
  const answer = request.kind === 'resume' ? (request.answer ?? null) : null;
  if (existing) {
    const t = resumeTransition(workflowRunState(existing, repoRoot), {
      answer,
      pendingRetriedAction: existing.done && pendingRetriedActions(decl, existing).length > 0,
    });
    if (!t.ok) {
      const messages: Record<typeof t.code, string> = {
        WORKFLOW_RUNNING: `Workflow run ${runId} is already running.`,
        ANSWER_REQUIRED: `Workflow run ${runId} is waiting: resume it with an answer.`,
        ANSWER_NOT_EXPECTED: `Workflow run ${runId} is not waiting for an answer.`,
        WORKFLOW_DONE: `Workflow run ${runId} is done.`,
      };
      refuse(t.code, messages[t.code]);
    }
    start = t.kind;
  }

  // Own refusals of the workflow.
  for (const own of decl.startRefusals) {
    const message = await own.check({ ...ctx, resume: existing !== null });
    if (message) throw new WorkflowStartRefusalError(own.code, own.status, message);
  }

  // The loop lock of the repository: one loop per repository.
  if (!tryTakeLoopLock(repoRoot, runId)) refuse('WORKFLOW_RUNNING', 'A workflow run is already running in this repository.');

  try {
    if (existing) {
      // A resume continues from the run's last commit; another HEAD is not the run's history.
      // 2.1.116 (M66 `surkms5e`): a descendant of that commit whose commits since then touch
      // neither the commit scope nor the run file (e.g. only the commit of a Remote Run record)
      // is still the run's history — a general rule, not an exception.
      // An answer to `unclear-state` takes the current tree and HEAD as expected (M66 `2cfcivj6`):
      // the HEAD that moved is exactly what the person answers, so it is not refused here.
      const acceptsHead = start === 'answer' && existing.waiting?.reason === 'unclear-state';
      const last = (await lastRunCommit(repoRoot, runId))?.sha ?? existing.baseSha;
      if (!acceptsHead && !(await headFollowsRun(commitScopePaths(decl, ctx, runId), repoRoot, last))) {
        const head = await headSha(repoRoot);
        refuse(
          'WORKFLOW_HEAD_MOVED',
          `HEAD is ${head ?? 'unborn'}, but the last commit of workflow run ${runId} is ${last}, and the commits above it touch the commit scope or the run file.`,
        );
      }
      return { decl, ctx, runsRoot, file: existing, start, answer, baseCommit: null };
    }

    // A new run: the scope must be clean, or a base commit makes it so.
    const scope = commitScopePaths(decl, ctx, runId);
    const dirty = await dirtyScopePaths(scope, { repoRoot, git });
    if (!dirty.ok) throw new Error(`workflow engine: the commit scope could not be read: ${dirty.message}`);
    // `baseSha` is HEAD before the first commit of the run — before the base commit, when one is made.
    const head = await headSha(repoRoot);
    if (!head) throw new Error('workflow engine: the commit repository has no commit');
    let baseCommit: string | null = null;
    if (dirty.paths.length > 0) {
      if (decl.commitScope.dirtyAtStart === 'refuse') {
        refuse('WORKFLOW_DIRTY_TREE', `The commit scope has uncommitted changes: ${dirty.paths.join(', ')}.`);
      }
      const committed = await git.commitPaths(repoRoot, {
        paths: scope.paths.filter((p) => p !== scope.runFile),
        exclude: scope.excluded,
        subject: `Base of workflow run ${runId}`,
        body: `Uncommitted changes in the commit scope of workflow ${decl.workflow.name}, committed before the run starts.`,
        trailers: { [TRAILER_WORKFLOW_RUN]: runId, [TRAILER_STEP]: STEP_BASE },
      });
      if (committed.status === 'error') throw new Error(`workflow engine: the base commit failed: ${committed.message}`);
      if (committed.status === 'committed') baseCommit = committed.sha;
    }

    const settings: Record<string, unknown> = {};
    for (const key of stepRunSettingKeys(decl)) {
      // 2.1.113 — a key absent from the config takes the default the module's L17
      // section declares, so the run's file always carries the value the run is
      // bound to (`planExecution.maxRounds` defaults to 2, not the engine's fallback).
      const value = project.readSetting(key);
      settings[key] = value !== undefined ? value : decl.settingsFields.find((f) => f.key === key)?.default;
    }
    const file = newWorkflowRunFile({
      id: runId,
      workflow: decl.workflow.name,
      input,
      createdBy: request.kind === 'new' ? (request.createdBy ?? 'user') : 'user',
      baseSha: head,
      settings,
      ...(deps.now ? { now: deps.now() } : {}),
    });
    return { decl, ctx, runsRoot, file, start: 'new', answer: null, baseCommit };
  } catch (err) {
    releaseLoopLock(repoRoot, runId);
    throw err;
  }
}

