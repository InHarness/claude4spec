import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
import { buildProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import { configPath, readConfig } from '../../../src/server/config.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * 2.2.26 (M13 `m13actv0`, `m13l10sc`; M31 `ssn335r8`) — activation is resolved
 * per `ProjectContext`. Two projects registered in ONE process, behind one
 * context cache and one plugin registry (the process-wide capability base):
 * project A lists a plugin in `disabledPlugins`, project B does not. A's
 * context has the plugin's types inactive, B's keeps them active — nothing of
 * A's activation leaks into B through the process, in either build order.
 */
describe('M13/M31 — two projects of one process, only one disables a plugin', () => {
  let home: string;
  let prevHome: string | undefined;
  let registry: WorkspaceRegistry;
  let workspace: WorkspaceRecord;
  let pluginRegistry: PluginRegistryImpl;
  let pluginRecords: PluginLoadRecord[];
  let httpServer: http.Server;
  let gateway: WsGateway;
  let watchRuntime: FileWatchRuntime;
  let cache: ProjectContextCache | undefined;
  let seq = 0;

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-two-projects-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    registry.selectOrCreate({ name: 'default' });
    pluginRegistry = new PluginRegistryImpl();
    pluginRecords = (await loadBuiltinEnvelopes(pluginRegistry)).records;
    httpServer = http.createServer();
    gateway = new WsGateway(httpServer, () => true);
    watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} } });
  }, 60_000);

  afterEach(async () => {
    await cache?.disposeAll();
    cache = undefined;
  });

  afterAll(async () => {
    await watchRuntime.close();
    await gateway.close();
    httpServer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** A fresh project registered in the one workspace of the process. */
  function addProject(): ProjectRecord {
    const cwd = path.join(home, `project-${++seq}`);
    fs.mkdirSync(cwd, { recursive: true });
    workspace = registry.getWorkspace('default')!;
    const project = bootstrapFixture(registry, workspace, cwd).project;
    workspace = registry.getWorkspace('default')!;
    return project;
  }

  /** Writes `disabledPlugins` into the project's `.claude4spec/config.json`. */
  function disable(project: ProjectRecord, names: string[]): void {
    const file = configPath(project.cwd);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    raw.disabledPlugins = names;
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  }

  /** The server's composition: ONE cache and ONE dispatch for every project, hooks wired as in `startServer`. */
  function compose(): express.Express {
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
    const app = express();
    app.use(express.json());
    app.use('/api/projects/:id', projectDispatchMiddleware(registry, workspace, c));
    return app;
  }

  /**
   * The plugin to disable: the one contributing `diagram` (the prebuilt
   * envelope's type, nothing depends on it), else any plugin contributing a
   * type active in a project without a blacklist.
   */
  function pluginToDisable(active: string[]): { name: string; types: string[] } {
    const type = active.includes('diagram') ? 'diagram' : active[active.length - 1]!;
    const record = pluginRegistry.listPluginRecords().find((r) => r.contributedTypes.includes(type))!;
    return { name: record.name, types: record.contributedTypes.filter((t) => active.includes(t)) };
  }

  for (const order of ['A first', 'B first'] as const) {
    it(`[ac:ac-dwa-projekty-tego-samego-procesu-z-rozny] [section:m13actv0] [section:m13l10sc] [section:ssn335r8] A disables a plugin, B does not: the plugin's types are inactive in A and active in B (contexts built ${order})`, async () => {
      // The reference set: a project of this process without a blacklist.
      const probe = addProject();
      compose();
      const reference = (await cache!.get(probe)).pluginHost.partition();
      const plugin = pluginToDisable(reference.types.active);
      expect(plugin.types.length).toBeGreaterThan(0);
      await cache!.disposeAll();

      const a = addProject();
      const b = addProject();
      disable(a, [plugin.name]);
      expect(readConfig(a.cwd).disabledPlugins).toEqual([plugin.name]);
      expect(readConfig(b.cwd).disabledPlugins ?? []).not.toContain(plugin.name);
      const app = compose();

      const [ctxA, ctxB] =
        order === 'A first'
          ? await (async () => {
              const x = await cache!.get(a);
              return [x, await cache!.get(b)] as const;
            })()
          : await (async () => {
              const y = await cache!.get(b);
              return [await cache!.get(a), y] as const;
            })();
      expect(ctxA).not.toBe(ctxB);
      expect(ctxA.pluginHost).not.toBe(ctxB.pluginHost);

      // A: the plugin is disabled, its types inactive — yet still available.
      const partA = ctxA.pluginHost.partition();
      expect(partA.plugins.disabled).toEqual([plugin.name]);
      expect(partA.plugins.active).not.toContain(plugin.name);
      const listedA = ctxA.pluginHost.listEntities().map((m) => m.type);
      const availableA = ctxA.pluginHost.listAvailable().map((m) => m.type);
      for (const type of plugin.types) {
        expect(ctxA.pluginHost.isActive(type)).toBe(false);
        expect(listedA).not.toContain(type);
        expect(partA.types.active).not.toContain(type);
        expect(partA.types.inactive).toContain(type);
        expect(availableA).toContain(type);
      }
      expect(partA.types.active).toEqual(reference.types.active.filter((t) => !plugin.types.includes(t)));

      // B: the same process, the same registry — the plugin and its types active.
      const partB = ctxB.pluginHost.partition();
      expect(partB.plugins.disabled).toEqual([]);
      expect(partB.plugins.active).toContain(plugin.name);
      const listedB = ctxB.pluginHost.listEntities().map((m) => m.type);
      for (const type of plugin.types) {
        expect(ctxB.pluginHost.isActive(type)).toBe(true);
        expect(listedB).toContain(type);
        expect(partB.types.active).toContain(type);
        expect(partB.types.inactive).not.toContain(type);
      }
      expect(partB.types.active).toEqual(reference.types.active);

      // Served by one dispatch: each project's `_meta/entities` reports its own set.
      const metaA = await request(app).get(`/api/projects/${a.id}/_meta/entities`);
      const metaB = await request(app).get(`/api/projects/${b.id}/_meta/entities`);
      expect(metaA.status).toBe(200);
      expect(metaB.status).toBe(200);
      for (const type of plugin.types) {
        expect(metaA.body.types.active).not.toContain(type);
        expect(metaA.body.types.inactive).toContain(type);
        expect(metaB.body.types.active).toContain(type);
      }

      // The process-wide base is untouched: every type stays available to both.
      expect(pluginRegistry.listAvailable().map((m) => m.type)).toEqual(expect.arrayContaining(plugin.types));
      // A's build did not alter B's host after the fact, nor B's A's.
      expect(ctxB.pluginHost.partition()).toEqual(partB);
      expect(ctxA.pluginHost.partition()).toEqual(partA);
    }, 120_000);
  }
});
