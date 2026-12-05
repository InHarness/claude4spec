import { z } from 'zod';

/**
 * 2.1.89 (M62 `m62l3ops`) — the wire contracts of the eight `code-tools`
 * renderings (mcp-tool `code-tools-*`), verbatim from the records, and the
 * `podsumowanie` of each `spec-operation` record. Shared by the catalog rows
 * (`operations/core-operations.ts`) and the `code-tools` server
 * (`mcp/code-tools.ts`), so the schema a row declares is the one the tool takes.
 */

/** The server's name — the key it is mounted under. */
export const CODE_TOOLS_SERVER = 'code-tools';

/** Every error code a code-root operation may answer with (the union of the records' `kodyBledow`). */
export type CodeRootErrorCode =
  | 'CODE_PATH_NOT_FOUND'
  | 'CODE_PATH_EXCLUDED'
  | 'CODE_FILE_BINARY'
  | 'GIT_REF_NOT_FOUND'
  | 'GIT_UNAVAILABLE'
  | 'SEARCH_BUDGET_EXCEEDED'
  | 'INVALID_ARGUMENT';

// --- list_code_tree ---------------------------------------------------------

export const LIST_CODE_TREE_DESCRIPTION =
  "List the entries of one directory of this project's code, read-only. Paths are relative to the project directory; excluded paths (`.git`, `node_modules`, `.claude4spec`, everything matched by `.gitignore`) never appear. Use it to orient yourself before reading files. Returns entries sorted by path ascending, paginated with `total` and `hasMore`.";

export const LIST_CODE_TREE_INPUT_SCHEMA = {
  path: z.string().default('').describe('Directory relative to the project directory; empty string means the top level.'),
  limit: z.number().default(200).describe('Maximum number of entries to return.'),
  offset: z.number().default(0).describe('Number of entries to skip.'),
};

export const LIST_CODE_TREE_SUMMARY =
  'Wydaje jeden poziom katalogu korzenia kodu — pliki i podkatalogi bez ścieżek wykluczonych.';

export const LIST_CODE_TREE_ERROR_CODES = ['CODE_PATH_NOT_FOUND', 'CODE_PATH_EXCLUDED', 'INVALID_ARGUMENT'] as const;

// --- get_code_file ----------------------------------------------------------

export const GET_CODE_FILE_DESCRIPTION =
  "Read one text file of this project's code, by path, optionally as it is on another git ref. Use `ref` to read a different branch, tag or commit WITHOUT switching anything. A file larger than the response budget is read in a line window: pass `startLine`/`endLine` and continue from `endLine + 1`. Binary files are refused. Returns the text with line numbers bounds and `totalLines`.";

export const GET_CODE_FILE_INPUT_SCHEMA = {
  path: z.string().describe('File path relative to the project directory.'),
  ref: z
    .string()
    .optional()
    .describe('Branch, tag or commit SHA to read the file from; omitted means the working tree.'),
  startLine: z.number().default(1).describe('First line of the window, 1-based.'),
  endLine: z
    .number()
    .optional()
    .describe('Last line of the window, inclusive; omitted means as far as the budget allows.'),
};

export const GET_CODE_FILE_SUMMARY =
  'Wydaje okno linii jednego pliku tekstowego korzenia kodu, z drzewa roboczego albo z refa.';

export const GET_CODE_FILE_ERROR_CODES = [
  'CODE_PATH_NOT_FOUND',
  'CODE_PATH_EXCLUDED',
  'CODE_FILE_BINARY',
  'GIT_REF_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'INVALID_ARGUMENT',
] as const;

// --- search_code ------------------------------------------------------------

export const SEARCH_CODE_DESCRIPTION =
  "Search the text files of this project's code with a regular expression, matched per line, case-sensitive. Narrow the scan with `pathPrefix`. Use it to find where a symbol, string or route is defined or used. Returns matching lines sorted by path, then line, paginated with `total` and `hasMore`.";

export const SEARCH_CODE_INPUT_SCHEMA = {
  pattern: z.string().describe('JavaScript regular expression body, matched against each line.'),
  pathPrefix: z.string().optional().describe('Only files whose path starts with this prefix are scanned.'),
  limit: z.number().default(100).describe('Maximum number of matching lines to return.'),
  offset: z.number().default(0).describe('Number of matching lines to skip.'),
};

export const SEARCH_CODE_SUMMARY = 'Przeszukuje pliki tekstowe korzenia kodu wyrażeniem regularnym, linia po linii.';

