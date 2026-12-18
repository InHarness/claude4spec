/**
 * M21 BriefService — thin wrapper over the `MarkdownFileStore` primitive
 * of the system root `briefs` (no `PagesService` facade). Briefs are markdown files with mandatory YAML
 * frontmatter (`type: brief`, optional `origin`, `generated_at`, `implemented`). The file
 * itself is the source of truth (consumed both by humans in UI and by coding
 * agents in terminal). DB participation is limited to:
 *   - `chat_thread.brief_path` (M05) for editorial threads
 *   - `file_version` (M17 Phase 4) — automatic via shared FileVersionService
 *
 * Design notes:
 *   - **Zero new tables**. Listing comes from PagesFrontmatterIndexer.
 *   - **Optimistic concurrency** by sha256 hash of full content (frontmatter+body).
 *   - **Immutable frontmatter** keys protected: type/origin/generated_at
 *     (2.1.121, M21 `4xwwuy3k`). Mutation attempt → DomainError.
 *   - 2.1.121: the `briefs` root lives in a Codebase project (capability
 *     `briefs`, M61). A brief's `origin` names a window of RELEASED releases of
 *     an attached specification; this service no longer reads the project's own
 *     releases — neither for the window nor for the list order.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { parseSections } from '../../shared/section-parser.js';
import matter from 'gray-matter';
import type { Brief, BriefChangedBy, BriefCreateOrigin, BriefFrontmatter, BriefOrigin } from '../../shared/entities.js';
import { BRIEF_IMMUTABLE_FRONTMATTER_KEYS } from '../../shared/entities.js';
import type { MarkdownFileStore } from './markdown-file-store.js';
import { hashContent } from './artifact-content.js';
import type { RecordStore } from '../fs/record-store.js';
import type { MarkdownRecord } from '../fs/record-adapters.js';
import type { SelfWriteMarker } from '../fs/sources.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import type { FileVersionService } from './file-version.js';
import { spliceFrontmatter, type FileSerializer } from './file-serializer.js';
import type { ChatService } from './chat.js';
import type { ReleaseService } from './release.js';
import type { PagesFrontmatterIndexer } from './pages-frontmatter-indexer.js';
import { DomainError } from './tags.js';
import {
  readArtifact,
  type ArtifactReadArgs,
  type ArtifactReadChannel,
  type ArtifactReadHeader,
  type ArtifactReadResult,
} from './artifact-read.js';
import { compareBriefsByGeneratedAt } from '../../core/briefs/order.js';
import { briefFileBase } from '../../core/briefs/file-name.js';
import { readBriefOrigin } from '../../core/briefs/origin.js';
import { KeyedQueue } from '../fs/keyed-queue.js';

export interface BriefServiceDeps {
  briefsPages: MarkdownFileStore;
  briefsWatcher: SelfWriteMarker;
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
  briefsRecords?: RecordStore<MarkdownRecord> | null;
  briefsSerializer: FileSerializer;
  pageVersions: FileVersionService;
  chatService: ChatService;
  /**
   * 2.1.121 — no longer read. The window of a brief names releases of an
   * attached specification, not of this project, and the list is ordered by
   * `generated_at`, not by the release axis.
   */
  releaseService?: ReleaseService;
  /**
   * 2.1.121 (M21 `m21srvct`) — validates an `origin` against the attached
   * specification before the file is allocated (declared and ready, both ends
   * released, `from` not later than `to`). Absent: only the shape is checked.
   */
  originValidator?: (origin: BriefOrigin) => Promise<void> | void;
  frontmatterIndexer: PagesFrontmatterIndexer;
  ws: WsEmitter;
}

export interface BriefCreateOpts {
  /**
   * 2.1.121 (M21 `evyvs198`) — the origin of the brief, written verbatim to
   * the immutable `origin` frontmatter as `{ spec, from, to, roots? }`.
   * Omitted = a brief from a conversation: no `origin` key, no window to
   * validate, the file named `brief-{date}`.
   */
  origin?: BriefCreateOrigin;
  /**
   * The brief's full body, written VERBATIM under the generated frontmatter.
   *
   * 0.1.69 introduced it for one in-process caller (a brief against the current
   * state, synthesized from the parent thread's `message`). 0.2.94 makes it part
   * of the public create contract: a caller who has already read the code and
   * the specification writes the brief itself and no agent turn is run at all.
   *
   * It is ORTHOGONAL to the origin. Absent ⇒ the generated stub body, whose
   * text a `context_type='codebase_chat'` turn with `brief_path` set (M74
   * `t6h0l0p3`) fills in later. Empty after trim ⇒
   * `VALIDATION`, raised before the file is allocated.
   */
  content?: string;
  suffix?: string;
  /**
   * 2.1.151 (`brief-tools-update-brief`: "Zapis z aktorem `agent`") — the actor
   * of the brief's first `create` version. Default `user` (POST /api/briefs, the
   * window); the founding `update_brief` (`attachNewBrief`) passes `agent`.
   */
  changedBy?: BriefChangedBy;
}

