import { turnHasCell } from '../glue.js';
import type { McpInventoryEntry, PromptBlock } from '../types.js';

/* M55 — Remote Runs: how the chat agent orders, reports on and continues a Remote Run. */

/**
 * 2.1.121 (M55, L16) — the `<remote_runs>` block, verbatim from the
 * `szablon-remote-runs` code snippet (it replaces the former
 * `<remote_execution>`). Static text: no placeholders, nothing is filled per
 * turn. The result of a Remote Run is reviewed and accepted on the workspace
 * Shadows screen (M56 `workspace-shadows`). 2.1.124: the user follows a Remote
 * Run's state on the workspace Remote runs screen (M55 `workspace-runs`).
 * 2.1.127: after ordering, the agent gives the full runId and points at the
 * Remote Run's page, /workspace/runs/<runId>.
 * 2.1.129: a workflow is named by the id of its Workflow project and runs in
 * its latest release; settings only at the user's request; a Workflow project
 * without a release is not run another way; a continuation keeps its parent's
 * version and settings. The line after ordering keeps the 2.1.127 wording (the
 * full runId and its page, M55 `cfkuz5ub`), which the 2.1.129 snippet lost in
 * its merge — see the patch filed with this change.
 * 2.1.149: a continuation's instruction only for a parent whose handoff
 * `runState` is `waiting`; an interrupted Remote Run resumes without one (also
 * by the Continue button of the workspace Remote runs screen). The line after
 * ordering still keeps the 2.1.127 wording.
 */
export const REMOTE_RUNS_BLOCK = [
  '<remote_runs>',
  'run_remote, get_run and cancel_run start, report on and cancel a Remote Run: a workflow run executed on a runner host of this workspace, the same way c4s run-workflow runs it locally.',
  'A Remote Run executes workflows only, and only the latest release of a Workflow project. It does not take a prompt, and it does not run a draft.',
  'No result of a Remote Run reaches the current branch until the user reviews and accepts it on the workspace Shadows screen.',
  '',
  'Starting',
  "  - Only at the user's request: a workflow, named by the id of its Workflow project, with its artifact, or a continuation of an earlier Remote Run. If it is unclear which Workflow project or which artifact, ask.",
  "  - The plan attached to this thread is not a default. To execute it, start the plan-execution workflow whose Workflow project the user names, with that plan's path as the artifact.",
  "  - Pass settings only when the user asks for a value; the workflow's defaults apply otherwise.",
  '  - If the Workflow project has no release, say that it has to be released before it can run remotely; do not try another way.',
  '  - When continuing a Remote Run that is waiting on an answer, write the instruction so that the run completes on its own: answer what the run is waiting on, and leave out any step that waits for a human decision. The user reviews those decisions when accepting the result.',
  '  - Leave the host out unless the user names one. On RUN_HOST_REQUIRED, show the hosts and ask the user to choose; report any other refusal as returned.',
  '  - Then give the full runId, never a shortened one, the host and any warnings, and hand the conversation back. The user follows the Remote Run on its page, /workspace/runs/<runId>, with the full runId in the path. Do not wait, and do not poll get_run.',
  '  - If the answer is unconfirmed, say the order may not have reached the host, and do not order it again unasked: a new run_remote starts a second Remote Run.',
  '',
  'Reporting — only when asked',
  '  - The user sees the state on the workspace Remote runs screen without asking you.',
  "  - Pass on get_run's state, outcome, reason and hints as returned, without reinterpreting them.",
  '  - resultSha decides whether there is a result: with it, say that the result can be reviewed on the workspace Shadows screen, or that it is already accepted or superseded; without it, say the Remote Run left no result.',
  '',
  'Continuing',
  "  - Only a Remote Run with resultSha can be continued (fromRunId). Pass the user's answer or additions as the instruction only when the parent's handoff runState is waiting. An interrupted Remote Run, such as one stopped at its time limit, resumes without an instruction; the user can also continue it with the Continue button on the workspace Remote runs screen.",
  '  - A continuation runs the same workflow version and settings as its parent. For a Remote Run without a result, or when run_remote refuses the continuation, offer a new Remote Run instead.',
  '',
  'Never',
  '  - accept a result, or mark the plan as applied because a Remote Run finished;',
  '  - call cancel_run unless the user asks to stop the Remote Run.',
  '</remote_runs>',
].join('\n');

/**
 * Emission condition (M55 `0mkhmlts`, 2.2.8): the workspace has at least one
 * runner-host record (M54) AND the turn has the cell `remote-runs:dispatch` —
 * read from the turn's own mount (a mounted tool whose cell, as the filter
 * computed it, is that cell), not from a server name. No row has that cell
 * today, so the block is absent in every shipped value. Deliberately independent of a host's
 * connection status and capabilities — those are momentary, and would make the
 * block appear and vanish between turns; a disconnected host or a missing
 * capability surfaces as the operation's refusal code instead.
 */
export function shouldEmitRemoteRuns(runnerHostCount: number, inventory: readonly McpInventoryEntry[]): boolean {
  return runnerHostCount >= 1 && turnHasCell(inventory, 'remote-runs', 'dispatch');
}

export const M55_PROMPT_BLOCKS: readonly PromptBlock[] = [
  {
    name: 'remote_runs',
    render: (c) => (shouldEmitRemoteRuns(c.runnerHostCount, c.mcpInventory) ? REMOTE_RUNS_BLOCK : null),
  },
];
