/**
 * 2.1.113 — M66 (Workflow Runs) — the report of a run (M66 `6eai970x`): made
 * at every exit of the loop, in the shape of the runner's handoff (M55
 * `0e8792bl`, {@link RunHandoff}) plus its `outcome`.
 *
 *  - `outcome: partial` when `conflicts` are non-empty (this rule wins), and
 *    at `waiting` or `interrupted`;
 *  - `outcome: done` when the file has `done: true` and `conflicts` are empty;
 *  - `outcome: failed` at a refused start or an error;
 *  - `summary`, `commits` (every commit of the run since its base, oldest
 *    first), `decisions` and `conflicts` according to the declaration's
 *    `Raport` field. A person's answers (the file's `decisions[]`) go to
 *    neither `decisions` nor `conflicts`.
 *
 * 2.1.115 (M66 `vhzwphy5`): the run's commits are read from its commit
 * repository — with `kod` the code repository of the Codebase project the run
 * started in. The report is the one `c4s run-workflow --wait [--handoff]`
 * prints and writes: a refused start (`failed`), `waiting` and `interrupted`
 * (`partial`) give it as well as `done`.
 */
import type { RunHandoff } from '../runs/run-read.js';
import {
  workflowStepsInOrder,
  type WorkflowRunFile,
  type WorkflowRunState,
} from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration } from './declaration.js';
import { runCommits } from './run-git.js';

export type WorkflowReportOutcome = 'done' | 'partial' | 'failed';

/** The report of a run: the runner's handoff plus its outcome. */
export interface WorkflowRunReport extends RunHandoff {
  outcome: WorkflowReportOutcome;
}

/** How the run ended, as the report reads it. */
export type WorkflowReportEnd =
  | { state: Exclude<WorkflowRunState, 'running'> }
  | { state: 'failed'; error: string };

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

/**
 * `decisions` and `conflicts` of the report from the declaration's `Raport`:
 * its own functions, or — `jak Wynik (L21)` — the `decisions` and `conflicts`
 * the roles' results of the steps carry. Never the person's answers.
 */
export function reportLists(decl: Pick<WorkflowDeclaration, 'report'> | null, file: WorkflowRunFile): { decisions: string[]; conflicts: string[] } {
  if (decl && decl.report.kind === 'own') {
    return { decisions: strings(decl.report.decisions(file)), conflicts: strings(decl.report.conflicts(file)) };
  }
  const decisions: string[] = [];
  const conflicts: string[] = [];
  for (const s of workflowStepsInOrder(file.steps)) {
    decisions.push(...strings(s.result?.decisions));
    conflicts.push(...strings(s.result?.conflicts));
  }
  return { decisions, conflicts };
}

/** The outcome by the rules of M66 `6eai970x`. */
export function reportOutcome(end: WorkflowReportEnd, file: Pick<WorkflowRunFile, 'done'> | null, conflicts: readonly string[]): WorkflowReportOutcome {
  if (end.state === 'failed') return 'failed';
  if (conflicts.length > 0) return 'partial';
  if (end.state === 'done' && file?.done) return 'done';
  return 'partial';
}

function summaryOf(file: WorkflowRunFile, end: WorkflowReportEnd): string {
  const steps = workflowStepsInOrder(file.steps);
  const committed = steps.filter((s) => s.status === 'committed').length;
  const progress = steps.length > 0 ? ` ${committed} of ${steps.length} steps committed.` : ' No step plan yet.';
  switch (end.state) {
    case 'done':
      return `Workflow run ${file.id} (${file.workflow}) is done.${progress}`;
    case 'waiting':
      return `Workflow run ${file.id} (${file.workflow}) is waiting (${file.waiting?.reason ?? 'unknown'}) at step ${file.waiting?.at.step ?? '?'}: ${file.waiting?.question ?? ''}${progress}`;
    case 'interrupted':
      return `Workflow run ${file.id} (${file.workflow}) was interrupted.${progress}`;
    case 'failed':
      return `Workflow run ${file.id} (${file.workflow}) failed: ${end.error}.${progress}`;
  }
}

/** The report of a run from its file and the run's commits (oldest first). */
export function workflowRunReport(
  decl: Pick<WorkflowDeclaration, 'report'> | null,
  file: WorkflowRunFile,
  end: WorkflowReportEnd,
  commits: readonly string[],
): WorkflowRunReport {
  const { decisions, conflicts } = reportLists(decl, file);
  return {
    outcome: reportOutcome(end, file, conflicts),
    summary: summaryOf(file, end),
    commits: [...commits],
    decisions,
    conflicts,
  };
}

/** The report composed from the repository: the run's commits found by their trailers. */
export async function workflowRunReportFromRepo(
  decl: Pick<WorkflowDeclaration, 'report'> | null,
  file: WorkflowRunFile,
  end: WorkflowReportEnd,
  repoRoot: string,
): Promise<WorkflowRunReport> {
  const commits = (await runCommits(repoRoot, file.id)).map((c) => c.sha).reverse();
  return workflowRunReport(decl, file, end, commits);
}

/** The report of a refused start or of a run whose file could not be read: `failed`, with why. */
export function failedWorkflowReport(message: string): WorkflowRunReport {
  return { outcome: 'failed', summary: message, commits: [], decisions: [], conflicts: [] };
}
