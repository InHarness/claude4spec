import type { FieldDeclaration } from '../settings/field-registry.js';
import { PROJECT_COMMANDS_KEY, projectCommandsError } from '../../shared/project-commands.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';

/**
 * 2.1.117 — M68 `Project Settings (L17) > Plik konfiguracyjny` (`v38b9gxj`):
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga |
 * |---|---|---|---|---|---|---|---|
 * | `commands` | lista obiektów `{ id, kind, run, timeoutSeconds }` | `[]` | `id` niepuste, unikalne, w kebab-case; `kind` ∈ `check` \| `setup` \| `other`; `run` niepuste; `timeoutSeconds` od 1 do 3600 | `per-operacja` | nie | nie | |
 *
 * Hand-edited only (`Zapis przez API: nie`): PATCH drops it, and its whole rule
 * is applied when the file is read (`config.ts`); the `validate` below is the
 * same rule, for the registry row. The file's migration step `4 → 5`
 * (`implementation.checks` → `commands`) lives in `config.ts`
 * (`migrateConfigToV5`).
 *
 * 2.2.8 (brief §1.5, L19 `5r0h4h6i`): M68 requires the subject `commands`, and
 * every layer section inherits it — the key exists only in a project whose
 * Capability Model has `commands`. Elsewhere it is kept in the file
 * byte-for-byte, is not validated and is not returned by `GET /api/config`.
 */
export const PROJECT_COMMANDS_SETTINGS_FIELDS: FieldDeclaration[] = [
  {
    key: PROJECT_COMMANDS_KEY,
    owner: 'project-commands',
    // A list of objects — the closed type set has no such shape, so `object`
    // (an array passes it) and the rule does the rest.
    type: 'object',
    default: [],
    validate: (value) => {
      const error = projectCommandsError(value);
      return error ? { ok: false, error } : { ok: true };
    },
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: false,
    requires: [...MODULE_REQUIREMENTS.M68!],
  },
];