/** 2.1.151 (M21 m21srvct, 47opytlw): the initial thread of a brief — top-level codebase_chat, no parent. */
export interface BriefThreadForBriefOpts {
  path: string;
  name?: string | null;
}

export interface BriefUpdateContentOpts {
  path: string;
  content: string;
  /**
   * 0.2.86 — REQUIRED (M43 guard `wymagany`). A brief has three concurrent
   * writers (the thread's turn, the UI, the terminal agent); last-write-wins
   * loses someone's work without a trace, so no caller may opt out.
   */
  expectedHash: string;
  changedBy: BriefChangedBy;
  changeSummary?: string;
}

export interface BriefUpdateFrontmatterOpts {
  path: string;
  patch: { implemented?: boolean };
  changedBy: BriefChangedBy;
}

export interface BriefListOpts {
  implemented?: boolean;
  /**
   * v0.1.129 fix: `threadCount` costs one extra `chatService` query per row —
   * the generic `/api/artifacts/brief` REST route (routes/artifacts.ts's
   * `buildBriefAdapter.list()`) never reads it off `BriefListItem` (the wire
   * `ArtifactListItem` doesn't carry the field at all), so that query used to
   * run on every list call regardless. Default `false` skips it; pass `true`
   * for a caller that actually needs the count (e.g. a direct-service test).
   */
  includeThreadInfo?: boolean;
}

/**
 * Internal list-item shape for `BriefService.listBriefs()`. Was previously the
 * shared `BriefListItem` DTO; M36 replaced the wire-level list shape with the
 * generic `ArtifactListItem` (no top-level title/threadCount — those
 * live in `frontmatter` or are dropped), so this stays a service-internal type
 * that `routes/artifacts.ts`'s brief adapter maps to `ArtifactListItem` at the
 * REST boundary.
 */
export interface BriefListItem {
  path: string;
  title: string | null;
  /** 2.1.121 — `null` = a brief from a conversation. */
  origin: BriefOrigin | null;
  implemented: boolean;
  generatedAt: string;
  lastModifiedAt: string | null;
  /** 0.1.69 B4: count of top-level (non-banka) brief threads for this brief. */
  threadCount: number;
  /** Raw parsed frontmatter — lets routes/artifacts.ts build `ArtifactListItem`
   *  without a second frontmatter-indexer lookup for the same record. */
  frontmatter: BriefFrontmatter;
  /** sha256 of the latest captured version's content — reuses the version
   *  lookup this method already does for `lastModifiedAt`, instead of the
   *  router re-querying `file_version` and re-hashing per row. */
  hash: string;
}

/**
 * 2.2.10 (spec-operation `get-brief`, M36 `0htz88vj`) — the arguments of the
 * `get_brief` read: the artifact read contract (`range`, `stat`, `query` /
 * `regex`, `limit` / `offset`, `hash`) plus the channel whose spelling the
 * hints use. `budgetChars` lowers the response budget in a test.
 */
export interface BriefReadOpts extends ArtifactReadArgs {
  channel?: ArtifactReadChannel;
  budgetChars?: number;
  full?: false;
}

/**
 * The `get_brief` payload: the contract's header (`path`, `hash` of the whole
 * file, `frontmatter`, `lines`, `chars` — a brief has no header fields of its
 * own) as the first fields, then one view (`windows` | `outline` | `hits`) and
 * `truncated`, always present. No `content` and no `body` at the top level
 * (`echo-free`): the text is carried only by `windows[].content`.
 */
export type BriefReadPayload = ArtifactReadHeader & Omit<ArtifactReadResult, 'header'>;

function generatedAtIso(value: unknown): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  return String(value ?? '');
}

export class BriefService {
  constructor(private deps: BriefServiceDeps) {}

  /**
   * Per-brief-path write queue. Serializes the read-compare-write cycle of one
   * brief, as `PlanService` does for plans. Without it two `update_brief` calls
   * from two editorial threads armed with the same `expectedHash` could both
   * pass the comparison across the awaits before either wrote, and the later
   * write would silently erase the earlier one — the opposite of
   * first-write-wins. Inside the queue the second caller re-reads the file the
   * first one wrote and is answered `BRIEF_CONFLICT`.
   */
  private readonly locks = new KeyedQueue();

  /**
   * 2.1.8 — the id of the root this service writes: the `briefs` system root,
   * whose store the context took from the registry BY KIND. It keys the
   * `file_version` rows (`rootId = 'briefs'`) and the frontmatter records; the
   * service never spells the id itself.
   */
  get rootId(): string {
    return this.deps.briefsPages.rootId;
  }

  /**
   * 2.1.95 (M64 `get-spec-project-brief`): the directory of the briefs root —
   * what a reader from ANOTHER project (the code project's agent) resolves a
   * brief path against before it opens the file, so a path that leaves the root
   * through a symlink is refused before any read.
   */
  get rootDir(): string {
    return this.deps.briefsPages.root;
  }

