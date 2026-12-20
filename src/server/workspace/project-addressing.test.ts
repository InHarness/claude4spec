import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectContextCache } from './context-cache.js';
import {
  ProjectAddressingError,
  createCrossProjectReader,
  type ProjectAddressingDeps,
  type ReadTarget,
} from './project-addressing.js';
import type { BackgroundBuildResult } from './bootstrap.js';
import type { ProjectContext } from './project-context.js';
import type { ProjectRecord } from './types.js';
import type { CellMode } from '../../shared/project-types.js';
import type { AccessConfig } from '../config.js';
import { AccessDeniedError } from '../access/access-denied.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { httpStatusForCode, STATUS_FOR_CODE } from '../operations/error-codes.js';

/**
 * 2.1.167 — M31 `bblc0pf2` (the step of admissibility of reading another
 * project) and M43 `r7tzdg5b` (`project-addressing`, channel `internal`): the
 * order of the checks, the target's subjects read from the record's type copy,
 * and the release's refusal states as `PROJECT_NOT_READY` — over a real
 * context cache, so "no activation, no move in the queue" is read off
 * `peekStates()`.
 *
 * Workspace: A (current, a test type with `pages:read` / `entities:read`
 * toward others in mode `open`), B (spec: pages + entities), C (skill-like:
 * pages only), D (codebase-like: no pages).
 *
 * 2.2.8 (M31 `bblc0pf2`, M77 `v11xnvt3` / `3wkpfj2n`): step 1 is ONE access
 * evaluation in `call` mode of the read's cell toward the target, else
 * `ACCESS_DENIED { level, cell, target, hint }`; `PROJECT_READ_DENIED` is gone
 * — a target lacking the subject is level 3 of that evaluation.
 */

/** A test type registry: the copy names the type, the set carries what the type would. */
const TYPES: Record<string, readonly string[]> = {
  'test-cross': ['pages', 'entities'],
  'test-pick': ['pages', 'entities'],
  spec: ['pages', 'entities'],
  'pages-only': ['pages'],
  'no-pages': ['sources'],
};
/** The test types' modes toward others (every other type: none). */
const OTHERS: Record<string, Readonly<Record<string, CellMode>>> = {
  'test-cross': { 'pages:read': 'open', 'entities:read': 'open' },
  'test-pick': { 'pages:read': 'pick', 'entities:read': 'pick' },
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
  readAccess?: () => AccessConfig | undefined,
): ProjectAddressingDeps {
  const own = workspace.find((p) => p.id === current)!;
  return {
    currentProjectId: current,
    currentCapabilities: capabilitiesOfCopy(own.projectType)!,
    currentOthers: OTHERS[own.projectType ?? 'spec'] ?? {},
    ...(readAccess ? { readAccess } : {}),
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

async function accessRefusal(p: Promise<unknown>): Promise<AccessDeniedError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AccessDeniedError);
  expect((err as AccessDeniedError).code).toBe('ACCESS_DENIED');
  return err as AccessDeniedError;
}

const readId = async (t: ReadTarget) => (t.foreign ? `foreign:${t.context.projectId}` : `own:${t.projectId}`);

