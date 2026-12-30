import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { operationClassOf } from '../../operations/profiles.js';
import { createReleaseToolsServer } from './index.js';
import { resolveEntityView } from '../../services/release-operations.js';
import { bindProjectPerCall } from '../surface.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ReleaseService } from '../../services/release.js';
import { ReleaseFileStore } from '../../services/release-store.js';
import { ReleaseIndexerService } from '../../services/release-indexer.js';
import type { SelfWriteSuppressor } from '../../fs/sources.js';
import { GitService as RealGitService, type GitService } from '../../services/git.js';
import type { WsEmitter } from '../../ws/project-emitter.js';
import type { RawDelta, FileDiff, SpecSnapshot } from '../../../shared/entities.js';
import { runMigrations } from '../../db/migrate.js';
import type { PluginHost } from '../../core/plugin-host/types.js';
import type { FileSerializer } from '../../services/file-serializer.js';
import type { VersionService } from '../../services/versions.js';
import type { FileVersionService } from '../../services/file-version.js';
import type { RawEntityReader } from '../../discovery/raw-entity-reader.js';
import type { TagsService } from '../../services/tags.js';
import type { PagesService } from '../../services/pages.js';
import type { SnapshotData } from '../../serialization/types.js';
import { entityPathspecs } from '../../services/release-read.js';
import { RELEASE_TOOL_RECORDS } from '../../../../tests/helpers/release-tool-records.js';
import { expectToolMatchesToolRecord } from '../../../../tests/helpers/write-tool-records.js';
import { expectOperationMatchesRecord } from '../../../../tests/helpers/operation-records.js';
import { DEFAULT_BUDGET_CHARS } from '../../discovery/budget.js';
import { recordBlobReads } from '../../../../tests/helpers/record-blob-reads.js';
import { LEGACY_REASON, releaseRejectedRig } from '../../../../tests/helpers/release-rejected-rig.js';

/**
 * `release_diff`'s SECOND ENGINE — `toReleaseName: "current"`.
 *
 * What is asserted here is the wiring only the tool can get wrong. The delta
 * itself is L2's and is tested there; the projection is tested in
 * `projection.test.ts`. This file is about the three decisions the handler makes
 * before either of them runs: WHICH engine, in WHAT order relative to the name
 * lookup, and what `to` the caller is told it got.
 *
 * The service is a spy rather than a real one on purpose. "The literal is
 * resolved before the name lookup" is a claim about a call that must NOT happen,
 * and only a stub that records its calls can witness an absence.
 */

function release(id: number, name: string): SpecSnapshot['release'] {
  return { id, name, description: '', createdBy: 'agent', createdAt: '2026-09-01T00:00:00.000Z' };
}

function emptyPage(path: string, op: FileDiff['op']): FileDiff {
  return {
    rootId: 'pages',
    path,
    op,
    added_sections: [],
    removed_sections: [],
    modified_sections: [],
    moved_sections: [],
    frontmatter_diff: null,
    xml_refs_diff: null,
  };
}

/** The snapshot of the last release: one entity that later disappears, one that stays. */
const V1_SNAPSHOT: SpecSnapshot = {
  release: release(1, 'v1'),
  serializer_versions: {},
  entities: [
    { type: 'endpoint', slug: 'ep-kept', op: 'update', data: { name: 'Kept (old)' } },
    { type: 'dto', slug: 'dto-gone', op: 'update', data: { name: 'Gone' } },
  ],
  pages: [{ path: 'pages/gone.md', op: 'update', data: { content: '' } }],
};

/** The working tree right now: `dto-gone` deleted since v1, `ep-new` added. */
const CURRENT_SNAPSHOT: SpecSnapshot = {
  release: release(0, '__current__'),
  serializer_versions: {},
  entities: [
    { type: 'endpoint', slug: 'ep-kept', op: 'update', data: { name: 'Kept (new)' } },
    { type: 'endpoint', slug: 'ep-new', op: 'create', data: { name: 'New' } },
  ],
  pages: [{ path: 'pages/new.md', op: 'create', data: { content: '' } }],
};

/** What L2 hands back for the unreleased branch — note `to.id === 0`. */
const UNRELEASED_DELTA: RawDelta = {
  from: { id: 1, name: 'v1' },
  to: { id: 0, name: 'current' },
  entities: [
    { type: 'endpoint', slug: 'ep-kept', op: 'updated', changes: [] },
    { type: 'endpoint', slug: 'ep-new', op: 'created', changes: [] },
    { type: 'dto', slug: 'dto-gone', op: 'deleted', changes: [] },
  ],
  pages: [emptyPage('pages/new.md', 'created'), emptyPage('pages/gone.md', 'deleted')],
  files: [],
};

const RELEASE_DELTA: RawDelta = {
  from: { id: 1, name: 'v1' },
  to: { id: 2, name: 'v2' },
  entities: [{ type: 'endpoint', slug: 'ep-kept', op: 'updated', changes: [] }],
  pages: [],
  files: [],
};

// 2.1.8: `deps.roots()` yields the PAGE roots of the registry (every page root is
// releasable; system roots such as `plans` are not page roots).
const ROOTS = [{ id: 'pages' }, { id: 'plugins' }];

/**
 * What the operation asked the service for. 2.1.118: ONE read per call
 * (`readReleaseDiff`); `getReleaseDiff` / `getUnreleasedDiff` record which branch
 * that read was (two releases, or a release against `current`) and with which
 * scope. `getReleaseSnapshot` / `getWorkingTreeSnapshot` record a SEPARATE
 * state read — which the operation no longer makes (M17 `87eua06x`).
 */
interface Calls {
  getReleaseDiff: Array<[unknown, unknown]>;
  releaseOpts: unknown[];
  getUnreleasedDiff: unknown[];
  unreleasedOpts: unknown[];
  getReleaseSnapshot: unknown[];
  getWorkingTreeSnapshot: number;
}

function harness() {
  const calls: Calls = {
    getReleaseDiff: [],
    releaseOpts: [],
    getUnreleasedDiff: [],
    unreleasedOpts: [],
    getReleaseSnapshot: [],
    getWorkingTreeSnapshot: 0,
  };
  const releaseService = {
    // 2.1.118: the operation's one read — the delta and both sides' states.
    readReleaseDiff: async (from: unknown, to: unknown, opts: unknown) => {
      if (to === null) {
        calls.getUnreleasedDiff.push(from);
        calls.unreleasedOpts.push(opts);
        return { raw: UNRELEASED_DELTA, fromSnap: from === null ? null : V1_SNAPSHOT, toSnap: CURRENT_SNAPSHOT };
      }
      calls.getReleaseDiff.push([from, to]);
      calls.releaseOpts.push(opts);
      return { raw: RELEASE_DELTA, fromSnap: from === null ? null : V1_SNAPSHOT, toSnap: V1_SNAPSHOT };
    },
    // 2.1.11: the operation resolves each name to an id before the id-taking
    // readers run. The stand-in id IS the name, so the recorded calls read as names.
    resolveReleaseId: (name: string) => name,
    // 2.1.111: both state readers are async — they read from git.
    getReleaseSnapshot: async (releaseId: unknown) => {
      calls.getReleaseSnapshot.push(releaseId);
      // A DATABASE THAT ALREADY HOLDS a release called `current` — the shadowing
      // case the resolution order exists to rule out.
      return releaseId === 'current'
        ? { ...V1_SNAPSHOT, release: release(9, 'current') }
        : V1_SNAPSHOT;
    },
    // `current` is the working tree since the latest release, read from git (2.1.111; 2.1.125).
    getWorkingTreeSnapshot: async () => {
      calls.getWorkingTreeSnapshot += 1;
      return CURRENT_SNAPSHOT;
    },
  } as unknown as ReleaseService;

  const server = createReleaseToolsServer({
    releaseService,
    gitService: {} as GitService,
    ws: { broadcast: () => {} } as unknown as WsEmitter,
    roots: () => ROOTS,
  });
  const tool = server.tools.find((t) => t.name === 'release_diff')!;

  const call = async (args: Record<string, unknown>) => {
    const res = (await tool.handler(args, {} as never)) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
  };

  return { calls, call };
}

describe('release_diff — the "current" branch', () => {
  it('routes to getUnreleasedDiff and never asks getReleaseDiff for the pair', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current' });

    expect(res.isError).toBe(false);
    expect(calls.getUnreleasedDiff).toEqual(['v1']);
    expect(calls.getReleaseDiff).toEqual([]);
    // 2.1.118: the working tree is read in the same pass — no separate state read.
    expect(calls.getWorkingTreeSnapshot).toBe(0);
  });

  /**
   * The ORDER, which is the whole guarantee. The stub happily resolves a release
   * named `current`; if the handler looked it up first, the literal would lose
   * and the caller would silently get a historical diff.
   */
  it('resolves the literal BEFORE the name lookup, so a real release named `current` cannot shadow it', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current' });

    expect(res.body.to).toEqual({ id: null, name: 'current' });
    // `from` is still resolved by name; `current` never is — the release named
    // `current` is never read, and (2.1.118) no state is read apart from the one pass.
    expect(calls.getUnreleasedDiff).toEqual(['v1']);
    expect(calls.getReleaseSnapshot).toEqual([]);
  });

  it('reports `to.id: null` — the only signal that the after side is not frozen', async () => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current' });
    expect(res.body.to).toEqual({ id: null, name: 'current' });
    expect(res.body.from).toEqual({ id: 1, name: 'v1' });
  });

  it('keeps a numeric `to.id` on the ordinary two-release branch', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2' });
    expect(res.body.to).toEqual({ id: 2, name: 'v2' });
    expect(calls.getUnreleasedDiff).toEqual([]);
    expect(calls.getReleaseDiff).toEqual([['v1', 'v2']]);
  });

  /**
   * An entity present in `snapshot(from)` and absent from the working tree is a
   * DELETION, exactly as it would be between two releases. Losing it would make
   * the current-branch delta quietly incomplete.
   */
  it('surfaces op:delete for an entity removed since the release', async () => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current', summaryOnly: true });
    const entities = res.body.entities as Array<Record<string, unknown>>;
    expect(entities.find((e) => e.slug === 'dto-gone')).toMatchObject({ op: 'delete' });
    expect(res.body.pages).toContainEqual(expect.objectContaining({ rootId: 'pages', path: 'pages/gone.md', op: 'delete' }));
  });

  it('summaryOnly returns the FULL identity map on this branch too, ignoring limit', async () => {
    const { call } = harness();
    const res = await call({
      fromReleaseName: 'v1',
      toReleaseName: 'current',
      summaryOnly: true,
      limit: 1,
    });
    // 2.1.121: the default `include` carries the `files` dimension too.
    expect(res.body.total).toEqual({ entities: 3, pages: 2, files: 0 });
    expect(res.body.entities).toHaveLength(3);
    expect(res.body.pages).toHaveLength(2);
  });

  it('passes `roots` through to the unreleased engine untouched', async () => {
    const { calls, call } = harness();
    await call({ fromReleaseName: 'v1', toReleaseName: 'current', roots: ['pages'] });
    expect(calls.getUnreleasedDiff).toEqual(['v1']);
    expect(calls.unreleasedOpts).toEqual([{ roots: ['pages'], paths: undefined }]);
  });
});

describe('release_diff — INVALID_DIFF_RANGE', () => {
  it('refuses `from: null` together with `to: "current"` — from nothing to the working tree', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: null, toReleaseName: 'current' });

    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('INVALID_DIFF_RANGE');
    // Refused BEFORE any engine ran.
    expect(calls.getUnreleasedDiff).toEqual([]);
    expect(calls.getReleaseDiff).toEqual([]);
  });

  it('still allows `from: null` against a real release (the initial brief)', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: null, toReleaseName: 'v2' });
    expect(res.isError).toBe(false);
    expect(calls.getReleaseDiff).toEqual([[null, 'v2']]);
  });

  /** Pagination is validated ahead of the branch — the 0.1.71 rule, unchanged. */
  it('reports INVALID_PAGINATION before it ever looks at the range', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: null, toReleaseName: 'current', limit: -1 });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('INVALID_PAGINATION');
    expect(calls.getUnreleasedDiff).toEqual([]);
  });
});

/**
 * 2.1.193 (mcp-tool `release-tools-release-diff`) — `entityView` is checked
 * like the windows, ahead of the `summaryOnly` branch: a value outside
 * `changes` / `full` is `VALIDATION` in either mode, before any read.
 */
