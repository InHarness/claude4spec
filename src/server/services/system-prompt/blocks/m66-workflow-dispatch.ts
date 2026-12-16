import { hasServer } from '../glue.js';
import type { PromptBlock } from '../types.js';

/* M66 — workflow dispatch: how the chat agent starts, answers, stops and reads workflow runs. */

/**
 * 2.1.193 (M66) — the `<workflow_dispatch>` block, verbatim from the
 * `szablon-workflow-dispatch` code snippet. Static text: nothing is filled per
 * turn. It is emitted only when `dispatch-tools` is mounted in this turn — the
 * mount itself already requires the `workflow-dispatch` capability and an empty
 * `delegated_by`, so the block follows the tools rather than restating those
 * conditions.
 */
export const WORKFLOW_DISPATCH_BLOCK = [
  '<workflow_dispatch>',
  'run_workflow, stop_workflow and get_run_overview of dispatch-tools start, resume, answer, stop and read workflow runs in the projects of this workspace, on this machine.',
  '',
  '  - A dispatch returns at once, as soon as the run is accepted. Do not wait for the run, and do not poll get_run_overview or get_run.',
  '  - Every waiting and every end of a run you dispatched, local or Remote Run, comes back to this thread as a message starting with "Run update".',
  '  - On such a message, answer the run yourself, with run_workflow and runId plus answer for a local run, or with run_remote and fromRunId plus instruction for a Remote Run; or act on its result; or ask the user in this thread when the decision is theirs.',
  '  - You resume, answer and stop only runs dispatched from this project.',
  '  - You never activate another project. On PROJECT_NOT_READY, tell the user which project needs their action.',
  '</workflow_dispatch>',
].join('\n');

export function shouldEmitWorkflowDispatch(mountedServers: readonly { name: string }[]): boolean {
  return hasServer(mountedServers, 'dispatch-tools');
}

export const M66_PROMPT_BLOCKS: readonly PromptBlock[] = [
  {
    name: 'workflow_dispatch',
    render: (c) => (shouldEmitWorkflowDispatch(c.mcpInventory) ? WORKFLOW_DISPATCH_BLOCK : null),
  },
];
