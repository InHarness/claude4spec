import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
 * 2.2.20 — M29 `m29mig001` (migration B) and M31 `m31ctx001`, through a REAL
 * `buildProjectContext`: the boot of a project with the subject `entities`
 * takes one of three branches — text in the `entities` root → no migration;
 * no text and a non-empty entity table → a one-time DB→text export into the
 * registry's `entities` root; text that differs from a non-empty table → a
 * `db.sqlite.pre-migration.bak` backup and a warning. A project without the
 * subject (codebase) with a non-empty legacy table does none of it.
 */
describe('M29 — boot on a new version: the entity migration runs only with the subject `entities`', () => {
  let home: string;
  let prevHome: string | undefined;
  let registry: WorkspaceRegistry;
  let httpServer: http.Server;
  let watchRuntime: FileWatchRuntime;
  let cache: ProjectContextCache;
  let app: express.Express;

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m29-boot-migration-'));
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
        projectWrites: 'allowed',
      }),
    );
    app = express();
    app.use(express.json());
    app.use('/api/projects/:id', projectDispatchMiddleware(registry, workspace, cache));
    app.use('/api', errorHandler);
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await cache.disposeAll();
    await watchRuntime.close();
    httpServer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  const capabilitiesOf = (slug: string) =>
    capabilityModelOf(typeItemsOf(HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug)!));

  /** The `entities` root dir of the project's registry — `undefined` without the subject. */
  const entitiesRootDirOf = (project: ProjectRecord, slug: string): string | undefined => {
    const capabilities = capabilitiesOf(slug);
    return new RootRegistry(userRootsFor(readConfig(project.cwd).roots, capabilities), { capabilities }).byKind(
      'entities',
    )[0]?.dir;
  };

  const slotOf = (project: ProjectRecord) => registry.slotDir(registry.getWorkspace('default')!, project.id);
  const backupOf = (project: ProjectRecord) => path.join(slotOf(project), 'db.sqlite.pre-migration.bak');

  /** A spec project (subject `entities`), `count` entities created through REST, its context released. */
  async function specProjectWithEntities(name: string, count: number) {
    const project = bootstrapFixture(registry, registry.getWorkspace('default')!, path.join(home, name)).project;
    const rootDir = entitiesRootDirOf(project, 'spec');
    expect(rootDir).toBeDefined();
    const acDir = path.join(project.cwd, rootDir!, 'ac');
    const slugs: string[] = [];
    for (let i = 0; i < count; i++) {
      const created = await request(app)
        .post(`/api/projects/${project.id}/acs`)
        .send({ title: `${name} holds ${i}` });
      expect(created.status).toBe(201);
      const slug = created.body.data.slug as string;
      expect(fs.existsSync(path.join(acDir, `${slug}.json`))).toBe(true);
      slugs.push(slug);
    }
    await (await cache.get(project)).bootSettled;
    await cache.retire(project.id);
    // The first boot of a fresh project had nothing to migrate.
    expect(fs.existsSync(backupOf(project))).toBe(false);
    return { project, acDir, slugs };
  }

  /** Builds the context again (the boot on a new version) and reports what the M29 boot logged. */
  async function reboot(project: ProjectRecord) {
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    const ctx = await cache.get(project);
    await ctx.bootSettled;
    const m29 = (spy: typeof log) =>
      spy.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith('[m29]'));
    const result = { ctx, logs: m29(log), warns: m29(warn) };
    log.mockRestore();
    warn.mockRestore();
    return result;
  }

  it('[ac:ac-boot-na-nowej-wersji-gdy-entitiesdir] [section:m29mig001] text in the `entities` root → the migration is skipped: no export, no backup, no warning', async () => {
    const { project, acDir, slugs } = await specProjectWithEntities('boot-skip', 1);
    const file = path.join(acDir, `${slugs[0]}.json`);
    const bytes = fs.readFileSync(file, 'utf8');

    const { ctx, logs, warns } = await reboot(project);
    try {
      expect(logs.filter((l) => l.includes('exporting'))).toEqual([]);
      expect(warns).toEqual([]);
      expect(fs.existsSync(backupOf(project))).toBe(false);
      expect(fs.readFileSync(file, 'utf8')).toBe(bytes);
      const rows = ctx.db.handle.prepare('SELECT slug FROM ac').all() as Array<{ slug: string }>;
      expect(rows.map((r) => r.slug)).toEqual(slugs);
    } finally {
      await cache.retire(project.id);
    }
  });

  it('[ac:ac-boot-na-nowej-wersji-gdy-entitiesdir] [section:m29mig001] no text and a non-empty entity table → a one-time DB→text export into the registry\'s `entities` root (db backed up first)', async () => {
    const { project, acDir, slugs } = await specProjectWithEntities('boot-export', 1);
    const rootDir = entitiesRootDirOf(project, 'spec')!;
    // The committed text is gone; the slot's index still holds the entity.
    const file = path.join(acDir, `${slugs[0]}.json`);
    fs.rmSync(file);
    fs.rmSync(path.join(project.cwd, rootDir, 'tags.json'), { force: true });
    expect(fs.existsSync(file)).toBe(false);

    const first = await reboot(project);
    await cache.retire(project.id);
    expect(first.logs).toEqual([`[m29] exporting 1 entities DB→text into ${rootDir} ...`]);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(backupOf(project))).toBe(true);

    // One-time: the next boot finds the text and exports nothing.
    const second = await reboot(project);
    await cache.retire(project.id);
    expect(second.logs.filter((l) => l.includes('exporting'))).toEqual([]);
    expect(second.warns).toEqual([]);
  });

  it('[ac:ac-boot-na-nowej-wersji-gdy-entitiesdir] [section:m29mig001] text that differs from a non-empty entity table → db.sqlite.pre-migration.bak and a warning; files win on rebuild', async () => {
    const { project, acDir, slugs } = await specProjectWithEntities('boot-divergent', 2);
    // A git pull dropped one entity file: text 1, table 2.
    fs.rmSync(path.join(acDir, `${slugs[1]}.json`));

    const { ctx, logs, warns } = await reboot(project);
    try {
      expect(logs.filter((l) => l.includes('exporting'))).toEqual([]);
      expect(warns).toEqual([
        '[m29] entity file count (1) != DB count (2); rebuilding from files (db backed up)',
      ]);
      expect(fs.existsSync(backupOf(project))).toBe(true);
      // Nothing exported back: the dropped file stays dropped; the index is rebuilt from the files.
      expect(fs.existsSync(path.join(acDir, `${slugs[1]}.json`))).toBe(false);
      const rows = ctx.db.handle.prepare('SELECT slug FROM ac').all() as Array<{ slug: string }>;
      expect(rows.map((r) => r.slug)).toContain(slugs[0]);
    } finally {
      await cache.retire(project.id);
    }
  });

  it('[ac:ac-boot-na-nowej-wersji-gdy-entitiesdir] [section:m31ctx001] contrast — a codebase project (no subject `entities`) with a non-empty legacy entity table neither exports, nor creates .claude4spec/entities, nor backs the db up', async () => {
    const project = bootstrapFixture(
      registry,
      registry.getWorkspace('default')!,
      path.join(home, 'boot-codebase'),
      undefined,
      'codebase',
    ).project;
    expect(entitiesRootDirOf(project, 'codebase')).toBeUndefined();
    const legacyDir = path.join(project.cwd, '.claude4spec', 'entities');

    // A legacy entity table with a row in the slot's database.
    const seeded = await cache.get(project);
    await seeded.bootSettled;
    const db = seeded.db.handle;
    const hasAc = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ac'`).get() !== undefined;
    if (!hasAc) db.prepare('CREATE TABLE ac (slug TEXT PRIMARY KEY, title TEXT)').run();
    // Fill `slug`, `title` and every NOT NULL column without a default, whatever the projection's shape.
    const columns = (
      db.prepare('PRAGMA table_info(ac)').all() as Array<{ name: string; type: string; notnull: number; dflt_value: unknown }>
    ).filter((c) => c.name === 'slug' || c.name === 'title' || (c.notnull === 1 && c.dflt_value === null));
    const valueOf = (c: { name: string; type: string }): string | number =>
      c.name === 'slug'
        ? 'legacy-ac'
        : c.name === 'title'
          ? 'A legacy entity'
          : /INT|REAL|NUM/i.test(c.type)
            ? 0
            : '2026-01-01T00:00:00.000Z';
    db.prepare(
      `INSERT INTO ac (${columns.map((c) => `"${c.name}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ).run(...columns.map(valueOf));
    expect((db.prepare('SELECT COUNT(*) AS n FROM ac').get() as { n: number }).n).toBeGreaterThan(0);
    await cache.retire(project.id);
    fs.rmSync(legacyDir, { recursive: true, force: true });
    expect(fs.existsSync(backupOf(project))).toBe(false);

    const { logs, warns } = await reboot(project);
    await cache.retire(project.id);
    expect(logs).toEqual([]);
    expect(warns).toEqual([]);
    expect(fs.existsSync(legacyDir)).toBe(false);
    expect(fs.existsSync(backupOf(project))).toBe(false);
  });
});
