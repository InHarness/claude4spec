import fs from 'node:fs';
import path from 'node:path';
import { CliError } from './errors.js';

/**
 * The runner's handoff format: one final report of a run. 2.1.116 (M66
 * `6eai970x`): the format is the runner's (`run-handoff`), which reads only
 * `outcome` and carries every other field verbatim; the report adds the run's
 * `id` when the run exists, and at `failed` the `code` and `message` of the
 * refusal or the error.
 */
export interface HandoffReport {
  outcome: 'done' | 'partial' | 'failed';
  /** The run's id, when the run exists. */
  id?: string;
  summary: string;
  decisions: readonly string[];
  conflicts: readonly string[];
  commits: readonly string[];
  /**
   * 2.1.124 (M66 `6eai970x`): the run's state at the loop's exit — `waiting`,
   * `interrupted` or `done`. A `failed` report from before the loop started has none.
   */
  runState?: 'waiting' | 'interrupted' | 'done';
  /** At `failed`: the code of the refusal or the error. */
  code?: string;
  /** At `failed`: the message of the refusal or the error. */
  message?: string;
}

/**
 * Write the report to `file` in the runner's handoff format: one JSON object
 * `{ outcome, id?, summary, decisions, conflicts, commits, runState?, code?, message? }`.
 * Written through a temporary file and a rename, so a reader never sees half a
 * report. Used by `c4s run-workflow --handoff <file>` (M66 `n0f2z4dn`).
 */
export function writeHandoff(file: string, report: HandoffReport): void {
  const target = path.resolve(file);
  const handoff = {
    outcome: report.outcome,
    ...(report.id !== undefined ? { id: report.id } : {}),
    summary: report.summary,
    decisions: report.decisions,
    conflicts: report.conflicts,
    commits: report.commits,
    ...(report.runState !== undefined ? { runState: report.runState } : {}),
    ...(report.code !== undefined ? { code: report.code } : {}),
    ...(report.message !== undefined ? { message: report.message } : {}),
  };
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(handoff, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // nothing to clean up
    }
    throw new CliError(
      'HANDOFF_WRITE_FAILED',
      `could not write the final report to ${target}: ${err instanceof Error ? err.message : String(err)}`,
      'give --handoff a path in a writable directory',
    );
  }
}
