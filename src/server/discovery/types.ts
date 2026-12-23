import type { ProjectionStatusRegistry } from '../services/projection-status.js';
import type { UpgradeRefusalEntry } from '../services/upgrade-refusals.js';
/**
 * M39 — the discovery core's contract.
 *
 * Fourteen read-only operations with one pagination semantic, one budget, one
 * sort determinism and one error catalogue. Transports (the CLI, the stdio MCP
 * server, the in-process tool servers, the chat agent) map names and protocol
 * onto these; they do not define behaviour, and they may NARROW the exposed set
 * but never widen it.
 *
 * Two structural rules show up all over these types:
 *
 * - **Identity is a discriminated union, never a guess about a string's shape.**
 *   A page is `(rootId, path)`, a section is an `anchor`, an entity is
 *   `(type, slug)`, a tag is a name. Polymorphic operations take an explicit
 *   discriminator (`by`, `target`); a call without one is an `INVALID_ARGUMENT`
 *   that lists the variants rather than defaulting to the most common case.
 * - **Read-only from a hard boundary.** There is no mutating operation here and
 *   no route to one. Writes stay in M13 (entities) and M02 (pages).
 */

import type { Database } from 'better-sqlite3';
import type { FacadeRoot, Root } from '../../shared/types.js';
import type { RootKind } from '../../shared/root-kinds.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import type { SerializationEngine } from '../core/plugin-host/serialization-engine.js';
import type { RawEntityReader } from './raw-entity-reader.js';
import type { Page } from './pagination.js';
import type { DiscoveryErrorCode } from './errors.js';

/**
 * Everything the core needs, ALREADY RESOLVED. Resolving a project, a
 * workspace and a db slot is the transport's job — the core is handed a handle
 * and a root list and never learns how they were found.
 */
export interface DiscoveryDeps {
  reader: RawEntityReader;
  db: Database;
  host: ProjectPluginHost;
  serialization: SerializationEngine;
  roots: readonly Root[];
  /** Absolute path of the project directory; page roots are resolved under it. */
  projectDir: string;
  packageVersion: string;
  /**
   * 0.2.77 — the fail-closed read gate's source of truth.
   *
   * OPTIONAL, and that is not laziness: the core is constructed by several
   * hand-rolled rigs (tests, the CLI's own short-lived contexts) that own no
   * projections at all and therefore have nothing that could be stale. Absent ⇒
   * nothing refuses, which is the correct answer for a rig with no file watcher,
   * not a hole in the rule.
   */
  projectionStatus?: ProjectionStatusRegistry;
  /**
   * 0.2.95 — overrides `SEARCH_TIME_BUDGET_MS` for ONE core instance.
   *
   * A seam for tests and for an embedder on pathologically slow storage, not a
   * caller's dial: no transport carries it, and no search input exposes it. The
   * valves a caller gets are the SCOPE (`search_entities`: `fields`;
   * `search_pages`: `rootId`, `pathInclude`/`pathExclude`, `anchors`) — a caller
   * able to raise its own budget would only move the hang further out. The
   * budget charges pattern execution only (M39 `natn4nos`). Absent ⇒ the core
   * constant applies.
   */
  searchBudgetMs?: number;
  /**
   * 2.0.0 — the current `ProjectContext`'s `SectionsService`, which answers
   * `check_consistency` rule 8 (`<section_ref anchor>` resolves?) directly.
   * Replaces the process-wide `validate` callback a `section_ref` extension
   * could not carry — an anchor is only valid against ONE project's index.
   * Optional for rigs without one: absent ⇒ the core reads `section_index`
   * through `db`, which is the same table.
   */
  sections?: { has(anchor: string): boolean };
  /**
   * 2.1.8 — roots whose `dir` is not the one `section_index` was built over (a
   * `--pages` re-pointed builtin root): their reference hits carry no anchor.
   */
  unindexedRootIds?: ReadonlySet<string>;
  /**
   * 2.1.9 — registry roots of kinds other than `pages` whose markdown entries
   * belong to the reference graph (`references = yes`; today `skills`, M52).
   * `find_references` and `check_consistency` sweep them; no page operation
   * (`list_pages`, `get_page`, `search_pages`, `overview`) addresses them.
   * Absent ⇒ none.
   */
  referenceRoots?: ReadonlyArray<{ root: FacadeRoot; kind: RootKind }>;
  /**
   * 2.1.77 (M06 `7t2i8glz`, M19 `wjjr1oc0`) — whether the project has the
   * capability `entities`. `false` ⇒ `get_sections` edges carry an empty
   * `entityEmbeds` and `check_consistency` runs only rules 7, 8, 13, 15, 16.
   * Read only by `getSections` and `checkConsistency`; `find_references` is not
   * gated here (it is withheld by the tool/route registration, not by the core).
   * Absent ⇒ entities present.
   */
  entities?: boolean;
  /**
   * 2.1.118 (M19 `jvbx0hru`, M29 `ou3zx7q8`) — the entity store's register of
   * payload-upgrade refusals, read by `check_consistency` rule 17. The rule has
   * no scan of its own and never runs the chain: it reports what the register
   * holds (the entity indexer's `listUpgradeRefusals`). Absent ⇒ a rig without
   * an indexer, and `rejectedPayloads` is empty.
   */
  upgradeRefusals?: { listUpgradeRefusals(): UpgradeRefusalEntry[] };
}

