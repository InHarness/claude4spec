/**
 * 2.1.122 — the command tools of `implementation-tools` (M65 `1zgve19j`,
 * mcp-tool `implementation-tools-list-commands`, `implementation-tools-run-command`):
 * the set of commands a `brief_implementation` thread may run and the run of
 * one of them.
 *
 *  - **The granted set.** The tools are granted the run's command set, frozen
 *    in the `settings` of the run file (M66 `vhzwphy5`), never the project's
 *    configuration file: a command added to the registry after the start does
 *    not reach the run. The set is the run's `commands` when the run froze the
 *    registry itself, else the check commands of the key
 *    `implementation.checks` (`kind: check`, `id` = the check's name in
 *    kebab-case), which is what the engine of this codebase freezes.
 *  - **The run.** One command, by `id`, exactly as registered, through the
 *    project command executor (M68 `0gigzc06`: the project directory, `sh -c`,
 *    the cut output), with the limit equal to the shorter of the command's
 *    `timeoutSeconds` and the tool's fixed limit
 *    ({@link RUN_COMMAND_TOOL_LIMIT_SECONDS}).
 *  - **The abort.** The tool hands the executor the abort of the call: when the
 *    turn of the context agent is interrupted while the command runs (a Stop,
 *    the idle timer, a closed sub-thread, a stopped run — the transport closes
 *    and the in-flight handler is aborted), the executor kills the command's
 *    WHOLE process tree (`ac-przerwanie-tury-roli-w-trakcie-komend`).
 */
import {
  COMMAND_ID_RE,
  PROJECT_COMMAND_KINDS,
  kebabCaseId,
  projectCommandsError,
  uniqueCommandId,
  type ProjectCommand,
  type ProjectCommandKind,
} from '../../shared/project-commands.js';
import { executeProjectCommand, type ExecuteCommandOptions } from '../project-commands/executor.js';

/**
 * ASSUMPTION:run-command-tool-limit — the record names "the tool's fixed
 * limit" (M68 `0gigzc06`) without a value at hand here; ten minutes, the
 * default the engine gives a check read without one.
 */
export const RUN_COMMAND_TOOL_LIMIT_SECONDS = 600;

/** The key of the run's `settings` holding the frozen command registry. */
export const RUN_COMMANDS_SETTINGS_KEY = 'commands';
/** The key of the run's `settings` holding the checks (the `Checki` key of `brief-implementation`). */
export const RUN_CHECKS_SETTINGS_KEY = 'implementation.checks';

/**
 * 2.2.8 (spec-operation `run-command`, M68 `vojvlrvo`) — the refusal of an `id`
 * outside the granted set, with the ids of the set in the refusal. A command
 * whose program the shell does not find is no refusal: it is the result's
 * `exitCode` 127.
 */
export const COMMAND_NOT_AVAILABLE = 'COMMAND_NOT_AVAILABLE';

export class RunCommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RunCommandError';
  }
}

/** The answer of `run_command` (mcp-tool `implementation-tools-run-command`). */
export interface RunCommandResult {
  id: string;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  truncated: boolean;
  durationMs: number;
  /** `true` exactly when `exitCode` is `0`. */
  passed: boolean;
}

