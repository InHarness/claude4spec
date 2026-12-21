/**
 * 2.1.47 (M17) — accepting a shadow, `POST /api/shadow-accept` (endpoint
 * `post-api-shadow-accept`, dto `shadow-accept-request`, spec-operation
 * `accept-shadow`): `ReleaseService.acceptShadow` → `acceptShadow`
 * (`release-accept-shadow.ts`) over the M28 merge primitives, the acceptance
 * variant of `createRelease` and the release mutex.
 *
 * Everything runs against a real temporary repository and a real SQLite DB
 * (migrations, `file_version` / `entity_version` / `spec_release`): the master
 * on `main`, a shadow as `refs/runs/run-1/spec` grown from an older master
 * commit. The file-watch runtime of the project is stood in for by the real
 * page capture (`FileVersionCapture`, as the agent's write) plus an in-memory
 * entity index the chain refreshes from disk — the two reactions the
 * acceptance's in-band chain must drive. Failures are injected (a throwing
 * chain step, a throwing release-file write, a failing pre-commit hook, a
 * stubbed abort), never taken from the host. The trial merge's git version is
 * injected, so nothing depends on the host's git being ≥ 2.38.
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
import type { WatchEventKind } from '../fs/watcher.js';
import { EntityStore } from '../services/entity-store.js';
import { FileSerializer } from '../services/file-serializer.js';
import { FileVersionService } from '../services/file-version.js';
import { FileVersionCapture } from '../services/file-version-capture.js';
import { GitService } from '../services/git.js';
import type { MarkdownFileStore } from '../services/markdown-file-store.js';
import type { PagesService } from '../services/pages.js';
import { ReleaseService } from '../services/release.js';
import { parseShadowAcceptRequest } from '../services/release-accept-shadow.js';
import { ReleaseFileStore } from '../services/release-store.js';
import type { TagsService } from '../services/tags.js';
import { VersionService } from '../services/versions.js';
import type { ShadowAcceptRequest, ShadowAcceptResponse } from '../../shared/entities.js';
import { codeRootsFor } from '../../shared/root-kinds.js';
import type { WsEvent } from '../../shared/types.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import { errorHandler } from './errors.js';
import { gitRouter, gitShadowsRouter } from './git.js';
import { releasesRouter } from './releases.js';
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

const STAMP = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', payloadVersion: 1 };
const entityFile = (payload: Record<string, unknown>): string => JSON.stringify({ ...payload, ...STAMP }, null, 2) + '\n';

type GitVersionHolder = { gitVersion(): Promise<string | null> };
type ErrorBody = {
  error: { code: string; message: string; details?: unknown[]; recovery?: { kind?: string }; gitSync?: { status?: string } };
};

/** Files of the registry roots the scenarios touch — the working-tree state a rollback must restore. */
const TRACKED = [
  'pages/a.md',
  'pages/b.md',
  'pages/c.md',
  '.claude4spec/entities/endpoint/e1.json',
  '.claude4spec/entities/endpoint/e2.json',
  '.claude4spec/entities/endpoint/e3.json',
  '.claude4spec/releases/v0.json',
  '.claude4spec/releases/v1.json',
];

