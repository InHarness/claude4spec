import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from '../services/release.js';
import { releasesRouter } from './releases.js';
import { gitRouter } from './git.js';
import { GitService } from '../services/git.js';
import { errorHandler } from './errors.js';
import { releaseDiffOperation, releaseListOperation, releaseShowOperation } from '../services/release-operations.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { FileSerializer } from '../services/file-serializer.js';
import type { VersionService } from '../services/versions.js';
import type { FileVersionService } from '../services/file-version.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from '../services/tags.js';
import type { PagesService } from '../services/pages.js';
import { ReleaseFileStore } from '../services/release-store.js';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
import { LEGACY_REASON, releaseRejectedRig } from '../../../tests/helpers/release-rejected-rig.js';

// 0.1.122: this route never has real entity/page rows to diff — it only
// exercises the `:to === 'current'` dispatch ahead of the name lookup
// (release.ts's diffing algorithm itself is covered by
// release-unreleased-diff.test.ts), so bare fakes suffice.
// 0.2.11: `buildSnapshot` iterates `listEntities()`. This suite exercises the
// page/git side, so an empty type list is the right fake — it just has to exist.
const fakeHost = { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost;
const fakeFileSerializer = { version: 'v1' } as unknown as FileSerializer;
const fakeVersions = {} as unknown as VersionService;
const fakeFileVersions = { assignToRelease: () => {} } as unknown as FileVersionService;
const fakeRawReader = {} as unknown as RawEntityReader;
const fakeTagsService = {} as unknown as TagsService;
const fakePagesService = {} as unknown as PagesService;

/**
 * 2.1.111 (M17 `yukdkiup`, `0v4jn7hz`): a release state — a snapshot or either
 * side of a diff — is read from git alone, so a route that reads one needs a
 * real repository. The page serializer fake diffs and snapshots page content
 * (`{ content }`) the way the two-state core calls it.
 */
const emptyPageDiffFields = {
  added_sections: [] as unknown[],
  removed_sections: [] as unknown[],
  modified_sections: [] as unknown[],
  moved_sections: [] as unknown[],
  frontmatter_diff: null,
  xml_refs_diff: null,
};
const gitPageSerializer = {
  version: 'v1',
  diff: (a: unknown, b: unknown, relPath: string, rootId: string) => {
    if (a == null && b == null) return { rootId, path: relPath, op: 'noop', ...emptyPageDiffFields };
    if (a == null) return { rootId, path: relPath, op: 'created', ...emptyPageDiffFields };
    if (b == null) return { rootId, path: relPath, op: 'deleted', ...emptyPageDiffFields };
    return { rootId, path: relPath, op: JSON.stringify(a) === JSON.stringify(b) ? 'noop' : 'modified', ...emptyPageDiffFields };
  },
  snapshotFromContent: (_relPath: string, content: string) => ({ content }),
} as unknown as FileSerializer;

interface GitRig {
  cwd: string;
  db: Database.Database;
  releases: ReleaseService;
  gitService: GitService;
  app: express.Express;
  git: (...args: string[]) => string;
  close: () => void;
}

/**
 * A project in a fresh repository (one `pages` root holding `a.md`, committed),
 * its release service wired as project-context wires it — the metadata store and
 * the GitService — and the router over both, so `POST /api/releases` commits
 * every release (its marker).
 */
function gitRig(prefix: string, roots?: () => ReadonlyArray<{ id: string }>): GitRig {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const git = (...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, '.claude4spec', 'config.json'),
    JSON.stringify({ $schemaVersion: 4, name: 'p', roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }] }),
  );
  const pagesDir = path.join(cwd, 'pages');
  fs.mkdirSync(pagesDir, { recursive: true });
  fs.writeFileSync(path.join(pagesDir, 'a.md'), '# a');
  git('add', '-A');
  git('commit', '-q', '-m', 'seed');
  const db = new Database(':memory:');
  runMigrations(db);
  const releases = new ReleaseService(
    db,
    fakeHost,
    fakeVersions,
    fakeFileVersions,
    gitPageSerializer,
    fakeRawReader,
    fakeTagsService,
    fakePagesService,
    () => null,
    cwd,
    ['pages'],
    [pagesDir],
  );
  const store = new ReleaseFileStore(cwd, '.claude4spec/releases', { suppress: () => {} });
  store.ensureRoot();
  releases.setReleaseStore(store);
  const gitService = new GitService(cwd, [pagesDir]);
  releases.setGitService(gitService);
  const app = express()
    .use(express.json())
    .use('/api/releases', releasesRouter(releases, undefined, gitService, roots))
    .use(errorHandler);
  return {
    cwd,
    db,
    releases,
    gitService,
    app,
    git,
    close: () => {
      db.close();
      fs.rmSync(cwd, { recursive: true, force: true });
    },
  };
}

