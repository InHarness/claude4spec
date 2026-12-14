import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from './release.js';
import { ReleaseFileStore } from './release-store.js';
import { createReleaseToolsServer } from '../mcp/release-tools/index.js';
import { GitService } from './git.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from './file-serializer.js';
import type { VersionService } from './versions.js';
import { FileVersionService } from './file-version.js';
import { RootRegistry } from '../roots/registry.js';
import { readConfig } from '../config.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';
import type { EntityStore } from './entity-store.js';
import express from 'express';
import request from 'supertest';
import { releasesRouter } from '../routes/releases.js';
import { errorHandler } from '../routes/errors.js';
import { unreleasedCountOf } from '../../shared/unreleased-counter.js';

// 2.1.125 (M17 `m27h3z7a`, `0v4jn7hz`): `current` is the working tree against
// the tree of the newest release's marker — work committed after the marker and
// uncommitted work alike — and every state is read from git — the fixtures write files into a real
// repository and commit them; the version tables play no part in a diff.
// 0.2.31: `host.diff` delegates to the real `diffEntity` so entity `op` values
// match production semantics — and the fake type has to declare a
// `data.schema`, because that declaration IS what the delta is generated from.
const endpointModule = {
  payloadVersion: 1,
  data: {
    schema: {
      slug: { type: 'string' },
      title: { type: 'string' },
      method: { type: 'string' },
      path: { type: 'string' },
    },
  },
};

const fakeHost = {
  listEntities: () => [{ type: 'endpoint', payloadVersion: 1 }],
  getEntity: (type: string) => (type === 'endpoint' ? endpointModule : null),
  diff: (type: string, a: unknown, b: unknown) => diffEntity(fakeHost, type, a, b),
} as unknown as PluginHost;

const emptyPageDiffFields = {
  added_sections: [] as unknown[],
  removed_sections: [] as unknown[],
  modified_sections: [] as unknown[],
  moved_sections: [] as unknown[],
  frontmatter_diff: null,
  xml_refs_diff: null,
};

const fakeFileSerializer = {
  version: 'v1',
  // 2.0.0 — the real serializer stamps the page's root on the `FileDiff`; so does the fake.
  diff: (a: unknown, b: unknown, path: string, rootId: string) => {
    if (a == null && b == null) return { rootId, path, op: 'noop', ...emptyPageDiffFields };
    if (a == null) return { rootId, path, op: 'created', ...emptyPageDiffFields };
    if (b == null) return { rootId, path, op: 'deleted', ...emptyPageDiffFields };
    return { rootId, path, op: JSON.stringify(a) === JSON.stringify(b) ? 'noop' : 'modified', ...emptyPageDiffFields };
  },
  snapshotFromContent: (_path: string, content: string) => ({ content }),
} as unknown as FileSerializer;

const fakeVersions = {} as unknown as VersionService;
const fakeFileVersions = {
  assignToRelease: () => {},
} as unknown as FileVersionService;
const fakeRawReader = {} as unknown as RawEntityReader;
const fakeTagsService = {} as unknown as TagsService;
const fakePagesService = {} as unknown as PagesService;

