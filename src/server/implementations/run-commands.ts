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
 *    kebab-case), which is what the engine of this codebase freezes. 2.2.47:
 *    every command of the set carries its `params` (`[]` when it declares none).
 *  - **The run.** One command, by `id`, as registered, through the project
 *    command executor (M68 `0gigzc06`: the project directory, `sh -c`, the cut
 *    output). 2.2.47 (M68 `3jem3087`, `0gigzc06`, `ek6cb95o`, `nr8w64oi`):
 *    the caller's values are inserted by the executor as quoted words; a
 *    refusal before start (`INVALID_ARGUMENT`, `COMMAND_SHELL_UNAVAILABLE`) is
 *    a {@link RunCommandError} with the executor's code. The tool's fixed
 *    limit is gone: the effective limit is the command's `timeoutSeconds`,
 *    shortened to the caller's deadline (the turn deadline, M68 → M05) minus
 *    the executor's reserve; with no more than the reserve left the command
 *    does not start. The output is always retained for the calling thread, so
 *    the result always carries `executionId`.
 *  - **The abort.** The tool hands the executor the abort of the call: when the
 *    turn of the context agent is interrupted while the command runs (a Stop,
 *    the idle timer, a closed sub-thread, a stopped run — the transport closes
 *    and the in-flight handler is aborted), the executor kills the command's
 *    WHOLE process tree (`ac-przerwanie-tury-roli-w-trakcie-komend`).
 */
import {
  COMMAND_ID_RE,
  PROJECT_COMMAND_KINDS,
  copyProjectCommands,
  kebabCaseId,
  projectCommandsError,
  uniqueCommandId,
  type ProjectCommand,
  type ProjectCommandKind,
  type ProjectCommandParam,
} from '../../shared/project-commands.js';
import {
  executeProjectCommand,
  isProjectCommandRefusal,
  type ExecuteCommandOptions,
  type ProjectCommandResult,
} from '../project-commands/executor.js';
import type { RetainedOutputStore } from '../project-commands/output-store.js';
import { ParamValueError, type ParamValues } from '../project-commands/substitution.js';
import { runCommandTruncationHint } from './command-output.js';

/**
 * The time limit of a check read from the checks key without its own
 * `timeoutSeconds` (a bare command string, or an entry without one): ten
 * minutes. Not a limit of the agent tool — the tool runs every command to its
 * own `timeoutSeconds`, shortened only by the turn deadline (2.2.47).
 */
export const DEFAULT_CHECK_TIMEOUT_SECONDS = 600;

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

/** A command of the granted set: `params` always present (`[]` for a command without params). */
export type GrantedCommand = ProjectCommand & { params: ProjectCommandParam[] };

