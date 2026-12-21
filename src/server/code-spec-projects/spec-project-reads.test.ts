import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import matter from 'gray-matter';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildCodeToolsServer, codeToolsOperations } from '../mcp/code-tools.js';
import { createReleaseToolsServer } from '../mcp/release-tools/index.js';
import { BriefService, type BriefServiceDeps } from '../services/brief.js';
import { releaseDiffOperation, releaseShowOperation } from '../services/release-operations.js';
import { ProjectContextCache } from '../workspace/context-cache.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
import type { BackgroundBuildResult } from '../workspace/bootstrap.js';
import type { ProjectContext } from '../workspace/project-context.js';
import type { ProjectRecord } from '../workspace/types.js';
import type { CodeRootReader } from '../code-root/code-root-reader.js';
import type { ReleaseService } from '../services/release.js';
import type { GitService } from '../services/git.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import type { RawDelta, SpecSnapshot } from '../../shared/entities.js';
import {
  currentPageSections,
  readSpecProjectBrief,
  specProjectStateShow,
  specProjectWrite,
  SpecProjectReadError,
  validateBriefOrigin,
  type SpecProjectCurrentSource,
  type SpecProjectReadSource,
  type SpecProjectReadsDeps,
  type SpecProjectStateShowArgs,
} from './spec-project-reads.js';
import { execFileSync } from 'node:child_process';
import type Database from 'better-sqlite3';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { createDiscoveryCore } from '../discovery/index.js';
import { RawEntityReader } from '../discovery/raw-entity-reader.js';
import { SerializationEngine } from '../core/plugin-host/serialization-engine.js';
import { PROJECTION_IDS, ProjectionStatusRegistry } from '../services/projection-status.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { pageStateSections, type ReleaseStateRead } from '../services/release-read.js';
import type { Root } from '../../shared/types.js';
import { briefImplementationSpec } from '../implementations/brief-spec-reads.js';
import { SPEC_PROJECTS_PACKAGE, type AccessConfig } from '../config.js';

/**
 * 2.1.95 — M64 `ygpbjnpf`, `nom564wa`, `x55i1srr`: the reads of the code
 * project's agent, called the way the agent calls them — through the
 * `code-tools` server in the `internal` channel. 2.1.121: three reads over
 * RELEASED states — `get_spec_project_scope`, `spec_project_release_diff`
 * (`"current"` refused) and `spec_project_release_show` (release required);
 * the brief reads (`list_spec_project_briefs`, `get_spec_project_brief`) are
 * gone. The current-state read behind the show is kept for the M65 loop and
 * is exercised here directly (`specProjectStateShow`).
 *
 * The spec projects' contexts come from a REAL `ProjectContextCache` (M31), its
 * background builds doubled per project: ready, «needs activation», failed, or
 * held open (building). Each ready context carries a REAL `BriefService` over a
 * briefs directory on disk (the M65 loop's brief read) and a release service
 * double — the same sources the spec project's own `release_list` and
 * `release_diff` read, so the payloads can be compared one for one.
 *
 * 2.1.116: a declared spec project needs no confirmation on the machine — the
 * reads check only its membership in the workspace and its status.
 */

// --- fixture ---------------------------------------------------------------------

const tmpDirs: string[] = [];
const caches: ProjectContextCache[] = [];
const dbs: Database.Database[] = [];
afterEach(async () => {
  for (const c of caches.splice(0)) await c.disposeAll();
  for (const db of dbs.splice(0)) db.close();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function tmp(prefix: string): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(d);
  return d;
}

function briefFile(from: string | null, to: string | null, implemented: boolean, body: string): string {
  return [
    '---',
    'type: brief',
    `title: Brief ${from ?? 'initial'} to ${to ?? 'next'}`,
    `from_release: ${from === null ? 'null' : `'${from}'`}`,
    `to_release: ${to === null ? 'null' : `'${to}'`}`,
    "generated_at: '2026-11-01T00:00:00.000Z'",
    `implemented: ${implemented}`,
    '---',
    body,
  ].join('\n');
}

/** A real BriefService over a briefs directory; only the index and version reads are doubled. */
function briefsOver(dir: string): BriefService {
  const store = {
    root: dir,
    rootId: 'briefs',
    exists: async (rel: string) => fs.existsSync(path.join(dir, rel)),
  };
  const frontmatterIndexer = {
    findByFrontmatterType: (type: string) =>
      fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.md'))
        .map((f) => ({ rootId: 'briefs', path: f, frontmatter: matter(fs.readFileSync(path.join(dir, f), 'utf-8')).data }))
        .filter((r) => r.frontmatter.type === type),
  };
  return new BriefService({
    briefsPages: store,
    pageVersions: { getLatestForPath: () => undefined },
    releaseService: { releaseRankByName: () => new Map() },
    frontmatterIndexer,
  } as unknown as BriefServiceDeps);
}

function release(id: number, name: string): SpecSnapshot['release'] {
  return { id, name, description: '', createdBy: 'agent', createdAt: '2026-09-01T00:00:00.000Z' };
}

const V1: SpecSnapshot = {
  release: release(1, 'v1'),
  serializer_versions: {},
  entities: [{ type: 'endpoint', slug: 'ep-kept', op: 'update', data: { name: 'Kept (old)' } }],
  pages: [],
};
const V2: SpecSnapshot = {
  release: release(2, 'v2'),
  serializer_versions: {},
  entities: [{ type: 'endpoint', slug: 'ep-kept', op: 'update', data: { name: 'Kept (new)' } }],
  pages: [],
};
const DELTA: RawDelta = {
  from: { id: 1, name: 'v1' },
  to: { id: 2, name: 'v2' },
  entities: [{ type: 'endpoint', slug: 'ep-kept', op: 'updated', changes: [] }],
  pages: [],
  files: [],
};

/** The state `release_show` reads at the release `v2` (2.1.118): one page, no entity. */
const V2_STATE: Omit<ReleaseStateRead, 'release'> = {
  entities: [],
  pages: [{ rootId: 'pages', path: 'kept.md', size: 42, sections: [{ anchor: 'aaaa1111', heading: 'Kept', level: 1, size: 30 }] }],
};

/** The spec project's release service double; `diffCalls` records what the delta was asked for, `showCalls` the state reads. */
function releasesOf() {
  const diffCalls: unknown[] = [];
  const showCalls: unknown[] = [];
  /** The releases, newest first (as `listReleases` orders them); a test may empty it. */
  const releases = [release(2, 'v2'), release(1, 'v1')];
  const releaseService = {
    listReleases: () => [...releases],
    // 2.1.121 (`validateBriefOrigin`): the release axis, oldest first.
    releaseRankByName: () => new Map([...releases].reverse().map((r, i) => [r.name, i] as const)),
    // 2.1.118 (`release_show`): one state read at the release, recorded.
    readReleaseState: async (id: unknown, scope: unknown) => {
      showCalls.push({ id, scope });
      if (id !== 'v2') throw new SpecProjectReadError('RELEASE_NOT_FOUND', `release '${String(id)}' not found`, undefined);
      return { release: release(2, 'v2'), ...V2_STATE };
    },
    resolveReleaseId: (name: string) => name,
    // 2.1.118: `release_diff` reads the delta and both sides' states in one pass.
    readReleaseDiff: async (from: unknown, to: unknown, opts: unknown) => {
      if (to !== null) diffCalls.push({ from, to, opts });
      return { raw: DELTA, fromSnap: from === null ? null : from === 'v1' ? V1 : V2, toSnap: to === 'v1' ? V1 : V2 };
    },
    // 2.1.111: snapshots are read from git, asynchronously; `getCurrentSnapshot` is gone.
    getReleaseSnapshot: async (id: unknown) => (id === 'v1' ? V1 : V2),
  } as unknown as ReleaseService;
  return { releaseService, diffCalls, showCalls, releases, roots: () => [{ id: 'pages' }, { id: 'plugins' }] };
}

/** A host with no entity type — the spec projects of this file carry pages only. */
const PAGES_ONLY_HOST = {
  listEntities: () => [],
  listAvailable: () => [],
  getEntity: () => null,
  getAvailable: () => null,
  isActive: () => false,
  entityExists: () => false,
  getEntityService: () => null,
} as unknown as ProjectPluginHost;

const PAGES_ROOT: Root = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true };