export const SEARCH_CODE_ERROR_CODES = [
  'CODE_PATH_NOT_FOUND',
  'CODE_PATH_EXCLUDED',
  'SEARCH_BUDGET_EXCEEDED',
  'INVALID_ARGUMENT',
] as const;

// --- list_code_refs ---------------------------------------------------------

export const LIST_CODE_REFS_DESCRIPTION =
  "List the git refs of this project's repository: the current HEAD, local branches, remote branches and tags. Use it before reading another branch with a `ref` parameter. Reading a ref never switches the working tree.";

export const LIST_CODE_REFS_INPUT_SCHEMA = {};

export const LIST_CODE_REFS_SUMMARY = 'Wydaje refy repozytorium projektu: gałęzie lokalne i zdalne, tagi i HEAD.';

export const LIST_CODE_REFS_ERROR_CODES = ['GIT_UNAVAILABLE'] as const;

// --- list_code_commits ------------------------------------------------------

export const LIST_CODE_COMMITS_DESCRIPTION =
  "List commits of this project's repository, newest first, optionally limited to a ref range and to one path. Use it to find when and why a file changed. Returns commit summaries and `hasMore`; read one commit in full with `get_code_commit`.";

export const LIST_CODE_COMMITS_INPUT_SCHEMA = {
  range: z
    .string()
    .optional()
    .describe('A ref or a git range such as `main..feature`; omitted means the history of HEAD.'),
  path: z.string().optional().describe('Only commits touching this path, relative to the project directory.'),
  limit: z.number().default(50).describe('Maximum number of commits to return.'),
};

export const LIST_CODE_COMMITS_SUMMARY =
  'Wydaje commity repozytorium projektu z zakresu refów, opcjonalnie dotykające jednej ścieżki.';

export const LIST_CODE_COMMITS_ERROR_CODES = [
  'GIT_REF_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'CODE_PATH_EXCLUDED',
  'INVALID_ARGUMENT',
] as const;

// --- get_code_commit --------------------------------------------------------

export const GET_CODE_COMMIT_DESCRIPTION =
  "Read one commit of this project's repository by SHA: its message, parents, changed files and the text diff, cut to the response budget. Use it after `list_code_commits` or `get_code_blame` pointed you at a commit.";

export const GET_CODE_COMMIT_INPUT_SCHEMA = {
  sha: z.string().describe('Full or abbreviated commit SHA.'),
};

export const GET_CODE_COMMIT_SUMMARY =
  'Wydaje jeden commit repozytorium projektu: wiadomość, rodziców, zmienione pliki i diff.';

export const GET_CODE_COMMIT_ERROR_CODES = ['GIT_REF_NOT_FOUND', 'GIT_UNAVAILABLE', 'INVALID_ARGUMENT'] as const;

// --- get_code_diff ----------------------------------------------------------

export const GET_CODE_DIFF_DESCRIPTION =
  "Show the text diff between two git refs of this project's repository, optionally limited to one path, cut to the response budget. Use it to compare branches or releases of the code without switching anything.";

export const GET_CODE_DIFF_INPUT_SCHEMA = {
  from: z.string().describe('Base ref: branch, tag or commit SHA.'),
  to: z.string().describe('Compared ref: branch, tag or commit SHA.'),
  path: z.string().optional().describe('Only changes under this path, relative to the project directory.'),
};

export const GET_CODE_DIFF_SUMMARY =
  'Wydaje diff tekstowy między dwoma refami repozytorium projektu, opcjonalnie dla jednej ścieżki.';

export const GET_CODE_DIFF_ERROR_CODES = [
  'GIT_REF_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'CODE_PATH_EXCLUDED',
  'INVALID_ARGUMENT',
] as const;

// --- get_code_blame ---------------------------------------------------------

export const GET_CODE_BLAME_DESCRIPTION =
  'Show which commit last changed each line of a range of one file, on a given ref. Use it to find the commit behind a specific piece of code, then read that commit with `get_code_commit`.';

export const GET_CODE_BLAME_INPUT_SCHEMA = {
  path: z.string().describe('File path relative to the project directory.'),
  ref: z.string().default('HEAD').describe('Branch, tag or commit SHA to blame at.'),
  startLine: z.number().describe('First line of the range, 1-based.'),
  endLine: z.number().describe('Last line of the range, inclusive.'),
};

