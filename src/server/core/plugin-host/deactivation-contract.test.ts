import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../../tests/helpers/fixture-module.js';
import fs from 'node:fs';
import express, { Router } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { PluginRegistryImpl } from './registry.js';
import { entitiesRouter } from './entities-router.js';
import { createMcpServer, mcpTool, z } from '../../plugin-runtime/index.js';
import { buildEntityTools, type EntityToolsDeps } from '../../mcp/entity-tools.js';
import { RawEntityReader as RawEntityReaderImpl } from '../../discovery/raw-entity-reader.js';
import { applyProjection } from '../../db/projection.js';
import { createTestDb } from '../../../../tests/helpers/test-db.js';
import type { DiscoveryCore } from '../../discovery/types.js';
import type { TagsService } from '../../services/tags.js';
import type { VersionService } from '../../services/versions.js';
import type { EntityStore } from '../../services/entity-store.js';
import type { MountContext } from './types.js';
import { SerializationEngine } from './serialization-engine.js';
import { buildSystemPrompt } from '../../services/chat-context.js';
import { upgradeCapture } from '../../serialization/payload-upgrade.js';
import type { BackendModule } from './types.js';
import type { RawEntityReader } from '../../discovery/raw-entity-reader.js';
import { registerFixtureEnvelope } from '../../../../tests/helpers/fixture-envelope.js';
import { SPEC_PROJECT_TYPE } from '../../project-types/entries.js';
import { pluginBlacklistEntry } from './disabled-plugins.js';

/**
 * 2.2.26 (M13 `m13plset`, `5yr06jez`) — deactivation is per PLUGIN: the project
 * lists the envelope's package name in `disabledPlugins`, and every type that
 * envelope contributed goes inactive in one move. Deactivating takes a type's
 * renderer AND its payload timeline off every consumer, because both are slots
 * of one manifest and every consumer resolves the type through
 * `host.getEntity(type)`.
 */
function mod(type: string, over: Partial<BackendModule> = {}): BackendModule {
  return {
    type,
    data: FIXTURE_DATA,
    slugPattern: FIXTURE_SLUG_PATTERN,
    payloadVersion: 2,
    payloadUpgrades: [() => ({ upgraded: true })],
    label: type,
    labelPlural: `${type}s`,
    pathPrefix: `/${type}s`,
    systemPrompt: { roleNoun: type, narrativeBlock: `NARRATIVE-OF-${type}` },
    ...over,
  } as BackendModule;
}

const KEEPER_PLUGIN = '@fixture/envelope-keeper';
const WIDGET_PLUGIN = '@fixture/envelope-widget';

/** Two envelopes in the pool, one type each; the plugins named in `disabled` are turned off. */
function hostDisabling(disabled: string[]) {
  const registry = new PluginRegistryImpl();
  registerFixtureEnvelope(registry, mod('keeper'), KEEPER_PLUGIN);
  registerFixtureEnvelope(registry, mod('widget'), WIDGET_PLUGIN);
  return registry.consolidate(pluginBlacklistEntry(disabled), SPEC_PROJECT_TYPE);
}

describe('plugin deactivation — one point of truth (0.2.90, per plugin since 2.2.26)', () => {
  it('getEntity returns null for the type of the disabled plugin while it stays available in the pool', () => {
    const host = hostDisabling([WIDGET_PLUGIN]);
    expect(host.getEntity('widget')).toBeNull();
    expect(host.getAvailable('widget')).not.toBeNull();
    expect(host.listEntities().map((m) => m.type)).toEqual(['keeper']);
    expect(host.partition().plugins.disabled).toEqual([WIDGET_PLUGIN]);
    expect(host.partition().plugins.active).toEqual([KEEPER_PLUGIN]);
  });

  it('buildSystemPrompt skips the type of the disabled plugin', () => {
    const host = hostDisabling([WIDGET_PLUGIN]);
    const prompt = buildSystemPrompt({
      host,
      projectName: 'P',
      cwd: '/tmp/p',
      roots: [],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
    } as never);
    expect(prompt).toContain('NARRATIVE-OF-keeper');
    expect(prompt).not.toContain('NARRATIVE-OF-widget');
  });

  it('the payload timeline goes with it — no upgrade chain runs for the inactive type', () => {
    const host = hostDisabling([WIDGET_PLUGIN]);
    const payload = { old: true };
    expect(upgradeCapture(host.getEntity('widget'), payload, 1)).toEqual({ data: payload, ok: true, warnings: [] });
    expect(upgradeCapture(host.getEntity('keeper'), payload, 1).data).toMatchObject({ upgraded: true });
  });

  it('the read-record backstop refuses the inactive type instead of serializing it', () => {
    const host = hostDisabling([WIDGET_PLUGIN]);
    const engine = new SerializationEngine(host);
    const entity = { type: 'widget', slug: 'w', data: {}, tags: [] };
    expect(() => engine.serializeEntity('widget', entity as never, {} as RawEntityReader)).toThrow();
  });
});

