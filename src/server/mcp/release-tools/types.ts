/**
 * Self-contained MCP projection types for `release-tools`.
 *
 * Why self-contained: a brief generated for `release_diff(N-1, N)` must remain
 * interpretable after HEAD moves to N+2. Raw `RawDelta` carries `line_diff`
 * (UI render-only) and references current-state via slug — both fail for the
 * historical reader. `MCPReleaseDiff` therefore carries full `before/after`
 * snapshots per entity and per modified section.
 */

import type { AcceptedShadow, LineDiffLite, RejectedPayloadMarker } from '../../../shared/entities.js';

/** Per-type entity snapshot shape decided by plugin's serializer.snapshot(). */
export type EntitySnapshot = Record<string, unknown>;

export interface MCPReleaseDiff {
  from: { id: number; name: string } | null;
  /**
   * The `after` side. `id: null` — reachable only through `toReleaseName:
   * "current"` — is the ONLY signal that this side is the live, not-yet-released
   * state rather than a frozen release, and therefore that the diff is a
   * function of the working tree and does not reproduce. A consumer that keys
   * off `name === 'current'` instead is reading a string a real release can
   * never carry (the name is reserved), but `id` is the field that means it.
   */
  to: { id: number | null; name: string };
  /**
   * Totals AFTER include/entityTypes filters, BEFORE limit/offset. Keys stay in
   * lock-step with `include` (mirrors `MCPSpecSnapshot.total`). Always present so
   * a paginating consumer — or the brief-author probe-map (`summaryOnly: true`) —
   * knows the full cardinality of each filtered dimension.
   *
   * 2.1.5 — `sections`: present ONLY with exactly one entry in `paths`; counts
   * that page's changed sections after filters, BEFORE the section window, so it
   * does not depend on `sectionOffset` / `sectionLimit`. A page read through the
   * section window is read whole once the windows covered positions 0 to
   * `sections`.
   */
  total?: { entities?: number; pages?: number; files?: number; sections?: number };
  /**
   * Heavy variant (`summaryOnly !== true`): full `MCPEntityDelta` with
   * `before`/`after`, windowed by `limit`/`offset`.
   * Light variant (`summaryOnly === true`): `MCPEntityDeltaLight` identifiers
   * only (full list, window ignored — the section window included); 2.1.118:
   * plus `rejected`, with the same shape and condition as in `MCPEntityDelta`.
   */
  entities?: MCPEntityDelta[] | MCPEntityDeltaLight[];
  pages?: MCPPageDelta[] | MCPPageDeltaLight[];
  /**
   * 2.1.121 (dto `mcp-release-diff`) — the `files` dimension: files of
   * release-flag roots without a structural diff (the code root, for
   * instance). Heavy: `line_diff`, or both sizes for a binary file, windowed by
   * `limit`/`offset` independently of entities and pages. Light: identity and
   * op. Omitted when `include` has no 'files'.
   */
  files?: MCPFileDelta[] | MCPFileDeltaLight[];
  /**
   * 0.2.40 — present IFF anything in this response degraded under the response
   * budget. A sentence saying HOW to retry — 2.1.5: a four-rung ladder down:
   * (1) the page window — narrow `entityTypes`, lower `limit`, advance `offset`;
   * (2) one page — `paths`; (3) that page's section window — the hint names the
   * `paths` and the next `sectionOffset`; (4) `summaryOnly` as the floor.
   *
   * The instruction lives ONLY here, at the envelope. An item carries the bare
   * `truncated` flag and nothing else, because the remedy is a property of the
   * CALL, not of the row that happened to be first past the line — duplicating
   * it per item would multiply one instruction by the number of things it
   * applies to and invite them to drift apart.
   */
  truncationHint?: string;
}

/**
 * 2.1.121 — one file of the `files` dimension (heavy). `line_diff` for a text
 * file; `binary` (byte sizes, `null` on the absent side) for a binary one.
 * Past the response budget the entry keeps its identity, loses `line_diff`
 * and carries `truncated: true` — never dropped.
 */
export interface MCPFileDelta {
  rootId: string;
  path: string;
  op: 'create' | 'update' | 'delete';
  line_diff?: LineDiffLite;
  binary?: { fromSize: number | null; toSize: number | null };
  truncated?: true;
}

/** 2.1.121 — light delta-map entry of a file (`summaryOnly: true`): identity and op. */
export interface MCPFileDeltaLight {
  rootId: string;
  path: string;
  op: 'create' | 'update' | 'delete';
}