describe('project-addressing — the admissibility step and the read executor (M31 bblc0pf2)', () => {
  it('[ac:ac-w-turze-projektu-z-cross-project-read] admits every workspace project the evaluation passes and runs the read in its context', async () => {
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
    // also without the cell toward others: equal to the current project is never a refusal
    const plain = createCrossProjectReader(depsOf(undefined, 'B'));
    expect(plain.enabled).toBe(false);
    expect(await plain.read('B', 'pages', readId)).toBe('own:B');
  });

  it('[ac:ac-wywolanie-narzedzia-odczytu-z-project] [section:3wkpfj2n] a type with the cell toward others in mode none → ACCESS_DENIED at level 1, before PROJECT_NOT_IN_WORKSPACE', async () => {
    const { cache } = cacheWith({});
    cache.start(WORKSPACE);
    await flush();
    const call = vi.fn(readId);
    const err = await accessRefusal(createCrossProjectReader(depsOf(cache, 'B')).read('C', 'pages', call));
    expect(err.details).toMatchObject({ level: 1, cell: 'pages:read', target: 'C' });
    expect(err.details.hint).toEqual(expect.any(String));
    expect(err).not.toHaveProperty('extra');
    expect(call).not.toHaveBeenCalled();
    // step 1 comes before step 2: an unknown id is refused by the evaluation as well
    const ghost = await accessRefusal(createCrossProjectReader(depsOf(cache, 'B')).read('ghost', 'entities', call));
    expect(ghost.details).toMatchObject({ level: 1, cell: 'entities:read', target: 'ghost' });
  });

  it('an id outside the workspace the evaluation passes → PROJECT_NOT_IN_WORKSPACE', async () => {
    const err = await refusal(createCrossProjectReader(depsOf(undefined)).read('ghost', 'pages', readId));
    expect(err.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(err.hint).toContain('A, B, C, D');
  });

  it('[criterion:5.6-01] [section:v11xnvt3] [section:3wkpfj2n] a target without the subject → ACCESS_DENIED at level 3, no list of projects, nothing released', async () => {
    const { cache } = cacheWith({});
    cache.start(WORKSPACE);
    await flush();
    const before = cache.peekStates();
    const reader = createCrossProjectReader(depsOf(cache));
    const entities = await accessRefusal(reader.read('C', 'entities', readId));
    expect(entities.details).toMatchObject({ level: 3, cell: 'entities:read', target: 'C' });
    expect(entities).not.toHaveProperty('extra');
    const pages = await accessRefusal(reader.read('D', 'pages', readId));
    expect(pages.details).toMatchObject({ level: 3, cell: 'pages:read', target: 'D' });
    expect(cache.peekStates()).toEqual(before);
  });

  it('takes the target subjects from the record type copy, not from its context', async () => {
    // no cache at all: steps 1–2 are decided without any context
    const reader = createCrossProjectReader(depsOf(undefined));
    expect((await accessRefusal(reader.read('D', 'pages', readId))).details.level).toBe(3);
    // an unknown type copy is not a level of the evaluation: the release decides (no release here → building)
    const odd = [...WORKSPACE, record('E', 'unknown-type')];
    const e = await refusal(createCrossProjectReader(depsOf(undefined, 'A', odd)).read('E', 'pages', readId));
    expect(e.code).toBe('PROJECT_NOT_READY');
  });

  it('[criterion:5.6-01] [section:v11xnvt3] a pick cell: no relation entry → ACCESS_DENIED at level 2; an allow entry admits; the relation is read at every call', async () => {
    const { cache } = cacheWith({});
    const ws = [record('A', 'test-pick'), ...WORKSPACE.slice(1)];
    cache.start(ws);
    await flush();
    let access: AccessConfig | undefined;
    const readAccess = vi.fn(() => access);
    const reader = createCrossProjectReader(depsOf(cache, 'A', ws, readAccess));
    expect(reader.enabled).toBe(true);
    const denied = await accessRefusal(reader.read('B', 'pages', readId));
    expect(denied.details).toMatchObject({ level: 2, cell: 'pages:read', target: 'B' });
    // the user connects B for pages:read — the same reader sees it at the next call
    access = { B: { allow: ['pages:read'] } };
    expect(await reader.read('B', 'pages', readId)).toBe('foreign:B');
    expect((await accessRefusal(reader.read('B', 'entities', readId))).details.level).toBe(2);
    expect(readAccess.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('an open cell: a deny entry for the target → ACCESS_DENIED at level 2', async () => {
    const reader = createCrossProjectReader(depsOf(undefined, 'A', WORKSPACE, () => ({ B: { deny: ['entities:read'] } })));
    const denied = await accessRefusal(reader.read('B', 'entities', readId));
    expect(denied.details).toMatchObject({ level: 2, cell: 'entities:read', target: 'B' });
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
    expect((await refusal(reader.read('F', 'pages', readId))).extra?.state).toBe('building');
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

  it('2.2.8: with the host registry a type whose read cells toward others are none (spec) is refused at level 1; with the cells open, spec B is read', async () => {
    const registry = hostProjectTypeRegistry();
    const ws = [record('A', 'spec'), record('B', 'spec')];
    const { cache } = cacheWith({});
    cache.start(ws);
    await flush();
    const deps: ProjectAddressingDeps = {
      currentProjectId: 'A',
      currentCapabilities: registry.capabilitiesOfCopy('spec')!,
      currentOthers: registry.get('spec')?.capabilities.others ?? {},
      workspaceProjects: () => ws,
      capabilitiesOfCopy: (copy: string | undefined) => registry.capabilitiesOfCopy(copy),
      withReleasedContext: (id, call) => cache.withReleasedContext(id, call),
    };
    expect(registry.get('spec')?.capabilities.others['pages:read'] ?? 'none').toBe('none');
    const reader = createCrossProjectReader(deps);
    expect(reader.enabled).toBe(false);
    expect((await accessRefusal(reader.read('B', 'pages', readId))).details.level).toBe(1);
    // the target's subjects from the real registry: with the cells open, spec B is read
    const open = createCrossProjectReader({ ...deps, currentOthers: { 'pages:read': 'open', 'entities:read': 'open' } });
    expect(open.enabled).toBe(true);
    expect(await open.read('B', 'pages', readId)).toBe('foreign:B');
    expect(await open.read('B', 'entities', readId)).toBe('foreign:B');
  });

  it('[section:bblc0pf2] [section:v11xnvt3] [section:3wkpfj2n] 2.2.18: an Agent project (host registry, read cells `pick`) walks the real order ACCESS_DENIED → PROJECT_NOT_IN_WORKSPACE → PROJECT_NOT_READY', async () => {
    const registry = hostProjectTypeRegistry();
    const agentOthers = registry.get('agent')!.capabilities.others;
    expect(agentOthers['pages:read']).toBe('pick');
    expect(agentOthers['entities:read']).toBe('pick');
    const ws = [record('A', 'agent'), record('B', 'spec'), record('C', 'spec')];
    const { cache, activated } = cacheWith({ B: 'needs-activation' });
    cache.start(ws.slice(1));
    for (let i = 0; i < 10; i += 1) await flush();
    const states = cache.peekStates();
    expect(states.get('B')).toBe('needs-activation');
    expect(states.get('C')).toBe('ready');
    let access: AccessConfig | undefined;
    const reader = createCrossProjectReader({
      currentProjectId: 'A',
      currentCapabilities: registry.capabilitiesOfCopy('agent')!,
      currentOthers: agentOthers,
      readAccess: () => access,
      workspaceProjects: () => ws,
      capabilitiesOfCopy: (copy: string | undefined) => registry.capabilitiesOfCopy(copy),
      withReleasedContext: (id, call) => cache.withReleasedContext(id, call),
    });
    // level 1 passes for the Agent type, so the reader is enabled
    expect(reader.enabled).toBe(true);
    const call = vi.fn(readId);

    // 1. ACCESS_DENIED first: an empty relation refuses at level 2 — an id outside the
    //    workspace and a project that is not ready alike, before steps 2 and 3
    for (const [target, subject] of [['ghost', 'pages'], ['B', 'pages'], ['C', 'entities']] as const) {
      const denied = await accessRefusal(reader.read(target, subject, call));
      expect(denied.details, target).toMatchObject({ level: 2, cell: `${subject}:read`, target });
    }
    expect(call).not.toHaveBeenCalled();
    expect(cache.peekStates()).toEqual(states);

    // 2. connected: an id outside the workspace is PROJECT_NOT_IN_WORKSPACE, nothing released
    access = {
      ghost: { allow: ['pages:read', 'entities:read'] },
      B: { allow: ['pages:read', 'entities:read'] },
      C: { allow: ['pages:read', 'entities:read'] },
    };
    const outside = await refusal(reader.read('ghost', 'pages', call));
    expect(outside.code).toBe('PROJECT_NOT_IN_WORKSPACE');
    expect(call).not.toHaveBeenCalled();

    // 3. connected and in the workspace: the release decides — PROJECT_NOT_READY with its state
    const notReady = await refusal(reader.read('B', 'entities', call));
    expect(notReady.code).toBe('PROJECT_NOT_READY');
    expect(notReady.extra?.state).toBe('needs-activation');
    expect(call).not.toHaveBeenCalled();

    // …and a ready, connected project is read in its own context
    expect(await reader.read('C', 'entities', call)).toBe('foreign:C');
    await flush();
    expect(activated).toEqual([]);
    expect(cache.peekStates()).toEqual(states);
  });
});

describe('[ac:ac-regula-error-code-once-wymienia-wyjat] the project-addressing codes, declared once', () => {
  it('are mapped by the shared table; PROJECT_READ_DENIED is gone (2.2.8), its cases are ACCESS_DENIED 403', () => {
    expect(httpStatusForCode('PROJECT_NOT_IN_WORKSPACE')).toBe(404);
    expect(httpStatusForCode('PROJECT_NOT_READY')).toBe(409);
    expect(httpStatusForCode('PROJECT_BUILD_FAILED')).toBe(500);
    expect(httpStatusForCode('ACCESS_DENIED')).toBe(403);
    expect(Object.keys(STATUS_FOR_CODE)).not.toContain('PROJECT_READ_DENIED');
  });
});