/**
 * AC `ac-dezaktywacja-ui-view-przez-config-ent` — the `c4s-plugin-frontend-mockups`
 * envelope is the unit of activation of both its types. The root test program
 * must not import the envelope itself, so its two types travel here as fixture
 * modules in an envelope carrying the package's real name, read off its
 * `package.json`.
 */
const FRONTEND_MOCKUPS_PLUGIN: string = JSON.parse(
  fs.readFileSync(new URL('../../../../plugins/c4s-plugin-frontend-mockups/package.json', import.meta.url), 'utf8'),
).name;

/** The pool: the frontend-mockups envelope (`ui-view` + `design-system`) and an unrelated one (`keeper`). */
function mockupsHost(config: Record<string, unknown>) {
  const registry = new PluginRegistryImpl();
  registerFixtureEnvelope(registry, [mod('ui-view'), mod('design-system')], FRONTEND_MOCKUPS_PLUGIN);
  registerFixtureEnvelope(registry, mod('keeper'), KEEPER_PLUGIN);
  return registry.consolidate(config, SPEC_PROJECT_TYPE);
}

describe('ac-dezaktywacja-ui-view-przez-config-ent — the frontend-mockups envelope deactivates both its types together', () => {
  it('names the real package', () => {
    expect(FRONTEND_MOCKUPS_PLUGIN).toBe('@inharness-ai/c4s-plugin-frontend-mockups');
  });

  it('with the envelope enabled both types are active', () => {
    const host = mockupsHost({});
    expect(host.getEntity('ui-view')).not.toBeNull();
    expect(host.getEntity('design-system')).not.toBeNull();
  });

  it('listing the envelope in disabledPlugins makes ui-view AND design-system inactive, the rest untouched', () => {
    const host = mockupsHost(pluginBlacklistEntry([FRONTEND_MOCKUPS_PLUGIN]));
    expect(host.getEntity('ui-view')).toBeNull();
    expect(host.getEntity('design-system')).toBeNull();
    expect(host.getAvailable('ui-view')).not.toBeNull();
    expect(host.getAvailable('design-system')).not.toBeNull();
    expect(host.listEntities().map((m) => m.type)).toEqual(['keeper']);
    const partition = host.partition();
    expect(partition.plugins.disabled).toEqual([FRONTEND_MOCKUPS_PLUGIN]);
    expect(partition.types.inactive).toEqual(expect.arrayContaining(['ui-view', 'design-system']));
    expect(partition.types.active).toEqual(['keeper']);
  });

  it('no per-type switch: a type name in disabledPlugins disables nothing, it is an unknown plugin', () => {
    const host = mockupsHost(pluginBlacklistEntry(['ui-view']));
    expect(host.getEntity('ui-view')).not.toBeNull();
    expect(host.getEntity('design-system')).not.toBeNull();
    expect(host.partition().plugins.disabled).toEqual([]);
    expect(host.partition().plugins.unknown.map((u) => u.name)).toEqual(['ui-view']);
  });

  it('no per-type switch: a type list under any other config key (the retired `entities`) is ignored', () => {
    const host = mockupsHost({ entities: ['design-system'] });
    expect(host.getEntity('ui-view')).not.toBeNull();
    expect(host.getEntity('design-system')).not.toBeNull();
    expect(host.partition().plugins.active).toContain(FRONTEND_MOCKUPS_PLUGIN);
  });
});

/**
 * 2.2.26 (M13 `5yr06jez`, `v0v4ku5d`, `gpp6cy0t`, `m13api00`) — the whole
 * deactivation table, deactivating BY PLUGIN on a real consolidated host. Every
 * surface takes its types from the host of the project it serves
 * (`listEntities` / `isActive`), never from `disabledPlugins` itself: the
 * generic `entity-tools` answers `INACTIVE_TYPE`, the `${type}-tools` server is
 * never mounted, the plugin's own routes and the host's REST proxy answer 404,
 * the counts map omits the type — and the table stays in the store.
 */
