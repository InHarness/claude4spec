/**
 * 2.1.106 (M56) — the preview of a file outside the specification
 * `GET /api/shadow-file-diff` (endpoint `get-api-shadow-file-diff`, dto
 * `shadow-file-diff-response`, spec-operation `shadow-file-diff`):
 * `ReleaseService.shadowFileDiff` → `computeShadowFileDiff` over the
 * comparison's `outsideSpecFiles` and the file's diff `merge-base..tip`.
 *
 * Everything runs against a real temporary repository: the master on `main`,
 * shadows as `refs/runs/<id>` refs grown from an older master commit, the
 * master then moved on its own. The workspace projects are the records handed
 * to `setWorkspaceProjectDirs`, as the project context does.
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
import type { FileVersionService } from '../services/file-version.js';
import { GitService } from '../services/git.js';
import type { PagesService } from '../services/pages.js';
import { ReleaseService, type WorkspaceProjectDir } from '../services/release.js';
import { ReleaseFileStore } from '../services/release-store.js';
import { fileDiffHunks } from '../services/release-shadow-file-diff.js';
import type { TagsService } from '../services/tags.js';
import type { VersionService } from '../services/versions.js';
import type { ShadowFileDiffResponse } from '../../shared/entities.js';
import { errorHandler } from './errors.js';
import { shadowFileDiffRouter } from './shadow-file-diff.js';
import { workspaceShadowRepos } from './shadow-repo.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

const pageSerializer = new FileSerializer({} as unknown as ConstructorParameters<typeof FileSerializer>[0]);
const host = {
  getEntity: () => null,
  listEntities: () => [],
  getAvailable: () => true,
  diff: (type: string, a: SnapshotData, b: SnapshotData) => diffEntity({ getEntity: () => null }, type, a, b),
} as unknown as PluginHost;

const lines = (...l: string[]): string => l.join('\n') + '\n';
const nums = (from: number, to: number, prefix = 'l'): string[] => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`);

describe('M56 preview of a file outside the specification — GET /api/shadow-file-diff (2.1.106)', () => {
  let dir: string;
  let pagesDir: string;
  let db: Database.Database;
  let releaseService: ReleaseService;
  let app: express.Express;
  let n = 0;
  /** The commit the shadows branch from. */
  let c1: string;
  let projects: Array<{ id: string; name: string; dir: string }>;

  const write = (rel: string, content: string | Buffer): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const rmFile = (rel: string): void => fs.rmSync(path.join(dir, rel));
  const commitAll = async (message: string): Promise<string> => {
    await git(['add', '-A'], dir);
    await git(['commit', '-q', '-m', message], dir);
    return (await git(['rev-parse', 'HEAD'], dir)).trim();
  };
  /** A `refs/runs/<id>` ref: `edit()` on top of `from`, committed; HEAD comes back to `main`. */
  const shadow = async (id: string, from: string, edit: () => void): Promise<string> => {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], dir);
    edit();
    const tip = await commitAll(`shadow ${id}`);
    await git(['update-ref', `refs/runs/${id}`, tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return tip;
  };
  const master = async (edit: () => void): Promise<string> => {
    edit();
    return commitAll('master');
  };

  /** 2.1.121 (M56 `22u3o5bx`): the route lies outside the project prefix — every request names the repository. */
  const get = (query: { ref?: string; path?: string }) => request(app).get('/api/shadow-file-diff').query({ repoRoot: dir, ...query });

  /** `src/app.ts` at the merge-base: twenty lines. */
  const BASE_APP = lines(...nums(1, 20));
  /** The shadow's `src/app.ts`: line 5 replaced, two lines added after line 15. */
  const TIP_APP = lines(...nums(1, 4), 'l5 shadow', ...nums(6, 15), 'added 1', 'added 2', ...nums(16, 20));
  const MOVE_BASE = lines(...nums(1, 10, 'm'));

  /**
   * The shadow `run-1/work`: modifies `src/app.ts`, deletes `src/old.ts`,
   * moves `src/move-me.ts` to `src/moved.ts` (one line changed), changes the
   * binary `assets/logo.bin`, adds `apps/other/x.ts` and changes the page
   * `pages/b.md` (inside the specification). The master then moves on its own
   * (`src/app.ts` line 20, `pages/c.md`).
   */
  const scenario = async (): Promise<{ tip: string; head: string }> => {
    const tip = await shadow('run-1/work', c1, () => {
      write('src/app.ts', TIP_APP);
      rmFile('src/old.ts');
      rmFile('src/move-me.ts');
      write('src/moved.ts', lines(...nums(1, 9, 'm'), 'm10 moved'));
      write('assets/logo.bin', Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02, 0x00, 0xff, 0x03]));
      write('apps/other/x.ts', lines('export const x = 1;'));
      write('pages/b.md', 'B shadow\n');
    });
    const head = await master(() => {
      write('pages/c.md', 'C master\n');
    });
    return { tip, head };
  };

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-file-diff-')));
    pagesDir = path.join(dir, 'pages');
    await git(['init', '-q', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'test' }, null, 2));

    db = new Database(':memory:');
    runMigrations(db);
    const gitService = new GitService(dir, [pagesDir]);
    const releaseStore = new ReleaseFileStore(dir, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    releaseStore.ensureRoot();
    releaseService = new ReleaseService(
      db,
      host,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      pageSerializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      dir,
      ['pages'],
      [pagesDir],
    );
    releaseService.setReleaseStore(releaseStore);
    releaseService.setGitService(gitService);
    releaseService.setReleaseFlagRootDirs([pagesDir, path.join(dir, '.claude4spec', 'entities')]);
    // The workspace description's project records: this project at the repository root, another under apps/other.
    projects = [
      { id: 'test', name: 'Test project', dir },
      { id: 'other', name: 'Other project', dir: path.join(dir, 'apps', 'other') },
    ];
    releaseService.setWorkspaceProjectDirs(() => projects);

    app = express();
    app.use(express.json());
    app.use('/api/shadow-file-diff', shadowFileDiffRouter(workspaceShadowRepos(() => [{ dir, releases: releaseService }])));
    app.use(errorHandler);

    write('pages/a.md', 'A one\n');
    write('pages/b.md', 'B one\n');
    write('src/app.ts', BASE_APP);
    write('src/old.ts', lines('old 1', 'old 2', 'old 3'));
    write('src/move-me.ts', MOVE_BASE);
    write('src/untouched.ts', 'untouched\n');
    write('assets/logo.bin', Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02, 0x00]));
    c1 = await commitAll('C1');
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // ── the endpoint, its DTO, the operation's read-only contract ───────────

  it('[entity:get-api-shadow-file-diff] GET /api/shadow-file-diff?ref=<id>&path=<file> answers 200 with ShadowFileDiffResponse; both parameters travel percent-encoded in the query; read-only — no lock, HEAD, the index, the refs and the working tree are untouched', async () => {
    const { tip, head } = await scenario();
    const before = {
      head: await git(['rev-parse', 'HEAD'], dir),
      refs: await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
      index: fs.readFileSync(path.join(dir, '.git', 'index')).toString('base64'),
      status: await git(['--no-optional-locks', 'status', '--porcelain'], dir),
    };

    const res = await request(app).get(
      `/api/shadow-file-diff?repoRoot=${encodeURIComponent(dir)}&ref=${encodeURIComponent('run-1/work')}&path=${encodeURIComponent('src/app.ts')}`,
    );
    expect(res.status).toBe(200);
    const body = res.body as ShadowFileDiffResponse;
    expect(body.path).toBe('src/app.ts');
    expect(body.status).toBe('modified');
    expect(body.shadow).toEqual({ id: 'run-1/work', tipSha: tip });
    expect(body.head).toEqual({ sha: head });

    expect({
      head: await git(['rev-parse', 'HEAD'], dir),
      refs: await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
      index: fs.readFileSync(path.join(dir, '.git', 'index')).toString('base64'),
      status: await git(['--no-optional-locks', 'status', '--porcelain'], dir),
    }).toEqual(before);
    expect(fs.existsSync(path.join(dir, '.git', 'index.lock'))).toBe(false);
  });

  it('[entity:shadow-file-diff-response] the payload has exactly path, status, left, binary, hunks, shadow, head — plus oldPath for a rename and projectId + projectName for a path in a project directory — each with its type; a hunk has exactly start {base, theirs}, contextBefore, base, theirs, contextAfter', async () => {
    const { tip, head } = await scenario();
    projects = [];
    const plain = await get({ ref: 'run-1/work', path: 'src/app.ts' });
    expect(plain.status).toBe(200);
    const body = plain.body as ShadowFileDiffResponse;
    expect(Object.keys(body).sort()).toEqual(['binary', 'head', 'hunks', 'left', 'path', 'shadow', 'status']);
    expect(typeof body.path).toBe('string');
    expect(['merge-base', 'head']).toContain(body.left);
    expect(['added', 'modified', 'deleted', 'renamed']).toContain(body.status);
    expect(typeof body.binary).toBe('boolean');
    expect(body.shadow).toEqual({ id: 'run-1/work', tipSha: tip });
    expect(Object.keys(body.shadow).sort()).toEqual(['id', 'tipSha']);
    expect(body.head).toEqual({ sha: head });
    expect(Object.keys(body.head)).toEqual(['sha']);
    expect(body.hunks.length).toBeGreaterThan(0);
    for (const hunk of body.hunks) {
      expect(Object.keys(hunk).sort()).toEqual(['base', 'contextAfter', 'contextBefore', 'start', 'theirs']);
      expect(Object.keys(hunk.start).sort()).toEqual(['base', 'theirs']);
      for (const start of [hunk.start.base, hunk.start.theirs]) expect(start === null || typeof start === 'number').toBe(true);
      for (const side of [hunk.contextBefore, hunk.base, hunk.theirs, hunk.contextAfter]) {
        expect(Array.isArray(side)).toBe(true);
        for (const line of side) expect(typeof line).toBe('string');
      }
    }

    // The optional fields: `oldPath` only for a rename, `projectId` + `projectName` only with a project.
    const moved = await get({ ref: 'run-1/work', path: 'src/moved.ts' });
    expect(Object.keys(moved.body).sort()).toEqual(['binary', 'head', 'hunks', 'left', 'oldPath', 'path', 'shadow', 'status']);
    expect(typeof moved.body.oldPath).toBe('string');
    projects = [{ id: 'other', name: 'Other project', dir: path.join(dir, 'apps', 'other') }];
    const inProject = await get({ ref: 'run-1/work', path: 'apps/other/x.ts' });
    expect(Object.keys(inProject.body).sort()).toEqual(['binary', 'head', 'hunks', 'left', 'path', 'projectId', 'projectName', 'shadow', 'status']);
    expect([typeof inProject.body.projectId, typeof inProject.body.projectName]).toEqual(['string', 'string']);
  });

  // ── the diff (M56 pxj5amp1) ─────────────────────────────────────────────

  it('[ac:ac-get-api-shadow-file-diff-dla-sciezki] [ac:ac-get-api-shadow-file-diff-dla-sciezki-7] GET /api/shadow-file-diff for a path of `outsideProjectFiles` answers the file\'s diff between the merge-base and the tip, with `left: \'merge-base\'`', async () => {
    await scenario();
    // The master moves `src/app.ts` too, after the shadow branched: the preview still diffs merge-base..tip.
    await master(() => write('src/app.ts', lines(...nums(1, 19), 'l20 master')));
    const res = await get({ ref: 'run-1/work', path: 'src/app.ts' });
    expect(res.status).toBe(200);
    const body = res.body as ShadowFileDiffResponse;
    expect(body.status).toBe('modified');
    expect(body.left).toBe('merge-base');
    expect(body.binary).toBe(false);
    expect(body.hunks).toEqual([
      {
        start: { base: 5, theirs: 5 },
        contextBefore: ['l2', 'l3', 'l4'],
        base: ['l5'],
        theirs: ['l5 shadow'],
        contextAfter: ['l6', 'l7', 'l8'],
      },
      {
        start: { base: 16, theirs: 16 },
        contextBefore: ['l13', 'l14', 'l15'],
        base: [],
        theirs: ['added 1', 'added 2'],
        contextAfter: ['l16', 'l17', 'l18'],
      },
    ]);
    // The master's own change of line 20 is not the shadow's: it is nowhere in the preview.
    expect(JSON.stringify(body.hunks)).not.toContain('l20 master');
  });

  it('[ac:ac-get-api-shadow-file-diff-dla-usuniete] GET /api/shadow-file-diff for a deleted file answers `status: deleted`', async () => {
    await scenario();
    const res = await get({ ref: 'run-1/work', path: 'src/old.ts' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('deleted');
    expect(res.body.path).toBe('src/old.ts');
    expect(res.body.oldPath).toBeUndefined();
    // The whole base side goes; the shadow side does not exist.
    expect(res.body.hunks).toEqual([
      { start: { base: 1, theirs: null }, contextBefore: [], base: ['old 1', 'old 2', 'old 3'], theirs: [], contextAfter: [] },
    ]);
  });

  it('[section:pxj5amp1] an added file answers `status: added` with no base side', async () => {
    await scenario();
    projects = [];
    const res = await get({ ref: 'run-1/work', path: 'apps/other/x.ts' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('added');
    expect(res.body.hunks).toEqual([
      { start: { base: null, theirs: 1 }, contextBefore: [], base: [], theirs: ['export const x = 1;'], contextAfter: [] },
    ]);
  });

  it('[ac:ac-get-api-shadow-file-diff-dla-przenies] GET /api/shadow-file-diff for a moved file answers the source path', async () => {
    await scenario();
    const res = await get({ ref: 'run-1/work', path: 'src/moved.ts' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('renamed');
    expect(res.body.path).toBe('src/moved.ts');
    expect(res.body.oldPath).toBe('src/move-me.ts');
    // The hunks diff the source at the merge-base against the target at the tip.
    expect(res.body.hunks).toEqual([
      { start: { base: 10, theirs: 10 }, contextBefore: ['m7', 'm8', 'm9'], base: ['m10'], theirs: ['m10 moved'], contextAfter: [] },
    ]);
    // ASSUMPTION:dev-1062 — the source side of the move (also in outsideProjectFiles) previews the same rename.
    const source = await get({ ref: 'run-1/work', path: 'src/move-me.ts' });
    expect(source.status).toBe(200);
    expect(source.body).toEqual(res.body);
  });

  it('[ac:ac-get-api-shadow-file-diff-dla-pliku-bi] GET /api/shadow-file-diff for a binary file answers `binary: true` without hunks', async () => {
    await scenario();
    const res = await get({ ref: 'run-1/work', path: 'assets/logo.bin' });
    expect(res.status).toBe(200);
    expect(res.body.binary).toBe(true);
    expect(res.body.status).toBe('modified');
    expect(res.body.hunks).toEqual([]);
    // A text file is not binary.
    expect((await get({ ref: 'run-1/work', path: 'src/app.ts' })).body.binary).toBe(false);
  });

  // ── the project of the path (M56 pxj5amp1 → M31 t97gncju) ───────────────

  it('[ac:ac-get-api-shadow-file-diff-dla-sciezki-2] GET /api/shadow-file-diff for a path in the directory of another workspace project answers that project', async () => {
    await scenario();
    const res = await get({ ref: 'run-1/work', path: 'apps/other/x.ts' });
    expect(res.status).toBe(200);
    expect(res.body.projectId).toBe('other');
    expect(res.body.projectName).toBe('Other project');
    // A path of this project's own directory answers this project.
    const own = await get({ ref: 'run-1/work', path: 'src/app.ts' });
    expect([own.body.projectId, own.body.projectName]).toEqual(['test', 'Test project']);
  });

  it('[section:pxj5amp1] a path in the directory of no workspace project answers no project', async () => {
    await scenario();
    projects = [{ id: 'other', name: 'Other project', dir: path.join(dir, 'apps', 'other') }];
    const res = await get({ ref: 'run-1/work', path: 'src/app.ts' });
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('projectId');
    expect(res.body).not.toHaveProperty('projectName');
  });

  // ── refusals (M56 22u3o5bx, upfhq49v) ───────────────────────────────────

  it('[ac:ac-get-api-shadow-file-diff-ze-sciezka-s-3] GET /api/shadow-file-diff with a path outside `outsideProjectFiles` (and outside the empty `planFiles`, the empty `artifactFiles` and the absent code groups of a repository without a code root) answers 404 SHADOW_FILE_NOT_FOUND', async () => {
    await scenario();
    // `pages/b.md` is changed by the shadow inside the specification; `src/untouched.ts` is not changed; `src/none.ts` does not exist.
    for (const p of ['pages/b.md', 'src/untouched.ts', 'src/none.ts']) {
      const res = await get({ ref: 'run-1/work', path: p });
      expect(res.status, p).toBe(404);
      expect(res.body.error.code, p).toBe('SHADOW_FILE_NOT_FOUND');
    }
    // With an empty outsideProjectFiles every path is refused.
    await shadow('run-2/work', c1, () => write('pages/a.md', 'A shadow\n'));
    for (const p of ['pages/a.md', 'src/app.ts']) {
      const res = await get({ ref: 'run-2/work', path: p });
      expect(res.status, p).toBe(404);
      expect(res.body.error.code, p).toBe('SHADOW_FILE_NOT_FOUND');
    }
  });

  it('[ac:ac-get-api-shadow-file-diff-z-nieznanym] GET /api/shadow-file-diff with an unknown `ref` answers 404 SHADOW_NOT_FOUND', async () => {
    await scenario();
    const res = await get({ ref: 'no-such/work', path: 'src/app.ts' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SHADOW_NOT_FOUND');
  });

  it('[ac:ac-get-api-shadow-file-diff-bez-path-zwr] GET /api/shadow-file-diff without `path` answers 400 VALIDATION', async () => {
    await scenario();
    for (const bad of [
      await get({ ref: 'run-1/work' }),
      await get({ ref: 'run-1/work', path: '' }),
      await request(app).get(`/api/shadow-file-diff?repoRoot=${encodeURIComponent(dir)}&ref=run-1%2Fwork&path=a&path=b`),
    ]) {
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION');
    }
    // Without `ref` (or with an empty one) the same refusal.
    for (const bad of [await get({ path: 'src/app.ts' }), await get({ ref: '', path: 'src/app.ts' })]) {
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION');
    }
    // 2.1.121 (M56 `22u3o5bx`): without `repoRoot` the same refusal.
    const noRepoRoot = await request(app).get('/api/shadow-file-diff').query({ ref: 'run-1/work', path: 'src/app.ts' });
    expect(noRepoRoot.status).toBe(400);
    expect(noRepoRoot.body.error.code).toBe('VALIDATION');
  });

  it('[ac:ac-get-api-shadow-file-diff-bez-dostepu] GET /api/shadow-file-diff without access to git answers 400 GIT_UNAVAILABLE', async () => {
    await scenario();
    // 2.1.111 (M28): a legacy `git.enabled: false` has no effect — only no detected repository refuses.
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'test', git: { enabled: false } }, null, 2));
    expect((await get({ ref: 'run-1/work', path: 'src/app.ts' })).status).toBe(200);
    fs.renameSync(path.join(dir, '.git'), path.join(dir, '.git-hidden'));
    const off = await get({ ref: 'run-1/work', path: 'src/app.ts' });
    expect(off.status).toBe(400);
    expect(off.body.error.code).toBe('GIT_UNAVAILABLE');

    // No git service wired at all: the same refusal.
    const bare = new ReleaseService(
      db,
      host,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      pageSerializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      dir,
      ['pages'],
      [pagesDir],
    );
    const bareApp = express();
    bareApp.use('/api/shadow-file-diff', shadowFileDiffRouter(workspaceShadowRepos(() => [{ dir, releases: bare }])));
    bareApp.use(errorHandler);
    const none = await request(bareApp).get('/api/shadow-file-diff').query({ repoRoot: dir, ref: 'run-1/work', path: 'src/app.ts' });
    expect(none.status).toBe(400);
    expect(none.body.error.code).toBe('GIT_UNAVAILABLE');
  });

  it('[section:856sq0nw] the preview is computed on the current SHAs: after the master moves, the answer carries the new HEAD SHA', async () => {
    const { tip, head } = await scenario();
    expect((await get({ ref: 'run-1/work', path: 'src/app.ts' })).body.head).toEqual({ sha: head });
    const moved = await master(() => write('pages/d.md', 'D master\n'));
    const second = await get({ ref: 'run-1/work', path: 'src/app.ts' });
    expect(second.status).toBe(200);
    expect(second.body.head).toEqual({ sha: moved });
    expect(second.body.shadow).toEqual({ id: 'run-1/work', tipSha: tip });
  });

  // ── 2.1.110: the plan files of the comparison (M56 upfhq49v, `planFiles`) ──

  describe('2.1.110 (M56 upfhq49v) — a path of the comparison\'s `planFiles`', () => {
    const RUN = 'run-prop-0001';
    const Q_BASE = lines('---', 'title: Q', '---', '# Q', '', 'The base body.');
    const Q_TIP = lines('---', 'title: Q', '---', '# Q', '', 'The new body.');
    const NEW_PLAN = lines('---', 'title: New', '---', '# New');

    /**
     * A Remote Run shadow `<RUN>/work` (2.1.116: a record whose `task` of this project carries an
     * artifact of kind `plan` — `entry.md`, untouched here): it changes the body of
     * `.claude4spec/plans/q.md` (a plan of this project: 2.1.121 a `planFiles` item, no set E),
     * adds a plan under the workspace project `other` (`apps/other` — its context is not built
     * here, so its roots are not in R and the file is in `outsideProjectFiles`) and changes
     * `src/app.ts` (outside the roots). The workspace home is the repository root.
     */
    const planScenario = async (): Promise<{ tip: string }> => {
      releaseService.setProjectId('test');
      releaseService.setWorkspaceHome(() => dir);
      releaseService.setWorkspaceProjects(() => ['test', 'other']);
      projects = [
        { id: 'test', name: 'Test project', dir },
        { id: 'other', name: 'Other project', dir: path.join(dir, 'apps', 'other') },
      ];
      releaseService.setWorkspaceProjectDirs(() => projects);
      write('.claude4spec/plans/q.md', Q_BASE);
      write('.claude4spec/plans/untouched.md', lines('---', 'title: U', '---', '# U'));
      const base = await commitAll('plans');
      const tip = await shadow(`${RUN}/work`, base, () => {
        write(
          `.claude4spec/runs/${RUN}/run.json`,
          JSON.stringify({
            runId: RUN,
            task: { version: 1, projectId: 'test', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'test', path: 'entry.md' } },
            outcome: 'done',
          }) + '\n',
        );
        write('.claude4spec/plans/q.md', Q_TIP);
        write('apps/other/.claude4spec/plans/new.md', NEW_PLAN);
        write('src/app.ts', TIP_APP);
        write('pages/b.md', 'B shadow\n');
      });
      return { tip };
    };

    it('[ac:ac-get-api-shadow-file-diff-dla-sciezki-3] [entity:get-api-shadow-file-diff] GET /api/shadow-file-diff for a path of `planFiles` answers the file\'s diff between the merge-base and the tip', async () => {
      const { tip } = await planScenario();
      const res = await get({ ref: `${RUN}/work`, path: '.claude4spec/plans/q.md' });
      expect(res.status).toBe(200);
      const body = res.body as ShadowFileDiffResponse;
      expect(body.path).toBe('.claude4spec/plans/q.md');
      expect(body.status).toBe('modified');
      expect(body.left).toBe('merge-base');
      expect(body.binary).toBe(false);
      expect(body.shadow).toEqual({ id: `${RUN}/work`, tipSha: tip });
      expect(body.hunks).toEqual([
        {
          start: { base: 6, theirs: 6 },
          contextBefore: ['---', '# Q', ''],
          base: ['The base body.'],
          theirs: ['The new body.'],
          contextAfter: [],
        },
      ]);
      expect([body.projectId, body.projectName]).toEqual(['test', 'Test project']);
    });

    it('[section:upfhq49v] [entity:shadow-file-diff-response] a plan added in the plans root of another workspace project previews as `added`, with that project', async () => {
      await planScenario();
      const res = await get({ ref: `${RUN}/work`, path: 'apps/other/.claude4spec/plans/new.md' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('added');
      expect(res.body.hunks).toEqual([
        { start: { base: null, theirs: 1 }, contextBefore: [], base: [], theirs: ['---', 'title: New', '---', '# New'], contextAfter: [] },
      ]);
      expect([res.body.projectId, res.body.projectName]).toEqual(['other', 'Other project']);
      // A path of outsideProjectFiles of the same shadow still previews.
      expect((await get({ ref: `${RUN}/work`, path: 'src/app.ts' })).status).toBe(200);
    });

    it('[ac:ac-get-api-shadow-file-diff-ze-sciezka-s-3] GET /api/shadow-file-diff with a path outside `outsideProjectFiles`, `planFiles`, the empty `artifactFiles` and the (absent) code groups answers 404 SHADOW_FILE_NOT_FOUND', async () => {
      await planScenario();
      // A page changed inside the specification, a plan the shadow does not change, a path that does not exist.
      for (const p of ['pages/b.md', '.claude4spec/plans/untouched.md', '.claude4spec/plans/none.md']) {
        const res = await get({ ref: `${RUN}/work`, path: p });
        expect(res.status, p).toBe(404);
        expect(res.body.error.code, p).toBe('SHADOW_FILE_NOT_FOUND');
      }
    });
  });
});

/**
 * 2.1.139 (M56 `upfhq49v`, `pxj5amp1`, dto `shadow-file-diff-response`) — a
 * path of `projects[].files` of a group of a project with a code root. The
 * repository holds two projects: `app-spec` at the root (pages + entities)
 * and `app-code` in `code/` (a Codebase project: one code root of kind
 * `sources` at `.`). The trial merge needs git ≥ 2.38; its version is
 * INJECTED.
 */
describe('M56 preview of a file of a code group — GET /api/shadow-file-diff (2.1.139)', () => {
  type GitVersionHolder = { gitVersion(): Promise<string | null> };
  const noSuppress = { suppress: () => {} } as SelfWriteSuppressor;
  let dir: string;
  let codeDir: string;
  const dbs: Database.Database[] = [];
  let app: express.Express;
  let n = 0;
  let c1: string;

  const write = (rel: string, content: string): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const commitAll = async (message: string): Promise<string> => {
    await git(['add', '-A'], dir);
    await git(['commit', '-q', '-m', message], dir);
    return (await git(['rev-parse', 'HEAD'], dir)).trim();
  };
  const shadow = async (id: string, from: string, edit: () => void): Promise<string> => {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], dir);
    edit();
    const tip = await commitAll(`shadow ${id}`);
    await git(['update-ref', `refs/runs/${id}`, tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return tip;
  };
  const master = async (edit: () => void): Promise<string> => {
    edit();
    return commitAll('master');
  };
  const get = (query: { ref: string; path: string }) => request(app).get('/api/shadow-file-diff').query({ repoRoot: dir, ...query });

  const newService = (projectDir: string, pageRoots: string[]): ReleaseService => {
    const db = new Database(':memory:');
    runMigrations(db);
    dbs.push(db);
    const store = new ReleaseFileStore(projectDir, '.claude4spec/releases', noSuppress);
    store.ensureRoot();
    const svc = new ReleaseService(
      db,
      host,
      {} as unknown as VersionService,
      { assignToRelease: () => {} } as unknown as FileVersionService,
      pageSerializer,
      {} as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      projectDir,
      pageRoots.length > 0 ? ['pages'] : [],
      pageRoots,
    );
    svc.setReleaseStore(store);
    return svc;
  };

  /** `code/src/a.ts` at the merge-base: ten lines. */
  const BASE_A = lines(...nums(1, 10));

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-file-diff-code-')));
    codeDir = path.join(dir, 'code');
    await git(['init', '-q', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'App spec' }, null, 2));
    write('code/.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'App code' }, null, 2));

    const pages = path.join(dir, 'pages');
    fs.mkdirSync(pages, { recursive: true });
    const appSpec = newService(dir, [pages]);
    appSpec.setGitService(new GitService(dir, [pages]));
    appSpec.setReleaseFlagRootDirs([pages, path.join(dir, '.claude4spec', 'entities')]);
    appSpec.setEntityStore(new EntityStore(dir, '.claude4spec/entities', noSuppress, {} as RawEntityReader, host));
    appSpec.setProjectId('app-spec');

    const appCode = newService(codeDir, []);
    appCode.setGitService(new GitService(codeDir, [], undefined, null, null, { sourceRootDirs: [codeDir], hasPages: false }));
    appCode.setReleaseFlagRootDirs([codeDir]);
    appCode.setFileRoots([
      { rootId: 'sources', dir: codeDir, excludes: (rel) => rel === '.claude4spec' || rel.startsWith('.claude4spec/') },
    ]);
    appCode.setEntitiesCapability(false);
    appCode.setProjectId('app-code');

    const all = [appSpec, appCode];
    const projectDirs: WorkspaceProjectDir[] = [
      { id: 'app-spec', name: 'App spec', dir },
      { id: 'app-code', name: 'App code', dir: codeDir, projectType: 'codebase' },
    ];
    for (const svc of all) {
      svc.setWorkspaceHome(() => dir);
      svc.setWorkspaceProjects(() => projectDirs.map((p) => p.id));
      svc.setWorkspaceProjectDirs(() => projectDirs);
      svc.setRepoReleaseServices(() => all);
    }

    app = express();
    app.use(express.json());
    app.use(
      '/api/shadow-file-diff',
      shadowFileDiffRouter(
        workspaceShadowRepos(() => [
          { dir, releases: appSpec },
          { dir: codeDir, releases: appCode },
        ]),
      ),
    );
    app.use(errorHandler);

    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.38.0');

    write('pages/a.md', 'A one\n');
    write('README.md', 'readme base\n');
    write('code/src/a.ts', BASE_A);
    write('code/src/untouched.ts', 'untouched\n');
    c1 = await commitAll('C1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const db of dbs.splice(0)) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /**
   * The shadow `run-1/work` changes line 1 of `code/src/a.ts`, adds
   * `code/src/b.ts`, `tools/x.sh` (outside every project) and the page
   * `pages/a.md`; the master then changes line 4 of `code/src/a.ts` on its own.
   * `conflict` — both also change `README.md` differently, so the trial merge
   * conflicts and the comparison is in `shadow-only` mode.
   */
  const scenario = async (conflict: boolean): Promise<{ tip: string; head: string }> => {
    const tip = await shadow('run-1/work', c1, () => {
      write('code/src/a.ts', lines('l1 shadow', ...nums(2, 10)));
      write('code/src/b.ts', lines('export const b = 1;'));
      write('tools/x.sh', lines('echo x'));
      write('pages/a.md', 'A shadow\n');
      if (conflict) write('README.md', 'readme shadow\n');
    });
    const head = await master(() => {
      write('code/src/a.ts', lines(...nums(1, 3), 'l4 master', ...nums(5, 10)));
      if (conflict) write('README.md', 'readme master\n');
    });
    return { tip, head };
  };

  it('[ac:ac-get-api-shadow-file-diff-dla-sciezki-4] [section:pxj5amp1] GET /api/shadow-file-diff for a path of `projects[].files` of the group of a project with a code root answers the diff of that file', async () => {
    const { tip, head } = await scenario(false);
    const added = await get({ ref: 'run-1/work', path: 'code/src/b.ts' });
    expect(added.status).toBe(200);
    const body = added.body as ShadowFileDiffResponse;
    expect(body.path).toBe('code/src/b.ts');
    expect(body.status).toBe('added');
    expect(body.binary).toBe(false);
    expect(body.hunks).toEqual([
      { start: { base: null, theirs: 1 }, contextBefore: [], base: [], theirs: ['export const b = 1;'], contextAfter: [] },
    ]);
    expect([body.projectId, body.projectName]).toEqual(['app-code', 'App code']);
    expect(body.shadow).toEqual({ id: 'run-1/work', tipSha: tip });
    expect(body.head).toEqual({ sha: head });

    const modified = await get({ ref: 'run-1/work', path: 'code/src/a.ts' });
    expect(modified.status).toBe(200);
    expect(modified.body.status).toBe('modified');
  });

  it('[ac:ac-get-api-shadow-file-diff-dla-sciezki-5] [entity:shadow-file-diff-response] GET /api/shadow-file-diff for a path of a code group in `merge` mode answers `left: \'head\'` — the diff of HEAD with the trial-merge result', async () => {
    await scenario(false);
    const res = await get({ ref: 'run-1/work', path: 'code/src/a.ts' });
    expect(res.status).toBe(200);
    const body = res.body as ShadowFileDiffResponse;
    expect(body.left).toBe('head');
    // The left side is HEAD (the master's line 4 is in the context); the right side — the merge result —
    // keeps the master's change, so the only hunk is the shadow's own line 1.
    expect(body.hunks).toEqual([
      { start: { base: 1, theirs: 1 }, contextBefore: [], base: ['l1'], theirs: ['l1 shadow'], contextAfter: ['l2', 'l3', 'l4 master'] },
    ]);
  });

  it('[ac:ac-get-api-shadow-file-diff-dla-sciezki-6] GET /api/shadow-file-diff for a path of a code group in `shadow-only` mode answers `left: \'merge-base\'` — the diff of the merge-base with the tip', async () => {
    await scenario(true);
    const res = await get({ ref: 'run-1/work', path: 'code/src/a.ts' });
    expect(res.status).toBe(200);
    const body = res.body as ShadowFileDiffResponse;
    expect(body.left).toBe('merge-base');
    expect(body.hunks).toEqual([
      { start: { base: 1, theirs: 1 }, contextBefore: [], base: ['l1'], theirs: ['l1 shadow'], contextAfter: ['l2', 'l3', 'l4'] },
    ]);
  });

  it('[ac:ac-get-api-shadow-file-diff-dla-sciezki-7] GET /api/shadow-file-diff for a path of `outsideProjectFiles` answers `left: \'merge-base\'` also when the trial merge is clean', async () => {
    await scenario(false);
    const res = await get({ ref: 'run-1/work', path: 'tools/x.sh' });
    expect(res.status).toBe(200);
    expect(res.body.left).toBe('merge-base');
    expect(res.body.status).toBe('added');
  });

  it('[ac:ac-get-api-shadow-file-diff-ze-sciezka-s-3] [section:upfhq49v] GET /api/shadow-file-diff with a path outside `outsideProjectFiles`, `planFiles`, `artifactFiles` and `projects[].files` of the code groups answers 404 SHADOW_FILE_NOT_FOUND — a page of a spec group included', async () => {
    await scenario(false);
    // A page of the spec group, an unchanged file of the code root, a path that does not exist.
    for (const p of ['pages/a.md', 'code/src/untouched.ts', 'code/src/none.ts']) {
      const res = await get({ ref: 'run-1/work', path: p });
      expect(res.status, p).toBe(404);
      expect(res.body.error.code, p).toBe('SHADOW_FILE_NOT_FOUND');
    }
    // A file the shadow and the master add identically is in no group in `merge` mode (HEAD equals the merge result).
    await shadow('run-2/work', c1, () => write('code/src/same.ts', 'same\n'));
    await master(() => write('code/src/same.ts', 'same\n'));
    const same = await get({ ref: 'run-2/work', path: 'code/src/same.ts' });
    expect(same.status).toBe(404);
    expect(same.body.error.code).toBe('SHADOW_FILE_NOT_FOUND');
  });

  // ── 2.1.149: the patch and brief files of the comparison (M56 upfhq49v, pxj5amp1, `artifactFiles`) ──

  const BRIEF_BASE = lines('---', 'type: brief', 'implemented: false', '---', '# Brief');
  const BRIEF_TIP = lines('---', 'type: brief', 'implemented: true', '---', '# Brief');

  /**
   * A `brief-implementation`-like shadow `run-bi/work`: it adds a patch in the
   * specification (`.claude4spec/patches/p-1.md`, root of kind `patches` of
   * `app-spec`), flips `implemented` of a brief of the Codebase project
   * (`code/.claude4spec/briefs/b-1.md`, root of kind `briefs` of `app-code`,
   * excluded from its code root) and changes `code/src/a.ts`. The master then
   * changes another line of `code/src/a.ts`, so the trial merge is clean
   * (`merge` mode). `code/.claude4spec/briefs/other.md` stays untouched.
   */
  const artifactScenario = async (): Promise<{ tip: string; head: string }> => {
    write('code/.claude4spec/briefs/b-1.md', BRIEF_BASE);
    write('code/.claude4spec/briefs/other.md', BRIEF_BASE);
    const c2 = await commitAll('C2 briefs');
    const tip = await shadow('run-bi/work', c2, () => {
      write('.claude4spec/patches/p-1.md', lines('---', 'applied: false', '---', '# Patch'));
      write('code/.claude4spec/briefs/b-1.md', BRIEF_TIP);
      write('code/src/a.ts', lines('l1 shadow', ...nums(2, 10)));
    });
    const head = await master(() => write('code/src/a.ts', lines(...nums(1, 3), 'l4 master', ...nums(5, 10))));
    return { tip, head };
  };

  it('[ac:ac-get-api-shadow-file-diff-dla-sciezki-8] [section:pxj5amp1] [entity:get-api-shadow-file-diff] GET /api/shadow-file-diff for a path of `artifactFiles` answers the file\'s diff between the merge-base and the tip — also when the trial merge is clean', async () => {
    const { tip, head } = await artifactScenario();

    const brief = await get({ ref: 'run-bi/work', path: 'code/.claude4spec/briefs/b-1.md' });
    expect(brief.status).toBe(200);
    const body = brief.body as ShadowFileDiffResponse;
    expect(body.path).toBe('code/.claude4spec/briefs/b-1.md');
    expect(body.status).toBe('modified');
    expect(body.left).toBe('merge-base');
    expect(body.binary).toBe(false);
    expect(body.hunks).toEqual([
      {
        start: { base: 3, theirs: 3 },
        contextBefore: ['---', 'type: brief'],
        base: ['implemented: false'],
        theirs: ['implemented: true'],
        contextAfter: ['---', '# Brief'],
      },
    ]);
    expect([body.projectId, body.projectName]).toEqual(['app-code', 'App code']);
    expect(body.shadow).toEqual({ id: 'run-bi/work', tipSha: tip });
    expect(body.head).toEqual({ sha: head });

    const patch = await get({ ref: 'run-bi/work', path: '.claude4spec/patches/p-1.md' });
    expect(patch.status).toBe(200);
    expect(patch.body.status).toBe('added');
    expect(patch.body.left).toBe('merge-base');
    expect(patch.body.hunks).toEqual([
      { start: { base: null, theirs: 1 }, contextBefore: [], base: [], theirs: ['---', 'applied: false', '---', '# Patch'], contextAfter: [] },
    ]);
    expect([patch.body.projectId, patch.body.projectName]).toEqual(['app-spec', 'App spec']);

    // The code group's path of the same shadow keeps the sides of the `merge` delta.
    expect((await get({ ref: 'run-bi/work', path: 'code/src/a.ts' })).body.left).toBe('head');
  });

  it('[section:pxj5amp1] [entity:shadow-file-diff-response] a patch the shadow deletes previews as `deleted`, with no tip side', async () => {
    write('.claude4spec/patches/gone.md', lines('---', 'applied: true', '---', '# Gone'));
    const c2 = await commitAll('C2 patch');
    await shadow('run-del/work', c2, () => fs.rmSync(path.join(dir, '.claude4spec/patches/gone.md')));
    const res = await get({ ref: 'run-del/work', path: '.claude4spec/patches/gone.md' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('deleted');
    expect(res.body.left).toBe('merge-base');
    expect(res.body.hunks).toEqual([
      { start: { base: 1, theirs: null }, contextBefore: [], base: ['---', 'applied: true', '---', '# Gone'], theirs: [], contextAfter: [] },
    ]);
  });

  it('[ac:ac-get-api-shadow-file-diff-ze-sciezka-s-3] [section:upfhq49v] GET /api/shadow-file-diff with a patch or brief path outside `artifactFiles` (and outside the other lists) answers 404 SHADOW_FILE_NOT_FOUND', async () => {
    await artifactScenario();
    // A brief the shadow does not change, a patch that does not exist, a page of the spec group.
    for (const p of ['code/.claude4spec/briefs/other.md', '.claude4spec/patches/none.md', 'pages/a.md']) {
      const res = await get({ ref: 'run-bi/work', path: p });
      expect(res.status, p).toBe(404);
      expect(res.body.error.code, p).toBe('SHADOW_FILE_NOT_FOUND');
    }
    // A shadow without any change in the patch and brief roots: its `artifactFiles` is empty, so any such path is refused.
    await shadow('run-none/work', c1, () => write('tools/y.sh', lines('echo y')));
    const none = await get({ ref: 'run-none/work', path: '.claude4spec/patches/p-1.md' });
    expect(none.status).toBe(404);
    expect(none.body.error.code).toBe('SHADOW_FILE_NOT_FOUND');
  });
});

describe('M56 file diff hunks — the rules of the conflict preview (2.1.106, pxj5amp1 → m3ygqn8g)', () => {
  const L = (...l: string[]): string => l.join('\n') + '\n';

  it('[section:pxj5amp1] up to 3 lines of context before and after; a gap shorter than 6 lines goes once into the previous hunk\'s context', () => {
    const base = nums(1, 12);
    const tip = [...base];
    tip[2] = 'x3';
    tip[6] = 'x7';
    const hunks = fileDiffHunks(L(...base), L(...tip));
    expect(hunks).toHaveLength(2);
    expect(hunks[0]!.contextBefore).toEqual(['l1', 'l2']);
    // The gap l4..l6 (3 lines < 6) goes whole into the first hunk's contextAfter, the second hunk has no contextBefore.
    expect(hunks[0]!.contextAfter).toEqual(['l4', 'l5', 'l6']);
    expect(hunks[1]!.contextBefore).toEqual([]);
    expect(hunks[1]!.contextAfter).toEqual(['l8', 'l9', 'l10']);
  });

  it('[section:pxj5amp1] identical sides give no hunk', () => {
    expect(fileDiffHunks(L('a', 'b'), L('a', 'b'))).toEqual([]);
  });
});