/** Light delta-map entry (`summaryOnly: true`) — identifier + op, no `before`/`after`. */
export interface MCPEntityDeltaLight {
  type: EntityTypeFilter;
  slug: string;
  name: string;
  op: 'create' | 'update' | 'delete';
  /** 2.1.118 — same shape and same condition as `MCPEntityDelta.rejected`. */
  rejected?: RejectedPayloadMarker;
}

/**
 * Light delta-map entry (`summaryOnly: true`) — `(rootId, path)` + op and the
 * page's SIZE, no section content. Fixed width: the map grows with the number of
 * pages, not sections, which is what keeps it the guaranteed floor.
 */
export interface MCPPageDeltaLight {
  /** 0.2.102: the page's root — see `MCPPageDelta.rootId`. */
  rootId: string;
  path: string;
  op: 'create' | 'update' | 'delete';
  /** 2.1.5 — number of changed sections of the page. */
  sections: number;
  /**
   * 2.1.5 — total length of those sections' heavy-mode `content`, in
   * characters: the budget's unit, so slices can be planned before the content
   * is pulled. A pure move counts 0.
   */
  size: number;
  /**
   * 2.1.5 — present ONLY with exactly one entry in `paths`: one row per changed
   * section, in the order `sections[]` comes back in heavy mode (the section
   * window's positions). Always complete — it ignores the section window.
   */
  sectionMap?: MCPSectionMapRow[];
}

/**
 * 2.1.5 — one row of a single page's section map (light mode). Same identity and
 * same order as `MCPSectionDelta`; instead of `content` it carries its length,
 * so the row has a fixed width.
 */
export interface MCPSectionMapRow {
  /** As `MCPSectionDelta.anchor` — omitted for an anchorless create/delete-only section. */
  anchor?: string;
  kind: 'section' | 'preamble';
  /** Omitted for the preamble. */
  heading?: string;
  headingPath: string[];
  /** Present IFF the section was purely moved. */
  moved?: true;
  /**
   * Length of this section's heavy-mode `content` in characters, without JSON
   * serialization overhead. 0 for a pure move.
   */
  size: number;
}

/**
 * 2.1.193 (M17 `t7d0uj8j`) — how `release_diff` carries an entity with
 * `op: 'update'`: `changes` (default) as `hunks`, `full` as both full states.
 * `create` / `delete` and a `rejected` row are the same in both views.
 */
export type EntityView = 'changes' | 'full';
export const ENTITY_VIEW_VALUES = ['changes', 'full'] as const;
export const DEFAULT_ENTITY_VIEW: EntityView = 'changes';

/**
 * 2.1.193 (M17 `t7d0uj8j`, dto `mcp-entity-delta`) — one hunk of the line
 * projection of an `update`: `path` locates the nearest field around its first
 * change (snapshot value path, e.g. `fields[3].type`), `content` carries the
 * lines with up to 3 lines of context and the changes in
 * `<before_change>` / `<after_change>` tags.
 */
export interface MCPEntityHunk {
  path: string;
  content: string;
}

export interface MCPEntityDelta {
  type: EntityTypeFilter;
  slug: string;
  name: string;
  op: 'create' | 'update' | 'delete';
  /**
   * 2.1.193 — `op: 'update'` in the default view `entityView: 'changes'` only
   * (never on a `rejected` row). Under the budget the list may be cut from the
   * end, and a single hunk at a line boundary (then `truncated: true`).
   */
  hunks?: MCPEntityHunk[];
  /**
   * Present for `op: 'delete'`; for `op: 'update'` only with `entityView: 'full'`
   * or on a `rejected` row. Omitted when this item degraded under the response
   * budget (then `truncated: true`).
   */
  before?: EntitySnapshot;
  /**
   * Present for `op: 'create'`; for `op: 'update'` only with `entityView: 'full'`
   * or on a `rejected` row. Omitted when this item degraded under the response
   * budget (then `truncated: true`).
   */
  after?: EntitySnapshot;
  /**
   * 0.2.40 — present IFF the item's payload is incomplete under the response
   * budget: `before`/`after` or `hunks` fell out, or (2.1.193) only part of
   * `hunks` came back.
   *
   * This is what separates "the entity changed, its payload did not fit" from
   * "the entity did not change" — the latter never appears in `entities[]` at
   * all. Without the marker the two are the same observation, and a brief built
   * on that observation would state a release did less than it did.
   *
   * A consumer may therefore NOT infer `op === 'update'` implies `before` and
   * `after`. Check `truncated` first.
   */
  truncated?: true;
  /**
   * 2.1.118 (M17 `87eua06x`, dto `mcp-entity-delta`) — present IFF the payload
   * upgrade chain refused a step for this entity's file on either side of the
   * window: the source version, the target version and the reason. The
   * snapshot of that side then carries the payload in the shape of the file.
   * A refused entity is never left out of `entities[]`.
   */
  rejected?: RejectedPayloadMarker;
}

