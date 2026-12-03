import type { WorkflowRunState, WorkflowStepStatus } from '../../../shared/workflow-runs.js';

/**
 * 2.1.113 (M66 L5 `k4f5501k`) — the English labels of the workflow run views
 * (L5 `Język stringów`). The values stay the file's own; only the words shown are here.
 */
export const WORKFLOW_RUN_STATE_LABEL: Record<WorkflowRunState, string> = {
  running: 'running',
  waiting: 'waiting',
  interrupted: 'interrupted',
  done: 'done',
};

export const WORKFLOW_RUN_STATE_COLOR: Record<WorkflowRunState, string> = {
  running: 'var(--c-accent)',
  waiting: 'var(--c-yellow-ink)',
  interrupted: 'var(--c-red, #c45a3b)',
  done: 'var(--c-green)',
};

export const WORKFLOW_STEP_STATUS_COLOR: Record<WorkflowStepStatus, string> = {
  pending: 'var(--c-muted)',
  writing: 'var(--c-accent)',
  assessing: 'var(--c-accent)',
  committed: 'var(--c-green)',
};

/** The engine's reasons (M66 `2cfcivj6`) and the known reasons of the registered workflows. */
const WAITING_REASON_LABEL: Record<string, string> = {
  gate: 'Gate — the loop stops here for you',
  'max-rounds': 'The step reached its round limit',
  'unclear-state': 'The working tree or HEAD is not what the loop expected',
  'no-valid-result': 'A role gave no valid result',
  'role-question': 'A role asked a question',
  'plan-changed': 'The input plan changed during the run',
};

/** The waiting reason in the user's words; an unknown value (a workflow's own) shows as it is. */
export function workflowWaitingReasonLabel(reason: string): string {
  return WAITING_REASON_LABEL[reason] ?? reason;
}
