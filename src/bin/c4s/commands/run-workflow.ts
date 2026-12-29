import fs from 'node:fs';
import path from 'node:path';
import { optionalString, repeatedStrings, type ParsedArgs } from '../args.js';
import { delegateGet, delegatePost, delegateProjectId } from '../delegate.js';
import { CliError, cliErrorFromDiscovery } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';
import { writeHandoff, type HandoffReport } from '../handoff.js';
import type { WorkflowRunReportView } from '../../../shared/workflow-runs.js';

/**
 * `c4s run-workflow` — 2.1.114, M66 (Workflow Runs), CLI (L14 `n0f2z4dn`),
 * cli-command `run-workflow`: the `cli` channel of the catalog operation
 * `run_workflow` (M43 `l3admit0`). Shared by every workflow of the registry —
 * a workflow module brings no start command of its own.
 *
 *   c4s run-workflow <workflow> <artefakt> [--input-project <id>] [--set <klucz=wartość>]...
 *                    [--draft | --release-sha <sha>] [--new] [--queue] [--wait [--handoff <file>] [--progress-file <file>]]
 *   c4s run-workflow --resume <id> [--answer <text> [--answered-by user|agent]] [--queue] [--wait [--handoff <file>] [--progress-file <file>]]
 *
 * 2.2.43 (M66 `yevhwzus`): `--queue` sends `queue: true` (also with `--draft`
 * and `--resume`) — at a busy repository the start is admitted to the start
 * queue and the command prints `{ id, state: deferred, threadId?, deferred: {
 * ahead } }`; `threadId` is absent for a queued new start (no thread exists
 * before the dequeue). Without it the server refuses `WORKFLOW_RUNNING`.
 * `--wait`: Wait until the run is in a state other than `running` and
 * `deferred`, and return the final report. A queued new start that left the
 * queue without starting (`not-started`, M66 `5mi1wft5`) gives a `failed`
 * report with the refusal's code (`queueExit.code`).
 *
 *   c4s run-workflow plan-execution plan.md --queue --wait
 *
 * 2.1.129 (M66 `1rjdg8u6`, cli-command `run-workflow`): `<workflow>` is the id
 * of a Workflow project of the registry; a new run sends `{ workflowProject,
 * input, settings?, draft?, releaseSha?, new? }`. `--set klucz=wartość`
 * (repeatable, one per key) fills `settings` — the values travel as strings,
 * the server reads them by the description's declarations
 * (`WORKFLOW_SETTING_INVALID`); `--draft` reads the description from the
 * Workflow project's working tree; `--release-sha` names the release marker
 * (a Remote Run's start). A resume takes all of them from the run file.
 *
 * Orders the server to start or resume a run: one `POST /api/workflow-runs`
 * (the M66 engine's router), which answers `202` before the loop's first step.
 * A new run sends `{ workflowProject, input: { projectId, path }, settings?,
 * draft?, releaseSha?, new? }` — the input's project is `--input-project`, by
 * default the current project; the input's kind is not sent: the engine takes
 * it from the `artifact` input of the description, and judges the Workflow
 * project id and the input.
 *
 *  - Without `--wait` it reads the run's state once (`GET
 *    /api/workflow-runs/:id`) and prints `{ id, state, threadId }`.
 *  - With `--wait` it polls `GET /api/workflow-runs/:id` until the state is not
 *    `running` nor `deferred` (`done`, `waiting`, `interrupted`, `not-started`) and prints the final report the
 *    server carries (`outcome`, `id`, `summary`, `decisions`, `conflicts`,
 *    `commits`). The waiting follows the state of the run, not a turn: the role
 *    turns run in the server's workflow engine, so no wait limit of the turn
 *    engine (M11 `m11dcore`) bounds it — the polling has no deadline.
 *  - With `--handoff <file>` it also writes that report to `<file>` in the
 *    runner's format (`run-handoff`).
 *  - 2.1.116 (M66 `wkck84tf`): with `--wait`, a termination signal of the
 *    process (`SIGTERM` from the runner, `SIGINT` at Ctrl-C) stops the run like
 *    `stop_workflow` — one `POST /api/workflow-runs/:id/stop` — and the command
 *    goes on waiting: the loop leaves at its checkpoint as `interrupted`, and the
 *    final report reads `outcome: partial`. A signal before the start answered
 *    gives a `failed` report without `id` (`ABORTED`); the run the start made,
 *    if any, is stopped. A second signal ends the process at once.
 *  - 2.1.116 (cli-command `run-workflow` `logic` 1, 6; M66 `6eai970x`): the
 *    report file is ALWAYS written once `--handoff` is read. `--handoff` is read
 *    before the rest of argv (a path that cannot be read ends with the error
 *    envelope alone); every error after that — an argv conflict, a refusal of
 *    the start or resume route, an error of the dispatcher (`SERVER_NOT_RUNNING`)
 *    or of the waiting — writes a `failed` report with `code` and `message`
 *    before the command ends with the error envelope. The report carries the
 *    run's `id` whenever the run exists.
 *  - 2.2.30 (cli-command `run-workflow` `logic` 6): with `--progress-file
 *    <file>` (only with `--wait`), after every read of the run's state the
 *    command reads the overview projection (`GET /api/workflow-runs/:id?view=operation`,
 *    no `scope`) and writes it to `<file>` verbatim and atomically (a temp file
 *    in the same directory, then a rename). The last write follows the read
 *    that saw the run leave `running`, so it holds the final state, and it
 *    always comes before the handoff. A failed mirror (read, write or rename)
 *    is swallowed: it changes neither the result nor the exit code.
 *
 * The argv combinations are checked here, before the server is addressed
 * (`RUN_WORKFLOW_ARGS_CONFLICT`); every other refusal is the server's
 * (`WORKFLOW_NOT_FOUND`, `WORKFLOW_RUNNING`, a workflow's own code, …), passed
 * through under its own code. The command opens no thread and runs no turn.
 */