/**
 * 2.1.118 (M64 `ygpbjnpf`, `m64-requires-m39`) — the spec project's current
 * state as its context gives it: a REAL M39 read core over the project's
 * directory (its `pages` root on disk), with its projection-status registry,
 * so the freshness gate is the core's own.
 */
function currentOf(projectDir: string) {
  fs.mkdirSync(path.join(projectDir, 'pages'), { recursive: true });
  const db = createTestDb();
  dbs.push(db);
  const status = new ProjectionStatusRegistry();
  const discovery = createDiscoveryCore({
    reader: new RawEntityReader(db, PAGES_ONLY_HOST),
    db,
    host: PAGES_ONLY_HOST,
    serialization: new SerializationEngine(PAGES_ONLY_HOST),
    roots: [PAGES_ROOT],
    projectDir,
    packageVersion: 'test',
    projectionStatus: status,
  });
  const pageSections = currentPageSections({ projectDir, roots: [PAGES_ROOT], projectionStatus: status });
  return { current: { discovery, pageSections, entityTypes: () => [], entityFileSize: async () => null }, status };
}

type Outcome = 'ready' | 'needs-activation' | 'failed' | 'building';

/**
 * A code project `code` in a workspace of spec projects: `spec-a` and `spec-b`
 * ready, `spec-n` «needs activation», `spec-f` failed, `spec-q` building (its
 * build held open — last in the queue, so the others finish). `spec-gone` is an
 * id outside the workspace. 2.2.8: the code project's `access` relation holds
 * the `#spec-projects` package toward each of them unless `opts.access` says
 * otherwise; it is read at every call (`w.config.access` may be changed).
 */
async function world(opts: { access?: AccessConfig } = {}) {
  const outcomes: Record<string, Outcome> = {
    'spec-a': 'ready',
    'spec-b': 'ready',
    'spec-n': 'needs-activation',
    'spec-f': 'failed',
    'spec-q': 'building',
  };
  const composition = [{ id: 'code', projectType: 'codebase' }, ...Object.keys(outcomes).map((id) => ({ id }))];
  const sources = new Map<
    string,
    SpecProjectReadSource & {
      current: SpecProjectCurrentSource;
      dir: string;
      projectDir: string;
      diffCalls: unknown[];
      showCalls: unknown[];
      releases: unknown[];
      writeCalls: unknown[][];
      status: ProjectionStatusRegistry;
    }
  >();
  for (const id of Object.keys(outcomes)) {
    const projectDir = tmp(`c4s-${id}-`);
    const dir = path.join(projectDir, '.claude4spec', 'briefs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'v1-to-v2.md'), briefFile('v1', 'v2', false, `# Brief v1 → v2 of ${id}\n\nWhat to build.\n`));
    fs.writeFileSync(path.join(dir, 'initial-v1.md'), briefFile(null, 'v1', true, `# First brief of ${id}\n`));
    const { releaseService, diffCalls, showCalls, releases, roots } = releasesOf();
    const { current, status } = currentOf(projectDir);
    const writeCalls: unknown[][] = [];
    // 2.1.103 (M65): the spec project's own two operations the loop calls, recorded.
    const writes = {
      createPatch: async (input: Record<string, unknown>) => {
        writeCalls.push(['createPatch', input]);
        return { path: `patch-of-${String(input.release)}.md` };
      },
      markBriefImplemented: async (briefPath: string) => {
        writeCalls.push(['markBriefImplemented', briefPath]);
      },
    };
    sources.set(id, {
      briefs: briefsOver(dir),
      release: { releaseService, roots },
      current,
      writes,
      dir,
      projectDir,
      diffCalls,
      showCalls,
      releases,
      writeCalls,
      status,
    });
  }
  const started: string[] = [];
  const activated: string[] = [];
  const ctxOf = (id: string): ProjectContext =>
    ({ projectId: id, specProjectReads: sources.get(id), hasInFlightTurn: () => false, dispose: vi.fn(async () => {}) }) as unknown as ProjectContext;
  const cache = new ProjectContextCache(
    async (p) => {
      activated.push(p.id);
      return ctxOf(p.id);
    },
    {
      background: (p, signal) => {
        started.push(p.id);
        const outcome = outcomes[p.id];
        if (outcome === 'ready') return Promise.resolve({ state: 'ready', context: ctxOf(p.id) });
        if (outcome === 'needs-activation') return Promise.resolve({ state: 'needs-activation', needs: ['config-missing'] } as BackgroundBuildResult<ProjectContext>);
        if (outcome === 'failed') return Promise.reject(new Error('broken'));
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));
      },
      now: () => 0,
    },
  );
  caches.push(cache);
  const records: ProjectRecord[] = Object.keys(outcomes).map((id) => ({ id, cwd: `/w/specs/${id}`, addedAt: '2026-11-01T00:00:00.000Z' }));
  cache.start(records);
  for (let i = 0; i < 20; i += 1) await flush();
  expect(cache.readStates().get('spec-q')).toBe('building');

  const types = hostProjectTypeRegistry();
  const config: { access: AccessConfig } = {
    access:
      opts.access ??
      Object.fromEntries(
        ['spec-a', 'spec-b', 'spec-n', 'spec-f', 'spec-q', 'spec-gone'].map((id) => [id, { allow: [...SPEC_PROJECTS_PACKAGE] }]),
      ),
  };
  /** Runs once inside the released context, before the read — the window in which a test releases it. */
  let beforeRead: ((id: string) => Promise<void>) | null = null;

  const deps: SpecProjectReadsDeps = {
    currentProjectId: 'code',
    readAccess: () => config.access,
    workspaceProjects: () => composition,
    states: () => cache.readStates(),
    readyName: (id) => (cache.getLive(id) ? `Spec ${id}` : null),
    // 2.1.121: the number of releases from the ready context (status `no-releases`).
    readyReleaseCount: (id) => (cache.getLive(id) ? (sources.get(id)?.releases.length ?? null) : null),
    capabilitiesOfCopy: (copy) => types.capabilitiesOfCopy(copy),
    withReleasedSource: (id, call) =>
      cache.withReleasedContext(id, async (ctx, signal) => {
        const hook = beforeRead;
        beforeRead = null;
        if (hook) await hook(id);
        return call(ctx.specProjectReads!, signal);
      }),
  };

  const server = buildCodeToolsServer({ reader: {} as CodeRootReader, projectId: 'code', specProjects: deps });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.server.connect(serverTransport);
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
    return { isError: res.isError === true, body: JSON.parse(text) as Record<string, any> };
  };
  /**
   * The M65 loop's state read (`specProjectStateShow`, not a tool since
   * 2.1.121), in the shape of a tool call: the JSON body, or the refusal's code.
   */
  const state = async (args: Omit<SpecProjectStateShowArgs, 'specProject'> & { specProject?: string }) => {
    try {
      const body = await specProjectStateShow(deps, { specProject: 'spec-a', ...args });
      return { isError: false, body: JSON.parse(JSON.stringify(body)) as Record<string, any> };
    } catch (err) {
      return { isError: true, body: { code: (err as { code?: string }).code, error: (err as Error).message } as Record<string, any> };
    }
  };
  return {
    deps,
    cache,
    started,
    activated,
    sources,
    config,
    call,
    state,
    releaseMidCall: () => {
      beforeRead = async (id) => {
        cache.invalidate(id);
        await flush();
      };
    },
  };
}