describe('ReleaseService — compare-with-current-state (0.1.122)', () => {
  let db: Database.Database;
  let cwd: string;
  let entitiesDir: string;
  let releases: ReleaseService;

  /**
   * A release service over the repository in `cwd`, with `rootIds` as its `pages` roots (dir = `<cwd>/<id>`).
   * `opts` swaps in a real version table and a pages service — what a restore needs.
   */
  function make(
    rootIds: string[],
    opts: { fileVersions?: FileVersionService; pagesService?: PagesService } = {},
  ): ReleaseService {
    const dirs = rootIds.map((id) => path.join(cwd, id));
    for (const d of dirs) fs.mkdirSync(d, { recursive: true });
    const service = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      opts.fileVersions ?? fakeFileVersions,
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      opts.pagesService ?? fakePagesService,
      // 0.2.101: `pagesKindRootIds` lost its `['pages']` default — the base
      // root's identifier is the project's to choose, so the scope is passed in.
      () => null,
      cwd,
      rootIds,
      dirs,
    );
    service.setEntityStore({
      root: entitiesDir,
      parseRelPath: (rel: string) => {
        const m = /^([^/]+)\/([^/]+)\.json$/.exec(rel);
        return m ? { type: m[1]!, slug: m[2]! } : null;
      },
    } as unknown as EntityStore);
    service.setReleaseFlagRootDirs([...dirs, entitiesDir]);
    const store = new ReleaseFileStore(cwd, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    store.ensureRoot();
    service.setReleaseStore(store);
    service.setGitService(new GitService(cwd, dirs));
    return service;
  }

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-unreleased-'));
    entitiesDir = path.join(cwd, '.claude4spec', 'entities');
    fs.mkdirSync(path.join(entitiesDir, 'endpoint'), { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 'test' }));
    releases = make(['pages']);
    commit('base');
  });

  afterEach(() => {
    db.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  function commit(message: string): void {
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '--allow-empty', '-m', message], { cwd });
  }

  /** Cuts a release and commits it with the work since the last commit — its marker. */
  function release(name: string, service: ReleaseService = releases): number {
    const id = service.createRelease({ name, description: `desc for ${name}` }, 'user').id;
    commit(name);
    return id;
  }

  /** An `endpoint` entity file; `null` deletes it. */
  function writeEntity(slug: string, data: Record<string, unknown> | null): void {
    const file = path.join(entitiesDir, 'endpoint', `${slug}.json`);
    if (data === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, JSON.stringify({ slug, ...data }));
  }

  /** A page file of the root `rootId`; `null` deletes it. */
  function writePage(rel: string, content: string | null, rootId = 'pages'): void {
    const file = path.join(cwd, rootId, rel);
    if (content === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, content);
  }

  describe('getWorkingTreeSnapshot', () => {
    it('is the working tree — committed and uncommitted edits, tracked and untracked files alike, read off disk', async () => {
      writeEntity('e1', { title: 'released' });
      writePage('a.md', 'released');
      release('v1');
      // 2.1.125: committed after the marker — still a file of the working tree.
      writePage('c.md', 'committed after v1');
      commit('terminal commit');
      writeEntity('e1', { title: 'unreleased' });
      writePage('a.md', 'unreleased');
      writePage('b.md', 'untracked');

      const snap = await releases.getWorkingTreeSnapshot();

      expect(snap.release.name).toBe('current');
      expect(snap.entities).toEqual([
        { type: 'endpoint', slug: 'e1', op: 'create', data: { slug: 'e1', title: 'unreleased' } },
      ]);
      expect(snap.pages).toEqual([
        { path: 'a.md', op: 'create', data: { content: 'unreleased' } },
        { path: 'b.md', op: 'create', data: { content: 'untracked' } },
        { path: 'c.md', op: 'create', data: { content: 'committed after v1' } },
      ]);
    });

    it('a commit leaves it as it was — a commit changes no file of the working tree', async () => {
      writePage('a.md', 'released');
      release('v1');
      writePage('a.md', 'edited');
      writePage('b.md', 'new');
      const before = await releases.getWorkingTreeSnapshot();
      commit('terminal commit');

      const after = await releases.getWorkingTreeSnapshot();
      expect(after.entities).toEqual(before.entities);
      expect(after.pages).toEqual(before.pages);
      expect(after.pages.map((p) => p.path)).toEqual(['a.md', 'b.md']);
    });

    it('an entity deleted in the working tree is absent', async () => {
      writeEntity('e1', { title: 'v1 state' });
      release('v1');
      writeEntity('e1', null);

      expect((await releases.getWorkingTreeSnapshot()).entities).toEqual([]);
    });
  });

  describe('getUnreleasedDiff', () => {
    it('diffs a release against the live unreleased state, from = the release meta, to = current', async () => {
      writeEntity('e1', { title: 'released' });
      writePage('a.md', 'released');
      const relId = release('v1');
      writeEntity('e1', { title: 'unreleased edit' });
      writePage('b.md', 'new unreleased page');

      const delta = await releases.getUnreleasedDiff(relId);

      expect(delta.from).toEqual({ id: relId, name: 'v1' });
      expect(delta.to).toEqual({ id: 0, name: 'current' });
      expect(delta.entities).toEqual([
        expect.objectContaining({ type: 'endpoint', slug: 'e1', op: 'updated' }),
      ]);
      const pageOps = new Map(delta.pages.map((p) => [p.path, p.op]));
      expect(pageOps.get('b.md')).toBe('created');
      expect(pageOps.has('a.md')).toBe(false); // unchanged since the release
    });

    it('returns an empty delta when the release already matches the current state', async () => {
      writeEntity('e1', { title: 'stable' });
      const relId = release('v1');

      const delta = await releases.getUnreleasedDiff(relId);

      expect(delta.entities).toEqual([]);
      expect(delta.pages).toEqual([]);
    });

    it('work committed after the latest release without a marker is not in it — it is unreleased, with the uncommitted rest', async () => {
      writePage('a.md', 'released');
      const relId = release('v1');
      writePage('a.md', 'committed from a terminal');
      commit('terminal commit');
      writePage('c.md', 'uncommitted');

      const delta = await releases.getUnreleasedDiff(relId);
      expect(delta.pages.map((p) => [p.path, p.op])).toEqual([
        ['a.md', 'modified'],
        ['c.md', 'created'],
      ]);
    });

    it('from an older release the diff covers every later release plus the working tree', async () => {
      writePage('a.md', 'v1');
      const v1 = release('v1');
      writePage('a.md', 'v2');
      release('v2');
      writePage('b.md', 'uncommitted');

      const delta = await releases.getUnreleasedDiff(v1);
      expect(delta.pages.map((p) => [p.path, p.op]).sort()).toEqual([
        ['a.md', 'modified'],
        ['b.md', 'created'],
      ]);
    });

    it('from = null diffs the empty tree against current (every element appears as created)', async () => {
      writeEntity('e1', { title: 'only unreleased state' });

      const delta = await releases.getUnreleasedDiff(null);

      expect(delta.from).toBeNull();
      expect(delta.to).toEqual({ id: 0, name: 'current' });
      expect(delta.entities).toEqual([
        expect.objectContaining({ type: 'endpoint', slug: 'e1', op: 'created' }),
      ]);
    });

    it('throws RELEASE_NOT_FOUND for an unresolvable `from` release id', async () => {
      await expect(releases.getUnreleasedDiff(9999)).rejects.toMatchObject({
        code: 'RELEASE_NOT_FOUND',
      });
    });

    it('[section:phk61eqo] a release without a commit-marker has no diff — RELEASE_CONTENT_UNAVAILABLE, no fallback', async () => {
      const relId = releases.createRelease({ name: 'v1', description: 'never committed' }, 'user').id;
      await expect(releases.getUnreleasedDiff(relId)).rejects.toMatchObject({
        code: 'RELEASE_CONTENT_UNAVAILABLE',
        message: expect.stringContaining("'v1'"),
      });
    });
  });

  /**
   * 0.2.102 — the `paths` filter: membership of the pair (rootId, path) in the
   * filter, and `rootId` on every page entry. Run through the real tool so the
   * validation, the engine and the projection meet. 2.1.111: over git.
   */
  describe('release_diff `paths`', () => {
    function diffTool(service: ReleaseService) {
      const server = createReleaseToolsServer({
        releaseService: service,
        gitService: {} as GitService,
        ws: { broadcast: () => {} } as unknown as WsEmitter,
        // 2.1.8: the PAGE roots of the registry — every one of them releasable.
        roots: () => [{ id: 'pages' }, { id: 'plugins' }],
      });
      const tool = server.tools.find((t) => t.name === 'release_diff')!;
      return async (args: Record<string, unknown>) => {
        const res = (await tool.handler(args, {} as never)) as {
          isError?: boolean;
          content: Array<{ text: string }>;
        };
        return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
      };
    }

    /** v1 → v2: `a.md` edited in both roots, `b.md` deleted, `same.md` untouched. */
    function seed(): ReleaseService {
      const service = make(['pages', 'plugins']);
      writePage('a.md', 'a1');
      writePage('a.md', 'pa1', 'plugins');
      writePage('b.md', 'b1');
      writePage('same.md', 's');
      release('v1', service);
      writePage('a.md', 'a2');
      writePage('a.md', 'pa2', 'plugins');
      writePage('b.md', null);
      release('v2', service);
      return service;
    }

    it('[ac:ac-release-diff-z-filtrem-paths-zawieraj] one full key returns exactly that one page', async () => {
      const call = diffTool(seed());
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['plugins/a.md'] });
      expect(res.isError).toBe(false);
      // `a.md` changed in BOTH roots; only the addressed root's page comes back.
      expect(res.body.pages.map((p: any) => [p.rootId, p.path, p.op])).toEqual([['plugins', 'a.md', 'update']]);
      expect(res.body.total.pages).toBe(1);
    });

    it('[ac:ac-release-diff-z-filtrem-paths-wskazuja] an unchanged page yields an empty pages[] and total.pages 0, not an error', async () => {
      const call = diffTool(seed());
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['pages/same.md'] });
      expect(res.isError).toBe(false);
      expect(res.body.pages).toEqual([]);
      expect(res.body.total.pages).toBe(0);
      // A well-formed key absent on both sides is the same answer.
      const absent = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['pages/never.md'] });
      expect(absent.isError).toBe(false);
      expect(absent.body.total.pages).toBe(0);
    });

    it('a page deleted between the releases is still addressable — op delete', async () => {
      const call = diffTool(seed());
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['pages/b.md'], summaryOnly: true });
      expect(res.body.pages).toEqual([expect.objectContaining({ rootId: 'pages', path: 'b.md', op: 'delete' })]);
      // 2.1.5 — one path: the light row carries the section map, and `total.sections` is set.
      expect(res.body.pages[0]).toHaveProperty('sectionMap');
      expect(res.body.total).toHaveProperty('sections');
    });

    it('[ac:ac-kazdy-wpis-pages-w-zwrotce-release-di] every page entry carries rootId, heavy and summaryOnly alike', async () => {
      const call = diffTool(seed());
      const light = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', summaryOnly: true });
      const heavy = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', limit: 50 });
      for (const res of [light, heavy]) {
        const keys = (res.body.pages as any[]).map((p) => `${p.rootId}/${p.path}`).sort();
        expect(keys).toEqual(['pages/a.md', 'pages/b.md', 'plugins/a.md']);
      }
    });

    it('`paths` narrows pages only — the entities dimension is untouched', async () => {
      const service = make(['pages', 'plugins']);
      writeEntity('e1', { title: 'x' });
      writePage('a.md', 'a1');
      release('v1', service);
      writeEntity('e1', { title: 'y' });
      writePage('a.md', 'a2');
      release('v2', service);
      const call = diffTool(service);
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', paths: ['pages/a.md'], summaryOnly: true });
      expect(res.body.entities).toContainEqual(expect.objectContaining({ slug: 'e1', op: 'update' }));
    });

    it('2.1.8: refuses a system root id in `roots` instead of silently skipping it, listing the page roots', async () => {
      const call = diffTool(seed());
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'v2', roots: ['plans'] });
      expect(res.isError).toBe(true);
      expect(res.body.code).toBe('INVALID_ROOTS_FILTER');
      expect(res.body.error).toContain("'plans' is not a page root");
      expect(res.body.hint).toBe('page roots: [pages, plugins]');
    });
  });

  describe('release_diff over MCP, against the live state', () => {
    function releaseDiffTool() {
      const server = createReleaseToolsServer({
        releaseService: releases,
        gitService: {} as GitService,
        ws: { broadcast: () => {} } as unknown as WsEmitter,
        roots: () => [{ id: 'pages' }],
      });
      const tool = server.tools.find((t) => t.name === 'release_diff')!;
      return async (args: Record<string, unknown>) => {
        const res = (await tool.handler(args, {} as never)) as {
          isError?: boolean;
          content: Array<{ text: string }>;
        };
        return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
      };
    }

    it('projects the unreleased delta into the same envelope, with to.id null', async () => {
      writeEntity('kept', { title: 'released' });
      writeEntity('gone', { title: 'doomed' });
      const relId = release('v1');
      writeEntity('kept', { title: 'edited' });
      // Deleted AFTER the release: present in snapshot(from), absent from current.
      writeEntity('gone', null);
      writePage('b.md', 'new');

      const call = releaseDiffTool();
      const res = await call({ fromReleaseName: 'v1', toReleaseName: 'current', summaryOnly: true });

      expect(res.isError).toBe(false);
      expect(res.body.from).toEqual({ id: relId, name: 'v1' });
      // The single signal that this after side is not frozen.
      expect(res.body.to).toEqual({ id: null, name: 'current' });

      const entities = res.body.entities as Array<Record<string, unknown>>;
      expect(entities).toContainEqual(expect.objectContaining({ slug: 'kept', op: 'update' }));
      // The deletion the current branch must not lose.
      expect(entities).toContainEqual(expect.objectContaining({ slug: 'gone', op: 'delete' }));
      expect(res.body.pages).toContainEqual(expect.objectContaining({ rootId: 'pages', path: 'b.md', op: 'create' }));
    });

    it('a real release NAMED current does not shadow the literal', async () => {
      // `createRelease` refuses this name; a row can still arrive by other paths
      // (the indexer, a hand-written file), and the resolution order is what makes
      // that harmless. It sits earlier on the axis, so v1 stays the latest.
      db.prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run('current', 'current', 'legacy', 'user', '2000-01-01T00:00:00.000Z');
      writeEntity('e1', { title: 'released' });
      release('v1');
      writeEntity('e1', { title: 'live' });

      const res = await releaseDiffTool()({ fromReleaseName: 'v1', toReleaseName: 'current', summaryOnly: true });

      expect(res.body.to).toEqual({ id: null, name: 'current' });
      expect(res.body.entities).toContainEqual(expect.objectContaining({ slug: 'e1', op: 'update' }));
    });

    it('refuses from:null with to:"current" as INVALID_DIFF_RANGE', async () => {
      writeEntity('e1', { title: 'live only' });
      const res = await releaseDiffTool()({ fromReleaseName: null, toReleaseName: 'current' });
      expect(res.isError).toBe(true);
      expect(res.body.code).toBe('INVALID_DIFF_RANGE');
    });

    it('[ac:ac-release-diff-dla-wydania-ktorego-plik] a release whose file is not committed answers RELEASE_CONTENT_UNAVAILABLE', async () => {
      releases.createRelease({ name: 'v1', description: 'uncommitted' }, 'user');
      const res = await releaseDiffTool()({ fromReleaseName: 'v1', toReleaseName: 'current' });
      expect(res.isError).toBe(true);
      expect(res.body.code).toBe('RELEASE_CONTENT_UNAVAILABLE');
    });
  });

  /**
   * 2.1.45 (M17 L2 zbc9jdnr) — the unreleased counter is the size of the LIGHT
   * delta newest release → `current`, read through the very route the client's
   * shared counter query calls (`view=operation&summaryOnly=true`) and summed
   * by the same function (`unreleasedCountOf`). A diff result, never a count of
   * versions.
   */
  describe('unreleased counter — light delta newest release → current (2.1.45)', () => {
    async function counter(latest: string) {
      const app = express().use(express.json()).use('/api/releases', releasesRouter(releases)).use(errorHandler);
      const res = await request(app).get(
        `/api/releases/${encodeURIComponent(latest)}/diff/current?view=operation&summaryOnly=true`,
      );
      expect(res.status).toBe(200);
      const data = res.body.data as {
        total: { entities?: number; pages?: number };
        entities: Array<Record<string, unknown>>;
        pages: Array<Record<string, unknown>>;
      };
      return { count: unreleasedCountOf(data.total), data };
    }

    it('[ac:ac-licznik-niezreleasowanych-zmian-rowna] the counter equals changed entities + changed pages of the light release_diff newest release → current', async () => {
      writeEntity('e1', { title: 'a' });
      writeEntity('e2', { title: 'untouched' });
      writeEntity('e3', { title: 'doomed' });
      writePage('a.md', 'a');
      writePage('same.md', 's');
      release('v1');
      // The NEWEST release on the axis is v2 — the counter is measured against it.
      writeEntity('e1', { title: 'a in v2' });
      release('v2');
      // Unreleased work: an edit, a deletion, a new entity, a page edit, a new page.
      writeEntity('e1', { title: 'a after v2' });
      writeEntity('e3', null);
      writeEntity('e4', { title: 'new' });
      writePage('a.md', 'a edited');
      writePage('new.md', 'new page');

      const { count, data } = await counter('v2');

      // 2.1.121: the default `include` carries `files` — none here (no file-branch root).
      expect(data.total).toEqual({ entities: 3, pages: 2, files: 0 });
      expect(count).toBe(5);
      // The light map is complete (windows ignored), so the counter is exactly its rows.
      expect(data.entities.map((e) => [e.slug, e.op]).sort()).toEqual([
        ['e1', 'update'],
        ['e3', 'delete'],
        ['e4', 'create'],
      ]);
      expect(data.pages.map((p) => `${p.rootId}/${p.path}`).sort()).toEqual(['pages/a.md', 'pages/new.md']);
      expect(count).toBe(data.entities.length + data.pages.length);
    });

    it('[ac:ac-trzy-kolejne-edycje-jednej-encji-po-o] three successive edits of one entity after the last release give an unreleased counter of 1', async () => {
      writeEntity('e1', { title: 'released' });
      release('v1');
      for (const title of ['edit 1', 'edit 2', 'edit 3']) writeEntity('e1', { title });

      const { count, data } = await counter('v1');

      // Three edits are ONE change of one element.
      expect(count).toBe(1);
      expect(data.entities).toEqual([expect.objectContaining({ slug: 'e1', op: 'update' })]);
    });

    it('[ac:ac-zmiana-cofnieta-do-stanu-z-najnowszeg] a change reverted to the state of the newest release gives an unreleased counter of 0', async () => {
      writeEntity('e1', { title: 'released' });
      writePage('a.md', 'released');
      release('v1');
      // Edited, then put back to exactly what v1 holds — entity and page alike.
      writeEntity('e1', { title: 'changed' });
      writePage('a.md', 'changed');
      writeEntity('e1', { title: 'released' });
      writePage('a.md', 'released');

      const { count, data } = await counter('v1');

      expect(count).toBe(0);
      expect(data.total).toEqual({ entities: 0, pages: 0, files: 0 });
      expect(data.entities).toEqual([]);
      expect(data.pages).toEqual([]);
    });

    it('[ac:ac-licznik-niezreleasowanych-zmian-ma-te] a terminal commit of the work since the newest release leaves the counter as it was', async () => {
      writeEntity('e1', { title: 'released' });
      writePage('a.md', 'released');
      release('v1');
      writeEntity('e1', { title: 'edited' });
      writePage('b.md', 'new');
      const before = await counter('v1');
      expect(before.count).toBe(2);

      commit('terminal commit');

      const after = await counter('v1');
      expect(after.count).toBe(before.count);
      expect(after.data.entities).toEqual(before.data.entities);
      expect(after.data.pages).toEqual(before.data.pages);
    });

    it('[ac:ac-zmiana-nazwy-najnowszego-wydania-nie] renaming the newest release and editing its description leave the counter as it was — a modified release file is no delta content', async () => {
      writeEntity('e1', { title: 'released' });
      writePage('a.md', 'released');
      release('v1.0');
      writeEntity('e1', { title: 'edited' });
      writePage('b.md', 'new');
      const before = await counter('v1.0');
      expect(before.count).toBe(2);

      // Both names derive the slug `v1-0`: the release file is rewritten in
      // place — a modification of an existing release file — and keeps its marker.
      await releases.updateRelease({ releaseName: 'v1.0', name: 'v1-0', description: 'renamed and redescribed' });
      const releaseFile = '.claude4spec/releases/v1-0.json';
      expect(execFileSync('git', ['status', '--porcelain', '--', releaseFile], { cwd, encoding: 'utf8' })).toContain(
        'v1-0.json',
      );

      const afterRename = await counter('v1-0');
      expect(afterRename.count).toBe(before.count);
      expect(afterRename.data.entities).toEqual(before.data.entities);
      expect(afterRename.data.pages).toEqual(before.data.pages);

      // Committed together with the work: neither the commit nor the edited
      // release file moves the counter.
      commit('rename v1.0');
      expect((await counter('v1-0')).count).toBe(before.count);
    });
  });

  /**
   * 2.1.125 (M17 `1f607ym1`, `7chaquq9`, `0v4jn7hz`): a restore writes the
   * page's file — a change of the working tree — so it is a change of `current`
   * against the newest release.
   */
  describe('restore of a page is a change of current (2.1.125)', () => {
    it('[ac:ac-restore-decyzja-7-tworzy-zmiany-w-current] after restoring a page from a release where its content differs from the newest one, release_diff(newest, current) carries the restored page as a change', async () => {
      const pagesDir = path.join(cwd, 'pages');
      const serializer = {
        ...(fakeFileSerializer as unknown as Record<string, unknown>),
        snapshot: async (rel: string) => ({ content: fs.readFileSync(path.join(pagesDir, rel), 'utf8') }),
      } as unknown as FileSerializer;
      const fileVersions = new FileVersionService(db, serializer);
      const pagesService = {
        rootId: 'pages',
        root: pagesDir,
        records: null,
        exists: async (rel: string) => fs.existsSync(path.join(pagesDir, rel)),
      } as unknown as PagesService;
      const service = make(['pages'], { fileVersions, pagesService });
      const writeVersioned = async (content: string, op: 'create' | 'update') => {
        writePage('a.md', content);
        await fileVersions.recordVersion('a.md', op, 'user', undefined, undefined, 'pages');
      };

      await writeVersioned('# A as in v1', 'create');
      const v1 = release('v1', service);
      await writeVersioned('# A as in v2', 'update');
      const v2 = release('v2', service);
      expect((await service.getUnreleasedDiff(v2)).pages).toEqual([]);

      const restored = await service.restorePage({ path: 'a.md', releaseId: v1 });
      expect(restored.op).toBe('updated');
      expect(fs.readFileSync(path.join(pagesDir, 'a.md'), 'utf8')).toBe('# A as in v1');

      const server = createReleaseToolsServer({
        releaseService: service,
        gitService: {} as GitService,
        ws: { broadcast: () => {} } as unknown as WsEmitter,
        roots: () => [{ id: 'pages' }],
      });
      const tool = server.tools.find((t) => t.name === 'release_diff')!;
      const res = (await tool.handler({ fromReleaseName: 'v2', toReleaseName: 'current', limit: 50 }, {} as never)) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(res.isError === true).toBe(false);
      const body = JSON.parse(res.content[0]!.text) as { pages: Array<Record<string, unknown>> };
      expect(body.pages).toEqual([expect.objectContaining({ rootId: 'pages', path: 'a.md', op: 'update' })]);
      // The right side of that change is the restored content, read off the working tree.
      const current = await service.getWorkingTreeSnapshot();
      expect(current.pages).toEqual([{ path: 'a.md', op: 'create', data: { content: '# A as in v1' } }]);
    });

    it('[ac:ac-restore-decyzja-7-niezmieniony-resto] restoring a page from a release where its content equals the newest one is a noop and leaves release_diff(newest, current) without that page', async () => {
      const pagesDir = path.join(cwd, 'pages');
      const serializer = {
        ...(fakeFileSerializer as unknown as Record<string, unknown>),
        snapshot: async (rel: string) => ({ content: fs.readFileSync(path.join(pagesDir, rel), 'utf8') }),
      } as unknown as FileSerializer;
      const fileVersions = new FileVersionService(db, serializer);
      const pagesService = {
        rootId: 'pages',
        root: pagesDir,
        records: null,
        exists: async (rel: string) => fs.existsSync(path.join(pagesDir, rel)),
      } as unknown as PagesService;
      const service = make(['pages'], { fileVersions, pagesService });

      writePage('a.md', '# A same in v1 and v2');
      await fileVersions.recordVersion('a.md', 'create', 'user', undefined, undefined, 'pages');
      const v1 = release('v1', service);
      writeEntity('e1', { title: 'only v2 moves' });
      const v2 = release('v2', service);

      const restored = await service.restorePage({ path: 'a.md', releaseId: v1 });
      expect(restored.op).toBe('noop');
      expect(fs.readFileSync(path.join(pagesDir, 'a.md'), 'utf8')).toBe('# A same in v1 and v2');

      const server = createReleaseToolsServer({
        releaseService: service,
        gitService: {} as GitService,
        ws: { broadcast: () => {} } as unknown as WsEmitter,
        roots: () => [{ id: 'pages' }],
      });
      const tool = server.tools.find((t) => t.name === 'release_diff')!;
      const res = (await tool.handler({ fromReleaseName: 'v2', toReleaseName: 'current', limit: 50 }, {} as never)) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(res.isError === true).toBe(false);
      const body = JSON.parse(res.content[0]!.text) as { pages: Array<Record<string, unknown>> };
      expect(body.pages).toEqual([]);
      expect((await service.getUnreleasedDiff(v2)).pages).toEqual([]);
    });
  });

  /**
   * 2.1.125 (M17 `0v4jn7hz`): `current` is the working tree against the newest
   * release's marker — work committed after the marker is still in it.
   */
  describe('release_diff(newest, current) after a terminal commit (2.1.125)', () => {
    it('[ac:ac-release-diff-najnowszy-current-obejmu] a page change committed after the newest release\'s marker is in release_diff(newest, current)', async () => {
      writePage('a.md', 'released');
      release('v1');
      writePage('a.md', 'edited after v1');
      commit('terminal commit');

      const server = createReleaseToolsServer({
        releaseService: releases,
        gitService: {} as GitService,
        ws: { broadcast: () => {} } as unknown as WsEmitter,
        roots: () => [{ id: 'pages' }],
      });
      const tool = server.tools.find((t) => t.name === 'release_diff')!;
      const res = (await tool.handler({ fromReleaseName: 'v1', toReleaseName: 'current', limit: 50 }, {} as never)) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(res.isError === true).toBe(false);
      const body = JSON.parse(res.content[0]!.text) as { to: unknown; pages: Array<Record<string, unknown>> };
      expect(body.to).toEqual({ id: null, name: 'current' });
      expect(body.pages).toEqual([expect.objectContaining({ rootId: 'pages', path: 'a.md', op: 'update' })]);
    });
  });

  describe('reserved release name', () => {
    it('createRelease rejects the name "current" with RELEASE_NAME_RESERVED', () => {
      expect(() => releases.createRelease({ name: 'current', description: 'x' }, 'user')).toThrow(
        expect.objectContaining({ code: 'RELEASE_NAME_RESERVED' }),
      );
    });

    it('updateRelease rejects renaming the latest release to "current"', async () => {
      releases.createRelease({ name: 'v1', description: 'first' }, 'user');
      await expect(releases.updateRelease({ releaseName: 'v1', name: 'current' })).rejects.toMatchObject({
        code: 'RELEASE_NAME_RESERVED',
      });
    });

    it('[ac:ac-createrelease-name-zapisuje-w-spec-re] createRelease stores the name after trim', () => {
      const created = releases.createRelease({ name: '  v2.0  ', description: 'x' }, 'user');
      expect(created.name).toBe('v2.0');
      expect(db.prepare(`SELECT name FROM spec_release WHERE name = 'v2.0'`).get()).toEqual({ name: 'v2.0' });
    });

    it('a padded "current" is still reserved — the check runs on the trimmed name', () => {
      expect(() => releases.createRelease({ name: ' current ', description: 'x' }, 'user')).toThrow(
        expect.objectContaining({ code: 'RELEASE_NAME_RESERVED' }),
      );
    });

    it('a padded duplicate is a NAME conflict; a case variant passes the name check and stops at the slug', () => {
      releases.createRelease({ name: 'v0.3', description: 'x' }, 'user');
      expect(() => releases.createRelease({ name: 'v0.3 ', description: 'y' }, 'user')).toThrow(
        expect.objectContaining({ code: 'RELEASE_NAME_CONFLICT' }),
      );
      // Name equality is case-sensitive (no COLLATE NOCASE), so this is not a
      // name conflict — but both names derive the slug `v0-3`, and the slug
      // check refuses it. Two releases differing only in case are unreachable.
      expect(() => releases.createRelease({ name: 'V0.3', description: 'z' }, 'user')).toThrow(
        expect.objectContaining({ code: 'RELEASE_SLUG_CONFLICT' }),
      );
    });

    it('updateRelease trims the new name the same way', async () => {
      releases.createRelease({ name: 'v1', description: 'first' }, 'user');
      const updated = await releases.updateRelease({ releaseName: 'v1', name: '  v1.1 ' });
      expect(updated.name).toBe('v1.1');
      await expect(releases.updateRelease({ releaseName: 'v1.1', name: ' current' })).rejects.toMatchObject({
        code: 'RELEASE_NAME_RESERVED',
      });
    });

    it('still rejects an empty name before checking the reserved name (unchanged precedence)', () => {
      expect(() => releases.createRelease({ name: '', description: 'x' }, 'user')).toThrow(
        expect.objectContaining({ code: 'VALIDATION' }),
      );
    });

    it('[2.1.11] a literal in place of the name is RELEASE_NOT_FOUND — even when a legacy row still carries it', async () => {
      // createRelease blocks new 'current' releases, but legacy/pre-migration
      // data (or a release-identity file synced before the indexer guard
      // existed) could already hold that name — insert directly to simulate it.
      // Literals name STATES, not releases (2.1.11), so the row is not
      // addressable by them; the lookup fails before RELEASE_FROZEN.
      db.prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
        .run('current', 'current', 'legacy', 'user');

      await expect(
        releases.updateRelease({ releaseName: 'current', name: 'current', description: 'new desc' }),
      ).rejects.toMatchObject({ code: 'RELEASE_NOT_FOUND' });
      expect(() => releases.getRelease('current')).toThrow(expect.objectContaining({ code: 'RELEASE_NOT_FOUND' }));
    });

    it('[2.1.11] a digit string is a name, never an id', async () => {
      const first = releases.createRelease({ name: 'v1', description: 'first' }, 'user');
      const twelve = releases.createRelease({ name: '12', description: 'named twelve' }, 'user');
      expect(releases.getRelease('12').id).toBe(twelve.id);
      // `first.id` written as a string is NOT the release `v1`.
      expect(() => releases.getRelease(String(first.id))).toThrow(expect.objectContaining({ code: 'RELEASE_NOT_FOUND' }));
      expect(releases.resolveReleaseId('12')).toBe(twelve.id);
    });

    it('[2.1.11] updateRelease resolves the name before RELEASE_FROZEN', async () => {
      releases.createRelease({ name: 'v1', description: 'first' }, 'user');
      releases.createRelease({ name: 'v2', description: 'second' }, 'user');
      await expect(releases.updateRelease({ releaseName: 'nope', description: 'x' })).rejects.toMatchObject({
        code: 'RELEASE_NOT_FOUND',
      });
      await expect(releases.updateRelease({ releaseName: 'v1', description: 'x' })).rejects.toMatchObject({
        code: 'RELEASE_FROZEN',
      });
    });

    it.each(['initial', 'null'])('[2.1.11] create and rename refuse the reserved literal %s', async (literal) => {
      expect(() => releases.createRelease({ name: literal, description: 'x' }, 'user')).toThrow(
        expect.objectContaining({ code: 'RELEASE_NAME_RESERVED' }),
      );
      releases.createRelease({ name: 'v1', description: 'first' }, 'user');
      await expect(releases.updateRelease({ releaseName: 'v1', name: literal })).rejects.toMatchObject({
        code: 'RELEASE_NAME_RESERVED',
      });
    });

    it('updateRelease still rejects an ACTUAL rename to "current"', async () => {
      releases.createRelease({ name: 'v1', description: 'first' }, 'user');
      await expect(
        releases.updateRelease({ releaseName: 'v1', name: 'current', description: 'x' }),
      ).rejects.toMatchObject({ code: 'RELEASE_NAME_RESERVED' });
    });
  });
  /**
   * 2.1.11 — through the MCP tools, a release is addressed by its NAME alone:
   * `releaseName` (show/update) and `fromReleaseName`/`toReleaseName` (diff).
   */
  describe('release tools addressed by name (2.1.11)', () => {
    function tools() {
      const server = createReleaseToolsServer({
        releaseService: releases,
        gitService: {} as GitService,
        ws: { broadcast: () => {} } as unknown as WsEmitter,
        roots: () => [{ id: 'pages' }],
      });
      const byName = (name: string) => server.tools.find((t) => t.name === name)!;
      const call = async (name: string, args: Record<string, unknown>) => {
        const res = (await byName(name).handler(args, {} as never)) as {
          isError?: boolean;
          content: Array<{ text: string }>;
        };
        return { isError: res.isError === true, body: JSON.parse(res.content[0]!.text) as any };
      };
      const schema = (name: string) => z.object(byName(name).inputSchema as z.ZodRawShape);
      return { call, schema };
    }

    it('a number in releaseName is refused by the input schema of release_show and release_update', () => {
      const { schema } = tools();
      expect(schema('release_show').safeParse({ releaseName: 12 }).success).toBe(false);
      expect(schema('release_update').safeParse({ releaseName: 12 }).success).toBe(false);
      expect(schema('release_diff').safeParse({ fromReleaseName: 1, toReleaseName: 'v1' }).success).toBe(false);
      expect(schema('release_diff').safeParse({ fromReleaseName: null, toReleaseName: 2 }).success).toBe(false);
      expect(schema('release_show').safeParse({ releaseName: 'v1' }).success).toBe(true);
    });

    it('release_show({ releaseName: "initial" }) and release_update({ releaseName: "current" }) → RELEASE_NOT_FOUND', async () => {
      releases.createRelease({ name: 'v1', description: 'first' }, 'user');
      const { call } = tools();
      const show = await call('release_show', { releaseName: 'initial' });
      expect(show.isError).toBe(true);
      expect(show.body.code).toBe('RELEASE_NOT_FOUND');
      const update = await call('release_update', { releaseName: 'current', description: 'x' });
      expect(update.isError).toBe(true);
      expect(update.body.code).toBe('RELEASE_NOT_FOUND');
    });

    it('[2.1.23] a release that carries a reserved name is listed but unaddressable by release_show / release_update', async () => {
      const insert = db.prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`);
      for (const name of ['initial', 'null', 'current']) insert.run(name, name, 'carried over', 'user');
      const { call } = tools();
      const list = await call('release_list', {});
      expect(list.isError).toBeFalsy();
      expect(JSON.stringify(list.body)).toContain('"initial"');
      for (const releaseName of ['initial', 'null']) {
        const show = await call('release_show', { releaseName });
        expect(show.body.code).toBe('RELEASE_NOT_FOUND');
      }
      const update = await call('release_update', { releaseName: 'current', description: 'x' });
      expect(update.body.code).toBe('RELEASE_NOT_FOUND');
    });

    it.each(['initial', 'null'])('release_create / release_update refuse the name %s with RELEASE_NAME_RESERVED', async (literal) => {
      const { call } = tools();
      const create = await call('release_create', { name: literal, description: 'x' });
      expect(create.isError).toBe(true);
      expect(create.body.code).toBe('RELEASE_NAME_RESERVED');
      releases.createRelease({ name: 'v1', description: 'first' }, 'user');
      const rename = await call('release_update', { releaseName: 'v1', name: literal });
      expect(rename.isError).toBe(true);
      expect(rename.body.code).toBe('RELEASE_NAME_RESERVED');
    });

    it('toReleaseName: "12" resolves the release NAMED 12, not the release with id 12', async () => {
      const v1 = release('v1');
      const twelve = release('12');
      const { call } = tools();
      const res = await call('release_diff', { fromReleaseName: 'v1', toReleaseName: '12', summaryOnly: true });
      expect(res.isError).toBe(false);
      expect(res.body.to).toMatchObject({ id: twelve, name: '12' });
      // The id of v1, written as a name, names no release.
      const byId = await call('release_show', { releaseName: String(v1) });
      expect(byId.isError).toBe(true);
      expect(byId.body.code).toBe('RELEASE_NOT_FOUND');
    });

    it('release_show answers by name', async () => {
      release('v1');
      const { call } = tools();
      const res = await call('release_show', { releaseName: 'v1' });
      expect(res.isError).toBe(false);
      expect(res.body.release.name).toBe('v1');
    });

    it('[ac:ac-release-show-dla-wydania-ktorego-plik] release_show on a release whose file is not committed → RELEASE_CONTENT_UNAVAILABLE', async () => {
      releases.createRelease({ name: 'v1', description: 'uncommitted' }, 'user');
      const { call } = tools();
      const res = await call('release_show', { releaseName: 'v1' });
      expect(res.isError).toBe(true);
      expect(res.body.code).toBe('RELEASE_CONTENT_UNAVAILABLE');
    });
  });
});

/**
 * 2.1.8: every `pages` root is releasable — the release scope is the registry's
 * `release`-flagged roots, built from `config.json` exactly as project-context does.
 * A legacy `releasable: false` on a root entry is an unknown field with no effect.
 */
describe('ReleaseService — legacy `releasable: false` in config.json (2.1.8)', () => {
  let cwd: string;
  let db: Database.Database;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-legacy-releasable-'));
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({
        $schemaVersion: 4,
        name: 'legacy',
        roots: [
          { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
          { id: 'notes', name: 'Notes', dir: 'notes', kind: 'pages', builtin: false, releasable: false },
        ],
      }),
    );
    db = new Database(':memory:');
    runMigrations(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it("[ac:ac-korzen-uzytkownika-z-releasable-false-w] assigns the pages of a root whose config entry carries `releasable: false` to the new release", () => {
    const registry = new RootRegistry(readConfig(cwd).roots);
    // The page track's release set is the roots of KIND `pages` (as `buildProjectContext`
    // wires it); the `release` flag also covers `entities`, released on its own track.
    const releaseRootIds = registry.pages().map((r) => r.id);
    expect(releaseRootIds).toEqual(['pages', 'notes']);
    expect(registry.withFlag('release').map((r) => r.id)).toEqual(['pages', 'notes', 'entities']);

    const insert = db.prepare(
      `INSERT INTO file_version (path, version, data, serializer_version, op, release_id, changed_by, rootId)
       VALUES (?, 1, '{}', 'v1', 'create', NULL, 'user', ?)`,
    );
    insert.run('a.md', 'pages');
    insert.run('n.md', 'notes');
    // An artifact marker (system root) — never released through the page track.
    insert.run('b.md', 'briefs');

    const service = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      new FileVersionService(db, fakeFileSerializer),
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      fakePagesService,
      () => null,
      cwd,
      releaseRootIds,
    );
    const rel = service.createRelease({ name: 'v1', description: 'first' }, 'user');

    const rows = db
      .prepare(`SELECT rootId, path, release_id FROM file_version ORDER BY rootId, path`)
      .all() as Array<{ rootId: string; path: string; release_id: number | null }>;
    expect(rows).toEqual([
      { rootId: 'briefs', path: 'b.md', release_id: null },
      { rootId: 'notes', path: 'n.md', release_id: rel.id },
      { rootId: 'pages', path: 'a.md', release_id: rel.id },
    ]);
  });
});
