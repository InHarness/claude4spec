/**
 * M23 PatchService — thin wrapper over the `MarkdownFileStore` primitive
 * of the system root `patches` (no `PagesService` facade). Patches are markdown files with mandatory YAML
 * frontmatter (`type: patch`, `release`, `patch_kind`, `created_at`,
 * `created_by`, `applied`). They are filed by an implementation — a
 * `brief_implementation` thread in a code project or an agent outside C4S;
 * `created_by` is the calling channel's identity (that agent, or the context
 * agent of the workflow run's node — 2.1.122, M23 `m23fmt01`) — against a release of this
 * specification; claude4spec reads them, lets the spec author flip `applied`,
 * and spins up a chat thread to fold the patch's findings back into the spec.
 *
 * Design notes (parallel to BriefService):
 *   - **Zero new tables**. Listing comes from PagesFrontmatterIndexer.
 *   - **Optimistic concurrency** by sha256 hash of full content.
 *   - **Immutable frontmatter** keys protected (PATCH_IMMUTABLE_FRONTMATTER_KEYS);
 *     2.2.47: the mutable state is `state` (pending|applied|rejected) with its
 *     companion `rejected_reason`, written by `setPatchState` / `writeHeader`;
 *     `applied` stays in the file as the derived predecessor.
 *   - 2.1.121 (M23 `m23rel01`): a patch is pinned to a release of this project
 *     by NAME (`release`). No field (a legacy patch with `brief`) or a name the
 *     project does not have ⇒ release unknown (`release: null`). No fallback by
 *     file-name prefix: the name carries no identity of the target.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import type { PatchFrontmatter, PatchKind } from '../../shared/entities.js';
import { PATCH_IMMUTABLE_FRONTMATTER_KEYS } from '../../shared/entities.js';
import type { MarkdownFileStore } from './markdown-file-store.js';
import type { RecordStore } from '../fs/record-store.js';
import type { MarkdownRecord } from '../fs/record-adapters.js';
import type { SelfWriteMarker } from '../fs/sources.js';
import type { FileVersionService } from './file-version.js';
import { hashContent, toIso } from './artifact-content.js';
import { spliceFrontmatter, type FileSerializer } from './file-serializer.js';
import type { ChatService } from './chat.js';
import type { PagesFrontmatterIndexer } from './pages-frontmatter-indexer.js';
import { DomainError } from './tags.js';
import {
  readArtifact,
  type ArtifactReadArgs,
  type ArtifactReadChannel,
  type ArtifactReadHeader,
  type ArtifactReadResult,
} from './artifact-read.js';
import { ConflictError } from './brief.js';
import { KeyedQueue } from '../fs/keyed-queue.js';
import {
  PATCH_HEADER,
  PATCH_STATES,
  derivedPredecessor,
  fieldInDomain,
  headerFieldContract,
  predecessorFieldsOf,
  requiredCompanion,
  resolveFieldValue,
  withResolvedExecutionState,
  type HeaderFieldValue,
  type PatchState,
} from '../../shared/root-kinds.js';

export interface PatchServiceDeps {
  patchesPages: MarkdownFileStore;
  patchesWatcher: SelfWriteMarker;
  /**
   * 0.2.76 — the M42 record store for this artifact source.
   *
   * The bytes go through the shared primitive: atomic `temp -> rename` (these
   * writes had no atomicity at all), the source's path guard, per-path
   * serialization and the shared suppression contract.
   *
   * It writes with `chain: false`, and that is deliberate rather than a shortcut:
   * this service authors its own `file_version` row because it carries a
   * `change_summary`, which the `capture` phase has no way to receive. Running
   * the chain as well would write the row twice. Nothing is lost by skipping it
   * here — briefs and patches register no `write-back`, and plans inject their
   * anchors synchronously before writing, so the settled state IS the committed
   * state on these sources.
   *
   * Optional: the hand-rolled rigs have no mount, and keep the plain write.
   */
  patchesRecords?: RecordStore<MarkdownRecord> | null;
  patchesSerializer: FileSerializer;
  pageVersions: FileVersionService;
  chatService: ChatService;
  frontmatterIndexer: PagesFrontmatterIndexer;
  /**
   * 2.1.121 (M23 `m23rel01`, `m23-requires-m17`) — the names of this project's
   * releases, read per call; a patch's `release` resolves among them. Absent:
   * no release is known.
   */
  releaseNames?: () => ReadonlySet<string>;
}