// ── Meta ────────────────────────────────────────────────────────────────────

/**
 * 2.1.8: one `kind: pages` root — no flags. Every page root has a section index,
 * so the identity of a search hit does not depend on the root.
 */
export interface OverviewRoot {
  id: string;
  name: string;
  dir: string;
  builtin: boolean;
  pageCount: number;
}

export interface OverviewType {
  count: number;
  payloadVersion: number;
  description: string;
  roleNoun: string;
  mcpToolsLine?: string;
}

export interface OverviewResult {
  roots: OverviewRoot[];
  types: Record<string, OverviewType>;
  tagCount: number;
  claude4spec: string;
}

/**
 * 0.2.79 — the five plugin-surface operations' DTOs moved to `shared/discovery/`
 * so the published Host API mirror can state them without dragging this module's
 * host imports along. Re-exported here so every existing import site is unchanged.
 */
import type {
  DescribeTypesInput,
  DescribedType,
  DescribeTypesResult,
  SearchEntitiesInput,
  SearchEntitiesResult,
  SearchEntityHit,
  SearchEntityHunk,
  ResolveIdentityInput,
  ResolveIdentityResult,
  ListEntitiesInput,
  EntityRow,
  ListEntitiesResult,
  GetEntitiesInput,
  GetEntitiesResult,
  GetFieldContentInput,
  GetFieldContentResult,
} from '../../shared/discovery/read-surface.js';

export type {
  DescribeTypesInput,
  DescribedType,
  DescribeTypesResult,
  SearchEntitiesInput,
  SearchEntitiesResult,
  SearchEntityHit,
  SearchEntityHunk,
  ResolveIdentityInput,
  ResolveIdentityResult,
  ListEntitiesInput,
  EntityRow,
  ListEntitiesResult,
  GetEntitiesInput,
  GetEntitiesResult,
  GetFieldContentInput,
  GetFieldContentResult,
};

// ── Pages and sections ──────────────────────────────────────────────────────

export interface ListPagesInput {
  rootId: string;
  prefix?: string;
  sort?: 'path' | 'modified';
  limit?: number;
  offset?: number;
}

export interface PageListItem {
  rootId: string;
  path: string;
  title: string;
  sectionCount: number;
  size: number;
  mtime: string;
}

export type ListPagesResult = Page<PageListItem>;

