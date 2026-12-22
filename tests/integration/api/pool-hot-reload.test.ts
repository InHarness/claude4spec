import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { loadBuiltinEnvelopes, type PluginLoadRecord } from '../../../src/server/core/plugin-host/loader.js';
import { reloadBasePackages } from '../../../src/server/core/plugin-host/base-reload.js';
import { FileWatchRuntime, type WatchEventKind, type WatchScope } from '../../../src/server/fs/watcher.js';
import { PLUGINS_OVERLAY_SOURCE } from '../../../src/server/fs/sources.js';
import { WsGateway } from '../../../src/server/ws/gateway.js';
import { ProjectContextCache } from '../../../src/server/workspace/context-cache.js';
import { projectDispatchMiddleware } from '../../../src/server/workspace/middleware.js';
import { buildProjectContext, type ProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import { configPath } from '../../../src/server/config.js';
import type { PluginManifest } from '../../../src/shared/plugin-host/manifest.js';
import type { WsEvent } from '../../../src/shared/types.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * 2.1.118 — M33, hot-reload of the pool's composition (axis B), on a REAL
 * `ProjectContext`: the build the server runs (`buildProjectContext`) behind
 * the cache and the `/api/projects/:id` dispatch, its invalidation hook wired
 * to `cache.invalidate` as `startServer` wires it, and a real WS gateway. A
 * change of a plugin ON DISK is made with `fs` while the context is live; no
 * request is sent after it and no process is restarted — each test waits for
 * the context the change rebuilt.
 *
 * The watch runtime runs without fs events (`fsEvents: false`), as in
 * m02-page-artifact-stores.test.ts: once the context's boot has settled, the
 * test delivers the watcher's event for the change it made on disk with
 * `flush(scope, 'plugins:overlay', relPath, event)` — the same dispatch a raw
 * fs event reaches after its debounce. Under load a raw event could be absorbed
 * by the overlay DirWatch's first listing and never fire the hook.
 *
 * The project-local tier (`.claude4spec/plugins/<pkg>`, trusted) carries add,
 * remove and update: its watcher reacts to any change of the directory. The
 * workspace (base) tier carries update — its pipeline (`reloadBasePackages`,
 * as `startServer` subscribes it) — see ASSUMPTION:dev-0011 for add/remove there.
 */

/** A project-local plugin whose only contribution is one editor command. */
function writeLocalPlugin(cwd: string, dir: string, opts: { name: string; version: string; command: string }): void {
  const pkgDir = path.join(cwd, '.claude4spec', 'plugins', dir);
  fs.mkdirSync(pkgDir, { recursive: true });
  const manifest = {
    name: opts.name,
    version: opts.version,
    hostApiVersion: '^2.0.0',
    contributes: {
      commands: [{ name: opts.command, trigger: opts.command, label: `Insert ${opts.command}`, popoverKind: opts.command }],
    },
  };
  // Both files before the watcher's event is delivered, so the rebuild it starts
  // reads the package whole.
  fs.writeFileSync(path.join(pkgDir, 'index.js'), `export const manifest = ${JSON.stringify(manifest)};\n`);
  fs.writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: opts.name, version: opts.version, type: 'module', main: 'index.js' }),
  );
}

