import { describe, expect, it } from 'vitest';
import { gateManifest } from './loader.js';
import { HOST_API_VERSION, type PluginManifest } from '../../../shared/plugin-host/manifest.js';
import { HOST_API_RELEASES } from '../../../shared/plugin-host/host-api.js';

/**
 * 2.2.26 (M33 `3wlhpmel` / `b99k5iyl`) — Host API 2.4.0: the `stable` catalogue
 * component `FieldRow` gains the optional prop `layout`, an additive change that
 * bumps the minor. Caret ranges `^2.0.0` … `^2.3.0` keep loading (caret admits
 * a minor); tilde and exact ranges on `2.3.x` are skipped with
 * `PLUGIN_HOST_API_MISMATCH` and status `skipped`, as at the 2.3.0 bump.
 */

const m = (hostApiVersion: string) =>
  ({ name: '@acme/c4s-plugin-probe', version: '1.0.0', hostApiVersion, contributes: {} }) as PluginManifest;

describe('M33 — Host API 2.4.0: the load gate', () => {
  it('[ac:ac-host-zglasza-host-api-version-rowne-2] the host reports 2.4.0, the last entry of the release registry', () => {
    expect(HOST_API_VERSION).toBe('2.4.0');
    expect(HOST_API_RELEASES[HOST_API_RELEASES.length - 1]!.version).toBe(HOST_API_VERSION);
  });

  it('[section:3wlhpmel] caret ranges ^2.0.0 / ^2.1.0 / ^2.2.0 / ^2.3.0 / ^2.4.0 load on 2.4.0', () => {
    for (const range of ['^2.0.0', '^2.1.0', '^2.2.0', '^2.3.0', '^2.4.0']) expect(gateManifest(m(range)), range).toBeNull();
  });

  it('[section:3wlhpmel] tilde / exact 2.3.x ranges (~2.3.0, 2.3.0) are skipped with PLUGIN_HOST_API_MISMATCH', () => {
    for (const range of ['~2.3.0', '2.3.0']) {
      expect(gateManifest(m(range)), range).toMatchObject({ status: 'skipped', code: 'PLUGIN_HOST_API_MISMATCH' });
    }
  });
});
