import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { workspaceRouter } from '../../../src/server/workspace/routes.js';
import { errorHandler } from '../../../src/server/routes/errors.js';
import { resolveSpaRoute } from '../../../src/server/workspace/spa-route.js';
import type { ProjectContextCache } from '../../../src/server/workspace/context-cache.js';
import type { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import type { ProjectRecord, WorkspaceRecord } from '../../../src/server/workspace/types.js';
import type { Root } from '../../../src/shared/types.js';
import { RootRegistry } from '../../../src/server/roots/registry.js';
import { capabilityModelOf } from '../../../src/server/project-types/capabilities.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../src/server/project-types/entries.js';
import { typeItemsOf } from '../../../src/server/project-types/registry.js';
import { userRootsFor } from '../../../src/server/project-types/resolve.js';

/**
 * The directories of a project's registry roots: the root registry built with
 * the project type's Capability Model (its subjects), not `SYSTEM_ROOTS`.
 */
function registryRootDirs(slug: string, userRoots: Root[]): string[] {
  const capabilities = capabilityModelOf(typeItemsOf(HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug)!));
  return new RootRegistry(userRootsFor(userRoots, capabilities), { capabilities })
    .list()
    .map((r) => path.normalize(r.dir))
    .filter((d) => d !== '.');
}

/**
 * 0.2.106 (M49 / M31) — the workspace registry routes, outside `/api/projects/:id`.
 *
 * `POST /api/workspace/projects` answers `AddProjectResponse = { projectId }`,
 * and a directory that cannot become a project is the caller's typo — a
 * `400 VALIDATION` rendered inline in the modal, never created on their behalf
 * and never a 500. `DELETE` failures leave as the `{ error }` envelope instead of
 * an unhandled rejection.
 */
