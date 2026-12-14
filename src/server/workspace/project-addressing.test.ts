import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectContextCache } from './context-cache.js';
import {
  CROSS_PROJECT_READ,
  ProjectAddressingError,
  createCrossProjectReader,
  type ProjectAddressingDeps,
  type ReadTarget,
} from './project-addressing.js';
import type { BackgroundBuildResult } from './bootstrap.js';
import type { ProjectContext } from './project-context.js';
import type { ProjectRecord } from './types.js';
import { hostCapabilityRegistry, projectCapabilitySet } from '../project-types/capabilities.js';
import { buildProjectTypeRegistry, hostProjectTypeRegistry } from '../project-types/registry.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { buildFieldRegistry } from '../settings/registry.js';
import { httpStatusForCode } from '../operations/error-codes.js';

/**
 * 2.1.167 — M31 `bblc0pf2` (the step of admissibility of reading another
 * project) and M43 `r7tzdg5b` (`project-addressing`, channel `internal`): the
 * order of the checks, the capabilities read from the record's type copy, and
 * the release's refusal states as `PROJECT_NOT_READY` — over a real context
 * cache, so "no activation, no move in the queue" is read off `peekStates()`.
 *
 * Workspace: A (current, test type with `cross-project-read`), B (spec: pages
 * + entities), C (skill-like: pages only), D (codebase-like: no pages).
 */

/** A test type registry: the copy names the type, the set carries what the type would. */
const TYPES: Record<string, readonly string[]> = {
  'test-cross': ['pages', 'entities', CROSS_PROJECT_READ],
  spec: ['pages', 'entities'],
  'pages-only': ['pages'],
  'no-pages': ['code-root'],
};
const capabilitiesOfCopy = (copy: string | undefined) => {
  const caps = TYPES[copy ?? 'spec'];
  return caps ? projectCapabilitySet(caps) : null;
};

const record = (id: string, projectType: string): ProjectRecord => ({ id, cwd: `/projects/${id}`, projectType });
const WORKSPACE = [record('A', 'test-cross'), record('B', 'spec'), record('C', 'pages-only'), record('D', 'no-pages')];

function fakeCtx(id: string): ProjectContext {
  return { projectId: id, hasInFlightTurn: () => false, dispose: vi.fn(async () => {}) } as unknown as ProjectContext;
}

const caches: ProjectContextCache[] = [];
afterEach(async () => {
  for (const c of caches.splice(0)) await c.disposeAll();
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A cache whose background builds end as `outcome` says (held open for `building`). */
function cacheWith(outcome: Record<string, 'ready' | 'needs-activation' | 'failed' | 'building'>) {
  const activated: string[] = [];
  const cache = new ProjectContextCache(
    async (p) => {
      activated.push(p.id);
      return fakeCtx(p.id);
    },
    {
      background: (p, signal) =>
        new Promise<BackgroundBuildResult<ProjectContext>>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason as Error));
          const o = outcome[p.id] ?? 'ready';
          if (o === 'ready') resolve({ state: 'ready', context: fakeCtx(p.id) });
          else if (o === 'needs-activation') resolve({ state: 'needs-activation', needs: [] });
          else if (o === 'failed') reject(new Error('boom'));
          // 'building': never settles until the shutdown aborts it
        }),
    },
  );
  caches.push(cache);
  return { cache, activated };
}

