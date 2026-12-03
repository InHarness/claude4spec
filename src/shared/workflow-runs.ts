/**
 * M66 (Workflow Runs) — the root kind of the workflow run files (`quedwol5`,
 * `zqxu0hmm`). One hidden root in the spec directory: no facade, outside every
 * release, denied to the agent's direct file access, and written by the
 * workflow loop alone (`zapis = nie`).
 *
 * The run root is recognised by this kind, never by its id; its directory comes
 * from the kind's registry entry, never spelled here (M66 `0funew1v`,
 * no-hardcode assert).
 */

import { systemRootDir, type SystemRootKind } from './root-kinds.js';

/** The root kind M66 declares and alone consumes. */
export const WORKFLOW_RUNS_KIND = 'workflow-runs' as const satisfies SystemRootKind;

/**
 * The directory of workflow run files, relative to the project directory —
 * resolved from the {@link WORKFLOW_RUNS_KIND} kind's declaration.
 */
export const WORKFLOW_RUNS_DIR: string = systemRootDir(WORKFLOW_RUNS_KIND);

/**
 * M66 (`666gobpq`, database-table `chat-thread`) — the pin of a workflow
 * sub-thread to a step of a run: column `chat_thread.workflow_step_pin`, JSON
 * `{ runPath, role, stepId?, partId? }`. `runPath` is relative to the root of
 * the {@link WORKFLOW_RUNS_KIND} kind (`<id>.json`, M66 `0funew1v` key shape),
 * `role` the role of the step. Written once, when the workflow loop founds the
 * sub-thread, and never changed. No invariant with the context type: the pin is
 * shared by every value.
 */
export interface WorkflowStepPin {
  runPath: string;
  role: string;
  stepId?: string;
  partId?: string;
}