export const RUN_WORKFLOW_ARGS_CONFLICT = 'RUN_WORKFLOW_ARGS_CONFLICT' as const;

const FIX =
  'give a Workflow project id with its input (`c4s run-workflow <workflow> <artefakt>`) or --resume <id> (`c4s run-workflow --resume <id> [--answer <text>]`); --draft or --release-sha, not both; every --set as key=value, once per key; --answer only with --resume, --handoff and --progress-file only with --wait';

/** How often `--wait` reads the run's state. */
export const RUN_WORKFLOW_POLL_MS = 2_000;

export interface RunWorkflowRunOptions {
  /** Test seam: the polling interval of `--wait` (default {@link RUN_WORKFLOW_POLL_MS}). */
  pollMs?: number;
  /** Test seam: where the termination signals of `--wait` are listened to (default `process`). */
  signals?: WorkflowSignalSource;
}

/**
 * The final report of `run-workflow`: the server's report plus the run's `id`,
 * at `failed` its `code` and `message`. 2.1.124 (M66 `6eai970x`): `runState`
 * as the server's report carries it (`waiting`, `interrupted`, `done`).
 */
export type RunWorkflowReport = WorkflowRunReportView & {
  id?: string;
  runState?: 'waiting' | 'interrupted' | 'done';
  code?: string;
  message?: string;
};

