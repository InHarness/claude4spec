import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectContextCache } from './context-cache.js';
import {
  ProjectAddressingError,
  createCrossProjectReader,
  type DispatchTarget,
  type ProjectAddressingDeps,
} from './project-addressing.js';
import type { BackgroundBuildResult } from './bootstrap.js';
import type { ProjectContext } from './project-context.js';
import type { ProjectRecord } from './types.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';

/**
 * 2.1.193 — M31 `bblc0pf2` ("Krok dopuszczalności zlecenia pracy", "Wydanie
 * kontekstu dla zlecenia tury") and M43 `cvxpoeqm` (the dispatch variant of
 * `project-addressing`), over a real context cache whose background builds the
 * test settles by hand — so "waits for the build", "no activation" and "no
 * move in the queue" are read off the cache itself.
 *
 * Workspace: A (current, plain spec type — no `cross-project-read`), B (spec),
 * C (spec), D (no pages, no entities).
 */

const TYPES: Record<string, readonly string[]> = {
  spec: ['pages', 'entities'],
  'no-pages': ['code-root'],
};
const capabilitiesOfCopy = (copy: string | undefined) => {
  const caps = TYPES[copy ?? 'spec'];
  return caps ? projectCapabilitySet(caps) : null;
};
const record = (id: string, projectType: string): ProjectRecord => ({ id, cwd: `/projects/${id}`, projectType });

function fakeCtx(id: string): ProjectContext {
  return { projectId: id, hasInFlightTurn: () => false, dispose: vi.fn(async () => {}) } as unknown as ProjectContext;
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const caches: ProjectContextCache[] = [];
afterEach(async () => {
  for (const c of caches.splice(0)) await c.disposeAll();
});

type Outcome = 'ready' | 'needs-activation' | 'failed';

/** A cache whose background builds wait until the test settles them with `finish(id, outcome)`. */
function manualCache() {
  const activated: string[] = [];
  const started: string[] = [];
  const pending = new Map<string, (o: Outcome) => void>();
  const cache = new ProjectContextCache(
    async (p) => {
      activated.push(p.id);
      return fakeCtx(p.id);
    },
    {
      background: (p, signal) =>
        new Promise<BackgroundBuildResult<ProjectContext>>((resolve, reject) => {
          started.push(p.id);
          signal.addEventListener('abort', () => reject(signal.reason as Error));
          pending.set(p.id, (o) => {
            pending.delete(p.id);
            if (o === 'ready') resolve({ state: 'ready', context: fakeCtx(p.id) });
            else if (o === 'needs-activation') resolve({ state: 'needs-activation', needs: [] });
            else reject(new Error('boom'));
          });
        }),
    },
  );
  caches.push(cache);
  const finish = async (id: string, o: Outcome) => {
    await flush();
    const settle = pending.get(id);
    if (!settle) throw new Error(`no build of ${id} in progress`);
    settle(o);
    await flush();
    await flush();
  };
  return { cache, activated, started, finish };
}

function depsOf(cache: ProjectContextCache | undefined, workspace: () => ProjectRecord[]): ProjectAddressingDeps {
  return {
    currentProjectId: 'A',
    currentCapabilities: capabilitiesOfCopy('spec')!,
    workspaceProjects: workspace,
    capabilitiesOfCopy,
    ...(cache
      ? {
          withReleasedContext: (id, call) => cache.withReleasedContext(id, call),
          awaitBuildEnd: (id) => cache.awaitBuildEnd(id),
        }
      : {}),
  };
}

async function refusal(p: Promise<unknown>): Promise<ProjectAddressingError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ProjectAddressingError);
  return err as ProjectAddressingError;
}

const targetId = async (t: DispatchTarget) => (t.foreign ? `foreign:${t.context.projectId}` : `own:${t.projectId}`);

const WORKSPACE = [record('A', 'spec'), record('B', 'spec'), record('C', 'spec'), record('D', 'no-pages')];

