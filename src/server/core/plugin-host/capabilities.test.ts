import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../../tests/helpers/fixture-module.js';
import { describe, expect, it, vi } from 'vitest';
import { PluginRegistryImpl } from './registry.js';
import type { PluginManifest } from '../../../shared/plugin-host/manifest.js';
import type { ProjectPluginOverlay } from './types.js';
import { fooManifest } from './__fixtures__/plugins.js';
import { SPEC_PROJECT_TYPE } from '../../project-types/entries.js';
import type { ProjectTypeEntry } from '../../project-types/registry.js';

/** A project type without the `entities` subject: no type is active in it. */
const NO_ENTITIES: ProjectTypeEntry = {
  ...SPEC_PROJECT_TYPE,
  capabilities: { ...SPEC_PROJECT_TYPE.capabilities, subjects: ['pages'] },
};

/** Manifest with one entity contribution (to assert module drop on unregister). */
function entityManifest(over: Partial<PluginManifest> = {}): PluginManifest {
  return {
    name: '@c4s/plugin-with-entity',
    version: '1.0.0',
    hostApiVersion: '^2.0.0',
    onUnregister: () => {},
    contributes: {
      entities: [
        {
          type: 'widget',
          data: FIXTURE_DATA,
          slugPattern: FIXTURE_SLUG_PATTERN,
          payloadVersion: 1,
          label: 'Widget',
          labelPlural: 'Widgets',
          pathPrefix: '/widgets',
          systemPrompt: {
            roleNoun: 'widget',
            mcpToolsLine: 'widget-tools: ...',
          },
        },
      ],
    },
    ...over,
  };
}

