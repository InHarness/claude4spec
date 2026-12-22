import type { FieldDeclaration } from '../settings/field-registry.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';

/**
 * 0.2.113 — `writingStyle`, declared by the writing-styles module.
 *
 * Two effect classes (2.2.26, M15 `u8umzmas`):
 *  - `context-rebuild` — the value feeds the project's active plugin set, so a
 *    save invalidates the built `ProjectContext` and the next request runs on the
 *    rebuilt one, with no process restart;
 *  - `new-thread`, not `per-turn` — the style is settled on a thread's FIRST turn
 *    and a running or resumed thread keeps the `<binding_skill/>` block it started
 *    with. Unlike the path scope it does not lock a resume — the thread simply
 *    keeps its style (see `resolveThreadPromptConfig`).
 */
export const WRITING_STYLE_SETTINGS_FIELDS: FieldDeclaration[] = [
  {
    key: 'writingStyle',
    owner: 'writing-styles',
    // 2.1.89 (M15 `ponc12lm`, L17 `Wymaga możliwości`): the row inherits M15's
    // `Moduł wymaga` = `pages` — without it GET /config does not return the key
    // and PATCH skips it.
    requires: MODULE_REQUIREMENTS.M15,
    type: 'string|null',
    default: null,
    // `null`, or a slug `listSelectable()` offers at the moment of the write.
    // 2.2.26 (M13 `m13actv0`, M58 `d4zumign`): plugin styles there come from the
    // OFFER — a style the type filter keeps inactive is selectable; one whose
    // plugin is on the project's plugin blacklist is not.
    validate: (value, ctx) =>
      typeof value === 'string' && !ctx.skillRegistry.isSelectable(value)
        ? { ok: false, error: `writingStyle "${value}" ${ctx.skillRegistry.unselectableReason(value)}` }
        : { ok: true },
    effect: ['context-rebuild', 'new-thread'],
    resumeLock: false,
    apiWritable: true,
  },
];
