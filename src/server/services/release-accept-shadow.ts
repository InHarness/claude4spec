/**
 * 2.1.47 (M17 L2 `aae2vgem`, spec-operation `accept-shadow`) — accepting a
 * shadow: someone else's not-yet-accepted version of the projects of a
 * repository (a ref under `refs/runs/`) is merged into the master and ends as
 * new releases, in one step, on a human's command.
 *
 * 2.1.121 (M56 `aae2vgem`, `nk344dz5`, `nemiv2qh`): the subject is the
 * REPOSITORY. The acceptance creates a release in every project of
 * `releaseProjects` (the projects whose release-flag roots the shadow changes —
 * or the Remote Run's project as a stand-in without content changes), all
 * sharing the request's name and description, with ONE merge commit carrying
 * the markers of all of them and ONE push after it. A project the shadow
 * changes without being in `releaseProjects` (e.g. only its plans or patches)
 * gets the versions of its files from the reaction chains, without a release.
 *
 * The life cycle (`nk344dz5`):
 *   1. validation of the request, the name and the description, before
 *      anything touches the repository (`hybasevj`) — the name's uniqueness in
 *      every release project under their mutexes, before the lock;
 *   2. the release mutexes of every project of `releaseProjects` (read off the
 *      previewed tip), in the fixed order, waiting; then the repository lock
 *      (refuses `busy`), all held to the end of the sequence (`g4rsukyw`, M28
 *      `ezudoqef`);
 *   3. the guards under the lock, in the fixed order of `rnwev4kg`:
 *      `GIT_UNAVAILABLE`, `ACCEPT_NO_BRANCH`, `ACCEPT_TARGET_NOT_CURRENT`,
 *      `SHADOW_NOT_FOUND`, `ACCEPT_SUPERSEDED`, `ACCEPT_PROJECT_NOT_READY` (the
 *      context of a project the shadow changes is not ready — its capture
 *      needs it), `ACCEPT_NO_RELEASE_PROJECT` (empty `releaseProjects`),
 *      `ACCEPT_STALE`, `ACCEPT_DIRTY` (the strict pending-changes test: the set
 *      A — the release-flag and `releases` roots of the release projects —
 *      whole, the set C = R minus A on the paths colliding with the shadow's),
 *      `ACCEPT_OUTSIDE_PROJECTS` (`outsideProjectFiles`, outside the set R),
 *      `ACCEPT_RELEASES_IN_SHADOW`, `ACCEPT_CONFLICTS`. An agent turn running in
 *      any project the shadow changes is `ACCEPT_BUSY`;
 *   4. in every touched project, on its current context instance: the
 *      labelling of the shadow paths with the server's origin (M40
 *      `j37qjvvh`) and their suppression for the operation (`c38qf5p5`,
 *      `spu71m1a`); the high-water mark of the page versions in each one's
 *      database (`qi04ao7g`);
 *   5. the merge into the index of the tip SHA from the preview (M28
 *      `es9w55mr`), handed the `changedPaths` of step 3 — never re-derived;
 *   6. the in-band capture of the merged paths, per project, on that project's
 *      runtime and entity index — no rebuild of a context (`mghvzn0w`);
 *   7. the releases, through the multi-project acceptance variant (M17
 *      `wh8x023p`) — the commit of its first transaction is the point of no
 *      return;
 *   8. their commit under the held lock — ONE merge commit with two parents,
 *      staging the `releases` roots of every release project (M28 `aqys9dje`,
 *      `hx3ecmcl`).
 *
 * 2.1.91 (M17 w6cocvik / g4rsukyw, M28 ezudoqef): the push of the merge
 * commit does not belong to the sequence — it starts after the repository
 * lock and the release mutexes are released, once; its result is the
 * answer's `gitPush`.
 *
 * The sequence never writes the pending files of the set C that collide with
 * no shadow path: on success the staging set of step 8 takes them into the
 * merge commit; on a failure they survive the rollback untouched.
 *
 * A failure after the merge and before the point of no return runs the
 * ROLLBACK: the merge is aborted, the chains of the reverted paths run in
 * their projects, and the unreleased page versions the operation wrote for the
 * shadow's paths are deleted in the database of every touched project — the
 * repository and the version logs are back to their state before the call. A
 * rollback that cannot abort leaves the merge open for repair
 * (`ACCEPT_ABORT_FAILED`). A failed merge commit after the point of no return
 * is an ordinary git sync result (`gitSync.status: 'error'`,
 * `recovery.kind: 'merge-open'`). A failure after the transactions committed
 * (`AcceptedReleaseCommittedError`) rolls nothing back: the merge commit lands
 * and the failure is reported; a later project's failed commit
 * (`AcceptedReleasesPartialError`) leaves the merge open.
 *
 * `git:status-changed` goes out after the acceptance (the merge commit emits
 * `headChanged: true` itself) and after a rollback (`headChanged: false`); no
 * project context is rebuilt — the clients reload the route.
 */

