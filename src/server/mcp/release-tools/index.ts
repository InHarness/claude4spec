/**
 * MCP server `release-tools` — exposes M17 release operations to agents
 * (chat, external MCP clients). Mirrors `m17mcpprj`: 5 tools — create, list,
 * show, diff, update. `release_restore` is intentionally absent (decyzja 9 +
 * `m17open01` open #3 — restore is human-initiated only).
 *
 * `release_diff` / `release_show` project the raw L2 shape (`RawDelta` /
 * `SpecSnapshot`) onto a self-contained MCP shape (`MCPReleaseDiff` /
 * `MCPSpecSnapshot`). The projection is what makes briefs interpretable after
 * HEAD advances beyond the release pair. 2.1.11: that payload belongs to the
 * OPERATION, not to this channel — REST with `view=operation` and the
 * `c4s release-*` commands return the same one; REST without `view` and the UI
 * keep consuming the raw L2 shape for render-time `line_diff`.
 *
 * 0.2.62: `release_diff` grew a second engine — `toReleaseName: "current"` diffs a
 * release against the live, unreleased state. It costs this server the property
 * that made its toolset safe to hand a subagent without thinking: "release-tools
 * are historical by definition" is no longer true of the WHOLE server, one branch
 * of one tool answers with the present. 2.1.121 (M45 `iqiwak31`): `diff-explore`
 * no longer holds this server at all — it reads the delta of a declared
 * specification through the M64 delta tools on `code-tools`, which know no current
 * state, so its "released versions only" guarantee rests on its toolset.
 */

import { createMcpServer, mcpTool, type CapturedMcpServer } from '../../plugin-runtime/index.js';
import { z } from 'zod';
import type { ReleaseService } from '../../services/release.js';
import type { GitService } from '../../services/git.js';
import type { WsEmitter } from '../../ws/project-emitter.js';
import { DomainError } from '../../services/tags.js';
import { MAX_RELEASE_DESCRIPTION_LENGTH, type Release } from '../../../shared/entities.js';
import type { Root } from '../../../shared/types.js';
import {
  DIFF_INCLUDE_VALUES,
  INCLUDE_VALUES,
  releaseDiffOperation,
  releaseListOperation,
  releaseShowOperation,
} from '../../services/release-operations.js';
import type {
  EntityTypeFilter,
  EntityView,
  IncludeFilter,
  MCPReleaseDiff,
  MCPSpecSnapshot,
  ReleasePresence,
  ReleaseShowProjection,
} from './types.js';
import { ENTITY_VIEW_VALUES } from './types.js';

// 2.1.11 — the window helpers moved with the operations; re-exported for callers
// that still import them from here.
export {
  refuseNonPageRoots,
  resolvePagination,
  resolveSectionWindow,
} from '../../services/release-operations.js';

export interface ReleaseToolsDeps {
  releaseService: ReleaseService;
  gitService: GitService;
  ws: WsEmitter;
  /**
   * 2.1.8: the project's PAGE roots (`kind: pages`) — the only roots a
   * `roots`/`paths` filter may name. Any other id (unknown, or a system root
   * such as `plans`/`entities`) is refused with this list.
   */
  roots: () => ReadonlyArray<Pick<Root, 'id'>>;
}

/*
 * 0.2.11: `ENTITY_TYPE_VALUES` (a closed five-value zod enum) is gone. It
 * rejected any other type at the MCP boundary, so a caller could not ask about a
 * design system, a diagram or a plugin type even once the release layer began
 * capturing them. `z.string()` now carries the argument; an unknown type is not
 * an error, it simply matches nothing, which is what a filter should do.
 *
 * 2.1.11: filter validation, windows, projection and the budget live in
 * `services/release-operations.ts`; the read tools below are thin calls into it,
 * the same functions the REST routes call with `view=operation`.
 */

/**
 * 2.1.47: the release shape of the writing MCP tools. Their mcp-tool records
 * (`release_create`, `release_update`) name the fields a release carries here —
 * `id`, `name`, `description`, `createdBy`, `createdAt` (plus what each tool
 * adds) — and `acceptedShadow` is not one of them, so they project it out.
 * 2.1.49: `release_list` is no longer among them — its rows carry
 * `acceptedShadow` (see `releaseList` below).
 */
