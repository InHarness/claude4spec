/**
 * 0.1.127 M10 PlanService — filesystem-backed, mirrors BriefService/PatchService
 * (M36 consumer-slice pattern) instead of the pre-0.1.127 SQLite `plan`/
 * `plan_version` tables (see brief 0-1-126-to-0-1-127). A plan is a markdown
 * file in the `plans` system root (`.claude4spec/plans`) with mandatory frontmatter (`type: plan`, `title`,
 * `created_at`, `created_by`); identity is the file path (`slug =
 * slugify(title)`, immutable once created — a later title edit changes
 * frontmatter only, never the filename/route).
 *
 * DB participation is limited to:
 *   - `chat_thread.plan_path` (M05) — N:1 attach, optional, no FK
 *     (M36's one vanished-file rule, `m36bind01`: deleting or moving the file
 *     leaves attached threads pointing nowhere and the thread opens with the
 *     missing-artifact banner; nothing is re-created at the old path). Every
 *     row carrying `plan_path` declares OPTIONAL anchoring, so such a thread
 *     keeps turning without the plan.
 *   - `file_version` (M17) — automatic via the shared FileVersionService,
 *     keyed by `rootId` = the id of the `plans` root (`plans`). `currentVersion` is derived from
 *     this table (MAX(version) for the path), NOT a stored column — the old
 *     `plan.current_version` DB column no longer exists.
 *
 * Design notes (mirrors brief.ts):
 *   - **Zero new tables**. Listing comes from PagesFrontmatterIndexer.
 *   - **Optimistic concurrency** by sha256 hash of full content (frontmatter+body).
 *   - **Immutable frontmatter** keys protected: type/created_at/created_by.
 *     `title` and `applied` are mutable — the `plans` kind's header contract,
 *     `PLAN_HEADER` (root-kinds.ts).
 *   - Anchor injection (`<!-- anchor: xxxxxxxx -->` before headings) is M06's
 *     `m06-anchor-injection`, selected by the `plans` root kind (2.1.8): called
 *     here synchronously in the write path, and bound by the L13 implementor
 *     on the `plans` root's source for writes made outside this service.
 *
 * 2.1.110 (M10 `353mb55m`) — a plan is founded by one of three routes: the
 * first `update` in a chat thread (internal channel), `create` called from
 * outside (`create_plan`: cli/mcp/rest — founds a carrier thread with it), or
 * the acceptance of a Run's shadow, which brings the plan FILE onto master by an
 * ordinary merge. The third route goes through no method of this service and
 * leaves the plan WITHOUT a carrier thread — a valid state, since the thread
 * binding is optional (`attach`, M36 `m10art36`). Its anchors and version come
 * from the `plans` root's reaction chain (`m06-anchor-injection` write-back,
 * then `m17-capture`, `q1txzrf0`) of the project the plan lies in; its
 * provenance is the Run's commit and the Run's record, and the decision is the
 * person's acceptance of the shadow. Every read here takes such a plan as it is:
 * no thread count, `lastThreadId: null`, an anchor resolving to `threadId: null`.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import type { ChatContextType, Plan, PlanChangedBy, PlanFrontmatter, PlanListItem } from '../../shared/entities.js';
import { PLAN_IMMUTABLE_FRONTMATTER_KEYS } from '../../shared/entities.js';
import { slugify } from './slug.js';
import { injectAnchorsFor } from './anchor-injection.js';
import type { MarkdownFileStore } from './markdown-file-store.js';
import type { RecordStore } from '../fs/record-store.js';
import type { MarkdownRecord } from '../fs/record-adapters.js';
import type { SelfWriteMarker } from '../fs/sources.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import type { FileVersionService } from './file-version.js';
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
import { bindingAddress } from './chat-artifacts.js';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
import { ConflictError } from './brief.js';
import { hashContent, toIso } from './artifact-content.js';
import { toIsoMs } from '../serialization/system-fields.js';
import { anchorDelta, sectionDigests, sectionRanges } from './section-text.js';
import { attributeDropped, type BatchElementOutcome } from './section-batch.js';
import {
  applyPlanBatch,
  selectPlanVariant,
  type PlanEditPayload,
  type PlanEditResult,
  type PlanSectionEdit,
} from './plan-write.js';
import { applyTextEdits, type TextEdit } from './text-edits.js';
import { bodyPositionResolver } from './section-text.js';
import { KeyedQueue } from '../fs/keyed-queue.js';
import { planCarrierContextType } from './context-types/registry.js';
import { pinArtifactThread } from './artifact-pin.js';

/**
 * 2.2.10 (spec-operation `get-plan`, M36 `0htz88vj`) — the arguments of the
 * `get_plan` read: the artifact read contract (`range`, `stat`, `query` /
 * `regex`, `limit` / `offset`, `hash`) plus the channel whose spelling the
 * hints use. `budgetChars` lowers the response budget in a test.
 *
 * The WHOLE file (no window, no budget) is `{ full: true }` — the writer's
 * read and the editor's projection — and keeps the `Plan` shape.
 */
export interface PlanReadOpts extends ArtifactReadArgs {
  /** The rendering the `truncationHint` is written for. */
  channel?: ArtifactReadChannel;
  budgetChars?: number;
  full?: false;
}

/** The header fields of the `plan` kind (spec-operation `get-plan`, M10 `m10mcp00`). */
export interface PlanReadKindFields {
  title: string | null;
  applied: boolean;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * The `get_plan` payload: the contract's header (`path`, `hash` of the whole
 * file, `frontmatter`, `lines`, `chars`) with the plan's own header fields
 * (`title`, `applied`, `currentVersion`, `createdAt`, `updatedAt`) as the
 * first fields, then ONE view (`windows` | `outline` | `hits`) and
 * `truncated`, always present. No `content` and no `body` at the top level
 * (`echo-free`): the text is carried only by `windows[].content`.
 */
export type PlanReadPayload = ArtifactReadHeader & PlanReadKindFields & Omit<ArtifactReadResult, 'header'>;

export interface PlanServiceDeps {
  plansPages: MarkdownFileStore;
  plansWatcher: SelfWriteMarker;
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
  plansRecords?: RecordStore<MarkdownRecord> | null;
  plansSerializer: FileSerializer;
  pageVersions: FileVersionService;
  chatService: ChatService;
  frontmatterIndexer: PagesFrontmatterIndexer;
  ws: WsEmitter;
  /**
   * 2.1.176 (M10 `85oghrzh`) — the value of a plan's carrier thread in this
   * project: the row with `Wejście: domyślny` whose `Wątek` carries
   * `chat_thread.plan_path` (`planCarrierContextType(capabilities)`). Absent
   * (rigs) — the same rule over the whole registry.
   */
  carrierContextType?: ChatContextType | null;
  /**
   * 2.2.8 (M36 `m36bind01`) — the values of this project's context-type
   * registry (`contextTypesFor(capabilities)`): `attachThreadToPlan` pins with
   * the row these cells select, as `POST /api/artifacts/plan/<path>/threads`
   * does. Absent (rigs) = every row.
   */
  contextTypes?: readonly string[];
}

