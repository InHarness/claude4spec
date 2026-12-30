/**
 * ReleaseService — public API M17. Single source of truth for release listing,
 * detail, snapshot, diff, and (Phase 6) restore. All other surfaces
 * (REST `/api/releases/*`, MCP `release-tools`, UI sidebar) are thin
 * adapters.
 *
 * Spec reference: `modules/m17-snapshots-releases.md` (`m17api001`,
 * `m17dom001`, `m17dcre01`).
 */

import { PAGES_KIND, codeKindAddress, codeRootsFor, systemRootDir, type RootKind } from '../../shared/root-kinds.js';
import nodeFs from 'node:fs';
import nodePath from 'node:path';
import type Database from 'better-sqlite3';
import type {
  AcceptedShadow,
  ChangedBy,
  RawDelta,
  Release,
  ReleaseCountBreakdown,
  ShadowConflictResponse,
  ShadowFileDiffResponse,
  ShadowDiffResponse,
  ShadowRejectResponse,
  ShadowAcceptResponse,
  ReleaseDetail,
  SpecSnapshot,
  SpecSnapshotEntityRow,
  SpecSnapshotPageRow,
  UpdateReleaseResponse,
} from '../../shared/entities.js';
import {
  CURRENT_RELEASE_NAME,
  MAX_RELEASE_DESCRIPTION_LENGTH,
  releaseDescriptionLength,
} from '../../shared/entities.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import { topoSortModules } from '../core/plugin-host/entity-order.js';
import type { RawEntityReader, RawEntityType } from '../discovery/raw-entity-reader.js';
import type { VersionService } from './versions.js';
import type { FileVersionService } from './file-version.js';
import type { FileSerializer } from './file-serializer.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';
import { rootIdChain, type RootRenameTransition } from '../root-renames.js';
import type { SelfWriteMarker } from '../fs/sources.js';
import { DomainError } from './tags.js';
import { HostEntityWriter } from './entity-writer.js';
import type { RestoreContext, RestoreResult } from '../serialization/types.js';
import { diffEntity } from '../serialization/snapshot.js';
import { nowIso, readSystemFields } from '../serialization/system-fields.js';
import { readPayloadVersion, stripPayloadVersion, upgradeCapture } from '../serialization/payload-upgrade.js';
import { payloadVersionOfCapture } from '../serialization/payload-version.js';
import type { SnapshotData } from '../serialization/types.js';
import { projectStamp } from './system-stamp-projection.js';
import { isPathWithin } from '../workspace/registry.js';
import { slugify } from '../../shared/slug.js';
import { acceptedShadowFromRow, toReleaseFileData, type ReleaseFileStore } from './release-store.js';
import { mapBounded, type GitService } from './git.js';
import type { GitCommitResult, GitPushResult } from '../../shared/git.js';
import { anyLoopLockHeld, loopLockHolder } from '../workflows/run-state.js';
import { gitToplevelSync } from '../workspace/project-repo.js';
import {
  classifyChangedFiles,
  computeTwoStateDelta,
  DELTA_READ_CONCURRENCY,
  diffChangedEntities,
  diffChangedFiles,
  diffChangedPages,
  type DeltaFileRoot,
  type DeltaRoots,
} from './git-two-state-delta.js';
import {
  computeShadowDiff,
  gitUnavailable,
  requireShadowRef,
  shadowAdmittedByPlans,
  type ShadowDiffScope,
  type ShadowPlanRoot,
  type ShadowScopeProject,
  type ShadowScopeRoot,
} from './release-shadow-diff.js';
import { computeShadowConflict, requireConflictPath } from './release-shadow-conflict.js';
import { computeShadowFileDiff, requireOutsideSpecPath } from './release-shadow-file-diff.js';
import {
  acceptShadow as acceptShadowImpl,
  AcceptedReleaseCommittedError,
  AcceptedReleasesPartialError,
  parseShadowAcceptRequest,
  type AcceptReleaseVariant,
  type AcceptShadowEntities,
  type AcceptShadowProject,
  type AcceptShadowRuntime,
  type ShadowEntityVersion,
} from './release-accept-shadow.js';
import { parseShadowRejectRequest, rejectGitUnavailable, rejectShadow as rejectShadowImpl } from './release-reject-shadow.js';
import { releaseMutexFor, releaseMutexOrder, withReleaseMutexes } from './release-mutex.js';
import { indexReleaseFile, unindexReleaseFile } from './release-indexer.js';
import {
  chainIdentityKey,
  canonicalPageRelPath,
  entityPathspecs,
  newReleaseReadSides,
  readEntityFile,
  rejectedMarkerOf,
  ReleaseReadLog,
  utf8Size,
  pageStateSections,
  type ReleaseReadSides,
  type ReleaseStateEntityRow,
  type ReleaseStatePageRow,
  type ReleaseStateRead,
} from './release-read.js';
import { extractEntityName } from '../mcp/release-tools/projection.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';

/**
 * 2.2.47 (M17 `xy3wxevh`, code-snippet `release-service-contract`): the answer
 * of the release sequence — the created release with its `countBreakdown`,
 * the commit's `gitSync` and the push's `gitPush` (`null` when the gate of the
 * hook did not let it through, or no git service is wired).
 */
export type ReleaseCreateOperationResult = ReleaseDetail & {
  gitSync: GitCommitResult | null;
  gitPush: GitPushResult | null;
};

/**
 * 2.2.47 (M17 `xy3wxevh`): what a channel of the release sequence hands it —
 * the broadcaster of `release:created` and, when given, the git service the
 * channel was wired with (`null`: no git). Omitted fields fall back to the
 * service's own wiring (`setGitService`, `setReleaseAnnouncer`).
 */
export interface ReleaseCreateChannel {
  gitService?: GitService | null;
  broadcast?: ((release: ReleaseDetail) => void) | null;
}

/**
 * A workspace project as the release service reads it (M31 `t97gncju`): its
 * id, display name and directory; 2.1.110 (M56 `vtilrlp4`) also its type
 * (the record's copy) — the candidates of the set E. 2.1.111: no `git.enabled`
 * — the set E has no such qualifier, the repository alone decides.
 */
export interface WorkspaceProjectDir {
  id: string;
  name: string;
  dir: string;
  /** The project's type slug; absent reads as a spec project. */
  projectType?: string;
}

/**
 * 2.2.20 (M28 `88mvpxhp`, M31 `bblc0pf2`): the subjects of a project record's
 * type copy, read from the project type registry alone — no context is built,
 * nothing is opened. `null` for a copy the version does not know.
 */
export type CapabilitiesOfCopy = (copyType: string | undefined) => ReadonlySet<string> | null;

/**
 * 0.1.122: release names reserved by the `:to`/`:from` diff-route sentinel
 * (`GET /api/releases/:from/diff/current`). Single source of truth — checked
 * by `createRelease`/`updateRelease` AND by `ReleaseIndexerService` (which
 * upserts `spec_release` rows straight from on-disk release-identity files,
 * a write path the two API-layer methods never see).
 *
 * 0.2.62: the reservation now covers TWO surfaces at once — the same literal is
 * also `release_diff`'s `toReleaseName` (2.1.11; `toIdOrName` before). It is
 * the reservation that makes the literal safe there, not the other way round:
 * without it `toReleaseName: "current"` would have two readings and the choice
 * between them would fall out of the database's contents at call time.
 */
/*
 * 2.1.11: `initial` and `null` join it — they name the empty state on the left
 * side of a diff (`fromReleaseName`, the REST `:from` segment), and a release
 * carrying either name would make that literal ambiguous in the same way.
 */
const RESERVED_RELEASE_NAMES = new Set<string>([CURRENT_RELEASE_NAME, 'initial', 'null']);

/**
 * 2.1.111 (M17 `x6t0b4q4`): git's empty tree — the left side of the initial
 * delta (`from = null`) and the base a snapshot's file list is diffed from. A
 * well-known object every repository answers without storing it.
 */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export function isReservedReleaseName(name: string): boolean {
  return RESERVED_RELEASE_NAMES.has(name);
}

interface UpdateReleaseInput {
  releaseName: string;
  name?: string;
  description?: string;
}

interface ReleaseRow {
  id: number;
  name: string;
  slug: string | null;
  description: string;
  created_by: string;
  created_at: string;
  /** 2.1.47 (058): NULL unless the release was created by accepting a shadow. */
  accepted_shadow_id: string | null;
  accepted_shadow_sha: string | null;
}

/** `realpath` of `p`, or `p` itself when it does not resolve. */
/**
 * 2.1.121 (M17 `wh8x023p`): one project of the multi-project acceptance
 * variant — its release service, the name and the description of its release
 * and the shadow's entity versions prepared for it (M56 `mghvzn0w`).
 */
export interface AcceptingProjectRelease {
  service: ReleaseService;
  name: string;
  description: string;
  shadowEntityVersions: ShadowEntityVersion[];
}

