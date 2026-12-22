/**
 * 2.1.116 (M33 "Status pakietu i werdykt nakładki") — the per-project
 * `GET /api/projects/:id/_meta/plugins` (DTO `project-plugins-response`) gives
 * every base AND overlay package its load `status`, in one list told apart by
 * `layer`, base first:
 *
 *   - `loaded`;
 *   - `skipped` with a code (`PLUGIN_ENGINE_UNSATISFIED`, `PLUGIN_PROJECT_UNTRUSTED`, …);
 *   - `incompatible` + `PLUGIN_HOST_API_MISMATCH` with `migration` (a
 *     `hostApiVersion` major other than the host's);
 *   - `failed` with a code (`PLUGIN_IMPORT_FAILED` — a thrown `import()` or no
 *     ESM entry —, `PLUGIN_INVALID_MANIFEST`, `PLUGIN_TYPE_CONFLICT`).
 *
 * 2.1.120: the envelope's `trust` is the project's decision; each overlay record
 * carries its own `trust` (`trusted` / `untrusted`) beside its status.
 *
 * The overlay verdict is not a field of the route: the reader derives it with
 * `overlayLoadVerdict` — positive only when every overlay package is `loaded`.
 *
 * The packages go through the REAL loaders (base: `loadWorkspacePlugins`,
 * overlay: `loadProjectOverlay` / `loadOverlayLayer` over a temporary
 * `<cwd>/.claude4spec/plugins/`); only the module import is faked.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../../tests/helpers/fixture-module.js';
import type { EntityContribution, PluginManifest } from '../../../shared/plugin-host/manifest.js';
import { buildBasePluginPackages, overlayLoadVerdict } from './base-packages.js';
import { pluginHostRouter, type ProjectPluginsMetaResponse } from './cross-cutting.js';
import { loadWorkspacePlugins, type PluginLoadRecord } from './loader.js';
import { loadProjectOverlay } from './overlay-loader.js';
import { PluginRegistryImpl } from './registry.js';
import type { PluginPartition, ProjectPluginHost } from './types.js';
import type { EntityPartitionResponse } from '../../../shared/plugin-host/types.js';
import { SPEC_PROJECT_TYPE } from '../../project-types/entries.js';
import { loadOverlayLayer } from '../../workspace/project-skills.js';

const STATUSES = ['loaded', 'skipped', 'incompatible', 'failed'];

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
  return { name, version: '1.0.0', hostApiVersion: '^2.0.0', contributes: { entities: types.map(entity) }, ...extra };
}

let cwd: string;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-plugin-status-'));
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  fs.rmSync(cwd, { recursive: true, force: true });
});

/**
 * Lay out `<cwd>/.claude4spec/plugins/<pkg>/`: a package mapped to a manifest
 * gets an `index.js` the fake importer answers with it; one mapped to `null`
 * gets no entry file at all.
 */
function layOutOverlay(packages: Record<string, PluginManifest | null>): Record<string, unknown> {
  const modules: Record<string, unknown> = {};
  for (const [pkg, m] of Object.entries(packages)) {
    const dir = path.join(cwd, '.claude4spec', 'plugins', pkg);
    fs.mkdirSync(dir, { recursive: true });
    if (m === null) continue;
    const entry = path.join(dir, 'index.js');
    fs.writeFileSync(entry, '// fixture');
    modules[pathToFileURL(entry).href] = { manifest: m };
  }
  return modules;
}

const importerOf = (modules: Record<string, unknown>) => async (href: string) => {
  const key = href.split('?')[0]!;
  if (key in modules) return modules[key];
  throw new Error(`import failed: ${href}`);
};