  // ─── Reads ───────────────────────────────────────────────────────────────

  /**
   * 2.2.10 (spec-operation `get-brief`, M21 `01ytpznn`) — the `get_brief` read
   * under the artifact read contract of M36 (`0htz88vj`): the header, ONE view
   * (content windows, outline with `stat`, hits with `query` / `regex`) and
   * `truncated`, with a `truncationHint` whenever something was cut. The range,
   * the views, the budget with its degradation order and the refusals
   * `INVALID_ARGUMENT` / `CONTENT_CHANGED` are `readArtifact`'s, without a
   * variant of the kind; this method declares only the address and its
   * refusals (`BRIEF_NOT_FOUND`, `BRIEF_INVALID_FRONTMATTER`).
   *
   * The payload carries no `body` and no `content` next to the windows: the
   * text would come back twice (`echo-free`). A brief never enters
   * `section_index`, so the contract is the only way to read on through a long
   * brief.
   *
   * `{ full: true }` is the WRITER's read and keeps the old `Brief` shape.
   */
  async getBrief(path: string, opts: { full: true }): Promise<Brief>;
  async getBrief(path: string, opts?: BriefReadOpts): Promise<BriefReadPayload>;
  async getBrief(path: string, opts?: BriefReadOpts | { full: true }): Promise<Brief | BriefReadPayload> {
    await this.assertBriefExists(path);
    const abs = this.absPath(path);
    const content = await fs.readFile(abs, 'utf-8');
    const parsed = matter(content);
    const frontmatter = (parsed.data ?? {}) as BriefFrontmatter;
    if (frontmatter.type !== 'brief') {
      throw new DomainError(
        'BRIEF_INVALID_FRONTMATTER',
        `file '${path}' is not a brief (frontmatter.type=${JSON.stringify(frontmatter.type)})`,
      );
    }
    const hash = hashContent(content);
    /*
     * `full` is the WRITER's read, and it is not an optimization.
     *
     * Every other caller wants the window: the budget is what keeps a 90 KB
     * brief from blowing the response. A writer does not, because it composes
     * the new file out of the body it was handed — `applyTextEdits(current.body,
     * …)` or `composeBody(current.body, 'append', …)`, then `matter.stringify`.
     * Hand it a window and the text past the cut is not "omitted from the
     * response", it is DELETED from the file: `hash` is the whole file's, so the
     * `expectedHash` guard sees nothing wrong and the write lands silently.
     * Refusing the write instead would be safe and useless — it is the long
     * briefs that most need punctual edits.
     */
    if (opts?.full === true) {
      return { path, frontmatter, body: parsed.content, content, hash };
    }
    const { channel, budgetChars, ...args } = (opts ?? {}) as BriefReadOpts;
    // The header leads the payload, its fields first and whole; the view and
    // `truncated` follow (M36 `1qphdsdz`).
    const { header, ...view } = readArtifact(content, args, {
      kind: 'brief',
      path,
      ...(channel !== undefined ? { channel } : {}),
      ...(budgetChars !== undefined ? { budgetChars } : {}),
    });
    return { ...header, ...view };
  }

  /**
   * 2.1.13 — `BRIEF_NOT_FOUND`, the code every row of `katalog-operacji-m21`
   * that addresses a brief declares for an unknown `path` (it was the generic
   * `NOT_FOUND`, which no brief row declares; only the CLI renamed it). One
   * refusal for reads and writes, on every channel: the MCP brief-tools, the
   * REST artifact family (`error-codes.ts` maps it to 404) and the CLI.
   *
   * The hint is the repair path, and it used to exist.
   *
   * `assertBriefExists` — the filesystem reader `c4s get-brief` ran before
   * item 23 — listed up to ten real brief filenames on every miss. Moving
   * the command onto this service dropped that: the caller got a bare
   * "brief 'x' not found", which is the least useful thing to say to
   * someone who has just proved they do not know the filename. The usual
   * miss is a nearly-right slug or a briefs-root-relative path written with
   * a directory prefix, both of which the list answers instantly.
   *
   * It matters most for the agent that is not allowed to look. The external
   * harness implementing a brief (M21 `xqksf67f`, a portable client of the
   * brief commands) is forbidden to read the spec repo by hand, so without
   * alternatives its only correct move is to stop. The built-in implementation
   * process (M65) reads the brief in the server and does not need the commands.
   */
  async assertBriefExists(path: string): Promise<void> {
    if (!(await this.deps.briefsPages.exists(path))) {
      throw new DomainError('BRIEF_NOT_FOUND', `brief '${path}' not found`, this.availableBriefsHint());
    }
  }

