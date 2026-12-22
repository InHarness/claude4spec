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
import { ProjectContextCache } from '../../../src/server/workspace/context-cache.js';
import { projectDispatchMiddleware } from '../../../src/server/workspace/middleware.js';
import { buildProjectContext, type ProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { WRITING_STYLE_NOT_SELECTED } from '../../../src/server/project-types/entries.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import { configPath, readConfig } from '../../../src/server/config.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * 2.2.26 (M13 `5yr06jez`, M58 `d4zumign`) — a Specification project whose style
 * plugin is rejected by the type's activation filter (`writingStyle` selects
 * none of its styles) keeps that plugin's entity files on disk. The context
 * build (its timestamp backfill and boot rebuild), the entity indexing and the
 * manual projection rebuild neither delete, move nor rewrite them; once the
 * style is selected, the next context has the type active and lists them.
 *
 * The plugin is the real built-in `c4s-plugin-layered-vertical-slices`: it
 * contributes the `layered-vertical-slices` style AND the `module-dependency`
 * type, so the filter takes the type with it.
 */
const TYPE = 'module-dependency';
const STYLE = 'layered-vertical-slices';
const ENTITIES_DIR = path.join('.claude4spec', 'entities');

describe('M13/M58 — entity files of a plugin rejected by the Specification filter stay on disk', () => {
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

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-filtered-files-'));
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

  function addProject(): ProjectRecord {
    const cwd = path.join(home, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    workspace = registry.getWorkspace('default')!;
    const project = bootstrapFixture(registry, workspace, cwd).project;
    workspace = registry.getWorkspace('default')!;
    return project;
  }

  function setWritingStyle(project: ProjectRecord, slug: string | null): void {
    const file = configPath(project.cwd);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    raw.writingStyle = slug;
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  }

  /** The server's composition: one cache, one dispatch, hooks wired as in `startServer`. */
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

  /** Bytes and mtime of every file under `<entities>/<type>/`. */
  function filesOf(project: ProjectRecord): Map<string, { bytes: string; mtimeMs: number }> {
    const dir = path.join(project.cwd, ENTITIES_DIR, TYPE);
    const out = new Map<string, { bytes: string; mtimeMs: number }>();
    if (!fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      out.set(name, { bytes: fs.readFileSync(abs, 'utf-8'), mtimeMs: fs.statSync(abs).mtimeMs });
    }
    return out;
  }

  function expectUntouched(
    before: Map<string, { bytes: string; mtimeMs: number }>,
    after: Map<string, { bytes: string; mtimeMs: number }>,
    step: string,
  ): void {
    expect([...after.keys()], `${step}: file set changed`).toEqual([...before.keys()]);
    for (const [name, file] of before) {
      expect(after.get(name)?.bytes, `${step}: ${name} rewritten while its plugin was filtered`).toBe(file.bytes);
      expect(after.get(name)?.mtimeMs, `${step}: ${name} touched while its plugin was filtered`).toBe(file.mtimeMs);
    }
  }

  it('[ac:ac-pliki-encji-pluginu-odrzuconego-filtr] [section:5yr06jez] [section:d4zumign] context build, indexing and rebuild leave the files of a filtered plugin as they are; selecting the style makes them active again', async () => {
    const plugin = pluginRegistry.listPluginRecords().find((r) => r.contributedTypes.includes(TYPE));
    expect(plugin, `no pool plugin contributes ${TYPE}`).toBeDefined();
    const project = addProject();
    const base = `/api/projects/${project.id}`;

    // 1. The style selected: the plugin is active, its entities are written the normal way.
    setWritingStyle(project, STYLE);
    let app = compose();
    const active = await cache!.get(project);
    await active.bootSettled;
    expect(active.pluginHost.isActive(TYPE)).toBe(true);
    const slugs: string[] = [];
    for (const [dependent, provider] of [
      ['M19', 'M13'],
      ['M13', 'M19'],
    ] as const) {
      const res = await request(app)
        .post(`${base}/module-dependencies`)
        .send({ dependent, provider, needs: 'Reads what the other one keeps.' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      slugs.push(res.body.data.slug as string);
    }
    await cache!.disposeAll();
    cache = undefined;

    // 2. The style deselected — the type filter now rejects the plugin. A file
    //    WITHOUT its timestamps is laid down too: the one shape the build's
    //    timestamp backfill would rewrite if it touched filtered types.
    setWritingStyle(project, null);
    expect(readConfig(project.cwd).writingStyle).toBeNull();
    const dir = path.join(project.cwd, ENTITIES_DIR, TYPE);
    const template = JSON.parse(fs.readFileSync(path.join(dir, `${slugs[0]}.json`), 'utf-8')) as Record<string, unknown>;
    const { createdAt: _c, updatedAt: _u, ...unstamped } = template;
    const legacy = 'm07-requires-m02';
    if ('slug' in unstamped) unstamped.slug = legacy;
    unstamped.dependent = 'M07';
    unstamped.provider = 'M02';
    unstamped.title = 'M07 wymaga od M02';
    fs.writeFileSync(path.join(dir, `${legacy}.json`), JSON.stringify(unstamped, null, 2) + '\n');

    const before = filesOf(project);
    expect([...before.keys()]).toEqual([...slugs, legacy].map((s) => `${s}.json`).sort());
    // Let a rewrite, should one happen, show in the mtime as well as in the bytes.
    await new Promise((r) => setTimeout(r, 20));

    // Context build: consolidate with the filter, backfill, boot indexAll.
    app = compose();
    const filtered = await cache!.get(project);
    await filtered.bootSettled;
    const part = filtered.pluginHost.partition();
    expect(part.plugins.filtered).toContainEqual({ name: plugin!.name, reason: WRITING_STYLE_NOT_SELECTED });
    expect(part.plugins.active).not.toContain(plugin!.name);
    expect(part.types.inactive).toContain(TYPE);
    expect(filtered.pluginHost.isActive(TYPE)).toBe(false);
    expectUntouched(before, filesOf(project), 'context build');

    // Not indexed nor served while filtered.
    const listedOff = await request(app).get(`${base}/entities/${TYPE}/list`);
    expect(listedOff.status).not.toBe(200);

    // The manual projection rebuild (M29 indexAll) — twice.
    for (let i = 0; i < 2; i++) {
      const rebuild = await request(app).post(`${base}/_meta/index-status/rebuild`).send({ projection: 'm29-entities' });
      expect(rebuild.status).toBe(200);
      expectUntouched(before, filesOf(project), `rebuild #${i + 1}`);
    }

    // 3. The style selected again (the settings save): the context rebuilds
    //    with the plugin active, and its files are listed.
    await request(app).patch(`${base}/config`).send({ writingStyle: STYLE }).expect(200);
    const reactivated = await rebuiltAfter(project, filtered);
    await reactivated.bootSettled;
    const partOn = reactivated.pluginHost.partition();
    expect(partOn.plugins.active).toContain(plugin!.name);
    expect(partOn.plugins.filtered.map((f) => f.name)).not.toContain(plugin!.name);
    expect(reactivated.pluginHost.isActive(TYPE)).toBe(true);
    expect([...filesOf(project).keys()]).toEqual([...before.keys()]);
    const listedOn = await request(app).get(`${base}/entities/${TYPE}/list`);
    expect(listedOn.status).toBe(200);
    const listed = (listedOn.body.items as Array<{ slug: string }>).map((i) => i.slug).sort();
    expect(listed).toEqual([...slugs, legacy].sort());
  }, 120_000);
});