async function projectMeta(
  host: ProjectPluginHost,
  basePackages: PluginLoadRecord[],
  overlayRecords: PluginLoadRecord[],
  trust: boolean | undefined,
): Promise<ProjectPluginsMetaResponse> {
  const app = express().use(
    pluginHostRouter({
      host,
      registry: {} as never,
      workspace: {} as never,
      projectId: 'p1',
      basePackages,
      overlayRecords,
      localPluginsPresent: overlayRecords.length > 0,
      trust,
    }),
  );
  const res = await request(app).get('/_meta/plugins');
  expect(res.status).toBe(200);
  return res.body as ProjectPluginsMetaResponse;
}

async function baseLayer(registry: PluginRegistryImpl) {
  const { records } = await loadWorkspacePlugins(registry, ['@acme/api', '@acme/broken'], async (specifier) => {
    if (specifier === '@acme/api') return { manifest: manifest('@acme/api', ['endpoint']) };
    throw new Error(`Cannot find module '${specifier}'`);
  });
  return buildBasePluginPackages(registry, records);
}

describe('[section:854vqiup] per-project _meta/plugins — load status of every base and overlay package', () => {
  it('[ac:ac-per-projekt-api-projects-id-meta-plug] every overlay package carries a status of loaded / skipped / incompatible / failed, with its code; base packages too, base first', async () => {
    const registry = new PluginRegistryImpl();
    const basePackages = await baseLayer(registry);
    const overlay = await loadProjectOverlay(
      cwd,
      importerOf(
        layOutOverlay({
          'a-good': manifest('@local/good', ['glossary']),
          'b-engine': manifest('@local/engine', ['term'], { engines: { node: '>=99.0.0' } }),
          'c-old': manifest('@local/old', ['note'], { hostApiVersion: '^1.0.0' }),
          'd-no-entry': null,
          'e-twin': manifest('@local/twin', ['glossary']),
        }),
      ),
    );
    const host = registry.consolidate({}, SPEC_PROJECT_TYPE, overlay.overlay);

    const meta = await projectMeta(host, basePackages, overlay.records, true);

    // One list, base first, told apart by `layer`.
    const layers = meta.packages.map((p) => p.layer);
    expect(layers.indexOf('overlay')).toBeGreaterThan(layers.lastIndexOf('base'));
    expect(meta.packages.every((p) => p.layer === 'base' || p.layer === 'overlay')).toBe(true);
    expect(meta.packages.every((p) => STATUSES.includes(p.status))).toBe(true);

    const row = (pkg: string) => meta.packages.find((p) => p.package === pkg);
    // Base.
    expect(row('@acme/api')).toMatchObject({ layer: 'base', status: 'loaded' });
    expect(row('@acme/broken')).toMatchObject({ layer: 'base', status: 'failed', code: 'PLUGIN_IMPORT_FAILED' });
    // Overlay — each status once.
    expect(row('a-good')).toMatchObject({ layer: 'overlay', status: 'loaded', contributedTypes: ['glossary'] });
    expect(row('b-engine')).toMatchObject({ layer: 'overlay', status: 'skipped', code: 'PLUGIN_ENGINE_UNSATISFIED' });
    expect(row('c-old')).toMatchObject({ layer: 'overlay', status: 'incompatible', code: 'PLUGIN_HOST_API_MISMATCH' });
    expect(row('c-old')?.migration).toBeDefined();
    // No ESM entry is an import failure, as in the base loader.
    expect(row('d-no-entry')).toMatchObject({ layer: 'overlay', status: 'failed', code: 'PLUGIN_IMPORT_FAILED' });
    expect(row('e-twin')).toMatchObject({ layer: 'overlay', status: 'failed', code: 'PLUGIN_TYPE_CONFLICT' });
    // Every non-loaded row names its code.
    for (const p of meta.packages.filter((r) => r.status !== 'loaded')) expect(p.code).toBeDefined();

    // Not every overlay package loaded → the verdict is negative.
    expect(overlayLoadVerdict(meta.packages)).toBe(false);
  });

  it('[ac:ac-per-projekt-api-projects-id-meta-plug] an untrusted overlay reports each package `skipped` with PLUGIN_PROJECT_UNTRUSTED — no project code runs — and its verdict is negative', async () => {
    const registry = new PluginRegistryImpl();
    const basePackages = await baseLayer(registry);
    const importer = vi.fn(importerOf(layOutOverlay({ 'a-good': manifest('@local/good', ['glossary']) })));

    const layer = await loadOverlayLayer(cwd, undefined, importer);
    const meta = await projectMeta(registry.consolidate({}, SPEC_PROJECT_TYPE), basePackages, layer.records, undefined);

    expect(importer).not.toHaveBeenCalled();
    expect(meta.packages.find((p) => p.package === 'a-good')).toMatchObject({
      layer: 'overlay',
      status: 'skipped',
      code: 'PLUGIN_PROJECT_UNTRUSTED',
    });
    expect('trust' in meta).toBe(false);
    expect(overlayLoadVerdict(meta.packages)).toBe(false);
  });

  it('[ac:ac-per-projekt-api-projects-id-meta-plu] the project\'s trust decision rides the envelope; each overlay package carries its own trust state apart from its status — no combined `untrusted-skipped`', async () => {
    const registry = new PluginRegistryImpl();
    const basePackages = await baseLayer(registry);
    const modules = layOutOverlay({ 'a-good': manifest('@local/good', ['glossary']) });

    // Refused: the decision is `false`, the package is `untrusted` AND `skipped` + its code.
    const refused = await loadOverlayLayer(cwd, false, vi.fn(importerOf(modules)));
    const untrusted = await projectMeta(registry.consolidate({}, SPEC_PROJECT_TYPE), basePackages, refused.records, false);
    expect(untrusted.trust).toBe(false);
    expect(untrusted.packages.find((p) => p.package === 'a-good')).toMatchObject({
      layer: 'overlay',
      trust: 'untrusted',
      status: 'skipped',
      code: 'PLUGIN_PROJECT_UNTRUSTED',
    });

    // Granted: the decision is `true`, the package is `trusted` and `loaded`.
    const overlay = await loadProjectOverlay(cwd, importerOf(modules));
    const trusted = await projectMeta(registry.consolidate({}, SPEC_PROJECT_TYPE, overlay.overlay), basePackages, overlay.records, true);
    expect(trusted.trust).toBe(true);
    expect(trusted.packages.find((p) => p.package === 'a-good')).toMatchObject({
      layer: 'overlay',
      trust: 'trusted',
      status: 'loaded',
    });

    for (const meta of [untrusted, trusted]) {
      for (const p of meta.packages) {
        // Trust is an overlay field only; the status never names trust.
        if (p.layer === 'overlay') expect(['trusted', 'untrusted']).toContain(p.trust);
        else expect('trust' in p, p.package).toBe(false);
        expect(STATUSES).toContain(p.status);
        expect(JSON.stringify(p)).not.toContain('untrusted-skipped');
      }
    }
  });

  it('the overlay verdict is positive when every overlay package is loaded — a failed BASE package does not count', async () => {
    const registry = new PluginRegistryImpl();
    const basePackages = await baseLayer(registry);
    const overlay = await loadProjectOverlay(
      cwd,
      importerOf(
        layOutOverlay({
          'a-good': manifest('@local/good', ['glossary']),
          'b-good': manifest('@local/other', ['term']),
        }),
      ),
    );
    const meta = await projectMeta(registry.consolidate({}, SPEC_PROJECT_TYPE, overlay.overlay), basePackages, overlay.records, true);

    expect(meta.packages.filter((p) => p.layer === 'overlay').map((p) => p.status)).toEqual(['loaded', 'loaded']);
    expect(meta.packages.some((p) => p.layer === 'base' && p.status === 'failed')).toBe(true);
    expect(overlayLoadVerdict(meta.packages)).toBe(true);
  });
});

