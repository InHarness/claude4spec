/**
 * M21 BriefService — thin wrapper over the `MarkdownFileStore` primitive
 * of the system root `briefs` (no `PagesService` facade). Briefs are markdown files with mandatory YAML
 * frontmatter (`type: brief`, `from_release`, `to_release`, ...). The file
 * itself is the source of truth (consumed both by humans in UI and by coding
 * agents in terminal). DB participation is limited to:
 *   - `chat_thread.brief_path` (M05) for editorial threads
 *   - `file_version` (M17 Phase 4) — automatic via shared FileVersionService
 *
 * Design notes:
 *   - **Zero new tables**. Listing comes from PagesFrontmatterIndexer.
 *   - **Optimistic concurrency** by sha256 hash of full content (frontmatter+body).
 *   - **Immutable frontmatter** keys protected: type/from_release/to_release/
 *     roots/generated_at. Mutation attempt → DomainError.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { parseSections } from '../../shared/section-parser.js';
import matter from 'gray-matter';
import type { Brief, BriefChangedBy, BriefFrontmatter } from '../../shared/entities.js';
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
import { readArtifactWindow, windowBody, type ArtifactRange, type ArtifactReadChannel } from './artifact-read.js';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
import { compareBriefsByReleaseAxis } from '../../core/briefs/release-axis.js';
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
  releaseService: ReleaseService;
  frontmatterIndexer: PagesFrontmatterIndexer;
  ws: WsEmitter;
}

export interface BriefCreateOpts {
  /**
   * Start of the window. `null` = window open at the start (frontmatter keeps
   * `from_release: null`, no `fromRelease` validation). Omitted = latest release.
   */
  fromReleaseName?: string | null;
  /** End of the window. `null` / omitted = window open to the current state. */
  toReleaseName?: string | null;
  /**
   * The brief's full body, written VERBATIM under the generated frontmatter.
   *
   * 0.1.69 introduced it for one in-process caller (a brief against the current
   * state, synthesized from the parent thread's `message`). 0.2.94 makes it part
   * of the public create contract: a caller who has already read the code and
   * the specification writes the brief itself and no agent turn is run at all.
   *
   * It is ORTHOGONAL to the window — either end may still be open. Absent ⇒ the
   * generated stub body, whose text a `context_type='brief'` turn fills in
   * later. Empty after trim ⇒ `VALIDATION`, raised before the file is allocated.
   */
  content?: string;
  suffix?: string;
  /**
   * 0.1.96: brief scope — `pages` root ids this brief covers. Written verbatim
   * to immutable `roots` frontmatter and added as a slug segment. Omitted or empty
   * ⇒ whole-release scope (all `pages` roots) — no `roots` frontmatter key and
   * no slug segment.
   */
  roots?: string[];
}