export interface PlanUpdateInput {
  /**
   * The thread whose plan this is — the `internal` channel's DEFAULT way to
   * address a plan, not part of the operation's contract (0.2.13 §7: "a plan is
   * addressed explicitly by `path`; the `chat_thread.plan_path` binding is a
   * default of the internal channel").
   *
   * A channel with no thread passes `planPath` instead. Passing a synthetic id
   * here does not work and must not be attempted: it resolves to no plan, so
   * every call takes the create branch, writes a file, and then throws
   * NOT_FOUND attaching it to a thread that does not exist — leaving an orphan
   * plan behind on each attempt.
   */
  threadId: string;
  /**
   * 0.2.13: address the plan directly, for a channel that has no thread. When
   * given, the thread binding is neither read nor written.
   */
  planPath?: string;
  /**
   * 0.2.43 — EXACTLY ONE of `content` / `textEdits` / `edits`, which is what
   * replaced the old top-level `action` dictionary.
   *
   * Optional in this TYPE because "exactly one of three" is not a shape a
   * TypeScript field can carry; the enforcement is {@link selectPlanVariant},
   * run before anything touches the plan file so a malformed call can neither
   * create a plan nor bump a version.
   */
  content?: string;
  /** Literal substitutions counted over the WHOLE plan. See {@link PlanUpdateInput.content}. */
  textEdits?: TextEdit[];
  /** A transactional section batch, one entry per section. See {@link PlanUpdateInput.content}. */
  edits?: PlanSectionEdit[];
  /** Required on the first call in a thread (creates the file) — MISSING_TITLE otherwise. */
  title?: string;
  /**
   * 0.2.15 — the optimistic-concurrency guard, REQUIRED by the operation on
   * every call except the first one in a thread (which creates the file and has
   * nothing to be stale against).
   *
   * Optional in this TYPE rather than required, because the create branch is the
   * documented exemption and a required field would have to be faked there. The
   * enforcement that matters — refusing a call that omits it against an existing
   * plan — lives in {@link PlanService.update}, so it applies to every channel
   * rather than to whichever one remembered to check.
   *
   * A plan has SEVERAL concurrent writers (an agent turn, a save from the plan
   * editor, an N:1 model attach), which is precisely why last-write-wins was
   * losing content quietly here and is tolerated for, say, a tag assignment.
   */
  expectedHash?: string;
  changeSummary?: string;
  changedBy: PlanChangedBy;
}

/**
 * 0.2.98 — `create_plan`: the plan born from OUTSIDE a conversation, together
 * with the thread that carries it. No `threadId` in: there is none yet.
 */
export interface PlanCreateInput {
  title: string;
  /** Full markdown of the first version. Optional in the TYPE; blank is refused. */
  content?: string;
  changedBy: PlanChangedBy;
}

export interface PlanCreateResult {
  planPath: string;
  /** sha256 of the file just written — arms `expectedHash` on the first edit. */
  hash: string;
  /**
   * Always exactly one on creation: the carrier thread. (A plan brought by a
   * Run's shadow acceptance has none — it is not created here; see the header.)
   */
  threads: string[];
}

export interface PlanUpdateResult {
  plan: Plan;
  version: number;
  /**
   * 0.2.43 — one row per edit for the `edits` variant, in the order the caller
   * GAVE them (not the bottom-up order they were applied in); a single row with
   * `anchor: null` for the two whole-plan variants.
   *
   * The plan's content is deliberately not among them: a write answers with the
   * address of its effect and the deltas the caller could not predict, never
   * with an echo of what it just sent.
   */
  results: PlanEditResult[];
  /**
   * 0.2.15 — sha256 of the content just written. The caller needs it to arm the
   * NEXT call's `expectedHash`; without it every write would have to be followed
   * by a read, and the window between the two is exactly the race the guard
   * exists to close.
   */
  hash: string;
}

/** What {@link composePlanBody} produces: the new body, plus what the response needs. */
interface ComposedPlanBody {
  body: string;
  /** `edits` variant: per element, in input order (empty for the whole-plan variants). */
  outcomes: BatchElementOutcome[];
  /** The top-level `textEdits` variant's total, which addresses no anchor. */
  replacements?: number;
}

/**
 * 2.1.57 (M10 `bctqi8sw`) — the editor's save carries NO `changeSummary`, by
 * design: only the agent channel (`update_plan`) owes a summary. A user version
 * is told apart from an agent one by its author on the `file_version` axis
 * (`user`), not by a description — its summary stays empty.
 */
export interface PlanUpdateContentOpts {
  path: string;
  content: string;
  expectedHash?: string;
  changedBy: PlanChangedBy;
}

export interface PlanUpdateFrontmatterOpts {
  path: string;
  patch: { title?: string; applied?: boolean };
  changedBy: PlanChangedBy;
  /**
   * 0.2.15 — the thread that CAUSED this write, or `null` when the caller has
   * none (the generic `PATCH …/frontmatter` route).
   *
   * Required rather than optional so every caller states it. It used to be
   * derived here, via `findLastThreadIdForPlan`, which meant a REST write with
   * no thread behind it was published as having been made by whichever thread
   * happened to attach last — a plausible-looking attribution that was simply
   * false, and indistinguishable from a true one downstream.
   */
  threadId: string | null;
}

/** Input of {@link PlanService.setAppliedByThread} — the `mark_plan_applied` operation. */
export interface PlanSetAppliedInput {
  /**
   * Plan path relative to the `plans` root — passed only by an EXTERNAL rendering
   * (2.1.13, M10 `m10mcp00`). The internal rendering has no `path` at all and
   * acts on the plan pinned to its thread; an unknown `path` is `PLAN_NOT_FOUND`.
   */
  path?: string;
  /** Required. Only `true` passes through the agent channel — see the method. */
  applied: boolean;
}

export class PlanService {
  constructor(private deps: PlanServiceDeps) {}

  /**
   * 2.1.8 — the id of the root this service works on: the `plans` root, taken
   * from the registry BY KIND (the store the L13 implementor built for it), never
   * a literal id. The `file_version` and frontmatter rows of a plan are keyed by it.
   */
  get rootId(): string {
    return this.deps.plansPages.rootId;
  }

  /**
   * 2.1.9 — the absolute directory of the `plans` root. Read only to turn a
   * plan path (relative to this root) into a path relative to the PROJECT, for
   * the `answer` of an `ask` turn (`ask-answer.ts`).
   */
  get rootDir(): string {
    return this.deps.plansPages.root;
  }

  /**
   * Per-key (plan path, or thread while the plan doesn't exist yet) write
   * queue: serializes read-modify-write cycles per key — the filesystem gives
   * no transaction to provide this, unlike the SQLite `BEGIN IMMEDIATE` the
   * pre-0.1.127 implementation relied on.
   */
  private readonly locks = new KeyedQueue();

  // ─── Reads ───────────────────────────────────────────────────────────────

  /**
   * 2.2.10 (spec-operation `get-plan`, M10 `m10mcp00`) — the `get_plan` read
   * under the artifact read contract of M36 (`0htz88vj`): the header, ONE view
   * (content windows, outline with `stat`, hits with `query` / `regex`) and
   * `truncated`, with a `truncationHint` whenever something was cut. The range,
   * the views, the budget with its degradation order and the refusals
   * `INVALID_ARGUMENT` / `CONTENT_CHANGED` are `readArtifact`'s, without a
   * variant of the kind; this kind declares only the address, its refusals and
   * its header fields (`title`, `applied`, `currentVersion`, `createdAt`,
   * `updatedAt`). A plan's headings carry anchors, so its outline names the
   * anchor of every section.
   *
   * The payload carries no `body` and no `content` next to the windows: the
   * text would come back twice (`echo-free`).
   *
   * `{ full: true }` — the whole file, no window, no budget: every write path
   * (see {@link readForWrite}) and the editor's default projection of the detail
   * route (2.1.48, M36 `r2nekhf5`). It keeps the `Plan` shape.
   */
  async getByPath(planPath: string, opts: { full: true }): Promise<Plan>;
  async getByPath(planPath: string, opts?: PlanReadOpts): Promise<PlanReadPayload>;
  async getByPath(planPath: string, opts?: PlanReadOpts | { full: true }): Promise<Plan | PlanReadPayload> {
    const { raw, parsed, frontmatter } = await this.loadFile(planPath);
    const meta = {
      currentVersion: this.currentVersionFor(planPath),
      createdAt: toIso(frontmatter.created_at),
      updatedAt:
        this.deps.pageVersions.getLatestForPath(planPath, undefined, this.rootId)?.createdAt ??
        toIso(frontmatter.created_at),
    };
    if (opts?.full === true) {
      return { path: planPath, frontmatter, body: parsed.content, content: raw, hash: hashContent(raw), ...meta };
    }
    const kindFields: PlanReadKindFields = {
      title: typeof frontmatter.title === 'string' ? frontmatter.title : null,
      applied: frontmatter.applied === true,
      ...meta,
    };
    const { channel, budgetChars, ...args } = (opts ?? {}) as PlanReadOpts;
    /*
     * The core's full response budget (M39 `b7dg3xq2`), less what the kind's
     * own header fields take: they ride in the header, which the contract
     * returns whole, so the response as a whole stays inside the budget.
     */
    const budget = (budgetChars ?? DEFAULT_BUDGET_CHARS) - JSON.stringify(kindFields).length;
    const { header, ...view } = readArtifact(raw, args, {
      kind: 'plan',
      path: planPath,
      ...(channel !== undefined ? { channel } : {}),
      budgetChars: budget,
    });
    // The header leads the payload, its fields first and whole; the view and
    // `truncated` follow (M36 `1qphdsdz`).
    return { ...header, ...kindFields, ...view };
  }

