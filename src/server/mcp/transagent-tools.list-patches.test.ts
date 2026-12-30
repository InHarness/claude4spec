import { describe, expect, it } from 'vitest';
import matter from 'gray-matter';
import { buildTransagentToolsServer, TRANSAGENT_TOOL_NAMES } from './transagent-tools.js';
import { PatchService } from '../services/patch.js';
import type { TransagentDispatcher } from '../services/transagent-dispatcher.js';
import { systemRootId } from '../../shared/root-kinds.js';
import { DEFAULT_LIMITS, MAX_LIMIT, resolvePageRequest } from '../discovery/pagination.js';
import { CATALOG } from '../operations/catalog.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import { toolAdmittedByProfile } from '../operations/profile-gate.js';
import { PATCH_TOOL_RECORDS } from '../../../tests/helpers/patch-tool-records.js';
import { expectToolMatchesToolRecord } from '../../../tests/helpers/write-tool-records.js';

/**
 * 2.1.18 (M23 `m23brsv01` / `m23mcp01` / `m23edg01`, M44 `3f5ej79s`) —
 * `list_patches`, rendered in `transagent-tools` for the top-level chat
 * orchestrator. A REAL `PatchService.listPatches` (filters, 2.2.47: the RESOLVED
 * `state` — `state`, else the older `applied`, else pending —, the domain order) over an in-memory frontmatter index
 * whose records are parsed from raw patch files by gray-matter — the same parse
 * the real indexer does, so an unquoted `created_at` arrives as a `Date`.
 *
 * 2.1.121 (M23 `m23rel01`) — the filter is `release` (a release name of the
 * project), the row's `release` is `null` for a patch whose release is unknown.
 */

type Rec = { rootId: string; path: string; frontmatter: Record<string, unknown> };

const PATCHES = systemRootId('patches');

