/**
 * The cost of `release_diff` / release snapshots on a large specification.
 *
 * A snapshot used to read every file of the specification, one `git show`
 * process per file, on every call — with thousands of entity files a single
 * `release_diff` kept the server busy for minutes. These tests pin the cheaper
 * shape without changing what the operations answer:
 *   - a diff reads the snapshot rows of its own delta only, and a pages-only
 *     diff reads no entity file at all;
 *   - the answer equals the projection over FULL snapshots;
 *   - a full release snapshot is computed once per commit (cached, concurrent
 *     requests shared) and a new commit is a new state;
 *   - the release marker lookup does not run `detect()` and is cached by HEAD.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import { projectReleaseDiff } from '../mcp/release-tools/projection.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { EntityStore } from './entity-store.js';
import { FileSerializer } from './file-serializer.js';
import type { FileVersionService } from './file-version.js';
import { GitService } from './git.js';
import { recordBlobReads } from '../../../tests/helpers/record-blob-reads.js';
import type { PagesService } from './pages.js';
import { releaseDiffOperation } from './release-operations.js';
import { ReleaseFileStore } from './release-store.js';
import { ReleaseService } from './release.js';
import type { TagsService } from './tags.js';
import type { VersionService } from './versions.js';

const ACTIVE = [{ type: 'endpoint', payloadVersion: 1 }];
const fakeHost = {
  listEntities: () => ACTIVE,
  getEntity: (type: string) => ACTIVE.find((m) => m.type === type) ?? null,
  diff: (type: string, a: unknown, b: unknown) => diffEntity(fakeHost, type, a, b),
} as unknown as PluginHost;
const fakePagesService = {} as unknown as PagesService;

describe('release snapshots — scope, cache and cost', () => {
  let dir: string;
  let pagesDir: string;
  let entitiesDir: string;
  let db: Database.Database;
  let gitService: GitService;
  let releases: ReleaseService;
  let v1Id: number;
  let v2Id: number;

  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir }).toString().trim();
  const writePage = (rel: string, text: string) => fs.writeFileSync(path.join(pagesDir, rel), text);
  const writeEntity = (slug: string, data: unknown) => {
    fs.mkdirSync(path.join(entitiesDir, 'endpoint'), { recursive: true });
    fs.writeFileSync(path.join(entitiesDir, 'endpoint', `${slug}.json`), JSON.stringify(data));
  };

  function buildService(): ReleaseService {
    const service = new ReleaseService(
      db,
      fakeHost,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      new FileSerializer(fakePagesService),
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      fakePagesService,
      () => null,
      dir,
      ['pages'],
      [pagesDir],
    );
    service.setEntityStore({
      root: entitiesDir,
      parseRelPath: (rel: string) => {
        const m = /^([^/]+)\/([^/]+)\.json$/.exec(rel);
        return m ? { type: m[1]!, slug: m[2]! } : null;
      },
    } as unknown as EntityStore);
    service.setReleaseFlagRootDirs([pagesDir, entitiesDir]);
    const store = new ReleaseFileStore(dir, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    store.ensureRoot();
    service.setReleaseStore(store);
    service.setGitService(gitService);
    return service;
  }

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-rel-snap-scope-')));
    pagesDir = path.join(dir, 'pages');
    entitiesDir = path.join(dir, '.claude4spec', 'entities');
    fs.mkdirSync(pagesDir, { recursive: true });
    fs.mkdirSync(entitiesDir, { recursive: true });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), JSON.stringify({ $schemaVersion: 4, name: 'test' }));
    db = new Database(':memory:');
    runMigrations(db);
    gitService = new GitService(dir, [pagesDir]);
    releases = buildService();

    writePage('a.md', '# A\n\nfirst\n');
    writePage('b.md', '# B\n\nuntouched\n');
    writeEntity('e-1', { slug: 'e-1', name: 'E1' });
    writeEntity('e-2', { slug: 'e-2', name: 'E2' });
    v1Id = releases.createRelease({ name: 'v1', description: 'First' }, 'user').id;
    git('add', '-A');
    git('commit', '-q', '-m', 'v1');

    writePage('a.md', '# A\n\nsecond\n');
    writeEntity('e-1', { slug: 'e-1', name: 'E1 renamed' });
    v2Id = releases.createRelease({ name: 'v2', description: 'Second' }, 'user').id;
    git('add', '-A');
    git('commit', '-q', '-m', 'v2');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const deps = () => ({ releaseService: releases, roots: () => [{ id: 'pages' }] });

  it('release_diff reads the snapshot rows of its own delta only, and answers as over full snapshots', async () => {
    const { reads } = recordBlobReads(gitService);
    const diff = await releaseDiffOperation(deps(), { fromReleaseName: 'v1', toReleaseName: 'v2' });

    expect(diff.entities?.map((e) => `${e.slug}:${e.op}`)).toEqual(['e-1:update']);
    expect(diff.pages?.map((p) => `${p.path}:${p.op}`)).toEqual(['a.md:update']);
    // Nothing outside the delta is read: neither the untouched page nor the untouched entity.
    const readPaths = reads.map(([, p]) => path.relative(dir, p));
    expect(readPaths.some((p) => p.endsWith('b.md'))).toBe(false);
    expect(readPaths.some((p) => p.endsWith('e-2.json'))).toBe(false);

    // The same answer as the projection over FULL snapshots of both sides.
    const raw = await releases.getReleaseDiff(v1Id, v2Id, {});
    const full = projectReleaseDiff(
      raw,
      await releases.getReleaseSnapshot(v1Id),
      await releases.getReleaseSnapshot(v2Id),
      { include: ['pages', 'entities'] },
    );
    expect(diff.entities).toEqual(full.entities);
    expect(diff.pages).toEqual(full.pages);
    expect(diff.total).toEqual(full.total);
  });

  it('a pages-only release_diff lists and reads no entity file', async () => {
    const { reads } = recordBlobReads(gitService);
    const diffRefs = vi.spyOn(gitService, 'diffRefs');
    const diff = await releaseDiffOperation(deps(), {
      fromReleaseName: 'v1',
      toReleaseName: 'v2',
      include: ['pages'],
      paths: ['pages/a.md'],
      summaryOnly: true,
    });

    expect(diff.entities).toBeUndefined();
    expect(diff.pages?.map((p) => p.path)).toEqual(['a.md']);
    expect(reads.some(([, p]) => p.startsWith(entitiesDir))).toBe(false);
    for (const call of diffRefs.mock.calls) {
      expect(call[2].some((spec) => spec.startsWith(entitiesDir))).toBe(false);
    }
  });

  it('the unreleased diff (`current`) reads only its delta too', async () => {
    writePage('b.md', '# B\n\nworking tree\n');
    const { reads } = recordBlobReads(gitService);
    const diff = await releaseDiffOperation(deps(), { fromReleaseName: 'v2', toReleaseName: 'current', summaryOnly: true });

    expect(diff.pages?.map((p) => p.path)).toEqual(['b.md']);
    expect(diff.total?.entities).toBe(0);
    const readPaths = reads.map(([, p]) => path.relative(dir, p));
    expect(readPaths.some((p) => p.endsWith('a.md'))).toBe(false);
    expect(readPaths.some((p) => p.endsWith('.json') && p.includes('entities'))).toBe(false);
  });

  it('computes a full release snapshot once per commit — repeated and concurrent requests share it', async () => {
    const { openBlobReader } = recordBlobReads(gitService);
    const [first, second, third] = await Promise.all([
      releases.getReleaseSnapshot(v1Id),
      releases.getReleaseSnapshot(v1Id),
      releases.getReleaseSnapshot(v1Id),
    ]);
    const again = await releases.getReleaseSnapshot(v1Id);
    expect(openBlobReader).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(again).toEqual(first);
    expect(first.entities.map((e) => e.slug)).toEqual(['e-1', 'e-2']);
    expect(first.pages.map((p) => p.path)).toEqual(['a.md', 'b.md']);

    // A scoped request is answered from the cached full snapshot.
    const scoped = await releases.getReleaseSnapshot(v1Id, { entities: new Set(['endpoint|e-2']), pages: new Set() });
    expect(openBlobReader).toHaveBeenCalledTimes(1);
    expect(scoped.entities.map((e) => e.slug)).toEqual(['e-2']);
    expect(scoped.pages).toEqual([]);
  });

  it('a commit without a marker is no new state — the latest release reads its own marker\'s tree, from the cache', async () => {
    const before = await releases.getReleaseSnapshot(v2Id);
    expect(before.pages.find((p) => p.path === 'b.md')?.data).toMatchObject({ content: expect.stringContaining('untouched') });
    writePage('b.md', '# B\n\ncommitted later\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'later');
    const { openBlobReader } = recordBlobReads(gitService);
    const after = await releases.getReleaseSnapshot(v2Id);
    expect(openBlobReader).not.toHaveBeenCalled();
    expect(after).toEqual(before);
    expect(after.pages.find((p) => p.path === 'b.md')?.data).toMatchObject({ content: expect.stringContaining('untouched') });
  });

  it('the release marker lookup runs no detect() and is cached under HEAD', async () => {
    const file = path.join(dir, '.claude4spec', 'releases', 'v1.json');
    const detect = vi.spyOn(gitService, 'detect');
    const spawns = vi.spyOn(gitService as unknown as { git: (args: string[], cwd: string) => Promise<unknown> }, 'git');
    const marker = await gitService.resolveReleaseCommit(file);
    expect(marker).toBe(git('rev-list', '--max-parents=0', 'HEAD'));
    expect(detect).not.toHaveBeenCalled();
    expect(spawns.mock.calls.some(([args]) => args.includes('status'))).toBe(false);

    spawns.mockClear();
    expect(await gitService.resolveReleaseCommit(file)).toBe(marker);
    expect(spawns.mock.calls.some(([args]) => args[0] === 'log')).toBe(false);

    // HEAD moves → the lookup runs again (and still finds the same first introduction).
    writePage('b.md', '# B\n\nagain\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'move HEAD');
    spawns.mockClear();
    expect(await gitService.resolveReleaseCommit(file)).toBe(marker);
    expect(spawns.mock.calls.some(([args]) => args[0] === 'log')).toBe(true);
  });
});
