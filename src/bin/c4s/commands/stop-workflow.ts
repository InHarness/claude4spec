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
 * (`waiting`, `interrupted`, `done`) comes back unchanged. Prints `{ id, state }`
 * — the state the server derived at the moment of its answer. Idempotent.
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
  };
  writeOutput({ id: stopped.id ?? id, state: stopped.state }, args);
}

export const stopWorkflowCommand: CliCommandContribution = {
  name: 'stop-workflow',
  executionMode: 'server-delegating',
  operation: 'stop_workflow',
  output: { unit: 'one workflow run and its state at the moment of the answer', fields: ['id', 'state'] },
  flags: [],
  errorCodes: [...SERVER_DELEGATING_CODES, 'INVALID_ARGS', 'WORKFLOW_RUN_NOT_FOUND'],
  handler: (args) => runStopWorkflow(args),
};