  /** Up to ten real brief paths, for the `BRIEF_NOT_FOUND` repair hint. */
  private availableBriefsHint(): string {
    const paths = this.deps.frontmatterIndexer
      .findByFrontmatterType('brief', { rootId: this.rootId })
      .map((r) => r.path);
    return paths.length > 0
      ? `available briefs: ${paths.slice(0, 10).join(', ')}${paths.length > 10 ? `, … (${paths.length} total)` : ''}`
      : 'no briefs found in the briefs root (.claude4spec/briefs)';
  }

  /**
   * 2.1.121 (M21 `0kz2u8g7`) — the list comes back by `generated_at`
   * descending, an equal `generated_at` settled by `path` descending in numeric
   * segments (`core/briefs/order.ts`). The origin takes no part in the key: a
   * brief from a window and a brief from a conversation stand in one order.
   *
   * The order is part of the operation, not a presentation choice, which is why
   * it lives here rather than in a caller: `/briefs`, `GET /api/artifacts/brief`
   * and `c4s list-briefs` (which pages `--limit`/`--offset` over whatever it is
   * handed) must see one order. The comparator is a pairwise total order that
   * reads nothing but the two rows, so the `implemented` filter only removes
   * rows and never reorders the rest — which is why the filter may (and does)
   * run first, before a filtered-out row pays for its version lookup, content
   * hash and thread count.
   *
   * A file whose `origin` is malformed (no `to`, no `spec`, wrong types) is left
   * out of the list with a warning; a file without `origin` is a brief from a
   * conversation and is listed.
   */
  listBriefs(opts: BriefListOpts = {}): BriefListItem[] {
    const records = this.deps.frontmatterIndexer.findByFrontmatterType('brief', { rootId: this.rootId });
    const out: BriefListItem[] = [];
    for (const rec of records) {
      const fm = rec.frontmatter as BriefFrontmatter;
      const origin = readBriefOrigin(fm);
      if (origin.kind === 'malformed') {
        console.warn(`[briefs] malformed brief frontmatter in '${rec.path}': ${origin.reason} — left out of the list`);
        continue;
      }
      const implemented = fm.implemented === true;
      if (opts.implemented !== undefined && opts.implemented !== implemented) continue;
      const lastVersion = this.deps.pageVersions.getLatestForPath(rec.path, undefined, this.rootId);
      out.push({
        path: rec.path,
        title: typeof fm.title === 'string' ? (fm.title as string) : null,
        origin: origin.kind === 'origin' ? origin.origin : null,
        implemented,
        // An unquoted YAML timestamp parses to a Date; `String(date)` would give
        // "Thu Oct 01 …", which the order's comparison reads as text.
        generatedAt: generatedAtIso(fm.generated_at),
        lastModifiedAt: lastVersion?.createdAt ?? null,
        threadCount: opts.includeThreadInfo ? this.deps.chatService.threadCountForBrief(rec.path) : 0,
        frontmatter: fm,
        hash: lastVersion ? hashContent(lastVersion.data.content) : '',
      });
    }
    return out.sort(compareBriefsByGeneratedAt);
  }

  // ─── Mutations ──────────────────────────────────────────────────────────

