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
 *     only `applied` is mutable from the claude4spec side (0.2.14 — it
 *     replaced the `status: awaiting | completed` enum with the same boolean
 *     the plan carries).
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
  /** 0.2.14: narrow to applied (`true`) or pending (`false`). Omit for all. */
  applied?: boolean;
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

export interface PatchUpdateFrontmatterOpts {
  path: string;
  applied: boolean;
  /** Who flips it: the user from the patch page (REST), or the patch thread's agent. Default `'user'`. */
  changedBy?: 'user' | 'agent';
}

/**
 * Internal detail shape for `getPatch()`/`updateContent()`/`updateFrontmatter()`.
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
  applied: boolean;
  createdAt: string;
  createdBy: string;
  /** `created_at` of the latest file_version row with kind='patch'. */
  lastModified: string;
  /** Count of chat threads with context_type='patch' pointing at this patch. */
  threadCount: number;
  /** Raw parsed frontmatter — lets routes/artifacts.ts build `ArtifactListItem`
   *  without a second frontmatter-indexer lookup for the same record. */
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
    // `full` is the WRITER's read — see BriefService.getBrief: a writer that
    // recomposes the file from a budget-cut body would delete the rest of it.
    if (opts?.full === true) {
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
    const { channel, budgetChars, ...args } = (opts ?? {}) as PatchReadOpts;
    // The header leads the payload, its fields first and whole; the view and
    // `truncated` follow (M36 `1qphdsdz`).
    const { header, ...view } = readArtifact(content, args, {
      kind: 'patch',
      path: relPath,
      ...(channel !== undefined ? { channel } : {}),
      ...(budgetChars !== undefined ? { budgetChars } : {}),
    });
    return { ...header, ...view };
  }

  listPatches(opts: PatchListOpts = {}): PatchListItem[] {
    const releaseNames = this.knownReleaseNames();
    const records = this.deps.frontmatterIndexer.findByFrontmatterType('patch', {
      rootId: this.deps.patchesPages.rootId,
    });
    const out: PatchListItem[] = [];
    for (const rec of records) {
      const fm = rec.frontmatter as PatchFrontmatter;
      // 0.2.14: a legacy `status` key is an unknown field — even
      // `status: completed` reads as `applied: false`. Files are not migrated.
      const applied = fm.applied === true;
      const release = this.resolveRelease(fm, releaseNames);
      // The filter compares the FIELD: a name with no release matches nothing
      // that is known, so it gives an empty list (`m23brsv01`).
      if (opts.release !== undefined && opts.release !== release) continue;
      if (opts.applied !== undefined && opts.applied !== applied) continue;
      const lastVersion = this.deps.pageVersions.getLatestForPath(rec.path, undefined, this.deps.patchesPages.rootId);
      const createdAt = toIso(fm.created_at);
      out.push({
        path: rec.path,
        title: extractTitleFromFrontmatter(fm, rec.path),
        release,
        patchKind: normalizeKind(fm.patch_kind),
        applied,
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
    // Same queue as `updateFrontmatter`: both rewrite the whole file from a read.
    return this.locks.run(opts.path, () => this.updateContentLocked(opts));
  }

  private async updateContentLocked(opts: PatchUpdateContentOpts): Promise<PatchDetail> {
    const current = await this.getPatch(opts.path, { full: true });
    if (typeof opts.expectedHash === 'string' && opts.expectedHash !== current.hash) {
      throw new ConflictError('PATCH_CONFLICT', 'patch changed since last read', current.hash, current.content);
    }
    const incoming = matter(opts.content);
    const incomingFm = (incoming.data ?? {}) as PatchFrontmatter;
    const violated: string[] = PATCH_IMMUTABLE_FRONTMATTER_KEYS.filter(
      (k) => JSON.stringify(incomingFm[k]) !== JSON.stringify(current.frontmatter[k]),
    );
    /**
     * 0.2.86 — `applied` is mutable, but through ONE door: `PATCH
     * .../frontmatter`. A full-content save that flips it would be a second,
     * undeclared writer of a user declaration. Compared as read (absent =
     * false), so a save that merely preserves an absent key is not a flip.
     */
    if ((incomingFm.applied === true) !== (current.frontmatter.applied === true)) {
      violated.push('applied');
    }
    if (violated.length > 0) {
      throw new DomainError(
        'IMMUTABLE_FIELD',
        `cannot mutate immutable frontmatter keys: ${violated.join(', ')}`,
      );
    }
    await this.writeBytes(opts.path, opts.content);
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
   * 2.1.57 (M36 `m36l4fam`, M23 `m23edg01`) — the read of the current file and
   * the write of the merged frontmatter are ONE critical section under the
   * per-path queue; no `expectedHash` is taken.
   */
  updateFrontmatter(opts: PatchUpdateFrontmatterOpts): Promise<PatchDetail> {
    return this.locks.run(opts.path, async () => {
      const current = await this.getPatch(opts.path, { full: true });
      await this.writeApplied(current, opts.applied, opts.changedBy ?? 'user');
      return this.getPatch(opts.path, { full: true });
    });
  }

  /**
   * The `applied` write itself, over a `full` read the caller took under
   * `locks` for the same path.
   */
  private async writeApplied(current: PatchDetail, applied: boolean, changedBy: 'user' | 'agent'): Promise<void> {
    // Spread-then-set: a legacy `status` key already in the file survives the
    // write untouched (gray-matter pass-through), it is simply never read.
    const next: PatchFrontmatter = { ...current.frontmatter, applied };
    // 2.1.102 (M36 `k2c1ehy4`) — the block's bytes alone are replaced, the body
    // is the file's as read; on the content axis of `patches` (M36 `w0gma02l`)
    // the version write below adds no row for the flag.
    const newContent = spliceFrontmatter(current.content, next as Record<string, unknown>);
    await this.writeBytes(current.path, newContent, changedBy);
    await this.deps.pageVersions.recordVersion(
      current.path,
      'update',
      changedBy,
      undefined,
      this.deps.patchesSerializer,
      this.deps.patchesPages.rootId,
      `set applied=${applied}`,
    );
    await this.deps.frontmatterIndexer.indexPage(this.deps.patchesPages.rootId, current.path);
  }

  /**
   * 2.1.4 (M23) — `mark_patch_applied`: the patch thread's agent declares "what
   * this patch reported is now folded into the spec", as the LAST step of the
   * work. A declaration, not a computed fact — nothing checks it against pages
   * or versions.
   *
   * ONE-WAY from the agent channel: `applied: false` is refused; reverting the
   * flag stays a user action (the toggle on `/patches/:path`, REST frontmatter).
   * Idempotent: a repeat on an already-applied patch writes no file, records no
   * version and notifies no client.
   */
  async markApplied(input: { path: string; applied: unknown }): Promise<{ path: string; applied: true }> {
    if (typeof input.applied !== 'boolean') {
      throw new DomainError('INVALID_ARGUMENT', 'applied is required and must be a boolean');
    }
    if (input.applied === false) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        'this tool only marks a patch applied; it cannot unmark one',
        'unset it in the UI — the settings popover on the patch page',
      );
    }
    await this.locks.run(input.path, async () => {
      const current = await this.getPatch(input.path, { full: true });
      if (current.frontmatter.applied !== true) await this.writeApplied(current, true, 'agent');
    });
    return { path: input.path, applied: true };
  }

  async createThreadForPatch(
    relPath: string,
    name?: string | null,
  ): Promise<{ threadId: string }> {
    if (!(await this.deps.patchesPages.exists(relPath))) {
      throw new DomainError('PATCH_NOT_FOUND', `patch '${relPath}' not found`);
    }
    const thread = this.deps.chatService.createThread(name ?? `Patch: ${relPath}`, {
      contextType: 'patch',
      patchPath: relPath,
    });
    return { threadId: thread.id };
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
