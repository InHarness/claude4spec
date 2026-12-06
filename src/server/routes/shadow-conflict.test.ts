/**
 * 2.1.98 (M56) — the conflict preview `GET /api/shadow-conflict` (endpoint
 * `get-api-shadow-conflict`, dto `shadow-conflict-response`, spec-operation
 * `shadow-conflict`): `ReleaseService.shadowConflict` → `computeShadowConflict`
 * over the M28 trial merge and the read of a file by its object SHA.
 *
 * Everything runs against a real temporary repository: the master on `main`,
 * shadows as `refs/runs/<id>` refs grown from an older master commit, the
 * master then moved so the trial merge conflicts. The trial merge needs git ≥
 * 2.38; its version is INJECTED (the `gitVersion` read the M28 gate uses), so
 * the old-git path never depends on the host's git.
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
import { ReleaseService } from '../services/release.js';
import { ReleaseFileStore } from '../services/release-store.js';
import { conflictHunks, shadowConflictHunks } from '../services/release-shadow-conflict.js';
import type { TagsService } from '../services/tags.js';
import type { VersionService } from '../services/versions.js';
import type { ShadowConflictResponse } from '../../shared/entities.js';
import { errorHandler } from './errors.js';
import { shadowConflictRouter } from './shadow-conflict.js';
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

const STAMP = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', payloadVersion: 1 };
const entityFile = (payload: Record<string, unknown>): string => JSON.stringify({ ...payload, ...STAMP }, null, 2) + '\n';
const lines = (...l: string[]): string => l.join('\n') + '\n';

type GitVersionHolder = { gitVersion(): Promise<string | null> };

describe('M56 conflict preview — GET /api/shadow-conflict (2.1.98)', () => {
  let dir: string;
  let pagesDir: string;
  let db: Database.Database;
  let releaseService: ReleaseService;
  let app: express.Express;
  let n = 0;
  /** The commit the shadows branch from. */
  let c1: string;

  const write = (rel: string, content: string): void => {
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
  /** The master moves after the shadow branched: `edit()` committed on `main`. */
  const master = async (edit: () => void): Promise<string> => {
    edit();
    return commitAll('master');
  };

  /** 2.1.121 (M56 `22u3o5bx`): the route lies outside the project prefix — every request names the repository. */
  const get = (query: { ref?: string; path?: string }) => request(app).get('/api/shadow-conflict').query({ repoRoot: dir, ...query });

  const BASE_A = lines('one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten');

  /** `pages/a.md`: line 5 changed differently on both sides; `pages/b.md` changed by the shadow alone. */
  const contentScenario = async (): Promise<{ tip: string; head: string }> => {
    const tip = await shadow('run-1/work', c1, () => {
      write('pages/a.md', lines('one', 'two', 'three', 'four', 'five shadow', 'six', 'seven', 'eight', 'nine', 'ten'));
      write('pages/b.md', 'B shadow\n');
    });
    const head = await master(() =>
      write('pages/a.md', lines('one', 'two', 'three', 'four', 'five master', 'six', 'seven', 'eight', 'nine', 'ten')),
    );
    return { tip, head };
  };

  /** The entity `endpoint/e1` changed differently on both sides. */
  const entityScenario = async (): Promise<void> => {
    await shadow('run-2/work', c1, () => write('.claude4spec/entities/endpoint/e1.json', entityFile({ summary: 'shadow' })));
    await master(() => write('.claude4spec/entities/endpoint/e1.json', entityFile({ summary: 'master' })));
  };

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-conflict-')));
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
    releaseService.setEntityStore(
      new EntityStore(dir, '.claude4spec/entities', { suppress: () => {} } as SelfWriteSuppressor, {} as RawEntityReader, host),
    );

    app = express();
    app.use(express.json());
    app.use('/api/shadow-conflict', shadowConflictRouter(workspaceShadowRepos(() => [{ dir, releases: releaseService }])));
    app.use(errorHandler);

    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.38.0');

    write('pages/a.md', BASE_A);
    write('pages/b.md', 'B one\n');
    write('.claude4spec/entities/endpoint/e1.json', entityFile({ summary: 'v1' }));
    write('.claude4spec/entities/tags.json', JSON.stringify([{ slug: 't1', name: 'T1' }], null, 2) + '\n');
    c1 = await commitAll('C1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // ── the endpoint and its DTO ────────────────────────────────────────────

  it('[entity:get-api-shadow-conflict] GET /api/shadow-conflict?ref=<id>&path=<file> answers 200 with ShadowConflictResponse; both parameters travel percent-encoded in the query; read-only — HEAD, the index, the refs and the working tree are untouched', async () => {
    const { tip, head } = await contentScenario();
    const before = {
      head: await git(['rev-parse', 'HEAD'], dir),
      refs: await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
      index: fs.readFileSync(path.join(dir, '.git', 'index')).toString('base64'),
      status: await git(['--no-optional-locks', 'status', '--porcelain'], dir),
    };

    const res = await request(app).get(
      `/api/shadow-conflict?repoRoot=${encodeURIComponent(dir)}&ref=${encodeURIComponent('run-1/work')}&path=${encodeURIComponent('pages/a.md')}`,
    );
    expect(res.status).toBe(200);
    const body = res.body as ShadowConflictResponse;
    expect(body.path).toBe('pages/a.md');
    expect(body.kind).toBe('content');
    expect(Array.isArray(body.hunks)).toBe(true);
    expect(body.shadow).toEqual({ id: 'run-1/work', tipSha: tip });
    expect(body.head).toEqual({ sha: head });

    expect({
      head: await git(['rev-parse', 'HEAD'], dir),
      refs: await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
      index: fs.readFileSync(path.join(dir, '.git', 'index')).toString('base64'),
      status: await git(['--no-optional-locks', 'status', '--porcelain'], dir),
    }).toEqual(before);
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
  });

  it('[entity:shadow-conflict-response] the payload has exactly path, kind, hunks, shadow, head — plus the optional entity for an entity file — each with its type; a hunk has exactly start {ours, base, theirs}, contextBefore, ours, base, theirs, contextAfter', async () => {
    const { tip, head } = await contentScenario();
    const res = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(res.status).toBe(200);
    const body = res.body as ShadowConflictResponse;
    expect(Object.keys(body).sort()).toEqual(['head', 'hunks', 'kind', 'path', 'shadow']);
    expect(typeof body.path).toBe('string');
    expect(['content', 'modify-delete', 'rename', 'binary', 'other']).toContain(body.kind);
    expect(body.shadow).toEqual({ id: 'run-1/work', tipSha: tip });
    expect(Object.keys(body.shadow).sort()).toEqual(['id', 'tipSha']);
    expect(body.head).toEqual({ sha: head });
    expect(Object.keys(body.head)).toEqual(['sha']);
    expect(body.hunks.length).toBeGreaterThan(0);
    for (const hunk of body.hunks) {
      expect(Object.keys(hunk).sort()).toEqual(['base', 'contextAfter', 'contextBefore', 'ours', 'start', 'theirs']);
      expect(Object.keys(hunk.start).sort()).toEqual(['base', 'ours', 'theirs']);
      expect(typeof hunk.start.ours).toBe('number');
      expect(typeof hunk.start.theirs).toBe('number');
      expect(hunk.start.base === null || typeof hunk.start.base === 'number').toBe(true);
      for (const side of [hunk.contextBefore, hunk.ours, hunk.base, hunk.theirs, hunk.contextAfter]) {
        expect(Array.isArray(side)).toBe(true);
        for (const line of side) expect(typeof line).toBe('string');
      }
    }

    // The optional `entity` — `{ type: string, slug: string }` — only on an entity file.
    await entityScenario();
    const entity = await get({ ref: 'run-2/work', path: '.claude4spec/entities/endpoint/e1.json' });
    expect(entity.status).toBe(200);
    expect(Object.keys(entity.body).sort()).toEqual(['entity', 'head', 'hunks', 'kind', 'path', 'shadow']);
    expect(Object.keys(entity.body.entity).sort()).toEqual(['slug', 'type']);
    expect([typeof entity.body.entity.type, typeof entity.body.entity.slug]).toEqual(['string', 'string']);
  });

  // ── hunks ───────────────────────────────────────────────────────────────

  it('[ac:ac-get-api-shadow-conflict-dla-pliku-z-k] GET /api/shadow-conflict for a file with a content conflict answers a non-empty hunks list', async () => {
    await contentScenario();
    const res = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('content');
    expect(res.body.hunks.length).toBeGreaterThan(0);
  });

  it('[ac:ac-hunk-get-api-shadow-conflict-niesie-w] a hunk of GET /api/shadow-conflict carries in `ours` the lines of the master side', async () => {
    await contentScenario();
    const res = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(res.body.hunks).toHaveLength(1);
    expect(res.body.hunks[0].ours).toEqual(['five master']);
  });

  it('[ac:ac-hunk-get-api-shadow-conflict-niesie-w-2] a hunk of GET /api/shadow-conflict carries in `theirs` the lines of the shadow side', async () => {
    await contentScenario();
    const res = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(res.body.hunks).toHaveLength(1);
    expect(res.body.hunks[0].theirs).toEqual(['five shadow']);
  });

  it('[ac:ac-hunk-get-api-shadow-conflict-niesie-w-3] a hunk of GET /api/shadow-conflict carries in `base` the lines of the base', async () => {
    await contentScenario();
    const res = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(res.body.hunks).toHaveLength(1);
    expect(res.body.hunks[0].base).toEqual(['five']);
  });

  it('[ac:ac-hunk-get-api-shadow-conflict-niesie-w-4] a hunk of GET /api/shadow-conflict carries in `start.ours` the number of its first line in the master\'s version', async () => {
    // The master also inserted two lines at the top, so its numbering differs from the base's and the shadow's.
    await shadow('run-1/work', c1, () =>
      write('pages/a.md', lines('one', 'two', 'three', 'four', 'five shadow', 'six', 'seven', 'eight', 'nine', 'ten')),
    );
    await master(() =>
      write('pages/a.md', lines('zero', 'zero bis', 'one', 'two', 'three', 'four', 'five master', 'six', 'seven', 'eight', 'nine', 'ten')),
    );
    const res = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(res.status).toBe(200);
    expect(res.body.hunks).toHaveLength(1);
    const [hunk] = res.body.hunks as ShadowConflictResponse['hunks'];
    expect(hunk!.ours).toEqual(['five master']);
    expect(hunk!.start.ours).toBe(7);
    expect(hunk!.start.base).toBe(5);
    expect(hunk!.start.theirs).toBe(5);
    // Up to 3 lines of context, read off the master's version.
    expect(hunk!.contextBefore).toEqual(['two', 'three', 'four']);
    expect(hunk!.contextAfter).toEqual(['six', 'seven', 'eight']);
  });

  it('[ac:ac-konflikt-add-add-hunk-get-api-shadow] an add/add conflict → the hunk of GET /api/shadow-conflict has an empty base list (and no base start line)', async () => {
    await shadow('run-3/work', c1, () => write('pages/new.md', lines('title', 'shadow body', 'end')));
    await master(() => write('pages/new.md', lines('title', 'master body', 'end')));
    const res = await get({ ref: 'run-3/work', path: 'pages/new.md' });
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('content');
    expect(res.body.hunks.length).toBeGreaterThan(0);
    for (const hunk of res.body.hunks as ShadowConflictResponse['hunks']) {
      expect(hunk.base).toEqual([]);
      expect(hunk.start.base).toBeNull();
    }
    expect(res.body.hunks[0].ours).toEqual(['master body']);
    expect(res.body.hunks[0].theirs).toEqual(['shadow body']);
  });

  it('[ac:ac-linia-w-tresci-pliku-w-konflikcie-nie] a `=======` line in the content of a conflicted file does not split the hunk of GET /api/shadow-conflict', async () => {
    await shadow('run-4/work', c1, () =>
      write('pages/a.md', lines('one', 'two', 'three', 'four', 'shadow five', 'six', 'seven', 'eight', 'nine', 'ten')),
    );
    await master(() =>
      write('pages/a.md', lines('one', 'two', 'three', 'four', 'master five', '=======', '<<<<<<< not a marker', 'master five bis', 'six', 'seven', 'eight', 'nine', 'ten')),
    );
    const res = await get({ ref: 'run-4/work', path: 'pages/a.md' });
    expect(res.status).toBe(200);
    expect(res.body.hunks).toHaveLength(1);
    expect(res.body.hunks[0].ours).toEqual(['master five', '=======', '<<<<<<< not a marker', 'master five bis']);
    expect(res.body.hunks[0].theirs).toEqual(['shadow five']);
  });

  it('[ac:ac-konflikt-modyfikacja-usuniecie-get-ap] a modify/delete conflict → GET /api/shadow-conflict answers kind: \'modify-delete\'', async () => {
    await shadow('run-5/work', c1, () => rmFile('pages/a.md'));
    await master(() => write('pages/a.md', lines('one', 'two', 'master')));
    const res = await get({ ref: 'run-5/work', path: 'pages/a.md' });
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('modify-delete');
  });

  it('[ac:ac-konflikt-modyfikacja-usuniecie-get-ap-2] a modify/delete conflict → GET /api/shadow-conflict answers an empty hunks list', async () => {
    await shadow('run-5/work', c1, () => rmFile('pages/a.md'));
    await master(() => write('pages/a.md', lines('one', 'two', 'master')));
    const res = await get({ ref: 'run-5/work', path: 'pages/a.md' });
    expect(res.status).toBe(200);
    expect(res.body.hunks).toEqual([]);
  });

  // ── the entity of a conflicted file (set D, M56 n8q4uesw; L19 heqel0ut) ──

  it('[ac:ac-get-api-shadow-conflict-dla-pliku-enc] GET /api/shadow-conflict for a conflicted entity file answers the entity\'s type in entity.type', async () => {
    await entityScenario();
    const res = await get({ ref: 'run-2/work', path: '.claude4spec/entities/endpoint/e1.json' });
    expect(res.status).toBe(200);
    expect(res.body.entity.type).toBe('endpoint');
  });

  it('[ac:ac-get-api-shadow-conflict-dla-pliku-enc-2] GET /api/shadow-conflict for a conflicted entity file answers the entity\'s slug in entity.slug', async () => {
    await entityScenario();
    const res = await get({ ref: 'run-2/work', path: '.claude4spec/entities/endpoint/e1.json' });
    expect(res.status).toBe(200);
    expect(res.body.entity.slug).toBe('e1');
  });

  it('[ac:ac-get-api-shadow-conflict-dla-pliku-kor] GET /api/shadow-conflict for a file of the entities root that is not an entity file answers no entity', async () => {
    await shadow('run-6/work', c1, () =>
      write('.claude4spec/entities/tags.json', JSON.stringify([{ slug: 't1', name: 'T shadow' }], null, 2) + '\n'),
    );
    await master(() => write('.claude4spec/entities/tags.json', JSON.stringify([{ slug: 't1', name: 'T master' }], null, 2) + '\n'));
    const res = await get({ ref: 'run-6/work', path: '.claude4spec/entities/tags.json' });
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('content');
    expect(res.body).not.toHaveProperty('entity');
    // A path outside every root of kind `entities` carries none either.
    await contentScenario();
    const page = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(page.status).toBe(200);
    expect(page.body).not.toHaveProperty('entity');
  });

  it('[ac:ac-w-projekcie-bez-mozliwosci-entities-g] in a project without the capability `entities` GET /api/shadow-conflict answers no entity', async () => {
    releaseService.setEntitiesCapability(false);
    await entityScenario();
    const res = await get({ ref: 'run-2/work', path: '.claude4spec/entities/endpoint/e1.json' });
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('content');
    expect(res.body).not.toHaveProperty('entity');
  });

  // ── refusals (M56 22u3o5bx, u4sqkp7d) ───────────────────────────────────

  it('[ac:ac-get-api-shadow-conflict-bez-path-zwra] GET /api/shadow-conflict without `path` answers 400 VALIDATION', async () => {
    await contentScenario();
    for (const bad of [
      await get({ ref: 'run-1/work' }),
      await get({ ref: 'run-1/work', path: '' }),
      await request(app).get(`/api/shadow-conflict?repoRoot=${encodeURIComponent(dir)}&ref=run-1%2Fwork&path=a&path=b`),
    ]) {
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION');
    }
    // Without `ref` (or with an empty one) the same refusal.
    for (const bad of [await get({ path: 'pages/a.md' }), await get({ ref: '', path: 'pages/a.md' })]) {
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION');
    }
    // 2.1.121 (M56 `22u3o5bx`): without `repoRoot` (or with one holding no project) the same refusal.
    const noRepoRoot = await request(app).get('/api/shadow-conflict').query({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(noRepoRoot.status).toBe(400);
    expect(noRepoRoot.body.error.code).toBe('VALIDATION');
    const elsewhere = await request(app)
      .get('/api/shadow-conflict')
      .query({ repoRoot: path.join(os.tmpdir(), 'c4s-no-such-repo'), ref: 'run-1/work', path: 'pages/a.md' });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.body.error.code).toBe('VALIDATION');
  });

  it('[ac:ac-get-api-shadow-conflict-dla-cienia-sc] GET /api/shadow-conflict for a shadow that merges cleanly answers 404 SHADOW_CONFLICT_NOT_FOUND', async () => {
    await shadow('run-7/work', c1, () => write('pages/b.md', 'B shadow\n'));
    await master(() => write('pages/a.md', lines('one', 'two', 'master')));
    for (const p of ['pages/a.md', 'pages/b.md']) {
      const res = await get({ ref: 'run-7/work', path: p });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('SHADOW_CONFLICT_NOT_FOUND');
    }
  });

  it('[section:u4sqkp7d] with the trial merge unavailable (git < 2.38) every path answers 404 SHADOW_CONFLICT_NOT_FOUND, never an empty result', async () => {
    await contentScenario();
    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.37.1');
    const res = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SHADOW_CONFLICT_NOT_FOUND');
  });

  it('[ac:ac-get-api-shadow-conflict-ze-sciezka-sp] GET /api/shadow-conflict with a path outside `conflicts` answers 404 SHADOW_CONFLICT_NOT_FOUND', async () => {
    await contentScenario();
    // `pages/b.md` is changed by the shadow but merges cleanly; `pages/none.md` does not exist at all.
    for (const p of ['pages/b.md', 'pages/none.md']) {
      const res = await get({ ref: 'run-1/work', path: p });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('SHADOW_CONFLICT_NOT_FOUND');
    }
  });

  it('[ac:ac-get-api-shadow-conflict-z-nieznanym-r] GET /api/shadow-conflict with an unknown `ref` answers 404 SHADOW_NOT_FOUND', async () => {
    await contentScenario();
    const res = await get({ ref: 'no-such/work', path: 'pages/a.md' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SHADOW_NOT_FOUND');
  });

  it('[ac:ac-przy-git-off-get-api-shadow-conflict] without a detected repository GET /api/shadow-conflict answers 400 GIT_UNAVAILABLE; a legacy git.enabled = false is ignored', async () => {
    await contentScenario();
    // 2.1.111 (M28): a legacy `git.enabled: false` loads and has no effect — the repository is detected.
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'test', git: { enabled: false } }, null, 2));
    expect((await get({ ref: 'run-1/work', path: 'pages/a.md' })).status).toBe(200);
    fs.renameSync(path.join(dir, '.git'), path.join(dir, '.git-hidden'));
    const res = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('GIT_UNAVAILABLE');
  });

  it('[section:856sq0nw] the preview is computed on the current SHAs: after the master moves, the answer carries the new HEAD SHA', async () => {
    const { tip, head } = await contentScenario();
    const first = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(first.body.head).toEqual({ sha: head });
    const moved = await master(() => write('pages/c.md', 'C master\n'));
    const second = await get({ ref: 'run-1/work', path: 'pages/a.md' });
    expect(second.status).toBe(200);
    expect(second.body.head).toEqual({ sha: moved });
    expect(second.body.shadow).toEqual({ id: 'run-1/work', tipSha: tip });
  });
});

