import type { FieldDeclaration } from '../settings/field-registry.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';

/**
 * 2.1.113 — M63 `Project Settings (L17) > Plik konfiguracyjny` (`ks6yu53l`):
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga możliwości |
 * |---|---|---|---|---|---|---|---|
 * | `planExecution.review` | boolean | `true` | | `per-operacja` | nie | tak | |
 * | `planExecution.maxRounds` | integer | `2` | od 1 do 10 | `per-operacja` | nie | tak | |
 *
 * The values are read only when a NEW run is founded and are copied into its
 * file (`settings`); a change never touches an existing run. The empty
 * `Wymaga możliwości` cells inherit the module's `Moduł wymaga` (`pages`,
 * M63 `gwwpggbk`).
 */
export const PLAN_EXECUTION_REVIEW_KEY = 'planExecution.review';
export const PLAN_EXECUTION_MAX_ROUNDS_KEY = 'planExecution.maxRounds';

export const PLAN_EXECUTION_DEFAULTS = { review: true, maxRounds: 2 } as const;
export const PLAN_EXECUTION_MAX_ROUNDS_MIN = 1;
export const PLAN_EXECUTION_MAX_ROUNDS_MAX = 10;

/** M63 `gwwpggbk`: the module exists only in a project with pages. */
export const PLAN_EXECUTION_REQUIRES: readonly string[] = MODULE_REQUIREMENTS.M63!;

export const PLAN_EXECUTION_SETTINGS_FIELDS: FieldDeclaration[] = [
  {
    key: PLAN_EXECUTION_REVIEW_KEY,
    owner: 'plan-execution',
    requires: [...PLAN_EXECUTION_REQUIRES],
    type: 'boolean',
    default: PLAN_EXECUTION_DEFAULTS.review,
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: PLAN_EXECUTION_MAX_ROUNDS_KEY,
    owner: 'plan-execution',
    requires: [...PLAN_EXECUTION_REQUIRES],
    type: 'integer',
    default: PLAN_EXECUTION_DEFAULTS.maxRounds,
    validate: (value) =>
      (value as number) >= PLAN_EXECUTION_MAX_ROUNDS_MIN && (value as number) <= PLAN_EXECUTION_MAX_ROUNDS_MAX
        ? { ok: true }
        : { ok: false, error: `${PLAN_EXECUTION_MAX_ROUNDS_KEY} must be from ${PLAN_EXECUTION_MAX_ROUNDS_MIN} to ${PLAN_EXECUTION_MAX_ROUNDS_MAX}` },
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
];
