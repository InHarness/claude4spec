import type { ImplementationCheck } from '../../shared/implementations.js';
import {
  COMMAND_NOT_FOUND_EXIT_CODE,
  COMMAND_OUTPUT_LIMIT,
  executeProjectCommand,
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
 *
 * This module runs one check and reports what happened; what the loop does
 * with the result (finding `from: check`, `waiting` on `127`, commit message)
 * belongs to the loop.
 */

export { OutputClip, clipOutput } from '../project-commands/executor.js';

/** The fixed limit of a check's output kept for the finding, in characters. */
export const CHECK_OUTPUT_LIMIT = COMMAND_OUTPUT_LIMIT;

/** Exit code of a check whose program is missing (M66 `rj12047l`: `unclear-state`). */
export const CHECK_COMMAND_NOT_FOUND = COMMAND_NOT_FOUND_EXIT_CODE;

export interface CheckRunResult extends ProjectCommandResult {
  name: string;
  /**
   * `true` when the caller's {@link RunCheckOptions.signal} aborted the check
   * while it ran and the executor ended it; `exitCode` is `null` then. Absent —
   * the check was not aborted.
   */
  aborted?: boolean;
}

/**
 * The executor's options: `cwd` is the project directory, `signal` the
 * run's abort (a stop of the run, or its workflow thread gone).
 */
export type RunCheckOptions = ExecuteCommandOptions;

/**
 * Runs one check through the project command executor and resolves with its
 * result, named after the check. Never rejects.
 */
export async function runCheck(check: ImplementationCheck, opts: RunCheckOptions): Promise<CheckRunResult> {
  const result = await executeProjectCommand({ run: check.run, timeoutSeconds: check.timeoutSeconds }, opts);
  const aborted = !result.timedOut && result.exitCode === null && opts.signal?.aborted === true;
  return { name: check.name, ...result, ...(aborted ? { aborted: true } : {}) };
}