/** The termination signals `--wait` turns into a stop of the run (M66 `wkck84tf`). */
export const RUN_WORKFLOW_STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/** What the stop on a signal listens to: `process` in production. */
export interface WorkflowSignalSource {
  on(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  off(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  /** Ends the process on a second signal; absent — the second signal is ignored. */
  kill?(signal: NodeJS.Signals): void;
}

/**
 * 2.1.116 (M66 `wkck84tf`): the stop of a run on a termination signal of the
 * `--wait` process. The first `SIGTERM` or `SIGINT` sends the stop of the run
 * (`POST /api/workflow-runs/:id/stop`) as soon as the run's id is known — a
 * signal during the start sends it right after the start answers — and the
 * waiting goes on until the run is no longer `running`. A second signal removes
 * the listeners and ends the process with that signal. `setRunId` resolves once
 * the stop it sends (if any) has been answered.
 */
export function stopWorkflowOnSignal(
  args: ParsedArgs,
  source: WorkflowSignalSource,
  post: (args: ParsedArgs, path: string, body: unknown) => Promise<unknown> = delegatePost,
): { setRunId(id: string): Promise<void>; dispose(): void; readonly signalled: boolean; readonly signal: NodeJS.Signals | null } {
  let signal: NodeJS.Signals | null = null;
  let runId: string | null = null;
  let sent: Promise<void> | null = null;
  const send = (): Promise<void> => {
    if (runId === null) return Promise.resolve();
    if (sent) return sent;
    sent = post(args, `${runUrl(runId)}/stop`, {}).then(
      () => undefined,
      () => {
        // The run's state still ends the wait; a failed stop leaves the run to the server.
      },
    );
    return sent;
  };
  const dispose = (): void => {
    for (const s of RUN_WORKFLOW_STOP_SIGNALS) source.off(s, listener);
  };
  function listener(received: NodeJS.Signals): void {
    if (signal !== null) {
      dispose();
      source.kill?.(received);
      return;
    }
    signal = received;
    void send();
  }
  for (const s of RUN_WORKFLOW_STOP_SIGNALS) source.on(s, listener);
  return {
    setRunId(id: string) {
      runId = id;
      return signal !== null ? send() : Promise.resolve();
    },
    dispose,
    get signalled() {
      return signal !== null;
    },
    get signal() {
      return signal;
    },
  };
}

const PROCESS_SIGNALS: WorkflowSignalSource = {
  on: (signal, listener) => process.on(signal, listener),
  off: (signal, listener) => process.off(signal, listener),
  kill: (signal) => process.kill(process.pid, signal),
};

/** The order from argv, before the project id is known. */
export type RunWorkflowRequest =
  | {
      kind: 'new';
      workflow: string;
      artifact: string;
      inputProject?: string;
      /** 2.1.129: the `--set` values, as strings; absent when no `--set` was given. */
      settings?: Record<string, string>;
      draft?: true;
      releaseSha?: string;
      new: boolean;
      /** 2.2.43 (M66 `yevhwzus`): `--queue` — at a busy repository, queue the start. */
      queue?: true;
    }
  | { kind: 'resume'; id: string; answer?: string; answeredBy?: 'user' | 'agent'; queue?: true };

/**
 * The report file of one command: written at most once. `fail` writes the
 * `failed` report of an error (with the run's `id` once it is known); a write
 * that fails there leaves the original error to end the command.
 */
interface HandoffSink {
  setRunId(id: string): void;
  write(report: HandoffReport): void;
  fail(err: unknown): void;
}

function handoffSink(file: string | undefined): HandoffSink {
  let written = false;
  let runId: string | undefined;
  return {
    setRunId(id) {
      runId = id;
    },
    write(report) {
      if (file === undefined || written) return;
      written = true;
      writeHandoff(file, report);
    },
    fail(err) {
      if (file === undefined || written) return;
      written = true;
      try {
        writeHandoff(file, failedReportOf(err, runId));
      } catch {
        // The command ends with the error that made the report, not with the write's.
      }
    },
  };
}

/**
 * Step 1 of the command (cli-command `run-workflow` `logic` 1): the path of
 * `--handoff`, read before the rest of argv. A `--handoff` without a value is
 * unreadable argv — `INVALID_ARGS`, and no report can be written.
 */
export function runWorkflowHandoffPath(args: ParsedArgs): string | undefined {
  return optionalString(args, 'handoff');
}

/**
 * The `failed` report of an error the dispatcher meets before the handler runs
 * (an unknown flag, an unreadable `--wait-server`): written to `--handoff` when
 * its path can be read, otherwise nothing.
 */
export function writeRunWorkflowFailure(args: ParsedArgs, err: unknown): void {
  let file: string | undefined;
  try {
    file = runWorkflowHandoffPath(args);
  } catch {
    return;
  }
  handoffSink(file).fail(err);
}

export async function runRunWorkflow(args: ParsedArgs, opts: RunWorkflowRunOptions = {}): Promise<void> {
  // Step 1: --handoff before the rest of argv; an unreadable path ends with the envelope alone.
  const sink = handoffSink(runWorkflowHandoffPath(args));
  try {
    // Every argv check comes before the server is addressed.
    const { wait, progressFile } = runWorkflowWaitOptions(args);
    const request = runWorkflowRequest(args);

    // 2.1.116 (M66 `wkck84tf`): with --wait a termination signal stops the run instead of the process.
    const onSignal = wait ? stopWorkflowOnSignal(args, opts.signals ?? PROCESS_SIGNALS) : null;
    try {
      await orderAndReport(args, opts, request, wait, sink, onSignal, progressFile);
    } finally {
      onSignal?.dispose();
    }
  } catch (err) {
    sink.fail(err);
    throw err;
  }
}

async function orderAndReport(
  args: ParsedArgs,
  opts: RunWorkflowRunOptions,
  request: RunWorkflowRequest,
  wait: boolean,
  sink: HandoffSink,
  onSignal: ReturnType<typeof stopWorkflowOnSignal> | null,
  progressFile?: string,
): Promise<void> {
  let started: { id?: unknown; state?: unknown; threadId?: unknown; deferred?: unknown };
  try {
    const body =
      request.kind === 'new'
        ? {
            workflowProject: request.workflow,
            input: { projectId: request.inputProject ?? (await delegateProjectId(args)), path: request.artifact },
            ...(request.settings !== undefined ? { settings: request.settings } : {}),
            ...(request.draft ? { draft: true } : {}),
            ...(request.releaseSha !== undefined ? { releaseSha: request.releaseSha } : {}),
            ...(request.new ? { new: true } : {}),
            ...(request.queue ? { queue: true } : {}),
          }
        : {
            id: request.id,
            ...(request.answer !== undefined ? { answer: request.answer } : {}),
            ...(request.answeredBy !== undefined ? { answeredBy: request.answeredBy } : {}),
            ...(request.queue ? { queue: true } : {}),
          };
    started = ((await delegatePost(args, '/workflow-runs', body)) ?? {}) as typeof started;
  } catch (err) {
    // A refused resume of a run that exists still names the run.
    if (request.kind === 'resume' && !(err instanceof CliError && err.code === 'WORKFLOW_RUN_NOT_FOUND')) sink.setRunId(request.id);
    throw err;
  }

  const id = typeof started.id === 'string' ? started.id : request.kind === 'resume' ? request.id : undefined;

  // A signal before the start answered: the run the start made is stopped, and
  // the report is `failed` without `id` (cli-command `run-workflow` `logic` 5).
  if (onSignal?.signalled) {
    if (id !== undefined) await onSignal.setRunId(id);
    throw new CliError(
      'ABORTED',
      `the command got ${onSignal.signal ?? 'a termination signal'} before the start of the workflow run answered${id !== undefined ? `; run '${id}' was stopped` : ''}`,
      id !== undefined ? `resume it with \`c4s run-workflow --resume ${id}\`` : undefined,
    );
  }

  if (id !== undefined) sink.setRunId(id);

  if (!wait) {
    if (id === undefined) {
      throw new CliError('AGENT_ERROR', 'the server ordered the workflow run but returned no run id');
    }
    // 2.2.43 (M66 `yevhwzus`): a start admitted to the start queue — `state: deferred`, with the
    // entries ahead of it; no loop runs it yet, so its thread may be absent.
    const deferred = deferredOf(started.deferred);
    if (deferred) {
      // A queued new start has no thread before its dequeue: `threadId` is never printed for it.
      const threadId = request.kind === 'resume' && typeof started.threadId === 'string' ? started.threadId : undefined;
      writeOutput({ id, state: 'deferred', ...(threadId !== undefined ? { threadId } : {}), deferred }, args);
      return;
    }
    // `logic` 4: the run's state is read from the run, next to the order's answer.
    const detail = (await delegateGet(args, runUrl(id))) as { state?: unknown; threadId?: unknown } | undefined;
    const state = detail?.state ?? started.state;
    const threadId = typeof started.threadId === 'string' ? started.threadId : detail?.threadId;
    writeOutput({ id, state, ...(threadId !== undefined ? { threadId } : {}) }, args);
    return;
  }

  if (id === undefined) {
    throw new CliError('AGENT_ERROR', 'the server ordered the workflow run but returned no run id to wait for');
  }
  void onSignal?.setRunId(id);
  const report = await waitForWorkflowReport(args, id, opts.pollMs ?? RUN_WORKFLOW_POLL_MS, progressFile);
  sink.write(report);
  writeOutput(report, args);
}

/**
 * `--wait`, `--handoff` and `--progress-file` from argv; `--handoff` or
 * `--progress-file` without `--wait` is a conflict.
 */
export function runWorkflowWaitOptions(args: ParsedArgs): { wait: boolean; handoff?: string; progressFile?: string } {
  const wait = args.flags.get('wait') === true;
  const handoff = optionalString(args, 'handoff');
  const progressFile = optionalString(args, 'progress-file');
  if (handoff !== undefined && !wait) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, '--handoff goes only with --wait', FIX);
  }
  if (progressFile !== undefined && !wait) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, '--progress-file goes only with --wait', FIX);
  }
  return { wait, ...(handoff !== undefined ? { handoff } : {}), ...(progressFile !== undefined ? { progressFile } : {}) };
}