/**
 * 0.2.59 — the whole input: ONE page key, both halves required.
 *
 * `rootId` is not optional and has no fallback onto the built-in `pages` root: the
 * same relative path can exist in several roots, so a path alone never identifies a
 * page. This is a SINGLE-REGIME operation, which the design rules call a degenerate
 * case of the discriminated-union rule rather than an exception to it — where
 * `find_references`, `resolve_identity` and `search_pages` carry more than one
 * identity regime and name the variant explicitly, this one carries exactly one and
 * so needs no discriminator.
 */
export interface GetPageOutlineInput {
  rootId: string;
  path: string;
}

/**
 * One heading in the outline.
 *
 * `size` is the section's OWN body measured in bytes — the prose up to its first
 * child heading — which is exactly the granularity `get_sections` yields at EITHER
 * setting of `includeSubtree` (0.2.84: the flag widens the set of items, never an
 * item's body). That is what makes it a usable price tag: what you measure here
 * is what you pay for there. (`includeSubtree` is an option for reading CONTENT;
 * it is not a cheap subtree listing — this tree is.)
 *
 * `children` is present ONLY when the node has any. A leaf omits the key rather than
 * carrying `[]` — an empty array on every leaf of a large page is pure envelope
 * weight spent saying "nothing here", and the budget it spends is the budget this
 * operation exists to conserve.
 *
 * There is no `content_hash` and no `heading_path`. No agent-facing operation emits a
 * section hash: `content_hash` is normalized, so handing it out would read as a value
 * you could write with, which it is not — it stays a `section_index` column and a
 * field of M06's REST surface. The hierarchy `heading_path` used to encode is the
 * node's POSITION in this tree.
 */
export interface OutlineNode {
  anchor: string;
  heading: string;
  level: number;
  size: number;
  children?: OutlineNode[];
}

/**
 * The envelope: the page key it answered for, the file hash, and the tree.
 *
 * `hash` is on the ENVELOPE and is the sha256 of the WHOLE file — the same value
 * `get_page` returns and exactly what `update_page` / `update_sections` take as
 * `expectedHash`. That is what lets an edit of an over-budget page close without a
 * single `get_page`: the outline hands over the hash and the sizes, `get_sections`
 * hands over the bodies that were worth fetching, and `update_sections` accepts the
 * hash and passes.
 *
 * It is unconditional, unlike its `list_sections` ancestor. The conditionality went
 * with the anchor variant: this operation either resolves a page — and then there IS
 * a hash — or it refuses. There is no shape in between.
 *
 * No `total`, no `hasMore`, no `limit`, no `offset`: this is not a paginated listing.
 */
export interface GetPageOutlineResult {
  rootId: string;
  path: string;
  hash: string;
  /**
   * 2.1.6 — ALL the parsed keys (no projection) and the block's size. `fields` is
   * absent when the YAML does not parse. Never cut by the budget: the tree is.
   */
  frontmatter?: { fields?: Record<string, unknown>; size: number };
  /** 2.1.6 — present for a page with text above its first heading. */
  preamble?: { size: number };
  sections: OutlineNode[];
  truncated?: true;
  message?: string;
}

/**
 * 0.2.5 — `get_sections` takes a LIST. One anchor is a list of one.
 *
 * Every path that produces an anchor produces several: `search_pages` hits,
 * `find_references` referents, a pick out of `get_page_outline`. Fetching them one
 * at a time is the N+1 the minimal `list_entities` view already removed once —
 * except over stdio the cost is model turns, not I/O. `includeSubtree` was never
 * the answer to it: a subtree covers ADJACENT sections, and search hits are
 * scattered across pages.
 *
 * `includeSubtree` stays a flag of the whole call rather than of each anchor.
 * Per-anchor granularity would let one call mix two definitions of what a
 * section is, and the caller can always split the call instead.
 *
 * 0.2.84 — it widens the SET of items, not an item's body: every section under
 * each requested anchor comes back as its own item, spliced into `results`
 * directly behind it in document order, and the parent carries only its own
 * body. An expanded item is indistinguishable from an explicitly requested one.
 */
export interface GetSectionsInput {
  anchors: string[];
  includeSubtree?: boolean;
}

