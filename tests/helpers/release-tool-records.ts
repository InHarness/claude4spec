/**
 * 2.1.26 — the `mcp-tool` records of the M17 release tools (`release-tools`
 * server: `release_create`, `release_list`, `release_show`, `release_diff`,
 * `release_update`), as the specification states them at release 2.1.26
 * (2.1.125: `release_update` without `assignUnreleased`, `release_diff`'s
 * `current` is the working tree since the latest release; 2.2.47:
 * `release_create` reports `gitPush` in a dispatched thread): name,
 * server, the description the model reads and the declared parameters (every
 * hint of these five records is empty — the server declares none). Copied from
 * the records, not from the code — the tests that read this file hold the
 * registered tools against it through the shared `expectToolMatchesToolRecord`
 * of `write-tool-records.ts`, and resolve a `spec-operation` record's
 * `narzedzia` to `<server>.<tool>` through it.
 */

import type { WriteToolRecord } from './write-tool-records.js';

export const RELEASE_TOOL_RECORDS: Record<string, WriteToolRecord> = {
  "release-tools-release-create": {
    server: "release-tools",
    name: "release_create",
    description:
      "Create a named release (snapshot of current spec state). Assigns release_id to all unreleased entity_version + file_version rows in one transaction. Always manual — there are no auto-triggers. Call it only after the person's explicit consent to releasing this project — given in this thread after your last change, or quoted in the instruction that dispatched this thread. When the consent names a name and a description, use them; when it does not, you set both yourself. The description covers everything unreleased in the project (`release_diff` from the latest release to `current`), not only this conversation; when the project has no release yet, it covers the whole current content. When the unreleased change is empty, do not call this tool and answer \"nothing to release\". After a refusal of the name or the description (e.g. RELEASE_NAME_CONFLICT, RELEASE_SLUG_CONFLICT, RELEASE_NAME_RESERVED, RELEASE_DESCRIPTION_TOO_LONG), you may change values you set yourself without new consent; a name or description named in the consent needs a new question. Hints for the name and the description in the dispatching instruction (e.g. a semver class or a code version) are input you take into account, not consent to a specific name or description, so they do not bind you like values the person accepted. In a dispatched thread, answer with the release name, the description, `countBreakdown`, `gitSync` when its status is not `committed`, `gitPush` when its status is neither `pushed` nor `nothing-to-push`, and in a project with pages the number of `check_consistency` issues of level `error`. Both name (UNIQUE) and description (non-empty) are required. On RELEASE_WORKFLOW_RUNNING do not retry: while a workflow run holds the repository's loop lock (running, or about to start from the queue), a release can only be created by a human from the release dialog in the UI, so tell the user that instead.",
    params: [
      { name: "name", type: "string", required: true, description:
          "Release name, must be unique. e.g. \"v1.0.0\", \"pre-launch\". The release is addressed by this name everywhere. `current`, `initial` and `null` are reserved (they name states, not releases) → 400 RELEASE_NAME_RESERVED. When the consent does not name it, you set it yourself." },
      { name: "description", type: "string", required: true, description:
          "Non-empty statement of the intent of this release, at most 500 characters. It is the raw material a later change brief is written from, so make it say what the release is about. When the consent does not name it, you write it yourself, covering everything unreleased (the whole current content when there is no release yet)." },
    ],
  },
  "release-tools-release-list": {
    server: "release-tools",
    name: "release_list",
    description:
      "List releases newest-first (paginated). Returns `{ releases, total }` where `total` is the full count before limit/offset. Per release: id, name, description, createdBy, createdAt. The first entry is the newest release; address it (and any other) in the other release tools by its `name` — `id` is a technical key returned for reference only.",
    params: [
      { name: "limit", type: "number", required: false, description:
          "Window size. Default 5, no upper limit. Negative → 400 INVALID_PAGINATION." },
      { name: "offset", type: "number", required: false, description:
          "Window offset into the newest-first list. Default 0. Negative → 400 INVALID_PAGINATION." },
    ],
  },
  "release-tools-release-show": {
    server: "release-tools",
    name: "release_show",
    description:
      "Show a release's identification surface (release metadata + lists of entity slugs/page paths present at the release). Returns `MCPSpecSnapshot` — IDENTIFICATION only, not full entity/page data; with `projection: \"presence\"` it returns presence rows instead (sizes and section maps, still no content). To inspect the data, call `release_diff` (with this release as `to` and any earlier release — or `null` — as `from`). Addressed by release name only. The release state is read from git, so a fresh clone answers like any other install; a release whose file is not in the history of any ref outside the shadow space is refused with RELEASE_CONTENT_UNAVAILABLE. Filters: `include` (defaults to ['pages','entities']) trims the dimensions returned; `entityTypes` restricts entity types; `paths` narrows pages to full page keys and `slugs` narrows entities of exactly one type — both narrow what is read, not only the response. An item named by a filter but absent in the release is not an error: with `projection: \"presence\"` it comes back as a row `exists: false`, otherwise it has no row. Invalid filters are refused, never clamped: INVALID_PATHS_FILTER, INVALID_SLUGS_FILTER, CONFLICTING_FILTERS. An entity whose stored payload the upgrade chain refuses still comes back, marked `rejected`. Pages come only from page roots, so plans, briefs and patches never appear. RESPONSE BUDGET: a window cut short by the budget reports `truncationHint` naming the next `offset`; rows here carry no content, so degradation is always a narrower window and never a poorer row.",
    params: [
      { name: "releaseName", type: "string", required: true, description:
          "Release name — the only input identifier (a digit string is a name, never an id). The literals `current` / `initial` / `null` name states, not releases → 404 RELEASE_NOT_FOUND." },
      { name: "include", type: "enum(pages, entities)[]", required: false, description:
          "Filter dimensions. Default ['pages','entities']. Empty array → 400 INVALID_INCLUDE_FILTER." },
      { name: "entityTypes", type: "string[]", required: false, description:
          "Filter entity types. Default: every active entity type. Empty array → 400 INVALID_ENTITY_TYPES_FILTER. Passing this without 'entities' in `include` → 400 CONFLICTING_FILTERS." },
      { name: "paths", type: "string[]", required: false, description:
          "Narrow the PAGES dimension to single pages. Each element is a page's FULL key `<rootId>/<relPath>` and addresses exactly one page file — a directory prefix is not accepted. Same semantics as in `release_diff`: narrows what is read, not only the response. Rejected when `include` does not carry 'pages' (400 CONFLICTING_FILTERS). An empty array, an element without a root prefix, an unknown root id, or a root that is not a page root → 400 INVALID_PATHS_FILTER. A key absent in the release is not an error: with `projection: \"presence\"` it yields a row `exists: false`, otherwise no row." },
      { name: "slugs", type: "string[]", required: false, description:
          "Narrow the ENTITIES dimension to these bare slugs of ONE type — requires exactly one element in `entityTypes` and 'entities' in `include` (otherwise 400 CONFLICTING_FILTERS). Empty array or an empty element → 400 INVALID_SLUGS_FILTER. Same semantics as in `release_diff`: narrows what is read, not only the response. A slug absent in the release is not an error: with `projection: \"presence\"` it yields a row `exists: false`, otherwise no row." },
      { name: "projection", type: "enum(presence)", required: false, description:
          "`\"presence\"` returns presence rows instead of identification: per page `{ rootId, path, exists, size, sections[] }` with each section `{ anchor, heading, level, size }`, per entity `{ type, slug, exists, size, rejected? }`. No page content and no entity payload. `size` is the UTF-8 byte length of the item's own content, without diff markers; `size` and `sections` come only with `exists: true`. An entity whose stored payload the upgrade chain refuses has `exists: true` and `rejected: { fromVersion, toVersion, reason }`. Omitted: identification rows." },
      { name: "limit", type: "number", required: false, description:
          "Window size applied independently to entities[] and pages[]. Default 5, no upper limit. Negative → 400 INVALID_PAGINATION." },
      { name: "offset", type: "number", required: false, description:
          "Window offset applied independently to entities[] and pages[]. Default 0. Negative → 400 INVALID_PAGINATION." },
    ],
  },
  "release-tools-release-diff": {
    server: "release-tools",
    name: "release_diff",
    description:
      "Self-contained structured diff between two releases, or a release and the current unreleased state. Heavy mode (default): each changed page section as text with inline `<before_change>`/`<after_change>` markers; each entity with `op: 'update'` as `hunks` `{ path, content }` — changed lines of its serialized state, marked the same way, 3 lines of context, `path` locating the first change; `create` carries `after`, `delete` `before`. `entityView: 'full'` gives the full `before`/`after` of an `update` instead; narrow to it with `entityTypes` + `slugs` first. Compatibility: the default used to be full `before`/`after`; pass `entityView: 'full'` for that shape. An entity differing only in `createdAt`/`updatedAt` is not in the delta. Files of release roots with no structural diff come in `files` with a line diff, or both sizes if binary. The payload carries historical state: do not drill into current files or entities to explain a past change. `toReleaseName: \"current\"` diffs against the working tree (committed or not; not frozen). Light mode (`summaryOnly: true`) returns the complete delta MAP, deletions included, windows ignored: identity and `op` per entry, plus `sections` and `size` (changed-section characters) per page; with one `paths` entry also that page's section map with `size` per section. Pattern: probe with `summaryOnly`, partition by `size`, pull slices by `entityTypes`, `paths`, `limit`/`offset`. Read a large page with one `paths` entry and `sectionOffset`/`sectionLimit` (`sectionLimit: 1` reads section by section). `limit` (default 5) and `offset` window entities, pages and files independently; `total` counts after filters, before the window. `fromReleaseName: null` is the initial diff (all `op: 'create'`); `from === to` is empty. Plans, briefs and patches never appear. Read-only.",
    params: [
      { name: "fromReleaseName", type: "string | null", required: true, description:
          "Earlier release name (a digit string is a name, never an id). `null`, `\"null\"` and `\"initial\"` are equivalent and name the empty state (initial diff — all entries become op:create). `\"current\"` is not legal here → 400 INVALID_DIFF_RANGE." },
      { name: "toReleaseName", type: "string", required: true, description:
          "Later release name (a digit string is a name, never an id). The literal `\"current\"` compares against the working tree — committed and uncommitted work since the latest release — instead of a release; it is resolved before the name lookup and is a reserved release name, so it can never be shadowed by a real one. The empty state (`null` / `\"null\"` / `\"initial\"`) on the left together with `\"current\"` → 400 INVALID_DIFF_RANGE; `\"initial\"` / `\"null\"` here → 400 INVALID_DIFF_RANGE." },
      { name: "include", type: "enum(pages, entities, files)[]", required: false, description:
          "Filter dimensions. Default ['pages','entities','files']. 'files' covers files of release roots with no structural diff; without it they are neither read nor returned. Empty array → 400 INVALID_INCLUDE_FILTER." },
      { name: "entityTypes", type: "string[]", required: false, description:
          "Filter entity types. Default: every active entity type. Narrows what is read, not only the response: only these types' entity files are read. Empty array → 400 INVALID_ENTITY_TYPES_FILTER. Passing this without 'entities' in `include` → 400 CONFLICTING_FILTERS." },
      { name: "slugs", type: "string[]", required: false, description:
          "Narrow the ENTITIES dimension to these bare slugs of ONE type — requires exactly one element in `entityTypes` and 'entities' in `include` (otherwise 400 CONFLICTING_FILTERS). Empty array or an empty element → 400 INVALID_SLUGS_FILTER. Narrows what is read, not only the response: only these entity files are read. A slug unchanged (or absent) on both sides yields no entry and `total.entities: 0`, not an error. With `fromReleaseName: null` a present entity comes back as one `op: 'create'` entry whose `after` is its state in `to`. Does not touch the pages dimension, so it combines with `paths`." },
      { name: "summaryOnly", type: "boolean", required: false, description:
          "When true, return the light delta map — identifiers plus op, and per page `sections` (changed-section count) and `size` (their content length in characters); deletions included, no before/after/hunks/content. With exactly one element in `paths`, the page row also carries `sectionMap`: one row per changed section with its identity and `size`. The map is always complete and ignores limit/offset, the section window and `entityView`." },
      { name: "roots", type: "string[]", required: false, description:
          "Narrow the PAGES dimension to these page root ids (file_version.rootId). Default: every page root. Does not affect the entities or files dimensions. Empty array, an unknown root id, or an id that is not a page root (e.g. plans, briefs, patches, entities, releases, a code root) → 400 INVALID_ROOTS_FILTER (never silently skipped; the refusal lists the page roots). Mutually exclusive with `paths`." },
      { name: "paths", type: "string[]", required: false, description:
          "Narrow the PAGES dimension to single pages. Each element is a page's FULL key `<rootId>/<relPath>` and addresses exactly one page file — a directory prefix is not accepted. Mutually exclusive with `roots`, and rejected when `include` does not carry 'pages'. An empty array, an element without a root prefix, an unknown root id, or a root that is not a page root is rejected. Does not affect the entities or files dimensions. A well-formed key unchanged (or absent) on both sides is NOT an error — it yields no page entry and `total.pages: 0`. Errors: 400 INVALID_PATHS_FILTER, 400 CONFLICTING_FILTERS. Exactly one element enables the section window and, in light mode, the section map." },
      { name: "limit", type: "number", required: false, description:
          "Window size applied independently to entities[], pages[] and files[] (heavy mode only). Default 5, no upper limit. Negative → 400 INVALID_PAGINATION." },
      { name: "offset", type: "number", required: false, description:
          "Window offset applied independently to entities[], pages[] and files[]. Default 0. Beyond total → empty list + total. Negative → 400 INVALID_PAGINATION. In light mode (`summaryOnly: true`) this is the resume cursor for an identity map that does not fit in one response." },
      { name: "sectionOffset", type: "number", required: false, description:
          "Default 0. Start of the section window in the ONE page named by `paths`; positions count in the order `sections[]` comes back without a window. Requires exactly one element in `paths`, otherwise 400 CONFLICTING_FILTERS. Negative → 400 INVALID_PAGINATION. A window past the end returns an empty section list with `total.sections` present. The page's `frontmatter`/`xmlRefs` come only in the window starting at 0. Ignored with `summaryOnly: true`." },
      { name: "sectionLimit", type: "number", required: false, description:
          "Size of the section window. Default: every section from `sectionOffset` on. `1` reads the page section by section, usable by choice whatever the page size. Same conditions as `sectionOffset`." },
      { name: "entityView", type: "enum(changes, full)", required: false, description:
          "How an entity with `op: 'update'` is carried. Default `'changes'`: `hunks` (changed lines with `path` and context), no `before`/`after`. `'full'`: the full `before` and `after` snapshots, no `hunks`. Does not affect `op: 'create'`/`'delete'` nor a `rejected` row, which always carries `before`/`after`. Any other value → VALIDATION. Validated, then ignored, with `summaryOnly: true`." },
    ],
  },
  "release-tools-release-update": {
    server: "release-tools",
    name: "release_update",
    description:
      "Update the LATEST release only — older releases are frozen. Mutates name/description in-place. Call it only after the person's explicit consent, given in this thread or quoted in the instruction that dispatched it — either to the new name and description, or to a correction that leaves them to you; then you set them yourself, and the description covers the change of the release being corrected. 409 RELEASE_FROZEN if the release is not the latest on the release axis (latest created_at, tie by id). 409 RELEASE_NAME_CONFLICT on rename collision. 400 RELEASE_DESCRIPTION_TOO_LONG / RELEASE_DESCRIPTION_REQUIRED when a given description is over 500 characters or empty.",
    params: [
      { name: "releaseName", type: "string", required: true, description:
          "Name of the release to update — the only input identifier. A literal (`current` / `initial` / `null`) or an unknown name → 404 RELEASE_NOT_FOUND, checked before RELEASE_FROZEN." },
      { name: "name", type: "string", required: false, description:
          "New name (must be unique; `current`, `initial` and `null` are reserved → 400 RELEASE_NAME_RESERVED). Omit to leave unchanged." },
      { name: "description", type: "string", required: false, description:
          "New non-empty description of the release intent, at most 500 characters. Omit to leave unchanged." },
    ],
  },
};
