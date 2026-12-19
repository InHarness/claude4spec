/**
 * 2.1.113 — M66 (Workflow Runs) — the admission of a start: the engine's
 * refusals (M66 `1rjdg8u6`) and the first part of a new start's order — the
 * loop lock and (2.1.121, M66 `g7e2ozoz`) the start commit `C4s-Step: start`
 * of the whole project through M28 `commitProject` (`av612dpe`). What follows
 * (the description's `entry` and the walk of its graph) is the loop's.
 *
 * 2.1.121: the start checks no cleanliness of the tree and refuses for no
 * uncommitted change: the start commit takes every uncommitted file of the
 * project's roots, the input file included, and the changes of the other
 * projects of the repository stay uncommitted. A project with no uncommitted
 * change makes no start commit. `baseSha` is HEAD after that commit, so the
 * start commit is the run's base, not part of its change. A resume is no
 * start and makes no start commit.
 *
 * Refusals (M66 `1rjdg8u6`):
 *  - `409 WORKFLOW_RUNNING` — the loop lock of the repository is taken;
 *  - `409 WORKFLOW_DONE` — a resume of a run that is `done`;
 *  - `409 WORKFLOW_DIR_IGNORED` — the runs root's directory is ignored by git;
 *  - `409 WORKFLOW_HEAD_MOVED` — a resume with a HEAD that breaks the HEAD rule (M66 `surkms5e`):
 *    neither the run's last commit nor its descendant whose commits since then leave the run's
 *    files untouched (not an answer to `waiting: unclear-state`, which takes the current HEAD as
 *    expected);
 *  - `403 ACCESS_DENIED` — 2.2.8 (M66 `35o2s4hr`): the project's `workflow:dispatch` does not
 *    pass the access evaluation toward the Workflow project (e.g. a `deny` entry of the relation);
 *    checked before the registry's availability conditions;
 *  - `422 WORKFLOW_NOT_FOUND` — an id that is no Workflow project of the workspace (no workflow subject);
 *  - `422 WORKFLOW_NOT_RELEASED`, `409 RELEASE_CONTENT_UNAVAILABLE`, `422 WORKFLOW_DESCRIPTION_INVALID`
 *    — at a start, the registry's availability conditions (M66 `j50xaclv`), with the same reason as
 *    on the list; at a resume `RELEASE_CONTENT_UNAVAILABLE` alone — the run file's marker that is no
 *    longer in the history. 2.1.193 (M66 `35o2s4hr`): the start checks no run condition of a node
 *    type; the engine checks them before each instance (`waiting: node-unrunnable`);
 *  - `422 WORKFLOW_SETTING_INVALID` — a settings key outside the description's `settings`, or a
 *    value against its declaration; checked before the loop lock;
 *  - `422 WORKFLOW_RUN_UNSUPPORTED` — a resume of a run file whose `$schemaVersion` is not 3;
 *  - `422 ANSWER_REQUIRED` — a resume of a `waiting` run without an answer;
 *  - `422 ANSWER_NOT_EXPECTED` — an answer to a run without `waiting`;
 *  - `404 WORKFLOW_RUN_NOT_FOUND` — a resume of an unknown run.
 *
 * A workflow has no refusals of its own: what its data do not express, a
 * context agent checks, and the graph ends the run with an `end` node or the
 * agent asks.
 *
 * The version of the description (M66 `1rjdg8u6`, `59lf33kc`, `1pt9rpzs`): a new start without
 * `draft` reads the description from the tree of the marker of the Workflow project's LATEST
 * release, or from an explicit `releaseSha` when it is a marker of that project's releases, and
 * keeps the release's name and marker SHA in the run file; a draft start reads the Workflow
 * project's working tree and keeps a copy of the description. A resume reads the Workflow project,
 * the release, the settings and the draft copy only from the run file — never the registry's
 * latest release or the working tree, so a new release or a removed description does not change
 * the graph a started run executes. The admitted start carries that description to the loop.
 *
 * On success the loop lock is HELD for the admitted run; the caller hands it to
 * the loop, which releases it on every exit ({@link releaseLoopLock}).
 */
