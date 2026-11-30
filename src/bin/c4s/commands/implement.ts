import fs from 'node:fs';
import path from 'node:path';
import { optionalString, type ParsedArgs } from '../args.js';
import { delegateGet, delegatePost } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';
import {
  failedImplementationReport,
  startRefusalReport,
  type ImplementationReport,
} from '../../../shared/implementations.js';

/**
 * `c4s implement` — 2.1.103, M65 (Brief Implementation), CLI (L14 `w10lobd7`),
 * cli-command `implement`; 2.1.109 — `--wait` and `--handoff` (L21 `b8n37nlo`,
 * `dbbkm6tj`, `y5fht61t`).
 *
 *   c4s implement <brief> --spec-project <id> [--new] [--wait [--handoff <file>]]
 *   c4s implement --resume <implementationId> [--answer <text>] [--wait [--handoff <file>]]
 *
 * Orders the code project's server to start or resume the implementation of a
 * brief: one `POST /api/implementations` on the code project's server
 * (`--project`, default the walk-up from the code repository), which answers
 * `202` before the loop's first step.
 *
 *  - Without `--wait` it ends there and prints the implementation's `id` and its
 *    `state` at the moment of the order.
 *  - With `--wait` it polls `GET /api/implementations/:id` until the state is
 *    not `running` — `done`, `waiting` or `interrupted` (an implementation whose
 *    run ended on an error is `interrupted` with a `failed` report) — and prints
 *    the final report the server composed (`outcome`, `summary`, `decisions`,
 *    `conflicts`, `commits`).
 *  - With `--handoff <file>` (only with `--wait`) it also writes that report to
 *    `<file>`, in the runner's handoff format. A refused start (or resume) and a
 *    failure while waiting write a `failed` report with the refusal's or the
 *    failure's description, and the command then ends with that error's code.
 *
 * The person's answer goes back with `--resume <id> --answer <text>`; a Run of
 * continuation passes it with the same flag (`dbbkm6tj`).
 *
 * It is an HTTP client and nothing else (M11 `m11dcore`, "Tura spoza silnika"):
 * the loop runs its role turns in the server through M05's server function, so
 * this command does not use the turn engine of `ask` / `agent`, opens no thread
 * and runs no turn — with `--wait` it only reads the implementation's state.
 *
 * The argv combinations are checked here, before the server is addressed
 * (`IMPLEMENT_ARGS_CONFLICT`); every other refusal is the server's
 * (`IMPLEMENTATION_RUNNING`, `SPEC_PROJECT_NOT_CONFIRMED`, …), passed through.
 * Mode `server-delegating` without a catalog operation: M65 owns none
 * (`NON_CATALOG_DELEGATING`).
 */
export const IMPLEMENT_ARGS_CONFLICT = 'IMPLEMENT_ARGS_CONFLICT' as const;
export const HANDOFF_WRITE_FAILED = 'HANDOFF_WRITE_FAILED' as const;

const FIX =
  'give a brief with --spec-project (`c4s implement <brief> --spec-project <id>`) or --resume <id> (`c4s implement --resume <id> [--answer <text>]`); give --handoff <file> only with --wait';

/** How often `--wait` reads the implementation's state. */
export const IMPLEMENT_POLL_MS = 2_000;

export interface ImplementRunOptions {
  /** Test seam: the polling interval of `--wait` (default {@link IMPLEMENT_POLL_MS}). */
  pollMs?: number;
}

export async function runImplement(args: ParsedArgs, opts: ImplementRunOptions = {}): Promise<void> {
  // Every argv check comes before the server is addressed.
  const { wait, handoff } = implementWaitOptions(args);
  const body = implementRequest(args);

  let started: { id?: unknown; state?: unknown };
  try {
    started = (await delegatePost(args, '/implementations', body)) as { id?: unknown; state?: unknown };
  } catch (err) {
    // L21 `y5fht61t`: a refused start gives a `failed` report with the refusal.
    if (wait && handoff !== undefined) writeHandoff(handoff, startRefusalReport(refusalOf(err)));
    throw err;
  }
  if (!wait) {
    writeOutput({ id: started.id, state: started.state }, args);
    return;
  }

  const id = typeof started.id === 'string' ? started.id : 'id' in body ? body.id : undefined;
  let report: ImplementationReport;
  try {
    if (id === undefined) {
      throw new CliError('AGENT_ERROR', 'the server ordered the implementation but returned no id to wait for');
    }
    report = await waitForReport(args, id, opts.pollMs ?? IMPLEMENT_POLL_MS);
  } catch (err) {
    if (handoff !== undefined) {
      const { code, message } = refusalOf(err);
      writeHandoff(
        handoff,
        failedImplementationReport(
          `Waiting for implementation '${id ?? '?'}' failed${code ? ` (${code})` : ''}: ${message}`,
        ),
      );
    }
    throw err;
  }
  if (handoff !== undefined) writeHandoff(handoff, report);
  writeOutput(report, args);
}

