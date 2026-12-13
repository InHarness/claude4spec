/**
 * 2.1.121 (M17 `wh8x023p`, `g4rsukyw`) — accepting a shadow that changes the
 * release-flag roots of TWO projects of one repository: the acceptance takes
 * the release mutexes of both, in the fixed order (ascending by the project
 * directory's path), before the repository lock; creates the releases of both
 * through the multi-project acceptance variant; and lands both release files
 * in its one merge commit. 2.1.121 (M56 `aae2vgem`, `spu71m1a`): the route is
 * the repository's (`repoRoot`), the answer lists the releases per project, and
 * every project suppresses and labels its own shadow paths on its own runtime.
 *
 * Runs against a real temporary repository holding two projects (`a/` and
 * `b/`), each with its own SQLite DB, release store and page capture standing
 * in for its file-watch runtime. The trial merge's git version is injected.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { SnapshotData } from '../serialization/types.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import type { SelfWriteSuppressor } from '../fs/sources.js';
import { EntityStore } from '../services/entity-store.js';
import { FileSerializer } from '../services/file-serializer.js';
import { FileVersionService } from '../services/file-version.js';
import { FileVersionCapture } from '../services/file-version-capture.js';
import { GitService } from '../services/git.js';
import type { MarkdownFileStore } from '../services/markdown-file-store.js';
import type { PagesService } from '../services/pages.js';
import type { ShadowAcceptResponse } from '../../shared/entities.js';
import { ReleaseService } from '../services/release.js';
import { releaseMutexFor } from '../services/release-mutex.js';
import { ReleaseFileStore } from '../services/release-store.js';
import type { TagsService } from '../services/tags.js';
import { VersionService } from '../services/versions.js';
import type { WsEvent } from '../../shared/types.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import { errorHandler } from './errors.js';
import { shadowAcceptRouter } from './shadow-accept.js';
import { workspaceShadowRepos } from './shadow-repo.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

const host = {
  getEntity: () => null,
  getAvailable: () => true,
  listEntities: () => [],
  snapshot: (_type: string, raw: unknown) => raw as SnapshotData,
  diff: (type: string, a: SnapshotData, b: SnapshotData) => diffEntity({ getEntity: () => null }, type, a, b),
} as unknown as PluginHost;

type GitVersionHolder = { gitVersion(): Promise<string | null> };

interface Project {
  id: string;
  cwd: string;
  pagesDir: string;
  db: Database.Database;
  service: ReleaseService;
  /** The paths its runtime suppressed and labelled with the server's origin, call by call. */
  suppressed: string[][];
  labelled: string[][];
}

