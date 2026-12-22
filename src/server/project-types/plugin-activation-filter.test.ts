import { describe, expect, it } from 'vitest';
import { hostCapabilityRegistry, ProjectTypeRegistryError } from './capabilities.js';
import {
  buildProjectTypeRegistry,
  hostProjectTypeRegistry,
  pluginActivationFilterOf,
  type PluginActivationFilter,
  type PluginActivationManifest,
  type ProjectTypeEntry,
} from './registry.js';
import {
  AGENT_PROJECT_TYPE,
  CODEBASE_PROJECT_TYPE,
  SKILL_PROJECT_TYPE,
  SPEC_PLUGIN_ACTIVATION_FILTER,
  SPEC_PROJECT_TYPE,
  WORKFLOW_PROJECT_TYPE,
  WRITING_STYLE_NOT_SELECTED,
  WRITING_STYLE_PROJECT_TYPE,
} from './entries.js';
import { FieldRegistry } from '../settings/field-registry.js';
import { buildFieldRegistry } from '../settings/registry.js';
import type { WritingStyleContribution } from '../../shared/plugin-host/manifest.js';

const style = (slug: string): WritingStyleContribution =>
  ({ slug, title: slug, description: 'd', language: 'en', content: 'x' }) as WritingStyleContribution;

const plugin = (contributes: PluginActivationManifest['contributes']): PluginActivationManifest => ({ contributes });

const entry = (over: Partial<ProjectTypeEntry> = {}): ProjectTypeEntry => ({
  slug: 'x-type',
  name: 'X',
  description: 'd',
  position: 10,
  icon: 'Circle',
  railLabel: 'X',
  promptDescription: 'p',
  capabilities: { subjects: [], switches: [], others: {} },
  onboarding: null,
  starterContent: null,
  ...over,
});

const passAll: PluginActivationFilter['predicate'] = () => ({ pass: true });

function refusal(fn: () => unknown): ProjectTypeRegistryError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ProjectTypeRegistryError);
    expect((err as ProjectTypeRegistryError).code).toBe('PROJECT_TYPE_REGISTRY_INVALID');
    return err as ProjectTypeRegistryError;
  }
  throw new Error('expected a PROJECT_TYPE_REGISTRY_INVALID refusal, got none');
}

describe('M58 `d4zumign` — the Specification plugin activation filter (2.2.26)', () => {
  const { predicate } = SPEC_PLUGIN_ACTIVATION_FILTER;

  it('reads the key writingStyle', () => {
    expect(SPEC_PLUGIN_ACTIVATION_FILTER.keys).toEqual(['writingStyle']);
    expect(SPEC_PROJECT_TYPE.pluginActivationFilter).toBe(SPEC_PLUGIN_ACTIVATION_FILTER);
  });

  it('passes a plugin with no writing style, whatever writingStyle says', () => {
    expect(predicate(plugin({}), { writingStyle: null })).toEqual({ pass: true });
    expect(predicate(plugin({ writingStyles: [] }), { writingStyle: 'concise' })).toEqual({ pass: true });
    expect(predicate(plugin({ commands: [] }), {})).toEqual({ pass: true });
  });

  it('passes a plugin one of whose styles is the value of writingStyle', () => {
    expect(predicate(plugin({ writingStyles: [style('a'), style('b')] }), { writingStyle: 'b' })).toEqual({ pass: true });
  });

  it('rejects a plugin contributing styles none of which is selected, with `Writing style not selected`', () => {
    const rejected = { pass: false, reason: WRITING_STYLE_NOT_SELECTED };
    expect(WRITING_STYLE_NOT_SELECTED).toBe('Writing style not selected');
    expect(predicate(plugin({ writingStyles: [style('a')] }), { writingStyle: 'other' })).toEqual(rejected);
    expect(predicate(plugin({ writingStyles: [style('a')] }), { writingStyle: null })).toEqual(rejected);
    expect(predicate(plugin({ writingStyles: [style('a')] }), {})).toEqual(rejected);
  });
});

describe('M57 `y7od19e7` — the plugin activation filter is handed out (2.2.26)', () => {
  it('spec has the filter; skill, writing-style, codebase, workflow and agent have `— brak`', () => {
    const reg = hostProjectTypeRegistry();
    expect(reg.pluginActivationFilter('spec')).toBe(SPEC_PLUGIN_ACTIVATION_FILTER);
    for (const e of [SKILL_PROJECT_TYPE, WRITING_STYLE_PROJECT_TYPE, CODEBASE_PROJECT_TYPE, WORKFLOW_PROJECT_TYPE, AGENT_PROJECT_TYPE]) {
      expect(e.pluginActivationFilter).toBeNull();
      expect(reg.pluginActivationFilter(e.slug)).toBeNull();
    }
    expect(reg.pluginActivationFilter('no-such-type')).toBeNull();
  });

  it('an entry without the field reads as `— brak`', () => {
    expect(pluginActivationFilterOf(entry())).toBeNull();
  });
});