describe('M17 shadow acceptance — POST /api/shadow-accept (2.1.47)', () => {
  let dir: string;
  let pagesDir: string;
  let entitiesDir: string;
  let db: Database.Database;
  let gitService: GitService;
  let releaseService: ReleaseService;
  let fileVersions: FileVersionService;
  let versions: VersionService;
  let app: express.Express;
  /** The entity index (M29) as the chain keeps it: `<type>/<slug>` → row. */
  let index: Map<string, Record<string, unknown>>;
  let broadcasts: WsEvent[];
  let turnActive: boolean;
  /** Fault injection: runs first in every in-band chain. */
  let chainHook: ((abs: string, event: WatchEventKind) => Promise<void> | void) | null;
  let suppressions: Array<{ paths: string[]; released: boolean }>;
  /**
   * 2.1.121 (M56 `spu71m1a`, M40 `j37qjvvh`): the `markOrigin` calls of the
   * project's runtime — its shadow paths labelled with the server's origin,
   * each with whether a merge was open at the moment of the label.
   */
  let originLabels: Array<{ paths: string[]; mergeOpen: boolean }>;
  /**
   * 2.1.102 (M56 `mghvzn0w`): the chat-artifact roots (M36: plans, briefs,
   * patches) select `m17-capture` like pages; when on, the in-band chain of a
   * path under one of them drives the same capture with that root's id — as the
   * project context's chain does for every registry mount. Off by default, so
   * the scenarios that predate it keep their version log.
   */
  let artifactChain: boolean;
  /** rootId → absolute dir of the chat-artifact roots (code-source, ids = kinds). */
  let artifactDirs: Map<string, string>;
  let artifactSerializers: Map<string, FileSerializer>;
  let c1: string;
  let n = 0;

  const write = (rel: string, content: string): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const read = (rel: string): string | null =>
    fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : null;
  const commitAll = async (message: string): Promise<string> => {
    await git(['add', '-A'], dir);
    await git(['commit', '-q', '--allow-empty', '-m', message], dir);
    return (await git(['rev-parse', 'HEAD'], dir)).trim();
  };
  const head = async (): Promise<string> => (await git(['rev-parse', 'HEAD'], dir)).trim();
  /** A `refs/runs/<id>` ref: `edit()` on top of `from`, committed; HEAD comes back to `main`. */
  const shadow = async (id: string, from: string, edit: () => void): Promise<string> => {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], dir);
    edit();
    const tip = await commitAll(`Shadow turn ${id}`);
    await git(['update-ref', `refs/runs/${id}`, tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return tip;
  };
  const setConfig = (gitCfg: Record<string, unknown>): void =>
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'test', git: gitCfg }, null, 2));

  /** The repository as a value: HEAD, the index's entries, refs, status, the roots' files, an open merge. */
  const repoState = async () => ({
    head: await head(),
    symbolicHead: (await git(['symbolic-ref', '-q', 'HEAD'], dir).catch(() => '')).trim(),
    index: await git(['ls-files', '--stage'], dir),
    refs: await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
    status: await git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'], dir),
    worktree: Object.fromEntries(TRACKED.map((f) => [f, read(f)])),
    mergeInProgress: fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')),
  });
  /** The version log and the release cache as values. */
  const dbState = () => ({
    fileVersions: db.prepare(`SELECT id, rootId, path, version, op, changed_by, release_id FROM file_version ORDER BY id`).all(),
    entityVersions: db
      .prepare(`SELECT entity_type, entity_slug, version, op, changed_by, release_id FROM entity_version ORDER BY rowid`)
      .all(),
    releases: db.prepare(`SELECT name, slug FROM spec_release ORDER BY id`).all(),
  });

  /** The base scenario: the shadow edits a.md, adds c.md, edits e1, deletes e2, creates e3; the master then edits b.md. */
  let tip: string;
  let headSha: string;
  const baseScenario = async (): Promise<void> => {
    tip = await shadow('run-1/spec', c1, () => {
      write('pages/a.md', '# A\n\nA shadow\n');
      write('pages/c.md', '# C\n\nC shadow\n');
      write('.claude4spec/entities/endpoint/e1.json', entityFile({ slug: 'e1', summary: 'v2' }));
      fs.rmSync(path.join(dir, '.claude4spec/entities/endpoint/e2.json'));
      write('.claude4spec/entities/endpoint/e3.json', entityFile({ slug: 'e3', summary: 'fresh' }));
    });
    write('pages/b.md', '# B\n\nB master\n');
    headSha = await commitAll('C2');
  };

  /**
   * 2.1.121 (M56 `22u3o5bx`, dto `shadow-accept-response`): the acceptance is the
   * repository's, addressed by `repoRoot`; its `201` answer is the releases per
   * project with the git results beside them. This suite has ONE project, so
   * `body` is its one release flattened with `gitSync` and `gitPush` (a refusal's
   * body as sent); `raw` is the answer as sent.
   */
  const accept = async (
    over: Partial<ShadowAcceptRequest> & Record<string, unknown> = {},
  ): Promise<{ status: number; body: request.Response['body']; raw: request.Response }> => {
    const raw = await request(app)
      .post('/api/shadow-accept')
      .send({ repoRoot: dir, ref: 'run-1/spec', name: 'v1', description: 'Accept run 1', expectedTipSha: tip, expectedHeadSha: headSha, ...over });
    if (raw.status !== 201) return { status: raw.status, body: raw.body, raw };
    const { releases, gitSync, gitPush } = raw.body as ShadowAcceptResponse;
    expect(releases).toHaveLength(1);
    return { status: raw.status, body: { ...releases[0]!.release, gitSync, gitPush }, raw };
  };

  const unreleasedPageRows = (rel: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM file_version WHERE path = ? AND release_id IS NULL`).get(rel) as { n: number }).n;
  const pageRows = (rel: string): Array<{ op: string; changed_by: string; data: string; release_id: number | null }> =>
    db.prepare(`SELECT op, changed_by, data, release_id FROM file_version WHERE path = ? ORDER BY id`).all(rel) as never;
  const entityRows = (slug: string): Array<{ op: string; changed_by: string; release_id: number | null }> =>
    db.prepare(`SELECT op, changed_by, release_id FROM entity_version WHERE entity_slug = ? ORDER BY version`).all(slug) as never;
  const releaseIdOf = (name: string): number =>
    (db.prepare(`SELECT id FROM spec_release WHERE name = ?`).get(name) as { id: number }).id;

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-accept-')));
    pagesDir = path.join(dir, 'pages');
    entitiesDir = path.join(dir, '.claude4spec', 'entities');
    await git(['init', '-q', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    setConfig({ enabled: true });

    index = new Map();
    broadcasts = [];
    turnActive = false;
    chainHook = null;
    suppressions = [];
    originLabels = [];
    artifactChain = false;
    artifactDirs = new Map(
      (['plans', 'briefs', 'patches'] as const).map((id) => [id, path.join(dir, '.claude4spec', id)] as [string, string]),
    );
    artifactSerializers = new Map(
      [...artifactDirs].map(([id, abs]) => [id, new FileSerializer({ root: abs } as unknown as MarkdownFileStore)]),
    );

    db = new Database(':memory:');
    runMigrations(db);
    const serializer = new FileSerializer({ root: pagesDir } as unknown as MarkdownFileStore);
    fileVersions = new FileVersionService(db, serializer);
    versions = new VersionService(db);
    const rawReader = {
      hasTable: () => true,
      getEntity: (type: string, slug: string) => index.get(`${type}/${slug}`) ?? null,
    } as unknown as RawEntityReader;
    const ws = { broadcast: (e: WsEvent) => broadcasts.push(e) } as unknown as WsEmitter;
    gitService = new GitService(dir, [pagesDir], () => turnActive, ws);
    const releaseStore = new ReleaseFileStore(dir, '.claude4spec/releases', { suppress: () => {} } as SelfWriteSuppressor);
    releaseStore.ensureRoot();
    // 2.1.49 (m17ui001): the store announces its writes in the `releases` root (M49).
    releaseStore.ws = ws;
    releaseService = new ReleaseService(
      db,
      host,
      versions,
      fileVersions,
      serializer,
      rawReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      dir,
      ['pages'],
      [pagesDir],
    );
    releaseService.setReleaseStore(releaseStore);
    releaseService.setGitService(gitService);
    releaseService.setReleaseFlagRootDirs([pagesDir, entitiesDir]);
    releaseService.setEntityStore(
      new EntityStore(dir, '.claude4spec/entities', { suppress: () => {} } as SelfWriteSuppressor, rawReader, host),
    );
    const capture = new FileVersionCapture(
      fileVersions,
      new Map([['pages', serializer], ...artifactSerializers]),
      () => 'agent',
    );
    /** The artifact root a path lies in, with its root-relative path — `null` outside them (or with the chain off). */
    const artifactKey = (abs: string): { rootId: string; relPath: string } | null => {
      if (!artifactChain) return null;
      for (const [rootId, rootDir] of artifactDirs) {
        const rel = path.relative(rootDir, abs);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) return { rootId, relPath: rel.split(path.sep).join('/') };
      }
      return null;
    };
    releaseService.setAcceptShadowRuntime({
      suppressOperation: (paths) => {
        const s = { paths: [...paths], released: false };
        suppressions.push(s);
        return { release: () => void (s.released = true) };
      },
      runChain: async (abs, event) => {
        await chainHook?.(abs, event);
        const relPage = path.relative(pagesDir, abs);
        if (!relPage.startsWith('..')) {
          const input = { rootId: 'pages' };
          if (event === 'unlink') await capture.onUnlink('context:p', 'pages:pages', relPage, 'server', input);
          else await capture.onChange('context:p', 'pages:pages', relPage, 'server', input);
          return;
        }
        const artifact = artifactKey(abs);
        if (artifact) {
          const input = { rootId: artifact.rootId };
          const source = `${artifact.rootId}:${artifact.rootId}`;
          if (event === 'unlink') await capture.onUnlink('context:p', source, artifact.relPath, 'server', input);
          else await capture.onChange('context:p', source, artifact.relPath, 'server', input);
          return;
        }
        const m = /^([a-z0-9-]+)\/([^/]+)\.json$/.exec(path.relative(entitiesDir, abs).split(path.sep).join('/'));
        if (!m) return;
        const key = `${m[1]}/${m[2]}`;
        if (event === 'unlink') index.delete(key);
        else index.set(key, JSON.parse(fs.readFileSync(abs, 'utf8')) as Record<string, unknown>);
      },
      pageKeys: (abs) => {
        const rel = path.relative(pagesDir, abs);
        if (!rel.startsWith('..')) return [{ rootId: 'pages', relPath: rel }];
        const artifact = artifactKey(abs);
        return artifact ? [artifact] : [];
      },
      markOrigin: (paths) => {
        originLabels.push({ paths: [...paths], mergeOpen: fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')) });
      },
    });
    // 2.1.121 (M56 `aae2vgem`): the release is announced in its project's room.
    releaseService.setReleaseAnnouncer((r) => ws.broadcast({ kind: 'release:created', releaseId: r.id, name: r.name }));

    app = express();
    app.use(express.json());
    app.use('/api/releases', releasesRouter(releaseService, ws, gitService));
    // 2.1.121 (M56 `2obw0p2u`): the process's route, outside the project prefix, addressed by `repoRoot`.
    app.use('/api/shadow-accept', shadowAcceptRouter(workspaceShadowRepos(() => [{ dir, releases: releaseService }])));
    // 2.1.158 (M28 `3buwjux7`): the git router is the process's too; an omitted `repoRoot` is this repository.
    app.use(
      '/api/git',
      gitRouter({ services: () => [gitService], workspaceRepoRoot: async () => (await gitService.probeRepo())?.rootPath ?? null }),
    );
    // 2.1.121 (M28 `3buwjux7`): the shadow list is the process's route, outside the project prefix.
    app.use('/api/git', gitShadowsRouter({ listShadows: (repoRoot) => gitService.listShadows(repoRoot) }));
    app.use(errorHandler);

    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.38.0');

    // C1 — the state the app knows: pages and entities captured, released as `v0`, committed.
    write('pages/a.md', '# A\n\nA one\n');
    write('pages/b.md', '# B\n\nB one\n');
    write('.claude4spec/entities/endpoint/e1.json', entityFile({ slug: 'e1', summary: 'v1' }));
    write('.claude4spec/entities/endpoint/e2.json', entityFile({ slug: 'e2', summary: 'keep' }));
    for (const rel of ['a.md', 'b.md']) await fileVersions.recordVersion(rel, 'create', 'user', undefined, serializer, 'pages');
    for (const slug of ['e1', 'e2']) {
      const row = JSON.parse(read(`.claude4spec/entities/endpoint/${slug}.json`)!) as Record<string, unknown>;
      index.set(`endpoint/${slug}`, row);
      versions.createVersion('endpoint', slug, row, 'user', 'Created', 'create', '1');
    }
    releaseService.createRelease({ name: 'v0', description: 'Baseline' }, 'user');
    c1 = await commitAll('C1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // ─── success ────────────────────────────────────────────────────────────────

  it('[entity:post-api-shadow-accept] [ac:ac-post-api-shadow-accept-z-poprawna-naz] POST /api/shadow-accept with a valid name, description and the current SHAs answers 201 with a new release (acceptedShadow set, gitSync committed) that GET /api/releases lists', async () => {
    await baseScenario();
    const res = await accept();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: 'v1',
      description: 'Accept run 1',
      createdBy: 'user',
      acceptedShadow: { id: 'run-1/spec', tipSha: tip },
      gitSync: { status: 'committed', branch: 'main' },
      // 2.1.158 (M28 sw1u84nn): the push follows the committed merge commit; no upstream here.
      gitPush: { status: 'no-upstream' },
    });
    expect(Object.keys(res.body.gitSync).sort()).toEqual(['branch', 'sha', 'status']);
    expect(typeof res.body.id).toBe('number');
    // 2.1.121 (dto `shadow-accept-response`): `releases` (one per release project, the dto `release`
    // without the git results), the ONE merge commit's `gitSync` and the ONE push's `gitPush`.
    expect(Object.keys(res.raw.body).sort()).toEqual(['gitPush', 'gitSync', 'releases']);
    const [entry] = (res.raw.body as ShadowAcceptResponse).releases;
    expect(entry!.projectId).toBe(path.basename(dir));
    expect(typeof entry!.projectName).toBe('string');
    expect(Object.keys(entry!.release).sort()).toEqual(
      ['acceptedShadow', 'countBreakdown', 'createdAt', 'createdBy', 'description', 'id', 'name'].sort(),
    );
    expect(res.body.countBreakdown).toEqual(expect.objectContaining({ pages: expect.any(Number), total: expect.any(Number) }));
    const list = await request(app).get('/api/releases');
    expect(list.body.releases.map((r: { name: string }) => r.name)).toEqual(['v1', 'v0']);
    expect(broadcasts).toContainEqual({ kind: 'release:created', releaseId: res.body.id, name: 'v1' });
  });

  it('[goal:push-wydania-scalajacego] accepting a shadow pushes the merge commit after the sequence — outside the release mutex, the lock taken anew — and the answer carries its result in gitPush', async () => {
    const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-accept-remote-')));
    try {
      await git(['init', '-q', '--bare', '-b', 'main', bare], bare);
      // Git config committed on the master before the shadow scenario.
      setConfig({ enabled: true });
      await commitAll('push on release');
      await baseScenario();
      await git(['remote', 'add', 'origin', bare], dir);
      await git(['push', '-q', '-u', 'origin', 'main'], dir);
      const remoteBefore = (await git(['rev-parse', 'main'], bare)).trim();
      expect(remoteBefore).toBe(headSha);

      // Observe the push from the acceptance's channel: what it is handed, and
      // whether the release mutex is free while it runs (a push under the mutex
      // would leave the probe waiting).
      const original = GitService.prototype.pushOnRelease;
      const seen: Array<{ commit: unknown; mutex: string; mergeOpen: boolean }> = [];
      const spy = vi.spyOn(GitService.prototype, 'pushOnRelease').mockImplementation(async function (this: GitService, commit) {
        const mutex = await Promise.race([
          releaseService.withReleaseMutex(async () => 'free'),
          new Promise<string>((resolve) => setTimeout(() => resolve('held'), 500)),
        ]);
        seen.push({ commit, mutex, mergeOpen: fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')) });
        return original.call(this, commit);
      });

      const res = await accept();
      expect(res.status).toBe(201);
      expect(res.body.gitSync).toMatchObject({ status: 'committed', branch: 'main' });
      // Called once, after the sequence: with its merge commit, the mutex free, the merge closed.
      expect(spy).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([{ commit: res.body.gitSync, mutex: 'free', mergeOpen: false }]);
      // The push result rides the release contract.
      expect(res.body.gitPush).toMatchObject({ status: 'pushed', branch: 'main' });
      // The merge commit is on the remote.
      const merged = await head();
      expect(merged).not.toBe(headSha);
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(merged);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it('[ac:ac-przyjecie-cienia-na-galezi-bez-upstre] accepting on a branch without an upstream — 201 with the release, gitSync committed and gitPush the silent no-upstream (no recovery)', async () => {
    // 2.1.158 (M28 sw1u84nn): the branch has no upstream — the push is skipped silently.
    setConfig({ enabled: true });
    await commitAll('push on release');
    await baseScenario();
    const res = await accept();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'v1', acceptedShadow: { id: 'run-1/spec', tipSha: tip } });
    expect(res.body.gitSync).toMatchObject({ status: 'committed', branch: 'main' });
    expect(res.body.gitPush).toEqual({ status: 'no-upstream' });
    const list = await request(app).get('/api/releases');
    expect(list.body.releases.map((r: { name: string }) => r.name)).toEqual(['v1', 'v0']);
  });

  // ─── push after the acceptance (2.1.91, M56 nk344dz5) ───────────────────────

  /**
   * The push scenarios: `git` config committed on the master, the base
   * scenario, and a bare `origin` that `main` tracks (pushed at C2). `fn` gets
   * the bare repository; it is removed afterwards.
   */
  const withOrigin = async (gitCfg: Record<string, unknown>, fn: (bare: string) => Promise<void>): Promise<void> => {
    const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-accept-origin-')));
    try {
      await git(['init', '-q', '--bare', '-b', 'main', bare], bare);
      setConfig(gitCfg);
      await commitAll('git config');
      await baseScenario();
      await git(['remote', 'add', 'origin', bare], dir);
      await git(['push', '-q', '-u', 'origin', 'main'], dir);
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(headSha);
      await fn(bare);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  };
  /** The remote moves on: a commit on top of C2 lands on origin's `main` only, so the merge commit is not a fast-forward of it. */
  const advanceOrigin = async (bare: string): Promise<string> => {
    const ahead = (await git(['-c', 'user.name=Elsewhere', '-c', 'user.email=elsewhere@example.com', 'commit-tree', `${headSha}^{tree}`, '-p', headSha, '-m', 'elsewhere'], bare)).trim();
    await git(['update-ref', 'refs/heads/main', ahead], bare);
    return ahead;
  };

  it('[ac:ac-przyjecie-cienia-przy-wlaczonym-git-s] after a committed merge commit, the answer of POST /api/shadow-accept carries gitPush.status pushed — the merge commit is on the remote', async () => {
    await withOrigin({ enabled: true }, async (bare) => {
      const res = await accept();
      expect(res.status).toBe(201);
      expect(res.body.gitSync).toMatchObject({ status: 'committed', branch: 'main' });
      expect(res.body.gitPush).toMatchObject({ status: 'pushed', branch: 'main' });
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(await head());
    });
  });

  it('[ac:ac-przy-gitsync-recovery-kind-merge-open] when the merge commit fails (gitSync.recovery.kind merge-open), the answer of POST /api/shadow-accept carries gitPush: null', async () => {
    await withOrigin({ enabled: true }, async (bare) => {
      const hook = path.join(dir, '.git', 'hooks', 'pre-commit');
      fs.mkdirSync(path.dirname(hook), { recursive: true });
      fs.writeFileSync(hook, '#!/bin/sh\necho "refused by hook" >&2\nexit 1\n', { mode: 0o755 });
      const res = await accept();
      expect(res.status).toBe(201);
      expect(res.body.gitSync).toMatchObject({ status: 'error', recovery: expect.objectContaining({ kind: 'merge-open' }) });
      expect(res.body).toHaveProperty('gitPush', null);
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(headSha);
    });
  });

  it('[ac:ac-odrzucony-push-po-przyjeciu-cienia-po] a push the remote rejects after the acceptance → POST /api/shadow-accept still answers 201 — the release exists and the merge commit stays local', async () => {
    await withOrigin({ enabled: true }, async (bare) => {
      const ahead = await advanceOrigin(bare);
      const res = await accept();
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'v1', acceptedShadow: { id: 'run-1/spec', tipSha: tip } });
      expect(releaseIdOf('v1')).toBe(res.body.id);
      expect((await git(['rev-parse', 'HEAD^2'], dir)).trim()).toBe(tip);
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(ahead);
    });
  });

  it('[ac:ac-odrzucony-push-po-przyjeciu-cienia-od] a push the remote rejects after the acceptance → the answer of POST /api/shadow-accept carries gitPush.status error (non-fast-forward recovery)', async () => {
    await withOrigin({ enabled: true }, async (bare) => {
      await advanceOrigin(bare);
      const res = await accept();
      expect(res.status).toBe(201);
      expect(res.body.gitSync).toMatchObject({ status: 'committed', branch: 'main' });
      expect(res.body.gitPush).toMatchObject({
        status: 'error',
        message: expect.any(String),
        recovery: expect.objectContaining({ operation: 'push', kind: 'non-fast-forward' }),
      });
    });
  });

  it('[entity:post-api-shadow-accept] the acceptance announces release:created before the push of its merge commit starts — a slow remote never delays it', async () => {
    setConfig({ enabled: true });
    await commitAll('push on release');
    await baseScenario();
    const announcedAtPush: boolean[] = [];
    vi.spyOn(GitService.prototype, 'pushOnRelease').mockImplementation(async () => {
      announcedAtPush.push(broadcasts.some((e) => e.kind === 'release:created' && (e as { name?: string }).name === 'v1'));
      return { status: 'pushed', branch: 'main' };
    });
    const res = await accept();
    expect(res.status).toBe(201);
    expect(announcedAtPush).toEqual([true]);
    expect(res.body.gitPush).toEqual({ status: 'pushed', branch: 'main' });
  });

  it('[section:m17ui001] a successful acceptance announces its release file to open tabs: file:changed { rootId: releases, event: change, origin: server } next to release:created', async () => {
    await baseScenario();
    broadcasts.length = 0;
    const res = await accept();
    expect(res.status).toBe(201);
    expect(broadcasts).toContainEqual({ kind: 'release:created', releaseId: res.body.id, name: 'v1' });
    expect(broadcasts).toContainEqual({ kind: 'file:changed', event: 'change', path: 'v1.json', rootId: 'releases', origin: 'server' });
  });

  it('[entity:shadow-accept-request] the body is ref + name + description + expectedTipSha + expectedHeadSha, all required strings; a missing one is 400 VALIDATION before the repository is touched, and an acceptedShadow in the body is never taken from the caller', async () => {
    await baseScenario();
    const before = await repoState();
    for (const key of ['ref', 'expectedTipSha', 'expectedHeadSha'] as const) {
      const res = await accept({ [key]: undefined });
      expect(res.status, key).toBe(400);
      expect((res.body as ErrorBody).error.code, key).toBe('VALIDATION');
      const empty = await accept({ [key]: '' });
      expect((empty.body as ErrorBody).error.code, key).toBe('VALIDATION');
    }
    expect((await accept({ name: '  ' })).body.error.code).toBe('VALIDATION');
    expect((await accept({ description: '' })).body.error.code).toBe('RELEASE_DESCRIPTION_REQUIRED');
    expect((await accept({ description: 'x'.repeat(501) })).body.error.code).toBe('RELEASE_DESCRIPTION_TOO_LONG');
    expect((await accept({ name: 'current' })).body.error.code).toBe('RELEASE_NAME_RESERVED');
    expect(await repoState()).toEqual(before);
    expect(suppressions).toEqual([]);

    const ok = await accept({ acceptedShadow: { id: 'forged', tipSha: 'f'.repeat(40) } });
    expect(ok.status).toBe(201);
    expect(ok.body.acceptedShadow).toEqual({ id: 'run-1/spec', tipSha: tip });
  });

  it('[entity:shadow-accept-request] `ref` is the shadow id — the ref name without `refs/runs/`, a Run\'s `<runId>/work` (the working branch get_run names) taken verbatim with its `/`', () => {
    const runId = '01jb3k9x7q2m4n5p6r8s0t1v2w';
    const body = { ref: `${runId}/work`, name: 'v1', description: 'Accept the Run', expectedTipSha: 'a'.repeat(40), expectedHeadSha: 'b'.repeat(40) };
    expect(parseShadowAcceptRequest(body)).toEqual(body);
    expect(Object.keys(parseShadowAcceptRequest(body)).sort()).toEqual(['description', 'expectedHeadSha', 'expectedTipSha', 'name', 'ref']);
  });

  it('[ac:ac-drugim-rodzicem-commita-przyjecia-jes] the second parent of the acceptance commit is the tip SHA from the request', async () => {
    await baseScenario();
    expect((await accept()).status).toBe(201);
    expect((await git(['rev-parse', 'HEAD^2'], dir)).trim()).toBe(tip);
  });

  it('[ac:ac-po-udanym-przyjeciu-head-wskazuje-com] after a successful acceptance HEAD points at a commit with two parents — the previous HEAD first', async () => {
    await baseScenario();
    expect((await accept()).status).toBe(201);
    const parents = (await git(['rev-list', '--parents', '-n', '1', 'HEAD'], dir)).trim().split(' ').slice(1);
    expect(parents).toEqual([headSha, tip]);
    expect((await git(['symbolic-ref', 'HEAD'], dir)).trim()).toBe('refs/heads/main');
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
  });

  it('[ac:ac-po-udanym-przyjeciu-drzewo-robocze-ni] after a successful acceptance the working tree has no changes in the registry roots', async () => {
    await baseScenario();
    expect((await accept()).status).toBe(201);
    expect(await git(['status', '--porcelain', '--untracked-files=all', '--', 'pages', '.claude4spec/entities', '.claude4spec/releases'], dir)).toBe('');
  });

  it('[ac:ac-po-udanym-przyjeciu-get-api-git-shado] after a successful acceptance GET /api/git/shadows no longer lists the accepted shadow', async () => {
    await baseScenario();
    const before = await request(app).get(`/api/git/shadows?repoRoot=${encodeURIComponent(fs.realpathSync(dir))}`);
    expect(before.body.shadows.map((s: { id: string }) => s.id)).toEqual(['run-1/spec']);
    expect((await accept()).status).toBe(201);
    const after = await request(app).get(`/api/git/shadows?repoRoot=${encodeURIComponent(fs.realpathSync(dir))}`);
    expect(after.status).toBe(200);
    expect(after.body.shadows).toEqual([]);
    // The ref itself is not removed — it is an ancestor of HEAD now.
    expect((await git(['rev-parse', 'refs/runs/run-1/spec'], dir)).trim()).toBe(tip);
  });

  it('[ac:ac-po-udanym-przyjeciu-ostatnia-wersja-s] after a successful acceptance the latest version of a page the shadow changed has the content of the acceptance commit', async () => {
    await baseScenario();
    expect((await accept()).status).toBe(201);
    for (const rel of ['a.md', 'c.md']) {
      const rows = pageRows(rel);
      const latest = JSON.parse(rows[rows.length - 1]!.data) as { content: string };
      expect(latest.content, rel).toBe(await git(['show', `HEAD:pages/${rel}`], dir));
    }
  });

  it('[ac:ac-udane-przyjecie-dodaje-dokladnie-jede] a successful acceptance adds exactly one file_version row per page the shadow changed, written as the agent and released with the acceptance', async () => {
    await baseScenario();
    const before = { a: pageRows('a.md').length, b: pageRows('b.md').length, c: pageRows('c.md').length };
    const res = await accept();
    expect(res.status).toBe(201);
    expect(pageRows('a.md')).toHaveLength(before.a + 1);
    expect(pageRows('c.md')).toHaveLength(before.c + 1);
    // b.md is the master's own change, not the shadow's — the acceptance captures nothing for it.
    expect(pageRows('b.md')).toHaveLength(before.b);
    for (const rel of ['a.md', 'c.md']) {
      const last = pageRows(rel).at(-1)!;
      expect(last.changed_by, rel).toBe('agent');
      expect(last.release_id, rel).toBe(res.body.id);
    }
  });

  it('[ac:ac-wersja-encji-zmienionej-przez-cien-w] the version of an entity the shadow changed in the acceptance release has changed_by = agent', async () => {
    await baseScenario();
    const res = await accept();
    expect(res.status).toBe(201);
    const released = entityRows('e1').filter((r) => r.release_id === res.body.id);
    expect(released).toEqual([{ op: 'update', changed_by: 'agent', release_id: res.body.id }]);
  });

  it('[ac:ac-count-breakdown-wydania-przyjmujacego] the count_breakdown of the acceptance release counts the entities the shadow changed (updated and created)', async () => {
    await baseScenario();
    const res = await accept();
    expect(res.status).toBe(201);
    expect(entityRows('e1').at(-1)).toEqual({ op: 'update', changed_by: 'agent', release_id: res.body.id });
    expect(entityRows('e3')).toEqual([{ op: 'create', changed_by: 'agent', release_id: res.body.id }]);
    // e1 update + e3 create + e2 delete; pages: a.md + c.md.
    expect(res.body.countBreakdown).toEqual({ entities: { endpoint: 3 }, pages: 2, total: 5 });
  });

  it('[ac:ac-count-breakdown-wydania-przyjmujacego-2] the count_breakdown of the acceptance release counts the entities the shadow deleted', async () => {
    await baseScenario();
    const res = await accept();
    expect(res.status).toBe(201);
    expect(entityRows('e2').at(-1)).toEqual({ op: 'delete', changed_by: 'agent', release_id: res.body.id });
    const v1 = await request(app).get('/api/releases/v1');
    expect(v1.body.countBreakdown.entities.endpoint).toBe(3);
    expect(index.has('endpoint/e2')).toBe(false);
  });

  it('[ac:ac-plik-wydania-przyjmujacego-cien-niesi] the file of the acceptance release carries acceptedShadow.id equal to the shadow id — on disk and in the acceptance commit', async () => {
    await baseScenario();
    expect((await accept()).status).toBe(201);
    const onDisk = JSON.parse(read('.claude4spec/releases/v1.json')!) as { acceptedShadow: { id: string } };
    const committed = JSON.parse(await git(['show', 'HEAD:.claude4spec/releases/v1.json'], dir)) as { acceptedShadow: { id: string } };
    expect(onDisk.acceptedShadow.id).toBe('run-1/spec');
    expect(committed.acceptedShadow.id).toBe('run-1/spec');
  });

  it('[ac:ac-plik-wydania-przyjmujacego-cien-niesi-2] the file of the acceptance release carries acceptedShadow.tipSha equal to the tip SHA, and the release dto carries it as its accepted shadow', async () => {
    await baseScenario();
    const res = await accept();
    expect(res.status).toBe(201);
    const onDisk = JSON.parse(read('.claude4spec/releases/v1.json')!) as { acceptedShadow: { tipSha: string } };
    expect(onDisk.acceptedShadow.tipSha).toBe(tip);
    // The release dto (the acceptance answer and GET /api/releases/:name) reads the same tip SHA.
    expect(res.body.acceptedShadow).toEqual({ id: 'run-1/spec', tipSha: tip });
    expect((await request(app).get('/api/releases/v1')).body.acceptedShadow).toEqual({ id: 'run-1/spec', tipSha: tip });
    // The plain release keeps no such key.
    expect(JSON.parse(read('.claude4spec/releases/v0.json')!)).not.toHaveProperty('acceptedShadow');
  });

  it('[ac:ac-resolvereleasecommit-znajduje-plik-wy] resolveReleaseCommit finds the release file introduced in the acceptance merge commit', async () => {
    await baseScenario();
    expect((await accept()).status).toBe(201);
    const marker = await gitService.resolveReleaseCommit(path.join(dir, '.claude4spec/releases/v1.json'));
    expect(marker).toBe(await head());
  });

  it('[ac:ac-po-sync-merged-na-drugim-klonie-gdy-u] after sync() merged on a second clone whose upstream holds the acceptance commit, resolveReleaseCommit returns the acceptance commit', async () => {
    const origin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-accept-origin-')));
    const clone = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-accept-clone-')));
    try {
      await git(['init', '-q', '--bare', '-b', 'main'], origin);
      await baseScenario();
      await git(['remote', 'add', 'origin', origin], dir);
      await git(['push', '-q', '-u', 'origin', 'main'], dir);
      await git(['clone', '-q', origin, clone], dir);
      await git(['config', 'user.email', 'second@example.com'], clone);
      await git(['config', 'user.name', 'Second'], clone);
      // The second clone moves on locally, so its sync has to merge.
      fs.writeFileSync(path.join(clone, 'pages', 'b.md'), '# B\n\nB second clone\n');
      await git(['commit', '-q', '-am', 'second clone edit'], clone);

      expect((await accept()).status).toBe(201);
      const acceptance = await head();
      await git(['push', '-q', 'origin', 'main'], dir);

      const second = new GitService(clone, [path.join(clone, 'pages')]);
      const synced = await second.sync();
      expect(synced.status).toBe('merged');
      expect(await second.resolveReleaseCommit(path.join(clone, '.claude4spec/releases/v1.json'))).toBe(acceptance);
    } finally {
      fs.rmSync(origin, { recursive: true, force: true });
      fs.rmSync(clone, { recursive: true, force: true });
    }
  });

  it('[section:1v6myis5] [section:nemiv2qh] 2.1.121: accepting a shadow without changes and without a readable record of its own Remote Run → 409 ACCEPT_NO_RELEASE_PROJECT — there is no project to release in; the repository untouched', async () => {
    const emptyTip = await shadow('run-2/spec', c1, () => {});
    headSha = await head();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept({ ref: 'run-2/spec', expectedTipSha: emptyTip, name: 'v1' });
    expect(res.status).toBe(409);
    await expectUntouched(res, 'ACCEPT_NO_RELEASE_PROJECT', before, dbBefore);
    expect(suppressions).toEqual([]);
  });

  it('[ac:ac-przyjecie-cienia-bez-zmian-tworzy-now] [section:nemiv2qh] 2.1.121: a Remote Run shadow changing no release-flag root — only its own record — is released in the Run\'s project as the stand-in: a release without content changes, the merge commit carries its release file and the record', async () => {
    const RUN = 'run-stand-0001';
    releaseService.setWorkspaceHome(() => dir);
    releaseService.setProjectId('app-spec');
    releaseService.setWorkspaceProjects(() => ['app-spec']);
    const record = `.claude4spec/runs/${RUN}/run.json`;
    const runTip = await shadow(`${RUN}/work`, c1, () =>
      write(record, JSON.stringify({ runId: RUN, task: { version: 1, projectId: 'app-spec', workflow: 'plan-execution' }, outcome: 'done' }) + '\n'),
    );
    headSha = await head();
    const res = await accept({ ref: `${RUN}/work`, expectedTipSha: runTip, name: 'v1' });
    expect(res.status).toBe(201);
    expect(res.raw.body.releases.map((r: { projectId: string }) => r.projectId)).toEqual(['app-spec']);
    expect(res.body.acceptedShadow).toEqual({ id: `${RUN}/work`, tipSha: runTip });
    expect((await git(['rev-parse', 'HEAD^2'], dir)).trim()).toBe(runTip);
    expect((await git(['diff', '--name-only', 'HEAD^1', 'HEAD'], dir)).trim().split('\n').sort()).toEqual(
      ['.claude4spec/releases/v1.json', record].sort(),
    );
  });

  it('[ac:ac-nieudany-commit-wydania-przyjmujacego] a failed commit of the acceptance release answers 201 with gitSync.recovery.kind merge-open — the release exists, the merge stays open', async () => {
    await baseScenario();
    const hook = path.join(dir, '.git', 'hooks', 'pre-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho "refused by hook" >&2\nexit 1\n', { mode: 0o755 });
    const res = await accept();
    expect(res.status).toBe(201);
    expect(res.body.gitSync.status).toBe('error');
    expect(res.body.gitSync.recovery.kind).toBe('merge-open');
    expect(res.body.acceptedShadow).toEqual({ id: 'run-1/spec', tipSha: tip });
    expect(releaseIdOf('v1')).toBe(res.body.id);
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(true);
    expect(await head()).toBe(headSha);
    expect(broadcasts).toContainEqual({ kind: 'git:status-changed', headChanged: false });
  });

  // ─── refusals before the merge ──────────────────────────────────────────────

  /** A refusal leaves the repository, the version log and the release cache as they were, and issues no suppression. */
  const expectUntouched = async (res: { body: unknown }, code: string, before: Awaited<ReturnType<typeof repoState>>, dbBefore: ReturnType<typeof dbState>) => {
    expect((res.body as ErrorBody).error.code).toBe(code);
    expect(await repoState()).toEqual(before);
    expect(dbState()).toEqual(dbBefore);
  };

  it('[ac:ac-odlaczony-head-accept-no-branch] a detached HEAD → 409 ACCEPT_NO_BRANCH', async () => {
    await baseScenario();
    await git(['checkout', '-q', '--detach'], dir);
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept();
    expect(res.status).toBe(409);
    await expectUntouched(res, 'ACCEPT_NO_BRANCH', before, dbBefore);
  });

  it('[section:aae2vgem] [section:rnwev4kg] a leftover commitTarget.mode = named in the configuration is no refusal — the merge commit lands on the current HEAD (no ACCEPT_TARGET_NOT_CURRENT)', async () => {
    await baseScenario();
    setConfig({ enabled: true, commitTarget: { mode: 'named', branch: 'release' } });
    await commitAll('named target');
    headSha = await head();
    const res = await accept();
    expect(res.status).toBe(201);
    expect(res.body.gitSync).toMatchObject({ status: 'committed', branch: 'main' });
    expect(res.body.gitSync).not.toHaveProperty('switched');
    const parents = (await git(['rev-list', '--parents', '-n', '1', 'HEAD'], dir)).trim().split(' ');
    expect(parents.slice(1)).toEqual([headSha, tip]);
  });

  it('[ac:ac-expectedtipsha-rozny-od-biezacego-tip] expectedTipSha different from the current tip → 409 ACCEPT_STALE', async () => {
    await baseScenario();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept({ expectedTipSha: c1 });
    expect(res.status).toBe(409);
    await expectUntouched(res, 'ACCEPT_STALE', before, dbBefore);
  });

  it('[ac:ac-expectedheadsha-rozny-od-biezacego-he] expectedHeadSha different from the current HEAD → 409 ACCEPT_STALE', async () => {
    await baseScenario();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept({ expectedHeadSha: c1 });
    expect(res.status).toBe(409);
    await expectUntouched(res, 'ACCEPT_STALE', before, dbBefore);
  });

  it('[ac:ac-nowy-plik-niesledzony-w-korzeniu-reje] a new untracked file in a root of a kind with the release flag → 409 ACCEPT_DIRTY', async () => {
    await baseScenario();
    write('pages/new.md', '# New\n');
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept();
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.details).toEqual(['pages/new.md']);
    await expectUntouched(res, 'ACCEPT_DIRTY', before, dbBefore);
  });

  it('[ac:ac-zmodyfikowany-plik-sledzony-w-korzeni] a modified tracked file in a root of a kind with the release flag → 409 ACCEPT_DIRTY', async () => {
    await baseScenario();
    write('pages/b.md', '# B\n\nB edited, not committed\n');
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept();
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.details).toEqual(['pages/b.md']);
    await expectUntouched(res, 'ACCEPT_DIRTY', before, dbBefore);
  });

  it('[ac:ac-zastage-owany-plik-spoza-korzeni-reje] a staged file outside the registry roots → 409 ACCEPT_DIRTY', async () => {
    await baseScenario();
    write('notes.txt', 'someone else\n');
    await git(['add', 'notes.txt'], dir);
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept();
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.details).toEqual(['notes.txt']);
    await expectUntouched(res, 'ACCEPT_DIRTY', before, dbBefore);
  });

  it('[ac:ac-cien-zmieniajacy-plik-poza-korzeniami-2] a shadow changing a file outside the roots of the repository\'s projects → 409 ACCEPT_OUTSIDE_PROJECTS', async () => {
    tip = await shadow('run-1/spec', c1, () => {
      write('pages/a.md', '# A\n\nA shadow\n');
      write('src/app.ts', 'export {};\n');
    });
    headSha = await head();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept();
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.details).toEqual(['src/app.ts']);
    await expectUntouched(res, 'ACCEPT_OUTSIDE_PROJECTS', before, dbBefore);
  });

  // 2.2.20 (M01 `dklcl4nf`, M56 L13 `n8q4uesw` set R): the system roots of set R are the ones
  // PRESENT in the project's registry — the leftover dir of a `code` kind whose subject the
  // project lacks (`.claude4spec/plans` in a Codebase, `.claude4spec/briefs` in a spec) is no root.
  it.each(['plans', 'briefs'] as const)(
    '[ac:ac-cien-zmieniajacy-plik-poza-korzeniami-2] a shadow changing the leftover .claude4spec/%s of a project without that subject → 409 ACCEPT_OUTSIDE_PROJECTS, the repository untouched',
    async (kind) => {
      releaseService.setSystemRoots(codeRootsFor(undefined).filter((r) => r.kind !== kind));
      tip = await shadow('run-1/spec', c1, () => {
        write('pages/a.md', '# A\n\nA shadow\n');
        write(`.claude4spec/${kind}/leftover.md`, '# Leftover\n');
      });
      headSha = await head();
      const before = await repoState();
      const dbBefore = dbState();
      const res = await accept();
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error.details).toEqual([`.claude4spec/${kind}/leftover.md`]);
      await expectUntouched(res, 'ACCEPT_OUTSIDE_PROJECTS', before, dbBefore);
    },
  );

  it.each(['plans', 'briefs'] as const)(
    '[ac:ac-cien-zmieniajacy-plik-poza-korzeniami-2] contrast: the same change of .claude4spec/%s in a project whose registry has that root is not ACCEPT_OUTSIDE_PROJECTS',
    async (kind) => {
      const present = codeRootsFor(undefined);
      expect(present.some((r) => r.kind === kind)).toBe(true);
      releaseService.setSystemRoots(present);
      tip = await shadow('run-1/spec', c1, () => {
        write('pages/a.md', '# A\n\nA shadow\n');
        write(`.claude4spec/${kind}/leftover.md`, '# Leftover\n');
      });
      headSha = await head();
      const res = await accept();
      expect((res.body as ErrorBody).error?.code).not.toBe('ACCEPT_OUTSIDE_PROJECTS');
      expect(res.status).toBe(201);
    },
  );

  // ─── 2.1.64 (M17 nemiv2qh / rnwev4kg): the own Run's record directory ─────────
  // The workspace's home is the repository root (`dir`); the project lives there too.

  it('[ac:ac-cien-runid-work-zmieniajacy-specyfika] [entity:accept-shadow] a `<runId>/work` shadow changing the project specification and its own Run record directory is accepted — 201, the record directory lands with the merge commit, without capture', async () => {
    releaseService.setWorkspaceHome(() => dir);
    const chained: string[] = [];
    chainHook = (abs) => void chained.push(abs);
    tip = await shadow('run-7/work', c1, () => {
      write('pages/a.md', '# A\n\nA shadow\n');
      write('.claude4spec/runs/run-7/run.json', JSON.stringify({ runId: 'run-7' }) + '\n');
      write('.claude4spec/runs/run-7/report.md', '# Run 7\n');
    });
    headSha = await head();
    const res = await accept({ ref: 'run-7/work' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      acceptedShadow: { id: 'run-7/work', tipSha: tip },
      gitSync: { status: 'committed' },
    });
    // The merge commit (two parents) carries the whole record directory and the page.
    const parents = (await git(['rev-list', '--parents', '-n', '1', 'HEAD'], dir)).trim().split(' ');
    expect(parents.slice(1)).toEqual([headSha, tip]);
    const tree = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).trim().split('\n');
    expect(tree).toEqual(expect.arrayContaining(['.claude4spec/runs/run-7/run.json', '.claude4spec/runs/run-7/report.md', 'pages/a.md']));
    expect(read('pages/a.md')).toBe('# A\n\nA shadow\n');
    // Without capture: the in-band chain never ran for the record directory, no version row names it.
    const runsDir = path.join(dir, '.claude4spec', 'runs');
    expect(chained.some((abs) => abs.startsWith(runsDir))).toBe(false);
    expect(chained).toContain(path.join(dir, 'pages', 'a.md'));
    expect(db.prepare(`SELECT COUNT(*) AS n FROM file_version WHERE path LIKE '%runs/run-7%'`).get()).toEqual({ n: 0 });
    // Clean afterwards: no open merge, nothing pending.
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
  });

  it('[ac:ac-cien-runid-work-zmieniajacy-specyfika] the exemption needs both conditions — the same record change under a `<runId>/spec` id, or in a workspace without a home, is ACCEPT_OUTSIDE_PROJECTS', async () => {
    const edit = () => {
      write('pages/a.md', '# A\n\nA shadow\n');
      write('.claude4spec/runs/run-7/run.json', JSON.stringify({ runId: 'run-7' }) + '\n');
    };
    // Home present, but the id is not `<runId>/work`.
    releaseService.setWorkspaceHome(() => dir);
    tip = await shadow('run-7/spec', c1, edit);
    headSha = await head();
    const notWork = await accept({ ref: 'run-7/spec' });
    expect(notWork.status).toBe(409);
    expect((notWork.body as ErrorBody).error.code).toBe('ACCEPT_OUTSIDE_PROJECTS');
    expect((notWork.body as ErrorBody).error.details).toEqual(['.claude4spec/runs/run-7/run.json']);
    // `<runId>/work`, but the workspace has no home.
    releaseService.setWorkspaceHome(() => null);
    tip = await shadow('run-7/work', c1, edit);
    const noHome = await accept({ ref: 'run-7/work' });
    expect(noHome.status).toBe(409);
    expect((noHome.body as ErrorBody).error.code).toBe('ACCEPT_OUTSIDE_PROJECTS');
    expect((noHome.body as ErrorBody).error.details).toEqual(['.claude4spec/runs/run-7/run.json']);
  });

  it('[ac:ac-cien-zmieniajacy-katalog-rekordu-inne] a `<runId>/work` shadow changing the record directory of ANOTHER Run → 409 ACCEPT_OUTSIDE_PROJECTS, the repository untouched', async () => {
    releaseService.setWorkspaceHome(() => dir);
    tip = await shadow('run-7/work', c1, () => {
      write('pages/a.md', '# A\n\nA shadow\n');
      write('.claude4spec/runs/run-7/run.json', JSON.stringify({ runId: 'run-7' }) + '\n');
      write('.claude4spec/runs/run-8/run.json', JSON.stringify({ runId: 'run-8' }) + '\n');
    });
    headSha = await head();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept({ ref: 'run-7/work' });
    expect(res.status).toBe(409);
    // Only the other Run's record is outside the specification; the own one stays exempt.
    expect((res.body as ErrorBody).error.details).toEqual(['.claude4spec/runs/run-8/run.json']);
    await expectUntouched(res, 'ACCEPT_OUTSIDE_PROJECTS', before, dbBefore);
  });

  it('[section:n8q4uesw] a `<runId>/work` shadow changing a page root of a directory that is no project of the workspace → 409 ACCEPT_OUTSIDE_PROJECTS, the repository untouched', async () => {
    releaseService.setWorkspaceHome(() => dir);
    // A directory `other/` with a `pages` dir — no project of the workspace, so outside the set R.
    write('other/pages/x.md', '# X\n\nX one\n');
    const base = await commitAll('other project');
    tip = await shadow('run-7/work', base, () => {
      write('pages/a.md', '# A\n\nA shadow\n');
      write('.claude4spec/runs/run-7/run.json', JSON.stringify({ runId: 'run-7' }) + '\n');
      write('other/pages/x.md', '# X\n\nX shadow\n');
    });
    headSha = await head();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept({ ref: 'run-7/work' });
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.details).toEqual(['other/pages/x.md']);
    await expectUntouched(res, 'ACCEPT_OUTSIDE_PROJECTS', before, dbBefore);
  });

  // ─── 2.1.68 (M17 rnwev4kg / nemiv2qh / 3qrdxxh2): continuation chains ─────────
  // A continuation Run's shadow grows from its parent Run's tip; each Run's own
  // commit is `run <runId>: <outcome>` and carries its record `run.json`, whose
  // `parentRunId` names the parent. The workspace home is the repository root.

  /** One Run of a chain: `edit()` + its record on top of `from`, committed as `run <runId>: done`, ref `refs/runs/<runId>/work`. */
  const chainRun = async (runId: string, from: string, parentRunId: string | null, edit: () => void = () => {}): Promise<string> => {
    const tmp = `tmp-chain-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], dir);
    edit();
    write(`.claude4spec/runs/${runId}/run.json`, JSON.stringify({ runId, ...(parentRunId ? { parentRunId } : {}), outcome: 'done' }) + '\n');
    const runTip = await commitAll(`run ${runId}: done`);
    await git(['update-ref', `refs/runs/${runId}/work`, runTip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return runTip;
  };
  /** parent `run-7` (edits a.md) ← child `run-8` (adds c.md); the master then edits b.md. */
  let parentTip: string;
  let childTip: string;
  const chainScenario = async (childEdit: () => void = () => {}): Promise<void> => {
    releaseService.setWorkspaceHome(() => dir);
    parentTip = await chainRun('run-7', c1, null, () => write('pages/a.md', '# A\n\nA parent\n'));
    childTip = await chainRun('run-8', parentTip, 'run-7', () => {
      write('pages/c.md', '# C\n\nC child\n');
      childEdit();
    });
    write('pages/b.md', '# B\n\nB master\n');
    headSha = await commitAll('C2');
  };

  it('[ac:ac-przyjecie-cienia-z-supersededby-koncz] [entity:accept-shadow] accepting a shadow with supersededBy (its child\'s shadow descends from its tip) → 409 ACCEPT_SUPERSEDED naming the end of the chain — checked before ACCEPT_STALE, the repository untouched', async () => {
    await chainScenario();
    const shadows = (await request(app).get(`/api/git/shadows?repoRoot=${encodeURIComponent(fs.realpathSync(dir))}`)).body.shadows as Array<{ id: string; supersededBy?: string[] }>;
    expect(shadows.find((s) => s.id === 'run-7/work')?.supersededBy).toEqual(['run-8/work']);

    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept({ ref: 'run-7/work', expectedTipSha: parentTip });
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.details).toEqual(['run-8/work']);
    await expectUntouched(res, 'ACCEPT_SUPERSEDED', before, dbBefore);
    // The guard runs right after the shadow is addressed: stale SHAs do not turn it into ACCEPT_STALE.
    const stale = await accept({ ref: 'run-7/work', expectedTipSha: 'f'.repeat(40), expectedHeadSha: 'e'.repeat(40) });
    expect(stale.status).toBe(409);
    await expectUntouched(stale, 'ACCEPT_SUPERSEDED', before, dbBefore);
  });

  it('[ac:ac-przyjecie-konca-lancucha-ktorego-kata] [entity:accept-shadow] accepting the end of a chain whose every ancestor\'s record directory is the same in the shadow tip as in that ancestor\'s tip is not ACCEPT_OUTSIDE_PROJECTS — 201, also when an ancestor\'s ref is gone; the release records the end of the chain and the merge commit brings every record directory, without capture', async () => {
    releaseService.setWorkspaceHome(() => dir);
    const chained: string[] = [];
    chainHook = (abs) => void chained.push(abs);
    // grandparent run-6 ← parent run-7 ← child run-8 (the end of the chain).
    const grandTip = await chainRun('run-6', c1, null, () => write('pages/a.md', '# A\n\nA grandparent\n'));
    parentTip = await chainRun('run-7', grandTip, 'run-6', () => write('pages/b.md', '# B\n\nB parent\n'));
    childTip = await chainRun('run-8', parentTip, 'run-7', () => write('pages/c.md', '# C\n\nC child\n'));
    tip = childTip;
    headSha = await head();
    // The grandparent's ref is gone: its tip is still found by its commit subject in the child's history.
    await git(['update-ref', '-d', 'refs/runs/run-6/work'], dir);

    const res = await accept({ ref: 'run-8/work' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ acceptedShadow: { id: 'run-8/work', tipSha: childTip }, gitSync: { status: 'committed' } });
    const committed = JSON.parse(await git(['show', 'HEAD:.claude4spec/releases/v1.json'], dir)) as { acceptedShadow: unknown };
    expect(committed.acceptedShadow).toEqual({ id: 'run-8/work', tipSha: childTip });
    const tree = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).trim().split('\n');
    expect(tree).toEqual(
      expect.arrayContaining(['.claude4spec/runs/run-6/run.json', '.claude4spec/runs/run-7/run.json', '.claude4spec/runs/run-8/run.json']),
    );
    const runsDir = path.join(dir, '.claude4spec', 'runs');
    expect(chained.some((abs) => abs.startsWith(runsDir))).toBe(false);
  });

  it('[ac:ac-przyjecie-konca-lancucha-ktorego-kata-2] accepting the end of a chain that changes its ancestor\'s record directory after the ancestor\'s tip → 409 ACCEPT_OUTSIDE_PROJECTS naming that directory\'s files; the own directory stays exempt, the repository untouched', async () => {
    await chainScenario(() => write('.claude4spec/runs/run-7/notes.md', 'rewritten by the child\n'));
    tip = childTip;
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept({ ref: 'run-8/work' });
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.details).toEqual(['.claude4spec/runs/run-7/notes.md', '.claude4spec/runs/run-7/run.json']);
    await expectUntouched(res, 'ACCEPT_OUTSIDE_PROJECTS', before, dbBefore);
  });

  it('[section:nemiv2qh] the ancestors are read from the records in the shadow tip: a record without a readable parentRunId ends the chain — the unnamed Run\'s directory stays outside the specification', async () => {
    await chainScenario();
    // Re-grow the child with a record that names no parent.
    childTip = await chainRun('run-8', parentTip, null, () => write('pages/c.md', '# C\n\nC child\n'));
    tip = childTip;
    const res = await accept({ ref: 'run-8/work' });
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.code).toBe('ACCEPT_OUTSIDE_PROJECTS');
    expect((res.body as ErrorBody).error.details).toEqual(['.claude4spec/runs/run-7/run.json']);
  });

  it('[ac:ac-po-przyjeciu-konca-lancucha-cienie-pr] [section:3qrdxxh2] after accepting the end of a chain the ancestors\' shadows are no longer on the shadow list', async () => {
    await chainScenario();
    tip = childTip;
    const listed = async () =>
      ((await request(app).get(`/api/git/shadows?repoRoot=${encodeURIComponent(fs.realpathSync(dir))}`)).body.shadows as Array<{ id: string }>).map((s) => s.id).sort();
    expect(await listed()).toEqual(['run-7/work', 'run-8/work']);
    const res = await accept({ ref: 'run-8/work' });
    expect(res.status).toBe(201);
    expect(await listed()).toEqual([]);
    // The refs themselves stay: the ancestors left the list because their tips are ancestors of HEAD now.
    expect((await git(['rev-parse', 'refs/runs/run-7/work'], dir)).trim()).toBe(parentTip);
    await git(['merge-base', '--is-ancestor', parentTip, 'HEAD'], dir);
  });

  it('[ac:ac-cien-dodajacy-plik-do-korzenia-releas] a shadow adding a file to the releases root → 409 ACCEPT_RELEASES_IN_SHADOW', async () => {
    tip = await shadow('run-1/spec', c1, () => {
      write('pages/a.md', '# A\n\nA shadow\n');
      write('.claude4spec/releases/smuggled.json', JSON.stringify({ name: 'smuggled' }) + '\n');
    });
    headSha = await head();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept();
    expect(res.status).toBe(409);
    await expectUntouched(res, 'ACCEPT_RELEASES_IN_SHADOW', before, dbBefore);
  });

  it('[ac:ac-cien-modyfikujacy-istniejacy-plik-wyd] a shadow modifying an existing release file → 409 ACCEPT_RELEASES_IN_SHADOW', async () => {
    tip = await shadow('run-1/spec', c1, () => {
      const v0 = JSON.parse(read('.claude4spec/releases/v0.json')!) as Record<string, unknown>;
      write('.claude4spec/releases/v0.json', JSON.stringify({ ...v0, description: 'rewritten by a shadow' }, null, 2) + '\n');
    });
    headSha = await head();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept();
    expect(res.status).toBe(409);
    await expectUntouched(res, 'ACCEPT_RELEASES_IN_SHADOW', before, dbBefore);
  });

  it('[ac:ac-cien-w-konflikcie-z-masterem-accept-c] [section:1v6myis5] a shadow conflicting with the master → 409 ACCEPT_CONFLICTS carrying the conflicted files { path, kind, versions } (2.1.98, no bare list of paths) — from the trial merge, and from the real merge where the trial one is unavailable', async () => {
    tip = await shadow('run-1/spec', c1, () => write('pages/a.md', '# A\n\nA shadow\n'));
    write('pages/a.md', '# A\n\nA master\n');
    headSha = await commitAll('C2');
    const blob = async (rev: string) => (await git(['rev-parse', `${rev}:pages/a.md`], dir)).trim();
    const files = [{ path: 'pages/a.md', kind: 'content', versions: { base: await blob(c1), ours: await blob(headSha), theirs: await blob(tip) } }];
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept();
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.details).toEqual(files);
    await expectUntouched(res, 'ACCEPT_CONFLICTS', before, dbBefore);

    // git < 2.38: no trial merge — the real merge conflicts and the primitive aborts it.
    vi.spyOn(GitService.prototype as unknown as GitVersionHolder, 'gitVersion').mockResolvedValue('git version 2.37.1');
    const real = await accept();
    expect(real.status).toBe(409);
    expect((real.body as ErrorBody).error.details).toEqual(files);
    await expectUntouched(real, 'ACCEPT_CONFLICTS', before, dbBefore);
  });

  it('[ac:ac-przyjecie-w-trakcie-tury-agenta-accep] accepting while an agent turn runs → 409 ACCEPT_BUSY; so does a taken repository lock', async () => {
    await baseScenario();
    const before = await repoState();
    const dbBefore = dbState();
    turnActive = true;
    const res = await accept();
    expect(res.status).toBe(409);
    await expectUntouched(res, 'ACCEPT_BUSY', before, dbBefore);
    turnActive = false;

    // The lock held by another git operation: refused, not awaited.
    let free!: () => void;
    let taken!: () => void;
    const isTaken = new Promise<void>((resolve) => (taken = resolve));
    const holding = gitService.tryWithRepoLock(
      () =>
        new Promise<void>((resolve) => {
          free = resolve;
          taken();
        }),
    );
    await isTaken;
    const locked = await accept();
    expect(locked.status).toBe(409);
    await expectUntouched(locked, 'ACCEPT_BUSY', before, dbBefore);
    free();
    await holding;
    expect((await accept()).status).toBe(201);
  });

  it('[ac:ac-nazwa-zajeta-post-api-shadow-accept-z] a name already taken → POST /api/shadow-accept answers 409 RELEASE_NAME_CONFLICT', async () => {
    await baseScenario();
    const res = await accept({ name: 'v0' });
    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.code).toBe('RELEASE_NAME_CONFLICT');
  });

  it('[ac:ac-odmowa-release-name-conflict-przy-prz] a RELEASE_NAME_CONFLICT refusal of the acceptance does not change HEAD', async () => {
    await baseScenario();
    const before = await repoState();
    const dbBefore = dbState();
    const res = await accept({ name: '  v0  ' });
    expect(res.status).toBe(409);
    await expectUntouched(res, 'RELEASE_NAME_CONFLICT', before, dbBefore);
    expect(await head()).toBe(headSha);
    expect(suppressions).toEqual([]);
  });

  it('[entity:accept-shadow] the guards refuse in the record\'s order, no detected repository is GIT_UNAVAILABLE, an unknown shadow SHADOW_NOT_FOUND, and a repeated call after success is refused without a second release', async () => {
    await baseScenario();
    // No branch beats a stale SHA.
    await git(['checkout', '-q', '--detach'], dir);
    expect((await accept({ expectedTipSha: c1 })).body.error.code).toBe('ACCEPT_NO_BRANCH');
    await git(['checkout', '-q', 'main'], dir);
    // An unknown shadow comes before the SHA check.
    expect((await accept({ ref: 'nope/spec', expectedTipSha: c1 })).body.error.code).toBe('SHADOW_NOT_FOUND');
    // Stale beats dirty.
    write('pages/new.md', '# New\n');
    expect((await accept({ expectedHeadSha: c1 })).body.error.code).toBe('ACCEPT_STALE');
    fs.rmSync(path.join(dir, 'pages/new.md'));
    // 2.1.111 (M28): no repository detected — the only way git is unavailable (no `git.enabled` switch).
    fs.renameSync(path.join(dir, '.git'), path.join(dir, '.git-hidden'));
    const off = await accept();
    expect(off.status).toBe(400);
    expect(off.body.error.code).toBe('GIT_UNAVAILABLE');
    fs.renameSync(path.join(dir, '.git-hidden'), path.join(dir, '.git'));

    expect((await accept()).status).toBe(201);
    const again = await accept({ name: 'v2' });
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe('SHADOW_NOT_FOUND');
    expect(dbState().releases).toEqual([
      { name: 'v0', slug: 'v0' },
      { name: 'v1', slug: 'v1' },
    ]);
  });

  it('[section:ezudoqef] the acceptance holds the repository lock through its sequence: another taker meanwhile finds the lock held; the suppression covers the shadow paths and is lifted at the end', async () => {
    await baseScenario();
    let reached!: () => void;
    const atChain = new Promise<void>((resolve) => (reached = resolve));
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => (resume = resolve));
    chainHook = async () => {
      reached();
      await gate;
    };
    const pending = accept().then((r) => r);
    await atChain;
    expect(await gitService.tryWithRepoLock(async () => 'taken')).toBeNull();
    expect(suppressions).toHaveLength(1);
    expect(suppressions[0]!.released).toBe(false);
    expect([...suppressions[0]!.paths].sort()).toEqual(
      ['pages/a.md', 'pages/c.md', '.claude4spec/entities/endpoint/e1.json', '.claude4spec/entities/endpoint/e2.json', '.claude4spec/entities/endpoint/e3.json']
        .map((p) => path.join(dir, p))
        .sort(),
    );
    resume();
    expect((await pending).status).toBe(201);
    expect(suppressions[0]!.released).toBe(true);
    expect(broadcasts).toContainEqual({ kind: 'git:status-changed', headChanged: true });
  });

  it('[section:g4rsukyw] the release mutex covers a plain creation, which waits while it is held; an update of the release never takes it; a holder that fails releases it', async () => {
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => (resume = resolve));
    const holder = releaseService.withReleaseMutex(() => gate);
    const done: string[] = [];
    const creating = request(app)
      .post('/api/releases')
      .send({ name: 'v1', description: 'waits' })
      .then((r) => (done.push('create'), r));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(done).toEqual([]);
    resume();
    await holder;
    expect((await creating).status).toBe(201);

    let resume2!: () => void;
    const gate2 = new Promise<void>((resolve) => (resume2 = resolve));
    const holder2 = releaseService.withReleaseMutex(() => gate2);
    // 2.1.125: an update assigns no versions and does not take the mutex.
    expect((await request(app).patch('/api/releases/v1').send({ description: 'renamed meanwhile' })).status).toBe(200);
    resume2();
    await holder2;

    await expect(releaseService.withReleaseMutex(() => Promise.reject(new Error('holder failed')))).rejects.toThrow('holder failed');
    expect((await request(app).post('/api/releases').send({ name: 'v2', description: 'after a failed holder' })).status).toBe(201);
  });

  // ─── failures after the merge — the rollback ────────────────────────────────

  /** Fail the in-band chain of a.md (after the merge, before the release). */
  const failChainOfA = (): void => {
    chainHook = (abs, event) => {
      if (abs === path.join(pagesDir, 'a.md') && event !== 'unlink' && read('pages/a.md')?.includes('shadow')) {
        throw new Error('injected chain failure');
      }
    };
  };

  it('[ac:ac-porazka-po-scaleniu-a-przed-utworzeni] a failure after the merge and before the release, with no other writes meanwhile, leaves HEAD as before the call — and the mutex and the lock are released (a second call succeeds)', async () => {
    await baseScenario();
    failChainOfA();
    const res = await accept();
    expect(res.status).toBe(500);
    expect((res.body as ErrorBody).error.code).toBe('ACCEPT_FAILED');
    expect(await head()).toBe(headSha);
    expect((await git(['symbolic-ref', 'HEAD'], dir)).trim()).toBe('refs/heads/main');
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(suppressions[0]!.released).toBe(true);
    expect(broadcasts).toContainEqual({ kind: 'git:status-changed', headChanged: false });

    chainHook = null;
    expect((await accept()).status).toBe(201);
    expect((await request(app).post('/api/releases').send({ name: 'v2', description: 'after' })).status).toBe(201);
  });

  it('[ac:ac-porazka-po-scaleniu-a-przed-utworzeni-2] a failure after the merge and before the release, with no other writes meanwhile, leaves the index as before the call', async () => {
    await baseScenario();
    const before = await git(['ls-files', '--stage'], dir);
    failChainOfA();
    expect((await accept()).status).toBe(500);
    expect(await git(['ls-files', '--stage'], dir)).toBe(before);
    expect(await git(['diff', '--cached', '--name-only'], dir)).toBe('');
  });

  it('[ac:ac-porazka-po-scaleniu-a-przed-utworzeni-3] a failure after the merge and before the release, with no other writes meanwhile, leaves the shadow paths in the working tree as before the call', async () => {
    await baseScenario();
    const before = await repoState();
    failChainOfA();
    expect((await accept()).status).toBe(500);
    const after = await repoState();
    expect(after.worktree).toEqual(before.worktree);
    expect(after.status).toBe(before.status);
    expect(after).toEqual(before);
  });

  it('[ac:ac-nieudany-zapis-pliku-wydania-przy-prz] a failed write of the release file during the acceptance leaves HEAD as before the call — no release, no file, no cache row', async () => {
    await baseScenario();
    const before = await repoState();
    const dbBefore = dbState();
    vi.spyOn(ReleaseFileStore.prototype, 'write').mockImplementation(() => {
      throw new Error('EACCES: injected release-file write failure');
    });
    const res = await accept();
    expect(res.status).toBe(500);
    expect((res.body as ErrorBody).error.code).toBe('ACCEPT_FAILED');
    expect((res.body as ErrorBody).error.message).toContain('injected release-file write failure');
    expect(await head()).toBe(headSha);
    expect(await repoState()).toEqual(before);
    expect(dbState()).toEqual(dbBefore);
  });

  it('[ac:ac-po-nieudanym-przyjeciu-liczba-wierszy] after a failed acceptance the number of unreleased file_version rows of the merged pages is what it was before the call', async () => {
    await baseScenario();
    const before = { a: unreleasedPageRows('a.md'), c: unreleasedPageRows('c.md') };
    const dbBefore = dbState();
    // Fail late — after every chain ran and wrote its version.
    vi.spyOn(ReleaseFileStore.prototype, 'write').mockImplementation(() => {
      throw new Error('injected');
    });
    expect((await accept()).status).toBe(500);
    expect({ a: unreleasedPageRows('a.md'), c: unreleasedPageRows('c.md') }).toEqual(before);
    expect(dbState().fileVersions).toEqual(dbBefore.fileVersions);
  });

  it('[ac:ac-nieudane-przyjecie-cienia-dodajacego] a failed acceptance of a shadow adding a page leaves no delete row for that page', async () => {
    await baseScenario();
    vi.spyOn(ReleaseFileStore.prototype, 'write').mockImplementation(() => {
      throw new Error('injected');
    });
    expect((await accept()).status).toBe(500);
    expect(read('pages/c.md')).toBeNull();
    expect(pageRows('c.md').filter((r) => r.op === 'delete')).toEqual([]);
    expect(pageRows('c.md')).toEqual([]);
  });

  it('[ac:ac-po-nieudanym-przyjeciu-entity-version] after a failed acceptance entity_version has no new rows for the entities the shadow changed', async () => {
    await baseScenario();
    const before = { e1: entityRows('e1'), e2: entityRows('e2'), e3: entityRows('e3') };
    vi.spyOn(ReleaseFileStore.prototype, 'write').mockImplementation(() => {
      throw new Error('injected');
    });
    expect((await accept()).status).toBe(500);
    expect({ e1: entityRows('e1'), e2: entityRows('e2'), e3: entityRows('e3') }).toEqual(before);
    // The rollback's chains brought the index back with the files.
    expect(index.get('endpoint/e1')).toMatchObject({ summary: 'v1' });
    expect(index.has('endpoint/e2')).toBe(true);
    expect(index.has('endpoint/e3')).toBe(false);
  });

  it('[section:wh8x023p] a refused release transaction removes the written release file and its cache row, then rolls the merge back', async () => {
    await baseScenario();
    const before = await repoState();
    const dbBefore = dbState();
    vi.spyOn(versions, 'createVersion').mockImplementation(() => {
      throw new Error('injected transaction refusal');
    });
    const res = await accept();
    expect(res.status).toBe(500);
    expect((res.body as ErrorBody).error.code).toBe('ACCEPT_FAILED');
    expect(read('.claude4spec/releases/v1.json')).toBeNull();
    expect(await repoState()).toEqual(before);
    expect(dbState()).toEqual(dbBefore);
  });

  it('[section:wh8x023p] a failure AFTER the release transaction committed (reading the release back) is past the point of no return: the release file, its cache row and the versions stay, the merge commit lands, nothing is rolled back', async () => {
    await baseScenario();
    const breakdown = vi
      .spyOn(releaseService as unknown as { computeCountBreakdown(id: number): unknown }, 'computeCountBreakdown')
      .mockImplementationOnce(() => {
        throw new Error('injected read-back failure');
      });
    const res = await accept();
    expect(breakdown).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect((res.body as ErrorBody).error.message).toContain('injected read-back failure');
    expect((res.body as ErrorBody).error.code).not.toBe('ACCEPT_FAILED');
    // The error answer says the release commit landed — HEAD moved (the client keeps its own-op mark).
    expect((res.body as ErrorBody).error.gitSync?.status).toBe('committed');

    // The release file and its cache row stay.
    const file = JSON.parse(read('.claude4spec/releases/v1.json')!) as { acceptedShadow: { id: string; tipSha: string } };
    expect(file.acceptedShadow).toEqual({ id: 'run-1/spec', tipSha: tip });
    expect(dbState().releases).toEqual([
      { name: 'v0', slug: 'v0' },
      { name: 'v1', slug: 'v1' },
    ]);
    const v1 = releaseIdOf('v1');
    // The versions the transaction wrote and assigned point at an existing release.
    expect(entityRows('e1').at(-1)).toEqual({ op: 'update', changed_by: 'agent', release_id: v1 });
    expect(entityRows('e3')).toEqual([{ op: 'create', changed_by: 'agent', release_id: v1 }]);
    expect(pageRows('c.md').map((r) => r.release_id)).toEqual([v1]);
    expect(
      (db.prepare(`SELECT COUNT(*) AS n FROM entity_version WHERE release_id IS NOT NULL AND release_id NOT IN (SELECT id FROM spec_release)`).get() as { n: number }).n,
    ).toBe(0);

    // No rollback: the merge commit landed with the release file, two parents.
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
    expect((await git(['rev-list', '--parents', '-n', '1', 'HEAD'], dir)).trim().split(' ').slice(1)).toEqual([headSha, tip]);
    expect(JSON.parse(await git(['show', 'HEAD:.claude4spec/releases/v1.json'], dir))).toMatchObject({ name: 'v1' });
    expect(read('pages/c.md')).toBe('# C\n\nC shadow\n');
    expect(broadcasts).toContainEqual({ kind: 'git:status-changed', headChanged: true });
    expect(suppressions[0]!.released).toBe(true);

    // Mutex and lock released; the release reads back now.
    const listed = await request(app).get('/api/releases');
    expect((listed.body as { releases: Array<{ name: string }> }).releases.map((r) => r.name)).toEqual(['v1', 'v0']);
    expect((await request(app).post('/api/releases').send({ name: 'v2', description: 'after' })).status).toBe(201);
  });

  it('[section:rnwev4kg] an abort that fails → 500 ACCEPT_ABORT_FAILED with recovery.kind merge-abort-failed; the merge stays open and there is no release', async () => {
    await baseScenario();
    failChainOfA();
    vi.spyOn(gitService, 'abortMerge').mockResolvedValue({
      status: 'error',
      message: 'injected abort failure',
      recovery: { operation: 'commit-on-release', reason: 'injected abort failure', gitStderr: '', intentPrompt: 'end the merge', kind: 'merge-abort-failed' },
    });
    const res = await accept();
    expect(res.status).toBe(500);
    expect((res.body as ErrorBody).error.code).toBe('ACCEPT_ABORT_FAILED');
    expect((res.body as ErrorBody).error.recovery?.kind).toBe('merge-abort-failed');
    expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(true);
    expect(dbState().releases).toEqual([{ name: 'v0', slug: 'v0' }]);
    expect(suppressions[0]!.released).toBe(true);
    await git(['merge', '--abort'], dir);
  });

  it('[ac:ac-wydanie-utworzone-przez-release-creat] a release created by release_create while the acceptance holds the release mutex contains none of the versions the shadow brought', async () => {
    await baseScenario();
    let reached!: () => void;
    const atChain = new Promise<void>((resolve) => (reached = resolve));
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => (resume = resolve));
    chainHook = async () => {
      reached();
      await gate;
    };
    const accepting = accept().then((r) => r);
    await atChain;
    let created = false;
    const creating = request(app)
      .post('/api/releases')
      .send({ name: 'v2', description: 'Created meanwhile' })
      .then((r) => {
        created = true;
        return r;
      });
    await new Promise((resolve) => setTimeout(resolve, 150));
    // It waits for the mutex.
    expect(created).toBe(false);
    resume();
    const [acc, cre] = await Promise.all([accepting, creating]);
    expect(acc.status).toBe(201);
    expect(cre.status).toBe(201);
    expect(cre.body.countBreakdown).toEqual({ entities: {}, pages: 0, total: 0 });
    expect(acc.body.countBreakdown.total).toBe(5);
    // Its file did not ride in the acceptance commit.
    const acceptance = (await gitService.resolveReleaseCommit(path.join(dir, '.claude4spec/releases/v1.json')))!;
    const inAcceptance = (await git(['diff', '--name-only', `${acceptance}^1`, acceptance], dir)).split('\n');
    expect(inAcceptance).toContain('.claude4spec/releases/v1.json');
    expect(inAcceptance).not.toContain('.claude4spec/releases/v2.json');
    expect((await git(['rev-list', '--parents', '-n', '1', acceptance], dir)).trim().split(' ')).toHaveLength(3);
  });

  // ─── 2.1.52: the pending-changes test depends on the root ─────────────────────

  describe('2.1.52 — release content whole, the other registry roots only on collisions with the shadow', () => {
    const PLANS = '.claude4spec/plans';
    const SKILL = '.claude4spec/skills/s/SKILL.md';
    /** Committed plans + a skill on the master; the shadow edits a.md and runs `edit`; HEAD stays at that commit. */
    const plansScenario = async (edit: () => void = () => {}): Promise<void> => {
      write(`${PLANS}/kept.md`, '# Kept\n');
      write(`${PLANS}/touched.md`, '# Touched\n');
      write(`${PLANS}/gone.md`, '# Gone\n');
      write(SKILL, '---\nname: s\ndescription: a skill\n---\n# S\n');
      const base = await commitAll('plans and a skill');
      tip = await shadow('run-1/spec', base, () => {
        write('pages/a.md', '# A\n\nA shadow\n');
        edit();
      });
      headSha = base;
    };
    const expectDirty = async (paths: string[]): Promise<void> => {
      const before = await repoState();
      const dbBefore = dbState();
      const res = await accept();
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error.details).toEqual(paths);
      expect((res.body as ErrorBody).error.message).toContain('pending changes that collide with the merge');
      await expectUntouched(res, 'ACCEPT_DIRTY', before, dbBefore);
    };

    it('[ac:ac-nowy-plik-niesledzony-w-korzeniu-rele] a new untracked file in the releases root → 409 ACCEPT_DIRTY', async () => {
      await baseScenario();
      write('.claude4spec/releases/stray.json', '{}\n');
      await expectDirty(['.claude4spec/releases/stray.json']);
    });

    it('[ac:ac-zmodyfikowany-plik-sledzony-w-korzeni-5] a modified tracked file in the releases root → 409 ACCEPT_DIRTY', async () => {
      await baseScenario();
      write('.claude4spec/releases/v0.json', `${read('.claude4spec/releases/v0.json')!.trimEnd()} \n`);
      await expectDirty(['.claude4spec/releases/v0.json']);
    });

    it('[ac:ac-niesledzony-plik-w-korzeniu-plans-kto] an untracked file in plans that the shadow adds → 409 ACCEPT_DIRTY', async () => {
      await plansScenario(() => write(`${PLANS}/new.md`, '# New — shadow\n'));
      write(`${PLANS}/new.md`, '# New — mine\n');
      await expectDirty([`${PLANS}/new.md`]);
    });

    it('[ac:ac-niesledzony-plik-plans-x-przy-cieniu] an untracked file plans/x with the shadow adding plans/x/a.md → 409 ACCEPT_DIRTY', async () => {
      await plansScenario(() => write(`${PLANS}/x/a.md`, '# A — shadow\n'));
      write(`${PLANS}/x`, 'a file where the shadow puts a directory\n');
      await expectDirty([`${PLANS}/x`]);
    });

    it('[ac:ac-zmodyfikowany-plik-sledzony-w-korzeni-3] a modified tracked file in plans that the shadow changes → 409 ACCEPT_DIRTY', async () => {
      await plansScenario(() => write(`${PLANS}/touched.md`, '# Touched — shadow\n'));
      write(`${PLANS}/touched.md`, '# Touched — mine\n');
      await expectDirty([`${PLANS}/touched.md`]);
    });

    it('[ac:ac-zmodyfikowany-plik-sledzony-w-korzeni-6] a modified tracked file in plans that the shadow deletes → 409 ACCEPT_DIRTY', async () => {
      await plansScenario(() => fs.rmSync(path.join(dir, PLANS, 'gone.md')));
      write(`${PLANS}/gone.md`, '# Gone — mine\n');
      await expectDirty([`${PLANS}/gone.md`]);
    });

    it('[ac:ac-zastage-owany-plik-w-korzeniu-plans-a] a staged file in plans, whatever the shadow does → 409 ACCEPT_DIRTY', async () => {
      await plansScenario();
      write(`${PLANS}/kept.md`, '# Kept — staged\n');
      await git(['add', `${PLANS}/kept.md`], dir);
      await expectDirty([`${PLANS}/kept.md`]);
    });

    // 2.1.121 (M56 n8q4uesw): a plans root is in the set C — a pending plan file blocks only when the
    // shadow changes it; the shadows of the two scenarios below change no plan file.
    it('[ac:ac-zmodyfikowany-plik-sledzony-w-korzeni-2] a modified tracked file in plans that the shadow does not change does not block the acceptance', async () => {
      await plansScenario();
      write(`${PLANS}/kept.md`, '# Kept — mine\n');
      expect((await accept()).status).toBe(201);
    });

    it('[ac:ac-nowy-plik-niesledzony-w-korzeniu-plan] a new untracked file in plans that the shadow does not add does not block the acceptance', async () => {
      await plansScenario();
      write(`${PLANS}/draft.md`, '# Draft\n');
      expect((await accept()).status).toBe(201);
    });

    it('[ac:ac-zmodyfikowany-plik-sledzony-w-korzeni-4] a modified tracked file in skills that the shadow does not change does not block the acceptance', async () => {
      await plansScenario();
      write(SKILL, '---\nname: s\ndescription: a skill, edited\n---\n# S\n');
      expect((await accept()).status).toBe(201);
    });

    it('[ac:ac-po-udanym-przyjeciu-oczekujacy-plik-k] after a successful acceptance a pending file of the plans root is in the acceptance merge commit', async () => {
      await plansScenario();
      write(`${PLANS}/kept.md`, '# Kept — mine\n');
      write(`${PLANS}/draft.md`, '# Draft\n');
      expect((await accept()).status).toBe(201);
      const inMerge = (await git(['diff', '--name-only', 'HEAD^1', 'HEAD'], dir)).split('\n');
      expect(inMerge).toEqual(expect.arrayContaining([`${PLANS}/kept.md`, `${PLANS}/draft.md`, 'pages/a.md']));
      expect(await git(['show', `HEAD:${PLANS}/kept.md`], dir)).toBe('# Kept — mine\n');
      expect(await git(['status', '--porcelain', '--untracked-files=all', '--', PLANS], dir)).toBe('');
    });

    it('[ac:ac-po-udanym-przyjeciu-oczekujacy-plik-k-2] after a successful acceptance a pending file of the plans root is in no release_diff dimension of the acceptance release', async () => {
      await plansScenario();
      write(`${PLANS}/kept.md`, '# Kept — mine\n');
      write(`${PLANS}/draft.md`, '# Draft\n');
      const res = await accept();
      expect(res.status).toBe(201);
      const delta = await releaseService.getReleaseDiff(releaseIdOf('v0'), res.body.id as number);
      const text = JSON.stringify(delta);
      expect(text).toContain('a.md');
      expect(text).not.toContain('kept.md');
      expect(text).not.toContain('draft.md');
    });

    it('[ac:ac-po-nieudanym-commicie-scalajacym-przy] after a failed acceptance merge commit (merge-open) a pending file of the plans root is staged in the index of the open merge', async () => {
      await plansScenario();
      write(`${PLANS}/kept.md`, '# Kept — mine\n');
      const hook = path.join(dir, '.git', 'hooks', 'pre-commit');
      fs.mkdirSync(path.dirname(hook), { recursive: true });
      fs.writeFileSync(hook, '#!/bin/sh\necho "refused by hook" >&2\nexit 1\n', { mode: 0o755 });
      const res = await accept();
      expect(res.status).toBe(201);
      expect(res.body.gitSync.recovery.kind).toBe('merge-open');
      expect(res.body.gitSync.recovery.intentPrompt).toContain('keep them staged');
      expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(true);
      expect((await git(['diff', '--cached', '--name-only'], dir)).split('\n')).toContain(`${PLANS}/kept.md`);
      expect(await git(['diff', '--name-only', '--', PLANS], dir)).toBe('');
    });

    /** A rollback with pending plans files: a modified tracked one and an untracked one. */
    const rolledBack = async (): Promise<void> => {
      await plansScenario();
      write(`${PLANS}/kept.md`, '# Kept — mine\n');
      write(`${PLANS}/draft.md`, '# Draft\n');
      failChainOfA();
      const res = await accept();
      expect(res.status).toBe(500);
      expect((res.body as ErrorBody).error.code).toBe('ACCEPT_FAILED');
      expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
    };

    it('[ac:ac-po-cofnietym-przyjeciu-plik-niesledzo] after a rolled-back acceptance an untracked file in plans stays untracked', async () => {
      await rolledBack();
      expect(await git(['status', '--porcelain', '--untracked-files=all', '--', `${PLANS}/draft.md`], dir)).toBe(`?? ${PLANS}/draft.md\n`);
    });

    it('[ac:ac-po-cofnietym-przyjeciu-plik-niesledzo-2] after a rolled-back acceptance an untracked file in plans has its content from before the call', async () => {
      await rolledBack();
      expect(read(`${PLANS}/draft.md`)).toBe('# Draft\n');
    });

    it('[ac:ac-po-cofnietym-przyjeciu-zmodyfikowany] after a rolled-back acceptance a modified tracked file in plans has its content from before the call', async () => {
      await rolledBack();
      expect(read(`${PLANS}/kept.md`)).toBe('# Kept — mine\n');
    });

    it('[ac:ac-po-cofnietym-przyjeciu-niezastage-owa] after a rolled-back acceptance an unstaged change of a tracked file in plans stays unstaged', async () => {
      await rolledBack();
      expect(await git(['status', '--porcelain', '--', `${PLANS}/kept.md`], dir)).toBe(` M ${PLANS}/kept.md\n`);
      expect(await git(['diff', '--cached', '--name-only'], dir)).toBe('');
    });

    it('[ac:ac-przy-accept-abort-failed-intentprompt] at ACCEPT_ABORT_FAILED the intentPrompt of the repair window does not name a pending plans file the shadow does not change', async () => {
      await plansScenario();
      write(`${PLANS}/kept.md`, '# Kept — mine\n');
      failChainOfA();
      // A real failure of the internal `merge --abort`, so the real repair context is built.
      type GitRunner = { git: (args: string[], cwd: string, ...rest: unknown[]) => Promise<{ stdout: string; stderr: string }> };
      const runner = gitService as unknown as GitRunner;
      const original = runner.git.bind(gitService);
      vi.spyOn(runner, 'git').mockImplementation(async (args, cwd, ...rest) => {
        if (args[0] === 'merge' && args[1] === '--abort') {
          throw Object.assign(new Error('injected abort failure'), { stderr: 'fatal: injected abort failure' });
        }
        return original(args, cwd, ...rest);
      });
      const res = await accept();
      expect(res.status).toBe(500);
      const error = (res.body as ErrorBody).error as ErrorBody['error'] & { recovery: { kind: string; intentPrompt: string } };
      expect(error.code).toBe('ACCEPT_ABORT_FAILED');
      expect(error.recovery.kind).toBe('merge-abort-failed');
      expect(error.recovery.intentPrompt).toContain('pages/a.md');
      expect(error.recovery.intentPrompt).not.toContain('kept.md');
      vi.restoreAllMocks();
      await git(['merge', '--abort'], dir);
    });

    it('git refusing to start the merge over a local change the strict test did not see (a write meanwhile) → 409 ACCEPT_DIRTY, nothing merged', async () => {
      await baseScenario();
      write('pages/a.md', '# A\n\nwritten meanwhile\n');
      vi.spyOn(gitService, 'pendingChanges').mockResolvedValue({ status: 'clean' });
      const res = await accept();
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error.code).toBe('ACCEPT_DIRTY');
      expect((res.body as ErrorBody).error.details).toEqual(['pages/a.md']);
      expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
      expect(await head()).toBe(headSha);
      expect(read('pages/a.md')).toBe('# A\n\nwritten meanwhile\n');
      expect(dbState().releases).toEqual([{ name: 'v0', slug: 'v0' }]);
      expect(suppressions[0]!.released).toBe(true);
    });
  });

  // ─── 2.1.102: chat artifacts on the path chain, versioned on their kind's axis ──

  describe('2.1.102 — the acceptance versions chat artifacts through the same path chain, on the axis of their kind (M56 mghvzn0w)', () => {
    /** A chat artifact: a header that declares a state, a body that carries the content. */
    const artifact = (header: Record<string, string | boolean>, body: string): string =>
      `---\n${Object.entries(header).map(([k, v]) => `${k}: ${String(v)}`).join('\n')}\n---\n${body}`;
    // 2.1.121 (M56 n8q4uesw): a plans root is in the set R like these — the plans case of a Run
    // shadow is in the 2.1.121 block below.
    const ARTIFACTS = [
      { rootId: 'briefs', rel: 'b.md', header: { type: 'brief', implemented: false }, flip: { implemented: true } },
      { rootId: 'patches', rel: 'x.md', header: { type: 'patch', applied: false }, flip: { applied: true } },
    ] as const;
    const fileOf = (rootId: string, rel: string): string => `.claude4spec/${rootId}/${rel}`;
    const artifactRows = (rootId: string, rel: string): Array<{ op: string; changed_by: string; data: string }> =>
      db
        .prepare(`SELECT op, changed_by, data FROM file_version WHERE rootId = ? AND path = ? ORDER BY id`)
        .all(rootId, rel) as never;

    it('[ac:ac-przyjecie-cienia-ktory-w-pliku-artefa] accepting a shadow that changed only the frontmatter of an artifact file adds no row to that artifact\'s version history — while a body change of an artifact in the same shadow does add one, through the same chain', async () => {
      artifactChain = true;
      // The master: each artifact written and versioned, plus a brief whose body the shadow edits (the control).
      for (const a of ARTIFACTS) {
        write(fileOf(a.rootId, a.rel), artifact(a.header, `# ${a.rel}\n\nThe body.\n`));
        await fileVersions.recordVersion(a.rel, 'create', 'user', undefined, artifactSerializers.get(a.rootId), a.rootId);
      }
      write(fileOf('briefs', 'body.md'), artifact({ type: 'brief', implemented: false }, '# Body\n\nOld body.\n'));
      await fileVersions.recordVersion('body.md', 'create', 'user', undefined, artifactSerializers.get('briefs'), 'briefs');
      const base = await commitAll('artifacts');
      tip = await shadow('run-1/spec', base, () => {
        for (const a of ARTIFACTS) {
          write(fileOf(a.rootId, a.rel), artifact({ ...a.header, ...a.flip }, `# ${a.rel}\n\nThe body.\n`));
        }
        write(fileOf('briefs', 'body.md'), artifact({ type: 'brief', implemented: false }, '# Body\n\nNew body.\n'));
      });
      headSha = base;
      const before = new Map(ARTIFACTS.map((a) => [a.rootId, artifactRows(a.rootId, a.rel)]));

      const res = await accept();
      expect(res.status).toBe(201);

      for (const a of ARTIFACTS) {
        // The merge landed the new header on disk …
        expect(read(fileOf(a.rootId, a.rel)), a.rootId).toBe(artifact({ ...a.header, ...a.flip }, `# ${a.rel}\n\nThe body.\n`));
        // … and the artifact's version history is exactly what it was: no entry for a header-only change.
        expect(artifactRows(a.rootId, a.rel), a.rootId).toEqual(before.get(a.rootId));
        expect(artifactRows(a.rootId, a.rel), a.rootId).toHaveLength(1);
      }
      // The control: the chain did run over the artifact paths — a body change makes one row, as the agent.
      const control = artifactRows('briefs', 'body.md');
      expect(control).toHaveLength(2);
      expect(control[1]!.op).toBe('update');
      expect(control[1]!.changed_by).toBe('agent');
      expect((JSON.parse(control[1]!.data) as { content: string }).content).toContain('New body.');
      // The chain was suppressed for, and ran over, every merged artifact path.
      for (const a of ARTIFACTS) expect(suppressions[0]!.paths).toContain(path.join(dir, fileOf(a.rootId, a.rel)));
    });
  });

  // ─── 2.1.121 (M56 n8q4uesw / nemiv2qh / 1v6myis5): plan files of a Run shadow ──
  // A plans root is a root of the repository's projects (the set R): every change of a plan
  // file — its body, any header key, `applied` either way, a deletion, a move, a plan other than
  // the entry plan — rides the shadow without a refusal; the human decides in the preview (M63
  // `f7y5kxam`). The plan exemptions and the set E of 2.1.106–2.1.110 are gone. A path in the
  // directory of a workspace project whose context is not ready is `ACCEPT_PROJECT_NOT_READY`.
  // The workspace home is the repository root, the current project is `app-spec`, the workspace
  // also holds `other-spec`.

  describe('2.1.121 — plan files ride a Run shadow like any change in the roots of the repository\'s projects (M56 n8q4uesw)', () => {
    const PLANS = '.claude4spec/plans';
    const PLAN = `${PLANS}/p.md`;
    const OTHER_PLAN = `${PLANS}/q.md`;
    const RUN = 'run-plan-0001';
    const RUN_B = 'run-plan-0002';
    /** A body with lines far from the header — the master can change its end without touching the header's hunk. */
    const BODY = '# P\n\nLine 1.\nLine 2.\nLine 3.\nLine 4.\nLine 5.\nLine 6.\nLine 7.\nLine 8.\n';
    const planFile = (header: string, body = BODY): string => `---\n${header}\n---\n${body}`;
    const HEADER = 'type: plan\ntitle: P\napplied: false';
    const FLIPPED = 'type: plan\ntitle: P\napplied: true';
    /** 2.1.116 (dto `remote-run-task`): the task of a Remote Run of `projectId` on the plan `p.md` of that project. */
    const planTask = (projectId = 'app-spec'): Record<string, unknown> => ({
      version: 1,
      projectId,
      workflow: 'plan-execution',
      artifact: { kind: 'plan', projectId, path: 'p.md' },
    });
    const PLAN_TASK = planTask();
    /** A readable task without an artifact (a continuation resuming a run) — it carries no entry plan. */
    const NO_ARTIFACT_TASK = { version: 1, projectId: 'app-spec', workflow: 'plan-execution', resumeId: 'wf-0001' };

    /**
     * One Remote Run: `edit()` + its record (`task`, `parentRunId`) on top of `from`, committed as
     * `run <runId>: done`, ref `refs/runs/<runId>/work`; HEAD comes back to `main`.
     */
    const planRun = async (
      runId: string,
      from: string,
      task: unknown,
      edit: () => void,
      parentRunId: string | null = null,
    ): Promise<string> => {
      const tmp = `tmp-plan-run-${++n}`;
      await git(['checkout', '-q', '-b', tmp, from], dir);
      edit();
      write(
        `.claude4spec/runs/${runId}/run.json`,
        JSON.stringify({ runId, task, ...(parentRunId ? { parentRunId } : {}), outcome: 'done' }) + '\n',
      );
      const runTip = await commitAll(`run ${runId}: done`);
      await git(['update-ref', `refs/runs/${runId}/work`, runTip], dir);
      await git(['checkout', '-q', 'main'], dir);
      await git(['branch', '-q', '-D', tmp], dir);
      return runTip;
    };
    /** The master: the entry plan `p.md` with `header` and another plan `q.md`, committed; HEAD there. */
    const planBase = async (header = HEADER): Promise<string> => {
      write(PLAN, planFile(header));
      write(OTHER_PLAN, planFile('type: plan\ntitle: Q\napplied: false', '# Q\n'));
      const base = await commitAll('plans');
      headSha = base;
      return base;
    };
    /** A Run shadow from the plan base that edits a.md and runs `edit`; sets `tip`. */
    const runFromBase = async (edit: () => void, task: unknown = PLAN_TASK, header = HEADER): Promise<void> => {
      const base = await planBase(header);
      tip = await planRun(RUN, base, task, () => {
        write('pages/a.md', '# A\n\nA shadow\n');
        edit();
      });
    };
    const acceptRun = (runId = RUN, over: Partial<ShadowAcceptRequest> = {}) => accept({ ref: `${runId}/work`, ...over });
    /** 409 ACCEPT_OUTSIDE_PROJECTS naming exactly `paths`, the repository and the version log untouched. */
    const expectOutside = async (paths: string[], runId = RUN): Promise<void> => {
      const before = await repoState();
      const dbBefore = dbState();
      const res = await acceptRun(runId);
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error.details).toEqual(paths);
      await expectUntouched(res, 'ACCEPT_OUTSIDE_PROJECTS', before, dbBefore);
    };
    /** 2.1.121: 201 — the merge commit (two parents) carries `paths` (renames as a deletion and an addition). */
    const expectAccepted = async (paths: string[], runId = RUN): Promise<void> => {
      const res = await acceptRun(runId);
      expect(res.status).toBe(201);
      expect((await git(['rev-list', '--parents', '-n', '1', 'HEAD'], dir)).trim().split(' ')).toHaveLength(3);
      const inMerge = (await git(['diff', '--no-renames', '--name-only', 'HEAD^1', 'HEAD'], dir)).split('\n');
      expect(inMerge).toEqual(expect.arrayContaining(paths));
    };
    /** 2.1.121 (M56 `1v6myis5`): 409 ACCEPT_PROJECT_NOT_READY naming `projectIds`, the repository and the version log untouched. */
    const expectNotReady = async (projectIds: string[], runId = RUN): Promise<void> => {
      const before = await repoState();
      const dbBefore = dbState();
      const res = await acceptRun(runId);
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error.details).toEqual(projectIds);
      await expectUntouched(res, 'ACCEPT_PROJECT_NOT_READY', before, dbBefore);
      expect(suppressions).toEqual([]);
    };

    beforeEach(() => {
      releaseService.setWorkspaceHome(() => dir);
      releaseService.setWorkspaceProjects(() => ['app-spec', 'other-spec']);
      releaseService.setProjectId('app-spec');
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-w-plani-6] [entity:accept-shadow] a Run shadow setting `applied: true` in its entry plan is accepted — 201, the merge commit brings the flag onto the branch, and the header-only change adds no row to the plan\'s version history', async () => {
      artifactChain = true;
      const base = await planBase();
      await fileVersions.recordVersion('p.md', 'create', 'user', undefined, artifactSerializers.get('plans'), 'plans');
      const planRows = () => db.prepare(`SELECT id FROM file_version WHERE rootId = 'plans' AND path = 'p.md'`).all();
      const rowsBefore = planRows();
      tip = await planRun(RUN, base, PLAN_TASK, () => {
        write('pages/a.md', '# A\n\nA shadow\n');
        write(PLAN, planFile(FLIPPED));
      });
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ acceptedShadow: { id: `${RUN}/work`, tipSha: tip }, gitSync: { status: 'committed' } });
      // The flag is on the branch, in the merge commit (two parents: the previous HEAD, the tip).
      expect((await git(['rev-list', '--parents', '-n', '1', 'HEAD'], dir)).trim().split(' ').slice(1)).toEqual([headSha, tip]);
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(planFile(FLIPPED));
      expect((await git(['diff', '--name-only', 'HEAD^1', 'HEAD'], dir)).split('\n')).toContain(PLAN);
      expect(read(PLAN)).toBe(planFile(FLIPPED));
      // The plan went through the in-band chain, on its kind's axis: a header-only change is no new version.
      expect(suppressions[0]!.paths).toContain(path.join(dir, PLAN));
      expect(planRows()).toEqual(rowsBefore);
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-w-plani-2] a Run shadow setting `applied: true` in its entry plan whose header in the base has no `applied` key is accepted', async () => {
      await runFromBase(() => write(PLAN, planFile(FLIPPED)), PLAN_TASK, 'type: plan\ntitle: P');
      expect(await git(['show', `${headSha}:${PLAN}`], dir)).not.toContain('applied');
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(planFile(FLIPPED));
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-w-plani-3] a Run shadow setting `applied: true` in its entry plan with the header keys reordered (and quoted differently) is accepted — the header is compared by meaning', async () => {
      const reordered = "applied: true\ntitle: \"P\"\ntype: 'plan'";
      await runFromBase(() => write(PLAN, planFile(reordered)));
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(planFile(reordered));
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-w-plani-7] a Run shadow setting `applied: true` in its entry plan whose body the master changed since the base, away from the header, is accepted — the merge keeps both changes', async () => {
      const base = await planBase();
      tip = await planRun(RUN, base, PLAN_TASK, () => write(PLAN, planFile(FLIPPED)));
      const masterBody = BODY.replace('Line 8.', 'Line 8, edited on the master.');
      write(PLAN, planFile(HEADER, masterBody));
      headSha = await commitAll('master edits the plan body');
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(planFile(FLIPPED, masterBody));
    });

    it('[section:88o6tt2w] the shadow of a continuation Remote Run whose `task` carries no artifact of kind `plan`, setting `applied: true` in the entry plan of its ancestor, is accepted — the entry plan comes from the nearest ancestor carrying one', async () => {
      const base = await planBase();
      const parentTip = await planRun(RUN, base, PLAN_TASK, () => write('pages/a.md', '# A\n\nA parent\n'));
      tip = await planRun(RUN_B, parentTip, NO_ARTIFACT_TASK, () => write(PLAN, planFile(FLIPPED)), RUN);
      const res = await acceptRun(RUN_B);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ acceptedShadow: { id: `${RUN_B}/work`, tipSha: tip } });
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(planFile(FLIPPED));
    });

    it('[ac:ac-drugi-z-dwoch-cieni-ustawiajacych-app] the second of two Run shadows setting `applied: true` in the same entry plan is accepted after the first one', async () => {
      const base = await planBase();
      const tipA = await planRun(RUN, base, PLAN_TASK, () => {
        write('pages/a.md', '# A\n\nA by run A\n');
        write(PLAN, planFile(FLIPPED));
      });
      const tipB = await planRun(RUN_B, base, PLAN_TASK, () => {
        write('pages/b.md', '# B\n\nB by run B\n');
        write(PLAN, planFile(FLIPPED));
      });
      const first = await acceptRun(RUN, { expectedTipSha: tipA });
      expect(first.status).toBe(201);
      const second = await acceptRun(RUN_B, { name: 'v2', expectedTipSha: tipB, expectedHeadSha: await head() });
      expect(second.status).toBe(201);
      expect(second.body).toMatchObject({ acceptedShadow: { id: `${RUN_B}/work`, tipSha: tipB } });
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(planFile(FLIPPED));
      expect(await git(['show', 'HEAD:pages/b.md'], dir)).toBe('# B\n\nB by run B\n');
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-w-plani] a Run shadow setting `applied: true` in its entry plan whose file has a pending change on the master → 409 ACCEPT_DIRTY', async () => {
      await runFromBase(() => write(PLAN, planFile(FLIPPED)));
      write(PLAN, planFile(HEADER, `${BODY}Pending on the master.\n`));
      const before = await repoState();
      const dbBefore = dbState();
      const res = await acceptRun();
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error.details).toEqual([PLAN]);
      await expectUntouched(res, 'ACCEPT_DIRTY', before, dbBefore);
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-w-plani-8] a Run shadow setting `applied: true` in its entry plan which the master deleted since the base → 409 ACCEPT_CONFLICTS — the gate admits the change, the trial merge conflicts', async () => {
      const base = await planBase();
      tip = await planRun(RUN, base, PLAN_TASK, () => write(PLAN, planFile(FLIPPED)));
      fs.rmSync(path.join(dir, PLAN));
      headSha = await commitAll('master deletes the plan');
      const before = await repoState();
      const dbBefore = dbState();
      const res = await acceptRun();
      expect(res.status).toBe(409);
      expect(((res.body as ErrorBody).error.details as Array<{ path: string }>).map((f) => f.path)).toEqual([PLAN]);
      await expectUntouched(res, 'ACCEPT_CONFLICTS', before, dbBefore);
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-i-wstrz] [section:88o6tt2w] a Run shadow setting `applied: true` in its entry plan and injecting an anchor into its body is accepted', async () => {
      const anchored = planFile(FLIPPED, BODY.replace('Line 4.', 'Line 4. <!-- anchor: k3x9q2vz -->'));
      await runFromBase(() => write(PLAN, anchored));
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(anchored);
    });

    it('[ac:ac-cien-ustawiajacy-applied-true-w-plani-5] [ac:ac-cien-ustawiajacy-applied-true-w-plani-9] 2.1.121: a Run shadow setting `applied: true` in a plan other than its entry plan is accepted — no plan exemption gates it any more', async () => {
      await runFromBase(() => write(OTHER_PLAN, planFile('type: plan\ntitle: Q\napplied: true', '# Q\n')));
      await expectAccepted([OTHER_PLAN, 'pages/a.md']);
    });

    it('[ac:ac-cien-ustawiajacy-applied-false-w-plan] [ac:ac-cien-ustawiajacy-applied-false-w-plan-2] 2.1.121: a Run shadow setting `applied: false` in its entry plan is accepted', async () => {
      await runFromBase(() => write(PLAN, planFile(HEADER)), PLAN_TASK, FLIPPED);
      await expectAccepted([PLAN]);
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(planFile(HEADER));
    });

    it('[ac:ac-cien-zmieniajacy-cialo-planu-wejscia-2] [section:88o6tt2w] a Run shadow changing the body of its entry plan is accepted — the merge commit brings the plan in', async () => {
      const rewritten = planFile(HEADER, BODY.replace('Line 2.', 'Line 2, rewritten by the Run.'));
      await runFromBase(() => write(PLAN, rewritten));
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(rewritten);
      expect(read(PLAN)).toBe(rewritten);
    });

    it('[ac:ac-cien-zmieniajacy-title-planu-wejscia] [section:88o6tt2w] a Run shadow changing the `title` of its entry plan is accepted', async () => {
      const renamed = planFile('type: plan\ntitle: P renamed\napplied: false');
      await runFromBase(() => write(PLAN, renamed));
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${PLAN}`], dir)).toBe(renamed);
    });

    it('[ac:ac-przyjecie-cienia-zmieniajacego-cialo] [section:88o6tt2w] accepting a Run shadow changing the body of its entry plan adds a version of the plan', async () => {
      artifactChain = true;
      const base = await planBase();
      await fileVersions.recordVersion('p.md', 'create', 'user', undefined, artifactSerializers.get('plans'), 'plans');
      const planRows = () => db.prepare(`SELECT id FROM file_version WHERE rootId = 'plans' AND path = 'p.md'`).all();
      const rowsBefore = planRows();
      tip = await planRun(RUN, base, PLAN_TASK, () => {
        write('pages/a.md', '# A\n\nA shadow\n');
        write(PLAN, planFile(HEADER, BODY.replace('Line 2.', 'Line 2, rewritten by the Run.')));
      });
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(planRows()).toHaveLength(rowsBefore.length + 1);
    });

    it('[ac:ac-przyjecie-cienia-zmieniajacego-tylko] [section:88o6tt2w] accepting a Run shadow changing only the `title` of its entry plan adds no version of the plan', async () => {
      artifactChain = true;
      const base = await planBase();
      await fileVersions.recordVersion('p.md', 'create', 'user', undefined, artifactSerializers.get('plans'), 'plans');
      const planRows = () => db.prepare(`SELECT id FROM file_version WHERE rootId = 'plans' AND path = 'p.md'`).all();
      const rowsBefore = planRows();
      tip = await planRun(RUN, base, PLAN_TASK, () => {
        write('pages/a.md', '# A\n\nA shadow\n');
        write(PLAN, planFile('type: plan\ntitle: P renamed\napplied: false'));
      });
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(planRows()).toEqual(rowsBefore);
    });

    it('[section:n8q4uesw] 2.1.121: a Run shadow changing a header key of its entry plan other than `title` and `applied` is accepted', async () => {
      await runFromBase(() => write(PLAN, planFile('type: other\ntitle: P\napplied: false')));
      await expectAccepted([PLAN]);
    });

    it('[ac:ac-cien-runu-z-plikiem-przebiegu-w-korze] [entity:accept-shadow] a Run shadow carrying a run file in the `workflow-runs` root and the commits of its stages is accepted — the run file lies in a registry root, inside the set R', async () => {
      const RUN_FILE = '.claude4spec/workflow-runs/wf-0001.json';
      const base = await planBase();
      const tmp = `tmp-wf-${++n}`;
      await git(['checkout', '-q', '-b', tmp, base], dir);
      write(RUN_FILE, JSON.stringify({ id: 'wf-0001', workflow: 'plan-execution', steps: [] }) + '\n');
      await commitAll('plan');
      write('pages/a.md', '# A\n\nStage 1\n');
      await commitAll('stage 1');
      write(PLAN, planFile(FLIPPED, BODY.replace('Line 3.', 'Line 3. <!-- anchor: k3x9q2vz -->')));
      write(RUN_FILE, JSON.stringify({ id: 'wf-0001', workflow: 'plan-execution', steps: [], done: true }) + '\n');
      write(
        `.claude4spec/runs/${RUN}/run.json`,
        JSON.stringify({ runId: RUN, task: PLAN_TASK, outcome: 'done' }) + '\n',
      );
      tip = await commitAll(`run ${RUN}: done`);
      await git(['update-ref', `refs/runs/${RUN}/work`, tip], dir);
      await git(['checkout', '-q', 'main'], dir);
      await git(['branch', '-q', '-D', tmp], dir);
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${RUN_FILE}`], dir)).toContain('"done":true');
      expect(await git(['show', 'HEAD:pages/a.md'], dir)).toBe('# A\n\nStage 1\n');
    });

    it('[ac:ac-cien-usuwajacy-plik-planu-wejscia-kon] [ac:ac-cien-usuwajacy-plik-planu-wejscia-da] 2.1.121: a Run shadow deleting the file of its entry plan is accepted — the merge commit deletes it', async () => {
      await runFromBase(() => fs.rmSync(path.join(dir, PLAN)));
      await expectAccepted([PLAN]);
      expect(read(PLAN)).toBeNull();
    });

    it('[ac:ac-cien-przenoszacy-plik-planu-wejscia-k] [ac:ac-cien-przenoszacy-plik-planu-wejscia-d] 2.1.121: a Run shadow moving the file of its entry plan is accepted — the merge commit carries both paths', async () => {
      await runFromBase(() => {
        fs.renameSync(path.join(dir, PLAN), path.join(dir, PLANS, 'moved.md'));
      });
      await expectAccepted([`${PLANS}/moved.md`, PLAN]);
      expect(read(PLAN)).toBeNull();
      expect(read(`${PLANS}/moved.md`)).toBe(planFile(HEADER));
    });

    // ─── 2.1.121 (M56 n8q4uesw / 1v6myis5): other projects of the workspace ───
    /**
     * Another project of the workspace at `other/` (in the Run's repository) whose context is NOT
     * built here — or, with `outside`, one whose directory lies outside the Run's repository.
     */
    const wireOther = (outside = false): void => {
      const otherDir = outside ? path.join(path.dirname(dir), `${path.basename(dir)}-elsewhere`) : path.join(dir, 'other');
      releaseService.setWorkspaceProjectDirs(() => [
        { id: 'app-spec', name: 'App', dir },
        { id: 'other-spec', name: 'Other', dir: otherDir },
      ]);
    };
    const OTHER_PROJECT_PLAN = `other/${PLANS}/o.md`;
    const O_BASE = planFile('type: plan\ntitle: O\napplied: false', BODY);

    it('[ac:ac-cien-runu-zmieniajacy-tresc-planu-inn] a Run shadow changing the content of a plan of the Run\'s project other than its entry plan is accepted — the merge commit brings it in', async () => {
      const rewritten = planFile('type: plan\ntitle: Q\napplied: false', '# Q\n\nRewritten by the Run.\n');
      await runFromBase(() => write(OTHER_PLAN, rewritten));
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${OTHER_PLAN}`], dir)).toBe(rewritten);
    });

    it('[ac:ac-cien-runu-dodajacy-plan-w-projekcie-r] a Run shadow adding a plan in the Run\'s project is accepted', async () => {
      const added = planFile('type: plan\ntitle: New\napplied: false', '# New\n');
      await runFromBase(() => write(`${PLANS}/new.md`, added));
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${PLANS}/new.md`], dir)).toBe(added);
    });

    it('[section:n8q4uesw] a Run shadow adding a plan file under `other/` while the workspace project `other-spec` lies outside the Run\'s repository → 409 ACCEPT_OUTSIDE_PROJECTS — `other/` holds no root of the repository\'s projects', async () => {
      wireOther(true);
      await runFromBase(() => write(`other/${PLANS}/new.md`, planFile('type: plan\ntitle: New\napplied: false', '# New\n')));
      await expectOutside([`other/${PLANS}/new.md`]);
    });

    it('[ac:ac-cien-runu-usuwajacy-plan-inny-niz-pla-2] [section:n8q4uesw] 2.1.121: a Run shadow changing `applied` of a plan with a `task` without an artifact (no entry plan in its chain) is accepted', async () => {
      await runFromBase(() => write(PLAN, planFile(FLIPPED)), NO_ARTIFACT_TASK);
      await expectAccepted([PLAN]);
    });

    it('[section:n8q4uesw] 2.1.121: a Run shadow adding a plan with `applied: true` is accepted', async () => {
      await runFromBase(() => write(`${PLANS}/new.md`, planFile('type: plan\ntitle: New\napplied: true', '# New\n')));
      await expectAccepted([`${PLANS}/new.md`]);
    });

    it('[ac:ac-cien-runu-usuwajacy-plan-inny-niz-pla] [entity:accept-shadow] 2.1.121: a Run shadow deleting a plan other than its entry plan is accepted — the merge commit deletes it', async () => {
      await runFromBase(() => fs.rmSync(path.join(dir, OTHER_PLAN)));
      await expectAccepted([OTHER_PLAN]);
      expect(read(OTHER_PLAN)).toBeNull();
    });

    it('[section:1v6myis5] a Run shadow deleting a plan of another project of the workspace whose context is not ready → 409 ACCEPT_PROJECT_NOT_READY naming it, the repository untouched, nothing suppressed', async () => {
      wireOther();
      write(OTHER_PROJECT_PLAN, O_BASE);
      await runFromBase(() => fs.rmSync(path.join(dir, OTHER_PROJECT_PLAN)));
      await expectNotReady(['other-spec']);
    });

    it('[ac:ac-cien-runu-dodajacy-plik-w-korzeniu-st] [entity:accept-shadow] a Run shadow adding a file in the page root of another project whose context is not ready → 409 ACCEPT_PROJECT_NOT_READY, the repository untouched', async () => {
      wireOther();
      await runFromBase(() => write('other/pages/new.md', '# New\n'));
      await expectNotReady(['other-spec']);
    });

    it('[ac:ac-cien-runu-zmieniajacy-encje-innego-pr] [entity:accept-shadow] a Run shadow changing an entity of another project whose context is not ready → 409 ACCEPT_PROJECT_NOT_READY, the repository untouched', async () => {
      wireOther();
      write('other/.claude4spec/entities/endpoint/x.json', entityFile({ slug: 'x', summary: 'v1' }));
      await runFromBase(() => write('other/.claude4spec/entities/endpoint/x.json', entityFile({ slug: 'x', summary: 'v2' })));
      await expectNotReady(['other-spec']);
    });

    it('[section:rnwev4kg] ACCEPT_PROJECT_NOT_READY comes before ACCEPT_STALE and ACCEPT_DIRTY: a Run shadow changing a plan of a not-ready project which has a pending change on the master, with stale SHAs', async () => {
      wireOther();
      write(OTHER_PROJECT_PLAN, O_BASE);
      await runFromBase(() => write(OTHER_PROJECT_PLAN, O_BASE.replace('Line 2.', 'Line 2, rewritten by the Run.')));
      write(OTHER_PROJECT_PLAN, `${O_BASE}Pending on the master.\n`);
      const before = await repoState();
      const dbBefore = dbState();
      const res = await acceptRun(RUN, { expectedHeadSha: 'e'.repeat(40) });
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error.details).toEqual(['other-spec']);
      await expectUntouched(res, 'ACCEPT_PROJECT_NOT_READY', before, dbBefore);
    });

    it('[ac:ac-cien-runu-zmieniajacy-plan-ktory-na-m] a Run shadow changing a plan of the Run\'s project which has a pending change on the master → 409 ACCEPT_DIRTY', async () => {
      await runFromBase(() => write(OTHER_PLAN, planFile('type: plan\ntitle: Q\napplied: false', '# Q\n\nRewritten by the Run.\n')));
      write(OTHER_PLAN, planFile('type: plan\ntitle: Q\napplied: false', '# Q\n\nPending on the master.\n'));
      const before = await repoState();
      const dbBefore = dbState();
      const res = await acceptRun();
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error.details).toEqual([OTHER_PLAN]);
      await expectUntouched(res, 'ACCEPT_DIRTY', before, dbBefore);
    });

    // ─── 2.1.121 (M56 nk344dz5 / mghvzn0w / spu71m1a / qi04ao7g): plan files through the merge and its rollback ───
    // (a shadow changing the plans of another, BUILT project: `shadow-accept-multi-project.test.ts`)

    it('[section:mghvzn0w] [section:spu71m1a] a plan added in the Run\'s own project goes through the in-band chain of the Run\'s project — labelled with the server\'s origin and suppressed before the merge, captured on the plans axis as the agent', async () => {
      artifactChain = true;
      const added = planFile('type: plan\ntitle: New\napplied: false', '# New\n\nBrought by the Run.\n');
      await runFromBase(() => write(`${PLANS}/new.md`, added));
      const res = await acceptRun();
      expect(res.status).toBe(201);
      expect(await git(['show', `HEAD:${PLANS}/new.md`], dir)).toBe(added);
      const abs = path.join(dir, PLANS, 'new.md');
      expect(suppressions[0]!.paths).toContain(abs);
      // 2.1.121 (M56 `spu71m1a`): the same paths labelled in the same step, before the merge.
      expect(originLabels).toEqual([{ paths: suppressions[0]!.paths, mergeOpen: false }]);
      const rows = db.prepare(`SELECT op, changed_by FROM file_version WHERE rootId = 'plans' AND path = 'new.md'`).all();
      expect(rows).toEqual([expect.objectContaining({ changed_by: 'agent' })]);
    });

    it('[ac:ac-po-nieudanym-przyjeciu-cienia-zmienia] [section:qi04ao7g] a failure after the merge removes a plan file the shadow added in the Run\'s project from the working tree, as it was before the call, and lifts the suppression', async () => {
      const NEW = `${PLANS}/added.md`;
      await runFromBase(() => write(NEW, planFile('type: plan\ntitle: Added\napplied: false', '# Added\n')));
      failChainOfA();
      const res = await acceptRun();
      expect(res.status).toBe(500);
      expect((res.body as ErrorBody).error.code).toBe('ACCEPT_FAILED');
      expect(await head()).toBe(headSha);
      expect(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))).toBe(false);
      expect(read(NEW)).toBeNull();
      expect(await git(['ls-files', '--', NEW], dir)).toBe('');
      expect(suppressions[0]!.released).toBe(true);
    });

    it('[entity:accept-shadow] [section:n8q4uesw] 2.1.121: the flag change of an entry plan whose Run is another project\'s is accepted like any change in the roots — no exemption needs the current project any more', async () => {
      await runFromBase(() => write(PLAN, planFile(FLIPPED)), planTask('other-spec'));
      await expectAccepted([PLAN]);
    });
  });
});
