import type { WorkflowNodeInstanceStatus, WorkflowRunState } from '../../../shared/workflow-runs.js';

/**
 * 2.1.113 (M66 L5 `k4f5501k`) — the English labels of the workflow run views
 * (L5 `Język stringów`). The values stay the file's own; only the words shown are here.
 */
export const WORKFLOW_RUN_STATE_LABEL: Record<WorkflowRunState, string> = {
  running: 'running',
  waiting: 'waiting',
  interrupted: 'interrupted',
  done: 'done',
  // 2.2.43 (M66 `m16l0uvt`): the label is not the engine's vocabulary.
  deferred: 'Queued',
  'not-started': 'Not started',
};

export const WORKFLOW_RUN_STATE_COLOR: Record<WorkflowRunState, string> = {
  running: 'var(--c-accent)',
  waiting: 'var(--c-yellow-ink)',
  interrupted: 'var(--c-red, #c45a3b)',
  done: 'var(--c-green)',
  deferred: 'var(--c-accent)',
  'not-started': 'var(--c-muted)',
};

/** 2.1.129 (M66 `vhzwphy5`): the colour of a node instance's status in the instance tree. */
export const WORKFLOW_NODE_INSTANCE_STATUS_COLOR: Record<WorkflowNodeInstanceStatus, string> = {
  pending: 'var(--c-muted)',
  running: 'var(--c-accent)',
  done: 'var(--c-green)',
};

/**
 * 2.1.129 (`get-api-workflow-runs`): a run's progress — the number of its
 * `commit` node instances that ended with a commit (`commitCount`).
 */
export function workflowRunCommitsLabel(count: number): string {
  return count === 1 ? '1 commit' : `${count} commits`;
}

/** The engine's reasons (M66 `2cfcivj6`) and the known reasons of the registered workflows. */
const WAITING_REASON_LABEL: Record<string, string> = {
  'max-rounds': 'The node reached its round limit',
  'unclear-state': 'The working tree or HEAD is not what the loop expected',
  'node-unrunnable': 'A node cannot run in this project',
  'no-valid-result': 'A role gave no valid result',
  'role-question': 'A role asked a question',
  'no-changes': 'A writing role changed nothing',
  'checks-failed': 'The checks failed',
  'plan-changed': 'The input plan changed during the run',
};

/** The waiting reason in the user's words; an unknown value (a workflow's own) shows as it is. */
export function workflowWaitingReasonLabel(reason: string): string {
  return WAITING_REASON_LABEL[reason] ?? reason;
}
