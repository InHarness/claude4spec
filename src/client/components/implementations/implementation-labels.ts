import type { ImplementationStateValue, ImplementationUnitStatus } from '../../../shared/implementations.js';

/**
 * 2.1.103 (M65 L5) — the English labels of the implementation views (L5
 * `Język stringów`). The values stay the file's own; only the words shown are here.
 */
export const IMPLEMENTATION_STATE_LABEL: Record<ImplementationStateValue, string> = {
  running: 'running',
  waiting: 'waiting',
  interrupted: 'interrupted',
  done: 'done',
};

export const IMPLEMENTATION_STATE_COLOR: Record<ImplementationStateValue, string> = {
  running: 'var(--c-accent)',
  waiting: 'var(--c-yellow-ink)',
  interrupted: 'var(--c-red, #c45a3b)',
  done: 'var(--c-green)',
};

export const UNIT_STATUS_COLOR: Record<ImplementationUnitStatus, string> = {
  pending: 'var(--c-muted)',
  building: 'var(--c-accent)',
  verifying: 'var(--c-accent)',
  reviewing: 'var(--c-accent)',
  committed: 'var(--c-green)',
};

const WAITING_REASON_LABEL: Record<string, string> = {
  gate: 'Gate — the loop stops here for you',
  'max-rounds': 'The unit reached its round limit',
  'unclear-state': 'The working tree or HEAD is not what the loop expected',
  'no-valid-result': 'A role gave no valid result',
};

/** The waiting reason in the user's words; an unknown value shows as it is. */
export function waitingReasonLabel(reason: string): string {
  return WAITING_REASON_LABEL[reason] ?? reason;
}