export const GET_CODE_BLAME_SUMMARY =
  'Wydaje dla zakresu linii pliku korzenia kodu commit, który ostatni zmienił każdą linię.';

export const GET_CODE_BLAME_ERROR_CODES = [
  'CODE_PATH_NOT_FOUND',
  'CODE_PATH_EXCLUDED',
  'CODE_FILE_BINARY',
  'GIT_REF_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'INVALID_ARGUMENT',
] as const;

// =============================================================================
// 2.1.95 (M64 `ygpbjnpf`) — the three reads of the code project's agent over its
// declared specification projects (mcp-tool `code-tools-list-spec-project-briefs`,
// `code-tools-get-spec-project-brief`, `code-tools-spec-project-release-diff`),
// verbatim from the records, with the `podsumowanie` and `kodyBledow` of each
// `spec-operation` record. Rendered in `internal` by the same `code-tools`
// server; the owning core is `code-spec-projects/spec-project-reads.ts`.
// =============================================================================

// --- list_spec_project_briefs ----------------------------------------------

export const LIST_SPEC_PROJECT_BRIEFS_DESCRIPTION =
  'List the briefs of the specification projects this code project declares, with the state of each. Start here: called without `specProject` it returns one group per declared spec project, in the order of the project\'s configuration — that is how you learn which spec projects exist and which of them you may read now. Start with `implemented: false` to see what is still to be implemented. A group of a spec project that is not confirmed on this machine, not in the workspace or not ready carries only `id`, `status` and `confirmed` — no name and no briefs; say so in your answer instead of guessing its content. Pass `specProject` to narrow to one spec project and page its briefs with `limit` / `offset`. Read a brief with `get_spec_project_brief` and its release delta with `spec_project_release_diff`.';

export const LIST_SPEC_PROJECT_BRIEFS_INPUT_SCHEMA = {
  specProject: z
    .string()
    .optional()
    .describe(
      '`id` of one spec project declared by this code project. Omit to get every declared spec project. An id outside the declared list is SPEC_PROJECT_NOT_DECLARED, with the declared ids in the hint.',
    ),
  implemented: z.boolean().optional().describe('Narrow to implemented (true) or pending (false) briefs. Omit for all.'),
  limit: z
    .number()
    .int()
    .optional()
    .describe(
      'Window size over the briefs of ONE spec project. Works only together with `specProject`; without it the call is refused with VALIDATION.',
    ),
  offset: z
    .number()
    .int()
    .optional()
    .describe(
      'Window offset over the briefs of ONE spec project. Works only together with `specProject`; without it the call is refused with VALIDATION.',
    ),
};

export const LIST_SPEC_PROJECT_BRIEFS_SUMMARY =
  'Lista briefów zadeklarowanych projektów specyfikacji bieżącego projektu kodu, ze stanem każdego z nich.';

export const LIST_SPEC_PROJECT_BRIEFS_ERROR_CODES = ['SPEC_PROJECT_NOT_DECLARED', 'VALIDATION'] as const;

// --- get_spec_project_brief ------------------------------------------------

export const GET_SPEC_PROJECT_BRIEF_DESCRIPTION =
  'Read one brief of a declared spec project confirmed on this machine — content, frontmatter and hash, exactly as written. Take `path` from `list_spec_project_briefs`. For a long brief, or when a response comes back truncated, read it in windows with `range`; a window starting past the end of the file is INVALID_ARGUMENT stating the file size. A brief whose `to_release` is set is self-contained. Its delta window is `from_release`, `to_release` and `roots` from the frontmatter — pass them to `spec_project_release_diff`. References and embeds in the content point into the spec project and are not expanded here; for anything beyond the brief and its delta, name the spec project and send the question there.';

export const GET_SPEC_PROJECT_BRIEF_INPUT_SCHEMA = {
  specProject: z
    .string()
    .describe('`id` of the declared spec project the brief belongs to, as `list_spec_project_briefs` returns it.'),
  path: z
    .string()
    .describe(
      "Path of the brief relative to the spec project's briefs root, as `list_spec_project_briefs` returns it, e.g. `0-2-12-to-0-2-13.md`.",
    ),
  range: z
    .object({ start: z.number(), end: z.number() })
    .optional()
    .describe(
      'Line window { start, end }, 1-based and inclusive. Use it to read a long brief in parts or to fetch the rest after a truncated response. A start past the end of the file is refused with the file size.',
    ),
};