describe('M57 `91ci7cqx` — validation of the filter keys at start (2.2.26)', () => {
  const deps = () => ({ capabilities: hostCapabilityRegistry(), fields: buildFieldRegistry() });

  it('[ac:ac-wpis-typu-ktorego-klucz-filtru-aktywa-2] refuses an undeclared filter key, naming the entry and the key', () => {
    const err = refusal(() =>
      buildProjectTypeRegistry(
        [entry({ pluginActivationFilter: { keys: ['noSuchKey'], predicate: passAll } })],
        deps(),
      ),
    );
    expect(err.declaration).toBe('x-type');
    expect(err.message).toContain('noSuchKey');
    expect(err.message).toMatch(/not declared in the project settings layer/);
  });

  it('accepts `— brak` (null) and a filter with no keys', () => {
    expect(() => buildProjectTypeRegistry([entry({ pluginActivationFilter: null })], deps())).not.toThrow();
    expect(() => buildProjectTypeRegistry([entry({ pluginActivationFilter: { keys: [], predicate: passAll } })], deps())).not.toThrow();
  });

  it('refuses a key whose requirement the type set misses; an ungated context-rebuild key passes', () => {
    const decl = (key: string, effect: 'context-rebuild', requires?: string[]) => ({
      key,
      owner: 't',
      type: 'string' as const,
      default: '',
      effect,
      resumeLock: false,
      apiWritable: true,
      ...(requires ? { requires } : {}),
    });
    const fields = new FieldRegistry().register(
      decl('rebuild', 'context-rebuild'),
      decl('gated', 'context-rebuild', ['pages']),
    );
    const d = { capabilities: hostCapabilityRegistry(), fields };
    const withFilter = (key: string) => entry({ pluginActivationFilter: { keys: [key], predicate: passAll } });
    expect(refusal(() => buildProjectTypeRegistry([withFilter('gated')], d)).message).toContain('gated');
    expect(() => buildProjectTypeRegistry([withFilter('rebuild')], d)).not.toThrow();
  });

  it('[ac:ac-wpis-typu-ktorego-klucz-filtru-aktywa] refuses a filter key whose effect classes lack context-rebuild, naming the entry and the key; spec with writingStyle passes', () => {
    const fields = buildFieldRegistry();
    // A synthetic filter key declared with the effect class `new-thread` only.
    fields.register({
      key: 'threadOnlyKey',
      owner: 't',
      type: 'string' as const,
      default: '',
      effect: ['new-thread'],
      resumeLock: false,
      apiWritable: true,
    });
    const d = { capabilities: hostCapabilityRegistry(), fields };
    const err = refusal(() =>
      buildProjectTypeRegistry(
        [entry({ pluginActivationFilter: { keys: ['threadOnlyKey'], predicate: passAll } })],
        d,
      ),
    );
    expect(err.declaration).toBe('x-type');
    expect(err.message).toContain('x-type');
    expect(err.message).toContain('threadOnlyKey');
    expect(err.message).toMatch(/effect class context-rebuild/);
    // The Spec entry's key `writingStyle` carries ['context-rebuild', 'new-thread'] and passes.
    expect(new Set([fields.get('writingStyle')?.effect].flat())).toEqual(new Set(['context-rebuild', 'new-thread']));
    expect(SPEC_PROJECT_TYPE.pluginActivationFilter?.keys).toEqual(['writingStyle']);
    expect(() => buildProjectTypeRegistry([SPEC_PROJECT_TYPE], d)).not.toThrow();
  });

  it('[ac:ac-wpis-typu-ktorego-klucz-filtru-aktywa-3] refuses a filter key whose requirement lies outside the type set, naming the entry and the key; spec with writingStyle passes', () => {
    const fields = buildFieldRegistry();
    // writingStyle inherits M15's requirement — `pages`.
    expect(fields.get('writingStyle')?.requires).toBeDefined();
    const err = refusal(() =>
      buildProjectTypeRegistry(
        [entry({ pluginActivationFilter: { keys: ['writingStyle'], predicate: passAll } })],
        { capabilities: hostCapabilityRegistry(), fields },
      ),
    );
    expect(err.declaration).toBe('x-type');
    expect(err.message).toContain('writingStyle');
    expect(err.message).toContain('pages');
    expect(SPEC_PROJECT_TYPE.capabilities.subjects).toContain('pages');
    expect(() =>
      buildProjectTypeRegistry([SPEC_PROJECT_TYPE], { capabilities: hostCapabilityRegistry(), fields }),
    ).not.toThrow();
  });

  it('the host registry (spec with writingStyle) builds', () => {
    expect(() => hostProjectTypeRegistry()).not.toThrow();
  });
});