// --- validateBriefOrigin (2.1.121, M21 `m21srvct`) -------------------------------------

describe('M64 — validateBriefOrigin, the origin of a brief against the attached specification (2.1.121)', () => {
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (err: { code?: string }) => err.code ?? 'unknown',
    );

  it('[section:m21srvct] passes a window of released releases of a declared, ready specification, `from: null` included', async () => {
    const w = await world();
    await expect(validateBriefOrigin(w.deps, { spec: 'spec-a', from: 'v1', to: 'v2' })).resolves.toBeUndefined();
    await expect(validateBriefOrigin(w.deps, { spec: 'spec-a', from: null, to: 'v1' })).resolves.toBeUndefined();
  });

  it('[ac:ac-generate-brief-z-od-pozniejszym-niz-d] `from` later than `to` is BRIEF_WINDOW_REVERSED', async () => {
    const w = await world();
    expect(await refusal(validateBriefOrigin(w.deps, { spec: 'spec-a', from: 'v2', to: 'v1' }))).toBe('BRIEF_WINDOW_REVERSED');
  });

  it('an end outside the released releases is RELEASE_NOT_FOUND, `to` first; `"current"` is VALIDATION', async () => {
    const w = await world();
    expect(await refusal(validateBriefOrigin(w.deps, { spec: 'spec-a', from: 'v1', to: 'v9' }))).toBe('RELEASE_NOT_FOUND');
    expect(await refusal(validateBriefOrigin(w.deps, { spec: 'spec-a', from: 'v0', to: 'v2' }))).toBe('RELEASE_NOT_FOUND');
    expect(await refusal(validateBriefOrigin(w.deps, { spec: 'spec-a', from: 'v1', to: 'current' }))).toBe('VALIDATION');
  });

  it('[section:m21srvct] [section:evyvs198] a specification without releases:read is ACCESS_DENIED; outside the workspace or not ready ends with the readiness code of M64', async () => {
    const w = await world();
    expect(await refusal(validateBriefOrigin(w.deps, { spec: 'spec-x', from: null, to: 'v1' }))).toBe('ACCESS_DENIED');
    // releases:read alone (not connected) reads the origin.
    w.config.access = { 'spec-a': { allow: ['releases:read'] } };
    await expect(validateBriefOrigin(w.deps, { spec: 'spec-a', from: 'v1', to: 'v2' })).resolves.toBeUndefined();
    w.config.access = { 'spec-a': { allow: ['patches:write'] } };
    expect(await refusal(validateBriefOrigin(w.deps, { spec: 'spec-a', from: 'v1', to: 'v2' }))).toBe('ACCESS_DENIED');
    w.config.access = Object.fromEntries(['spec-gone', 'spec-n', 'spec-f', 'spec-q'].map((id) => [id, { allow: ['releases:read'] }]));
    for (const spec of ['spec-gone', 'spec-n', 'spec-f', 'spec-q']) {
      expect(await refusal(validateBriefOrigin(w.deps, { spec, from: null, to: 'v1' })), spec).toBe('SPEC_PROJECT_UNAVAILABLE');
    }
  });
});

// --- get_spec_project_scope (2.1.121) -------------------------------------------------

