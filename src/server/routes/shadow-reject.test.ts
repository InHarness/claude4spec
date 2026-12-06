/**
 * 2.1.97 (M56) — rejecting a shadow, `POST /api/shadow-reject` (endpoint
 * `post-api-shadow-reject`, dtos `shadow-reject-request` /
 * `shadow-reject-response`, spec-operation `reject-shadow`):
 * `ReleaseService.rejectShadow` → `rejectShadow` (`release-reject-shadow.ts`)
 * over the M28 primitive `deleteShadowRefs`.
 *
 * Everything runs against real repositories: a working repository `dir` whose
 * `main` tracks `origin/main` in a bare repository `bare`, with shadows
 * `refs/runs/<id>` (each changing a page, so the project's shadow list keeps
 * it) on both sides. A continuation is a shadow grown from its parent's tip.
 * Failures are produced by git itself: a remote without atomic push, a held
 * ref lock, a ref rewritten on the remote.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { diffEntity } from '../serialization/snapshot.js';
import type { SnapshotData } from '../serialization/types.js';
import type { PluginHost } from '../core/plugin-host/types.js';
import type { RawEntityReader } from '../discovery/raw-entity-reader.js';
import { FileSerializer } from '../services/file-serializer.js';
import { FileVersionService } from '../services/file-version.js';
import { GitService } from '../services/git.js';
import type { MarkdownFileStore } from '../services/markdown-file-store.js';
import type { PagesService } from '../services/pages.js';
import { ReleaseService } from '../services/release.js';
import { parseShadowRejectRequest } from '../services/release-reject-shadow.js';
import { workspaceShadowRepos } from './shadow-repo.js';
import type { TagsService } from '../services/tags.js';
import { VersionService } from '../services/versions.js';
import type { ShadowRejectRequest, ShadowRejectResponse } from '../../shared/entities.js';
import type { WsEvent } from '../../shared/types.js';
import type { WsEmitter } from '../ws/project-emitter.js';
import { errorHandler } from './errors.js';
import { shadowRejectRouter } from './shadow-reject.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

/** The SHA `ref` points at in `cwd`, `null` when the ref is absent. */
async function refSha(cwd: string, ref: string): Promise<string | null> {
  return pexec('git', ['rev-parse', '-q', '--verify', ref], { cwd })
    .then((r) => r.stdout.trim() || null)
    .catch(() => null);
}

const host = {
  getEntity: () => null,
  getAvailable: () => true,
  listEntities: () => [],
  snapshot: (_type: string, raw: unknown) => raw as SnapshotData,
  diff: (type: string, a: SnapshotData, b: SnapshotData) => diffEntity({ getEntity: () => null }, type, a, b),
} as unknown as PluginHost;

type ErrorBody = { error: { code: string; message: string; details?: string[] } };

// Isolate from the developer's global/system git config (hooks, push settings).
const savedEnv: Record<string, string | undefined> = {};
let emptyGlobalConfig: string;
beforeAll(() => {
  emptyGlobalConfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-gitcfg-')), 'gitconfig');
  fs.writeFileSync(emptyGlobalConfig, '');
  for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: emptyGlobalConfig, GIT_CONFIG_NOSYSTEM: '1' })) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(path.dirname(emptyGlobalConfig), { recursive: true, force: true });
});

