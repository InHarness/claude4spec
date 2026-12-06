/**
 * 2.1.47 (M17 L2 `aae2vgem`, spec-operation `accept-shadow`) — accepting a
 * shadow: someone else's not-yet-accepted version of the specification (a ref
 * under `refs/runs/`) is merged into the master and ends as a new release, in
 * one step, on a human's command from the releases screen.
 *
 * The life cycle (`nk344dz5`):
 *   1. validation of the name and the description, before anything touches the
 *      repository (`hybasevj`);
 *   2. the release mutex (waits), then the repository lock (refuses `busy`),
 *      both held to the end of the sequence (`g4rsukyw`, M28 `ezudoqef`);
 *   3. the guards under the lock, in a fixed order (`rnwev4kg`; 2.1.68: a
 *      superseded shadow — not the end of its continuation chain — is
 *      `ACCEPT_SUPERSEDED` right after it is addressed): after the
 *      SHA guard the paths the shadow changes (`changedPaths`, base → tip of
 *      the preview) are read once; the strict pending-changes test checks the
 *      release content (the release-flag roots + `releases`) whole and the
 *      other registry roots (`plans`, `briefs`, `patches`, `skills`) only on
 *      the paths colliding with `changedPaths` (2.1.52) — 2.1.110: as also the
 *      plans roots of the set E of a Run shadow, other projects' included
 *      (`runPlanRoots`); the content guards exempt the added and modified
 *      plan files of E (`runPlanFiles`, M56 `qiujabss`), while a deletion, a
 *      move, a change of `applied`, a page or an entity of another project
 *      stays `ACCEPT_OUTSIDE_SPEC`;
 *   4. suppression of the shadow paths' events for the operation (M40) and the
 *      high-water mark of the page versions (`qi04ao7g`) — 2.1.110: the plan
 *      files of the set E of ANOTHER project are not suppressed but labelled
 *      with `markOrigin` on that project's context (`spu71m1a`): they are no
 *      paths of this project's capture, their chain runs there from the
 *      watcher, and the merge commit of step 8 brings them in;
 *   5. the merge into the index of the tip SHA from the preview (M28 `es9w55mr`),
 *      handed the `changedPaths` of step 3 — never re-derived;
 *   6. the in-band capture of the merged paths — no rebuild of the project
 *      context (`mghvzn0w`, M31 `hp1z8pox`). 2.1.102: the chat artifacts
 *      (plans, briefs, patches — M36) pass through the same path chain as the
 *      pages; their version is written on the axis of their kind (M17
 *      `cgtacwtx`), so a shadow that changed only an artifact's header adds no
 *      row to its history (`FileVersionService.recordVersion`);
 *   7. the release, through the acceptance variant of `createRelease`
 *      (file → cache → transaction, `wh8x023p`);
 *   8. its commit under the held lock — a merge commit with two parents; it
 *      carries the whole merge index, 2.1.110 (M28 `hx3ecmcl`) the plan files
 *      the acceptance exempted included, also those of other projects.
 *
 * 2.1.121 (M17 `wh8x023p`, `g4rsukyw`): a shadow changing the release-flag
 * roots of OTHER projects of the repository (`peers`) is accepted in all of
 * them: their mutexes are taken with this project's, in the fixed order,
 * before the lock (the set read off the preview, re-read under the lock —
 * a project beyond it is `ACCEPT_STALE`); their paths are checked whole by the
 * pending-changes test, exempted from `outsideSpecFiles`, suppressed and
 * captured on their own runtimes; step 7 is the multi-project variant
 * (`createReleases`), and step 8 stages their `releases` roots, so every
 * release file lands in the one merge commit. A rollback cleans their version
 * log up on their side.
 *
 * 2.1.91 (M17 w6cocvik / g4rsukyw, M28 ezudoqef): the push of the merge
 * commit does not belong to the sequence — it starts after the repository
 * lock and the release mutex are released, takes the lock anew and waits for
 * it, as the push after a release commit; its result is the answer's
 * `gitPush`.
 *
 * The sequence never writes the pending files of the other registry roots
 * that collide with no shadow path: on success the staging set of step 8
 * takes them into the merge commit (outside every `release_diff` dimension of
 * the release); on a failure they survive the rollback untouched.
 *
 * The commit of the release transaction is the point of no return. A failure
 * after the merge and before it runs the ROLLBACK: the merge is aborted, the
 * chains of the reverted paths run, and the unreleased page versions the
 * operation wrote for the shadow's paths are deleted — the repository and the
 * version log are back to their state before the call (2.1.110 `qi04ao7g`: the
 * plan files of another project are restored in HEAD by the abort, labelled
 * again, and that project's watcher adds a version row there) — the shadow paths are
 * restored, the pending files outside them are left as they were. A rollback that cannot
 * abort leaves the merge open for repair (`ACCEPT_ABORT_FAILED`). A failed
 * merge commit after the point of no return is an ordinary git sync result
 * (`gitSync.status: 'error'`, `recovery.kind: 'merge-open'`), not a failure.
 * A failure after the transaction committed (reading the release back,
 * `AcceptedReleaseCommittedError`) rolls nothing back: the merge commit lands
 * and the failure is reported.
 *
 * `git:status-changed` goes out after the acceptance (the merge commit emits
 * `headChanged: true` itself) and after a rollback (`headChanged: false`); the
 * project context is never rebuilt — the clients reload the route.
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
  acceptanceFlags,
  chainEntryPlan,
  entryPlanPaths,
  exemptRecordDirs,
  gitUnavailable,
  runPlanFiles,
  runPlanRoots,
  type ShadowDiffScope,
  type ShadowPlanRoot,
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
 * What the acceptance needs from the file-watch runtime of its project (M40):
 * the operation suppression, the in-band chain of one path and the
 * `file_version` keys of a path. Wired by the project context.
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
   * 2.1.110 (M56 `spu71m1a`, M40 `j37qjvvh`): label these ABSOLUTE plan files
   * of the set E of ANOTHER project (`projectId`) with `markOrigin` on that
   * project's current context instance, before the merge rewrites them — their
   * chain then runs there from the `watcher` trigger. A project without a ready
   * context is skipped. Never rejects. Optional: unwired, nothing is labelled.
   */
  markPeerOrigin?(projectId: string, absPaths: readonly string[]): Promise<void>;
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
 * 2.1.121 (M17 `wh8x023p`, `g4rsukyw`): ANOTHER project of the repository the
 * acceptance may release in — the shadow changes a path in one of its
 * release-flag roots. Its own runtime and entity index capture those paths,
 * its own database holds their page versions, and its release is created by
 * the multi-project acceptance variant together with this project's.
 */
