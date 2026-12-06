/**
 * 2.1.120 (M33 `mb89ks1x`, `854vqiup`) — `GET /api/_meta/plugins`, DTO
 * `plugins-meta-response`: the Host API version, one record per BASE package
 * with its status from the dictionary of four and its code (a listed package
 * missing from the workspace `node_modules` included), and the type states of
 * the base pool. No overlay entry and no project trust decision.
 *
 * The base goes through the real loader; only the locator and the module
 * import are faked.
 */

import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../tests/helpers/fixture-module.js';
import {
  HOST_API_VERSION,
  parseMajor,
  type EntityContribution,
  type PluginManifest,
} from '../../shared/plugin-host/manifest.js';
import { loadWorkspacePlugins } from '../core/plugin-host/loader.js';
import { PLUGIN_STATUS_CODES, type PluginsMetaResponse } from '../core/plugin-host/meta-plugins.js';
import { PluginRegistryImpl } from '../core/plugin-host/registry.js';
import { SYNTHETIC_BUILTIN_PACKAGE } from '../core/plugin-host/base-packages.js';
import type { BasePackageLocator } from '../core/plugin-host/workspace-packages.js';
import { pluginsRouter } from './plugins.js';

function entity(type: string): EntityContribution {
  return {
    type,
    data: FIXTURE_DATA,
    slugPattern: FIXTURE_SLUG_PATTERN,
    payloadVersion: 1,
    label: type,
    labelPlural: `${type}s`,
    pathPrefix: `/${type}s`,
    systemPrompt: { roleNoun: type, mcpToolsLine: `${type}-tools: ...` },
  };
}

function manifest(name: string, types: string[], extra: Partial<PluginManifest> = {}): PluginManifest {
  return { name, version: '1.0.0', hostApiVersion: `^${HOST_API_VERSION}`, contributes: { entities: types.map(entity) }, ...extra };
}

const HOST_MAJOR = parseMajor(HOST_API_VERSION)!;
const NODE_MODULES = '/fake/workspace/node_modules';

/** The workspace `node_modules` holds every listed package except `pkg-missing`. */
const locator: BasePackageLocator = {
  nodeModulesDir: NODE_MODULES,
  isInstalled: (pkg) => pkg !== 'pkg-missing',
  resolveEntry: (pkg) => `${NODE_MODULES}/${pkg}/index.js`,
  packageRoot: (pkg) => (pkg === 'pkg-missing' ? null : `${NODE_MODULES}/${pkg}`),
};

const MODULES: Record<string, unknown> = {
  'pkg-ok': { manifest: manifest('pkg-ok', ['glossary']) },
  // A major other than the host's → incompatible, with migration.
  'pkg-next': { manifest: manifest('pkg-next', ['term'], { hostApiVersion: `^${HOST_MAJOR + 1}.0.0` }) },
  // The host's own major, a newer minor → skipped, no migration.
  'pkg-minor': { manifest: manifest('pkg-minor', ['note'], { hostApiVersion: `^${HOST_MAJOR}.999.0` }) },
  'pkg-engine': { manifest: manifest('pkg-engine', ['memo'], { engines: { node: '>=99.0.0' } }) },
};

/** Answers the file URL of `<node_modules>/<pkg>/index.js`; `pkg-broken` throws. */
async function importer(specifier: string): Promise<unknown> {
  const pkg = /\/node_modules\/([^/]+)\/index\.js/.exec(specifier)?.[1];
  if (pkg && pkg in MODULES) return MODULES[pkg];
  throw new Error(`Cannot find module '${specifier}'`);
}

const LISTED = ['pkg-ok', 'pkg-next', 'pkg-minor', 'pkg-engine', 'pkg-missing', 'pkg-broken'];

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

async function processMeta(): Promise<PluginsMetaResponse> {
  const pluginRegistry = new PluginRegistryImpl();
  const { records } = await loadWorkspacePlugins(pluginRegistry, LISTED, importer, locator);
  const app = express().use('/api', pluginsRouter({ pluginRegistry, pluginRecords: records, resolveWorkspaceRoot: () => null }));
  const res = await request(app).get('/api/_meta/plugins').expect(200);
  return res.body as PluginsMetaResponse;
}

