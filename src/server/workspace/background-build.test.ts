import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import express, { Router } from 'express';
import request from 'supertest';
import { WorkspaceRegistry } from './registry.js';
import {
  activatingBuild,
  backgroundActivationSteps,
  backgroundBuild,
  ProjectDirMissingError,
  ProjectNeedsActivationError,
  WorkspaceHomeNotProjectError,
} from './bootstrap.js';
import { ProjectContextCache, type ProjectBuildStateChange } from './context-cache.js';
import { projectDispatchMiddleware } from './middleware.js';
import { workspaceFilePath } from './home-workspace.js';
import type { ProjectContext } from './project-context.js';
import type { ProjectRecord, WorkspaceRecord } from './types.js';
import { configPath, readConfig } from '../config.js';
import { ProjectNotInRepoError } from './project-repo.js';
import { RootRegistry } from '../roots/registry.js';
import { capabilityModelOf } from '../project-types/capabilities.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { typeItemsOf } from '../project-types/registry.js';
import { userRootsFor } from '../project-types/resolve.js';

/**
 * 2.1.60 — M01 `dsh8ezbz` («Budowa w tle a aktywacja»): the activation's steps
 * run by the background context build write nothing into the project
 * directory (the missing root directories of a project with a config file
 * aside). The outcome is «ready», «needs activation» (no config, a database to
 * move, a config migration with a write, a migration to text) or an error; a
 * directory that does not exist is refused and not created. The activation
 * WITH writes stays the registration's and the first request's.
 */