/**
 * An edge carries IDENTIFIERS and nothing else — what to ask for next.
 *
 * 0.2.16 dropped `raw` and `line` from all three collections. `raw` was a
 * substring of a `body` that, when present, the caller already has, and when
 * absent it answers the wrong question: an edge exists to say which section to
 * go back for, not what the tag looked like. `line` had no consumer at all —
 * a write addresses `anchor` + `expectedHash` in `update_section` and
 * `(rootId, path)` + `expectedHash` in `update_page`, never a line number.
 *
 * The only positional information left is ARRAY ORDER, which follows the order
 * of occurrence within the section.
 */
export interface SectionEdges {
  sectionRefs: Array<{ anchor: string }>;
  entityEmbeds: Array<{
    tagType: string;
    type: string;
    slug?: string;
    slugs?: string[];
    tags?: string[];
    filter?: string;
  }>;
  pageLinks: Array<{ rootId: string; path: string; anchor?: string }>;
}

/**
 * The section itself. `body` is OPTIONAL because a budget cut degrades an item
 * to meta-only rather than dropping it: the coordinates and the edges are the
 * cheap half and stay, so a caller can still see what it did not get and go
 * fetch it. An item with no `body` always carries `truncated: true`, which is
 * what separates "cut" from "empty section".
 *
 * `edges` is present IF AND ONLY IF `truncated: true`. An item that carries its
 * whole body carries its edges too — inside the prose, where the same parser
 * that built this list can find them again — so shipping them a second time
 * spends the response budget on a copy. The rule is keyed on the FLAG, not on
 * the absence of `body`: the first item is never degraded to meta-only, but
 * when its own body overflows it comes back text-clipped, and everything past
 * the cut is invisible — so it gets edges despite having a `body`.
 *
 * 0.2.84 — `body` and `edges` are the section's OWN: the text up to its first
 * child heading, and the tags parsed from exactly that text. A child's text and
 * tags come back on the child's own item.
 *
 * 0.2.102 — no line coordinates. The anchor is the full address and the body is
 * in the same response; a line number stays only where it carries what an
 * anchor cannot (a hit outside any section, or several hits in one section).
 * A subtree-expansion item and a budget-degraded one share this shape; the
 * degraded one keeps identity, heading and `edges`.
 */
export interface SectionResultItem {
  anchor: string;
  rootId: string;
  page_path: string;
  heading_text: string;
  heading_level: number;
  /** AS AUTHORED — XML tags untouched, because a tag is an edge. */
  body?: string;
  truncated?: boolean;
  edges?: SectionEdges;
}

/**
 * A per-ITEM failure. One unknown anchor does not fail the batch — the other
 * sections still come back with their bodies, which is the whole reason the
 * operation takes a list.
 */
export interface SectionErrorItem {
  anchor: string;
  error: string;
  code: DiscoveryErrorCode;
}

/**
 * 0.2.84 — two variants, section or error. The `{ anchor, coveredBy }` variant
 * (an anchor requested explicitly and swallowed by another requested anchor's
 * subtree) is gone with the body it pointed at: a subtree no longer lives inside
 * a parent's item, so there is nothing to be covered by.
 */
export type GetSectionsItem = SectionResultItem | SectionErrorItem;

export interface GetSectionsResult {
  /**
   * ONE ITEM PER SECTION. The explicit anchors in input order (silently
   * de-duplicated, first occurrence wins), and with `includeSubtree` each one's
   * subtree in document order directly behind its item. De-duplication is
   * global: an anchor that is both requested and inside another's subtree sits
   * at its own input position, so a parent and its child both requested yield
   * exactly one item each, and for `[child, parent]` the parent's subtree is
   * not contiguous.
   *
   * At most `MAX_SECTION_ITEMS_PER_RESPONSE` entries: past that the list is a
   * PREFIX in this order, applied before the response budget degrades what is
   * left. Error items count.
   */
  results: GetSectionsItem[];
  truncated?: boolean;
  /**
   * Present only on a cut, and it says WHICH cut: the item ceiling (go to
   * get_page_outline for the anchors — never "retry with fewer"), the response
   * budget (retry with a smaller subset), or one oversized body clipped as text.
   */
  message?: string;
}