  /**
   * 0.1.69: file-only brief creation (writes file + file_version + index, NO
   * thread). Callers pair this with {@link createThreadForBrief}. `content`
   * carries a ready-made body; else a generated stub.
   *
   * 2.1.121 (M21 `evyvs198`, `n0xasyus`) — the origin is optional and
   * descriptive. With `origin` the brief comes from a window of RELEASED
   * releases of an attached specification: `toReleaseName` is required,
   * `fromReleaseName` is a release or `null` (from the beginning), and the file
   * is `{from|initial}-to-{to}[-{roots}][-{suffix}].md`. Without it the brief
   * comes from a conversation and is `brief-{date}[-{suffix}].md`. There is no
   * window open to the current state any more, and no omitted end resolves to
   * "the latest release".
   *
   * Here the SHAPE of `origin` is checked; its validation against the attached
   * specification is `deps.originValidator`, run before the file is allocated.
   */
  async createBrief(
    opts: BriefCreateOpts,
  ): Promise<{
    briefPath: string;
    hash: string;
    origin: BriefOrigin | null;
  }> {
    const origin = opts.origin === undefined || opts.origin === null ? null : normalizeCreateOrigin(opts.origin);
    // 0.2.94: a supplied body that is blank is a caller bug, not "no body" —
    // the two are told apart by presence, so an empty string cannot silently
    // fall back to the stub. Raised HERE, before `allocatePath` and before any
    // write, so a failed call leaves no half-artifact behind on disk.
    if (opts.content !== undefined && opts.content.trim() === '') {
      throw new DomainError(
        'VALIDATION',
        'content must be non-empty when provided (omit it entirely for a heading-only brief)',
      );
    }
    if (origin !== null && origin.from !== null && origin.from === origin.to) {
      throw new DomainError('BRIEF_SAME_RELEASE', 'origin.fromReleaseName must differ from origin.toReleaseName');
    }
    if (origin !== null && this.deps.originValidator) await this.deps.originValidator(origin);

    const generatedAt = new Date().toISOString();
    const briefPath = await this.allocatePath(origin, generatedAt, opts.suffix);
    // Key order follows the contract (`brief-frontmatter-contract`); `origin` is
    // omitted entirely for a brief from a conversation, and `origin.roots` for
    // the whole specification (mode a).
    const frontmatter: BriefFrontmatter = {
      type: 'brief',
      ...(origin !== null ? { origin } : {}),
      generated_at: generatedAt,
      implemented: false,
    };
    const body =
      opts.content ??
      (origin === null
        ? `# Brief\n`
        : origin.from === null
          ? `# Initial brief: ${origin.to}\n`
          : `# Brief: ${origin.from} → ${origin.to}\n`);
    // `{ content: body }`, never the bare string: handed a string, gray-matter
    // PARSES it as a file first, so a body that opens with `---` — a horizontal
    // rule, or an agent that wrote its own frontmatter — is swallowed into the
    // frontmatter block (its characters arriving as numeric keys) and the brief
    // is written empty, or the YAML throws and the route answers 500. The object
    // form treats the body as opaque text, which is what "verbatim" means here.
    const fullContent = matter.stringify(
      { content: body } as unknown as string,
      frontmatter as Record<string, unknown>,
    );
    // 0.2.94: over the bytes actually handed to `writeBytes` — the same input
    // `getBrief` hashes when it reads them back, so a caller that has just
    // written a brief can arm its first `update_brief` with this value instead
    // of re-reading the file it just created.
    const hash = hashContent(fullContent);

    await this.writeBytes(briefPath, fullContent);
    await this.deps.pageVersions.recordVersion(
      briefPath,
      'create',
      opts.changedBy ?? 'user',
      undefined,
      this.deps.briefsSerializer,
      this.rootId,
    );
    // Re-sync indexer immediately (faster than waiting for watcher debounce —
    // the new brief should appear in `/briefs` list right after POST returns).
    await this.deps.frontmatterIndexer.indexPage(this.rootId, briefPath);

    return { briefPath, hash, origin };
  }