describe('M01 — the activation steps of the background build (2.1.60)', () => {
  let tmp: string;
  /** 2.1.111: a directory outside any git repository (`tmp` itself is one). */
  let outside: string;
  let registry: WorkspaceRegistry;
  let ws: WorkspaceRecord;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-background-build-'));
    // 2.1.111 (M01 step 1): a project must lie in a git repository — every
    // project directory of these tests lies under `tmp`.
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-background-build-norepo-'));
    registry = new WorkspaceRegistry(path.join(tmp, 'registry'));
    ws = registry.selectOrCreate({ name: 'default' });
  });
  /** Every cache a test composed — its queue is stopped before the directories go. */
  const caches: ProjectContextCache[] = [];
  afterEach(async () => {
    for (const cache of caches.splice(0)) await cache.disposeAll();
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  const BASE_ROOT = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages' as const, builtin: true };
  const view = () => registry.getWorkspace('default')!;
  const dirOf = (name: string) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const writeRawConfig = (cwd: string, text: string) => {
    fs.mkdirSync(path.dirname(configPath(cwd)), { recursive: true });
    fs.writeFileSync(configPath(cwd), text);
  };
  const project = (name: string): ProjectRecord => registry.registerProject(ws, dirOf(name));

  /** Every file under `dir` with its bytes and mtime, plus every directory — what "nothing written" compares. */
  const snapshot = (dir: string) => {
    const files: Record<string, { bytes: string; mtimeMs: number }> = {};
    const dirs: string[] = [];
    const walk = (abs: string) => {
      for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        const child = path.join(abs, e.name);
        const rel = path.relative(dir, child);
        if (e.isDirectory()) {
          dirs.push(rel);
          walk(child);
        } else {
          files[rel] = { bytes: fs.readFileSync(child, 'base64'), mtimeMs: fs.statSync(child).mtimeMs };
        }
      }
    };
    if (fs.existsSync(dir)) walk(dir);
    return { files, dirs: dirs.sort() };
  };

  /** A build double that records the mode it was handed. */
  const recordingBuild = () => {
    const calls: Array<{ id: string; projectWrites: string }> = [];
    const build = async (p: ProjectRecord, mode: { projectWrites: 'none' }) => {
      calls.push({ id: p.id, projectWrites: mode.projectWrites });
      return { projectId: p.id };
    };
    return { calls, build };
  };

  it('[ac:ac-budowa-projektu-ktorego-katalog-nie-i] the background build of a project whose directory does not exist fails and does not create the directory', async () => {
    const cwd = path.join(tmp, 'gone', 'project');
    const gone = registry.registerProject(ws, cwd);
    const { calls, build } = recordingBuild();

    await expect(backgroundBuild(registry, build)(gone)).rejects.toBeInstanceOf(ProjectDirMissingError);
    await expect(backgroundBuild(registry, build)(gone)).rejects.toThrow(/does not exist/);
    // The context build never ran, and neither the directory nor its parent was created.
    expect(calls).toEqual([]);
    expect(fs.existsSync(cwd)).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'gone'))).toBe(false);
  });

  it('[ac:ac-budowa-projektu-ktorego-katalog-nie-i] the build on a request to such a project (the activation with writes) is that project\'s 500 PROJECT_BUILD_FAILED and does not create the directory either', async () => {
    const cwd = path.join(tmp, 'removed');
    const removed = registry.registerProject(ws, cwd);
    const built: string[] = [];
    const cache = new ProjectContextCache(
      activatingBuild(registry, view(), async (p) => {
        built.push(p.id);
        return { projectId: p.id, router: Router(), hasInFlightTurn: () => false, dispose: async () => {} } as unknown as ProjectContext;
      }),
    );
    const app = express().use('/api/projects/:id', projectDispatchMiddleware(registry, view(), cache));

    const res = await request(app).get(`/api/projects/${removed.id}/anything`);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('PROJECT_BUILD_FAILED');
    expect(res.body.error.message).toContain('does not exist');
    expect(built).toEqual([]);
    expect(fs.existsSync(cwd)).toBe(false);
  });

  it('[section:dsh8ezbz] a project without config.json ends in «needs activation» (config-missing) and nothing is written — no .claude4spec/, no config, no root directory', async () => {
    const p = project('no-config');
    const { calls, build } = recordingBuild();

    const result = await backgroundBuild(registry, build)(p);
    expect(result).toEqual({ state: 'needs-activation', needs: ['config-missing'] });
    expect(calls).toEqual([]);
    expect(fs.readdirSync(p.cwd)).toEqual([]);
  });

  it('[section:dsh8ezbz] a config migration with a write (a v2 file carrying port/mode, an interrupted root rename) ends in «needs activation» (config-migration) — the file stays byte for byte', async () => {
    const legacy = project('legacy-config');
    const text = JSON.stringify({ $schemaVersion: 2, name: 'Legacy', port: 4123, mode: 'prod', roots: [BASE_ROOT] }, null, 2);
    writeRawConfig(legacy.cwd, text);
    const before = snapshot(legacy.cwd);
    const { calls, build } = recordingBuild();

    expect(await backgroundBuild(registry, build)(legacy)).toEqual({ state: 'needs-activation', needs: ['config-migration'] });
    expect(snapshot(legacy.cwd)).toEqual(before);
    expect(fs.readFileSync(configPath(legacy.cwd), 'utf8')).toBe(text);

    const renamed = project('rename-journal');
    writeRawConfig(renamed.cwd, JSON.stringify({ $schemaVersion: 6, name: 'R', roots: [BASE_ROOT] }));
    fs.writeFileSync(
      path.join(renamed.cwd, '.claude4spec', 'root-rename.journal.json'),
      JSON.stringify({ from: 'pages', to: 'docs' }),
    );
    const renamedBefore = snapshot(renamed.cwd);
    expect(await backgroundBuild(registry, build)(renamed)).toEqual({ state: 'needs-activation', needs: ['config-migration'] });
    expect(snapshot(renamed.cwd)).toEqual(renamedBefore);
    expect(calls).toEqual([]);
  });

  it('[section:dsh8ezbz] a database found in the project directory ends in «needs activation» (legacy-db) — it is not moved to the slot', async () => {
    const p = project('legacy-db');
    writeRawConfig(p.cwd, JSON.stringify({ $schemaVersion: 6, name: 'L', roots: [BASE_ROOT] }));
    fs.writeFileSync(path.join(p.cwd, '.claude4spec', 'db.sqlite'), 'legacy bytes');
    const before = snapshot(p.cwd);
    const { calls, build } = recordingBuild();

    expect(await backgroundBuild(registry, build)(p)).toEqual({ state: 'needs-activation', needs: ['legacy-db'] });
    expect(snapshot(p.cwd)).toEqual(before);
    expect(fs.existsSync(path.join(registry.slotDir(ws, p.id), 'db.sqlite'))).toBe(false);
    expect(calls).toEqual([]);
  });

  it('[section:dsh8ezbz] a build that meets a migration to text ends in «needs activation» (text-migration); any other build failure is the error state', async () => {
    const p = project('text-migration');
    writeRawConfig(p.cwd, JSON.stringify({ $schemaVersion: 6, name: 'T', roots: [BASE_ROOT] }));

    const needs = backgroundBuild(registry, async () => {
      throw new ProjectNeedsActivationError(['text-migration']);
    });
    expect(await needs(p)).toEqual({ state: 'needs-activation', needs: ['text-migration'] });

    const broken = backgroundBuild(registry, async () => {
      throw new Error('writing style "nope" is not selectable');
    });
    await expect(broken(p)).rejects.toThrow('writing style "nope" is not selectable');
  });

  it('[section:dsh8ezbz] a broken project is the error state, not «needs activation»: a malformed config.json and a workspace home are refused untouched', async () => {
    const malformed = project('malformed');
    writeRawConfig(malformed.cwd, '{ "name": ');
    const { calls, build } = recordingBuild();
    await expect(backgroundBuild(registry, build)(malformed)).rejects.toThrow(/config\.json: invalid JSON/);
    expect(fs.readFileSync(configPath(malformed.cwd), 'utf8')).toBe('{ "name": ');

    const home = project('home');
    fs.mkdirSync(path.join(home.cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(workspaceFilePath(home.cwd), JSON.stringify({ projects: [], plugins: [] }));
    const before = snapshot(home.cwd);
    await expect(backgroundBuild(registry, build)(home)).rejects.toBeInstanceOf(WorkspaceHomeNotProjectError);
    expect(snapshot(home.cwd)).toEqual(before);
    expect(calls).toEqual([]);
  });

  it('[section:dsh8ezbz] a project with a config file is ready: only the missing root directories are created — no file is written (no .gitignore, no welcome page) — and the build runs with projectWrites none', async () => {
    const p = project('ready');
    const text = JSON.stringify({ $schemaVersion: 6, name: 'Ready', roots: [BASE_ROOT], onboardingCompleted: true });
    writeRawConfig(p.cwd, text);
    const before = snapshot(p.cwd);
    const { calls, build } = recordingBuild();

    const result = await backgroundBuild(registry, build)(p);
    expect(result).toEqual({ state: 'ready', context: { projectId: p.id } });
    expect(calls).toEqual([{ id: p.id, projectWrites: 'none' }]);

    const after = snapshot(p.cwd);
    // Files: exactly the ones that were there, unchanged.
    expect(after.files).toEqual(before.files);
    expect(fs.existsSync(path.join(p.cwd, '.gitignore'))).toBe(false);
    // The base space is empty and onboarding has closed, yet no welcome page: that is the activation's write.
    expect(fs.readdirSync(path.join(p.cwd, 'pages'))).toEqual([]);
    // Directories: only those of the registry roots were added.
    const added = after.dirs.filter((d) => !before.dirs.includes(d));
    expect(added).toContain('pages');
    expect(added).toContain(path.join('.claude4spec', 'entities'));
    expect(added.every((d) => d === 'pages' || d.startsWith('.claude4spec'))).toBe(true);
  });

  /** 2.2.20 (M01 `aw6yskbw`, M02 `l13model0`): the registry of a project of type `slug`, read off its config file. */
  const registryRootDirs = (cwd: string, slug: string): string[] => {
    const capabilities = capabilityModelOf(typeItemsOf(HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug)!));
    return new RootRegistry(userRootsFor(readConfig(cwd).roots, capabilities), { capabilities })
      .list()
      .map((r) => path.normalize(r.dir))
      .filter((d) => d !== '.');
  };
  const CODE_ROOT = { id: 'code', name: 'Code', dir: '.', kind: 'sources' as const };
  const typedProject = (name: string, slug: 'codebase' | 'agent'): ProjectRecord => {
    const p = registry.registerProject(ws, dirOf(name), slug);
    writeRawConfig(
      p.cwd,
      JSON.stringify({
        $schemaVersion: 6,
        name,
        projectType: slug,
        roots: slug === 'codebase' ? [CODE_ROOT] : [BASE_ROOT],
        onboardingCompleted: true,
      }),
    );
    return p;
  };

  for (const slug of ['codebase', 'agent'] as const) {
    it(`[section:aw6yskbw] [section:m31boot01] a ${slug} project: the background build creates only the missing directories of its registry roots — no .claude4spec/patches${slug === 'codebase' ? ', no .claude4spec/plans' : ''}, no file`, async () => {
      const p = typedProject(`typed-${slug}`, slug);
      const rootDirs = registryRootDirs(p.cwd, slug);
      // A kind the project lacks has no root in its registry (2.2.20).
      expect(rootDirs).not.toContain(path.join('.claude4spec', 'patches'));
      if (slug === 'codebase') expect(rootDirs).not.toContain(path.join('.claude4spec', 'plans'));
      // One root directory already on disk stays as it is; the rest are missing.
      const present = rootDirs[0]!;
      fs.mkdirSync(path.join(p.cwd, present), { recursive: true });
      fs.writeFileSync(path.join(p.cwd, present, 'kept.txt'), 'kept');
      const before = snapshot(p.cwd);
      const { calls, build } = recordingBuild();

      const result = await backgroundBuild(registry, build)(p);
      expect(result).toEqual({ state: 'ready', context: { projectId: p.id } });
      expect(calls).toEqual([{ id: p.id, projectWrites: 'none' }]);

      const after = snapshot(p.cwd);
      // No file created or changed.
      expect(after.files).toEqual(before.files);
      // Every registry root's directory exists now …
      for (const d of rootDirs) expect(fs.statSync(path.join(p.cwd, d)).isDirectory(), d).toBe(true);
      // … and every added directory is one of them (or a directory on the way to one).
      const added = after.dirs.filter((d) => !before.dirs.includes(d));
      expect(added.length).toBeGreaterThan(0);
      for (const d of added) expect(rootDirs.some((r) => r === d || r.startsWith(d + path.sep)), d).toBe(true);
      expect(fs.existsSync(path.join(p.cwd, '.claude4spec', 'patches'))).toBe(false);
      if (slug === 'codebase') expect(fs.existsSync(path.join(p.cwd, '.claude4spec', 'plans'))).toBe(false);
    });

    it(`[section:aw6yskbw] [section:m31ctx001] a ${slug} project that needs another write (a database to move) ends in «needs activation» — not even its missing root directories are created`, async () => {
      const p = typedProject(`typed-${slug}-legacy-db`, slug);
      fs.writeFileSync(path.join(p.cwd, '.claude4spec', 'db.sqlite'), 'legacy bytes');
      const before = snapshot(p.cwd);
      const { calls, build } = recordingBuild();

      expect(await backgroundBuild(registry, build)(p)).toEqual({ state: 'needs-activation', needs: ['legacy-db'] });
      expect(snapshot(p.cwd)).toEqual(before);
      for (const d of registryRootDirs(p.cwd, slug)) expect(fs.existsSync(path.join(p.cwd, d)), d).toBe(false);
      expect(calls).toEqual([]);
    });
  }

  it('[section:dsh8ezbz] the steps read no flag: for a ready project they take the registry and the project, and the config comes from the file', () => {
    const p = project('steps-only');
    writeRawConfig(p.cwd, JSON.stringify({ $schemaVersion: 6, name: 'From File', roots: [BASE_ROOT] }));
    const steps = backgroundActivationSteps(registry, p);
    expect(steps.state).toBe('ready');
    if (steps.state === 'ready') expect(steps.config.name).toBe('From File');
    // 2.1.89: the third input is the workspace view (the nesting refusal of step 1).
    expect(backgroundActivationSteps.length).toBe(3);
  });

  it('[section:dsh8ezbz] the activation with writes runs at the first request to a project whose background build ended in «needs activation» — after it, the background build is ready', async () => {
    const p = project('activate-on-request');
    const { build } = recordingBuild();
    expect(await backgroundBuild(registry, build)(p)).toEqual({ state: 'needs-activation', needs: ['config-missing'] });
    expect(fs.readdirSync(p.cwd)).toEqual([]);

    // The first request: the server's cache builds through the activation with writes.
    const built: string[] = [];
    const cache = new ProjectContextCache(
      activatingBuild(registry, view(), async (rec) => {
        built.push(rec.id);
        const router = Router();
        router.get('/ping', (_req, res) => {
          res.json({ project: rec.id });
        });
        return { projectId: rec.id, router, hasInFlightTurn: () => false, dispose: async () => {} } as unknown as ProjectContext;
      }),
    );
    const app = express().use('/api/projects/:id', projectDispatchMiddleware(registry, view(), cache));
    const res = await request(app).get(`/api/projects/${p.id}/ping`);
    expect(res.status).toBe(200);
    expect(built).toEqual([p.id]);
    // The activation wrote the fresh config (onboarding open) and the managed .gitignore.
    expect(JSON.parse(fs.readFileSync(configPath(p.cwd), 'utf8')).onboardingCompleted).toBe(false);
    expect(fs.existsSync(path.join(p.cwd, '.gitignore'))).toBe(true);

    // From now on the background build of this project is ready, and writes nothing.
    const before = snapshot(p.cwd);
    expect((await backgroundBuild(registry, build)(p)).state).toBe('ready');
    expect(snapshot(p.cwd)).toEqual(before);
  });

  /**
   * The server's composition (2.1.60): the queue builds every project through
   * `backgroundBuild`, a request to a project in «needs activation» through
   * `activatingBuild`. The context doubles record which of the two built them.
   */
  const compose = () => {
    const built: Array<{ id: string; projectWrites: string }> = [];
    const ctx = (rec: ProjectRecord, projectWrites: string): ProjectContext => {
      const router = Router();
      router.get('/ping', (_req, res) => {
        res.json({ project: rec.id, projectWrites });
      });
      return { projectId: rec.id, router, hasInFlightTurn: () => false, dispose: async () => {} } as unknown as ProjectContext;
    };
    const cache = new ProjectContextCache(
      activatingBuild(registry, view(), async (rec) => {
        built.push({ id: rec.id, projectWrites: 'allowed' });
        return ctx(rec, 'allowed');
      }),
      {
        background: backgroundBuild(registry, async (rec, mode) => {
          built.push({ id: rec.id, projectWrites: mode.projectWrites });
          return ctx(rec, mode.projectWrites);
        }),
      },
    );
    caches.push(cache);
    const outcomes = new Map<string, ProjectBuildStateChange>();
    const waiters: Array<() => void> = [];
    cache.onStateChange((change) => {
      if (change.state === 'queued' || change.state === 'building') return;
      outcomes.set(change.projectId, change);
      for (const w of waiters.splice(0)) w();
    });
    const until = async (id: string): Promise<ProjectBuildStateChange> => {
      while (!outcomes.has(id)) await new Promise<void>((resolve) => waiters.push(resolve));
      return outcomes.get(id)!;
    };
    const app = express().use('/api/projects/:id', projectDispatchMiddleware(registry, view(), cache));
    return { cache, app, built, until };
  };

  it('[ac:ac-projekt-ktorego-aktywacja-wymaga-zapi] a project whose activation needs a write in the project directory ends its background build in «needs activation» — and nothing is written', async () => {
    const p = project('needs-write');
    const before = snapshot(p.cwd);
    const { cache, built, until } = compose();
    cache.start([p]);
    expect(await until(p.id)).toEqual({ projectId: p.id, state: 'needs-activation' });
    expect(built).toEqual([]);
    expect(snapshot(p.cwd)).toEqual(before);
  });

  it('[ac:ac-pierwsze-zadanie-do-projektu-w-stanie] the first request to a project in «needs activation» gets its answer from the context built after the activation', async () => {
    const p = project('first-request');
    const { cache, app, built, until } = compose();
    cache.start([p]);
    await until(p.id);
    expect(fs.existsSync(configPath(p.cwd))).toBe(false);

    const res = await request(app).get(`/api/projects/${p.id}/ping`);
    expect(res.status).toBe(200);
    // Served by the context of the build with writes, after the activation wrote the config.
    expect(res.body).toEqual({ project: p.id, projectWrites: 'allowed' });
    expect(built).toEqual([{ id: p.id, projectWrites: 'allowed' }]);
    expect(fs.existsSync(configPath(p.cwd))).toBe(true);
    expect(cache.readStates().get(p.id)).toBe('ready');
  });

  it('[ac:ac-projekt-skladu-workspace-u-ktorego-ka] a project of the workspace whose directory does not exist ends its build in the error state', async () => {
    const cwd = path.join(tmp, 'vanished');
    const gone = registry.registerProject(ws, cwd);
    const ready = project('still-here');
    writeRawConfig(ready.cwd, JSON.stringify({ $schemaVersion: 6, name: 'here', roots: [BASE_ROOT] }));
    const { cache, built, until } = compose();
    cache.start([gone, ready]);
    expect(await until(gone.id)).toEqual({
      projectId: gone.id,
      state: 'failed',
      cause: expect.stringContaining('does not exist'),
    });
    expect(fs.existsSync(cwd)).toBe(false);
    // The queue went on.
    expect(await until(ready.id)).toEqual({ projectId: ready.id, state: 'ready' });
    expect(built).toEqual([{ id: ready.id, projectWrites: 'none' }]);
  });

  /** 2.1.111: a registered project whose directory lies in no git repository (it fell out of one). */
  const projectOutsideRepo = (name: string): ProjectRecord => {
    const dir = path.join(outside, name);
    fs.mkdirSync(dir, { recursive: true });
    return registry.registerProject(ws, dir);
  };

  it('[ac:ac-m01-aktywacja-poza-repo-stan-bledu] the background build of a project outside any git repository is the error state with a cause naming the missing repository — nothing is written', async () => {
    const p = projectOutsideRepo('no-repo');
    writeRawConfig(p.cwd, JSON.stringify({ $schemaVersion: 6, name: 'No Repo', roots: [BASE_ROOT] }));
    const before = snapshot(p.cwd);
    const { calls, build } = recordingBuild();

    await expect(backgroundBuild(registry, build)(p)).rejects.toBeInstanceOf(ProjectNotInRepoError);
    await expect(backgroundBuild(registry, build)(p)).rejects.toMatchObject({ code: 'PROJECT_NOT_IN_REPO' });
    await expect(backgroundBuild(registry, build)(p)).rejects.toThrow(/git repository/);
    // The refusal only reads: no root directory, no file, and the context build never ran.
    expect(snapshot(p.cwd)).toEqual(before);
    expect(calls).toEqual([]);
  });

  it('[ac:ac-m01-aktywacja-poza-repo-stan-bledu] the activation with writes on a request to such a project is its 500 PROJECT_BUILD_FAILED with the cause, and writes nothing', async () => {
    const p = projectOutsideRepo('no-repo-request');
    const before = snapshot(p.cwd);
    const built: string[] = [];
    const cache = new ProjectContextCache(
      activatingBuild(registry, view(), async (rec) => {
        built.push(rec.id);
        return { projectId: rec.id, router: Router(), hasInFlightTurn: () => false, dispose: async () => {} } as unknown as ProjectContext;
      }),
    );
    caches.push(cache);
    const app = express().use('/api/projects/:id', projectDispatchMiddleware(registry, view(), cache));

    const res = await request(app).get(`/api/projects/${p.id}/anything`);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('PROJECT_BUILD_FAILED');
    expect(res.body.error.message).toContain('git repository');
    expect(built).toEqual([]);
    // No config.json, no .claude4spec/, no .gitignore.
    expect(snapshot(p.cwd)).toEqual(before);
  });

  it('[ac:ac-m01-projekt-poza-repo-nie-blokuje-innych] a project in the error state for a missing repository does not block the other projects of the workspace — they build and serve requests', async () => {
    const stray = projectOutsideRepo('stray');
    writeRawConfig(stray.cwd, JSON.stringify({ $schemaVersion: 6, name: 'stray', roots: [BASE_ROOT] }));
    const ready = project('in-repo');
    writeRawConfig(ready.cwd, JSON.stringify({ $schemaVersion: 6, name: 'in repo', roots: [BASE_ROOT] }));
    const { cache, app, built, until } = compose();
    cache.start([stray, ready]);

    expect(await until(stray.id)).toEqual({
      projectId: stray.id,
      state: 'failed',
      cause: expect.stringContaining('git repository'),
    });
    expect(await until(ready.id)).toEqual({ projectId: ready.id, state: 'ready' });
    expect(built).toEqual([{ id: ready.id, projectWrites: 'none' }]);

    // The other project answers normally while the stray one stays refused.
    const ok = await request(app).get(`/api/projects/${ready.id}/ping`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ project: ready.id, projectWrites: 'none' });
    const refused = await request(app).get(`/api/projects/${stray.id}/ping`);
    expect(refused.status).toBe(500);
    expect(refused.body.error.code).toBe('PROJECT_BUILD_FAILED');
    expect(fs.existsSync(path.join(stray.cwd, 'pages'))).toBe(false);
  });
});
