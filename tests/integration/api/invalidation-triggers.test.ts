import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { ProjectContextCache, type ProjectBuildStateChange } from '../../../src/server/workspace/context-cache.js';
import { projectDispatchMiddleware } from '../../../src/server/workspace/middleware.js';
import { buildProjectContext, type ProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import { builtinRoot, configPath, readConfig } from '../../../src/server/config.js';
import type { ActiveAdapter } from '../../../src/server/routes/agent-turn.js';
import type { PluginManifest } from '../../../src/shared/plugin-host/manifest.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * 2.1.60 — the invalidation triggers (M13 `m13actv0` / `mbladez6`, M33
 * `m33trst0`) on a REAL `ProjectContext`: the build the server runs
 * (`buildProjectContext`), behind the cache and the `/api/projects/:id`
 * dispatch `startServer` mounts, with the context's invalidation hook wired to
 * `cache.invalidate` exactly as there. Each trigger rebuilds the context at
 * once — the tests send no request after the trigger and wait for the new
 * context — inside the same process.
 */
describe('M13/M33 — invalidation triggers rebuild the context at once', () => {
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
  let app: express.Express;
  let seq = 0;
  const OWN_RESOURCES = '@c4s-fixture/own-resources';
  /** Two base plugins whose only contribution is one writing style each — the Specification's filter reads them. */
  const STYLE_A = { plugin: '@c4s-fixture/style-a', slug: 'invalidation-style-a' };
  const STYLE_B = { plugin: '@c4s-fixture/style-b', slug: 'invalidation-style-b' };
  const baseOnUnregister = vi.fn();

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-invalidation-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    registry.selectOrCreate({ name: 'default' });
    pluginRegistry = new PluginRegistryImpl();
    pluginRecords = (await loadBuiltinEnvelopes(pluginRegistry)).records;
    // A base package holding resources of its own: its `onUnregister` belongs to
    // the pool's composition (axis B), never to a context's lifecycle.
    pluginRegistry.registerPlugin({
      name: OWN_RESOURCES,
      version: '1.0.0',
      hostApiVersion: '^2.0.0',
      onUnregister: baseOnUnregister,
      contributes: {
        commands: [{ name: 'own-resources-insert', trigger: 'own', label: 'Insert own', popoverKind: 'own' }],
      },
    } as PluginManifest);
    for (const s of [STYLE_A, STYLE_B]) {
      pluginRegistry.registerPlugin({
        name: s.plugin,
        version: '1.0.0',
        hostApiVersion: '^2.0.0',
        contributes: {
          writingStyles: [{ slug: s.slug, title: s.slug, description: `${s.slug} style`, language: 'en', content: `# ${s.slug}` }],
        },
      } as PluginManifest);
    }
    httpServer = http.createServer();
    gateway = new WsGateway(httpServer, () => true);
    watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} } });
  }, 60_000);

  afterEach(async () => {
    await cache?.disposeAll();
    cache = undefined;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await watchRuntime.close();
    await gateway.close();
    httpServer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** A fresh project and the server's composition around it: cache + dispatch, hooks wired as in `startServer`. */
  function setup(prepare?: (cwd: string) => void): ProjectRecord {
    const cwd = path.join(home, `project-${++seq}`);
    fs.mkdirSync(cwd, { recursive: true });
    prepare?.(cwd);
    workspace = registry.getWorkspace('default')!;
    const project = bootstrapFixture(registry, workspace, cwd).project;
    workspace = registry.getWorkspace('default')!;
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
    return project;
  }

  /** The project's next context — waited for WITHOUT sending a request. */
  async function rebuiltAfter(project: ProjectRecord, previous: ProjectContext): Promise<ProjectContext> {
    await vi.waitFor(
      () => {
        const live = cache!.getLive(project.id);
        expect(live).not.toBeNull();
        expect(live).not.toBe(previous);
      },
      { timeout: 30_000, interval: 25 },
    );
    return cache!.getLive(project.id)!;
  }

  /** A type to switch off: `diagram` (the prebuilt envelope's type, nothing depends on it) when active. */
  function typeToDrop(active: string[]): string {
    return active.includes('diagram') ? 'diagram' : active[active.length - 1]!;
  }

  /**
   * 2.2.26 (M13 `m13actv0`): activation is per plugin — the plugin contributing
   * the type to drop, and the active types it takes with it when disabled.
   */
  function pluginToDisable(active: string[]): { name: string; types: string[] } {
    const type = typeToDrop(active);
    const record = pluginRegistry.listPluginRecords().find((r) => r.contributedTypes.includes(type))!;
    return { name: record.name, types: record.contributedTypes.filter((t) => active.includes(t)) };
  }

  it('[ac:ac-aktywacja-bez-restartu-procesu-zmiana] [ac:ac-zmiana-pol-per-projekt-rebuildujacych-ko] [section:m13actv0] [section:mbladez6] PATCH /api/config { disabledPlugins } rebuilds the ProjectContext with the new set of types at once — no request after the save, the same process', async () => {
    const project = setup();
    const base = `/api/projects/${project.id}`;
    const before = await cache!.get(project);
    const active = before.pluginHost.partition().types.active;
    expect(active.length).toBeGreaterThan(1);
    const dropped = typeToDrop(active);
    const plugin = pluginToDisable(active);
    const states: ProjectBuildStateChange[] = [];
    cache!.onStateChange((change) => states.push(change));

    const res = await request(app).patch(`${base}/config`).send({ disabledPlugins: [plugin.name] });
    expect(res.status).toBe(200);
    // The file is written: the activation is the config's.
    expect(readConfig(project.cwd).disabledPlugins).toEqual([plugin.name]);

    // The rebuild started from the invalidation itself — no request was sent.
    const after = await rebuiltAfter(project, before);
    expect(states.map((s) => s.state)).toEqual(['queued', 'building', 'ready']);
    // `consolidate` + `mountBackend` with the new set: the type is inactive now.
    const partition = after.pluginHost.partition();
    expect(partition.types.active).not.toContain(dropped);
    expect(partition.types.inactive).toContain(dropped);
    expect(partition.plugins.disabled).toEqual([plugin.name]);
    expect(partition.types.active).toEqual(active.filter((t) => !plugin.types.includes(t)));
    // 2.2.26 (M13 `h1rio2i1`, `yhb005so`): the plugin partition is computed anew —
    // the disabled plugin leaves the active plugins, every other active plugin stays.
    const pluginsBefore = before.pluginHost.partition().plugins;
    expect(pluginsBefore.active).toContain(plugin.name);
    expect(pluginsBefore.disabled).toEqual([]);
    expect(partition.plugins.active).not.toContain(plugin.name);
    expect(partition.plugins.active).toEqual(pluginsBefore.active.filter((n) => n !== plugin.name));
    // The disabled plugin contributes nothing in any slot of the new context.
    expect(after.pluginHost.listContributions('commands').map((c) => c.plugin)).not.toContain(plugin.name);
    expect(after.pluginHost.listContributions('entities').map((c) => c.plugin)).not.toContain(plugin.name);
    // M13 `7usv5daw`: the backend is remounted for the active plugins only — the
    // mounted modules are the old context's minus the disabled plugin's types,
    // read from the module registry itself, not from `partition()`.
    const mountedBefore = before.pluginHost.listEntities().map((m) => m.type);
    expect(mountedBefore).toEqual(expect.arrayContaining(plugin.types));
    expect(after.pluginHost.listEntities().map((m) => m.type)).toEqual(
      mountedBefore.filter((t) => !plugin.types.includes(t)),
    );
    for (const t of plugin.types) expect(after.pluginHost.getEntity(t)).toBeNull();
    // The MCP layer of the remount: the plugin servers are the old context's
    // minus those of the disabled plugin's types (`${type}-tools`, registered only
    // for a module with an `mcpServer` slot); every other plugin server is mounted again.
    const serversBefore = [...before.pluginHost.pluginServerLayers!().keys()];
    const droppedServers = serversBefore.filter((n) => plugin.types.some((t) => n === `${t}-tools`));
    const serversAfter = [...after.pluginHost.pluginServerLayers!().keys()];
    for (const n of droppedServers) expect(serversAfter).not.toContain(n);
    expect([...serversAfter].sort()).toEqual(serversBefore.filter((n) => !droppedServers.includes(n)).sort());
    // The old context keeps the set it was built on.
    expect(before.pluginHost.partition().plugins.active).toEqual(pluginsBefore.active);
    // Served by the same process, through the same dispatch.
    const meta = await request(app).get(`${base}/_meta/entities`);
    expect(meta.status).toBe(200);
    expect(meta.body.types.active).not.toContain(dropped);
    expect(meta.body.types.inactive).toContain(dropped);
    expect(meta.body.plugins.disabled).toEqual([plugin.name]);
    expect(meta.body.plugins.active).not.toContain(plugin.name);
  }, 90_000);

  it('[ac:ac-zmiana-writingstyle-na-styl-innego-pl] [section:h1rio2i1] [section:kkrparjf] PATCH /api/config { writingStyle } A→B rebuilds the context at once: the previous style\'s plugin is filtered, the new style\'s plugin active', async () => {
    const project = setup();
    const base = `/api/projects/${project.id}`;
    const initial = await cache!.get(project);
    const filteredNames = (ctx: ProjectContext) => ctx.pluginHost.partition().plugins.filtered.map((f) => f.name);
    // No style selected: both style plugins are in the offer, rejected by the filter.
    expect(filteredNames(initial)).toEqual(expect.arrayContaining([STYLE_A.plugin, STYLE_B.plugin]));

    // Select A — the filter key invalidates the context; the rebuild activates A.
    await request(app).patch(`${base}/config`).send({ writingStyle: STYLE_A.slug }).expect(200);
    expect(readConfig(project.cwd).writingStyle).toBe(STYLE_A.slug);
    const onA = await rebuiltAfter(project, initial);
    expect(onA.pluginHost.partition().plugins.active).toContain(STYLE_A.plugin);
    expect(filteredNames(onA)).toContain(STYLE_B.plugin);
    expect(filteredNames(onA)).not.toContain(STYLE_A.plugin);

    // A → B: from the rebuild on, A is filtered with the filter's reason and B active.
    const states: ProjectBuildStateChange[] = [];
    cache!.onStateChange((change) => states.push(change));
    await request(app).patch(`${base}/config`).send({ writingStyle: STYLE_B.slug }).expect(200);
    expect(readConfig(project.cwd).writingStyle).toBe(STYLE_B.slug);
    const onB = await rebuiltAfter(project, onA);
    expect(states.map((s) => s.state)).toEqual(['queued', 'building', 'ready']);
    const partition = onB.pluginHost.partition();
    expect(partition.plugins.active).toContain(STYLE_B.plugin);
    expect(partition.plugins.active).not.toContain(STYLE_A.plugin);
    expect(partition.plugins.filtered).toContainEqual({ name: STYLE_A.plugin, reason: 'Writing style not selected' });
    expect(partition.plugins.filtered.map((f) => f.name)).not.toContain(STYLE_B.plugin);
    const styleOwners = onB.pluginHost.listContributions('writingStyles').map((c) => c.plugin);
    expect(styleOwners).toContain(STYLE_B.plugin);
    expect(styleOwners).not.toContain(STYLE_A.plugin);
    // The context from before the change keeps the set it was built on.
    expect(onA.pluginHost.partition().plugins.active).toContain(STYLE_A.plugin);
    // Served by the same process, through the same dispatch.
    const meta = await request(app).get(`${base}/_meta/entities`);
    expect(meta.status).toBe(200);
    expect(meta.body.plugins.active).toContain(STYLE_B.plugin);
    expect(meta.body.plugins.active).not.toContain(STYLE_A.plugin);
  }, 90_000);

  it('[ac:ac-tura-w-locie-w-chwili-zmiany-config-e] [section:m13actv0] [section:h1rio2i1] [section:x09lvb44] [section:xocjjal4] a turn in flight when config.disabledPlugins changes ends on the context from before the change — its host, partition and contributions — while the next turn gets the rebuilt context; the old context is released once the turn ends', async () => {
    const project = setup();
    const before = await cache!.get(project);
    const active = before.pluginHost.partition().types.active;
    const dropped = typeToDrop(active);
    const plugin = pluginToDisable(active);
    const dispose = vi.spyOn(before, 'dispose');
    // A turn in flight holds the context it captured (the turn registry is the
    // one `hasInFlightTurn` reads) — and, through it, the host the turn reads.
    before.activeAdapters.set('turn-in-flight', {} as ActiveAdapter);
    expect(before.hasInFlightTurn()).toBe(true);
    const turnHost = before.pluginHost;
    const partitionBefore = turnHost.partition();
    expect(partitionBefore.plugins.active).toContain(plugin.name);
    const owners = (slot: 'commands' | 'entities') => turnHost.listContributions(slot).map((c) => c.plugin);
    const entityOwnersBefore = owners('entities');
    const commandOwnersBefore = owners('commands');
    expect(entityOwnersBefore).toContain(plugin.name);
    const mountedBefore = turnHost.listEntities().map((m) => m.type);

    await request(app)
      .patch(`/api/projects/${project.id}/config`)
      .send({ disabledPlugins: [plugin.name] })
      .expect(200);
    const after = await rebuiltAfter(project, before);

    // The new context has the new set; the turn's context still has the old one
    // and is not released under the turn.
    expect(after.pluginHost.partition().types.active).not.toContain(dropped);
    expect(before.pluginHost.partition().types.active).toContain(dropped);
    expect(before.pluginHost.partition().types.active).toEqual(active);
    expect(dispose).not.toHaveBeenCalled();
    // The turn keeps its host: the same object, the partition it was built on
    // (the disabled plugin still active there, nothing disabled), the same
    // contributions and the same mounted modules.
    expect(before.pluginHost).toBe(turnHost);
    expect(after.pluginHost).not.toBe(turnHost);
    expect(turnHost.partition()).toEqual(partitionBefore);
    expect(turnHost.partition().plugins.disabled).toEqual([]);
    expect(owners('entities')).toEqual(entityOwnersBefore);
    expect(owners('commands')).toEqual(commandOwnersBefore);
    expect(turnHost.listEntities().map((m) => m.type)).toEqual(mountedBefore);
    for (const t of plugin.types) expect(turnHost.getEntity(t)).not.toBeNull();
    // The rebuilt context has the new partition and no contribution of the plugin.
    expect(after.pluginHost.partition().plugins.disabled).toEqual([plugin.name]);
    expect(after.pluginHost.partition().plugins.active).not.toContain(plugin.name);
    expect(after.pluginHost.listContributions('entities').map((c) => c.plugin)).not.toContain(plugin.name);
    for (const t of plugin.types) expect(after.pluginHost.getEntity(t)).toBeNull();

    // The next turn, started while the old one is still in flight, gets the
    // rebuilt context — through the cache and through the dispatch.
    expect(await cache!.get(project)).toBe(after);
    const meta = await request(app).get(`/api/projects/${project.id}/_meta/entities`);
    expect(meta.status).toBe(200);
    expect(meta.body.plugins.disabled).toEqual([plugin.name]);
    expect(meta.body.types.active).not.toContain(dropped);
    expect(dispose).not.toHaveBeenCalled();

    // The turn ends (its `finally` → `onTurnFinished`): the old context goes.
    before.activeAdapters.delete('turn-in-flight');
    cache!.reapIdle();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(cache!.getLive(project.id)).toBe(after);
  }, 90_000);

  it('[ac:ac-tura-w-locie-w-chwili-zmiany-klucza-c] [section:x09lvb44] [section:fx7bhlre] [section:0ws3sjd4] [section:d4zumign] a turn in flight when the type-filter key writingStyle changes (Specification) ends on the context from before the change — the old active plugins — while the next turn gets the rebuilt context; the old context is released once the turn ends', async () => {
    const project = setup();
    const base = `/api/projects/${project.id}`;
    const initial = await cache!.get(project);
    // Select style A first: the context the turn will hold has A active, B filtered.
    await request(app).patch(`${base}/config`).send({ writingStyle: STYLE_A.slug }).expect(200);
    const onA = await rebuiltAfter(project, initial);
    const dispose = vi.spyOn(onA, 'dispose');
    // A turn in flight holds the context it captured — and, through it, the host.
    onA.activeAdapters.set('turn-in-flight', {} as ActiveAdapter);
    expect(onA.hasInFlightTurn()).toBe(true);
    const turnHost = onA.pluginHost;
    const partitionBefore = turnHost.partition();
    expect(partitionBefore.plugins.active).toContain(STYLE_A.plugin);
    expect(partitionBefore.plugins.filtered.map((f) => f.name)).toContain(STYLE_B.plugin);
    const styleOwners = (ctx: ProjectContext) =>
      ctx.pluginHost.listContributions('writingStyles').map((c) => c.plugin);
    const styleOwnersBefore = styleOwners(onA);
    expect(styleOwnersBefore).toContain(STYLE_A.plugin);
    expect(styleOwnersBefore).not.toContain(STYLE_B.plugin);

    // The filter key changes during the turn: A → B.
    await request(app).patch(`${base}/config`).send({ writingStyle: STYLE_B.slug }).expect(200);
    expect(readConfig(project.cwd).writingStyle).toBe(STYLE_B.slug);
    const onB = await rebuiltAfter(project, onA);

    // The turn ends on the pre-change context: same host, same partition (A
    // active, B filtered), same writing-style contributions; it is not released.
    expect(dispose).not.toHaveBeenCalled();
    expect(onA.pluginHost).toBe(turnHost);
    expect(onB.pluginHost).not.toBe(turnHost);
    expect(turnHost.partition()).toEqual(partitionBefore);
    expect(turnHost.partition().plugins.active).toContain(STYLE_A.plugin);
    expect(turnHost.partition().plugins.active).not.toContain(STYLE_B.plugin);
    expect(styleOwners(onA)).toEqual(styleOwnersBefore);
    // The rebuilt context runs activation on the new value.
    const partition = onB.pluginHost.partition();
    expect(partition.plugins.active).toContain(STYLE_B.plugin);
    expect(partition.plugins.filtered).toContainEqual({ name: STYLE_A.plugin, reason: 'Writing style not selected' });
    expect(styleOwners(onB)).toContain(STYLE_B.plugin);
    expect(styleOwners(onB)).not.toContain(STYLE_A.plugin);

    // The next turn, started while the old one is still in flight, gets the
    // rebuilt context — through the cache and through the dispatch.
    expect(await cache!.get(project)).toBe(onB);
    const meta = await request(app).get(`${base}/_meta/entities`);
    expect(meta.status).toBe(200);
    expect(meta.body.plugins.active).toContain(STYLE_B.plugin);
    expect(meta.body.plugins.active).not.toContain(STYLE_A.plugin);
    expect(dispose).not.toHaveBeenCalled();

    // The turn ends (its `finally` → `onTurnFinished`): the old context goes.
    onA.activeAdapters.delete('turn-in-flight');
    cache!.reapIdle();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(cache!.getLive(project.id)).toBe(onB);
  }, 90_000);

  it('[section:m13plenv] the dispose of a ProjectContext (its invalidation and release) does not call a base plugin\'s onUnregister — the host releases the context, the pool keeps the plugin', async () => {
    const project = setup();
    const before = await cache!.get(project);
    const active = before.pluginHost.partition().types.active;
    const dispose = vi.spyOn(before, 'dispose');

    await request(app)
      .patch(`/api/projects/${project.id}/config`)
      .send({ disabledPlugins: [pluginToDisable(active).name] })
      .expect(200);
    const after = await rebuiltAfter(project, before);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
    await dispose.mock.results[0]!.value;

    expect(baseOnUnregister).not.toHaveBeenCalled();
    expect(pluginRegistry.listPluginRecords().map((r) => r.name)).toContain(OWN_RESOURCES);
    expect(after.pluginHost.listContributions('commands').map((c) => c.contribution.name)).toContain(
      'own-resources-insert',
    );
  }, 90_000);

  it('[ac:ac-user-edytuje-config-json-przy-uruchomi] a hand edit of config.json while the server runs does not rebuild the ProjectContext', async () => {
    const project = setup();
    const ctx = await cache!.get(project);
    await ctx.bootSettled;
    const active = ctx.pluginHost.partition().types.active;
    const dropped = typeToDrop(active);
    const states: ProjectBuildStateChange[] = [];
    cache!.onStateChange((change) => states.push(change));
    const broadcast = vi.spyOn(gateway, 'broadcast');
    // Let the watch providers of the context finish their first listing.
    await new Promise((r) => setTimeout(r, 200));

    // The hand edit: the same field the settings save writes, outside the app.
    const file = configPath(project.cwd);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    raw.disabledPlugins = [pluginToDisable(active).name];
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));
    // Then a watched change, written AFTER the edit: once the watcher has
    // delivered it, it has had every chance to deliver the config edit too.
    const pagesDir = path.join(project.cwd, builtinRoot(readConfig(project.cwd).roots).dir);
    fs.writeFileSync(path.join(pagesDir, 'probe-after-config-edit.md'), '# Probe\n');
    await vi.waitFor(
      () =>
        expect(broadcast).toHaveBeenCalledWith(
          project.id,
          expect.objectContaining({ kind: 'file:changed', path: 'probe-after-config-edit.md' }),
        ),
      { timeout: 15_000, interval: 25 },
    );

    // No invalidation, no rebuild: the same context, with the set it was built on.
    expect(states).toEqual([]);
    expect(cache!.getLive(project.id)).toBe(ctx);
    expect(ctx.pluginHost.partition().types.active).toEqual(active);
    const meta = await request(app).get(`/api/projects/${project.id}/_meta/entities`);
    expect(meta.body.types.active).toContain(dropped);
    expect(broadcast).not.toHaveBeenCalledWith(project.id, expect.objectContaining({ kind: 'project:disposed' }));
  }, 90_000);

  it('[section:m33trst0] setProjectTrust in the server process (the trust-prompt answer) rebuilds the context at once — with the overlay after a grant, without it after a revoke', async () => {
    const project = setup((cwd) => {
      const dir = path.join(cwd, '.claude4spec', 'plugins', 'local-cmd');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({ name: '@local/cmd', version: '1.0.0', type: 'module', main: 'index.js' }),
      );
      fs.writeFileSync(
        path.join(dir, 'index.js'),
        `export const manifest = ${JSON.stringify({
          name: '@local/cmd',
          version: '1.0.0',
          hostApiVersion: '^2.0.0',
          contributes: {
            commands: [{ name: 'local-insert', trigger: 'loc', label: 'Insert local', popoverKind: 'loc' }],
          },
        })};\n`,
      );
    });
    const base = `/api/projects/${project.id}`;
    const overlayRecord = (ctx: ProjectContext) => ctx.overlayRecords?.find((r) => r.package === 'local-cmd');

    const untrusted = await cache!.get(project);
    expect(overlayRecord(untrusted)).toMatchObject({ code: 'PLUGIN_PROJECT_UNTRUSTED', trust: 'untrusted' });

    // Grant: the answer persists the flag and the context rebuilds with the overlay.
    await request(app).post(`${base}/trust-plugins`).send({ trust: true }).expect(200);
    expect(registry.getProjectTrust(registry.getWorkspace('default')!, project.id)).toBe(true);
    const trusted = await rebuiltAfter(project, untrusted);
    expect(overlayRecord(trusted)).toMatchObject({ status: 'loaded', layer: 'overlay' });
    const commands = await request(app).get(`${base}/_meta/plugin-commands`);
    expect((commands.body.commands as Array<{ name: string }>).map((c) => c.name)).toContain('local-insert');

    // Revoke: rebuilt again at once, on the base alone.
    await request(app).post(`${base}/trust-plugins`).send({ trust: false }).expect(200);
    const revoked = await rebuiltAfter(project, trusted);
    expect(overlayRecord(revoked)).toMatchObject({ code: 'PLUGIN_PROJECT_UNTRUSTED' });
    expect(revoked.pluginHost.listContributions('commands').map((c) => c.contribution.name)).not.toContain(
      'local-insert',
    );
  }, 90_000);
});