export interface MCPPageDelta {
  /**
   * 0.2.102: the page's root — first half of the full key `<rootId>/<path>`. A
   * page's identity in history is the pair (rootId, path); `path` alone can
   * collide across roots. Present in both response modes, and the same pair is
   * the shape of an element of the `paths` filter.
   */
  rootId: string;
  /** Path relative to the page's root. */
  path: string;
  op: 'create' | 'update' | 'delete';
  /**
   * 2.1.5 — with exactly one entry in `paths`, windowed by `sectionOffset` /
   * `sectionLimit` (whole without them). A window past the end gives `[]`; the
   * count of all changed sections is the envelope's `total.sections`.
   */
  sections: MCPSectionDelta[];
  /** 2.1.5 — under the section window, present only in the window starting at `sectionOffset: 0`. */
  frontmatter?: { before?: Record<string, unknown>; after?: Record<string, unknown> };
  /** 2.1.5 — under the section window, present only in the window starting at `sectionOffset: 0`. */
  xmlRefs?: { before?: string[]; after?: string[] };
}

export interface MCPSectionDelta {
  /** 2.0.0 — `"section"`, or `"preamble"` for the text above the page's first heading. */
  kind: 'section' | 'preamble';
  /**
   * 2.0.0 — optional. Absent for a section whose heading carries no anchor
   * (then `heading` identifies it); `~preamble` for the preamble.
   */
  anchor?: string;
  /**
   * 2.0.0 — headings of the ancestors, outermost first, down to the direct
   * parent (side `to`; for a removed section side `from`). `[]` for a top-level
   * section and for the preamble. Subsections are their own deltas, so this is
   * how a delta says where it sits.
   */
  headingPath: string[];
  /**
   * Current heading sekcji (after-side dla create/update; before-side dla
   * delete; dla pure-move = current). Pominięte dla preambuły. 2.0.0: `content`
   * obejmuje wyłącznie ciało własne, więc zmiana samego nagłówka pojawia się na
   * początku `content` jako para `<before_change>` / `<after_change>` linii
   * nagłówka.
   */
  heading?: string;
  /**
   * 2.0.0 — raw markdown OWN BODY sekcji (podsekcje są osobnymi deltami) z inline tagami line-diff'u
   * (`<before_change>old</before_change>` przy linijkach usuniętych,
   * `<after_change>new</after_change>` przy dodanych; literalne wystąpienia
   * tych tagów w treści są escape'owane jako encje XML). Pomijane wyłącznie
   * dla pure-move'a; w pozostałych przypadkach obecne.
   *
   * 0.2.40 — pod presją budżetu odpowiedzi pole ZOSTAJE, ale jest ucięte
   * TEKSTOWO; sygnalizuje to `truncated`.
   */
  content?: string;
  /**
   * Ustawione iff pure move: anchor zmienił pozycję, treść identyczna
   * (po noise-stripping). Move + content change collapse'uje do zwykłego
   * update'u — `content` obecne z tagami, `moved` pominięte.
   */
  moved?: true;
  /**
   * 0.2.40 — present IFF `content` was cut TEXTUALLY by the response budget.
   * The line-diff is then incomplete; continue through the section window
   * (`paths` set to this page, `sectionOffset` at this section).
   *
   * Deliberately the OPPOSITE mechanism to `MCPEntityDelta.truncated`, and the
   * asymmetry follows the kind of payload rather than being an inconsistency: a
   * section body is text, and shorter text is still the same kind of data, so it
   * is cut and kept. An entity snapshot is a serialized record, and half of one
   * is not a smaller record — it is malformed data wearing the shape of a
   * record — so it is dropped whole instead.
   */
  truncated?: true;
}