/** `--wait` and `--handoff` from argv; `--handoff` without `--wait` is a conflict. */
export function implementWaitOptions(args: ParsedArgs): { wait: boolean; handoff?: string } {
  const wait = args.flags.get('wait') === true;
  const handoff = optionalString(args, 'handoff');
  if (handoff !== undefined && !wait) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, '--handoff goes only with --wait', FIX);
  }
  return { wait, ...(handoff !== undefined ? { handoff } : {}) };
}

/** The body of `POST /api/implementations` from argv; refuses a conflicting combination locally. */
export function implementRequest(
  args: ParsedArgs,
): { brief: { projectId: string; path: string }; new?: true } | { id: string; answer?: string } {
  if (args.positional.length > 1) {
    throw new CliError('INVALID_ARGS', `implement takes one brief path, got ${args.positional.length}: ${args.positional.join(' ')}`, FIX);
  }
  const brief = args.positional[0];
  const resume = optionalString(args, 'resume');
  const answer = optionalString(args, 'answer');
  const specProject = optionalString(args, 'spec-project');
  const isNew = args.flags.get('new') === true;

  if (brief !== undefined && resume !== undefined) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, 'a brief and --resume are mutually exclusive', FIX);
  }
  if (answer !== undefined && resume === undefined) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, '--answer goes only with --resume', FIX);
  }
  if (resume !== undefined) {
    // ASSUMPTION:implement-resume-flags — the record ties `--spec-project` to the
    // brief and `--new` to a new implementation; with --resume they would be
    // ignored, so they are refused under the record's one conflict code.
    if (specProject !== undefined || isNew) {
      throw new CliError(IMPLEMENT_ARGS_CONFLICT, '--spec-project and --new go with a brief, not with --resume', FIX);
    }
    return { id: resume, ...(answer !== undefined ? { answer } : {}) };
  }
  if (brief === undefined) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, 'give a brief or --resume <id>', FIX);
  }
  if (specProject === undefined) {
    throw new CliError(IMPLEMENT_ARGS_CONFLICT, 'a brief requires --spec-project <id>', FIX);
  }
  return { brief: { projectId: specProject, path: brief }, ...(isNew ? { new: true as const } : {}) };
}

/**
 * Poll `GET /api/implementations/:id` until the state is not `running` and
 * return the final report the server carries with it (endpoint
 * `get-api-implementations-id`).
 */
async function waitForReport(args: ParsedArgs, id: string, pollMs: number): Promise<ImplementationReport> {
  const url = `/implementations/${encodeURIComponent(id)}`;
  for (;;) {
    const detail = (await delegateGet(args, url)) as { state?: unknown; report?: unknown } | undefined;
    const state = detail?.state;
    if (state !== 'running') {
      const report = pickReport(detail?.report);
      if (report) return report;
      // ASSUMPTION:implement-wait-no-report — a server that ends the wait
      // without a report (an older one) gives no outcome to pass on: the
      // handoff then says so as `failed`, rather than inventing one.
      return failedImplementationReport(
        `Implementation '${id}' is ${typeof state === 'string' ? `'${state}'` : 'in an unknown state'}, but the server returned no final report.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** The report of the server's answer in the handoff's shape; `null` when it is not one. */
function pickReport(v: unknown): ImplementationReport | null {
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

/** Code, message and hint of a refusal (or any error) for the `failed` report. */
function refusalOf(err: unknown): { code?: string; message: string; hint?: string } {
  if (err instanceof CliError) {
    return { code: err.code, message: err.message, ...(err.hint !== undefined ? { hint: err.hint } : {}) };
  }
  return { message: err instanceof Error ? err.message : String(err) };
}

/**
 * Write the report to `file` in the runner's handoff format: one JSON object
 * `{ outcome, summary, decisions, conflicts, commits }`. Written through a
 * temporary file and a rename, so a reader never sees half a report.
 */
export function writeHandoff(file: string, report: ImplementationReport): void {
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
      HANDOFF_WRITE_FAILED,
      `could not write the final report to ${target}: ${err instanceof Error ? err.message : String(err)}`,
      'give --handoff a path in a writable directory',
    );
  }
}

export const implementCommand: CliCommandContribution = {
  name: 'implement',
  executionMode: 'server-delegating',
  output: {
    unit: 'one ordered implementation; with --wait its final report',
    fields: ['id', 'state', 'outcome', 'summary', 'decisions', 'conflicts', 'commits'],
  },
  flags: ['spec-project', 'resume', 'answer', 'new', 'wait', 'handoff'],
  errorCodes: [
    ...SERVER_DELEGATING_CODES,
    'INVALID_ARGS',
    'IMPLEMENT_ARGS_CONFLICT',
    'HANDOFF_WRITE_FAILED',
    'IMPLEMENTATION_RUNNING',
    'IMPLEMENTATION_DONE',
    'IMPLEMENTATION_NOT_FOUND',
    'IMPLEMENTATIONS_DIR_IGNORED',
    'WORKTREE_NOT_CLEAN',
    'HEAD_MOVED',
    'SPEC_PROJECT_NOT_CONFIRMED',
    'ANSWER_NOT_EXPECTED',
    'ANSWER_REQUIRED',
    'BRIEF_NOT_FOUND',
    'BRIEF_FILE_NAME_INVALID',
  ],
  handler: (args) => runImplement(args),
};