import nodeFs from 'node:fs';
import type Database from 'better-sqlite3';
import type { AcceptedShadow, ShadowAcceptRequest } from '../../shared/entities.js';
import type { GitCommitResult, GitConflictFile, GitErrorRecovery, GitPushResult } from '../../shared/git.js';
import { readConfig } from '../config.js';
import type { WatchEventKind } from '../fs/watcher.js';
import type { SnapshotData } from '../serialization/types.js';
import type { GitHeldRepo, GitLockHandle, GitService } from './git.js';
import {
  exemptRecordDirs,
  gitUnavailable,
  shadowContentFlags,
  shadowPathOwner,
  type ShadowDiffScope,
} from './release-shadow-diff.js';
import { isPathWithin } from '../workspace/registry.js';
import { DomainError } from './tags.js';

/** One entity version the shadow brings — written by the release transaction (`mghvzn0w`). */
export interface ShadowEntityVersion {
  type: string;
  slug: string;
  op: 'create' | 'update' | 'delete';
  /** The snapshot after the chain; for `delete` the state before it (the tombstone keeps the last-known data). */
  data: SnapshotData;
  /** The type's payload version at capture time. */
  serializerVersion: string | null;
}

/** The two internal options of the acceptance variant of `createRelease` — no channel takes them from a caller. */
export interface AcceptReleaseVariant {
  acceptedShadow: AcceptedShadow;
  shadowEntityVersions: ShadowEntityVersion[];
}

/**
 * What the acceptance needs from the file-watch runtime of ONE project (M40):
 * the operation suppression, the in-band chain of one path, the
 * `file_version` keys of a path and the labelling of paths with the server's
 * origin. Wired by the project context, on its current instance.
 */
export interface AcceptShadowRuntime {
  /** Suppress every event of these ABSOLUTE paths until `release()` (M40 `c38qf5p5`). */
  suppressOperation(absPaths: readonly string[]): { release(): void };
  /** Run the reaction chain of one ABSOLUTE path in-band, as the agent's write; rejects when the chain failed. */
  runChain(absPath: string, event: WatchEventKind): Promise<void>;
  /**
   * The `(rootId, relPath)` keys `file_version` files this ABSOLUTE path under —
   * a page root's id, or a chat artifact root's (`plans`/`briefs`/`patches`);
   * none outside the roots.
   */
  pageKeys(absPath: string): Array<{ rootId: string; relPath: string }>;
  /**
   * 2.1.121 (M56 `spu71m1a`, M40 `j37qjvvh`): label these ABSOLUTE paths of
   * this project as caused by the server (actor `agent`), before the merge
   * rewrites them — the echo arriving after the suppression and the grace
   * period carries `origin: 'server'`, so no UI shows the "changed externally"
   * dialog. Optional: unwired, nothing is labelled.
   */
  markOrigin?(absPaths: readonly string[]): void;
}

/** The entity side of the capture — the index (M29) as the chain left it. */
export interface AcceptShadowEntities {
  /** The entity an ABSOLUTE path is the file of (`<entities root>/<type>/<slug>.json`), or `null`. */
  locate(absPath: string): { type: string; slug: string } | null;
  /** The snapshot of the entity's index row, `null` when the index has none. */
  snapshot(type: string, slug: string): SnapshotData | null;
  /** Is `snapshot` the content of the entity's latest (non-delete) version already? */
  unchanged(type: string, slug: string, snapshot: SnapshotData): boolean;
  payloadVersion(type: string): string | null;
}

/**
 * 2.1.121 (M56 `mghvzn0w`, `qi04ao7g`): one BUILT project of the repository,
 * as the acceptance drives it — its database (the high-water mark and the
 * rollback's clean-up), its file-watch runtime and entity index (the capture),
 * and whether an agent turn runs in it (`ACCEPT_BUSY`).
 */
