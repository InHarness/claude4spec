import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../../tests/helpers/fixture-module.js';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { PluginRegistryImpl } from './registry.js';
import { pluginHostRouter } from './cross-cutting.js';
import type { BackendModule, MountContext, ProjectPluginOverlay } from './types.js';
import { createMcpServer, mcpTool, z } from '../../plugin-runtime/index.js';
import { registerFixtureEnvelope } from '../../../../tests/helpers/fixture-envelope.js';
import { SPEC_PROJECT_TYPE, WRITING_STYLE_NOT_SELECTED } from '../../project-types/entries.js';
import type { PluginActivationFilter, PluginActivationManifest, ProjectTypeEntry } from '../../project-types/registry.js';
import type { PluginManifest } from '../../../shared/plugin-host/manifest.js';
import { HOST_API_VERSION } from '../../../shared/plugin-host/manifest.js';
import { pluginToolCell } from '../../operations/profile-gate.js';

/** A project type with the `entities` subject and no activation filter (`— brak`). */
const TYPE: ProjectTypeEntry = { ...SPEC_PROJECT_TYPE, pluginActivationFilter: null };

/** The same type with an activation filter. */
function typeWithFilter(filter: PluginActivationFilter): ProjectTypeEntry {
  return { ...TYPE, pluginActivationFilter: filter };
}

/** Minimal BackendModule for pool/activation assertions. */
function mod(type: string): BackendModule {
  return {
    type,
    data: FIXTURE_DATA,
    slugPattern: FIXTURE_SLUG_PATTERN,
    payloadVersion: 1,
    label: type,
    labelPlural: `${type}s`,
    pathPrefix: `/${type}s`,
    systemPrompt: {
      roleNoun: type,
      countStat: { placeholder: `${type}Count`, sqlQuery: 'SELECT 0 AS count', label: type },
      mcpToolsLine: `${type}-tools: ...`,
    },
  };
}

function baseRegistry(...types: string[]): PluginRegistryImpl {
  const registry = new PluginRegistryImpl();
  for (const t of types) registerFixtureEnvelope(registry, mod(t));
  return registry;
}

function overlayOf(modules: BackendModule[]): ProjectPluginOverlay {
  return {
    listLocal: () => modules,
    origin: (type) => `.claude4spec/plugins/${type}-pkg`,
    listCommands: () => [],
    listSubagents: () => [],
  };
}