  /**
   * The bytes of one brief, through the shared primitive when this mount has one.
   *
   * `raw` because a brief's content is already a serialized markdown file, not a
   * frontmatter/body pair — re-splitting and re-stringifying it would normalise
   * bytes the caller's `expectedHash` was computed over.
   *
   * The suppress token is issued before the write and handed back if the write
   * throws (the primitive does that), so a failed write cannot leave a live token
   * to swallow the next genuine edit. Once the bytes ARE on disk the echo really
   * is ours, and a later throw from `recordVersion`/`indexPage` must leave the
   * suppression standing.
   */
  private async writeBytes(relPath: string, content: string): Promise<void> {
    const records = this.deps.briefsRecords;
    if (records) {
      await records.write(relPath, { raw: content }, { actor: 'user', chain: false });
      return;
    }
    const abs = this.absPath(relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    this.deps.briefsWatcher.suppress(relPath);
    try {
      await fs.writeFile(abs, content, 'utf-8');
    } catch (err) {
      this.deps.briefsWatcher.unsuppress?.(relPath);
      throw err;
    }
  }

  /** 0.2.86 — `list_brief_versions`: the shared file_version log, newest first. */
  listVersions(briefPath: string) {
    return this.deps.pageVersions.listVersions(briefPath, this.rootId);
  }

  /** 0.2.86 — `get_brief_version`: one snapshot with content, or null. */
  getVersion(briefPath: string, version: number) {
    return this.deps.pageVersions.getVersion(briefPath, version, this.rootId);
  }

  /**
   * 2.1.13 — `list_brief_versions` addressed by `path`, the one function behind
   * every rendering (MCP brief-tools, REST `GET /api/artifacts/brief/<path>/versions`).
   * An unknown path is `BRIEF_NOT_FOUND` with the real paths — never an empty
   * list, which would send a caller with a near-miss filename looking through a
   * history that does not exist. Newest first, as `file_version` answers; the
   * MCP rendering reverses it to the oldest-first axis.
   */
  async listVersionsAddressed(briefPath: string) {
    await this.assertBriefExists(briefPath);
    return this.listVersions(briefPath);
  }

  /**
   * 2.1.13 — `get_brief_version` addressed by `(path, version)`.
   *
   * ASSUMPTION:dev-0003 — the row declares only `BRIEF_NOT_FOUND`, while the
   * `brief-tools-get-brief-version` entity says a version off the history is "a
   * validation error with the range of available versions". That refusal is
   * `INVALID_ARGUMENT` stating `1..N` — the shared artifact-family taxonomy (M36:
   * an out-of-range window is `INVALID_ARGUMENT` with the size), the same choice
   * the plan rows made (dev-0002). It replaces the undeclared `VERSION_NOT_FOUND`.
   */
  async getVersionAddressed(briefPath: string, version: number) {
    await this.assertBriefExists(briefPath);
    // Newest first: the head of the list is the last version on the axis.
    const total = this.listVersions(briefPath)[0]?.version ?? 0;
    const detail = Number.isInteger(version) && version >= 1 ? this.getVersion(briefPath, version) : null;
    if (!detail) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `version ${String(version)} is not in the history of brief '${briefPath}'`,
        total > 0
          ? `available versions: 1..${total} — list them with list_brief_versions`
          : 'this brief has no recorded versions yet',
      );
    }
    return detail;
  }

  updateContent(opts: BriefUpdateContentOpts): Promise<{ newHash: string }> {
    return this.locks.run(opts.path, () => this.updateContentLocked(opts));
  }

  private async updateContentLocked(opts: BriefUpdateContentOpts): Promise<{ newHash: string }> {
    // `full`: the conflict payload hands the client the other writer's bytes to
    // diff against, so a window here would be a window in the dialog.
    const current = await this.getBrief(opts.path, { full: true });
    if (typeof opts.expectedHash !== 'string' || opts.expectedHash === '') {
      throw new DomainError('VALIDATION', 'expectedHash is required for brief content updates');
    }
    if (opts.expectedHash !== current.hash) {
      throw new ConflictError('BRIEF_CONFLICT', 'brief changed since last read', current.hash, current.content);
    }
    // Validate immutable frontmatter has not been altered in incoming content.
    const incoming = matter(opts.content);
    const incomingFm = (incoming.data ?? {}) as BriefFrontmatter;
    const violated: string[] = BRIEF_IMMUTABLE_FRONTMATTER_KEYS.filter(
      (k) => JSON.stringify(incomingFm[k]) !== JSON.stringify(current.frontmatter[k]),
    );
    // `implemented` is mutable for users (REST PATCH /frontmatter) but not for
    // agents — it is a fact about the implementation in a target repo, not part
    // of the brief narrative the agent author edits.
    if (
      opts.changedBy === 'agent' &&
      JSON.stringify(incomingFm.implemented) !== JSON.stringify(current.frontmatter.implemented)
    ) {
      violated.push('implemented');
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
      opts.changedBy,
      undefined,
      this.deps.briefsSerializer,
      this.rootId,
      opts.changeSummary,
    );
    await this.deps.frontmatterIndexer.indexPage(this.rootId, opts.path);
    // The indexer only broadcasts `briefs:changed` when *frontmatter* changes; a
    // body-only edit (the common agent case) emits nothing, and the fs watch event
    // is suppressed above. Broadcast explicitly so open BriefEditors refresh.
    // `agent` writes are external from the editor's POV (reload/conflict-dialog);
    // a `user` write is this editor's own save (silent reconcile) — mirrors Pages.
    this.deps.ws.broadcast({
      kind: 'briefs:changed',
      path: opts.path,
      origin: opts.changedBy === 'agent' ? 'external' : 'server',
    });
    return { newHash: hashContent(opts.content) };
  }

  updateFrontmatter(opts: BriefUpdateFrontmatterOpts): Promise<Brief> {
    // Same queue as `updateContent`: both rewrite the whole file from a read.
    return this.locks.run(opts.path, () => this.updateFrontmatterLocked(opts));
  }

  private async updateFrontmatterLocked(opts: BriefUpdateFrontmatterOpts): Promise<Brief> {
    // `full` — the writer's read (see `getBrief`): the file is re-stringified out
    // of `current.body`, so a body cut to the response budget would DELETE the
    // tail of a long brief on `mark_brief_implemented`.
    const current = await this.getBrief(opts.path, { full: true });
    const next: BriefFrontmatter = { ...current.frontmatter };
    const summaries: string[] = [];
    if (opts.patch.implemented !== undefined && opts.patch.implemented !== current.frontmatter.implemented) {
      next.implemented = opts.patch.implemented;
      summaries.push(`set implemented=${opts.patch.implemented}`);
    }
    /*
     * 2.1.13 — `mark_brief_implemented` is idempotent by its row: a repeat at the
     * value the file already holds is a no-op — no write, no `file_version` row,
     * no event. It used to re-stringify the file and record an empty version.
     */
    if (summaries.length === 0) return this.getBrief(opts.path, { full: true });
    /*
     * 2.1.102 (M36 `k2c1ehy4`) — only the bytes of the frontmatter block are
     * replaced; the body (final newline, CRLF, BOM) is the file's as read. The
     * version write below compares on the content axis of `briefs` (M36
     * `w0gma02l`), so flipping `implemented` adds no row and returns the last.
     */
    const newContent = spliceFrontmatter(current.content, next as Record<string, unknown>);
    await this.writeBytes(opts.path, newContent);
    await this.deps.pageVersions.recordVersion(
      opts.path,
      'update',
      opts.changedBy,
      undefined,
      this.deps.briefsSerializer,
      this.rootId,
      summaries.length > 0 ? summaries.join('; ') : null,
    );
    await this.deps.frontmatterIndexer.indexPage(this.rootId, opts.path);
    return this.getBrief(opts.path, { full: true });
  }

  /**
   * 2.1.151 (M21 `m21srvct`, `01ytpznn`, `47opytlw`) — the founding variant of a
   * brief write in a conversation: the first `update_brief` in a `codebase_chat`
   * thread with no brief. `createBrief` WITHOUT `origin`, whose body is a heading
   * from `title` plus the write's content, then `brief_path` of the CURRENT thread
   * is set — no new thread is created.
   *
   * Every refusal falls before the file is written, so a refused call leaves
   * neither a file nor a pin: a blank `title` is `MISSING_TITLE`, blank content
   * `VALIDATION`, a thread that is not a `codebase_chat` thread without a brief
   * `VALIDATION`.
   */
  async attachNewBrief(opts: {
    threadId: string;
    title: string | undefined;
    action: 'replace' | 'append' | 'insert_after_section';
    content: string;
    anchor?: string;
    heading?: string;
  }): Promise<{ briefPath: string; hash: string; warning?: string }> {
    const title = typeof opts.title === 'string' ? opts.title.trim() : '';
    if (title === '') {
      throw new DomainError(
        'MISSING_TITLE',
        'this thread has no brief yet: the first update_brief founds one and requires `title`',
        'pass `title` (the heading of the brief) together with `action` + `content`',
      );
    }
    if (opts.content.trim() === '') {
      throw new DomainError('VALIDATION', 'content must be non-empty when founding a brief');
    }
    if (!this.deps.chatService.canAttachBrief(opts.threadId)) {
      throw new DomainError(
        'VALIDATION',
        `thread '${opts.threadId}' is not a codebase_chat thread without a brief — nothing to found`,
      );
    }
    const headed = `# ${title.replace(/\s+/g, ' ')}\n`;
    const composed =
      opts.action === 'insert_after_section'
        ? composeBriefBody(headed, opts.action, opts.content, opts.anchor, opts.heading)
        : { body: appendAtEnd(headed, opts.content) };
    const created = await this.createBrief({ content: composed.body, changedBy: 'agent' });
    // ACCEPTED RACE WINDOW (drift patch "attachNewBrief: race window between
    // canAttachBrief and attachBriefToThread"): `canAttachBrief` above is read
    // before the write, so every ordinary refusal leaves neither a file nor a pin.
    // Only if the thread gains a brief or is deleted BETWEEN that read and the
    // conditional UPDATE below does `attachBriefToThread` throw VALIDATION after
    // the file and its `create` version exist. The brief service has no deletion
    // path (no brief delete, no version removal) to roll that back with, so the
    // orphan brief is left in place — it is listed by `list_briefs` and can be
    // opened from the window like any brief without a thread.
    this.deps.chatService.attachBriefToThread(opts.threadId, created.briefPath);
    return {
      briefPath: created.briefPath,
      hash: created.hash,
      ...(composed.warning !== undefined ? { warning: composed.warning } : {}),
    };
  }

  /**
   * 2.1.151 (M21 `m21srvct`, `47opytlw`) — the initial thread of the window and
   * command route: a top-level `codebase_chat` thread with `brief_path` set.
   */
  createThreadForBrief(opts: BriefThreadForBriefOpts): { threadId: string } {
    const thread = this.deps.chatService.createThread(opts.name ?? `Brief edit: ${opts.path}`, {
      contextType: 'codebase_chat',
      briefPath: opts.path,
    });
    return { threadId: thread.id };
  }

  // ─── Internals ──────────────────────────────────────────────────────────

  private absPath(relPath: string): string {
    return path.join(this.deps.briefsPages.root, relPath);
  }

  /**
   * 2.1.121 (M21 `n0xasyus`) — the base name is `core/briefs/file-name.ts`'s;
   * a collision that is left gets the next number `-{n}`.
   */
  private async allocatePath(origin: BriefOrigin | null, generatedAt: string, suffix?: string): Promise<string> {
    const base = briefFileBase(origin, generatedAt, suffix);
    let candidate = `${base}.md`;
    let n = 2;
    while (await this.deps.briefsPages.exists(candidate)) {
      candidate = `${base}-${n}.md`;
      n++;
      if (n > 1000) throw new DomainError('VALIDATION', 'brief filename collision overflow');
    }
    return candidate;
  }
}