describe('M33 — hot-reload of the pool composition without a process restart', () => {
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
  /** The watch scope of every context instance built since `setup()`, in build order. */
  let builtScopes: WatchScope[] = [];
  let app: express.Express;
  let sockets: WebSocket[] = [];
  let seq = 0;

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-pool-hot-reload-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    registry.selectOrCreate({ name: 'default' });
    pluginRegistry = new PluginRegistryImpl();
    pluginRecords = (await loadBuiltinEnvelopes(pluginRegistry)).records;
    httpServer = http.createServer();
    gateway = new WsGateway(httpServer, () => true);
    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
    // No fs events: the only trigger of the overlay reaction is `flush` (see the header).
    watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} }, fsEvents: false });
  }, 60_000);

  afterEach(async () => {
    for (const s of sockets) s.terminate();
    sockets = [];
    await cache?.disposeAll();
    cache = undefined;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await watchRuntime.close();
    await gateway.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** A fresh, TRUSTED project with the server's composition around it (cache + dispatch, hooks as in `startServer`). */
  function setup(prepare?: (cwd: string) => void): { project: ProjectRecord; cwd: string } {
    const cwd = path.join(home, `project-${++seq}`);
    fs.mkdirSync(cwd, { recursive: true });
    // The overlay source is mounted on an existing plugins directory.
    writeLocalPlugin(cwd, 'seed-cmd', { name: '@local/seed', version: '1.0.0', command: 'seed-insert' });
    prepare?.(cwd);
    workspace = registry.getWorkspace('default')!;
    const project = bootstrapFixture(registry, workspace, cwd).project;
    registry.setProjectTrust(registry.getWorkspace('default')!, project.id, true);
    workspace = registry.getWorkspace('default')!;
    // Record the scope each context instance mounts its sources under (restored in `afterEach`).
    builtScopes = [];
    const scoped = watchRuntime.scoped.bind(watchRuntime);
    vi.spyOn(watchRuntime, 'scoped').mockImplementation((scope: WatchScope) => {
      builtScopes.push(scope);
      return scoped(scope);
    });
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
    return { project, cwd };
  }

  /**
   * The project's context, built, with its boot settled (the overlay source mounted
   * and bound), and the watch scope it was built under.
   */
  async function liveSettled(project: ProjectRecord): Promise<{ ctx: ProjectContext; scope: WatchScope }> {
    const ctx = await cache!.get(project);
    await ctx.bootSettled;
    const scopes = builtScopes.filter((s) => s.startsWith(`context:${project.id}#`));
    expect(scopes).toHaveLength(1);
    expect(watchRuntime.isMounted(PLUGINS_OVERLAY_SOURCE, scopes[0]!)).toBe(true);
    return { ctx, scope: scopes[0]! };
  }

  /** The watcher's event for a change made on disk under `.claude4spec/plugins/`. */
  async function overlayEvent(scope: WatchScope, relPath: string, event: WatchEventKind): Promise<void> {
    await watchRuntime.flush(scope, PLUGINS_OVERLAY_SOURCE, relPath, event);
  }

  /** The live context once it is a successor of `previous` and `holds` is true of it — waited for WITHOUT a request. */
  async function liveWhen(
    project: ProjectRecord,
    previous: ProjectContext,
    holds: (ctx: ProjectContext) => boolean,
  ): Promise<ProjectContext> {
    await vi.waitFor(
      () => {
        const live = cache!.getLive(project.id);
        expect(live).not.toBeNull();
        expect(live).not.toBe(previous);
        expect(holds(live!)).toBe(true);
      },
      { timeout: 30_000, interval: 50 },
    );
    return cache!.getLive(project.id)!;
  }

  const commandNames = (ctx: ProjectContext): string[] =>
    ctx.pluginHost.listContributions('commands').map((c) => c.contribution.name);
  const overlayRecord = (ctx: ProjectContext, pkg: string): PluginLoadRecord | undefined =>
    ctx.overlayRecords?.find((r) => r.package === pkg);

  /** A tab's socket in the project's room; collects the events it receives. */
  async function openTab(projectId: string): Promise<WsEvent[]> {
    const port = (httpServer.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?project=${projectId}`);
    sockets.push(ws);
    const events: WsEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.on('message', (raw: Buffer) => {
        const event = JSON.parse(raw.toString()) as WsEvent;
        events.push(event);
        if (event.kind === 'hello') resolve();
      });
      ws.on('error', reject);
    });
    return events;
  }

  it('[ac:ac-hot-reload-skladu-puli-done-definition] a plugin added on disk (project-local) takes effect without a process restart', async () => {
    const { project, cwd } = setup();
    const { ctx: before, scope } = await liveSettled(project);
    expect(commandNames(before)).toContain('seed-insert');
    expect(commandNames(before)).not.toContain('added-insert');
    expect(overlayRecord(before, 'added-cmd')).toBeUndefined();

    writeLocalPlugin(cwd, 'added-cmd', { name: '@local/added', version: '1.0.0', command: 'added-insert' });
    await overlayEvent(scope, 'added-cmd/package.json', 'add');

    const after = await liveWhen(project, before, (ctx) => commandNames(ctx).includes('added-insert'));
    expect(overlayRecord(after, 'added-cmd')).toMatchObject({ status: 'loaded', layer: 'overlay', manifestVersion: '1.0.0' });
    // What the editor reads — through the project's own route, same process.
    const res = await request(app).get(`/api/projects/${project.id}/_meta/plugin-commands`).expect(200);
    expect((res.body.commands as Array<{ name: string }>).map((c) => c.name)).toContain('added-insert');
  }, 90_000);

  it('[ac:ac-hot-reload-skladu-puli-done-definition-2] a plugin removed from disk (project-local) stops taking effect without a process restart', async () => {
    const { project, cwd } = setup((dir) =>
      writeLocalPlugin(dir, 'doomed-cmd', { name: '@local/doomed', version: '1.0.0', command: 'doomed-insert' }),
    );
    const { ctx: before, scope } = await liveSettled(project);
    expect(commandNames(before)).toContain('doomed-insert');
    expect(overlayRecord(before, 'doomed-cmd')).toMatchObject({ status: 'loaded' });

    fs.rmSync(path.join(cwd, '.claude4spec', 'plugins', 'doomed-cmd'), { recursive: true, force: true });
    await overlayEvent(scope, 'doomed-cmd/package.json', 'unlink');

    const after = await liveWhen(project, before, (ctx) => !commandNames(ctx).includes('doomed-insert'));
    expect(overlayRecord(after, 'doomed-cmd')).toBeUndefined();
    // The rest of the pool is untouched.
    expect(commandNames(after)).toContain('seed-insert');
    const res = await request(app).get(`/api/projects/${project.id}/_meta/plugin-commands`).expect(200);
    expect((res.body.commands as Array<{ name: string }>).map((c) => c.name)).not.toContain('doomed-insert');
  }, 90_000);

  it('[ac:ac-hot-reload-skladu-puli-done-definition-3] a plugin updated on disk (project-local) takes effect in its new version without a process restart', async () => {
    const { project, cwd } = setup((dir) =>
      writeLocalPlugin(dir, 'evolving-cmd', { name: '@local/evolving', version: '1.0.0', command: 'evolving-v1' }),
    );
    const { ctx: before, scope } = await liveSettled(project);
    expect(commandNames(before)).toContain('evolving-v1');
    expect(overlayRecord(before, 'evolving-cmd')).toMatchObject({ manifestVersion: '1.0.0' });

    writeLocalPlugin(cwd, 'evolving-cmd', { name: '@local/evolving', version: '2.0.0', command: 'evolving-v2' });
    await overlayEvent(scope, 'evolving-cmd/index.js', 'change');

    const after = await liveWhen(project, before, (ctx) => commandNames(ctx).includes('evolving-v2'));
    expect(commandNames(after)).not.toContain('evolving-v1');
    expect(overlayRecord(after, 'evolving-cmd')).toMatchObject({ status: 'loaded', manifestVersion: '2.0.0' });
  }, 90_000);

  it('[ac:ac-hot-reload-skladu-puli-done-definition-5] after a plugin reload the client receives the WS event plugin:reloaded', async () => {
    const { project, cwd } = setup();
    const { ctx: before, scope } = await liveSettled(project);
    const events = await openTab(project.id);

    writeLocalPlugin(cwd, 'ws-cmd', { name: '@local/ws', version: '1.0.0', command: 'ws-insert' });
    await overlayEvent(scope, 'ws-cmd/package.json', 'add');

    await vi.waitFor(
      () => expect(events.some((e) => e.kind === 'plugin:reloaded')).toBe(true),
      { timeout: 30_000, interval: 50 },
    );
    const reloaded = events.filter((e): e is Extract<WsEvent, { kind: 'plugin:reloaded' }> => e.kind === 'plugin:reloaded');
    expect(reloaded).toContainEqual(expect.objectContaining({ kind: 'plugin:reloaded', name: 'ws-cmd', tier: 'overlay' }));
    // And the reload it announces is a real one: the rebuilt context has the plugin.
    await liveWhen(project, before, (ctx) => commandNames(ctx).includes('ws-insert'));
  }, 90_000);

  it('[ac:ac-hot-reload-skladu-puli-done-definition-6] after a plugin reload the project contexts depending on the pool work on the new pool composition', async () => {
    // A workspace (base) package in the process-global pool, reloaded by the
    // production base pipeline with the invalidation `startServer` gives it.
    const PKG = '@c4s-fixture/base-cmd';
    const baseManifest = (version: string, command: string): PluginManifest =>
      ({
        name: PKG,
        version,
        hostApiVersion: '^2.0.0',
        contributes: {
          commands: [{ name: command, trigger: command, label: `Insert ${command}`, popoverKind: command }],
        },
      }) as PluginManifest;
    pluginRegistry.registerPlugin(baseManifest('1.0.0', 'base-v1'));
    try {
      const { project } = setup();
      const before = await cache!.get(project);
      expect(commandNames(before)).toContain('base-v1');
      // The overlay of the project rides along: it is part of the pool too.
      expect(commandNames(before)).toContain('seed-insert');

      const records: PluginLoadRecord[] = [{ package: PKG, status: 'loaded', layer: 'base', manifestVersion: '1.0.0' }];
      await reloadBasePackages(
        {
          pluginRegistry,
          records,
          resolveEntry: () => '/fake/dist/index.js',
          importer: async () => ({ manifest: baseManifest('2.0.0', 'base-v2') }),
          cacheBust: () => '?v=2',
          invalidateAll: () => cache!.invalidateAll(),
          broadcast: () => {},
        },
        [PKG],
      );

      // The dependent context is rebuilt at once — no request — on the new pool.
      const after = await liveWhen(project, before, (ctx) => commandNames(ctx).includes('base-v2'));
      expect(commandNames(after)).not.toContain('base-v1');
      expect(commandNames(after)).toContain('seed-insert');
      const res = await request(app).get(`/api/projects/${project.id}/_meta/plugin-commands`).expect(200);
      const served = (res.body.commands as Array<{ name: string }>).map((c) => c.name);
      expect(served).toContain('base-v2');
      expect(served).not.toContain('base-v1');
    } finally {
      pluginRegistry.unregisterPlugin(PKG);
    }
  }, 90_000);

  it('[ac:ac-plugin-dodany-do-puli-workspace-u-jes] a plugin added to the workspace pool is active in every project on its rebuild with no config edit; after unregisterPlugin it leaves the offer and the active set of every project', async () => {
    // Two projects of one process, behind one cache. Neither config names the plugin.
    const PKG = '@c4s-fixture/pool-added';
    const { project: first } = setup();
    const secondCwd = path.join(home, `project-${++seq}`);
    fs.mkdirSync(secondCwd, { recursive: true });
    const second = bootstrapFixture(registry, workspace, secondCwd).project;
    workspace = registry.getWorkspace('default')!;
    const projects = [first, second];
    const configsBefore = projects.map((p) => fs.readFileSync(configPath(p.cwd), 'utf8'));

    const active = (ctx: ProjectContext): string[] => ctx.pluginHost.partition().plugins.active;
    const offered = (ctx: ProjectContext): string[] =>
      ctx.pluginHost.listContributions('frontend', 'offer').map((c) => c.plugin);

    const before = await Promise.all(projects.map((p) => cache!.get(p)));
    for (const ctx of before) {
      expect(active(ctx)).not.toContain(PKG);
      expect(commandNames(ctx)).not.toContain('pool-added-insert');
    }

    // Hot-reload of the pool composition: the package enters the base, the dependent contexts are invalidated.
    pluginRegistry.registerPlugin({
      name: PKG,
      version: '1.0.0',
      hostApiVersion: '^2.0.0',
      contributes: {
        commands: [{ name: 'pool-added-insert', trigger: 'pool-added', label: 'Insert pool-added', popoverKind: 'pool-added' }],
      },
    } as PluginManifest);
    try {
      cache!.invalidateAll();
      const added = await Promise.all(
        projects.map((p, i) => liveWhen(p, before[i]!, (ctx) => active(ctx).includes(PKG))),
      );
      for (const ctx of added) {
        expect(commandNames(ctx)).toContain('pool-added-insert');
        expect(ctx.pluginHost.partition().plugins.disabled).toEqual([]);
        expect(ctx.pluginHost.partition().plugins.unknown).toEqual([]);
      }
      // No config edit: both files are byte-identical, neither carries the name.
      projects.forEach((p, i) => {
        const now = fs.readFileSync(configPath(p.cwd), 'utf8');
        expect(now).toBe(configsBefore[i]);
        expect(now).not.toContain(PKG);
      });
      // What the editor reads, through the project's own route.
      const res = await request(app).get(`/api/projects/${first.id}/_meta/plugin-commands`).expect(200);
      expect((res.body.commands as Array<{ name: string }>).map((c) => c.name)).toContain('pool-added-insert');

      // Out of the pool again: every project rebuilt after it has it in neither set.
      pluginRegistry.unregisterPlugin(PKG);
      cache!.invalidateAll();
      const removed = await Promise.all(
        projects.map((p, i) => liveWhen(p, added[i]!, (ctx) => !active(ctx).includes(PKG))),
      );
      for (const ctx of removed) {
        expect(offered(ctx)).not.toContain(PKG);
        const plugins = ctx.pluginHost.partition().plugins;
        expect(plugins.filtered.map((f) => f.name)).not.toContain(PKG);
        expect(plugins.disabled).not.toContain(PKG);
        expect(commandNames(ctx)).not.toContain('pool-added-insert');
        expect(ctx.pluginHost.listContributions('commands', 'offer').map((c) => c.plugin)).not.toContain(PKG);
      }
    } finally {
      pluginRegistry.unregisterPlugin(PKG);
    }
  }, 120_000);
});