describe('M17 multi-project shadow acceptance (2.1.121)', () => {
  let dir: string;
  let a: Project;
  let b: Project;
  let app: express.Express;
  let tip: string;
  let headSha: string;
  let n = 0;

  const write = (rel: string, content: string): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const commitAll = async (message: string): Promise<string> => {
    await git(['add', '-A'], dir);
    await git(['commit', '-q', '--allow-empty', '-m', message], dir);
    return (await git(['rev-parse', 'HEAD'], dir)).trim();
  };
  const shadow = async (id: string, from: string, edit: () => void): Promise<string> => {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], dir);
    edit();
    const sha = await commitAll(`Shadow turn ${id}`);
    await git(['update-ref', `refs/runs/${id}`, sha], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return sha;
  };

  /** One project of the repository: its DB, release store, entity store and page capture. */
  const project = (id: string, withGit: boolean): Project => {
    const cwd = path.join(dir, id);
    const pagesDir = path.join(cwd, 'pages');
    const entitiesDir = path.join(cwd, '.claude4spec', 'entities');
    fs.mkdirSync(pagesDir, { recursive: true });
    const db = new Database(':memory:');
    runMigrations(db);
    const serializer = new FileSerializer({ root: pagesDir } as unknown as MarkdownFileStore);
    const fileVersions = new FileVersionService(db, serializer);
    const versions = new VersionService(db);
    const rawReader = { hasTable: () => true, getEntity: () => null } as unknown as RawEntityReader;
    const ws = { broadcast: (_e: WsEvent) => {} } as unknown as WsEmitter;
    const service = new ReleaseService(
      db,
      host,
      versions,
      fileVersions,
      serializer,
      rawReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      cwd,
      ['pages'],
      [pagesDir],
    );
    const releaseStore = new ReleaseFileStore(cwd, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    releaseStore.ensureRoot();
    releaseStore.ws = ws;
    service.setReleaseStore(releaseStore);
    service.setReleaseFlagRootDirs([pagesDir, entitiesDir]);
    service.setEntityStore(new EntityStore(cwd, '.claude4spec/entities', { suppress: () => {} } as SelfWriteSuppressor, rawReader, host));
    service.setProjectId(id);
    if (withGit) service.setGitService(new GitService(cwd, [pagesDir], () => false, ws));
    const capture = new FileVersionCapture(fileVersions, new Map([['pages', serializer]]), () => 'agent');
    const suppressed: string[][] = [];
    const labelled: string[][] = [];
    service.setAcceptShadowRuntime({
      suppressOperation: (paths) => {
        suppressed.push([...paths]);
        return { release: () => {} };
      },
      markOrigin: (paths) => void labelled.push([...paths]),
      runChain: async (abs, event) => {
        const rel = path.relative(pagesDir, abs);
        if (rel.startsWith('..')) return;
        const input = { rootId: 'pages' };
        if (event === 'unlink') await capture.onUnlink(`context:${id}`, 'pages:pages', rel, 'server', input);
        else await capture.onChange(`context:${id}`, 'pages:pages', rel, 'server', input);
      },
      pageKeys: (abs) => {
        const rel = path.relative(pagesDir, abs);
        return rel.startsWith('..') ? [] : [{ rootId: 'pages', relPath: rel }];
      },
    });
    return { id, cwd, pagesDir, db, service, suppressed, labelled };
  };

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-accept-multi-')));
    await git(['init', '-q', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    write('a/.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'a', git: { enabled: true } }, null, 2));
    write('b/.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'b', git: { enabled: true } }, null, 2));
    write('a/pages/base.md', '# Base A\n');
    write('b/pages/base.md', '# Base B\n');
    a = project('a', true);
    b = project('b', false);
    a.service.setRepoReleaseServices(() => [a.service, b.service]);
    b.service.setRepoReleaseServices(() => [a.service, b.service]);
    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.38.0');

    const c1 = await commitAll('C1');
    // The shadow adds a page in each project; the master then moves in project a.
    tip = await shadow('run-1/spec', c1, () => {
      write('a/pages/x.md', '# X\n\nfrom the shadow\n');
      write('b/pages/y.md', '# Y\n\nfrom the shadow\n');
    });
    write('a/pages/base.md', '# Base A\n\nmaster\n');
    headSha = await commitAll('C2');

    app = express();
    app.use(express.json());
    // 2.1.121 (M56 `2obw0p2u`): the process's route, addressed by `repoRoot` — project a (the one with a git service) runs it.
    app.use(
      '/api/shadow-accept',
      shadowAcceptRouter(
        workspaceShadowRepos(() => [
          { dir: a.cwd, releases: a.service },
          { dir: b.cwd, releases: b.service },
        ]),
      ),
    );
    app.use(errorHandler);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    a.db.close();
    b.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const accept = () =>
    request(app)
      .post('/api/shadow-accept')
      .send({ repoRoot: dir, ref: 'run-1/spec', name: 'v1', description: 'Accept run 1', expectedTipSha: tip, expectedHeadSha: headSha });

  const releaseRow = (p: Project) =>
    p.db.prepare(`SELECT id, name, accepted_shadow_id, accepted_shadow_sha FROM spec_release WHERE name = 'v1'`).get() as
      | { id: number; name: string; accepted_shadow_id: string; accepted_shadow_sha: string }
      | undefined;

  it('[ac:ac-przyjecie-cienia-zmieniajacego-dwa-pr] accepting a shadow changing two projects creates a release in both and writes both release files in one merge commit', async () => {
    const res = await accept();
    expect(res.status).toBe(201);
    // 2.1.121 (dto `shadow-accept-response`): one release per project in the mutex order, one gitSync, one gitPush.
    const body = res.body as ShadowAcceptResponse;
    expect(body.releases.map((r) => r.projectId)).toEqual(['a', 'b']);
    for (const r of body.releases) {
      expect(r.release).toMatchObject({ name: 'v1', description: 'Accept run 1', acceptedShadow: { id: 'run-1/spec', tipSha: tip } });
      expect(r.release).not.toHaveProperty('gitSync');
    }
    expect(body.gitSync).toMatchObject({ status: 'committed' });
    // 2.1.158 (M28 sw1u84nn): the push follows the committed merge commit; the branch has no upstream.
    expect(body.gitPush).toEqual({ status: 'no-upstream' });
    // Each project suppressed and labelled its OWN shadow path, on its own runtime, once.
    expect(a.suppressed).toEqual([[path.join(a.pagesDir, 'x.md')]]);
    expect(b.suppressed).toEqual([[path.join(b.pagesDir, 'y.md')]]);
    expect(a.labelled).toEqual(a.suppressed);
    expect(b.labelled).toEqual(b.suppressed);

    // A release in each project, sharing the accepted shadow.
    const relA = releaseRow(a);
    const relB = releaseRow(b);
    expect(relA).toMatchObject({ accepted_shadow_id: 'run-1/spec', accepted_shadow_sha: tip });
    expect(relB).toMatchObject({ accepted_shadow_id: 'run-1/spec', accepted_shadow_sha: tip });
    // Each project's page captured on its own side and assigned to its own release.
    const pageRow = (p: Project, rel: string) =>
      p.db.prepare(`SELECT release_id FROM file_version WHERE path = ? ORDER BY id DESC LIMIT 1`).get(rel) as
        | { release_id: number | null }
        | undefined;
    expect(pageRow(a, 'x.md')?.release_id).toBe(relA!.id);
    expect(pageRow(b, 'y.md')?.release_id).toBe(relB!.id);
    expect(pageRow(a, 'y.md')).toBeUndefined();

    // One merge commit with two parents, carrying both release files.
    const parents = (await git(['rev-list', '--parents', '-n', '1', 'HEAD'], dir)).trim().split(' ');
    expect(parents).toHaveLength(3);
    expect(parents.slice(1)).toEqual([headSha, tip]);
    const tree = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
    expect(tree).toEqual(expect.arrayContaining(['a/.claude4spec/releases/v1.json', 'b/.claude4spec/releases/v1.json', 'a/pages/x.md', 'b/pages/y.md']));
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
    const status = await git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'], dir);
    expect(status).not.toMatch(/releases\/v1\.json/);
  });

  it('[ac:ac-dwa-przyjecia-wieloprojektowe-o-wspol] the acceptance takes the release mutexes of both projects in the fixed order before the repository lock — waiting on the second, it already holds the first — and finishes once it is free', async () => {
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => (resume = resolve));
    // Another operation holds project b's mutex (the second in the order).
    const holder = releaseMutexFor(b.cwd).run(() => gate);
    let settled = false;
    const pending = accept().then((r) => ((settled = true), r));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(settled).toBe(false);
    // Project a's mutex (the first in the order) is already taken by the acceptance.
    const probe = await Promise.race([
      a.service.withReleaseMutex(async () => 'free'),
      new Promise<string>((resolve) => setTimeout(() => resolve('held'), 200)),
    ]);
    expect(probe).toBe('held');
    // No merge started while it waits: the repository lock comes after the mutexes.
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
    resume();
    await holder;
    const res = await pending;
    expect(res.status).toBe(201);
    expect(releaseRow(a)).toBeDefined();
    expect(releaseRow(b)).toBeDefined();
  });

  it('[entity:shadow-accept-request] [section:nk344dz5] the name taken in the second release project is refused before the repository is touched — 409 RELEASE_NAME_CONFLICT, no release, no release file in either project, no merge', async () => {
    b.service.createRelease({ name: 'v1', description: 'taken in b' }, 'user');
    fs.rmSync(path.join(b.cwd, '.claude4spec', 'releases', 'v1.json'), { force: true });
    const before = (await git(['rev-parse', 'HEAD'], dir)).trim();
    const res = await accept();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RELEASE_NAME_CONFLICT');
    expect(a.suppressed).toEqual([]);
    expect(b.suppressed).toEqual([]);
    expect(releaseRow(a)).toBeUndefined();
    expect(fs.existsSync(path.join(a.cwd, '.claude4spec', 'releases', 'v1.json'))).toBe(false);
    expect(fs.existsSync(path.join(b.cwd, '.claude4spec', 'releases', 'v1.json'))).toBe(false);
    expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(before);
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(fs.existsSync(path.join(b.cwd, 'pages', 'y.md'))).toBe(false);
  });
});