/** The order from argv; refuses a conflicting combination locally. */
export function runWorkflowRequest(args: ParsedArgs): RunWorkflowRequest {
  if (args.positional.length > 2) {
    throw new CliError(
      'INVALID_ARGS',
      `run-workflow takes a Workflow project id and one input artifact, got ${args.positional.length}: ${args.positional.join(' ')}`,
      FIX,
    );
  }
  const [workflow, artifact] = args.positional;
  const resume = optionalString(args, 'resume');
  const answer = optionalString(args, 'answer');
  const answeredBy = optionalString(args, 'answered-by');
  const inputProject = optionalString(args, 'input-project');
  const isNew = args.flags.get('new') === true;
  const sets = repeatedStrings(args, 'set');
  const draft = args.flags.get('draft') === true;
  const releaseSha = optionalString(args, 'release-sha');
  // 2.2.43 (M66 `yevhwzus`): the CLI queues only on request; without it a busy repository
  // refuses `WORKFLOW_RUNNING`.
  const queue = args.flags.get('queue') === true;

  if (answer !== undefined && resume === undefined) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, '--answer goes only with --resume', FIX);
  }
  // 2.1.193 (M66 `2cfcivj6`): who answered — only with --answer; `user` when omitted.
  if (answeredBy !== undefined && answer === undefined) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, '--answered-by goes only with --answer', FIX);
  }
  if (answeredBy !== undefined && answeredBy !== 'user' && answeredBy !== 'agent') {
    // cli-command `run-workflow`: a value other than `user` and `agent` is a conflict of argv.
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, `--answered-by takes user or agent, got ${JSON.stringify(answeredBy)}`, FIX);
  }
  if (resume !== undefined) {
    const extra = [
      ...(workflow !== undefined ? ['a Workflow project id'] : []),
      ...(artifact !== undefined ? ['an input artifact'] : []),
      ...(inputProject !== undefined ? ['--input-project'] : []),
      ...(sets !== undefined ? ['--set'] : []),
      ...(draft ? ['--draft'] : []),
      ...(releaseSha !== undefined ? ['--release-sha'] : []),
      ...(isNew ? ['--new'] : []),
    ];
    if (extra.length > 0) {
      throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, `${extra.join(', ')} ${extra.length > 1 ? 'do' : 'does'} not go with --resume`, FIX);
    }
    return {
      kind: 'resume',
      id: resume,
      ...(answer !== undefined ? { answer } : {}),
      ...(answeredBy === 'user' || answeredBy === 'agent' ? { answeredBy } : {}),
      ...(queue ? { queue: true as const } : {}),
    };
  }
  if (workflow === undefined) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, 'give a Workflow project id or --resume <id>', FIX);
  }
  // A new run always carries its input: the server refuses `{ workflow }` alone.
  if (artifact === undefined) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, `a new run of '${workflow}' needs its input artifact`, FIX);
  }
  if (draft && releaseSha !== undefined) {
    throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, '--draft does not go with --release-sha', FIX);
  }
  const settings = sets !== undefined ? runWorkflowSettings(sets) : undefined;
  return {
    kind: 'new',
    workflow,
    artifact,
    ...(inputProject !== undefined ? { inputProject } : {}),
    ...(settings !== undefined ? { settings } : {}),
    ...(draft ? { draft: true as const } : {}),
    ...(releaseSha !== undefined ? { releaseSha } : {}),
    new: isNew,
    ...(queue ? { queue: true as const } : {}),
  };
}