describe('GET /api/releases/:from/diff/:to — "current" sentinel (0.1.122)', () => {
  let rig: GitRig;
  let app: express.Express;

  beforeEach(() => {
    // 2.1.125 (M17 `0v4jn7hz`): `current` is the working tree against the tree
    // of `:from`'s marker — committed and uncommitted changes alike — read from git.
    rig = gitRig('c4s-rel-current-');
    app = rig.app;
  });

  afterEach(() => {
    rig.close();
  });

  it('resolves :to=current BEFORE nameOrId lookup, returning 200 with to={id:0,name:"current"}', async () => {
    const create = await request(app).post('/api/releases').send({ name: 'v1', description: 'first' });
    expect(create.status).toBe(201);

    const res = await request(app).get('/api/releases/v1/diff/current');

    expect(res.status).toBe(200);
    expect(res.body.from).toEqual({ id: create.body.id, name: 'v1' });
    expect(res.body.to).toEqual({ id: 0, name: 'current' });
    expect(res.body.entities).toEqual([]);
    expect(res.body.pages).toEqual([]);
  });

  /** `[rootId, path, op]` of the raw delta's pages, sorted. */
  const pageOps = (body: { pages: Array<{ rootId?: string; path: string; op: string }> }) =>
    body.pages.map((p) => [p.rootId, p.path, p.op]).sort();

  it('[ac:ac-diff-current-literal-przed-resolucja-nazwy] with a release NAMED current on the axis, :to=current is still the delta to the working tree', async () => {
    // `createRelease` refuses the name; a legacy row can still carry it. It sits
    // earlier on the axis, so v1 stays the newest.
    rig.db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run('current', 'current', 'legacy', 'user', '2000-01-01T00:00:00.000Z');
    const create = await request(app).post('/api/releases').send({ name: 'v1', description: 'first' });
    expect(create.status).toBe(201);
    fs.writeFileSync(path.join(rig.cwd, 'pages', 'a.md'), '# a edited');

    const res = await request(app).get('/api/releases/v1/diff/current');

    expect(res.status).toBe(200);
    expect(res.body.to).toEqual({ id: 0, name: 'current' });
    expect(pageOps(res.body)).toEqual([['pages', 'a.md', 'modified']]);
  });

  it('[ac:ac-diff-current-obejmuje-zmiane-niezacommitowana] [ac:ac-diff-current-obejmuje-zmiane-zacommitowana] the delta covers a change committed after the :from marker and an uncommitted one', async () => {
    const create = await request(app).post('/api/releases').send({ name: 'v1', description: 'first' });
    expect(create.status).toBe(201);
    // Committed after v1's marker, with no release of its own.
    fs.writeFileSync(path.join(rig.cwd, 'pages', 'c.md'), '# c committed');
    rig.git('add', '-A');
    rig.git('commit', '-q', '-m', 'terminal commit');
    // Uncommitted.
    fs.writeFileSync(path.join(rig.cwd, 'pages', 'a.md'), '# a uncommitted');

    const res = await request(app).get('/api/releases/v1/diff/current');

    expect(res.status).toBe(200);
    expect(pageOps(res.body)).toEqual([
      ['pages', 'a.md', 'modified'],
      ['pages', 'c.md', 'created'],
    ]);
  });

  it('[ac:ac-diff-current-rowna-sie-getunreleaseddiff] the raw delta equals getUnreleasedDiff(:from), for the newest and an older :from alike', async () => {
    const v1 = await request(app).post('/api/releases').send({ name: 'v1', description: 'first' });
    expect(v1.status).toBe(201);
    fs.writeFileSync(path.join(rig.cwd, 'pages', 'b.md'), '# b in v2');
    const v2 = await request(app).post('/api/releases').send({ name: 'v2', description: 'second' });
    expect(v2.status).toBe(201);
    fs.writeFileSync(path.join(rig.cwd, 'pages', 'c.md'), '# c committed');
    rig.git('add', '-A');
    rig.git('commit', '-q', '-m', 'terminal commit');
    fs.writeFileSync(path.join(rig.cwd, 'pages', 'a.md'), '# a uncommitted');

    for (const [name, id] of [['v1', v1.body.id], ['v2', v2.body.id]] as const) {
      const res = await request(app).get(`/api/releases/${name}/diff/current`);
      expect(res.status).toBe(200);
      const direct = JSON.parse(JSON.stringify(await rig.releases.getUnreleasedDiff(id)));
      expect(res.body).toEqual(direct);
    }
    // One formula: the older :from also carries what v2 released.
    const older = await request(app).get('/api/releases/v1/diff/current');
    expect(pageOps(older.body)).toEqual([
      ['pages', 'a.md', 'modified'],
      ['pages', 'b.md', 'created'],
      ['pages', 'c.md', 'created'],
    ]);
  });

  it('2.1.11 — the empty state + current is 400 INVALID_DIFF_RANGE, also on the raw projection', async () => {
    for (const from of ['initial', 'null']) {
      const res = await request(app).get(`/api/releases/${from}/diff/current`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_DIFF_RANGE');
    }
  });

  it('still 404s a real, unresolvable :to release name (unchanged behavior)', async () => {
    const res = await request(app).get('/api/releases/initial/diff/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RELEASE_NOT_FOUND');
  });

  it('POST /api/releases rejects the reserved name "current" with 400 RELEASE_NAME_RESERVED', async () => {
    const res = await request(app).post('/api/releases').send({ name: 'current', description: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('RELEASE_NAME_RESERVED');
  });
});

describe('GET /api/releases/:from/diff/:to — `roots` refusal (2.1.8, M17 m17errtx1)', () => {
  let db: Database.Database;
  let app: express.Express;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    const releases = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      fakeFileVersions,
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      fakePagesService,
      () => null,
      process.cwd(),
      // The roots of kind `pages` — the only ids the page filter accepts.
      ['pages', 'plugins'],
      [],
    );
    app = express().use(express.json()).use('/api/releases', releasesRouter(releases)).use(errorHandler);
  });

  afterEach(() => {
    db.close();
  });

  // 2.1.11: the raw projection takes no filters, so the `roots` filter rides
  // `view=operation` — the same core operation `release_diff` calls.
  it.each([
    ['an unknown root id', 'nope', 'v1/diff/current'],
    ['the `entities` system root', 'entities', 'v1/diff/current'],
    ['the `releases` system root', 'releases', 'initial/diff/v2'],
    ['the `plans` system root', 'plans', 'v1/diff/v2'],
  ])('refuses %s with 400 INVALID_ROOTS_FILTER listing the `kind: pages` roots', async (_label, root, route) => {
    const res = await request(app).get(`/api/releases/${route}?view=operation&roots=pages&roots=${root}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ROOTS_FILTER');
    expect(res.body.error.message).toBe(`roots: '${root}' is not a page root (page roots: [pages, plugins])`);
    expect(res.body.error.hint).toBe('page roots: [pages, plugins]');
  });
});

/**
 * 2.1.78 (M17) — the floor of the section ladder over the REST channel
 * (`view=operation`, the same core operation as the MCP tool). A stub service
 * stands in for L2: the delta is what is under test's control, not its source.
 */
describe('GET /api/releases/:from/diff/:to?view=operation — the floor of the section ladder (2.1.78)', () => {
  it('[ac:ac-release-diff-z-sectionlimit-1-ktorego] REST: sectionLimit 1 whose only section exceeds the budget → cut as text, truncated, and a hint naming no next offset and no further call', async () => {
    const release = (id: number, name: string) => ({ id, name, description: '', createdBy: 'agent', createdAt: '2026-11-09T00:00:00.000Z' });
    const snap = (id: number) => ({ release: release(id, `v${id}`), serializer_versions: {}, entities: [], pages: [] });
    const stub = {
      resolveReleaseId: (name: string) => name,
      pageRootIds: () => ['pages'],
      // 2.1.118: the operation reads the delta and both sides in one pass.
      readReleaseDiff: async (from: string, to: string) => ({
        fromSnap: snap(from === 'v1' ? 1 : 2),
        toSnap: snap(to === 'v1' ? 1 : 2),
        raw: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          entities: [],
          pages: [
            {
              rootId: 'pages',
              path: 'big.md',
              op: 'modified',
              added_sections: [
                { kind: 'section', anchor: 's0000000', heading: 'S0', level: 2, parent: null, headingPath: [], content: 'q'.repeat(400_000) },
                { kind: 'section', anchor: 's0000001', heading: 'S1', level: 2, parent: null, headingPath: [], content: 'small' },
              ],
              removed_sections: [],
              modified_sections: [],
              moved_sections: [],
              frontmatter_diff: null,
              xml_refs_diff: null,
            },
          ],
        },
      }),
    } as unknown as ReleaseService;
    const app = express().use(express.json()).use('/api/releases', releasesRouter(stub)).use(errorHandler);
    const res = await request(app).get(
      '/api/releases/v1/diff/v2?view=operation&include=pages&paths=pages/big.md&sectionOffset=0&sectionLimit=1',
    );
    expect(res.status).toBe(200);
    const { data } = res.body as {
      data: { pages: Array<{ sections: Array<{ content?: string; truncated?: boolean }> }>; truncationHint?: string };
    };
    expect(data.pages[0]!.sections).toHaveLength(1);
    expect(data.pages[0]!.sections[0]!.truncated).toBe(true);
    expect(data.pages[0]!.sections[0]!.content!.length).toBeGreaterThan(0);
    expect(data.pages[0]!.sections[0]!.content!.length).toBeLessThan(400_000);
    expect(data.truncationHint).toContain('cannot be read through release_diff');
    expect(data.truncationHint).not.toMatch(/sectionOffset:|sectionLimit|summaryOnly|continue with|retry/i);
  });
});

/**
 * 2.1.79 (M17) — over the REST channel: the one section of a `sectionLimit: 1`
 * window, cut because entity rows shared the budget, gets the retry hint for
 * the SAME section with `include: ['pages']`.
 */
describe('GET /api/releases/:from/diff/:to?view=operation — a section cut by a budget shared with entities (2.1.79)', () => {
  it('[ac:ac-release-diff-z-include-obu-wymiarow-i] REST: both dimensions, sectionLimit 1 → the hint names the same sectionOffset and include: [\'pages\']', async () => {
    const release = (id: number, name: string) => ({ id, name, description: '', createdBy: 'agent', createdAt: '2026-11-09T00:00:00.000Z' });
    const snap = (id: number) => ({
      release: release(id, `v${id}`),
      serializer_versions: {},
      entities: [{ type: 'endpoint', slug: 'e1', op: 'update', data: { name: `E${id}`, blob: 'z'.repeat(Math.floor(DEFAULT_BUDGET_CHARS / 4)) } }],
      pages: [],
    });
    const stub = {
      resolveReleaseId: (name: string) => name,
      pageRootIds: () => ['pages'],
      // 2.1.118: the operation reads the delta and both sides in one pass.
      readReleaseDiff: async (from: string, to: string) => ({
        fromSnap: snap(from === 'v1' ? 1 : 2),
        toSnap: snap(to === 'v1' ? 1 : 2),
        raw: {
          from: { id: 1, name: 'v1' },
          to: { id: 2, name: 'v2' },
          entities: [{ type: 'endpoint', slug: 'e1', op: 'updated', changes: [] }],
          pages: [
            {
              rootId: 'pages',
              path: 'big.md',
              op: 'modified',
              added_sections: [
                { kind: 'section', anchor: 's0000000', heading: 'S0', level: 2, parent: null, headingPath: [], content: 'q'.repeat(Math.floor(DEFAULT_BUDGET_CHARS * 0.7)) },
                { kind: 'section', anchor: 's0000001', heading: 'S1', level: 2, parent: null, headingPath: [], content: 'small' },
              ],
              removed_sections: [],
              modified_sections: [],
              moved_sections: [],
              frontmatter_diff: null,
              xml_refs_diff: null,
            },
          ],
        },
      }),
    } as unknown as ReleaseService;
    const app = express().use(express.json()).use('/api/releases', releasesRouter(stub)).use(errorHandler);
    const res = await request(app).get(
      '/api/releases/v1/diff/v2?view=operation&paths=pages/big.md&sectionOffset=0&sectionLimit=1',
    );
    expect(res.status).toBe(200);
    const { data } = res.body as {
      data: { entities: unknown[]; pages: Array<{ sections: Array<{ truncated?: boolean }> }>; truncationHint?: string };
    };
    expect(data.entities.length).toBeGreaterThan(0);
    expect(data.pages[0]!.sections[0]!.truncated).toBe(true);
    expect(data.truncationHint).toContain("paths: ['pages/big.md'], sectionOffset: 0, sectionLimit: 1, include: ['pages']");
    expect(data.truncationHint).not.toContain('cannot be read');
  });
});

/**
 * 2.1.193 (M17 `t7d0uj8j`, `m17api401`) — `entityView` over the REST channel:
 * the query parameter reaches the core operation as given, so the default view
 * carries an `update` as `hunks`, `?entityView=full` as both states, and any
 * other value (a repeated parameter included) is the operation's `VALIDATION`.
 */
describe('GET /api/releases/:from/diff/:to?view=operation — entityView (2.1.193)', () => {
  const release = (id: number, name: string) => ({ id, name, description: '', createdBy: 'agent', createdAt: '2026-12-01T00:00:00.000Z' });
  const snap = (id: number) => ({
    release: release(id, `v${id}`),
    serializer_versions: {},
    entities: [{ type: 'endpoint', slug: 'get-user', op: 'update', data: { name: 'Get user', method: id === 1 ? 'GET' : 'POST', path: '/users/:id' } }],
    pages: [],
  });
  const stub = {
    resolveReleaseId: (name: string) => name,
    pageRootIds: () => ['pages'],
    readReleaseDiff: async (from: string, to: string) => ({
      fromSnap: snap(from === 'v1' ? 1 : 2),
      toSnap: snap(to === 'v1' ? 1 : 2),
      raw: {
        from: { id: 1, name: 'v1' },
        to: { id: 2, name: 'v2' },
        entities: [{ type: 'endpoint', slug: 'get-user', op: 'updated', changes: [] }],
        pages: [],
      },
    }),
  } as unknown as ReleaseService;
  const app = express().use(express.json()).use('/api/releases', releasesRouter(stub)).use(errorHandler);
  type Row = { op: string; hunks?: Array<{ path: string; content: string }>; before?: unknown; after?: unknown };

  it('[ac:ac-get-api-releases-from-diff-to-view-op] REST without entityView: an update comes back as hunks, without before/after', async () => {
    const res = await request(app).get('/api/releases/v1/diff/v2?view=operation&include=entities');
    expect(res.status).toBe(200);
    const row = (res.body.data as { entities: Row[] }).entities[0]!;
    expect(row.op).toBe('update');
    expect(row.before).toBeUndefined();
    expect(row.after).toBeUndefined();
    expect(row.hunks!.length).toBeGreaterThan(0);
    expect(row.hunks![0]!.path).toBe('method');
    expect(row.hunks![0]!.content).toContain('<before_change>');
    expect(row.hunks![0]!.content).toContain('<after_change>');
  });

  it('[ac:ac-get-api-releases-from-diff-to-z-entit] REST with ?entityView=full: the update carries both full states and no hunks', async () => {
    const res = await request(app).get('/api/releases/v1/diff/v2?view=operation&include=entities&entityView=full');
    expect(res.status).toBe(200);
    const row = (res.body.data as { entities: Row[] }).entities[0]!;
    expect(row.hunks).toBeUndefined();
    expect(row.before).toEqual({ name: 'Get user', method: 'GET', path: '/users/:id' });
    expect(row.after).toEqual({ name: 'Get user', method: 'POST', path: '/users/:id' });
  });

  it('[ac:ac-niedozwolona-wartosc-entityview-w-rel] REST: an unknown entityView, or the parameter repeated, is 400 VALIDATION', async () => {
    for (const query of ['entityView=xyz', 'entityView=full&entityView=changes', 'entityView=xyz&summaryOnly=true']) {
      const res = await request(app).get(`/api/releases/v1/diff/v2?view=operation&${query}`);
      expect(res.status, query).toBe(400);
      expect(res.body.error.code, query).toBe('VALIDATION');
    }
  });
});

/**
 * 2.1.8 (M28 aqys9dje): with a detected repo, creating a release commits —
 * best-effort — the dir of every registry root + config.json, with the message
 * composed from the release's name and description. 2.1.111: the detected
 * repository alone is the gate — no `git.enabled` switch, no sub-toggle.
 */
describe('POST /api/releases — commit-on-release (M28)', () => {
  let db: Database.Database;
  let cwd: string;
  let app: express.Express;
  const git = (...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-git-'));
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(cwd, 'seed.txt'), 'seed');
    git('add', 'seed.txt');
    git('commit', '-m', 'seed');
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({
        $schemaVersion: 4,
        name: 'p',
        roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
        // A stale legacy sub-toggle set to false: it no longer exists, so it
        // cannot hold the commit back — the detected repository is the gate.
        git: { syncCommitOnRelease: false },
      }),
    );
    fs.mkdirSync(path.join(cwd, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'pages', 'a.md'), '# a');
    fs.mkdirSync(path.join(cwd, '.claude4spec', 'entities'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude4spec', 'entities', 'tags.json'), '[]');
    const releases = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      fakeFileVersions,
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      fakePagesService,
    );
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')]);
    app = express().use(express.json()).use('/api/releases', releasesRouter(releases, undefined, gitService)).use(errorHandler);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-przy-w-czonym-config-git-synccommitonre] a detected repository alone (no switch) makes createRelease commit the registry roots + config.json with a message from the release name and description', async () => {
    const res = await request(app).post('/api/releases').send({ name: 'v1', description: 'first cut' });
    expect(res.status).toBe(201);
    expect(res.body.gitSync.status).toBe('committed');

    // 2.1.14 (M28 aqys9dje): the message is `{name}\n\n{description}` — no `Release ` prefix.
    expect(git('log', '-1', '--format=%B').trim()).toBe('v1\n\nfirst cut');
    const tracked = git('ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    expect(tracked).toContain('pages/a.md');
    expect(tracked).toContain('.claude4spec/entities/tags.json');
    expect(tracked).toContain('.claude4spec/config.json');
  });

  /** Rewrite the project's `git` config block (read per call — hot-reload). */
  function setGitConfig(gitCfg: Record<string, unknown>): void {
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({
        $schemaVersion: 4,
        name: 'p',
        roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
        git: gitCfg,
      }),
    );
  }

  const commitSubjects = (): string[] => git('log', '--all', '--format=%s').split('\n').filter(Boolean);

  it('[entity:release] 2.1.47: gitSync carries the repair context of an open merge — a release commit that fails while MERGE_HEAD is open answers gitSync { status: error, recovery.kind: merge-open, operation commit-on-release }; the release exists, the merge stays open', async () => {
    // A shadow-like branch merged into the index without a commit (MERGE_HEAD open).
    git('checkout', '-q', '-b', 'shadow');
    fs.writeFileSync(path.join(cwd, 'pages', 'from-shadow.md'), '# shadow');
    git('add', 'pages/from-shadow.md');
    git('commit', '-q', '-m', 'shadow turn');
    git('checkout', '-q', 'main');
    git('merge', '--no-commit', '--no-ff', 'shadow');
    // A local pre-commit hook refuses the release (merge) commit.
    const hooks = path.join(cwd, 'test-hooks');
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "pre-commit refused the commit" >&2\nexit 1\n', { mode: 0o755 });
    git('config', 'core.hooksPath', hooks);

    const res = await request(app).post('/api/releases').send({ name: 'v1', description: 'accepts a shadow' });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('v1');
    expect(res.body.gitSync.status).toBe('error');
    expect(typeof res.body.gitSync.message).toBe('string');
    expect(res.body.gitSync.recovery.operation).toBe('commit-on-release');
    expect(res.body.gitSync.recovery.kind).toBe('merge-open');
    expect(res.body.gitSync.recovery.gitStderr).toContain('pre-commit refused the commit');
    expect(res.body.gitSync.recovery.intentPrompt).toContain('merge is still open');
    // The merge is still open and no commit landed on either branch.
    expect(git('rev-parse', '-q', '--verify', 'MERGE_HEAD').trim()).toBe(git('rev-parse', 'shadow').trim());
    expect(commitSubjects()).not.toContain('v1');
    expect((await request(app).get('/api/releases/v1')).status).toBe(200);
  });

  it('[section:w6cocvik] [section:spdg8mon] the route calls commit-on-release after createRelease returns, whatever the outcome of the metadata file write: a failed write still commits, the commit carries no release file and is not a marker; a written file makes the next commit its marker', async () => {
    const releases = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      fakeFileVersions,
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      fakePagesService,
    );
    const store = new ReleaseFileStore(cwd, '.claude4spec/releases', { suppress: () => {} });
    const realWrite = store.write.bind(store);
    let failWrite = true;
    store.write = (slug, data) => {
      if (failWrite) throw new Error('disk full');
      realWrite(slug, data);
    };
    releases.setReleaseStore(store);
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')]);
    const routeApp = express()
      .use(express.json())
      .use('/api/releases', releasesRouter(releases, undefined, gitService))
      .use(errorHandler);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await request(routeApp).post('/api/releases').send({ name: 'v1', description: 'first cut' });

      expect(res.status).toBe(201);
      expect(res.body.name).toBe('v1');
      expect(error).toHaveBeenCalledTimes(1); // the failed write was logged…
      expect(res.body.gitSync.status).toBe('committed'); // …and the hook ran anyway
      expect(git('log', '-1', '--format=%B').trim()).toBe('v1\n\nfirst cut');
      const tracked = git('ls-tree', '-r', '--name-only', 'HEAD').split('\n');
      expect(tracked).toContain('pages/a.md');
      expect(tracked).not.toContain('.claude4spec/releases/v1.json');
      expect(await gitService.resolveReleaseCommit(path.join(cwd, '.claude4spec', 'releases', 'v1.json'))).toBeNull();

      failWrite = false;
      const next = await request(routeApp).post('/api/releases').send({ name: 'v2', description: 'second cut' });
      expect(next.status).toBe(201);
      expect(next.body.gitSync.status).toBe('committed');
      expect(git('ls-tree', '-r', '--name-only', 'HEAD').split('\n')).toContain('.claude4spec/releases/v2.json');
      expect(await gitService.resolveReleaseCommit(path.join(cwd, '.claude4spec', 'releases', 'v2.json'))).toBe(
        git('rev-parse', 'HEAD').trim(),
      );
    } finally {
      error.mockRestore();
    }
  });

  it('[ac:ac-commitforrelease-i-push-honoruja-master] [ac:ac-m28-commitonrelease-null-bez-repo] [entity:release] a legacy git.enabled = false (and a legacy sub-toggle) is ignored — with a detected repository createRelease commits; only the absence of a repository answers gitSync: null with no commit', async () => {
    // 2.1.111 (M28): no switch — neither a legacy `enabled: false` nor a legacy sub-toggle gates the commit.
    setGitConfig({ enabled: false, syncCommitOnRelease: false });
    fs.writeFileSync(path.join(cwd, 'pages', 'b.md'), '# b'); // work a commit picks up

    const res = await request(app).post('/api/releases').send({ name: 'v1', description: 'first cut' });

    expect(res.status).toBe(201);
    expectReleasePayload(res.body);
    expect(res.body.name).toBe('v1');
    expect(res.body.gitSync.status).toBe('committed');
    expect(commitSubjects()).toContain('v1');
    expect(git('ls-tree', '-r', '--name-only', 'HEAD').split('\n')).toContain('pages/b.md');

    // No repository: commitOnRelease answers null and nothing is committed anywhere.
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-norepo-'));
    const bareDb = new Database(':memory:');
    try {
      fs.mkdirSync(path.join(bare, '.claude4spec'), { recursive: true });
      fs.writeFileSync(
        path.join(bare, '.claude4spec', 'config.json'),
        JSON.stringify({ $schemaVersion: 4, name: 'p', roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }] }),
      );
      fs.mkdirSync(path.join(bare, 'pages'), { recursive: true });
      fs.writeFileSync(path.join(bare, 'pages', 'a.md'), '# a');
      runMigrations(bareDb);
      const bareReleases = new ReleaseService(
        bareDb,
        fakeHost,
        fakeVersions,
        fakeFileVersions,
        fakeFileSerializer,
        fakeRawReader,
        fakeTagsService,
        fakePagesService,
      );
      // Wired as project-context wires it — unconditionally, repository or not.
      bareReleases.setReleaseStore(new ReleaseFileStore(bare, '.claude4spec/releases', { suppress: () => {} }));
      const bareGit = new GitService(bare, [path.join(bare, 'pages')]);
      const bareApp = express()
        .use(express.json())
        .use('/api/releases', releasesRouter(bareReleases, undefined, bareGit))
        .use(errorHandler);
      const noRepo = await request(bareApp).post('/api/releases').send({ name: 'v1', description: 'first cut' });
      expect(noRepo.status).toBe(201);
      expect(noRepo.body).toHaveProperty('gitSync', null);
      expect(fs.existsSync(path.join(bare, '.git'))).toBe(false);
      // [ac:ac-createrelease-zapisuje-lekki-plik-metada] the metadata file is written whatever the repository state.
      expect(JSON.parse(fs.readFileSync(path.join(bare, '.claude4spec', 'releases', 'v1.json'), 'utf8'))).toMatchObject({
        name: 'v1',
        description: 'first cut',
      });
    } finally {
      bareDb.close();
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it('[ac:ac-przy-detached-head-lub-unborn-branch-d] detached HEAD → createRelease answers gitSync: null and makes no commit', async () => {
    git('checkout', '--detach');
    const head = git('rev-parse', 'HEAD').trim();

    const res = await request(app).post('/api/releases').send({ name: 'v1', description: 'first cut' });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('v1');
    expect(res.body).toHaveProperty('gitSync', null);
    expect(git('rev-parse', 'HEAD').trim()).toBe(head);
    expect(commitSubjects()).toEqual(['seed']);
  });

  it('[ac:ac-przy-detached-head-lub-unborn-branch-d] unborn branch (fresh repo, 0 commits) → the first release answers gitSync: null and creates no initial commit', async () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-unborn-'));
    const gitFresh = (...args: string[]): string => execFileSync('git', args, { cwd: fresh, encoding: 'utf8' });
    const freshDb = new Database(':memory:');
    try {
      gitFresh('init', '-b', 'main');
      gitFresh('config', 'user.email', 'test@example.com');
      gitFresh('config', 'user.name', 'Test');
      fs.mkdirSync(path.join(fresh, '.claude4spec'), { recursive: true });
      fs.writeFileSync(
        path.join(fresh, '.claude4spec', 'config.json'),
        JSON.stringify({
          $schemaVersion: 4,
          name: 'p',
          roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
        }),
      );
      fs.mkdirSync(path.join(fresh, 'pages'), { recursive: true });
      fs.writeFileSync(path.join(fresh, 'pages', 'a.md'), '# a');
      runMigrations(freshDb);
      const freshReleases = new ReleaseService(
        freshDb,
        fakeHost,
        fakeVersions,
        fakeFileVersions,
        fakeFileSerializer,
        fakeRawReader,
        fakeTagsService,
        fakePagesService,
      );
      const freshApp = express()
        .use(express.json())
        .use('/api/releases', releasesRouter(freshReleases, undefined, new GitService(fresh, [path.join(fresh, 'pages')])))
        .use(errorHandler);

      const res = await request(freshApp).post('/api/releases').send({ name: 'v1', description: 'first cut' });

      expect(res.status).toBe(201);
      expect(res.body.name).toBe('v1');
      expect(res.body).toHaveProperty('gitSync', null);
      // Still unborn: no initial commit was made by git sync.
      expect(() => gitFresh('rev-parse', '--verify', '--quiet', 'HEAD')).toThrow();
      expect(gitFresh('rev-list', '--all', '--count').trim()).toBe('0');
    } finally {
      freshDb.close();
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });
});

/**
 * Dto `release` (M17) on the live payload — every required field with its type,
 * and the additive `gitSync` (an object or `null`). 2.2.47: the dto names its
 * fields camelCase (`createdBy`, `createdAt`, `countBreakdown`), as the wire
 * always served them.
 */
function expectReleasePayload(body: Record<string, unknown>): void {
  expect(typeof body.id).toBe('number');
  expect(typeof body.name).toBe('string');
  expect(typeof body.description).toBe('string');
  expect(typeof body.createdBy).toBe('string');
  expect(body.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  expect(body.countBreakdown).toEqual(
    expect.objectContaining({ entities: expect.any(Object), pages: expect.any(Number), total: expect.any(Number) }),
  );
  expect('gitSync' in body).toBe(true);
  expect(body.gitSync === null || typeof body.gitSync === 'object').toBe(true);
}

/**
 * 2.1.125 (M17 mbjdcls0 / 6uqvirjb / aqx0bod3, dto `release-update-request`) —
 * `PATCH /api/releases/:name` with `{ name?, description? }` edits the latest
 * release and commits nothing: the answer is the plain release, without
 * `gitSync` and `gitPush`. An `assignUnreleased` field in the body is refused
 * with 400 VALIDATION — work enters the next release. The git cases of
 * `POST /api/releases` stay here, on the same real repositories.
 */
describe('PATCH /api/releases/:name — edit of the latest release, no pull (M17 2.1.125)', () => {
  let db: Database.Database;
  let cwd: string;
  let app: express.Express;
  const git = (...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });

  function writeProjectConfig(gitCfg: Record<string, unknown>): void {
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({
        $schemaVersion: 4,
        name: 'p',
        roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
        git: gitCfg,
      }),
    );
  }

  /** Release service + router over `cwd`, both wired with a real GitService (as project-context wires them). */
  function mount(): void {
    const releases = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      fakeFileVersions,
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      fakePagesService,
    );
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')]);
    releases.setGitService(gitService);
    app = express().use(express.json()).use('/api/releases', releasesRouter(releases, undefined, gitService)).use(errorHandler);
  }

  function initRepo(): void {
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(cwd, 'seed.txt'), 'seed');
    git('add', 'seed.txt');
    git('commit', '-m', 'seed');
  }

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-patch-'));
    fs.mkdirSync(path.join(cwd, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'pages', 'a.md'), '# a');
  });

  afterEach(() => {
    db.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('[entity:patch-api-releases-nameorid] [entity:release-update-request] an assignUnreleased field in the body — true or false — is refused with 400 VALIDATION: nothing is written, nothing committed', async () => {
    initRepo();
    writeProjectConfig({});
    mount();
    await request(app).post('/api/releases').send({ name: 'v1', description: 'first cut' }).expect(201);
    const head = git('rev-parse', 'HEAD').trim();
    fs.writeFileSync(path.join(cwd, 'pages', 'b.md'), '# b'); // unreleased work in the working tree

    for (const assignUnreleased of [true, false]) {
      const refused = await request(app)
        .patch('/api/releases/v1')
        .send({ description: 'first cut, pulled', assignUnreleased });
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe('VALIDATION');
    }

    expect((await request(app).get('/api/releases/v1')).body.description).toBe('first cut');
    expect(git('rev-parse', 'HEAD').trim()).toBe(head);
    expect(git('ls-tree', '-r', '--name-only', 'HEAD').split('\n')).not.toContain('pages/b.md');
  });

  it('[entity:patch-api-releases-nameorid] [entity:release] a rename / description edit answers the release with its countBreakdown, without gitSync and gitPush, and commits nothing', async () => {
    initRepo();
    writeProjectConfig({});
    mount();
    await request(app).post('/api/releases').send({ name: 'v1', description: 'first cut' }).expect(201);
    const head = git('rev-parse', 'HEAD').trim();
    fs.writeFileSync(path.join(cwd, 'pages', 'b.md'), '# b');

    const edited = await request(app).patch('/api/releases/v1').send({ name: 'v1.0', description: 'sharper' });

    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ name: 'v1.0', description: 'sharper' });
    expect(edited.body.countBreakdown).toEqual(
      expect.objectContaining({ entities: expect.any(Object), pages: expect.any(Number), total: expect.any(Number) }),
    );
    expect(edited.body).not.toHaveProperty('gitSync');
    expect(edited.body).not.toHaveProperty('gitPush');
    expect(git('rev-parse', 'HEAD').trim()).toBe(head);
  });

  it('[ac:ac-gdy-repo-zniknelo-miedzy-akcjami-przeni] the repository vanishing between actions (`.git` removed) → GET /api/git/status reports detected: false and the next release answers gitSync null — no error anywhere', async () => {
    initRepo();
    writeProjectConfig({});
    mount();
    // 2.1.158 (M28 `3buwjux7`): the process's git router; the repository is named explicitly.
    const statusSvc = new GitService(cwd, [path.join(cwd, 'pages')]);
    const repoRoot = (await statusSvc.probeRepo())?.rootPath ?? cwd;
    const status = express()
      .use('/api/git', gitRouter({ services: () => [statusSvc], workspaceRepoRoot: async () => repoRoot }))
      .use(errorHandler);
    const first = await request(app).post('/api/releases').send({ name: 'v1', description: 'first cut' });
    expect(first.status).toBe(201);
    expect(first.body.gitSync).toMatchObject({ status: 'committed' });
    expect((await request(status).get('/api/git/status')).body.detected).toBe(true);

    fs.rmSync(path.join(cwd, '.git'), { recursive: true, force: true }); // the repository is gone

    const after = await request(status).get('/api/git/status');
    expect(after.status).toBe(200);
    expect(after.body.detected).toBe(false);
    expect(after.body.rootPath).toBeNull();

    fs.writeFileSync(path.join(cwd, 'pages', 'b.md'), '# b');
    const second = await request(app).post('/api/releases').send({ name: 'v2', description: 'second cut' });
    expect(second.status).toBe(201);
    expect(second.body).toHaveProperty('gitSync', null);
    expect(fs.existsSync(path.join(cwd, '.git'))).toBe(false); // nothing re-created the repository
  });

  it('[ac:ac-wariant-error-gitcommitresult-gitpushres] a failed git commit answers gitSync { status: error, message } plus the additive recovery { operation, reason, gitStderr, intentPrompt } — operation commit-on-release on createRelease', async () => {
    initRepo();
    writeProjectConfig({});
    // A pre-commit hook that refuses every commit — a plain git failure (no `kind`).
    // A local core.hooksPath wins over any ambient global one.
    const hooks = path.join(cwd, 'test-hooks');
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "pre-commit refused the commit" >&2\nexit 1\n', { mode: 0o755 });
    git('config', 'core.hooksPath', hooks);
    mount();

    const expectRecovery = (gitSync: Record<string, unknown>, operation: string): void => {
      // What an old consumer reads is intact: status + message …
      expect(gitSync.status).toBe('error');
      expect(typeof gitSync.message).toBe('string');
      // … and the recovery payload rides alongside, composed by the backend.
      const recovery = gitSync.recovery as Record<string, unknown>;
      expect(recovery.operation).toBe(operation);
      expect(typeof recovery.reason).toBe('string');
      expect(recovery.reason).not.toBe('');
      expect(recovery.gitStderr).toContain('pre-commit refused the commit');
      expect(typeof recovery.intentPrompt).toBe('string');
      expect(recovery.intentPrompt).toContain('pre-commit refused the commit');
      expect(recovery.kind).toBeUndefined();
    };

    const created = await request(app).post('/api/releases').send({ name: 'v1', description: 'first cut' });
    expect(created.status).toBe(201); // the release itself is created
    expectRecovery(created.body.gitSync, 'commit-on-release');
    expect(git('log', '--all', '--format=%s').split('\n').filter(Boolean)).toEqual(['seed']);
  });

  it('[ac:ac-b-d-operacji-git-brak-gita-w-path-bra] a git operation that fails (the repository broken under the app: a stale index.lock) never changes the outcome of the release — 201, the release persisted, gitSync { status: error, message, recovery }', async () => {
    initRepo();
    writeProjectConfig({});
    mount();
    // Another git process left the index locked: every `git add` now fails.
    fs.writeFileSync(path.join(cwd, '.git', 'index.lock'), '');

    const created = await request(app).post('/api/releases').send({ name: 'v1', description: 'first cut' });
    expect(created.status).toBe(201);
    expect(created.body.name).toBe('v1');
    expect(created.body.gitSync.status).toBe('error');
    expect(created.body.gitSync.message).toContain('index.lock');
    expect(created.body.gitSync.recovery).toMatchObject({ operation: 'commit-on-release' });
    expect(created.body.gitSync.recovery.gitStderr).toContain('index.lock');
    expect(created.body.gitSync.recovery.intentPrompt).toBeTruthy();
    // No push follows a commit that did not land.
    expect(created.body.gitPush).toBeNull();
    const persisted = await request(app).get('/api/releases/v1');
    expect(persisted.status).toBe(200);
    expect(persisted.body.description).toBe('first cut');
    // Nothing was committed.
    expect(git('log', '--all', '--format=%s').split('\n').filter(Boolean)).toEqual(['seed']);
  });

  it('[ac:ac-updaterelease-na-release-ie-innym-niz-najnowszy-409] [entity:patch-api-releases-nameorid] errors: 409 RELEASE_FROZEN on a release that is not the latest, 409 RELEASE_NAME_CONFLICT on a rename collision', async () => {
    writeProjectConfig({ enabled: false });
    mount();
    await request(app).post('/api/releases').send({ name: 'v1', description: 'first' }).expect(201);
    await request(app).post('/api/releases').send({ name: 'v2', description: 'second' }).expect(201);

    const frozen = await request(app).patch('/api/releases/v1').send({ description: 'edited' });
    expect(frozen.status).toBe(409);
    expect(frozen.body.error.code).toBe('RELEASE_FROZEN');

    const conflict = await request(app).patch('/api/releases/v2').send({ name: 'v1' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('RELEASE_NAME_CONFLICT');
  });
});

/**
 * 2.1.55 (M17 w6cocvik / 18dkumzo, M28 sw1u84nn, dto `release` field
 * `gitPush`) — push on release: after the release commit, `POST /api/releases`
 * best-effort pushes the branch the commit landed on and answers the outcome in
 * `gitPush`, separate from `gitSync`. A failed push never fails the release.
 * `PATCH` (an edit of the latest release) never commits nor pushes and carries
 * neither `gitSync` nor `gitPush`.
 * Real repositories: the project's working repo tracking a bare "remote".
 */
describe('POST /api/releases — push on release (M17 + M28, 2.1.55)', () => {
  let db: Database.Database;
  let base: string;
  let cwd: string;
  let bare: string;
  let app: express.Express;
  const git = (...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const remoteSha = (ref: string): string | null => {
    try {
      return execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`], { cwd: bare, encoding: 'utf8' }).trim();
    } catch {
      return null;
    }
  };

  function setGitConfig(gitCfg: Record<string, unknown>): void {
    fs.writeFileSync(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({
        $schemaVersion: 4,
        name: 'p',
        roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
        git: gitCfg,
      }),
    );
  }

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-push-'));
    cwd = path.join(base, 'work');
    bare = path.join(base, 'remote.git');
    fs.mkdirSync(cwd);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    fs.mkdirSync(path.join(cwd, '.claude4spec'), { recursive: true });
    setGitConfig({});
    fs.mkdirSync(path.join(cwd, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'pages', 'a.md'), '# a');
    git('add', '-A');
    git('commit', '-q', '-m', 'seed');
    git('remote', 'add', 'origin', bare);
    git('push', '-q', '-u', 'origin', 'main');
    const releases = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      fakeFileVersions,
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      fakePagesService,
    );
    const gitService = new GitService(cwd, [path.join(cwd, 'pages')]);
    releases.setGitService(gitService);
    app = express().use(express.json()).use('/api/releases', releasesRouter(releases, undefined, gitService)).use(errorHandler);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(base, { recursive: true, force: true });
  });

  const createRelease = (name = 'v1') => request(app).post('/api/releases').send({ name, description: 'first cut' });
  /** Unreleased work the release commit picks up. */
  const work = (file = 'b.md') => fs.writeFileSync(path.join(cwd, 'pages', file), `# ${file}`);

  /** A second clone pushes to the remote first: the project's next push is a non-fast-forward. */
  function remoteMovesAhead(): void {
    const other = path.join(base, 'other');
    execFileSync('git', ['clone', '-q', bare, other]);
    const inOther = (...args: string[]) => execFileSync('git', args, { cwd: other, encoding: 'utf8' });
    inOther('config', 'user.email', 'mate@example.com');
    inOther('config', 'user.name', 'Mate');
    fs.writeFileSync(path.join(other, 'mate.txt'), 'mate');
    inOther('add', 'mate.txt');
    inOther('commit', '-q', '-m', 'mate');
    inOther('push', '-q', 'origin', 'main');
  }

  it('[entity:release] createRelease answers the dto `release` with both additive git fields — gitSync (the commit) and gitPush (the push), separate; updateRelease carries neither', async () => {
    work();
    const created = await createRelease();
    expect(created.status).toBe(201);
    expectReleasePayload(created.body);
    expect(created.body.gitSync).toMatchObject({ status: 'committed', branch: 'main' });
    expect(typeof created.body.gitSync.sha).toBe('string');
    expect(created.body.gitPush).toEqual({ status: 'pushed', branch: 'main' });

    work('c.md');
    const updated = await request(app).patch('/api/releases/v1').send({ description: 'sharper' });
    expect(updated.status).toBe(200);
    expect(updated.body.description).toBe('sharper');
    expect('gitSync' in updated.body).toBe(false);
    expect('gitPush' in updated.body).toBe(false);
  });

  it('[ac:ac-przy-w-czonym-config-git-syncpushonpush] [ac:ac-utworzenie-wydania-z-commitem-committ] with a committed release commit on a branch with an upstream, createRelease best-effort pushes the branch the commit landed on and answers gitPush.status pushed', async () => {
    work();
    const res = await createRelease();
    expect(res.status).toBe(201);
    expect(res.body.gitSync.status).toBe('committed');
    expect(res.body.gitPush).toEqual({ status: 'pushed', branch: 'main' });
    // The remote branch now holds the release commit.
    expect(remoteSha('main')).toBe(git('rev-parse', 'main').trim());
    expect(remoteSha('main')).toBe(res.body.gitSync.sha);
  });

  it('[ac:ac-przy-git-syncpushonrelease-false-w-pl] a git.syncPushOnRelease: false left in config.json does not stop the push after the release', async () => {
    // 2.1.158 (M28 bd8ffw6w): no switch — the push follows every committed release commit.
    setGitConfig({ syncPushOnRelease: false });
    work();
    const res = await createRelease();
    expect(res.status).toBe(201);
    expect(res.body.gitSync.status).toBe('committed');
    expect(res.body.gitPush).toEqual({ status: 'pushed', branch: 'main' });
    expect(remoteSha('main')).toBe(res.body.gitSync.sha);
  });

  it('[ac:ac-push-po-wydaniu-na-galezi-bez-upstrea] a release committed on a branch without an upstream answers gitPush.status no-upstream — silent, no recovery, nothing pushed, the release stands', async () => {
    git('checkout', '-q', '-b', 'lonely');
    work();
    const res = await createRelease();
    expect(res.status).toBe(201);
    expect(res.body.gitSync).toMatchObject({ status: 'committed', branch: 'lonely' });
    expect(res.body.gitPush).toEqual({ status: 'no-upstream' });
    expect(remoteSha('lonely')).toBeNull();
    expect((await request(app).get('/api/releases/v1')).status).toBe(200);
  });

  it('[ac:ac-przy-config-git-enabled-false-creater] a legacy git.enabled=false is ignored — with a detected repository, createRelease commits and pushes; the repository is the only gate', async () => {
    // 2.1.111 (M28): no switch — a legacy `enabled: false` loads and has no effect.
    setGitConfig({ enabled: false });
    work();
    const res = await createRelease();
    expect(res.status).toBe(201);
    expect(res.body.gitSync.status).toBe('committed');
    expect(res.body.gitPush).toEqual({ status: 'pushed', branch: 'main' });
    expect(remoteSha('main')).toBe(res.body.gitSync.sha);
  });

  it('[ac:ac-przy-gitsync-status-innym-niz-committ] with gitSync other than committed createRelease runs no git push and answers gitPush: null — nothing-to-commit, and an error of the commit', async () => {
    // HEAD ahead of the remote: a push, had one run, would move origin/main.
    fs.writeFileSync(path.join(cwd, 'seed.txt'), 'local');
    git('add', 'seed.txt');
    git('commit', '-q', '-m', 'local only');
    const remoteBefore = remoteSha('main');

    // Nothing new to commit — the config file is committed with the seed.
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'clean');
    const clean = await createRelease('v1');
    expect(clean.status).toBe(201);
    expect(clean.body.gitSync).toEqual({ status: 'nothing-to-commit' });
    expect(clean.body).toHaveProperty('gitPush', null);

    // The commit ends in an error (a refusing pre-commit hook).
    const hooks = path.join(base, 'hooks');
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    git('config', 'core.hooksPath', hooks);
    work();
    const failed = await createRelease('v2');
    expect(failed.status).toBe(201);
    expect(failed.body.gitSync.status).toBe('error');
    expect(failed.body).toHaveProperty('gitPush', null);

    expect(remoteSha('main')).toBe(remoteBefore);
  });

  it('[ac:ac-response-createrelease-oraz-release-push] gitSync of createRelease with status committed carries branch — the current branch the commit landed on', async () => {
    setGitConfig({});
    work();
    const onMain = await createRelease('v1');
    expect(onMain.body.gitSync).toMatchObject({ status: 'committed', branch: 'main' });
    expect(onMain.body.gitSync.sha).toBe(git('rev-parse', 'main').trim());

    // On another checked-out branch the release commit lands there — HEAD never moves to another branch.
    git('checkout', '-q', '-b', 'feature');
    work('c.md');
    const onFeature = await createRelease('v2');
    expect(onFeature.body.gitSync).toMatchObject({ status: 'committed', branch: 'feature' });
    expect(onFeature.body.gitSync.sha).toBe(git('rev-parse', 'feature').trim());
    expect(git('rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('feature');
    expect(git('log', '-1', '--format=%s', 'main').trim()).toBe('v1');
  });

  it('[entity:release] [section:18dkumzo] a committed gitSync of createRelease carries exactly status, sha and branch — no switched', async () => {
    setGitConfig({});
    work();
    const res = await createRelease('v1');
    expect(res.status).toBe(201);
    expect(Object.keys(res.body.gitSync).sort()).toEqual(['branch', 'sha', 'status']);
    expect(res.body.gitSync).not.toHaveProperty('switched');
  });

  it('[ac:ac-push-bez-upstream-przy-bledzie-sie] push on a network error and on a non-fast-forward answers gitPush { status: error, message } — best-effort: the release stands untouched each time', async () => {
    const expectReleaseStands = async (name: string, res: Awaited<ReturnType<typeof createRelease>>): Promise<void> => {
      expect(res.status).toBe(201);
      expect(res.body.name).toBe(name);
      expect(res.body.gitSync.status).toBe('committed');
      expect(res.body.gitPush.status).toBe('error');
      expect(typeof res.body.gitPush.message).toBe('string');
      expect(res.body.gitPush.message).not.toBe('');
      const persisted = await request(app).get(`/api/releases/${name}`);
      expect(persisted.status).toBe(200);
      expect(persisted.body.name).toBe(name);
    };

    // A network error: the remote is unreachable.
    git('remote', 'set-url', 'origin', path.join(base, 'does-not-exist.git'));
    work('b.md');
    await expectReleaseStands('v1', await createRelease('v1'));

    // A non-fast-forward rejection.
    git('remote', 'set-url', 'origin', bare);
    remoteMovesAhead();
    work('c.md');
    await expectReleaseStands('v2', await createRelease('v2'));
  });

  it('[ac:ac-konflikt-odrzucenie-push-przez-remote] a conflicting push rejected by the remote (non-fast-forward) answers gitPush { status: error, message }, and creating the release still succeeds', async () => {
    remoteMovesAhead();
    const remoteBefore = remoteSha('main');
    work();
    const res = await createRelease();
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('v1');
    expect(res.body.gitSync.status).toBe('committed');
    expect(res.body.gitPush.status).toBe('error');
    expect(res.body.gitPush.message).toMatch(/rejected/);
    expect(remoteSha('main')).toBe(remoteBefore);
    expect((await request(app).get('/api/releases/v1')).status).toBe(200);
  });

  it('[ac:ac-push-wydania-odrzucony-przez-remote-j] a git push after the release rejected as non-fast-forward answers recovery.kind non-fast-forward in gitPush', async () => {
    remoteMovesAhead();
    work();
    const res = await createRelease();
    expect(res.status).toBe(201);
    expect(res.body.gitPush.status).toBe('error');
    expect(res.body.gitPush.recovery.operation).toBe('push');
    expect(res.body.gitPush.recovery.kind).toBe('non-fast-forward');
    // The commit result is separate and untouched by the push.
    expect(res.body.gitSync.status).toBe('committed');
    expect(res.body.gitSync.recovery).toBeUndefined();
  });

  it('[ac:ac-wariant-error-gitpushresult-niesie-w] the error variant of GitPushResult carries, in gitPush of the createRelease answer, recovery with operation push, reason, gitStderr and intentPrompt', async () => {
    git('remote', 'set-url', 'origin', path.join(base, 'does-not-exist.git'));
    work();
    const res = await createRelease();
    expect(res.status).toBe(201);
    const { gitPush } = res.body as { gitPush: Record<string, unknown> };
    expect(gitPush.status).toBe('error');
    expect(gitPush.branch).toBe('main');
    const recovery = gitPush.recovery as Record<string, unknown>;
    expect(recovery.operation).toBe('push');
    expect(typeof recovery.reason).toBe('string');
    expect(recovery.reason).not.toBe('');
    expect(typeof recovery.gitStderr).toBe('string');
    expect(recovery.gitStderr).not.toBe('');
    expect(typeof recovery.intentPrompt).toBe('string');
    expect(recovery.intentPrompt).toContain(recovery.gitStderr as string);
    expect(recovery.kind).toBeUndefined();
  });
});

