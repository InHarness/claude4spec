/**
 * 2.1.113 — M66 (Workflow Runs) — the report of a run (M66 `6eai970x`): made
 * at every exit of the loop, in the shape of the runner's handoff (M55
 * `0e8792bl`, {@link RunHandoff}) plus its `outcome`.
 *
 *  - `outcome: partial` when `conflicts` are non-empty (this rule wins), and
 *    at `waiting` or `interrupted`;
 *  - `outcome: done` when the file has `done: true` and `conflicts` are empty;
 *  - `outcome: failed` at a refused start or an error;
 *  - at `waiting` the reason and the question go to `summary`;
 *  - `runState` — the run's state at the loop's exit (`waiting`, `interrupted`
 *    or `done`); a `failed` report from before the loop started has none;
 *  - `summary` and `commits` (every commit of the run since its base, oldest
 *    first) are the engine's; `decisions` and `conflicts` are the values of
 *    the paths of the description's `outputs`, flattened into one list per
 *    key. A person's answers (the file's `decisions[]`) go to neither;
 *  - `endReason` — the end reason of the node of the kind `end` the run reached.
 *
 * 2.1.129: the declaration's `Raport` and the step results' lists are gone —
 * the description's `outputs` alone name what the report carries. The
 * report's file format belongs to the runner (`run-handoff`); `c4s
 * run-workflow --handoff` adds the run's `id`, and at `failed` its `code` and
 * `message`.
 *
 * 2.1.115 (M66 `vhzwphy5`): the run's commits are read from its commit
 * repository — with `kod` the code repository of the Codebase project the run
 * started in.
 */
import type { RunHandoff } from '../runs/run-read.js';
import type { WorkflowRunFile, WorkflowRunState } from '../../shared/workflow-runs.js';
import { resolvePath, type WorkflowDescription, type WorkflowDescriptionPath } from './description.js';
import { runCommits } from './run-git.js';

export type WorkflowReportOutcome = 'done' | 'partial' | 'failed';

/** 2.1.124 (M66 `6eai970x`): the run's state at the loop's exit, as the report carries it. */
export type WorkflowReportRunState = 'waiting' | 'interrupted' | 'done';

/** The report of a run: the runner's handoff plus its outcome. */
export interface WorkflowRunReport extends RunHandoff {
  outcome: WorkflowReportOutcome;
  /**
   * 2.1.124 (M66 `6eai970x`): the run's state at the loop's exit (`waiting`,
   * `interrupted` or `done`). A `failed` report from before the loop started
   * has none.
   */
  runState?: WorkflowReportRunState;
  /**
   * 2.1.142 (M66 `6eai970x`, `st109le9`): the end reason the executor of the
   * node of the kind `end` the run reached gave; the runner carries it to the Remote Run's record verbatim.
   * Absent — the run is not done or ended without a reason.
   */
  endReason?: string;
}

/** How the run ended, as the report reads it. */
export type WorkflowReportEnd =
  | { state: Exclude<WorkflowRunState, 'running'> }
  | { state: 'failed'; error: string };

/** What of the description the report reads: its `outputs`, and what the path resolver needs. */
export type WorkflowReportDescription = Pick<WorkflowDescription, 'inputs' | 'nodes' | 'outputs'>;