/**
 * 2.1.129: the `--set klucz=wartość` values as `settings`. A value without `=`
 * (or with an empty key) and a key given twice are `RUN_WORKFLOW_ARGS_CONFLICT`;
 * the values stay strings — the server reads them by the description's
 * declarations and judges the keys.
 */
export function runWorkflowSettings(sets: readonly string[]): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const set of sets) {
    const eq = set.indexOf('=');
    const key = eq > 0 ? set.slice(0, eq).trim() : '';
    if (key === '') {
      throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, `--set ${JSON.stringify(set)} is not key=value`, FIX);
    }
    if (Object.prototype.hasOwnProperty.call(settings, key)) {
      throw new CliError(RUN_WORKFLOW_ARGS_CONFLICT, `--set gives the key ${JSON.stringify(key)} more than once`, FIX);
    }
    settings[key] = set.slice(eq + 1);
  }
  return settings;
}

/** 2.2.43: `deferred: { ahead }` of the start's answer; `null` when the start was not queued. */
function deferredOf(v: unknown): { ahead: number } | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const ahead = (v as Record<string, unknown>).ahead;
  return typeof ahead === 'number' ? { ahead } : null;
}

function runUrl(id: string): string {
  return `/workflow-runs/${encodeURIComponent(id)}`;
}