export const GET_SPEC_PROJECT_BRIEF_SUMMARY =
  'Odczyt jednego briefu zadeklarowanego i potwierdzonego projektu specyfikacji.';

export const GET_SPEC_PROJECT_BRIEF_ERROR_CODES = [
  'SPEC_PROJECT_NOT_DECLARED',
  'SPEC_PROJECT_NOT_CONFIRMED',
  'SPEC_PROJECT_UNAVAILABLE',
  'BRIEF_NOT_FOUND',
  'BRIEF_INVALID_FRONTMATTER',
  'INVALID_ARGUMENT',
] as const;

// --- spec_project_release_diff ---------------------------------------------

export const SPEC_PROJECT_RELEASE_DIFF_DESCRIPTION =
  'Compute the release delta of a declared spec project confirmed on this machine — between two of its releases, or between a release and its live state. Use it to see what a brief asks of the code, taking the window from the brief\'s frontmatter. `from_release` → `fromReleaseName`; `from_release: null` (the project\'s first brief) → `fromReleaseName: null`: the delta from the beginning, every entry `op: \'create\'`. `to_release` → `toReleaseName`; `to_release: null` → `toReleaseName: "current"`: the delta then shows the live state, not the state at the time of the brief, later releases included — say that in your answer. Pass the brief\'s `roots` only when non-empty; a missing field or `[]` means the whole release, so omit the parameter. RELEASE_NOT_FOUND means the brief\'s window names a release that was deleted or renamed — say so in your answer. INVALID_ROOTS_FILTER with the brief\'s `roots` means a renamed root: you may retry without `roots` and say the delta covers the whole release. Heavy mode carries full `before`/`after` entity snapshots and changed section text; light mode (`summaryOnly: true`) returns the complete delta map with sizes. Probe light first and follow `truncationHint` when a response comes back truncated. Embeds are not expanded. Read-only.';

export const SPEC_PROJECT_RELEASE_DIFF_INPUT_SCHEMA = {
  specProject: z.string().describe('`id` of the declared spec project whose releases are compared.'),
  fromReleaseName: z
    .union([z.string(), z.null()])
    .describe(
      'Earlier release name of the spec project. `null` names the empty state (initial delta, every entry op:create). `"current"` is not legal here.',
    ),
  toReleaseName: z
    .string()
    .describe('Later release name of the spec project, or `"current"` for its live, not-yet-released state.'),
  include: z
    .array(z.enum(['pages', 'entities']))
    .optional()
    .describe("Dimensions. Default ['pages','entities']. Empty array is refused."),
  entityTypes: z
    .array(z.string())
    .optional()
    .describe("Entity types. Default: every active type. Requires 'entities' in `include`; empty array is refused."),
  slugs: z
    .array(z.string())
    .optional()
    .describe('Bare slugs of ONE type: requires exactly one element in `entityTypes`. Empty array or empty element is refused.'),
  summaryOnly: z
    .boolean()
    .optional()
    .describe('Light delta map: identifiers, op, and per page the changed-section count and size; complete, ignores windows.'),
  roots: z
    .array(z.string())
    .optional()
    .describe(
      "Page root ids to narrow the pages dimension. Pass the brief's `roots` only when non-empty; an empty array or an unknown root is INVALID_ROOTS_FILTER. Not together with `paths`.",
    ),
  paths: z
    .array(z.string())
    .optional()
    .describe(
      'Full page keys `<rootId>/<relPath>`. Exactly one element enables the section window and, in light mode, the section map. Not together with `roots`.',
    ),
  limit: z.number().optional().describe('Window size over entities and pages, independently. Default 5.'),
  offset: z
    .number()
    .optional()
    .describe('Window offset over entities and pages, independently. Default 0; in light mode the resume cursor of the map.'),
  sectionOffset: z.number().optional().describe('Start of the section window in the ONE page named by `paths`. Default 0.'),
  sectionLimit: z.number().optional().describe('Size of the section window; `1` reads the page section by section.'),
};

export const SPEC_PROJECT_RELEASE_DIFF_SUMMARY = 'Delta wydań zadeklarowanego i potwierdzonego projektu specyfikacji.';

export const SPEC_PROJECT_RELEASE_DIFF_ERROR_CODES = [
  'SPEC_PROJECT_NOT_DECLARED',
  'SPEC_PROJECT_NOT_CONFIRMED',
  'SPEC_PROJECT_UNAVAILABLE',
  'VALIDATION',
  'RELEASE_NOT_FOUND',
  'INVALID_INCLUDE_FILTER',
  'INVALID_ENTITY_TYPES_FILTER',
  'CONFLICTING_FILTERS',
  'INVALID_PAGINATION',
  'INVALID_DIFF_RANGE',
  'INVALID_PATHS_FILTER',
  'INVALID_ROOTS_FILTER',
  'INVALID_SLUGS_FILTER',
] as const;