/** `GET /_meta/entities` over the same router the per-project context mounts. */
async function projectEntities(
  host: ProjectPluginHost,
  basePackages: PluginLoadRecord[],
  overlayRecords: PluginLoadRecord[],
): Promise<PluginPartition> {
  const app = express().use(
    pluginHostRouter({
      host,
      registry: {} as never,
      workspace: {} as never,
      projectId: 'p1',
      basePackages,
      overlayRecords,
      localPluginsPresent: overlayRecords.length > 0,
      trust: true,
    }),
  );
  const res = await request(app).get('/_meta/entities');
  expect(res.status).toBe(200);
  return res.body as PluginPartition;
}

describe('[section:m13actv0] GET /_meta/entities — a disabledPlugins name outside the pool in plugins.unknown', () => {
  it('[ac:ac-plugin-w-config-entities-ktorego-nie] a name the workspace does not know at all warns at context build, blocks nothing, and is listed `{ name, status: \'unknown\' }`', async () => {
    const registry = new PluginRegistryImpl();
    const basePackages = await baseLayer(registry);
    const overlay = await loadProjectOverlay(cwd, importerOf(layOutOverlay({ 'a-good': manifest('@local/good', ['glossary']) })));

    const host = registry.consolidate({ disabledPlugins: ['@nowhere/ghost'] }, SPEC_PROJECT_TYPE, overlay.overlay, {
      base: basePackages,
      overlay: overlay.records,
    });

    // Warned once at build, naming it; the context built and nothing was disabled.
    expect(warn.mock.calls.some((c) => String(c[0]).includes('"@nowhere/ghost"'))).toBe(true);
    const part = await projectEntities(host, basePackages, overlay.records);
    expect(part.plugins.unknown).toEqual([{ name: '@nowhere/ghost', status: 'unknown' }]);
    expect(part.plugins.disabled).toEqual([]);
    expect(part.plugins.active).toEqual(expect.arrayContaining(['@acme/api', '@local/good']));
    expect(part.types.active).toEqual(expect.arrayContaining(['endpoint', 'glossary']));
  });

  it('[ac:ac-plugin-w-config-entities-ktorego-nie] a name known to axis B but outside the pool carries its pool status (skipped | incompatible | failed)', async () => {
    const registry = new PluginRegistryImpl();
    const basePackages = await baseLayer(registry);
    const overlay = await loadProjectOverlay(
      cwd,
      importerOf(
        layOutOverlay({
          'a-good': manifest('@local/good', ['glossary']),
          'b-engine': manifest('@local/engine', ['term'], { engines: { node: '>=99.0.0' } }),
          'c-old': manifest('@local/old', ['note'], { hostApiVersion: '^1.0.0' }),
        }),
      ),
    );
    const host = registry.consolidate(
      { disabledPlugins: ['@local/good', '@local/engine', '@local/old', '@acme/broken', '@nowhere/ghost'] },
      SPEC_PROJECT_TYPE,
      overlay.overlay,
      { base: basePackages, overlay: overlay.records },
    );

    const part = await projectEntities(host, basePackages, overlay.records);
    // A pool member is disabled, not unknown.
    expect(part.plugins.disabled).toEqual(['@local/good']);
    expect(part.plugins.unknown).toEqual([
      { name: '@acme/broken', status: 'failed' },
      { name: '@local/engine', status: 'skipped' },
      { name: '@local/old', status: 'incompatible' },
      { name: '@nowhere/ghost', status: 'unknown' },
    ]);
    // The route serves the host's own partition: `partition()` carries the same statuses.
    expect(host.partition()).toEqual(part);
  });

  it('[ac:ac-plugin-w-config-entities-ktorego-nie] a package of an untrusted overlay named in disabledPlugins is `untrusted`', async () => {
    const registry = new PluginRegistryImpl();
    const basePackages = await baseLayer(registry);
    const importer = vi.fn(importerOf(layOutOverlay({ 'a-good': manifest('@local/good', ['glossary']) })));
    const layer = await loadOverlayLayer(cwd, false, importer);

    const host = registry.consolidate({ disabledPlugins: ['a-good'] }, SPEC_PROJECT_TYPE, undefined, {
      base: basePackages,
      overlay: layer.records,
    });
    const part = await projectEntities(host, basePackages, layer.records);

    expect(importer).not.toHaveBeenCalled();
    expect(part.plugins.unknown).toEqual([{ name: 'a-good', status: 'untrusted' }]);
  });
});

