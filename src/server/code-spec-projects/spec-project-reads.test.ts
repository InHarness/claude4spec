import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import matter from 'gray-matter';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildCodeToolsServer } from '../mcp/code-tools.js';
import { buildBriefToolsServer } from '../mcp/brief-tools.js';
import { createReleaseToolsServer } from '../mcp/release-tools/index.js';
import { BriefService, type BriefServiceDeps } from '../services/brief.js';
import { releaseDiffOperation } from '../services/release-operations.js';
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
import { SpecProjectReadError, type SpecProjectReadSource, type SpecProjectReadsDeps } from './spec-project-reads.js';
import { BRIEF_PATCH_CREATED_BY as PATCH_CREATED_BY } from '../implementations/brief-spec.js';
import { briefImplementationSpec as specProjectPort } from '../implementations/brief-spec-reads.js';

/**
 * 2.1.95 — M64 `ygpbjnpf`, `2okosg8t`, `nom564wa`, `x55i1srr`: the three reads
 * of the code project's agent (`list_spec_project_briefs`,
 * `get_spec_project_brief`, `spec_project_release_diff`), called the way the
 * agent calls them — through the `code-tools` server in the `internal` channel.
 *
 * The spec projects' contexts come from a REAL `ProjectContextCache` (M31), its
 * background builds doubled per project: ready, «needs activation», failed, or
 * held open (building). Each ready context carries a REAL `BriefService` over a
 * briefs directory on disk (its index doubled from the files) and a release
 * service double — the same sources the spec project's own `get_brief` and
 * `release_diff` read, so the payloads can be compared one for one.
 */

// --- fixture ---------------------------------------------------------------------