describe('M33 — registry capability records', () => {
  it('retains commands + subagents per plugin in listPluginRecords — and no settings', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(fooManifest());
    const records = registry.listPluginRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ name: '@c4s/plugin-foo', version: '0.1.0' });
    expect(records[0]?.commands.map((c) => c.trigger)).toEqual(['foo']);
    expect(records[0]?.subagents.map((s) => s.name)).toEqual(['foo-explore']);
    expect(records[0]).not.toHaveProperty('settings');
  });

  it('unregisterPlugin drops the record + its entity modules WITHOUT calling onUnregister', () => {
    // 0.2.29 inverted the ownership: unwiring capability is the host's, and it
    // happens here; the plugin's optional hook is for its OWN resources and is
    // called by the reload pipeline BEFORE this, never from inside it. Calling
    // it here as well would make a faulty hook able to hold up the host's step.
    const registry = new PluginRegistryImpl();
    const onUnregister = vi.fn();
    registry.registerPlugin(entityManifest({ onUnregister }));
    expect(registry.getAvailable('widget')).not.toBeNull();

    registry.unregisterPlugin('@c4s/plugin-with-entity');
    expect(onUnregister).not.toHaveBeenCalled();
    expect(registry.listPluginRecords()).toHaveLength(0);
    expect(registry.getAvailable('widget')).toBeNull();
  });

  it('exposes the optional onUnregister on the record so the reload pipeline can call it', () => {
    // The loader reads the OLD version's hook off `listPluginRecords()` — this
    // is the only channel it has, so the record must carry it verbatim, and must
    // carry `undefined` when the manifest declared none.
    const registry = new PluginRegistryImpl();
    const onUnregister = vi.fn();
    registry.registerPlugin(entityManifest({ onUnregister }));
    registry.listPluginRecords()[0]?.onUnregister?.();
    expect(onUnregister).toHaveBeenCalledTimes(1);

    const bare = new PluginRegistryImpl();
    const noHook = fooManifest();
    delete (noHook as { onUnregister?: unknown }).onUnregister;
    bare.registerPlugin(noHook);
    expect(bare.listPluginRecords()[0]?.onUnregister).toBeUndefined();
  });

  it('unregisterPlugin is a no-op for an unknown name', () => {
    const registry = new PluginRegistryImpl();
    expect(() => registry.unregisterPlugin('@c4s/nope')).not.toThrow();
  });

  it('[section:m13pool0] a second base plugin contributing a held type is refused — the slot stays its first owner\'s until that one unregisters', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(entityManifest({ name: '@c4s/plugin-a' }));
    const moduleA = registry.getAvailable('widget');

    // 2.1.63: no silent overwrite of the slot — PLUGIN_TYPE_CONFLICT, nothing committed.
    expect(() => registry.registerPlugin(entityManifest({ name: '@c4s/plugin-b' }))).toThrow(
      /PLUGIN_TYPE_CONFLICT: plugin "@c4s\/plugin-b" contributes type "widget", already registered in the base \(by plugin "@c4s\/plugin-a"\)/,
    );
    expect(registry.getAvailable('widget')).toBe(moduleA);
    expect(registry.listPluginRecords().map((r) => r.name)).toEqual(['@c4s/plugin-a']);

    // Re-registering the SAME plugin without unregistering it first is a duplicate too.
    expect(() => registry.registerPlugin(entityManifest({ name: '@c4s/plugin-a' }))).toThrow(/PLUGIN_TYPE_CONFLICT/);
    // …but validating it as its own replacement (the reload pipeline) is not.
    expect(() => registry.validatePlugin(entityManifest({ name: '@c4s/plugin-a', version: '2.0.0' }))).not.toThrow();
    expect(() => registry.validatePlugin(entityManifest({ name: '@c4s/plugin-b' }))).toThrow(/PLUGIN_TYPE_CONFLICT/);

    // Once A unregisters, the type is free for B.
    registry.unregisterPlugin('@c4s/plugin-a');
    expect(registry.getAvailable('widget')).toBeNull();
    registry.registerPlugin(entityManifest({ name: '@c4s/plugin-b' }));
    expect(registry.listPluginRecords().map((r) => r.name)).toEqual(['@c4s/plugin-b']);
  });

  it('a throwing onUnregister cannot block unregisterPlugin — it is not called from here at all', () => {
    // The non-blocking guarantee used to be a try/catch inside the registry.
    // Since 0.2.29 it is structural: the registry never invokes the hook, so
    // there is nothing for a throw to interrupt. (`reload.test.ts` pins the
    // other half — the loader, which DOES call it, swallows the throw.)
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(
      fooManifest(() => {
        throw new Error('boom');
      }),
    );
    expect(() => registry.unregisterPlugin('@c4s/plugin-foo')).not.toThrow();
    expect(registry.listPluginRecords()).toHaveLength(0);
  });

  it('registers a manifest declaring no onUnregister, silently — the slot is optional', () => {
    // Absence is now the NORMAL case for a declarative package, so it must not
    // warn: a warning on every well-formed plugin is noise that trains readers
    // to ignore the channel.
    const registry = new PluginRegistryImpl();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bare = fooManifest();
    delete (bare as { onUnregister?: unknown }).onUnregister;
    registry.registerPlugin(bare);
    expect(warn).not.toHaveBeenCalled();
    expect(registry.listPluginRecords()).toHaveLength(1);
    expect(() => registry.unregisterPlugin('@c4s/plugin-foo')).not.toThrow();
    warn.mockRestore();
  });

  /**
   * 2.1.20 (M13 m13plenv) — `contributes.entities[]` carries the flat identity
   * plus server slots, and NO frontend slot: a type's frontend is a separate
   * module the plugin registers from its browser entry. A package still putting
   * `frontend` into its entity contribution fails `registerPlugin` atomically —
   * none of its types is registered.
   */
  it('[section:m13plenv] registerPlugin refuses an entity contribution carrying a frontend slot, registering nothing of that plugin', () => {
    const registry = new PluginRegistryImpl();
    const manifest = entityManifest({ name: '@c4s/plugin-old-frontend' });
    const entity = manifest.contributes.entities![0]!;
    (entity as unknown as Record<string, unknown>).frontend = { renderChip: () => null, renderCard: () => null };
    expect(() => registry.registerPlugin(manifest)).toThrow(/`frontend` slot was withdrawn from the type contribution/);
    expect(registry.getAvailable('widget')).toBeNull();
    expect(registry.listPluginRecords()).toHaveLength(0);

    // The same envelope without the slot registers its type.
    const clean = entityManifest({ name: '@c4s/plugin-clean' });
    expect('frontend' in clean.contributes.entities![0]!).toBe(false);
    registry.registerPlugin(clean);
    expect(registry.getAvailable('widget')).not.toBeNull();
  });

});

