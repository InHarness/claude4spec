import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { loadBuiltinEnvelopes } from '../../../src/server/core/plugin-host/loader.js';
import { FileWatchRuntime } from '../../../src/server/fs/watcher.js';
import { WsGateway } from '../../../src/server/ws/gateway.js';
import { ProjectContextCache } from '../../../src/server/workspace/context-cache.js';
import { projectDispatchMiddleware } from '../../../src/server/workspace/middleware.js';
import { buildProjectContext, type ProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import { errorHandler } from '../../../src/server/routes/errors.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * Criterion 13.3-05 — M29 `m29l10001` / M13 `m13l10sc`: N projects are N
 * independent text→index pairs; there is no shared entity index. Two projects
 * are ACTIVE at once in one process, each behind its own REAL
 * `buildProjectContext` (own slot db handle, own `EntityIndexerService`). An
 * entity written in project A never appears in B's `list_entities`, and the
 * other way round.
 */
describe('M29 — two active projects have disjoint entity indexes', () => {
  let home: string;
  let prevHome: string | undefined;
  let registry: WorkspaceRegistry;
  let workspace: WorkspaceRecord;
  let cache: ProjectContextCache;
  let app: express.Express;
  let httpServer: http.Server;
  let projectA: ProjectRecord;
  let projectB: ProjectRecord;

  const ENTITIES = path.join('.claude4spec', 'entities');

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m29-two-projects-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    workspace = registry.selectOrCreate({ name: 'default' });
    projectA = bootstrapFixture(registry, workspace, path.join(home, 'project-a')).project;
    projectB = bootstrapFixture(registry, registry.getWorkspace('default')!, path.join(home, 'project-b')).project;
    workspace = registry.getWorkspace('default')!;

    const pluginRegistry = new PluginRegistryImpl();
    const envelopeLoad = await loadBuiltinEnvelopes(pluginRegistry);
    httpServer = http.createServer();
    const gateway = new WsGateway(httpServer, () => true);
    const watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} } });
    const frontendBase = { workspacePackages: [], envelopes: [], resolveWorkspaceRoot: () => null };
    cache = new ProjectContextCache((project) =>
      buildProjectContext({
        registry,
        pluginRegistry,
        pluginRecords: envelopeLoad.records,
        frontendBase,
        workspace: registry.getWorkspace('default')!,
        projectId: project.id,
        cwd: project.cwd,
        gateway,
        watchRuntime,
        mode: 'prod',
      }),
    );
    app = express();
    app.use(express.json());
    app.use('/api/projects/:id', projectDispatchMiddleware(registry, workspace, cache));
    app.use('/api', errorHandler);
  }, 60_000);

  afterAll(async () => {
    await cache.disposeAll();
    httpServer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** The slugs `list_entities` of `ctx` answers for `type` — the agent's discovery read. */
  function listedSlugs(ctx: ProjectContext, type: string): string[] {
    const page = ctx.mcpSurfaceDeps('chat').reader.discovery.listEntities({ type, mode: 'items' });
    if (page.mode !== 'items') throw new Error('expected item mode');
    return page.items.map((row) => row.slug);
  }

  it('[section:m29l10001] [section:m13l10sc] each active project owns its own index db handle', async () => {
    const ctxA = await cache.get(projectA);
    const ctxB = await cache.get(projectB);
    expect(ctxA).not.toBe(ctxB);
    expect(ctxA.db).not.toBe(ctxB.db);
    expect(ctxA.db.handle).not.toBe(ctxB.db.handle);
    expect(ctxA.db.handle.open).toBe(true);
    expect(ctxB.db.handle.open).toBe(true);
    // Two physical index files, one per project slot.
    expect(path.resolve(ctxA.db.handle.name)).not.toBe(path.resolve(ctxB.db.handle.name));
  });

  it('[section:m29l10001] an entity written in project A does not appear in B\'s list_entities, and vice versa', async () => {
    const ctxA = await cache.get(projectA);
    const ctxB = await cache.get(projectB);

    const inA = await request(app).post(`/api/projects/${projectA.id}/acs`).send({ title: 'only in project A' });
    expect(inA.status).toBe(201);
    const slugA = inA.body.data.slug as string;
    expect(fs.existsSync(path.join(projectA.cwd, ENTITIES, 'ac', `${slugA}.json`))).toBe(true);
    expect(fs.existsSync(path.join(projectB.cwd, ENTITIES, 'ac', `${slugA}.json`))).toBe(false);

    // Both contexts stay active: the write lands in A's index only.
    expect(listedSlugs(ctxA, 'ac')).toContain(slugA);
    expect(listedSlugs(ctxB, 'ac')).not.toContain(slugA);
    expect((await request(app).get(`/api/projects/${projectB.id}/acs/${slugA}`)).status).toBe(404);

    const inB = await request(app).post(`/api/projects/${projectB.id}/acs`).send({ title: 'only in project B' });
    expect(inB.status).toBe(201);
    const slugB = inB.body.data.slug as string;

    expect(listedSlugs(ctxB, 'ac')).toContain(slugB);
    expect(listedSlugs(ctxB, 'ac')).not.toContain(slugA);
    expect(listedSlugs(ctxA, 'ac')).toContain(slugA);
    expect(listedSlugs(ctxA, 'ac')).not.toContain(slugB);

    // The contexts are the same instances that served the writes — no rebuild
    // in between hid a shared index.
    expect(await cache.get(projectA)).toBe(ctxA);
    expect(await cache.get(projectB)).toBe(ctxB);
  });

  it('[section:m29l10001] a full rebuild of one project indexes only its own files', async () => {
    const created = await request(app).post(`/api/projects/${projectA.id}/acs`).send({ title: 'still only in A' });
    expect(created.status).toBe(201);
    const slug = created.body.data.slug as string;
    const ctxA = await cache.get(projectA);

    // B is rebuilt from its own files while A stays active.
    await cache.retire(projectB.id);
    const ctxB = await cache.get(projectB);
    expect(listedSlugs(ctxB, 'ac')).not.toContain(slug);
    expect(listedSlugs(ctxA, 'ac')).toContain(slug);
    expect(ctxA.db.handle.open).toBe(true);
  });
});
