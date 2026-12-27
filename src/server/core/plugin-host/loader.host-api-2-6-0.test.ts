import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gateManifest, loadWorkspacePlugins } from './loader.js';
import { PluginRegistryImpl } from './registry.js';
import { HOST_API_VERSION, type PluginManifest } from '../../../shared/plugin-host/manifest.js';
import { HOST_API_MINOR_RELEASES, HOST_API_RELEASES } from '../../../shared/plugin-host/host-api.js';

/**
 * 2.2.41 (M33 `0fpbj1cl` / `b99k5iyl`, M13 `m18788k3`) — Host API `2.6.0`:
 * `startSeededThread` of `@c4s/plugin-runtime` accepts the optional `planMode`
 * start state of the first turn, an additive change that bumps the minor.
 * Caret ranges `^2.0.0` … `^2.5.0` keep loading (caret admits a minor); tilde
 * and exact ranges on `2.5.x` are skipped with `PLUGIN_HOST_API_MISMATCH` and
 * status `skipped`. A plugin that needs the parameter declares `^2.6.0`.
 */

const m = (hostApiVersion: string) =>
  ({ name: '@acme/c4s-plugin-probe', version: '1.0.0', hostApiVersion, contributes: {} }) as PluginManifest;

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

describe('M33 — Host API `2.6.0`: the load gate', () => {
  it('[section:b99k5iyl] the host reports 2.6.0, the last entry of the release registry', () => {
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES[HOST_API_RELEASES.length - 1]!.version).toBe(HOST_API_VERSION);
  });

  it('[section:0fpbj1cl] the 2.6.0 entry names only the planMode option of startSeededThread', () => {
    const minor = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.6.0')!;
    expect(minor.changes.map((c) => c.kind)).toEqual(['slot-added']);
    expect(minor.changes[0]!.slot).toMatch(/startSeededThread/);
    expect(minor.changes[0]!.slot).toMatch(/planMode/);
    expect(minor.contextTypes).toBeUndefined();
  });

  it('[section:0fpbj1cl] caret ranges ^2.0.0 … ^2.6.0 load on 2.6.0', () => {
    for (const range of ['^2.0.0', '^2.1.0', '^2.2.0', '^2.3.0', '^2.4.0', '^2.5.0', '^2.6.0']) {
      expect(gateManifest(m(range)), range).toBeNull();
    }
  });

  it('[section:0fpbj1cl] tilde / exact 2.5.x ranges (~2.5.0, 2.5.0) are skipped with PLUGIN_HOST_API_MISMATCH', () => {
    for (const range of ['~2.5.0', '2.5.0']) {
      expect(gateManifest(m(range)), range).toMatchObject({ status: 'skipped', code: 'PLUGIN_HOST_API_MISMATCH' });
    }
  });

  it('[section:0fpbj1cl] through the loader, ~2.5.0 and 2.5.0 end as skipped records', async () => {
    const registry = new PluginRegistryImpl();
    const modules = {
      'pkg-tilde': { manifest: { ...m('~2.5.0'), name: '@acme/tilde' } },
      'pkg-exact': { manifest: { ...m('2.5.0'), name: '@acme/exact' } },
    };
    const { records } = await loadWorkspacePlugins(registry, Object.keys(modules), fakeImporter(modules));
    expect(records).toHaveLength(2);
    for (const record of records) {
      expect(record, record.package).toMatchObject({ status: 'skipped', code: 'PLUGIN_HOST_API_MISMATCH' });
      expect(record.migration).toBeUndefined();
    }
  });
});