describe('release_diff — entityView validation (2.1.193)', () => {
  it('[ac:ac-niedozwolona-wartosc-entityview-w-rel] an unknown entityView is VALIDATION, with and without summaryOnly, before any read', async () => {
    for (const extra of [{}, { summaryOnly: true }]) {
      const { calls, call } = harness();
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', entityView: 'diff', ...extra });
      expect(res.isError, JSON.stringify(extra)).toBe(true);
      expect(res.body.code, JSON.stringify(extra)).toBe('VALIDATION');
      expect(calls.getReleaseDiff).toEqual([]);
    }
  });

  it('[ac:ac-niedozwolona-wartosc-entityview-w-rel] resolveEntityView: absent is changes, the two values pass, anything else throws VALIDATION', () => {
    expect(resolveEntityView(undefined)).toBe('changes');
    expect(resolveEntityView('changes')).toBe('changes');
    expect(resolveEntityView('full')).toBe('full');
    for (const bad of ['diff', '', 'FULL', ['full'], 1, null]) {
      expect(() => resolveEntityView(bad), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
    }
  });

  it('[ac:ac-entityview-przy-summaryonly-true-nie] a valid entityView with summaryOnly is accepted and ignored', async () => {
    const { call } = harness();
    const light = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', summaryOnly: true, include: ['entities'] });
    const withView = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', summaryOnly: true, include: ['entities'], entityView: 'full' });
    expect(withView.isError).toBe(false);
    expect(withView.body).toEqual(light.body);
  });
});

describe('release_diff — what the tool tells an agent about the branch', () => {
  it('documents the literal on the tool and on the parameter, since agents read only those', () => {
    const { call: _call } = harness();
    const server = createReleaseToolsServer({
      releaseService: {} as ReleaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => ROOTS,
    });
    const tool = server.tools.find((t) => t.name === 'release_diff')!;
    expect(tool.description).toContain('toReleaseName: "current"');
    expect(tool.description).toContain('not frozen');
    const to = (tool.inputSchema as Record<string, { description?: string }>).toReleaseName;
    expect(to?.description).toContain('resolved before the name lookup');
    expect(to?.description).toContain('INVALID_DIFF_RANGE');
  });

  it('still exposes five tools — release_restore deliberately has none', () => {
    const server = createReleaseToolsServer({
      releaseService: {} as ReleaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => ROOTS,
    });
    expect(server.tools.map((t) => t.name)).toEqual([
      'release_create',
      'release_list',
      'release_show',
      'release_diff',
      'release_update',
    ]);
  });
});

/**
 * 0.2.102 — the page filters. What is asserted here is the refusal taxonomy and
 * its order; the narrowing itself is the engine's (tested against a real
 * service in `release-unreleased-diff.test.ts` and `release-diff-git.test.ts`).
 */
describe('release_diff — `paths` / `roots` validation', () => {
  it('passes `paths` through to the release engine', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['plugins/modules/x.md'] });
    expect(res.isError).toBe(false);
    expect(calls.releaseOpts).toEqual([{ roots: undefined, paths: ['plugins/modules/x.md'] }]);
  });

  it('passes `paths` through to the unreleased engine too', async () => {
    const { calls, call } = harness();
    await call({ fromReleaseName: 'v1', toReleaseName: 'current', paths: ['pages/a.md'] });
    expect(calls.unreleasedOpts).toEqual([{ roots: undefined, paths: ['pages/a.md'] }]);
  });

  it('[ac:ac-release-diff-wywolany-z-paths-i-roots] `paths` together with `roots` is CONFLICTING_FILTERS', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['pages/a.md'], roots: ['pages'] });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('CONFLICTING_FILTERS');
    expect(calls.getReleaseDiff).toEqual([]);
  });

  it("`paths` without 'pages' in include is CONFLICTING_FILTERS — the mirror of entityTypes without 'entities'", async () => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], paths: ['pages/a.md'] });
    expect(res.body.code).toBe('CONFLICTING_FILTERS');
    expect(res.body.error).toContain("'pages'");
  });

  it('[ac:ac-release-diff-wywolany-z-roots-jest-od] `roots: []` is INVALID_ROOTS_FILTER', async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', roots: [] });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('INVALID_ROOTS_FILTER');
    expect(calls.getReleaseDiff).toEqual([]);
  });

  it.each([
    ['an unknown root', ['nope']],
    ['a system root id', ['plans']],
    // 2.1.8: the `entities` root is served by the entity axis, not by `roots`;
    // `releases` carries release metadata — neither is a `kind: pages` root.
    ['the entities system root', ['entities']],
    ['the releases system root', ['releases']],
  ])('`roots` with %s is INVALID_ROOTS_FILTER naming the page roots', async (_label, roots) => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', roots });
    expect(res.body.code).toBe('INVALID_ROOTS_FILTER');
    expect(res.body.error).toContain(`roots: '${roots[0]}' is not a page root (page roots: [pages, plugins])`);
    expect(res.body.hint).toBe('page roots: [pages, plugins]');
    expect(calls.getReleaseDiff).toEqual([]);
  });

  it("2.1.8: `release_diff({ roots: ['plans'] })` is INVALID_ROOTS_FILTER listing the page roots — a system root is not a page root", async () => {
    const { calls, call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current', roots: ['plans'] });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('INVALID_ROOTS_FILTER');
    expect(res.body.error).toBe("roots: 'plans' is not a page root (page roots: [pages, plugins])");
    expect(calls.getReleaseDiff).toEqual([]);
    expect(calls.getUnreleasedDiff).toEqual([]);
  });

  it('[ac:ac-release-diff-z-elementem-paths-pozbaw] an element without a root prefix is INVALID_PATHS_FILTER', async () => {
    const { calls, call } = harness();
    for (const bad of ['a.md', '/a.md', 'pages/']) {
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: [bad] });
      expect(res.isError).toBe(true);
      expect(res.body.code).toBe('INVALID_PATHS_FILTER');
    }
    expect(calls.getReleaseDiff).toEqual([]);
  });

  it.each([
    ['an empty array', []],
    ['an unknown root id', ['nope/a.md']],
    ['a system root id', ['plans/a.md']],
    ['the entities system root', ['entities/endpoint/x.json']],
    ['the releases system root', ['releases/v1.json']],
  ])('`paths` with %s is INVALID_PATHS_FILTER', async (_label, paths) => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths });
    expect(res.body.code).toBe('INVALID_PATHS_FILTER');
    expect(res.body.error).toContain('page roots: [pages, plugins]');
  });

  it('checks pagination before the filters, and every single-filter refusal before conflicts (2.1.11)', async () => {
    const { call } = harness();
    const paging = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', limit: -1, roots: [] });
    expect(paging.body.code).toBe('INVALID_PAGINATION');
    const empty = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: [], roots: ['pages'] });
    expect(empty.body.code).toBe('INVALID_PATHS_FILTER');
    // An unknown root is a single-filter refusal, so it wins over the paths+roots conflict.
    const unknown = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['nope/a.md'], roots: ['nope'] });
    expect(unknown.body.code).toBe('INVALID_ROOTS_FILTER');
    const conflict = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['pages/a.md'], roots: ['pages'] });
    expect(conflict.body.code).toBe('CONFLICTING_FILTERS');
  });

  it('documents `paths` on the parameter verbatim from the tool record', () => {
    const server = createReleaseToolsServer({
      releaseService: {} as ReleaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => ROOTS,
    });
    const tool = server.tools.find((t) => t.name === 'release_diff')!;
    const paths = (tool.inputSchema as Record<string, { description?: string }>).paths;
    expect(paths?.description).toContain(
      "Each element is a page's FULL key `<rootId>/<relPath>` and addresses exactly one page file — a directory prefix is not accepted. Mutually exclusive with `roots`, and rejected when `include` does not carry 'pages'. An empty array, an element without a root prefix, an unknown root id, or a root that is not a page root is rejected.",
    );
    expect(tool.description).toContain('plus `sections` and `size` (changed-section characters) per page');
    expect(paths?.description).toContain('Exactly one element enables the section window and, in light mode, the section map.');
  });
});

/**
 * 2.1.78 (M17) — the floor of the section ladder, through the MCP channel
 * (`release-tools` / `release_diff`): the one section of a `sectionLimit: 1`
 * window outgrows the response budget on its own.
 */
describe('release_diff — the floor of the section ladder (2.1.78)', () => {
  it('[ac:ac-release-diff-z-sectionlimit-1-ktorego] MCP release_diff: the only section of a sectionLimit 1 window, over the budget on its own, comes back cut with truncated: true and a hint naming no next offset and no further call', async () => {
    const big: FileDiff = {
      ...emptyPage('pages/big.md', 'modified'),
      added_sections: [
        { kind: 'section', anchor: 's0000000', heading: 'S0', level: 2, parent: null, headingPath: [], content: 'q'.repeat(DEFAULT_BUDGET_CHARS * 2) },
        { kind: 'section', anchor: 's0000001', heading: 'S1', level: 2, parent: null, headingPath: [], content: 'small' },
      ] as unknown as FileDiff['added_sections'],
    };
    const releaseService = {
      readReleaseDiff: async () => ({
        raw: { from: { id: 1, name: 'v1' }, to: { id: 2, name: 'v2' }, entities: [], pages: [big] },
        fromSnap: V1_SNAPSHOT,
        toSnap: V1_SNAPSHOT,
      }),
      resolveReleaseId: (name: string) => name,
    } as unknown as ReleaseService;
    const server = createReleaseToolsServer({
      releaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => ROOTS,
    });
    const tool = server.tools.find((t) => t.name === 'release_diff')!;
    const res = (await tool.handler(
      { fromReleaseName: 'v1', toReleaseName: 'v2', include: ['pages'], paths: ['pages/big.md'], sectionOffset: 0, sectionLimit: 1 },
      {} as never,
    )) as { isError?: boolean; content: Array<{ text: string }> };
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0]!.text) as {
      pages: Array<{ sections: Array<{ anchor: string; content?: string; truncated?: boolean }> }>;
      truncationHint?: string;
    };
    const [section] = body.pages[0]!.sections;
    expect(body.pages[0]!.sections).toHaveLength(1);
    expect(section!.anchor).toBe('s0000000');
    expect(section!.truncated).toBe(true);
    expect(section!.content!.length).toBeGreaterThan(0);
    expect(section!.content!.length).toBeLessThan(DEFAULT_BUDGET_CHARS * 2);
    const hint = body.truncationHint!;
    expect(hint).toContain('cannot be read through release_diff');
    expect(hint).not.toMatch(/sectionOffset:/);
    expect(hint).not.toContain('sectionLimit');
    expect(hint).not.toContain('summaryOnly');
    expect(hint).not.toMatch(/continue with|retry/i);
  });
});

describe('release_diff — a section cut by a budget shared with entity rows (2.1.79)', () => {
  it('[ac:ac-release-diff-z-include-obu-wymiarow-i] MCP release_diff (internal rendering): both dimensions, sectionLimit 1, cut by the shared budget → the hint names the tool parameters for the SAME sectionOffset and include: [\'pages\']', async () => {
    const big: FileDiff = {
      // `rootId` is `pages`; the path is relative to it.
      ...emptyPage('big.md', 'modified'),
      added_sections: [
        { kind: 'section', anchor: 's0000000', heading: 'S0', level: 2, parent: null, headingPath: [], content: 'q'.repeat(Math.floor(DEFAULT_BUDGET_CHARS * 0.7)) },
        { kind: 'section', anchor: 's0000001', heading: 'S1', level: 2, parent: null, headingPath: [], content: 'small' },
      ] as unknown as FileDiff['added_sections'],
    };
    const withEntity = (name: string): SpecSnapshot => ({
      ...V1_SNAPSHOT,
      release: release(name === 'v1' ? 1 : 2, name),
      entities: [{ type: 'endpoint', slug: 'e1', op: 'update', data: { name, blob: 'z'.repeat(Math.floor(DEFAULT_BUDGET_CHARS / 4)) } }],
    });
    const releaseService = {
      readReleaseDiff: async (from: string, to: string) => ({
        raw: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          entities: [{ type: 'endpoint', slug: 'e1', op: 'updated', changes: [] }],
          pages: [big],
        },
        fromSnap: withEntity(from),
        toSnap: withEntity(to),
      }),
      resolveReleaseId: (name: string) => name,
    } as unknown as ReleaseService;
    const server = createReleaseToolsServer({
      releaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => ROOTS,
    });
    const tool = server.tools.find((t) => t.name === 'release_diff')!;
    const res = (await tool.handler(
      // `entityView: 'full'`: the entity rows carry both full states, so they share the budget (2.1.193 made `hunks` the default).
      { fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['pages/big.md'], sectionOffset: 0, sectionLimit: 1, entityView: 'full' },
      {} as never,
    )) as { isError?: boolean; content: Array<{ text: string }> };
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0]!.text) as {
      entities: unknown[];
      pages: Array<{ sections: Array<{ truncated?: boolean }> }>;
      truncationHint?: string;
    };
    expect(body.entities.length).toBeGreaterThan(0);
    expect(body.pages[0]!.sections[0]!.truncated).toBe(true);
    expect(body.truncationHint).toContain("paths: ['pages/big.md'], sectionOffset: 0, sectionLimit: 1, include: ['pages']");
    expect(body.truncationHint).not.toContain('sectionOffset: 1');
    expect(body.truncationHint).not.toContain('cannot be read');
  });
});

describe('release_diff — the section window (2.1.5)', () => {
  it.each([
    ['no paths', { sectionOffset: 0 }],
    ['two paths', { paths: ['pages/a.md', 'pages/b.md'], sectionLimit: 1 }],
  ])('[ac:ac-l3-mcp-release-diff-z-sectionoffset-a] a section window with %s is CONFLICTING_FILTERS', async (_label, extra) => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', ...extra });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('CONFLICTING_FILTERS');
  });

  it('a negative section window is INVALID_PAGINATION, checked before summaryOnly and the filters', async () => {
    const { call } = harness();
    for (const w of [{ sectionOffset: -1 }, { sectionLimit: -2 }]) {
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', summaryOnly: true, roots: [], ...w });
      expect(res.body.code).toBe('INVALID_PAGINATION');
    }
  });

  it('one path accepts the window and reports total.sections', async () => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['pages/gone.md'], sectionOffset: 0, sectionLimit: 1 });
    expect(res.isError).toBeFalsy();
    expect(res.body.total).toHaveProperty('sections');
  });

  it('documents the window parameters and the four-rung ladder', () => {
    const server = createReleaseToolsServer({
      releaseService: {} as ReleaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => ROOTS,
    });
    const tool = server.tools.find((t) => t.name === 'release_diff')!;
    const schema = tool.inputSchema as Record<string, { description?: string }>;
    expect(schema.sectionOffset?.description).toContain('Requires exactly one element in `paths`');
    expect(schema.sectionLimit?.description).toContain('section by section');
    expect(schema.summaryOnly?.description).toContain('`sectionMap`');
    expect(tool.description).toContain('`sectionLimit: 1` reads section by section');
  });
});

/**
 * 2.1.11 — the diff window's literal matrix and the `slugs` filter. Both live in
 * `releaseDiffOperation`; asserted here through the tool because the tool is a
 * thin call into it.
 */
describe('release_diff — 2.1.11 literal matrix', () => {
  it('[ac:release-diff-initial-equivalence] treats "initial", "null" and null as the same empty state', async () => {
    for (const from of [null, 'null', 'initial']) {
      const { calls, call } = harness();
      const res = await call({ fromReleaseName: from, toReleaseName: 'v2' });
      expect(res.isError).toBe(false);
      expect(calls.getReleaseDiff).toEqual([[null, 'v2']]);
      // No left side is resolved for the empty state, and no separate state read runs (2.1.118).
      expect(calls.getReleaseSnapshot).toEqual([]);
    }
  });

  it.each([
    [{ fromReleaseName: null, toReleaseName: 'current' }],
    [{ fromReleaseName: 'null', toReleaseName: 'current' }],
    [{ fromReleaseName: 'initial', toReleaseName: 'current' }],
    [{ fromReleaseName: 'current', toReleaseName: 'v2' }],
    [{ fromReleaseName: 'v1', toReleaseName: 'initial' }],
    [{ fromReleaseName: 'v1', toReleaseName: 'null' }],
  ])('refuses %o with INVALID_DIFF_RANGE before any lookup', async (args) => {
    const { calls, call } = harness();
    const res = await call(args);
    expect(res.body.code).toBe('INVALID_DIFF_RANGE');
    expect(calls.getReleaseDiff).toEqual([]);
    expect(calls.getUnreleasedDiff).toEqual([]);
    expect(calls.getReleaseSnapshot).toEqual([]);
  });

  it('validates filters before the literals — CONFLICTING_FILTERS wins with toReleaseName: "current"', async () => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current', include: ['pages'], entityTypes: ['endpoint'] });
    expect(res.body.code).toBe('CONFLICTING_FILTERS');
  });
});

describe('release_diff — 2.1.11 `slugs` filter', () => {
  it('narrows entities[] to the named slug before `total` is counted', async () => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current', entityTypes: ['endpoint'], slugs: ['ep-new'] });
    expect(res.isError).toBe(false);
    expect(res.body.entities.map((e: { slug: string }) => e.slug)).toEqual(['ep-new']);
    expect(res.body.total.entities).toBe(1);
  });

  it('answers an unchanged or absent slug with an empty list, not an error', async () => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current', entityTypes: ['endpoint'], slugs: ['nope'] });
    expect(res.isError).toBe(false);
    expect(res.body.entities).toEqual([]);
    expect(res.body.total.entities).toBe(0);
  });

  it('narrows the light map too', async () => {
    const { call } = harness();
    const res = await call({
      fromReleaseName: 'v1',
      toReleaseName: 'current',
      entityTypes: ['endpoint'],
      slugs: ['ep-kept'],
      summaryOnly: true,
    });
    expect(res.body.entities.map((e: { slug: string }) => e.slug)).toEqual(['ep-kept']);
  });

  it('combines with `paths` — the pages dimension is untouched', async () => {
    const { call } = harness();
    const res = await call({
      fromReleaseName: 'v1',
      toReleaseName: 'current',
      entityTypes: ['endpoint'],
      slugs: ['ep-new'],
      paths: ['pages/new.md'],
    });
    expect(res.isError).toBe(false);
  });

  it.each([
    [{ slugs: [] }, 'INVALID_SLUGS_FILTER'],
    [{ entityTypes: ['endpoint'], slugs: ['a', '', 'b'] }, 'INVALID_SLUGS_FILTER'],
    // A single-filter refusal outranks the combination refusal.
    [{ slugs: [], include: ['pages'] }, 'INVALID_SLUGS_FILTER'],
    [{ slugs: ['a'] }, 'CONFLICTING_FILTERS'],
    [{ entityTypes: ['endpoint', 'dto'], slugs: ['a'] }, 'CONFLICTING_FILTERS'],
    [{ include: ['pages'], slugs: ['a'] }, 'CONFLICTING_FILTERS'],
  ])('refuses %o with %s', async (extra, code) => {
    const { call } = harness();
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', ...extra });
    expect(res.body.code).toBe(code);
  });
});

// ─── 2.1.26 — the five `mcp-tool` records and the six M17 `spec-operation` records ───

/**
 * A real `ReleaseService` over an in-memory database, for the record tests of the
 * writers and the list: what the records' `logic` states (trim, refusal codes,
 * actor `agent`, the assignment, camelCase counters, `gitSync`, the order of the
 * release axis) is the service's, reached through the tool. The git service the
 * TOOLS call (commit-on-release) and the emitter are spies.
 *
 * 2.1.111: a release's content is read from git alone, so a test that reads one
 * (`release_show`, `release_diff`) asks for `repo: true` — a real repository
 * with a `pages` root, the metadata store and a real GitService wired into the
 * SERVICE; `commitAll` commits the working tree (a release file committed is
 * the release's marker).
 */