describe('M56 conflict hunks — the split (2.1.98, m3ygqn8g)', () => {
  const L = (...l: string[]): string => l.join('\n') + '\n';
  const nums = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `l${from + i}`);

  it('[section:m3ygqn8g] only regions changed differently by both sides are hunks: a change of one side alone or the same change on both sides is not', () => {
    const base = L(...nums(1, 20));
    const oursL = nums(1, 20);
    const theirsL = nums(1, 20);
    oursL[1] = 'ours only'; // one side alone
    oursL[9] = 'same';
    theirsL[9] = 'same'; // the same change on both sides
    oursL[17] = 'ours 18';
    theirsL[17] = 'theirs 18'; // a conflict
    const hunks = conflictHunks(base, L(...oursL), L(...theirsL));
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toEqual({
      start: { ours: 18, base: 18, theirs: 18 },
      contextBefore: ['l15', 'l16', 'l17'],
      ours: ['ours 18'],
      base: ['l18'],
      theirs: ['theirs 18'],
      contextAfter: ['l19', 'l20'],
    });
  });

  it('[section:m3ygqn8g] context does not repeat lines: a gap shorter than 6 lines goes once into the previous hunk\'s contextAfter; a gap of 6 lines splits 3 + 3', () => {
    const base = nums(1, 30);
    const ours = [...base];
    const theirs = [...base];
    for (const i of [4, 9, 16]) {
      ours[i] = `ours ${i + 1}`;
      theirs[i] = `theirs ${i + 1}`;
    }
    // Hunks at lines 5, 10 (gap 4: l6..l9) and 17 (gap 6: l11..l16).
    const hunks = conflictHunks(L(...base), L(...ours), L(...theirs));
    expect(hunks.map((h) => h.start.ours)).toEqual([5, 10, 17]);
    expect(hunks[0]!.contextBefore).toEqual(['l2', 'l3', 'l4']);
    expect(hunks[0]!.contextAfter).toEqual(['l6', 'l7', 'l8', 'l9']);
    expect(hunks[1]!.contextBefore).toEqual([]);
    expect(hunks[1]!.contextAfter).toEqual(['l11', 'l12', 'l13']);
    expect(hunks[2]!.contextBefore).toEqual(['l14', 'l15', 'l16']);
    expect(hunks[2]!.contextAfter).toEqual(['l18', 'l19', 'l20']);
  });

  it('[section:3k0yvmrn] when the split finds no region of a content conflict, the preview carries one hunk spanning the three whole versions — never an empty list', () => {
    const same = L('a', 'b');
    expect(conflictHunks(same, same, same)).toEqual([]);
    expect(shadowConflictHunks(same, same, same)).toEqual([
      { start: { ours: 1, base: 1, theirs: 1 }, contextBefore: [], ours: ['a', 'b'], base: ['a', 'b'], theirs: ['a', 'b'], contextAfter: [] },
    ]);
    expect(shadowConflictHunks(null, same, same)[0]!.start.base).toBeNull();
  });
});
