/**
 * 2.2.47 (mcp-tool `implementation-tools-get-command-output`, spec-operation
 * `get-command-output`, M68 `nr8w64oi`) — the wire text of
 * `implementation-tools.get_command_output`, shared by the tool and its
 * catalog row so the two cannot drift: the description, the six parameters
 * with the record's descriptions verbatim, the summary and the codes.
 *
 * The bounds of `range` are NOT in the schema: a bad window, an empty or too
 * long list and a bad `offset` are the `INVALID_ARGUMENT` of the M39 text-read
 * core (`discovery/text-read.ts`), not the transport's input-validation error.
 */
import { z } from 'zod';

/** The tool's name — the rendering `implementation-tools.get_command_output`. */
export const GET_COMMAND_OUTPUT = 'get_command_output';

/** The refusal of an `executionId` the calling thread does not keep (M68 `nr8w64oi`). */
export const COMMAND_OUTPUT_NOT_AVAILABLE = 'COMMAND_OUTPUT_NOT_AVAILABLE';

/** The record's description, verbatim. */
export const GET_COMMAND_OUTPUT_DESCRIPTION =
  'Read the full output of a command you ran with `run_command` in this thread. `run_command` returns only a short excerpt; when it was cut, its `truncationHint` gives the ready call to this tool. Pass the `executionId` from that result. Call it with `range` to read a window of lines, or with `regex` (or `query`) to find lines — every hit carries its line number, so you can read the window around it next. On truncation, call again with the arguments `truncationHint` gives. The output is kept for a limited number of recent runs and is gone after a server restart; an id from another thread is treated as unknown.';

/** The record's `podsumowanie`, verbatim. */
export const GET_COMMAND_OUTPUT_SUMMARY =
  'Doczytuje zachowane wyjście komendy uruchomionej w tym wątku oknami linii albo trafieniami wzorca.';

/** The record's `kodyBledow`, in its order. */
export const GET_COMMAND_OUTPUT_ERROR_CODES = [COMMAND_OUTPUT_NOT_AVAILABLE, 'INVALID_ARGUMENT'] as const;

const WINDOW = z.object({ start: z.number(), end: z.number(), offset: z.number().optional() });

/** The tool's input, in the record's order, each description verbatim. */
export const GET_COMMAND_OUTPUT_INPUT_SCHEMA = {
  executionId: z.string().describe('`executionId` from a `run_command` result of this thread.'),
  range: z
    .union([WINDOW, z.array(WINDOW)])
    .optional()
    .describe(
      'Scope: one window { start, end, offset? } or a list of windows, 1-based and inclusive, counted in lines of the output. Overlapping windows are merged. Take `offset` only from `truncationHint`. A start past the end of the output is refused with its line count.',
    ),
  regex: z
    .string()
    .optional()
    .describe(
      'Regular expression matched per line, case-insensitively; returns hits instead of content. A pattern that can only match across lines is refused.',
    ),
  query: z.string().optional().describe('Case-insensitive phrase; returns hits instead of content.'),
  limit: z.number().optional().describe('Page size of the hit list.'),
  offset: z.number().optional().describe('Position in the hit list; take the next one from `truncationHint`.'),
};