describe('[section:5brtfqmb] [section:m13api00] GET /_meta/entities — the body is the EntityPartitionResponse', () => {
  it('[ac:ac-diagnostic-endpoint-get-api-meta-ent] answers `{ plugins: { active, disabled, filtered, unknown }, types: { active, inactive } }` equal to the context\'s partition()', async () => {
    const registry = new PluginRegistryImpl();
    registry.registerPlugin(manifest('@acme/on', ['alpha']));
    registry.registerPlugin(manifest('@acme/off', ['beta']));
    // Specification filter: a plugin carrying writing styles is active only with one of them selected.
    registry.registerPlugin(
      manifest('@acme/styled', [], {
        contributes: {
          entities: [entity('gamma')],
          writingStyles: [{ slug: 'styled-style', title: 'Styled', description: 'style', language: 'en', content: 'body' }],
        },
      }),
    );
    const host = registry.consolidate(
      { disabledPlugins: ['@acme/off', '@nowhere/ghost'], writingStyle: null },
      SPEC_PROJECT_TYPE,
    );

    const body: EntityPartitionResponse = await projectEntities(host, [], []);

    expect(body).toEqual(host.partition());
    // Exactly the two keys — no top-level active/inactive/unknown, no counts, no schemas.
    expect(Object.keys(body).sort()).toEqual(['plugins', 'types']);
    expect(Object.keys(body.plugins).sort()).toEqual(['active', 'disabled', 'filtered', 'unknown']);
    expect(Object.keys(body.types).sort()).toEqual(['active', 'inactive']);
    for (const list of [
      body.plugins.active,
      body.plugins.disabled,
      body.plugins.filtered,
      body.plugins.unknown,
      body.types.active,
      body.types.inactive,
    ]) {
      expect(Array.isArray(list)).toBe(true);
    }

    expect(body.plugins.active).toEqual(['@acme/on']);
    expect(body.plugins.disabled).toEqual(['@acme/off']);
    expect(body.plugins.filtered).toEqual([{ name: '@acme/styled', reason: expect.any(String) }]);
    expect(body.plugins.filtered[0]!.reason).not.toBe('');
    expect(body.plugins.unknown).toEqual([{ name: '@nowhere/ghost', status: 'unknown' }]);
    expect(body.types.active).toEqual(['alpha']);
    expect([...body.types.inactive].sort()).toEqual(['beta', 'gamma']);
  });
});

describe('overlayLoadVerdict', () => {
  const rec = (layer: 'base' | 'overlay', status: PluginLoadRecord['status']): PluginLoadRecord => ({
    package: `${layer}-${status}`,
    layer,
    status,
  });

  it('is negative for any non-loaded overlay status and ignores base packages', () => {
    expect(overlayLoadVerdict([rec('overlay', 'loaded')])).toBe(true);
    for (const status of ['skipped', 'incompatible', 'failed'] as const) {
      expect(overlayLoadVerdict([rec('overlay', 'loaded'), rec('overlay', status)]), status).toBe(false);
      expect(overlayLoadVerdict([rec('base', status), rec('overlay', 'loaded')]), status).toBe(true);
    }
  });

  it('is positive with no overlay package at all', () => {
    expect(overlayLoadVerdict([])).toBe(true);
    expect(overlayLoadVerdict([rec('base', 'loaded')])).toBe(true);
  });
});