import path from 'node:path';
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
import type { WorkflowStartContext } from './declaration.js';
import {
  resolveNewRunDescription,
  resolveResumedRunDescription,
  workflowRunSettingValues,
  type RunDescriptionRefusal,
} from './run-description.js';
import { inputKindOf, type WorkflowDescription } from './description.js';
import type { WorkflowDescriptionSource } from './workflow-candidates.js';
import { commitScopePaths, headFollowsRun } from './posture.js';
import {
  isValidWorkflowRunId,
  listWorkflowRunIds,
  newWorkflowRunFile,
  readWorkflowRunFile,
  workflowRunsRoot,
  WorkflowRunUnsupportedError,
  type WorkflowRunFileStoreResolver,
  type WorkflowRunsRoot,
} from './run-file.js';
import { headSha, lastRunCommit, repoRelative, runsDirIgnored, type WorkflowTreeReader } from './run-git.js';
import { releaseLoopLock, resumeTransition, tryTakeLoopLock, workflowRunState, type WorkflowStartKind } from './run-state.js';

/** A refusal of a start: the engine's code with its status. */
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

/** 2.1.129: a refusal of the description's resolution. */
function refuseDescription(r: RunDescriptionRefusal): never {
  throw new WorkflowStartRefusalError(r.code, WORKFLOW_REFUSALS[r.code], r.message);
}

/** The project a start runs in. */
export interface WorkflowStartProject {
  projectId: string;
  projectDir: string;
  roots: Pick<RootRegistry, 'byKind' | 'list'>;
  capabilities: { has(name: string): boolean };
  /**
   * Absolute root of the commit repository the description names (`spec` | `code`);
   * `null` when the project has none — the workflow then does not exist there
   * (`422 WORKFLOW_NOT_FOUND`). `code` is the code repository of a Codebase project.
   */
  repoRootFor(repository: WorkflowDescription['commitRepository']): string | null;
  /** The value of a settings key of the project (L17 runtime). */
  readSetting(key: string): unknown;
  /**
   * 2.1.116 (M66 `0funew1v`): the absolute directory of the workspace's Remote Run
   * records, from the description of the home directory (M31 `t97gncju`); `null` or
   * absent without a home. It stays outside the commit scope.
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
  /**
   * 2.1.129 (M66 `j50xaclv`, `1rjdg8u6`): the reader of the workspace's Workflow projects'
   * descriptions — the latest release's marker, an explicit marker SHA, or the working tree.
   * Absent — no Workflow project can be read: a new start refuses `WORKFLOW_NOT_FOUND`, and a
   * resume of a run on a release refuses `RELEASE_CONTENT_UNAVAILABLE`.
   */
  workflowSource?: WorkflowDescriptionSource;
  /**
   * 2.2.8 (M66 `35o2s4hr`, M77 `3wkpfj2n`): the access check of a new start —
   * throws `ACCESS_DENIED` (403) when this project's `workflow:dispatch` does not
   * pass toward the Workflow project. Called before the description is read, so
   * before the registry's availability conditions. Absent — nothing is checked.
   */
  admitWorkflowDispatch?(workflowProject: string): void;
  /** 2.1.129 (M66 `vhzwphy5`): the project's command registry (M68), copied into `settings.commands` at start. */
  readCommands?(): unknown[];
  /**
   * 2.1.134 (M66 `vhzwphy5`, M42 `544jcpq5`): the record store of a root of
   * the `workflow-runs` kind, by root id, from the project's CURRENT live
   * context — the content-write primitive the loop writes the run file
   * through, so its change reaches the interface with the origin `server`.
   * Called at every write: a run outlives the context it started in. Absent —
   * fixtures: the run file is written without the primitive
   * (`writeWorkflowRunFile`).
   */
  runFileStoreFor?: WorkflowRunFileStoreResolver;
}