export interface AcceptShadowProject {
  projectId: string;
  db: Database.Database;
  runtime: AcceptShadowRuntime;
  entities: AcceptShadowEntities;
  agentTurnActive(): boolean;
}

/** One release of the acceptance, with its project. */
export interface AcceptedProjectRelease<R> {
  projectId: string;
  projectName: string;
  release: R;
}

/** `R` — the release the acceptance variant returns per project. */
export interface AcceptShadowDeps<R extends { name: string; description: string }> {
  /** The directory of the project running the operation — its configuration gives the commit target. */
  cwd: string;
  git: Pick<
    GitService,
    | 'tryWithRepoLock'
    | 'agentTurnActive'
    | 'mergePrimitiveRoot'
    | 'resolveShadow'
    | 'pendingChanges'
    | 'shadowChangedPaths'
    | 'diffRefs'
    | 'mergeTree'
    | 'mergeIntoIndex'
    | 'abortMerge'
    | 'commitOnRelease'
    | 'workspaceHomePath'
    | 'showFile'
    | 'commitBySubjectPrefix'
    | 'treeEntrySha'
    | 'notifyStatusChanged'
  >;
  /** The roots of the repository's projects (the set R) — read once under the lock. */
  scope: () => ShadowDiffScope;
  /** Step 1 — the validation of the name and the description that needs no project (trimmed, not reserved, the description's length). */
  validate(name: string, description: string): { name: string; description: string };
  /** Step 1 — `createRelease`'s validation of the name in each of the projects `projectIds` (its uniqueness); throws its refusal. */
  validateIn(projectIds: readonly string[], name: string, description: string): void;
  /** The BUILT projects of the repository, read per call. */
  projects: () => ReadonlyArray<AcceptShadowProject>;
  /**
   * The ids of the workspace's projects whose directory holds one of these
   * ABSOLUTE paths and whose context is not ready (queued, building, failed,
   * needing activation) — `ACCEPT_PROJECT_NOT_READY` (M31 `m31ctx001`).
   */
  notReady(absPaths: readonly string[]): string[];
  /**
   * 2.1.121 (M17 `g4rsukyw`): the release mutexes of the projects
   * `projectIds`, taken in the fixed order (ascending by the project
   * directory's path), each waiting, all before `fn` takes the repository lock.
   */
  withReleaseMutexes<T>(projectIds: readonly string[], fn: () => Promise<T>): Promise<T>;
  /**
   * 2.1.121 (M17 `wh8x023p`) — step 7: the multi-project acceptance variant,
   * the releases of `projects` (each with its shadow entity versions) under
   * one `acceptedShadow`, answered in the mutex order. Throws as the variant
   * does — before the point of no return everything is undone; after it
   * `AcceptedReleasesPartialError` or `AcceptedReleaseCommittedError`.
   */
  createReleases(
    input: { name: string; description: string },
    acceptedShadow: AcceptedShadow,
    projects: ReadonlyArray<{ projectId: string; shadowEntityVersions: ShadowEntityVersion[] }>,
  ): Array<{ projectId: string; release: R }>;
}

/**
 * Thrown by the acceptance variant of `createRelease` when a step AFTER its
 * transactions committed fails (reading a release back). The point of no
 * return is behind: the releases, their files and their versions stay, and the
 * acceptance lands its merge commit instead of rolling back.
 */
export class AcceptedReleaseCommittedError extends Error {
  /**
   * The merge commit's result, set once the acceptance has landed it. The
   * error answer carries it (`error.gitSync`, `routes/errors.ts`): a client
   * reads from it, as from a success, whether its own operation moved HEAD.
   */
  gitSync?: GitCommitResult | null;