/**
 * Poll `GET /api/workflow-runs/:id` until the state is not `running`; return the
 * report it carries, with the run's `id`. No deadline: the run's own state ends
 * the wait. A run that is not running and carries no report ends the wait with
 * an `AGENT_ERROR`. With `progressFile`, every read of the state is followed by
 * the mirror of the overview projection ({@link writeProgressMirror}), the last
 * one after the run left `running` and before this function returns.
 */
export async function waitForWorkflowReport(
  args: ParsedArgs,
  id: string,
  pollMs: number,
  progressFile?: string,
): Promise<RunWorkflowReport> {
  for (;;) {
    const detail = (await delegateGet(args, runUrl(id))) as { state?: unknown; report?: unknown; queueExit?: unknown } | undefined;
    if (progressFile !== undefined) await writeProgressMirror(args, id, progressFile);
    const state = detail?.state;
    // 2.2.43 (M66 `wkck84tf`): a queued run has not run yet — the wait goes on.
    if (state !== 'running' && state !== 'deferred') {
      const report = pickWorkflowReport(detail?.report);
      if (report) return withRunId(report, id);
      // 2.2.43 (M66 `5mi1wft5`): a queued new start that left the queue without starting.
      if (state === 'not-started') return notStartedReport(id, detail?.queueExit);
      throw new CliError(
        'AGENT_ERROR',
        `workflow run '${id}' is ${typeof state === 'string' ? `'${state}'` : 'in an unknown state'}, but the server returned no final report`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * 2.2.43 (M66 `5mi1wft5`): the `failed` report of a run that left the start
 * queue without starting — the trace's refusal `code` and `message`; a
 * cancelled entry carries no refusal code, so the report has none either.
 */
export function notStartedReport(id: string, queueExit: unknown): RunWorkflowReport {
  const trace = queueExit && typeof queueExit === 'object' && !Array.isArray(queueExit) ? (queueExit as Record<string, unknown>) : {};
  const code = typeof trace.code === 'string' ? trace.code : undefined;
  const message = typeof trace.message === 'string' ? trace.message : undefined;
  const summary =
    trace.exit === 'cancelled'
      ? `Workflow run '${id}' was not started: its entry in the start queue was cancelled`
      : `Workflow run '${id}' was not started: it left the start queue${code !== undefined ? ` refused (${code})` : ''}${message !== undefined ? `: ${message}` : ''}`;
  return {
    outcome: 'failed',
    id,
    summary,
    decisions: [],
    conflicts: [],
    commits: [],
    ...(code !== undefined ? { code } : {}),
    ...(message !== undefined ? { message } : {}),
  };
}

/**
 * 2.2.30 (cli-command `run-workflow` `logic` 6): one mirror of the run's
 * overview — `GET /api/workflow-runs/:id?view=operation` without `scope` —
 * written to `file` verbatim and atomically: a temp file in the same
 * directory, then a rename onto `file`. Every failure (the read, the write,
 * the rename) is swallowed; the mirror never changes the command's result.
 */
export async function writeProgressMirror(args: ParsedArgs, id: string, file: string): Promise<void> {
  let tmp: string | undefined;
  try {
    const view = await delegateGet(args, `${runUrl(id)}?view=operation`);
    const target = path.resolve(file);
    tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, `${JSON.stringify(view ?? null, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, target);
  } catch {
    if (tmp !== undefined) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // nothing to clean up
      }
    }
  }
}

/** The report with the run's `id` right after `outcome`. */
function withRunId(report: RunWorkflowReport, id: string): RunWorkflowReport {
  return {
    outcome: report.outcome,
    id,
    summary: report.summary,
    decisions: report.decisions,
    conflicts: report.conflicts,
    commits: report.commits,
    ...(report.runState !== undefined ? { runState: report.runState } : {}),
    ...(report.code !== undefined ? { code: report.code } : {}),
    ...(report.message !== undefined ? { message: report.message } : {}),
  };
}

/** The report of the server's answer in the handoff's shape; `null` when it is not one. */
export function pickWorkflowReport(v: unknown): RunWorkflowReport | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (r.outcome !== 'done' && r.outcome !== 'partial' && r.outcome !== 'failed') return null;
  if (typeof r.summary !== 'string') return null;
  const strings = (a: unknown): string[] => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []);
  return {
    outcome: r.outcome,
    ...(typeof r.id === 'string' ? { id: r.id } : {}),
    summary: r.summary,
    decisions: strings(r.decisions),
    conflicts: strings(r.conflicts),
    commits: strings(r.commits),
    ...(r.runState === 'waiting' || r.runState === 'interrupted' || r.runState === 'done' ? { runState: r.runState } : {}),
    ...(typeof r.code === 'string' ? { code: r.code } : {}),
    ...(typeof r.message === 'string' ? { message: r.message } : {}),
  };
}

/** The error as the CLI reports it: its own code, a discovery core's, or the bin's generic one. */
function asCliError(err: unknown): CliError {
  if (err instanceof CliError) return err;
  return cliErrorFromDiscovery(err) ?? new CliError('UNKNOWN_COMMAND', err instanceof Error ? err.message : String(err));
}

/** The `failed` report of an error: `code` and `message`, and the run's `id` when the run exists. */
export function failedReportOf(err: unknown, id?: string): HandoffReport {
  const e = asCliError(err);
  const hint = e.hint ? ` — ${e.hint}` : '';
  const summary =
    id !== undefined
      ? `Workflow run '${id}' failed (${e.code}): ${e.message}${hint}`
      : `The workflow run was not started (${e.code}): ${e.message}${hint}`;
  return {
    outcome: 'failed',
    ...(id !== undefined ? { id } : {}),
    summary,
    commits: [],
    decisions: [],
    conflicts: [],
    code: e.code,
    message: e.message,
  };
}

export const runWorkflowCommand: CliCommandContribution = {
  name: 'run-workflow',
  executionMode: 'server-delegating',
  operation: 'run_workflow',
  output: {
    unit: 'one ordered workflow run; with --wait its final report',
    fields: ['id', 'state', 'threadId', 'deferred', 'outcome', 'summary', 'decisions', 'conflicts', 'commits', 'runState', 'code', 'message'],
  },
  flags: ['input-project', 'set', 'draft', 'release-sha', 'new', 'resume', 'answer', 'answered-by', 'queue', 'wait', 'handoff', 'progress-file'],
  errorCodes: [
    ...SERVER_DELEGATING_CODES,
    'INVALID_ARGS',
    'VALIDATION',
    'RUN_WORKFLOW_ARGS_CONFLICT',
    'HANDOFF_WRITE_FAILED',
    'WORKFLOW_RUNNING',
    // 2.2.43 (M66 `yevhwzus`): the run has a live entry in the start queue.
    'WORKFLOW_RUN_DEFERRED',
    'WORKFLOW_DONE',
    'WORKFLOW_DIR_IGNORED',
    'WORKFLOW_HEAD_MOVED',
    'WORKFLOW_NOT_FOUND',
    // 2.1.129 (M66 `1rjdg8u6`): the registry's availability reasons, the settings and the file version.
    'WORKFLOW_NOT_RELEASED',
    'RELEASE_CONTENT_UNAVAILABLE',
    'WORKFLOW_DESCRIPTION_INVALID',
    'WORKFLOW_SETTING_INVALID',
    'WORKFLOW_RUN_UNSUPPORTED',
    'WORKFLOW_INPUT_NOT_FOUND',
    'WORKFLOW_RUN_NOT_FOUND',
    'WORKFLOW_RUN_NOT_DISPATCHED',
    'ANSWER_NOT_EXPECTED',
    'ANSWER_REQUIRED',
    // `run-workflow plan-execution`: the plan-execution workflow's own refusals.
    'PLAN_NOT_FOUND',
    'PLAN_ALREADY_APPLIED',
  ],
  handler: (args) => runRunWorkflow(args),
  // 2.1.116 (`logic` 6): a refusal of the dispatcher before the handler still writes the `failed` report.
  onDispatchError: writeRunWorkflowFailure,
};