/** One value of an output as a line of the report: a string as it is, anything else as JSON. */
function reportLine(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.trim().length > 0 ? v : null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

function outputPaths(v: WorkflowDescriptionPath | readonly WorkflowDescriptionPath[] | undefined): readonly WorkflowDescriptionPath[] {
  return v === undefined ? [] : typeof v === 'string' ? [v] : v;
}

/**
 * The values of the paths of one key of the description's `outputs`, read
 * after the run (no reading instance: `all.nodes.<id>.<field>` over every
 * instance of the run), flattened into one list in the order of the paths.
 */
function outputList(desc: WorkflowReportDescription, file: WorkflowRunFile, key: 'decisions' | 'conflicts'): string[] {
  const out: string[] = [];
  for (const path of outputPaths(desc.outputs?.[key])) {
    const value = resolvePath(path, { description: desc, file, at: '' });
    for (const v of Array.isArray(value) ? value : [value]) {
      const line = reportLine(v);
      if (line !== null) out.push(line);
    }
  }
  return out;
}

/**
 * `decisions` and `conflicts` of the report from the description's `outputs`
 * (M66 `6eai970x`); a key the description's `outputs` does not declare — no
 * `outputs`, or no description — gives an empty list (2.1.149: without
 * `outputs.conflicts` the report's `conflicts` is empty). Never the person's
 * answers.
 */
export function reportOutputs(desc: WorkflowReportDescription | null, file: WorkflowRunFile): { decisions: string[]; conflicts: string[] } {
  if (!desc) return { decisions: [], conflicts: [] };
  return { decisions: outputList(desc, file, 'decisions'), conflicts: outputList(desc, file, 'conflicts') };
}

/** The outcome by the rules of M66 `6eai970x`. */
export function reportOutcome(end: WorkflowReportEnd, file: Pick<WorkflowRunFile, 'done'> | null, conflicts: readonly string[]): WorkflowReportOutcome {
  if (end.state === 'failed') return 'failed';
  if (conflicts.length > 0) return 'partial';
  if (end.state === 'done' && file?.done) return 'done';
  return 'partial';
}

function endReasonOf(file: WorkflowRunFile): string | null {
  return file.done && typeof file.endReason === 'string' && file.endReason.length > 0 ? file.endReason : null;
}

function summaryOf(file: WorkflowRunFile, end: WorkflowReportEnd): string {
  const run = `Workflow run ${file.id} (${file.workflowProject})`;
  switch (end.state) {
    case 'done': {
      const reason = endReasonOf(file);
      return `${run} is done${reason ? ` (${reason})` : ''}.`;
    }
    case 'waiting': {
      const w = file.waiting;
      if (!w) return `${run} is waiting.`;
      return `${run} is waiting (${w.reason}) at ${w.at}: ${w.question}`;
    }
    case 'interrupted':
      return `${run} was interrupted.`;
    // 2.2.43 (M66 `wkck84tf`): the start-queue states; their full report rules come with the queue.
    case 'deferred':
      return `${run} is queued.`;
    case 'not-started':
      return `${run} did not start.`;
    case 'failed':
      return `${run} failed: ${end.error}.`;
  }
}

function isReportRunState(state: WorkflowReportEnd['state']): state is WorkflowReportRunState {
  return state === 'waiting' || state === 'interrupted' || state === 'done';
}

/** The report of a run from its file, its description and the run's commits (oldest first). */
export function workflowRunReport(
  desc: WorkflowReportDescription | null,
  file: WorkflowRunFile,
  end: WorkflowReportEnd,
  commits: readonly string[],
): WorkflowRunReport {
  const { decisions, conflicts } = reportOutputs(desc, file);
  const endReason = end.state === 'done' ? endReasonOf(file) : null;
  return {
    outcome: reportOutcome(end, file, conflicts),
    ...(isReportRunState(end.state) ? { runState: end.state } : {}),
    summary: summaryOf(file, end),
    commits: [...commits],
    decisions,
    conflicts,
    ...(endReason !== null ? { endReason } : {}),
  };
}

/** The report composed from the repository: the run's commits found by their trailers. */
export async function workflowRunReportFromRepo(
  desc: WorkflowReportDescription | null,
  file: WorkflowRunFile,
  end: WorkflowReportEnd,
  repoRoot: string,
): Promise<WorkflowRunReport> {
  const commits = (await runCommits(repoRoot, file.id)).map((c) => c.sha).reverse();
  return workflowRunReport(desc, file, end, commits);
}

/** The report of a refused start or of a run whose file could not be read: `failed`, with why. */
export function failedWorkflowReport(message: string): WorkflowRunReport {
  return { outcome: 'failed', summary: message, commits: [], decisions: [], conflicts: [] };
}
