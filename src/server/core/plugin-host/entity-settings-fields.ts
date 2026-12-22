import type { FieldDeclaration } from '../../settings/field-registry.js';
import { parseElementsMenu } from '../../config.js';
import { elementsMenuSaveIssues, type ElementsMenuEntry } from '../../../shared/elements-menu.js';

import { DISABLED_PLUGINS_KEY } from './disabled-plugins.js';

export { DISABLED_PLUGINS_KEY };

/**
 * 2.2.26 (M13 `o4ju2d7m`, `m13actv0`) — `disabledPlugins`, declared by the
 * entity framework: the per-project list of plugin PACKAGE NAMES the project
 * turns off. It replaces the type whitelist `entities` (removed; a leftover
 * `entities` key in a file is a key without a registry row — it loads with a
 * warning and stays in the file untouched).
 *
 * Missing = `[]` (no plugin disabled), and `[]` is a valid value. A name outside
 * the effective pool is SAVED, not rejected: it is warned about when the
 * project context is built (the plugin host's partition), not here. No subject
 * requirement — the key is active in every project type, because plugins
 * contribute more than entity types (`m13plset`).
 */
export function entitySettingsFields(): FieldDeclaration[] {
  return [
    {
      key: DISABLED_PLUGINS_KEY,
      owner: 'entity-framework',
      type: 'string[]',
      default: [],
      effect: 'context-rebuild',
      resumeLock: false,
      apiWritable: true,
    },
    {
      // 2.1.50 (M13 `o4ju2d7m`): the ELEMENTS menu layout. Navigation only — it
      // never rebuilds the context; the whole list is replaced (last save wins).
      // `null` removes the key — Reset to default order (M13 `lbqrd6xh`).
      // ASSUMPTION:dev-0001 — the DTO `patch-config-request` types the field as an
      // array only; `null` is how the card's [Save] removes the key.
      key: 'elementsMenu',
      owner: 'entity-framework',
      requires: ['entities'],
      type: 'object',
      default: undefined,
      validate: (value) => {
        let entries: ElementsMenuEntry[];
        try {
          entries = parseElementsMenu(value);
        } catch (err) {
          return { ok: false, error: (err as Error).message };
        }
        // The save rules (2–5) live in `shared/elements-menu.ts`, shared with the
        // settings editor; the first issue refuses the whole save.
        const [issue] = elementsMenuSaveIssues(entries);
        return issue ? { ok: false, error: issue.message } : { ok: true, value: entries };
      },
      effect: 'per-operation',
      resumeLock: false,
      apiWritable: true,
      nullRemovesKey: true,
    },
  ];
}
