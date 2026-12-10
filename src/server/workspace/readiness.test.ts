import { afterEach, describe, expect, it, vi } from 'vitest';
import express, { Router } from 'express';
import request from 'supertest';
import { ProjectContextCache } from './context-cache.js';
import { workspaceReadiness } from './readiness.js';
import { workspaceRouter } from './routes.js';
import type { BackgroundBuildResult } from './bootstrap.js';
import type { ProjectContext } from './project-context.js';
import type { WorkspaceRegistry } from './registry.js';
import type { ProjectRecord, WorkspaceRecord } from './types.js';
import type { PluginLoadRecord } from '../core/plugin-host/loader.js';
import type { WorkspaceNotReadyError, WorkspaceReadinessResponse } from '../../shared/workspace-readiness.js';

/**
 * 2.1.116 — M31 `m06sqld7` (workspace readiness), endpoint
 * `get-api-workspace-readiness`, DTOs `workspace-readiness-response` and
 * `workspace-not-ready-error`; M01 `dsh8ezbz` (readiness is the third path to
 * the activation) and `rrtctg82` (no path opens a browser).
 *
 * The cache is the real one; the builds are doubles. A background build ends
 * the way the test names per project, optionally held open by a gate; the
 * build with writes (the activation) is recorded and always ends ready.
 */

type Outcome = 'ready' | 'needs-activation' | { fail: string };

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => (resolve = res));
  return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const HOME = '/home/team';
const record = (id: string, cwd = `${HOME}/${id}`): ProjectRecord => ({ id, cwd });

function fakeCtx(id: string, overlayRecords: PluginLoadRecord[] = []): ProjectContext {
  return {
    projectId: id,
    router: Router(),
    hasInFlightTurn: () => false,
    dispose: vi.fn(async () => {}),
    overlayRecords,
  } as unknown as ProjectContext;
}

const caches: ProjectContextCache[] = [];
afterEach(async () => {
  for (const cache of caches.splice(0)) await cache.disposeAll();
});

function harness(opts: {
  projects: ProjectRecord[];
  outcomes?: Record<string, Outcome>;
  gates?: Record<string, Promise<void>>;
  overlays?: Record<string, PluginLoadRecord[]>;
  trust?: Record<string, boolean>;
  home?: string | undefined;
}) {
  const activated: string[] = [];
  const backgroundBuilt: string[] = [];
  const overlays = opts.overlays ?? {};
  const cache = new ProjectContextCache(
    async (p) => {
      activated.push(p.id);
      return fakeCtx(p.id, overlays[p.id]);
    },
    {
      background: async (p): Promise<BackgroundBuildResult<ProjectContext>> => {
        backgroundBuilt.push(p.id);
        await opts.gates?.[p.id];
        const outcome = opts.outcomes?.[p.id] ?? 'ready';
        if (outcome === 'needs-activation') return { state: 'needs-activation', needs: ['config-missing'] };
        if (typeof outcome === 'object') throw new Error(outcome.fail);
        return { state: 'ready', context: fakeCtx(p.id, overlays[p.id]) };
      },
    },
  );
  caches.push(cache);
  const home = 'home' in opts ? opts.home : HOME;
  const workspace = {
    name: 'team',
    mode: 'prod',
    defaultPort: 4601,
    ...(home !== undefined ? { home } : {}),
    projects: opts.projects,
  } as unknown as WorkspaceRecord;
  const registry = {
    getWorkspace: () => workspace,
    getProjectTrust: (_ws: WorkspaceRecord, id: string) => opts.trust?.[id],
    getProject: (_ws: WorkspaceRecord, id: string) => opts.projects.find((p) => p.id === id) ?? null,
  } as unknown as WorkspaceRegistry;
  // The home's repository is `/home/team`; anything else lies in another one.
  const repoRoot = (dir: string) => (dir === HOME || dir.startsWith(`${HOME}/`) ? HOME : '/elsewhere');
  const readiness = () => workspaceReadiness({ registry, workspace, cache, repoRoot });
  return { cache, activated, backgroundBuilt, workspace, registry, readiness };
}

