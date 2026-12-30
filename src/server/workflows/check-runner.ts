import type { ImplementationCheck } from '../../shared/implementations.js';
import {
  COMMAND_NOT_FOUND_EXIT_CODE,
  COMMAND_OUTPUT_LIMIT,
  executeProjectCommand,
  isProjectCommandRefusal,
  type ExecuteCommandOptions,
  type ProjectCommandResult,
} from '../project-commands/executor.js';

/**
 * 2.1.109 — M65 `Domain > Pętla` (`ao0op0lo`): the runner of ONE check.
 * 2.1.115 — the M66 engine's (`wkck84tf`): moved here from the brief
 * implementation module, whose own loop is gone.
 * 2.1.117 — M66 `rj12047l`, `vig1wpm2`; M68 `0gigzc06`: the engine no longer
 * runs a check itself. Every check is executed by the project command
 * executor — the project directory, the time limit, the kill of the whole
 * process tree and the cut output are the executor's. A stop of the run only
 * aborts the running check; what the abort means for the command is the
 * executor's to decide.
 * 2.2.47 — M73 `kd2voqf2`, M68 `3jem3087`, `0gigzc06`: the check is the
 * frozen registry entry with its `params`. The runner passes NO values (the
 * executor inserts the defaults; an optional param without a value
 * disappears with its word), NO deadline (the full `timeoutSeconds` applies)
 * and does not retain the output. A refusal of the executor before start
 * (`INVALID_ARGUMENT`, `COMMAND_SHELL_UNAVAILABLE`) is the distinct outcome
 * {@link CheckRunResult.refused}, never thrown.
 *
 * This module runs one check and reports what happened; what the loop does
 * with the result (finding `from: check`, `waiting` on `127` or on a refusal,
 * commit message) belongs to the loop.
 */

export { OutputClip, clipOutput } from '../project-commands/executor.js';

/** The fixed limit of a check's output kept for the finding, in characters. */
export const CHECK_OUTPUT_LIMIT = COMMAND_OUTPUT_LIMIT;

/** Exit code of a check whose program is missing (M66 `rj12047l`: `unclear-state`). */
export const CHECK_COMMAND_NOT_FOUND = COMMAND_NOT_FOUND_EXIT_CODE;

/** The executor's refusal before start (M68 `3jem3087`, `0gigzc06`): its code and message. */
export interface CheckRefusal {
  code: string;
  message: string;
}

/**
 * The result of one check. 2.2.47 (M68 `ek6cb95o`): the executor's new fields
 * (`run`, `timeoutCause`, `lines`) pass through {@link runCheck}; they stay
 * optional here because runners built by other code (test stubs of the loop)
 * still give the older shape.
 */
export interface CheckRunResult
  extends Omit<ProjectCommandResult, 'run' | 'timeoutCause' | 'lines'>,
    Partial<Pick<ProjectCommandResult, 'run' | 'timeoutCause' | 'lines'>> {
  name: string;
  /**
   * `true` when the caller's {@link RunCheckOptions.signal} aborted the check
   * while it ran and the executor ended it; `exitCode` is `null` then. Absent —
   * the check was not aborted.
   */
  aborted?: boolean;
  /**
   * 2.2.47 (M73 `kd2voqf2`): the executor refused the command before start —
   * the command never ran (`exitCode: null`, no output). Absent — it started.
   */
  refused?: CheckRefusal;
}

/**
 * The executor's options a check may set: `cwd` is the project directory,
 * `signal` the run's abort (a stop of the run, or its workflow thread gone),
 * `shAvailable` the platform's `sh` probe (tests fake it). No values, no
 * deadline and no retention: a check never passes them (M73 `kd2voqf2`).
 */
export type RunCheckOptions = Pick<ExecuteCommandOptions, 'cwd' | 'signal' | 'env' | 'outputLimit' | 'shAvailable'>;

/**
 * Runs one check through the project command executor and resolves with its
 * result, named after the check. Never rejects: a refusal before start is the
 * result's `refused`.
 */
export async function runCheck(check: ImplementationCheck, opts: RunCheckOptions): Promise<CheckRunResult> {
  const command = { run: check.run, timeoutSeconds: check.timeoutSeconds, ...(check.params?.length ? { params: check.params } : {}) };
  const execOpts: ExecuteCommandOptions = {
    cwd: opts.cwd,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.outputLimit !== undefined ? { outputLimit: opts.outputLimit } : {}),
    ...(opts.shAvailable ? { shAvailable: opts.shAvailable } : {}),
  };
  let result: ProjectCommandResult;
  try {
    result = await executeProjectCommand(command, execOpts);
  } catch (err) {
    if (!isProjectCommandRefusal(err)) throw err;
    return {
      name: check.name,
      run: check.run,
      exitCode: null,
      timedOut: false,
      timeoutCause: null,
      output: '',
      truncated: false,
      lines: 0,
      durationMs: 0,
      refused: { code: err.code, message: err.message },
    };
  }
  const aborted = !result.timedOut && result.exitCode === null && opts.signal?.aborted === true;
  return { name: check.name, ...result, ...(aborted ? { aborted: true } : {}) };
}