export interface AcceptShadowPeer {
  projectId: string;
  db: Database.Database;
  /** The ABSOLUTE, realpath'd dirs of the project's release-flag roots (its `releases` root excluded). */
  releaseDirs: readonly string[];
  /** The ABSOLUTE, realpath'd dir of the project's `releases` root — a shadow never changes it; the merge commit stages it. */
  releasesDir: string;
  runtime: AcceptShadowRuntime;
  entities: AcceptShadowEntities;
}

/** `R` — the release the acceptance variant of `createRelease` returns. */
export interface AcceptShadowDeps<R extends { name: string; description: string }> {
  db: Database.Database;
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
  runtime: AcceptShadowRuntime;
  entities: AcceptShadowEntities;
  /** The registry roots — the pathspecs of the pending-changes test and the content flags. */
  scope: () => ShadowDiffScope;
  /** Step 1 — `createRelease`'s validation of the name and the description; returns them trimmed. */
  validate(name: string, description: string): { name: string; description: string };
  /** The release mutex of the project (waits). */
  withReleaseMutex<T>(fn: () => Promise<T>): Promise<T>;
  /** Step 7 — the acceptance variant of `createRelease`; throws when the file, the cache or the transaction fails. */
  createRelease(input: { name: string; description: string }, variant: AcceptReleaseVariant): R;
  /**
   * 2.1.121: the other projects of the workspace the acceptance may release
   * in, read per call. Unwired: none — the acceptance is one project's.
   */
  peers?: () => ReadonlyArray<AcceptShadowPeer>;
  /**
   * 2.1.121 (M17 `g4rsukyw`): the release mutexes of this project and of the
   * projects `peerIds`, taken in the fixed order (ascending by the project
   * directory's path), each waiting, all before `fn` takes the repository lock.
   */
  withReleaseMutexes?<T>(peerIds: readonly string[], fn: () => Promise<T>): Promise<T>;
  /**
   * 2.1.121 (M17 `wh8x023p`) — step 7 for several projects: the multi-project
   * acceptance variant, this project's release and the releases of `peers`
   * (each with its shadow entity versions) under one `acceptedShadow`. Returns
   * this project's release. Throws as the variant does — before the point of
   * no return everything is undone; after it `AcceptedReleasesPartialError` or
   * `AcceptedReleaseCommittedError`.
   */
  createReleases?(
    input: { name: string; description: string },
    variant: AcceptReleaseVariant,
    peers: ReadonlyArray<{ projectId: string; shadowEntityVersions: ShadowEntityVersion[] }>,
  ): R;
}