export interface PatchListOpts {
  /**
   * 2.1.121 — filter to the patches whose `release` field equals this release
   * name. A name with no release gives an empty list, not a refusal.
   */
  release?: string;
  /**
   * 2.2.47 (brief §1.2–§1.4, endpoint `GET /api/artifacts/:kind`) — the only
   * state filter (`applied` is gone): narrow to the
   * patches whose RESOLVED `state` (the header contract's resolution: a
   * disagreeing predecessor `applied`, then `state`, then `applied`, then the
   * default `pending`) equals this value. Omit for all.
   */
  state?: PatchState;
  /**
   * v0.1.129 fix: `threadCount` costs one extra `chatService` query per row —
   * the generic `/api/artifacts/patch` REST route never reads it off
   * `PatchListItem` (the wire `ArtifactListItem` doesn't carry the field at
   * all), so that query used to run on every list call regardless. Default
   * `false` skips it; pass `true` for a caller that actually needs the count.
   */
  includeThreadInfo?: boolean;
}

export interface PatchUpdateContentOpts {
  path: string;
  content: string;
  expectedHash?: string;
}

/**
 * 2.2.47 (brief §1.4, M23 `bjl3jan6`) — the state operation
 * ({@link PatchService.setPatchState}); replaces the boolean `applied` write.
 */
export interface PatchSetStateOpts {
  path: string;
  /** The target state; a value outside `pending|applied|rejected` is `INVALID_ARGUMENT`. */
  state: PatchState;
  /** Required (non-empty after trim) with `state: rejected`; refused with any other state. */
  reason?: string;
  /**
   * The channel. `'agent'` (default) holds the agent-channel transitions of
   * `mark_patch_applied` / `mark_patch_rejected` (M23 `z0xgexf6`): only
   * `pending → applied` and `pending → rejected`, a repeat at the same state is
   * `changed: false` without a write, anything else `PATCH_TRANSITION_DENIED`.
   * `'user'` may set any state (the human channel).
   */
  changedBy?: 'user' | 'agent';
}

/** 2.2.47 — the answer of {@link PatchService.setPatchState}. */
export interface PatchSetStateResult {
  /** The state the patch is in after the call (resolved). */
  state: PatchState;
  /** `false` for a repeat at the same state: no file write, no event. */
  changed: boolean;
  /** Present only when `state` is `rejected`: the reason in the file (the existing one on a repeat). */
  rejectedReason?: string;
}

/** 2.2.47 — the generic header write ({@link PatchService.writeHeader}). */
export interface PatchWriteHeaderOpts {
  path: string;
  /** Header read under the per-path lock → the header to write; throws to refuse. */
  prepare(fileHeader: Record<string, unknown>): Record<string, unknown>;
  changedBy?: 'user' | 'agent';
}

/**
 * Internal detail shape for `getPatch()`/`updateContent()`/`writeHeader()`.
 * Was previously the shared `PatchResponse` DTO; M36 replaced the wire-level
 * detail shape with the generic `ArtifactResponse` (no top-level `title` — the
 * client derives it from the body's first heading), so this stays a
 * service-internal type that `routes/artifacts.ts`'s patch adapter maps to
 * `ArtifactResponse` at the REST boundary.
 */
export interface PatchDetail {
  /** Path relative to the `patches` root. */
  path: string;
  title: string;
  frontmatter: PatchFrontmatter;
  body: string;
  /** Full file content (frontmatter + body, byte-faithful). */
  content: string;
  /** sha256 hex of the WHOLE file — used for optimistic concurrency, unaffected by `range`. */
  hash: string;
  /**
   * 2.1.121 (M23 `m23rel01`) — the release the patch is pinned to, when it is
   * KNOWN in this project; `null` when the field is absent or names no release.
   */
  release: string | null;
}

/**
 * 2.2.10 (spec-operation `get-patch`, M36 `0htz88vj`) — the arguments of the
 * `get_patch` read: the artifact read contract (`range`, `stat`, `query` /
 * `regex`, `limit` / `offset`, `hash`) plus the channel whose spelling the
 * hints use. `budgetChars` lowers the response budget in a test.
 */
export interface PatchReadOpts extends ArtifactReadArgs {
  channel?: ArtifactReadChannel;
  budgetChars?: number;
  full?: false;
}