describe('M56 shadow rejection — POST /api/shadow-reject (2.1.97)', () => {
  let tmp: string;
  let bare: string;
  let dir: string;
  let pagesDir: string;
  let db: Database.Database;
  let gitService: GitService;
  let releaseService: ReleaseService;
  let app: express.Express;
  let broadcasts: WsEvent[];
  let turnActive: boolean;
  let main: string;
  let n = 0;

  const write = (rel: string, content: string): void => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  const setConfig = (gitCfg: Record<string, unknown>): void =>
    write('.claude4spec/config.json', JSON.stringify({ $schemaVersion: 4, name: 'test', git: gitCfg }, null, 2));
  /** 2.1.111 (M28): git is unavailable only without a detected repository — hide `.git` and bring it back. */
  const hideRepo = (): void => fs.renameSync(path.join(dir, '.git'), path.join(dir, '.git-hidden'));
  const restoreRepo = (): void => fs.renameSync(path.join(dir, '.git-hidden'), path.join(dir, '.git'));

  /**
   * A shadow `refs/runs/<id>`: a page edit on top of `from`, committed, set
   * locally and pushed to the remote; HEAD comes back to `main`.
   */
  const shadow = async (id: string, from: string): Promise<string> => {
    const tmpBranch = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmpBranch, from], dir);
    write(`pages/${id.replace(/\//g, '-')}.md`, `# ${id}\n\nShadow ${id}\n`);
    await git(['add', 'pages'], dir);
    await git(['commit', '-q', '-m', `Shadow turn ${id}`], dir);
    const tip = (await git(['rev-parse', 'HEAD'], dir)).trim();
    await git(['update-ref', `refs/runs/${id}`, tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmpBranch], dir);
    await git(['push', '-q', 'origin', `refs/runs/${id}:refs/runs/${id}`], dir);
    return tip;
  };

  /** What the preview hands the reject window: the shadow's tip and its rejection set (u2). */
  const preview = async (id: string): Promise<{ tipSha: string; rejectSet: Array<{ id: string; tipSha: string }> }> => {
    const resolved = await gitService.resolveShadow(id, undefined, { rejectSet: true });
    if (!resolved?.rejectSet) throw new Error(`no rejectSet for ${id}`);
    return { tipSha: resolved.tipSha, rejectSet: resolved.rejectSet };
  };

  /** 2.1.121 (M56 `22u3o5bx`): the route lies outside the project prefix — the body names the repository (`repoRoot`). */
  const reject = (body: Record<string, unknown>) =>
    request(app).post('/api/shadow-reject').send({ repoRoot: dir, ...body });

  /** Reject `id` with exactly what its preview showed. */
  const rejectPreviewed = async (id: string) => {
    const { tipSha, rejectSet } = await preview(id);
    return reject({ ref: id, expectedTipSha: tipSha, expectedRejectSet: rejectSet });
  };

  const refsEverywhere = async (ids: string[]): Promise<Record<string, { local: string | null; remote: string | null }>> =>
    Object.fromEntries(
      await Promise.all(
        ids.map(async (id) => [
          id,
          { local: await refSha(dir, `refs/runs/${id}`), remote: await refSha(bare, `refs/runs/${id}`) },
        ]),
      ),
    );

  /** A commit on top of `parent` (not on any branch) — a rewritten tip. */
  const commitOff = async (parent: string, message: string): Promise<string> =>
    (await git(['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message], dir)).trim();

  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-shadow-reject-')));
    bare = path.join(tmp, 'remote.git');
    dir = path.join(tmp, 'work');
    pagesDir = path.join(dir, 'pages');
    await pexec('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    fs.mkdirSync(dir);
    await git(['init', '-q', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    setConfig({ enabled: true });
    write('pages/a.md', '# A\n');
    await git(['add', '-A'], dir);
    await git(['commit', '-q', '-m', 'init'], dir);
    main = (await git(['rev-parse', 'HEAD'], dir)).trim();
    await git(['remote', 'add', 'origin', bare], dir);
    await git(['push', '-q', '-u', 'origin', 'main'], dir);

    broadcasts = [];
    turnActive = false;
    db = new Database(':memory:');
    runMigrations(db);
    const serializer = new FileSerializer({ root: pagesDir } as unknown as MarkdownFileStore);
    const ws = { broadcast: (e: WsEvent) => broadcasts.push(e) } as unknown as WsEmitter;
    gitService = new GitService(dir, [pagesDir], () => turnActive, ws);
    releaseService = new ReleaseService(
      db,
      host,
      new VersionService(db),
      new FileVersionService(db, serializer),
      serializer,
      { hasTable: () => true, getEntity: () => null } as unknown as RawEntityReader,
      {} as unknown as TagsService,
      {} as unknown as PagesService,
      () => null,
      dir,
      ['pages'],
      [pagesDir],
    );
    releaseService.setGitService(gitService);

    app = express();
    app.use(express.json());
    app.use('/api/shadow-reject', shadowRejectRouter(workspaceShadowRepos(() => [{ dir, releases: releaseService }])));
    app.use(errorHandler);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // ── contract ───────────────────────────────────────────────────────────────

  it('[entity:post-api-shadow-reject] POST /api/shadow-reject with ShadowRejectRequest → 200 with ShadowRejectResponse; the refs of the set are gone on the remote and locally, git:status-changed { headChanged: false }, no release', async () => {
    const tip = await shadow('run-1/work', main);
    const res = await rejectPreviewed('run-1/work');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ rejected: ['run-1/work'], outcome: 'deleted' });
    expect(await refsEverywhere(['run-1/work'])).toEqual({ 'run-1/work': { local: null, remote: null } });
    expect(tip).toMatch(/^[0-9a-f]{40}/);
    expect(broadcasts).toContainEqual({ kind: 'git:status-changed', headChanged: false });
    // No trace in the specification: no release, HEAD unmoved.
    expect(db.prepare('SELECT COUNT(*) AS n FROM spec_release').get()).toEqual({ n: 0 });
    expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(main);
  });

  it('[entity:post-api-shadow-reject] the refusals render with their statuses: 400 VALIDATION, 400 GIT_UNAVAILABLE, 404 SHADOW_NOT_FOUND', async () => {
    const tip = await shadow('run-1/work', main);
    const noBody = await reject({});
    expect(noBody.status).toBe(400);
    expect((noBody.body as ErrorBody).error.code).toBe('VALIDATION');

    const unknown = await reject({ ref: 'no-such/work', expectedTipSha: tip, expectedRejectSet: [{ id: 'no-such/work', tipSha: tip }] });
    expect(unknown.status).toBe(404);
    expect((unknown.body as ErrorBody).error.code).toBe('SHADOW_NOT_FOUND');

    hideRepo();
    const off = await reject({ ref: 'run-1/work', expectedTipSha: tip, expectedRejectSet: [{ id: 'run-1/work', tipSha: tip }] });
    restoreRepo();
    expect(off.status).toBe(400);
    expect((off.body as ErrorBody).error.code).toBe('GIT_UNAVAILABLE');
  });

  it('[entity:shadow-reject-request] the body is ref + expectedTipSha + expectedRejectSet ({ id, tipSha }[]), all required: a missing or ill-shaped field → 400 VALIDATION before the repository is touched', async () => {
    expectTypeOf<ShadowRejectRequest>().toEqualTypeOf<{
      repoRoot: string;
      ref: string;
      expectedTipSha: string;
      expectedRejectSet: Array<{ id: string; tipSha: string }>;
    }>();
    const tip = await shadow('run-1/work', main);
    const valid = { repoRoot: dir, ref: 'run-1/work', expectedTipSha: tip, expectedRejectSet: [{ id: 'run-1/work', tipSha: tip }] };

    // The parser keeps exactly the DTO's fields.
    expect(Object.keys(parseShadowRejectRequest({ ...valid, extra: 1 })).sort()).toEqual(
      ['expectedRejectSet', 'expectedTipSha', 'ref', 'repoRoot'],
    );
    // 2.1.121 (M56 `22u3o5bx`): no, an empty, a relative or a project-less `repoRoot` → 400 VALIDATION.
    const { repoRoot: _repoRoot, ...withoutRepoRoot } = valid;
    for (const body of [
      withoutRepoRoot,
      { ...valid, repoRoot: '' },
      { ...valid, repoRoot: 'work' },
      { ...valid, repoRoot: path.join(tmp, 'no-such-repo') },
    ]) {
      const res = await request(app).post('/api/shadow-reject').send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((res.body as ErrorBody).error.code).toBe('VALIDATION');
    }

    for (const missing of ['ref', 'expectedTipSha', 'expectedRejectSet'] as const) {
      const body: Record<string, unknown> = { ...valid };
      delete body[missing];
      const res = await reject(body);
      expect(res.status, missing).toBe(400);
      expect((res.body as ErrorBody).error.code, missing).toBe('VALIDATION');
    }
    for (const bad of [
      { ...valid, ref: 7 },
      { ...valid, expectedTipSha: '' },
      { ...valid, expectedRejectSet: 'run-1/work' },
      { ...valid, expectedRejectSet: [{ id: 'run-1/work' }] },
      { ...valid, expectedRejectSet: [{ id: 3, tipSha: tip }] },
    ]) {
      const res = await reject(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect((res.body as ErrorBody).error.code).toBe('VALIDATION');
    }
    // Validation precedes the lock: it answers even while the lock is taken.
    let release!: () => void;
    let taken!: () => void;
    const isTaken = new Promise<void>((r) => (taken = r));
    const holding = gitService.tryWithRepoLock(async () => {
      taken();
      await new Promise<void>((r) => (release = r));
    });
    await isTaken;
    expect((await reject({ ref: 'run-1/work' })).body.error.code).toBe('VALIDATION');
    release();
    await holding;
    expect(await refsEverywhere(['run-1/work'])).toEqual({ 'run-1/work': { local: tip, remote: tip } });
  });

  it('[entity:shadow-reject-response] the 200 answer has exactly rejected (string[]) and outcome (deleted | local-only | remote-only), plus message only with remote-only', async () => {
    expectTypeOf<ShadowRejectResponse>().toEqualTypeOf<{
      rejected: string[];
      outcome: 'deleted' | 'local-only' | 'remote-only';
      message?: string;
    }>();
    await shadow('run-1/work', main);
    const deleted = await rejectPreviewed('run-1/work');
    expect(deleted.status).toBe(200);
    expect(Object.keys(deleted.body).sort()).toEqual(['outcome', 'rejected']);
    expect(Array.isArray(deleted.body.rejected) && deleted.body.rejected.every((id: unknown) => typeof id === 'string')).toBe(true);
    expect(deleted.body.outcome).toBe('deleted');

    await shadow('run-2/work', main);
    fs.writeFileSync(path.join(dir, '.git', 'refs', 'runs', 'run-2', 'work.lock'), '');
    const remoteOnly = await rejectPreviewed('run-2/work');
    expect(remoteOnly.status).toBe(200);
    expect(Object.keys(remoteOnly.body).sort()).toEqual(['message', 'outcome', 'rejected']);
    expect(remoteOnly.body.outcome).toBe('remote-only');
    expect(typeof remoteOnly.body.message).toBe('string');
  });

  // ── refusals ───────────────────────────────────────────────────────────────

  it('[ac:ac-post-api-shadow-reject-przy-wylaczony] POST /api/shadow-reject without a detected repository → 400 GIT_UNAVAILABLE, nothing deleted', async () => {
    const tip = await shadow('run-1/work', main);
    const body = { ref: 'run-1/work', expectedTipSha: tip, expectedRejectSet: [{ id: 'run-1/work', tipSha: tip }] };
    hideRepo();

    const res = await reject(body);
    restoreRepo();

    expect(res.status).toBe(400);
    expect((res.body as ErrorBody).error.code).toBe('GIT_UNAVAILABLE');
    expect(await refsEverywhere(['run-1/work'])).toEqual({ 'run-1/work': { local: tip, remote: tip } });
  });

  it('[ac:ac-post-api-shadow-reject-przy-zajetej-b] POST /api/shadow-reject while the repository lock is taken → 409 REJECT_BUSY, nothing deleted', async () => {
    const tip = await shadow('run-1/work', main);
    const body = { ref: 'run-1/work', expectedTipSha: tip, expectedRejectSet: [{ id: 'run-1/work', tipSha: tip }] };
    let release!: () => void;
    let taken!: () => void;
    const isTaken = new Promise<void>((r) => (taken = r));
    const holding = gitService.tryWithRepoLock(async () => {
      taken();
      await new Promise<void>((r) => (release = r));
    });
    await isTaken;

    const res = await reject(body);
    release();
    await holding;

    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.code).toBe('REJECT_BUSY');
    expect(await refsEverywhere(['run-1/work'])).toEqual({ 'run-1/work': { local: tip, remote: tip } });
  });

  it('[ac:ac-post-api-shadow-reject-w-trakcie-trwa] POST /api/shadow-reject during a running agent turn does not end with REJECT_BUSY — the rejection goes through', async () => {
    await shadow('run-1/work', main);
    turnActive = true;

    const res = await rejectPreviewed('run-1/work');

    expect((res.body as Partial<ErrorBody>).error?.code).not.toBe('REJECT_BUSY');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ rejected: ['run-1/work'], outcome: 'deleted' });
  });

  it('[ac:ac-post-api-shadow-reject-przy-odlaczony] POST /api/shadow-reject with a detached HEAD → 409 REJECT_NO_BRANCH', async () => {
    const tip = await shadow('run-1/work', main);
    await git(['checkout', '-q', '--detach', 'HEAD'], dir);

    const res = await reject({ ref: 'run-1/work', expectedTipSha: tip, expectedRejectSet: [{ id: 'run-1/work', tipSha: tip }] });

    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.code).toBe('REJECT_NO_BRANCH');
    expect(await refsEverywhere(['run-1/work'])).toEqual({ 'run-1/work': { local: tip, remote: tip } });
  });

  it('[ac:ac-post-api-shadow-reject-z-ref-cienia-k] POST /api/shadow-reject with the ref of a shadow that has supersededBy → 409 REJECT_SUPERSEDED', async () => {
    const parentTip = await shadow('run-7/work', main);
    const childTip = await shadow('run-8/work', parentTip);

    const res = await reject({
      ref: 'run-7/work',
      expectedTipSha: parentTip,
      expectedRejectSet: [{ id: 'run-7/work', tipSha: parentTip }],
    });

    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.code).toBe('REJECT_SUPERSEDED');
    expect((res.body as ErrorBody).error.details).toEqual(['run-8/work']);
    expect(await refsEverywhere(['run-7/work', 'run-8/work'])).toEqual({
      'run-7/work': { local: parentTip, remote: parentTip },
      'run-8/work': { local: childTip, remote: childTip },
    });
  });

  it('[ac:ac-post-api-shadow-reject-z-expectedtips] POST /api/shadow-reject with expectedTipSha other than the shadow\'s current tip → 409 REJECT_STALE', async () => {
    const tip = await shadow('run-1/work', main);
    const other = await commitOff(main, 'not the tip');

    const res = await reject({ ref: 'run-1/work', expectedTipSha: other, expectedRejectSet: [{ id: 'run-1/work', tipSha: tip }] });

    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.code).toBe('REJECT_STALE');
    expect((res.body as ErrorBody).error.message).toMatch(/Fetch/);
    expect(await refsEverywhere(['run-1/work'])).toEqual({ 'run-1/work': { local: tip, remote: tip } });
  });

  it('[ac:ac-post-api-shadow-reject-z-expectedreje] POST /api/shadow-reject with expectedRejectSet other than the current rejection set → 409 REJECT_STALE', async () => {
    const parentTip = await shadow('run-7/work', main);
    const childTip = await shadow('run-8/work', parentTip);
    // The current set is { run-8, run-7 }; the request leaves the ancestor out.
    expect((await preview('run-8/work')).rejectSet).toHaveLength(2);

    const missingAncestor = await reject({
      ref: 'run-8/work',
      expectedTipSha: childTip,
      expectedRejectSet: [{ id: 'run-8/work', tipSha: childTip }],
    });
    expect(missingAncestor.status).toBe(409);
    expect((missingAncestor.body as ErrorBody).error.code).toBe('REJECT_STALE');

    // Same ids, another SHA for one of them.
    const otherSha = await reject({
      ref: 'run-8/work',
      expectedTipSha: childTip,
      expectedRejectSet: [
        { id: 'run-8/work', tipSha: childTip },
        { id: 'run-7/work', tipSha: main },
      ],
    });
    expect(otherSha.status).toBe(409);
    expect((otherSha.body as ErrorBody).error.code).toBe('REJECT_STALE');

    expect(await refsEverywhere(['run-7/work', 'run-8/work'])).toEqual({
      'run-7/work': { local: parentTip, remote: parentTip },
      'run-8/work': { local: childTip, remote: childTip },
    });
  });

  it('[ac:ac-post-api-shadow-reject-dla-cienia-kto] POST /api/shadow-reject for a shadow whose ref on the remote was rewritten after the preview → 409 REJECT_STALE', async () => {
    const tip = await shadow('run-1/work', main);
    const previewed = await preview('run-1/work');
    const rewritten = await commitOff(tip, 'rewritten on the remote');
    await git(['push', '-q', 'origin', `+${rewritten}:refs/runs/run-1/work`], dir);

    const res = await reject({ ref: 'run-1/work', expectedTipSha: previewed.tipSha, expectedRejectSet: previewed.rejectSet });

    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.code).toBe('REJECT_STALE');
    expect((res.body as ErrorBody).error.message).toMatch(/Fetch/);
  });

  it('[ac:ac-po-reject-stale-z-powodu-refa-przepis] after REJECT_STALE caused by a ref rewritten on the remote every ref of the previewed set still exists on the remote and locally', async () => {
    const parentTip = await shadow('run-7/work', main);
    const childTip = await shadow('run-8/work', parentTip);
    const previewed = await preview('run-8/work');
    expect(previewed.rejectSet.map((p) => p.id).sort()).toEqual(['run-7/work', 'run-8/work']);
    // The ancestor's ref is rewritten on the remote after the preview.
    const rewritten = await commitOff(parentTip, 'rewritten parent');
    await git(['push', '-q', 'origin', `+${rewritten}:refs/runs/run-7/work`], dir);

    const res = await reject({ ref: 'run-8/work', expectedTipSha: previewed.tipSha, expectedRejectSet: previewed.rejectSet });

    expect(res.status).toBe(409);
    expect((res.body as ErrorBody).error.code).toBe('REJECT_STALE');
    expect(await refsEverywhere(['run-7/work', 'run-8/work'])).toEqual({
      'run-7/work': { local: parentTip, remote: rewritten },
      'run-8/work': { local: childTip, remote: childTip },
    });
  });

  it('[ac:ac-post-api-shadow-reject-ktorego-wypchn] POST /api/shadow-reject whose push of the deletions to the remote fails → 500 REJECT_FAILED with the cause', async () => {
    await shadow('run-1/work', main);
    await git(['config', 'receive.advertiseAtomic', 'false'], bare);

    const res = await rejectPreviewed('run-1/work');

    expect(res.status).toBe(500);
    expect((res.body as ErrorBody).error.code).toBe('REJECT_FAILED');
    expect((res.body as ErrorBody).error.message).toMatch(/atomic/i);
  });

  it('[ac:ac-po-reject-failed-lokalne-refy-wszystk] after REJECT_FAILED the local refs of every shadow of the rejection set still exist', async () => {
    const parentTip = await shadow('run-7/work', main);
    const childTip = await shadow('run-8/work', parentTip);
    await git(['config', 'receive.advertiseAtomic', 'false'], bare);
    const previewed = await preview('run-8/work');
    expect(previewed.rejectSet).toHaveLength(2);

    const res = await reject({ ref: 'run-8/work', expectedTipSha: previewed.tipSha, expectedRejectSet: previewed.rejectSet });

    expect(res.status).toBe(500);
    expect((res.body as ErrorBody).error.code).toBe('REJECT_FAILED');
    expect(await refSha(dir, 'refs/runs/run-7/work')).toBe(parentTip);
    expect(await refSha(dir, 'refs/runs/run-8/work')).toBe(childTip);
  });

  // ── outcomes ───────────────────────────────────────────────────────────────

  it('[ac:ac-post-api-shadow-reject-ktorego-usunie] POST /api/shadow-reject whose local deletion fails after the remote one landed → 200 with outcome: remote-only', async () => {
    const tip = await shadow('run-1/work', main);
    // A held ref lock makes the local transaction fail.
    fs.writeFileSync(path.join(dir, '.git', 'refs', 'runs', 'run-1', 'work.lock'), '');

    const res = await rejectPreviewed('run-1/work');

    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('remote-only');
    expect(res.body.rejected).toEqual(['run-1/work']);
    expect(res.body.message.length).toBeGreaterThan(0);
    expect(await refsEverywhere(['run-1/work'])).toEqual({ 'run-1/work': { local: tip, remote: null } });
  });

  it('[ac:ac-udane-post-api-shadow-reject-na-galez] a successful POST /api/shadow-reject on a branch without an upstream → outcome: local-only', async () => {
    const tip = await shadow('run-1/work', main);
    await git(['branch', '--unset-upstream'], dir);

    const res = await rejectPreviewed('run-1/work');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ rejected: ['run-1/work'], outcome: 'local-only' });
    expect(await refsEverywhere(['run-1/work'])).toEqual({ 'run-1/work': { local: null, remote: tip } });
  });

  it('[ac:ac-udane-post-api-shadow-reject-zwraca-r] a successful POST /api/shadow-reject answers rejected with the id of the rejected end of the chain', async () => {
    const parentTip = await shadow('run-7/work', main);
    await shadow('run-8/work', parentTip);

    const res = await rejectPreviewed('run-8/work');

    expect(res.status).toBe(200);
    expect(res.body.rejected).toContain('run-8/work');
    expect(await refSha(dir, 'refs/runs/run-8/work')).toBeNull();
    expect(await refSha(bare, 'refs/runs/run-8/work')).toBeNull();
  });

  it('[ac:ac-udane-post-api-shadow-reject-zwraca-r-2] a successful POST /api/shadow-reject answers rejected with the id of an ancestor whose only end of the chain is the rejected shadow', async () => {
    const grandTip = await shadow('run-6/work', main);
    const parentTip = await shadow('run-7/work', grandTip);
    await shadow('run-8/work', parentTip);

    const res = await rejectPreviewed('run-8/work');

    expect(res.status).toBe(200);
    expect([...res.body.rejected].sort()).toEqual(['run-6/work', 'run-7/work', 'run-8/work']);
    expect(await refsEverywhere(['run-6/work', 'run-7/work'])).toEqual({
      'run-6/work': { local: null, remote: null },
      'run-7/work': { local: null, remote: null },
    });
  });

  it('[ac:ac-udane-post-api-shadow-reject-jednego] a successful POST /api/shadow-reject of one of two children of the same parent answers rejected without the parent\'s id', async () => {
    const parentTip = await shadow('run-7/work', main);
    await shadow('run-8/work', parentTip);
    const sibling = await shadow('run-9/work', parentTip);

    const res = await rejectPreviewed('run-8/work');

    expect(res.status).toBe(200);
    expect(res.body.rejected).toEqual(['run-8/work']);
    expect(res.body.rejected).not.toContain('run-7/work');
    // The parent stays for the other end of the chain.
    expect(await refsEverywhere(['run-7/work', 'run-9/work'])).toEqual({
      'run-7/work': { local: parentTip, remote: parentTip },
      'run-9/work': { local: sibling, remote: sibling },
    });
  });

  it('[ac:ac-powtorzone-post-api-shadow-reject-po] a repeated POST /api/shadow-reject after a successful rejection → 404 SHADOW_NOT_FOUND', async () => {
    await shadow('run-1/work', main);
    const previewed = await preview('run-1/work');
    const body = { ref: 'run-1/work', expectedTipSha: previewed.tipSha, expectedRejectSet: previewed.rejectSet };

    expect((await reject(body)).status).toBe(200);
    const again = await reject(body);

    expect(again.status).toBe(404);
    expect((again.body as ErrorBody).error.code).toBe('SHADOW_NOT_FOUND');
  });

  it('[ac:ac-cien-odrzucony-na-galezi-z-upstreamem] a shadow rejected on a branch with an upstream does not come back to the shadow list after the next Fetch', async () => {
    await shadow('run-1/work', main);
    const kept = await shadow('run-2/work', main);
    expect((await gitService.listShadows())!.map((s) => s.id).sort()).toEqual(['run-1/work', 'run-2/work']);

    const res = await rejectPreviewed('run-1/work');
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('deleted');

    expect((await gitService.fetch()).status).toBe('fetched');
    const listed = await gitService.listShadows();
    expect(listed!.map((s) => s.id)).toEqual(['run-2/work']);
    expect(await refSha(dir, 'refs/runs/run-1/work')).toBeNull();
    expect(await refSha(dir, 'refs/runs/run-2/work')).toBe(kept);
  });
});
