/**
 * 2.2.47 — `get_command_output` (mcp-tool `implementation-tools-get-command-output`,
 * spec-operation `get-command-output`, M68 `nr8w64oi`): the read of a
 * command's retained output, and the `truncationHint` of a cut `run_command`
 * result that points at it.
 *
 *  - **Address.** The `executionId` of a `run_command` result, looked up among
 *    the outputs of the CALLING thread only (`RetainedOutputStore.read`). An
 *    id that was never kept, one evicted beyond the per-thread limit, one from
 *    before a server restart and another thread's id all give the same
 *    {@link COMMAND_OUTPUT_NOT_AVAILABLE}, shaped like `COMMAND_NOT_AVAILABLE`
 *    (message, hint, the ids this thread keeps): the refusal never reveals
 *    that another thread's output exists.
 *  - **Read.** Coupling M68 → M39 (`m68-requires-m39`): windows, hits,
 *    budget, `truncationHint` and the range refusals (`INVALID_ARGUMENT`) are
 *    the windowed text-read core's (`discovery/text-read.ts`, M39
 *    `scvc574d`). The file is immutable once the command ended, so there is
 *    no version guard (no `hash`) and no `stat` view.
 *  - **Result.** Header `executionId`, `id` (the command), `lines`, `chars`;
 *    then `windows[]` or `hits[]`; `truncated` always, `truncationHint` when
 *    true — the hints carry the ready arguments of the next call, the
 *    `executionId` included.
 */
import { isDiscoveryError } from '../discovery/errors.js';
import {
  readText,
  toolSpelling,
  type TextReadHit,
  type TextReadResult,
  type TextReadSpelling,
  type TextReadWindow,
  type TextWindowArg,
} from '../discovery/text-read.js';
import { retainedOutputStore, type RetainedOutputStore } from '../project-commands/output-store.js';
import { COMMAND_OUTPUT_NOT_AVAILABLE, GET_COMMAND_OUTPUT } from './command-output-schema.js';

export { COMMAND_OUTPUT_NOT_AVAILABLE, GET_COMMAND_OUTPUT } from './command-output-schema.js';

/** A refusal of `get_command_output`: {@link COMMAND_OUTPUT_NOT_AVAILABLE} or the core's `INVALID_ARGUMENT`. */
export class CommandOutputError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CommandOutputError';
  }
}

/** The input of `get_command_output`. */
export interface GetCommandOutputArgs {
  executionId: string;
  range?: TextWindowArg | TextWindowArg[];
  regex?: string;
  query?: string;
  limit?: number;
  offset?: number;
}

/** The answer of `get_command_output`: the header, then one view, then the truncation. */
export interface CommandOutputResult {
  executionId: string;
  /** The id of the command that produced the output. */
  id: string | null;
  lines: number;
  chars: number;
  windows?: TextReadWindow[];
  hits?: TextReadHit[];
  truncated: boolean;
  truncationHint?: string;
}

/**
 * The tool spelling of a ready `get_command_output` call: the `executionId`
 * first, then the core's parameters — so every hint carries the whole call.
 */
export function commandOutputSpelling(executionId: string): TextReadSpelling {
  return { call: (params) => toolSpelling.call([{ name: 'executionId', value: executionId }, ...params]) };
}

/**
 * The `truncationHint` of a cut `run_command` result (C-RS2): the ready
 * `get_command_output` call over the whole retained output, in the spelling
 * of the core's hints. Following it (and the hints of its answers) reads the
 * output to its end.
 */
export function runCommandTruncationHint(executionId: string, lines: number): string {
  const call = commandOutputSpelling(executionId).call([{ range: [{ start: 1, end: Math.max(1, lines) }] }]);
  return `output is a short excerpt of ${lines} lines — read the rest with ${GET_COMMAND_OUTPUT} { ${call} }`;
}

export interface ReadCommandOutputOptions {
  /** The retained output store; default the process's store. */
  store?: RetainedOutputStore;
  /** Response budget in characters; default the core's. Tests pass a small one. */
  budgetChars?: number;
}

function notAvailable(executionId: string, kept: string[]): CommandOutputError {
  return new CommandOutputError(
    COMMAND_OUTPUT_NOT_AVAILABLE,
    `command output '${executionId}' is not available in this thread`,
    kept.length > 0
      ? 'pass the executionId of a run_command result of this thread, or run the command again with run_command'
      : 'this thread keeps no command output; run the command again with run_command and pass the executionId of its result',
    { executionIds: kept },
  );
}

/**
 * Reads the retained output `args.executionId` of `threadId` through the
 * windowed text-read core. Throws {@link CommandOutputError}: the id is not
 * kept for this thread ({@link COMMAND_OUTPUT_NOT_AVAILABLE}), or the core
 * refused an argument (`INVALID_ARGUMENT`, message and hint kept).
 */
export function readCommandOutput(threadId: string, args: GetCommandOutputArgs, opts: ReadCommandOutputOptions = {}): CommandOutputResult {
  const store = opts.store ?? retainedOutputStore();
  const executionId = args.executionId;
  const output = executionId ? store.read(threadId, executionId) : null;
  if (!output) throw notAvailable(executionId, store.executionIds(threadId));
  const id = output.commandId;
  let read: TextReadResult<{ executionId: string; id: string | null }>;
  try {
    read = readText<{ executionId: string; id: string | null }>(
      output.text,
      {
        ...(args.range !== undefined ? { range: args.range } : {}),
        ...(args.regex !== undefined ? { regex: args.regex } : {}),
        ...(args.query !== undefined ? { query: args.query } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
        ...(args.offset !== undefined ? { offset: args.offset } : {}),
      },
      {
        subject: id ? `the output of command '${id}'` : `command output '${executionId}'`,
        operation: GET_COMMAND_OUTPUT,
        spelling: commandOutputSpelling(executionId),
        ...(opts.budgetChars !== undefined ? { budgetChars: opts.budgetChars } : {}),
        overlay: { header: { executionId, id } },
      },
    );
  } catch (err) {
    if (isDiscoveryError(err)) throw new CommandOutputError(err.code, err.message, err.hint);
    throw err;
  }
  const { header, windows, hits, truncated, truncationHint } = read;
  return {
    executionId: header.executionId,
    id: header.id,
    lines: header.lines,
    chars: header.chars,
    ...(windows ? { windows } : {}),
    ...(hits ? { hits } : {}),
    truncated,
    ...(truncationHint !== undefined ? { truncationHint } : {}),
  };
}