/**
 * The `get_patch` payload: the contract's header (`path`, `hash` of the whole
 * file, `frontmatter` — carrying `patch_kind`, `applied` and `brief` — `lines`,
 * `chars`; a patch has no header fields of its own) as the first fields, then
 * one view (`windows` | `outline` | `hits`) and `truncated`, always present.
 * No `content` and no `body` at the top level (`echo-free`).
 */
export type PatchReadPayload = ArtifactReadHeader & Omit<ArtifactReadResult, 'header'>;

/**
 * Internal list-item shape for `listPatches()`. Was previously the shared
 * `PatchListItem` DTO — see `PatchDetail`'s doc comment for why this moved.
 */
export interface PatchListItem {
  path: string;
  title: string;
  /** 2.1.121: the release the patch is pinned to; `null` = release unknown (`m23rel01`). */
  release: string | null;
  patchKind: PatchKind;
  /** 2.2.47 (brief §1.2, §1.4) — the RESOLVED state ({@link resolvePatchHeader}); replaces `applied`. */
  state: PatchState;
  /** 2.2.47 — present only when `state` is `rejected`; `''` for a rejected patch without a reason. */
  rejectedReason?: string;
  createdAt: string;
  createdBy: string;
  /** `created_at` of the latest file_version row with kind='patch'. */
  lastModified: string;
  /** Count of chat threads with context_type='patch' pointing at this patch. */
  threadCount: number;
  /** Parsed frontmatter with the RESOLVED `state` (2.2.47, {@link resolvePatchHeader}) —
   *  lets routes/artifacts.ts build `ArtifactListItem` without a second
   *  frontmatter-indexer lookup for the same record. */
  frontmatter: PatchFrontmatter;
  /** sha256 of the latest captured version's content — reuses the version
   *  lookup this method already does for `lastModified`, instead of the
   *  router re-querying `file_version` and re-hashing per row. */
  hash: string;
}

const VALID_PATCH_KINDS: ReadonlySet<string> = new Set([
  'drift',
  'missing',
  'incorrect',
  'clarification',
]);

export class PatchService {
  constructor(private deps: PatchServiceDeps) {}

  /**
   * 2.1.57 (M36 `m36l4fam`) — one critical section per patch path for every
   * read-modify-write of the file, as `PlanService` and `BriefService` already
   * hold for plans and briefs. The frontmatter write merges ONLY the keys it was
   * sent into the file it read under this same queue, so a concurrent content
   * save or a second frontmatter write is never lost — and no channel needs an
   * `expectedHash` it would have nowhere to take from.
   */
  private readonly locks = new KeyedQueue();

  // ─── Reads ───────────────────────────────────────────────────────────────

  /**
   * 2.2.10 (spec-operation `get-patch`, M23 `m23mcp01`) — the `get_patch` read
   * under the artifact read contract of M36 (`0htz88vj`): the header, ONE view
   * (content windows, outline with `stat`, hits with `query` / `regex`) and
   * `truncated`, with a `truncationHint` whenever something was cut. The range,
   * the views, the budget with its degradation order and the refusals
   * `INVALID_ARGUMENT` / `CONTENT_CHANGED` are `readArtifact`'s, without a
   * variant of the kind; this method declares only the address and its
   * refusals (`PATCH_NOT_FOUND`, `PATCH_INVALID_FRONTMATTER`). A patch never
   * enters `section_index`, so the contract is the only way to read on through
   * a long patch.
   *
   * `{ full: true }` is the WRITER's read and keeps the `PatchDetail` shape.
   */
  async getPatch(relPath: string, opts: { full: true }): Promise<PatchDetail>;
  async getPatch(relPath: string, opts?: PatchReadOpts): Promise<PatchReadPayload>;
  async getPatch(relPath: string, opts?: PatchReadOpts | { full: true }): Promise<PatchDetail | PatchReadPayload> {
    // 2.2.47 (brief §1.2) — every read returns the RESOLVED state in
    // `frontmatter`; the file and its `hash` are never touched by a read.
    if (opts?.full === true) {
      const raw = await this.loadPatch(relPath);
      return { ...raw, frontmatter: resolvePatchHeader(raw.frontmatter) };
    }
    const content = await this.readPatchFile(relPath);
    const { channel, budgetChars, ...args } = (opts ?? {}) as PatchReadOpts;
    // The header leads the payload, its fields first and whole; the view and
    // `truncated` follow (M36 `1qphdsdz`).
    const { header, ...view } = readArtifact(content, args, {
      kind: 'patch',
      path: relPath,
      ...(channel !== undefined ? { channel } : {}),
      ...(budgetChars !== undefined ? { budgetChars } : {}),
    });
    return {
      ...header,
      frontmatter: resolvePatchHeader(header.frontmatter as PatchFrontmatter) as Record<string, unknown>,
      ...view,
    };
  }