function mcpRelease<T extends Release>(release: T): Omit<T, 'acceptedShadow'> {
  const { acceptedShadow: _acceptedShadow, ...rest } = release;
  return rest;
}

export function createReleaseToolsServer(deps: ReleaseToolsDeps): CapturedMcpServer {
  const ok = (payload: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  });
  const fail = (err: unknown) => {
    const code = err instanceof DomainError ? err.code : 'INTERNAL';
    const message = err instanceof Error ? err.message : String(err);
    const hint = err instanceof DomainError ? err.hint : undefined;
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({ error: message, code, ...(hint ? { hint } : {}) }),
        },
      ],
      isError: true,
    };
  };

  const releaseCreate = mcpTool(
    'release_create',
    'Create a named release (snapshot of current spec state). Assigns release_id to all unreleased entity_version + file_version rows in one transaction. Always manual — there are no auto-triggers. Call it only after the person\'s explicit consent to releasing this project — given in this thread after your last change, or quoted in the instruction that dispatched this thread. When the consent names a name and a description, use them; when it does not, you set both yourself. The description covers everything unreleased in the project (`release_diff` from the latest release to `current`), not only this conversation; when the project has no release yet, it covers the whole current content. When the unreleased change is empty, do not call this tool and answer "nothing to release". After a refusal of the name or the description (e.g. RELEASE_NAME_CONFLICT, RELEASE_SLUG_CONFLICT, RELEASE_NAME_RESERVED, RELEASE_DESCRIPTION_TOO_LONG), you may change values you set yourself without new consent; a name or description named in the consent needs a new question. Hints for the name and the description in the dispatching instruction (e.g. a semver class or a code version) are input you take into account, not consent to a specific name or description, so they do not bind you like values the person accepted. In a dispatched thread, answer with the release name, the description, `countBreakdown` and `gitSync` when its status is not `committed`, and in a project with pages the number of `check_consistency` issues of level `error`. Both name (UNIQUE) and description (non-empty) are required. On RELEASE_WORKFLOW_RUNNING do not retry: while a workflow run holds the repository\'s loop lock (running, or about to start from the queue), a release can only be created by a human from the release dialog in the UI, so tell the user that instead.',
    {
      name: z
        .string()
        .describe(
          'Release name, must be unique. e.g. "v1.0.0", "pre-launch". The release is addressed by this name everywhere. `current`, `initial` and `null` are reserved (they name states, not releases) → 400 RELEASE_NAME_RESERVED. When the consent does not name it, you set it yourself.',
        ),
      description: z
        .string()
        .describe(
          `Non-empty statement of the intent of this release, at most ${MAX_RELEASE_DESCRIPTION_LENGTH} characters. It is the raw material a later change brief is written from, so make it say what the release is about. When the consent does not name it, you write it yourself, covering everything unreleased (the whole current content when there is no release yet).`,
        ),
    },
    async (args) => {
      try {
        // 2.1.47 (M17 g4rsukyw): under the release mutex, from the transaction
        // to the end of the commit — waits while a shadow acceptance holds it.
        // 2.2.43 (M17 1gm93tt7): a taken loop lock of the repository (a run's
        // loop or a queue head in dequeue) refuses 409 RELEASE_WORKFLOW_RUNNING
        // first, before the mutex — always, this channel carries no consent.
        await deps.releaseService.assertNoWorkflowRunning();
        const { release, gitSync } = await deps.releaseService.withReleaseMutex(async () => {
          const created = deps.releaseService.createRelease(
            { name: String(args.name), description: String(args.description) },
            'agent',
          );
          deps.ws.broadcast({ kind: 'release:created', releaseId: created.id, name: created.name });
          // M28: agent-surface parity — same best-effort git commit as the HTTP
          // surface, with the outcome returned in `gitSync` (`null` when the
          // `commitOnRelease` gate did not let it through — no detected
          // repository, or detached/unborn HEAD; 2.1.111: no config switch).
          // 2.1.131: the commit lands on the current HEAD — `gitSync` carries
          // `status`, `sha?`, `branch?`, `message?`, `recovery?`, no `switched`. The
          // metadata file is written by `createRelease` whatever the
          // repository state.
          // ASSUMPTION:dev-0002 — no push here: the release_create record answers
          // `gitSync` only; push on release (`gitPush`) rides POST /api/releases.
          return { release: created, gitSync: await deps.gitService.commitOnRelease(created) };
        });
        return ok({ ...mcpRelease(release), gitSync });
      } catch (err) {
        return fail(err);
      }
    },
  );

  const releaseList = mcpTool(
    'release_list',
    'List releases newest-first (paginated). Returns `{ releases, total }` where `total` is the full count before limit/offset. Per release: id, name, description, createdBy, createdAt. The first entry is the newest release; address it (and any other) in the other release tools by its `name` — `id` is a technical key returned for reference only.',
    {
      limit: z
        .number()
        .optional()
        .describe('Window size. Default 5, no upper limit. Negative → 400 INVALID_PAGINATION.'),
      offset: z
        .number()
        .optional()
        .describe('Window offset into the newest-first list. Default 0. Negative → 400 INVALID_PAGINATION.'),
    },
    async (args) => {
      try {
        const { releases, total } = releaseListOperation(deps, {
          limit: args.limit as number | undefined,
          offset: args.offset as number | undefined,
        });
        // 2.1.49 (mcp-tool `release-tools-release-list`): the rows go out as the
        // operation returns them — the release service's row mapper already sets
        // `acceptedShadow` (`{ id, tipSha }` or `null`) on every row.
        return ok({ releases, total });
      } catch (err) {
        return fail(err);
      }
    },
  );

  const releaseShow = mcpTool(
    'release_show',
    "Show a release's identification surface (release metadata + lists of entity slugs/page paths present at the release). Returns `MCPSpecSnapshot` — IDENTIFICATION only, not full entity/page data; with `projection: \"presence\"` it returns presence rows instead (sizes and section maps, still no content). To inspect the data, call `release_diff` (with this release as `to` and any earlier release — or `null` — as `from`). Addressed by release name only. The release state is read from git, so a fresh clone answers like any other install; a release whose file is not in the history of any ref outside the shadow space is refused with RELEASE_CONTENT_UNAVAILABLE. Filters: `include` (defaults to ['pages','entities']) trims the dimensions returned; `entityTypes` restricts entity types; `paths` narrows pages to full page keys and `slugs` narrows entities of exactly one type — both narrow what is read, not only the response. An item named by a filter but absent in the release is not an error: with `projection: \"presence\"` it comes back as a row `exists: false`, otherwise it has no row. Invalid filters are refused, never clamped: INVALID_PATHS_FILTER, INVALID_SLUGS_FILTER, CONFLICTING_FILTERS. An entity whose stored payload the upgrade chain refuses still comes back, marked `rejected`. Pages come only from page roots, so plans, briefs and patches never appear. RESPONSE BUDGET: a window cut short by the budget reports `truncationHint` naming the next `offset`; rows here carry no content, so degradation is always a narrower window and never a poorer row.",
    {
      releaseName: z
        .string()
        .describe(
          "Release name — the only input identifier (a digit string is a name, never an id). The literals `current` / `initial` / `null` name states, not releases → 404 RELEASE_NOT_FOUND.",
        ),
      include: z
        .array(z.enum(INCLUDE_VALUES))
        .optional()
        .describe(
          "Filter dimensions. Default ['pages','entities']. Empty array → 400 INVALID_INCLUDE_FILTER.",
        ),
      entityTypes: z
        .array(z.string())
        .optional()
        .describe(
          "Filter entity types. Default: every active entity type. Empty array → 400 INVALID_ENTITY_TYPES_FILTER. Passing this without 'entities' in `include` → 400 CONFLICTING_FILTERS.",
        ),
      paths: z
        .array(z.string())
        .optional()
        .describe(
          "Narrow the PAGES dimension to single pages. Each element is a page's FULL key `<rootId>/<relPath>` and addresses exactly one page file — a directory prefix is not accepted. Same semantics as in `release_diff`: narrows what is read, not only the response. Rejected when `include` does not carry 'pages' (400 CONFLICTING_FILTERS). An empty array, an element without a root prefix, an unknown root id, or a root that is not a page root → 400 INVALID_PATHS_FILTER. A key absent in the release is not an error: with `projection: \"presence\"` it yields a row `exists: false`, otherwise no row.",
        ),
      slugs: z
        .array(z.string())
        .optional()
        .describe(
          "Narrow the ENTITIES dimension to these bare slugs of ONE type — requires exactly one element in `entityTypes` and 'entities' in `include` (otherwise 400 CONFLICTING_FILTERS). Empty array or an empty element → 400 INVALID_SLUGS_FILTER. Same semantics as in `release_diff`: narrows what is read, not only the response. A slug absent in the release is not an error: with `projection: \"presence\"` it yields a row `exists: false`, otherwise no row.",
        ),
      projection: z
        .enum(['presence'])
        .optional()
        .describe(
          "`\"presence\"` returns presence rows instead of identification: per page `{ rootId, path, exists, size, sections[] }` with each section `{ anchor, heading, level, size }`, per entity `{ type, slug, exists, size, rejected? }`. No page content and no entity payload. `size` is the UTF-8 byte length of the item's own content, without diff markers; `size` and `sections` come only with `exists: true`. An entity whose stored payload the upgrade chain refuses has `exists: true` and `rejected: { fromVersion, toVersion, reason }`. Omitted: identification rows.",
        ),
      limit: z
        .number()
        .optional()
        .describe(
          "Window size applied independently to entities[] and pages[]. Default 5, no upper limit. Negative → 400 INVALID_PAGINATION.",
        ),
      offset: z
        .number()
        .optional()
        .describe("Window offset applied independently to entities[] and pages[]. Default 0. Negative → 400 INVALID_PAGINATION."),
    },
    async (args) => {
      try {
        // 2.1.118: one operation, two projections — identification
        // (`MCPSpecSnapshot`) or presence (`ReleasePresence`).
        return ok(
          (await releaseShowOperation(deps, {
            releaseName: args.releaseName as string,
            include: args.include as IncludeFilter[] | undefined,
            entityTypes: args.entityTypes as EntityTypeFilter[] | undefined,
            paths: args.paths as string[] | undefined,
            slugs: args.slugs as string[] | undefined,
            projection: args.projection as ReleaseShowProjection | undefined,
            limit: args.limit as number | undefined,
            offset: args.offset as number | undefined,
          })) satisfies MCPSpecSnapshot | ReleasePresence,
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  const releaseDiff = mcpTool(
    'release_diff',
    "Self-contained structured diff between two releases, or a release and the current unreleased state. Heavy mode (default): each changed page section as text with inline `<before_change>`/`<after_change>` markers; each entity with `op: 'update'` as `hunks` `{ path, content }` — changed lines of its serialized state, marked the same way, 3 lines of context, `path` locating the first change; `create` carries `after`, `delete` `before`. `entityView: 'full'` gives the full `before`/`after` of an `update` instead; narrow to it with `entityTypes` + `slugs` first. Compatibility: the default used to be full `before`/`after`; pass `entityView: 'full'` for that shape. An entity differing only in `createdAt`/`updatedAt` is not in the delta. Files of release roots with no structural diff come in `files` with a line diff, or both sizes if binary. The payload carries historical state: do not drill into current files or entities to explain a past change. `toReleaseName: \"current\"` diffs against the working tree (committed or not; not frozen). Light mode (`summaryOnly: true`) returns the complete delta MAP, deletions included, windows ignored: identity and `op` per entry, plus `sections` and `size` (changed-section characters) per page; with one `paths` entry also that page's section map with `size` per section. Pattern: probe with `summaryOnly`, partition by `size`, pull slices by `entityTypes`, `paths`, `limit`/`offset`. Read a large page with one `paths` entry and `sectionOffset`/`sectionLimit` (`sectionLimit: 1` reads section by section). `limit` (default 5) and `offset` window entities, pages and files independently; `total` counts after filters, before the window. `fromReleaseName: null` is the initial diff (all `op: 'create'`); `from === to` is empty. Plans, briefs and patches never appear. Read-only.",
    {
      fromReleaseName: z
        .union([z.string(), z.null()])
        .describe(
          'Earlier release name (a digit string is a name, never an id). `null`, `"null"` and `"initial"` are equivalent and name the empty state (initial diff — all entries become op:create). `"current"` is not legal here → 400 INVALID_DIFF_RANGE.',
        ),
      toReleaseName: z
        .string()
        .describe(
          'Later release name (a digit string is a name, never an id). The literal `"current"` compares against the working tree — committed and uncommitted work since the latest release — instead of a release; it is resolved before the name lookup and is a reserved release name, so it can never be shadowed by a real one. The empty state (`null` / `"null"` / `"initial"`) on the left together with `"current"` → 400 INVALID_DIFF_RANGE; `"initial"` / `"null"` here → 400 INVALID_DIFF_RANGE.',
        ),
      include: z
        .array(z.enum(DIFF_INCLUDE_VALUES))
        .optional()
        .describe(
          "Filter dimensions. Default ['pages','entities','files']. 'files' covers files of release roots with no structural diff; without it they are neither read nor returned. Empty array → 400 INVALID_INCLUDE_FILTER.",
        ),
      entityTypes: z
        .array(z.string())
        .optional()
        .describe(
          "Filter entity types. Default: every active entity type. Narrows what is read, not only the response: only these types' entity files are read. Empty array → 400 INVALID_ENTITY_TYPES_FILTER. Passing this without 'entities' in `include` → 400 CONFLICTING_FILTERS.",
        ),
      slugs: z
        .array(z.string())
        .optional()
        .describe(
          "Narrow the ENTITIES dimension to these bare slugs of ONE type — requires exactly one element in `entityTypes` and 'entities' in `include` (otherwise 400 CONFLICTING_FILTERS). Empty array or an empty element → 400 INVALID_SLUGS_FILTER. Narrows what is read, not only the response: only these entity files are read. A slug unchanged (or absent) on both sides yields no entry and `total.entities: 0`, not an error. With `fromReleaseName: null` a present entity comes back as one `op: 'create'` entry whose `after` is its state in `to`. Does not touch the pages dimension, so it combines with `paths`.",
        ),
      summaryOnly: z
        .boolean()
        .optional()
        .describe(
          'When true, return the light delta map — identifiers plus op, and per page `sections` (changed-section count) and `size` (their content length in characters); deletions included, no before/after/hunks/content. With exactly one element in `paths`, the page row also carries `sectionMap`: one row per changed section with its identity and `size`. The map is always complete and ignores limit/offset, the section window and `entityView`.',
        ),
      roots: z
        .array(z.string())
        .optional()
        .describe(
          'Narrow the PAGES dimension to these page root ids (file_version.rootId). Default: every page root. Does not affect the entities or files dimensions. Empty array, an unknown root id, or an id that is not a page root (e.g. plans, briefs, patches, entities, releases, a code root) → 400 INVALID_ROOTS_FILTER (never silently skipped; the refusal lists the page roots). Mutually exclusive with `paths`.',
        ),
      paths: z
        .array(z.string())
        .optional()
        .describe(
          "Narrow the PAGES dimension to single pages. Each element is a page's FULL key `<rootId>/<relPath>` and addresses exactly one page file — a directory prefix is not accepted. Mutually exclusive with `roots`, and rejected when `include` does not carry 'pages'. An empty array, an element without a root prefix, an unknown root id, or a root that is not a page root is rejected. Does not affect the entities or files dimensions. A well-formed key unchanged (or absent) on both sides is NOT an error — it yields no page entry and `total.pages: 0`. Errors: 400 INVALID_PATHS_FILTER, 400 CONFLICTING_FILTERS. Exactly one element enables the section window and, in light mode, the section map.",
        ),
      limit: z
        .number()
        .optional()
        .describe(
          'Window size applied independently to entities[], pages[] and files[] (heavy mode only). Default 5, no upper limit. Negative → 400 INVALID_PAGINATION.',
        ),
      offset: z
        .number()
        .optional()
        .describe(
          'Window offset applied independently to entities[], pages[] and files[]. Default 0. Beyond total → empty list + total. Negative → 400 INVALID_PAGINATION. In light mode (`summaryOnly: true`) this is the resume cursor for an identity map that does not fit in one response.',
        ),
      sectionOffset: z
        .number()
        .optional()
        .describe(
          "Default 0. Start of the section window in the ONE page named by `paths`; positions count in the order `sections[]` comes back without a window. Requires exactly one element in `paths`, otherwise 400 CONFLICTING_FILTERS. Negative → 400 INVALID_PAGINATION. A window past the end returns an empty section list with `total.sections` present. The page's `frontmatter`/`xmlRefs` come only in the window starting at 0. Ignored with `summaryOnly: true`.",
        ),
      sectionLimit: z
        .number()
        .optional()
        .describe(
          'Size of the section window. Default: every section from `sectionOffset` on. `1` reads the page section by section, usable by choice whatever the page size. Same conditions as `sectionOffset`.',
        ),
      // The record's type; the operation still refuses any other value with
      // `VALIDATION` for a caller that reaches it past this schema.
      entityView: z
        .enum(ENTITY_VIEW_VALUES)
        .optional()
        .describe(
          "How an entity with `op: 'update'` is carried. Default `'changes'`: `hunks` (changed lines with `path` and context), no `before`/`after`. `'full'`: the full `before` and `after` snapshots, no `hunks`. Does not affect `op: 'create'`/`'delete'` nor a `rejected` row, which always carries `before`/`after`. Any other value → VALIDATION. Validated, then ignored, with `summaryOnly: true`.",
        ),
    },
    async (args) => {
      try {
        return ok(
          (await releaseDiffOperation(deps, {
            fromReleaseName: args.fromReleaseName as string | null,
            toReleaseName: args.toReleaseName as string,
            include: args.include as IncludeFilter[] | undefined,
            entityTypes: args.entityTypes as EntityTypeFilter[] | undefined,
            slugs: args.slugs as string[] | undefined,
            roots: args.roots as string[] | undefined,
            paths: args.paths as string[] | undefined,
            summaryOnly: args.summaryOnly as boolean | undefined,
            limit: args.limit as number | undefined,
            offset: args.offset as number | undefined,
            sectionOffset: args.sectionOffset as number | undefined,
            sectionLimit: args.sectionLimit as number | undefined,
            entityView: args.entityView as EntityView | undefined,
          })) satisfies MCPReleaseDiff,
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  const releaseUpdate = mcpTool(
    'release_update',
    `Update the LATEST release only — older releases are frozen. Mutates name/description in-place. Call it only after the person's explicit consent, given in this thread or quoted in the instruction that dispatched it — either to the new name and description, or to a correction that leaves them to you; then you set them yourself, and the description covers the change of the release being corrected. 409 RELEASE_FROZEN if the release is not the latest on the release axis (latest created_at, tie by id). 409 RELEASE_NAME_CONFLICT on rename collision. 400 RELEASE_DESCRIPTION_TOO_LONG / RELEASE_DESCRIPTION_REQUIRED when a given description is over ${MAX_RELEASE_DESCRIPTION_LENGTH} characters or empty.`,
    // A LOOSE object, not a bare shape: the SDK strips unknown keys from a bare
    // shape, so an `assignUnreleased` the agent sends would vanish before the
    // handler could refuse it with VALIDATION (2.1.125, M17 `6uqvirjb`). The
    // listed parameters stay the record's.
    z.object({
      releaseName: z
        .string()
        .describe(
          'Name of the release to update — the only input identifier. A literal (`current` / `initial` / `null`) or an unknown name → 404 RELEASE_NOT_FOUND, checked before RELEASE_FROZEN.',
        ),
      name: z
        .string()
        .optional()
        .describe(
          'New name (must be unique; `current`, `initial` and `null` are reserved → 400 RELEASE_NAME_RESERVED). Omit to leave unchanged.',
        ),
      description: z
        .string()
        .optional()
        .describe(
          `New non-empty description of the release intent, at most ${MAX_RELEASE_DESCRIPTION_LENGTH} characters. Omit to leave unchanged.`,
        ),
    }).loose() as unknown as Record<string, unknown>, // the SDK takes a ZodObject; the adapters type says raw shape
    async (args: Record<string, unknown>) => {
      try {
        // 2.1.125 (M17 `6uqvirjb`): work is never added to an existing release
        // — an `assignUnreleased` argument is refused with VALIDATION.
        if (Object.prototype.hasOwnProperty.call(args, 'assignUnreleased')) {
          throw new DomainError(
            'VALIDATION',
            'assignUnreleased is not accepted: work is never added to an existing release, it enters the next one',
          );
        }
        const release = await deps.releaseService.updateRelease({
          releaseName: args.releaseName as string,
          name: args.name as string | undefined,
          description: args.description as string | undefined,
        });
        deps.ws.broadcast({ kind: 'release:updated', releaseId: release.id, name: release.name });
        return ok(mcpRelease(release));
      } catch (err) {
        return fail(err);
      }
    },
  );

  return createMcpServer({
    name: 'release-tools',
    tools: [releaseCreate, releaseList, releaseShow, releaseDiff, releaseUpdate],
  });
}
