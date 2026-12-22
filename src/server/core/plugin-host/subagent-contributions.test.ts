/**
 * `contributes.subagents` as the FIFTH pull-read capability.
 *
 * The point of these cases is the plumbing, not the policy: raw contributions must ride
 * the plugin record and the project-local overlay untouched, reach
 * `ProjectPluginHost.listContributions('subagents')` in discovery order, and disappear the
 * moment the record does. Validation, dedupe and sanitizing live in
 * `services/plugin-subagents.ts` and are covered there.
 *
 * 2.2.26 (M13 `m13plset`): the subagents of a plugin follow its activity — only active
 * plugins contribute.
 */
import { describe, expect, it } from 'vitest';
import { PluginRegistryImpl } from './registry.js';
import type { ProjectPluginHost, ProjectPluginOverlay } from './types.js';
import type { PluginManifest, PluginSubagentContribution } from '../../../shared/plugin-host/manifest.js';
import { SPEC_PROJECT_TYPE } from '../../project-types/entries.js';
import type { ProjectTypeEntry } from '../../project-types/registry.js';
import { KNOWN_CONTEXT_TYPES, subagentsFor } from '../../services/chat-context.js';
import { CONTEXT_TYPE_REGISTRY } from '../../services/context-types/registry.js';
import { HOST_API_VERSION } from '../../../shared/plugin-host/manifest.js';
import { hostApiContextTypesFor } from './contribution-scope.js';

const TYPE = SPEC_PROJECT_TYPE;

const sub = (name: string): PluginSubagentContribution => ({
  name,
  description: `Explores ${name}.`,
  promptBody: `Body for ${name}.`,
  tools: ['mcp__reference-tools__get_page'],
});

function manifest(
  name: string,
  subagents: PluginSubagentContribution[],
  hostApiVersion = '^2.0.0',
): PluginManifest {
  return {
    name,
    version: '1.0.0',
    hostApiVersion,
    contributes: { subagents },
  };
}

/** A trusted overlay holding one project-local plugin `name` that contributes `subagents`. */
function overlayWith(subagents: PluginSubagentContribution[], name = '@local/subagents'): ProjectPluginOverlay {
  return {
    listLocal: () => [],
    origin: () => '',
    listPlugins: () => [{ name, contributedTypes: [], contributes: { subagents } }],
    listCommands: () => [],
    listSubagents: () => subagents,
  };
}

const subagentNames = (host: ProjectPluginHost): string[] =>
  host.listContributions('subagents').map((s) => s.contribution.name);

describe('contributes.subagents — pull-read off the plugin record', () => {
  it('an entity-less plugin contributing only a subagent still surfaces it', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/only-a-subagent', [sub('domain-explore')]));
    const host = registry.consolidate({}, TYPE);
    expect(host.listContributions('subagents')).toEqual([
      { plugin: '@acme/only-a-subagent', contribution: expect.objectContaining({ name: 'domain-explore' }) },
    ]);
  });

  it('carries the contribution RAW — policy is not applied at registration', () => {
    const registry = new PluginRegistryImpl();
    // A name the host reserves and a tool the sanitizer strips: both must survive THIS
    // layer untouched, because dedupe and sanitizing span both layers and happen per turn.
    registry.registerPlugin(
      manifest('@acme/raw', [{ ...sub('spec-explore'), tools: ['Agent'] }]),
    );
    const [only] = registry.consolidate({}, TYPE).listContributions('subagents');
    expect(only!.contribution.name).toBe('spec-explore');
    expect(only!.contribution.tools).toEqual(['Agent']);
  });

  /**
   * The teardown-free claim, as a test. `unregisterPlugin` deletes the record and nothing
   * else; because `listContributions` reads by pull and keeps no copy, that is the whole of
   * the teardown — the contribution is gone from the next turn with no session restart.
   */
  it('unregisterPlugin removes the contribution with no teardown step of its own', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/p', [sub('domain-explore')]));
    const host = registry.consolidate({}, TYPE);
    expect(host.listContributions('subagents')).toHaveLength(1);

    registry.unregisterPlugin('@acme/p');
    expect(host.listContributions('subagents')).toEqual([]);
    expect(registry.consolidate({}, TYPE).listContributions('subagents')).toEqual([]);
  });

  it('a plugin declaring no subagents contributes none', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin({
      name: '@acme/quiet',
      version: '1.0.0',
      hostApiVersion: '^2.0.0',
      contributes: {},
    });
    expect(registry.consolidate({}, TYPE).listContributions('subagents')).toEqual([]);
  });

  it('[section:m13plset] a disabled plugin contributes no subagent', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/p', [sub('domain-explore')]));
    registry.registerPlugin(manifest('@acme/q', [sub('other-explore')]));
    const host = registry.consolidate({ disabledPlugins: ['@acme/p'] }, TYPE);
    expect(subagentNames(host)).toEqual(['other-explore']);
  });
});