describe('consolidate(config, projectType, overlay) — pool → offer → active (M13 `m13pool0`, `m13actv0`)', () => {
  function twoPlugins(): PluginRegistryImpl {
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, [mod('endpoint'), mod('dto')], '@c4s/plugin-api-contracts');
    registerFixtureEnvelope(registry, mod('ac'), '@c4s/plugin-ac');
    return registry;
  }

  /** A plugin contributing one writing style (and the type `note`). */
  function stylePlugin(name: string, style: string, type: string): PluginManifest {
    return {
      name,
      version: '1.0.0',
      hostApiVersion: `^${HOST_API_VERSION}`,
      contributes: {
        entities: [mod(type)] as never,
        writingStyles: [{ slug: style, title: style, description: `${style} style`, language: 'en', content: `# ${style}` }] as never,
      },
    };
  }

  /** Pass every plugin without a writing style; others only when their style is the `writingStyle` value. */
  const STYLE_FILTER: PluginActivationFilter = {
    keys: ['writingStyle'],
    predicate(manifest, keyValues) {
      const styles = manifest.contributes?.writingStyles ?? [];
      if (styles.length === 0) return { pass: true };
      return styles.some((s) => s.slug === keyValues.writingStyle)
        ? { pass: true }
        : { pass: false, reason: 'Writing style not selected' };
    },
  };

  it('[ac:ac-projekt-bez-klucza-disabledplugins-ma] without the disabledPlugins key every pool plugin the type filter passes is active', () => {
    const registry = twoPlugins();
    registry.registerPlugin(stylePlugin('@acme/style-a', 'style-a', 'note'));
    const host = registry.consolidate({ writingStyle: null }, typeWithFilter(STYLE_FILTER));
    const part = host.partition();
    // Every plugin the filter passes is active — no config entry was needed.
    expect(part.plugins.active).toEqual(['@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
    expect(part.plugins.disabled).toEqual([]);
    expect(part.plugins.unknown).toEqual([]);
    // The only plugin not active is the one the filter rejected, with its reason.
    expect(part.plugins.filtered).toEqual([{ name: '@acme/style-a', reason: 'Writing style not selected' }]);
    expect(part.types).toEqual({ active: ['ac', 'dto', 'endpoint'], inactive: ['note'] });
    expect(host.isActive('note')).toBe(false);
    expect(host.getAvailable('note')).not.toBeNull();

    // Selecting its style makes the style plugin pass too — still no disabledPlugins key.
    const selected = registry.consolidate({ writingStyle: 'style-a' }, typeWithFilter(STYLE_FILTER));
    expect(selected.partition().plugins.active).toEqual(['@acme/style-a', '@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
    expect(selected.isActive('note')).toBe(true);
  });

  it('[ac:ac-plugin-odrzucony-filtrem-aktywacji-ty] the Spec entry with writingStyle null puts a style-contributing plugin into plugins.filtered with the predicate\'s reason', () => {
    const registry = twoPlugins();
    registry.registerPlugin(stylePlugin('@acme/style-a', 'style-a', 'note'));
    // The real Specification entry (M58 `d4zumign`), not a test double.
    const host = registry.consolidate({ writingStyle: null }, SPEC_PROJECT_TYPE);
    const part = host.partition();
    expect(part.plugins.filtered).toEqual([{ name: '@acme/style-a', reason: WRITING_STYLE_NOT_SELECTED }]);
    expect(WRITING_STYLE_NOT_SELECTED).toBe('Writing style not selected');
    expect(part.plugins.active).toEqual(['@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
    expect(part.plugins.disabled).toEqual([]);
    // Its types land in types.inactive and stay available.
    expect(part.types.inactive).toEqual(['note']);
    expect(part.types.active).toEqual(['ac', 'dto', 'endpoint']);
    expect(host.isActive('note')).toBe(false);
    expect(host.getAvailable('note')).not.toBeNull();
    // A filtered plugin contributes in no slot of the active set; it stays in the offer.
    expect(host.listContributions('writingStyles')).toEqual([]);
    expect(host.listContributions('writingStyles', 'offer').map((c) => c.plugin)).toEqual(['@acme/style-a']);
  });

  it('[ac:ac-plugin-ktory-nie-wnosi-zadnego-stylu] in a Specification project a plugin without writing styles is active whatever writingStyle is: null, another plugin\'s style, an unknown style', () => {
    const registry = twoPlugins();
    // A style-contributing plugin, so that one writingStyle value is a selected style of ANOTHER plugin.
    registry.registerPlugin(stylePlugin('@acme/style-a', 'style-a', 'note'));
    const styleless = ['@c4s/plugin-ac', '@c4s/plugin-api-contracts'];
    for (const writingStyle of [null, 'style-a', 'no-such-style']) {
      // The real Specification entry (M58 `d4zumign`), not a test double.
      const host = registry.consolidate({ writingStyle }, SPEC_PROJECT_TYPE);
      const part = host.partition();
      for (const name of styleless) {
        expect(part.plugins.active).toContain(name);
        expect(part.plugins.filtered.map((f) => f.name)).not.toContain(name);
      }
      expect(part.plugins.disabled).toEqual([]);
      // The styleless plugins' types are active in every case.
      for (const type of ['ac', 'dto', 'endpoint']) expect(host.isActive(type)).toBe(true);
      expect(part.types.active).toEqual(expect.arrayContaining(['ac', 'dto', 'endpoint']));
      // Only the style plugin depends on the value: active solely when its own style is selected.
      if (writingStyle === 'style-a') {
        expect(part.plugins.active).toEqual(['@acme/style-a', ...styleless]);
        expect(part.plugins.filtered).toEqual([]);
      } else {
        expect(part.plugins.active).toEqual(styleless);
        expect(part.plugins.filtered).toEqual([{ name: '@acme/style-a', reason: WRITING_STYLE_NOT_SELECTED }]);
      }
    }
  });

  it('[ac:ac-po-wybraniu-stylu-pisania-z-pluginu-w] the Spec entry with writingStyle set to a plugin\'s style: that plugin passes the filter and its entity types are active', () => {
    const registry = twoPlugins();
    registry.registerPlugin(stylePlugin('@acme/style-a', 'style-a', 'note'));
    // Control: without the style selected the plugin is filtered and `note` inactive.
    const off = registry.consolidate({ writingStyle: null }, SPEC_PROJECT_TYPE);
    expect(off.isActive('note')).toBe(false);
    expect(off.partition().types.inactive).toEqual(['note']);

    // The real Specification entry (M58 `d4zumign`), with the plugin's own style selected.
    const host = registry.consolidate({ writingStyle: 'style-a' }, SPEC_PROJECT_TYPE);
    const part = host.partition();
    expect(part.plugins.filtered).toEqual([]);
    expect(part.plugins.disabled).toEqual([]);
    expect(part.plugins.active).toEqual(['@acme/style-a', '@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
    // Its entity types are active: listEntities, isActive, types.active.
    expect(part.types).toEqual({ active: ['ac', 'dto', 'endpoint', 'note'], inactive: [] });
    expect(host.isActive('note')).toBe(true);
    expect(host.getEntity('note')).not.toBeNull();
    expect(host.listEntities().map((m) => m.type)).toContain('note');
    // Its contributions join the active set, the style included.
    expect(host.listContributions('writingStyles').map((c) => c.plugin)).toEqual(['@acme/style-a']);
  });

  it('[ac:ac-po-zmianie-stylu-pisania-na-styl-z-in] switching writingStyle from plugin A\'s style to plugin B\'s style: a host consolidated with the new config has A filtered and its types inactive, B\'s types active', () => {
    const registry = twoPlugins();
    registry.registerPlugin(stylePlugin('@acme/style-a', 'style-a', 'note'));
    registry.registerPlugin(stylePlugin('@acme/style-b', 'style-b', 'memo'));
    const config: { writingStyle: string | null } = { writingStyle: 'style-a' };

    // Before the switch: A's style is selected — A active, B filtered (M58 `d4zumign`).
    const before = registry.consolidate(config, SPEC_PROJECT_TYPE);
    const prev = before.partition();
    expect(prev.plugins.active).toEqual(['@acme/style-a', '@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
    expect(prev.plugins.filtered).toEqual([{ name: '@acme/style-b', reason: WRITING_STYLE_NOT_SELECTED }]);
    expect(before.isActive('note')).toBe(true);
    expect(before.isActive('memo')).toBe(false);

    // The switch: the rebuilt context consolidates the new config (M13 `h1rio2i1`).
    config.writingStyle = 'style-b';
    const after = registry.consolidate(config, SPEC_PROJECT_TYPE);
    const part = after.partition();
    expect(part.plugins.active).toEqual(['@acme/style-b', '@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
    expect(part.plugins.filtered).toEqual([{ name: '@acme/style-a', reason: 'Writing style not selected' }]);
    expect(part.plugins.disabled).toEqual([]);
    expect(part.types).toEqual({ active: ['ac', 'dto', 'endpoint', 'memo'], inactive: ['note'] });
    // A's types are inactive but stay available; B's types are active.
    expect(after.isActive('note')).toBe(false);
    expect(after.getEntity('note')).toBeNull();
    expect(after.getAvailable('note')).not.toBeNull();
    expect(after.listEntities().map((m) => m.type)).not.toContain('note');
    expect(after.isActive('memo')).toBe(true);
    expect(after.getEntity('memo')).not.toBeNull();
    expect(after.listEntities().map((m) => m.type)).toContain('memo');
    expect(after.listContributions('writingStyles').map((c) => c.plugin)).toEqual(['@acme/style-b']);

    // The host built before the switch is untouched: consolidate is a per-config factory.
    expect(before.isActive('note')).toBe(true);
    expect(before.isActive('memo')).toBe(false);
  });

  it('[ac:ac-plugin-odrzucony-filtrem-aktywacji-ty] the predicate gets the plugin manifest and the values of the filter keys read off the config', () => {
    const predicate = vi.fn<PluginActivationFilter['predicate']>(() => ({ pass: false, reason: 'Nope' }));
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(stylePlugin('@acme/style-a', 'style-a', 'note'));
    const host = registry.consolidate(
      { writingStyle: 'style-b', language: 'en', disabledPlugins: [] },
      typeWithFilter({ keys: ['writingStyle', 'missingKey'], predicate }),
    );
    expect(predicate).toHaveBeenCalledTimes(1);
    const [manifest, keyValues] = predicate.mock.calls[0]!;
    expect(manifest.contributes?.writingStyles?.map((s) => s.slug)).toEqual(['style-a']);
    // Only the filter's keys, with their config values (absent key → undefined).
    expect(keyValues).toEqual({ writingStyle: 'style-b', missingKey: undefined });
    expect(Object.keys(keyValues).sort()).toEqual(['missingKey', 'writingStyle']);
    // The reject's literal reason is carried as is.
    expect(host.partition().plugins.filtered).toEqual([{ name: '@acme/style-a', reason: 'Nope' }]);
  });

  it('[ac:ac-projekt-bez-klucza-disabledplugins-ma] absent key, [] and a type without filter: every pool plugin and every type is active', () => {
    for (const config of [{}, { disabledPlugins: [] }]) {
      const host = twoPlugins().consolidate(config, TYPE);
      expect(host.partition()).toEqual({
        plugins: { active: ['@c4s/plugin-ac', '@c4s/plugin-api-contracts'], disabled: [], filtered: [], unknown: [] },
        types: { active: ['ac', 'dto', 'endpoint'], inactive: [] },
      });
    }
  });

  it('[ac:ac-plugin-wymieniony-w-disabledplugins-j] a disabled plugin is inactive even when the type filter passes it — never active, never filtered; its types inactive', () => {
    const PASS_ALL: PluginActivationFilter = { keys: [], predicate: () => ({ pass: true }) };
    const cases: Array<{ type: ProjectTypeEntry; config: { writingStyle?: string; disabledPlugins: string[] } }> = [
      // A filter passing every plugin.
      { type: typeWithFilter(PASS_ALL), config: { disabledPlugins: ['@acme/style-a'] } },
      // The Spec type's own filter, with the plugin's style as the selected writingStyle.
      { type: SPEC_PROJECT_TYPE, config: { writingStyle: 'style-a', disabledPlugins: ['@acme/style-a'] } },
    ];
    for (const { type, config } of cases) {
      const registry = twoPlugins();
      registry.registerPlugin(stylePlugin('@acme/style-a', 'style-a', 'note'));
      // The filter alone passes the plugin: without the list it is active.
      const on = registry.consolidate({ ...config, disabledPlugins: [] }, type);
      expect(on.partition().plugins.active).toContain('@acme/style-a');
      expect(on.isActive('note')).toBe(true);

      const host = registry.consolidate(config, type);
      const part = host.partition();
      expect(part.plugins.disabled).toEqual(['@acme/style-a']);
      expect(part.plugins.active).toEqual(['@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
      expect(part.plugins.filtered).toEqual([]);
      expect(part.plugins.unknown).toEqual([]);
      expect(part.types).toEqual({ active: ['ac', 'dto', 'endpoint'], inactive: ['note'] });
      expect(host.isActive('note')).toBe(false);
      expect(host.getAvailable('note')).not.toBeNull();
    }
  });

  it('a named plugin switches off every type it contributed, together; the types stay available', () => {
    const host = twoPlugins().consolidate({ disabledPlugins: ['@c4s/plugin-api-contracts'] }, TYPE);
    expect(host.partition()).toEqual({
      plugins: { active: ['@c4s/plugin-ac'], disabled: ['@c4s/plugin-api-contracts'], filtered: [], unknown: [] },
      types: { active: ['ac'], inactive: ['dto', 'endpoint'] },
    });
    expect(host.isActive('endpoint')).toBe(false);
    expect(host.getEntity('dto')).toBeNull();
    expect(host.getAvailable('dto')).not.toBeNull();
    expect(host.listEntities().map((m) => m.type)).toEqual(['ac']);
  });

  it('[ac:ac-plugin-zarejestrowany-w-bootstrap-braku] a bootstrap plugin in disabledPlugins: listAvailable keeps its types, listEntities/getEntity/isActive omit them, getEntityService follows activity', () => {
    // Registered at bootstrap — the base registry of the process.
    const registry = twoPlugins();
    const host = registry.consolidate({ disabledPlugins: ['@c4s/plugin-api-contracts'] }, TYPE);
    // A second context of the same process, without the plugin on its list.
    const other = registry.consolidate({}, TYPE);

    // Availability: both the registry and the context's host still list the types.
    expect(registry.listAvailable().map((m) => m.type)).toEqual(['ac', 'dto', 'endpoint']);
    expect(host.listAvailable().map((m) => m.type)).toEqual(['ac', 'dto', 'endpoint']);
    expect(host.getAvailable('endpoint')).toBe(registry.getAvailable('endpoint'));

    // Activity: this context omits them.
    expect(host.listEntities().map((m) => m.type)).toEqual(['ac']);
    for (const type of ['dto', 'endpoint']) {
      expect(host.getEntity(type)).toBeNull();
      expect(host.isActive(type)).toBe(false);
    }
    expect(host.getEntity('ac')).not.toBeNull();
    expect(host.isActive('ac')).toBe(true);

    // The service of such a type follows activity, not registration.
    const service = { getBySlug: () => null };
    host.registerEntityService('endpoint', service);
    other.registerEntityService('endpoint', service);
    expect(host.getEntityService('endpoint')).toBeNull();
    expect(() => host.requireService('endpoint')).toThrow(/endpoint/);
    expect(other.getEntityService('endpoint')).toBe(service);

    // The other context of the same process is unaffected.
    expect(other.listEntities().map((m) => m.type)).toEqual(['ac', 'dto', 'endpoint']);
    expect(other.isActive('endpoint')).toBe(true);
  });

  it('[ac:ac-capability-vs-aktywacja-per-kontekst-dw] two contexts in one process with different disabledPlugins have disjoint active sets; consolidate is a pure per-context factory', () => {
    const registry = twoPlugins();
    const poolBefore = registry.listAvailable().map((m) => m.type);
    const recordsBefore = JSON.stringify(registry.listPluginRecords());
    // listPluginRecords returns copies; toEqual compares the hook/function
    // fields (onUnregister, commands, contributes) by reference, which the
    // JSON snapshot cannot.
    const recordObjectsBefore = registry.listPluginRecords();

    const configA = { disabledPlugins: ['@c4s/plugin-ac'] };
    const configB = { disabledPlugins: ['@c4s/plugin-api-contracts'] };
    const a = registry.consolidate(configA, TYPE);
    const partitionA = a.partition();
    const b = registry.consolidate(configB, TYPE);
    const partitionB = b.partition();

    // Disjoint active sets — of plugins and of their types.
    expect(partitionA.plugins.active).toEqual(['@c4s/plugin-api-contracts']);
    expect(partitionB.plugins.active).toEqual(['@c4s/plugin-ac']);
    expect(partitionA.plugins.active.filter((n) => partitionB.plugins.active.includes(n))).toEqual([]);
    expect(partitionA.types.active).toEqual(['dto', 'endpoint']);
    expect(partitionB.types.active).toEqual(['ac']);
    expect(partitionA.types.active.filter((t) => partitionB.types.active.includes(t))).toEqual([]);

    // Building B left A as it was, and neither build touched the registry or its config.
    expect(a.partition()).toEqual(partitionA);
    expect(a.listEntities().map((m) => m.type)).toEqual(['dto', 'endpoint']);
    expect(registry.listAvailable().map((m) => m.type)).toEqual(poolBefore);
    expect(JSON.stringify(registry.listPluginRecords())).toBe(recordsBefore);
    expect(registry.listPluginRecords()).toEqual(recordObjectsBefore);
    expect(configA).toEqual({ disabledPlugins: ['@c4s/plugin-ac'] });
    expect(configB).toEqual({ disabledPlugins: ['@c4s/plugin-api-contracts'] });

    // No shared mutable activation state: a returned partition is a copy.
    partitionA.plugins.active.push('@c4s/plugin-ac');
    partitionA.types.active.push('ac');
    expect(a.partition().plugins.active).toEqual(['@c4s/plugin-api-contracts']);
    expect(a.isActive('ac')).toBe(false);
    const service = { getBySlug: () => null };
    b.registerEntityService('ac', service);
    expect(b.getEntityService('ac')).toBe(service);
    a.registerEntityService('dto', service);
    expect(a.getEntityService('dto')).toBe(service);

    // A third context with no list gets every plugin — the earlier builds left no trace.
    const c = registry.consolidate({}, TYPE);
    expect(c.partition().plugins.active).toEqual(['@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
    expect(c.partition().types.active).toEqual(['ac', 'dto', 'endpoint']);
    // Per-context registrations stay in their own host: in c every type is
    // active, so a registration map shared with a or b would show up here.
    expect(c.isActive('dto')).toBe(true);
    expect(c.isActive('ac')).toBe(true);
    expect(c.getEntityService('dto')).toBeNull();
    expect(c.getEntityService('ac')).toBeNull();
    expect(b.partition()).toEqual({
      plugins: { active: ['@c4s/plugin-ac'], disabled: ['@c4s/plugin-api-contracts'], filtered: [], unknown: [] },
      types: { active: ['ac'], inactive: ['dto', 'endpoint'] },
    });
  });

  it('[ac:ac-config-entities-zawiera-nieznany-slug] a name outside the pool never blocks the build: kept, warned about once, listed in plugins.unknown, no code loaded, active set unchanged', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const registry = twoPlugins();
      const recordsBefore = registry.listPluginRecords().map((r) => r.name);
      const register = vi.spyOn(registry, 'registerPlugin');
      const unregister = vi.spyOn(registry, 'unregisterPlugin');
      const config = { disabledPlugins: ['@nowhere/plugin-ghost'] };

      let host!: ReturnType<PluginRegistryImpl['consolidate']>;
      expect(() => {
        host = registry.consolidate(config, TYPE);
      }).not.toThrow();

      // Kept in the config: the host never rewrites the list it was given.
      expect(config.disabledPlugins).toEqual(['@nowhere/plugin-ghost']);
      // Listed in plugins.unknown; nothing else disabled, the active set is the one without the key.
      const part = host.partition();
      expect(part.plugins.unknown).toEqual([{ name: '@nowhere/plugin-ghost', status: 'unknown' }]);
      expect(part.plugins.disabled).toEqual([]);
      const withoutKey = registry.consolidate({}, TYPE).partition();
      expect(part.plugins.active).toEqual(withoutKey.plugins.active);
      expect(part.types).toEqual(withoutKey.types);
      expect(part.plugins.active).toEqual(['@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
      expect(part.types.active).toEqual(['ac', 'dto', 'endpoint']);

      // Warned about once, at the build of this context — reading the partition again logs nothing.
      const ghostWarnings = () =>
        warn.mock.calls.filter((c) => /disabledPlugins: "@nowhere\/plugin-ghost" not in the effective plugin pool/.test(c.join(' ')));
      host.partition();
      host.listContributions('entities');
      expect(ghostWarnings()).toHaveLength(1);

      // The list only disables among loaded plugins: no code is loaded for the name.
      expect(register).not.toHaveBeenCalled();
      expect(unregister).not.toHaveBeenCalled();
      expect(registry.listPluginRecords().map((r) => r.name)).toEqual(recordsBefore);
      expect(host.getAvailable('plugin-ghost')).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it('[ac:ac-config-entities-zawiera-nieznany-slug] beside a pool name, an unknown name changes nothing: only the pool name is disabled', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const host = twoPlugins().consolidate(
        { disabledPlugins: ['@nowhere/plugin-ghost', '@c4s/plugin-ac'] },
        TYPE,
      );
      expect(host.partition()).toEqual({
        plugins: {
          active: ['@c4s/plugin-api-contracts'],
          disabled: ['@c4s/plugin-ac'],
          filtered: [],
          unknown: [{ name: '@nowhere/plugin-ghost', status: 'unknown' }],
        },
        types: { active: ['dto', 'endpoint'], inactive: ['ac'] },
      });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('the name is matched after shadowing: an overlay module shadowing a type of the disabled base plugin stays active', () => {
    const overlayEndpoint = mod('endpoint');
    const host = twoPlugins().consolidate(
      { disabledPlugins: ['@c4s/plugin-api-contracts'] },
      TYPE,
      overlayOf([overlayEndpoint]),
    );
    expect(host.isActive('endpoint')).toBe(true);
    expect(host.getEntity('endpoint')).toBe(overlayEndpoint);
    expect(host.isActive('dto')).toBe(false);
  });

  it('an overlay plugin is disabled by its name, like a base plugin', () => {
    const overlay: ProjectPluginOverlay = {
      ...overlayOf([mod('glossary')]),
      listPlugins: () => [{ name: '@local/glossary', contributedTypes: ['glossary'], contributes: {} }],
    };
    const on = twoPlugins().consolidate({}, TYPE, overlay);
    expect(on.partition().plugins.active).toEqual(['@c4s/plugin-ac', '@c4s/plugin-api-contracts', '@local/glossary']);
    expect(on.isActive('glossary')).toBe(true);
    const off = twoPlugins().consolidate({ disabledPlugins: ['@local/glossary'] }, TYPE, overlay);
    expect(off.partition().plugins.disabled).toEqual(['@local/glossary']);
    expect(off.isActive('glossary')).toBe(false);
  });

  it('a project type without the `entities` subject has no active type; its plugins stay active', () => {
    const noEntities: ProjectTypeEntry = { ...TYPE, capabilities: { ...TYPE.capabilities, subjects: ['pages'] } };
    const host = twoPlugins().consolidate({}, noEntities);
    expect(host.partition().types).toEqual({ active: [], inactive: ['ac', 'dto', 'endpoint'] });
    expect(host.partition().plugins.active).toEqual(['@c4s/plugin-ac', '@c4s/plugin-api-contracts']);
    expect(host.listEntities()).toEqual([]);
  });
});

/**
 * [ac:ac-typy-sprzezone-deklaracja-ref-o-staly] `ui-view.designSystemSlug`
 * declares `ref: 'design-system'` — a fixed, single-target ref — so the two
 * types ship in ONE envelope and, the plugin being the unit of activation (M13
 * `m13plset`), are active or inactive together in every project. The pairing
 * holds whatever decides activity: the `disabledPlugins` list, the type's
 * activation filter, or a type without the `entities` subject.
 *
 * The root test program must not import the envelope itself, so its two types
 * travel as fixture modules in an envelope carrying the envelope's manifest
 * name `c4s-plugin-frontend-mockups` — the record name `disabledPlugins` keys on
 * (the npm package name is no key of the list and stays a no-op entry below).
 * That the real envelope contributes exactly this pair is pinned over the
 * built-in envelopes in `tests/integration/architecture/coupled-ref-envelopes.test.ts`.
 */
describe('[ac:ac-typy-sprzezone-deklaracja-ref-o-staly] the frontend-mockups ref pair has one activity in every project', () => {
  const MOCKUPS = 'c4s-plugin-frontend-mockups';
  const OTHER = '@c4s/plugin-api-contracts';
  const PAIR = ['ui-view', 'design-system'] as const;

  function pool(): PluginRegistryImpl {
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, [mod('ui-view'), mod('design-system')], MOCKUPS);
    registerFixtureEnvelope(registry, [mod('endpoint'), mod('dto')], OTHER);
    return registry;
  }

  /** The predicate reads `contributes.*` only, never the package name — so it keys on a contributed type. */
  const contributes = (manifest: PluginActivationManifest, type: string): boolean =>
    ((manifest.contributes?.entities ?? []) as Array<{ type: string }>).some((m) => m.type === type);

  /** Every filter shape a type may carry: none, pass-all, reject-all, and per-plugin verdicts keyed on one type of the pair or on a config key. */
  const TYPES: Array<[string, ProjectTypeEntry]> = [
    ['no filter', TYPE],
    ['the real Specification entry', SPEC_PROJECT_TYPE],
    ['pass all', typeWithFilter({ keys: [], predicate: () => ({ pass: true }) })],
    ['reject all', typeWithFilter({ keys: [], predicate: () => ({ pass: false, reason: 'No' }) })],
    ['reject the plugin carrying ui-view', typeWithFilter({ keys: [], predicate: (m) => (contributes(m, 'ui-view') ? { pass: false, reason: 'ui-view' } : { pass: true }) })],
    ['reject the plugin carrying design-system', typeWithFilter({ keys: [], predicate: (m) => (contributes(m, 'design-system') ? { pass: false, reason: 'design-system' } : { pass: true }) })],
    ['keyed on a config value', typeWithFilter({ keys: ['mockups'], predicate: (m, kv) => (contributes(m, 'design-system') && kv.mockups !== 'on' ? { pass: false, reason: 'off' } : { pass: true }) })],
    ['no entities subject', { ...TYPE, capabilities: { ...TYPE.capabilities, subjects: ['pages'] } }],
  ];

  const CONFIGS: Array<Record<string, unknown>> = [
    {},
    { disabledPlugins: [] },
    { disabledPlugins: [MOCKUPS] },
    { disabledPlugins: [OTHER] },
    { disabledPlugins: [MOCKUPS, OTHER] },
    { disabledPlugins: ['@acme/unknown'] },
    { disabledPlugins: ['@inharness-ai/c4s-plugin-frontend-mockups'] },
    { disabledPlugins: ['ui-view'] },
    { disabledPlugins: ['design-system'] },
    { mockups: 'on' },
    { mockups: 'on', disabledPlugins: [MOCKUPS] },
  ];

  it.each(TYPES)('under %s, every disabledPlugins/config gives ui-view and design-system the same activity', (_label, type) => {
    const registry = pool();
    for (const config of CONFIGS) {
      const host = registry.consolidate(config, type);
      const [view, system] = PAIR.map((t) => host.isActive(t));
      expect(view, JSON.stringify(config)).toBe(system);
      expect(host.getEntity('ui-view') === null, JSON.stringify(config)).toBe(host.getEntity('design-system') === null);
      const { active, inactive } = host.partition().types;
      for (const t of PAIR) expect(active.includes(t), `${t} ${JSON.stringify(config)}`).toBe(view);
      for (const t of PAIR) expect(inactive.includes(t), `${t} ${JSON.stringify(config)}`).toBe(!view);
      // Both stay in the pool whatever their activity.
      for (const t of PAIR) expect(host.getAvailable(t)).not.toBeNull();
    }
  });

  it('the pairing is not vacuous: the pair is active without the list and inactive when the envelope is listed', () => {
    const registry = pool();
    const on = registry.consolidate({}, TYPE);
    const off = registry.consolidate({ disabledPlugins: [MOCKUPS] }, TYPE);
    for (const t of PAIR) {
      expect(on.isActive(t)).toBe(true);
      expect(off.isActive(t)).toBe(false);
    }
    // A type name is no key of the list: naming one type of the pair switches off neither.
    const byType = registry.consolidate({ disabledPlugins: ['ui-view'] }, TYPE);
    for (const t of PAIR) expect(byType.isActive(t)).toBe(true);
  });
});

/**
 * [ac:ac-po-wybraniu-stylu-pisania-z-pluginu-w] The same property on a REAL
 * project context (`buildProjectContext` through the plugin-test harness): a
 * Specification project whose `config.json` selects a plugin's writing style
 * activates that plugin, and its entity types are active in the context's host.
 */
describe('[ac:ac-po-wybraniu-stylu-pisania-z-pluginu-w] a Specification ProjectContext with writingStyle set to a plugin\'s style', () => {
  const PLUGIN = '@acme/c4s-plugin-styled';
  const STYLE = 'styled-voice';
  const TYPE_NAME = 'styledoc';
  const manifest: PluginManifest = {
    name: PLUGIN,
    version: '1.0.0',
    hostApiVersion: `^${HOST_API_VERSION}`,
    contributes: {
      entities: [mod(TYPE_NAME)] as never,
      writingStyles: [{ slug: STYLE, title: 'Styled', description: 'styled voice', language: 'en', content: '# Styled' }] as never,
    },
  };
  const selectStyle = (writingStyle: string | null) => (cwd: string) => {
    const file = path.join(cwd, '.claude4spec', 'config.json');
    const config = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(file, JSON.stringify({ ...config, writingStyle }, null, 2) + '\n');
  };

  it('the plugin passes the Spec filter and its entity types are active (listEntities, isActive, types.active)', async () => {
    const { createPluginTestApp } = await import('../../../../tests/helpers/plugin-test-setup.js');
    const app = await createPluginTestApp([manifest], { fsEvents: false, beforeBuild: selectStyle(STYLE) });
    try {
      const part = app.host.partition();
      expect(part.plugins.active).toContain(PLUGIN);
      expect(part.plugins.filtered.map((f) => f.name)).not.toContain(PLUGIN);
      expect(part.types.active).toContain(TYPE_NAME);
      expect(part.types.inactive).not.toContain(TYPE_NAME);
      expect(app.host.isActive(TYPE_NAME)).toBe(true);
      expect(app.host.listEntities().map((m) => m.type)).toContain(TYPE_NAME);
    } finally {
      await app.cleanup();
    }

    // Control: the same project without the style selected filters the plugin out.
    const off = await createPluginTestApp([manifest], { fsEvents: false, beforeBuild: selectStyle(null) });
    try {
      const part = off.host.partition();
      expect(part.plugins.filtered).toContainEqual({ name: PLUGIN, reason: WRITING_STYLE_NOT_SELECTED });
      expect(part.types.inactive).toContain(TYPE_NAME);
      expect(off.host.isActive(TYPE_NAME)).toBe(false);
      expect(off.host.listEntities().map((m) => m.type)).not.toContain(TYPE_NAME);
    } finally {
      await off.cleanup();
    }
  }, 120_000);
});

describe('consolidate — overlay', () => {
  it('overlay undefined ⇒ effective pool = base', () => {
    const host = baseRegistry('endpoint', 'dto').consolidate({}, TYPE);
    expect(host.listAvailable().map((m) => m.type).sort()).toEqual(['dto', 'endpoint']);
    expect(host.shadowReport()).toEqual([]);
  });

  it('merges base ∪ overlay into the effective pool', () => {
    const host = baseRegistry('endpoint').consolidate({}, TYPE, overlayOf([mod('glossary')]));
    expect(host.listAvailable().map((m) => m.type).sort()).toEqual(['endpoint', 'glossary']);
    expect(host.getAvailable('glossary')).not.toBeNull();
  });

  it('overlay shadows a same-typed base module (cross-layer) and reports it', () => {
    const baseEndpoint = mod('endpoint');
    const overlayEndpoint = mod('endpoint');
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, baseEndpoint);
    const host = registry.consolidate({}, TYPE, overlayOf([overlayEndpoint]));

    // The overlay module wins the lookup.
    expect(host.getAvailable('endpoint')).toBe(overlayEndpoint);
    expect(host.listAvailable().filter((m) => m.type === 'endpoint')).toHaveLength(1);
    expect(host.shadowReport()).toEqual([
      { type: 'endpoint', overlayOrigin: '.claude4spec/plugins/endpoint-pkg' },
    ]);
  });

  /**
   * 2.1.78 (M44) — the gate trusts a tool's declared `operationClass` only on a
   * base-layer server, so the host records, at `mountBackend`, which layer
   * registered each plugin server. A host-owned server registered afterwards
   * is not a plugin server and is not recorded.
   */
  it('records the layer of every MCP server a plugin registers while mounting (base vs overlay)', () => {
    const withServer = (type: string): BackendModule => ({
      ...mod(type),
      backend: {
        mount: (ctx: MountContext) =>
          ctx.registerMcpServer(`${type}-tools`, () =>
            createMcpServer({
              name: `${type}-tools`,
              tools: [mcpTool('peek', 'peek', { x: z.string().optional() }, async () => ({ content: [] }), undefined, 'read')],
            }),
          ),
      },
    });
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, withServer('endpoint'));
    const host = registry.consolidate({}, TYPE, overlayOf([withServer('glossary')]));
    const ctx = { registerMcpServer: (n: string, f: () => never) => host.registerMcpServer(n, f) } as unknown as MountContext;
    host.mountBackend(ctx);
    host.registerMcpServer('reference-tools', () => createMcpServer({ name: 'reference-tools', tools: [] }));

    expect([...host.pluginServerLayers!()].sort()).toEqual([
      ['endpoint-tools', 'base'],
      ['glossary-tools', 'overlay'],
    ]);
    // The declared class rides the built handle, where the gate reads it.
    const built = host.buildMcpServers().find((s) => s.name === 'endpoint-tools')!;
    expect(built.server.tools?.[0]?.operationClass).toBe('read');
  });

  it('an overlay-only type carries no shadow entry', () => {
    const host = baseRegistry('endpoint').consolidate({}, TYPE, overlayOf([mod('glossary')]));
    expect(host.shadowReport()).toEqual([]);
  });

  it('applies disabledPlugins to the merged pool (overlay plugins activatable like base ones)', () => {
    const host = baseRegistry('endpoint', 'dto').consolidate(
      { disabledPlugins: ['@fixture/envelope-endpoint', '@fixture/envelope-dto'] },
      TYPE,
      overlayOf([mod('glossary')]),
    );
    const part = host.partition();
    expect(part.types.active).toEqual(['glossary']);
    expect(part.types.inactive).toEqual(['dto', 'endpoint']);
    expect(part.plugins.unknown).toEqual([]);
    expect(host.isActive('glossary')).toBe(true);
  });

  /**
   * The three sets ARE the payload of `GET /api/_meta/entities`, so their
   * properties are an API contract, not an internal detail: the client reapplies
   * activation from this response on project navigation (activation is a lazy
   * resolution, not a process restart), and a set that reordered between two
   * calls would churn the client's module registry for no reason.
   */
  it('partitions plugins and types into disjoint, total, deterministically ordered sets', () => {
    const registry = baseRegistry('endpoint', 'dto', 'ac');
    const config = { disabledPlugins: ['@fixture/envelope-dto', '@nowhere/ghost'] };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = registry.consolidate(config, TYPE, overlayOf([mod('glossary')]));
    warn.mockRestore();

    const part = host.partition();
    // 2.1.26 — the identity carries no ordering field, so every set is listed
    // by name/type: registration order (endpoint, dto, ac) does not leak into
    // the payload.
    expect(part).toEqual({
      plugins: {
        active: ['.claude4spec/plugins/glossary-pkg', '@fixture/envelope-ac', '@fixture/envelope-endpoint'],
        disabled: ['@fixture/envelope-dto'],
        filtered: [],
        unknown: [{ name: '@nowhere/ghost', status: 'unknown' }],
      },
      types: { active: ['ac', 'endpoint', 'glossary'], inactive: ['dto'] },
    });

    // Types: disjoint and total over the effective pool.
    const all = [...part.types.active, ...part.types.inactive];
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(host.listAvailable().map((m) => m.type).sort());

    // Stable across calls, and PER PROJECT: the same process serving a second
    // config answers with different sets, which is why this cannot be cached
    // process-wide.
    expect(host.partition()).toEqual(part);
    const other = registry.consolidate({ disabledPlugins: ['@fixture/envelope-ac'] }, TYPE, overlayOf([mod('glossary')]));
    expect(other.partition().types.active).toEqual(['dto', 'endpoint', 'glossary']);
  });

  it('[ac:ac-plugin-project-local-wnoszacy-type-obe] a project-local type present in the base shadows it — reported by the per-project /_meta/plugins with both origins, not an error', async () => {
    const baseEndpoint = mod('endpoint');
    const overlayEndpoint = mod('endpoint');
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, baseEndpoint);
    let host!: ReturnType<PluginRegistryImpl['consolidate']>;
    expect(() => {
      host = registry.consolidate({}, TYPE, overlayOf([overlayEndpoint]));
    }).not.toThrow();
    // Project-local wins the effective pool.
    expect(host.getAvailable('endpoint')).toBe(overlayEndpoint);
    expect(host.partition().types.active).toEqual(['endpoint']);

    const app = express().use(
      pluginHostRouter({
        host,
        registry: {} as never,
        workspace: {} as never,
        projectId: 'p1',
        basePackages: [
          { package: '@acme/c4s-plugin-api', status: 'loaded', layer: 'base', contributedTypes: ['endpoint'] },
        ],
        overlayRecords: [
          {
            package: 'endpoint-pkg',
            status: 'loaded',
            layer: 'overlay',
            trust: 'trusted',
            contributedTypes: ['endpoint'],
            origin: '.claude4spec/plugins/endpoint-pkg',
          },
        ],
        localPluginsPresent: true,
        trust: true,
      }),
    );
    const res = await request(app).get('/_meta/plugins');
    expect(res.status).toBe(200);
    expect(res.body.types).toEqual([
      {
        type: 'endpoint',
        state: 'shadowed',
        origin: { base: '@acme/c4s-plugin-api', overlay: '.claude4spec/plugins/endpoint-pkg' },
      },
    ]);
    // Both packages stay loaded — shadowing is a report, not a rejection.
    expect((res.body.packages as Array<{ status: string }>).map((p) => p.status)).toEqual(['loaded', 'loaded']);
  });

  it('[section:z7l89jhf] the host exposes no plugin settings list — no listSettings() and no /_meta/plugin-settings route', async () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin({
      name: '@acme/c4s-plugin-cmds',
      version: '1.0.0',
      hostApiVersion: '^2.0.0',
      contributes: { commands: [{ name: 'x-insert', trigger: 'x', label: 'Insert X', popoverKind: 'x' }] },
    });
    const host = registry.consolidate({}, TYPE);
    expect('listSettings' in host).toBe(false);

    const app = express().use(
      pluginHostRouter({
        host,
        registry: {} as never,
        workspace: {} as never,
        projectId: 'p1',
        basePackages: [],
        overlayRecords: [],
        localPluginsPresent: false,
        trust: undefined,
      }),
    );
    expect((await request(app).get('/_meta/plugin-settings')).status).toBe(404);
    // The sibling channel that stays is still served.
    const commands = await request(app).get('/_meta/plugin-commands');
    expect(commands.status).toBe(200);
    expect((commands.body.commands as Array<{ trigger: string }>).map((c) => c.trigger)).toEqual(['x']);
  });

  it('[ac:ac-slash-commandy-pluginu-nieaktywnego-w] /_meta/plugin-commands serves only the commands of the plugins active in the project', async () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin({
      name: '@acme/c4s-plugin-kept',
      version: '1.0.0',
      hostApiVersion: '^2.0.0',
      contributes: { commands: [{ name: 'kept-insert', trigger: 'kept', label: 'Insert Kept', popoverKind: 'kept' }] },
    });
    registry.registerPlugin({
      name: '@acme/c4s-plugin-off',
      version: '1.0.0',
      hostApiVersion: '^2.0.0',
      contributes: { commands: [{ name: 'off-insert', trigger: 'off', label: 'Insert Off', popoverKind: 'off' }] },
    });
    const commandsOf = async (config: { disabledPlugins: string[] }): Promise<string[]> => {
      // One router per ProjectContext: a context rebuild consolidates a new host.
      const app = express().use(
        pluginHostRouter({
          host: registry.consolidate(config, TYPE),
          registry: {} as never,
          workspace: {} as never,
          projectId: 'p1',
          basePackages: [],
          overlayRecords: [],
          localPluginsPresent: false,
          trust: undefined,
        }),
      );
      const res = await request(app).get('/_meta/plugin-commands');
      expect(res.status).toBe(200);
      return (res.body.commands as Array<{ name: string }>).map((c) => c.name);
    };

    expect(await commandsOf({ disabledPlugins: [] })).toEqual(['kept-insert', 'off-insert']);
    // The same pool after a rebuild with the plugin disabled: its command is gone.
    expect(await commandsOf({ disabledPlugins: ['@acme/c4s-plugin-off'] })).toEqual(['kept-insert']);
  });
});

/**
 * Host API 2.0.0 — `mountBackend` runs NO migrations, so the two suites that
 * used to live here are gone rather than rewritten.
 *
 * They pinned real properties of a mechanism that no longer exists: that a
 * module's table was created BEFORE its `mount()` first queried it, that a
 * re-mount after ProjectContext dispose was idempotent, and that a broken
 * migration in a DEACTIVATED type did not fail the whole project build while the
 * same failure in an ACTIVE one did.
 *
 * Where each property went, so none of them is merely dropped:
 *   - "table exists before mount" is now structural. `applyProjection` runs at
 *     ProjectContext construction, before `mountBackend` and before
 *     `indexAll()`, over every AVAILABLE module. Covered by
 *     `upgrade-adoption.test.ts` ("a deactivated type keeps its (empty) table").
 *   - "idempotent across a re-mount" is now a property of the generator itself,
 *     which asks the database what it already has instead of consulting a
 *     ledger. Covered by `projection.golden.test.ts` and by
 *     `upgrade-adoption.test.ts` ("a second boot changes nothing further").
 *   - "a broken migration must not fail the build" has no analogue, because a
 *     schema that will not apply is no longer expressible. The generator only
 *     CREATEs and ADDs COLUMNs; a schema the host cannot project is rejected at
 *     REGISTRATION by `data-schema-validation.ts`, where the consequence is that
 *     one plugin does not load rather than that one project never builds.
 */

describe('buildMcpServers — one malformed plugin must not kill the turn', () => {
  /** A valid handle is the `{server, config}` shape `createMcpServer(...)` returns. */
  const validInstance = (name: string) => ({ server: { __name: name }, config: { type: 'sdk' } });

  function hostWith(factories: Record<string, () => unknown>) {
    const host = baseRegistry('endpoint').consolidate({}, TYPE);
    for (const [name, factory] of Object.entries(factories)) {
      host.registerMcpServer(name, factory as () => never);
    }
    return host;
  }

  function silenceWarn() {
    return vi.spyOn(console, 'warn').mockImplementation(() => {});
  }

  /**
   * Brief `0-2-35-to-next` item 3b. This is the ONE failure here that is fatal
   * rather than skipped, and the asymmetry is the point: a plugin that returns a
   * repeat instance does not merely lose its own tools — an McpServer binds to
   * exactly one transport, so the shared map goes dark for everyone, brief-tools
   * included, and the symptom is tool calls with no result at all.
   */
  it('throws, naming the plugin, when a factory returns an instance already returned', () => {
    const memoized = validInstance('memoizing-tools');
    const host = hostWith({
      'endpoint-tools': () => validInstance('endpoint-tools'),
      'memoizing-tools': () => memoized,
      'other-tools': () => memoized,
    });

    // Fatal only on the MOUNT path. The external read surface composes from the
    // same method, never connects the handles, and runs where a throw would take
    // the process down — so there it degrades to a warning, as everything else
    // in this method does.
    expect(() => host.buildMcpServers({ strict: true })).toThrow(/other-tools/);
    expect(() => host.buildMcpServers({ strict: true })).toThrow(/fresh/i);

    const warn = silenceWarn();
    expect(host.buildMcpServers().map((e) => e.name)).toEqual(['endpoint-tools', 'memoizing-tools']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('other-tools'));
    warn.mockRestore();
  });

  it('lets two structurally identical handles through — identity is what matters', () => {
    // Two separate `createMcpServer` calls can look alike; only the same object
    // twice is the transport-binding hazard.
    const host = hostWith({
      'a-tools': () => ({ server: {}, config: { type: 'sdk' } }),
      'b-tools': () => ({ server: {}, config: { type: 'sdk' } }),
    });
    expect(host.buildMcpServers()).toHaveLength(2);
  });

  it('refuses a server registered under a key the Claude Code CLI reserves', () => {
    const host = baseRegistry('endpoint').consolidate({}, TYPE);
    expect(() => host.registerMcpServer('workspace', () => validInstance('workspace') as never)).toThrow(
      /"workspace" is reserved/,
    );
    expect(host.buildMcpServers()).toEqual([]);
  });

  it('[section:3f5ej79s] `include` selects by name BEFORE a factory runs — a rejected server is never built', () => {
    const calls: string[] = [];
    const host = hostWith({
      'entity-tools': () => (calls.push('entity-tools'), validInstance('entity-tools')),
      'release-tools': () => (calls.push('release-tools'), validInstance('release-tools')),
    });
    const built = host.buildMcpServers({ include: (name) => name === 'release-tools' });
    expect(built.map((e) => e.name)).toEqual(['release-tools']);
    expect(calls).toEqual(['release-tools']);
  });

  it('passes a well-formed McpServerInstance through untouched', () => {
    const instance = validInstance('ok-tools');
    const host = hostWith({ 'ok-tools': () => instance });
    expect(host.buildMcpServers()).toEqual([{ name: 'ok-tools', server: instance }]);
  });

  it('skips a hand-rolled `{name, version, tools}` descriptor and keeps the healthy servers', () => {
    // The exact shape `c4s-plugin-database-tables` returned: no `config`, so
    // `agent-turn` would have put `undefined` into the adapter's mcpServers map
    // and every turn in every project of the workspace died on `serverConfig.type`.
    const healthy = validInstance('endpoint-tools');
    const warn = silenceWarn();
    const host = hostWith({
      'database-table-tools': () => ({ name: 'database-table-tools', version: '1.0.0', tools: [] }),
      'endpoint-tools': () => healthy,
    });

    const built = host.buildMcpServers();

    // The invariant whose absence broke the whole workspace: a bad plugin
    // costs only its own tools.
    expect(built).toEqual([{ name: 'endpoint-tools', server: healthy }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('database-table-tools'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('createMcpServer'));
    warn.mockRestore();
  });

  it('skips a factory returning undefined', () => {
    const warn = silenceWarn();
    const host = hostWith({ 'bad-tools': () => undefined });
    expect(host.buildMcpServers()).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('skips a throwing factory instead of failing the turn', () => {
    const healthy = validInstance('endpoint-tools');
    const warn = silenceWarn();
    const host = hostWith({
      'bad-tools': () => {
        throw new Error('boom');
      },
      'endpoint-tools': () => healthy,
    });

    let built: ReturnType<typeof host.buildMcpServers> = [];
    expect(() => {
      built = host.buildMcpServers();
    }).not.toThrow();
    expect(built).toEqual([{ name: 'endpoint-tools', server: healthy }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('boom'));
    warn.mockRestore();
  });

  it('auto-unwraps a pre-0.1.133 thunk (compat shim moved here from manifest-adapter)', () => {
    const instance = validInstance('legacy-tools');
    const warn = silenceWarn();
    const host = hostWith({ 'legacy-tools': () => () => instance });

    expect(host.buildMcpServers()).toEqual([{ name: 'legacy-tools', server: instance }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pre-0.1.133'));
    warn.mockRestore();
  });

  it('skips a thunk that unwraps to a malformed value', () => {
    const warn = silenceWarn();
    const host = hostWith({ 'legacy-bad-tools': () => () => ({ tools: [] }) });
    expect(host.buildMcpServers()).toEqual([]);
    warn.mockRestore();
  });
});

/**
 * 2.1.57 (M13 `z7l89jhf` `mcpServer?`, M33 `m33load01` (d)) — the pool refuses,
 * at plugin load, a tool name declared twice in one `${type}-tools` server and a
 * server name already registered, with `PLUGIN_TOOL_CONFLICT` on the model of
 * `PLUGIN_TYPE_CONFLICT`. Neither the silent factory overwrite nor the silent
 * per-turn drop of the whole server survives.
 */
describe('[section:m33load01] PLUGIN_TOOL_CONFLICT — tool server refusals at plugin load', () => {
  const tool = (name: string) => mcpTool(name, `${name} tool`, { q: z.string() }, async () => ({ content: [] }));

  /** A module carrying the declarative `backend.mcpServer` slot (lowered by `registerEntityModule`). */
  function modWithServer(type: string, toolNames: string[]): BackendModule {
    return {
      ...mod(type),
      backend: {
        mcpServer: () => createMcpServer({ name: `${type}-tools`, tools: toolNames.map(tool) }),
      },
    };
  }

  /** A module writing `mount` by hand and registering a server under a name of its choosing. */
  function modMounting(type: string, serverName: string): BackendModule {
    return {
      ...mod(type),
      backend: {
        mount: (ctx: MountContext) =>
          ctx.registerMcpServer(serverName, () => createMcpServer({ name: serverName, tools: [tool(`${type}_op`)] })),
      },
    };
  }

  function mountCtx(host: { registerMcpServer: MountContext['registerMcpServer'] }): MountContext {
    return { registerMcpServer: (name, factory) => host.registerMcpServer(name, factory) } as MountContext;
  }

  it('[section:m33load01] the facade refuses a tool name declared twice in one server with PLUGIN_TOOL_CONFLICT', () => {
    expect(() => createMcpServer({ name: 'glossary-tools', tools: [tool('lookup'), tool('lookup')] })).toThrow(
      /PLUGIN_TOOL_CONFLICT.*"lookup".*twice/,
    );
    try {
      createMcpServer({ name: 'glossary-tools', tools: [tool('lookup'), tool('lookup')] });
    } catch (err) {
      expect((err as { code?: string }).code).toBe('PLUGIN_TOOL_CONFLICT');
    }
  });

  it('[section:m33load01] mounting a plugin whose tool server declares a tool twice is refused at load, naming the server', () => {
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, modWithServer('glossary', ['lookup', 'lookup']));
    const host = registry.consolidate({}, TYPE);
    let caught: unknown;
    try {
      host.mountBackend(mountCtx(host));
    } catch (err) {
      caught = err;
    }
    expect((caught as { code?: string }).code).toBe('PLUGIN_TOOL_CONFLICT');
    expect((caught as Error).message).toMatch(/MCP server "glossary-tools"/);
    expect((caught as Error).message).toMatch(/"lookup" is declared twice/);
  });

  it('[section:m33load01] a second server under a name already in the pool is refused, and the first factory is kept', () => {
    const host = baseRegistry('endpoint').consolidate({}, TYPE);
    const first = () => createMcpServer({ name: 'shared-tools', tools: [tool('a')] });
    host.registerMcpServer('shared-tools', first);
    let caught: unknown;
    try {
      host.registerMcpServer('shared-tools', () => createMcpServer({ name: 'shared-tools', tools: [tool('b')] }));
    } catch (err) {
      caught = err;
    }
    expect((caught as { code?: string }).code).toBe('PLUGIN_TOOL_CONFLICT');
    expect((caught as Error).message).toMatch(/"shared-tools" is already registered/);
    // No silent overwrite: the pool still builds the FIRST server.
    const built = host.buildMcpServers();
    expect(built.map((e) => e.name)).toEqual(['shared-tools']);
    expect((built[0]!.server as { tools?: Array<{ name: string }> }).tools?.map((t) => t.name)).toEqual(['a']);
  });

  it('[section:m33load01] two plugins mounting a server under the same name — the second is refused at load', () => {
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, modMounting('alpha', 'shared-tools'));
    registerFixtureEnvelope(registry, modMounting('beta', 'shared-tools'));
    const host = registry.consolidate({}, TYPE);
    expect(() => host.mountBackend(mountCtx(host))).toThrow(/PLUGIN_TOOL_CONFLICT.*"shared-tools"/);
  });

  it('[section:m33load01] distinct tool and server names load, and every other factory failure keeps its per-turn posture', () => {
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, modWithServer('glossary', ['lookup', 'define']));
    registerFixtureEnvelope(registry, {
      ...mod('broken'),
      backend: {
        mcpServer: () => {
          throw new Error('boom');
        },
      },
    });
    const host = registry.consolidate({}, TYPE);
    expect(() => host.mountBackend(mountCtx(host))).not.toThrow();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const built = host.buildMcpServers();
    expect(built.map((e) => e.name)).toEqual(['glossary-tools']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('boom'));
    warn.mockRestore();
  });
});

describe('[section:g2q8gg1v] tool registration warnings — no operationClass, and \'read\' named with a write verb', () => {
  const handler = async () => ({ content: [] });
  const NO_CLASS = 'glossary-tools: tool "lookup" declares no operationClass — it is treated as write and withheld from subagents';
  const READ_WRITE_VERB =
    "glossary-tools: tool \"create_note\" declares operationClass 'read' but its name starts with a write verb — the declaration is honoured";

  /** A module whose declarative server carries: an undeclared tool, a 'read' tool with a write verb, a clean 'read' and a 'write'. */
  function glossary(): BackendModule {
    return {
      ...mod('glossary'),
      backend: {
        mcpServer: () =>
          createMcpServer({
            name: 'glossary-tools',
            tools: [
              mcpTool('lookup', 'lookup', { q: z.string() }, handler),
              mcpTool('create_note', 'create note', { q: z.string() }, handler, undefined, 'read'),
              mcpTool('get_term', 'get term', { q: z.string() }, handler, undefined, 'read'),
              mcpTool('update_term', 'update term', { q: z.string() }, handler, undefined, 'write'),
            ],
          }),
      },
    };
  }

  function mountCtx(host: { registerMcpServer: MountContext['registerMcpServer'] }): MountContext {
    return { registerMcpServer: (name, factory) => host.registerMcpServer(name, factory) } as MountContext;
  }

  it('[section:g2q8gg1v] [section:9uq3kui1] both warnings go once to the server log and onto the package record of /_meta/plugins; the build succeeds', async () => {
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, glossary());
    const host = registry.consolidate({}, TYPE);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => host.mountBackend(mountCtx(host))).not.toThrow();
      const logged = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('TOOL_WARNING'));
      expect(logged).toEqual([`[plugin-host] TOOL_WARNING ${NO_CLASS}`, `[plugin-host] TOOL_WARNING ${READ_WRITE_VERB}`]);
    } finally {
      warn.mockRestore();
    }
    expect(host.toolRegistrationWarnings().map((w) => w.message)).toEqual([NO_CLASS, READ_WRITE_VERB]);
    // The server is built and keeps every tool.
    const built = host.buildMcpServers().find((s) => s.name === 'glossary-tools')!;
    expect(built.server.tools?.map((t) => t.name)).toEqual(['lookup', 'create_note', 'get_term', 'update_term']);

    const app = express().use(
      pluginHostRouter({
        host,
        registry: {} as never,
        workspace: {} as never,
        projectId: 'p1',
        basePackages: [
          { package: '@acme/c4s-plugin-glossary', status: 'loaded', layer: 'base', contributedTypes: ['glossary'] },
          { package: '@acme/c4s-plugin-other', status: 'loaded', layer: 'base', contributedTypes: ['other'] },
        ],
        overlayRecords: [],
        localPluginsPresent: false,
        trust: undefined,
      }),
    );
    const res = await request(app).get('/_meta/plugins');
    expect(res.status).toBe(200);
    const packages = res.body.packages as Array<{ package: string; warnings?: string[] }>;
    expect(packages.find((p) => p.package === '@acme/c4s-plugin-glossary')?.warnings).toEqual([NO_CLASS, READ_WRITE_VERB]);
    expect(packages.find((p) => p.package === '@acme/c4s-plugin-other')?.warnings).toBeUndefined();
  });

  it('[section:g2q8gg1v] the name↔class warning leaves the cell alone: a \'read\' tool named with a write verb stays entities:read on a base server', () => {
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, glossary());
    const host = registry.consolidate({}, TYPE);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      host.mountBackend(mountCtx(host));
    } finally {
      warn.mockRestore();
    }
    expect(host.pluginServerLayers().get('glossary-tools')).toBe('base');
    const tools = host.buildMcpServers().find((s) => s.name === 'glossary-tools')!.server.tools ?? [];
    const cell = (name: string) => pluginToolCell(tools.find((t) => t.name === name)!, { overlay: false });
    expect(cell('create_note')).toEqual({ przedmiot: 'entities', dzialanie: 'read' });
    expect(cell('get_term')).toEqual({ przedmiot: 'entities', dzialanie: 'read' });
    expect(cell('lookup')).toEqual({ przedmiot: 'entities', dzialanie: 'write' });
  });

  it('[section:g2q8gg1v] warnings never replace PLUGIN_TOOL_CONFLICT: a duplicate tool or server name is still refused', () => {
    const dupTool = new PluginRegistryImpl();
    registerFixtureEnvelope(dupTool, {
      ...mod('glossary'),
      backend: {
        mcpServer: () =>
          createMcpServer({
            name: 'glossary-tools',
            tools: [mcpTool('lookup', 'a', { q: z.string() }, handler), mcpTool('lookup', 'b', { q: z.string() }, handler)],
          }),
      },
    });
    const h1 = dupTool.consolidate({}, TYPE);
    expect(() => h1.mountBackend(mountCtx(h1))).toThrow(/PLUGIN_TOOL_CONFLICT/);

    const mounting = (type: string): BackendModule => ({
      ...mod(type),
      backend: {
        mount: (ctx: MountContext) =>
          ctx.registerMcpServer('shared-tools', () =>
            createMcpServer({ name: 'shared-tools', tools: [mcpTool(`create_${type}`, 'x', { q: z.string() }, handler)] }),
          ),
      },
    });
    const dupServer = new PluginRegistryImpl();
    registerFixtureEnvelope(dupServer, mounting('alpha'));
    registerFixtureEnvelope(dupServer, mounting('beta'));
    const h2 = dupServer.consolidate({}, TYPE);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => h2.mountBackend(mountCtx(h2))).toThrow(/PLUGIN_TOOL_CONFLICT.*"shared-tools"/);
    } finally {
      warn.mockRestore();
    }
  });
});