/**
 * 2.1.21 (M33 `m33l2001`, M13 `z7l89jhf` / `m13plenv`) — the envelope's fan-out is
 * exactly five slots, none of which is `settings`: entities → registerEntityModule,
 * writingStyles + skills → the M37 SkillRegistry (pull-read via `listSkills`),
 * commands → the editor-extension channel (`listContributions('commands')`),
 * subagents → the subagent-contribution registry
 * (`listContributions('subagents')`). The envelope carries no XML
 * reference types. A stale `settings` / `referenceTypes` key on an old manifest
 * reaches no registry at all.
 */
describe('M33 — registerPlugin fan-out (2.1.21)', () => {
  function fiveSlotManifest(): PluginManifest {
    const base = entityManifest({ name: '@c4s/plugin-five' });
    const manifest: PluginManifest = {
      ...base,
      contributes: {
        entities: base.contributes.entities,
        writingStyles: [
          { slug: 'terse', title: 'Terse', description: 'short', language: 'en', content: 'body' },
        ],
        skills: [
          {
            slug: 'house-rules',
            title: 'House Rules',
            description: 'always on',
            language: 'en',
            scope: 'contextual',
            content: '# House rules',
          },
        ],
        commands: [{ name: 'five-insert', trigger: 'five', label: 'Insert Five', popoverKind: 'five' }],
        subagents: [{ name: 'five-explore', description: 'Explores five.', promptBody: 'Explore.', tools: ['Read'] }],
      },
    };
    // Retired slots an outdated package may still carry — they must reach nothing.
    const legacy = manifest.contributes as Record<string, unknown>;
    legacy.settings = [{ key: 'flag', label: 'Flag', control: 'toggle', kind: 'hot-reload', default: true }];
    legacy.referenceTypes = [{ tag: 'five_ref' }];
    return manifest;
  }

  it('[ac:ac-registerplugin-fan-outuje-wylacznie-c] [section:m33l2001] [section:m13plenv] fans out exactly entities, writingStyles, skills, commands and subagents — no settings, no XML reference types', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(fiveSlotManifest());
    // The plugin carries a writing style: the Specification filter keeps it active only with that style selected.
    const host = registry.consolidate({ writingStyle: 'terse' }, SPEC_PROJECT_TYPE);

    // entities → registerEntityModule
    expect(registry.getAvailable('widget')?.type).toBe('widget');
    // writingStyles + skills → the same SkillRegistry feed
    expect(registry.listSkills().map((s) => [s.slug, s.scope]).sort()).toEqual([
      ['house-rules', 'contextual'],
      ['terse', 'writing-style'],
    ]);
    // commands → editor-extension channel; subagents → subagent-contribution registry
    expect(host.listContributions('commands').map((c) => c.contribution.trigger)).toEqual(['five']);
    expect(host.listContributions('subagents').map((s) => s.contribution.name)).toEqual(['five-explore']);

    // No settings channel: neither the record nor the host exposes one.
    const record = registry.listPluginRecords()[0]!;
    expect(Object.keys(record).sort()).toEqual(
      ['commands', 'contributedTypes', 'contributes', 'name', 'onUnregister', 'subagents', 'version'].sort(),
    );
    expect('listSettings' in host).toBe(false);
    // No XML reference types: the plugin contributed only its entity type.
    expect(record.contributedTypes).toEqual(['widget']);
  });

  it('[ac:ac-registerplugin-fan-outuje-wylacznie-c] unregisterPlugin takes the same five slots back and hands nothing to a settings registry', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(fiveSlotManifest());
    registry.unregisterPlugin('@c4s/plugin-five');
    const host = registry.consolidate({}, SPEC_PROJECT_TYPE);
    expect(registry.getAvailable('widget')).toBeNull();
    expect(registry.listSkills()).toEqual([]);
    expect(host.listContributions('commands')).toEqual([]);
    expect(host.listContributions('subagents')).toEqual([]);
    expect(registry.listPluginRecords()).toEqual([]);
  });
});