describe('M64 — get_spec_project_scope (2.1.121)', () => {
  it('[ac:m64-scope-releases-newest-first] returns the releases of the spec project newest first', async () => {
    const w = await world();
    const res = await w.call('get_spec_project_scope', { specProject: 'spec-a' });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    expect(res.body.releases.map((r: { name: string }) => r.name)).toEqual(['v2', 'v1']);
    expect(res.body.releases[0]).toEqual({ name: 'v2', description: '', createdAt: '2026-09-01T00:00:00.000Z' });
    expect(res.body.total).toBe(2);
    expect(res.body.hasMore).toBe(false);
    // The window of `release_list`.
    const first = await w.call('get_spec_project_scope', { specProject: 'spec-a', limit: 1 });
    expect(first.body.releases.map((r: { name: string }) => r.name)).toEqual(['v2']);
    expect(first.body.hasMore).toBe(true);
    const next = await w.call('get_spec_project_scope', { specProject: 'spec-a', limit: 1, offset: 1 });
    expect(next.body.releases.map((r: { name: string }) => r.name)).toEqual(['v1']);
    expect(next.body.hasMore).toBe(false);
  });

  it('[ac:m64-scope-roots-pages-kind] the roots of the answer are the spec project\'s roots of kind `pages`, in registry order', async () => {
    const w = await world();
    const res = await w.call('get_spec_project_scope', { specProject: 'spec-a' });
    expect(res.body.roots).toEqual([{ rootId: 'pages' }, { rootId: 'plugins' }]);
    // Without the window: no counts, no `changedEntities`, and no delta read.
    expect(res.body).not.toHaveProperty('changedEntities');
    expect(w.sources.get('spec-a')!.diffCalls).toEqual([]);
  });

  it('[ac:m64-scope-counts-with-window] with `from` and `to` every root carries the number of pages changed in that window', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    const res = await w.call('get_spec_project_scope', { specProject: 'spec-a', from: 'v1', to: 'v2' });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    const lightPages = async (rootId: string) =>
      (await releaseDiffOperation(a.release, { fromReleaseName: 'v1', toReleaseName: 'v2', include: ['pages'], roots: [rootId], summaryOnly: true })).total?.pages;
    expect(res.body.roots).toEqual([
      { rootId: 'pages', changedPages: await lightPages('pages') },
      { rootId: 'plugins', changedPages: await lightPages('plugins') },
    ]);
    const lightEntities = await releaseDiffOperation(a.release, { fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], summaryOnly: true });
    expect(res.body.changedEntities).toBe(lightEntities.total?.entities);
    expect(res.body.changedEntities).toBe(1);
    // One light delta per root, narrowed to that root.
    const rootFilters = a.diffCalls.map((c) => (c as { opts: { roots?: string[] } }).opts.roots).filter(Boolean);
    expect(rootFilters).toContainEqual(['pages']);
    expect(rootFilters).toContainEqual(['plugins']);
    // `from: null` is the empty state.
    const initial = await w.call('get_spec_project_scope', { specProject: 'spec-a', from: null, to: 'v1' });
    expect(initial.isError, JSON.stringify(initial.body)).toBe(false);
    expect(initial.body.roots.every((r: { changedPages?: number }) => typeof r.changedPages === 'number')).toBe(true);
  });

  it('[ac:m64-scope-no-from-suggestion] the answer of `get_spec_project_scope` names no “from” release', async () => {
    const w = await world();
    for (const args of [{}, { from: 'v1', to: 'v2' }]) {
      const res = await w.call('get_spec_project_scope', { specProject: 'spec-a', ...args });
      expect(Object.keys(res.body).sort()).toEqual(
        'from' in args ? ['changedEntities', 'hasMore', 'releases', 'roots', 'total'] : ['hasMore', 'releases', 'roots', 'total'],
      );
      for (const r of res.body.releases) expect(Object.keys(r).sort()).toEqual(['createdAt', 'description', 'name']);
    }
  });

  it('[criterion:7.3-07] [section:ygpbjnpf] [section:3wkpfj2n] without releases:read toward `specProject` ends with ACCESS_DENIED, its details and the #spec-projects hint', async () => {
    const w = await world({ access: { 'spec-b': { allow: [...SPEC_PROJECTS_PACKAGE] }, 'spec-a': { allow: ['patches:write'] } } });
    const res = await w.call('get_spec_project_scope', { specProject: 'spec-a' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(res.body.details).toMatchObject({ level: 2, cell: 'releases:read', target: 'spec-a' });
    expect(res.body.hint).toContain('#spec-projects');
    expect(res.body).not.toHaveProperty('declaredSpecProjects');
    // No release was read.
    expect(w.sources.get('spec-a')!.diffCalls).toEqual([]);
    // The current project's own id is no spec project either.
    const own = await w.call('get_spec_project_scope', { specProject: 'code' });
    expect(own.body.code).toBe('ACCESS_DENIED');
  });

  it('[section:88s95dfu] [section:ygpbjnpf] an entry with releases:read alone (not connected) reads; the relation is read at every call', async () => {
    const w = await world({ access: { 'spec-a': { allow: ['releases:read'] } } });
    const res = await w.call('get_spec_project_scope', { specProject: 'spec-a' });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    expect(res.body.releases.map((r: { name: string }) => r.name)).toEqual(['v2', 'v1']);
    w.config.access = { 'spec-b': { allow: ['releases:read'] } };
    expect((await w.call('get_spec_project_scope', { specProject: 'spec-a' })).body.code).toBe('ACCESS_DENIED');
    // A "*" entry with releases:read gives access too.
    w.config.access = { '*': { allow: ['releases:read'] } };
    expect((await w.call('get_spec_project_scope', { specProject: 'spec-a' })).isError).toBe(false);
  });

  it('[section:ygpbjnpf] [section:x55i1srr] the order of checks: ACCESS_DENIED before the workspace and the status, then not-in-workspace, then the status', async () => {
    const w = await world({ access: {} });
    for (const id of ['spec-gone', 'spec-n', 'spec-f', 'spec-q', 'spec-x']) {
      for (const [tool, args] of [
        ['get_spec_project_scope', {}],
        ['spec_project_release_diff', { fromReleaseName: 'v1', toReleaseName: 'v2' }],
        ['spec_project_release_show', { releaseName: 'v2' }],
      ] as const) {
        const res = await w.call(tool, { specProject: id, ...args });
        expect(res.body.code, `${tool} ${id}`).toBe('ACCESS_DENIED');
      }
    }
    w.config.access = { 'spec-gone': { allow: ['releases:read'] }, 'spec-n': { allow: ['releases:read'] } };
    const gone = await w.call('get_spec_project_scope', { specProject: 'spec-gone' });
    expect([gone.body.code, gone.body.status]).toEqual(['SPEC_PROJECT_UNAVAILABLE', 'not-in-workspace']);
    const sleepy = await w.call('get_spec_project_scope', { specProject: 'spec-n' });
    expect([sleepy.body.code, sleepy.body.status]).toEqual(['SPEC_PROJECT_UNAVAILABLE', 'needs-activation']);
    // Nothing was activated by a refused read.
    expect(w.activated).toEqual([]);
  });

  it('[ac:m64-scope-no-releases-unavailable] on a project in status `no-releases` ends with SPEC_PROJECT_UNAVAILABLE', async () => {
    const w = await world();
    w.sources.get('spec-b')!.releases.length = 0;
    const res = await w.call('get_spec_project_scope', { specProject: 'spec-b' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.status).toBe('no-releases');
    expect(res.body.hint).toMatch(/no release yet/);
  });

  it('[ac:m64-edge-scope-half-window] `from` alone ends with VALIDATION, and so does `to` alone or "current" on either side', async () => {
    const w = await world();
    for (const args of [{ from: 'v1' }, { from: null }, { to: 'v2' }, { from: 'v1', to: 'current' }, { from: 'current', to: 'v2' }]) {
      const res = await w.call('get_spec_project_scope', { specProject: 'spec-a', ...args });
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.body.code, JSON.stringify(args)).toBe('VALIDATION');
    }
    // Refused before any read of the spec project.
    expect(w.sources.get('spec-a')!.diffCalls).toEqual([]);
  });

  it('[ac:m64-edge-scope-context-released] with the spec project\'s context released during the call ends with SPEC_PROJECT_UNAVAILABLE', async () => {
    const w = await world();
    w.releaseMidCall();
    const res = await w.call('get_spec_project_scope', { specProject: 'spec-a' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.error).toMatch(/released during the call/);
    // 2.1.167 (M64 `ygpbjnpf`, M31 `bblc0pf2`): the status is the release's refusal state `disposed`.
    expect(res.body.status).toBe('disposed');
  });

  it('[section:ygpbjnpf] a project outside `ready` ends every read with SPEC_PROJECT_UNAVAILABLE and its status, needs-activation with both remedies', async () => {
    const w = await world();
    for (const [id, status] of [['spec-n', 'needs-activation'], ['spec-f', 'failed'], ['spec-q', 'building'], ['spec-gone', 'not-in-workspace']] as const) {
      for (const [tool, args] of [
        ['get_spec_project_scope', {}],
        ['spec_project_release_diff', { fromReleaseName: 'v1', toReleaseName: 'v2' }],
        ['spec_project_release_show', { releaseName: 'v2' }],
      ] as const) {
        const res = await w.call(tool, { specProject: id, ...args });
        expect(res.body.code, `${tool} ${id}`).toBe('SPEC_PROJECT_UNAVAILABLE');
        expect(res.body.status, `${tool} ${id}`).toBe(status);
      }
    }
    const res = await w.call('get_spec_project_scope', { specProject: 'spec-n' });
    expect(res.body.hint).toMatch(/a person must open the project/);
    expect(res.body.hint).toContain('c4s wait-ready');
  });
});

// --- the M65 loop's brief read (internal since 2.1.121) ------------------------------

describe('M64 — the brief reads are no tools any more (2.1.121)', () => {
  it('[section:ygpbjnpf] `code-tools` carries the three spec-project reads and no `list_spec_project_briefs` / `get_spec_project_brief`', () => {
    const tools = codeToolsOperations().map((o) => o.tool);
    expect(tools.filter((t) => t.includes('spec_project'))).toEqual([
      'get_spec_project_scope',
      'spec_project_release_diff',
      'spec_project_release_show',
    ]);
    expect(tools).not.toContain('list_spec_project_briefs');
    expect(tools).not.toContain('get_spec_project_brief');
  });

  it('[section:q1eqh2kp] the internal brief read keeps its path guards: `..` is INVALID_ARGUMENT, a link leaving the briefs root BRIEF_NOT_FOUND', async () => {
    const w = await world();
    for (const p of ['../outside.md', 'sub/../../outside.md', '..\\outside.md']) {
      await expect(readSpecProjectBrief(w.deps, { specProject: 'spec-a', path: p })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    const a = w.sources.get('spec-a')!;
    const outside = path.join(tmp('c4s-outside-'), 'secret.md');
    fs.writeFileSync(outside, briefFile('v1', 'v2', false, '# Secret of another project\n'));
    fs.symlinkSync(outside, path.join(a.dir, 'escape.md'));
    await expect(readSpecProjectBrief(w.deps, { specProject: 'spec-a', path: 'escape.md' })).rejects.toMatchObject({ code: 'BRIEF_NOT_FOUND' });
  });
});

// --- spec_project_release_diff -------------------------------------------------------

describe('M64 — spec_project_release_diff (2.1.95)', () => {
  const WINDOW = { fromReleaseName: 'v1', toReleaseName: 'v2', roots: ['pages'] };

  it('[ac:m64-agent-diff-equals-release-diff] with two releases and `roots` returns a delta equal to the spec project\'s `release_diff` for the same parameters', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    const ours = await w.call('spec_project_release_diff', { specProject: 'spec-a', ...WINDOW });
    expect(ours.isError, JSON.stringify(ours.body)).toBe(false);
    // The spec project's own `release_diff` tool, over the same release service.
    const releaseTools = createReleaseToolsServer({
      releaseService: a.release.releaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: a.release.roots,
    });
    const tool = releaseTools.tools.find((t) => t.name === 'release_diff')!;
    const theirs = (await tool.handler(WINDOW, {} as never)) as { content: Array<{ text: string }> };
    expect(ours.body).toEqual(JSON.parse(theirs.content[0]!.text));
    expect(ours.body).toEqual(JSON.parse(JSON.stringify(await releaseDiffOperation(a.release, WINDOW))));
    expect(ours.body.to).toEqual({ id: 2, name: 'v2' });
    // The brief's `roots` reached the delta as given.
    expect(a.diffCalls.at(-1)).toEqual({ from: 'v1', to: 'v2', opts: { roots: ['pages'], paths: undefined } });
  });

  it('[ac:m64-agent-diff-needs-activation] on a project in state `needs-activation` ends with SPEC_PROJECT_UNAVAILABLE', async () => {
    const w = await world();
    const res = await w.call('spec_project_release_diff', { specProject: 'spec-n', ...WINDOW });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.status).toBe('needs-activation');
  });

  it('[section:ygpbjnpf] 2.1.116: the delta of a declared project in state `ready` is computed with no confirmation on the machine', async () => {
    const w = await world();
    const res = await w.call('spec_project_release_diff', { specProject: 'spec-b', ...WINDOW });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    expect(w.sources.get('spec-b')!.diffCalls).toHaveLength(1);
  });

  it('[criterion:7.3-07] [section:ygpbjnpf] without releases:read toward `specProject` ends with ACCESS_DENIED, before any read', async () => {
    const w = await world({ access: { 'spec-b': { allow: [...SPEC_PROJECTS_PACKAGE] } } });
    const res = await w.call('spec_project_release_diff', { specProject: 'spec-a', ...WINDOW });
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(res.body.details).toMatchObject({ cell: 'releases:read', target: 'spec-a' });
    expect(w.sources.get('spec-a')!.diffCalls).toEqual([]);
    // releases:read alone reads the delta.
    w.config.access = { 'spec-a': { allow: ['releases:read'] } };
    expect((await w.call('spec_project_release_diff', { specProject: 'spec-a', ...WINDOW })).isError).toBe(false);
  });

  it('[ac:m64-agent-diff-current-refused] `toReleaseName: "current"` ends with VALIDATION, before any read', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    for (const fromReleaseName of ['v1', null]) {
      const res = await w.call('spec_project_release_diff', { specProject: 'spec-a', fromReleaseName, toReleaseName: 'current' });
      expect(res.isError, String(fromReleaseName)).toBe(true);
      expect(res.body.code, String(fromReleaseName)).toBe('VALIDATION');
    }
    expect(a.diffCalls).toEqual([]);
    // `fromReleaseName: null` — the empty state — stays.
    const initial = await w.call('spec_project_release_diff', { specProject: 'spec-a', fromReleaseName: null, toReleaseName: 'v2' });
    expect(initial.isError, JSON.stringify(initial.body)).toBe(false);
  });

  /**
   * 2.1.193 (M64 `ygpbjnpf`, M17 `t7d0uj8j`) — `entityView` travels through
   * the code project's channel to the spec project's `release_diff`: by default
   * an update is `hunks`, with `entityView: 'full'` both full states of the one
   * entity named by `entityTypes` + `slugs`.
   */
  it('[ac:m64-agent-diff-entity-view-full] entityView: \'full\' with entityTypes + slugs returns before/after of the one entity; without it the update comes back as hunks', async () => {
    const w = await world();
    const one = { fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], entityTypes: ['endpoint'], slugs: ['ep-kept'] };

    const full = await w.call('spec_project_release_diff', { specProject: 'spec-a', ...one, entityView: 'full' });
    expect(full.isError, JSON.stringify(full.body)).toBe(false);
    expect(full.body.entities).toHaveLength(1);
    expect(full.body.entities[0]).toMatchObject({ type: 'endpoint', slug: 'ep-kept', op: 'update' });
    expect(full.body.entities[0].before).toEqual({ name: 'Kept (old)' });
    expect(full.body.entities[0].after).toEqual({ name: 'Kept (new)' });
    expect(full.body.entities[0].hunks).toBeUndefined();

    const changes = await w.call('spec_project_release_diff', { specProject: 'spec-a', ...one });
    expect(changes.isError, JSON.stringify(changes.body)).toBe(false);
    expect(changes.body.entities).toHaveLength(1);
    expect(changes.body.entities[0].before).toBeUndefined();
    expect(changes.body.entities[0].after).toBeUndefined();
    expect(changes.body.entities[0].hunks).toHaveLength(1);
    expect(changes.body.entities[0].hunks[0].path).toBe('name');
    expect(changes.body.entities[0].hunks[0].content).toContain('<after_change>');
  });
});