export interface MCPSpecSnapshot {
  release: {
    id: number;
    name: string;
    description: string;
    created_by: string;
    created_at: string;
    /** 2.1.49: `{ id, tipSha }` on a release that accepted a shadow, otherwise `null`. */
    accepted_shadow: AcceptedShadow | null;
  };
  /**
   * Totals BEFORE limit/offset, AFTER include/entityTypes filters. Keys stay in
   * lock-step with `include`: `entities`/`pages` key omitted when its dimension
   * is excluded. Lets a paginating consumer know how many items exist in total.
   */
  total: { entities?: number; pages?: number };
  /**
   * 2.1.118 (dto `mcp-spec-snapshot`) — `rejected` is present IFF the payload
   * upgrade chain refused a step for this entity's file in the release; the row
   * is not skipped and `name` comes from the payload in the shape of the file.
   * Same shape and condition as `MCPEntityDelta.rejected`.
   */
  entities?: { type: string; slug: string; name: string; rejected?: RejectedPayloadMarker }[];
  pages?: { path: string }[];
  /**
   * 0.2.40 — present IFF a dimension was cut short by the response budget.
   * Points at `offset` / `limit`.
   *
   * There is deliberately NO per-item `truncated` here, unlike `MCPReleaseDiff`.
   * A row of this snapshot is already identity-only, so there is no heavy half
   * to shed: degradation can only ever be a narrower WINDOW, never a poorer row,
   * and a marker on an item would describe a loss that cannot happen. Absence of
   * a row here means "outside the window" — readable from `total` + `offset` —
   * not "unchanged", which is the diff's problem and the diff's marker.
   */
  truncationHint?: string;
}

/**
 * 2.1.118 (dto `release-presence`) — the payload of `release_show` with
 * `projection: "presence"` (REST: `view=presence`): do the pages, their
 * sections and the entities exist in the release, and how large are they — no
 * page content and no entity payload. An item named by the `paths` or `slugs`
 * filter but absent in the release is a row `exists: false`, not an error.
 * `size` is the UTF-8 byte length of the item's own content, without diff
 * markers. The `limit` / `offset` window cuts pages and entities independently,
 * under the same response budget as `MCPSpecSnapshot`.
 */
export interface ReleasePresence {
  /** The release meta, as in `MCPSpecSnapshot`. */
  release: MCPSpecSnapshot['release'];
  /** Rows after the filters, before the window, `exists: false` rows included. Keys in lock-step with `include`. */
  total: { entities?: number; pages?: number };
  /** Omitted when `include` has no 'pages'. */
  pages?: ReleasePresencePage[];
  /** Omitted when `include` has no 'entities'. */
  entities?: ReleasePresenceEntity[];
  /** Present IFF the response budget cut a window short; names the next `offset`. */
  truncationHint?: string;
}

/**
 * 2.1.118 (M64 `ygpbjnpf`, mcp-tool `code-tools-spec-project-release-show`) —
 * `spec_project_release_show` without `releaseName`: the spec project's CURRENT
 * state (its files on disk), so `release` is `null`; the rows have the same
 * shape as with a release, in either projection.
 */
export type CurrentStateSnapshot = Omit<MCPSpecSnapshot, 'release'> & { release: null };
export type CurrentStatePresence = Omit<ReleasePresence, 'release'> & { release: null };

/** A page row: `size` (the page file's UTF-8 bytes) and `sections` only with `exists: true`. */
export interface ReleasePresencePage {
  rootId: string;
  path: string;
  exists: boolean;
  size?: number;
  /** In document order; each section's `size` is its OWN body (subsections excluded). */
  sections?: ReleasePresenceSection[];
}

export interface ReleasePresenceSection {
  /** `null` for a heading without an anchor. */
  anchor: string | null;
  heading: string;
  level: number;
  size: number;
}

/** An entity row: `size` (the entity file's UTF-8 bytes) only with `exists: true`; a refused entity has `exists: true` and `rejected`. */
export interface ReleasePresenceEntity {
  type: string;
  slug: string;
  exists: boolean;
  size?: number;
  rejected?: RejectedPayloadMarker;
}

/** 2.1.118 — `release_show`'s projections: identification (default) or presence. */
export type ReleaseShowProjection = 'presence';

/**
 * 2.1.121 — `'files'` is a dimension of `release_diff` only: files have no
 * snapshot, so `release_show` keeps `pages` / `entities`.
 */
export type IncludeFilter = 'pages' | 'entities' | 'files';
/**
 * An entity type id. 0.2.11: `string`, not a five-literal union.
 *
 * The union was re-inlined verbatim in three places in this file, and every one
 * of them made a type the release layer had captured unrepresentable in the tool
 * output that reports on it.
 */
export type EntityTypeFilter = string;

export interface ProjectionOpts {
  include: IncludeFilter[];
  entityTypes?: EntityTypeFilter[];
  /**
   * 2.1.11 — `release_diff` only: narrows the entity dimension to these bare
   * slugs of the ONE type in `entityTypes` (the operation refuses any other
   * shape). Applied before `total` is counted.
   */
  slugs?: string[];
  /**
   * 2.1.118 — `release_show` only: the page keys `<rootId>/<relPath>` the
   * `paths` filter named; under the presence projection each one absent in the
   * release becomes a row `exists: false`.
   */
  paths?: string[];
}