/**
 * The body of a start: a new run `{ workflowProject, input, … }`, or a resume `{ id, answer? }`.
 * `input.projectId` names the project of the input artifact, which may be another project
 * than the one the run starts in (e.g. a brief of a spec project for a run in a Codebase
 * project, `c4s run-workflow --input-project`); the run file keeps it as given.
 */
export type WorkflowStartRequest =
  | {
      kind: 'new';
      /** 2.1.129: the id of the Workflow project whose description the run executes. */
      workflowProject: string;
      input: WorkflowRunInput;
      /** 2.1.129: the values of the description's `settings` keys; a key not given takes its `default`. */
      settings?: Record<string, unknown>;
      /** 2.1.129: a draft run — the description from the Workflow project's working tree. */
      draft?: boolean;
      /** 2.1.129: the marker SHA to read the description from, instead of the latest release (a Remote Run). */
      releaseSha?: string;
      /** A next run of the same input: the first free `<id>-2`, `<id>-3`, …; without it an existing run of the input is resumed. */
      forceNew?: boolean;
      createdBy?: string;
    }
  | {
      kind: 'resume';
      id: string;
      answer?: string | null;
      /**
       * 2.1.193 (M66 `2cfcivj6`, endpoint `post-api-workflow-runs`): who answered —
       * `user`, or `agent` (the dispatcher agent); written to `decisions[].answeredBy`.
       * Only with `answer`; absent — `user`.
       */
      answeredBy?: WorkflowAnsweredBy;
    };

/** 2.1.193 (M66 `vhzwphy5`): the values of `createdBy` and `decisions[].answeredBy` — `agent` is the dispatcher agent. */
export type WorkflowAnsweredBy = 'user' | 'agent';
export const WORKFLOW_ANSWERED_BY: readonly WorkflowAnsweredBy[] = ['user', 'agent'];

/** An admitted start: the loop lock is held for `file.id`. */
export interface AdmittedWorkflowStart {
  /**
   * 2.1.129 (M66 `1pt9rpzs`, `59lf33kc`): the description the run executes — of a new run, the
   * one read from the release marker's tree (or the given `releaseSha`), or the draft's
   * working-tree copy; of a resumed run, the one by the file's `releaseSha` or its draft copy.
   */
  description: WorkflowDescription;
  ctx: WorkflowStartContext;
  runsRoot: WorkflowRunsRoot;
  file: WorkflowRunFile;
  /** `new` — a fresh run (the loop enters the description's `entry`); otherwise the resume transition. */
  start: 'new' | WorkflowStartKind;
  /** The answer of a resume from `waiting`. */
  answer: string | null;
  /** 2.1.193 (M66 `2cfcivj6`): who gave {@link answer} — `user` unless the resume said `agent`. */
  answeredBy?: WorkflowAnsweredBy;
  /** 2.1.121: the SHA of the `C4s-Step: start` commit made at a new start, when one was made. */
  startCommit: string | null;
}

export interface WorkflowStartDeps {
  /** The loop's commits of given paths and its tree read; the start itself commits through `project.commitProject`. */
  git?: Pick<GitServiceProjectless, 'commitPaths'> & WorkflowTreeReader;
  /** Unread by the start (2.1.129: the description, not a code declaration, is what a run executes). */
  registry?: ReadonlyMap<string, unknown>;
  now?: () => Date;
}

