import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { WorkspaceRegistry, assertNotNested, canonicalDirPath, nestingCandidatesOf } from '../workspace/registry.js';
import { readPeerConfigSummary } from '../workspace/peer-config.js';
import { activateProject, backgroundActivationSteps, bootstrapProject } from '../workspace/bootstrap.js';
import { workspaceFilePath } from '../workspace/home-workspace.js';
import { workspaceRouter } from '../workspace/routes.js';
import { errorHandler } from './errors.js';
import { CURRENT_SCHEMA_VERSION, configPath } from '../config.js';
import { setPluginTrustForDirectory } from '../workspace/trust-plugins.js';
import { registryWriteCliError } from '../../bin/c4s/commands/_registry-write.js';
import type { ProjectContextCache } from '../workspace/context-cache.js';
import type { WorkspaceRecord } from '../workspace/types.js';

/**
 * 2.1.89 (M31 `bzgfftsf`, `m31boot01`; M01 `7yzhxgmw`, `dsh8ezbz` steps 1 and 3)
 * — the nesting rule of the registration core (`PROJECT_NESTED`), called again
 * by the first step of a registered project's activation, and the type of a
 * registered project without `config.json` taken from the copy in its record.
 */
describe('[entity:post-api-workspace-projects] nesting refusal and the record copy of the type', () => {
  let tmp: string;
  let registryHome: string;
  let home: string;
  let registry: WorkspaceRegistry;

  const registryFile = () => path.join(registryHome, 'workspaces.json');
  const dirOf = (...segments: string[]) => {
    const dir = path.join(...segments);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  // The fixture config is written at the CURRENT schema version: an older one
  // leaves a pending config migration, so `backgroundActivationSteps` reports
  // `needs-activation` instead of `ready` and the activation tests below would
  // test the migration step rather than the nesting check.
  const writeConfigFile = (cwd: string, body: Record<string, unknown> = {}) => {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      configPath(cwd),
      JSON.stringify(
        { $schemaVersion: CURRENT_SCHEMA_VERSION, name: path.basename(cwd), roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }], ...body },
        null,
        2,
      ) + '\n',
    );
  };
  const snapshot = () => ({
    registry: fs.readFileSync(registryFile(), 'utf8'),
    workspaceJson: fs.readFileSync(workspaceFilePath(home), 'utf8'),
  });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-ws-nest-'));
    // 2.1.111: a project must lie in a git repository — every directory below `tmp` does.
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    registryHome = dirOf(tmp, 'registry');
    home = dirOf(tmp, 'repo');
    dirOf(home, '.claude4spec');
    fs.writeFileSync(workspaceFilePath(home), JSON.stringify({ projects: [], plugins: [] }, null, 2));
    fs.writeFileSync(
      registryFile(),
      JSON.stringify({
        $schemaVersion: 3,
        workspaces: [
          { name: 'team', mode: 'prod', defaultPort: 4601, home },
          { name: 'solo', mode: 'prod', defaultPort: 4602, projects: [] },
        ],
      }),
    );
    registry = new WorkspaceRegistry(registryHome);
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const cache = {
    readStates: () => new Map(),
    enqueue: () => {},
    getLive: () => null,
    retire: async () => {},
    remove: () => {},
  } as unknown as ProjectContextCache;

  const appFor = (name: string): { app: express.Express; view: WorkspaceRecord } => {
    const view = registry.openView(name);
    const app = express()
      .use(express.json())
      .use(
        '/api',
        workspaceRouter({
          registry,
          workspace: view,
          cache,
          mode: 'prod',
          activateProject: async (cwd, projectType) => bootstrapProject(registry, view, cwd, undefined, projectType).project,
        }),
      )
      .use('/api', errorHandler);
    return { app, view };
  };

  /** Registers `cwd` as a new project of `ws` through the route; returns its id. */
  const register = async (ws: string, cwd: string): Promise<string> => {
    const res = await request(appFor(ws).app).post('/api/workspace/projects').send({ cwd, projectType: 'spec' });
    expect(res.status).toBe(201);
    return res.body.projectId as string;
  };

  /** A project's directory as it stands in the registry: relative to the home (team), canonical (solo). */
  const registryPathOf = (ws: 'team' | 'solo', dir: string) =>
    ws === 'team' ? path.relative(home, dir).split(path.sep).join('/') : canonicalDirPath(dir);
  /** The name a conflict carries: `config.json` `name`, falling back to the id. */
  const nameOf = (id: string, dir: string) => readPeerConfigSummary(dir).name ?? id;

  for (const ws of ['team', 'solo'] as const) {
    const base = () => (ws === 'team' ? home : tmp);

    it(`[ac:ac-odmowa-project-nested-rejestracji-pro] [ac:ac-rejestracja-katalogu-lezacego-wewnatr-2] (${ws}) a directory inside a registered project is refused 400 PROJECT_NESTED naming that project in conflicts: relation inside, id, name, registry-form path`, async () => {
      const outer = dirOf(base(), 'c-outer');
      const id = await register(ws, outer);
      const inner = dirOf(outer, 'sub', 'inner');
      const res = await request(appFor(ws).app).post('/api/workspace/projects').send({ cwd: inner, projectType: 'spec' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('PROJECT_NESTED');
      expect(res.body.error.conflicts).toEqual([
        { projectId: id, name: nameOf(id, outer), path: registryPathOf(ws, outer), relation: 'inside' },
      ]);
      expect(res.body.error.message).toBe(
        `This directory is inside the project "${nameOf(id, outer)}" (${registryPathOf(ws, outer)}).`,
      );
    });

    it(`[ac:ac-odmowa-project-nested-rejestracji-pro] [ac:ac-rejestracja-katalogu-ktory-zawiera-ka-3] (${ws}) a directory containing a registered project is refused 400 PROJECT_NESTED naming it with relation contains`, async () => {
      const parent = dirOf(base(), 'c-parent');
      const child = dirOf(parent, 'deep', 'child');
      const id = await register(ws, child);
      const res = await request(appFor(ws).app).post('/api/workspace/projects').send({ cwd: parent, projectType: 'spec' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('PROJECT_NESTED');
      expect(res.body.error.conflicts).toEqual([
        { projectId: id, name: nameOf(id, child), path: registryPathOf(ws, child), relation: 'contains' },
      ]);
    });

    it(`[ac:ac-odmowa-project-nested-rejestracji-pro] [ac:ac-rejestracja-katalogu-ktory-zawiera-ka-2] (${ws}) a directory containing two registered projects lists both in conflicts, ascending by registry-form path, whatever the registration order`, async () => {
      const parent = dirOf(base(), 'c-two');
      const web = dirOf(parent, 'web');
      const api = dirOf(parent, 'api');
      // Registered in the reverse of the expected order.
      const webId = await register(ws, web);
      const apiId = await register(ws, api);
      const res = await request(appFor(ws).app).post('/api/workspace/projects').send({ cwd: parent });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('PROJECT_NESTED');
      expect(res.body.error.conflicts).toEqual([
        { projectId: apiId, name: nameOf(apiId, api), path: registryPathOf(ws, api), relation: 'contains' },
        { projectId: webId, name: nameOf(webId, web), path: registryPathOf(ws, web), relation: 'contains' },
      ]);
      expect(res.body.error.message).toBe('This directory contains 2 projects.');
    });
  }

  it('[ac:ac-rejestracja-katalogu-lezacego-wewnatr-2] [ac:ac-rejestracja-katalogu-ktory-zawiera-ka-2] with a hand-written nested pair the refusal lists every inside conflict before every contains conflict, each by path, independent of the registry order (registry workspace)', async () => {
    const a = dirOf(tmp, 'hand-a');
    const b = dirOf(a, 'b');
    const x = dirOf(b, 'x');
    const c = dirOf(x, 'c');
    const d = dirOf(x, 'd');
    const data = JSON.parse(fs.readFileSync(registryFile(), 'utf8')) as { workspaces: Array<Record<string, unknown>> };
    data.workspaces.find((w) => w.name === 'solo')!.projects = [
      { id: 'd', cwd: d, projectType: 'spec' },
      { id: 'b', cwd: b, projectType: 'spec' },
      { id: 'c', cwd: c, projectType: 'spec' },
      { id: 'a', cwd: a, projectType: 'spec' },
    ];
    fs.writeFileSync(registryFile(), JSON.stringify(data));
    const res = await request(appFor('solo').app).post('/api/workspace/projects').send({ cwd: x, projectType: 'spec' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('PROJECT_NESTED');
    expect(res.body.error.conflicts).toEqual([
      { projectId: 'a', name: nameOf('a', a), path: canonicalDirPath(a), relation: 'inside' },
      { projectId: 'b', name: nameOf('b', b), path: canonicalDirPath(b), relation: 'inside' },
      { projectId: 'c', name: nameOf('c', c), path: canonicalDirPath(c), relation: 'contains' },
      { projectId: 'd', name: nameOf('d', d), path: canonicalDirPath(d), relation: 'contains' },
    ]);
    expect(res.body.error.message).toBe('This directory is inside 2 projects. This directory contains 2 projects.');
    expect(fs.existsSync(path.join(x, '.claude4spec'))).toBe(false);
  });

  it('[ac:ac-rejestracja-katalogu-lezacego-wewnatr-2] the core names a project without a readable name by its id, and a canonically equal directory is a reuse, not a conflict', () => {
    const outer = dirOf(tmp, 'core-outer');
    const inner = dirOf(outer, 'inner');
    fs.mkdirSync(path.join(outer, '.claude4spec'), { recursive: true });
    fs.writeFileSync(configPath(outer), '{ not json');
    let caught: unknown;
    try {
      assertNotNested(
        inner,
        nestingCandidatesOf(
          [
            { id: 'self', cwd: inner },
            { id: 'core-outer', cwd: outer },
          ],
          undefined,
        ),
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({
      code: 'PROJECT_NESTED',
      conflicts: [{ projectId: 'core-outer', name: 'core-outer', path: canonicalDirPath(outer), relation: 'inside' }],
    });
  });

  for (const ws of ['team', 'solo'] as const) {
    const base = () => (ws === 'team' ? home : tmp);

    it(`(${ws}) a symlink alias of a registered project directory reuses that record — no second record for the same directory (workspace-activation rev-0003)`, async () => {
      const real = dirOf(base(), 'real');
      const id = await register(ws, real);
      const alias = path.join(base(), 'alias');
      fs.symlinkSync(real, alias);
      const again = registry.registerProject(registry.openView(ws), alias);
      expect(again.id).toBe(id);
      expect(registry.openView(ws).projects.filter((p) => p.id === id || path.resolve(p.cwd) === alias)).toHaveLength(1);
    });

    it(`[ac:ac-rejestracja-katalogu-lezacego-wewnatr] (${ws}) registering a directory inside a registered project's directory is refused PROJECT_NESTED on both paths, nothing written`, async () => {
      const outer = dirOf(base(), 'outer');
      await register(ws, outer);
      const before = snapshot();

      const inner = dirOf(outer, 'sub', 'inner');
      const asNew = await request(appFor(ws).app).post('/api/workspace/projects').send({ cwd: inner, projectType: 'spec' });
      expect(asNew.status).toBe(400);
      expect(asNew.body.error.code).toBe('PROJECT_NESTED');
      expect(fs.existsSync(path.join(inner, '.claude4spec'))).toBe(false);

      const existing = dirOf(outer, 'existing');
      writeConfigFile(existing);
      const asExisting = await request(appFor(ws).app).post('/api/workspace/projects').send({ cwd: existing });
      expect(asExisting.status).toBe(400);
      expect(asExisting.body.error.code).toBe('PROJECT_NESTED');

      expect(snapshot()).toEqual(before);
    });

    it(`[ac:ac-rejestracja-katalogu-ktory-zawiera-ka] (${ws}) registering a directory that contains a registered project's directory is refused PROJECT_NESTED on both paths, nothing written`, async () => {
      const parent = dirOf(base(), 'parent');
      const child = dirOf(parent, 'deep', 'child');
      await register(ws, child);
      const before = snapshot();

      const asNew = await request(appFor(ws).app).post('/api/workspace/projects').send({ cwd: parent, projectType: 'spec' });
      expect(asNew.status).toBe(400);
      expect(asNew.body.error.code).toBe('PROJECT_NESTED');
      expect(fs.existsSync(path.join(parent, '.claude4spec'))).toBe(false);

      writeConfigFile(parent);
      const configBefore = fs.readFileSync(configPath(parent), 'utf8');
      const asExisting = await request(appFor(ws).app).post('/api/workspace/projects').send({ cwd: parent });
      expect(asExisting.status).toBe(400);
      expect(asExisting.body.error.code).toBe('PROJECT_NESTED');
      expect(fs.readFileSync(configPath(parent), 'utf8')).toBe(configBefore);

      expect(snapshot()).toEqual(before);
    });
  }

  it('[ac:ac-rejestracja-katalogu-lezacego-wewnatr] a directory equal to a registered project is a reuse of its record, not a nesting; a sibling is not nested either', async () => {
    const one = dirOf(tmp, 'one');
    const id = await register('solo', one);
    const again = await request(appFor('solo').app).post('/api/workspace/projects').send({ cwd: one });
    expect(again.status).toBe(201);
    expect(again.body.projectId).toBe(id);
    // A sibling whose name starts with the other's name is no nesting.
    const sibling = dirOf(tmp, 'one-more');
    await register('solo', sibling);
  });

  it('[ac:ac-rejestracja-katalogu-lezacego-wewnatr] the comparison runs on canonical paths: a symlink into a project is refused, and letter case counts as the file system counts it', async () => {
    const outer = dirOf(tmp, 'Outer');
    await register('solo', outer);
    const inner = dirOf(outer, 'inner');
    const link = path.join(tmp, 'link-to-inner');
    fs.symlinkSync(inner, link, 'dir');
    const viaLink = await request(appFor('solo').app).post('/api/workspace/projects').send({ cwd: link, projectType: 'spec' });
    expect(viaLink.status).toBe(400);
    expect(viaLink.body.error.code).toBe('PROJECT_NESTED');

    const otherCase = path.join(tmp, 'outer', 'inner');
    const caseInsensitive = fs.existsSync(otherCase);
    if (caseInsensitive) {
      // One directory under two spellings: still inside the project.
      expect(() => assertNotNested(otherCase, [{ id: 'outer', name: 'Outer', path: outer, dir: outer }])).toThrow(
        expect.objectContaining({ code: 'PROJECT_NESTED' }),
      );
    } else {
      // Two distinct directories: no nesting.
      expect(() => assertNotNested(otherCase, [{ id: 'outer', name: 'Outer', path: outer, dir: outer }])).not.toThrow();
    }
  });

  it('[ac:ac-rejestracja-katalogu-lezacego-wewnatr] `c4s trust-plugins` registers through the same core: a directory inside a project is refused PROJECT_NESTED as a CLI error', async () => {
    const outer = dirOf(tmp, 'cli-outer');
    await register('solo', outer);
    const inner = dirOf(outer, 'inner');
    writeConfigFile(inner);
    const before = fs.readFileSync(registryFile(), 'utf8');
    let caught: unknown;
    try {
      setPluginTrustForDirectory({ cwd: inner, value: true, workspace: 'solo' }, registry);
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: 'PROJECT_NESTED' });
    expect(registryWriteCliError(caught)).toMatchObject({
      code: 'PROJECT_NESTED',
      message: (caught as Error).message,
      details: { conflicts: [expect.objectContaining({ relation: 'inside', path: canonicalDirPath(outer) })] },
    });
    expect(fs.readFileSync(registryFile(), 'utf8')).toBe(before);
  });

  it('[entity:trust-plugins] [ac:ac-m31-rejestracja-poza-repo-odmowa] (2.1.111, 2.1.112 M31 `p0iwgg4o`) `c4s trust-plugins` registers through the same core: a directory outside any git repository is refused PROJECT_NOT_IN_REPO as a CLI error with the terminal\'s hint, no workspace created, no record, no trust', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-ws-nest-no-repo-'));
    try {
      const before = fs.readFileSync(registryFile(), 'utf8');
      let caught: unknown;
      try {
        // A workspace name no entry has: without the refusal a workspace would be created.
        setPluginTrustForDirectory({ cwd: outside, value: true, workspace: 'fresh' }, registry);
      } catch (err) {
        caught = err;
      }
      expect(caught).toMatchObject({ code: 'PROJECT_NOT_IN_REPO' });
      const cli = registryWriteCliError(caught);
      expect(cli).toMatchObject({ code: 'PROJECT_NOT_IN_REPO' });
      // The core's refusal carries the interface's repair; the terminal names
      // running `claude4spec` in that directory instead.
      expect((caught as Error).message).toContain('git init && git commit --allow-empty');
      expect(cli!.hint).toContain('`claude4spec`');
      expect(`${cli!.message} ${cli!.hint ?? ''}`).not.toContain('git init');
      expect(fs.readFileSync(registryFile(), 'utf8')).toBe(before);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('[ac:ac-aktywacja-projektu-wpisanego-recznie] the activation of a project hand-written into workspace.json inside another project\'s directory is refused PROJECT_NESTED, nothing written', () => {
    const outer = dirOf(home, 'outer');
    writeConfigFile(outer);
    const inner = dirOf(outer, 'inner');
    fs.writeFileSync(
      workspaceFilePath(home),
      JSON.stringify({
        projects: [
          { id: 'outer', path: 'outer', projectType: 'spec' },
          { id: 'inner', path: 'outer/inner', projectType: 'spec' },
        ],
        plugins: [],
      }),
    );
    const view = new WorkspaceRegistry(registryHome).openView('team');
    const project = view.projects.find((p) => p.id === 'inner')!;
    expect(() => activateProject(registry, view, project)).toThrow(expect.objectContaining({ code: 'PROJECT_NESTED' }));
    expect(fs.existsSync(path.join(inner, '.claude4spec'))).toBe(false);
    // The background build's step 1 is the same refusal (the error state).
    expect(() => backgroundActivationSteps(registry, project, view)).toThrow(
      expect.objectContaining({ code: 'PROJECT_NESTED' }),
    );
  });

  for (const ws of ['team', 'solo'] as const) {
    const base = () => (ws === 'team' ? home : tmp);

    it(`[ac:ac-rejestracja-katalogu-lezacego-wewnatr] (${ws}) the check reads the stored projects, not the server's startup view: after a runtime removal of the outer project a directory inside it registers`, async () => {
      // One view for the whole run, as the server holds the one it opened at start.
      const view = registry.openView(ws);
      const app = express()
        .use(express.json())
        .use(
          '/api',
          workspaceRouter({
            registry,
            workspace: view,
            cache,
            mode: 'prod',
            activateProject: async (cwd, projectType) => bootstrapProject(registry, view, cwd, undefined, projectType).project,
          }),
        )
        .use('/api', errorHandler);
      const outer = dirOf(base(), 'gone-outer');
      const created = await request(app).post('/api/workspace/projects').send({ cwd: outer, projectType: 'spec' });
      expect(created.status).toBe(201);
      const inner = dirOf(outer, 'inner');
      const refused = await request(app).post('/api/workspace/projects').send({ cwd: inner, projectType: 'spec' });
      expect(refused.body.error?.code).toBe('PROJECT_NESTED');

      expect(registry.removeProject(view, created.body.projectId as string)).toBe(true);
      const afterRemoval = await request(app).post('/api/workspace/projects').send({ cwd: inner, projectType: 'spec' });
      expect(afterRemoval.status).toBe(201);
      // …and the directory around the new project is now refused, though the startup view never saw it.
      const around = await request(app).post('/api/workspace/projects').send({ cwd: outer, projectType: 'spec' });
      expect(around.status).toBe(400);
      expect(around.body.error.code).toBe('PROJECT_NESTED');
    });
  }

  it('[ac:ac-aktywacja-projektu-wpisanego-recznie] activation and the background build check the stored projects, not the startup view: a project removed at runtime no longer refuses (home workspace)', () => {
    const outer = dirOf(home, 'outer');
    writeConfigFile(outer);
    const inner = dirOf(outer, 'inner');
    writeConfigFile(inner);
    // A hand-nested pair, as the server's view sees it at start.
    fs.writeFileSync(
      workspaceFilePath(home),
      JSON.stringify({
        projects: [
          { id: 'outer', path: 'outer', projectType: 'spec' },
          { id: 'inner', path: 'outer/inner', projectType: 'spec' },
        ],
        plugins: [],
      }),
    );
    const startupView = registry.openView('team');
    const project = startupView.projects.find((p) => p.id === 'inner')!;
    expect(() => activateProject(registry, startupView, project)).toThrow(expect.objectContaining({ code: 'PROJECT_NESTED' }));
    // DELETE /api/workspace/projects/outer writes the file; the startup view is not updated.
    expect(registry.removeProject(startupView, 'outer')).toBe(true);
    expect(startupView.projects.map((p) => p.id)).toContain('outer');
    expect(backgroundActivationSteps(registry, project, startupView)).toMatchObject({ state: 'ready' });
    expect(() => activateProject(registry, startupView, project)).not.toThrow();
  });

  it('[ac:ac-aktywacja-projektu-wpisanego-recznie] activation and the background build read the registry workspace as stored now: another process\'s removal frees, a hand-added outer project refuses', () => {
    const outer = dirOf(tmp, 'solo-outer');
    writeConfigFile(outer);
    const inner = dirOf(outer, 'inner');
    writeConfigFile(inner);
    const writeSolo = (projects: unknown[]) => {
      const data = JSON.parse(fs.readFileSync(registryFile(), 'utf8')) as { workspaces: Array<Record<string, unknown>> };
      data.workspaces.find((w) => w.name === 'solo')!.projects = projects;
      fs.writeFileSync(registryFile(), JSON.stringify(data));
    };
    const outerEntry = { id: 'solo-outer', cwd: outer, projectType: 'spec' };
    const innerEntry = { id: 'inner', cwd: inner, projectType: 'spec' };

    // The startup view holds the nested pair; another process then removes the outer one.
    writeSolo([outerEntry, innerEntry]);
    const startupView = registry.openView('solo');
    const project = startupView.projects.find((p) => p.id === 'inner')!;
    expect(new WorkspaceRegistry(registryHome).removeProject(startupView, 'solo-outer')).toBe(true);
    expect(backgroundActivationSteps(registry, project, startupView)).toMatchObject({ state: 'ready' });
    expect(() => activateProject(registry, startupView, project)).not.toThrow();

    // The startup view holds the inner project alone; an outer one is hand-added after start.
    writeSolo([innerEntry]);
    const lateView = registry.openView('solo');
    writeSolo([innerEntry, outerEntry]);
    const lone = lateView.projects.find((p) => p.id === 'inner')!;
    expect(() => backgroundActivationSteps(registry, lone, lateView)).toThrow(expect.objectContaining({ code: 'PROJECT_NESTED' }));
    expect(() => activateProject(registry, lateView, lone)).toThrow(expect.objectContaining({ code: 'PROJECT_NESTED' }));
  });

  it('[ac:ac-projekt-zarejestrowany-ktory-nie-ma-c] a registered project without config.json (a branch without the file) gets at activation a file with the type of its record copy, not `spec`', () => {
    const cwd = dirOf(home, 'skill-branch');
    fs.writeFileSync(
      workspaceFilePath(home),
      JSON.stringify({ projects: [{ id: 'skill-branch', path: 'skill-branch', projectType: 'skill' }], plugins: [] }),
    );
    const view = new WorkspaceRegistry(registryHome).openView('team');
    const project = view.projects.find((p) => p.id === 'skill-branch')!;
    // The background build stops at «needs activation», not at a type mismatch.
    expect(backgroundActivationSteps(registry, project, view)).toEqual({ state: 'needs-activation', needs: ['config-missing'] });
    const result = activateProject(registry, view, project);
    expect(result.configCreated).toBe(true);
    expect(result.type.entry.slug).toBe('skill');
    const file = JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')) as Record<string, unknown>;
    expect(file.projectType).toBe('skill');
  });

  it('[ac:ac-projekt-zarejestrowany-ktory-nie-ma-c] a registered project without config.json whose record carries no copy gets `spec`', () => {
    const cwd = dirOf(home, 'plain');
    fs.writeFileSync(workspaceFilePath(home), JSON.stringify({ projects: [{ id: 'plain', path: 'plain' }], plugins: [] }));
    const view = new WorkspaceRegistry(registryHome).openView('team');
    const project = view.projects.find((p) => p.id === 'plain')!;
    const result = activateProject(registry, view, project);
    expect(result.type.entry.slug).toBe('spec');
    expect(JSON.parse(fs.readFileSync(configPath(cwd), 'utf8')).projectType).toBe('spec');
  });
});