export class ConflictError extends Error {
  readonly code: string;
  readonly currentHash: string;
  readonly currentContent?: string;
  constructor(code: string, message: string, currentHash: string, currentContent?: string) {
    super(message);
    this.name = 'ConflictError';
    this.code = code;
    this.currentHash = currentHash;
    this.currentContent = currentContent;
  }
}

/**
 * 2.1.121 — the SHAPE of a create request's `origin`, turned into the
 * frontmatter's `{ spec, from, to, roots? }`. `toReleaseName` is required: no
 * end of the window names the current state of the specification. `roots: []`
 * means the whole specification and is not written.
 */
function normalizeCreateOrigin(input: BriefCreateOrigin): BriefOrigin {
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new DomainError('VALIDATION', 'origin must be an object { specProjectId, fromReleaseName, toReleaseName, roots? }');
  }
  const spec = typeof input.specProjectId === 'string' ? input.specProjectId.trim() : '';
  if (spec.length === 0) {
    throw new DomainError('VALIDATION', 'origin.specProjectId is required — the id of a declared specification project');
  }
  const to = typeof input.toReleaseName === 'string' ? input.toReleaseName.trim() : '';
  if (to.length === 0) {
    throw new DomainError(
      'VALIDATION',
      'origin.toReleaseName is required — a released release; the current state of a specification is not a window end',
    );
  }
  let from: string | null;
  if (input.fromReleaseName === null || input.fromReleaseName === undefined) {
    from = null;
  } else if (typeof input.fromReleaseName === 'string' && input.fromReleaseName.trim().length > 0) {
    from = input.fromReleaseName.trim();
  } else {
    throw new DomainError(
      'VALIDATION',
      'origin.fromReleaseName must be a released release name, or null for the beginning of the specification',
    );
  }
  if (input.roots !== undefined && (!Array.isArray(input.roots) || input.roots.some((r) => typeof r !== 'string'))) {
    throw new DomainError('VALIDATION', 'origin.roots must be an array of page root ids');
  }
  const roots = input.roots && input.roots.length > 0 ? [...input.roots] : undefined;
  return { spec, from, to, ...(roots ? { roots } : {}) };
}