function realpathOrSelf(p: string): string {
  try {
    return nodeFs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * 0.2.112 — write-side guard for an already-trimmed description. The description
 * is a short statement of intent: the release list and the git commit message
 * both copy it verbatim. Counted in Unicode code points (not UTF-16 units).
 * Reads and the cache rebuild from the `releases` root deliberately do NOT call
 * this — a longer description saved before the limit stays readable, untruncated.
 */
function assertReleaseDescription(description: string): void {
  if (!description) throw new DomainError('RELEASE_DESCRIPTION_REQUIRED', 'release description is required');
  const length = releaseDescriptionLength(description);
  if (length > MAX_RELEASE_DESCRIPTION_LENGTH) {
    throw new DomainError(
      'RELEASE_DESCRIPTION_TOO_LONG',
      `release description is ${length} characters — at most ${MAX_RELEASE_DESCRIPTION_LENGTH} allowed`,
    );
  }
}

/**
 * 2.1.4 (M17): the release AXIS — releases ordered by `created_at` ascending,
 * ties broken by `id` ascending. `id` is a technical key only: after a rebuild of
 * `spec_release` from the `releases` root (`*.json`) it follows directory order
 * (alphabetical by slug), and a file pulled in through git gets a fresh, higher
 * one. Newest-first listings use the reverse; "the latest release" is the first
 * row of `LATEST_FIRST`.
 */
const LATEST_FIRST = `ORDER BY created_at DESC, id DESC`;
const AXIS_ORDER = `ORDER BY created_at ASC, id ASC`;

/**
 * Shared frozen-release guard (decyzja 13: implicit last = mutable) — throws
 * `RELEASE_FROZEN` unless `row` is the current latest release on the axis
 * (latest `created_at`, tie by `id`). Callable from inside a `db.transaction()` (synchronous, no
 * await) — `updateRelease`'s two-transaction split (0.1.124, commit-then-
 * assign) calls this from BOTH transactions: once up front, and once again
 * immediately before the release_id assignment, to catch a release created
 * concurrently in between.
 */
function assertLatestMutable(db: Database.Database, row: ReleaseRow): void {
  const latest = db.prepare(`SELECT id FROM spec_release ${LATEST_FIRST} LIMIT 1`).get() as
    | { id: number }
    | undefined;
  if (row.id !== latest?.id) {
    throw new DomainError('RELEASE_FROZEN', `release '${row.name}' is frozen — only the latest release is mutable`);
  }
}

interface EntityVersionRow {
  entity_type: string;
  entity_slug: string;
  version: number;
  data: string;
  changed_by: string;
  change_summary: string | null;
  created_at: string;
  release_id: number | null;
  serializer_version: string | null;
  op: string | null;
}

/**
 * 0.2.102: the two page filters of `getReleaseDiff`/`getUnreleasedDiff`. Both
 * narrow the PAGES dimension only, before git is read;
 * entities are never affected. `roots` — whole `kind: pages` roots; `paths` — FULL
 * page keys `<rootId>/<relPath>`, each addressing exactly one page file. The
 * caller (`release_diff`) validates both and never passes them together; the
 * engine only drops what is not a `pages` root.
 *
 * 2.1.118 (M17 `y6gh55n5`) — the entity filters and the dimensions become
 * pathspecs too: `entityTypes` / `slugs` narrow the ENTITIES dimension before
 * git is read (`entityPathspecs`), and a dimension left out of `include`
 * contributes no root at all. Every filter of a release read narrows what is
 * READ, not only what is answered.
 */
export interface PageScopeOpts {
  roots?: string[];
  paths?: string[];
  /**
   * `false` leaves the entity root out of the delta altogether (a pages-only
   * `release_diff`): no entity file is listed or read. Absent = included.
   */
  includeEntities?: boolean;
  /** `false` leaves every page root out (an entities-only read). Absent = included. */
  includePages?: boolean;
  /**
   * 2.1.121 (M17 `y6gh55n5`) — the `files` dimension: the dirs of the file-branch
   * roots join the pathspecs only with `true`. The deltas (`getReleaseDiff`,
   * `getUnreleasedDiff`, `readReleaseDiff`) default it to `true`; a snapshot or a
   * state read never asks for it — files have no snapshot.
   */
  includeFiles?: boolean;
  /** 2.1.118 — the directory of each named type in the `entities` root. */
  entityTypes?: string[];
  /** 2.1.118 — the file of each named entity of the ONE type in `entityTypes`. */
  slugs?: string[];
}

/** 2.1.118 — the scope of a release read: every filter that becomes a pathspec. */
export type ReleaseReadScope = PageScopeOpts;

/**
 * 2.1.118 — one `release_diff` read: the delta and the two side states the
 * projection needs, all from ONE pass over the files in scope (M17 `87eua06x`).
 * `fromSnap` is `null` for the empty state; `toSnap.release.id === 0` for `current`.
 */
export interface ReleaseDiffRead {
  raw: RawDelta;
  fromSnap: SpecSnapshot | null;
  toSnap: SpecSnapshot;
}

/** The content of one diff pass — what the cache holds (no release meta: that is always the current row's). */
interface DiffPass {
  entities: RawDelta['entities'];
  pages: RawDelta['pages'];
  files: RawDelta['files'];
  sides: ReleaseReadSides;
}

/** Diff passes kept in memory (M17 `76xptain`): a process-local, size-limited, derived cache. */
const DIFF_CACHE_MAX = 8;

/**
 * Which rows a snapshot must carry. A diff's projection reads the snapshot rows
 * of the delta's own entities and pages only, so it asks for exactly those —
 * not every file of the specification (thousands of entity files).
 */
export interface SnapshotScope {
  /** `<type>|<slug>` keys; an empty set reads no entity file. */
  entities: ReadonlySet<string>;
  /** Page `relPath`s (the key the projection looks pages up by); an empty set reads no page. */
  pages: ReadonlySet<string>;
}

/** Full release snapshots kept in memory (each can hold thousands of rows). */
const SNAPSHOT_CACHE_MAX = 3;

/**
 * 2.1.129 (M17 `al781pxg`, code-snippet `release-service-contract`): the
 * result of `readReleaseFile` — one file of a release-flag root in the state
 * of a release. `truncated` ⇒ the content was cut at the read limit.
 */
export type ReleaseFileResult =
  | { kind: 'ok'; content: string; truncated: boolean }
  | { kind: 'path-not-found' }
  | { kind: 'binary' };

/** `readReleaseFile`'s read limit in bytes when the caller names none. */
export const RELEASE_FILE_READ_LIMIT = 1024 * 1024;

function scopeSnapshot(snap: SpecSnapshot, scope: SnapshotScope | undefined): SpecSnapshot {
  if (!scope) return snap;
  return {
    ...snap,
    entities: snap.entities.filter((e) => scope.entities.has(`${e.type}|${e.slug}`)),
    pages: snap.pages.filter((p) => scope.pages.has(p.path)),
  };
}

/**
 * Split a full page key `<rootId>/<relPath>` at its first `/`. `null` when there
 * is no root prefix (no `/`, or an empty half).
 */
export function splitPageKey(key: string): { rootId: string; relPath: string } | null {
  const i = key.indexOf('/');
  if (i <= 0 || i === key.length - 1) return null;
  return { rootId: key.slice(0, i), relPath: key.slice(i + 1) };
}

/** `(rootId, path)` as one map key — the page identity in history. */
function pageIdentityKey(rootId: string, path: string): string {
  return `${rootId}\u0000${path}`;
}

/** 2.1.11: restores take the resolved `id`; the channel resolves the name first. */
export interface RestoreEntityInput {
  type: RawEntityType;
  slug: string;
  releaseId: number;
}

export interface RestorePageInput {
  path: string;
  releaseId: number;
}

export interface RestoreSpecInput {
  releaseId: number;
}

export interface RestoreEntityResult {
  type: RawEntityType;
  slug: string;
  op: RestoreResult['op'];
  warnings?: string[];
}

export interface RestorePageResult {
  path: string;
  op: 'created' | 'updated' | 'deleted' | 'noop';
  warnings?: string[];
}

export interface RestoreSpecResult {
  releaseId: number;
  entityResults: RestoreEntityResult[];
  pageResults: RestorePageResult[];
}

/**
 * Did `type` exist at the time `releaseId` was cut?
 *
 * True when the type has at least one `entity_version` row created at or before
 * the release's own `created_at` — regardless of whether that row was captured
 * INTO this release. That is precisely what separates the two situations a plain
 * "does the release have rows for this type" check conflates:
 *
 *   - the type existed and the release legitimately held ZERO of them → history
 *     exists, so a restore SHOULD delete the ones added since;
 *   - the type did not exist yet → no history at all, so the release asserts
 *     nothing about it and deleting everything would invent a claim.
 *
 * Exported (rather than a private method) so the rule is directly testable: it is
 * the guard standing between `restoreSpec` and mass deletion of a whole type.
 */
export function typeExistedAtRelease(
  db: Database.Database,
  type: string,
  releaseId: number | null,
): boolean {
  // Unbounded "current" snapshot — every type is in scope by definition.
  if (releaseId == null) return true;
  const row = db
    .prepare(
      `SELECT 1 FROM entity_version
        WHERE entity_type = ?
          -- julianday() on both sides: spec_release.created_at is ISO 8601 with
          -- ms ('…T…Z', 2.1.4) while entity_version.created_at is datetime('now')
          -- ('… …'); a byte-wise compare would put a same-day version before the
          -- release just because ' ' < 'T'.
          AND julianday(created_at) <= COALESCE(
                julianday((SELECT created_at FROM spec_release WHERE id = ?)), julianday(created_at))
        LIMIT 1`,
    )
    .get(type, releaseId);
  return row != null;
}

export class ReleaseService {
  constructor(
    private db: Database.Database,
    private host: PluginHost,
    private versions: VersionService,
    private pageVersions: FileVersionService,
    private pageSerializer: FileSerializer,
    private rawReader: RawEntityReader,
    private tagsService: TagsService,
    /** 2.1.89: `null` in a project without a base page root (no `pages` capability). */
    private pagesService: PagesService | null,
    /**
     * M40: resolve the write handle for a root. Restore deliberately writes with
     * `markOrigin`, NOT `suppress` — capture must see the write and record the
     * new version. That is the clearest proof the two are different mechanisms.
     */
    private writerFor: (rootId: string) => SelfWriteMarker | null = () => null,
    private cwd: string = process.cwd(),
    /**
     * 0.1.96 / 2.1.8: ids of the roots of kind `pages` (every user root — the
     * `releasable` flag is gone). Only these roots' `file_version` rows enter
     * releases/diffs; plan/brief/patch rows fall out structurally.
     */
    // 0.2.101: no `['pages']` default — the base root's identifier is the
    // project author's to choose, so a default here would quietly release the
    // wrong space (or none at all) in a project that renamed it.
    private pagesKindRootIds: string[] = [],
    /**
     * 0.1.118: absolute dirs of the `pages` roots, same order/index as
     * `pagesKindRootIds` — needed to map a git-diff path back to a rootId in
     * the git-anchored `getReleaseDiff` branch.
     */
    private pagesKindRootDirs: string[] = [],
    /**
     * 0.2.101 — the project's root-rename transitions. LAST in the positional
     * list on purpose: every existing positional construction keeps working.
     *
     * Releases and diffs iterate a SPACE, not an identifier: a renamed
     * root enters them with its current id AND every identifier it retired,
     * because the `file_version` rows written before the rename still carry the
     * old one. Comparing `file_version.rootId` to a single value is the
     * forbidden pattern here — the predicate is chain membership.
     */
    private rootRenameTransitions: readonly RootRenameTransition[] = [],
  ) {}

  /** `[currentId, ...retiredIds]` for a space named by its current identifier. */
  private rootChain(rootId: string): string[] {
    return rootIdChain(this.rootRenameTransitions, rootId);
  }

  /** Every identifier, live and retired, of the given spaces. */
  private expandRootChains(rootIds: readonly string[]): string[] {
    const out = new Set<string>();
    for (const id of rootIds) for (const link of this.rootChain(id)) out.add(link);
    return [...out];
  }

  /**
   * M29: restoring an entity to a past version mutates the index — its committed
   * file must follow, else the next reindex reverts the restore (files win).
   * Wired post-construction (the store is built later in boot).
   */
  private entityStore: import('./entity-store.js').EntityStore | null = null;

  /**
   * 2.1.77 (M17 L19 `tutwwt5x`, M56 L19 `heqel0ut`) — does the project have the
   * capability `entities`? Wired by the project context from its capability
   * set; `true` by default (every positional construction keeps the entity
   * axis). Without it the release axis carries pages only: a release assigns
   * itself `file_version` rows alone (the entity breakdown is empty), a delta,
   * map and snapshot have no entity position (so the unreleased counter is the
   * number of changed pages), a whole-spec restore runs the `restorePage` loop
   * alone, and a shadow acceptance writes no `entity_version` row.
   */
  private hasEntities = true;
  setEntitiesCapability(has: boolean): void {
    this.hasEntities = has;
  }

  /**
   * 2.2.20 (M01 `dklcl4nf`, M56 L13 `n8q4uesw` set R): the system roots
   * PRESENT in this project's registry (roots of kinds with source `code`),
   * each with its directory (absolute, or relative to the project). Wired by
   * the project context from `rootRegistry.codeRoots()`; unwired (tools,
   * tests without a project) it is `codeRootsFor(undefined)`. The fixed dir
   * of a `code` kind whose subject the project lacks is not one of its roots,
   * so a shadow changing it lies outside R (`ACCEPT_OUTSIDE_PROJECTS`).
   */
  private systemRoots: ReadonlyArray<{ id: string; kind: RootKind; dir: string }> | null = null;
  setSystemRoots(roots: ReadonlyArray<{ id: string; kind: RootKind; dir: string }>): void {
    this.systemRoots = [...roots];
  }
  private presentSystemRoots(): ReadonlyArray<{ id: string; kind: RootKind; dir: string }> {
    return this.systemRoots ?? codeRootsFor(undefined);
  }

  setEntityStore(store: import('./entity-store.js').EntityStore): void {
    this.entityStore = store;
  }

  /**
   * 0.1.118: writes the on-disk release-identity file (`<releases root>/<slug>.json`)
   * on create/update. Wired post-construction (the store is built later in boot,
   * same reasoning as `setEntityStore`).
   */
  private releaseStore: ReleaseFileStore | null = null;
  setReleaseStore(store: ReleaseFileStore): void {
    this.releaseStore = store;
  }

  /**
   * 2.1.8 (M17 m17reldiff): absolute dirs of every registry root whose KIND
   * carries the `release` flag (the `pages` roots and the `entities` root
   * today). The git-anchored diff takes its pathspecs from this list plus the
   * `releases` root — gated by the flag, never by a hard-coded directory.
   * `null` (a rig that never wires it) ⇒ the page roots + the entity store root.
   */
  private releaseFlagRootDirs: string[] | null = null;

  setReleaseFlagRootDirs(dirs: readonly string[]): void {
    this.releaseFlagRootDirs = [...dirs];
  }

  /**
   * 2.1.121 (M17 `9vwvitnu`): the roots of the `files` dimension — the
   * release-flag roots whose kind is neither `pages` nor `entities` (the code
   * root, for instance), each with its namespace's `excludes`. Chosen by the
   * caller from the flag and the kind, never by a root id. Their dirs leave the
   * entity-side pathspecs and join the delta only with `includeFiles`.
   */
  private fileRoots: DeltaFileRoot[] = [];

  setFileRoots(roots: readonly DeltaFileRoot[]): void {
    this.fileRoots = roots.map((r) => ({ ...r, dir: realpathOrSelf(r.dir) }));
  }

  /**
   * 2.1.8 (M17 m17errtx1): the ids the page filters (`roots`/`paths`) accept —
   * the roots of kind `pages`. A system root (`entities`, `releases`, plans,
   * briefs, patches) is not one; channels refuse it instead of skipping it.
   */
  pageRootIds(): readonly string[] {
    return this.pagesKindRootIds;
  }

  /**
   * 0.1.118: needed by the git-anchored `getReleaseDiff` branch to resolve
   * release-file commits. Siblings in project-context.ts, never linked before.
   */
  private gitService: GitService | null = null;
  setGitService(service: GitService): void {
    this.gitService = service;
  }

  // ─── Listing & retrieval ─────────────────────────────────────────────────

  listReleases(): Release[] {
    const rows = this.db
      .prepare(`SELECT * FROM spec_release ${LATEST_FIRST}`)
      .all() as ReleaseRow[];
    return rows.map((r) => this.toRelease(r));
  }

  /**
   * M21's release axis: `name -> rank`, where the rank is the release's position
   * on the M17 release axis (`created_at`, tie by `id`), so a higher rank is a
   * newer cycle. Deliberately not by name (opaque, and the newest one is
   * renameable) nor by `id` (after a rebuild from files it is alphabetical by
   * slug, not creation order).
   */
  releaseRankByName(): Map<string, number> {
    const rows = this.db.prepare(`SELECT name FROM spec_release ${AXIS_ORDER}`).all() as { name: string }[];
    return new Map(rows.map((r, i) => [r.name, i]));
  }

  /** 0.1.104: name of the most recent release, or `null` if none exist yet. */
  getLatestReleaseName(): string | null {
    const row = this.db
      .prepare(`SELECT name FROM spec_release ${LATEST_FIRST} LIMIT 1`)
      .get() as { name: string } | undefined;
    return row?.name ?? null;
  }

  getRelease(name: string): ReleaseDetail {
    return this.toReleaseDetail(this.requireReleaseRow(name));
  }

  /**
   * 2.1.11: the channel's name → id step, without `getRelease`'s count
   * breakdown. A literal or an unknown name is RELEASE_NOT_FOUND. The id-taking
   * readers below (`getReleaseSnapshot`, `getReleaseDiff`, `getUnreleasedDiff`,
   * `restore*`) are internal — call this first.
   */
  resolveReleaseId(name: string): number {
    return this.requireReleaseRow(name).id;
  }

  private requireReleaseRow(name: string): ReleaseRow {
    const row = this.findReleaseRow(name);
    if (!row) throw new DomainError('RELEASE_NOT_FOUND', `release '${name}' not found`);
    return row;
  }

  private getReleaseById(id: number): ReleaseDetail {
    const row = this.findReleaseRowById(id);
    if (!row) throw new DomainError('RELEASE_NOT_FOUND', `release #${id} not found`);
    return this.toReleaseDetail(row);
  }

  private toReleaseDetail(row: ReleaseRow): ReleaseDetail {
    return { ...this.toRelease(row), countBreakdown: this.computeCountBreakdown(row.id) };
  }

  // ─── Mutations ───────────────────────────────────────────────────────────

  /**
   * 2.1.47 (M17 `g4rsukyw`): run `fn` under the project's release mutex —
   * waits while another operation assigning versions to a release holds it.
   * `createRelease` callers take it around the creation AND its
   * commit-on-release; the shadow acceptance takes it itself. 2.1.125:
   * `updateRelease` assigns no versions and never takes it. Never nested: the
   * mutex is not reentrant.
   */
  withReleaseMutex<T>(fn: () => Promise<T>): Promise<T> {
    return releaseMutexFor(this.cwd).run(fn);
  }

  /**
   * 2.1.121 (M17 `g4rsukyw`): run `fn` under the release mutexes of every
   * project in `services` — a multi-project operation (the acceptance of a
   * shadow changing the roots of several projects). Taken ascending by the
   * project directory's path, each waiting, all before the repository lock
   * `fn` takes; released once `fn` settles.
   */
  static withReleaseMutexes<T>(services: readonly ReleaseService[], fn: () => Promise<T>): Promise<T> {
    return withReleaseMutexes(
      services.map((s) => s.cwd),
      fn,
    );
  }

  /**
   * 2.2.43 (M17 `1gm93tt7`): `409 RELEASE_WORKFLOW_RUNNING` when the loop
   * lock of the project's repository is taken (M66 `wkck84tf`) — whoever
   * holds it: a run's loop, or the head of the repository's start queue in
   * dequeue, which took the lock (`tryTakeLoopLockForHead` /
   * `handOverLoopLock`) before it runs. Called by `createRelease`'s channels
   * BEFORE they take the release mutex and before any transaction (2.1.125:
   * `updateRelease` assigns nothing and never refuses), so the release
   * neither waits for the repository lock nor absorbs the work in progress.
   * A run that holds no lock does not refuse — `waiting`, `interrupted`,
   * `not-started`, and a `deferred` run whose entry waits in the queue while
   * the lock is free. The same in every project type. The acceptance variant
   * has no such refusal (M56).
   *
   * 2.1.139 (M17 `1gm93tt7`, dto `release-create-request`): the repository
   * root is resolved as the workflow start resolves it (`gitToplevelSync` of
   * the project directory), so a lock held for a sibling project of the same
   * repository is seen. `acknowledgedRunId` — a human's consent, carried by
   * the REST channel only — lifts the refusal when exactly that run holds the
   * lock; another holder still refuses, and with the lock free the consent is
   * ignored. The system channels (`internal`, `mcp`) pass none and always
   * refuse while the lock is taken.
   */
  async assertNoWorkflowRunning(acknowledgedRunId?: string): Promise<void> {
    // No loop in this process — no repository to resolve.
    if (!anyLoopLockHeld()) return;
    const repoRoot = gitToplevelSync(this.cwd);
    if (repoRoot === null) return;
    const runId = loopLockHolder(repoRoot);
    if (runId !== null && runId !== acknowledgedRunId) {
      throw new DomainError(
        'RELEASE_WORKFLOW_RUNNING',
        `Workflow run ${runId} holds the loop lock of this repository — a release now would absorb its work in progress.`,
        'A human may consent to absorbing this run\'s work in the release dialog of the interface; otherwise create the release once no workflow run holds the repository\'s loop lock.',
      );
    }
  }

  /**
   * 2.2.47 (M17 `xy3wxevh`, spec-operation `release-create`): the release
   * sequence, ONE for every channel — the REST route `POST /api/releases`, the
   * MCP tool `release_create` and internal callers. In this order:
   *   1. `409 RELEASE_WORKFLOW_RUNNING` while a workflow run holds the
   *      repository's loop lock, before the mutex (`1gm93tt7`) —
   *      `acknowledgedRunId` only the REST channel passes;
   *   2. the release mutex (`g4rsukyw`), taken before validation;
   *   3. `createRelease()` — validation, transaction, metadata file;
   *   4. the `release:created` broadcast;
   *   5. `commitOnRelease(release)`, also when the file write failed;
   *   6. the mutex is released;
   *   7. `pushOnRelease(gitSync)`, outside the mutex and the commit lock;
   *   8. the answer with `countBreakdown`, `gitSync` and `gitPush`.
   * A failed commit or push never fails the release.
   */
  async releaseCreateOperation(
    input: { name: string; description: string; acknowledgedRunId?: string },
    createdBy: ChangedBy,
    channel: ReleaseCreateChannel = {},
  ): Promise<ReleaseCreateOperationResult> {
    const gitService = channel.gitService !== undefined ? channel.gitService : this.gitService;
    const broadcast = channel.broadcast !== undefined ? channel.broadcast : this.releaseAnnouncer;
    await this.assertNoWorkflowRunning(input.acknowledgedRunId);
    const created = await this.withReleaseMutex(async () => {
      const release = this.createRelease(
        { name: input.name ?? '', description: input.description ?? '' },
        createdBy,
      );
      broadcast?.(release);
      const gitSync = gitService ? await gitService.commitOnRelease(release) : null;
      return { release, gitSync };
    });
    const gitPush = gitService ? await gitService.pushOnRelease(created.gitSync) : null;
    return { ...created.release, gitSync: created.gitSync, gitPush };
  }

  /**
   * `createRelease`'s validation of the name and the description (`hybasevj`)
   * — trimmed name non-empty, not reserved, unique (also as a slug);
   * description non-empty and at most {@link MAX_RELEASE_DESCRIPTION_LENGTH}
   * code points. Returns both trimmed. The acceptance runs it before anything
   * touches the repository.
   */
  validateReleaseInput(rawName: string, rawDescription: string): { name: string; description: string } {
    const name = (rawName ?? '').trim();
    const description = (rawDescription ?? '').trim();
    if (!name) throw new DomainError('VALIDATION', 'release name is required');
    if (isReservedReleaseName(name)) throw new DomainError('RELEASE_NAME_RESERVED', `release name '${name}' is reserved`);
    assertReleaseDescription(description);
    this.assertNameFree(name, slugify(name));
    return { name, description };
  }

  /** `RELEASE_NAME_CONFLICT` / `RELEASE_SLUG_CONFLICT` unless no release holds `name` or `slug`. */
  private assertNameFree(name: string, slug: string): void {
    const conflict = this.db.prepare(`SELECT 1 FROM spec_release WHERE name = ?`).get(name);
    if (conflict) throw new DomainError('RELEASE_NAME_CONFLICT', `release name '${name}' already exists`);
    // 0.1.118: two different names can slugify to the same string, which
    // would collide on disk (`<slug>.json` in the `releases` root) even though the
    // DB-unique `name` differs. Reject before insert, same posture as the
    // name-uniqueness check above.
    const slugConflict = this.db
      .prepare(`SELECT name FROM spec_release WHERE slug = ?`)
      .get(slug) as { name: string } | undefined;
    if (slugConflict) {
      throw new DomainError(
        'RELEASE_SLUG_CONFLICT',
        `release name '${name}' resolves to the same identifier as existing release '${slugConflict.name}'`,
      );
    }
  }

  /**
   * Manual release creation (decyzja 9: zero auto-trigger). Validates
   * non-empty + UNIQUE name and non-empty description of at most
   * {@link MAX_RELEASE_DESCRIPTION_LENGTH} code points; in a single
   * transaction inserts spec_release and assigns all unreleased
   * entity_version + file_version rows.
   *
   * 2.1.47 (M17 `wh8x023p`): `variant` — the acceptance variant, reachable
   * ONLY from `acceptShadow` (no channel passes it): `acceptedShadow` and the
   * shadow's entity versions, in the order file → cache → transaction.
   */
  createRelease(
    input: { name: string; description: string },
    actor: ChangedBy,
    variant?: AcceptReleaseVariant,
  ): ReleaseDetail {
    const name = (input.name ?? '').trim();
    const description = (input.description ?? '').trim();
    if (!name) throw new DomainError('VALIDATION', 'release name is required');
    if (isReservedReleaseName(name)) throw new DomainError('RELEASE_NAME_RESERVED', `release name '${name}' is reserved`);
    assertReleaseDescription(description);

    const slug = slugify(name);
    if (variant) return this.createAcceptingRelease(name, description, actor, variant);

    const tx = this.db.transaction(() => {
      this.assertNameFree(name, slug);

      // 2.1.4: ONE ISO 8601 UTC ms stamp — the row's `created_at` and, through
      // the row read back below, the release file's `createdAt`. The column has
      // no default: `datetime('now')` sorts out of time order against ISO text.
      const info = this.db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(name, slug, description, actor, nowIso());
      const releaseId = Number(info.lastInsertRowid);

      this.assignUnreleasedTo(releaseId);

      const row = this.db
        .prepare(`SELECT * FROM spec_release WHERE id = ?`)
        .get(releaseId) as ReleaseRow;
      return row;
    });
    const releaseRow = tx();
    // 2.1.49 (M17 spdg8mon): the order is transaction → file. The `spec_release`
    // cache row was INSERTed inside the transaction (step 1), so there is no
    // separate cache-rebuild step after the file write — the `m29-release-cache`
    // reaction only serves release files brought in from outside the app.
    // The commit is the point of no return: a failed file write is logged and
    // the release stands, without a file and so without a marker
    // (`resolveReleaseCommit` → null, its diff and snapshot answer
    // RELEASE_CONTENT_UNAVAILABLE).
    // The commit-on-release hook is NOT called from here (w6cocvik): the
    // release sequence (`releaseCreateOperation`, `xy3wxevh`) calls it after
    // this returns, whatever the outcome of the file write.
    if (this.releaseStore) {
      try {
        this.releaseStore.write(slug, toReleaseFileData(releaseRow, slug, this.pagesKindRootIds));
      } catch (err) {
        console.error(`[release] failed to write release file for '${name}' — the release stands without a marker:`, err);
      }
    }
    const release = this.toRelease(releaseRow);
    return { ...release, countBreakdown: this.computeCountBreakdown(release.id) };
  }

  /** Steps 2–3 of the algorithm: every unreleased entity version and page version (pages roots) → `releaseId`. */
  private assignUnreleasedTo(releaseId: number): void {
    // M17 `tutwwt5x`: without `entities` the release assigns itself `file_version` rows only.
    if (this.hasEntities) this.db.prepare(`UPDATE entity_version SET release_id = ? WHERE release_id IS NULL`).run(releaseId);
    this.pageVersions.assignToRelease(releaseId, this.pagesKindRootIds);
  }

  /**
   * 2.1.47 (M17 `wh8x023p`) — the acceptance variant of ONE project: the
   * multi-project variant ({@link ReleaseService.createAcceptingReleases})
   * with a list of one.
   */
  private createAcceptingRelease(
    name: string,
    description: string,
    actor: ChangedBy,
    variant: AcceptReleaseVariant,
  ): ReleaseDetail {
    const [release] = ReleaseService.createAcceptingReleases(
      [{ service: this, name, description, shadowEntityVersions: variant.shadowEntityVersions }],
      variant.acceptedShadow,
      actor,
    );
    return release!;
  }

  /**
   * 2.1.121 (M17 `wh8x023p`) — the acceptance variant for a LIST of projects,
   * the projects whose release-flag roots the shadow changes, all sharing
   * `acceptedShadow`. Files → cache → transactions, the reverse of a plain
   * release:
   *   1. the names and descriptions of all projects are validated;
   *   2. the release files of all projects, through the record primitive, each
   *      project's `spec_release` cache row rebuilt in-band — a failed write
   *      is a failure of the operation (the files written so far are removed);
   *   3. the transactions of all projects, in the fixed mutex order (ascending
   *      by the project directory's path, `g4rsukyw`): the shadow's entity
   *      versions and the assignment of the unreleased versions. All of them
   *      run before the first one commits; then they commit in that order.
   * A refusal before the FIRST transaction commits — any project's, the
   * second one's included — rolls them all back and removes the files of all
   * projects, and the removal takes their cache rows with it. The commit of
   * the first transaction is the point of no return: a later project's failed
   * commit throws {@link AcceptedReleasesPartialError} (the files stay, the
   * merge stays open — its undoing is M56's), a failure reading a release
   * back throws {@link AcceptedReleaseCommittedError}. The caller holds the
   * mutexes ({@link ReleaseService.withReleaseMutexes}).
   */
  static createAcceptingReleases(
    projects: readonly AcceptingProjectRelease[],
    acceptedShadow: AcceptedShadow,
    actor: ChangedBy,
  ): ReleaseDetail[] {
    if (projects.length === 0) throw new DomainError('VALIDATION', 'the acceptance variant needs at least one project');
    const order = releaseMutexOrder(projects.map((p) => p.service.cwd));
    if (order.length !== projects.length) {
      throw new DomainError('VALIDATION', 'a project appears more than once in the acceptance variant');
    }
    // 1. Validation of every project, before anything is written.
    const planned = projects
      .map((p) => {
        const store = p.service.releaseStore;
        if (!store) throw new Error('the release store is not wired (server misconfiguration)');
        const { name, description } = p.service.validateReleaseInput(p.name, p.description);
        return {
          service: p.service,
          store,
          name,
          description,
          slug: slugify(name),
          versions: p.shadowEntityVersions,
          rank: order.indexOf(nodePath.resolve(p.service.cwd)),
        };
      })
      .sort((a, b) => a.rank - b.rank);

    // 2. The files of all projects, each with its cache row rebuilt in-band.
    const written: typeof planned = [];
    const removeWritten = (): void => {
      for (const p of written) {
        try {
          p.store.remove(p.slug);
        } catch (err) {
          console.error(`[release] failed to remove the release file '${p.slug}.json' of a refused acceptance:`, err);
        } finally {
          unindexReleaseFile(p.service.db, p.slug);
        }
      }
    };
    const createdAt = nowIso();
    try {
      for (const p of planned) {
        p.store.write(
          p.slug,
          toReleaseFileData(
            {
              name: p.name,
              description: p.description,
              created_at: createdAt,
              created_by: actor,
              accepted_shadow_id: acceptedShadow.id,
              accepted_shadow_sha: acceptedShadow.tipSha,
            },
            p.slug,
            p.service.pagesKindRootIds,
          ),
        );
        written.push(p);
        if (!indexReleaseFile(p.service.db, p.store, p.slug)) {
          throw new Error(`the release file '${p.slug}.json' could not be indexed`);
        }
      }
    } catch (err) {
      removeWritten();
      throw err;
    }

    // 3. The transactions, in the mutex order. Every project's transaction is
    // opened and run before the first one commits, so a refusal of ANY of them
    // (the second project's included) comes before the point of no return:
    // all of them roll back and the files of all projects are removed.
    const open: Database.Database[] = [];
    const rollbackOpen = (from = 0): void => {
      for (const db of open.slice(from)) {
        try {
          if (db.inTransaction) db.exec('ROLLBACK');
        } catch (err) {
          console.error('[release] failed to roll back the transaction of a refused acceptance:', err);
        }
      }
    };
    const ran: Array<{ p: (typeof planned)[number]; row: ReleaseRow }> = [];
    try {
      for (const p of planned) {
        if (!open.includes(p.service.db)) {
          p.service.db.exec('BEGIN');
          open.push(p.service.db);
        }
        // Inside the open transaction `db.transaction` runs as a savepoint.
        ran.push({ p, row: p.service.runAcceptingTransaction(p.slug, p.name, p.versions) });
      }
    } catch (err) {
      rollbackOpen();
      removeWritten();
      throw err;
    }
    // The commits, in the same order. The first commit is the point of no
    // return: a later failed commit leaves the committed releases in place
    // and is reported as partial — the merge stays open (M56 undoes it).
    for (let i = 0; i < open.length; i++) {
      try {
        open[i]!.exec('COMMIT');
      } catch (err) {
        rollbackOpen(i);
        if (i === 0) {
          removeWritten();
          throw err;
        }
        const committedDbs = new Set(open.slice(0, i));
        const failed = planned.find((p) => p.service.db === open[i])!;
        throw new AcceptedReleasesPartialError(
          planned.filter((p) => committedDbs.has(p.service.db)).map((p) => ({ name: p.name, description: p.description })),
          { name: failed.name, description: failed.description },
          err,
        );
      }
    }
    // The transactions committed — a failure from here on never removes a
    // release: it is reported as committed, so the acceptance lands its merge
    // commit instead of rolling back.
    return ran.map(({ p, row }) => {
      try {
        return { ...p.service.toRelease(row), countBreakdown: p.service.computeCountBreakdown(row.id) };
      } catch (err) {
        throw new AcceptedReleaseCommittedError({ name: p.name, description: p.description }, err);
      }
    });
  }

  /**
   * Step 3 of the acceptance variant for this project: the shadow's entity
   * versions (`changed_by = 'agent'`) and the assignment of the unreleased
   * versions to the release the cache row of `slug` holds.
   */
  private runAcceptingTransaction(slug: string, name: string, shadowEntityVersions: readonly ShadowEntityVersion[]): ReleaseRow {
    return this.db.transaction(() => {
      const row = this.db.prepare(`SELECT * FROM spec_release WHERE slug = ?`).get(slug) as ReleaseRow | undefined;
      if (!row) throw new Error(`the release '${name}' is missing from the cache`);
      // M56 `heqel0ut`: without `entities` only the page capture (the reaction chains) remains.
      for (const v of this.hasEntities ? shadowEntityVersions : []) {
        this.versions.createVersion(v.type, v.slug, v.data, 'agent', 'Accepted from a shadow', v.op, v.serializerVersion);
      }
      this.assignUnreleasedTo(row.id);
      return row;
    })();
  }

  // ─── Shadow acceptance ───────────────────────────────────────────────────

  /**
   * 2.1.47: the file-watch side of the acceptance (suppression, in-band
   * chains, page keys) — wired by the project context. Without it the
   * acceptance is unavailable (500): it would merge files no chain captures.
   */
  private acceptRuntime: AcceptShadowRuntime | null = null;
  /**
   * 2.1.64 (M17 `nemiv2qh`): the home directory of the project's workspace,
   * read per call — `null` for a workspace without one. Gates the exemption of
   * the own Run's record directory in the shadow comparison and acceptance.
   */
  private workspaceHome: () => string | null = () => null;
  setWorkspaceHome(read: () => string | null): void {
    this.workspaceHome = read;
  }
  /**
   * 2.1.100 (M56 → M31): the ids of the workspace's projects, read per call —
   * the projects a shadow comparison's `plan` may point at. Unwired: none.
   */
  private workspaceProjects: () => readonly string[] = () => [];
  setWorkspaceProjects(read: () => readonly string[]): void {
    this.workspaceProjects = read;
  }
  /**
   * 2.1.106: the id of this service's project — 2.1.121 (M56 `jssreefn`): its
   * id as one project of the repository in a shadow comparison (the entry
   * plan exemption is gone). Unwired: `null`.
   */
  private projectId: string | null = null;
  setProjectId(projectId: string | null): void {
    this.projectId = projectId;
  }
  /**
   * 2.1.106 (M56 `pxj5amp1` → M31 `t97gncju`): the workspace's projects with
   * their directories (the project records of the workspace description) and
   * display names, read per call — the project a previewed file outside the
   * specification lies in. Unwired: none.
   * 2.1.110: with the project's type (a missing `projectType` reads as a
   * spec project) — 2.1.121: the set E is gone; the type keeps a Codebase
   * project out of the plans roots of the shadow list's plan admission.
   */
  private workspaceProjectDirs: () => ReadonlyArray<WorkspaceProjectDir> = () => [];
  setWorkspaceProjectDirs(read: () => ReadonlyArray<WorkspaceProjectDir>): void {
    this.workspaceProjectDirs = read;
  }
  /**
   * 2.2.20 (M28 `88mvpxhp`, M31 `bblc0pf2`): the subjects of another
   * project's type copy (its record's `projectType`) — its system roots gated by
   * a subject (`plans`) are read from them (`codeRootsFor`), without building
   * its context; an unknown copy (`null`) gives no such root. Wired by the
   * project context; unwired: the host project type registry.
   */
  private capabilitiesOfCopy: CapabilitiesOfCopy = (copy) => hostProjectTypeRegistry().capabilitiesOfCopy(copy);
  setCapabilitiesOfCopy(read: CapabilitiesOfCopy): void {
    this.capabilitiesOfCopy = read;
  }
  setAcceptShadowRuntime(runtime: AcceptShadowRuntime): void {
    this.acceptRuntime = runtime;
  }
  /**
   * 2.1.121 (M17 `wh8x023p`, `g4rsukyw`): the release services of the
   * workspace's built projects, read per call — the projects a shadow
   * acceptance may release in besides this one (those whose release-flag roots
   * the shadow changes). Unwired: none, the acceptance is this project's alone.
   */
  private repoReleaseServices: () => readonly ReleaseService[] = () => [];
  setRepoReleaseServices(read: () => readonly ReleaseService[]): void {
    this.repoReleaseServices = read;
  }

  /**
   * 2.1.121 (M56 `aae2vgem`): announces a release this service's project got
   * from a shadow acceptance run by any project of the repository
   * (`release:created` in that project's room) — wired by the project context.
   * Unwired: nothing is announced.
   */
  private releaseAnnouncer: ((release: ReleaseDetail) => void) | null = null;
  setReleaseAnnouncer(announce: (release: ReleaseDetail) => void): void {
    this.releaseAnnouncer = announce;
  }

  /** The id this project carries in a shadow comparison and acceptance (the set R). */
  private shadowProjectId(): string {
    return this.projectId ?? nodePath.basename(this.cwd);
  }

  /**
   * 2.1.121 (M56 `mghvzn0w`, `qi04ao7g`): this project as one project the
   * acceptance drives — `null` when it cannot take part (no release store, no
   * runtime or entity store wired).
   */
  private acceptProject(): AcceptShadowProject | null {
    const runtime = this.acceptRuntime;
    const entityStore = this.entityStore;
    if (!this.releaseStore || !runtime || !entityStore) return null;
    const gitService = this.gitService;
    return {
      projectId: this.shadowProjectId(),
      db: this.db,
      runtime,
      entities: this.acceptEntities(entityStore),
      agentTurnActive: () => gitService?.agentTurnActive() ?? false,
    };
  }

  /**
   * `createRelease`'s validation of the name and the description that needs
   * no database — trimmed name non-empty and not reserved, description
   * non-empty and of at most {@link MAX_RELEASE_DESCRIPTION_LENGTH} code
   * points. Returns both trimmed.
   */
  validateReleaseFormat(rawName: string, rawDescription: string): { name: string; description: string } {
    const name = (rawName ?? '').trim();
    const description = (rawDescription ?? '').trim();
    if (!name) throw new DomainError('VALIDATION', 'release name is required');
    if (isReservedReleaseName(name)) throw new DomainError('RELEASE_NAME_RESERVED', `release name '${name}' is reserved`);
    assertReleaseDescription(description);
    return { name, description };
  }

  /** The entity side of the acceptance's capture over this project's index (M29). */
  private acceptEntities(entityStore: import('./entity-store.js').EntityStore): AcceptShadowEntities {
    return {
      locate: (abs) => {
        const rel = nodePath.relative(realpathOrSelf(entityStore.root), abs);
        if (!rel || rel.startsWith('..') || nodePath.isAbsolute(rel)) return null;
        const parsed = entityStore.parseRelPath(rel.split(nodePath.sep).join('/'));
        return parsed && this.rawReader.hasTable(parsed.type) ? parsed : null;
      },
      snapshot: (type, slug) => {
        const raw = this.rawReader.getEntity(type as RawEntityType, slug);
        return raw ? this.host.snapshot(type, raw, this.rawReader) : null;
      },
      unchanged: (type, slug, snapshot) => {
        const previous = this.versions.getLatestVersionForEntity(type, slug);
        return (
          !!previous &&
          previous.op !== 'delete' &&
          previous.data !== null &&
          diffEntity(this.host, type, previous.data as SnapshotData, snapshot).op === 'noop'
        );
      },
      payloadVersion: (type) => {
        const version = this.host.getEntity(type)?.payloadVersion;
        return version == null ? null : String(version);
      },
    };
  }

  /**
   * 2.1.47 (M17 `aae2vgem`, spec-operation `accept-shadow`): accept the shadow
   * `body.ref` — `acceptShadow` in `release-accept-shadow.ts` over the M28
   * primitives, the M40 runtimes and the multi-project acceptance variant.
   * 2.1.121 (M56 `aae2vgem`, `nk344dz5`): this service runs the operation for
   * its REPOSITORY (the process-level route picks a built project lying in
   * `repoRoot`); the releases land in every project of `releaseProjects`, the
   * projects driven are the built projects of the repository
   * (`setRepoReleaseServices`). The sequence resolves to the releases with
   * `gitSync` and `gitPush: null`; 2.1.91 (M17 g4rsukyw): the ONE push of the
   * merge commit then runs here, after it and outside the release mutexes,
   * and fills `gitPush`. Every release is announced in its project's room
   * (`release:created`) once it exists and before the push, so a slow remote
   * never delays other tabs learning about it; `onAccepted` runs there too.
   */
  async acceptShadow(
    body: unknown,
    onAccepted?: (accepted: ShadowAcceptResponse) => void,
  ): Promise<ShadowAcceptResponse> {
    const gitService = this.gitService;
    if (!gitService) {
      // Refuse the body first, as the comparison does — then git.
      const request = parseShadowAcceptRequest(body);
      this.validateReleaseFormat(request.name, request.description);
      throw gitUnavailable();
    }
    if (!this.acceptRuntime || !this.entityStore) {
      throw new Error('Accepting the shadow failed: the file-watch runtime is not wired (server misconfiguration).');
    }
    // 2.1.121: the built projects of the repository, read once per call — the
    // acceptance drives those the shadow touches and releases in `releaseProjects`.
    const services = new Map<string, ReleaseService>();
    for (const service of this.shadowRepoServices()) {
      if (!services.has(service.shadowProjectId())) services.set(service.shadowProjectId(), service);
    }
    const servicesOf = (projectIds: readonly string[]): ReleaseService[] =>
      projectIds.map((id) => {
        const service = services.get(id);
        if (!service) throw new Error(`the project '${id}' of the acceptance is not available`);
        return service;
      });
    const accepted = await acceptShadowImpl<ReleaseDetail>(
      {
        cwd: this.cwd,
        git: gitService,
        scope: () => this.resolveShadowDiffScope(),
        validate: (name, description) => this.validateReleaseFormat(name, description),
        validateIn: (projectIds, name, description) => {
          for (const service of servicesOf(projectIds)) service.validateReleaseInput(name, description);
        },
        projects: () => [...services.values()].flatMap((service) => service.acceptProject() ?? []),
        notReady: (absPaths) => this.notReadyProjects(absPaths, new Set(services.keys())),
        withReleaseMutexes: (projectIds, fn) =>
          projectIds.length === 0 ? fn() : ReleaseService.withReleaseMutexes(servicesOf(projectIds), fn),
        createReleases: (input, acceptedShadow, projects) => {
          const list: AcceptingProjectRelease[] = projects.map((p) => ({
            service: servicesOf([p.projectId])[0]!,
            name: input.name,
            description: input.description,
            shadowEntityVersions: p.shadowEntityVersions,
          }));
          const created = ReleaseService.createAcceptingReleases(list, acceptedShadow, 'user');
          // The variant answers in the mutex order (ascending by the project directory).
          const order = releaseMutexOrder(list.map((p) => p.service.cwd));
          const sorted = [...list].sort(
            (a, b) => order.indexOf(nodePath.resolve(a.service.cwd)) - order.indexOf(nodePath.resolve(b.service.cwd)),
          );
          return sorted.map((p, i) => ({ projectId: p.service.shadowProjectId(), release: created[i]! }));
        },
      },
      body,
    );
    // 2.1.91 (M17 w6cocvik / g4rsukyw, M28 sw1u84nn / ezudoqef): the
    // acceptance's channel pushes the branch its merge commit landed on — ONCE,
    // after the sequence has settled, so outside the release mutexes and with
    // the repository lock released; `push()` takes the lock anew and waits for
    // it in the git op queue. Gated like after a plain release commit (`null`
    // when the push gate does not let it through); a failed push never fails
    // the acceptance — its result rides the answer as `gitPush`.
    for (const r of accepted.releases) services.get(r.projectId)?.releaseAnnouncer?.(r.release);
    onAccepted?.(accepted);
    const gitPush = await gitService.pushOnRelease(accepted.gitSync);
    return { ...accepted, gitPush };
  }

  /**
   * 2.1.121 (M56 `1v6myis5`, `ACCEPT_PROJECT_NOT_READY`): the ids of the
   * workspace's projects whose directory (the deepest one) holds one of these
   * ABSOLUTE paths and which are not among the built projects `built`.
   */
  private notReadyProjects(absPaths: readonly string[], built: ReadonlySet<string>): string[] {
    const out = new Set<string>();
    const dirs = this.workspaceProjectDirs().map((p) => ({ id: p.id, dir: realpathOrSelf(p.dir) }));
    for (const abs of absPaths) {
      let best: { id: string; dir: string } | null = null;
      for (const project of dirs) {
        if (!isPathWithin(project.dir, abs)) continue;
        if (!best || project.dir.length > best.dir.length) best = project;
      }
      if (best && !built.has(best.id)) out.add(best.id);
    }
    return [...out].sort();
  }

  /**
   * 2.1.97 (M56 `a6jfkb91`, spec-operation `reject-shadow`): reject the shadow
   * `body.ref` together with the ancestors of its chain whose only end it is —
   * `rejectShadow` in `release-reject-shadow.ts` over the M28 primitive
   * `deleteShadowRefs`. Takes the repository lock (refusing when it is taken),
   * never the release mutex: no release is created, no file and no row is
   * written. No git service wired → the body is refused first, then
   * `GIT_UNAVAILABLE`.
   */
  async rejectShadow(body: unknown): Promise<ShadowRejectResponse> {
    const gitService = this.gitService;
    if (!gitService) {
      parseShadowRejectRequest(body);
      throw rejectGitUnavailable();
    }
    return rejectShadowImpl({ git: gitService }, body);
  }

  /**
   * Mutate the LATEST release only (decyzja 13: implicit last = mutable).
   * Older releases are frozen — not the latest on the release axis
   * (`created_at`, tie by `id`) ⇒ 409 RELEASE_FROZEN.
   *
   * 2.1.125 (M17 `q3ucig61`, `6uqvirjb`, `aqx0bod3`): the scope is `name` and
   * `description` only. Work is never added to an existing release — it
   * enters the next one (`x6t0b4q4`) — so an `assignUnreleased` field in the
   * input is refused with `400 VALIDATION`, and the edit neither takes the
   * release mutex nor refuses `RELEASE_WORKFLOW_RUNNING` nor commits. It runs
   * synchronously in ONE transaction: the "latest on the axis" check and the
   * write of the row, so a release created concurrently makes it
   * `RELEASE_FROZEN`. Then the release file is kept in sync and the answer is
   * the `ReleaseDetail` with its current `countBreakdown`, without `gitSync`.
   */
  async updateRelease(input: UpdateReleaseInput): Promise<UpdateReleaseResponse> {
    if ((input as { assignUnreleased?: unknown }).assignUnreleased !== undefined) {
      throw new DomainError(
        'VALIDATION',
        'assignUnreleased is not accepted: work is never added to an existing release, it enters the next one',
      );
    }
    const tx = this.db.transaction(() => {
      const row = this.findReleaseRow(input.releaseName);
      if (!row) throw new DomainError('RELEASE_NOT_FOUND', `release '${input.releaseName}' not found`);

      assertLatestMutable(this.db, row);

      const nextName = input.name === undefined ? undefined : input.name.trim();
      const nextDescription = input.description === undefined ? undefined : input.description.trim();
      const oldSlug = row.slug;
      let nextSlug: string | undefined;

      if (nextName !== undefined) {
        if (!nextName) throw new DomainError('VALIDATION', 'release name is required');
        // Only reject 'current' when the name is actually CHANGING to it — a
        // no-op resubmit of an already-reserved legacy name (pre-migration
        // data, or synced from disk) must not block unrelated edits like a
        // description update (0.1.122 code-review fix).
        if (nextName !== row.name) {
          if (isReservedReleaseName(nextName)) {
            throw new DomainError('RELEASE_NAME_RESERVED', `release name '${nextName}' is reserved`);
          }
          const conflict = this.db
            .prepare(`SELECT 1 FROM spec_release WHERE name = ? AND id != ?`)
            .get(nextName, row.id);
          if (conflict) {
            throw new DomainError('RELEASE_NAME_CONFLICT', `release name '${nextName}' already exists`);
          }
          nextSlug = slugify(nextName);
          if (nextSlug !== oldSlug) {
            const slugConflict = this.db
              .prepare(`SELECT name FROM spec_release WHERE slug = ? AND id != ?`)
              .get(nextSlug, row.id) as { name: string } | undefined;
            if (slugConflict) {
              throw new DomainError(
                'RELEASE_SLUG_CONFLICT',
                `release name '${nextName}' resolves to the same identifier as existing release '${slugConflict.name}'`,
              );
            }
          }
        }
      }
      if (nextDescription !== undefined) assertReleaseDescription(nextDescription);

      if (nextName !== undefined || nextDescription !== undefined) {
        this.db
          .prepare(
            `UPDATE spec_release
             SET name = COALESCE(?, name),
                 slug = COALESCE(?, slug),
                 description = COALESCE(?, description)
             WHERE id = ?`,
          )
          .run(nextName ?? null, nextSlug ?? null, nextDescription ?? null, row.id);
      }

      const editedRow = this.db
        .prepare(`SELECT * FROM spec_release WHERE id = ?`)
        .get(row.id) as ReleaseRow;
      return { releaseId: row.id, oldSlug, editedRow };
    });
    const { releaseId, oldSlug, editedRow } = tx();

    // 0.1.118: keep the on-disk identity file in sync — a rename moves it
    // (remove old + write new), a description-only edit just rewrites content
    // at the same slug. Legacy releases (no slug — born before this feature,
    // never renamed since) are left without a file, tolerated gracefully.
    if (this.releaseStore && editedRow.slug) {
      try {
        if (oldSlug && oldSlug !== editedRow.slug) {
          this.releaseStore.remove(oldSlug);
        }
        this.releaseStore.write(
          editedRow.slug,
          toReleaseFileData(editedRow, editedRow.slug, this.pagesKindRootIds),
        );
      } catch (err) {
        console.error(`[release] failed to sync release file for '${editedRow.name}':`, err);
      }
    }

    return this.getReleaseById(releaseId);
  }

  // ─── Snapshots & diffs ───────────────────────────────────────────────────

  /**
   * 2.1.111 (M17 `yukdkiup`): the full state at the end of a release — NOT the
   * delta of that release. The state is `snapshot(vN)` (`x6t0b4q4`): every
   * file under the release pathspecs, read from git in the tree of the
   * release's commit-marker (`resolveReleaseState`) — a page as its file's
   * content, an entity as the record of its file. The version tables are
   * neither its source nor its fallback, so a clone without a local database
   * answers exactly like an installation with the full version history.
   *
   * No marker for this release (`resolveReleaseCommit` → `null`) ⇒
   * `RELEASE_CONTENT_UNAVAILABLE` (409); the successor's marker plays no part.
   */
  async getReleaseSnapshot(releaseId: number, scope?: SnapshotScope): Promise<SpecSnapshot> {
    const row = this.findReleaseRowById(releaseId);
    if (!row) throw new DomainError('RELEASE_NOT_FOUND', `release #${releaseId} not found`);
    const sha = await this.resolveReleaseState(row);
    const release = this.toRelease(row);
    // The content at a commit never changes, so a FULL snapshot is cached under
    // the marker's SHA (plus what shapes the rows: the active types' payload
    // versions and the pathspecs). The cache holds the promise, so concurrent
    // requests for the same state share one computation. A scoped request reads
    // only its rows — unless the full snapshot is already at hand.
    const key = this.snapshotCacheKey(sha);
    const cached = this.snapshotCache.get(key);
    if (cached) {
      // Refresh the entry's place in the LRU order.
      this.snapshotCache.delete(key);
      this.snapshotCache.set(key, cached);
      return { ...scopeSnapshot(await cached, scope), release };
    }
    if (scope) return this.readSnapshot(release, sha, scope);
    const pending = this.readSnapshot(release, sha).catch((err: unknown) => {
      this.snapshotCache.delete(key);
      throw err;
    });
    this.snapshotCache.set(key, pending);
    while (this.snapshotCache.size > SNAPSHOT_CACHE_MAX) {
      this.snapshotCache.delete(this.snapshotCache.keys().next().value!);
    }
    // The cached rows are shared — the release meta is always the current row's.
    return { ...(await pending), release };
  }

  /** Full snapshots by `snapshotCacheKey`, least recently used first. */
  private readonly snapshotCache = new Map<string, Promise<SpecSnapshot>>();

  private snapshotCacheKey(sha: string): string {
    return [
      sha,
      JSON.stringify(this.snapshotSerializerVersions()),
      String(this.hasEntities),
      ...this.resolveGitDiffScope().pathspecs,
    ].join('\0');
  }

  /** Each active entity type's integer `payloadVersion` (stringified), plus the page serializer's semver. */
  private snapshotSerializerVersions(): Record<string, string> {
    const versions: Record<string, string> = {};
    for (const module of this.host.listEntities()) {
      // The type's integer `payloadVersion`, stringified — `page` below stays a
      // semver because a page is a file, not an entity type.
      versions[module.type] = String(module.payloadVersion);
    }
    versions.page = this.pageSerializer.version;
    return versions;
  }

  /**
   * 2.1.125 (M17 `0v4jn7hz`): the working tree over the release pathspecs —
   * every file on disk, whatever is committed — in the shape of a release
   * snapshot: what `release_diff` projects its right side against for
   * `toReleaseName: "current"`. A commit changes no file of the working tree,
   * so it leaves this snapshot as it was. Listed by git (tracked and untracked
   * files alike) and read off disk; never composed from the version tables,
   * which are a local log of writes, not the carrier of `current`.
   */
  async getWorkingTreeSnapshot(scope?: SnapshotScope): Promise<SpecSnapshot> {
    return this.readSnapshot(
      { id: 0, name: CURRENT_RELEASE_NAME, description: '', createdBy: 'user', createdAt: '' },
      null,
      scope,
    );
  }

  /**
   * Reads every release-pathspec file of one state — a commit-ish, or the
   * working tree for `state === null` — into a `SpecSnapshot`. The file list is
   * the two-state core's diff from git's empty tree to that state, classified
   * by the same rules (`classifyChangedFiles`), so a snapshot and a delta never
   * disagree about which file is a page, which an entity and which neither.
   *
   * SCOPE = ACTIVE modules (`listEntities()`): a snapshot only names types this
   * host can diff and upgrade; without the `entities` capability it carries
   * pages alone. An entity payload is brought to the type's current shape (its
   * `payloadVersion` marker dropped, the system fields kept); a file that cannot
   * be read or parsed is left out and logged rather than failing the snapshot.
   */
  private async readSnapshot(release: Release, state: string | null, scope?: SnapshotScope): Promise<SpecSnapshot> {
    const { git } = this.requireGitTrack();
    const serializerVersions = this.snapshotSerializerVersions();
    const activeTypes = new Set(this.hasEntities ? this.host.listEntities().map((m) => m.type) : []);
    // Nothing asked for — no git at all.
    if (scope && scope.entities.size === 0 && scope.pages.size === 0) {
      return { release, serializer_versions: serializerVersions, entities: [], pages: [] };
    }
    // A scope with no entity leaves the entity root out of the listing too.
    const roots = this.resolveGitDiffScope(scope && scope.entities.size === 0 ? { includeEntities: false } : undefined);
    const repo = await git.probeRepo();
    if (!repo) throw new Error('[release] no git repository was detected for the project — its release state cannot be read');
    const listed = state === null
      ? await git.diffRefToWorkingTree(EMPTY_TREE, roots.pathspecs, repo)
      : await git.diffRefs(EMPTY_TREE, state, roots.pathspecs, repo);
    if (!listed) throw new Error(`[release] listing the files of '${state ?? 'the working tree'}' from git failed`);
    const classified = classifyChangedFiles(listed.files, roots);
    const entities = classified.entities.filter(
      (c) => activeTypes.has(c.type) && (!scope || scope.entities.has(`${c.type}|${c.slug}`)),
    );
    const pages = scope ? classified.pages.filter((c) => scope.pages.has(c.relPath)) : classified.pages;
    // A state from git is read through ONE `git cat-file --batch` process, not a
    // process per file (a full snapshot is thousands of files).
    const reader = state === null ? null : git.openBlobReader(repo);
    const read = (absPath: string): Promise<string | null> =>
      state === null ? readWorkingTreeFile(absPath) : reader!.read(state, absPath);
    // Upgrade warnings are summarised per type at the end — one line each, not
    // one per entity on every snapshot.
    const upgradeWarnings = new Map<string, string[]>();

    let entityRows: Array<SpecSnapshotEntityRow | null>;
    let pageRows: Array<SpecSnapshotPageRow | null>;
    try {
      entityRows = await mapBounded(
        entities,
        DELTA_READ_CONCURRENCY,
        async (c): Promise<SpecSnapshotEntityRow | null> => {
          const text = await read(c.absPath);
          if (text === null) {
            console.warn(`[release] snapshot: could not read entity file ${c.type}/${c.slug} — left out`);
            return null;
          }
          try {
            const raw = JSON.parse(text) as SnapshotData;
            const upgraded = upgradeCapture(this.host.getEntity(c.type), stripPayloadVersion(raw), readPayloadVersion(raw));
            if (upgraded.warnings.length > 0) {
              const list = upgradeWarnings.get(c.type) ?? [];
              list.push(...upgraded.warnings);
              upgradeWarnings.set(c.type, list);
            }
            return { type: c.type, slug: c.slug, op: 'create', data: upgraded.data };
          } catch (err) {
            console.warn(`[release] snapshot: entity file ${c.type}/${c.slug} does not parse — left out:`, err instanceof Error ? err.message : String(err));
            return null;
          }
        },
      );
      pageRows = await mapBounded(pages, DELTA_READ_CONCURRENCY, async (c): Promise<SpecSnapshotPageRow | null> => {
        const text = await read(c.absPath);
        if (text === null) {
          console.warn(`[release] snapshot: could not read page '${c.rootId}/${c.relPath}' — left out`);
          return null;
        }
        try {
          return { path: c.relPath, op: 'create', data: this.pageSerializer.snapshotFromContent(c.relPath, text) };
        } catch (err) {
          console.warn(`[release] snapshot: page '${c.rootId}/${c.relPath}' does not parse — left out:`, err instanceof Error ? err.message : String(err));
          return null;
        }
      });
    } finally {
      reader?.close();
    }
    for (const [type, warnings] of upgradeWarnings) {
      const more = warnings.length > 1 ? ` (+${warnings.length - 1} more)` : '';
      console.warn(`[release] snapshot of '${release.name}': ${type}: ${warnings.length} payload upgrade warning(s); first: ${warnings[0]}${more}`);
    }

    return {
      release,
      serializer_versions: serializerVersions,
      entities: entityRows
        .filter((r): r is SpecSnapshotEntityRow => r !== null)
        .sort((a, b) => a.type.localeCompare(b.type) || a.slug.localeCompare(b.slug)),
      pages: pageRows
        .filter((r): r is SpecSnapshotPageRow => r !== null)
        .sort((a, b) => a.path.localeCompare(b.path)),
    };
  }

  /**
   * The git track's two wired collaborators. Git is a requirement of the system
   * (2.1.111): an unwired service is a server misconfiguration, never a state
   * to fall back from.
   */
  private requireGitTrack(): { git: GitService; store: ReleaseFileStore } {
    if (!this.gitService || !this.releaseStore) {
      throw new Error('the release git track is not wired (server misconfiguration): GitService and ReleaseFileStore are required');
    }
    return { git: this.gitService, store: this.releaseStore };
  }

  /**
   * The commit-marker of `row` — the commit that introduced its release file,
   * searched in the history of every ref outside the shadow namespace
   * (`resolveReleaseCommit`). `null` there (no slug, an uncommitted file, a
   * marker only in a shadow ref, no repository) ⇒ `RELEASE_CONTENT_UNAVAILABLE`
   * naming `row` (M17 `s7554pgt`).
   */
  private async requireReleaseMarker(row: ReleaseRow): Promise<string> {
    const { git, store } = this.requireGitTrack();
    const sha = row.slug ? await git.resolveReleaseCommit(nodePath.join(store.root, `${row.slug}.json`)) : null;
    if (!sha) {
      throw new DomainError(
        'RELEASE_CONTENT_UNAVAILABLE',
        `the content of release '${row.name}' cannot be read: its release file is not in the history of any ref outside the shadow namespace`,
      );
    }
    return sha;
  }

  /**
   * 2.1.125 (M17 `x6t0b4q4`): the state of `row` — `snapshot(vN)` — is the tree
   * of its OWN commit-marker, the commit that introduced its release file
   * (`requireReleaseMarker`). When that marker is a shadow acceptance's merge
   * commit, its tree is the master after the acceptance. The state depends on
   * no other release's marker and on no moving ref: a frozen release reads the
   * same whether or not its successor's marker resolves, and a commit without
   * a marker leaves the latest release's state unchanged. Only a missing marker
   * of `row` itself ⇒ `RELEASE_CONTENT_UNAVAILABLE` naming it (`s7554pgt`).
   * There is no fallback. A marker shared by several releases (absorbed by one
   * commit) gives them one state, so a diff between them is empty — M28
   * `n4itjpu6`. Returns the marker's full SHA.
   */
  private async resolveReleaseState(row: ReleaseRow): Promise<string> {
    return this.requireReleaseMarker(row);
  }

  /**
   * 2.1.129 (M17 `al781pxg`): the content of one file in the state of
   * `release` — the tree of its commit-marker (`x6t0b4q4`), read with M28's
   * `readFileAtRef` (`peiriksv`) at the marker's SHA, never a branch name. A
   * commit after the marker, a change on disk or uncommitted work leave the
   * answer as it was. `path` is relative to the dir of the root `rootId`; a
   * root without the `release` flag, a path outside its root or in its
   * namespace's exclusions is not part of the release state ⇒ `path-not-found`.
   *
   * No marker ⇒ `RELEASE_CONTENT_UNAVAILABLE` (`s7554pgt`). `path-not-found`,
   * `binary` and `ok` with `truncated` go back to the caller as they are —
   * there is no fallback to the disk or to the version tables. A service
   * method, not a catalog operation: no operation record, no channel.
   */
  async readReleaseFile(
    release: Release,
    rootId: string,
    path: string,
    opts?: { limit?: number },
  ): Promise<ReleaseFileResult> {
    const row = this.findReleaseRowById(release.id);
    if (!row) throw new DomainError('RELEASE_NOT_FOUND', `release '${release.name}' not found`);
    const sha = await this.requireReleaseMarker(row);
    const { git } = this.requireGitTrack();
    const root = this.releaseFileRoot(rootId);
    if (!root || nodePath.isAbsolute(path)) return { kind: 'path-not-found' };
    const abs = nodePath.resolve(root.dir, path);
    const rel = nodePath.relative(root.dir, abs);
    if (rel === '' || rel.startsWith('..') || nodePath.isAbsolute(rel)) return { kind: 'path-not-found' };
    const relPosix = rel.split(nodePath.sep).join('/');
    if (root.excludes?.(relPosix)) return { kind: 'path-not-found' };
    // The dirs that are never release content (briefs/patches) stay out even
    // under a root that spans the whole project.
    const { excluded } = this.resolveGitDiffScope();
    if (root.dir !== realpathOrSelf(this.releaseStore!.root)
      && excluded.some((d) => abs === d || abs.startsWith(d + nodePath.sep))) {
      return { kind: 'path-not-found' };
    }
    const repo = await git.probeRepo();
    if (!repo?.rootPath) {
      throw new Error(`[release] no git repository was detected for the project — the state of '${row.name}' cannot be read`);
    }
    const repoRel = nodePath.relative(repo.rootPath, abs);
    if (repoRel === '' || repoRel.startsWith('..') || nodePath.isAbsolute(repoRel)) return { kind: 'path-not-found' };
    const limit = opts?.limit ?? RELEASE_FILE_READ_LIMIT;
    const result = await git.readFileAtRef(sha, repoRel.split(nodePath.sep).join('/'), limit);
    if (!result) throw new Error(`[release] reading '${rootId}/${relPosix}' at the marker of '${row.name}' from git failed`);
    switch (result.status) {
      case 'ok':
        return { kind: 'ok', content: result.content, truncated: result.truncated };
      case 'binary':
        return { kind: 'binary' };
      case 'path-not-found':
        return { kind: 'path-not-found' };
      default:
        // `ref-not-found`: the marker SHA is gone from the repository.
        throw new DomainError(
          'RELEASE_CONTENT_UNAVAILABLE',
          `the content of release '${row.name}' cannot be read: its marker commit is not in the repository`,
        );
    }
  }

  /**
   * 2.1.129 (M66 `1rjdg8u6`, `vhzwphy5`): the full SHA of the commit-marker of
   * `release` — the `releaseSha` a workflow run keeps in its run file. No
   * marker ⇒ `RELEASE_CONTENT_UNAVAILABLE` (`s7554pgt`), as for every read of
   * the release's state.
   */
  async releaseMarkerSha(release: Release): Promise<string> {
    const row = this.findReleaseRowById(release.id);
    if (!row) throw new DomainError('RELEASE_NOT_FOUND', `release '${release.name}' not found`);
    return this.requireReleaseMarker(row);
  }

  /**
   * 2.1.129 (M66 `1rjdg8u6`, `1pt9rpzs`): the release of this project whose
   * commit-marker is `markerSha` (a full SHA, or a prefix of at least 7
   * characters), newest first; `RELEASE_CONTENT_UNAVAILABLE` when no release
   * of this project has that marker in the history — the start with an
   * explicit sha and the resume of a run read their description through it.
   */
  async releaseOfMarker(markerSha: string): Promise<{ release: Release; sha: string }> {
    const wanted = markerSha.trim().toLowerCase();
    if (/^[0-9a-f]{7,64}$/.test(wanted)) {
      for (const release of this.listReleases()) {
        const row = this.findReleaseRowById(release.id);
        if (!row) continue;
        let sha: string;
        try {
          sha = await this.requireReleaseMarker(row);
        } catch (err) {
          if (err instanceof DomainError && err.code === 'RELEASE_CONTENT_UNAVAILABLE') continue;
          throw err;
        }
        if (sha.toLowerCase().startsWith(wanted)) return { release, sha };
      }
    }
    throw new DomainError(
      'RELEASE_CONTENT_UNAVAILABLE',
      `the commit ${JSON.stringify(markerSha)} is not the marker of a release of this project in the history of any ref outside the shadow namespace`,
    );
  }

  /**
   * The release-flag root `rootId` with its realpath'd dir and namespace
   * exclusions — a `pages` root, the `entities` root, a file-branch root (the
   * code root, the workflow description root) or the `releases` root. `null`
   * for any other id: such a root is outside the release pathspecs.
   */
  private releaseFileRoot(rootId: string): { dir: string; excludes?: (relPath: string) => boolean } | null {
    const pageIndex = this.pagesKindRootIds.indexOf(rootId);
    if (pageIndex >= 0) return { dir: realpathOrSelf(this.pagesKindRootDirs[pageIndex]!) };
    const fileRoot = this.fileRoots.find((r) => r.rootId === rootId);
    if (fileRoot) return { dir: fileRoot.dir, excludes: fileRoot.excludes };
    if (rootId === 'entities') {
      const entitiesAbs = realpathOrSelf(this.entityStore?.root ?? nodePath.resolve(this.cwd, systemRootDir('entities')));
      const inRelease = this.releaseFlagRootDirs
        ? this.releaseFlagRootDirs.some((d) => realpathOrSelf(d) === entitiesAbs)
        : true;
      return inRelease ? { dir: entitiesAbs } : null;
    }
    if (rootId === 'releases' && this.releaseStore) return { dir: realpathOrSelf(this.releaseStore.root) };
    return null;
  }

  /**
   * 2.1.125 (M17 `phk61eqo`): `tree(refA)..working-tree`. The right side is
   * the live working tree — not a state of the repository — so this is not the
   * two-state core: it lists files with `diffRefToWorkingTree` (every file whose
   * working-tree content differs from `refA`'s tree: changes committed after
   * `refA` and uncommitted ones alike, untracked files included) and reads the
   * NEW side straight off disk. It reuses the
   * core's classification and per-file diffs, so both paths classify and diff a
   * changed file the same way. `refA` is a release's marker, or git's empty tree.
   */
  private async diffAgainstWorkingTree(
    refA: string,
    opts?: PageScopeOpts,
    read: { sides?: ReleaseReadSides; log?: ReleaseReadLog } = {},
  ): Promise<Pick<RawDelta, 'entities' | 'pages' | 'files'>> {
    const { git } = this.requireGitTrack();
    const roots = this.resolveGitDiffScope(opts);
    // Probed ONCE (`probeRepo`: a single `rev-parse`), shared by the file list
    // and every `showFile` below — the boot backfill commit alone marks every
    // entity file modified.
    const repo = await git.probeRepo();
    if (!repo) throw new Error('[release] no git repository was detected for the project — the unreleased diff cannot be read');
    const gitDiff = await git.diffRefToWorkingTree(refA, roots.pathspecs, repo);
    if (!gitDiff) throw new Error('[release] listing the working-tree changes from git failed');

    const { entities, pages, files } = classifyChangedFiles(gitDiff.files, roots);
    // The old side through ONE `git cat-file --batch` process, not one per file.
    const reader = git.openBlobReader(repo);
    const readOld = (absPath: string): Promise<string | null> => reader.read(refA, absPath);
    const readOldBytes = async (absPath: string): Promise<Buffer | null> => {
      if (reader.readBytes) return reader.readBytes(refA, absPath);
      const text = await readOld(absPath);
      return text === null ? null : Buffer.from(text, 'utf8');
    };
    try {
      return {
        entities: await diffChangedEntities(entities, readOld, readWorkingTreeFile, this.host, undefined, read),
        pages: await diffChangedPages(pages, readOld, readWorkingTreeFile, this.pageSerializer, 'getUnreleasedDiff', read),
        files: files.length > 0 ? await diffChangedFiles(files, readOldBytes, readWorkingTreeBytes) : [],
      };
    } finally {
      reader.close();
    }
  }

  /**
   * 2.1.46 (M17 `jssreefn`, spec-operation `shadow-diff`): the comparison of the
   * shadow `ref` (its ref name without `refs/runs/`) with the master — what the
   * master's specification becomes once the shadow is accepted. The git track
   * only, never SQLite: no git service or no repository is
   * `GIT_UNAVAILABLE`. Read-only and takes no repository lock. The modes, flags
   * and refusals are `computeShadowDiff`'s (`release-shadow-diff.ts`); this
   * method hands it the git primitives and the roots of the delta — the same
   * roots the release diff's git track uses. A missing release store is a
   * wiring fault (500, `resolveShadowDiffScope`), never `GIT_UNAVAILABLE`.
   */
  async shadowDiff(ref: unknown): Promise<ShadowDiffResponse> {
    const gitService = this.gitService;
    if (!gitService) {
      requireShadowRef(ref);
      throw gitUnavailable();
    }
    return computeShadowDiff(
      {
        git: gitService,
        scope: () => this.resolveShadowDiffScope(),
      },
      ref,
    );
  }

  /**
   * 2.1.121 (M56 `22u3o5bx`): the root of the repository this service's git
   * service detects (`rootPath`), `null` without a git service or a
   * repository — how the process-level shadow routes pick a project of the
   * repository named by `repoRoot`.
   */
  async shadowRepoRoot(): Promise<string | null> {
    const repo = await this.gitService?.probeRepo();
    return repo?.rootPath ?? null;
  }

  /**
   * 2.1.121 (M56 L13 set D): the entity of a conflicted ABSOLUTE path in a
   * root of kind `entities` of THIS project (read by KIND, mapped by M29's
   * entity-file layout), `null` outside it or without the capability
   * `entities` (`heqel0ut`).
   */
  shadowEntityOf(abs: string): { type: string; slug: string } | null {
    const entityStore = this.entityStore;
    if (!this.hasEntities || !entityStore) return null;
    // The one root of kind `entities` sits where the entity store is rooted (as in the delta's roots).
    const rel = nodePath.relative(realpathOrSelf(entityStore.root), abs);
    if (!rel || rel.startsWith('..') || nodePath.isAbsolute(rel)) return null;
    return entityStore.parseRelPath(rel.split(nodePath.sep).join('/')) ?? null;
  }

  /**
   * 2.1.121 (M56 `jssreefn`, L13 set R): this project as one project of the
   * repository in a shadow comparison — its registry roots (the page roots,
   * the system roots, the code roots of kind `sources`) each with its
   * release flag, and its two-state delta over its own release roots (the
   * `files` dimension included). `null` without a release store.
   */
  shadowScopeProject(): ShadowScopeProject | null {
    if (!this.releaseStore) return null;
    const projectId = this.shadowProjectId();
    const deltaRoots = this.resolveGitDiffScope({ includeFiles: true });
    const releasesDir = realpathOrSelf(this.releaseStore.root);
    const releaseDirs = new Set(deltaRoots.pathspecs.filter((d) => d !== releasesDir));
    const fileRoots = deltaRoots.fileRoots ?? [];
    const roots: ShadowScopeRoot[] = [
      ...this.pagesKindRootIds.map((id, i) => {
        const dir = realpathOrSelf(nodePath.resolve(this.cwd, this.pagesKindRootDirs[i]!));
        return { rootId: id, kind: PAGES_KIND as RootKind, dir, release: releaseDirs.has(dir) };
      }),
      ...this.presentSystemRoots().map((r) => {
        const dir =
          r.kind === 'entities'
            ? deltaRoots.entities.dir
            : r.kind === 'releases'
              ? releasesDir
              : realpathOrSelf(nodePath.resolve(this.cwd, r.dir));
        return { rootId: r.id, kind: r.kind, dir, release: r.kind !== 'releases' && releaseDirs.has(dir) };
      }),
      ...fileRoots.map((r) => ({ rootId: r.rootId, kind: 'sources' as RootKind, dir: r.dir, release: true, excludes: r.excludes })),
    ];
    const gitService = this.gitService;
    return {
      projectId,
      projectName: this.workspaceProjectDirs().find((p) => p.id === projectId)?.name ?? projectId,
      kind: fileRoots.length > 0 ? 'files' : 'spec',
      roots,
      delta: async (left, right, repo, before) =>
        gitService
          ? computeTwoStateDelta(
              { git: gitService, pageSerializer: this.pageSerializer, host: this.host },
              left,
              right,
              deltaRoots,
              { repo, deletedBefore: before },
            )
          : null,
    };
  }

  /**
   * 2.1.121 (M56 L13 `n8q4uesw`): this service and the release services of
   * the workspace's other built projects (`setRepoReleaseServices`), one per
   * project directory — the projects whose roots make the set R of a shadow
   * comparison. A project lying in another repository holds no path of this
   * one, so it is harmless in the list.
   */
  private shadowRepoServices(): ReleaseService[] {
    const out: ReleaseService[] = [this];
    const seen = new Set([nodePath.resolve(this.cwd)]);
    for (const service of this.repoReleaseServices()) {
      const key = nodePath.resolve(service.cwd);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(service);
    }
    return out;
  }

  /**
   * 2.1.98 (M56 `m3ygqn8g`, spec-operation `shadow-conflict`): the conflict
   * preview of the file `path` of the shadow `ref` — its conflict hunks off the
   * trial merge computed at the moment of the read. Git only: no git service
   * or no repository is `GIT_UNAVAILABLE`. Read-only, no repository
   * lock. The refusals and the split are `computeShadowConflict`'s
   * (`release-shadow-conflict.ts`); this method hands it the git primitives
   * and the entity of a conflicted file: set D (M56 `n8q4uesw`) — the roots
   * of kind `entities` of the registry, read by KIND — mapped by M29's
   * entity-file layout (`EntityStore.parseRelPath`), and empty without the
   * capability `entities` (`heqel0ut`).
   */
  async shadowConflict(ref: unknown, path: unknown): Promise<ShadowConflictResponse> {
    const gitService = this.gitService;
    if (!gitService) {
      requireShadowRef(ref);
      requireConflictPath(path);
      throw gitUnavailable();
    }
    return computeShadowConflict(
      {
        git: gitService,
        // 2.1.121 (M56 L13 set D): the roots of kind `entities` of every project of the repository.
        entityOf: (abs) => {
          for (const service of this.shadowRepoServices()) {
            const entity = service.shadowEntityOf(abs);
            if (entity) return entity;
          }
          return null;
        },
      },
      ref,
      path,
    );
  }

  /**
   * 2.1.106 (M56 `pxj5amp1`, spec-operation `shadow-file-diff`): the preview
   * of the file `path` of the shadow `ref` — one path of the comparison's
   * `outsideProjectFiles` (2.1.121) computed at the moment of the read, as its diff between
   * the merge-base and the tip. Git only: no git service or no repository is
   * `GIT_UNAVAILABLE`. Read-only, no repository lock. The
   * refusals and the hunks are `computeShadowFileDiff`'s
   * (`release-shadow-file-diff.ts`); this method hands it the git primitives,
   * the comparison's scope and the workspace project whose directory holds a
   * path (`setWorkspaceProjectDirs`).
   * 2.1.110 (M56 `upfhq49v`): also one path of the comparison's `planFiles`.
   * 2.1.139 (M56 `upfhq49v`, `pxj5amp1`): also one path of `projects[].files`
   * of a group with a code root, on the sides of the comparison's delta.
   */
  async shadowFileDiff(ref: unknown, path: unknown): Promise<ShadowFileDiffResponse> {
    const gitService = this.gitService;
    if (!gitService) {
      requireShadowRef(ref);
      requireOutsideSpecPath(path);
      throw gitUnavailable();
    }
    return computeShadowFileDiff(
      {
        git: gitService,
        scope: () => this.resolveShadowDiffScope(),
        projectOf: (abs) => {
          // The deepest directory holding the path (projects are never nested, M31 — a guard, not a rule).
          let best: { id: string; name: string; depth: number } | null = null;
          for (const project of this.workspaceProjectDirs()) {
            const dir = realpathOrSelf(project.dir);
            if (!isPathWithin(dir, abs)) continue;
            if (!best || dir.length > best.depth) best = { id: project.id, name: project.name, depth: dir.length };
          }
          return best ? { id: best.id, name: best.name } : null;
        },
      },
      ref,
      path,
    );
  }

  /**
   * 2.1.110 (M28 `dadc3w49` → M56): the plan admission of the shadow list,
   * wired into the git service (`GitService.setShadowPlanAdmission`) — is the
   * shadow, which changes no release content, a Remote Run shadow with a `plan`
   * artifact (2.1.121, M28 `88mvpxhp`: of any project of the repository)
   * carrying plan files the acceptance admits
   * (`shadowAdmittedByPlans`, over the comparison's scope)? `false` without a
   * git service; a failure rejects (the git service logs it and drops the
   * shadow).
   */
  async shadowListAdmitsByPlans(shadow: { id: string; tipSha: string; baseSha: string }, rootPath: string): Promise<boolean> {
    const gitService = this.gitService;
    if (!gitService) return false;
    return shadowAdmittedByPlans(gitService, shadow, this.resolveShadowDiffScope(), rootPath);
  }

  /**
   * The roots of the shadow comparison: the release diff's `DeltaRoots` and
   * every registry root with its kind. No release store wired → a plain
   * `Error` (500): the server was assembled without it — not a refusal of the
   * request, and not a statement about git.
   */
  private resolveShadowDiffScope(): ShadowDiffScope {
    if (!this.releaseStore) {
      throw new Error('The shadow comparison failed: the release store is not wired (server misconfiguration).');
    }
    const roots = this.resolveGitDiffScope();
    // The system roots served by a store sit where that store is rooted.
    const storeDirs: Partial<Record<RootKind, string>> = {
      entities: roots.entities.dir,
      releases: realpathOrSelf(this.releaseStore.root),
    };
    const registryRoots = [
      ...this.pagesKindRootDirs.map((d) => ({ kind: PAGES_KIND, dir: realpathOrSelf(nodePath.resolve(this.cwd, d)) })),
      ...this.presentSystemRoots().map((r) => ({ kind: r.kind, dir: storeDirs[r.kind] ?? realpathOrSelf(nodePath.resolve(this.cwd, r.dir)) })),
    ];
    // 2.1.110 (M28 `88mvpxhp`): the roots of kind `plans` of the workspace's projects —
    // the current project's from its registry (by the KIND), another project's at the fixed dir of
    // the system root (`id = kind`). 2.2.20 (M31 `bblc0pf2`): another project has a plans root only
    // when the subjects of its record's type copy hold `plans` (`codeRootsFor`) — no type slug is
    // compared, no context is built; an unknown copy gives none.
    // Read by the plan admission of the shadow list (no set E any more, 2.1.121).
    // 2.2.20 (M01 `dklcl4nf`): the current project's `plans` root only when present in its registry.
    const plansRoot = codeKindAddress('plans');
    const planRoots: ShadowPlanRoot[] = [];
    if (this.projectId !== null) {
      for (const root of registryRoots) {
        if (root.kind === 'plans') planRoots.push({ projectId: this.projectId, rootId: plansRoot.id, dir: root.dir });
      }
    }
    for (const p of this.workspaceProjectDirs()) {
      if (p.id === this.projectId) continue;
      const capabilities = this.capabilitiesOfCopy(p.projectType);
      if (!capabilities || !codeRootsFor(capabilities).some((r) => r.kind === 'plans')) continue;
      planRoots.push({
        projectId: p.id,
        rootId: plansRoot.id,
        dir: realpathOrSelf(nodePath.resolve(p.dir, systemRootDir('plans'))),
      });
    }
    // 2.1.121 (M56 L13 set R): the projects of the repository — this one and the other built ones.
    const projects = this.shadowRepoServices()
      .flatMap((service) => service.shadowScopeProject() ?? [])
      .sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0));
    return {
      roots,
      registryRoots,
      workspaceHome: this.workspaceHome(),
      workspaceProjectIds: new Set(this.workspaceProjects()),
      workspaceProjectNames: new Map(this.workspaceProjectDirs().map((p) => [p.id, p.name])),
      projectId: this.projectId,
      planRoots,
      projects,
    };
  }

  /**
   * The roots of the git track (`DeltaRoots`), shared by both git-anchored
   * branches: realpath'd release-flag root dirs as pathspecs plus the
   * `releases` root, the (optionally narrowed) `kind: pages` roots for page
   * attribution, the `entities` root, and the dirs that are never delta
   * content (`releases`; the briefs/patches system roots).
   *
   * 2.1.125 (M17 `x6t0b4q4`, `87eua06x`): the `releases` root is a pathspec but
   * an EXCLUDED dir, so `classifyChangedFiles` drops every release file of a
   * delta — a modified one (a rename or a new description of the latest
   * release) never enters `current` nor the unreleased counter. Only adding or
   * removing a release file — a release appearing on or leaving the axis —
   * moves `current`, and it does so by changing which marker is the latest
   * (`resolveReleaseCommit`, `--diff-filter=A`), never as a delta entry.
   *
   * 0.2.102: the page filter becomes a list of `pathspecs` for `diffRefs` —
   * a root in `opts.roots` → its `dir`, an element of `opts.paths` →
   * `<dir>/<relPath>`; no filter → every `kind: pages` root. `dir` comes from the
   * CURRENT root registry, not the configuration of the `from` release — a root whose
   * `dir` moved between releases falls out of scope (M17 `1bjsfsvp`).
   * `acceptsPage` narrows classification to exactly the requested pages.
   *
   * 0.1.118: the M28 primitives resolve their output paths from `git rev-parse
   * --show-toplevel`, which is ALWAYS symlink-resolved — on macOS `cwd` itself
   * is typically reached through `/var/folders` → `/private/var/…`, so a plain
   * (non-realpath'd) comparison dir would silently never match any returned
   * file. Realpath every comparison target once, tolerating a missing dir
   * (falls back to the as-given path — that branch just then matches nothing).
   */
  private resolveGitDiffScope(opts?: PageScopeOpts): DeltaRoots {
    const entitiesAbs = realpathOrSelf(this.entityStore?.root ?? nodePath.resolve(this.cwd, systemRootDir('entities')));
    const releasesAbs = realpathOrSelf(this.releaseStore!.root);
    // 2.1.8: the briefs/patches system roots sit at fixed dirs — the only way
    // their files reach a git diff is a stray pathspec, and they are excluded.
    // A dir equal to the project root itself would exclude everything; skip it.
    const cwdAbs = realpathOrSelf(this.cwd);
    const excluded = [
      releasesAbs,
      ...[systemRootDir('briefs'), systemRootDir('patches')]
        .map((d) => realpathOrSelf(nodePath.resolve(this.cwd, d)))
        .filter((d) => d !== cwdAbs),
    ];
    const rootDirsById = new Map(
      this.pagesKindRootIds.map((id, i) => [id, realpathOrSelf(this.pagesKindRootDirs[i]!)]),
    );
    // The release-flag roots that are NOT page roots (the `entities` root): the
    // `roots`/`paths` filters narrow pages only, so these always go in whole.
    const pageDirs = new Set(this.pagesKindRootDirs.map((d) => nodePath.resolve(d)));
    // 2.1.118 (M17 `y6gh55n5`): `entityTypes` / `slugs` replace the whole
    // `entities` root with the directories of those types / the files of those
    // entities — the read covers exactly what the filter names.
    const entityStore0 = this.entityStore;
    const narrowedEntities = entityPathspecs(
      entitiesAbs,
      opts?.entityTypes,
      opts?.slugs,
      typeof entityStore0?.relPathFor === 'function' ? (type, slug) => entityStore0.relPathFor(type, slug) : undefined,
    );
    // 2.1.121 (M17 `9vwvitnu`): the file-branch roots are release-flag roots
    // too, but they are the `files` dimension's — never part of the entity side.
    const fileRootDirs = new Set(this.fileRoots.map((r) => r.dir));
    const otherReleaseDirs = opts?.includeEntities === false
      ? []
      : (this.releaseFlagRootDirs
        ? this.releaseFlagRootDirs
          .filter((d) => !pageDirs.has(nodePath.resolve(d)))
          .map(realpathOrSelf)
          .filter((d) => !fileRootDirs.has(d))
        : [entitiesAbs]
      ).flatMap((d) => (d === entitiesAbs ? narrowedEntities : [d]));
    const entityStore = this.entityStore;
    const entities: DeltaRoots['entities'] = {
      dir: entitiesAbs,
      parseRelPath: (relPath) => entityStore?.parseRelPath(relPath) ?? null,
    };
    // 2.1.121 (`y6gh55n5`): `'files'` brings the file-branch roots' dirs. A
    // file under a page root or the entities root is never the file branch's,
    // whatever dimensions the read asks for — a root at `.` contains them.
    const fileRoots: DeltaFileRoot[] = opts?.includeFiles === true
      ? this.fileRoots.map((root) => {
        const nested = [...rootDirsById.values(), entitiesAbs].filter((d) => d !== root.dir && isPathWithin(root.dir, d));
        return {
          ...root,
          excludes: (relPath: string) => {
            if (root.excludes?.(relPath)) return true;
            const abs = nodePath.join(root.dir, relPath);
            return nested.some((d) => abs === d || abs.startsWith(d + nodePath.sep));
          },
        };
      })
      : [];
    const withFixed = (pagePathspecs: string[]): string[] => [
      ...pagePathspecs,
      ...otherReleaseDirs,
      ...fileRoots.map((r) => r.dir),
      releasesAbs,
    ];

    // 2.1.118: `include` without 'pages' brings no page root into the read.
    if (opts?.includePages === false) {
      return { pathspecs: withFixed([]), pageRoots: new Map(), entities, excluded, fileRoots };
    }
    const pageFilter = this.pagesKindPageKeys(opts?.paths);
    if (pageFilter) {
      const rootIds = [...new Set(pageFilter.map((k) => k.rootId))];
      const pageKeys = new Set(pageFilter.map((k) => pageIdentityKey(k.rootId, k.relPath)));
      return {
        pathspecs: withFixed(pageFilter.map((k) => nodePath.join(rootDirsById.get(k.rootId)!, k.relPath))),
        pageRoots: new Map(rootIds.map((id) => [id, rootDirsById.get(id)!])),
        entities,
        excluded,
        acceptsPage: (rootId, relPath) => pageKeys.has(pageIdentityKey(rootId, relPath)),
        fileRoots,
      };
    }
    const rootIds = (opts?.roots ?? this.pagesKindRootIds).filter(
      (r) => this.pagesKindRootIds.includes(r) && rootDirsById.get(r),
    );
    return {
      pathspecs: withFixed(rootIds.map((id) => rootDirsById.get(id)!)),
      pageRoots: new Map(rootIds.map((id) => [id, rootDirsById.get(id)!])),
      entities,
      excluded,
      fileRoots,
    };
  }

  /** 2.1.121 — a delta reads the `files` dimension unless the caller leaves it out. */
  private withFilesByDefault(opts?: PageScopeOpts): PageScopeOpts {
    return { ...opts, includeFiles: opts?.includeFiles ?? true };
  }

  /**
   * Structured semantic diff between two releases, read from git alone
   * (2.1.111, M17 `m17reldiff`): `release_diff(vA, vB)` is the two-state delta
   * core (`computeTwoStateDelta`, M17 `0jsqpl74`) on `snapshot(vA)`,
   * `snapshot(vB)`, the trees of their markers (`resolveReleaseState`) — this method only
   * decides WHICH two states to compare and what they are to the user (the
   * `from`/`to` release meta); the file list, the per-root classification and
   * the page/entity diffs are the core's.
   *
   * `fromId === null` ⇒ the initial delta: from git's empty tree to
   * `snapshot(to)`, every element `op: 'create'`, `RawDelta.from === null`
   * (the signal for M21 / UI). Works on a fresh clone without a local database.
   *
   * A side whose own marker is missing ⇒ `RELEASE_CONTENT_UNAVAILABLE` (409) —
   * the version tables are no fallback; no other release's marker is read.
   */
  async getReleaseDiff(
    fromId: number | null,
    toId: number,
    opts?: PageScopeOpts,
  ): Promise<RawDelta> {
    return this.pagesOnlyUnlessEntities(await this.computeReleaseDiff(fromId, toId, opts));
  }

  /**
   * 2.1.77 (M17 `tutwwt5x`): without `entities` a delta carries pages only —
   * the entity dimension has no position whatever the repository holds. The
   * page dimension is untouched.
   */
  private pagesOnlyUnlessEntities(delta: RawDelta): RawDelta {
    return this.hasEntities ? delta : { ...delta, entities: [] };
  }

  private async computeReleaseDiff(
    fromId: number | null,
    toId: number,
    opts?: PageScopeOpts,
  ): Promise<RawDelta> {
    const toRow = this.findReleaseRowById(toId);
    if (!toRow) throw new DomainError('RELEASE_NOT_FOUND', `release #${toId} not found`);
    const fromRow = fromId === null ? null : this.findReleaseRowById(fromId);
    if (fromId !== null && !fromRow) throw new DomainError('RELEASE_NOT_FOUND', `release #${fromId} not found`);

    // One side after the other, the left first: the refusal names the side
    // whose content is missing, deterministically.
    const refA = fromRow ? await this.resolveReleaseState(fromRow) : EMPTY_TREE;
    const refB = await this.resolveReleaseState(toRow);
    const { git } = this.requireGitTrack();
    const delta = await computeTwoStateDelta(
      { git, pageSerializer: this.pageSerializer, host: this.host },
      refA,
      refB,
      this.resolveGitDiffScope(this.withFilesByDefault(opts)),
    );
    if (!delta) throw new Error(`[release] reading the diff between '${refA}' and '${refB}' from git failed`);

    return {
      from: fromRow ? { id: fromRow.id, name: fromRow.name } : null,
      to: { id: toRow.id, name: toRow.name },
      entities: delta.entities,
      pages: delta.pages,
      files: delta.files,
    };
  }

  /**
   * 2.1.125 (M17 `m27h3z7a`, `phk61eqo`, `0v4jn7hz`): diff a release against
   * the current state — the working tree — read from git alone:
   * `tree(M_against)..working-tree`, from the tree of `against`'s own
   * commit-marker (`resolveReleaseState`, `x6t0b4q4`) to the files on disk.
   * ONE formula for every `against`, the latest or an older one: the delta
   * covers the changes committed after the marker and the uncommitted ones
   * together, so a commit (from a terminal, of a run) changes neither this
   * delta nor the unreleased counter read off it for the latest release. The
   * `releases` root is no delta content (`resolveGitDiffScope`): editing an
   * existing release file (`name`/`description` of the latest) never enters
   * it — only adding or removing a release file, by changing the latest
   * release and so its marker, moves `current`.
   * `fromId === null` diffs from git's empty tree (the channels refuse that
   * pairing with `INVALID_DIFF_RANGE` before reaching here). A missing marker
   * of `against` ⇒ `RELEASE_CONTENT_UNAVAILABLE`.
   */
  async getUnreleasedDiff(
    fromId: number | null,
    opts?: PageScopeOpts,
  ): Promise<RawDelta> {
    return this.pagesOnlyUnlessEntities(await this.computeUnreleasedDiff(fromId, opts));
  }

  private async computeUnreleasedDiff(
    fromId: number | null,
    opts?: PageScopeOpts,
  ): Promise<RawDelta> {
    const fromRow = fromId === null ? null : this.findReleaseRowById(fromId);
    if (fromId !== null && !fromRow) throw new DomainError('RELEASE_NOT_FOUND', `release #${fromId} not found`);
    const refA = fromRow ? await this.resolveReleaseState(fromRow) : EMPTY_TREE;
    const { entities, pages, files } = await this.diffAgainstWorkingTree(refA, this.withFilesByDefault(opts));
    return {
      from: fromRow ? { id: fromRow.id, name: fromRow.name } : null,
      to: { id: 0, name: CURRENT_RELEASE_NAME },
      entities,
      pages,
      files,
    };
  }

  /**
   * 2.1.118 (M17 `87eua06x`, `76xptain`) — the read behind `release_diff`: the
   * delta AND both side states the projection needs, in ONE pass.
   *
   *   - The scope is the request's filters as pathspecs (`resolveGitDiffScope`):
   *     git lists, and the reader reads, only the files they name.
   *   - Each listed file is read at most once per side, parsed and upgraded once
   *     (`diffChangedEntities` / `diffChangedPages` with `sides`); the snapshot
   *     rows of the answer come from that same pass — no separate full read of
   *     either state, with or without migration.
   *   - A refused upgrade keeps its row with `rejected`; the refusals of the
   *     call are logged at most once per entity type, when the pass ends.
   *   - `toId === null` is `current`, the working tree against the tree of
   *     `fromId`'s marker (committed and uncommitted changes alike, M17
   *     `0v4jn7hz`): never cached.
   *     Otherwise the pass is cached under the SHAs of both sides' markers
   *     (`initial` for the empty state), the pathspecs, the page serializer's
   *     version and the identity of the active types' upgrade chains — never
   *     under a release name. A marker's tree never changes, so a commit
   *     without a marker invalidates nothing. The cache only spares repeats:
   *     the first call pays one pass.
   *
   * Same refusals as `getReleaseDiff` / `getUnreleasedDiff`: `RELEASE_NOT_FOUND`
   * for an id without a row, `RELEASE_CONTENT_UNAVAILABLE` for a missing marker.
   */
  async readReleaseDiff(fromId: number | null, toId: number | null, requested: ReleaseReadScope = {}): Promise<ReleaseDiffRead> {
    const scope = this.withFilesByDefault(requested);
    const toRow = toId === null ? null : this.findReleaseRowById(toId);
    if (toId !== null && !toRow) throw new DomainError('RELEASE_NOT_FOUND', `release #${toId} not found`);
    const fromRow = fromId === null ? null : this.findReleaseRowById(fromId);
    if (fromId !== null && !fromRow) throw new DomainError('RELEASE_NOT_FOUND', `release #${fromId} not found`);

    // One side after the other, the left first: the refusal names the side
    // whose content is missing, deterministically.
    const refA = fromRow ? await this.resolveReleaseState(fromRow) : EMPTY_TREE;
    const refB = toRow ? await this.resolveReleaseState(toRow) : null;
    const roots = this.resolveGitDiffScope(scope);

    let pass: DiffPass;
    if (refB === null) {
      pass = await this.readDiffPass(refA, null, roots, scope);
    } else {
      const key = this.diffCacheKey(refA, refB, roots.pathspecs);
      let pending = this.diffCache.get(key);
      if (pending) {
        // Refresh the entry's place in the LRU order.
        this.diffCache.delete(key);
      } else {
        pending = this.readDiffPass(refA, refB, roots, scope);
        pending.catch(() => this.diffCache.delete(key));
      }
      this.diffCache.set(key, pending);
      while (this.diffCache.size > DIFF_CACHE_MAX) {
        this.diffCache.delete(this.diffCache.keys().next().value!);
      }
      pass = await pending;
    }

    const toRelease = toRow
      ? this.toRelease(toRow)
      : { id: 0, name: CURRENT_RELEASE_NAME, description: '', createdBy: 'user' as const, createdAt: '' };
    const raw: RawDelta = this.pagesOnlyUnlessEntities({
      from: fromRow ? { id: fromRow.id, name: fromRow.name } : null,
      to: toRow ? { id: toRow.id, name: toRow.name } : { id: 0, name: CURRENT_RELEASE_NAME },
      entities: [...pass.entities],
      pages: [...pass.pages],
      files: [...pass.files],
    });
    return {
      raw,
      fromSnap: fromRow ? this.sideSnapshot(this.toRelease(fromRow), pass.sides, 'from') : null,
      toSnap: this.sideSnapshot(toRelease, pass.sides, 'to'),
    };
  }

  /** `readReleaseDiff`'s passes by `diffCacheKey`, least recently used first. */
  private readonly diffCache = new Map<string, Promise<DiffPass>>();

  /**
   * The cache key of a pass between two markers (M17 `76xptain`): their SHAs
   * as `resolveReleaseState` returned them (`EMPTY_TREE` keyed as `initial`),
   * plus what shapes the rows. A marker's SHA names an immutable tree, so the
   * pass cached under the key reads at exactly those SHAs.
   */
  private diffCacheKey(shaA: string, shaB: string, pathspecs: readonly string[]): string {
    return JSON.stringify([
      shaA === EMPTY_TREE ? 'initial' : shaA,
      shaB,
      [...pathspecs].sort(),
      this.pageSerializer.version,
      chainIdentityKey(this.host),
      this.hasEntities,
    ]);
  }

  /**
   * One read pass of `readReleaseDiff`: the delta of `refA` against `refB`
   * (`null` = the working tree) over `roots`, collecting both sides' states
   * and the refusals; the refusals are logged here, once per type.
   */
  private async readDiffPass(
    refA: string,
    refB: string | null,
    roots: DeltaRoots,
    scope: ReleaseReadScope,
  ): Promise<DiffPass> {
    const sides = newReleaseReadSides();
    const log = new ReleaseReadLog();
    try {
      if (refB === null) {
        const delta = await this.diffAgainstWorkingTree(refA, scope, { sides, log });
        return { entities: delta.entities, pages: delta.pages, files: delta.files, sides };
      }
      const { git } = this.requireGitTrack();
      const delta = await computeTwoStateDelta(
        { git, pageSerializer: this.pageSerializer, host: this.host },
        refA,
        refB,
        roots,
        { sides, log },
      );
      if (!delta) throw new Error(`[release] reading the diff between '${refA}' and '${refB}' from git failed`);
      return { entities: delta.entities, pages: delta.pages, files: delta.files, sides };
    } finally {
      log.flush('release_diff');
    }
  }

  /**
   * One side of a pass as a `SpecSnapshot` — the rows the projection looks up.
   * As a release snapshot (`readSnapshot`), it names only the ACTIVE types, and
   * no entity at all without the `entities` capability.
   */
  private sideSnapshot(release: Release, sides: ReleaseReadSides, side: 'from' | 'to'): SpecSnapshot {
    const activeTypes = new Set(this.hasEntities ? this.host.listEntities().map((m) => m.type) : []);
    const entities: SpecSnapshotEntityRow[] = [];
    for (const [key, data] of sides.entities[side]) {
      const sep = key.indexOf('|');
      const type = key.slice(0, sep);
      if (!activeTypes.has(type)) continue;
      entities.push({ type, slug: key.slice(sep + 1), op: 'create', data });
    }
    const pages: SpecSnapshotPageRow[] = [...sides.pages[side]].map(([path, data]) => ({ path, op: 'create', data }));
    return {
      release,
      serializer_versions: this.snapshotSerializerVersions(),
      entities: entities.sort((a, b) => a.type.localeCompare(b.type) || a.slug.localeCompare(b.slug)),
      pages: pages.sort((a, b) => a.path.localeCompare(b.path)),
    };
  }

  /**
   * 2.1.118 (M17, spec-operation `release-show`) — the read behind
   * `release_show`, in both projections: the state of the release — the tree
   * of its marker (`resolveReleaseState`) — read from git over the SAME pathspecs as
   * `release_diff` (`resolveGitDiffScope`: `paths`, `entityTypes`, `slugs` and
   * the dimensions of `include` narrow what is listed and read, not only what is
   * answered). Each entity file is parsed and run through the upgrade chain
   * once (`readEntityFile`): a refused step keeps the row and marks it
   * `rejected`; refusals are logged at most once per type per read
   * (`ReleaseReadLog`). No content leaves this method — a row carries its
   * identity, its size and, for a page, its section map.
   *
   * The read is cached under the marker's SHA — never under the release name —
   * plus the pathspecs, the page serializer's version, the identity of the
   * active types' upgrade chains and the entities capability (M17 `76xptain`).
   * A marker's tree never changes, so a commit without a marker leaves the
   * latest release's answer as it was.
   *
   * `RELEASE_NOT_FOUND` for an id without a row; `RELEASE_CONTENT_UNAVAILABLE`
   * when its own marker is in no ref's history.
   */
  async readReleaseState(releaseId: number, scope: ReleaseReadScope = {}): Promise<ReleaseStateRead> {
    const row = this.findReleaseRowById(releaseId);
    if (!row) throw new DomainError('RELEASE_NOT_FOUND', `release #${releaseId} not found`);
    const sha = await this.resolveReleaseState(row);
    const release = this.toRelease(row);
    const roots = this.resolveGitDiffScope(scope);
    const key = JSON.stringify([
      sha,
      [...roots.pathspecs].sort(),
      this.pageSerializer.version,
      chainIdentityKey(this.host),
      this.hasEntities,
    ]);
    let pending = this.stateCache.get(key);
    if (pending) {
      // Refresh the entry's place in the LRU order.
      this.stateCache.delete(key);
    } else {
      pending = this.readStatePass(sha, roots);
      pending.catch(() => this.stateCache.delete(key));
    }
    this.stateCache.set(key, pending);
    while (this.stateCache.size > DIFF_CACHE_MAX) {
      this.stateCache.delete(this.stateCache.keys().next().value!);
    }
    // The cached rows are shared — the release meta is always the current row's.
    return { release, ...(await pending) };
  }

  /** `readReleaseState`'s passes, least recently used first. */
  private readonly stateCache = new Map<string, Promise<Omit<ReleaseStateRead, 'release'>>>();

  /** One read pass of `readReleaseState` at `state` (a commit-ish) over `roots`. */
  private async readStatePass(state: string, roots: DeltaRoots): Promise<Omit<ReleaseStateRead, 'release'>> {
    const { git } = this.requireGitTrack();
    const repo = await git.probeRepo();
    if (!repo) throw new Error('[release] no git repository was detected for the project — its release state cannot be read');
    const listed = await git.diffRefs(EMPTY_TREE, state, roots.pathspecs, repo);
    if (!listed) throw new Error(`[release] listing the files of '${state}' from git failed`);
    const classified = classifyChangedFiles(listed.files, roots);
    const activeTypes = new Set(this.hasEntities ? this.host.listEntities().map((m) => m.type) : []);
    const entities = classified.entities.filter((c) => activeTypes.has(c.type));
    const reader = git.openBlobReader(repo);
    const log = new ReleaseReadLog();
    let entityRows: Array<ReleaseStateEntityRow | null>;
    let pageRows: Array<ReleaseStatePageRow | null>;
    try {
      entityRows = await mapBounded(entities, DELTA_READ_CONCURRENCY, async (c): Promise<ReleaseStateEntityRow | null> => {
        const text = await reader.read(state, c.absPath);
        if (text === null) {
          console.warn(`[release] release_show: could not read entity file ${c.type}/${c.slug} — left out`);
          return null;
        }
        try {
          const read = readEntityFile(this.host.getEntity(c.type), text);
          log.record(c.type, c.slug, read);
          return {
            type: c.type,
            slug: c.slug,
            name: extractEntityName(read.snapshot as Record<string, unknown>, c.slug),
            size: utf8Size(text),
            ...(read.refusal ? { rejected: rejectedMarkerOf(read.refusal) } : {}),
          };
        } catch (err) {
          // The file exists at the release: the row stays, with its size and
          // without a name — presence answers `exists: true`, identification
          // leaves it out (`projectReleaseShow`).
          console.warn(`[release] release_show: entity file ${c.type}/${c.slug} does not parse — no name:`, err instanceof Error ? err.message : String(err));
          return { type: c.type, slug: c.slug, size: utf8Size(text) };
        }
      });
      pageRows = await mapBounded(classified.pages, DELTA_READ_CONCURRENCY, async (c): Promise<ReleaseStatePageRow | null> => {
        const text = await reader.read(state, c.absPath);
        if (text === null) {
          console.warn(`[release] release_show: could not read page '${c.rootId}/${c.relPath}' — left out`);
          return null;
        }
        try {
          // ASSUMPTION:dev-0022 — every heading is a section row (`anchor: null`
          // without an anchor); frontmatter and preamble are no rows, they count
          // in the page's `size` only (`pageStateSections`).
          return { rootId: c.rootId, path: c.relPath, size: utf8Size(text), sections: pageStateSections(text) };
        } catch (err) {
          // As for an entity: the page exists, so the row stays without sections.
          console.warn(`[release] release_show: page '${c.rootId}/${c.relPath}' does not parse — no section map:`, err instanceof Error ? err.message : String(err));
          return { rootId: c.rootId, path: c.relPath, size: utf8Size(text) };
        }
      });
    } finally {
      reader.close();
      log.flush('release_show');
    }
    return {
      entities: entityRows
        .filter((r): r is ReleaseStateEntityRow => r !== null)
        .sort((a, b) => a.type.localeCompare(b.type) || a.slug.localeCompare(b.slug)),
      pages: pageRows
        .filter((r): r is ReleaseStatePageRow => r !== null)
        .sort((a, b) => a.path.localeCompare(b.path) || a.rootId.localeCompare(b.rootId)),
    };
  }

  // ─── Restore (M17 Phase 6) ───────────────────────────────────────────────

  /**
   * Restore a single entity to its state at the target release. Append-only:
   * the restore generates a normal mutation through write-API, producing a
   * new entity_version row with `release_id = NULL`. Idempotent (decyzja 11):
   * re-running restore on already-matching state yields op='noop'.
   */
  /**
   * Bring a CAPTURED payload to the type's current shape before anything reads it.
   *
   * A capture is a payload like any other, written under whatever version the
   * type was at when the snapshot was taken — so restoring a release cut before
   * a `payloadVersion` bump has to run the same chain a stale file does. The
   * brief names M17 as a consumer alongside M29 for exactly this reason.
   *
   * It matters as much for the DIFF as for the restore. Without it, an
   * old-shape capture compared against a current entity differs in every renamed
   * key, so a release cut before the bump reports every entity as `modified`
   * forever — a diff that is loud, wrong, and never settles.
   *
   * `ok: false` is REPORTED, and what the caller does with it differs by side:
   * a diff can fall back to the raw payload and still be useful, a RESTORE
   * cannot. See `restoreEntity`.
   */
  private upgradeCapture(
    type: string,
    data: SnapshotData,
    serializerVersion: string | null | undefined,
    slug?: string,
  ): { data: SnapshotData; ok: boolean; warnings: string[] } {
    // 2.1.118 — with the slug, a refused step is reported as the refusal
    // sentence (type, slug, step N→N+1, reason — M47 `fuox677w`, condition 2).
    const result = upgradeCapture(
      this.host.getEntity(type),
      data,
      payloadVersionOfCapture(serializerVersion),
      slug,
    );
    for (const warning of result.warnings) console.warn(`[release] ${type}: ${warning}`);
    return result;
  }

  restoreEntity(input: RestoreEntityInput, actor: ChangedBy = 'user'): RestoreEntityResult {
    const releaseRow = this.findReleaseRowById(input.releaseId);
    if (!releaseRow) throw new DomainError('RELEASE_NOT_FOUND', `release #${input.releaseId} not found`);

    const targetRow = this.latestEntityRowForSlug(input.type, input.slug, releaseRow.id);
    const writer = new HostEntityWriter(this.host, this.tagsService, {}, {
      db: this.db,
      ...(this.entityStore ? { store: this.entityStore } : {}),
      versions: this.versions,
    });
    const restoreCtx: RestoreContext = {
      reader: this.rawReader,
      writer,
      releaseId: releaseRow.id,
      actor,
    };

    if (!targetRow || targetRow.op === 'delete' || targetRow.data === 'null') {
      // Snapshot says entity didn't exist (or was deleted) at this release.
      const deleted = writer.delete(input.type, input.slug, actor);
      if (deleted.deleted) this.entityStore?.remove(input.type, input.slug); // M29: file follows the index
      return {
        type: input.type,
        slug: input.slug,
        op: deleted.deleted ? 'deleted' : 'noop',
      };
    }

    const upgraded = this.upgradeCapture(
      input.type,
      safeJsonParse(targetRow.data),
      targetRow.serializer_version,
      input.slug,
    );
    /**
     * A capture that cannot be upgraded is a restore that must NOT happen.
     *
     * 2.1.118 (M47 `l9snap001`) — a contradiction is the explicit refusal of
     * one step, and the entity is skipped: the warning below carries the
     * refusal sentence, the result is a noop, the live entity is untouched.
     *
     * Degrading to the un-upgraded payload looked harmless and was the worst
     * option available. `restoreFromSchema` copies only keys matching DECLARED
     * fields, so a v1 payload's `linked_dtos` never reaches the writer,
     * `syncProjectionTables` skips the collection entirely, and `endpoint_dto`
     * keeps TODAY's links — which `persist` then writes into the entity file as
     * the restored state. The API answered `op: 'updated'` and the UI told the
     * user the endpoint was restored to release X while its DTO links were
     * silently whatever they had been.
     *
     * Reported as a noop with the reason attached: the user can see that this
     * entity did not come back, which is recoverable, where a false success is
     * not.
     */
    if (!upgraded.ok) {
      return {
        type: input.type,
        slug: input.slug,
        op: 'noop',
        warnings: [
          `not restored — the captured payload could not be brought to the current shape: ` +
            upgraded.warnings.join('; '),
        ],
      };
    }
    const targetSnapshot = upgraded.data;
    // Compare to current state — if identical, no-op.
    const current = this.rawReader.getEntity(input.type, input.slug);
    if (current) {
      const currentSnapshot = this.host.snapshot(input.type, current, this.rawReader);
      const diff = this.host.diff(input.type, currentSnapshot, targetSnapshot);
      if (diff.op === 'noop') {
        /**
         * 0.2.4 — "no substantive change" governs the DIFF REPORT and the
         * version log. It never governs the projection.
         *
         * Since `diffEntity` strips the timestamp envelope from both sides,
         * content-equal-but-stamps-different now lands here rather than going
         * through a real mutation. If we returned outright, the entity file
         * would stay at its current timestamps and never become byte-identical
         * to the release snapshot — quietly breaking the round-trip invariant
         * that restore is supposed to establish. So: no mutation, no
         * `entity_version` row, but the stamp still gets projected and the file
         * still gets rewritten.
         */
        const stamp = readSystemFields(targetSnapshot);
        if (stamp) {
          // No service ran on this path — the host is the sole writer, so a
          // write here proves nothing about the type's own SQL.
          /**
           * The file is rewritten whether or not `projectStamp` reported a
           * change. `projected` answers "did the COLUMNS move", which says
           * nothing about the file: a row already realigned by a prior partial
           * restore (or by the indexer's own backstop) reports `false` while the
           * JSON on disk still carries the older stamps. Gating the rewrite on
           * it would leave that file diverged and still return success — the
           * exact round-trip invariant this branch exists to establish.
           */
          projectStamp(this.db, this.host, input.type, input.slug, stamp);
          {
            try {
              this.entityStore?.persist(input.type, input.slug);
            } catch {
              /* index row missing — skip */
            }
            /**
             * `noop` describes the CONTENT and the version log, and that stays
             * true. But it must not read as "nothing happened": this branch
             * rewrote the row and the entity file, and moved `updatedAt`
             * BACKWARDS to the release's value with no `entity_version` row to
             * attribute it. A user who restores a release to inspect it, is told
             * "no changes", and then commits would otherwise silently roll back
             * the timestamps of every entity in that release. Say so.
             */
            return {
              type: input.type,
              slug: input.slug,
              op: 'noop',
              warnings: [
                `content already matches release ${releaseRow.id}; timestamps realigned to the ` +
                  `release snapshot and the entity file rewritten (no version row captured)`,
              ],
            };
          }
        }
        return { type: input.type, slug: input.slug, op: 'noop' };
      }
    }

    const result = this.host.restore(input.type, targetSnapshot, restoreCtx);
    // 0.2.4: same backstop as the indexer — a type whose own SQL predates the
    // stamp still gets the release snapshot's timestamps into its columns, so
    // the file written just below matches the snapshot byte for byte.
    if (result.op !== 'noop' && result.op !== 'deleted') {
      const stamp = readSystemFields(targetSnapshot);
      if (stamp) projectStamp(this.db, this.host, input.type, input.slug, stamp);
    }
    // M29: persist the restored entity's file (host.restore used writeFile:false).
    if (result.op !== 'noop' && result.op !== 'deleted') {
      try {
        this.entityStore?.persist(input.type, input.slug);
      } catch {
        /* index row missing — skip */
      }
    }
    return {
      type: input.type,
      slug: input.slug,
      op: result.op,
      ...(result.warnings && result.warnings.length ? { warnings: result.warnings } : {}),
    };
  }

  /**
   * Restore a single page. Looks up the latest file_version snapshot at-or-
   * before the release and writes its content via PagesService. The watcher
   * suppresses the resulting fs watch event; the REST capture path then
   * records a fresh file_version row with `release_id = NULL` and
   * `changed_by = 'user'`.
   */
  async restorePage(input: RestorePageInput, _actor: ChangedBy = 'user'): Promise<RestorePageResult> {
    const releaseRow = this.findReleaseRowById(input.releaseId);
    if (!releaseRow) throw new DomainError('RELEASE_NOT_FOUND', `release #${input.releaseId} not found`);
    const pagesService = this.pagesService;
    if (!pagesService) throw new DomainError('PAGE_NOT_FOUND', `page '${input.path}' not found: the project has no pages`);
    // 2.1.55: keyed `(rootId, path)` — the same path under another `pages` root
    // is a different file with its own timeline, never this page's past.
    const target = this.pageVersions.getLatestForPath(input.path, releaseRow.id, pagesService.rootId);
    if (!target || target.op === 'delete') {
      // Snapshot says page didn't exist — delete current file if present.
      if (await pagesService.exists(input.path)) {
        // Same as the pages route: through the primitive, chain in-band, so
        // `capture` synthesizes the tombstone from the last recorded version.
        const records = pagesService.records;
        if (records) await records.remove(input.path, { actor: 'user' });
        else {
          await pagesService.remove(input.path);
          await this.pageVersions.recordVersion(input.path, 'delete', 'user', undefined, undefined, pagesService.rootId);
        }
        return { path: input.path, op: 'deleted' };
      }
      return { path: input.path, op: 'noop' };
    }

    const data = target.data;
    const exists = await pagesService.exists(input.path);
    let currentContent: string | null = null;
    if (exists) {
      try {
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        currentContent = await fs.readFile(path.join(pagesService.root, input.path), 'utf-8');
      } catch {
        currentContent = null;
      }
    }
    if (currentContent === data.content) {
      return { path: input.path, op: 'noop' };
    }

    const op: 'created' | 'updated' = exists ? 'updated' : 'created';
    /**
     * 0.2.76 — restore writes through the primitive like everything else, so
     * `capture` sees it IN-BAND and the old "author your own `file_version` row"
     * construction is gone.
     *
     * It uses the markdown adapter's `raw` record, and that is load-bearing: the
     * snapshot has to land BYTE FOR BYTE. Going through the frontmatter split
     * would re-serialize through gray-matter — normalising key order and quoting
     * and appending a newline — and the restored file would then no longer
     * compare equal to its own snapshot, so the `currentContent === data.content`
     * shortcut above would never fire again and every repeat restore would mint
     * a fresh version.
     *
     * Anchor injection is not a hazard here: the snapshot was captured AFTER the
     * write-back phase, so it already carries its anchors, and the injector only
     * mints for headings that have none.
     */
    const records = pagesService.records;
    if (records) {
      await records.write(input.path, { raw: data.content }, { actor: 'user' });
    } else {
      const fsP = await import('node:fs/promises');
      const pathMod = await import('node:path');
      const abs = pathMod.join(pagesService.root, input.path);
      await fsP.mkdir(pathMod.dirname(abs), { recursive: true });
      await fsP.writeFile(abs, data.content, 'utf-8');
      await this.pageVersions.recordVersion(
        input.path,
        op === 'created' ? 'create' : 'update',
        'user',
        undefined,
        undefined,
        pagesService.rootId,
      );
    }
    return { path: input.path, op };
  }

  /**
   * Restore the entire spec to a release. Topological sort by each module's
   * DECLARED `dependsOn` (0.2.2), then pages. Each step generates normal
   * mutations → all visible in timeline.
   *
   * Before 0.2.2 this was a hardcoded `['dto','database-table','ui-view','endpoint']`
   * — which, besides embedding host knowledge of the DTO↔Endpoint pair, silently
   * omitted `ac`, `design-system` and `diagram`: a full-spec restore never touched
   * those three types at all. Deriving the order from the active modules fixes both
   * problems at once, and picks up plugin-contributed types for free.
   */
  async restoreSpec(input: RestoreSpecInput, actor: ChangedBy = 'user'): Promise<RestoreSpecResult> {
    const releaseRow = this.findReleaseRowById(input.releaseId);
    if (!releaseRow) throw new DomainError('RELEASE_NOT_FOUND', `release #${input.releaseId} not found`);
    const releaseId = releaseRow.id;

    const entityResults: RestoreEntityResult[] = [];
    const pageResults: RestorePageResult[] = [];

    // Declared topological order over the ACTIVE modules. "DTO before Endpoint"
    // still holds — it is now the consequence of `endpoint` declaring
    // `dependsOn: ['dto']`, not of the host knowing that pair.
    // M17 `tutwwt5x`: without `entities` the topological sort and the
    // `restoreEntity` loop do not exist — the `restorePage` loop alone.
    const order = (this.hasEntities ? topoSortModules(this.host.listEntities(), (remaining) =>
      console.warn(
        `[release] dependsOn cycle among [${remaining.join(', ')}] — ` +
          `restoring those types in type order instead`,
      ),
    ) : []).map((m) => m.type as RawEntityType);

    for (const type of order) {
      // Slugs in target release
      const targetRows = this.latestEntityRowsAtOrBefore(type, releaseId);
      const targetSlugs = new Set<string>();
      for (const r of targetRows) {
        if (!r.op || r.op === 'delete' || r.data === 'null') continue;
        const slug = r.entity_slug;
        if (slug) targetSlugs.add(slug);
      }
      // Restore each slug present in target
      for (const slug of targetSlugs) {
        try {
          entityResults.push(this.restoreEntity({ type, slug, releaseId }, actor));
        } catch (err) {
          entityResults.push({
            type,
            slug,
            op: 'noop',
            warnings: [`restore failed: ${(err as Error).message}`],
          });
        }
      }
      // Delete extras: entities currently present but not in target.
      //
      // 0.2.2 GUARD — run this destructive pass only for a type that EXISTED when
      // the release was cut. Widening `order` from the hardcoded four types to
      // every ACTIVE type (the fix for ac/design-system/diagram being skipped
      // entirely) also switches this pass ON for them, and restoring a release cut
      // before `ac` existed would otherwise delete every AC in the project.
      //
      // The discriminator is deliberately NOT "does the release have rows for this
      // type": that conflates two very different situations —
      //   (a) the type did not exist yet  ⇒ the release asserts nothing about it,
      //       so deleting everything invents a claim the release never made;
      //   (b) the type existed and the release legitimately contained zero of them
      //       ⇒ deleting the ones added since is exactly what a restore means.
      // Both look identical through `targetRows`. `typeExistedAtRelease` tells them
      // apart by asking whether the type has ANY version history at or before the
      // release's own `created_at`, which is (b)'s fingerprint and not (a)'s.
      // Skipping is REPORTED, never silent.
      const covered = typeExistedAtRelease(this.db, type, releaseId);
      const currentSlugs = new Set(this.rawReader.listSlugs(type));
      if (!covered && currentSlugs.size > 0) {
        entityResults.push({
          type,
          slug: '*',
          op: 'noop',
          warnings: [
            `type '${type}' has no history at or before this release — ` +
              `${currentSlugs.size} existing ${type} entities left untouched ` +
              `(the release predates the type and asserts nothing about it)`,
          ],
        });
      }
      for (const slug of covered ? currentSlugs : []) {
        if (targetSlugs.has(slug)) continue;
        // Was this entity present in any earlier release? If so, target says delete.
        // If never released (entity created after target release), still delete to
        // align state with target.
        try {
          entityResults.push(this.restoreEntity({ type, slug, releaseId }, actor));
        } catch (err) {
          entityResults.push({
            type,
            slug,
            op: 'noop',
            warnings: [`delete-restore failed: ${(err as Error).message}`],
          });
        }
      }
    }

    // Pages (2.1.89: none in a project without a base page root)
    const targetPagePaths = this.pagesService ? this.pageVersions.listPathsForRelease(releaseId, this.pagesService.rootId) : [];
    const allCurrentPaths = new Set(this.pagesService ? await this.pagesService.listMarkdownFiles() : []);
    const pathsToRestore = new Set([...targetPagePaths, ...allCurrentPaths]);
    for (const path of pathsToRestore) {
      try {
        pageResults.push(await this.restorePage({ path, releaseId }, actor));
      } catch (err) {
        pageResults.push({
          path,
          op: 'noop',
          warnings: [`restore failed: ${(err as Error).message}`],
        });
      }
    }

    return { releaseId, entityResults, pageResults };
  }

  // ─── Internals ───────────────────────────────────────────────────────────

  /**
   * 2.1.11: a release is addressed by its `name` alone — a digit string is a
   * name like any other, never an id. A reserved literal (`current`,
   * `initial`, `null`) names a state, not a release, so it resolves to nothing
   * even when a legacy row still carries it.
   */
  private findReleaseRow(name: string): ReleaseRow | null {
    if (isReservedReleaseName(name)) return null;
    return this.db.prepare(`SELECT * FROM spec_release WHERE name = ?`).get(name) as ReleaseRow | undefined ?? null;
  }

  /** The technical key — for in-process callers that already hold a resolved `id`. */
  private findReleaseRowById(id: number): ReleaseRow | null {
    return this.db.prepare(`SELECT * FROM spec_release WHERE id = ?`).get(id) as ReleaseRow | undefined ?? null;
  }

  private toRelease(row: ReleaseRow): Release {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      createdBy: row.created_by as ChangedBy,
      createdAt: row.created_at,
      acceptedShadow: acceptedShadowFromRow(row),
    };
  }

  private computeCountBreakdown(releaseId: number): ReleaseCountBreakdown {
    const entityCounts: Record<string, number> = {};
    let entityTotal = 0;
    // M17 `tutwwt5x`: without `entities` the per-type breakdown is empty.
    const rows = !this.hasEntities
      ? []
      : (this.db
          .prepare(
            `SELECT entity_type, COUNT(*) AS n FROM entity_version WHERE release_id = ? GROUP BY entity_type`,
          )
          .all(releaseId) as Array<{ entity_type: string; n: number }>);
    for (const r of rows) {
      entityCounts[r.entity_type] = r.n;
      entityTotal += r.n;
    }
    // 0.2.101: over the whole identifier chain of every `pages` space, so a
    // release's page count does not shrink the moment a root is renamed.
    const pageRootIds = this.expandRootChains(this.pagesKindRootIds);
    const pagePlaceholders = pageRootIds.map(() => '?').join(', ');
    const pageRow = pageRootIds.length === 0
      ? { n: 0 }
      : (this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM file_version
              WHERE release_id = ? AND rootId IN (${pagePlaceholders})`,
          )
          .get(releaseId, ...pageRootIds) as { n: number });
    return {
      entities: entityCounts,
      pages: pageRow.n,
      total: entityTotal + pageRow.n,
    };
  }

  /**
   * Find the latest entity_version row matching a slug at-or-before
   * `releaseId`. M29: slug is the entity_version natural key, so this is a
   * direct query. Returns null if no row found.
   */
  private latestEntityRowForSlug(
    type: RawEntityType,
    slug: string,
    releaseId: number,
  ): EntityVersionRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM entity_version
          WHERE entity_type = ? AND entity_slug = ?
            AND release_id IS NOT NULL AND release_id <= ?
          ORDER BY version DESC LIMIT 1`,
      )
      .get(type, slug, releaseId) as EntityVersionRow | undefined;
    return row ?? null;
  }

  /**
   * For each entity_slug seen in the release range, return the latest version
   * row at-or-before `releaseId`. Rows where the underlying entity table has
   * since been DELETEd appear as op='delete' tombstones (data carries the
   * last snapshot before deletion). Backs `restoreSpec` only — the restore
   * still reads the local version log; snapshots and diffs read git (2.1.111).
   */
  private latestEntityRowsAtOrBefore(type: RawEntityType, releaseId: number): EntityVersionRow[] {
    return this.db
      .prepare(
        `SELECT ev1.* FROM entity_version ev1
          WHERE ev1.entity_type = ?
            AND (? IS NULL OR (ev1.release_id IS NOT NULL AND ev1.release_id <= ?))
            AND ev1.version = (
              SELECT MAX(ev2.version) FROM entity_version ev2
               WHERE ev2.entity_type = ev1.entity_type
                 AND ev2.entity_slug = ev1.entity_slug
                 AND (? IS NULL OR (ev2.release_id IS NOT NULL AND ev2.release_id <= ?))
            )
          ORDER BY ev1.entity_slug`,
      )
      .all(type, releaseId, releaseId, releaseId, releaseId) as EntityVersionRow[];
  }

  /**
   * 0.2.102: `opts.paths` parsed into `(rootId, relPath)` pairs, keeping only
   * well-formed keys of `pages` roots (the tool has already refused anything
   * else — this is the engine's own backstop, never a silent widening). `null`
   * when no `paths` filter was given.
   *
   * 2.1.118: each `relPath` is canonicalised here, once (`canonicalPageRelPath`),
   * so the pathspec and `acceptsPage` are built from the SAME string: two
   * spellings of one page (`a.md`, `./a.md`, `x/../a.md`, `/a.md`) give the same
   * pathspecs AND the same accepted pages — equal cache keys mean equal passes
   * (M17 `76xptain`). A key that leaves its root (`..`) names no page of it and
   * is dropped.
   */
  private pagesKindPageKeys(paths: string[] | undefined): Array<{ rootId: string; relPath: string }> | null {
    if (paths === undefined) return null;
    const keys: Array<{ rootId: string; relPath: string }> = [];
    for (const key of paths) {
      const k = splitPageKey(key);
      if (k === null || !this.pagesKindRootIds.includes(k.rootId)) continue;
      const relPath = canonicalPageRelPath(k.relPath);
      if (relPath !== null) keys.push({ rootId: k.rootId, relPath });
    }
    return keys;
  }

}

/** A working-tree file's content, `null` when it is absent or unreadable. */
async function readWorkingTreeFile(absPath: string): Promise<string | null> {
  try {
    return await nodeFs.promises.readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

/** 2.1.121 — a working-tree file's bytes (the `files` dimension), `null` when absent or unreadable. */
async function readWorkingTreeBytes(absPath: string): Promise<Buffer | null> {
  try {
    return await nodeFs.promises.readFile(absPath);
  } catch {
    return null;
  }
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

