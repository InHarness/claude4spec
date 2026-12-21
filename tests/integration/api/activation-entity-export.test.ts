import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { loadBuiltinEnvelopes } from '../../../src/server/core/plugin-host/loader.js';
import { FileWatchRuntime } from '../../../src/server/fs/watcher.js';
import { WsGateway } from '../../../src/server/ws/gateway.js';
import { ProjectContextCache } from '../../../src/server/workspace/context-cache.js';
import { projectDispatchMiddleware } from '../../../src/server/workspace/middleware.js';
import { buildProjectContext } from '../../../src/server/workspace/project-context.js';
import { ProjectNeedsActivationError } from '../../../src/server/workspace/bootstrap.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import { errorHandler } from '../../../src/server/routes/errors.js';
import type { ProjectRecord } from '../../../src/server/workspace/types.js';
import { readConfig } from '../../../src/server/config.js';
import { RootRegistry } from '../../../src/server/roots/registry.js';
import { capabilityModelOf } from '../../../src/server/project-types/capabilities.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../src/server/project-types/entries.js';
import { typeItemsOf } from '../../../src/server/project-types/registry.js';
import { userRootsFor } from '../../../src/server/project-types/resolve.js';

/**
 * 2.2.20 — M29 `m29mig001` (migration B) and M01 `3kr80yfh` (step 8), through a
 * REAL `buildProjectContext`: activating a project with the subject `entities`
 * whose `entities` root directory is empty (activation mkdirs it, so "absent"
 * reads as "carries no text") while the slot's entity tables are non-empty
 * exports DB→text once — `<type>/<slug>.json` plus `tags.json`. The next
 * activation finds a non-empty directory and skips the export: the files keep
 * their bytes and their mtimes. The background build (`projectWrites: 'none'`)
 * never exports: the export is a write into the project, so it ends in
 * «needs activation» (`text-migration`) and leaves the directory empty.
 */
describe('M29 — activation with an empty `entities` root and non-empty entity tables exports DB→text once', () => {
  let home: string;
  let prevHome: string | undefined;
  let registry: WorkspaceRegistry;
  let httpServer: http.Server;
  let watchRuntime: FileWatchRuntime;
  let cache: ProjectContextCache;
  let app: express.Express;
  let build: (project: ProjectRecord, projectWrites: 'allowed' | 'none') => ReturnType<typeof buildProjectContext>;

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m29-activation-export-'));
    execFileSync('git', ['init', '-q'], { cwd: home });
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    const workspace = registry.selectOrCreate({ name: 'default' });

    const pluginRegistry = new PluginRegistryImpl();
    const envelopeLoad = await loadBuiltinEnvelopes(pluginRegistry);
    httpServer = http.createServer();
    const gateway = new WsGateway(httpServer, () => true);
    watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} } });
    const frontendBase = { workspacePackages: [], envelopes: [], resolveWorkspaceRoot: () => null };
    build = (project, projectWrites) =>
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
        projectWrites,
      });
    cache = new ProjectContextCache((project) => build(project, 'allowed'));
    app = express();
    app.use(express.json());
    app.use('/api/projects/:id', projectDispatchMiddleware(registry, workspace, cache));
    app.use('/api', errorHandler);
  }, 60_000);

  afterAll(async () => {
    await cache.disposeAll();
    await watchRuntime.close();
    httpServer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** The `entities` root dir of a `spec` project's registry (the subject `entities`). */
  const entitiesRootDirOf = (project: ProjectRecord): string => {
    const capabilities = capabilityModelOf(typeItemsOf(HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'spec')!));
    const dir = new RootRegistry(userRootsFor(readConfig(project.cwd).roots, capabilities), { capabilities }).byKind(
      'entities',
    )[0]?.dir;
    expect(dir).toBeDefined();
    return dir!;
  };

  /** Every file under `dir`, relative path → { bytes, mtimeMs }. */
  const snapshotFiles = (dir: string): Record<string, { bytes: string; mtimeMs: number }> => {
    const out: Record<string, { bytes: string; mtimeMs: number }> = {};
    const walk = (rel: string) => {
      for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(child);
        else {
          const abs = path.join(dir, child);
          out[child] = { bytes: fs.readFileSync(abs, 'utf8'), mtimeMs: fs.statSync(abs).mtimeMs };
        }
      }
    };
    walk('');
    return out;
  };

  /** Activates the project (a context build with writes) and reports what the M29 boot logged. */
  async function activate(project: ProjectRecord) {
    const log = vi.spyOn(console, 'log');
    try {
      const ctx = await cache.get(project);
      await ctx.bootSettled;
      const logs = log.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith('[m29]'));
      return { ctx, logs };
    } finally {
      log.mockRestore();
    }
  }

  it('[ac:ac-upgrade-projektu-sprzed-m29-entitiesdi] [section:m29mig001] [section:3kr80yfh] first activation exports <type>/<slug>.json + tags.json; the second one skips the export (same bytes, same mtimes); the background build ends in «needs activation»', async () => {
    const project = bootstrapFixture(registry, registry.getWorkspace('default')!, path.join(home, 'pre-m29')).project;
    const rootDir = entitiesRootDirOf(project);
    const rootAbs = path.join(project.cwd, rootDir);

    // Entities in the slot's tables, written through REST.
    const slugs: string[] = [];
    for (let i = 0; i < 2; i++) {
      const created = await request(app)
        .post(`/api/projects/${project.id}/acs`)
        .send({ title: `Pre-M29 entity ${i}` });
      expect(created.status).toBe(201);
      slugs.push(created.body.data.slug as string);
    }
    await (await cache.get(project)).bootSettled;
    await cache.retire(project.id);

    // A pre-M29 project: the `entities` root directory exists but is empty.
    for (const entry of fs.readdirSync(rootAbs)) fs.rmSync(path.join(rootAbs, entry), { recursive: true, force: true });
    expect(fs.readdirSync(rootAbs)).toEqual([]);

    // Background build: the export is a write into the project → «needs activation», nothing written.
    let refused: unknown;
    try {
      const ctx = await build(project, 'none');
      await ctx.dispose();
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(ProjectNeedsActivationError);
    expect((refused as ProjectNeedsActivationError).needs).toEqual(['text-migration']);
    expect(fs.readdirSync(rootAbs)).toEqual([]);

    // First activation: one-time DB→text export.
    const first = await activate(project);
    await cache.retire(project.id);
    expect(first.logs).toEqual([`[m29] exporting ${slugs.length} entities DB→text into ${rootDir} ...`]);
    const exported = snapshotFiles(rootAbs);
    expect(Object.keys(exported).sort()).toEqual([...slugs.map((s) => `ac/${s}.json`), 'tags.json'].sort());
    for (const slug of slugs) {
      expect(JSON.parse(exported[`ac/${slug}.json`]!.bytes)).toMatchObject({ slug });
    }

    // Second activation: the directory is not empty → the export is skipped; files untouched.
    const second = await activate(project);
    try {
      expect(second.logs.filter((l) => l.includes('exporting'))).toEqual([]);
      expect(snapshotFiles(rootAbs)).toEqual(exported);
      const rows = second.ctx.db.handle.prepare('SELECT slug FROM ac').all() as Array<{ slug: string }>;
      expect(rows.map((r) => r.slug).sort()).toEqual([...slugs].sort());
    } finally {
      await cache.retire(project.id);
    }
  }, 120_000);
});
