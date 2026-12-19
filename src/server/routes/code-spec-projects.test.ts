import { afterEach, describe, expect, it, vi } from 'vitest';
import express, { Router } from 'express';
import request from 'supertest';
import { ProjectContextCache, FAILED_BUILD_WINDOW_MS, type ProjectBuildState } from '../workspace/context-cache.js';
import type { BackgroundBuildResult } from '../workspace/bootstrap.js';
import type { ProjectContext } from '../workspace/project-context.js';
import type { ProjectRecord } from '../workspace/types.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { hostCapabilityRegistry } from '../project-types/capabilities.js';
import { codeSpecProjectsRouter } from './code-spec-projects.js';
import {
  CODE_SPEC_PROJECT_STATUSES,
  type CodeSpecProjectsResponse,
  type SpecProjectScopeResponse,
} from '../../shared/code-spec-projects.js';
import type { SpecProjectReadSource, SpecProjectReadsDeps } from '../code-spec-projects/spec-project-reads.js';
import type { ReleaseService } from '../services/release.js';
import { SPEC_PROJECTS_PACKAGE, type AccessConfig } from '../config.js';

/** An `access` relation whose entries hold the whole `#spec-projects` package, in the given order. */
const connectedTo = (...ids: string[]): AccessConfig =>
  Object.fromEntries(ids.map((id) => [id, { allow: [...SPEC_PROJECTS_PACKAGE] }]));

/**
 * 2.1.93 — M64 Code Spec Projects: `GET /api/code-spec-projects` (endpoint
 * `get-api-code-spec-projects`), the `rest` rendering of
 * `list_code_spec_projects`, over a REAL M31 cache (`ProjectContextCache`)
 * whose background builds are doubles held open until the test lets them end —
 * so the queue's order is read off the order in which builds START, and an
 * activation (the build with writes) is recorded. The capability sets come
 * from the host type registry (M57), for the type from the copy in the project
 * record. The workspace composition and the `access` relation (2.2.8) are
 * plain values.
 */

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: Error) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function fakeCtx(id: string): ProjectContext {
  return { projectId: id, cwd: `/projects/${id}`, router: Router(), hasInFlightTurn: () => false, dispose: vi.fn(async () => {}) } as unknown as ProjectContext;
}

const record = (id: string, projectType?: string): ProjectRecord => ({
  id,
  cwd: `/projects/${id}`,
  addedAt: '2026-11-18T00:00:00.000Z',
  ...(projectType ? { projectType } : {}),
});

const caches: ProjectContextCache[] = [];
afterEach(async () => {
  for (const cache of caches.splice(0)) await cache.disposeAll();
});

