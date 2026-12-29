import { turnHasCell } from '../glue.js';
import type { McpInventoryEntry, PromptBlock } from '../types.js';

/* M66 — workflow dispatch: how the chat agent starts, answers, stops and reads workflow runs. */

/**
 * 2.1.193 (M66) — the `<workflow_dispatch>` block, verbatim from the
 * `szablon-workflow-dispatch` code snippet. Static text: nothing is filled per
 * turn. 2.2.8 (M66 `k9z3melm`): emitted when the turn has the cell
 * `workflow-runs:dispatch` — read from the turn's own mount (a mounted tool
 * whose cell, as the turn's cell filter computed it, is that cell), so the block
 * follows the filter (row, `except`, turn modifiers) rather than a server name.
 * It does not depend on the runner-host registry. 2.2.18: the cell reaches a
 * turn through the `chat` row's `others` where the project type's mode toward
 * others lets it (an Agent project), so the block follows that turn.
 * 2.2.43 (M66 `k9z3melm`): points 2–4 — a dispatch to a busy repository is
 * queued, a queued run may fail to start (a message says why), and
 * `stop_workflow` drops a queued run.
 */
export const WORKFLOW_DISPATCH_BLOCK = [
  '<workflow_dispatch>',
  'run_workflow, stop_workflow and get_run_overview of dispatch-tools start, resume, answer, stop and read workflow runs in the projects of this workspace, on this machine.',
  '',
  '  - A dispatch returns at once, as soon as the run is accepted. Do not wait for the run, and do not poll get_run_overview or get_run.',
  '  - If the repository is busy with another run, your run is queued and starts by itself when it frees up; it comes back to this thread the usual way.',
  '  - A queued run may fail to start — then a message says why.',
  '  - To drop a queued run, call `stop_workflow` with its `runId`.',
  '  - Every waiting and every end of a run you dispatched, local or Remote Run, comes back to this thread as a message starting with "Run update".',
  '  - On such a message, answer the run yourself, with run_workflow and runId plus answer for a local run, or with run_remote and fromRunId plus instruction for a Remote Run; or act on its result; or ask the user in this thread when the decision is theirs.',
  '  - You resume, answer and stop only runs dispatched from this project.',
  '  - You never activate another project. On PROJECT_NOT_READY, tell the user which project needs their action.',
  '</workflow_dispatch>',
].join('\n');

export function shouldEmitWorkflowDispatch(inventory: readonly McpInventoryEntry[]): boolean {
  return turnHasCell(inventory, 'workflow-runs', 'dispatch');
}

export const M66_PROMPT_BLOCKS: readonly PromptBlock[] = [
  {
    name: 'workflow_dispatch',
    render: (c) => (shouldEmitWorkflowDispatch(c.mcpInventory) ? WORKFLOW_DISPATCH_BLOCK : null),
  },
];