/**
 * Thrown by the acceptance variant of `createRelease` when a step AFTER its
 * transaction committed fails (reading the release back). The point of no
 * return is behind: the release, its file and its versions stay, and the
 * acceptance lands its merge commit instead of rolling back.
 */
export class AcceptedReleaseCommittedError extends Error {
  /**
   * The release commit's result, set once the acceptance has landed it. The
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
 * committed (a refusal while the transactions run rolls them all back). The point of no return is behind: the committed releases and
 * every project's release file stay, and the merge stays open — like a failed
 * release commit; undoing it, and the "all or none" invariant, are M56's
 * (`nk344dz5`).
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

/** `ACCEPT_DIRTY` — from the strict pending-changes test, or from git refusing to start the merge. */
const dirty = (paths: string[]): DomainError =>
  refuse(
    'ACCEPT_DIRTY',
    `There are pending changes that collide with the merge (${paths.join(', ')}) — commit or discard them before accepting a shadow.`,
    { details: paths },
  );

/**
 * 2.1.52 — the pathspecs of the strict pending-changes test: the release
 * content whole (`scope.roots.pathspecs`: the release-flag roots' dirs + the
 * `releases` root), and of the other registry roots only the shadow's own
 * paths, as single-path pathspecs — a pending path there blocks only when it
 * collides with one of them.
 * 2.1.110 (M56 `1v6myis5`, `nk344dz5`): the same for the roots of the set E
 * of a Run shadow (`runPlanRoots`) — also those of other projects of the
 * workspace, which are no roots of this registry.
 */
function pendingPathspecs(
  scope: ShadowDiffScope,
  changedPaths: readonly string[],
  planSetE: ReadonlyArray<{ dir: string }> = [],
): string[] {
  const whole = scope.roots.pathspecs;
  const others = [...scope.registryRoots, ...planSetE].filter((root) => !whole.some((dir) => isPathWithin(dir, root.dir)));
  const colliding = changedPaths.filter(
    (abs) => !whole.some((dir) => isPathWithin(dir, abs)) && others.some((root) => isPathWithin(root.dir, abs)),
  );
  return [...whole, ...colliding];
}

/**
 * 2.1.110 (M56 `spu71m1a`, `mghvzn0w`): the shadow paths lying in a root of
 * the set E (`planSetE`) that is no root of this project's registry — the plan
 * files of ANOTHER project of the workspace — grouped by that project. The
 * guards before guarantee they are added or modified plan files.
 */
function peerPlanPaths(
  scope: ShadowDiffScope,
  planSetE: readonly ShadowPlanRoot[],
  changedPaths: readonly string[],
): Map<string, string[]> {
  const peers = new Map<string, string[]>();
  for (const abs of changedPaths) {
    if (scope.registryRoots.some((root) => isPathWithin(root.dir, abs))) continue;
    const root = planSetE.find((r) => r.projectId !== scope.projectId && isPathWithin(r.dir, abs));
    if (!root) continue;
    const list = peers.get(root.projectId);
    if (list) list.push(abs);
    else peers.set(root.projectId, [abs]);
  }
  return peers;
}

/**
 * 2.1.121 (M17 `wh8x023p`): the shadow paths lying in a release-flag root (or
 * the `releases` root) of ANOTHER project of the repository and in no root of
 * this project's registry, grouped by that project — the projects the
 * acceptance releases in besides this one. A path in the deepest matching
 * project only (projects are never nested, M31 — a guard, not a rule).
 */
function peerReleasePaths(
  scope: ShadowDiffScope,
  peers: readonly AcceptShadowPeer[],
  changedPaths: readonly string[],
): Map<string, { peer: AcceptShadowPeer; paths: string[]; touchesReleases: boolean }> {
  const out = new Map<string, { peer: AcceptShadowPeer; paths: string[]; touchesReleases: boolean }>();
  for (const abs of changedPaths) {
    if (scope.registryRoots.some((root) => isPathWithin(root.dir, abs))) continue;
    let best: { peer: AcceptShadowPeer; depth: number; releases: boolean } | null = null;
    for (const peer of peers) {
      if (peer.projectId === scope.projectId) continue;
      for (const dir of [...peer.releaseDirs, peer.releasesDir]) {
        if (!isPathWithin(dir, abs)) continue;
        if (!best || dir.length > best.depth) best = { peer, depth: dir.length, releases: dir === peer.releasesDir };
      }
    }
    if (!best) continue;
    const entry = out.get(best.peer.projectId) ?? { peer: best.peer, paths: [], touchesReleases: false };
    entry.paths.push(abs);
    if (best.releases) entry.touchesReleases = true;
    out.set(best.peer.projectId, entry);
  }
  return out;
}

/**
 * 2.1.121 (M17 `g4rsukyw`): the projects whose release mutexes the
 * acceptance takes besides its own — read BEFORE the repository lock (the
 * mutexes come first), off the previewed shadow. Read-only; any failure reads
 * as none, and the guards under the lock then answer for the shadow. Under the
 * lock the set is read again; a project outside the one read here is
 * `ACCEPT_STALE` (`sequence`).
 */
async function peersToLock<R extends { name: string; description: string }>(
  deps: AcceptShadowDeps<R>,
  request: ShadowAcceptRequest,
): Promise<string[]> {
  const peers = deps.peers?.() ?? [];
  if (peers.length === 0 || !deps.withReleaseMutexes || !deps.createReleases) return [];
  try {
    const gate = await deps.git.mergePrimitiveRoot();
    if ('refusal' in gate) return [];
    const repo = { detected: true, rootPath: gate.root };
    const shadow = await deps.git.resolveShadow(request.ref, repo, { supersession: true });
    if (!shadow || shadow.tipSha !== request.expectedTipSha) return [];
    const changedPaths = await deps.git.shadowChangedPaths(shadow.baseSha, shadow.tipSha, repo);
    if (!changedPaths) return [];
    return [...peerReleasePaths(deps.scope(), peers, changedPaths).keys()];
  } catch (err) {
    console.warn('[accept-shadow] reading the projects of the shadow failed:', (err as Error).message);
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
    ref: b.ref as string,
    expectedTipSha: b.expectedTipSha as string,
    expectedHeadSha: b.expectedHeadSha as string,
    name: typeof b.name === 'string' ? b.name : '',
    description: typeof b.description === 'string' ? b.description : '',
  };
}

/**
 * The git results riding the acceptance's answer (dto `release`): the merge
 * commit in `gitSync`, the push of that commit in `gitPush`. 2.1.91 (M17
 * w6cocvik / g4rsukyw, M28 ezudoqef): the push is not part of the sequence —
 * the sequence answers `gitPush: null`, and the acceptance's channel runs
 * `pushOnRelease(gitSync)` after it, outside the release mutex and with the
 * repository lock taken anew (waiting), as after a plain release commit.
 */
export type AcceptedShadowGitResults = { gitSync: GitCommitResult | null; gitPush: GitPushResult | null };

/**
 * Accept the shadow named by `body.ref`. Resolves to the release (with
 * `gitSync`, and `gitPush: null` — the sequence never pushes; the push of the
 * merge commit follows it, see `AcceptedShadowGitResults`); throws the refusals and failures of the
 * record as `DomainError`s.
 */
export async function acceptShadow<R extends { name: string; description: string }>(
  deps: AcceptShadowDeps<R>,
  body: unknown,
): Promise<R & AcceptedShadowGitResults> {
  const request = parseShadowAcceptRequest(body);
  // 1. Validation — before the mutex, the lock and the repository.
  const { name, description } = deps.validate(request.name, request.description);

  // 2. The release mutex (waits), then the repository lock (refuses).
  // 2.1.121 (M17 `g4rsukyw`): with the mutexes of every project whose
  // release-flag roots the shadow changes, in the fixed order, all before the lock.
  const lockedPeers = await peersToLock(deps, request);
  const underLock = async () => {
    const run = await deps.git.tryWithRepoLock((lock) =>
      sequence(deps, request, { name, description }, lock, new Set(lockedPeers)),
    );
    if (run === null) throw busy();
    return run;
  };
  if (lockedPeers.length > 0 && deps.withReleaseMutexes) return deps.withReleaseMutexes(lockedPeers, underLock);
  return deps.withReleaseMutex(underLock);
}

async function sequence<R extends { name: string; description: string }>(
  deps: AcceptShadowDeps<R>,
  request: ShadowAcceptRequest,
  input: { name: string; description: string },
  lock: GitLockHandle,
  lockedPeers: ReadonlySet<string> = new Set(),
): Promise<R & AcceptedShadowGitResults> {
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
  // 2.1.68 (`rnwev4kg`): right after addressing the shadow, before ACCEPT_STALE.
  if (shadow.supersededBy && shadow.supersededBy.length > 0) {
    throw refuse(
      'ACCEPT_SUPERSEDED',
      `The shadow '${shadow.id}' is superseded by ${shadow.supersededBy.join(', ')} — accept the end of the chain.`,
      { details: shadow.supersededBy },
    );
  }
  if (shadow.tipSha !== request.expectedTipSha || shadow.headSha !== request.expectedHeadSha) {
    throw refuse(
      'ACCEPT_STALE',
      'The shadow or the master moved since the preview was computed — refresh the preview and accept again.',
    );
  }
  const changedPaths = await git.shadowChangedPaths(shadow.baseSha, shadow.tipSha, repo);
  if (!changedPaths) {
    throw new Error('Accepting the shadow failed: the pending-changes test failed (the files of the shadow could not be read).');
  }
  const scope = deps.scope();
  // 2.1.121 (M17 `wh8x023p`): the other projects whose release-flag roots the
  // shadow changes — each gets its release beside this one. Their mutexes were
  // taken before the lock off the preview; a project beyond them means the
  // shadow is not the previewed one any more.
  const peerReleases: ReturnType<typeof peerReleasePaths> = deps.createReleases
    ? peerReleasePaths(scope, deps.peers?.() ?? [], changedPaths)
    : new Map();
  for (const projectId of peerReleases.keys()) {
    if (!lockedPeers.has(projectId)) {
      throw refuse(
        'ACCEPT_STALE',
        'The shadow or the master moved since the preview was computed — refresh the preview and accept again.',
      );
    }
  }
  const peerList = [...peerReleases.values()];
  const peerReleaseSet = new Set(peerList.flatMap((p) => p.paths));
  // Their `releases` roots — staged into the merge commit beside this project's.
  const peerReleaseDirs = peerList.map((p) => p.peer.releasesDir);
  // 2.1.110 (`qiujabss`, `vtilrlp4`): the set E of a Run shadow — read before the
  // pending-changes test, whose collisions it widens to the plans roots of E.
  const planSetE = await runPlanRoots(git, shadow, scope, repo);
  // 2.1.121: the release content of the other projects is checked whole, as this project's.
  const peerPathspecs = peerList.flatMap((p) => [...p.peer.releaseDirs, p.peer.releasesDir]);
  const pending = await git.pendingChanges([...pendingPathspecs(scope, changedPaths, planSetE), ...peerPathspecs], held);
  if (pending.status === 'dirty') throw dirty(pending.paths);
  if (pending.status === 'busy') throw busy();
  if (pending.status !== 'clean') {
    throw new Error(`Accepting the shadow failed: the pending-changes test failed (${pending.status === 'error' ? pending.message : pending.status}).`);
  }
  // 2.1.64 (`nemiv2qh`): the own Run's record directory of a `<runId>/work`
  // shadow is not outside the specification; the merge commit brings it in.
  // 2.1.68: nor are the record directories of its continuation ancestors,
  // each identical in the shadow's tip and in the ancestor's own tip.
  const exemptDirs = await exemptRecordDirs(git, shadow, scope.workspaceHome, repo);
  // The chain's entry plan, read once for both plan exemptions.
  const entryPlan = await chainEntryPlan(git, shadow, scope.workspaceHome, repo, scope.workspaceProjectIds);
  // 2.1.106 (`88o6tt2w`): nor is the entry plan's file when the acceptance
  // admits its change — 2.1.113: its body (injected anchors included) and
  // `title` may change, `applied` stays or goes to `true`; `applied: false`,
  // another header key, a deletion and a move stay `ACCEPT_OUTSIDE_SPEC`. The
  // merge commit brings the plan in, and the plan, lying in a `plans` root of
  // this project, goes through the in-band capture of step 6 — its reaction
  // chain adds a version for a body change, none for `title` or `applied` alone.
  const flagPaths = (await entryPlanPaths(git, shadow, scope, repo, changedPaths, entryPlan)).map((p) => p.abs);
  // 2.1.110 (`qiujabss`): nor are the added and modified plan files of a Run
  // shadow in the set E, other than the entry plan, `applied` kept — read as
  // the comparison reads them (`shadowContentFlags`), off `merge-base..tip`.
  // A deletion, a move, a change of `applied`, a page or an entity of another
  // project stay outside the specification (`ACCEPT_OUTSIDE_SPEC`).
  let planPaths: string[] = [];
  if (planSetE.length > 0) {
    const shadowFiles = await git.diffRefs(shadow.baseSha, shadow.tipSha, [gate.root], repo);
    if (!shadowFiles) throw new Error('Accepting the shadow failed: the files of the shadow could not be read.');
    planPaths = (await runPlanFiles(git, shadow, scope, repo, shadowFiles.files, entryPlan, planSetE)).map((p) => p.abs);
  }
  const flags = acceptanceFlags(changedPaths, scope.registryRoots, gate.root, exemptDirs, [
    ...flagPaths,
    ...planPaths,
    ...peerReleaseSet,
  ]);
  if (flags.outsideSpecFiles.length > 0) {
    throw refuse(
      'ACCEPT_OUTSIDE_SPEC',
      `The shadow changes files outside the specification roots (${flags.outsideSpecFiles.join(', ')}).`,
      { details: flags.outsideSpecFiles },
    );
  }
  if (flags.touchesReleases || peerList.some((p) => p.touchesReleases)) {
    throw refuse('ACCEPT_RELEASES_IN_SHADOW', 'The shadow changes the releases root — a release file is never accepted from a shadow.');
  }
  const trial = await git.mergeTree(shadow.headSha, shadow.tipSha, repo);
  if (trial?.status === 'conflicts') throw conflicts(trial.files);
  if (!trial || trial.status === 'error') throw new Error('Accepting the shadow failed: the trial merge failed.');

  // 2.1.110 (`spu71m1a`, `mghvzn0w`): the plan files of the set E lying in ANOTHER
  // project's `plans` roots (no root of this registry) are no paths of this
  // project's capture — neither suppressed, nor run through a chain here, nor
  // cleaned up by the rollback; that project's watcher versions them.
  const peerPlans = peerPlanPaths(scope, planSetE, changedPaths);
  const peerSet = new Set([...[...peerPlans.values()].flat(), ...peerReleaseSet]);
  const ownPaths = changedPaths.filter((p) => !peerSet.has(p));
  const labelPeers = async (): Promise<void> => {
    for (const [projectId, abs] of peerPlans) await deps.runtime.markPeerOrigin?.(projectId, abs);
  };

  // 4. Suppression of the shadow paths' events — 2.1.110: the labelling of the
  // other projects' plan files instead; the high-water mark of the page versions.
  await labelPeers();
  const suppression = deps.runtime.suppressOperation(ownPaths);
  // 2.1.121: the paths of the other projects' release-flag roots are suppressed
  // on THEIR runtimes — captured there in-band, as this project's.
  const peerSuppressions = peerList.map((p) => p.peer.runtime.suppressOperation(p.paths));
  try {
    const mark = (deps.db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM file_version`).get() as { id: number }).id;
    const peerMarks = new Map(
      peerList.map((p) => [
        p.peer.projectId,
        (p.peer.db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM file_version`).get() as { id: number }).id,
      ]),
    );
    const existedBefore = new Map([...ownPaths, ...peerReleaseSet].map((p) => [p, nodeFs.existsSync(p)]));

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

    let release: R;
    try {
      // 6. Capture of the merged paths, in-band.
      // The exempted record directories lie in no root: the merge commit
      // brings them in, without capture (`nemiv2qh`).
      // 2.1.110: nor do the other projects' plan files (`spu71m1a`).
      const captured = paths.filter((p) => !peerSet.has(p) && !exemptDirs.some((dir) => isPathWithin(dir, p)));
      const shadowEntityVersions = await captureMerged(deps, captured, existedBefore);
      // 2.1.121: the other projects' paths, on their own runtimes and indexes.
      const peerVersions: Array<{ projectId: string; shadowEntityVersions: ShadowEntityVersion[] }> = [];
      for (const p of peerList) {
        const own = paths.filter((abs) => p.paths.includes(abs));
        peerVersions.push({
          projectId: p.peer.projectId,
          shadowEntityVersions: await captureMerged({ runtime: p.peer.runtime, entities: p.peer.entities }, own, existedBefore),
        });
      }
      // 7. The release — acceptance variant; its transaction is the point of no return.
      // 2.1.121 (`wh8x023p`): for a shadow changing several projects, the
      // multi-project variant — the releases of all of them, one `acceptedShadow`.
      const variant = { acceptedShadow: { id: shadow.id, tipSha: request.expectedTipSha }, shadowEntityVersions };
      release =
        peerVersions.length > 0 && deps.createReleases
          ? deps.createReleases(input, variant, peerVersions)
          : deps.createRelease(input, variant);
    } catch (err) {
      if (err instanceof AcceptedReleaseCommittedError) {
        // Past the point of no return: no rollback — the release exists, its
        // merge commit lands; the failure to read it back is reported.
        const gitSync = await git.commitOnRelease(err.release, lock, { alsoStage: peerReleaseDirs });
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
      // The abort restores the other projects' plan files too: labelled again first.
      await labelPeers();
      await rollback(deps, paths, mark, held, peerSet);
      // 2.1.121: the other projects' release-flag paths, restored by the abort —
      // their chains and the clean-up of their version log on their side.
      for (const p of peerList) {
        await cleanUpPeer(p.peer, paths.filter((abs) => p.paths.includes(abs)), peerMarks.get(p.peer.projectId) ?? 0);
      }
      throw refuse('ACCEPT_FAILED', `Accepting the shadow failed and was rolled back: ${(err as Error).message}`);
    }

    // 8. The merge commit under the held lock. A failure here is a git sync
    // result (`merge-open`), not a failure of the operation: the release exists.
    // 2.1.121 (`wh8x023p`): with the release files of the other projects — all
    // of them in this one merge commit.
    const gitSync = await git.commitOnRelease(release, lock, { alsoStage: peerReleaseDirs });
    if (gitSync?.status !== 'committed') git.notifyStatusChanged(false);
    // No push inside the sequence (M28 ezudoqef): it is released first; the
    // push of the merge commit runs after it, outside the mutex (M17 g4rsukyw).
    return { ...release, gitSync, gitPush: null };
  } finally {
    // Lifted only after the rollback's clean-up, so a late watcher event cannot
    // write an empty deletion row for a page the shadow added.
    suppression.release();
    for (const s of peerSuppressions) s.release();
  }
}