/**
 * 2.2.26 (M13 `5brtfqmb`, `m13plset`) — the plugin is the unit of activation:
 * `listContributions(slot)` hands out every slot from ACTIVE plugins only, so a
 * disabled or filter-rejected plugin contributes nothing — commands and
 * subagents included, which until 2.2.26 ignored activation (axis B only).
 */
describe('M13 — host.listContributions follows plugin activity', () => {
  const SLOTS = ['entities', 'skills', 'writingStyles', 'subagents', 'commands', 'frontend'] as const;

  /** One plugin filling every slot: an entity type, a skill, a style, a command and a subagent. */
  function everySlotManifest(name = '@c4s/plugin-every'): PluginManifest {
    const base = entityManifest({ name });
    return {
      ...base,
      contributes: {
        entities: base.contributes.entities,
        skills: [
          { slug: 'every-rules', title: 'Rules', description: 'on', language: 'en', scope: 'contextual', content: '#' },
        ],
        writingStyles: [{ slug: 'every-style', title: 'Every', description: 'style', language: 'en', content: 'body' }],
        commands: [{ name: 'every-insert', trigger: 'every', label: 'Insert every', popoverKind: 'every' }],
        subagents: [{ name: 'every-explore', description: 'Explores.', promptBody: 'Explore.', tools: ['Read'] }],
      },
    };
  }

  it('[ac:ac-plugin-nieaktywny-w-projekcie-nie-wno] [section:m13plset] a disabled plugin contributes no entity type to listEntities and nothing in any slot', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(everySlotManifest());

    const on = registry.consolidate({ writingStyle: 'every-style' }, SPEC_PROJECT_TYPE);
    expect(on.listEntities().map((m) => m.type)).toEqual(['widget']);
    for (const slot of SLOTS) {
      expect(on.listContributions(slot).map((c) => c.plugin), slot).toEqual(['@c4s/plugin-every']);
    }

    const off = registry.consolidate(
      { disabledPlugins: ['@c4s/plugin-every'], writingStyle: 'every-style' },
      SPEC_PROJECT_TYPE,
    );
    expect(off.listEntities()).toEqual([]);
    expect(off.isActive('widget')).toBe(false);
    // Still available in the pool — only this project leaves it out.
    expect(off.listAvailable().map((m) => m.type)).toEqual(['widget']);
    for (const slot of SLOTS) {
      expect(off.listContributions(slot), slot).toEqual([]);
      // Disabled means out of the offer too.
      expect(off.listContributions(slot, 'offer'), slot).toEqual([]);
    }
  });

  it('[ac:ac-plugin-nieaktywny-w-projekcie-nie-wno] a plugin rejected by the type filter contributes nothing from the active set, but the offer still lists it', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(everySlotManifest());
    // Specification filter: a plugin carrying writing styles is active only with one of them selected.
    const host = registry.consolidate({ writingStyle: null }, SPEC_PROJECT_TYPE);
    expect(host.partition().plugins.filtered.map((f) => f.name)).toEqual(['@c4s/plugin-every']);
    expect(host.listEntities()).toEqual([]);
    for (const slot of SLOTS) expect(host.listContributions(slot), slot).toEqual([]);

    expect(host.listContributions('writingStyles', 'offer')).toEqual([
      { plugin: '@c4s/plugin-every', contribution: expect.objectContaining({ slug: 'every-style' }) },
    ]);
    expect(host.listContributions('commands', 'offer').map((c) => c.contribution.trigger)).toEqual(['every']);
    expect(host.listContributions('frontend', 'offer')).toEqual([
      { plugin: '@c4s/plugin-every', contribution: { name: '@c4s/plugin-every', layer: 'base' } },
    ]);
  });

  it('[section:m13plset] an active plugin keeps its commands + subagents in a project type without entities, where no type is active', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(fooManifest());
    // No `entities` subject ⇒ no type is active; the non-entity contributions
    // of the active plugin still work in every project type.
    const host = registry.consolidate({}, NO_ENTITIES);
    expect(host.partition().types.active).toEqual([]);
    expect(host.listContributions('entities')).toEqual([]);
    expect(host.listContributions('commands').map((c) => c.contribution.trigger)).toEqual(['foo']);
    expect(host.listContributions('subagents').map((s) => s.contribution.name)).toEqual(['foo-explore']);
  });

  it('merges base + trusted overlay commands of active plugins, base first, each with its plugin', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(fooManifest());
    const bar = { name: 'bar-cmd', trigger: 'bar', label: 'Bar', popoverKind: 'bar' };
    const overlay: ProjectPluginOverlay = {
      listLocal: () => [],
      origin: () => '',
      listPlugins: () => [{ name: '@local/bar', contributedTypes: [], contributes: { commands: [bar] } }],
      listCommands: () => [bar],
      listSubagents: () => [],
    };
    const host = registry.consolidate({}, NO_ENTITIES, overlay);
    expect(host.listContributions('commands').map((c) => [c.plugin, c.contribution.trigger])).toEqual([
      ['@c4s/plugin-foo', 'foo'],
      ['@local/bar', 'bar'],
    ]);
    expect(host.listContributions('frontend').map((c) => c.contribution)).toEqual([
      { name: '@c4s/plugin-foo', layer: 'base' },
      { name: '@local/bar', layer: 'overlay' },
    ]);

    // Disabling the overlay plugin takes its command with it.
    const off = registry.consolidate({ disabledPlugins: ['@local/bar'] }, NO_ENTITIES, overlay);
    expect(off.listContributions('commands').map((c) => c.contribution.trigger)).toEqual(['foo']);
  });

  it('hands out an overlay plugin\'s entries only as the overlay admitted them', () => {
    const registry = new PluginRegistryImpl();
    const kept = { name: 'kept', description: 'd', promptBody: 'b', tools: ['Read'] };
    const dropped = { name: 'dropped', description: 'd', promptBody: 'b', tools: ['Read'] };
    const overlay: ProjectPluginOverlay = {
      listLocal: () => [],
      origin: () => '',
      listPlugins: () => [{ name: '@local/subs', contributedTypes: [], contributes: { subagents: [kept, dropped] } }],
      listCommands: () => [],
      // The loader's `contextTypes` admission dropped `dropped`.
      listSubagents: () => [kept],
    };
    const host = registry.consolidate({}, NO_ENTITIES, overlay);
    expect(host.listContributions('subagents').map((s) => s.contribution.name)).toEqual(['kept']);
  });
});

