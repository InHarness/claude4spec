// @vitest-environment happy-dom
/**
 * M13 `m26esec` (2.1.58) — the two axes of plugin management on the settings
 * page. Axis B (pool composition) is shown read-only on the Plugin pool card;
 * its base package list is a fact of the workspace (M31), not of the project
 * config file, and the card does not send the user to edit it anywhere.
 */
import { describe, expect, it, vi } from 'vitest';

// The card declarations are data; the plugin boot graph behind the Entities
// card's save hook (tiptap mounting, shared runtime) is not needed to read them.
vi.mock('../../runtime/boot-plugins.js', () => ({ refreshPluginActivation: async () => {} }));

import { PLUGIN_HOST_SETTINGS } from './pluginSettings.js';
import { DISABLED_PLUGINS_KEY } from '../../../server/core/plugin-host/disabled-plugins.js';

describe('[section:4ckqwi8t] #plugins card — axis A only', () => {
  const card = (PLUGIN_HOST_SETTINGS.cards ?? []).find((c) => c.anchor === 'plugins');
  const elements = (PLUGIN_HOST_SETTINGS.elements ?? []).filter((e) => e.card === 'plugins');

  it('[section:4ckqwi8t] is a project card of the Plugins group, weight 5, with no requirement, owned by entity-framework', () => {
    expect(card).toBeDefined();
    expect([card!.title, card!.group, card!.weight, card!.scope, card!.requires, card!.owner]).toEqual([
      'Plugins',
      'Plugins',
      5,
      'project',
      undefined,
      'entity-framework',
    ]);
  });

  it('[ac:ac-sekcja-entities-m26-edytuje-wylacznie] its one element writes the plugin blacklist and no other key', () => {
    expect(elements.map((e) => e.id)).toEqual(['plugins']);
    const [el] = elements;
    expect([el!.label, el!.weight, el!.kind, el!.configKey]).toEqual(['Plugins', 10, 'custom', undefined]);
    expect(el!.keys).toEqual([[DISABLED_PLUGINS_KEY]]);
    expect(el!.effectMessage).toBe('Applied — the project context will be rebuilt on the next request');
  });
});

describe('[section:m26esec] plugin pool card — axis B, read-only', () => {
  const card = (PLUGIN_HOST_SETTINGS.cards ?? []).find((c) => c.anchor === 'plugin-pool');

  it('[section:m26esec] describes the base as the workspace\'s plugin list, not something the workspace switch edits', () => {
    expect(card).toBeDefined();
    const text = card!.description ?? '';
    expect(text).toMatch(/Read-only/);
    expect(text).toMatch(/workspace's plugin list/);
    expect(text).not.toMatch(/workspace switch/i);
    expect(text).not.toMatch(/config/i);
  });

  it('[section:m26esec] edits nothing: no element of the card writes a config key', () => {
    const elements = (PLUGIN_HOST_SETTINGS.elements ?? []).filter((e) => e.card === 'plugin-pool');
    expect(elements.length).toBeGreaterThan(0);
    for (const e of elements) expect('configKey' in e ? (e as { configKey?: unknown }).configKey : undefined).toBeUndefined();
  });
});
