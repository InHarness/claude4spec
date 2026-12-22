import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { loadBuiltinEnvelopes, type PluginLoadRecord } from '../../../src/server/core/plugin-host/loader.js';
import { FileWatchRuntime } from '../../../src/server/fs/watcher.js';
import { WsGateway } from '../../../src/server/ws/gateway.js';
import { ProjectContextCache } from '../../../src/server/workspace/context-cache.js';
import { projectDispatchMiddleware } from '../../../src/server/workspace/middleware.js';
import { buildProjectContext, type ProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { buildSystemPrompt } from '../../../src/server/services/chat-context.js';
import { errorHandler } from '../../../src/server/routes/errors.js';
import { configPath } from '../../../src/server/config.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import type { PluginPartition } from '../../../src/shared/plugin-host/types.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * 2.1.118 — M33 / M13: the `c4s-plugin-frontend-mockups` envelope taken OUT of
 * the pool (axis B — unregistration from the pool, not a per-project
 * deactivation), on a REAL `ProjectContext` the server builds, behind the
 * cache and the `/api/projects/:id` dispatch.
 *
 * The removal is the host's single step `registry.unregisterPlugin(name)`; the
 * context that depended on the pool is then invalidated and rebuilt (M31
 * `invalidateAll`, the step a pool change runs). Every observation is taken
 * once with the envelope in the pool (`before`) and once after (`after`), so
 * each "disappears" is a contrast, not an absence that was never a presence.
 */

const ENVELOPE = 'c4s-plugin-frontend-mockups';
const TYPES = ['ui-view', 'design-system'] as const;

/** What one context shows of the envelope's contributions — taken while it is live. */
interface Observed {
  available: string[];
  partition: PluginPartition;
  commands: string[];
  prompt: string;
  routeStatus: Record<string, number>;
  routeBodyKeys: Record<string, string[]>;
  mcpServerNames: string[];
  pluginServerNames: string[];
  typeToolsStatus: Record<string, number>;
  typeToolsBody: Record<string, string>;
}

describe('M33 — the c4s-plugin-frontend-mockups envelope removed from the pool (axis B)', () => {
  let home: string;
  let prevHome: string | undefined;
  let registry: WorkspaceRegistry;
  let workspace: WorkspaceRecord;
  let pluginRegistry: PluginRegistryImpl;
  let pluginRecords: PluginLoadRecord[];
  let httpServer: http.Server;
  let gateway: WsGateway;
  let watchRuntime: FileWatchRuntime;
  let cache: ProjectContextCache;
  let app: express.Express;
  let project: ProjectRecord;
  let before: Observed;
  let after: Observed;
  let availableRightAfterUnregister: string[];

  async function observe(ctx: ProjectContext): Promise<Observed> {
    const base = `/api/projects/${project.id}`;
    const routeStatus: Record<string, number> = {};
    const routeBodyKeys: Record<string, string[]> = {};
    for (const prefix of ['/ui-views', '/design-systems']) {
      const res = await request(app).get(`${base}${prefix}`);
      routeStatus[prefix] = res.status;
      routeBodyKeys[prefix] = res.body && typeof res.body === 'object' ? Object.keys(res.body as object) : [];
    }
    const typeToolsStatus: Record<string, number> = {};
    const typeToolsBody: Record<string, string> = {};
    for (const type of TYPES) {
      const res = await request(app).get(`${base}/entities/${type}/tools`);
      typeToolsStatus[type] = res.status;
      typeToolsBody[type] = JSON.stringify(res.body);
    }
    const partition = (await request(app).get(`${base}/_meta/entities`).expect(200)).body as PluginPartition;
    const commands = (
      (await request(app).get(`${base}/_meta/plugin-commands`).expect(200)).body.commands as Array<{ name: string; trigger: string }>
    ).map((c) => c.trigger);
    const prompt = buildSystemPrompt({
      host: ctx.pluginHost,
      projectName: 'P',
      cwd: project.cwd,
      roots: [],
      currentPagePath: null,
      currentPageBody: null,
    } as never);
    return {
      available: ctx.pluginHost.listAvailable().map((m) => m.type),
      partition,
      commands,
      prompt,
      routeStatus,
      routeBodyKeys,
      mcpServerNames: ctx.pluginHost.buildMcpServers().map((s) => s.name),
      pluginServerNames: [...(ctx.pluginHost.pluginServerLayers?.().keys() ?? [])],
      typeToolsStatus,
      typeToolsBody,
    };
  }

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-fm-pool-removal-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    registry.selectOrCreate({ name: 'default' });
    pluginRegistry = new PluginRegistryImpl();
    pluginRecords = (await loadBuiltinEnvelopes(pluginRegistry)).records;
    httpServer = http.createServer();
    gateway = new WsGateway(httpServer, () => true);
    watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} } });

    const cwd = path.join(home, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    workspace = registry.getWorkspace('default')!;
    project = bootstrapFixture(registry, workspace, cwd).project;
    workspace = registry.getWorkspace('default')!;
    // Both types of the envelope ACTIVE in the project: no `disabledPlugins`
    // names it, so what disappears below disappears because of the pool, not
    // because of a per-project deactivation.
    const config = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as Record<string, unknown>;
    expect(config.disabledPlugins ?? []).not.toContain(ENVELOPE);

    const c: ProjectContextCache = new ProjectContextCache((p, signal) =>
      buildProjectContext({
        registry,
        pluginRegistry,
        pluginRecords,
        frontendBase: { workspacePackages: [], envelopes: [], resolveWorkspaceRoot: () => null },
        workspace,
        projectId: p.id,
        cwd: p.cwd,
        gateway,
        watchRuntime,
        mode: 'prod',
        signal,
        onTurnFinished: () => c.reapIdle(),
        onContextConfigChanged: (opts) => c.invalidate(p.id, opts),
      }),
    );
    cache = c;
    app = express();
    app.use(express.json());
    app.use('/api/projects/:id', projectDispatchMiddleware(registry, workspace, c));
    app.use('/api', errorHandler);

    const first = await cache.get(project);
    before = await observe(first);

    // Axis B: the host's one step, no participation of the plugin.
    pluginRegistry.unregisterPlugin(ENVELOPE);
    availableRightAfterUnregister = pluginRegistry.listAvailable().map((m) => m.type);
    // The pool changed: every dependent context is invalidated and rebuilt at once.
    cache.invalidateAll();
    await vi.waitFor(
      () => {
        const live = cache.getLive(project.id);
        expect(live).not.toBeNull();
        expect(live).not.toBe(first);
      },
      { timeout: 30_000, interval: 25 },
    );
    after = await observe(cache.getLive(project.id)!);
  }, 120_000);

  afterAll(async () => {
    await cache?.disposeAll();
    await watchRuntime.close();
    await gateway.close();
    httpServer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('[ac:ac-odpiecie-koperty-c4s-plugin-frontend-mockups] removing the envelope from the pool (axis B) takes the ui-view type off listAvailable()', () => {
    expect(before.available).toContain('ui-view');
    expect(availableRightAfterUnregister).not.toContain('ui-view');
    expect(after.available).not.toContain('ui-view');
  });

  it('[ac:ac-odpiecie-koperty-c4s-plugin-frontend-mockups-2] removing the envelope from the pool (axis B) takes the design-system type off listAvailable()', () => {
    expect(before.available).toContain('design-system');
    expect(availableRightAfterUnregister).not.toContain('design-system');
    expect(after.available).not.toContain('design-system');
  });

  it('[ac:ac-odpiecie-koperty-c4s-plugin-frontend-mockups-3] after the envelope is removed from the pool, the ELEMENTS sidebar entries of its types disappear', () => {
    // The ELEMENTS sidebar composes one entry per ACTIVE type (`composeElementsSlot`
    // over `clientPluginHost.listEntities()`), and the client applies the
    // activation `GET /_meta/entities` reports (seed, and again on every
    // `plugin:reloaded`). The frontend half is
    // `src/client/core/plugin-host/frontend-mockups-pool-removal-elements.render.test.ts`.
    for (const type of TYPES) {
      expect(before.partition.types.active).toContain(type);
      expect(after.partition.types.active).not.toContain(type);
    }
  });

  it('[ac:ac-odpiecie-koperty-c4s-plugin-frontend-mockups-4] after the envelope is removed from the pool, the slash commands of its types disappear from the editor', () => {
    // The editor registers what `GET /_meta/plugin-commands` lists
    // (`registerProjectPluginCommands`): `/uiview` and `/design-system`.
    expect(before.commands).toEqual(expect.arrayContaining(['uiview', 'design-system']));
    expect(after.commands).not.toContain('uiview');
    expect(after.commands).not.toContain('design-system');
  });

  it('[ac:ac-odpiecie-koperty-c4s-plugin-frontend-mockups-5] after the envelope is removed from the pool, its types\' contribution to the system prompt (roleNoun, narrativeBlock) disappears', () => {
    for (const type of TYPES) {
      expect(before.prompt).toContain(`<entity type="${type}">`);
      expect(after.prompt).not.toContain(`<entity type="${type}">`);
    }
    // ui-view's and design-system's `narrativeBlock` (each row's body; the row
    // falls back to `roleNoun` when there is none).
    for (const narrative of ['UI views are screen-level.', 'Design Systems hold named tokens in two tiers']) {
      expect(before.prompt).toContain(narrative);
      expect(after.prompt).not.toContain(narrative);
    }
  });

  it('[ac:ac-odpiecie-koperty-c4s-plugin-frontend-mockups-6] after the envelope is removed from the pool and ProjectContext is rebuilt, the routes of its types are no longer mounted', () => {
    expect(before.routeStatus['/ui-views']).toBe(200);
    expect(before.routeStatus['/design-systems']).toBe(200);
    expect(after.routeStatus['/ui-views']).toBe(404);
    expect(after.routeStatus['/design-systems']).toBe(404);
  });

  it('[ac:ac-odpiecie-koperty-c4s-plugin-frontend-mockups-7] after the envelope is removed from the pool and ProjectContext is rebuilt, the MCP servers of its types are no longer mounted', () => {
    // ASSUMPTION:dev-0012 — the envelope registers no MCP server of its own
    // (`ui-view` and `design-system` declare no `mcpServer`; their CRUD is the
    // host's `entity-tools`). What the rebuilt context mounts for the types on
    // the MCP side is read off the same factory map `buildMcpServers()` builds
    // from: `GET /entities/:type/tools` (its rendering) answers before and is
    // refused after, and no server of the types is in the built set.
    for (const type of TYPES) {
      expect(before.typeToolsStatus[type]).toBe(200);
      expect(after.typeToolsStatus[type]).toBe(404);
      expect(after.typeToolsBody[type]).toContain('INVALID_TYPE');
      expect(after.mcpServerNames).not.toContain(`${type}-tools`);
      expect(after.pluginServerNames).not.toContain(`${type}-tools`);
    }
    // The host's own servers are still mounted: only the types' share went.
    expect(after.mcpServerNames).toEqual(expect.arrayContaining(before.mcpServerNames.filter((n) => !n.startsWith('ui-view') && !n.startsWith('design-system'))));
  });
});