describe('project-addressing — the work-dispatch variant of the admissibility step (M31 bblc0pf2, M43 cvxpoeqm)', () => {
  it('a project equal to the current one, or none, runs on the current project', async () => {
    const dispatcher = createCrossProjectReader(depsOf(undefined, () => WORKSPACE));
    expect(await dispatcher.dispatch(undefined, targetId)).toBe('own:A');
    expect(await dispatcher.dispatch('A', targetId)).toBe('own:A');
  });

  it('point 1 does not refuse and point 3 requires no capability of the target: a project without cross-project-read dispatches to a project without pages', async () => {
    const { cache, finish } = manualCache();
    cache.start(WORKSPACE.slice(1));
    await finish('B', 'ready');
    await finish('C', 'ready');
    await finish('D', 'ready');
    const dispatcher = createCrossProjectReader(depsOf(cache, () => WORKSPACE));
    expect(dispatcher.enabled).toBe(false);
    expect(await dispatcher.dispatch('D', targetId)).toBe('foreign:D');
    expect(await dispatcher.dispatch('B', targetId)).toBe('foreign:B');
  });

  it('an id outside the workspace → PROJECT_NOT_IN_WORKSPACE, the call not run', async () => {
    const call = vi.fn(targetId);
    const err = await refusal(createCrossProjectReader(depsOf(undefined, () => WORKSPACE)).dispatch('ghost', call));
    expect(err.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(err.hint).toContain('A, B, C, D');
    expect(call).not.toHaveBeenCalled();
  });

  it('[ac:ac-narzedzie-zlecajace-prace-z-project-p] a target in build is waited for, without moving it in the queue, and the work runs in its context once ready', async () => {
    const { cache, finish, started, activated } = manualCache();
    cache.start(WORKSPACE.slice(1)); // B builds, C and D queued in that order
    await flush();
    expect(cache.peekStates().get('B')).toBe('building');
    const dispatcher = createCrossProjectReader(depsOf(cache, () => WORKSPACE));
    let done = false;
    const dispatched = dispatcher.dispatch('D', targetId).then((v) => {
      done = true;
      return v;
    });
    await finish('B', 'ready');
    // D was not promoted: C builds next, as before the dispatch
    expect(started).toEqual(['B', 'C']);
    expect(done).toBe(false);
    await finish('C', 'ready');
    expect(done).toBe(false);
    await finish('D', 'ready');
    expect(await dispatched).toBe('foreign:D');
    expect(activated).toEqual([]);
  });

  it('[ac:ac-narzedzie-zlecajace-prace-z-project-p-2] a target that needs activation → PROJECT_NOT_READY with needs-activation, never activated — also when it ends so after the wait', async () => {
    const { cache, finish, activated } = manualCache();
    cache.start(WORKSPACE.slice(1));
    const dispatcher = createCrossProjectReader(depsOf(cache, () => WORKSPACE));
    const waiting = dispatcher.dispatch('B', targetId);
    await finish('B', 'needs-activation');
    const err = await refusal(waiting);
    expect(err.code).toBe('PROJECT_NOT_READY');
    expect(err.extra?.state).toBe('needs-activation');
    const again = await refusal(dispatcher.dispatch('B', targetId));
    expect(again.extra?.state).toBe('needs-activation');
    await flush();
    expect(activated).toEqual([]);
    expect(cache.peekStates().get('B')).toBe('needs-activation');
  });

  it('a target whose build failed → PROJECT_NOT_READY with failed, no retry of the build', async () => {
    const { cache, finish, started } = manualCache();
    cache.start([WORKSPACE[1]!]);
    const dispatcher = createCrossProjectReader(depsOf(cache, () => WORKSPACE));
    const waiting = dispatcher.dispatch('B', targetId);
    await finish('B', 'failed');
    expect((await refusal(waiting)).extra?.state).toBe('failed');
    expect((await refusal(dispatcher.dispatch('B', targetId))).extra?.state).toBe('failed');
    expect(started).toEqual(['B']);
  });

  it('a target removed from the workspace while waited for → PROJECT_NOT_IN_WORKSPACE', async () => {
    const { cache } = manualCache();
    let workspace = [...WORKSPACE];
    cache.start(workspace.slice(1));
    await flush();
    const dispatcher = createCrossProjectReader(depsOf(cache, () => workspace));
    const waiting = dispatcher.dispatch('C', targetId);
    await flush();
    workspace = workspace.filter((p) => p.id !== 'C');
    cache.remove('C');
    expect((await refusal(waiting)).code).toBe('PROJECT_NOT_IN_WORKSPACE');
  });

  it('a project of the workspace the cache holds no entry for yet → PROJECT_NOT_READY with building, not PROJECT_NOT_IN_WORKSPACE', async () => {
    const { cache, activated } = manualCache();
    cache.start([WORKSPACE[1]!]); // C, D are in the workspace but not handed to the cache
    await flush();
    const call = vi.fn(targetId);
    const err = await refusal(createCrossProjectReader(depsOf(cache, () => WORKSPACE)).dispatch('C', call));
    expect(err.code).toBe('PROJECT_NOT_READY');
    expect(err.extra?.state).toBe('building');
    expect(call).not.toHaveBeenCalled();
    expect(activated).toEqual([]);
  });

  it('without a way to wait, a target in build answers PROJECT_NOT_READY with building', async () => {
    const { cache } = manualCache();
    cache.start(WORKSPACE.slice(1));
    await flush();
    const deps = depsOf(cache, () => WORKSPACE);
    delete deps.awaitBuildEnd;
    const err = await refusal(createCrossProjectReader(deps).dispatch('B', targetId));
    expect(err.extra?.state).toBe('building');
  });
});

describe('project-addressing — the release of a context for a dispatched turn (M31 bblc0pf2)', () => {
  it('[ac:ac-wydanie-kontekstu-dla-zlecenia-tury-p] passes for every ready project of the workspace, with no capability required of it', async () => {
    const { cache, finish } = manualCache();
    cache.start(WORKSPACE.slice(1));
    await finish('B', 'ready');
    await finish('C', 'ready');
    await finish('D', 'ready');
    const dispatcher = createCrossProjectReader(depsOf(cache, () => WORKSPACE));
    for (const id of ['B', 'C', 'D']) {
      expect(await dispatcher.forDelegatedTurn(id, async (ctx) => ctx.projectId)).toBe(id);
    }
  });

  it('[ac:ac-zlecenie-tury-z-project-spoza-workspa] an id outside the workspace → PROJECT_NOT_IN_WORKSPACE', async () => {
    const { cache } = manualCache();
    const call = vi.fn(async () => 'x');
    const err = await refusal(createCrossProjectReader(depsOf(cache, () => WORKSPACE)).forDelegatedTurn('ghost', call));
    expect(err.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(call).not.toHaveBeenCalled();
  });

  it('[ac:ac-zlecenie-tury-do-projektu-w-stanie-in] [ac:ac-wydanie-kontekstu-dla-zlecenia-tury-n] a target not ready → PROJECT_NOT_READY with the refusal state, at once, never built nor activated', async () => {
    const { cache, finish, activated, started } = manualCache();
    cache.start(WORKSPACE.slice(1)); // B builds; C, D queued
    await flush();
    const dispatcher = createCrossProjectReader(depsOf(cache, () => WORKSPACE));
    const queued = cache.peekStates();
    const building = await refusal(dispatcher.forDelegatedTurn('C', async () => 'x'));
    expect(building.code).toBe('PROJECT_NOT_READY');
    expect(building.extra?.state).toBe('building');
    expect(cache.peekStates()).toEqual(queued);
    await finish('B', 'needs-activation');
    const na = await refusal(dispatcher.forDelegatedTurn('B', async () => 'x'));
    expect(na.extra?.state).toBe('needs-activation');
    await finish('C', 'failed');
    expect((await refusal(dispatcher.forDelegatedTurn('C', async () => 'x'))).extra?.state).toBe('failed');
    await flush();
    expect(activated).toEqual([]);
    expect(started).toEqual(['B', 'C', 'D']);
  });

  it('the context released during the call → PROJECT_NOT_READY with disposed', async () => {
    const { cache, finish } = manualCache();
    cache.start([WORKSPACE[1]!]);
    await finish('B', 'ready');
    const dispatcher = createCrossProjectReader(depsOf(cache, () => WORKSPACE));
    const turn = dispatcher.forDelegatedTurn('B', () => new Promise<string>(() => {}));
    await flush();
    cache.invalidate('B');
    const err = await refusal(turn);
    expect(err.code).toBe('PROJECT_NOT_READY');
    expect(err.extra?.state).toBe('disposed');
  });
});

describe('ProjectContextCache.awaitBuildEnd (M31 bblc0pf2)', () => {
  it('answers settled for a project out of the build, removed for an unknown one, and waits through an invalidation', async () => {
    const { cache, finish } = manualCache();
    expect(await cache.awaitBuildEnd('B')).toBe('removed');
    cache.start([WORKSPACE[1]!]);
    await flush();
    let outcome: string | undefined;
    void cache.awaitBuildEnd('B').then((o) => (outcome = o));
    cache.invalidate('B'); // the build in progress is dropped; a successor is queued
    await finish('B', 'ready'); // the dropped build ends — not the end the wait is for
    expect(outcome).toBeUndefined();
    await finish('B', 'ready');
    expect(outcome).toBe('settled');
    expect(await cache.awaitBuildEnd('B')).toBe('settled');
  });

  it('is rejected by the shutdown', async () => {
    const { cache } = manualCache();
    cache.start([WORKSPACE[1]!]);
    await flush();
    const waiting = cache.awaitBuildEnd('B');
    await cache.disposeAll();
    await expect(waiting).rejects.toThrow(/shutting down/);
  });
});
