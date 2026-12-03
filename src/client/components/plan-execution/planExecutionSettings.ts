import type { SettingsContribution } from '../settings/registry.js';

/**
 * 2.1.113 — M63 `Project Settings (L17) > Strona ustawień` (`njdhxwdm`):
 *
 * | Karta | Kotwica URL | Grupa | Waga | Warunek widoczności | Zakres | Wymaga możliwości |
 * |---|---|---|---|---|---|---|
 * | `Plan execution` | `#plan-execution` | `Agent` | 60 | | projekt | |
 *
 * | Element | Karta | Waga | Rodzaj | Wartość | … | Komunikat efektu |
 * |---|---|---|---|---|---|---|
 * | `Review` | `#plan-execution` | 10 | `toggle` | `planExecution.review` | | `Applies to plan executions started from now on.` |
 * | `Max rounds` | `#plan-execution` | 20 | `text` | `planExecution.maxRounds` | | (same) |
 *
 * The empty `Wymaga możliwości` cells inherit the module's requirement
 * (`pages`, M63 `gwwpggbk`): a project without it has neither the card nor its
 * keys. The values are copied into a NEW run's file only.
 */
export const PLAN_EXECUTION_EFFECT = 'Applies to plan executions started from now on.';

/** `planExecution.maxRounds`: from 1 to 10 (M63 `ks6yu53l`) — also checked by the server. */
export const PLAN_EXECUTION_MAX_ROUNDS_RANGE = { min: 1, max: 10 } as const;

const OWNER = 'plan-execution';
const REQUIRES = ['pages'] as const;

export const PLAN_EXECUTION_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'plan-execution',
      title: 'Plan execution',
      group: 'Agent',
      weight: 60,
      owner: OWNER,
      scope: 'project',
      requires: REQUIRES,
    },
  ],
  elements: [
    {
      id: 'plan-execution-review',
      card: 'plan-execution',
      weight: 10,
      kind: 'toggle',
      owner: OWNER,
      requires: REQUIRES,
      configKey: ['planExecution', 'review'],
      label: 'Review',
      effectMessage: PLAN_EXECUTION_EFFECT,
    },
    {
      id: 'plan-execution-max-rounds',
      card: 'plan-execution',
      weight: 20,
      kind: 'text',
      integer: true,
      owner: OWNER,
      requires: REQUIRES,
      configKey: ['planExecution', 'maxRounds'],
      label: 'Max rounds',
      effectMessage: PLAN_EXECUTION_EFFECT,
      validate: (value) =>
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= PLAN_EXECUTION_MAX_ROUNDS_RANGE.min &&
        value <= PLAN_EXECUTION_MAX_ROUNDS_RANGE.max
          ? null
          : { error: `A whole number from ${PLAN_EXECUTION_MAX_ROUNDS_RANGE.min} to ${PLAN_EXECUTION_MAX_ROUNDS_RANGE.max}.` },
    },
  ],
};