// --- spec_project_release_show (2.1.118) -------------------------------------
// M64 `ygpbjnpf`: mcp-tool `code-tools-spec-project-release-show`, spec-operation
// `spec-project-release-show`, verbatim from the records.

export const SPEC_PROJECT_RELEASE_SHOW_DESCRIPTION =
  "Read the state of a declared spec project's pages and entities — at one of its releases, or in its current state when `releaseName` is omitted. Use it to check that the pages, sections and entities a brief points at exist, and how large they are, without reading their content: pass `projection: \"presence\"` with `paths` (full page keys `<rootId>/<relPath>`) and/or `slugs` (bare slugs of the ONE type in `entityTypes`). For a brief whose `to_release` is set, pass that release as `releaseName`; for a brief with `to_release: null`, omit `releaseName` — the answer is then the project's files on disk as its editor shows them, uncommitted edits included. An item absent from the state is a row `exists: false`, not an error. An entity whose stored payload the upgrade chain refuses has `exists: true` and `rejected` at a release, and `exists: false` in the current state. INDEX_STALE (only without `releaseName`) means the project's index is catching up: retry. RELEASE_NOT_FOUND means the release was deleted or renamed — say so in your answer. Without `projection` the rows are identification only. Follow `truncationHint` when a response comes back truncated. Read-only.";

export const SPEC_PROJECT_RELEASE_SHOW_INPUT_SCHEMA = {
  specProject: z.string().describe("`id` of the declared spec project whose state is read."),
  releaseName: z
    .string()
    .optional()
    .describe(
      "Release name of the spec project. Omit to read its current state — the files on disk, uncommitted edits included. The literals `current` / `initial` / `null` name states, not releases → RELEASE_NOT_FOUND.",
    ),
  include: z.array(z.enum(['pages', 'entities'])).optional().describe("Dimensions. Default ['pages','entities']. Empty array is refused."),
  entityTypes: z
    .array(z.string())
    .optional()
    .describe("Entity types. Default: every active type. Requires 'entities' in `include`; empty array is refused."),
  slugs: z
    .array(z.string())
    .optional()
    .describe(
      "Bare slugs of ONE type: requires exactly one element in `entityTypes`. Empty array or empty element is refused. A slug absent from the state yields a row `exists: false` with `projection: \"presence\"`.",
    ),
  paths: z
    .array(z.string())
    .optional()
    .describe(
      "Full page keys `<rootId>/<relPath>`, one page file each. Requires 'pages' in `include`. Empty array, an element without a root prefix or a root that is not a page root is refused. A key absent from the state yields a row `exists: false` with `projection: \"presence\"`.",
    ),
  projection: z
    .enum(['presence'])
    .optional()
    .describe(
      "`\"presence\"` returns presence rows: per page `{ rootId, path, exists, size, sections[] }` with each section `{ anchor, heading, level, size }`, per entity `{ type, slug, exists, size, rejected? }`. No page content and no entity payload. `size` is the UTF-8 byte length of the item's own content. Omitted: identification rows.",
    ),
  limit: z.number().optional().describe("Window size over entities and pages, independently. Default 5."),
  offset: z.number().optional().describe("Window offset over entities and pages, independently. Default 0."),
};

export const SPEC_PROJECT_RELEASE_SHOW_SUMMARY =
  "Stan stron i encji zadeklarowanego projektu specyfikacji w wydaniu albo w stanie bieżącym.";

export const SPEC_PROJECT_RELEASE_SHOW_ERROR_CODES = [
  'SPEC_PROJECT_NOT_DECLARED',
  'SPEC_PROJECT_UNAVAILABLE',
  'VALIDATION',
  'RELEASE_NOT_FOUND',
  'INVALID_INCLUDE_FILTER',
  'INVALID_ENTITY_TYPES_FILTER',
  'CONFLICTING_FILTERS',
  'INVALID_PAGINATION',
  'RELEASE_CONTENT_UNAVAILABLE',
  'INVALID_PATHS_FILTER',
  'INVALID_SLUGS_FILTER',
  'INDEX_STALE',
] as const;