function patchFile(fm: Record<string, string | boolean>): Record<string, unknown> {
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${String(v)}`);
  return matter(['---', 'type: patch', ...lines, '---', '', '# Patch', ''].join('\n')).data;
}

function serviceOver(patches: Record<string, Record<string, unknown>>, releases: string[] = ['r1']) {
  const records: Rec[] = Object.entries(patches).map(([p, frontmatter]) => ({ rootId: PATCHES, path: p, frontmatter }));
  const frontmatterIndexer = {
    // The real indexer answers sorted by path — the order listPatches must NOT keep.
    findByFrontmatterType: (type: string, opts: { rootId?: string } = {}) =>
      records
        .filter((r) => r.frontmatter.type === type && (!opts.rootId || r.rootId === opts.rootId))
        .sort((a, b) => a.path.localeCompare(b.path)),
  };
  return new PatchService({
    patchesPages: { rootId: PATCHES },
    frontmatterIndexer,
    pageVersions: { getLatestForPath: () => null },
    chatService: { threadCountForPatch: () => 0 },
    releaseNames: () => new Set(releases),
  } as unknown as ConstructorParameters<typeof PatchService>[0]);
}

const dispatcher = { run: async () => ({ threadId: 'c', summary: '' }) } as unknown as TransagentDispatcher;

function listTool(service: PatchService) {
  // The turn handler passes both sets; `list_plans` is asserted in its own file.
  const server = buildTransagentToolsServer({
    parentThreadId: 'parent_1',
    dispatcher,
    patches: service,
    plans: { listPlans: () => [] },
    projectId: 'p1',
  });
  const tool = server.tools.find((t) => t.name === 'list_patches');
  if (!tool) throw new Error('list_patches not registered');
  return { server, tool };
}

async function list(service: PatchService, args: Record<string, unknown> = {}) {
  const res = (await listTool(service).tool.handler(args)) as { isError?: boolean; content: Array<{ text: string }> };
  return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as Record<string, any> };
}

const paths = (body: Record<string, any>) => (body.patches as Array<{ path: string }>).map((p) => p.path);

describe('transagent-tools · list_patches (2.1.18)', () => {
  it('[section:m23mcp01] is registered on transagent-tools beside runTransagent, read-only, with optional release / state / limit / offset', () => {
    const { server, tool } = listTool(serviceOver({}));
    expect(server.tools.map((t) => t.name)).toEqual([...TRANSAGENT_TOOL_NAMES]);
    const shape = tool.inputSchema as Record<string, { isOptional(): boolean }>;
    expect(Object.keys(shape).sort()).toEqual(['limit', 'offset', 'release', 'state']);
    for (const k of Object.keys(shape)) expect(shape[k]!.isOptional(), k).toBe(true);
    expect(tool.annotations?.readOnlyHint).toBe(true);
  });

  it('[ac:ac-list-patches-zwraca-patche-w-porzadku] returns patches ordered by created_at ascending, ties by path, undated last by path', async () => {
    const service = serviceOver({
      'a-late.md': patchFile({ release: 'r1', patch_kind: 'drift', created_at: '2026-10-03T00:00:00.000Z' }),
      'b-early.md': patchFile({ release: 'r1', patch_kind: 'drift', created_at: '2026-10-01T00:00:00.000Z' }),
      'z-tie.md': patchFile({ release: 'r1', patch_kind: 'drift', created_at: '2026-10-02T00:00:00.000Z' }),
      'c-tie.md': patchFile({ release: 'r1', patch_kind: 'drift', created_at: '2026-10-02T00:00:00.000Z' }),
      'y-undated.md': patchFile({ release: 'r1', patch_kind: 'drift' }),
      'd-undated.md': patchFile({ release: 'r1', patch_kind: 'drift' }),
    });
    const { isError, body } = await list(service);
    expect(isError).toBe(false);
    expect(paths(body)).toEqual(['b-early.md', 'c-tie.md', 'z-tie.md', 'a-late.md', 'd-undated.md', 'y-undated.md']);
    // The created_at values are non-decreasing over the dated prefix.
    const dated = (body.patches as Array<{ createdAt: string | null }>).map((p) => p.createdAt).filter((c): c is string => c !== null);
    expect([...dated].sort()).toEqual(dated);
    // The domain owns the order, so the REST list (same method) gets it too.
    expect(service.listPatches().map((p) => p.path)).toEqual(paths(body));
  });

  // 2.2.47: `ac-list-patches-z-applied-false-zwraca-w` is retired with the `applied`
  // parameter (breaking) — its successor is the `state: pending` filter below.
  it('[ac:ac-list-patches-z-state-pending-zwraca-w] [ac:ac-patch-w-stanie-rejected-nie-wraca-w-w] P-L1: with state: pending returns only pending patches — a rejected patch is not in it, nor an applied one', async () => {
    const service = serviceOver({
      'p1.md': patchFile({ release: 'r1', patch_kind: 'drift', state: 'applied', applied: true, created_at: '2026-10-01T00:00:00.000Z' }),
      'p2.md': patchFile({ release: 'r1', patch_kind: 'drift', state: 'pending', applied: false, created_at: '2026-10-02T00:00:00.000Z' }),
      'p3.md': patchFile({ release: 'r1', patch_kind: 'missing', state: 'rejected', applied: false, rejected_reason: 'contradicts M10', created_at: '2026-10-03T00:00:00.000Z' }),
      // No `state`: resolved from the older `applied`, else as pending.
      'p4.md': patchFile({ release: 'r1', patch_kind: 'drift', applied: true, created_at: '2026-10-04T00:00:00.000Z' }),
      'p5.md': patchFile({ release: 'r1', patch_kind: 'drift', created_at: '2026-10-05T00:00:00.000Z' }),
    });
    const { isError, body } = await list(service, { state: 'pending' });
    expect(isError).toBe(false);
    expect(paths(body)).toEqual(['p2.md', 'p5.md']);
    expect(paths(body)).not.toContain('p3.md');
    expect((body.patches as Array<{ state: string }>).every((p) => p.state === 'pending')).toBe(true);
    expect(body.total).toBe(2);
    // The rows carry the resolved state, never an `applied` field.
    expect(body.patches.every((p: Record<string, unknown>) => !('applied' in p))).toBe(true);
    // The other two states, and no filter at all.
    expect(paths((await list(service, { state: 'applied' })).body)).toEqual(['p1.md', 'p4.md']);
    expect(paths((await list(service, { state: 'rejected' })).body)).toEqual(['p3.md']);
    const all = (await list(service)).body.patches as Array<{ path: string; state: string }>;
    expect(all.map((p) => [p.path, p.state])).toEqual([
      ['p1.md', 'applied'],
      ['p2.md', 'pending'],
      ['p3.md', 'rejected'],
      ['p4.md', 'applied'],
      ['p5.md', 'pending'],
    ]);
  });

  it('[entity:list-patches] a state outside pending / applied / rejected is refused with VALIDATION, and the retired `applied` parameter is not part of the input', async () => {
    const service = serviceOver({
      'p1.md': patchFile({ release: 'r1', patch_kind: 'drift', created_at: '2026-10-01T00:00:00.000Z' }),
    });
    for (const state of ['done', 'Pending', '', 'completed']) {
      const res = await list(service, { state });
      expect(res.isError, state).toBe(true);
      expect(JSON.stringify(res.body), state).toContain('VALIDATION');
    }
    const { tool } = listTool(service);
    expect(Object.keys(tool.inputSchema as Record<string, unknown>)).not.toContain('applied');
  });

  it('[ac:ac-list-patches-z-filtrem-brief-zwraca-w] with the release filter returns only the patches pinned to that release; no fallback by file-name prefix; a name with no release is an empty list', async () => {
    const service = serviceOver(
      {
        'one-a.md': patchFile({ release: 'one', patch_kind: 'drift', created_at: '2026-10-01T00:00:00.000Z' }),
        'two-a.md': patchFile({ release: 'two', patch_kind: 'drift', created_at: '2026-10-02T00:00:00.000Z' }),
        'one-b.md': patchFile({ release: 'one', patch_kind: 'drift', created_at: '2026-10-03T00:00:00.000Z' }),
        // No `release:` key — NOT resolved by its file-name prefix (`m23rel01`).
        'one-c.md': patchFile({ patch_kind: 'drift', created_at: '2026-10-04T00:00:00.000Z' }),
      },
      ['one', 'two'],
    );
    const { body } = await list(service, { release: 'one' });
    expect(paths(body)).toEqual(['one-a.md', 'one-b.md']);
    expect((body.patches as Array<{ release: string }>).every((p) => p.release === 'one')).toBe(true);
    expect(paths((await list(service, { release: 'two' })).body)).toEqual(['two-a.md']);
    expect(paths((await list(service, { release: 'three' })).body)).toEqual([]);
  });

  it('[ac:ac-patch-z-polem-brief-i-bez-pola-releas] [ac:ac-patch-ktorego-release-wskazuje-usunie] a legacy patch with `brief` and no `release`, and a patch whose release was deleted, both answer `release: null` (release unknown)', async () => {
    const service = serviceOver(
      {
        'legacy.md': patchFile({ brief: 'v1-to-v2.md', patch_kind: 'drift', created_at: '2026-10-01T00:00:00.000Z' }),
        'gone.md': patchFile({ release: 'deleted', patch_kind: 'drift', created_at: '2026-10-02T00:00:00.000Z' }),
        'known.md': patchFile({ release: 'r1', patch_kind: 'drift', created_at: '2026-10-03T00:00:00.000Z' }),
      },
      ['r1'],
    );
    const rows = (await list(service)).body.patches as Array<{ path: string; release: string | null }>;
    expect(rows.map((r) => [r.path, r.release])).toEqual([
      ['legacy.md', null],
      ['gone.md', null],
      ['known.md', 'r1'],
    ]);
    // A deleted release in the filter matches nothing.
    expect(paths((await list(service, { release: 'deleted' })).body)).toEqual([]);
  });

  it('[ac:ac-patch-legacy-ze-status-completed-i-be] P-U1: a legacy patch with status: completed and neither state nor applied is in list_patches({ state: "pending" })', async () => {
    const service = serviceOver({
      'legacy.md': patchFile({ release: 'r1', patch_kind: 'drift', status: 'completed', created_at: '2026-01-02T00:00:00.000Z' }),
      'done.md': patchFile({ release: 'r1', patch_kind: 'drift', applied: true, created_at: '2026-01-03T00:00:00.000Z' }),
    });
    const { body } = await list(service, { state: 'pending' });
    expect(paths(body)).toEqual(['legacy.md']);
    expect(body.patches[0].state).toBe('pending');
  });

  it('[section:m23brsv01] windows the list per the M39 implicit matrix: limit / offset, total before the slice, hasMore, finite default', async () => {
    const many: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < DEFAULT_LIMITS.listPatches + 5; i++) {
      const n = String(i).padStart(3, '0');
      many[`p-${n}.md`] = patchFile({ release: 'r1', patch_kind: 'drift', created_at: `2026-01-01T00:00:00.${n}Z` });
    }
    const service = serviceOver(many);

    const first = (await list(service)).body;
    expect(first.patches).toHaveLength(DEFAULT_LIMITS.listPatches);
    expect(first.total).toBe(DEFAULT_LIMITS.listPatches + 5);
    expect(first.hasMore).toBe(true);

    const page = (await list(service, { limit: 2, offset: 1 })).body;
    expect(paths(page)).toEqual(['p-001.md', 'p-002.md']);
    expect(page.total).toBe(DEFAULT_LIMITS.listPatches + 5);
    expect(page.hasMore).toBe(true);

    const tail = (await list(service, { limit: 10, offset: DEFAULT_LIMITS.listPatches })).body;
    expect(tail.patches).toHaveLength(5);
    expect(tail.hasMore).toBe(false);
  });

  it('[entity:transagent-tools-list-patches] transagent-tools · list_patches: the record\'s name, description, `release` (string) + `state` (string) + `limit` / `offset` (integers), all optional, readOnlyHint — `{ patches, total, hasMore }` rows of { path, title, release, patchKind, state, createdAt } without content, total after the filters and before the window, default limit 50 and maximum 1000, default offset 0, an empty createdAt answered as null', async () => {
    const record = PATCH_TOOL_RECORDS['transagent-tools-list-patches'];
    expect(record).toBeDefined();
    const { server, tool } = listTool(serviceOver({}));
    expect(server.tools.find((t) => t.name === 'list_patches')).toBe(tool);
    expectToolMatchesToolRecord(tool, record!);
    // The rendering's input is the catalog row's, and the chat profile admits it.
    registerCoreOperations();
    expect(Object.keys(tool.inputSchema as Record<string, unknown>).sort()).toEqual(
      Object.keys(CATALOG.require('list_patches').inputSchema).sort(),
    );
    expect(toolAdmittedByProfile('chat', 'list_patches')).toBe(true);

    const many: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 60; i++) {
      const n = String(i).padStart(3, '0');
      many[`p-${n}.md`] = patchFile({ release: 'r1', patch_kind: 'drift', created_at: `2026-01-01T00:00:00.${n}Z` });
    }
    // Another release's patches: filtered out before the window, so not in `total`.
    many['zz-other.md'] = patchFile({ release: 'r2', patch_kind: 'drift', created_at: '2026-01-02T00:00:00.000Z' });
    const service = serviceOver(many, ['r1', 'r2']);
    const first = (await list(service, { release: 'r1' })).body;
    expect(Object.keys(first).sort()).toEqual(['hasMore', 'patches', 'total']);
    // Default limit 50, default offset 0: the window starts at the head of the list.
    expect(DEFAULT_LIMITS.listPatches).toBe(50);
    expect(first.patches).toHaveLength(50);
    expect(first.total).toBe(60);
    expect(first.hasMore).toBe(true);
    expect(paths(first)).toEqual(paths((await list(service, { release: 'r1', offset: 0, limit: 50 })).body));
    expect(paths(first)[0]).toBe('p-000.md');
    // A row: the address, the release, the kind, the resolved state and the creation time — no content.
    expect(first.patches[0]).toEqual({
      path: 'p-000.md',
      title: expect.any(String),
      release: 'r1',
      patchKind: 'drift',
      state: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(JSON.stringify(first)).not.toContain('# Patch');
    // The maximum: a limit above 1000 is answered as 1000, not refused.
    expect(MAX_LIMIT).toBe(1000);
    expect(resolvePageRequest({ limit: 5000 }, DEFAULT_LIMITS.listPatches)).toEqual({ limit: 1000, offset: 0 });
    const over = await list(service, { limit: 5000 });
    expect(over.isError).toBe(false);
    expect(over.body.patches).toHaveLength(61);
    expect(over.body.total).toBe(61);
    expect(over.body.hasMore).toBe(false);

    // A patch with no created_at: `createdAt` comes back as null.
    const undated = serviceOver({ 'bare.md': patchFile({ release: 'r1', patch_kind: 'drift' }) });
    const bare = (await list(undated)).body.patches as Array<Record<string, unknown>>;
    expect(bare).toHaveLength(1);
    expect(bare[0]!.createdAt).toBeNull();
  });

  it('a rig without the patch set mounts runTransagent alone', () => {
    const server = buildTransagentToolsServer({ parentThreadId: 'parent_1', dispatcher });
    expect(server.tools.map((t) => t.name)).toEqual(['runTransagent']);
  });
});
