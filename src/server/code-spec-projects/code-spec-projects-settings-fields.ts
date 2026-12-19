import type { FieldDeclaration } from '../settings/field-registry.js';

/**
 * 2.1.93 — M64 `Project Settings (L17) > Plik konfiguracyjny` (`55smxc9f`).
 *
 * 2.2.8 (M64 `88s95dfu`, M77 `m5rt1n64`, config file v6): the module declares
 * no key any more. `code.specProjects` is gone — a spec project of a code
 * project is the target of an `access` entry holding the whole
 * `#spec-projects` package (`releases:read`, `patches:write`); the step
 * `5 → 6` of the config file moves the former list there
 * (`migrateConfigToV6`). The list is kept so the settings layer still
 * assembles the module's table.
 */
export const CODE_SPEC_PROJECTS_SETTINGS_FIELDS: FieldDeclaration[] = [];