  constructor(
    readonly release: { name: string; description: string },
    cause: unknown,
  ) {
    super(
      `The release '${release.name}' was created, but reading it back failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'AcceptedReleaseCommittedError';
  }
}

/**
 * 2.1.121 (M17 `wh8x023p`): thrown by the multi-project acceptance variant
 * when the commit of a LATER project's transaction fails after the first one
 * committed (a refusal while the transactions run rolls them all back). The
 * point of no return is behind: the committed releases and every project's
 * release file stay, and the merge stays open — like a failed release commit.
 */
export class AcceptedReleasesPartialError extends Error {
  constructor(
    readonly committed: ReadonlyArray<{ name: string; description: string }>,
    readonly failed: { name: string; description: string },
    cause: unknown,
  ) {
    super(
      `The release${committed.length === 1 ? '' : 's'} ${committed.map((r) => `'${r.name}'`).join(', ')} ${committed.length === 1 ? 'was' : 'were'} created, but the transaction of the release '${failed.name}' failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'AcceptedReleasesPartialError';
  }
}

/** A refusal or failure of the acceptance with its code (409/500 from the code table). */
function refuse(
  code: string,
  message: string,
  extra?: { details?: string[] | GitConflictFile[]; recovery?: GitErrorRecovery },
): DomainError {
  const err = new DomainError(code, message);
  if (extra?.details) Object.assign(err, { details: extra.details });
  if (extra?.recovery) Object.assign(err, { recovery: extra.recovery });
  return err;
}

/**
 * 2.1.98 (M56 1v6myis5): `ACCEPT_CONFLICTS` — `details` carries the conflicted
 * files in the trial-merge shape `{ path, kind, versions }` (M28 ng0h4t5o),
 * from the trial merge or from the real one; no bare list of paths.
 */
const conflicts = (files: GitConflictFile[]): DomainError =>
  refuse('ACCEPT_CONFLICTS', `The shadow conflicts with the master (${files.map((f) => f.path).join(', ')}).`, {
    details: files,
  });

const busy = (): DomainError =>
  refuse('ACCEPT_BUSY', 'A git operation or an agent turn is running — try accepting the shadow again in a moment.');

const stale = (): DomainError =>
  refuse('ACCEPT_STALE', 'The shadow or the master moved since the preview was computed — refresh the preview and accept again.');

/** `ACCEPT_DIRTY` — from the strict pending-changes test, or from git refusing to start the merge. */
const dirty = (paths: string[]): DomainError =>
  refuse(
    'ACCEPT_DIRTY',
    `There are pending changes that collide with the merge (${paths.join(', ')}) — commit or discard them before accepting a shadow.`,
    { details: paths },
  );

/**
 * 2.1.121 (M56 L13 sets A and C) — the pathspecs of the strict pending-changes
 * test: the set A whole (the release-flag roots and the `releases` roots of the
 * release projects), and of the set C = R minus A only the shadow's own paths,
 * as single-path pathspecs — a pending path there blocks only when it collides
 * with one of them.
 */
function pendingPathspecs(
  scope: ShadowDiffScope,
  releaseIds: ReadonlySet<string>,
  changedPaths: readonly string[],
): string[] {
  const whole = [
    ...new Set(
      scope.projects
        .filter((p) => releaseIds.has(p.projectId))
        .flatMap((p) => p.roots.filter((r) => r.release || r.kind === 'releases').map((r) => r.dir)),
    ),
  ];
  const colliding = changedPaths.filter(
    (abs) => !whole.some((dir) => isPathWithin(dir, abs)) && shadowPathOwner(scope.projects, abs) !== null,
  );
  return [...whole, ...colliding];
}

/**
 * 2.1.121 (M17 `g4rsukyw`, M56 `nk344dz5` step 2): the projects whose release
 * mutexes the acceptance takes — `releaseProjects`, read BEFORE the repository
 * lock (the mutexes come first) off the previewed tip. Read-only; any failure
 * reads as none, and the guards under the lock then answer for the shadow.
 * Under the lock the set is read again; a project outside the one read here
 * is `ACCEPT_STALE` (`sequence`).
 */
async function releaseProjectsToLock<R extends { name: string; description: string }>(
  deps: AcceptShadowDeps<R>,
  request: ShadowAcceptRequest,
): Promise<string[]> {
  try {
    const gate = await deps.git.mergePrimitiveRoot();
    if ('refusal' in gate) return [];
    const repo = { detected: true, rootPath: gate.root };
    const shadow = await deps.git.resolveShadow(request.ref, repo, { supersession: true });
    if (!shadow || shadow.tipSha !== request.expectedTipSha) return [];
    const flags = await shadowContentFlags(deps.git, shadow, deps.scope(), gate.root);
    return flags.releaseProjects.map((p) => p.projectId);
  } catch (err) {
    console.warn('[accept-shadow] reading the release projects of the shadow failed:', (err as Error).message);
    return [];
  }
}

/** `VALIDATION` unless the body carries the shadow id and both preview SHAs as non-empty strings. */
export function parseShadowAcceptRequest(body: unknown): ShadowAcceptRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const key of ['ref', 'expectedTipSha', 'expectedHeadSha'] as const) {
    if (typeof b[key] !== 'string' || (b[key] as string).length === 0) {
      throw new DomainError('VALIDATION', `'${key}' is required: a non-empty string from the shadow preview.`);
    }
  }
  return {
    repoRoot: typeof b.repoRoot === 'string' ? b.repoRoot : '',
    ref: b.ref as string,
    expectedTipSha: b.expectedTipSha as string,
    expectedHeadSha: b.expectedHeadSha as string,
    name: typeof b.name === 'string' ? b.name : '',
    description: typeof b.description === 'string' ? b.description : '',
  };
}