/** A value read from `settings` by a key with dots: the flat key (`'implementation.checks'`) first, then nested. */
function settingsValue(settings: Record<string, unknown>, key: string): unknown {
  if (key in settings) return settings[key];
  let cur: unknown = settings;
  for (const seg of key.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

const isKind = (k: unknown): k is ProjectCommandKind =>
  typeof k === 'string' && (PROJECT_COMMAND_KINDS as readonly string[]).includes(k);

/**
 * The command set granted to the tools: the run's own, from the `settings` of
 * its run file, in registry order. Entries that are not commands are skipped;
 * an empty or absent set is an empty list.
 *
 * 2.2.8 (M66 `9n0avtp1`): a project without the subject `commands` freezes
 * an empty registry at start (`readCommands` of the project context), so its
 * run has no command set — an empty `commands` wins over the checks key.
 */
export function runCommandSet(settings: Record<string, unknown> | null | undefined): ProjectCommand[] {
  if (!settings) return [];
  const commands = settingsValue(settings, RUN_COMMANDS_SETTINGS_KEY);
  if (Array.isArray(commands)) {
    if (projectCommandsError(commands) === null) {
      return (commands as ProjectCommand[]).map((c) => ({ id: c.id, kind: c.kind, run: c.run, timeoutSeconds: c.timeoutSeconds }));
    }
    // A set the registry's rule refuses as a whole still grants its well-formed entries.
    const taken = new Set<string>();
    return commands.flatMap((c): ProjectCommand[] => {
      if (c === null || typeof c !== 'object') return [];
      const o = c as Record<string, unknown>;
      if (typeof o.id !== 'string' || !COMMAND_ID_RE.test(o.id) || taken.has(o.id)) return [];
      if (!isKind(o.kind) || typeof o.run !== 'string' || !o.run.trim()) return [];
      if (typeof o.timeoutSeconds !== 'number' || !(o.timeoutSeconds > 0)) return [];
      taken.add(o.id);
      return [{ id: o.id, kind: o.kind, run: o.run, timeoutSeconds: o.timeoutSeconds }];
    });
  }
  const checks = settingsValue(settings, RUN_CHECKS_SETTINGS_KEY);
  if (!Array.isArray(checks)) return [];
  const taken = new Set<string>();
  return checks.flatMap((c): ProjectCommand[] => {
    if (typeof c === 'string' && c.trim()) {
      return [{ id: uniqueCommandId(kebabCaseId(c), taken), kind: 'check', run: c, timeoutSeconds: RUN_COMMAND_TOOL_LIMIT_SECONDS }];
    }
    if (c === null || typeof c !== 'object') return [];
    const o = c as Record<string, unknown>;
    if (typeof o.run !== 'string' || !o.run.trim()) return [];
    const name = typeof o.name === 'string' && o.name ? o.name : o.run;
    const timeoutSeconds =
      typeof o.timeoutSeconds === 'number' && o.timeoutSeconds > 0 ? o.timeoutSeconds : RUN_COMMAND_TOOL_LIMIT_SECONDS;
    return [{ id: uniqueCommandId(kebabCaseId(name), taken), kind: 'check', run: o.run, timeoutSeconds }];
  });
}

export interface RunGrantedCommandOptions {
  /** The project directory — the command's working directory. */
  cwd: string;
  /** The abort of the call: aborting it kills the command's whole process tree. */
  signal?: AbortSignal;
  /** The tool's fixed limit; tests pass a small one. Default {@link RUN_COMMAND_TOOL_LIMIT_SECONDS}. */
  toolLimitSeconds?: number;
  /** Passed to the executor. */
  outputLimit?: number;
  env?: ExecuteCommandOptions['env'];
}

/**
 * Runs the command `id` of the granted set, exactly as registered. Refuses an
 * `id` outside the set with {@link COMMAND_NOT_AVAILABLE}; otherwise never
 * rejects: the executor resolves every run, a killed one with `exitCode: null`.
 */
export async function runGrantedCommand(
  commands: readonly ProjectCommand[],
  id: string,
  opts: RunGrantedCommandOptions,
): Promise<RunCommandResult> {
  const command = commands.find((c) => c.id === id);
  if (!command) {
    const ids = commands.map((c) => c.id);
    throw new RunCommandError(
      COMMAND_NOT_AVAILABLE,
      `command '${id}' is not in this run's command set`,
      ids.length > 0 ? 'call list_commands and pass one of its ids' : 'this run has no commands to run',
      { ids },
    );
  }
  const toolLimit = opts.toolLimitSeconds ?? RUN_COMMAND_TOOL_LIMIT_SECONDS;
  const result = await executeProjectCommand(
    { run: command.run, timeoutSeconds: Math.min(command.timeoutSeconds, toolLimit) },
    {
      cwd: opts.cwd,
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.outputLimit !== undefined ? { outputLimit: opts.outputLimit } : {}),
      ...(opts.env ? { env: opts.env } : {}),
    },
  );
  return {
    id: command.id,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    output: result.output,
    truncated: result.truncated,
    durationMs: result.durationMs,
    passed: result.exitCode === 0,
  };
}