/** 2.1.8: no line window — a cut read resumes through `get_page_outline` + `get_sections`. */
export interface GetPageInput {
  rootId: string;
  path: string;
  /**
   * 2.1.8 — REMOVED. Kept on the input only so every channel forwards a stale
   * caller's window to the core, which refuses it: ignoring it would answer
   * with the whole page a caller believes it narrowed.
   */
  range?: unknown;
}

/**
 * 2.1.167 (M43 `r7tzdg5b`, M39 `jq37jnta`) — how the caller addresses the page,
 * kept OFF the page key: `foreignProject` names the project a cross-project
 * read is of. The continuation it shapes then carries `project` on every
 * proposed call and arms no write — the answer will carry no `hash`.
 */
export interface GetPageOptions {
  foreignProject?: string;
}

/**
 * 2.1.6 — one section of `get_page`'s answer.
 *
 * `anchor` is a FIELD, never a comment to parse out of text, and it is OMITTED
 * (not `null`) under a heading the indexer has not tagged yet — such an item is
 * readable but not addressable by
 * `get_sections`. `body` excludes the anchor line and the heading line and is
 * otherwise a literal slice of the file, so a `textEdits` `find` taken from it
 * matches as written. A parent carries only its own body, up to its first child.
 *
 * An item the budget could not carry keeps its anchor and heading, loses `body`
 * and says `truncated: true` — it is never dropped.
 */
export interface PageSectionItem {
  anchor?: string;
  heading_text: string;
  heading_level: number;
  body?: string;
  truncated?: true;
}

/**
 * 2.1.6 — the page as STRUCTURE rather than one as-authored text (a breaking
 * change of 0.2.46's `content`). The record still carries no `hasMore`/`total`:
 * `results` is the whole page, one item per section in document order, and the
 * budget degrades items instead of dropping them.
 *
 * The structure is computed by the section parser over the file as read, in the
 * same read as `hash` — not from `section_index` — so this operation is never
 * gated by the projection's freshness: it answers while `get_page_outline` and
 * `get_sections` refuse with INDEX_STALE.
 *
 * Embeds stay unexpanded inside `body`: a tag is an edge.
 *
 * `message` replaced `truncationHint`. It has one variant (2.1.8): it names EVERY
 * cut anchor, points at `get_sections` and ends on `update_sections` (the
 * envelope's `hash` is then `expectedHash`).
 */
export interface GetPageResult {
  rootId: string;
  path: string;
  /**
   * 0.2.13 (item 28): sha256 of the WHOLE file as read, to hand back as
   * `expectedHash` on `update_page` / `update_sections` — valid even when the
   * answer was cut, because it describes the file rather than what was returned.
   */
  hash: string;
  /** `raw` — the literal block, fences included; `fields` — its parsed keys, absent when the YAML does not parse. */
  frontmatter?: { raw: string; fields?: Record<string, unknown> };
  /** The text above the first heading; absent when there is none. */
  preamble?: string;
  results: PageSectionItem[];
  truncated?: true;
  message?: string;
}

// ── Search ──────────────────────────────────────────────────────────────────

export interface SearchPagesInput {
  query?: string;
  regex?: string;
  rootId?: string;
  /**
   * The cost ladder. 0.2.40 — `'pages'` is GONE and the default is `'map'`.
   *
   * `count` answers how much there is, `map` answers where it is, `hits` answers
   * what it says. There is no fourth rung: "give me the section" is
   * `get_sections`, called with an anchor this handed back.
   */
  mode?: 'count' | 'map' | 'hits';
  /** Valve 2 — regex over the page PATH; a non-match is rejected before the file is opened. */
  pathInclude?: string;
  /** Valve 2 — regex over the page PATH; a match is rejected before the file is opened. */
  pathExclude?: string;
  /** Valve 3, the sharpest — restrict the scan to these sections. */
  anchors?: string[];
  /** Lines of context around each match in `hits` mode. Overlapping windows merge; no line twice. */
  context?: number;
  limit?: number;
  offset?: number;
}

