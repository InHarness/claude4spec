import type { FieldDeclaration } from './field-registry.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';
import { implementationChecksError } from '../../shared/implementations.js';

/**
 * 2.1.109 — `implementation.checks`:
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga możliwości |
 * |---|---|---|---|---|---|---|---|
 * | `implementation.checks` | lista obiektów `{ name, run, timeoutSeconds }` | `[]` | `name` unikalne i niepuste, `run` niepuste, `timeoutSeconds` od 1 do 3600 | `per-operacja` | nie | nie | |
 *
 * Hand-edited only (`Zapis przez API: nie`): PATCH drops it silently, and its
 * rule is applied when the file is read (`config.ts`); the `validate` below is
 * the same rule, for the registry row. The file's step `4 → 5` moves it into
 * `commands` (M68); the brief implementation's `Checki` key still reads it
 * (`./run-commands.ts`). An empty list is no check.
 *
 * 2.1.129 (M65 `t7fw7nwq`): `implementation.gates`, `.review` and `.maxRounds`
 * are gone with the module's `Project Settings (L17)` section — the settings of
 * a workflow are not the project's (M66 `84y3pgo2`): the template
 * `brief-implementation` declares `gates`, `review` and `maxRounds`, and their
 * values are chosen when a run starts.
 *
 * 2.1.129 (module dependencies: M65 no longer requires M26): the row of the
 * legacy key lives with the settings module, which still reads and migrates
 * it (`../config.ts`, step `4 → 5`); the brief implementation names the key
 * only (`../implementations/workflow.ts`), with no import of the field registry.
 */
const requires = () => [...MODULE_REQUIREMENTS.M65!];

export const IMPLEMENTATION_SETTINGS_FIELDS: FieldDeclaration[] = [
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