  /**
   * 2.1.13 (M10 `m10mcp00`) — the read of an EXTERNALLY addressed plan: the same
   * read as {@link getByPath}, but an empty `path` is `INVALID_ARGUMENT` naming
   * `list_plans`, and a `path` nothing resolves to is `PLAN_NOT_FOUND` carrying
   * this project's plans — the code M10 keeps for an unknown `path`, and only
   * for that. A thread with nothing pinned is not an unknown address (see
   * {@link getByThread}: `null`).
   */
  async getByAddress(planPath: string, opts: { full: true }): Promise<Plan>;
  async getByAddress(planPath: string, opts?: PlanReadOpts): Promise<PlanReadPayload>;
  async getByAddress(planPath: string, opts?: PlanReadOpts | { full: true }): Promise<Plan | PlanReadPayload> {
    if (typeof planPath !== 'string' || planPath === '') {
      throw new DomainError(
        'INVALID_ARGUMENT',
        'path is required — there is no thread to take the plan from',
        'list the plans with list_plans, then pass one of their paths',
      );
    }
    await this.assertAddressedPlan(planPath);
    return opts?.full === true ? this.getByPath(planPath, { full: true }) : this.getByPath(planPath, opts as PlanReadOpts | undefined);
  }

  /**
   * 0.2.43 — the same plan, WHOLE: the read every write path takes.
   *
   * {@link getByPath} answers a reader, so it passes the file through
   * `readArtifactWindow` and caps a large plan at the response budget. That is
   * right for an answer and destructive for a write. `hash` is the digest of the
   * whole file either way, so the `expectedHash` guard passes on a truncated
   * body; composing against it would then write the truncation back, and a plan
   * over the budget would silently lose its tail on its first edit — with a
   * `file_version` row asserting the edit was the change. Differential edits
   * make partial writes the normal path, so this is not a corner: every path
   * that composes new bytes from the old ones reads through here.
   */
  private readForWrite(planPath: string): Promise<Plan> {
    return this.getByPath(planPath, { full: true });
  }

  /**
   * "Is this path a real, well-formed plan?" — the check for a caller that binds
   * `plan_path` but has no use for the plan's CONTENT (the `runTransagent` chat
   * branch, which only needs the path settled before the child thread is
   * inserted). It answers through {@link loadFile}, the same decision point
   * `getByPath` / `readForWrite` — and so `attachThreadToPlan`, which reads
   * through `getByPath` — already reach, so both ends of the attach agree on
   * what counts as a plan; a separate `exists()` here is exactly how they would
   * drift apart. It is not a cheaper check, just a shared one: `loadFile` reads
   * and parses the file, and the bytes are discarded.
   *
   * Throws the loader's own codes — `NOT_FOUND` for a missing file,
   * `PLAN_INVALID_FRONTMATTER` for a file that is not a plan. A caller whose
   * contract names a different code translates at ITS boundary, not here.
   */
  async assertPlanExists(planPath: string): Promise<void> {
    await this.loadFile(planPath);
  }

  /** Existence, bytes and frontmatter validation — shared by both reads above. */
  private async loadFile(
    planPath: string,
  ): Promise<{ raw: string; parsed: matter.GrayMatterFile<string>; frontmatter: PlanFrontmatter }> {
    if (!(await this.deps.plansPages.exists(planPath))) {
      throw new DomainError('NOT_FOUND', `plan '${planPath}' not found`);
    }
    const raw = await fs.readFile(this.absPath(planPath), 'utf-8');
    const parsed = matter(raw);
    const frontmatter = (parsed.data ?? {}) as PlanFrontmatter;
    if (frontmatter.type !== 'plan') {
      throw new DomainError(
        'PLAN_INVALID_FRONTMATTER',
        `file '${planPath}' is not a plan (frontmatter.type=${JSON.stringify(frontmatter.type)})`,
      );
    }
    return { raw, parsed, frontmatter };
  }

  /**
   * The plan pinned to a thread — the internal rendering's only address (2.1.13,
   * M10 thread isolation: no `path` in `internal`). Nothing pinned is a state of
   * the thread, not a wrong address, so it answers `null`, never PLAN_NOT_FOUND.
   * A pinned file that was moved or deleted throws the loader's `NOT_FOUND`;
   * the turn swallows it (optional anchoring, M36 `m36bind01`) and runs without
   * `<current_plan>`.
   */
  async getByThread(threadId: string, opts: { full: true }): Promise<Plan | null>;
  async getByThread(threadId: string, opts?: PlanReadOpts): Promise<PlanReadPayload | null>;
  async getByThread(threadId: string, opts?: PlanReadOpts | { full: true }): Promise<Plan | PlanReadPayload | null> {
    const planPath = this.pinnedPlanPath(threadId);
    if (!planPath) return null;
    return opts?.full === true ? this.getByPath(planPath, { full: true }) : this.getByPath(planPath, opts as PlanReadOpts | undefined);
  }

  /**
   * The address M36's binding matrix supplies for `plan` on this thread
   * (`bindingAddress`, column `plan_path`) — `null` for an unknown thread or
   * nothing pinned.
   */
  private pinnedPlanPath(threadId: string): string | null {
    const thread = this.deps.chatService.getThreadMeta(threadId);
    return thread ? bindingAddress('plan', thread) : null;
  }

  /**
   * Resolve a heading anchor (the `<!-- anchor: xxxxxxxx -->` marker injected
   * by `injectAnchorsFor`, M06) back to the plan that contains it. Plans are not
   * indexed in `section_index` (the `plans` kind does not select `m06-section-indexer`), so a brute-force
   * scan over the `plans` root's files is used instead — acceptable given the low
   * plan count (same justification as the pre-0.1.127 DB `content LIKE` scan
   * this replaces). `threadId` is best-effort (the plan's OLDEST attached
   * thread, or null) — a stable reference point so the same anchor link keeps
   * resolving to the same thread even as other threads keep editing the plan;
   * callers otherwise navigate by `planPath`.
   */
  async getByAnchor(anchor: string): Promise<{ planPath: string; threadId: string | null } | null> {
    if (!/^[a-z0-9]{6,12}$/.test(anchor)) return null;
    const needle = `<!-- anchor: ${anchor} -->`;
    const files = await this.deps.plansPages.listMarkdownFiles();
    for (const relPath of files) {
      const abs = this.absPath(relPath);
      let raw: string;
      try {
        raw = await fs.readFile(abs, 'utf-8');
      } catch {
        continue; // deleted between listMarkdownFiles() and read
      }
      if (raw.includes(needle)) {
        return { planPath: relPath, threadId: this.deps.chatService.findOldestThreadIdForPlan(relPath) };
      }
    }
    return null;
  }

