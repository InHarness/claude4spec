import { afterEach, describe, expect, it, vi } from 'vitest';
import express, { Router } from 'express';
import request from 'supertest';
import { ProjectContextCache, FAILED_BUILD_WINDOW_MS } from '../workspace/context-cache.js';
import type { BackgroundBuildResult } from '../workspace/bootstrap.js';
import type { ProjectContext } from '../workspace/project-context.js';
import type { ProjectRecord } from '../workspace/types.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { codeSpecProjectsRouter } from './code-spec-projects.js';
import { CODE_SPEC_PROJECT_STATUSES, type CodeSpecProjectsResponse } from '../../shared/code-spec-projects.js';

/**
 * 2.1.93 — M64 Code Spec Projects: `GET /api/code-spec-projects` (endpoint
 * `get-api-code-spec-projects`), the `rest` rendering of
 * `list_code_spec_projects`, over a REAL M31 cache (`ProjectContextCache`)
 * whose background builds are doubles held open until the test lets them end —
 * so the queue's order is read off the order in which builds START, and an
 * activation (the build with writes) is recorded. The capability sets come
 * from the host type registry (M57), for the type from the copy in the project
 * record. The workspace composition and the config key are plain values.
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
function rig(opts: { composition: ProjectRecord[]; specProjects: string[]; current?: string; names?: Record<string, string> }) {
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
  const config = { specProjects: [...opts.specProjects] };
  const getSpy = vi.spyOn(cache, 'get');
  const readStatesSpy = vi.spyOn(cache, 'readStates');
  const invalidateSpy = vi.spyOn(cache, 'invalidate');
  const enqueueSpy = vi.spyOn(cache, 'enqueue');
  const app = express().use(
    '/api/code-spec-projects',
    codeSpecProjectsRouter({
      currentProjectId: opts.current ?? 'code',
      readSpecProjects: () => config.specProjects,
      workspaceProjects: () => opts.composition,
      // As the server wires it (2.1.95): the read of the workspace's project states.
      states: () => cache.readStates(),
      // As the server wires it: the name of a READY project only, never waited for.
      readyName: (id) => (cache.getLive(id) ? (names[id] ?? null) : null),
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

  it('[ac:m64-list-file-order] the list of specification projects has the order of the entries in the config file — not the composition order', async () => {
    const r = rig({
      composition: [record('a'), record('b'), record('c')],
      specProjects: ['c', 'a', 'b'],
    });
    expect((await r.list()).projects.map((p) => p.id)).toEqual(['c', 'a', 'b']);
    // The file is read per request: a new order is the next read's order.
    r.config.specProjects = ['b', 'c', 'a'];
    expect((await r.list()).projects.map((p) => p.id)).toEqual(['b', 'c', 'a']);
  });

  it('[ac:m64-edge-duplicate-id] a duplicate `id` in the config file gives one entry of the list, at its first position', async () => {
    const r = rig({ composition: [record('a'), record('b')], specProjects: ['a', 'b', 'a', 'b', 'a'] });
    const data = await r.list();
    expect(data.projects.map((p) => p.id)).toEqual(['a', 'b']);
    expect(data.projects.filter((p) => p.id === 'a')).toHaveLength(1);
  });

  it('[ac:m64-edge-current-id] the current project\'s `id` written in the file does not reach the list of specification projects (nor the candidates)', async () => {
    const r = rig({
      composition: [record('code', 'spec'), record('a')],
      specProjects: ['code', 'a', 'code'],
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
    expect(r.config.specProjects).toEqual(['removed', 'a']);
  });

  it('[ac:m64-edge-no-briefs] an entry of a project whose type lacks the `briefs` capability has status `no-briefs` — whatever its build state', async () => {
    const r = rig({
      composition: [record('cb', 'codebase'), record('sk', 'skill'), record('ws', 'writing-style'), record('sp', 'spec')],
      specProjects: ['cb', 'sk', 'ws', 'sp'],
      names: { cb: 'CB', sk: 'SK' },
    });
    r.cache.start([record('cb', 'codebase'), record('sk', 'skill')]);
    await flush();
    await r.finish('cb'); // ready — and still `no-briefs`
    const data = await r.list();
    expect(data.projects.map((p) => [p.id, p.status])).toEqual([
      ['cb', 'no-briefs'],
      ['sk', 'no-briefs'],
      ['ws', 'no-briefs'],
      ['sp', 'building'],
    ]);
    expect(data.projects[0]!.projectType).toBe('codebase');
    expect(data.projects[0]!.name).toBeNull();
  });

  it('[ac:m64-candidates-only-briefs] candidates are only projects whose type has `briefs` — outside the list, without the current one, in composition order', async () => {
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
    expect(data.candidates.map((c) => c.id)).toEqual(['s2', 's1']);
    const types = hostProjectTypeRegistry();
    for (const c of data.candidates) expect(types.capabilitiesOfCopy(c.projectType)?.has('briefs'), c.id).toBe(true);
    expect(data.candidates.map((c) => c.projectType)).toEqual(['spec', 'spec']);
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

describe('M57 L20 — the capability set handed to M64 (2.1.93, `y7od19e7`)', () => {
  it('[section:y7od19e7] the type registry hands out the capability set of the type a record copy names, absent copy = `spec`, unknown slug = null', () => {
    const types = hostProjectTypeRegistry();
    expect([...types.capabilitiesOfCopy(undefined)!].sort()).toEqual(['briefs', 'entities', 'multi-root', 'pages']);
    expect([...types.capabilitiesOfCopy('spec')!].sort()).toEqual(['briefs', 'entities', 'multi-root', 'pages']);
    // 2.1.103 (M61 `ed29txvc`): `code-write` (M65) next to `code-root`.
    expect([...types.capabilitiesOfCopy('codebase')!]).toEqual(['code-root', 'code-write']);
    expect(types.capabilitiesOfCopy('skill')!.has('briefs')).toBe(false);
    expect(types.capabilitiesOfCopy('not-a-type')).toBeNull();
  });
});