/** The cache, the code project's route over it, and the handles the tests drive. */
function rig(opts: {
  composition: ProjectRecord[];
  /** Shorthand: entries holding the whole package, in this order. */
  specProjects?: string[];
  /** 2.2.8: the `access` relation as the file holds it; wins over `specProjects`. */
  access?: AccessConfig;
  current?: string;
  names?: Record<string, string>;
  /** 2.1.121: the number of releases of a ready project (default 1). */
  releases?: Record<string, number>;
}) {
  let now = 0;
  const started: string[] = [];
  const activated: string[] = [];
  const open = new Map<string, Deferred<BackgroundBuildResult<ProjectContext>>>();
  const cache = new ProjectContextCache(
    async (p) => {
      activated.push(p.id);
      return fakeCtx(p.id);
    },
    {
      background: (p, signal) => {
        started.push(p.id);
        const d = deferred<BackgroundBuildResult<ProjectContext>>();
        open.set(p.id, d);
        signal.addEventListener('abort', () => d.reject(signal.reason as Error));
        return d.promise;
      },
      now: () => now,
    },
  );
  caches.push(cache);
  const types = hostProjectTypeRegistry();
  const names = opts.names ?? {};
  const config: { access: AccessConfig } = { access: opts.access ?? connectedTo(...(opts.specProjects ?? [])) };
  const getSpy = vi.spyOn(cache, 'get');
  const readStatesSpy = vi.spyOn(cache, 'readStates');
  const invalidateSpy = vi.spyOn(cache, 'invalidate');
  const enqueueSpy = vi.spyOn(cache, 'enqueue');
  const app = express().use(
    '/api/code-spec-projects',
    codeSpecProjectsRouter({
      currentProjectId: opts.current ?? 'code',
      readAccess: () => config.access,
      workspaceProjects: () => opts.composition,
      // As the server wires it (2.1.95): the read of the workspace's project states.
      states: () => cache.readStates(),
      // As the server wires it: the name of a READY project only, never waited for.
      readyName: (id) => (cache.getLive(id) ? (names[id] ?? null) : null),
      // 2.1.121 (M64 `nom564wa`): the number of releases of a READY project, from its context.
      readyReleaseCount: (id) => (cache.getLive(id) ? (opts.releases?.[id] ?? 1) : null),
      capabilitiesOfCopy: (copy) => types.capabilitiesOfCopy(copy),
    }),
  );
  const list = async (): Promise<CodeSpecProjectsResponse> => {
    const res = await request(app).get('/api/code-spec-projects');
    expect(res.status).toBe(200);
    return (res.body as { data: CodeSpecProjectsResponse }).data;
  };
  return {
    cache,
    app,
    config,
    started,
    activated,
    list,
    spies: { get: getSpy, readStates: readStatesSpy, invalidate: invalidateSpy, enqueue: enqueueSpy },
    finish: async (id: string) => {
      open.get(id)!.resolve({ state: 'ready', context: fakeCtx(id) });
      await flush();
    },
    fail: async (id: string, cause: string) => {
      open.get(id)!.reject(new Error(cause));
      await flush();
    },
    needsActivation: async (id: string) => {
      open.get(id)!.resolve({ state: 'needs-activation', needs: ['config-missing'] });
      await flush();
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('M64 — GET /api/code-spec-projects (2.1.93)', () => {
  it('[entity:get-api-code-spec-projects] [entity:code-spec-projects-response] [entity:code-spec-project-row] GET answers 200 with `{ data }` holding `projects` (id, name, projectType, status per row) and `candidates` (id, name, projectType)', async () => {
    const r = rig({
      composition: [record('code', 'codebase'), record('spec-a'), record('spec-b', 'spec')],
      specProjects: ['spec-a', 'ghost'],
      names: { 'spec-a': 'Spec A', 'spec-b': 'Spec B' },
    });
    r.cache.start([record('spec-a'), record('spec-b', 'spec')]);
    await flush();
    await r.finish('spec-a');

    const res = await request(r.app).get('/api/code-spec-projects');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(Object.keys(res.body)).toEqual(['data']);
    const data = res.body.data as CodeSpecProjectsResponse;
    expect(Object.keys(data).sort()).toEqual(['candidates', 'projects']);
    expect(data.projects).toEqual([
      // ready: the name from the ready context; the type copy (absent = `spec`).
      { id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready' },
      // not in the workspace: no name, no type copy.
      { id: 'ghost', name: null, projectType: null, status: 'not-in-workspace' },
    ]);
    for (const row of data.projects) {
      // 2.1.116: no `confirmed` field — the spec projects need no confirmation on the machine.
      expect(Object.keys(row).sort()).toEqual(['id', 'name', 'projectType', 'status']);
      expect(CODE_SPEC_PROJECT_STATUSES).toContain(row.status);
    }
    // spec-b is building (not ready): a candidate, its name `null`.
    expect(data.candidates).toEqual([{ id: 'spec-b', name: null, projectType: 'spec' }]);
    for (const c of data.candidates) expect(Object.keys(c).sort()).toEqual(['id', 'name', 'projectType']);
  });

  it('[entity:code-spec-project-row] each of the build states maps to its status: queued/building → building, needs activation, failed, ready (name only when ready)', async () => {
    const r = rig({
      composition: [record('a'), record('b'), record('c'), record('d')],
      specProjects: ['a', 'b', 'c', 'd'],
      names: { a: 'A', b: 'B', c: 'C', d: 'D' },
    });
    r.cache.start(['a', 'b', 'c', 'd'].map((id) => record(id)));
    await flush();
    await r.finish('a');
    await r.fail('b', 'boom');
    await r.needsActivation('c');
    // d is building now.
    const data = await r.list();
    expect(data.projects.map((p) => [p.id, p.status, p.name])).toEqual([
      ['a', 'ready', 'A'],
      ['b', 'failed', null],
      ['c', 'needs-activation', null],
      ['d', 'building', null],
    ]);
  });

  it('[entity:get-api-code-spec-projects] 2.1.116: the router has no confirmation write — `PUT /confirmation` is not a route (404), the list is unchanged by it', async () => {
    const r = rig({ composition: [record('a')], specProjects: ['a'] });
    const put = await request(r.app).put('/api/code-spec-projects/confirmation').send({ keep: [], confirm: ['a'] });
    expect(put.status).toBe(404);
    expect((await r.list()).projects).toEqual([{ id: 'a', name: null, projectType: 'spec', status: 'building' }]);
  });

  it('[ac:m64-list-file-order] 7.3-05: the list of specification projects has the append order of the `access` entries — not the composition order; a later entry goes to the end', async () => {
    const r = rig({
      composition: [record('a'), record('b'), record('c'), record('d')],
      specProjects: ['c', 'a', 'b'],
    });
    expect((await r.list()).projects.map((p) => p.id)).toEqual(['c', 'a', 'b']);
    // The file is read per request: an entry added later is the last row of the next read.
    r.config.access = { ...r.config.access, d: { allow: [...SPEC_PROJECTS_PACKAGE] } };
    expect((await r.list()).projects.map((p) => p.id)).toEqual(['c', 'a', 'b', 'd']);
    // A change of an existing entry does not move it.
    r.config.access = { ...r.config.access, a: { allow: [...SPEC_PROJECTS_PACKAGE, 'skills:read'] } };
    expect((await r.list()).projects.map((p) => p.id)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('[entity:code-spec-project-row] 7.3-01: an entry with part of the package (only `releases:read`) is not a row — its target is a candidate, so the card shows it unchecked', async () => {
    const r = rig({
      composition: [record('code', 'codebase'), record('part'), record('full'), record('denied')],
      access: {
        part: { allow: ['releases:read'] },
        full: { allow: [...SPEC_PROJECTS_PACKAGE] },
        // The package less `deny` is not the whole package either.
        denied: { allow: [...SPEC_PROJECTS_PACKAGE], deny: ['patches:write'] },
      },
    });
    const data = await r.list();
    expect(data.projects.map((p) => p.id)).toEqual(['full']);
    expect(data.candidates.map((c) => c.id)).toEqual(['part', 'denied']);
  });

  it('[entity:code-spec-project-row] 7.3-06: a relation with only a `"*"` entry holding the package gives an empty list; every `pages` project stays a candidate', async () => {
    const r = rig({
      composition: [record('code', 'codebase'), record('a'), record('b')],
      access: { '*': { allow: [...SPEC_PROJECTS_PACKAGE] } },
    });
    const data = await r.list();
    expect(data.projects).toEqual([]);
    expect(data.candidates.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('[ac:m64-edge-current-id] an `access` entry keyed by the current project\'s `id` does not reach the list of specification projects (nor the candidates)', async () => {
    const r = rig({
      composition: [record('code', 'spec'), record('a')],
      specProjects: ['code', 'a'],
      current: 'code',
    });
    const data = await r.list();
    expect(data.projects.map((p) => p.id)).toEqual(['a']);
    expect(data.projects.some((p) => p.id === 'code')).toBe(false);
    expect(data.candidates.some((c) => c.id === 'code')).toBe(false);
  });

  it('[ac:m64-edge-not-in-workspace] an entry of a project outside the workspace has status `not-in-workspace`; the entry stays', async () => {
    const r = rig({ composition: [record('a')], specProjects: ['removed', 'a'] });
    const data = await r.list();
    expect(data.projects[0]).toEqual({ id: 'removed', name: null, projectType: null, status: 'not-in-workspace' });
    expect(Object.keys(r.config.access)).toEqual(['removed', 'a']);
  });

  it('[ac:m64-edge-no-releases-without-pages] an entry of a READY project whose type lacks the `pages` capability has status `no-releases`; before it is ready, its build state', async () => {
    const r = rig({
      composition: [record('cb', 'codebase'), record('cb2', 'codebase'), record('sk', 'skill')],
      specProjects: ['cb', 'cb2', 'sk'],
      names: { cb: 'CB', sk: 'SK' },
    });
    r.cache.start([record('cb', 'codebase'), record('cb2', 'codebase'), record('sk', 'skill')]);
    await flush();
    await r.finish('cb');
    await r.finish('cb2');
    await r.finish('sk');
    const data = await r.list();
    expect(data.projects.map((p) => [p.id, p.status])).toEqual([
      ['cb', 'no-releases'],
      ['cb2', 'no-releases'],
      // A `skill` project has `pages`: with a release it is `ready`.
      ['sk', 'ready'],
    ]);
    expect(data.projects[0]!.projectType).toBe('codebase');
    // A built project: its name is known.
    expect(data.projects[0]!.name).toBe('CB');
    // The build states come first: a codebase project still building is `building`.
    const q = rig({ composition: [record('cb', 'codebase')], specProjects: ['cb'] });
    expect((await q.list()).projects.map((p) => p.status)).toEqual(['building']);
  });

  it('[ac:m64-edge-no-releases-empty] an entry of a READY project without any release has status `no-releases`', async () => {
    const r = rig({
      composition: [record('empty'), record('one')],
      specProjects: ['empty', 'one'],
      names: { empty: 'Empty', one: 'One' },
      releases: { empty: 0, one: 1 },
    });
    r.cache.start([record('empty'), record('one')]);
    await flush();
    await r.finish('empty');
    await r.finish('one');
    const data = await r.list();
    expect(data.projects.map((p) => [p.id, p.status, p.name])).toEqual([
      ['empty', 'no-releases', 'Empty'],
      ['one', 'ready', 'One'],
    ]);
  });

  it('[ac:m64-candidates-only-pages] candidates are only projects whose type has `pages` — outside the list, without the current one, in composition order', async () => {
    const r = rig({
      composition: [
        record('code', 'codebase'),
        record('s2', 'spec'),
        record('cb', 'codebase'),
        record('sk', 'skill'),
        record('listed'),
        record('ws', 'writing-style'),
        record('s1'),
        record('unknown', 'not-a-type'),
      ],
      specProjects: ['listed'],
      current: 'code',
    });
    const data = await r.list();
    expect(data.candidates.map((c) => c.id)).toEqual(['s2', 'sk', 'ws', 's1']);
    const types = hostProjectTypeRegistry();
    for (const c of data.candidates) expect(types.capabilitiesOfCopy(c.projectType)?.has('pages'), c.id).toBe(true);
    // Neither the codebase project nor an unknown type is a candidate.
    expect(data.candidates.some((c) => c.id === 'cb' || c.id === 'unknown')).toBe(false);
  });

  it('[ac:m64-read-no-activation] reading the list does not activate a project in the state «needs activation»: it stays there, no activation build runs, no context is made', async () => {
    const r = rig({ composition: [record('a'), record('b')], specProjects: ['a', 'b'] });
    r.cache.start([record('a'), record('b')]);
    await flush();
    await r.needsActivation('a');
    await r.finish('b');
    expect(r.cache.peekStates().get('a')).toBe('needs-activation');

    for (let i = 0; i < 3; i++) {
      const data = await r.list();
      expect(data.projects.find((p) => p.id === 'a')!.status).toBe('needs-activation');
    }
    await flush();
    expect(r.activated).toEqual([]);
    expect(r.cache.peekStates().get('a')).toBe('needs-activation');
    expect(r.cache.getLive('a')).toBeNull();
    // No request to the project was made at all.
    expect(r.spies.get).not.toHaveBeenCalled();
    expect(r.started).toEqual(['a', 'b']);
  });

  it('[ac:m64-read-keeps-build-queue] reading the list does not change the build queue\'s order — no listed project is moved to the front — except a project in the error state past its failed-build window, which goes to the end of the queue and is rebuilt without activation', async () => {
    const r = rig({
      composition: ['a', 'b', 'c', 'd'].map((id) => record(id)),
      // The last queued projects listed first: a request to them would move them to the front.
      specProjects: ['d', 'c', 'a'],
    });
    r.cache.start(['a', 'b', 'c', 'd'].map((id) => record(id)));
    await flush();
    await r.fail('a', 'broken');
    expect(r.started).toEqual(['a', 'b']);
    // The start queued every project; only what the reads do counts from here.
    for (const spy of Object.values(r.spies)) spy.mockClear();

    // Within the failed-build window: the read leaves the failed project failed and the queue as it is.
    let data = await r.list();
    await r.list();
    await flush();
    expect(data.projects.find((p) => p.id === 'a')!.status).toBe('failed');
    expect(r.cache.peekStates().get('a')).toBe('failed');
    expect(r.started).toEqual(['a', 'b']);

    // Past the window: the read puts the failed project back in the queue — at its END, behind c and d.
    r.advance(FAILED_BUILD_WINDOW_MS + 1);
    data = await r.list();
    expect(data.projects.find((p) => p.id === 'a')!.status).toBe('building');
    expect(r.cache.peekStates().get('a')).toBe('queued');
    await r.finish('b');
    await r.list();
    await r.finish('c');
    await r.finish('d');
    expect(r.started).toEqual(['a', 'b', 'c', 'd', 'a']);
    await r.finish('a');
    expect(r.cache.peekStates().get('a')).toBe('ready');
    // The retry is the background build — no activation — and no request was sent to any project.
    expect(r.activated).toEqual([]);
    for (const spy of [r.spies.get, r.spies.invalidate, r.spies.enqueue]) expect(spy).not.toHaveBeenCalled();
    expect(r.spies.readStates).toHaveBeenCalled();
  });
});

/**
 * 2.1.121 — `GET /api/code-spec-projects/:specProject/scope` (endpoint
 * `get-api-code-spec-projects-scope`), the `rest` rendering of
 * `get_spec_project_scope`, over hand-built reads deps: one ready spec project
 * with two releases and two page roots, one in «needs activation».
 */
describe('M64 — GET /api/code-spec-projects/:specProject/scope (2.1.121)', () => {
  const rel = (id: number, name: string) => ({ id, name, description: `Release ${name}`, createdBy: 'user', createdAt: `2026-12-0${id}T00:00:00.000Z` });
  function scopeApp() {
    const types = hostProjectTypeRegistry();
    const releaseService = {
      listReleases: () => [rel(2, 'v2'), rel(1, 'v1')],
      resolveReleaseId: (name: string) => {
        if (name !== 'v1' && name !== 'v2') throw Object.assign(new Error(`release '${name}' not found`), { code: 'RELEASE_NOT_FOUND' });
        return name;
      },
      readReleaseDiff: async () => ({
        raw: { from: { id: 1, name: 'v1' }, to: { id: 2, name: 'v2' }, entities: [], pages: [] },
        fromSnap: null,
        toSnap: { release: rel(2, 'v2'), serializer_versions: {}, entities: [], pages: [] },
      }),
    } as unknown as ReleaseService;
    const source = { release: { releaseService, roots: () => [{ id: 'pages' }] } } as SpecProjectReadSource;
    const states = new Map<string, ProjectBuildState>([
      ['spec', 'ready'],
      ['sleepy', 'needs-activation'],
    ]);
    const deps: SpecProjectReadsDeps = {
      currentProjectId: 'code',
      readAccess: () => connectedTo('spec', 'sleepy'),
      workspaceProjects: () => [{ id: 'code', projectType: 'codebase' }, { id: 'spec' }, { id: 'sleepy' }],
      states: () => states,
      readyName: (id) => (id === 'spec' ? 'Spec' : null),
      readyReleaseCount: (id) => (id === 'spec' ? 2 : null),
      capabilitiesOfCopy: (copy) => types.capabilitiesOfCopy(copy),
      withReleasedSource: async <T,>(id: string, call: (s: SpecProjectReadSource, signal: AbortSignal) => Promise<T>) =>
        id === 'spec' ? { state: 'ready' as const, value: await call(source, new AbortController().signal) } : { state: null },
    };
    return express().use(
      '/api/code-spec-projects',
      codeSpecProjectsRouter({
        currentProjectId: 'code',
        readAccess: deps.readAccess,
        workspaceProjects: deps.workspaceProjects,
        states: deps.states,
        readyName: deps.readyName,
        capabilitiesOfCopy: deps.capabilitiesOfCopy,
        specProjects: deps,
      }),
    );
  }

  it('[entity:get-api-code-spec-projects-scope] [entity:spec-project-scope-response] GET answers 200 with `{ data }` holding the releases newest first, the window, and the page roots', async () => {
    const res = await request(scopeApp()).get('/api/code-spec-projects/spec/scope');
    expect(res.status).toBe(200);
    const data = (res.body as { data: SpecProjectScopeResponse }).data;
    expect(data).toEqual({
      releases: [
        { name: 'v2', description: 'Release v2', createdAt: '2026-12-02T00:00:00.000Z' },
        { name: 'v1', description: 'Release v1', createdAt: '2026-12-01T00:00:00.000Z' },
      ],
      total: 2,
      hasMore: false,
      roots: [{ rootId: 'pages' }],
    });
    const windowed = await request(scopeApp()).get('/api/code-spec-projects/spec/scope?from=v1&to=v2&limit=1');
    expect(windowed.status).toBe(200);
    const w = (windowed.body as { data: SpecProjectScopeResponse }).data;
    expect(w.releases.map((r) => r.name)).toEqual(['v2']);
    expect(w.hasMore).toBe(true);
    expect(w.roots).toEqual([{ rootId: 'pages', changedPages: 0 }]);
    expect(w.changedEntities).toBe(0);
    // `from=null` names the empty state.
    expect((await request(scopeApp()).get('/api/code-spec-projects/spec/scope?from=null&to=v1')).status).toBe(200);
  });

  it('[entity:get-api-code-spec-projects-scope] [criterion:7.3-07] refusals in the layer\'s envelope: no releases:read 403 ACCESS_DENIED, unavailable 409 with the status, half window and `current` 400', async () => {
    const app = scopeApp();
    const denied = await request(app).get('/api/code-spec-projects/other/scope');
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('ACCESS_DENIED');
    expect(denied.body.error.hint).toContain('#spec-projects');
    const unavailable = await request(app).get('/api/code-spec-projects/sleepy/scope');
    expect(unavailable.status).toBe(409);
    expect(unavailable.body.error.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(unavailable.body.error.status).toBe('needs-activation');
    for (const q of ['from=v1', 'to=v2', 'from=v1&to=current', 'limit=abc']) {
      const bad = await request(app).get(`/api/code-spec-projects/spec/scope?${q}`);
      expect(bad.status, q).toBe(400);
      expect(bad.body.error.code, q).toBe('VALIDATION');
    }
    const negative = await request(app).get('/api/code-spec-projects/spec/scope?offset=-1');
    expect(negative.status).toBe(400);
    expect(negative.body.error.code).toBe('INVALID_PAGINATION');
  });
});

describe('M57 L20 — the capability set handed to M64 (2.1.93, `y7od19e7`)', () => {
  it('[section:y7od19e7] the type registry hands out the capability set of the type a record copy names, absent copy = `spec`, unknown slug = null', () => {
    const types = hostProjectTypeRegistry();
    // 2.1.121: `briefs` moved from Specification (M58) to Codebase (M61).
    // 2.1.176 (M10 `sr593wes`): + `plans`.
    // 2.2.8 (M57 `rdztxzb8`): the Capability Model is the type's subjects and
    // switches plus every subject in every type; `workflow-dispatch` is gone.
    const everyType = hostCapabilityRegistry().subjects.inEveryType();
    expect([...types.capabilitiesOfCopy(undefined)!].sort()).toEqual(
      ['entities', 'multi-root', 'pages', 'patches', 'plans', ...everyType].sort(),
    );
    expect([...types.capabilitiesOfCopy('spec')!].sort()).toEqual(
      ['entities', 'multi-root', 'pages', 'patches', 'plans', ...everyType].sort(),
    );
    // 2.2.8: `code-root` → `sources`; `code-write` gone — brief implementation is `sources` + `commands` + `briefs`.
    expect([...types.capabilitiesOfCopy('codebase')!]).toEqual(['sources', 'briefs', 'commands', 'multi-root', ...everyType]);
    expect(types.capabilitiesOfCopy('skill')!.has('briefs')).toBe(false);
    expect(types.capabilitiesOfCopy('not-a-type')).toBeNull();
  });
});