  /**
   * `includeThreadInfo` (v0.1.129 fix, default `false`) gates `threadCount`/
   * `lastThreadId` — 2 extra `chatService` queries PER plan. The generic
   * `/api/artifacts/plan` REST route (routes/artifacts.ts's
   * `buildPlanAdapter.list()`) never reads either field off `PlanListItem`
   * (the wire `ArtifactListItem` doesn't carry them at all), so both used to
   * run on every list call — 2N wasted queries for N plans on every page load
   * / search keystroke. Pass `true` for a caller that actually needs them.
   *
   * 2.1.167 (M10 `1907ew84`) — `order` picks one of the two orders this
   * function serves, both declared outright:
   *   - `'created'` (DEFAULT): `created_at` ascending — immutable in the plan's
   *     frontmatter (`q1txzrf0`), so a window over it is stable — tie by
   *     `path`, see {@link comparePlanCreationOrder};
   *   - `'updated'`: `updatedAt` descending, tie by `path`, see
   *     {@link comparePlanUpdateOrder}. It compares INSTANTS, not strings: the
   *     version axis and the frontmatter write `updatedAt` differently.
   * Which one a caller uses is its channel's declaration.
   *
   * `search` matches a case-insensitive substring of the title or the path;
   * `applied` filters on the flag the row carries (a plan with no key counts
   * as `false`). `updatedAt` is the time of the plan file's last version, or
   * the frontmatter's `created_at` when there is none — a header-only change
   * (`applied`, `title`) adds no version and so does not move the plan.
   *
   * `limit` / `offset` cut a window over the ordered, filtered list; omitted,
   * the whole list is returned (callers that answer with `total` window it
   * themselves).
   */
  listPlans(
    opts: {
      search?: string;
      applied?: boolean;
      includeThreadInfo?: boolean;
      order?: 'updated' | 'created';
      limit?: number;
      offset?: number;
    } = {},
  ): PlanListItem[] {
    const records = this.deps.frontmatterIndexer.findByFrontmatterType('plan', { rootId: this.rootId });
    const search = opts.search?.trim().toLowerCase();
    const out: PlanListItem[] = [];
    for (const rec of records) {
      const fm = rec.frontmatter as PlanFrontmatter;
      const title = typeof fm.title === 'string' ? fm.title : null;
      if (search && !(title?.toLowerCase().includes(search) ?? false) && !rec.path.toLowerCase().includes(search)) {
        continue;
      }
      // A plan with no `applied` key counts as `false` — the filter reads the
      // indexer's frontmatter, so no file is opened per row.
      const applied = fm.applied === true;
      if (opts.applied !== undefined && opts.applied !== applied) continue;
      const lastVersion = this.deps.pageVersions.getLatestForPath(rec.path, undefined, this.rootId);
      out.push({
        path: rec.path,
        title,
        applied,
        threadCount: opts.includeThreadInfo ? this.deps.chatService.threadCountForPlan(rec.path) : 0,
        lastThreadId: opts.includeThreadInfo ? this.deps.chatService.findLastThreadIdForPlan(rec.path) : null,
        // Normalized to one ISO shape: `file_version.created_at` is SQLite's
        // zone-less `YYYY-MM-DD HH:MM:SS` (UTC), the frontmatter is ISO `…Z`.
        updatedAt: toIsoMs(lastVersion?.createdAt) ?? toIsoMs(toIso(fm.created_at)) ?? toIso(fm.created_at),
        frontmatter: fm,
        hash: lastVersion ? hashContent(lastVersion.data.content) : '',
      });
    }
    out.sort(opts.order === 'updated' ? comparePlanUpdateOrder : comparePlanCreationOrder);
    if (opts.limit === undefined && opts.offset === undefined) return out;
    const offset = Math.max(0, opts.offset ?? 0);
    return opts.limit === undefined ? out.slice(offset) : out.slice(offset, offset + Math.max(0, opts.limit));
  }

  findLastThreadIdForPlan(planPath: string): string | null {
    return this.deps.chatService.findLastThreadIdForPlan(planPath);
  }

  // ─── Mutations ──────────────────────────────────────────────────────────

  async attachThreadToPlan(planPath: string, name?: string | null): Promise<{ threadId: string }> {
    // Resolve existence via getByPath (a direct filesystem check), not the
    // in-memory frontmatter index — the index is populated asynchronously
    // (file watcher / boot-time indexAll()), so a plan written moments ago
    // (e.g. by the boot-time SQLite->filesystem backfill) can otherwise be
    // reported NOT_FOUND here even though it's fully readable on disk.
    // 2.1.13 — `execute_plan`'s rest rendering: an unknown plan is PLAN_NOT_FOUND
    // (catalog row `katalog-operacji-m10#execute_plan`), not the generic NOT_FOUND.
    const plan = await this.getByAddress(planPath, { full: true });
    // 2.1.74 — `ArtifactThreadCreateRequest.name`, when given, titles the
    // thread; absent, the plan's own title (or its path) does.
    const title = name ?? (typeof plan.frontmatter.title === 'string' ? plan.frontmatter.title : planPath);
    // 2.2.8 (M36 `m36bind01`, brief §6): „Run plan” / „Create thread with plan”
    // is the one pin mode — a NEW thread with `plan_path` set at insert, its
    // value from the row cells — the same function `POST /api/artifacts/plan/<path>/threads` calls.
    const newThread = pinArtifactThread(this.deps.chatService, 'plan', planPath, title, this.deps.contextTypes);
    return { threadId: newThread.id };
  }

  /**
   * 2.1.176 (M10 `85oghrzh`) — the value every thread founded on a plan gets:
   * the carrier rule over the registry's fields, never a named value.
   */
  private carrierContextType(): ChatContextType {
    const value = this.deps.carrierContextType ?? planCarrierContextType();
    if (!value) {
      throw new Error('context-type registry has no value with entry "default" whose thread column carries plan_path');
    }
    return value;
  }