/**
 * 2.1.11 — `view=operation` on the release routes: the operation payload, the
 * same one the MCP tool returns, and a loud 400 for a parameter that belongs to
 * that view but came without it.
 */
describe('release routes — view=operation (2.1.11)', () => {
  let rig: GitRig;
  let app: express.Express;
  let releases: ReleaseService;
  // 2.1.8: the operation is handed the `kind: pages` roots only.
  const ROOTS = [{ id: 'pages' }];

  beforeEach(async () => {
    // 2.1.111: every release state is read from git — each POST commits its
    // release (the marker), with a page edit so the release states differ.
    rig = gitRig('c4s-rel-view-', () => ROOTS);
    app = rig.app;
    releases = rig.releases;
    for (let i = 1; i <= 7; i += 1) {
      fs.writeFileSync(path.join(rig.cwd, 'pages', `p${i}.md`), `# page ${i}`);
      const res = await request(app).post('/api/releases').send({ name: `v${i}`, description: `release ${i}` });
      expect(res.status).toBe(201);
      expect(res.body.gitSync).toMatchObject({ status: 'committed' });
    }
  });

  afterEach(() => {
    rig.close();
  });

  it('GET /api/releases?view=operation windows at 5 by default and carries `total` inside `data`', async () => {
    const res = await request(app).get('/api/releases?view=operation');
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(7);
    expect(res.body.data.releases).toHaveLength(5);
    expect(res.body.data).toEqual(releaseListOperation({ releaseService: releases, roots: () => ROOTS }, {}));
  });

  it('GET /api/releases without view keeps the full UI list', async () => {
    const res = await request(app).get('/api/releases');
    expect(res.status).toBe(200);
    expect(res.body.releases).toHaveLength(7);
  });

  it('limit without view → 400 INVALID_ARGUMENT pointing at view=operation', async () => {
    const res = await request(app).get('/api/releases?limit=2');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGUMENT');
    expect(JSON.stringify(res.body.error)).toContain('view=operation');
  });

  it('an unknown view → 400 INVALID_ARGUMENT', async () => {
    const res = await request(app).get('/api/releases/v1/snapshot?view=bogus');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGUMENT');
  });

  it('a diff filter on the raw projection → 400 INVALID_ARGUMENT', async () => {
    const res = await request(app).get('/api/releases/v1/diff/v2?roots=pages');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGUMENT');
  });

  it('snapshot view=operation equals release_show', async () => {
    const res = await request(app).get('/api/releases/v3/snapshot?view=operation&include=pages');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(
      await releaseShowOperation({ releaseService: releases, roots: () => ROOTS }, { releaseName: 'v3', include: ['pages'] }),
    );
  });

  // 2.1.55 — the record no longer contrasts the route with a portable export:
  // the bundle archive is gone, and the snapshot carries the plain
  // SpecSnapshot shape, nothing archive-like. 2.1.111: it is read from git —
  // the files in the tree of the release's commit-marker.
  it('[entity:get-api-releases-nameorid-snapshot] GET /api/releases/:name/snapshot answers the raw SpecSnapshot by default, { data: release_show } under view=operation, 400 for an operation parameter without the view, 404 for a literal or unknown name', async () => {
    const raw = await request(app).get('/api/releases/v3/snapshot');
    expect(raw.status).toBe(200);
    // spec-snapshot: exactly the four fields — no envelope, no manifest/bundle field.
    expect(Object.keys(raw.body).sort()).toEqual(['entities', 'pages', 'release', 'serializer_versions']);
    expect(raw.body.release.name).toBe('v3');
    // 2.2.47 dto `spec-snapshot`: release is `{ id, name, description, createdBy, createdAt, acceptedShadow }`.
    expect(Object.keys(raw.body.release).sort()).toEqual(
      ['acceptedShadow', 'createdAt', 'createdBy', 'description', 'id', 'name'],
    );
    expect(raw.body).toEqual(JSON.parse(JSON.stringify(await releases.getReleaseSnapshot(releases.resolveReleaseId('v3')))));
    // The tree of v3's marker: the pages committed up to and including v3, none of the later ones.
    expect((raw.body.pages as Array<{ path: string }>).map((p) => p.path)).toEqual(['a.md', 'p1.md', 'p2.md', 'p3.md']);
    for (const field of ['data', 'bundleSchemaVersion', 'c4sVersion', 'roots', 'manifest', 'sha256', 'tarGzPath']) {
      expect(raw.body).not.toHaveProperty(field);
    }

    // mcp-spec-snapshot: the operation payload under `data`, windowed by the operation's parameters.
    const op = await request(app).get('/api/releases/v3/snapshot?view=operation&include=entities&include=pages&limit=2&offset=0');
    expect(op.status).toBe(200);
    expect(op.body.data).toEqual(
      await releaseShowOperation(
        { releaseService: releases, roots: () => ROOTS },
        { releaseName: 'v3', include: ['entities', 'pages'], limit: 2, offset: 0 },
      ),
    );

    for (const stray of ['limit=2', 'offset=1', 'include=pages', 'entityTypes=adr']) {
      const res = await request(app).get(`/api/releases/v3/snapshot?${stray}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGUMENT');
      expect(JSON.stringify(res.body.error)).toContain('view=operation');
    }

    for (const name of ['current', 'nope']) {
      const res = await request(app).get(`/api/releases/${name}/snapshot`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('RELEASE_NOT_FOUND');
    }
  });

  it('diff view=operation equals release_diff, for a release pair and for current', async () => {
    const deps = { releaseService: releases, roots: () => ROOTS };
    for (const [from, to] of [
      ['v1', 'v2'],
      ['initial', 'v2'],
      ['v7', 'current'],
    ] as const) {
      const res = await request(app).get(`/api/releases/${from}/diff/${to}?view=operation&summaryOnly=true&roots=pages`);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual(
        await releaseDiffOperation(deps, { fromReleaseName: from, toReleaseName: to, summaryOnly: true, roots: ['pages'] }),
      );
    }
  });

  it('server-side refusals reach REST with their own codes', async () => {
    const twoTypes = await request(app).get('/api/releases/v1/diff/v2?view=operation&entityTypes=a&entityTypes=b&slugs=x');
    expect(twoTypes.body.error.code).toBe('CONFLICTING_FILTERS');
    const emptySlug = await request(app).get('/api/releases/v1/diff/v2?view=operation&entityTypes=a&slugs=x&slugs=');
    expect(emptySlug.body.error.code).toBe('INVALID_SLUGS_FILTER');
    const toInitial = await request(app).get('/api/releases/v1/diff/initial');
    expect(toInitial.status).toBe(400);
    expect(toInitial.body.error.code).toBe('INVALID_DIFF_RANGE');
    const fromCurrent = await request(app).get('/api/releases/current/diff/v2?view=operation');
    expect(fromCurrent.body.error.code).toBe('INVALID_DIFF_RANGE');
    const missing = await request(app).get('/api/releases/v1/diff/nope?view=operation');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('RELEASE_NOT_FOUND');
  });

  it('a name carrying `/` is addressed percent-encoded in one segment', async () => {
    const create = await request(app).post('/api/releases').send({ name: 'team/v1', description: 'slash' });
    expect(create.status).toBe(201);
    const res = await request(app).get('/api/releases/team%2Fv1/diff/current?view=operation');
    expect(res.status).toBe(200);
    expect(res.body.data.from.name).toBe('team/v1');
  });

  it.each(['current', 'initial', 'null'])('POST /api/releases rejects the reserved name %s', async (name) => {
    const res = await request(app).post('/api/releases').send({ name, description: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('RELEASE_NAME_RESERVED');
  });

  it.each(['initial', 'null'])('PATCH rename of the latest release to %s → RELEASE_NAME_RESERVED', async (name) => {
    const res = await request(app).patch('/api/releases/v7').send({ name });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('RELEASE_NAME_RESERVED');
  });

  // 2.1.11 — a release is addressed by its NAME alone; a segment is never an id.
  it('GET /api/releases/team%2Fv1 addresses the release `team/v1`', async () => {
    await request(app).post('/api/releases').send({ name: 'team/v1', description: 'slash' }).expect(201);
    const res = await request(app).get('/api/releases/team%2Fv1');
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('team/v1');
  });

  it('a digit segment is a name: GET /api/releases/12/snapshot answers the release NAMED 12', async () => {
    // Ids 1..7 are v1..v7, so `3` names no release even though id 3 exists.
    const missing = await request(app).get('/api/releases/3');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('RELEASE_NOT_FOUND');

    await request(app).post('/api/releases').send({ name: '12', description: 'named twelve' }).expect(201);
    const res = await request(app).get('/api/releases/12/snapshot');
    expect(res.status).toBe(200);
    expect(res.body.release.name).toBe('12');
    const diff = await request(app).get('/api/releases/v1/diff/12');
    expect(diff.status).toBe(200);
    expect(diff.body.to.name).toBe('12');
  });

  it.each(['current', 'initial', 'null'])('a literal in the name position is 404 RELEASE_NOT_FOUND: %s', async (literal) => {
    for (const req of [
      request(app).get(`/api/releases/${literal}`),
      request(app).get(`/api/releases/${literal}/snapshot`),
      request(app).patch(`/api/releases/${literal}`).send({ description: 'x' }),
      request(app).post(`/api/releases/${literal}/restore`).send({ scope: 'spec' }),
    ]) {
      const res = await req;
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('RELEASE_NOT_FOUND');
    }
  });

  it('[2.1.23] a release carrying a reserved name is listed, but POST /api/releases/initial/restore is still 404', async () => {
    rig.db.prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES ('initial', 'initial', 'carried over', 'user', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).run();
    const list = await request(app).get('/api/releases');
    expect(list.status).toBe(200);
    expect(list.body.releases.map((r: { name: string }) => r.name)).toContain('initial');
    const restore = await request(app).post('/api/releases/initial/restore').send({ scope: 'spec' });
    expect(restore.status).toBe(404);
    expect(restore.body.error.code).toBe('RELEASE_NOT_FOUND');
  });

  it('[2.1.23] GET /api/releases without view answers the list under `releases`', async () => {
    const res = await request(app).get('/api/releases');
    expect(res.status).toBe(200);
    expect(res.body.data).toBeUndefined();
    expect(res.body.releases).toHaveLength(7);
  });

  it('PATCH on a missing name is 404 before RELEASE_FROZEN; on a frozen name it is 409', async () => {
    const missing = await request(app).patch('/api/releases/nope').send({ description: 'x' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('RELEASE_NOT_FOUND');
    const frozen = await request(app).patch('/api/releases/v1').send({ description: 'x' });
    expect(frozen.status).toBe(409);
    expect(frozen.body.error.code).toBe('RELEASE_FROZEN');
  });

  it('[ac:ac-release-show-dla-wydania-ktorego-plik] [ac:ac-release-diff-dla-wydania-ktorego-plik] [entity:get-api-releases-nameorid-snapshot] a release whose metadata file was never committed has no content: snapshot (both views) and diff (both views) answer 409 RELEASE_CONTENT_UNAVAILABLE — the release before it reads on, its state does not hang on its successor\'s marker', async () => {
    // Created through the service alone: the metadata file is written, no commit runs — no marker.
    rig.releases.createRelease({ name: 'v8', description: 'never committed' }, 'user');
    expect(fs.existsSync(path.join(rig.cwd, '.claude4spec', 'releases', 'v8.json'))).toBe(true);

    for (const route of [
      '/api/releases/v8/snapshot',
      '/api/releases/v8/snapshot?view=operation',
      '/api/releases/v8/diff/current',
      '/api/releases/v8/diff/current?view=operation',
      '/api/releases/v1/diff/v8',
      '/api/releases/initial/diff/v8?view=operation',
    ]) {
      const res = await request(app).get(route);
      expect(res.status, route).toBe(409);
      expect(res.body.error.code, route).toBe('RELEASE_CONTENT_UNAVAILABLE');
    }

    // Every release with its own marker still answers — v7 too, though its
    // successor v8 has no marker: a frozen release's state is its own marker's tree.
    const v7 = await request(app).get('/api/releases/v7/snapshot');
    expect(v7.status).toBe(200);
    expect((v7.body.pages as Array<{ path: string }>).map((p) => p.path)).toEqual(
      ['a.md', 'p1.md', 'p2.md', 'p3.md', 'p4.md', 'p5.md', 'p6.md', 'p7.md'],
    );
    expect(v7.body).toEqual(JSON.parse(JSON.stringify(await releases.getReleaseSnapshot(releases.resolveReleaseId('v7')))));
    for (const route of [
      '/api/releases/v7/snapshot?view=operation',
      '/api/releases/v6/snapshot',
      '/api/releases/v7/diff/current',
      '/api/releases/v1/diff/v7?view=operation',
      '/api/releases/v1/diff/v6?view=operation',
    ]) {
      expect((await request(app).get(route)).status, route).toBe(200);
    }
  });

  it('[ac:ac-release-diff-z-fromreleasename-null-n] [ac:ac-release-show-na-swiezym-klonie-bez-lo] on a fresh clone with an empty local database the diff from the empty state and the snapshot read from git alone', async () => {
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-clone-'));
    const cloneDb = new Database(':memory:');
    try {
      execFileSync('git', ['clone', '-q', rig.cwd, clone]);
      runMigrations(cloneDb);
      const pagesDir = path.join(clone, 'pages');
      const cloneReleases = new ReleaseService(
        cloneDb,
        fakeHost,
        fakeVersions,
        fakeFileVersions,
        gitPageSerializer,
        fakeRawReader,
        fakeTagsService,
        fakePagesService,
        () => null,
        clone,
        ['pages'],
        [pagesDir],
      );
      const store = new ReleaseFileStore(clone, '.claude4spec/releases', { suppress: () => {} });
      cloneReleases.setReleaseStore(store);
      cloneReleases.setGitService(new GitService(clone, [pagesDir]));
      // The release rows come from the metadata files the clone carries — the version tables stay empty.
      for (let i = 1; i <= 7; i += 1) {
        const data = JSON.parse(fs.readFileSync(path.join(clone, '.claude4spec', 'releases', `v${i}.json`), 'utf8')) as {
          name: string;
          slug: string;
          description: string;
          createdBy: string;
          createdAt: string;
        };
        cloneDb
          .prepare('INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(data.name, data.slug, data.description, data.createdBy, data.createdAt);
      }
      const cloneApp = express()
        .use(express.json())
        .use('/api/releases', releasesRouter(cloneReleases, undefined, undefined, () => ROOTS))
        .use(errorHandler);

      const initial = await request(cloneApp).get('/api/releases/initial/diff/v2');
      expect(initial.status).toBe(200);
      expect(initial.body.from).toBeNull();
      expect((initial.body.pages as Array<{ path: string }>).map((p) => p.path).sort()).toEqual(['a.md', 'p1.md', 'p2.md']);
      const show = await request(cloneApp).get('/api/releases/v3/snapshot?view=operation&include=pages');
      expect(show.status).toBe(200);
      expect(show.body.data).toEqual(
        await releaseShowOperation({ releaseService: releases, roots: () => ROOTS }, { releaseName: 'v3', include: ['pages'] }),
      );
    } finally {
      cloneDb.close();
      fs.rmSync(clone, { recursive: true, force: true });
    }
  });
});

/**
 * 2.1.118 (dto `raw-delta`, M17 `87eua06x`) — the raw L2 shape the raw route
 * answers, over a REAL service whose `endpoint` / `dto` files are partly refused
 * by the payload upgrade chain (`tests/helpers/release-rejected-rig.ts`).
 */
describe('GET /api/releases/:from/diff/:to — RawDelta with refused entities (2.1.118)', () => {
  it('[entity:raw-delta] the answered body has exactly from, to, entities, pages; an entity row is { type, slug, op, changes, _serializerVersionMismatch?, rejected? } and a refused one carries rejected { fromVersion, toVersion, reason }', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const app = express().use(express.json()).use('/api/releases', releasesRouter(rig.releaseService)).use(errorHandler);
      const res = await request(app).get('/api/releases/v1/diff/v2');
      expect(res.status).toBe(200);
      // 2.1.121 (dto `raw-delta`): `files` too — empty without a file-branch root.
      expect(Object.keys(res.body).sort()).toEqual(['entities', 'files', 'from', 'pages', 'to']);
      expect(res.body.files).toEqual([]);
      expect(res.body.from).toEqual({ id: rig.v1Id, name: 'v1' });
      expect(res.body.to).toEqual({ id: rig.v2Id, name: 'v2' });

      type Row = Record<string, unknown> & { slug: string };
      const rows = [...(res.body.entities as Row[])].sort((a, b) => a.slug.localeCompare(b.slug));
      expect(rows.map((r) => r.slug)).toEqual(['d-legacy', 'ep-legacy-a', 'ep-legacy-b', 'ep-ok']);
      const allowed = new Set(['type', 'slug', 'op', 'changes', '_serializerVersionMismatch', 'rejected']);
      for (const row of rows) {
        for (const key of Object.keys(row)) expect(allowed.has(key), key).toBe(true);
        expect(row.op).toBe('updated');
        expect(Array.isArray(row.changes)).toBe(true);
      }
      expect(Object.keys(rows[3]!).sort()).toEqual(['changes', 'op', 'slug', 'type']);
      // The refused entity is not skipped; its marker names the versions and the reason.
      expect(rows[1]).toEqual({
        type: 'endpoint',
        slug: 'ep-legacy-a',
        op: 'updated',
        changes: [],
        rejected: { fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.endpoint}` },
      });
      expect(rows[0]!.rejected).toEqual({ fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.dto}` });
      expect((res.body.pages as Array<{ path: string }>).map((p) => p.path)).toEqual(['a.md']);
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });
});

/**
 * 2.1.118 (endpoint `get-api-releases-nameorid-snapshot`) — the snapshot route's
 * new view: `view=presence` answers `{ data: <release_show with the presence
 * projection> }`; both operation views take `include`, `entityTypes`, `paths`,
 * `slugs`, `limit`, `offset`; `projection` is not a route parameter.
 */
describe('GET /api/releases/:name/snapshot — view=presence and the filters of release_show (2.1.118)', () => {
  it('[entity:get-api-releases-nameorid-snapshot] view=presence answers { data: ReleasePresence } — the operation\'s presence payload for the same query; both views take paths and slugs; an operation parameter without a view, an unknown view and `projection` are 400 INVALID_ARGUMENT naming both views', async () => {
    const rig = releaseRejectedRig();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const app = express().use(express.json()).use('/api/releases', releasesRouter(rig.releaseService)).use(errorHandler);
      const deps = { releaseService: rig.releaseService, roots: rig.roots };

      const presence = await request(app).get(
        '/api/releases/v2/snapshot?view=presence&entityTypes=endpoint&slugs=ep-legacy-a&slugs=ep-gone&paths=pages%2Fa.md&paths=pages%2Fgone.md',
      );
      expect(presence.status).toBe(200);
      expect(Object.keys(presence.body)).toEqual(['data']);
      expect(presence.body.data).toEqual(
        await releaseShowOperation(deps, {
          releaseName: 'v2',
          entityTypes: ['endpoint'],
          slugs: ['ep-legacy-a', 'ep-gone'],
          paths: ['pages/a.md', 'pages/gone.md'],
          projection: 'presence',
        }),
      );
      // release-presence rows: an absent filter item is `exists: false`, a refused entity carries `rejected`.
      expect(presence.body.data.total).toEqual({ entities: 2, pages: 2 });
      expect(presence.body.data.entities[0]).toEqual({ type: 'endpoint', slug: 'ep-gone', exists: false });
      expect(presence.body.data.entities[1]).toMatchObject({
        type: 'endpoint',
        slug: 'ep-legacy-a',
        exists: true,
        rejected: { fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.endpoint}` },
      });
      expect(presence.body.data.pages).toEqual([
        { rootId: 'pages', path: 'a.md', exists: true, size: 12, sections: [{ anchor: null, heading: 'A', level: 1, size: 8 }] },
        { rootId: 'pages', path: 'gone.md', exists: false },
      ]);

      // view=operation takes the same filters and answers MCPSpecSnapshot.
      const op = await request(app).get('/api/releases/v2/snapshot?view=operation&include=entities&entityTypes=endpoint&slugs=ep-legacy-a&slugs=ep-gone');
      expect(op.status).toBe(200);
      expect(op.body.data.entities).toEqual([
        { type: 'endpoint', slug: 'ep-legacy-a', name: 'A 2', rejected: { fromVersion: 1, toVersion: 2, reason: `step v1 threw: ${LEGACY_REASON.endpoint}` } },
      ]);

      // The window and the filter refusals are the operation's, in both views.
      const windowed = await request(app).get('/api/releases/v2/snapshot?view=presence&limit=1&offset=1');
      expect(windowed.status).toBe(200);
      expect(windowed.body.data.total).toEqual({ entities: 5, pages: 2 });
      expect(windowed.body.data.pages.map((p: { path: string }) => p.path)).toEqual(['b.md']);
      for (const [query, code] of [
        ['view=presence&paths=a.md', 'INVALID_PATHS_FILTER'],
        ['view=presence&slugs=a', 'CONFLICTING_FILTERS'],
        ['view=operation&entityTypes=dto&slugs=', 'INVALID_SLUGS_FILTER'],
        ['view=presence&include=entities&paths=pages%2Fa.md', 'CONFLICTING_FILTERS'],
        ['view=presence&limit=-1', 'INVALID_PAGINATION'],
      ] as const) {
        const res = await request(app).get(`/api/releases/v2/snapshot?${query}`);
        expect(res.status, query).toBe(400);
        expect(res.body.error.code, query).toBe(code);
      }

      for (const stray of ['paths=pages%2Fa.md', 'slugs=a', 'limit=2']) {
        const res = await request(app).get(`/api/releases/v2/snapshot?${stray}`);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_ARGUMENT');
        expect(JSON.stringify(res.body.error)).toContain('view=operation');
        expect(JSON.stringify(res.body.error)).toContain('view=presence');
      }
      const bogus = await request(app).get('/api/releases/v2/snapshot?view=bogus');
      expect(bogus.status).toBe(400);
      expect(bogus.body.error.code).toBe('INVALID_ARGUMENT');
      expect(JSON.stringify(bogus.body.error)).toContain('presence');
      for (const query of ['projection=presence', 'view=operation&projection=presence']) {
        const res = await request(app).get(`/api/releases/v2/snapshot?${query}`);
        expect(res.status, query).toBe(400);
        expect(res.body.error.code).toBe('INVALID_ARGUMENT');
        expect(JSON.stringify(res.body.error)).toContain('view=presence');
      }

      // A literal in the segment: 404 in the presence view too.
      const literal = await request(app).get('/api/releases/current/snapshot?view=presence');
      expect(literal.status).toBe(404);
      expect(literal.body.error.code).toBe('RELEASE_NOT_FOUND');
    } finally {
      warn.mockRestore();
      rig.cleanup();
    }
  });
});