describe('workspace project registration routes', () => {
  let tmp: string;
  let activated: string[];
  let activate: (cwd: string) => Promise<ProjectRecord>;
  let retire: (id: string) => Promise<void>;

  const workspace = { name: 'default', projects: [] as ProjectRecord[] } as unknown as WorkspaceRecord;

  let registry: WorkspaceRegistry;

  function app(): express.Express {
    registry = {
      getWorkspace: () => workspace,
      getProject: (_ws: WorkspaceRecord, id: string) => workspace.projects.find((p) => p.id === id) ?? null,
      removeProject: (_ws: WorkspaceRecord, id: string) => {
        workspace.projects = workspace.projects.filter((p) => p.id !== id);
        return true;
      },
      slotDir: () => path.join(tmp, 'slot'),
    } as unknown as WorkspaceRegistry;
    const cache = {
      readStates: () => new Map(),
      enqueue: () => {},
      getLive: () => null,
      retire: (id: string) => retire(id),
      remove: () => {},
    } as unknown as ProjectContextCache;
    const a = express();
    a.use(express.json());
    a.use('/api', workspaceRouter({ registry, workspace, cache, mode: 'prod', activateProject: (cwd) => activate(cwd) }));
    // Mounted by `startServer` after every `/api` router (M49 owns the envelope).
    a.use('/api', errorHandler);
    return a;
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-ws-routes-'));
    // 2.1.111: the route refuses a directory outside any git repository.
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    activated = [];
    activate = async (cwd) => {
      activated.push(cwd);
      return { id: 'proj-1', cwd, name: path.basename(cwd) } as ProjectRecord;
    };
    retire = async () => {};
    workspace.projects = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('answers 201 with `{ projectId }` for an existing directory', async () => {
    const res = await request(app()).post('/api/workspace/projects').send({ cwd: tmp });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ projectId: 'proj-1' });
    expect(activated).toEqual([tmp]);
  });

  it('refuses a directory that does not exist with 400 VALIDATION — and does not create it', async () => {
    const missing = path.join(tmp, 'nope', 'deeper');
    const res = await request(app()).post('/api/workspace/projects').send({ cwd: missing });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
    expect(fs.existsSync(missing)).toBe(false);
    expect(activated).toEqual([]);
  });

  it('refuses a path that is a file, not a directory', async () => {
    const file = path.join(tmp, 'a-file.txt');
    fs.writeFileSync(file, 'x');
    const res = await request(app()).post('/api/workspace/projects').send({ cwd: file });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('maps a permission failure during activation to 400 VALIDATION, not 500', async () => {
    activate = async () => {
      throw Object.assign(new Error(`EACCES: permission denied, mkdir '${tmp}/.claude4spec'`), { code: 'EACCES' });
    };
    const res = await request(app()).post('/api/workspace/projects').send({ cwd: tmp });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('an unexpected activation failure leaves as the 500 envelope', async () => {
    activate = async () => {
      throw new Error('boom');
    };
    const res = await request(app()).post('/api/workspace/projects').send({ cwd: tmp });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL', message: 'boom' } });
  });

  it('[ac:ac-purge-nie-kasuje-config-json-ani-tres] purge (M31 `7fgfpqzf`) deletes the db slot and leaves config.json and every registry root dir in cwd untouched', async () => {
    const cwd = path.join(tmp, 'project');
    const slot = path.join(tmp, 'slot');
    // The user roots (`kind: pages`) and the system roots of a Specification
    // project's registry, built with its subjects.
    const rootDirs = registryRootDirs('spec', [
      { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
      { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages' },
    ] as Root[]);
    expect(rootDirs).toEqual(expect.arrayContaining(['pages', 'docs', path.join('.claude4spec', 'entities')]));
    for (const d of rootDirs) {
      fs.mkdirSync(path.join(cwd, d), { recursive: true });
      fs.writeFileSync(path.join(cwd, d, 'keep.md'), '# keep');
    }
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), '{}');
    fs.mkdirSync(slot, { recursive: true });
    fs.writeFileSync(path.join(slot, 'c4s.db'), 'db');
    workspace.projects = [{ id: 'proj-1', cwd, name: 'p' } as ProjectRecord];

    const res = await request(app()).delete('/api/workspace/projects/proj-1?purgeData=true');
    expect(res.status).toBe(200);
    expect(fs.existsSync(slot)).toBe(false);
    expect(fs.existsSync(path.join(cwd, '.claude4spec', 'config.json'))).toBe(true);
    for (const d of rootDirs) expect(fs.existsSync(path.join(cwd, d, 'keep.md'))).toBe(true);
  });

  it('[ac:ac-purge-nie-kasuje-config-json-ani-tres] purge of a project without `entities`/`plans` leaves its registry root dirs and a pre-existing directory of a kind it lacks untouched', async () => {
    const cwd = path.join(tmp, 'codebase');
    const slot = path.join(tmp, 'slot');
    const rootDirs = registryRootDirs('codebase', [{ id: 'src', name: 'Source', dir: 'src', kind: 'sources' }] as Root[]);
    // A kind the project has no subject for has no root in its registry …
    const stale = [path.join('.claude4spec', 'entities'), path.join('.claude4spec', 'plans')];
    for (const d of stale) expect(rootDirs).not.toContain(d);
    // … yet a directory of that kind already on disk survives the purge as well.
    for (const d of [...rootDirs, ...stale]) {
      fs.mkdirSync(path.join(cwd, d), { recursive: true });
      fs.writeFileSync(path.join(cwd, d, 'keep.md'), '# keep');
    }
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), '{}');
    fs.mkdirSync(slot, { recursive: true });
    fs.writeFileSync(path.join(slot, 'c4s.db'), 'db');
    workspace.projects = [{ id: 'proj-1', cwd, name: 'c' } as ProjectRecord];

    const res = await request(app()).delete('/api/workspace/projects/proj-1?purgeData=true');
    expect(res.status).toBe(200);
    expect(fs.existsSync(slot)).toBe(false);
    expect(fs.existsSync(path.join(cwd, '.claude4spec', 'config.json'))).toBe(true);
    for (const d of [...rootDirs, ...stale]) expect(fs.existsSync(path.join(cwd, d, 'keep.md'))).toBe(true);
  });

  it('a DELETE whose dispose throws answers the envelope instead of hanging', async () => {
    workspace.projects = [{ id: 'proj-1', cwd: tmp, name: 'p' } as ProjectRecord];
    retire = async () => {
      throw new Error('dispose failed');
    };
    const res = await request(app()).delete('/api/workspace/projects/proj-1?purgeData=true');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL');
  });
  it('[ac:ac-dodanie-z-modala-sciezki-nieistniejac-2] a nonexistent path and a path without read/write permission are refused with 400 VALIDATION and leave the workspace registry unchanged', async () => {
    const existing = { id: 'kept', cwd: path.join(tmp, 'kept'), name: 'kept' } as ProjectRecord;
    workspace.projects = [existing];
    // Activation is what registers a project (bootstrapProject) — a refused path must never reach it.
    activate = async (cwd) => {
      activated.push(cwd);
      const p = { id: 'proj-new', cwd, name: path.basename(cwd) } as ProjectRecord;
      workspace.projects = [...workspace.projects, p];
      return p;
    };
    const locked = path.join(tmp, 'locked');
    fs.mkdirSync(locked);
    // Deterministic EACCES (a chmod is a no-op for a root test runner).
    const realAccess = fs.accessSync;
    vi.spyOn(fs, 'accessSync').mockImplementation((p, mode) => {
      if (path.resolve(String(p)) === locked) {
        throw Object.assign(new Error(`EACCES: permission denied, access '${locked}'`), { code: 'EACCES' });
      }
      return realAccess(p, mode);
    });
    const a = app();
    const before = (await request(a).get('/api/workspace')).body.projects;

    const missing = await request(a).post('/api/workspace/projects').send({ cwd: path.join(tmp, 'nope') });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('VALIDATION');
    expect(missing.body.error.message).toMatch(/does not exist/);

    const denied = await request(a).post('/api/workspace/projects').send({ cwd: locked });
    expect(denied.status).toBe(400);
    expect(denied.body.error.code).toBe('VALIDATION');
    expect(denied.body.error.message).toMatch(/permission/);

    expect(activated).toEqual([]);
    expect(workspace.projects).toEqual([existing]);
    expect((await request(a).get('/api/workspace')).body.projects).toEqual(before);
  });

  it('[ac:ac-purge-ostatniego-projektu-workspace-u] purging the last project answers redirectProjectId null, and the root the UI then loads resolves to /welcome', async () => {
    const cwd = path.join(tmp, 'only');
    fs.mkdirSync(path.join(tmp, 'slot'), { recursive: true });
    workspace.projects = [{ id: 'only', cwd, name: 'only' } as ProjectRecord];
    const a = app();

    const res = await request(a).delete('/api/workspace/projects/only?purgeData=true');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ projects: [], redirectProjectId: null });

    // `redirectProjectId: null` → the UI loads `/` (DangerZoneElement); follow the
    // redirect chain the browser follows from there.
    let url = '/';
    const hops = [url];
    let resolution = resolveSpaRoute(registry, workspace, url);
    while (resolution.kind === 'redirect' && hops.length < 5) {
      url = resolution.to;
      hops.push(url);
      resolution = resolveSpaRoute(registry, workspace, url);
    }
    expect(resolution).toEqual({ kind: 'workspace' });
    expect(hops).toEqual(['/', '/welcome']);
    // The purged project's route no longer opens anything — it chains back to /welcome.
    expect(resolveSpaRoute(registry, workspace, '/p/only/')).toEqual({ kind: 'redirect', to: '/' });
  });
});