describe('[section:m06sqld7] workspace readiness (M31, 2.1.116)', () => {
  it('waits until every project of the home repository has left «queued» and «building», then answers the list as success', async () => {
    const gate = deferred();
    const h = harness({ projects: [record('api'), record('docs')], gates: { api: gate.promise } });
    h.cache.start(h.workspace.projects);

    let done = false;
    const outcome = h.readiness().then((o) => {
      done = true;
      return o;
    });
    for (let i = 0; i < 5; i++) await flush();
    expect(done).toBe(false);
    expect(h.cache.peekStates().get('api')).toBe('building');

    gate.resolve();
    const result = await outcome;
    expect(result.ready).toBe(true);
    expect(result.projects).toEqual([
      { projectId: 'api', path: 'api', state: 'ready' },
      { projectId: 'docs', path: 'docs', state: 'ready' },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('builds a project that has no state in the cache yet (readiness before the queue got it)', async () => {
    const h = harness({ projects: [record('api')] });
    const result = await h.readiness();
    expect(result).toEqual({ ready: true, projects: [{ projectId: 'api', path: 'api', state: 'ready' }], warnings: [] });
  });

  it('[section:dsh8ezbz] activates a project in «needs activation» and waits for the end of its build — the third path to the activation', async () => {
    const h = harness({ projects: [record('api'), record('docs')], outcomes: { docs: 'needs-activation' } });
    h.cache.start(h.workspace.projects);
    while (h.cache.peekStates().get('docs') !== 'needs-activation') await flush();
    expect(h.activated).toEqual([]);

    const result = await h.readiness();

    expect(h.activated).toEqual(['docs']);
    expect(result.ready).toBe(true);
    expect(result.projects.find((p) => p.projectId === 'docs')).toEqual({ projectId: 'docs', path: 'docs', state: 'ready' });
    expect(h.cache.peekStates().get('docs')).toBe('ready');
  });

  it('[ac:ac-gotowosc-workspace-u-nie-aktywuje-pro] [ac:ac-wynik-gotowosci-workspace-u-niesie-os] skips a project outside the home repository with a warning and does not wait for it', async () => {
    const gate = deferred(); // never resolved: readiness must not wait for `ext`
    const h = harness({
      projects: [record('api'), record('ext', `${HOME}/vendor/ext`)],
      gates: { ext: gate.promise },
    });
    // `ext` lies in a nested repository of its own.
    const repoRoot = (dir: string) => (dir.startsWith(`${HOME}/vendor/ext`) ? `${HOME}/vendor/ext` : HOME);
    const result = await workspaceReadiness({ registry: h.registry, workspace: h.workspace, cache: h.cache, repoRoot });
    expect(result.ready).toBe(true);
    expect(result.projects).toEqual([{ projectId: 'api', path: 'api', state: 'ready' }]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("'ext'");
    expect(result.warnings[0]).toContain('vendor/ext');
    expect(h.backgroundBuilt).not.toContain('ext');
    gate.resolve();
  });

  it('[ac:ac-gotowosc-workspace-u-nie-aktywuje-pro] [ac:ac-wynik-gotowosci-workspace-u-niesie-os] does not activate a project in «needs activation» whose repository root differs from the home\'s, and warns about it', async () => {
    const h = harness({
      projects: [record('api'), record('ext', '/elsewhere/ext')],
      outcomes: { ext: 'needs-activation' },
    });
    h.cache.start(h.workspace.projects);
    while (h.cache.peekStates().get('ext') !== 'needs-activation') await flush();

    const result = await h.readiness();

    expect(h.activated).toEqual([]);
    expect(h.cache.peekStates().get('ext')).toBe('needs-activation');
    expect(result.ready).toBe(true);
    expect(result.projects).toEqual([{ projectId: 'api', path: 'api', state: 'ready' }]);
    expect(result.warnings).toEqual([
      "project 'ext' (/elsewhere/ext) does not lie in the git repository of the workspace's home; readiness skipped it",
    ]);
  });

  it('a failed build ends not ready, with the project, its state and the cause', async () => {
    const h = harness({ projects: [record('api'), record('docs')], outcomes: { docs: { fail: 'config.json is broken' } } });
    h.cache.start(h.workspace.projects);
    const result = await h.readiness();
    expect(result.ready).toBe(false);
    expect(result.projects).toEqual([
      { projectId: 'api', path: 'api', state: 'ready' },
      { projectId: 'docs', path: 'docs', state: 'failed', reason: 'config.json is broken' },
    ]);
  });

  it('[section:854vqiup] reads the overlay verdict of a trusted project: positive when every overlay package loaded, negative otherwise; an untrusted project has none', async () => {
    const h = harness({
      projects: [record('good'), record('bad'), record('plain')],
      trust: { good: true, bad: true, plain: false },
      overlays: {
        good: [{ package: 'local-ok', status: 'loaded' }],
        bad: [
          { package: 'local-ok', status: 'loaded', layer: 'overlay' },
          { package: 'local-broken', status: 'failed', code: 'PLUGIN_IMPORT_FAILED', reason: 'boom' },
        ],
      },
    });
    h.cache.start(h.workspace.projects);
    const result = await h.readiness();
    expect(result.projects).toEqual([
      { projectId: 'good', path: 'good', state: 'ready', overlayVerdict: 'positive' },
      { projectId: 'bad', path: 'bad', state: 'ready', overlayVerdict: 'negative' },
      { projectId: 'plain', path: 'plain', state: 'ready' },
    ]);
    expect(result.ready).toBe(false);
  });
});

describe('[entity:get-api-workspace-readiness] GET /api/workspace/readiness', () => {
  const appOf = (h: ReturnType<typeof harness>) =>
    express()
      .use(express.json())
      .use(
        '/api',
        workspaceRouter({
          registry: h.registry,
          workspace: h.workspace,
          cache: h.cache,
          mode: 'prod',
          activateProject: async () => {
            throw new Error('not used');
          },
        }),
      );

  it('[entity:workspace-readiness-response] answers 200 with the projects and their states and the warnings', async () => {
    const h = harness({
      projects: [record('api'), record('docs')],
      trust: { api: true },
      overlays: { api: [{ package: 'local-ok', status: 'loaded', layer: 'overlay' }] },
    });
    h.cache.start(h.workspace.projects);
    const res = await request(appOf(h)).get('/api/workspace/readiness');
    expect(res.status).toBe(200);
    const body = res.body as WorkspaceReadinessResponse;
    expect(body).toEqual({
      projects: [
        { projectId: 'api', path: 'api', state: 'ready', overlayVerdict: 'positive' },
        { projectId: 'docs', path: 'docs', state: 'ready' },
      ],
      warnings: [],
    });
  });

  it('[entity:workspace-not-ready-error] answers 409 WORKSPACE_NOT_READY with every project and its state on a failed build', async () => {
    const h = harness({ projects: [record('api'), record('docs')], outcomes: { api: { fail: 'migration failed' } } });
    h.cache.start(h.workspace.projects);
    const res = await request(appOf(h)).get('/api/workspace/readiness');
    expect(res.status).toBe(409);
    const body = res.body as WorkspaceNotReadyError;
    expect(body.code).toBe('WORKSPACE_NOT_READY');
    expect(typeof body.error).toBe('string');
    expect(body.error).toContain('api');
    expect(body.projects).toEqual([
      { projectId: 'api', path: 'api', state: 'failed', reason: 'migration failed' },
      { projectId: 'docs', path: 'docs', state: 'ready' },
    ]);
    expect(body.warnings).toEqual([]);
  });

  it('answers 409 WORKSPACE_NOT_READY on a negative overlay verdict', async () => {
    const h = harness({
      projects: [record('api')],
      trust: { api: true },
      overlays: { api: [{ package: 'local-old', status: 'incompatible', layer: 'overlay' }] },
    });
    h.cache.start(h.workspace.projects);
    const res = await request(appOf(h)).get('/api/workspace/readiness');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('WORKSPACE_NOT_READY');
    expect(res.body.projects).toEqual([{ projectId: 'api', path: 'api', state: 'ready', overlayVerdict: 'negative' }]);
  });
});