/** 0.1.69: extended createThreadForBrief signature — supports child banki. */
export interface BriefThreadForBriefOpts {
  path: string;
  name?: string | null;
  /** 0.1.69 Transagents: mark the created thread as a hidden child banka. */
  parentThreadId?: string | null;
  spawnedByToolUseId?: string | null;
  /** 0.2.30: generic thread posture, forwarded verbatim to `createThread`. */
  planMode?: boolean;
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
  /** `null` = window open at the start. */
  fromRelease: string | null;
  /** `null` = window open to the current state (no target release). */
  toRelease: string | null;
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
   * 0.2.40 — `range` is a line window onto the brief's raw content, and the
   * response budget applies on top of it.
   *
   * There is NO `sectionIndexed` gate, unlike `get_page`: a brief never enters
   * `section_index`, so the second way of resuming a large read
   * (`get_page_outline` + `get_sections`) does not exist for it and `range` is the
   * only one. That is also why the hint is unconditional — there is no other
   * call it could propose.
   *
   * `hash` stays the digest of the WHOLE file, exactly as `get_page` hashes
   * before narrowing: it is what `update_brief` compares `expectedHash`
   * against, so a hash of a window would fail every write that used it, and the
   * caller could not tell from the value which of the two it holds.
   *
   * The content budget is HALF the response budget because the payload carries
   * the text twice — `content` is the file, `body` is the same text with the
   * frontmatter removed. That duplication predates this window; halving the
   * budget is what keeps the envelope inside it anyway.
   */
  async getBrief(
    path: string,
    opts?: { range?: ArtifactRange; full?: boolean; channel?: ArtifactReadChannel },
  ): Promise<Brief> {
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
    const windowed = readArtifactWindow(
      content,
      opts?.range,
      { kind: 'brief', path, channel: opts?.channel },
      Math.floor(DEFAULT_BUDGET_CHARS / 2),
    );
    if (windowed.content === content) {
      return { path, frontmatter, body: parsed.content, content, hash };
    }
    /*
     * The window is NOT re-parsed — see `windowBody`. `frontmatter` above stays
     * parsed from the whole file: it is small, always useful, and a caller
     * reading the tail of a brief should not lose the answer to "which brief is
     * this".
     */
    return {
      path,
      frontmatter,
      body: windowBody(content, windowed.content, opts?.range?.start ?? 1),
      content: windowed.content,
      hash,
      ...(windowed.truncated
        ? { truncated: windowed.truncated, truncationHint: windowed.truncationHint }
        : {}),
    };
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
   * The list comes back on the RELEASE AXIS (`core/briefs/release-axis.ts`):
   * newest cycle on top, a brief open to the current state directly above the
   * briefs of the release it starts from, unknown releases in the tail.
   *
   * The order is part of the operation, not a presentation choice, which is why
   * it lives here rather than in a caller: `/briefs`, `GET /api/artifacts/brief`
   * and `c4s list-briefs` (which pages `--limit`/`--offset` over whatever it is
   * handed) must see one order. The comparator is a pairwise total order that
   * reads nothing but the two rows and the release ranks, so the `implemented`
   * filter only removes rows and never reorders the rest — which is why the
   * filter may (and does) run first, before a filtered-out row pays for its
   * version lookup, content hash and thread count.
   */
  listBriefs(opts: BriefListOpts = {}): BriefListItem[] {
    const records = this.deps.frontmatterIndexer.findByFrontmatterType('brief', { rootId: this.rootId });
    const out: BriefListItem[] = [];
    for (const rec of records) {
      const fm = rec.frontmatter as BriefFrontmatter;
      const implemented = fm.implemented === true;
      if (opts.implemented !== undefined && opts.implemented !== implemented) continue;
      const lastVersion = this.deps.pageVersions.getLatestForPath(rec.path, undefined, this.rootId);
      out.push({
        path: rec.path,
        title: typeof fm.title === 'string' ? (fm.title as string) : null,
        fromRelease: typeof fm.from_release === 'string' ? fm.from_release : null,
        // A window open to the current state carries `to_release: null` → toRelease stays null.
        toRelease: typeof fm.to_release === 'string' ? fm.to_release : null,
        implemented,
        // An unquoted YAML timestamp parses to a Date; `String(date)` would give
        // "Thu Oct 01 …", which the release axis's tie-break compares as text.
        generatedAt: generatedAtIso(fm.generated_at),
        lastModifiedAt: lastVersion?.createdAt ?? null,
        threadCount: opts.includeThreadInfo ? this.deps.chatService.threadCountForBrief(rec.path) : 0,
        frontmatter: fm,
        hash: lastVersion ? hashContent(lastVersion.data.content) : '',
      });
    }
    const rankByName = this.deps.releaseService.releaseRankByName();
    return out.sort((a, b) => compareBriefsByReleaseAxis(a, b, rankByName));
  }

  // ─── Mutations ──────────────────────────────────────────────────────────

  /**
   * 0.1.69: file-only brief creation (writes file + file_version + index, NO
   * thread). Callers pair this with {@link createThreadForBrief}. `content`
   * carries a pre-synthesized body for a brief written against the current
   * state; else a generated stub.
   *
   * 0.2.64 — provenance is the SHAPE OF THE WINDOW, so this method takes no
   * provenance selector and the matrix has one axis fewer. Exactly three
   * windows exist, and the nullability of the two ends is what names them:
   *   - (null, set) → open at the start (the project's first brief)
   *   - (set,  set) → closed window (a release diff)
   *   - (set,  null) → open to the current state
   *   - (null, null) → 400 VALIDATION — a window with neither end is nothing.
   * An omitted `fromReleaseName` resolves to the latest release; an omitted
   * `toReleaseName` stays `null`, so `createBrief({})` is the common case: a
   * brief against the current state. With `to === null` the BRIEF_SAME_RELEASE
   * guard and the `getRelease(toName)` existence check have nothing to check
   * and are skipped.
   */
  async createBrief(
    opts: BriefCreateOpts,
  ): Promise<{
    briefPath: string;
    hash: string;
    fromReleaseName: string | null;
    toReleaseName: string | null;
  }> {
    // An OMITTED `from` means "the latest release"; an explicit `null` means
    // "open at the start". The two are different windows, so `undefined` and
    // `null` must stay distinguishable all the way from the wire to here.
    const fromName =
      opts.fromReleaseName === undefined
        ? this.deps.releaseService.getLatestReleaseName()
        : opts.fromReleaseName === null
          ? null
          : opts.fromReleaseName.trim();
    // An omitted `to` is the same as an explicit `null`: open to the current state.
    const toName =
      opts.toReleaseName === undefined || opts.toReleaseName === null ? null : opts.toReleaseName.trim();
    if (fromName === null && toName === null) {
      // Both ends open is not a window at all. Reached either by asking for it
      // explicitly, or by omitting both in a project that has no releases yet —
      // hence the second half of the message.
      throw new DomainError(
        'VALIDATION',
        'at least one of fromReleaseName / toReleaseName is required (a window needs an end; a project with no releases has to name toReleaseName)',
      );
    }
    if (fromName !== null && fromName.length === 0) {
      throw new DomainError(
        'VALIDATION',
        'fromReleaseName must be non-empty (or null for a window open at the start)',
      );
    }
    if (toName !== null && toName.length === 0) {
      throw new DomainError(
        'VALIDATION',
        'toReleaseName must be non-empty (or null for a window open to the current state)',
      );
    }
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
    // 0.1.104 D4, generalised in 0.2.64: `roots` is a dead field whenever the
    // window's `to` end is open — narrowing the page space makes no sense with
    // no second release to diff against. Enforced here (not just the HTTP
    // route) so in-process callers like `TransagentDispatcher` can't bypass it.
    if (toName === null && opts.roots && opts.roots.length > 0) {
      throw new DomainError(
        'VALIDATION',
        'roots is not allowed when the window is open to the current state (toReleaseName = null)',
      );
    }
    /**
     * 0.2.64: no posture guard here. A brief with an open `to` does NOT read
     * anybody's repository — the analysis reaches it through the parent's
     * `message`, so `agent.disableDirectFilesystemAccess` is not a condition of
     * its existence. (0.2.53 refused this window while that flag was on; the
     * refusal was aimed at a reader that never existed.)
     */
    // An open `to` compares against the current state — there is no target
    // release to check for existence, and no same-release collision to guard.
    if (toName !== null) {
      if (fromName !== null && fromName === toName) {
        throw new DomainError('BRIEF_SAME_RELEASE', 'from_release must differ from to_release');
      }
      this.requireWindowRelease(toName);
    }
    // Validate the start release exists (VALIDATION if missing — see
    // `requireWindowRelease`). `fromName === null` ⇒ window open at the start,
    // nothing to validate.
    if (fromName !== null) this.requireWindowRelease(fromName);

    // 0.1.96: normalize scope — empty array is whole-release (no `roots` key/segment).
    const scopeRoots = opts.roots && opts.roots.length > 0 ? opts.roots : undefined;
    const briefPath = await this.allocatePath(fromName, toName, opts.suffix, scopeRoots);
    const frontmatter: BriefFrontmatter = {
      type: 'brief',
      from_release: fromName,
      to_release: toName,
      generated_at: new Date().toISOString(),
      implemented: false,
      // 0.1.96: written verbatim; omitted entirely for whole-release scope.
      ...(scopeRoots ? { roots: scopeRoots } : {}),
    };
    const body =
      opts.content ??
      (toName === null
        ? `# Brief: ${fromName} → (unreleased)\n`
        : fromName === null
          ? `# Initial brief: ${toName}\n`
          : `# Brief: ${fromName} → ${toName}\n`);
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
      'user',
      undefined,
      this.deps.briefsSerializer,
      this.rootId,
    );
    // Re-sync indexer immediately (faster than waiting for watcher debounce —
    // the new brief should appear in `/briefs` list right after POST returns).
    await this.deps.frontmatterIndexer.indexPage(this.rootId, briefPath);

    return { briefPath, hash, fromReleaseName: fromName, toReleaseName: toName };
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
    if (summaries.length === 0) return this.getBrief(opts.path);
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
    return this.getBrief(opts.path);
  }

