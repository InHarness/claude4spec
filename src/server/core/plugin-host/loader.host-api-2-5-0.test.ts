import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../../tests/helpers/fixture-module.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gateManifest, loadWorkspacePlugins } from './loader.js';
import { PluginRegistryImpl } from './registry.js';
import { HOST_API_VERSION, type EntityContribution, type PluginManifest } from '../../../shared/plugin-host/manifest.js';
import { HOST_API_RELEASES } from '../../../shared/plugin-host/host-api.js';

/**
 * 2.2.33 (M33 `zzyzt6zn` / `b99k5iyl`, M13 `m18788k3`) — Host API `2.5.0`: the
 * named-validator registry behind the field constraint `kind` gains
 * `kebab-slug` and `pascal-case`, an additive change that bumps the minor.
 * Caret ranges `^2.0.0` … `^2.4.0` keep loading (caret admits a minor); tilde
 * and exact ranges on `2.4.x` are skipped with `PLUGIN_HOST_API_MISMATCH` and
 * status `skipped`. A plugin declaring a new `kind` declares `^2.5.0` and
 * registers on a 2.5.0 host without error.
 *
 * 2.2.41 (M33 `0fpbj1cl`) — the running host is at 2.6.0; 2.5.0 stays in the
 * release registry and what it guaranteed still holds. The 2.6.0 gate itself
 * is covered in `loader.host-api-2-6-0.test.ts`.
 */

const m = (hostApiVersion: string) =>
  ({ name: '@acme/c4s-plugin-probe', version: '1.0.0', hostApiVersion, contributes: {} }) as PluginManifest;

function entity(type: string, kind: string): EntityContribution {
  return {
    type,
    data: { ...FIXTURE_DATA, schema: { ...FIXTURE_DATA.schema, icon: { type: 'string', kind } } } as EntityContribution['data'],
    slugPattern: FIXTURE_SLUG_PATTERN,
    payloadVersion: 1,
    label: type,
    labelPlural: `${type}s`,
    pathPrefix: `/${type}s`,
    systemPrompt: {
      roleNoun: type,
      countStat: { placeholder: `${type}Count`, sqlQuery: `SELECT 0 AS count`, label: type },
      mcpToolsLine: `${type}-tools: ...`,
    },
  };
}

const manifestWithKind = (hostApiVersion: string, kind: string): PluginManifest => ({
  name: '@acme/c4s-plugin-icons',
  version: '1.0.0',
  hostApiVersion,
  onUnregister: () => {},
  contributes: { entities: [entity('icon-set', kind)] },
});

function fakeImporter(modules: Record<string, unknown>) {
  return vi.fn(async (specifier: string) => {
    if (specifier in modules) return modules[specifier];
    throw new Error(`Cannot find package '${specifier}'`);
  });
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

describe('M33 — Host API `2.5.0`: the load gate', () => {
  it('[section:zzyzt6zn] 2.5.0 stays a minor release of the registry; the host reports 2.6.0, its last entry', () => {
    expect(HOST_API_RELEASES.find((r) => r.version === '2.5.0')?.kind).toBe('minor');
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES[HOST_API_RELEASES.length - 1]!.version).toBe(HOST_API_VERSION);
  });

  it('[section:zzyzt6zn] caret ranges ^2.0.0 / ^2.1.0 / ^2.2.0 / ^2.3.0 / ^2.4.0 / ^2.5.0 load on the running host', () => {
    for (const range of ['^2.0.0', '^2.1.0', '^2.2.0', '^2.3.0', '^2.4.0', '^2.5.0']) {
      expect(gateManifest(m(range)), range).toBeNull();
    }
  });

  it('[section:zzyzt6zn] tilde / exact 2.4.x ranges (~2.4.0, 2.4.0) are skipped with PLUGIN_HOST_API_MISMATCH', () => {
    for (const range of ['~2.4.0', '2.4.0']) {
      expect(gateManifest(m(range)), range).toMatchObject({ status: 'skipped', code: 'PLUGIN_HOST_API_MISMATCH' });
    }
  });

  it('[section:zzyzt6zn] through the loader, ~2.4.0 and 2.4.0 end as skipped records and register nothing', async () => {
    const registry = new PluginRegistryImpl();
    const modules = {
      'pkg-tilde': { manifest: { ...manifestWithKind('~2.4.0', 'sql-identifier'), name: '@acme/tilde' } },
      'pkg-exact': { manifest: { ...manifestWithKind('2.4.0', 'sql-identifier'), name: '@acme/exact' } },
    };
    const { records } = await loadWorkspacePlugins(registry, Object.keys(modules), fakeImporter(modules));
    for (const record of records) {
      expect(record, record.package).toMatchObject({ status: 'skipped', code: 'PLUGIN_HOST_API_MISMATCH' });
      expect(record.migration).toBeUndefined();
    }
    expect(registry.getAvailable('icon-set')).toBeNull();
  });

  it('[section:zzyzt6zn] a ^2.5.0 plugin declaring kind: \'pascal-case\' registers on the running host without error', async () => {
    const registry = new PluginRegistryImpl();
    const modules = { 'pkg-icons': { manifest: manifestWithKind('^2.5.0', 'pascal-case') } };
    const { records } = await loadWorkspacePlugins(registry, Object.keys(modules), fakeImporter(modules));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 'loaded', contributedTypes: ['icon-set'] });
    expect(records[0]!.code).toBeUndefined();
    expect(registry.getAvailable('icon-set')).not.toBeNull();
  });

  it('[section:zzyzt6zn] a ^2.5.0 plugin declaring kind: \'kebab-slug\' registers too, while a kind outside the registry is refused', async () => {
    const registry = new PluginRegistryImpl();
    const modules = {
      'pkg-slug': { manifest: manifestWithKind('^2.5.0', 'kebab-slug') },
      'pkg-unknown': {
        manifest: { ...manifestWithKind('^2.5.0', 'camel-case'), name: '@acme/c4s-plugin-unknown', contributes: { entities: [entity('unknown-kind', 'camel-case')] } },
      },
    };
    const { records } = await loadWorkspacePlugins(registry, Object.keys(modules), fakeImporter(modules));
    expect(records.find((r) => r.package === 'pkg-slug')).toMatchObject({ status: 'loaded' });
    expect(records.find((r) => r.package === 'pkg-unknown')).toMatchObject({ status: 'failed' });
    expect(registry.getAvailable('unknown-kind')).toBeNull();
  });
});
