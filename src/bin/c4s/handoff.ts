import fs from 'node:fs';
import path from 'node:path';
import { CliError } from './errors.js';

/** The runner's handoff format: one final report of a run. */
export interface HandoffReport {
  outcome: 'done' | 'partial' | 'failed';
  summary: string;
  decisions: readonly string[];
  conflicts: readonly string[];
  commits: readonly string[];
}

/**
 * Write the report to `file` in the runner's handoff format: one JSON object
 * `{ outcome, summary, decisions, conflicts, commits }`. Written through a
 * temporary file and a rename, so a reader never sees half a report. Used by
 * `c4s run-workflow --wait --handoff <file>` (M66 `n0f2z4dn`).
 */
export function writeHandoff(file: string, report: HandoffReport): void {
  const target = path.resolve(file);
  const handoff = {
    outcome: report.outcome,
    summary: report.summary,
    decisions: report.decisions,
    conflicts: report.conflicts,
    commits: report.commits,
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