/**
 * One hit is one SECTION (or, on a root with no section index, one PAGE). The
 * unit of a MATCH is still a line, and `matchCount` is how many of them fell
 * inside this hit — so two hits never share an `anchor`.
 *
 * There is deliberately no `score` and no line number. `score` was positional
 * rather than relevant, and ranking by it collided so often that it made
 * `offset` unreliable; the line number belonged to the per-line hit this
 * replaces, and a section's own coordinates are what `get_sections` answers.
 */
export interface SearchPageHit {
  kind: 'section' | 'page';
  rootId: string;
  path: string;
  /**
   * Present iff `kind` is `'section'`. Two different situations produce a
   * `'page'` hit, and only one of them is about the root: an unindexed root has
   * no sections at all, and an INDEXED root still has prose that lives outside
   * every section — the lines above the first heading, and any heading the
   * indexer left without an anchor. A consumer that reads "indexed root" as
   * "anchor guaranteed" passes `undefined` into `get_sections`; `kind` is the
   * discriminator, and it is on every row for that reason.
   */
  anchor?: string;
  heading?: string;
  /** The ancestor chain including this heading, derived from `parent_anchor`. */
  headingPath?: string[];
  matchCount: number;
  /** `hits` mode only: the matching lines with `context` around them, merged. */
  hunks?: string[];
  /** `hits` mode only: characters dropped by the per-hunk ceiling. */
  omittedChars?: number;
}

export type SearchPagesResult =
  | (Page<SearchPageHit> & { mode: 'hits' })
  | (Page<SearchPageHit> & { mode: 'map' })
  /** `total` is HITS (so it agrees with the rungs above); `matches` is lines. */
  | { mode: 'count'; total: number; matches: number };




// ── Graph ───────────────────────────────────────────────────────────────────


export interface ListTagsInput {
  withCounts?: boolean;
  minCount?: number;
  coOccurringWith?: string;
  limit?: number;
  offset?: number;
}

export interface TagListItem {
  slug: string;
  name: string;
  color: string | null;
  description: string | null;
  counts?: Record<string, number>;
  coOccurrence?: number;
}

export type ListTagsResult = Page<TagListItem>;

export type FindReferencesInput = (
  | { target: 'entity'; type: string; slug: string }
  | { target: 'section'; anchor: string }
  | { target: 'page'; rootId: string; path: string }
) & {
  includeTagMatches?: boolean;
  limit?: number;
  offset?: number;
};

export interface ReferenceHit {
  rootId: string;
  pagePath: string;
  anchor?: string;
  tagType: string;
  line: number;
  /**
   * The originating tag's own text, where the scan produced one.
   *
   * Optional because a tag-MATCH hit (phase 2, carrying `via`) is inferred from
   * an entity's tags rather than read off a tag in the page, and a section/page
   * reference is matched structurally — none of those has an original string to
   * quote. Present on every direct entity reference, which is what the published
   * `ReferenceHit` and the reference chips that render it expect.
   */
  raw?: string;
  via?: string[];
}

/**
 * The rows come back under `references`, not `items`: that is the name the tool
 * contract uses, and carrying both would ship the same array twice.
 */
export interface FindReferencesResult {
  references: ReferenceHit[];
  total: number;
  hasMore: boolean;
  /** 0.2.15 — see {@link Page.truncated}: the window was cut by the budget. */
  truncated: boolean;
}

// ── Keyed collections (M39 L2) ──────────────────────────────────────────────

export interface CollectionOverviewInput {
  type: string;
  slug: string;
  /** The declared field naming the keyed collection. */
  field: string;
}

export interface CollectionAxis {
  /** The item field carrying this axis's coordinate. */
  key: string;
  /** The PARENT field carrying this axis's length. */
  extent: string;
  /** That field's current value — the dimension, never a `MAX()` over stored items. */
  length: number;
}