  /**
   * 2.1.13 — an end of the window naming a release that does not exist.
   *
   * The `create_brief` row declares `BRIEF_SAME_RELEASE` and `VALIDATION`, and
   * nothing else: the window is an INPUT of the operation, so a release name
   * that resolves to nothing is an invalid input, not a missing resource the
   * operation was asked to read. The release store's own `RELEASE_NOT_FOUND`
   * (a stubbed store's `NOT_FOUND` alike) is re-framed here; any other failure
   * passes through.
   */
  private requireWindowRelease(name: string): void {
    try {
      this.deps.releaseService.getRelease(name);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code === 'RELEASE_NOT_FOUND' || code === 'NOT_FOUND') {
        throw new DomainError(
          'VALIDATION',
          `release '${name}' does not exist — the window must name existing releases`,
          err instanceof DomainError && err.hint ? err.hint : 'list the releases with `c4s release-list`',
        );
      }
      throw err;
    }
  }

  createThreadForBrief(opts: BriefThreadForBriefOpts): { threadId: string } {
    const thread = this.deps.chatService.createThread(opts.name ?? `Brief edit: ${opts.path}`, {
      contextType: 'brief',
      briefPath: opts.path,
      parentThreadId: opts.parentThreadId ?? null,
      spawnedByToolUseId: opts.spawnedByToolUseId ?? null,
      planMode: opts.planMode ?? false,
    });
    return { threadId: thread.id };
  }

  // ─── Internals ──────────────────────────────────────────────────────────

  private absPath(relPath: string): string {
    return path.join(this.deps.briefsPages.root, relPath);
  }

  private async allocatePath(
    fromName: string | null,
    toName: string | null,
    suffix?: string,
    roots?: string[],
  ): Promise<string> {
    const suf = suffix ? `-${slugify(suffix)}` : '';
    // 0.1.96: scoped brief gains a roots segment (`-{root-slug}[-{root-slug}]`);
    // omitted for whole-release scope (roots undefined/empty).
    const rootsSeg = roots && roots.length > 0 ? `-${roots.map(slugify).join('-')}` : '';
    // 0.1.69: window open to the current state (to=null) —
    // `{from-slug}-to-next[-{roots}][-{suffix}].md`. `fromName` cannot be null
    // here; a window with neither end is rejected in `createBrief`.
    const base = toName === null
      ? `${slugify(fromName as string)}-to-next${rootsSeg}${suf}`
      : fromName === null
        ? `initial-${slugify(toName)}${rootsSeg}${suf}`
        : `${slugify(fromName)}-to-${slugify(toName)}${rootsSeg}${suf}`;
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

function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'brief';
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