const tmpDirs: string[] = [];
const caches: ProjectContextCache[] = [];
afterEach(async () => {
  for (const c of caches.splice(0)) await c.disposeAll();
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
};

/** The spec project's release service double; `diffCalls` records what the delta was asked for. */
function releasesOf() {
  const diffCalls: unknown[] = [];
  const releaseService = {
    resolveReleaseId: (name: string) => name,
    getReleaseDiff: async (from: unknown, to: unknown, opts: unknown) => {
      diffCalls.push({ from, to, opts });
      return DELTA;
    },
    getUnreleasedDiff: async () => DELTA,
    // 2.1.111: snapshots are read from git, asynchronously; `getCurrentSnapshot` is gone.
    getReleaseSnapshot: async (id: unknown) => (id === 'v1' ? V1 : V2),
    getWorkingTreeSnapshot: async () => V2,
  } as unknown as ReleaseService;
  return { releaseService, diffCalls, roots: () => [{ id: 'pages' }] };
}

type Outcome = 'ready' | 'needs-activation' | 'failed' | 'building';

/**
 * A code project `code` in a workspace of spec projects: `spec-a` and `spec-b`
 * ready, `spec-n` «needs activation», `spec-f` failed, `spec-q` building (its
 * build held open — last in the queue, so the others finish). `spec-gone` is a
 * declared id outside the workspace.
 */
async function world(opts: { specProjects?: string[] } = {}) {
  const outcomes: Record<string, Outcome> = {
    'spec-a': 'ready',
    'spec-b': 'ready',
    'spec-n': 'needs-activation',
    'spec-f': 'failed',
    'spec-q': 'building',
  };
  const composition = [{ id: 'code', projectType: 'codebase' }, ...Object.keys(outcomes).map((id) => ({ id }))];
  const sources = new Map<string, SpecProjectReadSource & { dir: string; diffCalls: unknown[]; writeCalls: unknown[][] }>();
  for (const id of Object.keys(outcomes)) {
    const dir = path.join(tmp(`c4s-${id}-`), '.claude4spec', 'briefs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'v1-to-v2.md'), briefFile('v1', 'v2', false, `# Brief v1 → v2 of ${id}\n\nWhat to build.\n`));
    fs.writeFileSync(path.join(dir, 'initial-v1.md'), briefFile(null, 'v1', true, `# First brief of ${id}\n`));
    const { releaseService, diffCalls, roots } = releasesOf();
    const writeCalls: unknown[][] = [];
    // 2.1.103 (M65): the spec project's own two operations the loop calls, recorded.
    const writes = {
      createPatch: async (input: Record<string, unknown>) => {
        writeCalls.push(['createPatch', input]);
        return { path: `patch-of-${String(input.brief)}` };
      },
      markBriefImplemented: async (briefPath: string) => {
        writeCalls.push(['markBriefImplemented', briefPath]);
      },
    };
    sources.set(id, { briefs: briefsOver(dir), release: { releaseService, roots }, writes, dir, diffCalls, writeCalls });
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
  const config = { specProjects: opts.specProjects ?? ['spec-a', 'spec-b', 'spec-n', 'spec-f', 'spec-q', 'spec-gone'] };
  /** The code project's registry record — `confirmedSpecProjects` absent means no consent (as in a Run). */
  const codeRecord: { confirmedSpecProjects?: Array<{ id: string; path: string }> } = { confirmedSpecProjects: [] };
  const confirm = (...ids: string[]) => {
    codeRecord.confirmedSpecProjects = [...(codeRecord.confirmedSpecProjects ?? []), ...ids.map((id) => ({ id, path: `specs/${id}` }))];
  };
  const paths = new Map(Object.keys(outcomes).map((id) => [id, `specs/${id}`]));
  /** Runs once inside the released context, before the read — the window in which a test releases it. */
  let beforeRead: ((id: string) => Promise<void>) | null = null;

  const deps: SpecProjectReadsDeps = {
    currentProjectId: 'code',
    readSpecProjects: () => config.specProjects,
    workspaceProjects: () => composition,
    states: () => cache.readStates(),
    readyName: (id) => (cache.getLive(id) ? `Spec ${id}` : null),
    capabilitiesOfCopy: (copy) => types.capabilitiesOfCopy(copy),
    // The wiring of the project context: the record's field, absent ⇒ none.
    confirmedSpecProjects: () => codeRecord.confirmedSpecProjects ?? [],
    currentPath: (id) => (composition.some((p) => p.id === id) ? (paths.get(id) ?? null) : null),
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
  const groups = async (args: Record<string, unknown> = {}) => {
    const res = await call('list_spec_project_briefs', args);
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    return res.body.specProjects as Array<Record<string, any>>;
  };
  return {
    deps,
    cache,
    started,
    activated,
    sources,
    config,
    codeRecord,
    confirm,
    paths,
    call,
    groups,
    releaseMidCall: () => {
      beforeRead = async (id) => {
        cache.invalidate(id);
        await flush();
      };
    },
    /** The ready context answers with a status instead of its reads (the wiring's `no-briefs`). */
    sourceAnswersStatus: (status: string) => {
      beforeRead = async () => {
        throw new SpecProjectReadError('SPEC_PROJECT_UNAVAILABLE', 'no briefs', undefined, { status });
      };
    },
  };
}

// --- list_spec_project_briefs -------------------------------------------------------

describe('M64 — list_spec_project_briefs (2.1.95)', () => {
  it('[ac:m64-agent-list-file-order] without `specProject` the groups come in the order of the entries of the config file', async () => {
    const w = await world({ specProjects: ['spec-n', 'spec-b', 'spec-gone', 'spec-a'] });
    expect((await w.groups()).map((g) => g.id)).toEqual(['spec-n', 'spec-b', 'spec-gone', 'spec-a']);
    w.config.specProjects = ['spec-a', 'spec-n', 'spec-b'];
    expect((await w.groups()).map((g) => g.id)).toEqual(['spec-a', 'spec-n', 'spec-b']);
  });

  it('[ac:m64-agent-list-filter-pending] with `implemented: false` no implemented brief is returned', async () => {
    const w = await world();
    w.confirm('spec-a');
    const all = (await w.groups({ specProject: 'spec-a' }))[0]!;
    expect(all.briefs.map((b: { path: string }) => b.path).sort()).toEqual(['initial-v1.md', 'v1-to-v2.md']);
    const pending = (await w.groups({ specProject: 'spec-a', implemented: false }))[0]!;
    expect(pending.briefs.map((b: { path: string }) => b.path)).toEqual(['v1-to-v2.md']);
    expect(pending.briefs.every((b: { implemented: boolean }) => b.implemented === false)).toBe(true);
    expect(pending.total).toBe(1);
  });

  it('[ac:m64-agent-list-not-declared] `specProject` outside the list ends with SPEC_PROJECT_NOT_DECLARED, the declared ids in the hint', async () => {
    const w = await world({ specProjects: ['spec-a', 'spec-b'] });
    const res = await w.call('list_spec_project_briefs', { specProject: 'spec-n' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_DECLARED');
    expect(res.body.hint).toContain('spec-a, spec-b');
    expect(res.body.declaredSpecProjects).toEqual(['spec-a', 'spec-b']);
  });

  it('[ac:m64-agent-list-not-ready-no-briefs] the group of a confirmed project in a status other than `ready` has no briefs', async () => {
    const w = await world();
    w.confirm('spec-n', 'spec-f', 'spec-q');
    const byId = new Map((await w.groups()).map((g) => [g.id, g]));
    expect(byId.get('spec-n')).toEqual({ id: 'spec-n', status: 'needs-activation', confirmed: true });
    expect(byId.get('spec-f')).toEqual({ id: 'spec-f', status: 'failed', confirmed: true });
    expect(byId.get('spec-q')).toEqual({ id: 'spec-q', status: 'building', confirmed: true });
    for (const id of ['spec-n', 'spec-f', 'spec-q']) expect(byId.get(id)).not.toHaveProperty('briefs');
  });

  it('[ac:m64-agent-list-ready-briefs] the group of a confirmed project in status `ready` has briefs', async () => {
    const w = await world();
    w.confirm('spec-a');
    const group = (await w.groups()).find((g) => g.id === 'spec-a')!;
    expect(group.status).toBe('ready');
    expect(group.confirmed).toBe(true);
    expect(group.briefs.length).toBe(2);
    expect(group.briefs.find((b: { path: string }) => b.path === 'v1-to-v2.md')).toEqual({
      path: 'v1-to-v2.md',
      title: 'Brief v1 to v2',
      fromRelease: 'v1',
      toRelease: 'v2',
      implemented: false,
      generatedAt: '2026-11-01T00:00:00.000Z',
    });
    expect(group.total).toBe(2);
    expect(group.hasMore).toBe(false);
  });

  it('[ac:m64-agent-list-ready-name] the group of a confirmed project in status `ready` has `name`', async () => {
    const w = await world();
    w.confirm('spec-a');
    expect((await w.groups()).find((g) => g.id === 'spec-a')!.name).toBe('Spec spec-a');
  });

  it('[ac:m64-agent-list-unconfirmed-flag] the group of an unconfirmed project has `confirmed: false`', async () => {
    const w = await world();
    w.confirm('spec-a');
    const group = (await w.groups()).find((g) => g.id === 'spec-b')!;
    expect(group.status).toBe('ready');
    expect(group.confirmed).toBe(false);
  });

  it('[ac:m64-agent-list-unconfirmed-no-briefs] the group of an unconfirmed project has no briefs', async () => {
    const w = await world();
    const group = (await w.groups()).find((g) => g.id === 'spec-b')!;
    expect(group).not.toHaveProperty('briefs');
    expect(group).not.toHaveProperty('total');
    // Also when the project is named alone.
    expect((await w.groups({ specProject: 'spec-b' }))[0]).toEqual({ id: 'spec-b', status: 'ready', confirmed: false });
  });

  it('[ac:m64-agent-list-unconfirmed-no-name] the group of an unconfirmed project has no `name`', async () => {
    const w = await world();
    const group = (await w.groups()).find((g) => g.id === 'spec-b')!;
    expect(group).not.toHaveProperty('name');
    expect(Object.keys(group).sort()).toEqual(['confirmed', 'id', 'status']);
  });

  it('[ac:m64-edge-agent-list-current-id] without `specProject` no group of the current project is returned', async () => {
    const w = await world({ specProjects: ['spec-a', 'code', 'spec-b'] });
    expect((await w.groups()).map((g) => g.id)).toEqual(['spec-a', 'spec-b']);
  });

  it('[ac:m64-edge-agent-list-duplicate-id] without `specProject` no second group is returned for a duplicated `id`', async () => {
    const w = await world({ specProjects: ['spec-a', 'spec-b', 'spec-a'] });
    expect((await w.groups()).map((g) => g.id)).toEqual(['spec-a', 'spec-b']);
  });

  it('[ac:m64-edge-agent-list-limit-without-project] `limit` without `specProject` ends with VALIDATION', async () => {
    const w = await world();
    const res = await w.call('list_spec_project_briefs', { limit: 1 });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('VALIDATION');
    // With `specProject` the same window pages its briefs.
    w.confirm('spec-a');
    const page = (await w.groups({ specProject: 'spec-a', limit: 1 }))[0]!;
    expect(page.briefs).toHaveLength(1);
    expect(page.hasMore).toBe(true);
  });

  it('[ac:m64-edge-agent-list-context-released] with the spec project\'s context released during the call the list returns the group with its status', async () => {
    const w = await world();
    w.confirm('spec-a');
    w.releaseMidCall();
    const res = await w.call('list_spec_project_briefs', { specProject: 'spec-a' });
    expect(res.isError).toBe(false);
    expect(res.body.specProjects).toEqual([{ id: 'spec-a', status: 'building', confirmed: true }]);
  });

  it('[section:ygpbjnpf] a ready source that answers with a status gives the list a group with that status, not a refusal', async () => {
    const w = await world();
    w.confirm('spec-a');
    w.sourceAnswersStatus('no-briefs');
    const res = await w.call('list_spec_project_briefs', { specProject: 'spec-a' });
    expect(res.isError, JSON.stringify(res.body)).toBe(false);
    expect(res.body.specProjects).toEqual([{ id: 'spec-a', status: 'no-briefs', confirmed: true }]);
  });
});

// --- get_spec_project_brief --------------------------------------------------------

describe('M64 — get_spec_project_brief (2.1.95)', () => {
  /** The spec project's own explicit `get_brief`, over the same BriefService. */
  async function explicitGetBrief(briefs: BriefService, args: Record<string, unknown>) {
    const server = buildBriefToolsServer({ briefService: briefs, target: 'explicit' });
    const tool = server.tools.find((t) => t.name === 'get_brief')!;
    const res = (await tool.handler(args, {} as never)) as { content: Array<{ text: string }> };
    return JSON.parse(res.content[0]!.text) as Record<string, unknown>;
  }
  const withoutHint = ({ truncationHint: _hint, ...rest }: Record<string, unknown>) => rest;

  it('[ac:m64-agent-brief-equals-get-brief] returns a payload equal to an explicit `get_brief` in the spec project with the same path and window, `truncationHint` aside', async () => {
    const w = await world();
    w.confirm('spec-a');
    const a = w.sources.get('spec-a')!;
    // A brief over the budget: the payload is cut, so the hint is the only difference.
    fs.writeFileSync(path.join(a.dir, 'big.md'), briefFile('v2', null, false, `# Big\n${'line of text\n'.repeat(Math.ceil(DEFAULT_BUDGET_CHARS / 10))}`));
    for (const args of [
      { path: 'v1-to-v2.md' },
      { path: 'v1-to-v2.md', range: { start: 2, end: 4 } },
      { path: 'big.md' },
    ]) {
      const ours = await w.call('get_spec_project_brief', { specProject: 'spec-a', ...args });
      expect(ours.isError, JSON.stringify(ours.body)).toBe(false);
      const theirs = await explicitGetBrief(a.briefs as BriefService, args);
      expect(withoutHint(ours.body)).toEqual(withoutHint(theirs));
      expect(ours.body).toHaveProperty('hash');
    }
    const big = await w.call('get_spec_project_brief', { specProject: 'spec-a', path: 'big.md' });
    expect(big.body.truncated).toBe(true);
    expect(big.body.truncationHint).toContain('get_spec_project_brief');
    expect(big.body.truncationHint).toContain('specProject: "spec-a"');
  });

  it('[ac:m64-agent-brief-needs-activation] on a confirmed project in state `needs-activation` ends with SPEC_PROJECT_UNAVAILABLE', async () => {
    const w = await world();
    w.confirm('spec-n');
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-n', path: 'v1-to-v2.md' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.status).toBe('needs-activation');
    expect(res.body.hint).toMatch(/a person must open the project/);
  });

  it('[ac:m64-agent-brief-not-confirmed] on an unconfirmed project ends with SPEC_PROJECT_NOT_CONFIRMED', async () => {
    const w = await world();
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-a', path: 'v1-to-v2.md' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_CONFIRMED');
    expect(res.body.hint).toContain('#spec-projects');
  });

  it('[ac:m64-agent-brief-not-declared] with `specProject` outside the list ends with SPEC_PROJECT_NOT_DECLARED', async () => {
    const w = await world({ specProjects: ['spec-b'] });
    w.confirm('spec-a');
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-a', path: 'v1-to-v2.md' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_DECLARED');
    expect(res.body.declaredSpecProjects).toEqual(['spec-b']);
  });

  it('[ac:m64-agent-confirmation-next-call] a consent written during the thread holds from the next call of `get_spec_project_brief` on', async () => {
    const w = await world();
    const before = await w.call('get_spec_project_brief', { specProject: 'spec-b', path: 'v1-to-v2.md' });
    expect(before.body.code).toBe('SPEC_PROJECT_NOT_CONFIRMED');
    w.confirm('spec-b'); // the card writes the consent; the same server, the same thread
    const after = await w.call('get_spec_project_brief', { specProject: 'spec-b', path: 'v1-to-v2.md' });
    expect(after.isError).toBe(false);
    expect(after.body.body).toContain('Brief v1 → v2 of spec-b');
  });

  it('[ac:m64-edge-agent-brief-building] on a confirmed project in state `building` ends with SPEC_PROJECT_UNAVAILABLE', async () => {
    const w = await world();
    w.confirm('spec-q');
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-q', path: 'v1-to-v2.md' });
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.status).toBe('building');
  });

  it('[ac:m64-edge-agent-brief-context-released] with the spec project\'s context released during the call ends with SPEC_PROJECT_UNAVAILABLE', async () => {
    const w = await world();
    w.confirm('spec-a');
    w.releaseMidCall();
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-a', path: 'v1-to-v2.md' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.error).toMatch(/released during the call/);
  });

  it('[ac:m64-edge-agent-brief-current-id] with `specProject` equal to the current project\'s `id` ends with SPEC_PROJECT_NOT_DECLARED', async () => {
    const w = await world({ specProjects: ['code', 'spec-a'] });
    w.confirm('spec-a');
    const res = await w.call('get_spec_project_brief', { specProject: 'code', path: 'v1-to-v2.md' });
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_DECLARED');
    expect(res.body.declaredSpecProjects).toEqual(['spec-a']);
  });

  it('[ac:m64-edge-agent-brief-dotdot] a path containing `..` ends with INVALID_ARGUMENT', async () => {
    const w = await world();
    w.confirm('spec-a');
    for (const p of ['../outside.md', 'sub/../../outside.md', '..\\outside.md']) {
      const res = await w.call('get_spec_project_brief', { specProject: 'spec-a', path: p });
      expect(res.isError, p).toBe(true);
      expect(res.body.code, p).toBe('INVALID_ARGUMENT');
    }
  });

  it('[ac:m64-edge-agent-brief-not-in-workspace] on a project outside the workspace ends with SPEC_PROJECT_UNAVAILABLE', async () => {
    const w = await world();
    w.confirm('spec-gone');
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-gone', path: 'v1-to-v2.md' });
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.status).toBe('not-in-workspace');
  });

  it('[ac:m64-edge-agent-brief-path-changed] on a project whose path changed after the confirmation ends with SPEC_PROJECT_NOT_CONFIRMED', async () => {
    const w = await world();
    w.confirm('spec-a');
    expect((await w.call('get_spec_project_brief', { specProject: 'spec-a', path: 'v1-to-v2.md' })).isError).toBe(false);
    w.paths.set('spec-a', 'specs/moved-a'); // a commit moved the confirmed id to another path
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-a', path: 'v1-to-v2.md' });
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_CONFIRMED');
  });

  it('[ac:m64-edge-agent-brief-symlink-escape] a path of a link leaving the briefs root ends with BRIEF_NOT_FOUND', async () => {
    const w = await world();
    w.confirm('spec-a');
    const a = w.sources.get('spec-a')!;
    const outside = path.join(tmp('c4s-outside-'), 'secret.md');
    fs.writeFileSync(outside, briefFile('v1', 'v2', false, '# Secret of another project\n'));
    fs.symlinkSync(outside, path.join(a.dir, 'escape.md'));
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-a', path: 'escape.md' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('BRIEF_NOT_FOUND');
    expect(JSON.stringify(res.body)).not.toContain('Secret of another project');
  });

  it('[ac:m64-edge-agent-brief-unconfirmed-needs-activation] on an unconfirmed project in state `needs-activation` ends with SPEC_PROJECT_NOT_CONFIRMED', async () => {
    const w = await world();
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-n', path: 'v1-to-v2.md' });
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_CONFIRMED');
  });

  it('[ac:m64-edge-agent-run-not-confirmed] in a Run `get_spec_project_brief` ends with SPEC_PROJECT_NOT_CONFIRMED', async () => {
    const w = await world();
    // A Run: the code project's record comes without `confirmedSpecProjects` —
    // the consents do not travel with the order.
    delete w.codeRecord.confirmedSpecProjects;
    const res = await w.call('get_spec_project_brief', { specProject: 'spec-a', path: 'v1-to-v2.md' });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_CONFIRMED');
    expect(res.body.hint).toMatch(/in a Run there are no confirmations/);
  });
});

// --- spec_project_release_diff -------------------------------------------------------

describe('M64 — spec_project_release_diff (2.1.95)', () => {
  const WINDOW = { fromReleaseName: 'v1', toReleaseName: 'v2', roots: ['pages'] };

  it('[ac:m64-agent-diff-equals-release-diff] with a closed window and the brief\'s `roots` returns a delta equal to the spec project\'s `release_diff` for the same parameters', async () => {
    const w = await world();
    w.confirm('spec-a');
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

  it('[ac:m64-agent-diff-needs-activation] on a confirmed project in state `needs-activation` ends with SPEC_PROJECT_UNAVAILABLE', async () => {
    const w = await world();
    w.confirm('spec-n');
    const res = await w.call('spec_project_release_diff', { specProject: 'spec-n', ...WINDOW });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('SPEC_PROJECT_UNAVAILABLE');
    expect(res.body.status).toBe('needs-activation');
  });

  it('[ac:m64-agent-diff-not-confirmed] on an unconfirmed project ends with SPEC_PROJECT_NOT_CONFIRMED', async () => {
    const w = await world();
    const res = await w.call('spec_project_release_diff', { specProject: 'spec-a', ...WINDOW });
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_CONFIRMED');
    expect(w.sources.get('spec-a')!.diffCalls).toEqual([]);
  });

  it('[ac:m64-agent-diff-not-declared] with `specProject` outside the list ends with SPEC_PROJECT_NOT_DECLARED', async () => {
    const w = await world({ specProjects: ['spec-b'] });
    const res = await w.call('spec_project_release_diff', { specProject: 'spec-a', ...WINDOW });
    expect(res.body.code).toBe('SPEC_PROJECT_NOT_DECLARED');
  });
});

// --- no activation ------------------------------------------------------------

describe('M64 — the reads of the code project\'s agent have no effects (2.1.95, nom564wa)', () => {
  it('[ac:m64-agent-read-no-activation] a read of the code project\'s agent does not activate a spec project in state `needs-activation`', async () => {
    const w = await world();
    w.confirm('spec-n');
    const startedBefore = [...w.started];
    const group = (await w.groups({ specProject: 'spec-n' }))[0]!;
    expect(group.status).toBe('needs-activation');
    expect((await w.call('get_spec_project_brief', { specProject: 'spec-n', path: 'v1-to-v2.md' })).body.status).toBe('needs-activation');
    expect((await w.call('spec_project_release_diff', { specProject: 'spec-n', fromReleaseName: 'v1', toReleaseName: 'v2' })).body.status).toBe(
      'needs-activation',
    );
    for (let i = 0; i < 5; i += 1) await flush();
    // Nothing activated, nothing built again, the state is as it was.
    expect(w.activated).toEqual([]);
    expect(w.started).toEqual(startedBefore);
    expect(w.cache.peekStates().get('spec-n')).toBe('needs-activation');
    expect(w.cache.getLive('spec-n')).toBeNull();
  });
});

describe('M65 — the workflow brief-implementation reads and writes the brief project through the M64 gate (2.1.115, m65-requires-m21, m65-requires-m23)', () => {
  const ref = { projectId: 'spec-a', path: 'v1-to-v2.md', fromRelease: 'v1', toRelease: 'v2' };

  it('[section:q1eqh2kp] create-patch and mark-brief-implemented are called in the brief project, confirmed on this machine; unconfirmed, nothing is written', async () => {
    const w = await world();
    const port = specProjectPort(w.deps);
    await expect(port.createPatch(ref, { kind: 'drift', desc: 'd', body: 'b' })).rejects.toMatchObject({ code: 'SPEC_PROJECT_NOT_CONFIRMED' });
    await expect(port.markBriefImplemented(ref)).rejects.toMatchObject({ code: 'SPEC_PROJECT_NOT_CONFIRMED' });
    expect(w.sources.get('spec-a')!.writeCalls).toEqual([]);

    w.confirm('spec-a');
    expect(await port.createPatch(ref, { kind: 'missing', desc: 'd', body: 'b' })).toEqual({ path: 'patch-of-v1-to-v2.md' });
    await port.markBriefImplemented(ref);
    expect(w.sources.get('spec-a')!.writeCalls).toEqual([
      ['createPatch', { brief: 'v1-to-v2.md', desc: 'd', patchKind: 'missing', body: 'b', createdBy: PATCH_CREATED_BY }],
      ['markBriefImplemented', 'v1-to-v2.md'],
    ]);
    // the other spec project is untouched
    expect(w.sources.get('spec-b')!.writeCalls).toEqual([]);
  });

  it('[section:ao0op0lo] the brief read of a start refuses an unconfirmed spec project and answers the window and the flag of a confirmed one', async () => {
    const w = await world();
    const port = specProjectPort(w.deps);
    await expect(port.readBrief({ projectId: 'spec-a', path: 'v1-to-v2.md' })).rejects.toMatchObject({ code: 'SPEC_PROJECT_NOT_CONFIRMED' });
    w.confirm('spec-a');
    expect(await port.readBrief({ projectId: 'spec-a', path: 'v1-to-v2.md' })).toEqual({ fromRelease: 'v1', toRelease: 'v2', implemented: false });
    expect(await port.readBrief({ projectId: 'spec-a', path: 'initial-v1.md' })).toEqual({ fromRelease: null, toRelease: 'v1', implemented: true });
  });
});
