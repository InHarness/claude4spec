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
 *  - `409 WORKFLOW_RUN_DEFERRED` — 2.2.43: the run has a live entry in the start queue, also as
 *    the head in dequeue; it outranks `WORKFLOW_RUNNING`;
 *  - `409 WORKFLOW_RUNNING` — the repository is busy and the request does not ask to queue (or
 *    the loop runs in a Remote Run container), or the run holds the loop lock with no live entry;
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
 *  - `422 WORKFLOW_RUN_UNSUPPORTED` — a resume of a run file whose `$schemaVersion` is outside 3, 4 (2.2.47);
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
 *
 * 2.2.43 — the start queue (M66 `be15nmos`, `yevhwzus`, `35o2s4hr`): every
 * refusal independent of the lock falls first, in the order of a start without
 * the queue. Then one process step per key (no `await` inside it, so no other
 * admission or dequeue of the key comes between): the run's live entry →
 * `409 WORKFLOW_RUN_DEFERRED` (also the head in dequeue that holds the lock;
 * it outranks `WORKFLOW_RUNNING`); the run holds the lock with no live entry →
 * `409 WORKFLOW_RUNNING`, also with `queue`; the repository busy (the lock
 * held OR a live entry in its queue) → with `queue` an entry at the end of the
 * repository queue (the payload before the entry, then the dispatch index
 * row), without it `409 WORKFLOW_RUNNING`; else the lock is taken. A loop in a
 * Remote Run container ({@link WorkflowStartDeps.remoteRun}) never queues. A
 * queued start makes no start commit and writes no run file.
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
  type WorkflowRunQueueKind,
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
import {
  headInDequeueOf,
  isLoopLockHeldBy,
  isRepositoryBusy,
  loopLockHolderOf,
  loopRunOf,
  markHeadInDequeue,
  releaseLoopLock,
  resumeTransition,
  tryTakeLoopLock,
  workflowRunState,
  type WorkflowStartKind,
} from './run-state.js';
import type { WorkflowRunQueue } from './run-queue.js';

/**
 * 2.2.43 (M66 `pr0fkjmd`): what `409 WORKFLOW_RUN_DEFERRED` carries — the id of
 * the run whose live entry refused the admission and its place in the
 * repository queue (`ahead`: live entries before it; `null` when it cannot be
 * told, e.g. no queue store at hand).
 */
export interface WorkflowStartDeferredRefusal {
  id: string;
  ahead: number | null;
}

