import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { buildProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import { errorHandler } from '../../../src/server/routes/errors.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';

/**
 * Criterion 13.3-06 — M29 `m29l10001`: dispose of a `ProjectContext` releases
 * the handle of its index db (it does not touch the file). Once dispose has
 * resolved — watchers unmounted, the entity indexer stopped, the boot passes
 * settled — nothing of the context reaches the file any more, so the db file
 * and its `-wal`/`-shm` siblings can be deleted while the process runs, and
 * stay deleted.
 */
describe('M29 — ProjectContext dispose closes the index db handle', () => {
  let home: string;
  let prevHome: string | undefined;
  let registry: WorkspaceRegistry;
  let workspace: WorkspaceRecord;
  let cache: ProjectContextCache;
  let app: express.Express;
  let httpServer: http.Server;
  let project: ProjectRecord;

  const ENTITIES = path.join('.claude4spec', 'entities');

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m29-dispose-db-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    workspace = registry.selectOrCreate({ name: 'default' });
    project = bootstrapFixture(registry, workspace, path.join(home, 'project')).project;
    workspace = registry.getWorkspace('default')!;

    const pluginRegistry = new PluginRegistryImpl();
    const envelopeLoad = await loadBuiltinEnvelopes(pluginRegistry);
    httpServer = http.createServer();
    const gateway = new WsGateway(httpServer, () => true);
    const watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} } });
    const frontendBase = { workspacePackages: [], envelopes: [], resolveWorkspaceRoot: () => null };
    cache = new ProjectContextCache((p) =>
      buildProjectContext({
        registry,
        pluginRegistry,
        pluginRecords: envelopeLoad.records,
        frontendBase,
        workspace: registry.getWorkspace('default')!,
        projectId: p.id,
        cwd: p.cwd,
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

  it('[section:m29l10001] after dispose the index db file and its -wal/-shm are deleted without error and never touched again', async () => {
    const ctx = await cache.get(project);
    // A write through the index, so the WAL carries content when the handle goes.
    const created = await request(app).post(`/api/projects/${project.id}/acs`).send({ title: 'indexed before dispose' });
    expect(created.status).toBe(201);
    const slug = created.body.data.slug as string;

    const dbFile = path.resolve(ctx.db.handle.name);
    expect(fs.existsSync(dbFile)).toBe(true);
    expect(ctx.db.handle.open).toBe(true);

    const errors: string[] = [];
    const record = (...args: unknown[]) => {
      errors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
    };
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(record);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(record);
    try {
      // The purge path: awaits the context's dispose.
      await cache.retire(project.id);
      expect(ctx.db.handle.open).toBe(false);

      const files = [dbFile, `${dbFile}-wal`, `${dbFile}-shm`];
      for (const f of files) {
        expect(() => fs.rmSync(f, { force: true })).not.toThrow();
        expect(fs.existsSync(f)).toBe(false);
      }

      // A change under the entities root after dispose: no watcher, no indexer
      // of the disposed context reacts and reopens or rewrites the db.
      const entityFile = path.join(project.cwd, ENTITIES, 'ac', `${slug}.json`);
      expect(fs.existsSync(entityFile)).toBe(true);
      fs.writeFileSync(entityFile, fs.readFileSync(entityFile, 'utf8'));
      await new Promise((resolve) => setTimeout(resolve, 500));

      for (const f of files) expect(fs.existsSync(f)).toBe(false);
      expect(errors.filter((m) => /not open|closed|SQLITE/i.test(m))).toEqual([]);
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