/**
 * Step 6 (`mghvzn0w`): the chain of every merged path, as the agent's write
 * (`changed_by = 'agent'`); the page versions — and, 2.1.102, the chat
 * artifacts' versions, on the axis of their kind — are written by the chains'
 * capture, the entity versions are returned for the release transaction.
 */
async function captureMerged(
  deps: Pick<AcceptShadowDeps<never>, 'runtime' | 'entities'>,
  paths: readonly string[],
  existedBefore: ReadonlyMap<string, boolean>,
): Promise<ShadowEntityVersion[]> {
  const entityPaths = paths.flatMap((abs) => {
    const entity = deps.entities.locate(abs);
    return entity ? [{ abs, ...entity }] : [];
  });
  // A deleted entity's state "before" — read from the index BEFORE the chain removes its row.
  const before = new Map(entityPaths.map((e) => [e.abs, deps.entities.snapshot(e.type, e.slug)]));

  for (const abs of paths) {
    const present = nodeFs.existsSync(abs);
    const event: WatchEventKind = !present ? 'unlink' : existedBefore.get(abs) ? 'change' : 'add';
    await deps.runtime.runChain(abs, event);
  }

  const versions: ShadowEntityVersion[] = [];
  for (const e of entityPaths) {
    const prior = before.get(e.abs) ?? null;
    const serializerVersion = deps.entities.payloadVersion(e.type);
    if (!nodeFs.existsSync(e.abs)) {
      if (prior) versions.push({ type: e.type, slug: e.slug, op: 'delete', data: prior, serializerVersion });
      continue;
    }
    const after = deps.entities.snapshot(e.type, e.slug);
    if (!after) throw new Error(`the entity ${e.type}/${e.slug} is not in the index after its reaction chain`);
    if (prior && deps.entities.unchanged(e.type, e.slug, after)) continue;
    versions.push({ type: e.type, slug: e.slug, op: prior ? 'update' : 'create', data: after, serializerVersion });
  }
  return versions;
}

