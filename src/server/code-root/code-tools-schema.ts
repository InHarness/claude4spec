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
  | 'ROOT_NOT_FOUND'
  | 'CODE_PATH_NOT_FOUND'
  | 'CODE_PATH_EXCLUDED'
  | 'CODE_FILE_BINARY'
  | 'GIT_REF_NOT_FOUND'
  | 'GIT_UNAVAILABLE'
  | 'SEARCH_BUDGET_EXCEEDED'
  | 'INVALID_ARGUMENT';

// --- list_code_tree ---------------------------------------------------------

// 2.1.169 (M62 `bo0doz5l`): the file operations address a file by `(rootId, path)`.

/** The `rootId` parameter of the file operations, verbatim from the records. */
const CODE_ROOT_ID = z.string().describe('Identifier of the code root, one of the ids in `<project_roots>`.');

export const LIST_CODE_TREE_DESCRIPTION =
  "List the entries of one directory in one code root of this project, read-only. The code roots and their directories are listed in `<project_roots>`. Paths are relative to the code root; excluded paths (`.git`, `node_modules`, `.claude4spec`, everything matched by the root's `.gitignore`) never appear. Use it to orient yourself before reading files. Returns entries sorted by path ascending, paginated with `total` and `hasMore`.";

export const LIST_CODE_TREE_INPUT_SCHEMA = {
  rootId: CODE_ROOT_ID,
  path: z.string().default('').describe('Directory relative to the code root; empty string means the top level of the root.'),
  limit: z.number().default(200).describe('Maximum number of entries to return.'),
  offset: z.number().default(0).describe('Number of entries to skip.'),
};

export const LIST_CODE_TREE_SUMMARY =
  'Wydaje jeden poziom katalogu korzenia kodu — pliki i podkatalogi bez ścieżek wykluczonych.';

export const LIST_CODE_TREE_ERROR_CODES = ['ROOT_NOT_FOUND', 'CODE_PATH_NOT_FOUND', 'CODE_PATH_EXCLUDED', 'INVALID_ARGUMENT'] as const;

// --- get_code_file ----------------------------------------------------------

export const GET_CODE_FILE_DESCRIPTION =
  "Read one text file in one code root of this project, by root and path, optionally as it is on another git ref. The code roots and their directories are listed in `<project_roots>`. Use `ref` to read a different branch, tag or commit WITHOUT switching anything. A file larger than the response budget is read in a line window: pass `startLine`/`endLine` and continue from `endLine + 1`. Binary files are refused. Returns the text with line numbers bounds and `totalLines`.";

export const GET_CODE_FILE_INPUT_SCHEMA = {
  rootId: CODE_ROOT_ID,
  path: z.string().describe('File path relative to the code root.'),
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
  'ROOT_NOT_FOUND',
  'CODE_PATH_NOT_FOUND',
  'CODE_PATH_EXCLUDED',
  'CODE_FILE_BINARY',
  'GIT_REF_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'INVALID_ARGUMENT',
] as const;

// --- search_code ------------------------------------------------------------

// 2.1.169 (M62 `56jbdmmg`, `m62l3ops`): search and the history reads take an
// optional `rootId` (blame a required one); without it the answer is grouped
// by code root, paths relative to the root, files outside every code root only
// counted.

export const SEARCH_CODE_DESCRIPTION =
  "Search the text files of this project's code roots with a regular expression, matched per line, case-sensitive. Pass `rootId` to search one code root (ids are in `<project_roots>`); omit it to search all of them. Narrow the scan with `pathPrefix`, which needs `rootId`. Use it to find where a symbol, string or route is defined or used. Returns matching lines grouped by code root, sorted by path, then line, paginated with `total` and `hasMore`.";

export const SEARCH_CODE_INPUT_SCHEMA = {
  pattern: z.string().describe('JavaScript regular expression body, matched against each line.'),
  rootId: z.string().optional().describe('Identifier of the code root to search; omitted means every code root.'),
  pathPrefix: z
    .string()
    .optional()
    .describe('Only files whose path, relative to the code root `rootId`, starts with this prefix are scanned. Requires `rootId`.'),
  limit: z.number().default(100).describe('Maximum number of matching lines to return.'),
  offset: z.number().default(0).describe('Number of matching lines to skip.'),
};

export const SEARCH_CODE_SUMMARY = 'Przeszukuje pliki tekstowe korzenia kodu wyrażeniem regularnym, linia po linii.';

