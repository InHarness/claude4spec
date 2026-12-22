import { useWritingStyles } from '../../hooks/useWritingStyles.js';
import { EFFECT, type SettingsContribution } from '../settings/registry.js';
import { writingStyleOptionLabel } from '../../../shared/writing-styles.js';

/**
 * 0.2.113 — the writing-styles module's element on the Project card. The choice
 * reaches the first turn of a NEW conversation; a running one keeps the style it
 * started with. 2.2.26: the save also rebuilds the project context (server-side).
 */
export const WRITING_STYLE_SETTINGS: SettingsContribution = {
  elements: [
    {
      id: 'writing-style',
      card: 'project',
      weight: 40,
      kind: 'select',
      owner: 'writing-styles',
      // 2.1.89 (M15 `ponc12lm`): M15 exists only with `pages`.
      requires: ['pages'],
      configKey: ['writingStyle'],
      label: 'Writing style',
      nullOption: '(none — default tone)',
      help: 'The convention every piece of specification content in this project follows.',
      effectMessage: EFFECT.writingStyle,
      useOptions: () =>
        useWritingStyles().data?.available.map((s) => ({
          value: s.slug,
          // M15 L17 `m6ukdbsc`: the option carries its source badge from the M15 map (`ssh0om79`).
          label: writingStyleOptionLabel(s),
        })),
      validate: (_value, { config }) =>
        config.writingStyleUnavailable ? { warning: `The saved style is unavailable: ${config.writingStyleUnavailable.reason}` } : null,
    },
  ],
};