  /**
   * The WRITER's read: the file's header AS STORED (no resolution), so a write
   * merges over exactly what is on disk and never persists a resolved value it
   * was not asked to write.
   */
  private async loadPatch(relPath: string): Promise<PatchDetail> {
    const content = await this.readPatchFile(relPath);
    const parsed = matter(content);
    const frontmatter = (parsed.data ?? {}) as PatchFrontmatter;
    // `full` is the WRITER's read — see BriefService.getBrief: a writer that
    // recomposes the file from a budget-cut body would delete the rest of it.
    return {
      path: relPath,
      title: extractTitle(parsed.content, frontmatter, relPath),
      frontmatter,
      body: parsed.content,
      content,
      hash: hashContent(content),
      release: this.resolveRelease(frontmatter, this.knownReleaseNames()),
    };
  }

  /** The bytes of a patch file, refused with the patch family's codes. */
  private async readPatchFile(relPath: string): Promise<string> {
    if (!(await this.deps.patchesPages.exists(relPath))) {
      // 2.1.4 (M23): the named wire code of the patch family, not a bare NOT_FOUND.
      throw new DomainError('PATCH_NOT_FOUND', `patch '${relPath}' not found`);
    }
    const abs = this.absPath(relPath);
    const content = await fs.readFile(abs, 'utf-8');
    const parsed = matter(content);
    const frontmatter = (parsed.data ?? {}) as PatchFrontmatter;
    if (frontmatter.type !== 'patch') {
      throw new DomainError(
        'PATCH_INVALID_FRONTMATTER',
        `file '${relPath}' is not a patch (frontmatter.type=${JSON.stringify(frontmatter.type)})`,
      );
    }
    return content;
  }

  listPatches(opts: PatchListOpts = {}): PatchListItem[] {
    const releaseNames = this.knownReleaseNames();
    const records = this.deps.frontmatterIndexer.findByFrontmatterType('patch', {
      rootId: this.deps.patchesPages.rootId,
    });
    const out: PatchListItem[] = [];
    for (const rec of records) {
      // 2.2.47 (brief §1.2): the state is RESOLVED, never read raw — a legacy
      // `status` key is an unknown field (even `status: completed` reads as
      // `pending`). Files are not migrated.
      const fm = resolvePatchHeader(rec.frontmatter as PatchFrontmatter);
      const state = fm.state as PatchState;
      const release = this.resolveRelease(fm, releaseNames);
      // The filter compares the FIELD: a name with no release matches nothing
      // that is known, so it gives an empty list (`m23brsv01`).
      if (opts.release !== undefined && opts.release !== release) continue;
      if (opts.state !== undefined && opts.state !== state) continue;
      const lastVersion = this.deps.pageVersions.getLatestForPath(rec.path, undefined, this.deps.patchesPages.rootId);
      const createdAt = toIso(fm.created_at);
      out.push({
        path: rec.path,
        title: extractTitleFromFrontmatter(fm, rec.path),
        release,
        patchKind: normalizeKind(fm.patch_kind),
        state,
        ...(state === 'rejected' ? { rejectedReason: String(fm.rejected_reason ?? '') } : {}),
        createdAt,
        createdBy: String(fm.created_by ?? ''),
        lastModified: lastVersion?.createdAt ?? createdAt,
        threadCount: opts.includeThreadInfo ? this.deps.chatService.threadCountForPatch(rec.path) : 0,
        frontmatter: fm,
        hash: lastVersion ? hashContent(lastVersion.data.content) : '',
      });
    }
    /*
     * 2.1.18 (M23 `m23brsv01`) — the order is the domain's, so every channel
     * (REST, `list_patches` in `transagent-tools`) pages over the same stable
     * sequence: `created_at` ascending, ties broken by `path`; a patch without a
     * (parseable) `created_at` — a hand-dropped file — goes last, by `path`.
     */
    return out.sort(comparePatchListOrder);
  }