/**
 * The git results riding the acceptance's answer (dto `shadow-accept-response`):
 * the ONE merge commit in `gitSync`, the ONE push of that commit in `gitPush`.
 * The sequence answers `gitPush: null`; the acceptance's channel runs
 * `pushOnRelease(gitSync)` after it, outside the release mutexes and with the
 * repository lock taken anew (waiting).
 */
export type AcceptedShadowGitResults = { gitSync: GitCommitResult | null; gitPush: GitPushResult | null };

/** What the acceptance resolves to: the releases per project (never empty) and the git results. */
export type AcceptedShadowResult<R> = { releases: Array<AcceptedProjectRelease<R>> } & AcceptedShadowGitResults;

/**
 * Accept the shadow named by `body.ref`. Resolves to the releases per project
 * (in the mutex order), `gitSync`, and `gitPush: null` — the sequence never
 * pushes; throws the refusals and failures of the record as `DomainError`s.
 */
export async function acceptShadow<R extends { name: string; description: string }>(
  deps: AcceptShadowDeps<R>,
  body: unknown,
): Promise<AcceptedShadowResult<R>> {
  const request = parseShadowAcceptRequest(body);
  // 1. Validation — before the mutexes, the lock and the repository.
  const { name, description } = deps.validate(request.name, request.description);

  // 2. The release mutexes of the release projects (wait), then the repository lock (refuses).
  const lockedProjects = await releaseProjectsToLock(deps, request);
  return deps.withReleaseMutexes(lockedProjects, async () => {
    // The name in every release project — under its mutex, before the lock.
    deps.validateIn(lockedProjects, name, description);
    const run = await deps.git.tryWithRepoLock((lock) =>
      sequence(deps, request, { name, description }, lock, new Set(lockedProjects)),
    );
    if (run === null) throw busy();
    return run;
  });
}

/** One touched project of the sequence: its BUILT project and the shadow paths it owns. */
interface Participant {
  project: AcceptShadowProject;
  paths: string[];
}

