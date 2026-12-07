/**
 * 2.1.113 — M66 (Workflow Runs) — the admission of a start: the engine's
 * refusals (M66 `1rjdg8u6`) and the first part of a new start's order — the
 * loop lock and (2.1.121, M66 `g7e2ozoz`) the start commit `C4s-Step: start`
 * of the whole project through M28 `commitProject` (`av612dpe`). What follows
 * (the planning role, the skeleton's validation, the plan commit) is the
 * loop's.
 *
 * 2.1.121: the start checks no cleanliness of the tree and refuses for no
 * uncommitted change: the start commit takes every uncommitted file of the
 * project's roots, the input file included, and the changes of the other
 * projects of the repository stay uncommitted. A project with no uncommitted
 * change makes no start commit. `baseSha` is HEAD after that commit, so the
 * start commit is the run's base, not part of its change. A resume is no
 * start and makes no start commit.
 *
 * Refusals:
 *  - `409 WORKFLOW_RUNNING` — the loop lock of the repository is taken;
 *  - `409 WORKFLOW_DONE` — the run is `done` with no pending `retried` closing action;
 *  - `409 WORKFLOW_DIR_IGNORED` — the runs root's directory is ignored by git;
 *  - `409 WORKFLOW_HEAD_MOVED` — a resume with a HEAD that breaks the HEAD rule (2.1.116, M66
 *    `surkms5e`): neither the run's last commit nor its descendant whose commits since then
 *    leave the run's files (2.1.121: the run file and the files the run committed since
 *    `baseSha`) untouched (not an answer to `waiting:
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
import type { GitServiceProjectless } from '../services/git.js';
import type { GitCommitResult } from '../../shared/git.js';
import {
  STEP_START,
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
import { commitScopePaths, headFollowsRun } from './posture.js';
import { findWorkflow, WORKFLOW_REGISTRY } from './registry.js';
import {
  isValidWorkflowRunId,
  listWorkflowRunIds,
  newWorkflowRunFile,
  readWorkflowRunFile,
  workflowRunsRoot,
  type WorkflowRunsRoot,
} from './run-file.js';
import { headSha, lastRunCommit, repoRelative, runsDirIgnored, type WorkflowTreeReader } from './run-git.js';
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
  /**
   * 2.1.121 (M66 `g7e2ozoz`, M28 `av612dpe`): the commit of the scope "the
   * whole project" — the project's git service `commitProject`: every
   * uncommitted file of this project's roots, nothing of another project of the
   * repository. The start commit of a new run goes through it. Absent — the
   * project has no git service to commit with, and a new start makes no start
   * commit.
   */
  commitProject?(opts: { subject: string; body?: string; trailers: Record<string, string> }): Promise<GitCommitResult | { status: 'busy' }>;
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
  /** 2.1.121: the SHA of the `C4s-Step: start` commit made at a new start, when one was made. */
  startCommit: string | null;
}

export interface WorkflowStartDeps {
  /** The loop's commits of given paths and its tree read; the start itself commits through `project.commitProject`. */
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

/**
 * 2.1.122 (M66 `1rjdg8u6`, M55 `co15xdon`) — the rule of a NEW run's id, the
 * one rule of every place a run is started from: the local start and the start
 * commit a Remote Run's master makes. The declaration's id of `input` (the
 * input artifact's file name without its extension), and with `forceNew` the
 * first free `<id>-2`, `<id>-3`, … among the run files of `runsRoot`.
 */
export function newWorkflowRunIdOf(
  decl: Pick<WorkflowDeclaration, 'workflow'>,
  input: WorkflowRunInput,
  runsRoot: WorkflowRunsRoot,
  forceNew: boolean,
): string {
  return nextWorkflowRunId(decl.workflow.runId(input), listWorkflowRunIds(runsRoot), forceNew);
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
    runId = newWorkflowRunIdOf(decl, input, runsRoot, request.forceNew === true);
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
      // 2.1.121 (M66 `surkms5e`): "touch" means the run's files — the run file and the files the
      // run's commits changed since `baseSha`; a file only the start commit brought in is not one.
      if (!acceptsHead && !(await headFollowsRun(commitScopePaths(decl, ctx, runId), repoRoot, last, runId))) {
        const head = await headSha(repoRoot);
        refuse(
          'WORKFLOW_HEAD_MOVED',
          `HEAD is ${head ?? 'unborn'}, but the last commit of workflow run ${runId} is ${last}, and the commits above it touch the run's files (the run file or a file the run committed).`,
        );
      }
      return { decl, ctx, runsRoot, file: existing, start, answer, startCommit: null };
    }

    // 2.1.121 (M66 `g7e2ozoz`): a new run — the start commit of the whole project, the same
    // for every workflow; no cleanliness check, no refusal for uncommitted changes.
    const startCommit = await commitStart(project, runId, decl, input);
    // `baseSha` is HEAD after the start commit: the start commit is the run's base.
    const head = await headSha(repoRoot);
    if (!head) throw new Error('workflow engine: the commit repository has no commit');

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
    return { decl, ctx, runsRoot, file, start: 'new', answer: null, startCommit };
  } catch (err) {
    releaseLoopLock(repoRoot, runId);
    throw err;
  }
}

/**
 * 2.1.121 (M66 `g7e2ozoz`): the start commit `C4s-Step: start` through the
 * project's `commitProject` (M28 `av612dpe`) — every uncommitted file of the
 * project's roots, the input file included; nothing of another project of the
 * repository. Its SHA, or `null` when the project has nothing uncommitted (no
 * empty commit) or no git service to commit with. A failed commit fails the
 * start.
 */
async function commitStart(
  project: WorkflowStartProject,
  runId: string,
  decl: WorkflowDeclaration,
  input: WorkflowRunInput,
): Promise<string | null> {
  if (!project.commitProject) return null;
  const result = await project.commitProject({
    subject: `Start of workflow run ${runId}`,
    body: `Uncommitted changes of project ${project.projectId}, committed before workflow ${decl.workflow.name} starts on ${input.kind} ${input.path}.`,
    trailers: { [TRAILER_WORKFLOW_RUN]: runId, [TRAILER_STEP]: STEP_START },
  });
  if (result.status === 'committed') return result.sha ?? null;
  if (result.status === 'busy') {
    throw new Error('workflow engine: the start commit failed: the repository is busy with another git operation');
  }
  if (result.status === 'error') {
    throw new Error(`workflow engine: the start commit failed: ${result.message ?? 'unknown error'}`);
  }
  // `nothing-to-commit`: the project has no uncommitted change; `skipped`: no repository to commit in.
  return null;
}