  // ─── Mutations ──────────────────────────────────────────────────────────


  /** The bytes of one patch, through the shared primitive. See `BriefService.writeBytes`. */
  private async writeBytes(relPath: string, content: string, actor: 'user' | 'agent' = 'user'): Promise<void> {
    const records = this.deps.patchesRecords;
    if (records) {
      await records.write(relPath, { raw: content }, { actor, chain: false });
      return;
    }
    const abs = this.absPath(relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    this.deps.patchesWatcher.suppress(relPath);
    try {
      await fs.writeFile(abs, content, 'utf-8');
    } catch (err) {
      this.deps.patchesWatcher.unsuppress?.(relPath);
      throw err;
    }
  }

  updateContent(opts: PatchUpdateContentOpts): Promise<PatchDetail> {
    // Same queue as `writeHeader` and `setPatchState`: all rewrite the whole file from a read.
    return this.locks.run(opts.path, () => this.updateContentLocked(opts));
  }

  private async updateContentLocked(opts: PatchUpdateContentOpts): Promise<PatchDetail> {
    const current = await this.loadPatch(opts.path);
    if (typeof opts.expectedHash === 'string' && opts.expectedHash !== current.hash) {
      throw new ConflictError('PATCH_CONFLICT', 'patch changed since last read', current.hash, current.content);
    }
    const incoming = matter(opts.content);
    const incomingFm = (incoming.data ?? {}) as PatchFrontmatter;
    const violated: string[] = PATCH_IMMUTABLE_FRONTMATTER_KEYS.filter(
      (k) => JSON.stringify(incomingFm[k]) !== JSON.stringify(current.frontmatter[k]),
    );
    if (violated.length > 0) {
      throw new DomainError(
        'IMMUTABLE_FIELD',
        `cannot mutate immutable frontmatter keys: ${violated.join(', ')}`,
      );
    }
    /**
     * 2.2.47 (brief §1.4, M23 `bjl3jan6`) — the header's domain fields are
     * validated against the kind contract like on the generic route (M36
     * `7kzxldee`), instead of the old `applied`-flip check: see
     * {@link validateContentHeader}. A state change the save carries gets its
     * derived predecessor spliced into the header bytes.
     */
    const content = validateContentHeader(
      opts.content,
      incomingFm as Record<string, unknown>,
      current.frontmatter as Record<string, unknown>,
    );
    await this.writeBytes(opts.path, content);
    await this.deps.pageVersions.recordVersion(
      opts.path,
      'update',
      'user',
      undefined,
      this.deps.patchesSerializer,
      this.deps.patchesPages.rootId,
    );
    await this.deps.frontmatterIndexer.indexPage(this.deps.patchesPages.rootId, opts.path);
    return this.getPatch(opts.path, { full: true });
  }

  /**
   * 2.2.47 (M36 `7kzxldee`, `0wsf113n`) — the header write of the generic
   * frontmatter route. Read, validation, derived-predecessor write, companion
   * removal and write are ONE critical section under this service's per-path
   * queue — the same one every other write of the file takes — and no
   * `expectedHash` is taken. The service names no field: `prepare` (the route's,
   * built from the root kind's header contract) gets the header read under the
   * lock, validates it and returns the next header — the sent keys merged over
   * it, the derived predecessor written, a companion the value no longer
   * requires removed. Throwing from `prepare` writes nothing. A header-only
   * write adds no version (M36 `w0gma02l`).
   */
  writeHeader(opts: PatchWriteHeaderOpts): Promise<PatchDetail> {
    return this.locks.run(opts.path, async () => {
      const current = await this.loadPatch(opts.path);
      const next = opts.prepare({ ...(current.frontmatter as Record<string, unknown>) });
      const changed = Object.keys({ ...current.frontmatter, ...next }).filter(
        (k) => JSON.stringify((next as Record<string, unknown>)[k]) !== JSON.stringify((current.frontmatter as Record<string, unknown>)[k]),
      );
      if (changed.length > 0) {
        const summary = changed
          .map((k) => (k in next ? `set ${k}=${JSON.stringify(next[k])}` : `unset ${k}`))
          .join(', ');
        await this.writeFrontmatterLocked(current, next as PatchFrontmatter, opts.changedBy ?? 'user', summary);
      }
      return this.getPatch(opts.path, { full: true });
    });
  }

  /** Writes `next` as the header over a `full` read taken under `locks` for the same path. */
  private async writeFrontmatterLocked(
    current: PatchDetail,
    next: PatchFrontmatter,
    changedBy: 'user' | 'agent',
    changeSummary: string,
  ): Promise<void> {
    // 2.1.102 (M36 `k2c1ehy4`) — the block's bytes alone are replaced, the body
    // is the file's as read; on the content axis of `patches` (M36 `w0gma02l`)
    // the version write below adds no row for a header-only change.
    const newContent = spliceFrontmatter(current.content, next as Record<string, unknown>);
    await this.writeBytes(current.path, newContent, changedBy);
    await this.deps.pageVersions.recordVersion(
      current.path,
      'update',
      changedBy,
      undefined,
      this.deps.patchesSerializer,
      this.deps.patchesPages.rootId,
      changeSummary,
    );
    await this.deps.frontmatterIndexer.indexPage(this.deps.patchesPages.rootId, current.path);
  }

  /**
   * 2.2.47 (brief §1.4, M23 `bjl3jan6`, `z0xgexf6`; spec-operations
   * `mark-patch-applied` / `mark-patch-rejected`) — the state operation; it
   * replaces `markApplied` / `updateFrontmatter` / `writeApplied`.
   *
   * ONE critical section in this service's per-path `KeyedQueue` — the lock
   * `writeHeader` (the generic route) and the content writes take — and no
   * `expectedHash`: read the file, resolve its current state (the shared
   * resolver of the kind contract), check the transition, then write `state`,
   * the derived predecessor `applied == (state == applied)`, `rejected_reason`
   * for `rejected`, and drop `rejected_reason` under any other state. The rest
   * of the header passes through (a legacy `status` key stays). A header-only
   * write adds no version-history entry (M36 `w0gma02l`).
   *
   * Agent channel (default): `pending → applied` and `pending → rejected` only;
   * apply on `rejected` or reject on `applied` is `PATCH_TRANSITION_DENIED` (so
   * of two parallel transitions out of `pending` the second loses); a repeat at
   * the same state is `changed: false` and writes nothing (for `rejected`, the
   * existing reason stays and is returned). `'user'` sets any state.
   */
  async setPatchState(opts: PatchSetStateOpts): Promise<PatchSetStateResult> {
    const target = opts.state as unknown;
    if (typeof target !== 'string' || !(PATCH_STATES as readonly string[]).includes(target)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `state must be one of ${PATCH_STATES.join(', ')}, got ${JSON.stringify(target)}`,
      );
    }
    const state = target as PatchState;
    const companionField = requiredCompanion(PATCH_HEADER, 'state', 'rejected');
    let reason: string | undefined;
    if (state === 'rejected') {
      if (typeof opts.reason !== 'string' || opts.reason.trim() === '') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          'reason is required to reject a patch and must not be empty',
          'say why the patch will not be applied',
        );
      }
      reason = opts.reason.trim();
    } else if (opts.reason !== undefined) {
      throw new DomainError('INVALID_ARGUMENT', `reason is accepted only with state 'rejected', not '${state}'`);
    }
    const changedBy = opts.changedBy ?? 'agent';

    return this.locks.run(opts.path, async () => {
      const current = await this.loadPatch(opts.path);
      const fileHeader = current.frontmatter as Record<string, unknown>;
      const currentState = resolveFieldValue(PATCH_HEADER, 'state', fileHeader) as PatchState;
      const currentReason =
        currentState === 'rejected' && companionField ? String(fileHeader[companionField] ?? '') : undefined;

      if (changedBy === 'agent') {
        if (currentState === state) {
          // A repeat: no write, no event; under `rejected` the existing reason stays.
          return { state, changed: false, ...(state === 'rejected' ? { rejectedReason: currentReason ?? '' } : {}) };
        }
        if (currentState !== 'pending') {
          throw new DomainError(
            'PATCH_TRANSITION_DENIED',
            `patch '${opts.path}' is ${currentState}; the agent channel cannot move it to ${state}`,
            'the state of this patch is changed in the UI — the settings popover on the patch page',
          );
        }
      } else if (currentState === state && (state !== 'rejected' || currentReason === reason)) {
        return { state, changed: false, ...(state === 'rejected' ? { rejectedReason: currentReason ?? '' } : {}) };
      }

      // Spread-then-set: every other key — a legacy `status` included — survives.
      const next: Record<string, unknown> = { ...fileHeader, state };
      const pred = derivedPredecessor(PATCH_HEADER, 'state', state);
      if (pred) next[pred.field] = pred.value;
      const companion = headerFieldContract(PATCH_HEADER, 'state')?.companion;
      if (companion) {
        if (requiredCompanion(PATCH_HEADER, 'state', state) !== undefined) next[companion.field] = reason;
        else delete next[companion.field];
      }
      const summary =
        state === 'rejected' ? `set state=rejected, rejected_reason=${JSON.stringify(reason)}` : `set state=${state}`;
      await this.writeFrontmatterLocked(current, next as PatchFrontmatter, changedBy, summary);
      return { state, changed: true, ...(state === 'rejected' ? { rejectedReason: reason ?? '' } : {}) };
    });
  }

  /**
   * 2.2.47 (spec-operation `mark-patch-rejected`) — the agent's rejection with
   * a reason: {@link setPatchState} with `state: rejected` on the agent channel.
   */
  markRejected(input: { path: string; reason: string }): Promise<PatchSetStateResult> {
    return this.setPatchState({ path: input.path, state: 'rejected', reason: input.reason, changedBy: 'agent' });
  }

  // ─── Internals ──────────────────────────────────────────────────────────

  private absPath(relPath: string): string {
    return path.join(this.deps.patchesPages.root, relPath);
  }

  private knownReleaseNames(): ReadonlySet<string> {
    return this.deps.releaseNames?.() ?? new Set<string>();
  }

  /**
   * 2.1.121 (M23 `m23rel01`) — the release a patch is pinned to: the `release`
   * frontmatter field when it names a release of this project, else `null`
   * (release unknown: no field — a legacy patch with `brief` included — or a
   * release deleted or renamed). No fallback by file-name prefix.
   */
  private resolveRelease(fm: PatchFrontmatter, releaseNames: ReadonlySet<string>): string | null {
    const declared = fm.release;
    return typeof declared === 'string' && declared.length > 0 && releaseNames.has(declared) ? declared : null;
  }
}