// --- spec_project_release_show -------------------------------------------------------

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  });
}

/**
 * The spec project `spec-a` as a git repository: `pages/kept.md` and
 * `pages/gone.md` committed, then — not committed — `gone.md` deleted and
 * `new.md` saved. The uncommitted state is asserted, so the reads below answer
 * about files that are on disk and not in any commit.
 */
function uncommittedEdits(projectDir: string): void {
  const pages = path.join(projectDir, 'pages');
  fs.writeFileSync(path.join(pages, 'kept.md'), '# Kept\n\nCommitted and still here.\n');
  fs.writeFileSync(path.join(pages, 'gone.md'), '# Gone\n\nCommitted, then deleted.\n');
  git(projectDir, 'init', '-q', '-b', 'main');
  git(projectDir, 'add', 'pages');
  git(projectDir, 'commit', '-q', '-m', 'release state');
  fs.rmSync(path.join(pages, 'gone.md'));
  fs.writeFileSync(path.join(pages, 'new.md'), '# New\n\nSaved, never committed.\n');
  const status = git(projectDir, 'status', '--porcelain', '--untracked-files=all', 'pages').split('\n').filter(Boolean).sort();
  expect(status).toEqual([' D pages/gone.md', '?? pages/new.md']);
}

const SHOW_PATHS = ['pages/gone.md', 'pages/kept.md', 'pages/new.md'];