/**
 * 2.1.121 (`qi04ao7g`): the rollback's side of ANOTHER project whose
 * release-flag paths the merge brought — after the abort restored them: their
 * chains on that project's runtime, then its unreleased page versions above
 * its own high-water mark, for those paths only.
 */
async function cleanUpPeer(peer: AcceptShadowPeer, paths: readonly string[], mark: number): Promise<void> {
  for (const abs of paths) {
    try {
      await peer.runtime.runChain(abs, nodeFs.existsSync(abs) ? 'change' : 'unlink');
    } catch (err) {
      console.warn(`[accept-shadow] rollback chain of ${abs} (project ${peer.projectId}) failed:`, (err as Error).message);
    }
  }
  const remove = peer.db.prepare(
    `DELETE FROM file_version WHERE release_id IS NULL AND id > ? AND rootId = ? AND path = ?`,
  );
  peer.db.transaction(() => {
    for (const abs of paths) {
      for (const key of peer.runtime.pageKeys(abs)) remove.run(mark, key.rootId, key.relPath);
    }
  })();
}

/**
 * The rollback (`qi04ao7g`): abort the merge, run the chains of the reverted
 * paths, then delete the unreleased page versions above the high-water mark —
 * only for the merged paths — so the last row of each path is the version from
 * before the call again. Entities need no clean-up: their rows are written
 * only by the release transaction.
 */