/**
 * 2.2.47 (brief §1.2, M23 `m23edg01`) — the header as every read returns it:
 * `state` replaced by its resolved value through the shared resolver of the
 * root kind's contract (`withResolvedExecutionState(PATCH_HEADER, …)` — a
 * disagreeing predecessor `applied`, then `state`, then `applied`, then the
 * default `pending`; a `state` outside the domain counts as absent). The
 * companion `rejected_reason` is kept only under `rejected` (ignored on read
 * under any other state). Every other key — a legacy `status` included — is
 * passed through untouched and never reinterpreted. Pure: the input is not
 * modified.
 */
export function resolvePatchHeader(fm: PatchFrontmatter): PatchFrontmatter {
  const resolved = withResolvedExecutionState(PATCH_HEADER, (fm ?? {}) as Record<string, unknown>) as PatchFrontmatter;
  if (resolved.state !== 'rejected' && Object.prototype.hasOwnProperty.call(resolved, 'rejected_reason')) {
    const { rejected_reason: _ignored, ...rest } = resolved;
    return rest as PatchFrontmatter;
  }
  return resolved;
}

/**
 * 2.2.47 (brief §1.4, M23 `bjl3jan6`, M36 `7kzxldee`) — the header check of a
 * full-content save, read from the kind contract (`PATCH_HEADER`) alone. Only
 * what the save CHANGES against the file is judged, so a save that preserves a
 * header the app would not write itself (a hand-typed state, a stale reason)
 * still goes through:
 *  - a changed domain field outside its domain is `INVALID_FIELD_VALUE`;
 *  - when a field with a companion (or the companion) changed: a value
 *    requiring the companion without it, or with it empty after trim, is
 *    `INVALID_FIELD_VALUE`, and so is a changed companion under a value that
 *    does not require it;
 *  - a predecessor (never mutable) may change only to the value derived from
 *    the save's field — any other change is `IMMUTABLE_FIELD`;
 *  - a changed field whose predecessor the save left disagreeing gets the
 *    derived predecessor spliced into the header bytes (the body untouched),
 *    so the state read back is the state written.
 * Returns the content to write.
 */
