import type { FieldDeclaration } from '../settings/field-registry.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';
import { IMPLEMENTATION_GATES } from '../../shared/implementations.js';
import { DEFAULT_IMPLEMENTATION_SETTINGS, MAX_ROUNDS_MAX, MAX_ROUNDS_MIN } from './implementation-file.js';

/**
 * 2.1.103 — M65 `Project Settings (L17) > Plik konfiguracyjny` (`8chskqxk`):
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga możliwości |
 * |---|---|---|---|---|---|---|---|
 * | `implementation.gates` | enum | `none` | `none` \| `wave` \| `unit` | `per-operacja` | nie | tak | |
 * | `implementation.review` | boolean | `true` | | `per-operacja` | nie | tak | |
 * | `implementation.maxRounds` | integer | `3` | od 1 do 10 | `per-operacja` | nie | tak | |
 *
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
];