function depsOf(
  cache: ProjectContextCache | undefined,
  current = 'A',
  workspace: ProjectRecord[] = WORKSPACE,
): ProjectAddressingDeps {
  const own = workspace.find((p) => p.id === current)!;
  return {
    currentProjectId: current,
    currentCapabilities: capabilitiesOfCopy(own.projectType)!,
    workspaceProjects: () => workspace,
    capabilitiesOfCopy,
    ...(cache ? { withReleasedContext: (id, call) => cache.withReleasedContext(id, call) } : {}),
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

const readId = async (t: ReadTarget) => (t.foreign ? `foreign:${t.context.projectId}` : `own:${t.projectId}`);

describe('project-addressing — the admissibility step and the read executor (M31 bblc0pf2)', () => {
  it('[ac:ac-w-turze-projektu-z-cross-project-read] admits every workspace project with the required capability and runs the read in its context', async () => {
    const { cache } = cacheWith({});
    cache.start(WORKSPACE);
    await flush();
    const reader = createCrossProjectReader(depsOf(cache));
    expect(reader.enabled).toBe(true);
    expect(await reader.read('B', 'pages', readId)).toBe('foreign:B');
    expect(await reader.read('B', 'entities', readId)).toBe('foreign:B');
    expect(await reader.read('C', 'pages', readId)).toBe('foreign:C');
  });

  it('a project equal to the current one is the same as none', async () => {
    const reader = createCrossProjectReader(depsOf(undefined));
    expect(await reader.read('A', 'entities', readId)).toBe('own:A');
    expect(await reader.read(undefined, 'pages', readId)).toBe('own:A');
    // also without the capability: equal to the current project is never a refusal
    const plain = createCrossProjectReader(depsOf(undefined, 'B'));
    expect(plain.enabled).toBe(false);
    expect(await plain.read('B', 'pages', readId)).toBe('own:B');
  });

  it('[ac:ac-wywolanie-narzedzia-odczytu-z-project] a project without cross-project-read reading another one → PROJECT_READ_DENIED without a list', async () => {
    const { cache } = cacheWith({});
    cache.start(WORKSPACE);
    await flush();
    const call = vi.fn(readId);
    const err = await refusal(createCrossProjectReader(depsOf(cache, 'B')).read('C', 'pages', call));
    expect(err.code).toBe('PROJECT_READ_DENIED');
    expect(err.extra?.projects).toBeUndefined();
    expect(call).not.toHaveBeenCalled();
    // step 1 comes before step 2: an unknown id is denied the same way
    expect((await refusal(createCrossProjectReader(depsOf(cache, 'B')).read('ghost', 'pages', call))).code).toBe('PROJECT_READ_DENIED');
  });

  it('an id outside the workspace → PROJECT_NOT_IN_WORKSPACE', async () => {
    const err = await refusal(createCrossProjectReader(depsOf(undefined)).read('ghost', 'pages', readId));
    expect(err.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(err.hint).toContain('A, B, C, D');
  });

  it('[ac:ac-odczyt-w-turze-agenta-z-project-wskaz] [ac:ac-lista-projektow-w-odmowie-project-rea] a target without the required capability → PROJECT_READ_DENIED listing exactly the projects with it', async () => {
    const { cache } = cacheWith({});
    cache.start(WORKSPACE);
    await flush();
    const before = cache.peekStates();
    const reader = createCrossProjectReader(depsOf(cache));
    const entities = await refusal(reader.read('C', 'entities', readId));
    expect(entities.code).toBe('PROJECT_READ_DENIED');
    expect(entities.extra?.projects).toEqual(['A', 'B']);
    const pages = await refusal(reader.read('D', 'pages', readId));
    expect(pages.code).toBe('PROJECT_READ_DENIED');
    expect(pages.extra?.projects).toEqual(['A', 'B', 'C']);
    expect(cache.peekStates()).toEqual(before);
  });

  it('takes the target capabilities from the record type copy, not from its context', async () => {
    // no cache at all: the step decides steps 1–3 without any context
    const reader = createCrossProjectReader(depsOf(undefined));
    expect((await refusal(reader.read('D', 'pages', readId))).code).toBe('PROJECT_READ_DENIED');
    // an unknown type copy has no capabilities
    const odd = [...WORKSPACE, record('E', 'unknown-type')];
    const e = await refusal(createCrossProjectReader(depsOf(undefined, 'A', odd)).read('E', 'pages', readId));
    expect(e.code).toBe('PROJECT_READ_DENIED');
  });

  it('[ac:ac-odmowa-project-not-ready-przy-odczyci] [ac:ac-odmowa-project-not-ready-przy-odczyci-2] a refused release → PROJECT_NOT_READY with its state; no activation, no move in the queue', async () => {
    const { cache, activated } = cacheWith({ B: 'needs-activation', C: 'failed', D: 'building' });
    const ws = [...WORKSPACE, record('F', 'spec')];
    cache.start([ws[3]!, ws[1]!, ws[2]!, ws[4]!]); // D holds the queue: B, C, F stay queued
    await flush();
    const reader = createCrossProjectReader(depsOf(cache, 'A', ws));
    const queued = cache.peekStates();
    expect(queued.get('D')).toBe('building');
    expect(queued.get('B')).toBe('queued');
    const b = await refusal(reader.read('B', 'pages', readId));
    expect(b.code).toBe('PROJECT_NOT_READY');
    expect(b.extra?.state).toBe('building');
    expect((await refusal(reader.read('D', 'pages', readId))).extra?.state).toBe('building');
    expect(cache.peekStates()).toEqual(queued);
    await cache.disposeAll();

    const second = cacheWith({ B: 'needs-activation', C: 'failed' });
    second.cache.start(WORKSPACE.slice(1, 3));
    await flush();
    await flush();
    const reader2 = createCrossProjectReader(depsOf(second.cache));
    const states = second.cache.peekStates();
    expect(states.get('B')).toBe('needs-activation');
    const na = await refusal(reader2.read('B', 'entities', readId));
    expect(na.code).toBe('PROJECT_NOT_READY');
    expect(na.extra?.state).toBe('needs-activation');
    const failed = await refusal(reader2.read('C', 'pages', readId));
    expect(failed.extra?.state).toBe('failed');
    await flush();
    expect(second.activated).toEqual([]);
    expect(activated).toEqual([]);
    expect(second.cache.peekStates()).toEqual(states);
  });

  it('[ac:ac-zwolnienie-kontekstu-innego-projektu] the context released during the read → PROJECT_NOT_READY with state disposed', async () => {
    const { cache } = cacheWith({});
    cache.start(WORKSPACE);
    await flush();
    const reader = createCrossProjectReader(depsOf(cache));
    let release!: () => void;
    const reading = reader.read('B', 'pages', (t) => {
      release = () => cache.invalidate('B');
      return new Promise<string>(() => {
        void t;
      });
    });
    await flush();
    release();
    const err = await refusal(reading);
    expect(err.code).toBe('PROJECT_NOT_READY');
    expect(err.extra?.state).toBe('disposed');
  });

  it('a workspace project the cache holds no state for yet answers building', async () => {
    const { cache } = cacheWith({});
    const err = await refusal(createCrossProjectReader(depsOf(cache)).read('B', 'pages', readId));
    expect(err.extra?.state).toBe('building');
    expect(cache.peekStates().size).toBe(0);
  });

  it('a type of a real project-type registry with cross-project-read gets the same path through its capabilitiesOfCopy', async () => {
    // No host type carries `cross-project-read` at 2.1.167, so the registry is
    // the host entries plus one test type declaring it — built and validated
    // by the real `buildProjectTypeRegistry`.
    const registry = buildProjectTypeRegistry(
      [
        ...HOST_PROJECT_TYPE_ENTRIES,
        {
          slug: 'test-cross-reader',
          name: 'Test cross reader',
          description: 'd',
          position: 9999,
          icon: 'Circle',
          railLabel: 'Cross',
          promptDescription: 'p',
          capabilities: [CROSS_PROJECT_READ],
          onboarding: null,
          starterContent: null,
        },
      ],
      { capabilities: hostCapabilityRegistry(), fields: buildFieldRegistry() },
    );
    const types = registry.list().filter((t) => t.capabilities.includes(CROSS_PROJECT_READ));
    expect(types.map((t) => t.slug)).toEqual(['test-cross-reader']);
    // the host registry itself is unchanged by the test type
    expect(hostProjectTypeRegistry().capabilitiesOfCopy('test-cross-reader')).toBeNull();
    const ws = [record('A', 'test-cross-reader'), record('B', 'spec')];
    const { cache } = cacheWith({});
    cache.start(ws);
    await flush();
    const reader = createCrossProjectReader({
      currentProjectId: 'A',
      currentCapabilities: registry.capabilitiesOfCopy('test-cross-reader')!,
      workspaceProjects: () => ws,
      capabilitiesOfCopy: (copy) => registry.capabilitiesOfCopy(copy),
      withReleasedContext: (id, call) => cache.withReleasedContext(id, call),
    });
    expect(reader.enabled).toBe(true);
    expect(await reader.read('B', 'pages', readId)).toBe('foreign:B');
    expect(await reader.read('B', 'entities', readId)).toBe('foreign:B');
  });
});

describe('[ac:ac-regula-error-code-once-wymienia-wyjat] the project-addressing codes, declared once', () => {
  it('are mapped by the shared table', () => {
    expect(httpStatusForCode('PROJECT_NOT_IN_WORKSPACE')).toBe(404);
    expect(httpStatusForCode('PROJECT_READ_DENIED')).toBe(403);
    expect(httpStatusForCode('PROJECT_NOT_READY')).toBe(409);
    expect(httpStatusForCode('PROJECT_BUILD_FAILED')).toBe(500);
  });
});