describe('[section:mb89ks1x] GET /api/_meta/plugins — typed base pool diagnostics (plugins-meta-response)', () => {
  it('[section:854vqiup] carries the Host API version and every base package with a status of the four and its code, the synthetic built-in package first', async () => {
    const meta = await processMeta();

    expect(meta.hostApiVersion).toBe(HOST_API_VERSION);
    expect(Object.keys(meta).sort()).toEqual(['hostApiVersion', 'packages', 'types']);
    expect(meta.packages[0]).toMatchObject({ package: SYNTHETIC_BUILTIN_PACKAGE, status: 'loaded', layer: 'base' });

    const row = (pkg: string) => meta.packages.find((p) => p.package === pkg);
    expect(row('pkg-ok')).toMatchObject({ status: 'loaded', contributedTypes: ['glossary'] });
    expect(row('pkg-next')).toMatchObject({ status: 'incompatible', code: 'PLUGIN_HOST_API_MISMATCH' });
    expect(row('pkg-next')?.migration).toBeDefined();
    expect(row('pkg-minor')).toMatchObject({ status: 'skipped', code: 'PLUGIN_HOST_API_MISMATCH' });
    expect(row('pkg-minor')?.migration).toBeUndefined();
    expect(row('pkg-engine')).toMatchObject({ status: 'skipped', code: 'PLUGIN_ENGINE_UNSATISFIED' });
    expect(row('pkg-broken')).toMatchObject({ status: 'failed', code: 'PLUGIN_IMPORT_FAILED' });

    // Every record: base layer, a status of the dictionary, a code of its status
    // (none on `loaded`), and nothing of the overlay.
    for (const p of meta.packages) {
      expect(p.layer, p.package).toBe('base');
      expect(Object.keys(PLUGIN_STATUS_CODES), p.package).toContain(p.status);
      if (p.status === 'loaded') expect(p.code, p.package).toBeUndefined();
      else expect(PLUGIN_STATUS_CODES[p.status], p.package).toContain(p.code);
      expect('trust' in p, p.package).toBe(false);
      expect('origin' in p, p.package).toBe(false);
    }
  });

  it('[ac:ac-pakiet-z-niezgodnym-majorem-hostapivers] a package with a major other than the host\'s is visible as `incompatible` + PLUGIN_HOST_API_MISMATCH while the others load', async () => {
    const meta = await processMeta();

    expect(meta.packages.find((p) => p.package === 'pkg-next')).toMatchObject({
      status: 'incompatible',
      code: 'PLUGIN_HOST_API_MISMATCH',
    });
    expect(meta.packages.find((p) => p.package === 'pkg-ok')?.status).toBe('loaded');
  });

  it('[ac:ac-status-migracji-plugin-z-hostapiversio] the `incompatible` record carries `migration` (targetHostApiVersion + migrations[] + shimAvailable)', async () => {
    const meta = await processMeta();
    const migration = meta.packages.find((p) => p.package === 'pkg-next')?.migration;

    expect(typeof migration?.targetHostApiVersion).toBe('string');
    expect(Array.isArray(migration?.migrations)).toBe(true);
    expect(typeof migration?.shimAvailable).toBe('boolean');
  });

  it('[section:854vqiup] a package listed by the workspace but absent from its node_modules is its own `skipped` record with PLUGIN_NOT_INSTALLED', async () => {
    const meta = await processMeta();

    expect(meta.packages.find((p) => p.package === 'pkg-missing')).toMatchObject({
      layer: 'base',
      status: 'skipped',
      code: 'PLUGIN_NOT_INSTALLED',
      reason: expect.stringContaining(NODE_MODULES),
    });
  });

  it('[section:mb89ks1x] reports the types of the base pool, all `active` with a base origin only', async () => {
    const meta = await processMeta();

    expect(meta.types.find((t) => t.type === 'glossary')).toEqual({
      type: 'glossary',
      state: 'active',
      origin: { base: 'pkg-ok' },
    });
    for (const t of meta.types) {
      expect(t.state, t.type).toBe('active');
      expect('overlay' in t.origin, t.type).toBe(false);
    }
  });
});

describe('PLUGIN_STATUS_CODES — the dictionary of four statuses', () => {
  it('names the four statuses; `loaded` carries no code, PLUGIN_HOST_API_MISMATCH is both `skipped` and `incompatible`', () => {
    expect(Object.keys(PLUGIN_STATUS_CODES).sort()).toEqual(['failed', 'incompatible', 'loaded', 'skipped']);
    expect(PLUGIN_STATUS_CODES.loaded).toEqual([]);
    expect(PLUGIN_STATUS_CODES.incompatible).toEqual(['PLUGIN_HOST_API_MISMATCH']);
    expect(PLUGIN_STATUS_CODES.skipped).toEqual(
      expect.arrayContaining(['PLUGIN_HOST_API_MISMATCH', 'PLUGIN_NOT_INSTALLED', 'PLUGIN_PROJECT_UNTRUSTED']),
    );
  });
});