describe('M64 — spec_project_release_show (2.1.118)', () => {
  it('[ac:m64-agent-show-requires-release] without `releaseName` ends with VALIDATION, before any read', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    const res = await w.call('spec_project_release_show', { specProject: 'spec-a', include: ['pages'], projection: 'presence' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('VALIDATION');
    expect(a.showCalls).toEqual([]);
    // With a release the read is `release_show`'s.
    const atRelease = await w.call('spec_project_release_show', { specProject: 'spec-a', releaseName: 'v2', include: ['pages'] });
    expect(atRelease.isError, JSON.stringify(atRelease.body)).toBe(false);
    expect(atRelease.body.release.name).toBe('v2');
  });

  it('[section:q1eqh2kp] the M65 loop\'s state read without a release returns `exists: false` for a page deleted and not committed', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    uncommittedEdits(a.projectDir);
    const res = await w.state({ include: ['pages'], paths: SHOW_PATHS, projection: 'presence' });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    // The current state, not a release: no release meta, and `release_show` was not asked.
    expect(res.body.release).toBeNull();
    expect(a.showCalls).toEqual([]);
    const gone = (res.body.pages as Array<Record<string, unknown>>).find((p) => p.path === 'gone.md');
    // Still in the last commit, gone from disk: absent from the current state.
    expect(git(a.projectDir, 'ls-files', 'pages/gone.md').trim()).toBe('pages/gone.md');
    expect(gone).toEqual({ rootId: 'pages', path: 'gone.md', exists: false });
    expect(res.body.total).toEqual({ pages: 3 });
  });

  it('[section:q1eqh2kp] the M65 loop\'s state read without a release returns `exists: true` for a page saved and not committed', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    uncommittedEdits(a.projectDir);
    const res = await w.state({ include: ['pages'], paths: SHOW_PATHS, projection: 'presence' });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    expect(res.body.release).toBeNull();
    const rows = res.body.pages as Array<Record<string, unknown>>;
    const fresh = rows.find((p) => p.path === 'new.md')!;
    // In no commit, on disk: present in the current state, with the size of the file as saved.
    expect(git(a.projectDir, 'ls-files', 'pages/new.md').trim()).toBe('');
    expect(fresh.exists).toBe(true);
    expect(fresh.rootId).toBe('pages');
    expect(fresh.size).toBe(Buffer.byteLength('# New\n\nSaved, never committed.\n', 'utf8'));
    expect(Array.isArray(fresh.sections)).toBe(true);
    expect(rows.find((p) => p.path === 'kept.md')!.exists).toBe(true);
    // Identification rows of the same state: the saved page is listed, the deleted one is not.
    const ids = await w.state({ include: ['pages'], paths: SHOW_PATHS });
    expect(ids.body).toEqual({ release: null, total: { pages: 2 }, pages: [{ path: 'kept.md' }, { path: 'new.md' }] });
  });

  it('[criterion:7.3-07] [section:ygpbjnpf] without releases:read toward `specProject` ends with ACCESS_DENIED and the #spec-projects hint', async () => {
    const w = await world({ access: { 'spec-b': { allow: [...SPEC_PROJECTS_PACKAGE] }, 'spec-a': { allow: ['patches:write'] } } });
    for (const args of [{ releaseName: 'v2' }, { releaseName: 'v1', include: ['pages'] }]) {
      const res = await w.call('spec_project_release_show', { specProject: 'spec-a', ...args });
      expect(res.isError).toBe(true);
      expect(res.body.code).toBe('ACCESS_DENIED');
      expect(res.body.details).toMatchObject({ level: 2, cell: 'releases:read', target: 'spec-a' });
      expect(res.body.hint).toContain('#spec-projects');
    }
    // Refused before any read of the spec project.
    expect(w.sources.get('spec-a')!.showCalls).toEqual([]);
  });

  it('[entity:spec-project-release-show] with `releaseName` it is `release_show` in the spec project\'s context, and `truncationHint`-free answers pass as they are', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    const args = { releaseName: 'v2', include: ['pages'] as Array<'pages' | 'entities'>, paths: ['pages/kept.md', 'pages/none.md'], projection: 'presence' as const };
    const ours = await w.call('spec_project_release_show', { specProject: 'spec-a', ...args });
    expect(ours.isError, JSON.stringify(ours.body)).toBe(false);
    const theirs = await releaseShowOperation(a.release, args);
    expect(ours.body).toEqual(JSON.parse(JSON.stringify(theirs)));
    expect(ours.body.release.name).toBe('v2');
    expect(ours.body.pages).toEqual([
      { rootId: 'pages', path: 'kept.md', exists: true, size: 42, sections: [{ anchor: 'aaaa1111', heading: 'Kept', level: 1, size: 30 }] },
      { rootId: 'pages', path: 'none.md', exists: false },
    ]);
  });

  it('[section:q1eqh2kp] the same filter refusals with and without a release, and only the loop\'s read without a release refuses with INDEX_STALE', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    const bad = await w.call('spec_project_release_show', { specProject: 'spec-a', releaseName: 'v2', slugs: ['x'] });
    expect(bad.body.code).toBe('CONFLICTING_FILTERS');
    const root = await w.call('spec_project_release_show', { specProject: 'spec-a', releaseName: 'v2', paths: ['plans/a.md'] });
    expect(root.body.code).toBe('INVALID_PATHS_FILTER');
    expect((await w.state({ slugs: ['x'] })).body.code).toBe('CONFLICTING_FILTERS');
    expect((await w.state({ paths: ['plans/a.md'] })).body.code).toBe('INVALID_PATHS_FILTER');
    fs.writeFileSync(path.join(a.projectDir, 'pages', 'kept.md'), '# Kept\n');
    a.status.markStale(PROJECTION_IDS.sections);
    const stale = await w.state({ include: ['pages'], projection: 'presence' });
    expect(stale.isError).toBe(true);
    expect(stale.body.code).toBe('INDEX_STALE');
    const atRelease = await w.call('spec_project_release_show', { specProject: 'spec-a', releaseName: 'v2', include: ['pages'] });
    expect(atRelease.isError, JSON.stringify(atRelease.body)).toBe(false);
    expect(atRelease.body.pages).toEqual([{ path: 'kept.md' }]);
  });

  it('[section:q1eqh2kp] the loop\'s read without a release: presence lists every section of a page whose outline exceeds the agent budget, with the sizes `release_show` reports', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    // 400 anchored sections with long headings: their outline rows alone are far over DEFAULT_BUDGET_CHARS.
    const count = 400;
    const heading = (i: number) => `Section ${i} ${'h'.repeat(120)}`;
    const text = Array.from({ length: count }, (_, i) => `<!-- anchor: sec${String(i).padStart(5, '0')} -->\n## ${heading(i)}\n\nBody ${i}.\n`).join('\n');
    fs.writeFileSync(path.join(a.projectDir, 'pages', 'long.md'), text);
    const expected = Array.from({ length: count }, (_, i) => ({
      anchor: `sec${String(i).padStart(5, '0')}`,
      heading: heading(i),
      level: 2,
      // The own body: the blank line under the heading, the text, the blank line before the next anchor.
      size: Buffer.byteLength(`\nBody ${i}.\n`, 'utf8'),
    }));
    expect(JSON.stringify(expected).length).toBeGreaterThan(DEFAULT_BUDGET_CHARS);
    const res = await w.state({ include: ['pages'], paths: ['pages/long.md'], projection: 'presence' });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    const row = (res.body.pages as Array<Record<string, any>>)[0]!;
    expect(row.exists).toBe(true);
    expect(row.size).toBe(Buffer.byteLength(text, 'utf8'));
    // Every section, none cut by the budget, and the rows `release_show` builds at a release for the same text.
    expect(row.sections).toHaveLength(count);
    expect(row.sections).toEqual(expected);
    expect(row.sections).toEqual(pageStateSections(text));
  });

  it('[section:q1eqh2kp] the loop\'s read without a release: presence lists every section of a page whose frontmatter alone exceeds the agent budget', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    const text = `---\nnotes: "${'n'.repeat(DEFAULT_BUDGET_CHARS + 100)}"\n---\n<!-- anchor: fmbig001 -->\n# First\n\nOne.\n\n## Second\n\nTwo.\n`;
    fs.writeFileSync(path.join(a.projectDir, 'pages', 'fm.md'), text);
    // The agent's outline of this page has no room for a section beside its frontmatter.
    const outline = await a.current.discovery.getPageOutline({ rootId: 'pages', path: 'fm.md' });
    expect(outline.truncated).toBe(true);
    expect(outline.sections).toEqual([]);
    const res = await w.state({ include: ['pages'], paths: ['pages/fm.md'], projection: 'presence' });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    const row = (res.body.pages as Array<Record<string, any>>)[0]!;
    expect(row.exists).toBe(true);
    expect(row.sections).toEqual([
      { anchor: 'fmbig001', heading: 'First', level: 1, size: Buffer.byteLength('\nOne.\n', 'utf8') },
      { anchor: null, heading: 'Second', level: 2, size: Buffer.byteLength('\nTwo.\n', 'utf8') },
    ]);
    expect(row.sections).toEqual(pageStateSections(text));
  });

  it('[section:q1eqh2kp] the loop\'s read without a release: identification reads no section of a page; presence reads them through the freshness gate', async () => {
    const w = await world();
    const a = w.sources.get('spec-a')!;
    fs.writeFileSync(path.join(a.projectDir, 'pages', 'kept.md'), '# Kept\n');
    const reads: string[] = [];
    const pageSections = a.current.pageSections;
    a.current.pageSections = async (rootId, relPath) => {
      reads.push(`${rootId}/${relPath}`);
      return pageSections(rootId, relPath);
    };
    const ids = await w.state({ include: ['pages'] });
    expect(ids.body).toEqual({ release: null, total: { pages: 1 }, pages: [{ path: 'kept.md' }] });
    expect(reads).toEqual([]);
    const presence = await w.state({ include: ['pages'], projection: 'presence' });
    expect(presence.isError, JSON.stringify(presence.body)).toBe(false);
    expect(reads).toEqual(['pages/kept.md']);
  });

  it('[section:ygpbjnpf] on a project in state `needs-activation` ends with SPEC_PROJECT_UNAVAILABLE, without activating it', async () => {
    const w = await world();
    const res = await w.call('spec_project_release_show', { specProject: 'spec-n', releaseName: 'v2' });
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.status).toBe('needs-activation');
    expect(w.activated).toEqual([]);
  });
});

