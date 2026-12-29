import type { ParsedArgs } from '../args.js';
import { delegatePost } from '../delegate.js';
import { CliError } from '../errors.js';
import { writeOutput } from '../output.js';
import { SERVER_DELEGATING_CODES, type CliCommandContribution } from '../registry.js';

/**
 * `c4s stop-workflow` — 2.1.114, M66 (Workflow Runs), CLI (L14 `n0f2z4dn`),
 * cli-command `stop-workflow`: the `cli` channel of the catalog operation
 * `stop_workflow` (M66 `wkck84tf`). Shared by every workflow of the registry.
 *
 *   c4s stop-workflow <id>
 *
 * One `POST /api/workflow-runs/:id/stop`. With the run's loop running in the
 * server it sets the stop marker and aborts the turn in progress; the loop
 * leaves at its next checkpoint and the run then reads `interrupted` (resume it
 * with `c4s run-workflow --resume <id>`). A run without a loop in process
 * (`waiting`, `interrupted`, `done`, `not-started`) comes back unchanged. Prints `{ id, state }`
 * — the state the server derived at the moment of its answer. Idempotent.
 *
 * 2.2.43 (M66 `ewp8o2w6`): a run in the start queue whose dequeue has not
 * begun is cancelled — `cancelled: true`, the state `not-started` (a new
 * start) or the file's (a resume: `waiting` or `interrupted`) — also for a
 * head in dequeue that got the cancel mark. A head past its
 * decided start is stopped instead — `cancelTooLate: true`, the state
 * `deferred`. A repeated call returns the same state without `cancelled`.
 * The command stops the run at its next checkpoint or cancels its entry in
 * the start queue; it prints `{ id, state, cancelled?, cancelTooLate? }`, the
 * state also `deferred` or `not-started`.
 *
 *   c4s stop-workflow silnik-workflow-2   # a queued new start: { id, state: not-started, cancelled: true }
 */
export async function runStopWorkflow(args: ParsedArgs): Promise<void> {
  if (args.positional.length !== 1) {
    throw new CliError(
      'INVALID_ARGS',
      args.positional.length === 0
        ? 'stop-workflow takes the run id'
        : `stop-workflow takes one run id, got ${args.positional.length}: ${args.positional.join(' ')}`,
      'run `c4s stop-workflow <id>` — the id is the run file name without `.json`',
    );
  }
  const id = args.positional[0]!;
  const stopped = ((await delegatePost(args, `/workflow-runs/${encodeURIComponent(id)}/stop`, {})) ?? {}) as {
    id?: unknown;
    state?: unknown;
    cancelled?: unknown;
    cancelTooLate?: unknown;
  };
  writeOutput(
    {
      id: stopped.id ?? id,
      state: stopped.state,
      ...(stopped.cancelled === true ? { cancelled: true } : {}),
      ...(stopped.cancelTooLate === true ? { cancelTooLate: true } : {}),
    },
    args,
  );
}

export const stopWorkflowCommand: CliCommandContribution = {
  name: 'stop-workflow',
  executionMode: 'server-delegating',
  operation: 'stop_workflow',
  output: { unit: 'one workflow run and its state at the moment of the answer', fields: ['id', 'state', 'cancelled', 'cancelTooLate'] },
  flags: [],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS', 'WORKFLOW_RUN_NOT_FOUND'],
  handler: (args) => runStopWorkflow(args),
};