function validateContentHeader(
  content: string,
  incoming: Record<string, unknown>,
  current: Record<string, unknown>,
): string {
  const contract = PATCH_HEADER;
  const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  const same = (k: string) => JSON.stringify(incoming[k]) === JSON.stringify(current[k]);
  const fields = contract.fields ?? {};
  let splice: Record<string, unknown> | null = null;
  const blocked: string[] = [];
  const derivedChecked = new Set<string>();
  for (const name of Object.keys(fields)) {
    const decl = fields[name]!;
    if (decl.domain === undefined) continue;
    const changed = !same(name);
    if (changed && has(incoming, name) && !fieldInDomain(contract, name, incoming[name])) {
      throw new DomainError(
        'INVALID_FIELD_VALUE',
        `invalid value for frontmatter field '${name}': ${JSON.stringify(incoming[name])}`,
      );
    }
    const companion = decl.companion;
    if (companion && (changed || !same(companion.field))) {
      const value = has(incoming, name) ? incoming[name] : resolveFieldValue(contract, name, incoming);
      if (requiredCompanion(contract, name, value) !== undefined) {
        const c = incoming[companion.field];
        if (typeof c !== 'string' || c.trim() === '') {
          throw new DomainError(
            'INVALID_FIELD_VALUE',
            `frontmatter field '${name}': ${JSON.stringify(value)} requires a non-empty '${companion.field}'`,
          );
        }
      } else if (!same(companion.field) && has(incoming, companion.field)) {
        throw new DomainError(
          'INVALID_FIELD_VALUE',
          `invalid value for frontmatter field '${companion.field}': allowed only when '${name}' is ${JSON.stringify(companion.at)}`,
        );
      } else if (changed && has(incoming, name) && has(incoming, companion.field)) {
        // The save moved the field to a value that does not require the
        // companion and left the companion as the file had it: the companion
        // goes (brief §1.3, P-W2), written into the header bytes like the
        // derived predecessor.
        const next: Record<string, unknown> = { ...(splice ?? incoming) };
        delete next[companion.field];
        splice = next;
      }
    }
    if (decl.predecessor && changed && has(incoming, name)) {
      const pred = derivedPredecessor(contract, name, incoming[name] as HeaderFieldValue)!;
      derivedChecked.add(pred.field);
      if (JSON.stringify(incoming[pred.field]) !== JSON.stringify(pred.value)) {
        // The save changed the predecessor itself to another value: refused.
        // Left as it was: the derived value is written for it.
        if (!same(pred.field)) blocked.push(pred.field);
        else splice = { ...(splice ?? incoming), [pred.field]: pred.value };
      }
    }
  }
  for (const p of predecessorFieldsOf(contract)) {
    if (!derivedChecked.has(p) && !same(p)) blocked.push(p);
  }
  if (blocked.length > 0) {
    throw new DomainError('IMMUTABLE_FIELD', `cannot mutate immutable frontmatter keys: ${blocked.join(', ')}`);
  }
  return splice ? spliceFrontmatter(content, splice) : content;
}

