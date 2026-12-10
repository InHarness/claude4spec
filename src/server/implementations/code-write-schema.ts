import { z } from 'zod';

/**
 * 2.1.134 (M65 `g6kq8zug`, spec-operations `write-code-file`, `smart-replace`,
 * `move-code-file`, `delete-code-file`) — the wire contracts of the four code
 * write tools of `implementation-tools`, the `podsumowanie` of each record and
 * its `kodyBledow`. Shared by the catalog rows (`operations/core-operations.ts`)
 * and the `implementation-tools` server (`mcp/implementation-tools.ts`), so the
 * schema a row declares is the one the tool takes. Only `zod` is imported here:
 * the catalog must not pull the server's runtime.
 */

// --- write_code_file --------------------------------------------------------

export const WRITE_CODE_FILE_INPUT_SCHEMA = {
  path: z.string().describe('File path relative to the code root, or an absolute path inside it.'),
  content: z.string().describe('The full new text of the file.'),
  expectedHash: z
    .string()
    .optional()
    .describe(
      "The file's `hash` as you last read or wrote it. Required to overwrite an existing file; omit it only when creating a new one.",
    ),
};

export const WRITE_CODE_FILE_SUMMARY = 'Tworzy albo nadpisuje w całości jeden plik tekstowy korzenia kodu.';

export const WRITE_CODE_FILE_ERROR_CODES = ['CODE_PATH_EXCLUDED', 'HASH_REQUIRED', 'HASH_MISMATCH', 'CODE_FILE_BINARY'] as const;

// --- smart_replace ----------------------------------------------------------

export const SMART_REPLACE_INPUT_SCHEMA = {
  path: z.string().describe('File path relative to the code root, or an absolute path inside it. The file must exist.'),
  textEdits: z
    .array(
      z.object({
        find: z.string(),
        replaceWith: z.string(),
        expectedMatches: z.union([z.number().int().min(1), z.literal('all')]).optional(),
      }),
    )
    .describe(
      'Edits as `{ find, replaceWith, expectedMatches? }`. `find` is text copied from the file; `replaceWith` replaces every hit; `expectedMatches` is a number or "all" and defaults to 1. Edits must not overlap.',
    ),
  match: z
    .enum(['smart', 'literal'])
    .default('smart')
    .describe('"smart" tries exact, then trailing-whitespace, then indentation matching; "literal" allows exact matching only.'),
  expectedHash: z
    .string()
    .optional()
    .describe("The file's `hash` as you last read or wrote it. Optional: `find` already checks the content."),
};

export const SMART_REPLACE_SUMMARY =
  'Zmienia część jednego pliku tekstowego korzenia kodu podmianami `find` → `replaceWith`, wszystkimi albo żadną.';

export const SMART_REPLACE_ERROR_CODES = [
  'CODE_PATH_EXCLUDED',
  'CODE_PATH_NOT_FOUND',
  'CODE_FILE_BINARY',
  'HASH_MISMATCH',
  'FIND_NOT_FOUND',
  'MATCH_COUNT_MISMATCH',
  'INVALID_ARGUMENT',
] as const;

// --- move_code_file ---------------------------------------------------------

export const MOVE_CODE_FILE_INPUT_SCHEMA = {
  from: z.string().describe('Current file path relative to the code root, or an absolute path inside it.'),
  to: z.string().describe('New file path relative to the code root, or an absolute path inside it.'),
};

export const MOVE_CODE_FILE_SUMMARY =
  'Przenosi albo zmienia nazwę jednego pliku korzenia kodu, tekstowego albo binarnego.';

export const MOVE_CODE_FILE_ERROR_CODES = ['CODE_PATH_EXCLUDED', 'CODE_PATH_NOT_FOUND', 'CODE_PATH_EXISTS'] as const;

// --- delete_code_file -------------------------------------------------------

export const DELETE_CODE_FILE_INPUT_SCHEMA = {
  path: z.string().describe('File path relative to the code root, or an absolute path inside it.'),
};

export const DELETE_CODE_FILE_SUMMARY = 'Usuwa jeden plik korzenia kodu, tekstowy albo binarny.';

export const DELETE_CODE_FILE_ERROR_CODES = ['CODE_PATH_EXCLUDED'] as const;