export const SEARCH_CODE_ERROR_CODES = [
  'ROOT_NOT_FOUND',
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
  "List commits of this project's repository, newest first, optionally limited to a ref range and to one path in one code root. The repository is one for all code roots. Use it to find when and why a file changed. Returns commit summaries and `hasMore`; read one commit in full with `get_code_commit`.";

export const LIST_CODE_COMMITS_INPUT_SCHEMA = {
  range: z
    .string()
    .optional()
    .describe('A ref or a git range such as `main..feature`; omitted means the history of HEAD.'),
  rootId: z
    .string()
    .optional()
    .describe('Only commits touching this code root (an id from `<project_roots>`); omitted means the whole repository.'),
  path: z
    .string()
    .optional()
    .describe('Only commits touching this path, relative to the code root `rootId`. Requires `rootId`.'),
  limit: z.number().default(50).describe('Maximum number of commits to return.'),
};

export const LIST_CODE_COMMITS_SUMMARY =
  'Wydaje commity repozytorium projektu z zakresu refów, opcjonalnie dotykające jednej ścieżki.';

export const LIST_CODE_COMMITS_ERROR_CODES = [
  'ROOT_NOT_FOUND',
  'GIT_REF_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'CODE_PATH_EXCLUDED',
  'INVALID_ARGUMENT',
] as const;

// --- get_code_commit --------------------------------------------------------

export const GET_CODE_COMMIT_DESCRIPTION =
  "Read one commit of this project's repository by SHA: its message, parents, changed files grouped by code root and the text diff of those files, cut to the response budget. Files outside every code root are only counted. Use it after `list_code_commits` or `get_code_blame` pointed you at a commit.";

export const GET_CODE_COMMIT_INPUT_SCHEMA = {
  sha: z.string().describe('Full or abbreviated commit SHA.'),
};

export const GET_CODE_COMMIT_SUMMARY =
  'Wydaje jeden commit repozytorium projektu: wiadomość, rodziców, zmienione pliki i diff.';

export const GET_CODE_COMMIT_ERROR_CODES = ['GIT_REF_NOT_FOUND', 'GIT_UNAVAILABLE', 'INVALID_ARGUMENT'] as const;

// --- get_code_diff ----------------------------------------------------------

export const GET_CODE_DIFF_DESCRIPTION =
  "Show the text diff between two git refs of this project's repository, or between a ref and the working tree of the code roots, optionally limited to one code root or one path in it, cut to the response budget. Changed files come grouped by code root; files outside every code root are only counted. Use it to compare branches or releases of the code, or `from: \"HEAD\"` without `to` to see uncommitted changes, without switching anything.";

export const GET_CODE_DIFF_INPUT_SCHEMA = {
  from: z.string().describe('Base ref: branch, tag or commit SHA.'),
  to: z
    .string()
    .optional()
    .describe('Compared ref; omit to compare against the working tree of the code roots, untracked files included except those the root excludes.'),
  rootId: z
    .string()
    .optional()
    .describe('Only changes in this code root (an id from `<project_roots>`); omitted means every code root.'),
  path: z
    .string()
    .optional()
    .describe('Only changes under this path, relative to the code root `rootId`. Requires `rootId`.'),
};

export const GET_CODE_DIFF_SUMMARY =
  'Wydaje diff tekstowy między dwoma refami albo między refem a drzewem roboczym korzeni kodu, opcjonalnie dla jednej ścieżki.';

export const GET_CODE_DIFF_ERROR_CODES = [
  'ROOT_NOT_FOUND',
  'GIT_REF_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'CODE_PATH_EXCLUDED',
  'INVALID_ARGUMENT',
] as const;

// --- get_code_blame ---------------------------------------------------------

export const GET_CODE_BLAME_DESCRIPTION =
  'Show which commit last changed each line of a range of one file in one code root, on a given ref. The code roots and their directories are listed in `<project_roots>`. Use it to find the commit behind a specific piece of code, then read that commit with `get_code_commit`.';

export const GET_CODE_BLAME_INPUT_SCHEMA = {
  rootId: CODE_ROOT_ID,
  path: z.string().describe('File path relative to the code root.'),
  ref: z.string().default('HEAD').describe('Branch, tag or commit SHA to blame at.'),
  startLine: z.number().describe('First line of the range, 1-based.'),
  endLine: z.number().describe('Last line of the range, inclusive.'),
};

export const GET_CODE_BLAME_SUMMARY =
  'Wydaje dla zakresu linii pliku korzenia kodu commit, który ostatni zmienił każdą linię.';

export const GET_CODE_BLAME_ERROR_CODES = [
  'ROOT_NOT_FOUND',
  'CODE_PATH_NOT_FOUND',
  'CODE_PATH_EXCLUDED',
  'CODE_FILE_BINARY',
  'GIT_REF_NOT_FOUND',
  'GIT_UNAVAILABLE',
  'INVALID_ARGUMENT',
] as const;

// =============================================================================
// 2.1.95 (M64 `ygpbjnpf`) — the reads of the code project's agent over its
// declared specification projects, verbatim from the records, with the
// `podsumowanie` and `kodyBledow` of each `spec-operation` record. Rendered in
// `internal` by the same `code-tools` server; the owning core is
// `code-spec-projects/spec-project-reads.ts`.
//
// 2.1.121 (M64 `ygpbjnpf`): three reads — `get_spec_project_scope`,
// `spec_project_release_diff` and `spec_project_release_show` — and only over
// RELEASED states. Removed: `list_spec_project_briefs` and
// `get_spec_project_brief` (the module reads no briefs any more).
// =============================================================================

/**
 * 2.2.8 (M64 `ygpbjnpf`, M77 `n9aokqj2`): the text of the target parameter
 * `specProject` of the three reads — the call evaluates `releases:read` toward
 * it (`ACCESS_DENIED` without it); nothing is "declared" any more.
 */
export const SPEC_PROJECT_PARAM_DESCRIPTION = 'id of the spec project; this code project needs release access to it';

// --- get_spec_project_scope (2.1.121) ----------------------------------------
// mcp-tool `code-tools-get-spec-project-scope`, spec-operation `get-spec-project-scope`.

export const GET_SPEC_PROJECT_SCOPE_DESCRIPTION =
  "List the releases (newest first) and page roots of a declared spec project. Use it before `spec_project_release_diff` and `spec_project_release_show` to learn the release names you may pass there. With both `from` and `to`, each root carries `changedPages` — the number of pages changed in that window — and the answer carries `changedEntities` once. It never suggests a starting release and never tells how far an implementation has got. SPEC_PROJECT_UNAVAILABLE carries the project's status (`no-releases` included: the spec project has no release yet or has no pages). Follow `truncationHint` when a response comes back truncated. Read-only.";

export const GET_SPEC_PROJECT_SCOPE_INPUT_SCHEMA = {
  specProject: z.string().describe(SPEC_PROJECT_PARAM_DESCRIPTION),
  from: z
    .union([z.string(), z.null()])
    .optional()
    .describe(
      'Earlier release name of the window; `null` names the empty state. Pass together with `to` or not at all. `"current"` is refused with VALIDATION.',
    ),
  to: z
    .string()
    .optional()
    .describe('Later release name of the window. Pass together with `from` or not at all. `"current"` is refused with VALIDATION.'),
  limit: z.number().optional().describe("Window size over releases, as in the spec project's release list."),
  offset: z.number().optional().describe('Window offset over releases.'),
};

export const GET_SPEC_PROJECT_SCOPE_SUMMARY =
  "Zwraca release'y i korzenie stron zadeklarowanego projektu specyfikacji, z których wołający buduje okno briefu.";

export const GET_SPEC_PROJECT_SCOPE_ERROR_CODES = [
  'SPEC_PROJECT_UNAVAILABLE',
  'VALIDATION',
  'RELEASE_NOT_FOUND',
  'INVALID_PAGINATION',
  'INVALID_DIFF_RANGE',
  // 2.2.8 (M77 `3wkpfj2n`, brief §2.5): a spec project the relation does not
  // enable is the access evaluation's refusal, declared once in `error-codes.ts`.
  'ACCESS_DENIED',
] as const;

// --- spec_project_release_diff ---------------------------------------------
// 2.1.121 (M64 `ygpbjnpf`): released states only — `toReleaseName: "current"` is `VALIDATION`.

export const SPEC_PROJECT_RELEASE_DIFF_DESCRIPTION =
  "Compute the release delta of a declared spec project — between two of its releases, or from the empty state to a release. Release names come from `get_spec_project_scope`. `fromReleaseName: null` names the empty state: the delta from the beginning, every entry `op: 'create'`. Pass `roots` to narrow the pages dimension to some page roots; omit it for the whole release. RELEASE_NOT_FOUND means a release was deleted or renamed — say so in your answer. INVALID_ROOTS_FILTER means a root was renamed or is unknown: you may retry without `roots` and say the delta covers the whole release. Heavy mode carries changed section text and, for an entity with `op: 'update'`, `hunks` `{ path, content }` — its changed lines with context, `path` locating the first change; `create` carries `after`, `delete` `before`. `entityView: 'full'` gives the full `before`/`after` of an `update` instead; narrow to that entity with `entityTypes` + `slugs` first. Light mode (`summaryOnly: true`) returns the complete delta map with sizes. Probe light first and follow `truncationHint` when a response comes back truncated. Embeds are not expanded. Read-only.";

export const SPEC_PROJECT_RELEASE_DIFF_INPUT_SCHEMA = {
  specProject: z.string().describe(SPEC_PROJECT_PARAM_DESCRIPTION),
  fromReleaseName: z
    .union([z.string(), z.null()])
    .describe(
      'Earlier release name of the spec project. `null` names the empty state (initial delta, every entry op:create). `"current"` is not legal here.',
    ),
  toReleaseName: z
    .string()
    .describe('Later release name of the spec project. `"current"` is refused with VALIDATION.'),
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
    .describe('Light delta map: identifiers, op, and per page the changed-section count and size; complete, ignores windows and `entityView`.'),
  roots: z
    .array(z.string())
    .optional()
    .describe(
      'Page root ids to narrow the pages dimension. Omit for the whole release; an empty array or an unknown root is INVALID_ROOTS_FILTER. Not together with `paths`.',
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
  entityView: z
    .enum(['changes', 'full'])
    .optional()
    .describe(
      "How an entity with `op: 'update'` is carried. Default `'changes'`: `hunks` (changed lines with `path` and context), no `before`/`after`. `'full'`: the full `before` and `after`, no `hunks`. Does not affect `create`/`delete`. Any other value → VALIDATION, also with `summaryOnly: true`.",
    ),
};

export const SPEC_PROJECT_RELEASE_DIFF_SUMMARY = 'Delta wydań zadeklarowanego projektu specyfikacji.';

export const SPEC_PROJECT_RELEASE_DIFF_ERROR_CODES = [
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
  'ACCESS_DENIED',
] as const;

// --- spec_project_release_show (2.1.118) -------------------------------------
// M64 `ygpbjnpf`: mcp-tool `code-tools-spec-project-release-show`, spec-operation
// `spec-project-release-show`, verbatim from the records. 2.1.121: the release
// is required — no current-state branch any more.

export const SPEC_PROJECT_RELEASE_SHOW_DESCRIPTION =
  "Read the state of a declared spec project's pages and entities at one of its releases. Release names come from `get_spec_project_scope`. Use it to check that pages, sections and entities exist at a release, and how large they are, without reading their content: pass `projection: \"presence\"` with `paths` (full page keys `<rootId>/<relPath>`) and/or `slugs` (bare slugs of the ONE type in `entityTypes`). An item absent from the release is a row `exists: false`, not an error. An entity whose stored payload the upgrade chain refuses has `exists: true` and `rejected`. RELEASE_NOT_FOUND means the release was deleted or renamed — say so in your answer. Without `projection` the rows are identification only. Follow `truncationHint` when a response comes back truncated. Read-only.";

export const SPEC_PROJECT_RELEASE_SHOW_INPUT_SCHEMA = {
  specProject: z.string().describe(SPEC_PROJECT_PARAM_DESCRIPTION),
  releaseName: z
    .string()
    .describe(
      'Release name of the spec project. The literals `current` / `initial` / `null` name states, not releases → RELEASE_NOT_FOUND.',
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
      "Bare slugs of ONE type: requires exactly one element in `entityTypes`. Empty array or empty element is refused. A slug absent from the release yields a row `exists: false` with `projection: \"presence\"`.",
    ),
  paths: z
    .array(z.string())
    .optional()
    .describe(
      "Full page keys `<rootId>/<relPath>`, one page file each. Requires 'pages' in `include`. Empty array, an element without a root prefix or a root that is not a page root is refused. A key absent from the release yields a row `exists: false` with `projection: \"presence\"`.",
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
  'Stan stron i encji zadeklarowanego projektu specyfikacji w jednym wydaniu.';

export const SPEC_PROJECT_RELEASE_SHOW_ERROR_CODES = [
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
  'ACCESS_DENIED',
] as const;
