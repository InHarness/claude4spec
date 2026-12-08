/**
 * 2.1.129 (M17 `al781pxg`, M28 `peiriksv`) — `releaseService.readReleaseFile`:
 * one file of a release-flag root read from the tree of the release's
 * commit-marker (`x6t0b4q4`) through `gitService.readFileAtRef`, never from
 * disk; `path-not-found` for a file outside that tree, `truncated` over the
 * read limit, `RELEASE_CONTENT_UNAVAILABLE` for a release without a marker.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import type { Release } from '../../shared/entities.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

const fakeHost = { getEntity: () => null, listEntities: () => [] } as unknown as PluginHost;
const fakePagesService = {} as unknown as PagesService;
const fakeFileSerializer = new FileSerializer(fakePagesService);
const fakeVersions = {} as unknown as VersionService;
const fakeFileVersions = { assignToRelease: () => {} } as unknown as FileVersionService;
const fakeRawReader = {} as unknown as RawEntityReader;
const fakeTagsService = {} as unknown as TagsService;

describe('ReleaseService.readReleaseFile (2.1.129, M17 al781pxg)', () => {
  let dir: string;
  let pagesDir: string;
  let db: Database.Database;
  let releaseService: ReleaseService;
  let releaseStore: ReleaseFileStore;

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-release-read-file-')));
    db = new Database(':memory:');
    runMigrations(db);
    await git(['init', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.claude4spec', 'config.json'),
      JSON.stringify({ $schemaVersion: 4, name: 'test', git: { enabled: true } }, null, 2),
    );
    pagesDir = path.join(dir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });

    const releasesWatcher = { suppress: () => {} } as SelfWriteSuppressor;
    releaseStore = new ReleaseFileStore(dir, '.claude4spec/releases', releasesWatcher);
    releaseStore.ensureRoot();
    releaseService = new ReleaseService(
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
    releaseService.setGitService(new GitService(dir, [pagesDir]));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Inserts the release row and writes its release file (uncommitted). */
  function addRelease(name: string, at: number): Release {
    const createdAt = new Date(at).toISOString();
    const id = Number(
      db
        .prepare(`INSERT INTO spec_release (name, slug, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)`)
        .run(name, name, name, 'user', createdAt).lastInsertRowid,
    );
    releaseStore.write(name, { name, slug: name, description: name, createdAt, createdBy: 'user', roots: ['pages'] });
    return { id, name, description: name, createdBy: 'user', createdAt };
  }

  async function commitAll(message: string): Promise<void> {
    await git(['add', '.'], dir);
    await git(['commit', '-m', message], dir);
  }

  it('[ac:ac-readreleasefile-zwraca-tresc-pliku-z] returns the content from the tree of the release marker, not from disk: a file changed on disk after the release comes back as it was at the release', async () => {
    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1\n');
    const v1 = addRelease('v1', 0);
    await commitAll('v1');

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A changed on disk\n');

    expect(await releaseService.readReleaseFile(v1, 'pages', 'a.md')).toEqual({ kind: 'ok', content: 'A v1\n', truncated: false });
  });

  it('[ac:ac-commit-dodany-po-markerze-wydania-nie] a commit added after the release marker does not change what readReleaseFile returns for that release', async () => {
    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1\n');
    const v1 = addRelease('v1', 0);
    await commitAll('v1');
    const before = await releaseService.readReleaseFile(v1, 'pages', 'a.md');

    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A after the marker\n');
    fs.writeFileSync(path.join(pagesDir, 'b.md'), 'B after the marker\n');
    await commitAll('after the marker');

    expect(await releaseService.readReleaseFile(v1, 'pages', 'a.md')).toEqual(before);
    expect(before).toEqual({ kind: 'ok', content: 'A v1\n', truncated: false });
    expect(await releaseService.readReleaseFile(v1, 'pages', 'b.md')).toEqual({ kind: 'path-not-found' });
  });

  it('[ac:ac-readreleasefile-dla-pliku-ktorego-nie] a file absent from the tree of the release marker is path-not-found, also when it exists on disk', async () => {
    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1\n');
    const v1 = addRelease('v1', 0);
    await commitAll('v1');

    fs.writeFileSync(path.join(pagesDir, 'c.md'), 'only on disk\n');
    expect(fs.existsSync(path.join(pagesDir, 'c.md'))).toBe(true);
    expect(await releaseService.readReleaseFile(v1, 'pages', 'c.md')).toEqual({ kind: 'path-not-found' });
    // Outside the release pathspecs: an unknown root, a path escaping its root.
    expect(await releaseService.readReleaseFile(v1, 'no-such-root', 'a.md')).toEqual({ kind: 'path-not-found' });
    expect(await releaseService.readReleaseFile(v1, 'pages', '../.claude4spec/config.json')).toEqual({ kind: 'path-not-found' });
  });

  it('[ac:ac-readreleasefile-dla-pliku-dluzszego-n] a file longer than the read limit comes back cut, with truncated, not refused', async () => {
    fs.writeFileSync(path.join(pagesDir, 'big.md'), 'x'.repeat(100));
    const v1 = addRelease('v1', 0);
    await commitAll('v1');

    expect(await releaseService.readReleaseFile(v1, 'pages', 'big.md', { limit: 10 })).toEqual({
      kind: 'ok',
      content: 'x'.repeat(10),
      truncated: true,
    });
    expect(await releaseService.readReleaseFile(v1, 'pages', 'big.md')).toEqual({ kind: 'ok', content: 'x'.repeat(100), truncated: false });
  });

  it('[ac:ac-readreleasefile-dla-wydania-ktorego-p] a release whose file is in no ref history outside the shadow namespace is refused RELEASE_CONTENT_UNAVAILABLE — uncommitted, or only in a shadow ref', async () => {
    fs.writeFileSync(path.join(pagesDir, 'a.md'), 'A v1\n');
    await commitAll('base');

    // Uncommitted release file: a local marker.
    const v1 = addRelease('v1', 0);
    await expect(releaseService.readReleaseFile(v1, 'pages', 'a.md')).rejects.toMatchObject({
      code: 'RELEASE_CONTENT_UNAVAILABLE',
      message: expect.stringContaining("'v1'"),
    });

    // The release file committed only into a shadow ref (refs/runs/*).
    await git(['checkout', '-b', 'shadow-work'], dir);
    await commitAll('v1 in a shadow only');
    await git(['update-ref', 'refs/runs/r1', 'HEAD'], dir);
    await git(['checkout', 'main'], dir);
    await git(['branch', '-D', 'shadow-work'], dir);
    releaseStore.write('v1', { name: 'v1', slug: 'v1', description: 'v1', createdAt: new Date(0).toISOString(), createdBy: 'user', roots: ['pages'] });
    await expect(releaseService.readReleaseFile(v1, 'pages', 'a.md')).rejects.toMatchObject({ code: 'RELEASE_CONTENT_UNAVAILABLE' });
  });

  it('[section:al781pxg] reads a file of a file-branch root (a workflow description root) from the marker tree', async () => {
    const workflowDir = path.join(dir, 'workflow');
    fs.mkdirSync(workflowDir, { recursive: true });
    fs.writeFileSync(path.join(workflowDir, 'workflow.json'), '{"$schema":"c4s-workflow/1"}\n');
    releaseService.setFileRoots([{ rootId: 'workflow', dir: workflowDir }]);
    const v1 = addRelease('v1', 0);
    await commitAll('v1');

    fs.writeFileSync(path.join(workflowDir, 'workflow.json'), '{"$schema":"c4s-workflow/1","edited":true}\n');

    expect(await releaseService.readReleaseFile(v1, 'workflow', 'workflow.json')).toEqual({
      kind: 'ok',
      content: '{"$schema":"c4s-workflow/1"}\n',
      truncated: false,
    });
  });
});
