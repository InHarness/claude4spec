import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { ReleaseService } from './release.js';
import { ReleaseFileStore } from './release-store.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import { GitService } from './git.js';
import { FileSerializer } from './file-serializer.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { VersionService } from './versions.js';
import type { FileVersionService } from './file-version.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { TagsService } from './tags.js';
import type { PagesService } from './pages.js';
import express from 'express';
import request from 'supertest';
import { releasesRouter } from '../routes/releases.js';
import { errorHandler } from '../routes/errors.js';
import { unreleasedCountOf } from '../../shared/unreleased-counter.js';
import { MAX_RELEASE_DESCRIPTION_LENGTH } from '../../shared/entities.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

// Minimal fakes for ReleaseService constructor params the git-anchored branch
// never touches (host is touched by the SQL-fallback path's getReleaseSnapshot,
// so it needs just enough shape not to throw). `pageSerializer` is a REAL
// instance (0.1.124: the git-anchored path now runs real section diffing) —
// its `snapshotFromContent`/`diff` methods never touch `this.pages`, only the
// (here-unused) `snapshot()` does, so a shapeless fake PagesService is safe.
// 0.2.11: `buildSnapshot` iterates `listEntities()`. This suite exercises the
// page/git side, so an empty type list is the right fake — it just has to exist.
const fakeHost = { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost;
const fakePagesService = {} as unknown as PagesService;
const fakeFileSerializer = new FileSerializer(fakePagesService);
const fakeVersions = {} as unknown as VersionService;
const fakeFileVersions = { assignToRelease: () => {} } as unknown as FileVersionService;
const fakeRawReader = {} as unknown as RawEntityReader;
const fakeTagsService = {} as unknown as TagsService;

describe('ReleaseService.getReleaseDiff — git-anchored branch (0.1.118)', () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-diff-git-'));
    db = new Database(':memory:');
    runMigrations(db);

    await pexec('git', ['init', '-b', 'main'], { cwd: dir });
    await pexec('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    await pexec('git', ['config', 'user.name', 'Test'], { cwd: dir });

    const claude4specDir = path.join(dir, '.claude4spec');
    fs.mkdirSync(claude4specDir, { recursive: true });
    fs.writeFileSync(
      path.join(claude4specDir, 'config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'test', git: { enabled: true } }, null, 2),
    );
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function buildReleaseService(pagesDir: string): {
    releaseService: ReleaseService;
    releaseStore: ReleaseFileStore;
    gitService: GitService;
  } {
    const releasesWatcher = { suppress: () => {} } as SelfWriteSuppressor;
    const releaseStore = new ReleaseFileStore(dir, '.claude4spec/releases', releasesWatcher);
    releaseStore.ensureRoot();
    const gitService = new GitService(dir, [pagesDir]);

    const releaseService = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      fakeFileVersions,
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      fakePagesService,
      () => null,
      dir,
      ['pages'],
      [pagesDir],
    );
    releaseService.setReleaseStore(releaseStore);
    releaseService.setGitService(gitService);
    return { releaseService, releaseStore, gitService };
  }

  function buildReleaseServiceMultiRoot(
    rootIds: string[],
    rootDirs: string[],
  ): { releaseService: ReleaseService; releaseStore: ReleaseFileStore } {
    const releasesWatcher = { suppress: () => {} } as SelfWriteSuppressor;
    const releaseStore = new ReleaseFileStore(dir, '.claude4spec/releases', releasesWatcher);
    releaseStore.ensureRoot();
    const gitService = new GitService(dir, rootDirs);

    const releaseService = new ReleaseService(
      db,
      fakeHost,
      fakeVersions,
      fakeFileVersions,
      fakeFileSerializer,
      fakeRawReader,
      fakeTagsService,
      fakePagesService,
      () => null,
      dir,
      rootIds,
      rootDirs,
    );
    releaseService.setReleaseStore(releaseStore);
    releaseService.setGitService(gitService);
    return { releaseService, releaseStore };
  }

  it('sources from git history when both releases are anchored, producing full section-level page diffs', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    const v1Id = Number(info1.lastInsertRowid);
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v2');
    fs.writeFileSync(path.join(pagesDir, 'b.md'), 'B v1');
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    const v2Id = Number(info2.lastInsertRowid);
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v2'], dir);

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);

    expect(delta.from).toEqual({ id: v1Id, name: 'v1' });
    expect(delta.to).toEqual({ id: v2Id, name: 'v2' });
    const byPath = new Map(delta.pages.map((p) => [p.path, p]));
    const aChange = byPath.get('a.md');
    expect(aChange?.op).toBe('modified');
    // 0.1.124: the git-anchored path now reads old/new content per commit and
    // runs the real section/line-diff algorithm — no more hardcoded empties.
    expect(aChange?.modified_sections.length).toBe(1);
    const lines = aChange?.modified_sections[0]?.line_diff.lines ?? [];
    expect(lines.some((l) => l.op === 'removed' && l.content === 'A v1')).toBe(true);
    expect(lines.some((l) => l.op === 'added' && l.content === 'A v2')).toBe(true);

    const bChange = byPath.get('b.md');
    expect(bChange?.op).toBe('created');
    expect(bChange?.added_sections.length).toBe(1);
    expect(bChange?.added_sections[0]?.content).toBe('B v1');

    expect(delta.entities).toEqual([]);
  });

  it('m17reldiff: pathspecs are the dirs of the release-flag roots plus the `releases` root — never a non-release root', async () => {
    const pagesDir = path.join(dir, 'pages');
    const entitiesDir = path.join(dir, '.claude4spec', 'entities');
    const plansDir = path.join(dir, '.claude4spec', 'plans');
    for (const d of [pagesDir, entitiesDir, plansDir]) fs.mkdirSync(d, { recursive: true });
    const { releaseService, releaseStore, gitService } = buildReleaseService(pagesDir);
    // The registry's `release`-flagged roots: the `pages` root and the `entities` root.
    releaseService.setReleaseFlagRootDirs([pagesDir, entitiesDir]);
    const diffRefs = vi.spyOn(gitService, 'diffRefs');

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    fs.writeFileSync(path.join(plansDir, 'p.md'), 'plan v1');
    const v1Id = Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run('v1', 'v1', 'First', 'user', new Date(0).toISOString()).lastInsertRowid,
    );
    releaseStore.write('v1', { name: 'v1', slug: 'v1', description: 'First', createdAt: new Date(0).toISOString(), createdBy: 'user', roots: ['pages'] });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v2');
    fs.writeFileSync(path.join(plansDir, 'p.md'), 'plan v2');
    const v2Id = Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run('v2', 'v2', 'Second', 'user', new Date(1).toISOString()).lastInsertRowid,
    );
    releaseStore.write('v2', { name: 'v2', slug: 'v2', description: 'Second', createdAt: new Date(1).toISOString(), createdBy: 'user', roots: ['pages'] });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v2'], dir);

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);

    expect(diffRefs).toHaveBeenCalledTimes(1);
    expect(diffRefs.mock.calls[0]![2]).toEqual([
      fs.realpathSync(pagesDir),
      fs.realpathSync(entitiesDir),
      fs.realpathSync(releaseStore.root),
    ]);
    // The plans root carries no `release` flag: its change never reaches the diff.
    expect(delta.pages.map((p) => p.path)).toEqual(['a.md']);
  });

  it('resolves a renamed page (diffRefs-flattened D+A pair) to clean deleted/created entries, not modified', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);

    fs.writeFileSync(path.join(pagesDir, 'old-name.md'), 'Content');
    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    const v1Id = Number(info1.lastInsertRowid);
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);

    fs.renameSync(path.join(pagesDir, 'old-name.md'), path.join(pagesDir, 'new-name.md'));
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    const v2Id = Number(info2.lastInsertRowid);
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'rename'], dir);

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);

    const byPath = new Map(delta.pages.map((p) => [p.path, p]));
    expect(byPath.get('old-name.md')?.op).toBe('deleted');
    expect(byPath.get('old-name.md')?.removed_sections[0]?.content).toBe('Content');
    expect(byPath.get('new-name.md')?.op).toBe('created');
    expect(byPath.get('new-name.md')?.added_sections[0]?.content).toBe('Content');
  });

  it('degrades a page with malformed historical frontmatter to file-level status instead of crashing the whole diff', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    const v1Id = Number(info1.lastInsertRowid);
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);

    // Malformed YAML frontmatter (unbalanced flow sequence) — gray-matter
    // throws parsing this. Simulates content committed before/outside the
    // app's own write-time validation.
    fs.writeFileSync(path.join(pagesDir, 'a.md'), '---\nfoo: [1, 2\n---\n# A v2');
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    const v2Id = Number(info2.lastInsertRowid);
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v2'], dir);

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);

    const aChange = delta.pages.find((p) => p.path === 'a.md');
    expect(aChange?.op).toBe('modified');
    expect(aChange?.modified_sections).toEqual([]);
    expect(aChange?.added_sections).toEqual([]);
  });

  it('degrades a real modification to file-level status (not a false "created") when reading one side\'s content fails', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const { releaseService, releaseStore, gitService } = buildReleaseService(pagesDir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    const v1Id = Number(info1.lastInsertRowid);
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);
    const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v2');
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    const v2Id = Number(info2.lastInsertRowid);
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v2'], dir);

    // Simulate a transient read failure on the OLD side only (a.md at v1 is
    // a real, existing commit — this is NOT a legitimate create/delete
    // boundary). `showFile`'s contract can't distinguish "doesn't exist at
    // this commit" from "failed for some other reason", so tryGitAnchoredDiff
    // must not trust pageSerializer.diff's null-based op inference here.
    const original = gitService.showFile.bind(gitService);
    vi.spyOn(gitService, 'showFile').mockImplementation(async (sha, absPath, precomputed) => {
      if (sha === shaA) return null;
      return original(sha, absPath, precomputed);
    });

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);

    const aChange = delta.pages.find((p) => p.path === 'a.md');
    expect(aChange?.op).toBe('modified'); // NOT 'created'
    expect(aChange?.added_sections).toEqual([]); // degraded, not a false full-content add
  });

  it('[section:s7554pgt] a release that predates git history (no backing file, slug = NULL) is RELEASE_CONTENT_UNAVAILABLE — no SQLite fallback', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const { releaseService } = buildReleaseService(pagesDir);

    // Two legacy releases in SQLite with no backing file/commit — the file
    // migration (045) leaves slug = NULL for rows born before this feature.
    const info1 = db
      .prepare(`INSERT INTO spec_release (name, description, created_by, created_at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('legacy-1', 'First', 'user');
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, description, created_by, created_at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('legacy-2', 'Second', 'user');

    await expect(
      releaseService.getReleaseDiff(Number(info1.lastInsertRowid), Number(info2.lastInsertRowid)),
    ).rejects.toMatchObject({ code: 'RELEASE_CONTENT_UNAVAILABLE', message: expect.stringContaining("'legacy-1'") });
    await expect(releaseService.getReleaseSnapshot(Number(info2.lastInsertRowid))).rejects.toMatchObject({
      code: 'RELEASE_CONTENT_UNAVAILABLE',
    });
  });

  it('[ac:ac-release-diff-dla-wydania-ktorego-plik][ac:ac-release-show-dla-wydania-ktorego-plik][ac:ac-release-show-wydania-zamrozonego-nie] a release whose file is written but never committed is RELEASE_CONTENT_UNAVAILABLE for diff and snapshot — the refusal names it; the frozen release before it reads on', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    const v1Id = Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run('v1', 'v1', 'First', 'user', new Date(0).toISOString()).lastInsertRowid,
    );
    releaseStore.write('v1', { name: 'v1', slug: 'v1', description: 'First', createdAt: new Date(0).toISOString(), createdBy: 'user', roots: ['pages'] });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);

    // v2's file stays uncommitted — a local marker, in no ref's history.
    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v2');
    const v2Id = Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run('v2', 'v2', 'Second', 'user', new Date(1).toISOString()).lastInsertRowid,
    );
    releaseStore.write('v2', { name: 'v2', slug: 'v2', description: 'Second', createdAt: new Date(1).toISOString(), createdBy: 'user', roots: ['pages'] });

    const refusal = { code: 'RELEASE_CONTENT_UNAVAILABLE', message: expect.stringContaining("'v2'") };
    await expect(releaseService.getReleaseDiff(v1Id, v2Id)).rejects.toMatchObject(refusal);
    await expect(releaseService.getReleaseSnapshot(v2Id)).rejects.toMatchObject(refusal);
    // v1 is frozen, its successor v2 has no marker — v1's state is the tree of
    // its OWN marker, so it reads on, unaffected by the missing successor.
    const v1Snap = await releaseService.getReleaseSnapshot(v1Id);
    expect(v1Snap.pages.map((p) => p.path)).toEqual(['a.md']);
    expect((v1Snap.pages[0]!.data as { content: string }).content).toBe('A v1');
    const v1State = await releaseService.readReleaseState(v1Id);
    expect(v1State.pages.map((p) => p.path)).toEqual(['a.md']);
    const unreleased = await releaseService.getUnreleasedDiff(v1Id);
    expect(unreleased.pages.map((p) => [p.path, p.op])).toEqual([['a.md', 'modified']]);
  });

  it('a marker that exists only in a shadow ref (refs/runs/*) does not count — RELEASE_CONTENT_UNAVAILABLE', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'base'], dir);
    await git(['checkout', '-b', 'shadow-work'], dir);
    releaseStore.write('v1', { name: 'v1', slug: 'v1', description: 'First', createdAt: new Date(0).toISOString(), createdBy: 'user', roots: ['pages'] });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1 in a shadow only'], dir);
    await git(['update-ref', 'refs/runs/r1', 'HEAD'], dir);
    await git(['checkout', 'main'], dir);
    await git(['branch', '-D', 'shadow-work'], dir);
    // The file is back on disk (uncommitted) so the marker search has a path to look for.
    releaseStore.write('v1', { name: 'v1', slug: 'v1', description: 'First', createdAt: new Date(0).toISOString(), createdBy: 'user', roots: ['pages'] });
    const v1Id = Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run('v1', 'v1', 'First', 'user', new Date(0).toISOString()).lastInsertRowid,
    );

    await expect(releaseService.getReleaseSnapshot(v1Id)).rejects.toMatchObject({ code: 'RELEASE_CONTENT_UNAVAILABLE' });
    await expect(releaseService.getReleaseDiff(null, v1Id)).rejects.toMatchObject({ code: 'RELEASE_CONTENT_UNAVAILABLE' });
  });

  it('[ac:ac-release-show-na-swiezym-klonie-bez-lo][ac:ac-release-diff-z-fromreleasename-null-n] on a fresh clone with an empty local database the snapshot and the initial diff come from git alone', async () => {
    const pagesDir = path.join(dir, 'pages');
    const entitiesDir = path.join(dir, '.claude4spec', 'entities');
    fs.mkdirSync(pagesDir, { recursive: true });
    fs.mkdirSync(path.join(entitiesDir, 'dto'), { recursive: true });
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);
    releaseService.setReleaseFlagRootDirs([pagesDir, entitiesDir]);
    // Only the `dto` type is active here; the entity store parses `<type>/<slug>.json`.
    const host = {
      getEntity: () => null,
      listEntities: () => [{ type: 'dto', payloadVersion: 1 }],
      diff: (_type: string, a: unknown, b: unknown) =>
        JSON.stringify(a) === JSON.stringify(b)
          ? { op: 'noop' }
          : { op: a === null ? 'created' : b === null ? 'deleted' : 'updated', changes: [] },
    } as unknown as PluginHost;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (releaseService as any).host = host;
    releaseService.setEntityStore({
      root: entitiesDir,
      parseRelPath: (rel: string) => {
        const m = /^([^/]+)\/([^/]+)\.json$/.exec(rel);
        return m ? { type: m[1]!, slug: m[2]! } : null;
      },
    } as unknown as import('./entity-store.js').EntityStore);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A\n\nA v1\n');
    fs.writeFileSync(
      path.join(entitiesDir, 'dto', 'user.json'),
      JSON.stringify({ slug: 'user', name: 'User', payloadVersion: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }),
    );
    releaseStore.write('v1', { name: 'v1', slug: 'v1', description: 'First', createdAt: new Date(0).toISOString(), createdBy: 'user', roots: ['pages'] });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);
    // Changes after the release: one committed without a marker — and one left uncommitted.
    fs.writeFileSync(path.join(pagesDir, 'b.md'), 'B v1');
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'terminal commit after v1, no marker'], dir);
    fs.writeFileSync(path.join(pagesDir, 'c.md'), 'C uncommitted');

    // The cache row only — no entity_version / file_version rows at all.
    const v1Id = Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run('v1', 'v1', 'First', 'user', new Date(0).toISOString()).lastInsertRowid,
    );
    expect((db.prepare(`SELECT COUNT(*) AS n FROM file_version`).get() as { n: number }).n).toBe(0);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM entity_version`).get() as { n: number }).n).toBe(0);

    const snap = await releaseService.getReleaseSnapshot(v1Id);
    expect(snap.release.name).toBe('v1');
    // v1's state is the tree of its marker — a.md only: neither the b.md
    // committed after it without a marker nor the uncommitted c.md.
    expect(snap.pages.map((p) => p.path)).toEqual(['a.md']);
    expect(snap.pages.every((p) => p.op === 'create')).toBe(true);
    expect((snap.pages[0]!.data as { content: string }).content).toBe('# A\n\nA v1\n');
    expect(snap.entities).toEqual([
      expect.objectContaining({ type: 'dto', slug: 'user', op: 'create', data: expect.objectContaining({ name: 'User' }) }),
    ]);
    expect(snap.entities[0]!.data).not.toHaveProperty('payloadVersion');
    expect(snap.serializer_versions).toMatchObject({ dto: '1' });

    const initial = await releaseService.getReleaseDiff(null, v1Id);
    expect(initial.from).toBeNull();
    expect(initial.to).toEqual({ id: v1Id, name: 'v1' });
    expect(initial.pages.map((p) => [p.path, p.op])).toEqual([['a.md', 'created']]);
    expect(initial.entities.map((e) => [e.type, e.slug, e.op])).toEqual([['dto', 'user', 'created']]);

    // The working tree is the current state: c.md is there, read off disk.
    const current = await releaseService.getWorkingTreeSnapshot();
    expect(current.release.name).toBe('current');
    expect(current.pages.map((p) => p.path)).toEqual(['a.md', 'b.md', 'c.md']);
    // Everything since v1's marker, committed or not.
    const unreleased = await releaseService.getUnreleasedDiff(v1Id);
    expect(unreleased.pages.map((p) => [p.path, p.op])).toEqual([
      ['b.md', 'created'],
      ['c.md', 'created'],
    ]);
  });

  it('[section:s7554pgt] no repository detected — the markers cannot resolve, so the diff is RELEASE_CONTENT_UNAVAILABLE, even if both releases have files', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    // M28: the gate is the detected repository, not `git.enabled` — drop the
    // repository the beforeEach created, so the project lies outside any.
    fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });

    await expect(
      releaseService.getReleaseDiff(Number(info1.lastInsertRowid), Number(info2.lastInsertRowid)),
    ).rejects.toMatchObject({ code: 'RELEASE_CONTENT_UNAVAILABLE' });
  });

  // 2.1.111 (M17 `x6t0b4q4`, M28 `n4itjpu6`): two adjacent releases whose
  // identity files land in the SAME commit share one marker. There is no
  // fallback any more: the diff is computed from git and is approximate —
  // here empty, since both states are the tree of the one shared marker.
  it('a marker shared by two releases gives an approximate diff from git — not a fallback, not an error', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);
    // A base commit before the shared marker.
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'base'], dir);

    // Both release-identity files AND a real content change land in one commit.
    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1 and v2 land together'], dir);

    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    const v1Id = Number(info1.lastInsertRowid);
    const v2Id = Number(info2.lastInsertRowid);

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);
    expect(delta.from).toEqual({ id: v1Id, name: 'v1' });
    expect(delta.to).toEqual({ id: v2Id, name: 'v2' });
    // Both sides read the shared marker's tree: no change between them.
    expect(delta.pages).toEqual([]);
  });

  // M17 defect (brief 0-1-123-to-next.md): when the `pages` root is configured
  // with dir='.' (the builtin default), it scopes the entire project root — so
  // the file-to-root attribution loop must not sweep .claude4spec/briefs,
  // .claude4spec/patches, or other internal .claude4spec/* files into the page
  // diff (briefs/patches are never releasable page content).
  it('excludes .claude4spec/* internal files when the pages root is the project root (dir=".")', async () => {
    // pages root IS the project root — reproduces the offending configuration.
    const { releaseService, releaseStore } = buildReleaseService(dir);

    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    const v1Id = Number(info1.lastInsertRowid);
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);

    fs.writeFileSync(path.join(dir, 'real-page.md'), '# Real page');
    fs.mkdirSync(path.join(dir, '.claude4spec/briefs'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec/briefs/some-brief.md'), '# Brief');
    fs.mkdirSync(path.join(dir, '.claude4spec/patches'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude4spec/patches/some-patch.md'), '# Patch');
    fs.writeFileSync(
      path.join(dir, '.claude4spec/config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'test', git: { enabled: true }, note: 'changed' }, null, 2),
    );
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    const v2Id = Number(info2.lastInsertRowid);
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v2'], dir);

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);

    const paths = delta.pages.map((p) => p.path);
    expect(paths).toContain('real-page.md');
    expect(paths.some((p) => p.startsWith('.claude4spec/'))).toBe(false);
  });

  // code-review fix (0-1-123-to-next): a dot-prefixed subtree can legitimately belong to a
  // MORE SPECIFIC releasable root nested inside a less-specific one (config.ts's dirsOverlap
  // explicitly allows this — the walker never reaches dot-dirs from the outer root, so it's
  // not a hazard). The attribution loop must keep trying other roots instead of dropping the
  // file the moment the first containing root's relPath has a dot segment.
  it('attributes a file to a more specific nested root instead of silently dropping it', async () => {
    const hiddenDir = path.join(dir, '.docs');
    const { releaseService, releaseStore } = buildReleaseServiceMultiRoot(
      ['pages', 'hidden'],
      [dir, hiddenDir],
    );

    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    const v1Id = Number(info1.lastInsertRowid);
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages', 'hidden'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);

    fs.mkdirSync(hiddenDir, { recursive: true });
    fs.writeFileSync(path.join(hiddenDir, 'foo.md'), '# Foo');
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    const v2Id = Number(info2.lastInsertRowid);
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages', 'hidden'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v2'], dir);

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);
    const byPath = new Map(delta.pages.map((p) => [p.path, p.op]));
    expect(byPath.get('foo.md')).toBe('created');
    expect(delta.pages.some((p) => p.path.startsWith('.docs/'))).toBe(false);
  });

  /**
   * 0.2.102 — the `paths` filter on the git track: each element becomes the
   * pathspec `<root.dir>/<relPath>`, and the pages that come back carry their
   * `rootId`. 2.1.111: git is the only track — the version tables play no part.
   */
  describe('`paths` filter — git track', () => {
    async function seedTwoRoots(): Promise<{
      releaseService: ReleaseService;
      v1Id: number;
      v2Id: number;
    }> {
      const pagesDir = path.join(dir, 'pages');
      const pluginsDir = path.join(dir, 'plugins');
      fs.mkdirSync(pagesDir, { recursive: true });
      fs.mkdirSync(pluginsDir, { recursive: true });
      const { releaseService, releaseStore } = buildReleaseServiceMultiRoot(
        ['pages', 'plugins'],
        [pagesDir, pluginsDir],
      );
      const files: Record<string, [string, string | null]> = {
        // key `<rootId>/<relPath>` → [v1 content, v2 content (null = deleted)]
        'pages/a.md': ['# A\n\nold\n', '# A\n\nnew\n'],
        'plugins/a.md': ['# PA\n\nold\n', '# PA\n\nnew\n'],
        'pages/b.md': ['# B\n\ngoing\n', null],
        'pages/same.md': ['# Same\n\nsteady\n', '# Same\n\nsteady\n'],
      };
      const abs = (key: string): string => path.join(dir, key);
      const cut = async (name: string, when: number): Promise<number> => {
        const id = Number(
          db
            .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
            .run(name, name, name, 'user').lastInsertRowid,
        );
        releaseStore.write(name, {
          name,
          slug: name,
          description: name,
          createdAt: new Date(when).toISOString(),
          createdBy: 'user',
          roots: ['pages', 'plugins'],
        });
        return id;
      };

      for (const [key, [v1]] of Object.entries(files)) fs.writeFileSync(abs(key), v1);
      const v1Id = await cut('v1', 0);
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v1'], dir);

      for (const [key, [, v2]] of Object.entries(files)) {
        if (v2 === null) fs.rmSync(abs(key));
        else fs.writeFileSync(abs(key), v2);
      }
      const v2Id = await cut('v2', 1);
      await git(['add', '-A'], dir);
      await git(['commit', '-m', 'v2'], dir);
      return { releaseService, v1Id, v2Id };
    }

    const ids = (pages: Array<{ rootId: string; path: string; op: string }>): string[] =>
      pages.map((p) => `${p.rootId}/${p.path}:${p.op}`).sort();

    it('[ac:ac-release-diff-z-filtrem-paths-zawieraj] one full key returns only that page, attributed to its root', async () => {
      const { releaseService, v1Id, v2Id } = await seedTwoRoots();
      const delta = await releaseService.getReleaseDiff(v1Id, v2Id, { paths: ['plugins/a.md'] });
      expect(ids(delta.pages)).toEqual(['plugins/a.md:modified']);
    });

    it('addresses a page that no longer exists on disk — the pathspec is not dropped', async () => {
      const { releaseService, v1Id, v2Id } = await seedTwoRoots();
      const delta = await releaseService.getReleaseDiff(v1Id, v2Id, { paths: ['pages/b.md'] });
      expect(ids(delta.pages)).toEqual(['pages/b.md:deleted']);
    });

    it('[ac:ac-release-diff-z-filtrem-paths-wskazuja] an unchanged page is absent, not an error', async () => {
      const { releaseService, v1Id, v2Id } = await seedTwoRoots();
      const delta = await releaseService.getReleaseDiff(v1Id, v2Id, { paths: ['pages/same.md'] });
      expect(delta.pages).toEqual([]);
    });

    it('each filter narrows the page set read from git — with no version rows at all', async () => {
      const { releaseService, v1Id, v2Id } = await seedTwoRoots();
      expect((db.prepare('SELECT COUNT(*) AS n FROM file_version').get() as { n: number }).n).toBe(0);
      const cases: Array<[Parameters<ReleaseService['getReleaseDiff']>[2], string[]]> = [
        [{ roots: ['plugins'] }, ['plugins/a.md:modified']],
        [{ paths: ['pages/a.md'] }, ['pages/a.md:modified']],
        [{ paths: ['pages/b.md', 'plugins/a.md'] }, ['pages/b.md:deleted', 'plugins/a.md:modified']],
        [{ paths: ['pages/same.md'] }, []],
      ];
      for (const [opts, expected] of cases) {
        expect(ids((await releaseService.getReleaseDiff(v1Id, v2Id, opts)).pages), JSON.stringify(opts)).toEqual(expected);
      }
      expect(ids((await releaseService.getReleaseDiff(v1Id, v2Id, { paths: ['pages/b.md'] })).pages)).toEqual([
        'pages/b.md:deleted',
      ]);
      expect(ids((await releaseService.getReleaseDiff(v1Id, v2Id)).pages)).toEqual([
        'pages/a.md:modified',
        'pages/b.md:deleted',
        'plugins/a.md:modified',
      ]);
    });
  });

  // code-review fix (0-1-123-to-next), kept for 2.1.8: a legacy `briefsDir` key (here the
  // degenerate empty string that once resolved briefsAbs to cwd itself and silently emptied
  // the whole diff) is ignored now — the briefs system root sits at its fixed dir.
  it('does not silently drop every page when config carries a legacy empty briefsDir', async () => {
    const pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.claude4spec/config.json'),
      JSON.stringify(
        { $schemaVersion: 4, name: 'test', git: { enabled: true }, briefsDir: '' },
        null,
        2,
      ),
    );
    const { releaseService, releaseStore } = buildReleaseService(pagesDir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
    const info1 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v1', 'v1', 'First', 'user');
    const v1Id = Number(info1.lastInsertRowid);
    releaseStore.write('v1', {
      name: 'v1',
      slug: 'v1',
      description: 'First',
      createdAt: new Date(0).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v1'], dir);

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v2');
    const info2 = db
      .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
      .run('v2', 'v2', 'Second', 'user');
    const v2Id = Number(info2.lastInsertRowid);
    releaseStore.write('v2', {
      name: 'v2',
      slug: 'v2',
      description: 'Second',
      createdAt: new Date(1).toISOString(),
      createdBy: 'user',
      roots: ['pages'],
    });
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'v2'], dir);

    const delta = await releaseService.getReleaseDiff(v1Id, v2Id);
    expect(delta.pages.some((p) => p.path === 'a.md' && p.op === 'modified')).toBe(true);
  });

  describe('2.1.125 release state = the tree of the release\'s own marker', () => {
    it('each release resolves to its OWN marker — never HEAD, never a successor\'s marker, whatever the axis or the ids say', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService, releaseStore } = buildReleaseService(pagesDir);
      const insert = db.prepare(
        `INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, 'user', ?)`,
      );
      const file = (name: string, createdAt: string) =>
        releaseStore.write(name, { name, slug: name, description: name, createdAt, createdBy: 'user', roots: ['pages'] });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'base'], dir);
      insert.run('local', 'local', 'Local', '2026-07-09T10:00:00.000Z');
      file('local', '2026-07-09T10:00:00.000Z');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'local'], dir);
      const localMarker = (await git(['rev-parse', 'HEAD'], dir)).trim();
      // Pulled in through git afterwards: higher id, but created before `local`.
      insert.run('pulled', 'pulled', 'Pulled', '2026-07-01T10:00:00.000Z');
      file('pulled', '2026-07-01T10:00:00.000Z');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'pulled'], dir);
      const pulledMarker = (await git(['rev-parse', 'HEAD'], dir)).trim();
      // A commit without a marker on top: HEAD moves, no release's state does.
      fs.writeFileSync(path.join(pagesDir, 'later.md'), 'later');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'no marker'], dir);
      const row = (name: string) => db.prepare(`SELECT * FROM spec_release WHERE name = ?`).get(name);
      const state = (r: unknown) =>
        (releaseService as unknown as { resolveReleaseState(r: unknown): Promise<string> }).resolveReleaseState(r);
      // `local` is the latest on the axis — still its own marker, not HEAD.
      expect(await state(row('local'))).toBe(localMarker);
      // `pulled` sits before `local` on the axis — its own marker, not `local`'s.
      expect(await state(row('pulled'))).toBe(pulledMarker);
    });

    it('[ac:ac-zmiana-zacommitowana-po-wydaniu-va-a] a plain `git commit` between two release markers is in the delta of the NEXT release, not of the older one', async () => {
      // snapshot(vN) is the tree of vN's own marker: a plain terminal `git
      // commit` made after v2 but before v3 is not in v2's state, so it shows
      // up in release_diff(v2, v3) (and v1..v3), never in v1..v2.
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService, releaseStore } = buildReleaseService(pagesDir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
      const info1 = db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
        .run('v1', 'v1', 'First', 'user');
      const v1Id = Number(info1.lastInsertRowid);
      releaseStore.write('v1', {
        name: 'v1',
        slug: 'v1',
        description: 'First',
        createdAt: new Date(0).toISOString(),
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v1'], dir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v2');
      const info2 = db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
        .run('v2', 'v2', 'Second', 'user');
      const v2Id = Number(info2.lastInsertRowid);
      releaseStore.write('v2', {
        name: 'v2',
        slug: 'v2',
        description: 'Second',
        createdAt: new Date(1).toISOString(),
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v2 (its own marker commit)'], dir);

      // A plain terminal commit, no release created for it — this lands
      // BETWEEN v2's marker and v3's marker, on a page v3 leaves as it is.
      fs.writeFileSync(path.join(pagesDir, 'b.md'), 'B implicit');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'implicit terminal commit, no release'], dir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v3');
      const info3 = db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
        .run('v3', 'v3', 'Third', 'user');
      const v3Id = Number(info3.lastInsertRowid);
      releaseStore.write('v3', {
        name: 'v3',
        slug: 'v3',
        description: 'Third',
        createdAt: new Date(2).toISOString(),
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v3 (its own marker commit)'], dir);

      // v1..v2 ends at v2's own marker: a.md as v2 committed it, no b.md.
      const delta12 = await releaseService.getReleaseDiff(v1Id, v2Id);
      expect(delta12.pages.map((p) => [p.path, p.op])).toEqual([['a.md', 'modified']]);
      const lines12 = delta12.pages[0]?.modified_sections[0]?.line_diff.lines ?? [];
      expect(lines12.some((l) => l.op === 'added' && l.content === 'A v2')).toBe(true);

      // v2..v3 carries the change committed between the markers.
      const delta23 = await releaseService.getReleaseDiff(v2Id, v3Id);
      expect(delta23.pages.map((p) => [p.path, p.op])).toEqual([
        ['a.md', 'modified'],
        ['b.md', 'created'],
      ]);
      const delta13 = await releaseService.getReleaseDiff(v1Id, v3Id);
      expect(delta13.pages.some((p) => p.path === 'b.md' && p.op === 'created')).toBe(true);

      // The frozen v2 reads its own marker's tree: no b.md.
      expect((await releaseService.getReleaseSnapshot(v2Id)).pages.map((p) => p.path)).toEqual(['a.md']);
    });

    it('[ac:ac-po-commicie-bez-markera-release-show-najnowszego] a commit without a marker after the LATEST release leaves its state as it was — the change is unreleased, not in the release', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService, releaseStore } = buildReleaseService(pagesDir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
      const info1 = db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
        .run('v1', 'v1', 'First', 'user');
      const v1Id = Number(info1.lastInsertRowid);
      releaseStore.write('v1', {
        name: 'v1',
        slug: 'v1',
        description: 'First',
        createdAt: new Date(0).toISOString(),
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v1'], dir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v2');
      const info2 = db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
        .run('v2', 'v2', 'Second', 'user');
      const v2Id = Number(info2.lastInsertRowid);
      releaseStore.write('v2', {
        name: 'v2',
        slug: 'v2',
        description: 'Second',
        createdAt: new Date(1).toISOString(),
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v2 (its own marker commit)'], dir);

      const stateBefore = await releaseService.readReleaseState(v2Id);
      const snapBefore = await releaseService.getReleaseSnapshot(v2Id);
      expect(stateBefore.pages.map((p) => p.path)).toEqual(['a.md']);

      // v2 IS the latest release — one more plain commit after it, no marker.
      fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A latest (post-v2 implicit commit)');
      fs.writeFileSync(path.join(pagesDir, 'b.md'), 'B after v2');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'implicit terminal commit after latest release'], dir);

      // The same answer — from this service and from a fresh one with no cache.
      const { releaseService: fresh } = buildReleaseService(pagesDir);
      for (const svc of [releaseService, fresh]) {
        const stateAfter = await svc.readReleaseState(v2Id);
        expect({ ...stateAfter, release: undefined }).toEqual({ ...stateBefore, release: undefined });
        expect(await svc.getReleaseSnapshot(v2Id)).toEqual(snapBefore);
      }

      // v1..v2 ends at v2's marker: the post-v2 commit is not in it.
      const delta = await releaseService.getReleaseDiff(v1Id, v2Id);
      expect(delta.pages.map((p) => [p.path, p.op])).toEqual([['a.md', 'modified']]);
      const lines = delta.pages[0]?.modified_sections[0]?.line_diff.lines ?? [];
      expect(lines.some((l) => l.op === 'added' && l.content === 'A v2')).toBe(true);
      expect(lines.some((l) => l.content === 'A latest (post-v2 implicit commit)')).toBe(false);

      // It is unreleased: v2..current carries it.
      const unreleased = await releaseService.getUnreleasedDiff(v2Id);
      expect(unreleased.pages.map((p) => [p.path, p.op])).toEqual([
        ['a.md', 'modified'],
        ['b.md', 'created'],
      ]);
    });

    it('getUnreleasedDiff git-anchored fast path: `:to=current` picks up UNCOMMITTED working-tree changes since the release\'s marker, including a brand-new untracked page', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService, releaseStore } = buildReleaseService(pagesDir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
      const info1 = db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
        .run('v1', 'v1', 'First', 'user');
      const v1Id = Number(info1.lastInsertRowid);
      releaseStore.write('v1', {
        name: 'v1',
        slug: 'v1',
        description: 'First',
        createdAt: new Date(0).toISOString(),
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v1 (latest, its own marker)'], dir);

      // Uncommitted since v1's marker: a.md modified, b.md created and never
      // `git add`ed (must still surface via the untracked-file merge in
      // diffRefToWorkingTree).
      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A working tree');
      fs.writeFileSync(path.join(pagesDir, 'b.md'), '# B new, untracked');

      const delta = await releaseService.getUnreleasedDiff(v1Id);
      expect(delta.from).toEqual({ id: v1Id, name: 'v1' });
      expect(delta.to).toEqual({ id: 0, name: 'current' });
      const byPath = new Map(delta.pages.map((p) => [p.path, p]));
      expect(byPath.get('a.md')?.op).toBe('modified');
      expect(byPath.get('b.md')?.op).toBe('created');
    });

    it('[review:rev-0001][section:0jsqpl74] getUnreleasedDiff git-anchored fast path probes the repository once for its file list and every old-side read — no second `detect()` inside `diffRefToWorkingTree`', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService, releaseStore, gitService } = buildReleaseService(pagesDir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1');
      const info1 = db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
        .run('v1', 'v1', 'First', 'user');
      const v1Id = Number(info1.lastInsertRowid);
      releaseStore.write('v1', {
        name: 'v1',
        slug: 'v1',
        description: 'First',
        createdAt: new Date(0).toISOString(),
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v1 (latest, its own marker)'], dir);
      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A working tree');

      const probeRepo = vi.spyOn(gitService, 'probeRepo');
      const diffRefToWorkingTree = vi.spyOn(gitService, 'diffRefToWorkingTree');
      const showFile = vi.spyOn(gitService, 'showFile');
      const openBlobReader = vi.spyOn(gitService, 'openBlobReader');

      const delta = await releaseService.getUnreleasedDiff(v1Id);
      expect(delta.pages.find((p) => p.path === 'a.md')?.op).toBe('modified');

      expect(probeRepo).toHaveBeenCalledTimes(1);
      const probe = await probeRepo.mock.results[0]!.value;
      expect(probe).toMatchObject({ detected: true });
      expect(diffRefToWorkingTree).toHaveBeenCalledTimes(1);
      expect(diffRefToWorkingTree.mock.calls[0]![2]).toBe(probe);
      // Every old-side read goes through ONE batch reader on that probe — no `show` per file.
      expect(openBlobReader).toHaveBeenCalledTimes(1);
      expect(openBlobReader.mock.calls[0]![0]).toBe(probe);
      expect(showFile).not.toHaveBeenCalled();
    });
  });

  /**
   * 0.2.77 — the timeline groups by release, which makes `createRelease()`'s
   * sweep a VISIBLE move rather than an internal bookkeeping detail.
   */
  describe('createRelease and the "Unreleased" group', () => {
    it('[ac:ac-po-createrelease-grupa-niewydane-na-t] moves every unreleased entry into the new release in one step', () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService } = buildReleaseService(pagesDir);

      const insert = db.prepare(
        `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by, release_id, serializer_version, op)
         VALUES ('endpoint', ?, ?, '{}', 'user', NULL, 'v1', 'create')`,
      );
      insert.run('e1', 1);
      insert.run('e2', 1);
      insert.run('e2', 2);

      const unreleased = () =>
        (db.prepare(`SELECT COUNT(*) AS n FROM entity_version WHERE release_id IS NULL`).get() as { n: number }).n;
      expect(unreleased()).toBe(3);

      const rel = releaseService.createRelease({ name: 'v1', description: 'First' }, 'user');

      /**
       * ONE `UPDATE` sets `release_id` on all of them, which is what makes this a
       * single move on the timeline rather than three rows migrating one by one.
       * Afterwards the "Unreleased" group is EMPTY — not merely smaller — and its
       * former contents stand under the new release's heading.
       */
      expect(unreleased()).toBe(0);
      const moved = db
        .prepare(`SELECT COUNT(*) AS n FROM entity_version WHERE release_id = ?`)
        .get(rel.id) as { n: number };
      expect(moved.n).toBe(3);
    });
  });

  /**
   * 2.1.125 (M17 `6uqvirjb`, `aqx0bod3`): `updateRelease` edits `name` and
   * `description` of the latest release in ONE transaction (the latest check
   * and the write), keeps the release file in sync and commits nothing; the
   * unreleased work stays unreleased — it enters the next release.
   */
  describe('2.1.125 updateRelease — one transaction, no pull', () => {
    it('a release created before the edit makes it RELEASE_FROZEN and nothing is written', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService } = buildReleaseService(pagesDir);

      const v1 = releaseService.createRelease({ name: 'v1', description: 'First' }, 'user');
      releaseService.createRelease({ name: 'v2', description: 'Second' }, 'user');

      await expect(
        releaseService.updateRelease({ releaseName: v1.name, name: 'v1-renamed', description: 'edited' }),
      ).rejects.toMatchObject({ code: 'RELEASE_FROZEN' });
      expect(releaseService.getRelease('v1').description).toBe('First');
      expect(fs.existsSync(path.join(dir, '.claude4spec', 'releases', 'v1-renamed.json'))).toBe(false);
    });

    it('[ac:ac-walidacja-updaterelease-w-transakcji-zapisu] a valid rename with an invalid description or a conflicting name is refused as a whole — nothing of the edit is written', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService } = buildReleaseService(pagesDir);
      const releasesDir = path.join(dir, '.claude4spec', 'releases');

      releaseService.createRelease({ name: 'v0', description: 'Zero' }, 'user');
      const v1 = releaseService.createRelease({ name: 'v1', description: 'First' }, 'user');

      // A valid name together with a description over the limit: the rename
      // is validated in the same transaction as the write, so it is not kept.
      await expect(
        releaseService.updateRelease({
          releaseName: v1.name,
          name: 'v1-renamed',
          description: 'x'.repeat(MAX_RELEASE_DESCRIPTION_LENGTH + 1),
        }),
      ).rejects.toMatchObject({ code: 'RELEASE_DESCRIPTION_TOO_LONG' });
      // A valid description together with a name another release already has.
      await expect(
        releaseService.updateRelease({ releaseName: v1.name, name: 'v0', description: 'edited' }),
      ).rejects.toMatchObject({ code: 'RELEASE_NAME_CONFLICT' });

      const after = releaseService.getRelease('v1');
      expect(after.name).toBe('v1');
      expect(after.description).toBe('First');
      expect(fs.existsSync(path.join(releasesDir, 'v1.json'))).toBe(true);
      expect(fs.existsSync(path.join(releasesDir, 'v1-renamed.json'))).toBe(false);
      expect(JSON.parse(fs.readFileSync(path.join(releasesDir, 'v1.json'), 'utf8'))).toMatchObject({
        name: 'v1',
        description: 'First',
      });
    });

    it('a rename moves the release file, commits nothing and leaves the unreleased work unreleased', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService } = buildReleaseService(pagesDir);

      const v1 = releaseService.createRelease({ name: 'v1', description: 'First' }, 'user');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'baseline (v1 identity file)'], dir);
      const head = (await git(['rev-parse', 'HEAD'], dir)).trim();
      db.prepare(
        `INSERT INTO entity_version (entity_type, entity_slug, version, data, changed_by, release_id, serializer_version, op)
         VALUES ('endpoint', 'e1', 1, '{}', 'user', NULL, 'v1', 'create')`,
      ).run();

      const result = await releaseService.updateRelease({ releaseName: v1.name, name: 'v1-renamed' });

      expect(result.name).toBe('v1-renamed');
      expect(result).not.toHaveProperty('gitSync');
      expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(head);
      expect(fs.existsSync(path.join(dir, '.claude4spec', 'releases', 'v1-renamed.json'))).toBe(true);
      expect(fs.existsSync(path.join(dir, '.claude4spec', 'releases', 'v1.json'))).toBe(false);
      const unreleased = db
        .prepare(`SELECT COUNT(*) AS n FROM entity_version WHERE release_id IS NULL`)
        .get() as { n: number };
      expect(unreleased.n).toBe(1);
    });
  });

  /**
   * 2.1.45 (M17 L2 zbc9jdnr, d8871ce9; L5 m17ui001 "Stan") — the unreleased
   * counter is the delta of the working tree against the tree of the newest
   * release's marker (2.1.125, `0v4jn7hz`): work committed after the marker
   * and uncommitted work alike, so a commit leaves it as it was. A git change made outside
   * the app emits no event, so the `/releases` list shows it on its next fetch:
   * these tests read the counter exactly as that fetch does — the newest release
   * from `GET /api/releases` (head of the newest-first list), then the light
   * delta `GET /api/releases/<newest>/diff/current?view=operation&summaryOnly=true`
   * summed by `unreleasedCountOf`. The client half (a reopened list shows the
   * fresh value) is in `src/client/components/ReleasesPage.render.test.ts`.
   */
  describe('unreleased counter after git changes made outside the app (2.1.45)', () => {
    function insertReleaseRow(name: string, createdAt: string): number {
      return Number(
        db
          .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
          .run(name, name, `Release ${name}`, 'user', createdAt).lastInsertRowid,
      );
    }

    async function counterAsListFetchesIt(releaseService: ReleaseService): Promise<{ newest: string; count: number }> {
      const app = express().use(express.json()).use('/api/releases', releasesRouter(releaseService)).use(errorHandler);
      const list = await request(app).get('/api/releases');
      expect(list.status).toBe(200);
      const newest = (list.body.releases as Array<{ name: string }>)[0]!.name;
      const res = await request(app).get(
        `/api/releases/${encodeURIComponent(newest)}/diff/current?view=operation&summaryOnly=true`,
      );
      expect(res.status).toBe(200);
      return { newest, count: unreleasedCountOf(res.body.data.total) };
    }

    it('[ac:ac-licznik-niezreleasowanych-zmian-ma-te] committing from a terminal the changes made since the last release leaves them unreleased — the counter the reopened list reads stays as it was', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService, releaseStore } = buildReleaseService(pagesDir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A v1');
      insertReleaseRow('v1', '2026-01-01T00:00:00.000Z');
      releaseStore.write('v1', {
        name: 'v1',
        slug: 'v1',
        description: 'Release v1',
        createdAt: '2026-01-01T00:00:00.000Z',
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v1'], dir);

      // Work since the last release: one page edited, one page added.
      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A edited after v1');
      fs.writeFileSync(path.join(pagesDir, 'b.md'), '# B new after v1');
      expect(await counterAsListFetchesIt(releaseService)).toEqual({ newest: 'v1', count: 2 });

      // A plain commit from the terminal — no release, no marker: `current` is
      // the working tree against v1's marker, so the commit changes nothing.
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'terminal commit'], dir);

      expect(await counterAsListFetchesIt(releaseService)).toEqual({ newest: 'v1', count: 2 });
    });

    it("[ac:ac-po-merge-u-gita-ktory-przyniosl-plik] a git merge that brings a release file which becomes the newest together with content changes leaves the counter the reopened list reads at 0", async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const { releaseService, releaseStore } = buildReleaseService(pagesDir);

      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A v1');
      fs.writeFileSync(path.join(pagesDir, 'c.md'), '# C v1');
      insertReleaseRow('v1', '2026-01-01T00:00:00.000Z');
      releaseStore.write('v1', {
        name: 'v1',
        slug: 'v1',
        description: 'Release v1',
        createdAt: '2026-01-01T00:00:00.000Z',
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v1'], dir);
      const v1Sha = (await git(['rev-parse', 'HEAD'], dir)).trim();

      // Another line of work: content changes plus release v2's file, newer on the axis.
      await git(['checkout', '-b', 'feature'], dir);
      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A changed on feature');
      fs.writeFileSync(path.join(pagesDir, 'd.md'), '# D added on feature');
      releaseStore.write('v2', {
        name: 'v2',
        slug: 'v2',
        description: 'Release v2',
        createdAt: '2026-02-01T00:00:00.000Z',
        createdBy: 'user',
        roots: ['pages'],
      });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'v2 with content'], dir);

      // Meanwhile on main: an unrelated committed change outside the release's
      // roots, so the merge is a real merge commit without touching the counter.
      await git(['checkout', 'main'], dir);
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'notes on main');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'main work'], dir);

      await git(['merge', '--no-ff', '--no-edit', 'feature'], dir);
      // The release-file indexer puts the pulled release on the axis (M29) — here
      // directly as its cache row; it assigns it no versions.
      insertReleaseRow('v2', '2026-02-01T00:00:00.000Z');

      // The merge brought content changes alongside the release file…
      const merged = (await git(['diff', '--name-only', v1Sha, 'HEAD'], dir)).split('\n');
      expect(merged).toEqual(expect.arrayContaining(['pages/a.md', 'pages/d.md', '.claude4spec/releases/v2.json', 'notes.txt']));
      const parents = (await git(['rev-list', '--parents', '-n', '1', 'HEAD'], dir)).trim().split(' ');
      expect(parents).toHaveLength(3);
      // …and the pulled release is the newest: the counter reads 0.
      expect(await counterAsListFetchesIt(releaseService)).toEqual({ newest: 'v2', count: 0 });
    });
  });
});