describe('M37 — contributes.skills (0.2.19)', () => {
  const skill = (over: Record<string, unknown> = {}) => ({
    slug: 'house-rules',
    title: 'House Rules',
    description: 'always on',
    language: 'en' as const,
    scope: 'contextual' as const,
    content: '# House rules',
    ...over,
  });

  function skillManifest(name: string, contributes: PluginManifest['contributes']): PluginManifest {
    return { name, version: '1.0.0', hostApiVersion: '^2.0.0', onUnregister: () => {}, contributes };
  }

  it('collects skills of either scope through listSkills', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(
      skillManifest('@c4s/plugin-skills', {
        skills: [skill(), skill({ slug: 'terse', scope: 'writing-style', title: 'Terse' })],
      }),
    );
    expect(registry.listSkills().map((s) => [s.slug, s.scope])).toEqual([
      ['house-rules', 'contextual'],
      ['terse', 'writing-style'],
    ]);
  });

  it('lowers contributes.writingStyles to the SAME shape — the older slot is sugar, not a second path', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(
      skillManifest('@c4s/plugin-style', {
        writingStyles: [
          { slug: 'terse', title: 'Terse', description: 'short', language: 'en', content: 'body' },
        ],
      }),
    );
    expect(registry.listSkills()).toEqual([
      { slug: 'terse', title: 'Terse', description: 'short', language: 'en', content: 'body', scope: 'writing-style' },
    ]);
  });

  it('rejects a skill contribution with an unknown scope, failing that plugin atomically', () => {
    const registry = new PluginRegistryImpl();
    expect(() =>
      registry.registerPlugin(skillManifest('@c4s/plugin-bad', { skills: [skill({ scope: 'everywhere' })] })),
    ).toThrow(/scope must be/);
    expect(registry.listSkills()).toEqual([]);
  });

  it('carries a valid contextTypes through to the registry entry', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(
      skillManifest('@c4s/plugin-narrow', { skills: [skill({ contextTypes: ['chat'] })] }),
    );
    expect(registry.listSkills().map((x) => x.contextTypes)).toEqual([['chat']]);
  });

  it('leaves contextTypes undefined when the package omits it — the resolver reads the absence', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(skillManifest('@c4s/plugin-wide', { skills: [skill()] }));
    expect(registry.listSkills()[0].contextTypes).toBeUndefined();
  });

  /**
   * 0.2.66 — the ONE skill defect that costs its own entry rather than the envelope.
   * Every other malformed field throws and fails the plugin atomically (see the
   * `scope` case above); `contextTypes` is a selector over turns, not part of the
   * skill's identity, so a typo in it must not take an envelope's entities and
   * subagents down with it.
   */
  it('[ac:ac-wpis-contributes-skills-z-wartoscia-c] skips a contribution whose contextTypes names a turn that does not exist, warning and loading the rest', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const registry = new PluginRegistryImpl();
    try {
      expect(() =>
        registry.registerPlugin(
          skillManifest('@c4s/plugin-mixed', {
            skills: [
              skill({ slug: 'bad', contextTypes: ['chat', 'review'] }),
              skill({ slug: 'good', contextTypes: ['brief'] }),
            ],
          }),
        ),
      ).not.toThrow();

      expect(registry.listSkills().map((x) => x.slug)).toEqual(['good']);
      expect(warn.mock.calls.flat().join(' ')).toMatch(/"bad".*contextTypes.*"review"/);
    } finally {
      warn.mockRestore();
    }
  });

  it('skips a contribution whose contextTypes is not an array at all', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const registry = new PluginRegistryImpl();
    try {
      registry.registerPlugin(
        skillManifest('@c4s/plugin-nonarray', {
          skills: [skill({ contextTypes: 'chat' as unknown as ['chat'] })],
        }),
      );
      expect(registry.listSkills()).toEqual([]);
      expect(warn.mock.calls.flat().join(' ')).toMatch(/must be an array/);
    } finally {
      warn.mockRestore();
    }
  });

  /**
   * The skip is priced against ONE LISTING ROW, and that price is only right for a
   * contextual skill. A style reaches a turn through `config.writingStyle` and its
   * own prompt block, never through the listing, so dropping it costs the project
   * its selected style in both the selector and the prompt — over a field that
   * does nothing for a style either way. Warn, keep, move on.
   */
  it('keeps a writing style whose contextTypes is unusable — the field has no effect on a style', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const registry = new PluginRegistryImpl();
    try {
      registry.registerPlugin(
        skillManifest('@c4s/plugin-styled', {
          skills: [
            skill({
              slug: 'terse',
              scope: 'writing-style',
              title: 'Terse',
              contextTypes: ['chat', 'breif'] as unknown as ['chat'],
            }),
          ],
        }),
      );
      expect(registry.listSkills().map((x) => x.slug)).toEqual(['terse']);
      expect(warn.mock.calls.flat().join(' ')).toMatch(/"terse".*ignoring the field/);
    } finally {
      warn.mockRestore();
    }
  });

  it('names a slugless contribution readably rather than warning about "undefined"', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const registry = new PluginRegistryImpl();
    try {
      registry.registerPlugin(
        skillManifest('@c4s/plugin-slugless', {
          skills: [skill({ slug: undefined, contextTypes: ['nope'] })],
        }),
      );
      expect(registry.listSkills()).toEqual([]);
      const said = warn.mock.calls.flat().join(' ');
      expect(said).toContain('(no slug)');
      expect(said).not.toContain('undefined');
    } finally {
      warn.mockRestore();
    }
  });

  it('drops a plugin\'s skills again on unregister, so a hot-reload cannot leave a stale one behind', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(skillManifest('@c4s/plugin-skills', { skills: [skill()] }));
    registry.unregisterPlugin('@c4s/plugin-skills');
    expect(registry.listSkills()).toEqual([]);
  });
});