/** A refusal of a start: the engine's code with its status. */
export class WorkflowStartRefusalError extends Error {
  constructor(
    readonly code: WorkflowEngineRefusalCode | string,
    readonly status: number,
    message: string,
    /** 2.2.43: with `WORKFLOW_RUN_DEFERRED`, the queued run's id and place. */
    readonly deferred?: WorkflowStartDeferredRefusal,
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
      /**
       * 2.2.43 (M66 `yevhwzus`): at a busy repository, admit the start as an entry at the
       * end of the repository's start queue instead of refusing `409 WORKFLOW_RUNNING`.
       */
      queue?: boolean;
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
      /** 2.2.43 (M66 `yevhwzus`): at a busy repository, queue the resume instead of refusing. */
      queue?: boolean;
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

/**
 * 2.2.43 (M66 `yevhwzus`): a start admitted to the start queue — an entry at the
 * end of the repository queue; no lock is held, no start commit is made and no
 * run file is written.
 */
export interface DeferredWorkflowStart {
  /** The run's id, given at admission. */
  id: string;
  /** The id of the entry in `workflow_run_queue_entry`. */
  entryId: number;
  /** `start` — a new run; `resume` — a resume or an answer of a run with a file. */
  kind: WorkflowRunQueueKind;
  /** The transition the start will take at dequeue, as derived at admission. */
  start: 'new' | WorkflowStartKind;
  /** `ahead` — the number of live entries before it in its repository queue. */
  deferred: { ahead: number };
}

/**
 * 2.2.43: thrown by {@link admitWorkflowStart} when the start was admitted to
 * the start queue — not a refusal: the start is accepted and carries
 * {@link DeferredWorkflowStart}. It passes through `startWorkflowRun` untouched
 * (nothing of the run is held or written), for the channel to answer
 * `deferred: { ahead }`.
 */
export class WorkflowStartQueued extends Error {
  constructor(readonly queued: DeferredWorkflowStart) {
    super(`Workflow run ${queued.id} is queued (${queued.deferred.ahead} ahead).`);
    this.name = 'WorkflowStartQueued';
  }
}

/**
 * 2.2.43 (M66 `4x1gaif3` step 10): the head in dequeue found the cancel mark
 * set — `stop` came before step 10. The entry leaves as `cancelled`; the loop's
 * run of step 9 goes with the lock, no start commit is made and no `start_seq`
 * grows.
 */
export class WorkflowDequeueCancelled extends Error {
  constructor(readonly runId: string, readonly entryId: number) {
    super(`Workflow run ${runId} was cancelled before its start was decided.`);
    this.name = 'WorkflowDequeueCancelled';
  }
}

/**
 * 2.2.43 (M66 `xuqbgqkj`, `4x1gaif3`): the start of the head of a repository
 * queue, run by the dequeue (`./run-dequeue.ts`) with the loop lock ALREADY
 * taken for the head and the marker of the head in dequeue set. The admission
 * then skips the queue and lock step, takes the run's id from the entry, and
 * after the checks makes the loop's run (step 9) and decides the start in one
 * indivisible step with the cancel check (step 10).
 */
export interface WorkflowDequeueStart {
  /** The id of the head's entry in `workflow_run_queue_entry`. */
  entryId: number;
  /** The run's id, given at admission to the queue. */
  runId: string;
  /**
   * The live entry ends (step 11): a new start after its start commit, a
   * resume after its `start_seq` grows (or, without an index row, as the loop
   * starts). Removes the entry and the marker of the head in dequeue.
   */
  endEntry: () => void;
}

/** 2.2.43 (M66 `be15nmos`): what the admission uses of the start-queue store. */
export type WorkflowStartQueueStore = Pick<
  WorkflowRunQueue,
  'liveEntryOf' | 'hasLiveEntry' | 'admit' | 'aheadOf' | 'remove' | 'reservedRunIds' | 'removeTraces'
>;

/** 2.2.43 (M66 `yevhwzus`): the start queue of the admission. */
export interface WorkflowStartQueueDeps {
  store: WorkflowStartQueueStore;
  /**
   * The write of the dispatch index row of a queued start, in the same process
   * step as the entry (after it): a new start through the agent's channel
   * writes its row (`start_seq` 1, open); a queued resume writes nothing (its
   * `start_seq` grows at dequeue). A throw removes the entry and refuses.
   */
  onQueued?: (queued: DeferredWorkflowStart) => void;
}

export interface WorkflowStartDeps {
  /** The loop's commits of given paths and its tree read; the start itself commits through `project.commitProject`. */
  git?: Pick<GitServiceProjectless, 'commitPaths'> & WorkflowTreeReader;
  /** Unread by the start (2.1.129: the description, not a code declaration, is what a run executes). */
  registry?: ReadonlyMap<string, unknown>;
  now?: () => Date;
  /**
   * 2.2.43 (M66 `be15nmos`): the start queue. Absent — the busy test reads the
   * lock alone and nothing is queued (`queue` then refuses `WORKFLOW_RUNNING`).
   */
  queue?: WorkflowStartQueueDeps | null;
  /**
   * 2.2.43 (M66 `be15nmos`): the loop executes in a Remote Run container — the
   * place of execution decides, not the channel. It never queues: a taken lock
   * refuses `409 WORKFLOW_RUNNING`, also with `queue`.
   */
  remoteRun?: boolean;
  /**
   * 2.2.43 (M66 `yevhwzus`): the lock-independent checks of the caller (the
   * dispatch index's `WORKFLOW_RUN_NOT_DISPATCHED`) — called after the engine's
   * own refusals and before the lock step, on every path. Writes nothing.
   */
  checkAdmission?: (admission: { id: string; start: 'new' | WorkflowStartKind }) => void;
  /**
   * 2.2.43 (M66 `cghmo2ps`): the release of the loop lock `runId` holds when
   * the start is refused without a loop (e.g. a failed start commit) and on
   * every exit of the loop — the hand-over to the head of the repository queue
   * in one process step, or a plain release. Default: {@link releaseLoopLock}.
   */
  handOverLock?: (repoRoot: string, runId: string) => void;
  /** 2.2.43: the admission is the start of a head in dequeue ({@link WorkflowDequeueStart}). */
  dequeue?: WorkflowDequeueStart | null;
  /**
   * 2.2.43 (M66 `35o2s4hr`, `4x1gaif3` step 7): does the input artifact of a
   * new start exist in its project? `false` refuses `404
   * WORKFLOW_INPUT_NOT_FOUND`, after the settings. The workspace's predicate is
   * `workflowInputExists` of `./run-dequeue-checks.ts`. Absent — nothing
   * checked (fixtures).
   */
  inputExists?: (input: WorkflowRunInput) => boolean | Promise<boolean>;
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
 *
 * 2.2.43 (M66 `brh9rhj1`, `pr0fkjmd`): the id is given at admission, and the
 * ids `reserved` by the project's live entries of the start queue are taken as
 * well — a start with `new` beside a queued run of the input gets the next
 * suffix, after the reserved one. A trace (an exit without start) reserves no
 * id: the caller passes the live entries' ids only.
 */
export function newWorkflowRunIdOf(
  input: Pick<WorkflowRunInput, 'path'>,
  runsRoot: WorkflowRunsRoot,
  forceNew: boolean,
  reserved: Iterable<string> = [],
): string {
  return nextWorkflowRunId(workflowRunBaseId(input), [...listWorkflowRunIds(runsRoot), ...reserved], forceNew);
}

/** What a NEW run keeps of its description: the release and its marker, or a draft's copy. */
type NewRunSource = NonNullable<Parameters<typeof newWorkflowRunFile>[0]['source']>;

/**
 * Admits a start or a resume, or throws {@link WorkflowStartRefusalError}. On
 * success the loop lock is held for the run. 2.2.43: a start admitted to the
 * start queue throws {@link WorkflowStartQueued} instead (see
 * {@link admitOrQueueWorkflowStart}).
 */
export async function admitWorkflowStart(
  project: WorkflowStartProject,
  request: WorkflowStartRequest,
  deps: WorkflowStartDeps = {},
): Promise<AdmittedWorkflowStart> {
  const result = await admitOrQueueWorkflowStart(project, request, deps);
  if ('deferred' in result) throw new WorkflowStartQueued(result);
  return result;
}

/**
 * 2.2.43 (M66 `yevhwzus`): admits a start with the loop lock held, or admits it
 * to the start queue ({@link DeferredWorkflowStart}), or throws
 * {@link WorkflowStartRefusalError}.
 */
export async function admitOrQueueWorkflowStart(
  project: WorkflowStartProject,
  request: WorkflowStartRequest,
  deps: WorkflowStartDeps = {},
): Promise<AdmittedWorkflowStart | DeferredWorkflowStart> {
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
    // 2.2.43 (M66 `4x1gaif3` step 3): a queued resume checks the run project's `workflow:dispatch`
    // toward the run's Workflow project anew at dequeue, before the resume's checks (step 8).
    if (deps.dequeue) project.admitWorkflowDispatch?.(existing.workflowProject);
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
    // 2.2.43 (M66 `pr0fkjmd`): the ids of run files and of the project's live entries are taken.
    // Without `new` the id is the input's run: one with a file is resumed (below), one that is a
    // live entry refuses WORKFLOW_RUN_DEFERRED at the lock step, and one that is a `not-started`
    // trace is a new start with that same id, which replaces the trace.
    const reserved = deps.remoteRun ? [] : (deps.queue?.store.reservedRunIds(project.projectId) ?? []);
    // A head in dequeue keeps the id given to it at admission to the queue.
    runId = deps.dequeue ? deps.dequeue.runId : newWorkflowRunIdOf(input, runsRoot, request.forceNew === true, reserved);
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
      // 2.2.43 (M66 `4x1gaif3` step 7): the input artifact, after the settings.
      if (deps.inputExists && !(await deps.inputExists(input))) {
        refuse(
          'WORKFLOW_INPUT_NOT_FOUND',
          `The input artifact ${JSON.stringify(input.path)} of project ${input.projectId} was not found.`,
        );
      }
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

  // State of an existing run → the transition, or a refusal. 2.2.43: a run whose loop holds the
  // lock (`running`) is decided at the lock step below, after every lock-independent refusal.
  let start: AdmittedWorkflowStart['start'] = 'new';
  const answer = request.kind === 'resume' ? (request.answer ?? null) : null;
  // The lock tells the run by the pair (project, run): a run of the same id in another project of
  // the repository holding the lock does not make this one `running` (brief §1.1).
  const rawState = existing ? workflowRunState(existing, repoRoot) : null;
  // A head in dequeue holds the lock but does not run yet: its file decides `waiting` or `interrupted`.
  const state =
    rawState === 'running' && (deps.dequeue || !isLoopLockHeldBy(repoRoot, project.projectId, runId)) ? 'interrupted' : rawState;
  if (existing && state !== 'running') {
    const t = resumeTransition(state!, { answer });
    if (!t.ok) {
      const messages: Record<typeof t.code, string> = {
        WORKFLOW_RUNNING: `Workflow run ${runId} is already running.`,
        ANSWER_REQUIRED: `Workflow run ${runId} is waiting: resume it with an answer.`,
        ANSWER_NOT_EXPECTED: `Workflow run ${runId} is not waiting for an answer.`,
        WORKFLOW_DONE: `Workflow run ${runId} is done.`,
        WORKFLOW_RUN_DEFERRED: `Workflow run ${runId} is already queued.`,
        WORKFLOW_RUN_NOT_FOUND: `Workflow run ${runId} was not found.`,
      };
      refuse(t.code, messages[t.code]);
    }
    start = t.kind;
  } else if (existing) {
    start = 'resume';
  }

  // 2.2.43 (M66 `yevhwzus`): the caller's lock-independent checks, last of those refusals.
  deps.checkAdmission?.({ id: runId, start });

  const queue = deps.remoteRun ? null : (deps.queue ?? null);
  const handOverLock = deps.handOverLock ?? releaseLoopLock;
  const dequeue = deps.dequeue ?? null;
  if (dequeue) {
    // M66 `xuqbgqkj`: no step of a dequeue runs before the lock is taken for the head.
    if (!isLoopLockHeldBy(repoRoot, project.projectId, runId) || headInDequeueOf(repoRoot)?.entryId !== dequeue.entryId) {
      throw new Error(`workflow engine: workflow run ${runId} is not the head in dequeue of its repository`);
    }
  } else {
    const queued = takeLockOrQueue();
    if (queued) return queued;
  }
  // The start of a head in dequeue (M66 `4x1gaif3`): the loop's run with its stop marker, no
  // node yet (step 9), then the cancel check and the mark „start decided” in one step (step 10).
  const decideDequeuedStart = (): void => {
    if (!dequeue) return;
    loopRunOf(repoRoot, runId);
    const mark = markHeadInDequeue(repoRoot, dequeue.entryId, 'start-committed');
    if (mark === 'cancel') throw new WorkflowDequeueCancelled(runId, dequeue.entryId);
    if (mark !== 'start-committed') {
      throw new Error(`workflow engine: workflow run ${runId} lost its marker of the head in dequeue`);
    }
  };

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
      // A resume ends its live entry in the loop, once its `start_seq` grew (step 11).
      decideDequeuedStart();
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

    // M66 `pr0fkjmd`, `5mi1wft5`: a new start replaces the run's `not-started` trace — removed
    // in the admission's process step, before any `await` (the entry before the payload). A head
    // in dequeue has none: its admission to the queue replaced them.
    if (!dequeue) queue?.store.removeTraces(project.projectId, runId);
    decideDequeuedStart();
    // M66 `g7e2ozoz`: a new run — the start commit of the whole project; no cleanliness check.
    const startCommit = await commitStart(project, runId, newRun!.workflowProject, input);
    // M66 `4x1gaif3` step 11: the live entry of a new start ends after its start commit.
    dequeue?.endEntry();
    // `baseSha` is HEAD after the start commit: the start commit is the run's base.
    const head = await headSha(repoRoot);
    if (!head) throw new Error('workflow engine: the commit repository has no commit');

    // M66 `vhzwphy5`: the description's settings values and the command registry, frozen.
    // 2.2.47: the full registry entries, `params` included; the file is then written as version 4
    // iff some entry carries `params` (`newWorkflowRunFile`, coupling M66 → M26).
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
    // M66 `cghmo2ps`: a refusal that releases the lock without a loop hands it over.
    handOverLock(repoRoot, runId);
    throw err;
  }

  // ── 2.2.43 (M66 `yevhwzus`): one process step per key — no `await` until the lock is taken
  // or the entry and its dispatch index row are written. ──
  // The lock is taken (`null`) or the start is admitted to the queue (its entry) — or a refusal.
  function takeLockOrQueue(): DeferredWorkflowStart | null {
    // The run's live entry first, also of the head in dequeue that holds the lock. The holder is
    // told by the pair (project, run): run ids are unique within a project only, and two projects
    // may share the repository (brief §1.1).
    const holder = loopLockHolderOf(repoRoot!);
    const liveEntry = deps.queue?.store.liveEntryOf(project.projectId, runId) ?? null;
    const headInDequeue = headInDequeueOf(repoRoot!);
    // A head in dequeue is this run's when its entry is this run's live entry; the marker alone
    // (no project data) decides only without a queue store at hand.
    const isHeadInDequeue =
      headInDequeue !== null &&
      (deps.queue ? liveEntry?.id === headInDequeue.entryId : isLoopLockHeldBy(repoRoot!, project.projectId, runId));
    const holdsLock =
      isHeadInDequeue ||
      (headInDequeue === null || !deps.queue ? isLoopLockHeldBy(repoRoot!, project.projectId, runId) : false);
    if ((queue && liveEntry) || isHeadInDequeue) {
      // M66 `pr0fkjmd`: the refusal names the queued run and its place; no second entry is written.
      const ahead = liveEntry && deps.queue ? deps.queue.store.aheadOf(liveEntry) : null;
      throw new WorkflowStartRefusalError(
        'WORKFLOW_RUN_DEFERRED',
        WORKFLOW_REFUSALS.WORKFLOW_RUN_DEFERRED,
        ahead === null
          ? `Workflow run ${runId} is already queued.`
          : `Workflow run ${runId} is already queued (${ahead} ahead of it).`,
        { id: runId, ahead },
      );
    }
    // A run that holds the lock and has no live entry: never queued, there is nothing to resume.
    if (holdsLock) refuse('WORKFLOW_RUNNING', `Workflow run ${runId} is already running.`);
    if (isRepositoryBusy(repoRoot!, queue?.store ?? null)) {
      if (!queue || request.queue !== true) {
        refuse(
          'WORKFLOW_RUNNING',
          holder !== null
            ? 'A workflow run is already running in this repository.'
            : 'Workflow runs are queued in this repository: queue this start to run after them.',
        );
      }
      return queueStart(queue, project, request, { runId, start, existing, newRun });
    }
    // The loop lock of the repository: one loop per repository.
    if (!tryTakeLoopLock(repoRoot!, runId, project.projectId)) {
      refuse('WORKFLOW_RUNNING', 'A workflow run is already running in this repository.');
    }
    return null;
  }
}

/**
 * 2.2.43 (M66 `yevhwzus`, `be15nmos`): the entry at the end of the repository
 * queue — the store writes the payload before the entry — and then the dispatch
 * index row, synchronously, in the admission's process step. A new run of an
 * input without a file is a `start`; a run with a file a `resume`.
 */
function queueStart(
  queue: WorkflowStartQueueDeps,
  project: WorkflowStartProject,
  request: WorkflowStartRequest,
  at: {
    runId: string;
    start: 'new' | WorkflowStartKind;
    existing: WorkflowRunFile | null;
    newRun: { workflowProject: string } | null;
  },
): DeferredWorkflowStart {
  const kind: WorkflowRunQueueKind = at.existing ? 'resume' : 'start';
  const payload =
    request.kind === 'new'
      ? kind === 'start'
        ? {
            // The input as given: its kind comes from the description read at dequeue (M66 `m16l0uvt`).
            input: request.input,
            ...(request.settings !== undefined ? { settings: request.settings } : {}),
            draft: request.draft === true,
            releaseSha: request.releaseSha ?? null,
            createdBy: request.createdBy ?? 'user',
          }
        : { createdBy: request.createdBy ?? 'user' }
      : {
          answer: request.answer ?? null,
          answeredBy: request.answer !== undefined && request.answer !== null ? (request.answeredBy ?? 'user') : null,
          createdBy: request.answeredBy ?? 'user',
        };
  const entry = queue.store.admit({
    runProjectId: project.projectId,
    runId: at.runId,
    kind,
    workflowProjectId: kind === 'start' ? (at.newRun?.workflowProject ?? null) : null,
    payload,
  });
  const queued: DeferredWorkflowStart = {
    id: at.runId,
    entryId: entry.id,
    kind,
    start: at.start,
    deferred: { ahead: queue.store.aheadOf(entry) ?? 0 },
  };
  try {
    queue.onQueued?.(queued);
  } catch (err) {
    queue.store.remove(entry.id);
    throw err;
  }
  return queued;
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
