import { optionalString, type ParsedArgs } from '../args.js';
import { delegateGet, delegatePost, delegateProjectId } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';
import { writeHandoff } from './implement.js';
import type { WorkflowRunReportView } from '../../../shared/workflow-runs.js';

/**
 * `c4s run-workflow` — 2.1.114, M66 (Workflow Runs), CLI (L14 `n0f2z4dn`),
 * cli-command `run-workflow`: the `cli` channel of the catalog operation
 * `run_workflow` (M43 `l3admit0`). Shared by every workflow of the registry —
 * a workflow module brings no start command of its own.
 *
 *   c4s run-workflow <nazwa> <artefakt> [--input-project <id>] [--new] [--wait [--handoff <file>]]
 *   c4s run-workflow --resume <id> [--answer <text>] [--wait [--handoff <file>]]
 *
 * Orders the server to start or resume a run: one `POST /api/workflow-runs`
 * (the M66 engine's router), which answers `202` before the loop's first step.
 * A new run sends `{ workflow, input: { projectId, path }, new? }` — the input's
 * project is `--input-project`, by default the current project; the input's
 * kind is the declaration's `Wejście`, filled in by the server, which also
 * judges the name and the input.
 *
 *  - Without `--wait` it reads the run's state once (`GET
 *    /api/workflow-runs/:id`) and prints `{ id, state, threadId }`.
 *  - With `--wait` it polls `GET /api/workflow-runs/:id` until the state is not
 *    `running` (`done`, `waiting`, `interrupted`) and prints the final report the
 *    server carries (`outcome`, `summary`, `decisions`, `conflicts`, `commits`).
 *    The waiting follows the state of the run, not a turn: the role turns run in
 *    the server's workflow engine, so no wait limit of the turn engine (M11
 *    `m11dcore`) bounds it — the polling has no deadline.
 *  - With `--handoff <file>` (only with `--wait`) it also writes that report to
 *    `<file>` in the runner's handoff format; a refused start and a failure while
 *    waiting write a `failed` report, and the command then ends with that error.
 *
 * The argv combinations are checked here, before the server is addressed
 * (`RUN_WORKFLOW_ARGS_CONFLICT`); every other refusal is the server's
 * (`WORKFLOW_NOT_FOUND`, `WORKFLOW_RUNNING`, a workflow's own code, …), passed
 * through under its own code. The command opens no thread and runs no turn.
 */
export const RUN_WORKFLOW_ARGS_CONFLICT = 'RUN_WORKFLOW_ARGS_CONFLICT' as const;

const FIX =
  'give a workflow name with its input (`c4s run-workflow <nazwa> <artefakt>`) or --resume <id> (`c4s run-workflow --resume <id> [--answer <text>]`); --answer only with --resume, --handoff only with --wait';

/** How often `--wait` reads the run's state. */
export const RUN_WORKFLOW_POLL_MS = 2_000;

export interface RunWorkflowRunOptions {
  /** Test seam: the polling interval of `--wait` (default {@link RUN_WORKFLOW_POLL_MS}). */
  pollMs?: number;
}

/** The order from argv, before the project id is known. */
export type RunWorkflowRequest =
  | { kind: 'new'; workflow: string; artifact: string; inputProject?: string; new: boolean }
  | { kind: 'resume'; id: string; answer?: string };

export async function runRunWorkflow(args: ParsedArgs, opts: RunWorkflowRunOptions = {}): Promise<void> {
  // Every argv check comes before the server is addressed.
  const { wait, handoff } = runWorkflowWaitOptions(args);
  const request = runWorkflowRequest(args);

  let started: { id?: unknown; state?: unknown; threadId?: unknown };
  try {
    const body =
      request.kind === 'new'
        ? {
            workflow: request.workflow,
            input: { projectId: request.inputProject ?? (await delegateProjectId(args)), path: request.artifact },
            ...(request.new ? { new: true } : {}),
          }
        : { id: request.id, ...(request.answer !== undefined ? { answer: request.answer } : {}) };
    started = ((await delegatePost(args, '/workflow-runs', body)) ?? {}) as typeof started;
  } catch (err) {
    if (wait && handoff !== undefined) writeHandoff(handoff, refusedReport(refusalOf(err)));
    throw err;
  }

  const id = typeof started.id === 'string' ? started.id : request.kind === 'resume' ? request.id : undefined;

  if (!wait) {
    if (id === undefined) {
      throw new CliError('AGENT_ERROR', 'the server ordered the workflow run but returned no run id');
    }
    // `logic` 3: the run's state is read from the run, next to the order's answer.
    const detail = (await delegateGet(args, runUrl(id))) as { state?: unknown; threadId?: unknown } | undefined;
    const state = detail?.state ?? started.state;
    const threadId = typeof started.threadId === 'string' ? started.threadId : detail?.threadId;
    writeOutput({ id, state, ...(threadId !== undefined ? { threadId } : {}) }, args);
    return;
  }

  let report: WorkflowRunReportView;
  try {
    if (id === undefined) {
      throw new CliError('AGENT_ERROR', 'the server ordered the workflow run but returned no run id to wait for');
    }
    report = await waitForWorkflowReport(args, id, opts.pollMs ?? RUN_WORKFLOW_POLL_MS);
  } catch (err) {
    if (handoff !== undefined) {
      const { code, message } = refusalOf(err);
      writeHandoff(handoff, failedReport(`Waiting for workflow run '${id ?? '?'}' failed${code ? ` (${code})` : ''}: ${message}`));
    }
    throw err;
  }
  if (handoff !== undefined) writeHandoff(handoff, report);
  writeOutput(report, args);
}

