import type { FieldDeclaration } from '../settings/field-registry.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';

/**
 * 2.1.93 — M64 `Project Settings (L17) > Plik konfiguracyjny` (`55smxc9f`):
 *
 * | Klucz | Typ | Default | Walidacja | Klasa efektu | Blokada wznowienia | Zapis przez API | Wymaga możliwości |
 * |---|---|---|---|---|---|---|---|
 * | `code.specProjects` | string[] | `[]` | a list of project ids; an entry outside the workspace, without briefs, duplicated or equal to the current project's id is NOT a validation error | `per-operacja` | nie | tak | (the module's: `code-root`) |
 *
 * Type check only — no field rule: none of the four kinds of a hanging entry
 * refuses a save (M64 `ukz30svw`: the entry stays in the file and its status
 * tells what happened). The empty `Wymaga możliwości` cell inherits the
 * module's `Moduł wymaga` (`code-root`, M64 `mj4u0rz8`), so a project without
 * `code-root` does not have the key (M26 `hozcm4w5`).
 */
export const CODE_SPEC_PROJECTS_SETTINGS_FIELDS: FieldDeclaration[] = [
  {
    key: 'code.specProjects',
    owner: 'code-spec-projects',
    requires: [...MODULE_REQUIREMENTS.M64!],
    type: 'string[]',
    default: [],
    effect: 'per-operation',
    resumeLock: false,
    apiWritable: true,
  },
];