const openDbs: Database.Database[] = [];
afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
});

/** A fixture type contributing a custom tool server (`frob`) and a router of its own (`GET /ping`). */
function fullMod(type: string): BackendModule {
  return mod(type, {
    payloadVersion: 1,
    payloadUpgrades: [],
    backend: {
      mcpServer: () =>
        createMcpServer({
          name: `${type}-tools`,
          tools: [
            mcpTool('frob', `frob a ${type}`, { slug: z.string() }, async (args) => ({
              content: [{ type: 'text' as const, text: JSON.stringify({ frobbed: `${type}/${String(args.slug)}` }) }],
            })),
          ],
        }),
      routes: {
        router: () => {
          const r = Router();
          r.get('/ping', (_req, res) => {
            res.json({ pong: type });
          });
          return r;
        },
      },
    },
  } as unknown as Partial<BackendModule>);
}

/** A project: keeper + widget envelopes in the pool, `disabled` plugins switched off, backend mounted, one row per table. */
function project(disabled: string[]) {
  const registry = new PluginRegistryImpl();
  registerFixtureEnvelope(registry, fullMod('keeper'), KEEPER_PLUGIN);
  registerFixtureEnvelope(registry, fullMod('widget'), WIDGET_PLUGIN);
  const host = registry.consolidate(pluginBlacklistEntry(disabled), SPEC_PROJECT_TYPE);

  const app = express().use(express.json());
  const ctx = {
    app,
    registerMcpServer: (name: string, factory: () => never) => host.registerMcpServer(name, factory),
    registerEntityService: (type: string, svc: unknown) => host.registerEntityService(type, svc as never),
  } as unknown as MountContext;
  host.mountBackend(ctx);

  // The store holds both tables whatever the activity — written while both were
  // active; deactivation neither regenerates nor drops a projection.
  const db = createTestDb();
  openDbs.push(db);
  applyProjection(db, host.listAvailable());
  db.prepare(`INSERT INTO keeper (slug, title) VALUES ('k1', 'K1')`).run();
  db.prepare(`INSERT INTO widget (slug, title) VALUES ('w1', 'W1')`).run();
  const reader = new RawEntityReaderImpl(db, host);

  const core = vi.fn(() => {
    throw new Error('the core must not be reached for an inactive type');
  });
  const discovery = new Proxy({}, { get: () => core }) as unknown as DiscoveryCore;
  const tagCalls: string[] = [];
  const tags = new Proxy({}, { get: (_t, p) => () => (tagCalls.push(String(p)), []) }) as unknown as TagsService;
  const versions = new Proxy({}, { get: () => core }) as unknown as VersionService;
  const store = { persist: vi.fn(), remove: vi.fn(), hashOf: vi.fn(() => null) } as unknown as EntityStore;
  app.use('/api/entities', entitiesRouter(host, tags, versions, store, reader, discovery));

  const tools = buildEntityTools({ host, discovery, entityStore: store, reader, db } as unknown as EntityToolsDeps);
  return { host, app, db, tools, core, tagCalls };
}

async function callTool(tools: ReturnType<typeof project>['tools'], name: string, args: Record<string, unknown>) {
  const tool = tools.find((t) => t.name === name)!;
  const res = (await tool.handler(args, {})) as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, unknown> };
}