async function sequence<R extends { name: string; description: string }>(
  deps: AcceptShadowDeps<R>,
  request: ShadowAcceptRequest,
  input: { name: string; description: string },
  lock: GitLockHandle,
  lockedProjects: ReadonlySet<string>,
): Promise<AcceptedShadowResult<R>> {
  const { git } = deps;
  // An agent turn running at the moment of the call is a refusal, not a wait.
  if (git.agentTurnActive()) throw busy();

  // 3. The guards under the lock, in the record's fixed order.
  const gate = await git.mergePrimitiveRoot();
  if ('refusal' in gate) {
    if (gate.refusal.status === 'no-branch') {
      throw refuse('ACCEPT_NO_BRANCH', 'HEAD is not on a named branch — check out a branch before accepting a shadow.');
    }
    throw gitUnavailable();
  }
  const repo = { detected: true, rootPath: gate.root };
  // The gate was read under the held lock: root and branch cannot change until
  // the end of the sequence, so the primitives take it instead of re-reading it.
  const held: GitHeldRepo = { root: gate.root, lock };
  if (readConfig(deps.cwd).git.commitTarget.mode !== 'current') {
    throw refuse(
      'ACCEPT_TARGET_NOT_CURRENT',
      'The merge commit of an acceptance lands on the current branch only — set the release commit target to the current branch.',
    );
  }
  // 2.1.68: with the supersession (M28 `dadc3w49`) — only the end of a chain is accepted.
  const shadow = await git.resolveShadow(request.ref, repo, { supersession: true });
  if (!shadow) {
    throw new DomainError(
      'SHADOW_NOT_FOUND',
      `No shadow '${request.ref}' to accept: the ref does not exist under refs/runs/, has no common ancestor with HEAD, or is already contained in HEAD (accepted).`,
      'List the shadows with GET /api/git/shadows.',
    );
  }
  if (shadow.supersededBy && shadow.supersededBy.length > 0) {
    throw refuse(
      'ACCEPT_SUPERSEDED',
      `The shadow '${shadow.id}' is superseded by ${shadow.supersededBy.join(', ')} — accept the end of the chain.`,
      { details: shadow.supersededBy },
    );
  }

  // The paths the shadow changes, and the content flags of the comparison over them.
  const changedPaths = await git.shadowChangedPaths(shadow.baseSha, shadow.tipSha, repo);
  if (!changedPaths) {
    throw new Error('Accepting the shadow failed: the pending-changes test failed (the files of the shadow could not be read).');
  }
  const scope = deps.scope();
  const flags = await shadowContentFlags(git, shadow, scope, gate.root);
  // 2.1.64/2.1.68 (`arybnj78`, `cd3mxjn7`): the record directories of the own
  // Run and its ancestors lie in no root: the merge commit brings them in, without capture.
  const exemptDirs = await exemptRecordDirs(git, shadow, scope.workspaceHome, repo);
  const exempt = (abs: string): boolean => exemptDirs.some((dir) => isPathWithin(dir, abs));

  // The shadow paths of each project of R (the deepest root holding the path).
  const owned = new Map<string, string[]>();
  const unowned: string[] = [];
  for (const abs of changedPaths) {
    if (exempt(abs)) continue;
    const owner = shadowPathOwner(scope.projects, abs);
    if (!owner) {
      unowned.push(abs);
      continue;
    }
    const list = owned.get(owner.project.projectId);
    if (list) list.push(abs);
    else owned.set(owner.project.projectId, [abs]);
  }
  const built = new Map(deps.projects().map((p) => [p.projectId, p]));
  const releaseIds = new Set(flags.releaseProjects.map((p) => p.projectId));

  // An agent turn in any project the shadow changes — the same refusal as this project's.
  for (const projectId of owned.keys()) {
    if (built.get(projectId)?.agentTurnActive()) throw busy();
  }

  // `ACCEPT_PROJECT_NOT_READY` (`1v6myis5`): the capture and the reaction chain
  // of every touched project need its context — before anything touches the repository.
  const notReady = new Set(deps.notReady(unowned));
  for (const projectId of [...owned.keys(), ...releaseIds]) {
    if (!built.has(projectId)) notReady.add(projectId);
  }
  if (notReady.size > 0) {
    const ids = [...notReady].sort();
    throw refuse(
      'ACCEPT_PROJECT_NOT_READY',
      `The context of ${ids.length === 1 ? 'the project' : 'the projects'} ${ids.map((id) => `'${id}'`).join(', ')} the shadow changes is not ready — open ${ids.length === 1 ? 'it' : 'them'} and accept again once ready.`,
      { details: ids },
    );
  }
  if (flags.releaseProjects.length === 0) {
    throw refuse(
      'ACCEPT_NO_RELEASE_PROJECT',
      'The shadow changes no release-flag root of a project of the repository and carries no readable record of its own Remote Run — there is no project to release in.',
    );
  }

  if (shadow.tipSha !== request.expectedTipSha || shadow.headSha !== request.expectedHeadSha) throw stale();
  // The mutexes were taken off the preview; a release project beyond them means
  // the shadow is not the previewed one any more.
  for (const projectId of releaseIds) {
    if (!lockedProjects.has(projectId)) throw stale();
  }

  const pending = await git.pendingChanges(pendingPathspecs(scope, releaseIds, changedPaths), held);
  if (pending.status === 'dirty') throw dirty(pending.paths);
  if (pending.status === 'busy') throw busy();
  if (pending.status !== 'clean') {
    throw new Error(`Accepting the shadow failed: the pending-changes test failed (${pending.status === 'error' ? pending.message : pending.status}).`);
  }
  if (flags.outsideProjectFiles.length > 0) {
    throw refuse(
      'ACCEPT_OUTSIDE_PROJECTS',
      `The shadow changes files outside the roots of the repository's projects (${flags.outsideProjectFiles.join(', ')}).`,
      { details: flags.outsideProjectFiles },
    );
  }
  if (flags.touchesReleases) {
    throw refuse('ACCEPT_RELEASES_IN_SHADOW', 'The shadow changes a releases root — a release file is never accepted from a shadow.');
  }
  const trial = await git.mergeTree(shadow.headSha, shadow.tipSha, repo);
  if (trial?.status === 'conflicts') throw conflicts(trial.files);
  if (!trial || trial.status === 'error') throw new Error('Accepting the shadow failed: the trial merge failed.');

  // The touched projects, each with the shadow paths it owns; the release
  // projects without a changed path (the stand-in) take part with none.
  const participants: Participant[] = [];
  for (const projectId of new Set([...owned.keys(), ...releaseIds])) {
    participants.push({ project: built.get(projectId)!, paths: owned.get(projectId) ?? [] });
  }
  // Their `releases` roots — staged into the merge commit.
  const releasesDirs = scope.projects
    .filter((p) => releaseIds.has(p.projectId))
    .flatMap((p) => p.roots.filter((r) => r.kind === 'releases').map((r) => r.dir));

  // 4. The labelling and the suppression of the shadow paths in every touched
  // project, on its current context instance; the high-water marks.
  const suppressions: Array<{ release(): void }> = [];
  for (const p of participants) {
    if (p.paths.length === 0) continue;
    p.project.runtime.markOrigin?.(p.paths);
    suppressions.push(p.project.runtime.suppressOperation(p.paths));
  }
  try {
    const marks = new Map(
      participants.map((p) => [
        p.project.projectId,
        (p.project.db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM file_version`).get() as { id: number }).id,
      ]),
    );
    const existedBefore = new Map(participants.flatMap((p) => p.paths.map((abs) => [abs, nodeFs.existsSync(abs)] as const)));

    // 5. The merge into the index of the PREVIEWED tip SHA.
    const merged = await git.mergeIntoIndex(request.expectedTipSha, changedPaths, held);
    if (merged.status === 'dirty') throw dirty(merged.paths);
    if (merged.status === 'conflicts') {
      // The real merge conflicted; the primitive aborted it.
      throw conflicts(merged.files);
    }
    if (merged.status === 'error' && merged.recovery) {
      git.notifyStatusChanged(false);
      throw refuse('ACCEPT_ABORT_FAILED', `Accepting the shadow failed and its merge could not be undone: ${merged.message}`, {
        recovery: merged.recovery,
      });
    }
    if (merged.status !== 'merged') {
      throw refuse(
        'ACCEPT_FAILED',
        `Accepting the shadow failed: the merge did not run (${merged.status === 'error' ? merged.message : merged.status}).`,
      );
    }
    const paths = merged.changedPaths;
    const pathsOf = (p: Participant): string[] => paths.filter((abs) => p.paths.includes(abs));

    let created: Array<{ projectId: string; release: R }>;
    try {
      // 6. Capture of the merged paths, in-band, per project.
      const versions = new Map<string, ShadowEntityVersion[]>();
      for (const p of participants) {
        versions.set(p.project.projectId, await captureMerged(p.project, pathsOf(p), existedBefore));
      }
      // 7. The releases — the multi-project variant; its first commit is the point of no return.
      // A touched project outside `releaseProjects` keeps its file versions unreleased.
      created = deps.createReleases(
        input,
        { id: shadow.id, tipSha: request.expectedTipSha },
        flags.releaseProjects.map((p) => ({ projectId: p.projectId, shadowEntityVersions: versions.get(p.projectId) ?? [] })),
      );
    } catch (err) {
      if (err instanceof AcceptedReleaseCommittedError) {
        // Past the point of no return: no rollback — the releases exist, their
        // merge commit lands; the failure to read one back is reported.
        const gitSync = await git.commitOnRelease(input, lock, { alsoStage: releasesDirs });
        if (gitSync?.status !== 'committed') git.notifyStatusChanged(false);
        err.gitSync = gitSync;
        throw err;
      }
      if (err instanceof AcceptedReleasesPartialError) {
        // Past the point of no return as well: no rollback — the merge stays
        // open, as after a failed release commit (M17 `wh8x023p`).
        git.notifyStatusChanged(false);
        throw err;
      }
      await rollback(git, participants.map((p) => ({ project: p.project, paths: pathsOf(p) })), paths, marks, held);
      throw refuse('ACCEPT_FAILED', `Accepting the shadow failed and was rolled back: ${(err as Error).message}`);
    }

    // 8. The ONE merge commit under the held lock, with the release files of
    // every release project. A failure here is a git sync result
    // (`merge-open`), not a failure of the operation: the releases exist.
    const gitSync = await git.commitOnRelease(input, lock, { alsoStage: releasesDirs });
    if (gitSync?.status !== 'committed') git.notifyStatusChanged(false);
    const names = new Map(flags.releaseProjects.map((p) => [p.projectId, p.projectName]));
    // No push inside the sequence (M28 ezudoqef): it is released first.
    return {
      releases: created.map((c) => ({ projectId: c.projectId, projectName: names.get(c.projectId) ?? c.projectId, release: c.release })),
      gitSync,
      gitPush: null,
    };
  } finally {
    // Lifted only after the rollback's clean-up, so a late watcher event cannot
    // write an empty deletion row for a page the shadow added.
    for (const s of suppressions) s.release();
  }
}

/**
 * Step 6 (`mghvzn0w`): the chain of every merged path of one project, as the
 * agent's write (`changed_by = 'agent'`); the page versions — and, 2.1.102,
 * the chat artifacts' versions, on the axis of their kind — are written by the
 * chains' capture, the entity versions are returned for the release
 * transaction of that project.
 */
async function captureMerged(
  project: Pick<AcceptShadowProject, 'runtime' | 'entities'>,
  paths: readonly string[],
  existedBefore: ReadonlyMap<string, boolean>,
): Promise<ShadowEntityVersion[]> {
  const entityPaths = paths.flatMap((abs) => {
    const entity = project.entities.locate(abs);
    return entity ? [{ abs, ...entity }] : [];
  });
  // A deleted entity's state "before" — read from the index BEFORE the chain removes its row.
  const before = new Map(entityPaths.map((e) => [e.abs, project.entities.snapshot(e.type, e.slug)]));

  for (const abs of paths) {
    const present = nodeFs.existsSync(abs);
    const event: WatchEventKind = !present ? 'unlink' : existedBefore.get(abs) ? 'change' : 'add';
    await project.runtime.runChain(abs, event);
  }

  const versions: ShadowEntityVersion[] = [];
  for (const e of entityPaths) {
    const prior = before.get(e.abs) ?? null;
    const serializerVersion = project.entities.payloadVersion(e.type);
    if (!nodeFs.existsSync(e.abs)) {
      if (prior) versions.push({ type: e.type, slug: e.slug, op: 'delete', data: prior, serializerVersion });
      continue;
    }
    const after = project.entities.snapshot(e.type, e.slug);
    if (!after) throw new Error(`the entity ${e.type}/${e.slug} is not in the index after its reaction chain`);
    if (prior && project.entities.unchanged(e.type, e.slug, after)) continue;
    versions.push({ type: e.type, slug: e.slug, op: prior ? 'update' : 'create', data: after, serializerVersion });
  }
  return versions;
}

/**
 * The rollback (`qi04ao7g`): abort the merge, run the chains of the reverted
 * paths in their projects, then delete in each touched project's database the
 * unreleased page versions above its high-water mark — only for its merged
 * paths — so the last row of each path is the version from before the call
 * again. Entities need no clean-up: their rows are written only by the release
 * transactions.
 */
async function rollback(
  git: Pick<GitService, 'abortMerge' | 'notifyStatusChanged'>,
  projects: ReadonlyArray<{ project: AcceptShadowProject; paths: readonly string[] }>,
  paths: readonly string[],
  marks: ReadonlyMap<string, number>,
  held: GitHeldRepo,
): Promise<void> {
  // The abort stages and restores every merged path, the record directories included.
  const aborted = await git.abortMerge([...paths], held);
  if (aborted.status !== 'aborted') {
    git.notifyStatusChanged(false);
    throw refuse(
      'ACCEPT_ABORT_FAILED',
      `Accepting the shadow failed and its merge could not be undone${aborted.status === 'error' ? `: ${aborted.message}` : ''}.`,
      aborted.status === 'error' ? { recovery: aborted.recovery } : undefined,
    );
  }
  for (const { project, paths: own } of projects) {
    for (const abs of own) {
      try {
        await project.runtime.runChain(abs, nodeFs.existsSync(abs) ? 'change' : 'unlink');
      } catch (err) {
        console.warn(`[accept-shadow] rollback chain of ${abs} (project ${project.projectId}) failed:`, (err as Error).message);
      }
    }
    const mark = marks.get(project.projectId) ?? 0;
    const remove = project.db.prepare(
      `DELETE FROM file_version WHERE release_id IS NULL AND id > ? AND rootId = ? AND path = ?`,
    );
    project.db.transaction(() => {
      for (const abs of own) {
        for (const key of project.runtime.pageKeys(abs)) remove.run(mark, key.rootId, key.relPath);
      }
    })();
  }
  git.notifyStatusChanged(false);
}