/** The answer of `run_command` (mcp-tool `implementation-tools-run-command`). */
export interface RunCommandResult {
  id: string;
  /** The executor's `run`: the string passed to `sh -c`, before shell expansion (M68 `ek6cb95o`). */
  run: string;
  exitCode: number | null;
  timedOut: boolean;
  timeoutCause: ProjectCommandResult['timeoutCause'];
  output: string;
  truncated: boolean;
  /** The line count of the whole output. */
  lines: number;
  durationMs: number;
  /** `true` exactly when `exitCode` is `0`. */
  passed: boolean;
  /**
   * The id of the retained output (M68 `nr8w64oi`): always present — the tool
   * always retains, a not-started execution included.
   */
  executionId: string;
  /**
   * 2.2.47 (C-RS2, M68 `nr8w64oi`): only when `output` was cut — the ready
   * `get_command_output` call over the retained output.
   */
  truncationHint?: string;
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
 * an empty or absent set is an empty list. Every command carries its
 * `params`, `[]` when it declares none (2.2.47).
 *
 * 2.2.8 (M66 `9n0avtp1`): a project without the subject `commands` freezes
 * an empty registry at start (`readCommands` of the project context), so its
 * run has no command set — an empty `commands` wins over the checks key.
 */
export function runCommandSet(settings: Record<string, unknown> | null | undefined): GrantedCommand[] {
  if (!settings) return [];
  const commands = settingsValue(settings, RUN_COMMANDS_SETTINGS_KEY);
  if (Array.isArray(commands)) {
    if (projectCommandsError(commands) === null) {
      return copyProjectCommands(commands as ProjectCommand[]).map((c) => ({ ...c, params: c.params ?? [] }));
    }
    // A set the registry's rule refuses as a whole still grants its well-formed entries.
    const taken = new Set<string>();
    return commands.flatMap((c): GrantedCommand[] => {
      if (c === null || typeof c !== 'object') return [];
      const o = c as Record<string, unknown>;
      if (typeof o.id !== 'string' || !COMMAND_ID_RE.test(o.id) || taken.has(o.id)) return [];
      if (!isKind(o.kind) || typeof o.run !== 'string' || !o.run.trim()) return [];
      if (typeof o.timeoutSeconds !== 'number' || !(o.timeoutSeconds > 0)) return [];
      let params: ProjectCommandParam[] = [];
      if (o.params !== undefined) {
        // An entry whose params the registry's rule refuses is not granted: its markers have no valid declaration.
        const probe = [{ id: o.id, kind: o.kind, run: o.run, timeoutSeconds: 1, params: o.params }];
        if (projectCommandsError(probe) !== null) return [];
        params = copyProjectCommands(probe as ProjectCommand[])[0]?.params ?? [];
      }
      taken.add(o.id);
      return [{ id: o.id, kind: o.kind, run: o.run, timeoutSeconds: o.timeoutSeconds, params }];
    });
  }
  const checks = settingsValue(settings, RUN_CHECKS_SETTINGS_KEY);
  if (!Array.isArray(checks)) return [];
  const taken = new Set<string>();
  return checks.flatMap((c): GrantedCommand[] => {
    if (typeof c === 'string' && c.trim()) {
      return [
        { id: uniqueCommandId(kebabCaseId(c), taken), kind: 'check', run: c, timeoutSeconds: DEFAULT_CHECK_TIMEOUT_SECONDS, params: [] },
      ];
    }
    if (c === null || typeof c !== 'object') return [];
    const o = c as Record<string, unknown>;
    if (typeof o.run !== 'string' || !o.run.trim()) return [];
    const name = typeof o.name === 'string' && o.name ? o.name : o.run;
    const timeoutSeconds =
      typeof o.timeoutSeconds === 'number' && o.timeoutSeconds > 0 ? o.timeoutSeconds : DEFAULT_CHECK_TIMEOUT_SECONDS;
    return [{ id: uniqueCommandId(kebabCaseId(name), taken), kind: 'check', run: o.run, timeoutSeconds, params: [] }];
  });
}

export interface RunGrantedCommandOptions {
  /** The project directory — the command's working directory. */
  cwd: string;
  /** The thread that runs the command: its output is retained for it (M68 `nr8w64oi`). */
  threadId: string;
  /** The caller's values of the command's params, by name (`run_command`'s `args`). */
  args?: ParamValues;
  /**
   * The caller's deadline, epoch ms — the turn deadline of the thread (M68 → M05).
   * Absent: no deadline is known, and the limit is the command's `timeoutSeconds`.
   */
  deadline?: number;
  /** The abort of the call: aborting it kills the command's whole process tree. */
  signal?: AbortSignal;
  /** Passed to the executor. */
  env?: ExecuteCommandOptions['env'];
  /** The clock the deadline is measured against; tests inject it. Passed to the executor. */
  now?: ExecuteCommandOptions['now'];
  /** Whether POSIX `sh` is available; tests inject it. Passed to the executor. */
  shAvailable?: ExecuteCommandOptions['shAvailable'];
  /** The retained output store; tests pass their own. Default the process's store. */
  store?: RetainedOutputStore;
}

/**
 * Runs the command `id` of the granted set with the caller's values. Refuses
 * an `id` outside the set with {@link COMMAND_NOT_AVAILABLE}, and passes on
 * the executor's refusals before start (`INVALID_ARGUMENT`,
 * `COMMAND_SHELL_UNAVAILABLE`) as a {@link RunCommandError} with their code;
 * otherwise never rejects: the executor resolves every run, a killed or a
 * not-started one with `exitCode: null`.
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
  let result: ProjectCommandResult;
  try {
    result = await executeProjectCommand(
      { run: command.run, timeoutSeconds: command.timeoutSeconds, ...(command.params ? { params: command.params } : {}) },
      {
        cwd: opts.cwd,
        ...(opts.args !== undefined ? { args: opts.args } : {}),
        ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.env ? { env: opts.env } : {}),
        ...(opts.now ? { now: opts.now } : {}),
        ...(opts.shAvailable ? { shAvailable: opts.shAvailable } : {}),
        retain: { threadId: opts.threadId, commandId: command.id, ...(opts.store ? { store: opts.store } : {}) },
      },
    );
  } catch (err) {
    if (err instanceof ParamValueError) {
      throw new RunCommandError(err.code, err.message, `call list_commands for the parameters of '${command.id}'`, { param: err.param });
    }
    if (isProjectCommandRefusal(err)) throw new RunCommandError(err.code, err.message);
    throw err;
  }
  // Always present: the executor assigns an id to every retained execution, a not-started one included.
  const executionId = result.executionId ?? '';
  return {
    id: command.id,
    run: result.run,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    timeoutCause: result.timeoutCause,
    output: result.output,
    truncated: result.truncated,
    lines: result.lines,
    durationMs: result.durationMs,
    passed: result.exitCode === 0,
    executionId,
    // 2.2.47 (C-RS2): only when cut, the ready call that reads the rest.
    ...(result.truncated && executionId ? { truncationHint: runCommandTruncationHint(executionId, result.lines) } : {}),
  };
}