// --- no activation ------------------------------------------------------------

describe('M64 — the reads of the code project\'s agent have no effects (2.1.95, nom564wa)', () => {
  it('[ac:m64-agent-read-no-activation] a read of the code project\'s agent does not activate a spec project in state `needs-activation`', async () => {
    const w = await world();
    const startedBefore = [...w.started];
    expect((await w.call('get_spec_project_scope', { specProject: 'spec-n' })).body.status).toBe('needs-activation');
    expect((await w.call('spec_project_release_diff', { specProject: 'spec-n', fromReleaseName: 'v1', toReleaseName: 'v2' })).body.status).toBe(
      'needs-activation',
    );
    expect((await w.call('spec_project_release_show', { specProject: 'spec-n', releaseName: 'v2' })).body.status).toBe('needs-activation');
    for (let i = 0; i < 5; i += 1) await flush();
    // Nothing activated, nothing built again, the state is as it was.
    expect(w.activated).toEqual([]);
    expect(w.started).toEqual(startedBefore);
    expect(w.cache.peekStates().get('spec-n')).toBe('needs-activation');
    expect(w.cache.getLive('spec-n')).toBeNull();
  });
});

/**
 * 2.1.121 — M65 `spivppxm`, `g6kq8zug`: the workflow `brief-implementation`
 * reads its brief from the `briefs` root of its OWN (code) project, and the
 * port writes nothing in a spec project — the patches and the brief's flag are
 * the roles' tools (`create_patch`, `mark_brief_implemented`).
 */