export interface CollectionOverviewResult {
  type: string;
  slug: string;
  field: string;
  /** Always two, in declared order. The first is the outer axis of a window's rows. */
  axes: CollectionAxis[];
  /** The item's non-coordinate fields — what a cell actually carries. */
  itemFields: readonly string[];
  /** Flags declared on the collection node, as declared. */
  flags: Record<string, unknown>;
}

/**
 * A rectangle over the two axes, 1-based inclusive on both.
 *
 * `a*` is the first declared axis, `b*` the second. A full row is `a1 === a2`;
 * a full column is `b1 === b2` — degenerate windows, not separate operations.
 */
export interface CollectionWindowInput {
  type: string;
  slug: string;
  field: string;
  a1: number;
  b1: number;
  a2: number;
  b2: number;
}

export interface CollectionWindowResult {
  type: string;
  slug: string;
  field: string;
  /** The rectangle actually read, echoed so a caller can address `items` by coordinate. */
  window: Array<{ key: string; from: number; to: number }>;
  /**
   * Row-major over the first axis then the second, DENSE over the whole
   * rectangle — an unwritten coordinate materializes as the item's empty value
   * rather than being omitted, so `items[a - a1][b - b1]` always addresses the
   * cell the caller meant.
   */
  items: unknown[][];
}

export interface CheckConsistencyInput {
  severity?: 'error' | 'warning';
  rule?: string | number;
  limit?: number;
}

export interface ConsistencyReport extends Record<string, unknown> {
  summary: { total: number; errors: number; warnings: number };
  /**
   * 0.2.15 — TRUE when `limit` cut at least one bucket, so the arrays below are
   * a slice rather than the whole answer.
   *
   * Explicit because the cut was previously detectable ONLY by comparing
   * `summary` against the array lengths — `summary` counts before the filter and
   * the arrays are sliced after it — which is a deduction, not a signal, and one
   * every consumer had to know to make. The other budgeted operations
   * (`get_sections`, `get_entities`, `get_page`) have carried an explicit flag
   * since M39; this brings the collection operations into line with them.
   */
  truncated: boolean;
}

// ── The core ────────────────────────────────────────────────────────────────

export interface DiscoveryCore {
  overview(): Promise<OverviewResult>;
  describeTypes(input?: DescribeTypesInput): DescribeTypesResult;
  listPages(input: ListPagesInput): Promise<ListPagesResult>;
  getPageOutline(input: GetPageOutlineInput): Promise<GetPageOutlineResult>;
  getSections(input: GetSectionsInput): Promise<GetSectionsResult>;
  getPage(input: GetPageInput, options?: GetPageOptions): Promise<GetPageResult>;
  searchPages(input: SearchPagesInput): Promise<SearchPagesResult>;
  searchEntities(input: SearchEntitiesInput): SearchEntitiesResult;
  listEntities(input: ListEntitiesInput): ListEntitiesResult;
  getEntities(input: GetEntitiesInput): GetEntitiesResult;
  listTags(input?: ListTagsInput): ListTagsResult;
  findReferences(input: FindReferencesInput): Promise<FindReferencesResult>;
  checkConsistency(input?: CheckConsistencyInput): Promise<ConsistencyReport>;
  resolveIdentity(input: ResolveIdentityInput): ResolveIdentityResult;
  /** M39 — the content of one `contentBearing` field, by `(type, slug, field)`. */
  getFieldContent(input: GetFieldContentInput): GetFieldContentResult;
  /**
   * M39 L2 — the shape of a keyed collection, without materializing an item.
   * Always call this before a window: it is where the dimensions come from.
   */
  collectionOverview(input: CollectionOverviewInput): CollectionOverviewResult;
  /** M39 L2 — a rectangle of a keyed collection, 1-based inclusive on both axes. */
  collectionWindow(input: CollectionWindowInput): CollectionWindowResult;
}
