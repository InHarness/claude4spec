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
