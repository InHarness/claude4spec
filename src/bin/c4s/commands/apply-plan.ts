import { optionalString, type ParsedArgs } from '../args.js';
import { delegateGet, delegatePost, delegateProjectId } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';
import { writeHandoff } from './implement.js';
import type { WorkflowRunReportView } from '../../../shared/workflow-runs.js';

/**
 * `c4s apply-plan` — 2.1.113, M63 (Plan Execution), CLI (L14 `l5broakv`),
 * cli-command `apply-plan`.
 *
 *   c4s apply-plan <plan> [--new] [--wait [--handoff <file>]]
 *   c4s apply-plan --resume <id> [--answer <text>] [--wait [--handoff <file>]]
 *
 * Orders the server to start or resume a run of the workflow `plan-execution`
 * for a plan of the current project: one `POST /api/workflow-runs` (the M66
 * engine's router), which answers `202` before the loop's first step.
 *
 *  - Without `--wait` it ends there and prints the run's `id` and its `state`
 *    at the moment of the order.
 *  - With `--wait` it polls `GET /api/workflow-runs/:id` until the state is not
 *    `running` (`done`, `waiting`, `interrupted`) and prints the final report
 *    the server carries (`outcome`, `summary`, `decisions`, `conflicts`,
 *    `commits`).
 *  - With `--handoff <file>` (only with `--wait`) it also writes that report to
 *    `<file>` in the runner's handoff format; a refused start and a failure
 *    while waiting write a `failed` report, and the command then ends with that
 *    error's code.
 *
 * The name follows the plan's `applied` flag and does not collide with the
 * catalog operation `execute-plan`; the command renders no catalog operation
 * (`NON_CATALOG_DELEGATING`). It is an HTTP client and nothing else: the loop
 * runs its role turns in the server, so this command opens no thread and runs
 * no turn.
 *
 * The argv combinations are checked here, before the server is addressed
 * (`APPLY_PLAN_ARGS_CONFLICT`); every other refusal is the server's
 * (`PLAN_NOT_FOUND`, `PLAN_ALREADY_APPLIED`, `WORKFLOW_RUNNING`, …), passed
 * through under its own code.
 */
export const APPLY_PLAN_ARGS_CONFLICT = 'APPLY_PLAN_ARGS_CONFLICT' as const;

/** The workflow this command starts (M63 `bvz0j1vx`). */
export const APPLY_PLAN_WORKFLOW = 'plan-execution';
/** The input kind of that workflow (`Wejście`: a plan of the current project). */
export const APPLY_PLAN_INPUT_KIND = 'plan';

const FIX =
  'give a plan path (`c4s apply-plan <plan>`) or --resume <id> (`c4s apply-plan --resume <id> [--answer <text>]`); --answer only with --resume, --handoff only with --wait';

/** How often `--wait` reads the run's state. */
export const APPLY_PLAN_POLL_MS = 2_000;

export interface ApplyPlanRunOptions {
  /** Test seam: the polling interval of `--wait` (default {@link APPLY_PLAN_POLL_MS}). */
  pollMs?: number;
}

/** The body of `POST /api/workflow-runs` before the project id is known. */
export type ApplyPlanRequest =
  | { kind: 'new'; plan: string; new: boolean }
  | { kind: 'resume'; id: string; answer?: string };

export async function runApplyPlan(args: ParsedArgs, opts: ApplyPlanRunOptions = {}): Promise<void> {
  // Every argv check comes before the server is addressed.
  const { wait, handoff } = applyPlanWaitOptions(args);
  const request = applyPlanRequest(args);

  let started: { id?: unknown; state?: unknown };
  try {
    const body =
      request.kind === 'new'
        ? {
            workflow: APPLY_PLAN_WORKFLOW,
            // `Wejście`: a plan of the CURRENT project — the one the command resolved.
            input: { kind: APPLY_PLAN_INPUT_KIND, projectId: await delegateProjectId(args), path: request.plan },
            ...(request.new ? { new: true } : {}),
          }
        : { id: request.id, ...(request.answer !== undefined ? { answer: request.answer } : {}) };
    started = (await delegatePost(args, '/workflow-runs', body)) as { id?: unknown; state?: unknown };
  } catch (err) {
    if (wait && handoff !== undefined) writeHandoff(handoff, refusedReport(refusalOf(err)));
    throw err;
  }
  if (!wait) {
    writeOutput({ id: started.id, state: started.state }, args);
    return;
  }

  const id = typeof started.id === 'string' ? started.id : request.kind === 'resume' ? request.id : undefined;
  let report: WorkflowRunReportView;
  try {
    if (id === undefined) {
      throw new CliError('AGENT_ERROR', 'the server ordered the plan execution but returned no run id to wait for');
    }
    report = await waitForReport(args, id, opts.pollMs ?? APPLY_PLAN_POLL_MS);
  } catch (err) {
    if (handoff !== undefined) {
      const { code, message } = refusalOf(err);
      writeHandoff(handoff, failedReport(`Waiting for plan execution '${id ?? '?'}' failed${code ? ` (${code})` : ''}: ${message}`));
    }
    throw err;
  }
  if (handoff !== undefined) writeHandoff(handoff, report);
  writeOutput(report, args);
}