describe('contributes.subagents — base pool ∪ project-local overlay', () => {
  it('concatenates base then overlay, preserving discovery order', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/a', [sub('from-base')]));
    const host = registry.consolidate({}, TYPE, overlayWith([sub('from-overlay')]));
    // Order is the dedupe key downstream (first-by-discovery wins), so base must lead.
    expect(subagentNames(host)).toEqual(['from-base', 'from-overlay']);
  });

  it('a project-local plugin contributes on equal footing with an npm-installed one', () => {
    const registry = new PluginRegistryImpl();
    const host = registry.consolidate({}, TYPE, overlayWith([sub('local-only')]));
    expect(subagentNames(host)).toEqual(['local-only']);
  });

  it('does NOT dedupe by subagent name — base and overlay both reach the resolver', () => {
    // Two layers, two plugins, the same subagent name: both must reach the resolver so
    // it can apply first-wins itself. Collapsing them here would hide the collision.
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/base', [sub('same-name')]));
    const host = registry.consolidate({}, TYPE, overlayWith([sub('same-name')], '@local/other'));
    expect(host.listContributions('subagents').map((s) => s.plugin)).toEqual(['@acme/base', '@local/other']);
  });

  it('a disabled overlay plugin contributes no subagent', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/a', [sub('from-base')]));
    const host = registry.consolidate(
      { disabledPlugins: ['@local/subagents'] },
      TYPE,
      overlayWith([sub('from-overlay')]),
    );
    expect(subagentNames(host)).toEqual(['from-base']);
  });

  it('[section:m13plset] does not follow the entities subject — an active plugin keeps its subagent where no type is active', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/a', [sub('domain-explore')]));
    // A project type without `entities` has no active type; the plugin is still active.
    const noEntities: ProjectTypeEntry = { ...TYPE, capabilities: { ...TYPE.capabilities, subjects: ['pages'] } };
    const host = registry.consolidate({}, noEntities);
    expect(host.partition().plugins.active).toEqual(['@acme/a']);
    expect(subagentNames(host)).toEqual(['domain-explore']);
  });
});

describe('subagentsFor(project, contextType) — only active plugins contribute (2.2.26)', () => {
  /**
   * Declared at the running Host API version and named in every context type of that
   * version's set (2.1.88, M13 `irsmg4jn`: a value outside the declared set drops the
   * entry at admission), so only the plugin's activity and the row decide.
   */
  const declaredRange = `^${HOST_API_VERSION}`;
  const declaredSet = hostApiContextTypesFor(declaredRange).contextTypes;
  const everywhere: PluginSubagentContribution = {
    ...sub('domain-explore'),
    contextTypes: [...declaredSet] as unknown as NonNullable<PluginSubagentContribution['contextTypes']>,
  };
  /** The rows inside the declared set that take plugin subagents at all (M45 `uomqh1pu`). */
  const accepting = KNOWN_CONTEXT_TYPES.filter((ct) => {
    const row = CONTEXT_TYPE_REGISTRY[ct];
    return declaredSet.includes(ct) && row.subagent !== null && (row.pluginSubagents ?? 'accepts') === 'accepts';
  });

  it('[ac:ac-subagenci-pluginu-nieaktywnego-w-proj] a disabled plugin\'s subagent is absent from every context type; present when the plugin is active', () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/p', [everywhere], declaredRange));

    const disabled = { pluginHost: registry.consolidate({ disabledPlugins: ['@acme/p'] }, TYPE) };
    for (const ct of KNOWN_CONTEXT_TYPES) {
      expect(subagentsFor(disabled, ct, true).map((s) => s.name), ct).not.toContain('domain-explore');
    }

    const active = { pluginHost: registry.consolidate({}, TYPE) };
    expect(accepting).toContain('chat');
    for (const ct of accepting) {
      expect(subagentsFor(active, ct, true).map((s) => s.name), ct).toContain('domain-explore');
    }
  });

  it('[ac:ac-subagenci-pluginu-nieaktywnego-w-proj] the same holds for a disabled project-local plugin', () => {
    const registry = new PluginRegistryImpl();
    const overlay = overlayWith([everywhere]);
    const disabled = { pluginHost: registry.consolidate({ disabledPlugins: ['@local/subagents'] }, TYPE, overlay) };
    for (const ct of KNOWN_CONTEXT_TYPES) {
      expect(subagentsFor(disabled, ct, true).map((s) => s.name), ct).not.toContain('domain-explore');
    }
    const active = { pluginHost: registry.consolidate({}, TYPE, overlay) };
    for (const ct of accepting) {
      expect(subagentsFor(active, ct, true).map((s) => s.name), ct).toContain('domain-explore');
    }
  });
});