function liveHarness(opts: { commit?: unknown; push?: unknown; repo?: boolean } = {}) {
  const db = new Database(':memory:');
  runMigrations(db);
  const cwd = opts.repo ? fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-tools-live-')) : null;
  const run = (...args: string[]) => execFileSync('git', args, { cwd: cwd!, encoding: 'utf8' });
  const pagesDir = cwd ? path.join(cwd, 'pages') : null;
  if (cwd && pagesDir) {
    run('init', '-q', '-b', 'main');
    run('config', 'user.email', 'test@example.com');
    run('config', 'user.name', 'Test');
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 'p' }));
    fs.mkdirSync(pagesDir, { recursive: true });
    fs.writeFileSync(path.join(pagesDir, 'a.md'), '# a');
    run('add', '-A');
    run('commit', '-q', '-m', 'seed');
  }
  const releaseService = new ReleaseService(
    db,
    { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost,
    {} as unknown as VersionService,
    { assignToRelease: () => {} } as unknown as FileVersionService,
    { version: 'v1', snapshotFromContent: (_p: string, content: string) => ({ content }) } as unknown as FileSerializer,
    {} as unknown as RawEntityReader,
    {} as unknown as TagsService,
    {} as unknown as PagesService,
    () => null,
    cwd ?? process.cwd(),
    cwd ? ['pages'] : [],
    pagesDir ? [pagesDir] : [],
  );
  const store = cwd ? new ReleaseFileStore(cwd, '.claude4spec/releases', { suppress: () => {} }) : null;
  store?.ensureRoot();
  if (store) releaseService.setReleaseStore(store);
  const commitAll = (message: string) => {
    run('add', '-A');
    run('commit', '-q', '--allow-empty', '-m', message);
  };
  const cleanup = () => {
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
  };
  const gitCalls: Array<{ kind: string; releaseId: number }> = [];
  const gitService = {
    commitOnRelease: async (r: { id: number }) => {
      gitCalls.push({ kind: 'commitOnRelease', releaseId: r.id });
      return opts.commit === undefined ? { status: 'committed', branch: 'main' } : opts.commit;
    },
    // 2.2.47 (M17 xy3wxevh): release_create pushes after the commit. The gate
    // of the real `pushOnRelease`: `null` unless the commit is `committed`.
    pushOnRelease: async (commit: { status: string; branch?: string } | null) => {
      gitCalls.push({ kind: 'pushOnRelease', releaseId: -1 });
      if (!commit || commit.status !== 'committed') return null;
      return opts.push === undefined ? { status: 'pushed', branch: commit.branch } : opts.push;
    },
  } as unknown as GitService;
  // The service reads release states through a real GitService when there is a repository.
  releaseService.setGitService(cwd && pagesDir ? new RealGitService(cwd, [pagesDir]) : gitService);
  const broadcasts: Array<Record<string, unknown>> = [];
  const server = createReleaseToolsServer({
    releaseService,
    gitService,
    ws: { broadcast: (e: Record<string, unknown>) => broadcasts.push(e) } as unknown as WsEmitter,
    roots: () => ROOTS,
  });
  const call = async (tool: string, args: Record<string, unknown>) => {
    const t = server.tools.find((x) => x.name === tool)!;
    const res = (await t.handler(args, {} as never)) as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
  };
  const unreleased = (slug: string) =>
    db
      .prepare(`INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by) VALUES ('endpoint', ?, 1, '{}', 'user')`)
      .run(slug);
  const releaseIdOf = (slug: string) =>
    (db.prepare(`SELECT release_id AS r FROM entity_version WHERE entity_slug = ?`).get(slug) as { r: number | null }).r;
  return { db, releaseService, server, call, gitCalls, broadcasts, unreleased, releaseIdOf, cwd, store, commitAll, cleanup };
}

const toolOf = (name: string) =>
  createReleaseToolsServer({
    releaseService: {} as ReleaseService,
    gitService: {} as GitService,
    ws: { broadcast: () => {} } as unknown as WsEmitter,
    roots: () => ROOTS,
  }).tools.find((t) => t.name === name);

describe('release_create — the consent rule in the description (M43 rp99fpc1)', () => {
  const description = () => toolOf('release_create')!.description ?? '';

  it('[ac:ac-opis-narzedzia-release-create-mowi-ze] the description says to call it only after the person\'s explicit consent to releasing this project, given in this thread after the last change', () => {
    expect(description()).toContain(
      "Call it only after the person's explicit consent to releasing this project — given in this thread after your last change",
    );
    expect(description()).not.toContain('this name and this description');
    expect(description()).toContain(
      'The description covers everything unreleased in the project (`release_diff` from the latest release to `current`), not only this conversation;',
    );
  });

  it('[ac:ac-opis-release-create-mowi-ze-zgoda-wsk] consent naming only the operation and the project leaves the name and the description to the agent', () => {
    expect(description()).toContain(
      'When the consent names a name and a description, use them; when it does not, you set both yourself.',
    );
    // The parameter sentences ("When the consent does not name it, …") are held verbatim by the
    // release-tools-release-create record (tests/helpers/release-tool-records.ts).
  });

  it('[ac:ac-opis-release-create-mowi-ze-bez-wczes] without an earlier release the description covers the whole current content', () => {
    expect(description()).toContain('when the project has no release yet, it covers the whole current content');
  });

  it('[ac:ac-opis-release-create-mowi-ze-nazwe-i-o] after a validation refusal the agent may change values it set itself without new consent', () => {
    expect(description()).toContain(
      'After a refusal of the name or the description (e.g. RELEASE_NAME_CONFLICT, RELEASE_SLUG_CONFLICT, RELEASE_NAME_RESERVED, RELEASE_DESCRIPTION_TOO_LONG), you may change values you set yourself without new consent; a name or description named in the consent needs a new question.',
    );
  });

  it('[ac:ac-opis-release-create-mowi-ze-przy-pust] with an empty unreleased change the agent does not release and answers "nothing to release"', () => {
    expect(description()).toContain(
      'When the unreleased change is empty, do not call this tool and answer "nothing to release".',
    );
  });

  it('[ac:ac-opis-release-create-mowi-ze-w-watku-z] in a dispatched thread the answer gives the name, the description and countBreakdown', () => {
    expect(description()).toContain(
      'In a dispatched thread, answer with the release name, the description, `countBreakdown`',
    );
  });

  it('[ac:ac-opis-release-create-mowi-ze-w-watku-z-2] in a dispatched thread the answer reports gitSync whose status is not committed', () => {
    expect(description()).toContain('`gitSync` when its status is not `committed`');
  });

  it('[ac:ac-opis-release-create-mowi-ze-w-watku-z-4] in a dispatched thread the answer reports gitPush whose status is neither pushed nor nothing-to-push', () => {
    expect(description()).toContain(
      'In a dispatched thread, answer with the release name, the description, `countBreakdown`, `gitSync` when its status is not `committed`, `gitPush` when its status is neither `pushed` nor `nothing-to-push`, and in a project with pages the number of `check_consistency` issues of level `error`.',
    );
  });

  it('[ac:ac-opis-release-create-mowi-ze-w-watku-z-3] in a dispatched thread in a project with pages the answer gives the number of check_consistency errors', () => {
    expect(description()).toContain(
      'and in a project with pages the number of `check_consistency` issues of level `error`.',
    );
  });

  it('[ac:ac-opis-release-create-mowi-ze-wskazowki] hints in the dispatching instruction are input, not consent', () => {
    expect(description()).toContain(
      'Hints for the name and the description in the dispatching instruction (e.g. a semver class or a code version) are input you take into account, not consent to a specific name or description, so they do not bind you like values the person accepted.',
    );
  });

  it('[ac:ac-opis-narzedzia-release-create-mowi-ze-2] the description accepts consent quoted in the instruction that dispatched the thread', () => {
    expect(description()).toContain('or quoted in the instruction that dispatched this thread.');
  });

  it('[ac:ac-opis-narzedzia-release-create-mowi-ze-3] (deprecated in 2.2.38) the description no longer asks to read release_diff again just before the call', () => {
    expect(description()).not.toContain('Just before the call read `release_diff` again');
    expect(description()).not.toContain('report back instead of releasing');
    // The RELEASE_WORKFLOW_RUNNING sentence stays: consent in a thread does not lift that refusal.
    expect(description()).toContain('On RELEASE_WORKFLOW_RUNNING do not retry');
  });
});

describe('release_update — the consent rule in the description (M43 rp99fpc1)', () => {
  it('[ac:ac-opis-narzedzia-release-update-mowi-ze] the description says to call it only after the person\'s explicit consent to changing this release, given in this thread or quoted in the dispatching instruction', () => {
    const description = toolOf('release_update')!.description ?? '';
    expect(description).toContain(
      "Call it only after the person's explicit consent, given in this thread or quoted in the instruction that dispatched it — either to the new name and description,",
    );
    // The sentence sits between the in-place mutation and the error codes, which stay.
    expect(description).toContain(
      "Mutates name/description in-place. Call it only after the person's explicit consent",
    );
    expect(description).toContain('the change of the release being corrected. 409 RELEASE_FROZEN');
  });

  it('[ac:ac-opis-release-update-mowi-ze-zgoda-moz] the description says the consent may leave the name and the description to the agent', () => {
    const description = toolOf('release_update')!.description ?? '';
    expect(description).toContain(
      'or to a correction that leaves them to you; then you set them yourself, and the description covers the change of the release being corrected.',
    );
  });
});