  /**
   * 0.2.98 — `create_plan`: plan file + its first `file_version` + a top-level
   * carrier `chat_thread` (`context_type` by the carrier rule, M10 `85oghrzh` —
   * `chat` in every type with `plans`; `plan_path` bound at insert),
   * in one call and WITHOUT starting a turn — running one is the caller's
   * composition.
   *
   * Differs from the first `update_plan` in a thread on purpose:
   *   - `title` missing is `INVALID_ARGUMENT` (a schema field), not `MISSING_TITLE`;
   *   - a taken slug is `PLAN_ALREADY_EXISTS` — a refusal, never a `-2` suffix
   *     and never a write into someone else's file.
   *
   * All or nothing. The filesystem has no transaction, so the effects are undone
   * by hand in reverse order: a refusal at any step leaves neither a file, nor a
   * version row, nor a thread.
   */
  async create(input: PlanCreateInput): Promise<PlanCreateResult> {
    const { changedBy } = input;
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) {
      throw new DomainError('INVALID_ARGUMENT', 'title is required', 'pass `title` — it names the plan and fixes its path for good');
    }
    if (typeof input.content !== 'string' || input.content.trim().length === 0) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        'content must not be empty',
        'pass the full markdown of the plan in `content` — it becomes the first version',
      );
    }
    const content = input.content;
    const base = slugify(title) || 'plan';

    return this.locks.run(`new-plan:${base}`, async () => {
      const planPath = `${base}.md`;
      this.absPath(planPath);
      if (await this.deps.plansPages.exists(planPath)) {
        throw new DomainError(
          'PLAN_ALREADY_EXISTS',
          `plan '${planPath}' already exists`,
          'pick a different title, or edit the existing plan with update_plan and its `path`',
        );
      }
      const { fullContent } = newPlanBytes(title, content, changedBy);

      const thread = this.deps.chatService.createThread(title, { contextType: this.carrierContextType(), planPath });
      let written = false;
      let versionId: number | null = null;
      try {
        await this.writeBytes(planPath, fullContent);
        written = true;
        const row = await this.deps.pageVersions.recordVersion(
          planPath,
          'create',
          toFileChangedBy(changedBy),
          undefined,
          this.deps.plansSerializer,
          this.rootId,
        );
        versionId = row?.id ?? null;
        await this.deps.frontmatterIndexer.indexPage(this.rootId, planPath);
      } catch (err) {
        await this.undoCreate(planPath, thread.id, written, versionId);
        throw err;
      }

      const version = this.currentVersionFor(planPath);
      this.deps.ws.broadcast({ kind: 'plan:updated', planPath, threadId: thread.id, version, changedBy });
      return { planPath, hash: hashContent(fullContent), threads: [thread.id] };
    });
  }

  /** Reverse of {@link create}'s effects; best-effort per step so one failure does not strand the rest. */
  private async undoCreate(planPath: string, threadId: string, written: boolean, versionId: number | null): Promise<void> {
    if (versionId !== null) {
      try { this.deps.pageVersions.discardVersion(versionId); } catch { /* keep undoing */ }
    }
    if (written) {
      try {
        const records = this.deps.plansRecords;
        // `removeSync`, not `remove`: `remove` always runs the unlink chain, whose
        // version capture would write a `delete` row for a plan that never was.
        // The write ran no chain either, so there is nothing for one to undo.
        if (records) records.removeSync(planPath);
        else {
          this.deps.plansWatcher.suppress(planPath);
          await fs.rm(this.absPath(planPath), { force: true });
        }
      } catch { /* keep undoing */ }
      try { this.deps.frontmatterIndexer.handleUnlink(this.rootId, planPath); } catch { /* keep undoing */ }
    }
    try { this.deps.chatService.deleteThread(threadId); } catch { /* keep undoing */ }
  }

  /**
   * The `update_plan` operation — 0.2.43's three input variants, one write.
   *
   * First call in a thread (`plan_path IS NULL`) requires `title`, creates the
   * file (`slug = slugify(title)`, disambiguated on collision, then immutable)
   * and attaches the thread. Subsequent calls compose against the existing
   * content and overwrite.
   *
   * ## Order of the gates, which is part of the contract
   *
   * 1. **Variant selection**, before any I/O at all: exactly one of `content` /
   *    `textEdits` / `edits`, and a batch whose shape is internally consistent.
   * 2. **`MISSING_TITLE`**, before anchors are resolved — in EVERY variant. A
   *    thread with no plan and no title cannot be answered with
   *    `SECTION_NOT_FOUND`; it has not got as far as having sections.
   * 3. **The hash guard**, then the composition, then one write.
   *
   * Nothing is written until the whole composition has succeeded in memory, so a
   * batch is all-or-nothing: one rejected entry means no file change, no
   * `file_version` row and no `plan:updated`.
   *
   * The whole read-modify-write cycle runs inside `locks`, keyed by
   * the target plan path (or by thread while the plan doesn't exist yet) —
   * filesystem writes have no transaction to serialize concurrent editors the
   * way the pre-0.1.127 SQLite `BEGIN IMMEDIATE` transaction did, so two
   * threads attached to the same plan calling `update_plan` back-to-back
   * would otherwise silently clobber each other.
   */
  async update(input: PlanUpdateInput): Promise<PlanUpdateResult> {
    const { threadId, planPath: addressed, title, expectedHash, changeSummary, changedBy } = input;
    /**
     * Before the lock, before the filesystem, before anything: a call that names
     * two variants or none is a mistake in the REQUEST, and answering it must
     * not have cost a plan file or a version row.
     */
    const payload = selectPlanVariant(input);
    /**
     * An explicitly addressed plan must EXIST — this path does not create one.
     * A channel with no thread that wants a NEW plan calls {@link create}
     * (0.2.98 `create_plan`), which founds the carrier thread along with it.
     */
    if (addressed !== undefined) await this.requirePlan(addressed);
    const lockKey = addressed ?? this.deps.chatService.getThreadPlanPath(threadId) ?? `thread:${threadId}`;

    return this.locks.run(lockKey, async () => {
      // Re-resolve inside the lock: another call for the same thread may have
      // created the plan while this call was waiting its turn.
      const existingPath = addressed ?? this.deps.chatService.getThreadPlanPath(threadId);

      if (!existingPath) {
        const trimmedTitle = title?.trim();
        if (!trimmedTitle) {
          throw new DomainError(
            'MISSING_TITLE',
            'title is required on the first update_plan call in a thread',
            'pass `title` — it names the plan and fixes its filename for good',
          );
        }
        /**
         * Composed against an EMPTY plan, and composed BEFORE `allocatePath`.
         *
         * Only `content` can succeed here: `edits` addresses sections that a
         * plan with no text does not have (`SECTION_NOT_FOUND`, whatever the
         * action), and `textEdits` looks for fragments that are not there
         * (`FIND_NOT_FOUND`). Both refusals have to happen before a filename is
         * reserved, or a rejected call would leave an orphan plan behind — the
         * same failure mode the `target: 'explicit'` mount was introduced to fix.
         */
        const composed = composePlanBody('', payload);
        // ASSUMPTION:dev-2608 — `slugify` never answers '' (it falls back to a
        // deterministic `x-<hash>`), so the record's `plan` name for an empty
        // slug is this unreachable guard, kept for a slug rule that might.
        const base = slugify(trimmedTitle) || 'plan';
        // v0.1.129 fix: the OUTER lock (keyed `thread:${threadId}`) only
        // serializes calls from the SAME thread — it does nothing when two
        // DIFFERENT threads race to create a first plan with the same title
        // at the same time, since they compute different outer lock keys and
        // would otherwise run allocatePath's collision search + the write
        // that reserves the winning candidate fully in parallel, racing on
        // the same filename. Nest a lock keyed by the actual contended
        // resource — the slug `base` every racing candidate is derived from —
        // so only genuinely colliding titles serialize; different titles
        // never look at the same candidates and proceed unblocked.
        const { planPath, version, plan, finalContent } = await this.locks.run(`new-plan:${base}`, async () => {
          const allocated = await this.allocatePath(base);
          const { injected, fullContent } = newPlanBytes(trimmedTitle, composed.body, changedBy);
          // `absPath` is still called for its path validation — the write itself
          // no longer needs the absolute path now the record store resolves it.
          this.absPath(allocated);
          await this.writeBytes(allocated, fullContent);
          await this.deps.pageVersions.recordVersion(
            allocated,
            'create',
            toFileChangedBy(changedBy),
            undefined,
            this.deps.plansSerializer,
            this.rootId,
            changeSummary,
          );
          await this.deps.frontmatterIndexer.indexPage(this.rootId, allocated);
          return {
            planPath: allocated,
            version: this.currentVersionFor(allocated),
            plan: await this.getByPath(allocated, { full: true }),
            finalContent: injected,
          };
        });
        this.deps.chatService.attachPlanToThread(threadId, planPath);
        this.deps.ws.broadcast({ kind: 'plan:updated', planPath, threadId, version, changedBy });
        return {
          plan,
          version,
          hash: plan.hash,
          results: buildPlanResults(payload, '', finalContent, composed),
        };
      }

      const current = await this.readForWrite(existingPath);
      /**
       * 0.2.15 — the guard, enforced HERE rather than in each channel's schema.
       *
       * Two refusals, and they mean different things. A MISSING hash is a caller
       * that never armed the guard at all: `INVALID_ARGUMENT`, because no retry
       * of the same call can succeed — it has to go read the plan first. A
       * MISMATCHED hash is a caller that armed it correctly and lost the race:
       * `PLAN_CONFLICT` (409) carrying the current hash, which is exactly what
       * the retry needs.
       *
       * Note what this does NOT accept: a hash the implementation read for the
       * caller a moment ago. Substituting `current.hash` here would satisfy every
       * schema and every test while guarding nothing at all — the value has to
       * come from the caller's own earlier read to mean anything.
       *
       * 0.2.43 — the hash is of the WHOLE plan in all three variants, a batch
       * touching one section included. A guard narrowed to a subtree would let
       * two callers agree on a section while disagreeing about the file.
       */
      if (typeof expectedHash !== 'string' || expectedHash.length === 0) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          'expectedHash is required when updating an existing plan',
          'read the plan first with get_plan and pass back its `hash`',
        );
      }
      if (expectedHash !== current.hash) {
        throw new ConflictError('PLAN_CONFLICT', 'plan changed since last read', current.hash);
      }
      const composed = composePlanBody(current.body, payload);
      const finalContent = injectAnchorsFor('plan', composed.body);
      const { version, plan } = await this.persist({
        planPath: existingPath,
        body: finalContent,
        frontmatter: current.frontmatter,
        changeSummary,
        changedBy,
      });
      /**
       * 0.2.98 — an explicitly addressed write from a caller with no thread in
       * scope (the external mount passes a sentinel id) broadcasts `threadId:
       * null`, not the sentinel: no client can resolve that id to a thread.
       */
      const eventThreadId =
        addressed !== undefined && !this.deps.chatService.getThreadMeta(threadId) ? null : threadId;
      this.deps.ws.broadcast({ kind: 'plan:updated', planPath: existingPath, threadId: eventThreadId, version, changedBy });
      return {
        plan,
        version,
        hash: plan.hash,
        results: buildPlanResults(payload, current.body, finalContent, composed),
      };
    });
  }

  /**
   * The write tail every plan write shares: suppress the watcher, write, capture
   * AT MOST ONE `file_version` row, re-index.
   *
   * At most one row per CALL, not per edit — a batch touching five sections is
   * one version carrying one `changeSummary`, because it is one act. A write that
   * leaves the plan's body as it was adds none (2.1.102, M10 `jo0r7uh9` step 4,
   * M17 `cgtacwtx`).
   */

  /**
   * The bytes of one plan, through the shared primitive. See
   * `BriefService.writeBytes` for why this writes with `chain: false`.
   *
   * Plans are the one artifact kind with a registered `write-back`, and it stays
   * unreachable from here on purpose: `PlanService` runs `injectAnchorsFor`
   * SYNCHRONOUSLY before composing the bytes, because `insert_after_section`
   * must see the anchors with no window in between. The registered subscriber
   * exists for writes that bypass this service entirely — an agent or a user
   * editing the `plans` root on disk.
   */
  private async writeBytes(relPath: string, content: string): Promise<void> {
    const records = this.deps.plansRecords;
    if (records) {
      await records.write(relPath, { raw: content }, { actor: 'user', chain: false });
      return;
    }
    const abs = this.absPath(relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    this.deps.plansWatcher.suppress(relPath);
    try {
      await fs.writeFile(abs, content, 'utf-8');
    } catch (err) {
      this.deps.plansWatcher.unsuppress?.(relPath);
      throw err;
    }
  }

  private async persist(args: {
    planPath: string;
    body: string;
    frontmatter: PlanFrontmatter;
    changeSummary?: string;
    changedBy: PlanChangedBy;
  }): Promise<{ version: number; plan: Plan }> {
    const fullContent = matter.stringify(args.body, args.frontmatter as Record<string, unknown>);
    return this.persistRaw({ ...args, fullContent });
  }

  /**
   * {@link persist}, for a caller that already holds the full file bytes.
   *
   * 2.1.14 (M10 jo0r7uh9 step 4, m10ws000): the file goes through the primitive
   * with the phase chain switched off ({@link writeBytes}), then the service
   * itself calls `recordVersion` with the caller's `changeSummary` — at most ONE
   * row per call. `recordVersion` compares on the content axis of the `plans`
   * root (u1): a write whose body equals the last version's — the same content
   * repeated, a header-only change — adds no row. Every caller broadcasts
   * `plan:updated` only after this returns, with the version just recorded or,
   * when no row was added, the last one (step 5): file → version → broadcast.
   * The same number is what `update_plan` returns as `version`.
   */
  private async persistRaw(args: {
    planPath: string;
    fullContent: string;
    changeSummary?: string;
    changedBy: PlanChangedBy;
  }): Promise<{ version: number; plan: Plan }> {
    await this.writeBytes(args.planPath, args.fullContent);
    await this.deps.pageVersions.recordVersion(
      args.planPath,
      'update',
      toFileChangedBy(args.changedBy),
      undefined,
      this.deps.plansSerializer,
      this.rootId,
      args.changeSummary,
    );
    await this.deps.frontmatterIndexer.indexPage(this.rootId, args.planPath);
    return { version: this.currentVersionFor(args.planPath), plan: await this.getByPath(args.planPath, { full: true }) };
  }

  /**
   * The write path's "does this plan exist" check — `PLAN_NOT_FOUND`, and it
   * carries the plans of this project.
   *
   * A read answers a wrong path with the generic `NOT_FOUND`; a write is where
   * the caller is about to lose its edit to a typo, so the refusal names the
   * alternatives instead of leaving it to guess which of `list_plans`' paths it
   * meant.
   */
  private async requirePlan(planPath: string): Promise<Plan> {
    await this.assertAddressedPlan(planPath);
    return this.getByPath(planPath, { full: true });
  }

  /**
   * `PLAN_NOT_FOUND` for an explicitly addressed path nothing resolves to — one
   * refusal for reads and writes, on every external rendering (MCP explicit
   * mount, and the REST adapter in routes/artifacts.ts, which calls it before
   * the versions / content / frontmatter renderings).
   */
  async assertAddressedPlan(planPath: string): Promise<void> {
    if (!(await this.deps.plansPages.exists(planPath))) {
      const known = this.listPlans().map((p) => p.path);
      throw new DomainError(
        'PLAN_NOT_FOUND',
        `plan '${planPath}' not found`,
        known.length > 0 ? `this project's plans: ${known.join(', ')}` : 'this project has no plans yet',
      );
    }
  }


  /**
   * The plan EDITOR's save — `PUT /api/artifacts/plan/:path/content`.
   *
   * 0.2.43 — this is the `content` variant, made by a user instead of an agent,
   * and it is no longer a code path of its own. The old action dictionary carried
   * a `user_edit` value for exactly this; that value is gone, because the
   * distinction it encoded is `changedBy`, not a different kind of write. What
   * stays here rather than moving into {@link update} is the two things the
   * editor's payload has and an agent's has not: FULL FILE bytes (frontmatter
   * included, hence the immutability check) and no thread to address the plan by.
   *
   * The write tail is {@link persistRaw} — the same one {@link update} uses — so
   * a save from the editor and a write from an agent capture the same kind of
   * `file_version` row and land through the same watcher suppression.
   */
  async updateContent(opts: PlanUpdateContentOpts): Promise<{ newHash: string }> {
    return this.locks.run(opts.path, async () => {
      const current = await this.readForWrite(opts.path);
      if (typeof opts.expectedHash === 'string' && opts.expectedHash !== current.hash) {
        throw new ConflictError('PLAN_CONFLICT', 'plan changed since last read', current.hash, current.content);
      }
      const incoming = matter(opts.content);
      const incomingFm = (incoming.data ?? {}) as PlanFrontmatter;
      const violated = PLAN_IMMUTABLE_FRONTMATTER_KEYS.filter(
        (k) => JSON.stringify(incomingFm[k]) !== JSON.stringify(current.frontmatter[k]),
      );
      if (violated.length > 0) {
        throw new DomainError('IMMUTABLE_FIELD', `cannot mutate immutable frontmatter keys: ${violated.join(', ')}`);
      }
      const { version } = await this.persistRaw({
        planPath: opts.path,
        fullContent: opts.content,
        changedBy: opts.changedBy,
      });
      /**
       * 0.2.43 — `plan:updated` carrying `changedBy: 'user'`, where this used to
       * broadcast `plans:changed`.
       *
       * Same reason the narrower event was added in v0.1.129 (a body-only save
       * emits nothing from the frontmatter indexer, leaving every other viewer
       * silently stale) — but the editor's save is a plan write like any other,
       * so it publishes the event plan writes publish, and consumers stop having
       * to know which door a change came through. `threadId` is null: the editor
       * is not a thread, and naming whichever one attached last would be a
       * plausible-looking attribution that is simply false.
       */
      this.deps.ws.broadcast({
        kind: 'plan:updated',
        planPath: opts.path,
        threadId: null,
        version,
        changedBy: opts.changedBy,
      });
      return { newHash: hashContent(opts.content) };
    });
  }

  /**
   * Write the mutable frontmatter keys (`title`, `applied`) of a plan.
   *
   * 2.1.102 (M36 `m10appl1`) — the plan-only exception is gone. The write
   * ends in the version write like every write of the family
   * ({@link persistRaw}), and that write compares on the CONTENT axis of the
   * `plans` root (M36 `w0gma02l`, M17 `cgtacwtx`): a header-only change adds no
   * `file_version` row, so `currentVersion`, `list_plan_versions` and the
   * Version history panel are unchanged by flipping `applied` or renaming the
   * plan — by the same mechanism that keeps a brief's or a patch's history
   * unchanged. Only the bytes of the frontmatter block are replaced
   * (`k2c1ehy4`): the body, its final newline, CRLF and BOM, is the file's.
   *
   *  - **`plan:updated` is still emitted**, so the `/plans` list and the detail
   *    header refresh their badge without a reload. `version` carries the
   *    SAME value as before the write, which follows from the axis — a
   *    consumer must not infer a new version from having received the event.
   *
   * 0.2.15 — `threadId` is passed IN, never derived here. See
   * {@link PlanUpdateFrontmatterOpts.threadId}: `mark_plan_applied` supplies the
   * calling thread, the generic REST frontmatter route supplies `null`.
   * Consumers key cache invalidation off `planPath` regardless.
   */
  async updateFrontmatter(opts: PlanUpdateFrontmatterOpts): Promise<Plan> {
    return this.locks.run(opts.path, async () => {
      const current = await this.readForWrite(opts.path);
      const next: PlanFrontmatter = { ...current.frontmatter };
      if (opts.patch.title !== undefined && opts.patch.title !== current.frontmatter.title) {
        next.title = opts.patch.title;
      }
      if (opts.patch.applied !== undefined && opts.patch.applied !== (current.frontmatter.applied === true)) {
        next.applied = opts.patch.applied;
      } else if (current.frontmatter.applied === undefined) {
        // 0.2.104 — the first frontmatter write on a plan that predates the
        // `applied` key adds it, whatever the patch touched (a title-only
        // write, or `applied: false` which the read already treats as pending).
        next.applied = opts.patch.applied ?? false;
      }
      const { version, plan: updated } = await this.persistRaw({
        planPath: opts.path,
        fullContent: spliceFrontmatter(current.content, next as Record<string, unknown>),
        changedBy: opts.changedBy,
      });
      this.deps.ws.broadcast({
        kind: 'plan:updated',
        planPath: opts.path,
        threadId: opts.threadId,
        version,
        changedBy: opts.changedBy,
      });
      return updated;
    });
  }

  /**
   * `mark_plan_applied` — declare the plan of `threadId` applied to the spec.
   *
   * Deliberately a separate operation rather than a parameter of `update_plan`:
   * declaring a plan applied is a different act from writing its content, and
   * the two undo in opposite directions (content is edited by whoever, the flag
   * is unset only by the user).
   *
   * ONE-WAY from this channel. `applied: false` is refused — the agent that
   * just executed a plan is the right party to say "done", and nobody in that
   * position is the right party to say "actually, not done"; that is the user's
   * call in the header of `/plans/:slug`.
   *
   * Idempotent: a repeat at the same value writes no file and emits no event.
   */
  async setAppliedByThread(
    threadId: string,
    input: PlanSetAppliedInput,
  ): Promise<{ path: string; applied: boolean }> {
    if (typeof input.applied !== 'boolean') {
      throw new DomainError('VALIDATION', 'applied is required and must be a boolean');
    }
    if (input.applied === false) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        'this tool only marks a plan applied; it cannot unmark one',
        'unset it in the UI — the toggle in the header of the plan page',
      );
    }
    /**
     * 2.1.13 — two renderings, one function. An external rendering names the
     * plan (`path`, PLAN_NOT_FOUND when unknown); the internal one has no `path`
     * and acts on the plan pinned to its thread — never a "default" of an
     * optional parameter (M10 thread isolation).
     */
    if (input.path !== undefined) await this.assertAddressedPlan(input.path);
    const planPath = input.path ?? this.pinnedPlanPath(threadId);
    if (!planPath) {
      // ASSUMPTION:dev-0002 — nothing pinned is a state of the thread, not an
      // unknown path, so it is INVALID_ARGUMENT (PLAN_NOT_FOUND stays the code of
      // an unknown external `path`).
      throw new DomainError(
        'INVALID_ARGUMENT',
        'this thread has no plan to mark applied',
        'write the plan first with update_plan (title required on the first call)',
      );
    }
    const current = await this.getByPath(planPath, { full: true });
    // No-op on a repeat: no write, no version, no event.
    if ((current.frontmatter.applied === true) === input.applied) {
      return { path: planPath, applied: input.applied };
    }
    // The caller's own thread: `mark_plan_applied` is always made from one.
    await this.updateFrontmatter({
      path: planPath,
      patch: { applied: input.applied },
      changedBy: 'agent',
      threadId,
    });
    return { path: planPath, applied: input.applied };
  }

  // 0.1.138: `execute(planPath, mode)` is GONE. PlanService carries only plan
  // logic now (upsert-by-title + attach); "running" a plan is `attachThreadToPlan`
  // plus a client-side composer draft, so nothing here generates a first message
  // or touches `chat_thread.plan_mode` — that flag moves only through
  // `PATCH /api/threads/:id` / `POST /api/chat` (Plan Mode in ModelSettingsPopover).

  // ─── Internals ──────────────────────────────────────────────────────────

  private absPath(relPath: string): string {
    return path.join(this.deps.plansPages.root, relPath);
  }

  private currentVersionFor(planPath: string): number {
    return this.deps.pageVersions.getLatestForPath(planPath, undefined, this.rootId)?.version ?? 0;
  }

  /** `base` is the already-slugified filename stem (caller computes it — see
   *  the `locks.run('new-plan:' + base, ...)` call site, which needs the same
   *  value to key its lock). */
  private async allocatePath(base: string): Promise<string> {
    let candidate = `${base}.md`;
    let n = 2;
    while (await this.deps.plansPages.exists(candidate)) {
      candidate = `${base}-${n}.md`;
      n++;
      if (n > 1000) throw new DomainError('VALIDATION', 'plan filename collision overflow');
    }
    return candidate;
  }
}