describe('M65 — the workflow brief-implementation reads its brief in its own project (2.1.121, spivppxm)', () => {
  it('[entity:get-brief] the port reads the brief of the code project\'s briefs root and touches no spec project', async () => {
    const w = await world();
    const codeBriefs = tmp('c4s-code-briefs-');
    fs.writeFileSync(
      path.join(codeBriefs, 'brief-2026-12-01.md'),
      ['---', 'type: brief', "generated_at: '2026-12-01T00:00:00.000Z'", 'implemented: false', '---', '# From a conversation\n'].join('\n'),
    );
    const port = briefImplementationSpec({ briefs: briefsOver(codeBriefs) });
    expect(await port.readBrief({ projectId: 'code', path: 'brief-2026-12-01.md' })).toEqual({
      body: '# From a conversation\n',
      origin: null,
      implemented: false,
    });
    // No spec project was asked for the brief, and nothing was written there.
    for (const id of ['spec-a', 'spec-b']) {
      expect(w.sources.get(id)!.writeCalls).toEqual([]);
      expect(w.sources.get(id)!.showCalls).toEqual([]);
    }
    expect(port).not.toHaveProperty('createPatch');
    expect(port).not.toHaveProperty('markBriefImplemented');
  });
});

/**
 * 2.2.20 — M23 `m23mcp01`: the loop's `create-patch` in the `internal` channel
 * exists in a spec project only with the subject `patches`; a project whose
 * type lacks it (e.g. Agent) has no `writes.createPatch`, and the write ends
 * with `SPEC_PROJECT_UNAVAILABLE` in the detail shape it always had.
 */
describe('M23 — create-patch only toward a spec project with the subject `patches` (2.2.20)', () => {
  const input = { release: 'v2', desc: 'drift', patchKind: 'drift', body: '# Found\n', createdBy: 'agent' };
  const refusal = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SpecProjectReadError);
    return err as SpecProjectReadError;
  };

  it('[ac:ac-create-patch-z-kanalu-internal-do-spe] a spec project without `patches` (no `createPatch`) refuses with SPEC_PROJECT_UNAVAILABLE', async () => {
    // The Agent type has `pages` but no `patches`: the context builds its writes without `createPatch`.
    const agent = hostProjectTypeRegistry().get('agent')!;
    expect(agent.capabilities.subjects).toContain('pages');
    expect(agent.capabilities.subjects).not.toContain('patches');
    const w = await world();
    const src = w.sources.get('spec-b')!;
    src.writes = { markBriefImplemented: src.writes!.markBriefImplemented };
    const err = await refusal(specProjectWrite(w.deps, 'spec-b', (wr) => wr.createPatch(input)));
    expect(err.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(err.extra).toEqual({ status: 'no-releases' });
    expect(src.writeCalls).toEqual([]);
  });

  it('[ac:ac-create-patch-z-kanalu-internal-do-spe] a spec project with no writes at all keeps the same refusal and detail shape', async () => {
    const w = await world();
    const src = w.sources.get('spec-b')!;
    delete src.writes;
    const err = await refusal(specProjectWrite(w.deps, 'spec-b', (wr) => wr.createPatch(input)));
    expect(err.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(err.extra).toEqual({ status: 'no-releases' });
  });

  it('[ac:ac-create-patch-z-kanalu-internal-do-spe] with `createPatch` the write goes through, and its own codes pass unchanged', async () => {
    const w = await world();
    expect(await specProjectWrite(w.deps, 'spec-a', (wr) => wr.createPatch(input))).toEqual({ path: 'patch-of-v2.md' });
    expect(w.sources.get('spec-a')!.writeCalls).toEqual([['createPatch', input]]);
    // RELEASE_NOT_FOUND / VALIDATION / PATCH_WRITE_FAILED come from the spec project's own write, unmapped.
    for (const code of ['RELEASE_NOT_FOUND', 'VALIDATION', 'PATCH_WRITE_FAILED']) {
      w.sources.get('spec-a')!.writes!.createPatch = async () => {
        throw new SpecProjectReadError(code, code, undefined);
      };
      const err = await refusal(specProjectWrite(w.deps, 'spec-a', (wr) => wr.createPatch(input)));
      expect(err.code).toBe(code);
    }
  });
});