/**
 * 2.1.18 (M23) — `listPatches`' stable order: `created_at` ascending, tie by
 * `path`; a missing or unparseable `created_at` sorts after every dated patch,
 * by `path`. Exported so the order has one definition.
 */
export function comparePatchListOrder(
  a: { path: string; createdAt: string },
  b: { path: string; createdAt: string },
): number {
  const ta = a.createdAt === '' ? Number.NaN : Date.parse(a.createdAt);
  const tb = b.createdAt === '' ? Number.NaN : Date.parse(b.createdAt);
  const aDated = !Number.isNaN(ta);
  const bDated = !Number.isNaN(tb);
  if (aDated !== bDated) return aDated ? -1 : 1;
  if (aDated && bDated && ta !== tb) return ta - tb;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function stem(p: string): string {
  return path.basename(p).replace(/\.md$/i, '');
}

function normalizeKind(raw: unknown): PatchKind {
  return VALID_PATCH_KINDS.has(String(raw)) ? (raw as PatchKind) : 'clarification';
}

function extractTitle(body: string, fm: PatchFrontmatter, relPath: string): string {
  const h1 = body.match(/^#\s+(.+)$/m);
  if (h1 && h1[1]) return h1[1].trim();
  return extractTitleFromFrontmatter(fm, relPath);
}

function extractTitleFromFrontmatter(fm: PatchFrontmatter, relPath: string): string {
  if (typeof fm.title === 'string' && fm.title.length > 0) return fm.title;
  return stem(relPath);
}