/** `--wait` and `--handoff` from argv; `--handoff` without `--wait` is a conflict. */
export function applyPlanWaitOptions(args: ParsedArgs): { wait: boolean; handoff?: string } {
  const wait = args.flags.get('wait') === true;
  const handoff = optionalString(args, 'handoff');
  if (handoff !== undefined && !wait) {
    throw new CliError(APPLY_PLAN_ARGS_CONFLICT, '--handoff goes only with --wait', FIX);
  }
  return { wait, ...(handoff !== undefined ? { handoff } : {}) };
}

/** The request from argv; refuses a conflicting combination locally. */
export function applyPlanRequest(args: ParsedArgs): ApplyPlanRequest {
  if (args.positional.length > 1) {
    throw new CliError('INVALID_ARGS', `apply-plan takes one plan path, got ${args.positional.length}: ${args.positional.join(' ')}`, FIX);
  }
  const plan = args.positional[0];
  const resume = optionalString(args, 'resume');
  const answer = optionalString(args, 'answer');
  const isNew = args.flags.get('new') === true;

  if (plan !== undefined && resume !== undefined) {
    throw new CliError(APPLY_PLAN_ARGS_CONFLICT, 'a plan and --resume are mutually exclusive', FIX);
  }
  if (answer !== undefined && resume === undefined) {
    throw new CliError(APPLY_PLAN_ARGS_CONFLICT, '--answer goes only with --resume', FIX);
  }
  if (resume !== undefined) {
    // ASSUMPTION:apply-plan-resume-new — `--new` founds another run of a plan;
    // with --resume it would be ignored, so it is refused under the record's one
    // conflict code (as `c4s implement` does).
    if (isNew) throw new CliError(APPLY_PLAN_ARGS_CONFLICT, '--new goes with a plan, not with --resume', FIX);
    return { kind: 'resume', id: resume, ...(answer !== undefined ? { answer } : {}) };
  }
  if (plan === undefined) {
    throw new CliError(APPLY_PLAN_ARGS_CONFLICT, 'give a plan path or --resume <id>', FIX);
  }
  return { kind: 'new', plan, new: isNew };
}

/** Poll `GET /api/workflow-runs/:id` until the state is not `running`; return the report it carries. */
async function waitForReport(args: ParsedArgs, id: string, pollMs: number): Promise<WorkflowRunReportView> {
  const url = `/workflow-runs/${encodeURIComponent(id)}`;
  for (;;) {
    const detail = (await delegateGet(args, url)) as { state?: unknown; report?: unknown } | undefined;
    const state = detail?.state;
    if (state !== 'running') {
      const report = pickReport(detail?.report);
      if (report) return report;
      return failedReport(
        `Plan execution '${id}' is ${typeof state === 'string' ? `'${state}'` : 'in an unknown state'}, but the server returned no final report.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** The report of the server's answer in the handoff's shape; `null` when it is not one. */
function pickReport(v: unknown): WorkflowRunReportView | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (r.outcome !== 'done' && r.outcome !== 'partial' && r.outcome !== 'failed') return null;
  if (typeof r.summary !== 'string') return null;
  const strings = (a: unknown): string[] => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []);
  return {
    outcome: r.outcome,
    summary: r.summary,
    decisions: strings(r.decisions),
    conflicts: strings(r.conflicts),
    commits: strings(r.commits),
  };
}

function failedReport(summary: string): WorkflowRunReportView {
  return { outcome: 'failed', summary, commits: [], decisions: [], conflicts: [] };
}

function refusedReport(refusal: { code?: string; message: string; hint?: string }): WorkflowRunReportView {
  const code = refusal.code ? ` (${refusal.code})` : '';
  const hint = refusal.hint ? ` — ${refusal.hint}` : '';
  return failedReport(`The start of the plan execution was refused${code}: ${refusal.message}${hint}`);
}

function refusalOf(err: unknown): { code?: string; message: string; hint?: string } {
  if (err instanceof CliError) {
    return { code: err.code, message: err.message, ...(err.hint !== undefined ? { hint: err.hint } : {}) };
  }
  return { message: err instanceof Error ? err.message : String(err) };
}

export const applyPlanCommand: CliCommandContribution = {
  name: 'apply-plan',
  executionMode: 'server-delegating',
  output: {
    unit: 'one ordered plan execution; with --wait its final report',
    fields: ['id', 'state', 'outcome', 'summary', 'decisions', 'conflicts', 'commits'],
  },
  flags: ['resume', 'answer', 'new', 'wait', 'handoff'],
  errorCodes: [
    ...SERVER_DELEGATING_CODES,
    'INVALID_ARGS',
    'VALIDATION',
    'APPLY_PLAN_ARGS_CONFLICT',
    'HANDOFF_WRITE_FAILED',
    'PLAN_NOT_FOUND',
    'PLAN_ALREADY_APPLIED',
    'WORKFLOW_RUNNING',
    'WORKFLOW_DONE',
    'WORKFLOW_DIR_IGNORED',
    'WORKFLOW_DIRTY_TREE',
    'WORKFLOW_HEAD_MOVED',
    'WORKFLOW_NOT_FOUND',
    'WORKFLOW_RUN_NOT_FOUND',
    'ANSWER_NOT_EXPECTED',
    'ANSWER_REQUIRED',
  ],
  handler: (args) => runApplyPlan(args),
};