/**
 * M21 (2.0.0) — compose a brief body for `update_brief`'s action shape. Lives in
 * the SERVICE so every channel gets the same targeting.
 *
 * `insert_after_section` resolves its target with the shared section parser
 * (M06) run over the brief's CURRENT body — never a scan of its own:
 *  - `anchor` matches an anchor paired with a heading. A brief has one only
 *    where its author left it: the system injects none. An orphan anchor is not
 *    an address.
 *  - `heading` matches heading text. A heading inside a code block (an
 *    excluded range) is never a target.
 *  - No target (including a `heading` that matches only a line in code) is not a
 *    refusal: the fragment is appended at the END and the answer carries a
 *    `warning`. Until 2.0.0 that miss was completely silent.
 *  - Several headings match: the fragment lands after the FIRST in document
 *    order, and the answer carries an ambiguity `warning`.
 * The fragment goes after the target's whole subtree.
 */
export function composeBriefBody(
  prior: string,
  action: 'replace' | 'append' | 'insert_after_section',
  fragment: string,
  anchor?: string,
  heading?: string,
): { body: string; warning?: string } {
  switch (action) {
    case 'replace':
      return { body: fragment };
    case 'append':
      return { body: appendAtEnd(prior, fragment) };
    case 'insert_after_section':
      if (!anchor && !heading) {
        throw new DomainError('MISSING_TARGET', 'insert_after_section requires anchor or heading');
      }
      return insertAfterSection(prior, fragment, anchor, heading);
  }
}

function appendAtEnd(prior: string, fragment: string): string {
  if (prior.trim().length === 0) return fragment;
  return prior.endsWith('\n') ? `${prior}\n${fragment}` : `${prior}\n\n${fragment}`;
}

function insertAfterSection(
  prior: string,
  fragment: string,
  anchor?: string,
  heading?: string,
): { body: string; warning?: string } {
  const sections = parseSections(prior, { frontmatter: false }).sections;
  const wanted = heading?.trim();
  const matches = anchor
    ? sections.filter((s) => s.anchor === anchor)
    : sections.filter((s) => s.heading === wanted);
  const target = matches[0];
  if (!target) {
    const what = anchor ? `anchor '${anchor}'` : `heading '${wanted}'`;
    return {
      body: appendAtEnd(prior, fragment),
      warning: `insert_after_section: ${what} matches no section of this brief — the fragment was appended at the END of the brief`,
    };
  }
  const lines = prior.split('\n');
  // Blank lines are normalized at the two seams only — never across the whole
  // body, where a run of blank lines can be content (inside a code block).
  const before = lines.slice(0, target.subtreeEndLine).join('\n').replace(/\n+$/, '');
  const after = lines.slice(target.subtreeEndLine).join('\n').replace(/^\n+/, '');
  const frag = fragment.replace(/^\n+/, '');
  const body = after.length > 0 ? `${before}\n\n${frag.replace(/\n+$/, '')}\n\n${after}` : `${before}\n\n${frag}`;
  if (matches.length > 1) {
    const what = anchor ? `anchor '${anchor}'` : `heading '${wanted}'`;
    return {
      body,
      warning: `insert_after_section: ${what} matches ${matches.length} sections — the fragment landed after the FIRST of them (line ${target.headingLine}); address it by anchor to be exact`,
    };
  }
  return { body };
}