/**
 * 2.1.18 (M10 `m10mcp00`) — the `list_plans` order: `created_at` ascending,
 * ties by `path`; a plan with a missing or unparseable `created_at` (a
 * hand-dropped file) sorts after every dated plan, by `path`. Exported so the
 * order has one definition.
 */
export function comparePlanCreationOrder(
  a: { path: string; frontmatter: { created_at?: unknown } },
  b: { path: string; frontmatter: { created_at?: unknown } },
): number {
  const ta = creationTime(a.frontmatter.created_at);
  const tb = creationTime(b.frontmatter.created_at);
  const aDated = !Number.isNaN(ta);
  const bDated = !Number.isNaN(tb);
  if (aDated !== bDated) return aDated ? -1 : 1;
  if (aDated && bDated && ta !== tb) return ta - tb;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/**
 * 2.1.167 (M10 `1907ew84`) — the `updated` order: `updatedAt` descending,
 * ties by `path`. Compares instants, not the text: a `file_version` timestamp
 * and a frontmatter `created_at` are written differently, so a string compare
 * would misorder them. A row with no parseable `updatedAt` sorts last.
 */
export function comparePlanUpdateOrder(
  a: { path: string; updatedAt: string },
  b: { path: string; updatedAt: string },
): number {
  const ta = instantTime(a.updatedAt);
  const tb = instantTime(b.updatedAt);
  const aDated = !Number.isNaN(ta);
  const bDated = !Number.isNaN(tb);
  if (aDated !== bDated) return aDated ? -1 : 1;
  if (aDated && bDated && ta !== tb) return tb - ta;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/**
 * A timestamp as epoch ms, read as UTC whatever its shape: SQLite's zone-less
 * `YYYY-MM-DD HH:MM:SS` (the version axis) gets its `Z` before parsing, so it
 * is never read as host-local time. NaN when unparseable.
 */
function instantTime(v: unknown): number {
  const iso = toIsoMs(toIso(v));
  return iso === null ? Number.NaN : Date.parse(iso);
}

/** `created_at` as epoch ms — gray-matter hands an unquoted timestamp over as a `Date`. */
function creationTime(v: unknown): number {
  const iso = toIso(v);
  return iso === '' ? Number.NaN : Date.parse(iso);
}

/**
 * The bytes of a NEW plan: anchors injected into `body`, and the creation
 * frontmatter. Shared by both routes that birth a plan (first `update_plan` in
 * a thread, and `create_plan`), so the two can never disagree on its shape.
 */
function newPlanBytes(title: string, body: string, changedBy: PlanChangedBy): { injected: string; fullContent: string } {
  const injected = injectAnchorsFor('plan', body);
  const frontmatter: PlanFrontmatter = {
    type: 'plan',
    title,
    created_at: new Date().toISOString(),
    created_by: changedBy,
    // 0.2.14: written EXPLICITLY at create time rather than left to the
    // read-side default, so a plan file states its own flag from the
    // first byte. Pre-0.2.14 files without the key still read `false`.
    applied: false,
  };
  return { injected, fullContent: matter.stringify(injected, frontmatter as Record<string, unknown>) };
}

/**
 * The plan body this call wants, composed in memory from the body it has.
 *
 * One function for the three variants, so the difference between them is
 * visible in ten lines rather than spread over the service. The `edits` case is
 * the batch engine in `plan-write.ts`; the other two are the whole plan, which
 * is why their scope maps come back empty.
 */
function composePlanBody(prior: string, payload: PlanEditPayload): ComposedPlanBody {
  switch (payload.variant) {
    case 'content':
      return { body: payload.content, outcomes: [] };
    case 'textEdits': {
      /**
       * Counted over the WHOLE plan — the scope trap worth remembering. The same
       * patterns inside an `edits[]` entry are counted over that section's
       * subtree alone, so one pattern can be a legal single match in one variant
       * and a `MATCH_COUNT_MISMATCH` in the other.
       *
       * 0.2.86 — and the resolver is why that mismatch is actionable. Without
       * one the engine falls back to line-only positions, so every hit came
       * back `anchor: null` and the caller reading "3 matches" had no section to
       * narrow to: `prior` is the plan BODY, so its own coordinates are the
       * anchors', and the offset is 0.
       */
      const applied = applyTextEdits(prior, payload.textEdits, bodyPositionResolver(prior));
      return {
        body: applied.text,
        outcomes: [],
        replacements: applied.replacements,
      };
    }
    case 'edits': {
      const outcome = applyPlanBatch(prior, payload.edits);
      return { body: outcome.body, outcomes: outcome.outcomes };
    }
  }
}

/**
 * `results[]` — one row per edit given, or one row for the whole plan.
 *
 * `affectedAnchors` is the anchor delta of the whole write, filtered of the row's
 * own anchor: attributing a change to the individual edit that caused it is not
 * possible after the fact (the edits share a file and their effects overlap), and
 * pretending otherwise would be a more confident answer than the data supports.
 *
 * `droppedAnchors` IS attributable, because each one is measured inside the single
 * range that edit overwrote — and it is reported on SUCCESS, not only on refusal:
 * a `delete` on a `##` section carrying three `###` children takes all four
 * anchors with it, and the caller has no other way to learn that.
 */
function buildPlanResults(
  payload: PlanEditPayload,
  priorBody: string,
  finalBody: string,
  composed: ComposedPlanBody,
): PlanEditResult[] {
  const affected = anchorDelta(sectionDigests(priorBody), sectionDigests(finalBody));
  const survivors = new Set(sectionRanges(finalBody.split('\n')).map((r) => r.anchor));

  if (payload.variant !== 'edits') {
    return [
      {
        /** No section was addressed — the variant's scope IS the plan. */
        anchor: null,
        /** No section action either — see {@link PlanEditResult.action}. */
        action: null,
        affectedAnchors: affected,
        droppedAnchors: sectionRanges(priorBody.split('\n'))
          .map((r) => r.anchor)
          .filter((a) => !survivors.has(a)),
        ...(payload.variant === 'textEdits' ? { replacements: composed.replacements ?? 0 } : {}),
      },
    ];
  }

  // One row per ELEMENT, in input order — several may share an anchor, and no
  // anchor is reported dropped on two rows.
  const droppedOf = attributeDropped(
    composed.outcomes,
    (a) => survivors.has(a),
    new Map(sectionRanges(priorBody.split('\n')).map((r) => [r.anchor, r.lineStart - 1])),
  );
  return payload.edits.map((edit, i) => ({
    anchor: edit.anchor,
    action: edit.action,
    affectedAnchors: affected.filter((a) => a !== edit.anchor),
    droppedAnchors: droppedOf[i] ?? [],
    ...(edit.action === 'edit' ? { replacements: composed.outcomes[i]?.replacements ?? 0 } : {}),
    /**
     * Spread conditionally so the KEY is absent on every other row — including
     * the whole-plan rows above, which never reach this branch.
     */
    ...(edit.action === 'rename'
      ? { previousHeading: composed.outcomes[i]?.previousHeading ?? '' }
      : {}),
  }));
}

/**
 * `PlanChangedBy` ('agent'|'user'|'system') is the plan-domain WS/frontmatter
 * concept; `FileChangedBy` ('user'|'agent'|'filesystem') is the storage-level
 * concept `FileVersionService.recordVersion` expects. Only 'system' has no
 * direct match — mapped to 'filesystem' (non-user/non-agent origin), the
 * closest existing meaning.
 */
function toFileChangedBy(changedBy: PlanChangedBy): 'user' | 'agent' | 'filesystem' {
  return changedBy === 'system' ? 'filesystem' : changedBy;
}
