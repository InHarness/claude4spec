import type { FieldDeclaration } from '../settings/field-registry.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';
import { IMPLEMENTATION_GATES, implementationChecksError } from '../../shared/implementations.js';
import { DEFAULT_IMPLEMENTATION_SETTINGS, MAX_ROUNDS_MAX, MAX_ROUNDS_MIN } from './implementation-file.js';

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
 * The values are read only when a NEW implementation is founded and are copied
 * into its file (`settings`); a change never touches an existing implementation.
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
    default: DEFAULT_IMPLEMENTATION_SETTINGS.gates,
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'implementation.review',
    owner: 'brief-implementation',
    requires: requires(),
    type: 'boolean',
    default: DEFAULT_IMPLEMENTATION_SETTINGS.review,
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
  {
    key: 'implementation.maxRounds',
    owner: 'brief-implementation',
    requires: requires(),
    type: 'integer',
    default: DEFAULT_IMPLEMENTATION_SETTINGS.maxRounds,
    validate: (value) =>
      (value as number) >= MAX_ROUNDS_MIN && (value as number) <= MAX_ROUNDS_MAX
        ? { ok: true }
        : { ok: false, error: `implementation.maxRounds must be from ${MAX_ROUNDS_MIN} to ${MAX_ROUNDS_MAX}` },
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