/** The id of a NEW run: `baseId`, or with `forceNew` (and `baseId` taken) the first free `<id>-2`, `<id>-3`, …. */
export function nextWorkflowRunId(baseId: string, existingIds: Iterable<string>, forceNew: boolean): string {
  const taken = new Set(existingIds);
  if (!forceNew || !taken.has(baseId)) return baseId;
  for (let n = 2; ; n++) {
    const candidate = `${baseId}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * 2.1.129 (M66 `1rjdg8u6`): the base id of a run of `input` — the file name of the input
 * artifact without its extension.
 */
export function workflowRunBaseId(input: Pick<WorkflowRunInput, 'path'>): string {
  const name = path.posix.basename(input.path.replace(/\\/g, '/'));
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * 2.1.122 (M66 `1rjdg8u6`, M55 `co15xdon`) — the rule of a NEW run's id, the
 * one rule of every place a run is started from: the input artifact's file name
 * without its extension, and with `forceNew` the first free `<id>-2`, `<id>-3`, …
 * among the run files of `runsRoot`.
 */
export function newWorkflowRunIdOf(input: Pick<WorkflowRunInput, 'path'>, runsRoot: WorkflowRunsRoot, forceNew: boolean): string {
  return nextWorkflowRunId(workflowRunBaseId(input), listWorkflowRunIds(runsRoot), forceNew);
}

/** What a NEW run keeps of its description: the release and its marker, or a draft's copy. */
type NewRunSource = NonNullable<Parameters<typeof newWorkflowRunFile>[0]['source']>;

/**
 * Admits a start or a resume, or throws {@link WorkflowStartRefusalError}. On
 * success the loop lock is held for the run.
 */
export async function admitWorkflowStart(
  project: WorkflowStartProject,
  request: WorkflowStartRequest,
  deps: WorkflowStartDeps = {},
): Promise<AdmittedWorkflowStart> {
  const runsRoot = workflowRunsRoot(project.projectDir, project.roots, project.runFileStoreFor);
  if (!runsRoot) throw new Error(`workflow engine: the project ${project.projectId} has no root of kind 'workflow-runs'`);

  let existing: WorkflowRunFile | null = null;
  let description: WorkflowDescription;
  let input: WorkflowRunInput;
  let runId: string;
  let newRun: { workflowProject: string; source: NewRunSource; settings: Record<string, unknown> } | null = null;

  if (request.kind === 'resume') {
    // 2.1.193 (endpoint `post-api-workflow-runs`): `answeredBy` only with `answer`, and only `user` | `agent`.
    if (request.answeredBy !== undefined) {
      if (request.answer === undefined || request.answer === null) {
        throw new WorkflowStartRefusalError('INVALID_ARGS', 400, '`answeredBy` goes only with `answer`: give the answer, or omit `answeredBy`.');
      }
      if (!WORKFLOW_ANSWERED_BY.includes(request.answeredBy)) {
        throw new WorkflowStartRefusalError('INVALID_ARGS', 400, '`answeredBy` must be `user` or `agent`.');
      }
    }
    if (!isValidWorkflowRunId(request.id)) refuse('WORKFLOW_RUN_NOT_FOUND', `Workflow run ${request.id} not found.`);
    existing = readRun(runsRoot, request.id);
    if (!existing) refuse('WORKFLOW_RUN_NOT_FOUND', `Workflow run ${request.id} not found.`);
    if (existing.done) refuse('WORKFLOW_DONE', `Workflow run ${request.id} is done.`);
    description = await resumedDescription(project, existing);
    input = existing.input;
    runId = existing.id;
  } else {
    // M66 `1rjdg8u6`: the description first, with the registry's availability conditions.
    if (request.draft && request.releaseSha) {
      throw new WorkflowStartRefusalError('INVALID_ARGS', 400, 'A draft run reads the working tree: give `draft` or `releaseSha`, not both.');
    }
    if (!project.workflowSource) {
      refuse('WORKFLOW_NOT_FOUND', `Workflow ${JSON.stringify(request.workflowProject)} is not in the workflow registry: no Workflow project can be read here.`);
    }
    // 2.2.8 (M66 `35o2s4hr`): `403 ACCESS_DENIED` before WORKFLOW_NOT_RELEASED →
    // RELEASE_CONTENT_UNAVAILABLE → WORKFLOW_DESCRIPTION_INVALID.
    project.admitWorkflowDispatch?.(request.workflowProject);
    const version = request.draft
      ? ({ kind: 'draft' } as const)
      : request.releaseSha
        ? ({ kind: 'sha', sha: request.releaseSha } as const)
        : ({ kind: 'latest' } as const);
    const resolved = await resolveNewRunDescription(project.workflowSource, request.workflowProject, version);
    if (!resolved.ok) refuseDescription(resolved.refusal);
    // M66 `vhzwphy5`: the input's kind is the key of the artifact kind of the description's
    // `artifact` input (`plans`, `briefs`); the terminal names none.
    input = { ...request.input, kind: inputKindOf(resolved.value.description) ?? '' };
    runId = newWorkflowRunIdOf(input, runsRoot, request.forceNew === true);
    // A new start of an input whose run already exists (no `forceNew`) resumes that run — with
    // the run file's description, never the one just read.
    existing = readRun(runsRoot, runId);
    if (existing) {
      if (existing.done) refuse('WORKFLOW_DONE', `Workflow run ${runId} is done.`);
      description = await resumedDescription(project, existing);
      input = existing.input;
    } else {
      description = resolved.value.description;
      // Then the settings, before the loop lock.
      const settings = workflowRunSettingValues(description, request.settings);
      if (!settings.ok) refuseDescription(settings.refusal);
      const { release, releaseSha } = resolved.value;
      newRun = {
        workflowProject: request.workflowProject,
        source: request.draft
          ? { draft: true, description: description as unknown as Record<string, unknown> }
          : { release: release ?? '', releaseSha: releaseSha ?? '' },
        settings: settings.values,
      };
    }
  }

  // M66 `vhzwphy5`, `g7e2ozoz`: the commit repository the description names. With `code` it is
  // the code repository of the Codebase project the run starts in — the loop lock and every
  // commit of the run concern it, never the repository of the input's project. The runs root of
  // THIS project must lie in that repository, so a run file can enter its commits.
  const repository = description.commitRepository;
  const workflowLabel = JSON.stringify(existing?.workflowProject ?? newRun?.workflowProject ?? '');
  const repoRoot = project.repoRootFor(repository);
  if (!repoRoot || repoRelative(repoRoot, runsRoot.dir) === null) {
    refuse(
      'WORKFLOW_NOT_FOUND',
      repoRoot
        ? `Workflow ${workflowLabel} commits to the ${repository} repository of project ${project.projectId}, but its workflow runs directory lies outside that repository.`
        : `Workflow ${workflowLabel} commits to a ${repository} repository, which project ${project.projectId} does not have.`,
    );
  }
  const ctx: WorkflowStartContext = {
    projectId: project.projectId,
    projectDir: project.projectDir,
    roots: project.roots,
    repoRoot,
    input,
    remoteRunRecordsDir: project.remoteRunRecordsDir?.() ?? null,
    capabilities: project.capabilities,
  };

  if (await runsDirIgnored(repoRoot, runsRoot.dir)) {
    refuse('WORKFLOW_DIR_IGNORED', 'The workflow runs directory is ignored by git, so a run file could not be committed.');
  }

  // State of an existing run → the transition, or a refusal.
  let start: AdmittedWorkflowStart['start'] = 'new';
  const answer = request.kind === 'resume' ? (request.answer ?? null) : null;
  if (existing) {
    const t = resumeTransition(workflowRunState(existing, repoRoot), { answer });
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

  // The loop lock of the repository: one loop per repository.
  if (!tryTakeLoopLock(repoRoot, runId)) refuse('WORKFLOW_RUNNING', 'A workflow run is already running in this repository.');

  try {
    if (existing) {
      // A resume continues from the run's last commit; another HEAD is not the run's history
      // (M66 `surkms5e`): a descendant of that commit whose commits since then leave the run's
      // files untouched is still its history. An answer to `unclear-state` takes the current
      // tree and HEAD as expected (M66 `2cfcivj6`), so its HEAD is not refused here.
      const acceptsHead = start === 'answer' && existing.waiting?.reason === 'unclear-state';
      const last = (await lastRunCommit(repoRoot, runId))?.sha ?? existing.baseSha;
      if (!acceptsHead && !(await headFollowsRun(commitScopePaths(null, ctx, runId), repoRoot, last, runId))) {
        const head = await headSha(repoRoot);
        refuse(
          'WORKFLOW_HEAD_MOVED',
          `HEAD is ${head ?? 'unborn'}, but the last commit of workflow run ${runId} is ${last}, and the commits above it touch the run's files (the run file or a file the run committed).`,
        );
      }
      return {
        description,
        ctx,
        runsRoot,
        file: existing,
        start,
        answer,
        ...(request.kind === 'resume' && request.answeredBy ? { answeredBy: request.answeredBy } : {}),
        startCommit: null,
      };
    }

    // M66 `g7e2ozoz`: a new run — the start commit of the whole project; no cleanliness check.
    const startCommit = await commitStart(project, runId, newRun!.workflowProject, input);
    // `baseSha` is HEAD after the start commit: the start commit is the run's base.
    const head = await headSha(repoRoot);
    if (!head) throw new Error('workflow engine: the commit repository has no commit');

    // M66 `vhzwphy5`: the description's settings values and the command registry, frozen.
    const settings: Record<string, unknown> = { ...newRun!.settings };
    if (project.readCommands) settings.commands = project.readCommands();
    const file = newWorkflowRunFile({
      id: runId,
      workflowProject: newRun!.workflowProject,
      source: newRun!.source,
      input,
      createdBy: request.kind === 'new' ? (request.createdBy ?? 'user') : 'user',
      baseSha: head,
      settings,
      ...(deps.now ? { now: deps.now() } : {}),
    });
    return { description, ctx, runsRoot, file, start: 'new', answer: null, startCommit };
  } catch (err) {
    releaseLoopLock(repoRoot, runId);
    throw err;
  }
}

