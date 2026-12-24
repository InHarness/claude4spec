import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../../tests/helpers/fixture-module.js';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  enumerateOverlayPackages,
  hasProjectPlugins,
  loadProjectOverlay,
  untrustedOverlayDeclaredNames,
} from './overlay-loader.js';
import { PluginRegistryImpl } from './registry.js';
import { loadWorkspacePlugins } from './loader.js';
import { loadOverlayLayer } from '../../workspace/project-skills.js';
import type { PluginManifest, EntityContribution } from '../../../shared/plugin-host/manifest.js';
import { SPEC_PROJECT_TYPE, WRITING_STYLE_NOT_SELECTED } from '../../project-types/entries.js';

function entity(type: string): EntityContribution {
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

function manifest(over: Partial<PluginManifest> = {}): PluginManifest {
  return {
    name: '@local/c4s-plugin',
    version: '1.0.0',
    hostApiVersion: '^2.0.0',
    onUnregister: () => {},
    contributes: { entities: [entity('glossary')] },
    ...over,
  };
}

describe('overlay-loader', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-overlay-'));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  /** Create `<cwd>/.claude4spec/plugins/<pkg>/index.js` and return its file URL. */
  function makePkg(pkg: string): string {
    const dir = path.join(cwd, '.claude4spec', 'plugins', pkg);
    fs.mkdirSync(dir, { recursive: true });
    const entry = path.join(dir, 'index.js');
    fs.writeFileSync(entry, '// fixture');
    return pathToFileURL(entry).href;
  }

  /** Fake importer keyed by resolved file URL href (ignores the `?v=` cache-bust). */
  function fakeImporter(modules: Record<string, unknown>) {
    return vi.fn(async (href: string) => {
      const key = href.split('?')[0];
      if (key in modules) return modules[key];
      throw new Error(`import failed: ${href}`);
    });
  }

  it('absent plugins dir ⇒ undefined overlay, no records', async () => {
    expect(hasProjectPlugins(cwd)).toBe(false);
    const res = await loadProjectOverlay(cwd, fakeImporter({}));
    expect(res.overlay).toBeUndefined();
    expect(res.records).toEqual([]);
  });

  /**
   * A subagent-only package has no entities, no settings and no commands, so it would fall
   * through the "no capabilities at all" early return and be dropped in silence — the same
   * trap `commands` had to be added to that test for.
   */
  it('a subagent-only project-local package still produces an overlay', async () => {
    const url = makePkg('subagent-pkg');
    const res = await loadProjectOverlay(
      cwd,
      fakeImporter({
        [url]: {
          manifest: {
            name: '@local/subagent-only',
            version: '1.0.0',
            hostApiVersion: '^2.0.0',
            contributes: {
              subagents: [
                {
                  name: 'domain-explore',
                  description: 'Explores the domain.',
                  promptBody: 'Body.',
                  tools: ['mcp__reference-tools__get_page'],
                },
              ],
            },
          },
        },
      }),
    );
    expect(res.records[0]).toMatchObject({ package: 'subagent-pkg', status: 'loaded' });
    expect(res.overlay).toBeDefined();
    expect(res.overlay?.listSubagents().map((c) => c.name)).toEqual(['domain-explore']);
    expect(res.overlay?.listLocal()).toEqual([]);
  });

  it('resolves an entry from conditional exports (no top-level main/module)', async () => {
    const dir = path.join(cwd, '.claude4spec', 'plugins', 'exports-pkg');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'exports-pkg', type: 'module', exports: { '.': { import: './lib/entry.mjs' } } }),
    );
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    const entry = path.join(dir, 'lib', 'entry.mjs');
    fs.writeFileSync(entry, '// fixture');
    const url = pathToFileURL(entry).href;

    const res = await loadProjectOverlay(cwd, fakeImporter({ [url]: { manifest: manifest() } }));
    expect(res.records[0]).toMatchObject({ package: 'exports-pkg', status: 'loaded' });
    expect(res.overlay?.listLocal().map((m) => m.type)).toEqual(['glossary']);
  });

  it('loads a valid project-local plugin as a trusted overlay', async () => {
    const url = makePkg('glossary-pkg');
    expect(enumerateOverlayPackages(cwd)).toEqual(['glossary-pkg']);

    const res = await loadProjectOverlay(cwd, fakeImporter({ [url]: { manifest: manifest() } }));

    expect(res.records[0]).toMatchObject({
      package: 'glossary-pkg',
      status: 'loaded',
      layer: 'overlay',
      trust: 'trusted',
      contributedTypes: ['glossary'],
      origin: path.join('.claude4spec', 'plugins', 'glossary-pkg'),
    });
    expect(res.overlay?.listLocal().map((m) => m.type)).toEqual(['glossary']);
    expect(res.overlay?.origin('glossary')).toBe(path.join('.claude4spec', 'plugins', 'glossary-pkg'));
  });

  it('[ac:ac-dwa-pluginy-w-nakladce-project-local-wno] rejects the second project-local plugin that re-declares a type (PLUGIN_TYPE_CONFLICT)', async () => {
    const urlA = makePkg('a-pkg');
    const urlB = makePkg('b-pkg');
    const res = await loadProjectOverlay(
      cwd,
      fakeImporter({
        [urlA]: { manifest: manifest({ name: 'a' }) },
        [urlB]: { manifest: manifest({ name: 'b' }) }, // also contributes 'glossary'
      }),
    );

    expect(res.records.find((r) => r.package === 'a-pkg')?.status).toBe('loaded');
    expect(res.records.find((r) => r.package === 'b-pkg')).toMatchObject({
      status: 'failed',
      code: 'PLUGIN_TYPE_CONFLICT',
    });
    // The overlay stays unambiguous — only the first 'glossary' survives.
    expect(res.overlay?.listLocal().map((m) => m.type)).toEqual(['glossary']);
  });

  /**
   * 2.1.78 (M33 `qgwtavuv`) — the whole collision matrix by layer, in one place:
   * project-local × project-local and base × base are both PLUGIN_TYPE_CONFLICT
   * for the second in load order; only project-local × base is a shadow, not an
   * error. The base × base branch no longer tolerates a silent last-wins.
   */
  it('[ac:ac-kolizja-typu-wg-warstwy-dwa-project-loc] type collision by layer: overlay×overlay and base×base refuse the second (PLUGIN_TYPE_CONFLICT); overlay×base shadows', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // base × base — the second base package is refused, the first keeps the type.
      const registry = new PluginRegistryImpl();
      const base = await loadWorkspacePlugins(registry, ['pkg-a', 'pkg-b'], async (spec: string) => ({
        manifest: manifest({
          name: spec,
          contributes: { entities: [{ ...entity('glossary'), label: `glossary from ${spec}` }] },
        }),
      }));
      expect(base.records.map((r) => [r.package, r.status, r.code])).toEqual([
        ['pkg-a', 'loaded', undefined],
        ['pkg-b', 'failed', 'PLUGIN_TYPE_CONFLICT'],
      ]);
      expect(registry.getAvailable('glossary')?.label).toBe('glossary from pkg-a');

      // project-local × project-local — the second overlay package is refused.
      const urlA = makePkg('a-pkg');
      const urlB = makePkg('b-pkg');
      const res = await loadProjectOverlay(
        cwd,
        fakeImporter({
          [urlA]: { manifest: manifest({ name: 'a', contributes: { entities: [{ ...entity('glossary'), label: 'overlay a' }] } }) },
          [urlB]: { manifest: manifest({ name: 'b', contributes: { entities: [{ ...entity('glossary'), label: 'overlay b' }] } }) },
        }),
      );
      expect(res.records.find((r) => r.package === 'b-pkg')).toMatchObject({ status: 'failed', code: 'PLUGIN_TYPE_CONFLICT' });

      // project-local × base — the overlay wins as a reported shadow, not an error.
      const host = registry.consolidate({}, SPEC_PROJECT_TYPE, res.overlay);
      expect(host.getAvailable('glossary')?.label).toBe('overlay a');
      expect(host.shadowReport().map((s) => s.type)).toEqual(['glossary']);
      expect(res.records.find((r) => r.package === 'a-pkg')?.status).toBe('loaded');
    } finally {
      warn.mockRestore();
    }
  });

  it('reports an incompatible-major hostApiVersion as `incompatible` with a migration descriptor', async () => {
    const url = makePkg('future-pkg');
    const res = await loadProjectOverlay(
      cwd,
      fakeImporter({ [url]: { manifest: manifest({ hostApiVersion: '^99.0.0' }) } }),
    );
    expect(res.records[0]).toMatchObject({ status: 'incompatible', code: 'PLUGIN_HOST_API_MISMATCH' });
    expect(res.records[0]?.migration?.targetHostApiVersion).toBe('2.5.0');
    expect(res.overlay).toBeUndefined();
  });

  it('isolates a failing plugin from a good one', async () => {
    const urlGood = makePkg('good');
    makePkg('bad'); // entry exists, but importer rejects its URL
    const res = await loadProjectOverlay(
      cwd,
      fakeImporter({ [urlGood]: { manifest: manifest({ name: 'good' }) } }),
    );
    const byPkg = Object.fromEntries(res.records.map((r) => [r.package, r.status]));
    expect(byPkg).toEqual({ bad: 'failed', good: 'loaded' });
    expect(res.overlay?.listLocal().map((m) => m.type)).toEqual(['glossary']);
  });

  // M13: an overlay entity authored with the declarative backend.{service,
  // crud,routes,mcpServer} style must get an equivalent `mount` synthesized —
  // regression coverage for a bug found by code review, where only the
  // base-layer registry path (registerEntityModule) applied synthesizeMount
  // and the overlay path silently left such an entity inert (no mount at all).
  it('synthesizes a mount for a declarative overlay entity (service/crud/routes)', async () => {
    const url = makePkg('declarative-pkg');
    const declarativeEntity: EntityContribution = {
      ...entity('widget'),
      backend: {
        service: () => ({}) as never,
        crud: { createSchema: {} },
        routes: { router: () => ({}) as never },
      },
    };
    const res = await loadProjectOverlay(
      cwd,
      fakeImporter({ [url]: { manifest: manifest({ contributes: { entities: [declarativeEntity] } }) } }),
    );
    expect(res.records[0]).toMatchObject({ status: 'loaded' });
    const mod = res.overlay?.listLocal().find((m) => m.type === 'widget');
    expect(typeof mod?.backend?.mount).toBe('function');
  });

  /**
   * 2.0.0 tier K — this used to assert PLUGIN_INVALID_MANIFEST. A custom MCP
   * server with no `service` is now the ordinary case for a declarative type
   * (the tool needs the manifest and the reader, not a CRUD object), so the
   * overlay must LOAD it. Reversed rather than deleted: the file is where
   * "which manifests does the loader accept" is pinned, and silently dropping
   * the case would leave that question unanswered for the shape plugins now
   * actually ship.
   */
  it('loads an overlay entity declaring mcpServer without service', async () => {
    const url = makePkg('mcp-only-pkg');
    const mcpOnlyEntity: EntityContribution = {
      ...entity('widget'),
      backend: { mcpServer: () => ({}) as never }, // no `service`
    };
    const res = await loadProjectOverlay(
      cwd,
      fakeImporter({ [url]: { manifest: manifest({ contributes: { entities: [mcpOnlyEntity] } }) } }),
    );
    expect(res.records[0]).toMatchObject({ status: 'loaded' });
    const mod = res.overlay?.listLocal().find((m) => m.type === 'widget');
    expect(typeof mod?.backend?.mount).toBe('function');
  });

  it('[ac:ac-repo-project-local-niezaufane-trustpro] untrusted repo (trustProjectPlugins unset): no overlay built, pool = base, project-local types unknown, trust prompt surfaced, no project-local code runs', async () => {
    const url = makePkg('glossary-pkg');
    const importer = fakeImporter({ [url]: { manifest: manifest() } }); // would contribute 'glossary'
    const base = new PluginRegistryImpl();
    base.registerPlugin(manifest({ name: '@acme/base', contributes: { entities: [entity('endpoint')] } }));

    const layer = await loadOverlayLayer(cwd, undefined, importer);

    // No project-local module executes: the entry was never imported.
    expect(importer).not.toHaveBeenCalled();
    // The overlay is not built.
    expect(layer.overlayResult).toBeUndefined();
    // The loader surfaces the trust prompt: packages present, reported untrusted.
    expect(layer.localPluginsPresent).toBe(true);
    expect(layer.records).toEqual([
      expect.objectContaining({ package: 'glossary-pkg', code: 'PLUGIN_PROJECT_UNTRUSTED', trust: 'untrusted', layer: 'overlay' }),
    ]);

    // Pool = base: the project-local plugin is outside it, so naming it in
    // `disabledPlugins` is kept and reported — `untrusted`, fed from the
    // layer's refused records — and its type is nowhere. A name the workspace
    // knows nowhere stays `unknown`.
    const host = base.consolidate(
      { disabledPlugins: ['glossary-pkg', '@nowhere/ghost'] },
      SPEC_PROJECT_TYPE,
      layer.overlayResult?.overlay,
      { overlay: layer.records },
    );
    expect(host.listAvailable().map((m) => m.type)).toEqual(['endpoint']);
    expect(host.partition()).toEqual({
      plugins: {
        active: ['@acme/base'],
        disabled: [],
        filtered: [],
        unknown: [
          { name: '@nowhere/ghost', status: 'unknown' },
          { name: 'glossary-pkg', status: 'untrusted' },
        ],
      },
      types: { active: ['endpoint'], inactive: [] },
    });
    expect(host.shadowReport()).toEqual([]);
  });

  /**
   * 2.2.26 (M13 `m13actv0`, M33 `m33trst0`) — consent gates entry into the
   * pool, not activation. Before consent the overlay plugin, named by the name
   * its `package.json` declares (read as data: no code runs), is outside the
   * pool and reported `untrusted` (a warning, never an error); after consent the
   * same name is a pool plugin and lands in `plugins.disabled`.
   */
  it('[ac:ac-nazwa-w-disabledplugins-pluginu-nakla] an overlay plugin named in disabledPlugins is `untrusted` before consent and disabled after it', async () => {
    const url = makePkg('glossary-pkg');
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'plugins', 'glossary-pkg', 'package.json'),
      JSON.stringify({ name: '@local/c4s-plugin', main: 'index.js' }),
    );
    const importer = fakeImporter({ [url]: { manifest: manifest() } });
    const base = new PluginRegistryImpl();
    base.registerPlugin(manifest({ name: '@acme/base', contributes: { entities: [entity('endpoint')] } }));
    const config = { disabledPlugins: ['@local/c4s-plugin'] };

    // Before consent: no code runs, the name is outside the pool → `untrusted`.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refused = await loadOverlayLayer(cwd, false, importer);
    expect(importer).not.toHaveBeenCalled();
    expect(untrustedOverlayDeclaredNames(cwd, refused.records)).toEqual({ 'glossary-pkg': '@local/c4s-plugin' });
    const before = base.consolidate(config, SPEC_PROJECT_TYPE, refused.overlayResult?.overlay, {
      overlay: refused.records,
      overlayDeclaredNames: untrustedOverlayDeclaredNames(cwd, refused.records),
    });
    expect(before.partition().plugins).toEqual({
      active: ['@acme/base'],
      disabled: [],
      filtered: [],
      unknown: [{ name: '@local/c4s-plugin', status: 'untrusted' }],
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();

    // After consent: the plugin is in the pool under its manifest name → disabled.
    const trusted = await loadOverlayLayer(cwd, true, importer);
    expect(importer).toHaveBeenCalled();
    expect(untrustedOverlayDeclaredNames(cwd, trusted.records)).toEqual({});
    const after = base.consolidate(config, SPEC_PROJECT_TYPE, trusted.overlayResult?.overlay, {
      overlay: trusted.records,
      overlayDeclaredNames: untrustedOverlayDeclaredNames(cwd, trusted.records),
    });
    expect(after.partition()).toEqual({
      plugins: { active: ['@acme/base'], disabled: ['@local/c4s-plugin'], filtered: [], unknown: [] },
      types: { active: ['endpoint'], inactive: ['glossary'] },
    });
  });

  /**
   * 2.2.26 (M13 `m13pool0`, `m13actv0`) — a trusted overlay package enters the
   * effective pool under its MANIFEST name (not its source path), so
   * `disabledPlugins` names it the way the user writes it.
   */
  it('a trusted overlay plugin is disabled by its manifest name: plugins.disabled, its type inactive', async () => {
    const url = makePkg('glossary-pkg');
    const res = await loadProjectOverlay(cwd, fakeImporter({ [url]: { manifest: manifest() } }));
    expect(res.overlay?.listPlugins?.()).toEqual([
      { name: '@local/c4s-plugin', contributedTypes: ['glossary'], contributes: { entities: [expect.anything()] } },
    ]);
    const base = new PluginRegistryImpl();
    base.registerPlugin(manifest({ name: '@acme/base', contributes: { entities: [entity('endpoint')] } }));

    const host = base.consolidate({ disabledPlugins: ['@local/c4s-plugin'] }, SPEC_PROJECT_TYPE, res.overlay);
    expect(host.partition()).toEqual({
      plugins: { active: ['@acme/base'], disabled: ['@local/c4s-plugin'], filtered: [], unknown: [] },
      types: { active: ['endpoint'], inactive: ['glossary'] },
    });
  });

  /**
   * A package contributing ONLY a writing style is a plugin of the pool too:
   * it produces an overlay, and the Specification's activation filter reads its
   * `writingStyles` — not selected ⇒ `plugins.filtered`, selected ⇒ active.
   */
  it('a style-only overlay plugin whose style is not selected ends up in plugins.filtered', async () => {
    const url = makePkg('style-pkg');
    const res = await loadProjectOverlay(
      cwd,
      fakeImporter({
        [url]: {
          manifest: manifest({
            name: '@local/style',
            contributes: {
              writingStyles: [{ slug: 'local-style', title: 'Local', description: 'local style', language: 'en', content: '# Local' }],
            },
          }),
        },
      }),
    );
    expect(res.overlay).toBeDefined();
    const base = new PluginRegistryImpl();

    const off = base.consolidate({ writingStyle: 'other' }, SPEC_PROJECT_TYPE, res.overlay);
    expect(off.partition().plugins).toEqual({
      active: [],
      disabled: [],
      filtered: [{ name: '@local/style', reason: WRITING_STYLE_NOT_SELECTED }],
      unknown: [],
    });
    const on = base.consolidate({ writingStyle: 'local-style' }, SPEC_PROJECT_TYPE, res.overlay);
    expect(on.partition().plugins.active).toEqual(['@local/style']);
  });

  /**
   * An overlay plugin named like a base plugin replaces it in the pool (one
   * entry, the overlay one). A type of the base plugin the overlay does not
   * re-contribute stays available but has no owner in this pool, so it is
   * inactive — documented on `effectivePool`.
   */
  it('an overlay plugin shadows a same-named base plugin; a base type it does not re-contribute is inactive', async () => {
    const url = makePkg('shared-pkg');
    const res = await loadProjectOverlay(
      cwd,
      fakeImporter({ [url]: { manifest: manifest({ name: '@acme/shared', contributes: { entities: [entity('endpoint')] } }) } }),
    );
    const base = new PluginRegistryImpl();
    base.registerPlugin(manifest({ name: '@acme/shared', contributes: { entities: [entity('endpoint'), entity('api')] } }));

    const host = base.consolidate({}, SPEC_PROJECT_TYPE, res.overlay);
    expect(host.partition()).toEqual({
      plugins: { active: ['@acme/shared'], disabled: [], filtered: [], unknown: [] },
      types: { active: ['endpoint'], inactive: ['api'] },
    });
    // Disabling the name disables the overlay plugin that now owns it.
    const off = base.consolidate({ disabledPlugins: ['@acme/shared'] }, SPEC_PROJECT_TYPE, res.overlay);
    expect(off.partition().types).toEqual({ active: [], inactive: ['api', 'endpoint'] });
  });
});