/** `--wait` and `--handoff` from argv; `--handoff` without `--wait` is a conflict. */
export function runWorkflowWaitOptions(args: ParsedArgs): { wait: boolean; handoff?: string } {
  const wait = args.flags.get('wait') === true;
  const handoff = optionalString(args, 'handoff');
  if (handoff !== undefined && !wait) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, '--handoff goes only with --wait', FIX);
  }
  return { wait, ...(handoff !== undefined ? { handoff } : {}) };
}

/** The order from argv; refuses a conflicting combination locally. */
export function runWorkflowRequest(args: ParsedArgs): RunWorkflowRequest {
  if (args.positional.length > 2) {
    throw new CliError(
      'INVALID_ARGS',
      `run-workflow takes a workflow name and one input artifact, got ${args.positional.length}: ${args.positional.join(' ')}`,
      FIX,
    );
  }
  const [workflow, artifact] = args.positional;
  const resume = optionalString(args, 'resume');
  const answer = optionalString(args, 'answer');
  const inputProject = optionalString(args, 'input-project');
  const isNew = args.flags.get('new') === true;

  if (answer !== undefined && resume === undefined) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, '--answer goes only with --resume', FIX);
  }
  if (resume !== undefined) {
    const extra = [
      ...(workflow !== undefined ? ['a workflow name'] : []),
      ...(artifact !== undefined ? ['an input artifact'] : []),
      ...(inputProject !== undefined ? ['--input-project'] : []),
      ...(isNew ? ['--new'] : []),
    ];
    if (extra.length > 0) {
      throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, `${extra.join(', ')} ${extra.length > 1 ? 'do' : 'does'} not go with --resume`, FIX);
    }
    return { kind: 'resume', id: resume, ...(answer !== undefined ? { answer } : {}) };
  }
  if (workflow === undefined) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, 'give a workflow name or --resume <id>', FIX);
  }
  // A new run always carries its input: the server refuses `{ workflow }` alone.
  if (artifact === undefined) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, `a new run of '${workflow}' needs its input artifact`, FIX);
  }
  return {
    kind: 'new',
    workflow,
    artifact,
    ...(inputProject !== undefined ? { inputProject } : {}),
    new: isNew,
  };
}

function runUrl(id: string): string {
  return `/workflow-runs/${encodeURIComponent(id)}`;
}

/**
 * Poll `GET /api/workflow-runs/:id` until the state is not `running`; return the
 * report it carries. No deadline: the run's own state ends the wait.
 */
export async function waitForWorkflowReport(args: ParsedArgs, id: string, pollMs: number): Promise<WorkflowRunReportView> {
  for (;;) {
    const detail = (await delegateGet(args, runUrl(id))) as { state?: unknown; report?: unknown } | undefined;
    const state = detail?.state;
    if (state !== 'running') {
      const report = pickWorkflowReport(detail?.report);
      if (report) return report;
      return failedReport(
        `Workflow run '${id}' is ${typeof state === 'string' ? `'${state}'` : 'in an unknown state'}, but the server returned no final report.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** The report of the server's answer in the handoff's shape; `null` when it is not one. */
export function pickWorkflowReport(v: unknown): WorkflowRunReportView | null {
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
  return failedReport(`The start of the workflow run was refused${code}: ${refusal.message}${hint}`);
}

function refusalOf(err: unknown): { code?: string; message: string; hint?: string } {
  if (err instanceof CliError) {
    return { code: err.code, message: err.message, ...(err.hint !== undefined ? { hint: err.hint } : {}) };
  }
  return { message: err instanceof Error ? err.message : String(err) };
}

export const runWorkflowCommand: CliCommandContribution = {
  name: 'run-workflow',
  executionMode: 'server-delegating',
  operation: 'run_workflow',
  output: {
    unit: 'one ordered workflow run; with --wait its final report',
    fields: ['id', 'state', 'threadId', 'outcome', 'summary', 'decisions', 'conflicts', 'commits'],
  },
  flags: ['input-project', 'new', 'resume', 'answer', 'wait', 'handoff'],
  errorCodes: [
    ...SERVER_DELEGATING_CODES,
    'INVALID_ARGS',
    'VALIDATION',
    'RUN_WORKFLOW_ARGS_CONFLICT',
    'HANDOFF_WRITE_FAILED',
    'WORKFLOW_RUNNING',
    'WORKFLOW_DONE',
    'WORKFLOW_DIR_IGNORED',
    'WORKFLOW_DIRTY_TREE',
    'WORKFLOW_HEAD_MOVED',
    'WORKFLOW_NOT_FOUND',
    'WORKFLOW_RUN_NOT_FOUND',
    'ANSWER_NOT_EXPECTED',
    'ANSWER_REQUIRED',
    // `run-workflow plan-execution`: the plan-execution workflow's own refusals.
    'PLAN_NOT_FOUND',
    'PLAN_ALREADY_APPLIED',
  ],
  handler: (args) => runRunWorkflow(args),
};