describe('release-tools — the 2.1.26 mcp-tool records', () => {
  it('[entity:release-tools-release-create] [ac:ac-utworzenie-wydania-z-commitem-committ] release_create: name, description and both required parameters as the record states them, no hints; trims, refuses with VALIDATION / RELEASE_NAME_RESERVED / RELEASE_DESCRIPTION_REQUIRED / RELEASE_DESCRIPTION_TOO_LONG / RELEASE_NAME_CONFLICT / RELEASE_SLUG_CONFLICT, records actor agent, assigns every unreleased version and answers camelCase countBreakdown with gitSync and gitPush (pushed after a committed commit)', async () => {
    expectToolMatchesToolRecord(toolOf('release_create'), RELEASE_TOOL_RECORDS['release-tools-release-create']!);

    const h = liveHarness();
    h.unreleased('ep-a');
    const res = await h.call('release_create', { name: '  0.2.33  ', description: '  Kontrakty wire jako encje  ' });
    expect(res.isError).toBe(false);
    expect(res.body).toMatchObject({
      name: '0.2.33',
      description: 'Kontrakty wire jako encje',
      createdBy: 'agent',
      countBreakdown: { entities: { endpoint: 1 }, pages: 0, total: 1 },
      gitSync: { status: 'committed', branch: 'main' },
      gitPush: { status: 'pushed', branch: 'main' },
    });
    expect(Object.keys(res.body).sort()).toEqual(
      ['countBreakdown', 'createdAt', 'createdBy', 'description', 'gitPush', 'gitSync', 'id', 'name'].sort(),
    );
    expect(res.body).not.toHaveProperty('count_breakdown');
    // Every unreleased version went into the new release, in its transaction.
    expect(h.releaseIdOf('ep-a')).toBe(res.body.id);
    // After the transaction: the broadcast, then the git commit of THIS release, then the push.
    expect(h.broadcasts).toEqual([{ kind: 'release:created', releaseId: res.body.id, name: '0.2.33' }]);
    expect(h.gitCalls).toEqual([
      { kind: 'commitOnRelease', releaseId: res.body.id },
      { kind: 'pushOnRelease', releaseId: -1 },
    ]);

    const refusals: Array<[Record<string, unknown>, string]> = [
      [{ name: '   ', description: 'x' }, 'VALIDATION'],
      [{ name: 'current', description: 'x' }, 'RELEASE_NAME_RESERVED'],
      [{ name: 'initial', description: 'x' }, 'RELEASE_NAME_RESERVED'],
      [{ name: 'null', description: 'x' }, 'RELEASE_NAME_RESERVED'],
      [{ name: 'v9', description: '   ' }, 'RELEASE_DESCRIPTION_REQUIRED'],
      [{ name: 'v9', description: 'x'.repeat(501) }, 'RELEASE_DESCRIPTION_TOO_LONG'],
      [{ name: '0.2.33', description: 'again' }, 'RELEASE_NAME_CONFLICT'],
      // Another name, the same slug as `0.2.33`.
      [{ name: '0-2-33', description: 'x' }, 'RELEASE_SLUG_CONFLICT'],
    ];
    for (const [args, code] of refusals) {
      const r = await h.call('release_create', args);
      expect(r.isError, code).toBe(true);
      expect(r.body.code).toBe(code);
    }
    expect((h.db.prepare('SELECT COUNT(*) AS n FROM spec_release').get() as { n: number }).n).toBe(1);
  });

  it('[entity:release-tools-release-create] [ac:ac-createrelease-zapisuje-lekki-plik-metada] gitSync is null when the commit did not run (no detected repository) — and the metadata file is written all the same', async () => {
    const h = liveHarness({ commit: null, repo: true });
    try {
      const res = await h.call('release_create', { name: 'v1', description: 'first' });
      expect(res.isError).toBe(false);
      expect(res.body.gitSync).toBeNull();
      // The push gate lets nothing through without a committed commit.
      expect(res.body.gitPush).toBeNull();
      expect(res.body.countBreakdown).toEqual({ entities: {}, pages: 0, total: 0 });
      expect(JSON.parse(fs.readFileSync(path.join(h.cwd!, '.claude4spec', 'releases', 'v1.json'), 'utf8'))).toMatchObject({
        name: 'v1',
        description: 'first',
        createdBy: 'agent',
      });
    } finally {
      h.cleanup();
    }
  });

  it('[entity:release-tools-release-list] release_list: optional limit / offset as the record states them, no hints; default window 5 from 0 with no upper bound, newest first by created_at then id, `{ releases, total }` with total before the window, negative → INVALID_PAGINATION', async () => {
    expectToolMatchesToolRecord(toolOf('release_list'), RELEASE_TOOL_RECORDS['release-tools-release-list']!);

    const h = liveHarness();
    const insert = h.db.prepare(
      `INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, 'd', 'user', ?)`,
    );
    // r1..r6 a minute apart, plus `tie` sharing r6's timestamp with a higher id.
    for (let i = 1; i <= 6; i++) insert.run(`r${i}`, `r${i}`, `2026-08-0${i}T00:00:00.000Z`);
    insert.run('tie', 'tie', '2026-08-06T00:00:00.000Z');

    const first = await h.call('release_list', {});
    expect(first.isError).toBe(false);
    expect(first.body.total).toBe(7);
    expect(first.body.releases.map((r: { name: string }) => r.name)).toEqual(['tie', 'r6', 'r5', 'r4', 'r3']);
    expect(Object.keys(first.body.releases[0]).sort()).toEqual([
      'acceptedShadow',
      'createdAt',
      'createdBy',
      'description',
      'id',
      'name',
    ]);
    // 2.1.49: a release that did not accept a shadow carries `acceptedShadow: null`.
    expect(first.body.releases.map((r: { acceptedShadow: unknown }) => r.acceptedShadow)).toEqual([null, null, null, null, null]);

    const rest = await h.call('release_list', { offset: 5 });
    expect(rest.body.releases.map((r: { name: string }) => r.name)).toEqual(['r2', 'r1']);
    const all = await h.call('release_list', { limit: 1000 });
    expect(all.body.releases).toHaveLength(7);

    for (const bad of [{ limit: -1 }, { offset: -1 }]) {
      const r = await h.call('release_list', bad);
      expect(r.isError).toBe(true);
      expect(r.body.code).toBe('INVALID_PAGINATION');
    }
  });

  it('[entity:release-tools-release-list] release_list: the row of a release that accepted a shadow carries `acceptedShadow` `{ id, tipSha }`, every other row `acceptedShadow: null`', async () => {
    const h = liveHarness();
    const tip = '9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012345';
    h.db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES ('plain', 'plain', 'd', 'user', ?)`)
      .run('2026-08-01T00:00:00.000Z');
    h.db
      .prepare(
        `INSERT INTO spec_release (name, slug, description, created_by, created_at, accepted_shadow_id, accepted_shadow_sha)
         VALUES ('accepted', 'accepted', 'd', 'user', ?, 'run-42/spec', ?)`,
      )
      .run('2026-08-02T00:00:00.000Z', tip);

    const res = await h.call('release_list', {});
    expect(res.isError).toBe(false);
    expect(res.body.releases.map((r: { name: string; acceptedShadow: unknown }) => [r.name, r.acceptedShadow])).toEqual([
      ['accepted', { id: 'run-42/spec', tipSha: tip }],
      ['plain', null],
    ]);
  });

  it('[entity:release-tools-release-show] release_show: releaseName required, include as enum(pages, entities)[], entityTypes, paths, slugs, projection as enum(presence), limit, offset as the record states them, no hints; filter refusals (the same as release_diff), RELEASE_NOT_FOUND for an unknown name or a literal, identity-only rows windowed by one window per list', async () => {
    const tool = toolOf('release_show');
    expectToolMatchesToolRecord(tool, RELEASE_TOOL_RECORDS['release-tools-release-show']!);

    const live = liveHarness();
    for (const name of ['nope', 'current', 'initial', 'null']) {
      const r = await live.call('release_show', { releaseName: name });
      expect(r.isError, name).toBe(true);
      expect(r.body.code).toBe('RELEASE_NOT_FOUND');
    }

    // 2.1.118: the operation's one read is `readReleaseState` — rows without content.
    const scopes: unknown[] = [];
    const server = createReleaseToolsServer({
      releaseService: {
        resolveReleaseId: (name: string) => name,
        readReleaseState: async (_id: unknown, scope: unknown) => {
          scopes.push(scope);
          return {
            release: V1_SNAPSHOT.release,
            entities: [
              { type: 'endpoint', slug: 'ep-kept', name: 'Kept (old)', size: 10 },
              { type: 'dto', slug: 'dto-gone', name: 'Gone', size: 20 },
            ],
            pages: [{ rootId: 'pages', path: 'pages/gone.md', size: 0, sections: [] }],
          };
        },
      } as unknown as ReleaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => ROOTS,
    });
    const show = server.tools.find((t) => t.name === 'release_show')!;
    const call = async (args: Record<string, unknown>) => {
      const res = (await show.handler(args, {} as never)) as { isError?: boolean; content: Array<{ text: string }> };
      return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
    };
    for (const [args, code] of [
      [{ include: [] }, 'INVALID_INCLUDE_FILTER'],
      [{ entityTypes: [] }, 'INVALID_ENTITY_TYPES_FILTER'],
      [{ include: ['pages'], entityTypes: ['dto'] }, 'CONFLICTING_FILTERS'],
      [{ limit: -1 }, 'INVALID_PAGINATION'],
      [{ offset: -2 }, 'INVALID_PAGINATION'],
      // 2.1.118 — `paths` / `slugs` with release_diff's rules and refusals.
      [{ paths: [] }, 'INVALID_PATHS_FILTER'],
      [{ paths: ['a.md'] }, 'INVALID_PATHS_FILTER'],
      [{ paths: ['plans/a.md'] }, 'INVALID_PATHS_FILTER'],
      [{ entityTypes: ['dto'], slugs: [] }, 'INVALID_SLUGS_FILTER'],
      [{ entityTypes: ['dto'], slugs: ['a', ''] }, 'INVALID_SLUGS_FILTER'],
      [{ slugs: [] }, 'INVALID_SLUGS_FILTER'],
      [{ slugs: ['a'] }, 'CONFLICTING_FILTERS'],
      [{ entityTypes: ['dto', 'endpoint'], slugs: ['a'] }, 'CONFLICTING_FILTERS'],
      [{ include: ['pages'], slugs: ['a'] }, 'CONFLICTING_FILTERS'],
      [{ include: ['entities'], paths: ['pages/a.md'] }, 'CONFLICTING_FILTERS'],
    ] as Array<[Record<string, unknown>, string]>) {
      const r = await call({ releaseName: 'v1', ...args });
      expect(r.body.code, JSON.stringify(args)).toBe(code);
    }
    // A refusal is decided before anything is read.
    expect(scopes).toEqual([]);

    const full = await call({ releaseName: 'v1' });
    expect(full.body.release).toEqual({
      id: 1,
      name: 'v1',
      description: '',
      created_by: 'agent',
      created_at: '2026-09-01T00:00:00.000Z',
      // 2.1.49: a release that did not accept a shadow → `accepted_shadow: null`.
      accepted_shadow: null,
    });
    expect(full.body.total).toEqual({ entities: 2, pages: 1 });
    expect(full.body.entities).toEqual([
      { type: 'endpoint', slug: 'ep-kept', name: 'Kept (old)' },
      { type: 'dto', slug: 'dto-gone', name: 'Gone' },
    ]);
    expect(full.body.pages).toEqual([{ path: 'pages/gone.md' }]);
    // The same window cuts both lists; `total` is counted before it.
    const windowed = await call({ releaseName: 'v1', limit: 1, offset: 1 });
    expect(windowed.body.entities).toEqual([{ type: 'dto', slug: 'dto-gone', name: 'Gone' }]);
    expect(windowed.body.pages).toEqual([]);
    expect(windowed.body.total).toEqual({ entities: 2, pages: 1 });
    // `include` keeps `total` keys and lists in lock-step.
    const pagesOnly = await call({ releaseName: 'v1', include: ['pages'] });
    expect(pagesOnly.body.total).toEqual({ pages: 1 });
    expect(pagesOnly.body).not.toHaveProperty('entities');
    // 2.1.118 — the filters reach the read as its scope (the pathspecs), and a
    // dimension outside `include` brings no root into it.
    scopes.length = 0;
    await call({ releaseName: 'v1', include: ['entities'], entityTypes: ['dto'], slugs: ['dto-gone'] });
    await call({ releaseName: 'v1', include: ['pages'], paths: ['pages/pages/gone.md'] });
    expect(scopes).toEqual([
      { paths: undefined, entityTypes: ['dto'], slugs: ['dto-gone'], includePages: false },
      { paths: ['pages/pages/gone.md'], entityTypes: undefined, slugs: undefined, includeEntities: false },
    ]);
  });

  it('[entity:release-tools-release-show] release_show: the release details of a release that accepted a shadow carry `accepted_shadow` `{ id, tipSha }` (a live release created by the acceptance variant)', async () => {
    const h = liveHarness({ repo: true });
    try {
      const tip = '9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012345';
      h.db
        .prepare(
          `INSERT INTO spec_release (name, slug, description, created_by, created_at, accepted_shadow_id, accepted_shadow_sha)
           VALUES ('accepted', 'accepted', 'from a shadow', 'user', ?, 'run-42/spec', ?)`,
        )
        .run('2026-08-02T00:00:00.000Z', tip);
      // 2.1.111: its content comes from git — the committed release file is its marker.
      h.store!.write('accepted', {
        name: 'accepted',
        slug: 'accepted',
        description: 'from a shadow',
        createdAt: '2026-08-02T00:00:00.000Z',
        createdBy: 'user',
        roots: ['pages'],
      });
      h.commitAll('accepted');

      const res = await h.call('release_show', { releaseName: 'accepted' });
      expect(res.isError).toBe(false);
      expect(res.body.release).toEqual({
        id: expect.any(Number),
        name: 'accepted',
        description: 'from a shadow',
        created_by: 'user',
        created_at: '2026-08-02T00:00:00.000Z',
        accepted_shadow: { id: 'run-42/spec', tipSha: tip },
      });
    } finally {
      h.cleanup();
    }
  });

  it('[ac:ac-release-show-z-liczba-w-releasename-j] release_show with a number in `releaseName` is refused by the input-schema validation (a digit STRING is a name and passes)', () => {
    const tool = toolOf('release_show')!;
    const shape = tool.inputSchema as unknown as z.ZodRawShape | z.ZodType;
    const schema = shape instanceof z.ZodType ? shape : z.object(shape);
    const numeric = schema.safeParse({ releaseName: 12 });
    expect(numeric.success).toBe(false);
    expect(numeric.error!.issues.map((i) => i.path.join('.'))).toEqual(['releaseName']);
    expect(schema.safeParse({ releaseName: '12' }).success).toBe(true);
  });

  it('[ac:ac-release-show-z-releasename-initial-je] release_show with `releaseName: "initial"` is refused with RELEASE_NOT_FOUND', async () => {
    const h = liveHarness({ repo: true });
    try {
      await h.call('release_create', { name: 'v1', description: 'first' });
      // The tools' commit hook is a spy here: commit the release file — its marker.
      h.commitAll('v1');
      const r = await h.call('release_show', { releaseName: 'initial' });
      expect(r.isError).toBe(true);
      expect(r.body.code).toBe('RELEASE_NOT_FOUND');
      // The real release next to it is addressable — the refusal is the literal's.
      expect((await h.call('release_show', { releaseName: 'v1' })).isError).toBe(false);
    } finally {
      h.cleanup();
    }
  });

  describe('a release file in the `releases` root carrying a reserved name', () => {
    /**
     * The release file is written into a real `releases` root on disk and
     * rebuilt into the `spec_release` cache by the release indexer (the boot
     * rebuild); the tools then read that cache through the live service.
     */
    async function withReleaseFiles(names: string[]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-tools-reserved-'));
      const h = liveHarness();
      const watcher = { suppress: () => {} } as SelfWriteSuppressor;
      const store = new ReleaseFileStore(dir, 'releases', watcher);
      store.ensureRoot();
      names.forEach((name, i) =>
        store.write(name, {
          name,
          slug: name,
          description: `file-backed ${name}`,
          createdAt: `2026-01-0${i + 1}T00:00:00.000Z`,
          createdBy: 'user',
          roots: ['pages'],
        }),
      );
      await new ReleaseIndexerService(h.db, store, watcher).indexAll();
      return { h, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
    }

    const cachedNames = (h: ReturnType<typeof liveHarness>) =>
      (h.db.prepare('SELECT name FROM spec_release ORDER BY id').all() as Array<{ name: string }>).map((r) => r.name);

    it('[ac:ac-plik-wydania-z-name-initial-w-korzeni] a release file with `name: "initial"` is rebuilt into the spec_release cache and listed by release_list', async () => {
      const { h, cleanup } = await withReleaseFiles(['initial']);
      try {
        expect(cachedNames(h)).toEqual(['initial']);
        const res = await h.call('release_list', {});
        expect(res.isError).toBe(false);
        expect(res.body.total).toBe(1);
        expect(res.body.releases).toEqual([
          {
            id: expect.any(Number),
            name: 'initial',
            description: 'file-backed initial',
            createdBy: 'user',
            createdAt: '2026-01-01T00:00:00.000Z',
            acceptedShadow: null,
          },
        ]);
      } finally {
        cleanup();
      }
    });

    it('[ac:ac-plik-wydania-z-name-current-w-korzeni] a release file with `name: "current"` is rebuilt into the spec_release cache and listed by release_list', async () => {
      const { h, cleanup } = await withReleaseFiles(['current']);
      try {
        expect(cachedNames(h)).toEqual(['current']);
        const res = await h.call('release_list', {});
        expect(res.isError).toBe(false);
        expect(res.body.total).toBe(1);
        expect(res.body.releases).toEqual([
          {
            id: expect.any(Number),
            name: 'current',
            description: 'file-backed current',
            createdBy: 'user',
            createdAt: '2026-01-01T00:00:00.000Z',
            acceptedShadow: null,
          },
        ]);
      } finally {
        cleanup();
      }
    });

    it('[ac:ac-release-show-z-releasename-initial-pr] release_show with `releaseName: "initial"` while a release named `initial` exists is refused with RELEASE_NOT_FOUND', async () => {
      const { h, cleanup } = await withReleaseFiles(['initial']);
      try {
        // The release exists — it is in the cache and listed…
        expect((await h.call('release_list', {})).body.releases.map((r: { name: string }) => r.name)).toEqual(['initial']);
        // …and still cannot be addressed: the literal is refused before any lookup.
        const r = await h.call('release_show', { releaseName: 'initial' });
        expect(r.isError).toBe(true);
        expect(r.body.code).toBe('RELEASE_NOT_FOUND');
      } finally {
        cleanup();
      }
    });

    it('[ac:ac-release-show-z-releasename-null-przy] release_show with `releaseName: "null"` while a release named `null` exists is refused with RELEASE_NOT_FOUND', async () => {
      const { h, cleanup } = await withReleaseFiles(['null']);
      try {
        expect((await h.call('release_list', {})).body.releases.map((r: { name: string }) => r.name)).toEqual(['null']);
        const r = await h.call('release_show', { releaseName: 'null' });
        expect(r.isError).toBe(true);
        expect(r.body.code).toBe('RELEASE_NOT_FOUND');
      } finally {
        cleanup();
      }
    });
  });

  it('[entity:release-tools-release-diff] release_diff: fromReleaseName as string | null, toReleaseName, include as enum(pages, entities)[] and the filter and window parameters as the record states them, no hints; window refusals first, empty filters and literals refused, `current` against the unassigned state with `to.id: null`, entities and pages windowed independently after filters', async () => {
    expectToolMatchesToolRecord(toolOf('release_diff'), RELEASE_TOOL_RECORDS['release-tools-release-diff']!);

    const { calls, call } = harness();
    for (const [args, code] of [
      [{ fromReleaseName: 'v1', toReleaseName: 'v2', include: [] }, 'INVALID_INCLUDE_FILTER'],
      [{ fromReleaseName: 'v1', toReleaseName: 'v2', entityTypes: [] }, 'INVALID_ENTITY_TYPES_FILTER'],
      [{ fromReleaseName: 'v1', toReleaseName: 'v2', slugs: [] }, 'INVALID_SLUGS_FILTER'],
      [{ fromReleaseName: 'v1', toReleaseName: 'v2', roots: [] }, 'INVALID_ROOTS_FILTER'],
      [{ fromReleaseName: 'v1', toReleaseName: 'v2', paths: [] }, 'INVALID_PATHS_FILTER'],
      [{ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['pages'], entityTypes: ['dto'] }, 'CONFLICTING_FILTERS'],
      [{ fromReleaseName: 'v1', toReleaseName: 'v2', offset: -1, include: [] }, 'INVALID_PAGINATION'],
      [{ fromReleaseName: 'current', toReleaseName: 'v2' }, 'INVALID_DIFF_RANGE'],
      [{ fromReleaseName: 'initial', toReleaseName: 'current' }, 'INVALID_DIFF_RANGE'],
    ] as Array<[Record<string, unknown>, string]>) {
      const r = await call(args);
      expect(r.isError).toBe(true);
      expect(r.body.code).toBe(code);
    }
    expect(calls.getReleaseDiff).toEqual([]);
    expect(calls.getUnreleasedDiff).toEqual([]);

    // `current` as `to`: the delta from the unassigned state, `to.id: null`;
    // the window (here 1 from 0) cuts entities and pages independently, `total` before it.
    const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current', limit: 1 });
    expect(res.isError).toBe(false);
    expect(calls.getUnreleasedDiff).toEqual(['v1']);
    expect(res.body.to).toEqual({ id: null, name: 'current' });
    expect(res.body.total).toEqual({ entities: 3, pages: 2, files: 0 });
    expect(res.body.entities).toHaveLength(1);
    expect(res.body.pages).toHaveLength(1);

    // An unknown name is RELEASE_NOT_FOUND (the real name lookup).
    const live = liveHarness();
    const missing = await live.call('release_diff', { fromReleaseName: 'nope', toReleaseName: 'current' });
    expect(missing.body.code).toBe('RELEASE_NOT_FOUND');
  });

  it('[entity:release-tools-release-update] release_update: releaseName required and the optional name / description as the record states them (no assignUnreleased), no hints; RELEASE_NOT_FOUND before RELEASE_FROZEN, rename checks, camelCase countBreakdown, no gitSync', async () => {
    expectToolMatchesToolRecord(toolOf('release_update'), RELEASE_TOOL_RECORDS['release-tools-release-update']!);

    const h = liveHarness();
    await h.call('release_create', { name: 'v1', description: 'first' });
    const v2 = await h.call('release_create', { name: 'v2', description: 'second' });
    h.gitCalls.length = 0;
    h.broadcasts.length = 0;

    // A literal or an unknown name → RELEASE_NOT_FOUND; a frozen (older) release → RELEASE_FROZEN.
    for (const name of ['current', 'nope']) {
      expect((await h.call('release_update', { releaseName: name, description: 'x' })).body.code).toBe('RELEASE_NOT_FOUND');
    }
    expect((await h.call('release_update', { releaseName: 'v1', description: 'x' })).body.code).toBe('RELEASE_FROZEN');

    for (const [args, code] of [
      [{ name: '  ' }, 'VALIDATION'],
      [{ name: 'initial' }, 'RELEASE_NAME_RESERVED'],
      [{ name: 'v1' }, 'RELEASE_NAME_CONFLICT'],
      [{ name: 'V1' }, 'RELEASE_SLUG_CONFLICT'],
      [{ description: '  ' }, 'RELEASE_DESCRIPTION_REQUIRED'],
      [{ description: 'y'.repeat(501) }, 'RELEASE_DESCRIPTION_TOO_LONG'],
    ] as Array<[Record<string, unknown>, string]>) {
      const r = await h.call('release_update', { releaseName: 'v2', ...args });
      expect(r.isError, code).toBe(true);
      expect(r.body.code).toBe(code);
    }

    const renamed = await h.call('release_update', { releaseName: 'v2', name: ' v2.1 ', description: 'sharper' });
    expect(renamed.isError).toBe(false);
    expect(renamed.body).toMatchObject({ id: v2.body.id, name: 'v2.1', description: 'sharper' });
    expect(renamed.body.countBreakdown).toEqual({ entities: {}, pages: 0, total: 0 });
    expect(renamed.body).not.toHaveProperty('count_breakdown');
    // 2.1.47: `acceptedShadow` is REST dto `release` only — not in this tool's record.
    expect(Object.keys(renamed.body).sort()).toEqual(
      ['countBreakdown', 'createdAt', 'createdBy', 'description', 'id', 'name'].sort(),
    );
    // 2.1.125: an update commits nothing.
    expect(h.gitCalls).toEqual([]);
    expect(h.broadcasts).toEqual([{ kind: 'release:updated', releaseId: v2.body.id, name: 'v2.1' }]);
  });

  it('[entity:release-tools-release-update] [ac:ac-release-update-z-polem-assignunreleas] [section:6uqvirjb] assignUnreleased is refused with VALIDATION: nothing is assigned, written or committed', async () => {
    const h = liveHarness();
    await h.call('release_create', { name: 'v1', description: 'first' });
    h.unreleased('ep-late');
    h.gitCalls.length = 0;
    h.broadcasts.length = 0;

    for (const assignUnreleased of [true, false]) {
      const res = await h.call('release_update', { releaseName: 'v1', description: 'pulled', assignUnreleased });
      expect(res.isError).toBe(true);
      expect(res.body.code).toBe('VALIDATION');
    }
    // The field reaches the handler: the declared schema is loose, so the SDK
    // does not strip it, and it lists no `assignUnreleased` parameter.
    const schema = toolOf('release_update')!.inputSchema as unknown as z.ZodType;
    expect(schema).toBeInstanceOf(z.ZodType);
    const parsed = schema.safeParse({ releaseName: 'v1', assignUnreleased: true });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toHaveProperty('assignUnreleased', true);
    expect(h.releaseService.getRelease('v1').description).toBe('first');
    expect(h.gitCalls).toEqual([]);
    expect(h.broadcasts).toEqual([]);
    expect(h.releaseIdOf('ep-late')).toBeNull();
  });

  it('[entity:release-tools-release-update] [ac:ac-release-update-z-polem-assignunreleas] [section:6uqvirjb] through the workspace-bound mount (bindProjectPerCall, a real McpServer): assignUnreleased still reaches the handler and is refused with VALIDATION', async () => {
    const h = liveHarness();
    await h.call('release_create', { name: 'v1', description: 'first' });
    h.unreleased('ep-late');
    h.gitCalls.length = 0;
    h.broadcasts.length = 0;

    type Surface = Parameters<typeof bindProjectPerCall>[0];
    const tools = h.server.tools as unknown as Surface['tools'];
    const template: Surface = {
      tools,
      byName: new Map(tools.map((t) => [t.name, t])),
      toolNames: tools.map((t) => t.name).sort(),
      scopeByName: new Map(tools.map((t) => [t.name, 'project' as const])),
    };
    const bound = bindProjectPerCall(template, async (project) =>
      project === 'p1'
        ? { ok: true, projectId: 'p1', surface: template }
        : { ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: 'available ids: p1' },
    );
    const decl = bound.byName.get('release_update')!;
    const server = new McpServer({ name: 't', version: '0' });
    server.registerTool(decl.name, { description: decl.description, inputSchema: decl.inputSchema as never }, decl.handler as never);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      for (const assignUnreleased of [true, false]) {
        const res = await client.callTool({
          name: 'release_update',
          arguments: { project: 'p1', releaseName: 'v1', description: 'pulled', assignUnreleased },
        });
        expect(res.isError).toBe(true);
        expect(JSON.parse((res.content as Array<{ text: string }>)[0]!.text).code).toBe('VALIDATION');
      }
    } finally {
      await client.close();
    }
    expect(h.releaseService.getRelease('v1').description).toBe('first');
    expect(h.gitCalls).toEqual([]);
    expect(h.broadcasts).toEqual([]);
    expect(h.releaseIdOf('ep-late')).toBeNull();
  });
});

describe('release-tools — the 2.1.26 spec-operation records of M17', () => {
  const D = { kind: 'direct' } as const;
  const CLI_WRITE = "bin `c4s` jest klientem odczytu i diagnostyki; stan release'ów zmienia się przez kanały `mcp`, `rest` i `internal`";
  const ALL_DIRECT = { internal: D, cli: D, mcp: D, rest: D };
  const rendered = (slug: string) => ({ internal: [slug], mcp: [slug] });
  const registered = new Set(
    createReleaseToolsServer({
      releaseService: {} as ReleaseService,
      gitService: {} as GitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: () => ROOTS,
    }).tools.map((t) => t.name),
  );
  const expectRenderedHere = (op: { renderings?: { internal?: readonly string[]; mcp?: readonly string[] } }) => {
    for (const r of [...(op.renderings?.internal ?? []), ...(op.renderings?.mcp ?? [])]) {
      const [server, name] = r.split('.') as [string, string];
      expect(server).toBe('release-tools');
      expect(registered.has(name), r).toBe(true);
    }
  };

  it('[entity:release-create] release_create: project, direct, internal/mcp/rest direct, cli n/a with the record\'s reason, file/db/ui-notify, not idempotent, no content input, codes VALIDATION, RELEASE_NOT_FOUND, RELEASE_NAME_CONFLICT, RELEASE_NAME_RESERVED, RELEASE_DESCRIPTION_REQUIRED, RELEASE_DESCRIPTION_TOO_LONG, rendered by release-tools · release_create', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'release_create',
        channels: { internal: D, cli: { kind: 'na', reason: CLI_WRITE }, mcp: D, rest: D },
        efekty: ['file', 'db', 'ui-notify'],
        idempotencja: false,
        opisTresci: 'n/a',
        kodyBledow: [
          'VALIDATION',
          'RELEASE_NOT_FOUND',
          'RELEASE_NAME_CONFLICT',
          'RELEASE_SLUG_CONFLICT',
          'RELEASE_NAME_RESERVED',
          'RELEASE_DESCRIPTION_REQUIRED',
          'RELEASE_DESCRIPTION_TOO_LONG',
          'RELEASE_WORKFLOW_RUNNING',
        ],
        narzedzia: rendered('release-tools-release-create'),
      },
      RELEASE_TOOL_RECORDS,
    );
    expectRenderedHere(op);
    // No input address: the subject is the whole project.
    expect(Object.keys(op.inputSchema).sort()).toEqual(['description', 'name']);
  });

  it('[entity:release-diff] release_diff: project, direct, all four channels direct, no effects, idempotent, codes VALIDATION, RELEASE_NOT_FOUND, the eight filter / range codes and RELEASE_CONTENT_UNAVAILABLE, rendered by release-tools · release_diff, addressed by the from / to pair', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'release_diff',
        channels: ALL_DIRECT,
        efekty: ['none'],
        idempotencja: true,
        opisTresci: 'n/a',
        kodyBledow: [
          'VALIDATION',
          'RELEASE_NOT_FOUND',
          'INVALID_INCLUDE_FILTER',
          'INVALID_ENTITY_TYPES_FILTER',
          'CONFLICTING_FILTERS',
          'INVALID_PAGINATION',
          'INVALID_DIFF_RANGE',
          'INVALID_PATHS_FILTER',
          'INVALID_ROOTS_FILTER',
          'INVALID_SLUGS_FILTER',
          'RELEASE_CONTENT_UNAVAILABLE',
        ],
        narzedzia: rendered('release-tools-release-diff'),
      },
      RELEASE_TOOL_RECORDS,
    );
    expectRenderedHere(op);
    expect(op.inputSchema).toHaveProperty('fromReleaseName');
    expect(op.inputSchema).toHaveProperty('toReleaseName');
  });

  it('[entity:release-list] release_list: project, direct, all four channels direct, no effects, idempotent, codes VALIDATION, RELEASE_NOT_FOUND, INVALID_PAGINATION, rendered by release-tools · release_list, windowed by limit / offset', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'release_list',
        channels: ALL_DIRECT,
        efekty: ['none'],
        idempotencja: true,
        opisTresci: 'n/a',
        kodyBledow: ['VALIDATION', 'RELEASE_NOT_FOUND', 'INVALID_PAGINATION'],
        narzedzia: rendered('release-tools-release-list'),
      },
      RELEASE_TOOL_RECORDS,
    );
    expectRenderedHere(op);
    expect(Object.keys(op.inputSchema).sort()).toEqual(['limit', 'offset']);
  });

  it('[entity:release-show] release_show: project, direct, all four channels direct, no effects, idempotent, codes VALIDATION, RELEASE_NOT_FOUND, INVALID_INCLUDE_FILTER, INVALID_ENTITY_TYPES_FILTER, CONFLICTING_FILTERS, INVALID_PAGINATION, RELEASE_CONTENT_UNAVAILABLE, INVALID_PATHS_FILTER, INVALID_SLUGS_FILTER, rendered by release-tools · release_show, addressed by releaseName', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'release_show',
        channels: ALL_DIRECT,
        efekty: ['none'],
        idempotencja: true,
        opisTresci: 'n/a',
        kodyBledow: [
          'VALIDATION',
          'RELEASE_NOT_FOUND',
          'INVALID_INCLUDE_FILTER',
          'INVALID_ENTITY_TYPES_FILTER',
          'CONFLICTING_FILTERS',
          'INVALID_PAGINATION',
          'RELEASE_CONTENT_UNAVAILABLE',
          'INVALID_PATHS_FILTER',
          'INVALID_SLUGS_FILTER',
        ],
        narzedzia: rendered('release-tools-release-show'),
      },
      RELEASE_TOOL_RECORDS,
    );
    expectRenderedHere(op);
    expect(op.inputSchema).toHaveProperty('releaseName');
  });

  it('[entity:release-update] release_update: project, direct, internal/mcp/rest direct, cli n/a with the record\'s reason, db/ui-notify, not idempotent, codes VALIDATION, RELEASE_NOT_FOUND, RELEASE_FROZEN, RELEASE_NAME_CONFLICT, RELEASE_NAME_RESERVED, RELEASE_DESCRIPTION_REQUIRED, RELEASE_DESCRIPTION_TOO_LONG, rendered by release-tools · release_update, addressed by releaseName', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'release_update',
        channels: { internal: D, cli: { kind: 'na', reason: CLI_WRITE }, mcp: D, rest: D },
        efekty: ['db', 'ui-notify'],
        idempotencja: false,
        opisTresci: 'n/a',
        kodyBledow: [
          'VALIDATION',
          'RELEASE_NOT_FOUND',
          'RELEASE_FROZEN',
          'RELEASE_NAME_CONFLICT',
          'RELEASE_SLUG_CONFLICT',
          'RELEASE_NAME_RESERVED',
          'RELEASE_DESCRIPTION_REQUIRED',
          'RELEASE_DESCRIPTION_TOO_LONG',
        ],
        narzedzia: rendered('release-tools-release-update'),
      },
      RELEASE_TOOL_RECORDS,
    );
    expectRenderedHere(op);
    expect(op.inputSchema).toHaveProperty('releaseName');
    // 2.1.125: work is never added to an existing release.
    expect(Object.keys(op.inputSchema).sort()).toEqual(['description', 'name', 'releaseName']);
  });

  it('[entity:release-restore] release_restore: project, human-mediated, internal/cli/mcp n/a with the records\' reasons, rest direct, file/db, idempotent, no content input, code RELEASE_NOT_FOUND, no renderings, addressed by releaseName — and no release-tools tool carries it', () => {
    const userInitiated =
      'user-initiated: operacja nadpisuje bieżącą specyfikację cudzą, zamrożoną wersją, więc jej wyzwolenie samo w sobie jest decyzją (przegląd otwarty)';
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'release_restore',
        mediacja: 'human-mediated',
        channels: {
          internal: { kind: 'na', reason: userInitiated },
          cli: { kind: 'na', reason: userInitiated },
          mcp: {
            kind: 'na',
            reason:
              "narzędzie agentowe restore'u świadomie nie istnieje: nie było use case'u, który uzasadniałby oddanie tej decyzji agentowi (przegląd otwarty)",
          },
          rest: D,
        },
        efekty: ['file', 'db'],
        idempotencja: true,
        opisTresci: 'n/a',
        kodyBledow: ['RELEASE_NOT_FOUND'],
        narzedzia: {},
      },
      {},
    );
    expect(operationClassOf(op)).toBe('write');
    expect(Object.keys(op.inputSchema)).toEqual(['releaseName']);
    expect(registered.has('release_restore')).toBe(false);
  });
});

describe('release_create — the release sequence commits and pushes (2.2.47, M17 xy3wxevh)', () => {
  it('[section:xy3wxevh] [section:spdg8mon] release_create calls commitOnRelease once createRelease has returned, also when the metadata file write failed, then pushOnRelease — the release stands and the answer carries gitSync and gitPush', async () => {
    const h = liveHarness();
    const store = new ReleaseFileStore('/nonexistent-c4s-project', '.claude4spec/releases', { suppress: () => {} });
    store.write = () => {
      throw new Error('disk full');
    };
    h.releaseService.setReleaseStore(store);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await h.call('release_create', { name: 'v1', description: 'first' });

      expect(res.isError).toBe(false);
      expect(error).toHaveBeenCalledTimes(1);
      // The release is in the cache, and the hook was called with it.
      const row = h.db.prepare(`SELECT id FROM spec_release WHERE name = 'v1'`).get() as { id: number };
      expect(res.body.id).toBe(row.id);
      expect(h.gitCalls).toEqual([
        { kind: 'commitOnRelease', releaseId: row.id },
        { kind: 'pushOnRelease', releaseId: -1 },
      ]);
      expect(res.body.gitSync).toEqual({ status: 'committed', branch: 'main' });
      expect(res.body.gitPush).toEqual({ status: 'pushed', branch: 'main' });
    } finally {
      error.mockRestore();
    }
  });
});

// ─── 2.1.118 — a release read narrowed by its filters, read once, refusals kept ───

/**
 * M17 `y6gh55n5` / `87eua06x` / `76xptain` through the MCP tool, over a REAL
 * `ReleaseService` (`tests/helpers/release-rejected-rig.ts`): two releases whose
 * `endpoint` and `dto` files partly carry a payload the upgrade chain refuses.
 */
describe('release_diff — refused payloads, filters as pathspecs, one read pass (2.1.118)', () => {
  type Row = Record<string, unknown> & { type: string; slug: string };

  function toolOver(rig: ReturnType<typeof releaseRejectedRig>) {
    const server = createReleaseToolsServer({
      releaseService: rig.releaseService,
      gitService: rig.gitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: rig.roots,
    });
    const tool = server.tools.find((t) => t.name === 'release_diff')!;
    return async (args: Record<string, unknown>) => {
      const res = (await tool.handler(args, {} as never)) as { isError?: boolean; content: Array<{ text: string }> };
      return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
    };
  }

  const bySlug = (rows: Row[]): Row[] => [...rows].sort((a, b) => a.slug.localeCompare(b.slug));
  const refusalLines = (warn: { mock: { calls: unknown[][] } }, type: string): string[] =>
    warn.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .filter((line: string) => line.includes(`: ${type}: `) && line.includes('payload upgrade refusal'));

  const ENDPOINT_REJECTED = { fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.endpoint}` };
  const DTO_REJECTED = { fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.dto}` };

  it('[ac:ac-release-diff-zwraca-encje-odmowiona-p] release_diff returns an entity refused by the payload upgrade with the `rejected` marker and its reason', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const call = toolOver(rig);
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'] });
      expect(res.isError).toBe(false);
      const rows = bySlug(res.body.entities as Row[]);
      // Not skipped: every changed entity is a row, the refused ones included.
      expect(rows.map((r) => `${r.type}/${r.slug}:${r.op}`)).toEqual([
        'dto/d-legacy:update',
        'endpoint/ep-legacy-a:update',
        'endpoint/ep-legacy-b:update',
        'endpoint/ep-ok:update',
      ]);
      const [dLegacy, legacyA, legacyB, ok] = rows as [Row, Row, Row, Row];
      // The marker: source version, target version and the reason of the refusal.
      expect(legacyA.rejected).toEqual(ENDPOINT_REJECTED);
      expect(legacyB.rejected).toEqual(ENDPOINT_REJECTED);
      expect(dLegacy.rejected).toEqual(DTO_REJECTED);
      // The refused sides carry the payload in the shape of the file.
      expect(legacyA.before).toEqual({ slug: 'ep-legacy-a', name: 'A', legacy: true });
      expect(legacyA.after).toEqual({ slug: 'ep-legacy-a', name: 'A 2', legacy: true });
      // An entity the chain upgraded carries no marker and the upgraded shape —
      // as `hunks` by default (2.1.193), as the full state with `entityView: 'full'`.
      expect(ok).not.toHaveProperty('rejected');
      expect(ok.after).toBeUndefined();
      expect(ok.hunks).toBeDefined();
      const full = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], entityView: 'full' });
      const okFull = bySlug(full.body.entities as Row[]).find((r) => r.slug === 'ep-ok')!;
      expect(okFull.after).toEqual({ slug: 'ep-ok', name: 'OK 2', summary: 'upgraded' });

      // The light map keeps the marker: same shape, same condition.
      const light = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], summaryOnly: true });
      const lightRows = bySlug(light.body.entities as Row[]);
      expect(lightRows.find((r) => r.slug === 'ep-legacy-a')).toEqual({
        type: 'endpoint',
        slug: 'ep-legacy-a',
        name: 'A 2',
        op: 'update',
        rejected: ENDPOINT_REJECTED,
      });
      expect(lightRows.find((r) => r.slug === 'ep-ok')).toEqual({ type: 'endpoint', slug: 'ep-ok', name: 'OK 2', op: 'update' });
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[ac:ac-odczyt-wydania-loguje-odmowy-najwyzej] a release read logs its refusals in at most one summary line per entity type per call', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const call = toolOver(rig);
      // One call meets four endpoint refusals (two files, each on both sides of
      // the window) and two dto refusals — one line per type.
      await call({ fromReleaseName: 'v1', toReleaseName: 'v2' });
      const endpointLines = refusalLines(warn, 'endpoint');
      const dtoLines = refusalLines(warn, 'dto');
      expect(endpointLines).toHaveLength(1);
      expect(dtoLines).toHaveLength(1);
      expect(endpointLines[0]).toContain('4 payload upgrade refusal(s)');
      expect(endpointLines[0]).toMatch(
        /endpoint\/ep-legacy-[ab]: payload upgrade step v1→v2 refused — step v1 threw: legacy endpoint payload has no summary \(\+3 more\)/,
      );
      expect(dtoLines[0]).toContain('2 payload upgrade refusal(s)');
      // Nothing else mentions a refused entity: no per-entity line.
      const all = warn.mock.calls.map((c: unknown[]) => String(c[0]));
      expect(all.filter((line: string) => line.includes('ep-legacy'))).toHaveLength(1);

      // Per call: a second call that reads again (the working tree is never
      // cached) logs its own single line per type.
      warn.mockClear();
      await call({ fromReleaseName: 'v1', toReleaseName: 'current' });
      expect(refusalLines(warn, 'endpoint')).toHaveLength(1);
      expect(refusalLines(warn, 'dto')).toHaveLength(1);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[ac:ac-release-diff-z-entitytypes-t-nie-logu] release_diff with entityTypes: [t] does not log the refusals of entities of other types', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { reads } = recordBlobReads(rig.gitService);
    try {
      const call = toolOver(rig);
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', entityTypes: ['dto'] });
      expect(res.isError).toBe(false);
      expect((res.body.entities as Row[]).map((r) => r.slug)).toEqual(['d-legacy']);
      // The dto refusal is logged; nothing about endpoint is.
      expect(refusalLines(warn, 'dto')).toHaveLength(1);
      expect(refusalLines(warn, 'endpoint')).toEqual([]);
      expect(warn.mock.calls.some((c: unknown[]) => String(c[0]).includes('endpoint'))).toBe(false);
      // Because no endpoint file was read at all: the filter is a pathspec.
      expect(reads.some(([, p]) => p.includes(`${path.sep}endpoint${path.sep}`))).toBe(false);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('reads each file in scope at most once per side, and answers a repeated call from the cache without reading', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { reads, openBlobReader } = recordBlobReads(rig.gitService);
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    try {
      const call = toolOver(rig);
      const first = await call({ fromReleaseName: 'v1', toReleaseName: 'v2' });
      expect(first.isError).toBe(false);
      // One pass: no (state, file) pair is read twice — no separate state read
      // after the delta — and no file outside the delta is read.
      const pairs = reads.map(([state, p]) => `${state}\u0000${p}`);
      expect(new Set(pairs).size).toBe(pairs.length);
      expect(reads.some(([, p]) => p.endsWith('b.md') || p.endsWith('d-same.json'))).toBe(false);
      expect(openBlobReader).toHaveBeenCalledTimes(1);

      // The same call again: the cache answers, nothing is listed or read.
      reads.length = 0;
      diffRefs.mockClear();
      const again = await call({ fromReleaseName: 'v1', toReleaseName: 'v2' });
      expect(again.body).toEqual(first.body);
      expect(reads).toEqual([]);
      expect(diffRefs).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  // ─── M17 `76xptain` — what the diff cache must never serve stale ───

  const entityRow = (body: { entities?: Row[] }, slug: string): Row | undefined =>
    (body.entities ?? []).find((r: Row) => r.slug === slug);

  it('cache: `toReleaseName: "current"` is never cached — a working-tree change between two calls is seen', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefToWorkingTree = vi.spyOn(rig.gitService, 'diffRefToWorkingTree');
    try {
      const call = toolOver(rig);
      const first = await call({ fromReleaseName: 'v1', toReleaseName: 'current', include: ['entities'], entityView: 'full' });
      expect(first.isError).toBe(false);
      expect((entityRow(first.body, 'ep-ok')!.after as Row).name).toBe('OK 2');

      rig.writeEntity('endpoint', 'ep-ok', { name: 'OK 3' });
      diffRefToWorkingTree.mockClear();
      const second = await call({ fromReleaseName: 'v1', toReleaseName: 'current', include: ['entities'], entityView: 'full' });
      expect(second.isError).toBe(false);
      expect((entityRow(second.body, 'ep-ok')!.after as Row).name).toBe('OK 3');
      expect(diffRefToWorkingTree).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('cache: a commit without a marker after the latest release changes neither its diff nor its key', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    try {
      const call = toolOver(rig);
      // v2 is the latest release: its state is the tree of its own marker.
      const first = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], entityView: 'full' });
      expect((entityRow(first.body, 'ep-ok')!.after as Row).name).toBe('OK 2');

      rig.writeEntity('endpoint', 'ep-ok', { name: 'OK 3' });
      rig.git('add', '-A');
      rig.git('commit', '-q', '-m', 'after v2');
      diffRefs.mockClear();
      const second = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], entityView: 'full' });
      // The same markers, the same key: answered from the cache, the same content.
      expect(diffRefs).not.toHaveBeenCalled();
      expect(second.body).toEqual(first.body);
      expect((entityRow(second.body, 'ep-ok')!.after as Row).name).toBe('OK 2');
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('cache: a change in the chain identity misses — a type\'s payloadVersion, its package version, a type deactivated', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    const args = { fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], entityView: 'full' };
    try {
      const call = toolOver(rig);
      const first = await call(args);
      expect(entityRow(first.body, 'ep-ok')!.after).toEqual({ slug: 'ep-ok', name: 'OK 2', summary: 'upgraded' });
      diffRefs.mockClear();
      await call(args);
      expect(diffRefs).not.toHaveBeenCalled(); // the baseline: an unchanged chain hits

      // `payloadVersion` 2 → 3, one more step: the read runs the new chain.
      const endpoint = rig.active.find((m) => m.type === 'endpoint')!;
      endpoint.payloadVersion = 3;
      endpoint.payloadUpgrades.push((payload: SnapshotData) => ({ ...(payload as Record<string, unknown>), extra: 'v3' }));
      const bumped = await call(args);
      expect(diffRefs).toHaveBeenCalled();
      expect(entityRow(bumped.body, 'ep-ok')!.after).toEqual({ slug: 'ep-ok', name: 'OK 2', summary: 'upgraded', extra: 'v3' });

      // The package contributing a type changes version.
      diffRefs.mockClear();
      rig.packageVersions.set('endpoint', '9.9.9');
      await call(args);
      expect(diffRefs).toHaveBeenCalled();

      // A type deactivated: its chain no longer refuses `d-legacy`.
      diffRefs.mockClear();
      expect(entityRow(bumped.body, 'd-legacy')!.rejected).toEqual(DTO_REJECTED);
      rig.active.splice(rig.active.findIndex((m) => m.type === 'dto'), 1);
      const deactivated = await call(args);
      expect(diffRefs).toHaveBeenCalled();
      expect(entityRow(deactivated.body, 'd-legacy')?.rejected).toBeUndefined();
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('cache: different filters do not share an entry', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    try {
      const call = toolOver(rig);
      const dto = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', entityTypes: ['dto'] });
      expect((dto.body.entities as Row[]).map((r) => r.slug)).toEqual(['d-legacy']);

      diffRefs.mockClear();
      const endpoint = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', entityTypes: ['endpoint'] });
      expect(diffRefs).toHaveBeenCalled();
      expect(bySlug(endpoint.body.entities as Row[]).map((r) => r.slug)).toEqual(['ep-legacy-a', 'ep-legacy-b', 'ep-ok']);

      diffRefs.mockClear();
      const oneSlug = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', entityTypes: ['endpoint'], slugs: ['ep-ok'] });
      expect(diffRefs).toHaveBeenCalled();
      expect((oneSlug.body.entities as Row[]).map((r) => r.slug)).toEqual(['ep-ok']);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('cache: two spellings of one page in `paths` share a key only with the same pass — the non-canonical one first, the canonical one after it answers the page', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    const pageOps = (body: { pages?: Array<Record<string, unknown>> }): string[] =>
      (body.pages ?? []).map((p: Record<string, unknown>) => `${String(p.rootId)}/${String(p.path)}:${String(p.op)}`);
    try {
      const call = toolOver(rig);
      // The non-canonical spelling first: its pass reads and accepts `a.md`.
      const first = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['pages'], paths: ['pages/./a.md'] });
      expect(first.isError).toBe(false);
      expect(pageOps(first.body)).toEqual(['pages/a.md:update']);

      // The canonical spelling: the same key, answered from the cache — with the page.
      diffRefs.mockClear();
      const second = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['pages'], paths: ['pages/a.md'] });
      expect(second.isError).toBe(false);
      expect(diffRefs).not.toHaveBeenCalled();
      expect(pageOps(second.body)).toEqual(['pages/a.md:update']);
      expect(second.body.total.pages).toBe(1);

      // Every other spelling of the same page answers the same.
      for (const spelling of ['pages/x/../a.md', 'pages//a.md']) {
        const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['pages'], paths: [spelling] });
        expect(pageOps(res.body), spelling).toEqual(['pages/a.md:update']);
      }
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('cache: the key is the markers\' SHAs — HEAD is never resolved, so HEAD moving cannot put other content under it', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const resolveCommitSha = vi.spyOn(rig.gitService, 'resolveCommitSha');
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    try {
      const call = toolOver(rig);
      const args = { fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], entityView: 'full' };
      const first = await call(args);
      expect((entityRow(first.body, 'ep-ok')!.after as Row).name).toBe('OK 2');

      // HEAD moves forward, then back: the diff between the markers never changes.
      rig.writeEntity('endpoint', 'ep-ok', { name: 'OK 3' });
      rig.git('add', '-A');
      rig.git('commit', '-q', '-m', 'after v2');
      const second = await call(args);
      expect((entityRow(second.body, 'ep-ok')!.after as Row).name).toBe('OK 2');
      rig.git('reset', '-q', '--hard', 'HEAD~1');
      diffRefs.mockClear();
      const third = await call(args);
      expect(diffRefs).not.toHaveBeenCalled();
      expect(third.body).toEqual(first.body);
      expect(resolveCommitSha.mock.calls.some(([rev]) => rev === 'HEAD')).toBe(false);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('entity filters become literal pathspecs that never leave the type directory', async () => {
    const rig = releaseRejectedRig();
    try {
      const { entitiesDir } = rig;
      // A type or slug that is not one path segment matches nothing.
      expect(entityPathspecs(entitiesDir, ['endpoint'], ['../dto/d-legacy', '..', 'ep-ok'])).toEqual([
        path.join(entitiesDir, 'endpoint', 'ep-ok.json'),
      ]);
      expect(entityPathspecs(entitiesDir, ['../../pages', 'dto', '.'], undefined)).toEqual([path.join(entitiesDir, 'dto')]);
      expect(entityPathspecs(entitiesDir, ['..'], ['a.md'])).toEqual([]);

      // Git reads the pathspecs literally: a glob character widens nothing.
      const repo = await rig.gitService.probeRepo();
      expect(repo).not.toBeNull();
      const exact = await rig.gitService.diffRefs('HEAD~1', 'HEAD', [path.join(entitiesDir, 'endpoint', 'ep-ok.json')], repo!);
      expect(exact!.files.map((f: { path: string }) => path.basename(f.path))).toEqual(['ep-ok.json']);
      const glob = await rig.gitService.diffRefs('HEAD~1', 'HEAD', [path.join(entitiesDir, 'endpoint', 'ep-*.json')], repo!);
      expect(glob).toEqual({ files: [] });
      const bracket = await rig.gitService.diffRefToWorkingTree('HEAD~1', [path.join(entitiesDir, 'endpoint', 'ep-[o]k.json')], repo!);
      expect(bracket).toEqual({ files: [] });
    } finally {
      rig.cleanup();
    }
  });

  it('translates `slugs` and the dimensions into pathspecs: one entity file, no page root without `pages`', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    try {
      const call = toolOver(rig);
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', entityTypes: ['endpoint'], slugs: ['ep-ok'], include: ['entities'] });
      expect((res.body.entities as Row[]).map((r) => r.slug)).toEqual(['ep-ok']);
      expect(res.body.pages).toBeUndefined();
      const specs = diffRefs.mock.calls.flatMap((c: unknown[]) => c[2] as string[]);
      expect(specs).toContain(path.join(rig.entitiesDir, 'endpoint', 'ep-ok.json'));
      expect(specs).not.toContain(rig.entitiesDir);
      expect(specs.some((s: string) => s.startsWith(rig.pagesDir))).toBe(false);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[entity:release-tools-release-diff] 2.1.118 — the record\'s description and parameters (filters narrow what is read, `current` is the working tree since the latest release, committed or not), and one call answers the returns shape with `rejected` on a refused entity', async () => {
    expectToolMatchesToolRecord(toolOf('release_diff'), RELEASE_TOOL_RECORDS['release-tools-release-diff']!);
    const tool = toolOf('release_diff')!;
    const schema = tool.inputSchema as Record<string, { description?: string }>;
    expect(schema.entityTypes?.description).toContain("only these types' entity files are read");
    expect(schema.slugs?.description).toContain('only these entity files are read');
    // 2.1.125: `current` is the working tree since the latest release, not "unassigned" work.
    expect(tool.description).toContain('diffs against the working tree (committed or not; not frozen)');
    expect(schema.toReleaseName?.description).toContain('committed and uncommitted work since the latest release');
    expect(schema.toReleaseName?.description).not.toContain('not yet assigned');

    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await toolOver(rig)({ fromReleaseName: 'v1', toReleaseName: 'v2' });
      expect(res.isError).toBe(false);
      // `{ from, to, total?, entities?, pages?, files?, truncationHint? }` — nothing was cut, so no hint.
      expect(Object.keys(res.body).sort()).toEqual(['entities', 'files', 'from', 'pages', 'to', 'total']);
      expect(res.body.from).toEqual({ id: rig.v1Id, name: 'v1' });
      expect(res.body.to).toEqual({ id: rig.v2Id, name: 'v2' });
      expect(res.body.total).toEqual({ entities: 4, pages: 1, files: 0 });
      // Heavy entity `{ type, slug, name, op, before?, after?, truncated?, rejected? }`.
      const legacyA = (res.body.entities as Row[]).find((r) => r.slug === 'ep-legacy-a')!;
      expect(Object.keys(legacyA).sort()).toEqual(['after', 'before', 'name', 'op', 'rejected', 'slug', 'type']);
      // Page `{ rootId, path, op, sections[], frontmatter?, xmlRefs? }`.
      const [page] = res.body.pages as Array<Record<string, unknown>>;
      expect(page).toMatchObject({ rootId: 'pages', path: 'a.md', op: 'update' });
      expect(Array.isArray(page!.sections)).toBe(true);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[entity:mcp-entity-delta] an answered entity row has exactly the DTO\'s fields — type, slug, name, op, before?, after?, truncated?, rejected? — and `rejected` is { fromVersion, toVersion, reason }', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // `entityView: 'full'`: the update row carries before/after; the default `hunks` view is held by entity-hunks.test.ts.
      const res = await toolOver(rig)({ fromReleaseName: 'v1', toReleaseName: 'v2', include: ['entities'], entityView: 'full' });
      const allowed = new Set(['type', 'slug', 'name', 'op', 'before', 'after', 'truncated', 'rejected']);
      for (const row of res.body.entities as Row[]) {
        for (const key of Object.keys(row)) expect(allowed.has(key), key).toBe(true);
        for (const key of ['type', 'slug', 'name', 'op']) expect(row).toHaveProperty(key);
      }
      const rows = bySlug(res.body.entities as Row[]);
      expect(Object.keys(rows.find((r) => r.slug === 'ep-ok')!).sort()).toEqual(['after', 'before', 'name', 'op', 'slug', 'type']);
      const rejected = rows.find((r) => r.slug === 'd-legacy')!.rejected as Record<string, unknown>;
      expect(Object.keys(rejected).sort()).toEqual(['fromVersion', 'reason', 'toVersion']);
      expect(typeof rejected.reason).toBe('string');
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[entity:mcp-release-diff] the answered body has exactly the DTO\'s fields; light entity rows are { type, slug, name, op, rejected? }', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const call = toolOver(rig);
      const allowed = new Set(['from', 'to', 'total', 'entities', 'pages', 'files', 'truncationHint']);
      const heavy = await call({ fromReleaseName: 'v1', toReleaseName: 'v2' });
      for (const key of Object.keys(heavy.body)) expect(allowed.has(key), key).toBe(true);
      expect(heavy.body).toHaveProperty('to');

      const light = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', summaryOnly: true });
      for (const key of Object.keys(light.body)) expect(allowed.has(key), key).toBe(true);
      const rows = bySlug(light.body.entities as Row[]);
      expect(rows.map((r) => Object.keys(r).sort())).toEqual([
        ['name', 'op', 'rejected', 'slug', 'type'],
        ['name', 'op', 'rejected', 'slug', 'type'],
        ['name', 'op', 'rejected', 'slug', 'type'],
        ['name', 'op', 'slug', 'type'],
      ]);
      expect(rows[0]!.rejected).toEqual(DTO_REJECTED);
      // Light page rows `{ rootId, path, op, sections, size, sectionMap? }`.
      expect(Object.keys((light.body.pages as Array<Record<string, unknown>>)[0]!).sort()).toEqual(
        ['op', 'path', 'rootId', 'sections', 'size'],
      );
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });
});

/**
 * 2.1.118 (M17, spec-operation `release-show`) — `release_show` takes `paths`
 * and `slugs` with `release_diff`'s rules, reads only what its filters name,
 * answers a presence projection (existence and sizes, no content) and marks an
 * entity refused by the payload upgrade with `rejected` in every projection.
 * Against a real `ReleaseService` over a temporary git repository
 * (`releaseRejectedRig`): `v2` is the latest release; its state is the tree of
 * its own marker, so a page or entity committed after it is read through a
 * further release `v3` (`releaseAfter`).
 */
describe('release_show — filters, presence projection, refused payloads (2.1.118)', () => {
  type Row = Record<string, unknown> & { type: string; slug: string };
  type PageRow = Record<string, unknown> & { rootId: string; path: string };

  function showOver(rig: ReturnType<typeof releaseRejectedRig>) {
    const server = createReleaseToolsServer({
      releaseService: rig.releaseService,
      gitService: rig.gitService,
      ws: { broadcast: () => {} } as unknown as WsEmitter,
      roots: rig.roots,
    });
    const tool = server.tools.find((t) => t.name === 'release_show')!;
    return async (args: Record<string, unknown>) => {
      const res = (await tool.handler(args, {} as never)) as { isError?: boolean; content: Array<{ text: string }> };
      return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
    };
  }

  const ENDPOINT_REJECTED = { fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.endpoint}` };
  const DTO_REJECTED = { fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.dto}` };
  /** The UTF-8 byte length of an entity file as it stands in the working tree (= the release read here). */
  const fileSize = (rig: ReturnType<typeof releaseRejectedRig>, type: string, slug: string): number =>
    fs.statSync(path.join(rig.entitiesDir, type, `${slug}.json`)).size;
  /** A further release over the working tree, committed with its marker — as the rig makes v1 and v2. */
  const releaseAfter = (rig: ReturnType<typeof releaseRejectedRig>, name: string): void => {
    rig.releaseService.createRelease({ name, description: name }, 'user');
    rig.git('add', '-A');
    rig.git('commit', '-q', '-m', name);
  };

  it('[ac:ac-release-show-bez-projekcji-oznacza-encj] release_show without a projection marks an entity refused by the payload upgrade with `rejected`', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await showOver(rig)({ releaseName: 'v2', include: ['entities'], limit: 10 });
      expect(res.isError).toBe(false);
      const rows = res.body.entities as Row[];
      // Every entity of the release is a row — the refused ones are not skipped.
      expect(rows.map((r) => `${r.type}/${r.slug}`)).toEqual([
        'dto/d-legacy',
        'dto/d-same',
        'endpoint/ep-legacy-a',
        'endpoint/ep-legacy-b',
        'endpoint/ep-ok',
      ]);
      // The refused ones carry the marker; `name` comes from the payload in the shape of the file.
      expect(rows.find((r) => r.slug === 'ep-legacy-a')).toEqual({
        type: 'endpoint',
        slug: 'ep-legacy-a',
        name: 'A 2',
        rejected: ENDPOINT_REJECTED,
      });
      expect(rows.find((r) => r.slug === 'd-legacy')).toEqual({ type: 'dto', slug: 'd-legacy', name: 'D 2', rejected: DTO_REJECTED });
      // An entity the chain upgraded has no marker.
      expect(rows.find((r) => r.slug === 'ep-ok')).toEqual({ type: 'endpoint', slug: 'ep-ok', name: 'OK 2' });
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[ac:ac-release-show-z-projekcja-obecnosci-oz] release_show with the presence projection marks an entity refused by the payload upgrade with `rejected`', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await showOver(rig)({ releaseName: 'v2', include: ['entities'], entityTypes: ['endpoint'], projection: 'presence' });
      expect(res.isError).toBe(false);
      const rows = res.body.entities as Row[];
      // A refused entity exists — `exists: true`, its size — and carries the marker.
      expect(rows.find((r) => r.slug === 'ep-legacy-a')).toEqual({
        type: 'endpoint',
        slug: 'ep-legacy-a',
        exists: true,
        size: fileSize(rig, 'endpoint', 'ep-legacy-a'),
        rejected: ENDPOINT_REJECTED,
      });
      expect(rows.find((r) => r.slug === 'ep-legacy-b')!.rejected).toEqual(ENDPOINT_REJECTED);
      expect(rows.find((r) => r.slug === 'ep-ok')).toEqual({
        type: 'endpoint',
        slug: 'ep-ok',
        exists: true,
        size: fileSize(rig, 'endpoint', 'ep-ok'),
      });
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[ac:ac-release-show-z-projekcja-obecnosci-ni] release_show with the presence projection returns neither page content nor entity payloads', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await showOver(rig)({ releaseName: 'v2', projection: 'presence', limit: 10 });
      expect(res.isError).toBe(false);
      expect(res.body.total).toEqual({ entities: 5, pages: 2 });
      // Page rows: identity, existence, size and the section map — no content field.
      for (const page of res.body.pages as PageRow[]) {
        expect(Object.keys(page).sort()).toEqual(['exists', 'path', 'rootId', 'sections', 'size']);
        for (const section of page.sections as Array<Record<string, unknown>>) {
          expect(Object.keys(section).sort()).toEqual(['anchor', 'heading', 'level', 'size']);
        }
      }
      // Entity rows: identity, existence, size (and `rejected`) — no payload, not even a name.
      for (const row of res.body.entities as Row[]) {
        for (const key of Object.keys(row)) expect(['type', 'slug', 'exists', 'size', 'rejected'], key).toContain(key);
      }
      // Nothing of the pages' text or the entities' payloads is in any presence
      // row (page rows with their sections, entity rows). The `release` meta is
      // left out: it carries the release's own `name` (`v2`), which is no entity payload.
      const text = JSON.stringify({ pages: res.body.pages, entities: res.body.entities });
      // Page bodies (`second` in a.md at v2, `untouched` in b.md), entity payloads
      // (the names `OK 2`, `A 2`, `B 2`, `D 2`, `Same`, the refused payloads'
      // `"legacy":true`, the upgraded payloads' `upgraded`), and no `name`,
      // `content` or `data` key. (`legacy` alone is in two slugs and in the
      // `rejected` reasons; only the payload's `"legacy":true` must not be.)
      for (const fragment of [
        'second',
        'untouched',
        'OK 2',
        'A 2',
        'B 2',
        'D 2',
        'Same',
        '"legacy":true',
        'upgraded',
        '"name"',
        '"content"',
        '"data"',
      ]) {
        expect(text, fragment).not.toContain(fragment);
      }
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[ac:ac-release-show-z-paths-i-projekcja-obec] release_show with `paths` and the presence projection returns the page\'s section map with the size of each section', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // A page with frontmatter, two anchored sections (one nested) and multi-byte text,
      // released in v3 — a release's state is the tree of its own marker.
      const text =
        '---\ntitle: P\n---\n<!-- anchor: top00001 -->\n# Top\n\nZażółć\n\n<!-- anchor: sub00001 -->\n## Sub\n\nab\n';
      fs.writeFileSync(path.join(rig.pagesDir, 'map.md'), text);
      releaseAfter(rig, 'v3');

      const res = await showOver(rig)({ releaseName: 'v3', paths: ['pages/map.md'], projection: 'presence' });
      expect(res.isError).toBe(false);
      expect(res.body.total).toEqual({ entities: 5, pages: 1 });
      expect(res.body.pages).toEqual([
        {
          rootId: 'pages',
          path: 'map.md',
          exists: true,
          // The UTF-8 bytes of the page file (`Zażółć` is 10 bytes, 6 characters).
          size: Buffer.byteLength(text, 'utf8'),
          sections: [
            // Each section's OWN body: below its heading, up to the next section's anchor line.
            { anchor: 'top00001', heading: 'Top', level: 1, size: Buffer.byteLength('\nZażółć\n', 'utf8') },
            { anchor: 'sub00001', heading: 'Sub', level: 2, size: Buffer.byteLength('\nab\n', 'utf8') },
          ],
        },
      ]);
      expect(Buffer.byteLength(text, 'utf8')).toBe(99);
      expect(res.body.pages[0].sections.map((s: { size: number }) => s.size)).toEqual([12, 4]);
      // A path absent in the release is a row `exists: false`, without size or sections.
      const missing = await showOver(rig)({
        releaseName: 'v3',
        include: ['pages'],
        paths: ['pages/map.md', 'pages/nope.md'],
        projection: 'presence',
      });
      expect(missing.body.total).toEqual({ pages: 2 });
      expect(missing.body.pages[1]).toEqual({ rootId: 'pages', path: 'nope.md', exists: false });
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[ac:ac-release-show-z-slugs-i-projekcja-obec] release_show with `slugs` and the presence projection returns `exists: false` for a slug absent in the release', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await showOver(rig)({
        releaseName: 'v2',
        include: ['entities'],
        entityTypes: ['endpoint'],
        slugs: ['ep-ok', 'ep-missing'],
        projection: 'presence',
      });
      expect(res.isError).toBe(false);
      // Not an error: the absent slug is a row of its own, counted in `total`.
      expect(res.body.total).toEqual({ entities: 2 });
      expect(res.body.entities).toEqual([
        { type: 'endpoint', slug: 'ep-missing', exists: false },
        { type: 'endpoint', slug: 'ep-ok', exists: true, size: fileSize(rig, 'endpoint', 'ep-ok') },
      ]);
      // Without the projection the absent slug simply has no row.
      const ident = await showOver(rig)({ releaseName: 'v2', include: ['entities'], entityTypes: ['endpoint'], slugs: ['ep-ok', 'ep-missing'] });
      expect(ident.body.entities).toEqual([{ type: 'endpoint', slug: 'ep-ok', name: 'OK 2' }]);
      expect(ident.body.total).toEqual({ entities: 1 });
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[ac:ac-po-commicie-bez-markera-release-show-najnowszego] after a commit without a marker, release_show of the latest release returns the same state as before it', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    try {
      const call = showOver(rig);
      const args = { releaseName: 'v2', include: ['entities'], entityTypes: ['endpoint'], slugs: ['ep-ok'] };
      const first = await call(args);
      expect(first.body.entities).toEqual([{ type: 'endpoint', slug: 'ep-ok', name: 'OK 2' }]);
      // The same call again, nothing committed: the read is answered from the cache.
      diffRefs.mockClear();
      expect((await call(args)).body).toEqual(first.body);
      expect(diffRefs).not.toHaveBeenCalled();

      const presenceBefore = await call({ ...args, projection: 'presence' });
      expect(presenceBefore.body.entities).toEqual([
        { type: 'endpoint', slug: 'ep-ok', exists: true, size: fileSize(rig, 'endpoint', 'ep-ok') },
      ]);

      rig.writeEntity('endpoint', 'ep-ok', { name: 'OK 3 after the release' });
      rig.git('add', '-A');
      rig.git('commit', '-q', '-m', 'after v2');
      diffRefs.mockClear();
      const second = await call(args);
      // The marker did not move: the same key, the same state, from the cache.
      expect(diffRefs).not.toHaveBeenCalled();
      expect(second.body).toEqual(first.body);
      expect((await call({ ...args, projection: 'presence' })).body).toEqual(presenceBefore.body);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  // ─── M17 `76xptain` — what the state cache must never serve stale or wrong ───

  /** `a.md` at v2 (`# A\n\nsecond\n`) as a presence row. */
  const A_PRESENCE = {
    rootId: 'pages',
    path: 'a.md',
    exists: true,
    size: 12,
    sections: [{ anchor: null, heading: 'A', level: 1, size: 8 }],
  };

  it('cache: two spellings of one page in `paths` — the non-canonical one first — read the same pass, and the canonical one answers the page the release holds', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    try {
      const call = showOver(rig);
      const first = await call({ releaseName: 'v2', include: ['pages'], paths: ['pages/./a.md'], projection: 'presence' });
      expect(first.isError).toBe(false);
      expect(first.body.pages).toEqual([A_PRESENCE]);

      // The canonical spelling: the same key, served from the entry the first call filled —
      // and that entry holds the page, so it is `exists: true`, never a false `exists: false`.
      diffRefs.mockClear();
      const second = await call({ releaseName: 'v2', include: ['pages'], paths: ['pages/a.md'], projection: 'presence' });
      expect(second.isError).toBe(false);
      expect(diffRefs).not.toHaveBeenCalled();
      expect(second.body.pages).toEqual([A_PRESENCE]);
      expect(second.body.total).toEqual({ pages: 1 });
      // Identification of the same entry answers the page too.
      const ident = await call({ releaseName: 'v2', include: ['pages'], paths: ['pages/a.md'] });
      expect(ident.body.pages).toEqual([{ path: 'a.md' }]);

      for (const spelling of ['pages/x/../a.md', 'pages//a.md']) {
        const res = await call({ releaseName: 'v2', include: ['pages'], paths: [spelling], projection: 'presence' });
        expect(res.body.pages, spelling).toEqual([A_PRESENCE]);
      }
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('presence: an entity file that exists at the release but does not parse is `exists: true` with its size — identification leaves it out', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const broken = '{ not json';
      fs.writeFileSync(path.join(rig.entitiesDir, 'endpoint', 'ep-broken.json'), broken);
      // Released in v3: a file committed without a marker is in no release's state.
      releaseAfter(rig, 'v3');

      const call = showOver(rig);
      const args = { releaseName: 'v3', include: ['entities'], entityTypes: ['endpoint'], slugs: ['ep-broken', 'ep-ok'] };
      const presence = await call({ ...args, projection: 'presence' });
      expect(presence.isError).toBe(false);
      // The file is there: a row `exists: true` with the file's size, no name — not `exists: false`.
      expect(presence.body.entities).toEqual([
        { type: 'endpoint', slug: 'ep-broken', exists: true, size: Buffer.byteLength(broken, 'utf8') },
        { type: 'endpoint', slug: 'ep-ok', exists: true, size: fileSize(rig, 'endpoint', 'ep-ok') },
      ]);
      expect(presence.body.total).toEqual({ entities: 2 });

      // Identification keeps its behaviour: no row for a file without a name.
      const ident = await call(args);
      expect(ident.body.entities).toEqual([{ type: 'endpoint', slug: 'ep-ok', name: 'OK 2' }]);
      expect(ident.body.total).toEqual({ entities: 1 });
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('cache: the key is the marker\'s SHA — HEAD is never resolved, so HEAD moving cannot put another state under it', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const resolveCommitSha = vi.spyOn(rig.gitService, 'resolveCommitSha');
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    try {
      const call = showOver(rig);
      const args = { releaseName: 'v2', include: ['entities'], entityTypes: ['endpoint'], slugs: ['ep-ok'] };
      const first = await call(args);
      expect(first.body.entities).toEqual([{ type: 'endpoint', slug: 'ep-ok', name: 'OK 2' }]);
      // HEAD moves forward, then back: v2's state never changes.
      rig.writeEntity('endpoint', 'ep-ok', { name: 'OK 3' });
      rig.git('add', '-A');
      rig.git('commit', '-q', '-m', 'after v2');
      const second = await call(args);
      expect(second.body.entities).toEqual([{ type: 'endpoint', slug: 'ep-ok', name: 'OK 2' }]);
      rig.git('reset', '-q', '--hard', 'HEAD~1');
      diffRefs.mockClear();
      const third = await call(args);
      expect(diffRefs).not.toHaveBeenCalled();
      expect(third.body).toEqual(first.body);
      expect(resolveCommitSha.mock.calls.some(([rev]) => rev === 'HEAD')).toBe(false);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('cache: a change in the chain identity misses — a type\'s payloadVersion, its package version, a type deactivated', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    const args = { releaseName: 'v2', include: ['entities'], limit: 10 };
    const nameOf = (body: { entities?: Row[] }, slug: string): unknown => (body.entities ?? []).find((r: Row) => r.slug === slug)?.name;
    try {
      const call = showOver(rig);
      const first = await call(args);
      expect(nameOf(first.body, 'ep-ok')).toBe('OK 2');
      diffRefs.mockClear();
      await call(args);
      expect(diffRefs).not.toHaveBeenCalled(); // the baseline: an unchanged chain hits

      // `payloadVersion` 2 → 3, one more step that renames: the read runs the new chain.
      const endpoint = rig.active.find((m) => m.type === 'endpoint')!;
      endpoint.payloadVersion = 3;
      endpoint.payloadUpgrades.push((payload: SnapshotData) => {
        const p = payload as Record<string, unknown>;
        return { ...p, name: `${String(p.name)} v3` };
      });
      const bumped = await call(args);
      expect(diffRefs).toHaveBeenCalled();
      expect(nameOf(bumped.body, 'ep-ok')).toBe('OK 2 v3');

      // The package contributing a type changes version.
      diffRefs.mockClear();
      rig.packageVersions.set('endpoint', '9.9.9');
      await call(args);
      expect(diffRefs).toHaveBeenCalled();

      // A type deactivated: its entities are no rows of the state any more.
      diffRefs.mockClear();
      expect((bumped.body.entities as Row[]).find((r) => r.slug === 'd-legacy')!.rejected).toEqual(DTO_REJECTED);
      rig.active.splice(rig.active.findIndex((m) => m.type === 'dto'), 1);
      const deactivated = await call(args);
      expect(diffRefs).toHaveBeenCalled();
      expect((deactivated.body.entities as Row[]).map((r) => r.slug)).toEqual(['ep-legacy-a', 'ep-legacy-b', 'ep-ok']);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('cache: different filters do not share an entry, and each projection answers its own rows from the one state read', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const diffRefs = vi.spyOn(rig.gitService, 'diffRefs');
    const slugsOf = (body: { entities?: Row[] }): string[] => (body.entities ?? []).map((r: Row) => r.slug);
    try {
      const call = showOver(rig);
      const dto = await call({ releaseName: 'v2', include: ['entities'], entityTypes: ['dto'] });
      expect(slugsOf(dto.body)).toEqual(['d-legacy', 'd-same']);

      diffRefs.mockClear();
      const endpoint = await call({ releaseName: 'v2', include: ['entities'], entityTypes: ['endpoint'] });
      expect(diffRefs).toHaveBeenCalled();
      expect(slugsOf(endpoint.body)).toEqual(['ep-legacy-a', 'ep-legacy-b', 'ep-ok']);

      diffRefs.mockClear();
      const oneSlug = await call({ releaseName: 'v2', include: ['entities'], entityTypes: ['endpoint'], slugs: ['ep-ok'] });
      expect(diffRefs).toHaveBeenCalled();
      expect(oneSlug.body.entities).toEqual([{ type: 'endpoint', slug: 'ep-ok', name: 'OK 2' }]);

      diffRefs.mockClear();
      const pagesOnly = await call({ releaseName: 'v2', include: ['pages'] });
      expect(diffRefs).toHaveBeenCalled();
      expect(pagesOnly.body.entities).toBeUndefined();
      expect(pagesOnly.body.pages).toEqual([{ path: 'a.md' }, { path: 'b.md' }]);

      diffRefs.mockClear();
      const onePage = await call({ releaseName: 'v2', include: ['pages'], paths: ['pages/b.md'] });
      expect(diffRefs).toHaveBeenCalled();
      expect(onePage.body.pages).toEqual([{ path: 'b.md' }]);

      // The same filters under the other projection: the same state, its own rows.
      diffRefs.mockClear();
      const presence = await call({
        releaseName: 'v2',
        include: ['entities'],
        entityTypes: ['endpoint'],
        slugs: ['ep-ok'],
        projection: 'presence',
      });
      expect(diffRefs).not.toHaveBeenCalled();
      expect(presence.body.entities).toEqual([
        { type: 'endpoint', slug: 'ep-ok', exists: true, size: fileSize(rig, 'endpoint', 'ep-ok') },
      ]);
      const identAgain = await call({ releaseName: 'v2', include: ['entities'], entityTypes: ['endpoint'], slugs: ['ep-ok'] });
      expect(identAgain.body.entities).toEqual([{ type: 'endpoint', slug: 'ep-ok', name: 'OK 2' }]);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('`entityTypes` / `slugs` / `paths` narrow what is read: no file outside the filters is read, and refusals of other types are not logged', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { reads } = recordBlobReads(rig.gitService);
    try {
      const res = await showOver(rig)({
        releaseName: 'v2',
        entityTypes: ['dto'],
        slugs: ['d-legacy'],
        paths: ['pages/b.md'],
        projection: 'presence',
      });
      expect(res.isError).toBe(false);
      expect((res.body.entities as Row[]).map((r) => r.slug)).toEqual(['d-legacy']);
      expect((res.body.pages as PageRow[]).map((p) => p.path)).toEqual(['b.md']);
      const readPaths = reads.map(([, p]) => p);
      expect(readPaths.some((p) => p.includes(`${path.sep}endpoint${path.sep}`))).toBe(false);
      expect(readPaths.some((p) => p.endsWith('d-same.json') || p.endsWith('a.md'))).toBe(false);
      // One summary line for the dto refusal; nothing about endpoint.
      const lines = warn.mock.calls.map((c: unknown[]) => String(c[0]));
      expect(lines.filter((l: string) => l.includes('release_show: dto: ') && l.includes('payload upgrade refusal'))).toHaveLength(1);
      expect(lines.some((l: string) => l.includes('endpoint'))).toBe(false);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[entity:release-tools-release-show] 2.1.118 — the record\'s description and parameters (paths, slugs, projection), and one call per projection answers the returns shape with `rejected` on a refused entity', async () => {
    expectToolMatchesToolRecord(toolOf('release_show'), RELEASE_TOOL_RECORDS['release-tools-release-show']!);
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const call = showOver(rig);
      // `{ release, total, entities?, pages?, truncationHint? }` — nothing was cut, so no hint.
      const ident = await call({ releaseName: 'v2', limit: 10 });
      expect(ident.isError).toBe(false);
      expect(Object.keys(ident.body).sort()).toEqual(['entities', 'pages', 'release', 'total']);
      expect(Object.keys(ident.body.release).sort()).toEqual(
        ['accepted_shadow', 'created_at', 'created_by', 'description', 'id', 'name'],
      );
      expect(ident.body.release).toMatchObject({ id: rig.v2Id, name: 'v2', accepted_shadow: null });
      expect(ident.body.total).toEqual({ entities: 5, pages: 2 });
      // Without `projection`: entity `{ type, slug, name, rejected? }`, page `{ path }`.
      expect(Object.keys((ident.body.entities as Row[]).find((r) => r.slug === 'ep-legacy-b')!).sort()).toEqual(
        ['name', 'rejected', 'slug', 'type'],
      );
      expect(ident.body.pages).toEqual([{ path: 'a.md' }, { path: 'b.md' }]);

      // With `projection: "presence"`: page `{ rootId, path, exists, size?, sections? }`, entity `{ type, slug, exists, size?, rejected? }`.
      const presence = await call({ releaseName: 'v2', projection: 'presence', limit: 10 });
      expect(Object.keys(presence.body).sort()).toEqual(['entities', 'pages', 'release', 'total']);
      expect(presence.body.pages[0]).toEqual({
        rootId: 'pages',
        path: 'a.md',
        exists: true,
        size: 12,
        sections: [{ anchor: null, heading: 'A', level: 1, size: 8 }],
      });
      expect(Object.keys((presence.body.entities as Row[]).find((r) => r.slug === 'd-legacy')!).sort()).toEqual(
        ['exists', 'rejected', 'size', 'slug', 'type'],
      );
      // The window cuts both lists, `total` before it.
      const windowed = await call({ releaseName: 'v2', projection: 'presence', limit: 1, offset: 1 });
      expect(windowed.body.total).toEqual({ entities: 5, pages: 2 });
      expect((windowed.body.entities as Row[]).map((r) => r.slug)).toEqual(['d-same']);
      expect((windowed.body.pages as PageRow[]).map((p) => p.path)).toEqual(['b.md']);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[entity:release-presence] the presence payload has exactly the DTO\'s fields — release, total, pages?, entities?, truncationHint? — and its rows have exactly theirs', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await showOver(rig)({
        releaseName: 'v2',
        entityTypes: ['endpoint'],
        slugs: ['ep-legacy-a', 'ep-ok', 'ep-gone'],
        paths: ['pages/a.md', 'pages/gone.md'],
        projection: 'presence',
      });
      expect(res.isError).toBe(false);
      const allowed = new Set(['release', 'total', 'pages', 'entities', 'truncationHint']);
      for (const key of Object.keys(res.body)) expect(allowed.has(key), key).toBe(true);
      // release: `{ id, name, description, created_by, created_at, accepted_shadow }`.
      expect(Object.keys(res.body.release).sort()).toEqual(
        ['accepted_shadow', 'created_at', 'created_by', 'description', 'id', 'name'],
      );
      // total: after the filters, before the window, `exists: false` rows included.
      expect(res.body.total).toEqual({ entities: 3, pages: 2 });
      const pages = res.body.pages as PageRow[];
      expect(pages.map((p) => Object.keys(p).sort())).toEqual([
        ['exists', 'path', 'rootId', 'sections', 'size'],
        ['exists', 'path', 'rootId'],
      ]);
      expect(pages[1]).toEqual({ rootId: 'pages', path: 'gone.md', exists: false });
      const entities = res.body.entities as Row[];
      expect(entities.map((e) => [e.slug, Object.keys(e).sort()])).toEqual([
        ['ep-gone', ['exists', 'slug', 'type']],
        ['ep-legacy-a', ['exists', 'rejected', 'size', 'slug', 'type']],
        ['ep-ok', ['exists', 'size', 'slug', 'type']],
      ]);
      expect(Object.keys(entities[1]!.rejected as object).sort()).toEqual(['fromVersion', 'reason', 'toVersion']);
      expect(typeof entities[1]!.size).toBe('number');
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });

  it('[entity:mcp-spec-snapshot] the identification payload has exactly the DTO\'s fields — release, total, entities?, pages? (and truncationHint?) — entity rows `{ type, slug, name, rejected? }`, page rows `{ path }`', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const call = showOver(rig);
      const res = await call({ releaseName: 'v2', limit: 10 });
      const allowed = new Set(['release', 'total', 'entities', 'pages', 'truncationHint']);
      for (const key of Object.keys(res.body)) expect(allowed.has(key), key).toBe(true);
      expect(Object.keys(res.body.total).sort()).toEqual(['entities', 'pages']);
      const rows = res.body.entities as Row[];
      expect(rows.map((r) => [r.slug, Object.keys(r).sort()])).toEqual([
        ['d-legacy', ['name', 'rejected', 'slug', 'type']],
        ['d-same', ['name', 'slug', 'type']],
        ['ep-legacy-a', ['name', 'rejected', 'slug', 'type']],
        ['ep-legacy-b', ['name', 'rejected', 'slug', 'type']],
        ['ep-ok', ['name', 'slug', 'type']],
      ]);
      expect(rows[0]!.rejected).toEqual(DTO_REJECTED);
      for (const page of res.body.pages as PageRow[]) expect(Object.keys(page)).toEqual(['path']);
      // `total` and the lists follow `include`.
      const pagesOnly = await call({ releaseName: 'v2', include: ['pages'] });
      expect(Object.keys(pagesOnly.body).sort()).toEqual(['pages', 'release', 'total']);
      expect(pagesOnly.body.total).toEqual({ pages: 2 });
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });
});