async function rollback(
  deps: Pick<AcceptShadowDeps<never>, 'db' | 'git' | 'runtime'>,
  paths: readonly string[],
  mark: number,
  held: GitHeldRepo,
  peerPaths: ReadonlySet<string> = new Set(),
): Promise<void> {
  // The abort stages and restores every merged path, the other projects' plan
  // files included; the chains and the clean-up concern this project only
  // (2.1.110 `qi04ao7g`: the watcher of the plan's project versions the restore).
  const aborted = await deps.git.abortMerge([...paths], held);
  const own = paths.filter((p) => !peerPaths.has(p));
  if (aborted.status !== 'aborted') {
    deps.git.notifyStatusChanged(false);
    throw refuse(
      'ACCEPT_ABORT_FAILED',
      `Accepting the shadow failed and its merge could not be undone${aborted.status === 'error' ? `: ${aborted.message}` : ''}.`,
      aborted.status === 'error' ? { recovery: aborted.recovery } : undefined,
    );
  }
  for (const abs of own) {
    try {
      await deps.runtime.runChain(abs, nodeFs.existsSync(abs) ? 'change' : 'unlink');
    } catch (err) {
      console.warn(`[accept-shadow] rollback chain of ${abs} failed:`, (err as Error).message);
    }
  }
  const remove = deps.db.prepare(
    `DELETE FROM file_version WHERE release_id IS NULL AND id > ? AND rootId = ? AND path = ?`,
  );
  deps.db.transaction(() => {
    for (const abs of own) {
      for (const key of deps.runtime.pageKeys(abs)) remove.run(mark, key.rootId, key.relPath);
    }
  })();
  deps.git.notifyStatusChanged(false);
}