/** The run file `<id>`, or `null`; a file of another `$schemaVersion` refuses `WORKFLOW_RUN_UNSUPPORTED`. */
function readRun(runsRoot: WorkflowRunsRoot, id: string): WorkflowRunFile | null {
  try {
    return readWorkflowRunFile(runsRoot, id);
  } catch (err) {
    if (err instanceof WorkflowRunUnsupportedError) refuse('WORKFLOW_RUN_UNSUPPORTED', `Workflow run ${id}: ${err.message}`);
    throw err;
  }
}

/**
 * M66 `1pt9rpzs`: the description of a resumed run — by the run file's `releaseSha` in the
 * context of its `workflowProject`, or its draft copy; a marker no longer in the history
 * refuses `RELEASE_CONTENT_UNAVAILABLE`.
 */
async function resumedDescription(project: WorkflowStartProject, file: WorkflowRunFile): Promise<WorkflowDescription> {
  const resolved = await resolveResumedRunDescription(project.workflowSource, file);
  if (!resolved.ok) refuseDescription(resolved.refusal);
  return resolved.value.description;
}

/**
 * 2.1.121 (M66 `g7e2ozoz`): the start commit `C4s-Step: start` through the
 * project's `commitProject` (M28 `av612dpe`) — every uncommitted file of the
 * project's roots, the input file included; nothing of another project of the
 * repository. Its SHA, or `null` when the project has nothing uncommitted (no
 * empty commit) or no git service to commit with. A failed commit fails the
 * start.
 */
async function commitStart(project: WorkflowStartProject, runId: string, workflowProject: string, input: WorkflowRunInput): Promise<string | null> {
  if (!project.commitProject) return null;
  const result = await project.commitProject({
    subject: `Start of workflow run ${runId}`,
    body: `Uncommitted changes of project ${project.projectId}, committed before workflow ${workflowProject} starts on ${input.kind} ${input.path}.`,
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
