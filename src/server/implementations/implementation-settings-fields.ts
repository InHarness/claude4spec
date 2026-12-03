import type { FieldDeclaration } from '../settings/field-registry.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';
import { IMPLEMENTATION_GATES, implementationChecksError } from '../../shared/implementations.js';

/** 2.1.115 — the defaults of `implementation.*` (M65 `8chskqxk`), the module's own: the implementation file is gone. */
export const IMPLEMENTATION_SETTINGS_DEFAULTS = Object.freeze({
  gates: 'none' as const,
  review: true,
  maxRounds: 3,
});

/** The bounds of `implementation.maxRounds`. */
export const IMPLEMENTATION_MAX_ROUNDS_MIN = 1;
export const IMPLEMENTATION_MAX_ROUNDS_MAX = 10;

/**
 * 2.1.103 — M65 `Project Settings (L17) > Plik konfiguracyjny` (`8chskqxk`):
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga możliwości |
 * |---|---|---|---|---|---|---|---|
 * | `implementation.gates` | enum | `none` | `none` \| `wave` \| `unit` | `per-operacja` | nie | tak | |
 * | `implementation.review` | boolean | `true` | | `per-operacja` | nie | tak | |
 * | `implementation.maxRounds` | integer | `3` | od 1 do 10 | `per-operacja` | nie | tak | |
 * | `implementation.checks` | lista obiektów `{ name, run, timeoutSeconds }` | `[]` | `name` unikalne i niepuste, `run` niepuste, `timeoutSeconds` od 1 do 3600 | `per-operacja` | nie | nie | |
 *
 * 2.1.109: `implementation.checks` is hand-edited only (`Zapis przez API: nie`):
 * PATCH drops it silently, and its rule is applied when the file is read
 * (`config.ts`); the `validate` below is the same rule, for the registry row.
 * 2.1.115: the keys are the `Przebieg kroku` keys of the workflow
 * `brief-implementation` (`./workflow.ts`, M65 `q3lmevyu`): `checks` → `Checki`,
 * `review` → switches the step assessment `reviewer` off, `maxRounds` →
 * `Rundy poprawek`, `gates` → `Bramki` (`wave` = `grupa`, `unit` = `krok`).
 * The values are read only when a NEW run is founded and are copied into its
 * run file (`settings`, by the M66 engine); a change never touches an existing run.
 * An empty `implementation.checks` is no check: the engine behaves as without checks.
 * The empty `Wymaga możliwości` cells inherit the module's `Moduł wymaga`
 * (`code-write`, M65 `kku0ujzx`), so a project without `code-write` does not
 * have the keys (M26 `hozcm4w5`).
 */
const requires = () => [...MODULE_REQUIREMENTS.M65!];

export const IMPLEMENTATION_SETTINGS_FIELDS: FieldDeclaration[] = [
  {
    key: 'implementation.gates',
    owner: 'brief-implementation',
    requires: requires(),
    type: { enum: IMPLEMENTATION_GATES },
    default: IMPLEMENTATION_SETTINGS_DEFAULTS.gates,
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'implementation.review',
    owner: 'brief-implementation',
    requires: requires(),
    type: 'boolean',
    default: IMPLEMENTATION_SETTINGS_DEFAULTS.review,
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'implementation.maxRounds',
    owner: 'brief-implementation',
    requires: requires(),
    type: 'integer',
    default: IMPLEMENTATION_SETTINGS_DEFAULTS.maxRounds,
    validate: (value) =>
      (value as number) >= IMPLEMENTATION_MAX_ROUNDS_MIN && (value as number) <= IMPLEMENTATION_MAX_ROUNDS_MAX
        ? { ok: true }
        : { ok: false, error: `implementation.maxRounds must be from ${IMPLEMENTATION_MAX_ROUNDS_MIN} to ${IMPLEMENTATION_MAX_ROUNDS_MAX}` },
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'implementation.checks',
    owner: 'brief-implementation',
    requires: requires(),
    // A list of objects — the closed type set has no such shape, so `object`
    // (an array passes it) and the rule does the rest.
    type: 'object',
    default: [],
    validate: (value) => {
      const error = implementationChecksError(value);
      return error ? { ok: false, error } : { ok: true };
    },
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: false,
  },
];