describe('[ac:ac-deactivation-contract-l1-l9-m05-m18] the deactivation table, by plugin (2.2.26)', () => {
  it('[section:5yr06jez] Baza: the table of the inactive type stays in the store with its rows', () => {
    const { db, host } = project([WIDGET_PLUGIN]);
    expect(host.isActive('widget')).toBe(false);
    expect(db.prepare(`SELECT slug FROM widget`).all()).toEqual([{ slug: 'w1' }]);
  });

  it('[section:5yr06jez] [section:gpp6cy0t] Operacje: every entity-tools operation on the inactive type answers INACTIVE_TYPE before the core; the active one is not refused', async () => {
    const { tools, core } = project([WIDGET_PLUGIN]);
    const calls: Record<string, Record<string, unknown>> = {
      get_entities: { type: 'widget', slugs: ['w1'] },
      list_entities: { type: 'widget' },
      search_entities: { type: 'widget', query: 'W' },
      get_field_content: { type: 'widget', slug: 'w1', field: 'title' },
      describe_entity_type: { type: 'widget' },
      create_entities: { type: 'widget', items: [{ title: 'x' }] },
      update_entities: { type: 'widget', updates: [{ slug: 'w1', data: { title: 'y' } }] },
      delete_entities: { type: 'widget', slugs: ['w1'] },
    };
    for (const [name, args] of Object.entries(calls)) {
      const res = await callTool(tools, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.body.code, name).toBe('INACTIVE_TYPE');
    }
    expect(core).not.toHaveBeenCalled();
    // A type nobody contributes is still the other code.
    expect((await callTool(tools, 'list_entities', { type: 'ghost' })).body.code).toBe('INVALID_TYPE');
  });

  it('[section:5yr06jez] [section:v0v4ku5d] Operacje: `${type}-tools` of the disabled plugin is never mounted, and the REST proxy reads the same registry — both renderings lose it at once', async () => {
    const { host, app } = project([WIDGET_PLUGIN]);
    const mounted = host.buildMcpServers().map((s) => s.name);
    expect(mounted).toContain('keeper-tools');
    expect(mounted).not.toContain('widget-tools');
    expect(host.listTypeTools('widget')).toEqual([]);

    const list = await request(app).get('/api/entities/widget/tools');
    expect(list.status).toBe(404);
    expect(JSON.stringify(list.body)).toContain('INVALID_TYPE');
    const invoke = await request(app).post('/api/entities/widget/tools/frob').send({ slug: 'w1' });
    expect(invoke.status).toBe(404);
    expect(JSON.stringify(invoke.body)).toContain('INVALID_TYPE');

    // The active plugin keeps its operation in both renderings.
    const keeperList = await request(app).get('/api/entities/keeper/tools');
    expect(keeperList.status).toBe(200);
    expect(keeperList.body.tools.map((t: { name: string }) => t.name)).toEqual(['frob']);
    const keeperInvoke = await request(app).post('/api/entities/keeper/tools/frob').send({ slug: 'k1' });
    expect(keeperInvoke.status).toBe(200);
    expect(JSON.parse(keeperInvoke.body.content[0].text)).toEqual({ frobbed: 'keeper/k1' });
  });

  it('[section:5yr06jez] [ac:ac-deaktywacja-typu-przez-config-entitie] enabling the plugin again brings the operation back to both renderings', async () => {
    const { host, app } = project([]);
    expect(host.buildMcpServers().map((s) => s.name)).toEqual(expect.arrayContaining(['keeper-tools', 'widget-tools']));
    const list = await request(app).get('/api/entities/widget/tools');
    expect(list.status).toBe(200);
    expect(list.body.tools.map((t: { name: string }) => t.name)).toEqual(['frob']);
  });

  it('[section:5yr06jez] [section:m13api00] API: the plugin routes are not mounted and the host type routes answer 404', async () => {
    const { app, core } = project([WIDGET_PLUGIN]);
    expect((await request(app).get('/widgets/ping')).status).toBe(404);
    expect((await request(app).get('/keepers/ping')).body).toEqual({ pong: 'keeper' });
    for (const path of [
      '/api/entities/widget/list',
      '/api/entities/widget/search?q=W',
      '/api/entities/widget/get?slugs=w1',
      '/api/entities/widget/w1/content/title',
      '/api/entities/widget/w1/versions',
      '/api/entities/widget/w1/tags',
    ]) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(404);
    }
    expect(core).not.toHaveBeenCalled();
  });

  it('[section:5yr06jez] M18: tagging the inactive type is 400 VALIDATION and touches nothing', async () => {
    const { app, tagCalls } = project([WIDGET_PLUGIN]);
    const res = await request(app).post('/api/entities/widget/w1/tags').send({ tags: ['auth'] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(tagCalls).toEqual([]);
  });

  it('[section:5yr06jez] [section:m13ui000] counts: `{ counts }` keyed by the active types only — the inactive type has no entry though its rows are in the store', async () => {
    const off = await request(project([WIDGET_PLUGIN]).app).get('/api/entities/counts');
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ counts: { keeper: 1 } });
    const on = await request(project([]).app).get('/api/entities/counts');
    expect(on.body).toEqual({ counts: { keeper: 1, widget: 1 } });
  });
});
