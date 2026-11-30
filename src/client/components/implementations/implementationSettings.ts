import { CODE_WRITE_CAPABILITY_NAME } from '../../../shared/root-kinds.js';
import { IMPLEMENTATION_GATES } from '../../../shared/implementations.js';
import type { SettingsContribution } from '../settings/registry.js';

/**
 * 2.1.103 — M65 `Project Settings (L17) > Strona ustawień` (`9zd3z8sa`):
 *
 * | Karta | Kotwica URL | Grupa | Waga | Warunek widoczności | Zakres | Wymaga możliwości |
 * |---|---|---|---|---|---|---|
 * | `Implementation` | `#implementation` | `Agent` | 50 | | projekt | |
 *
 * | Element | Karta | Waga | Rodzaj | Wartość | … | Komunikat efektu |
 * |---|---|---|---|---|---|---|
 * | `Gates` | `#implementation` | 10 | `select` — `none`, `wave`, `unit` | `implementation.gates` | | `Applies to implementations started from now on.` |
 * | `Review` | `#implementation` | 20 | `toggle` | `implementation.review` | | (same) |
 * | `Max rounds` | `#implementation` | 30 | `text` | `implementation.maxRounds` | | (same) |
 *
 * | Element | Rodzaj | Tekst |
 * |---|---|---|
 * | `(karta #implementation)` | `nota karty` | `Checks run after each build are configured in .claude4spec/config.json (implementation.checks).` |
 *
 * 2.1.109: `implementation.checks` has no element — it is edited in the file
 * only; the card's note (its `description`) says where.
 *
 * The empty `Wymaga możliwości` cells inherit the module's requirement
 * (`code-write`, M65 `kku0ujzx`): a project without it has neither the card
 * nor its keys. The values are copied into a NEW implementation's file only.
 */
export const IMPLEMENTATION_EFFECT = 'Applies to implementations started from now on.';

/** The note of the `#implementation` card (M65 `9zd3z8sa`, 2.1.109). */
export const IMPLEMENTATION_CHECKS_NOTE =
  'Checks run after each build are configured in .claude4spec/config.json (implementation.checks).';

/** `implementation.maxRounds`: from 1 to 10 (M65 `8chskqxk`) — also checked by the server. */
export const MAX_ROUNDS_RANGE = { min: 1, max: 10 } as const;

const REQUIRES = [CODE_WRITE_CAPABILITY_NAME] as const;

export const IMPLEMENTATION_SETTINGS: SettingsContribution = {
  cards: [
    {
      anchor: 'implementation',
      title: 'Implementation',
      description: IMPLEMENTATION_CHECKS_NOTE,
      group: 'Agent',
      weight: 50,
      owner: 'brief-implementation',
      scope: 'project',
      requires: REQUIRES,
    },
  ],
  elements: [
    {
      id: 'implementation-gates',
      card: 'implementation',
      weight: 10,
      kind: 'select',
      owner: 'brief-implementation',
      requires: REQUIRES,
      configKey: ['implementation', 'gates'],
      label: 'Gates',
      effectMessage: IMPLEMENTATION_EFFECT,
      useOptions: () => IMPLEMENTATION_GATES.map((g) => ({ value: g, label: g })),
    },
    {
      id: 'implementation-review',
      card: 'implementation',
      weight: 20,
      kind: 'toggle',
      owner: 'brief-implementation',
      requires: REQUIRES,
      configKey: ['implementation', 'review'],
      label: 'Review',
      effectMessage: IMPLEMENTATION_EFFECT,
    },
    {
      id: 'implementation-max-rounds',
      card: 'implementation',
      weight: 30,
      kind: 'text',
      integer: true,
      owner: 'brief-implementation',
      requires: REQUIRES,
      configKey: ['implementation', 'maxRounds'],
      label: 'Max rounds',
      effectMessage: IMPLEMENTATION_EFFECT,
      validate: (value) =>
        typeof value === 'number' && Number.isInteger(value) && value >= MAX_ROUNDS_RANGE.min && value <= MAX_ROUNDS_RANGE.max
          ? null
          : { error: `A whole number from ${MAX_ROUNDS_RANGE.min} to ${MAX_ROUNDS_RANGE.max}.` },
    },
  ],
};
