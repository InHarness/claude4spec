import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitService } from '../services/git.js';
import { shadowAdmittedByPlans, type ShadowDiffScope } from '../services/release-shadow-diff.js';
import { ProjectWsEmitter } from '../ws/project-emitter.js';
import type { WsGateway } from '../ws/gateway.js';
import { gitRouter, gitShadowsRouter } from './git.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.10 (M28 5eyq89gb / m28aug01, M49 7xmafzkd) — `POST /api/git/fetch` and
 * the widened `GET /api/git/status`, against real repositories: a bare
 * "remote", the project's working repo tracking it, and a second clone that
 * pushes commits the working repo has not fetched yet.
 */

const pexec = promisify(execFile);

/**
 * 2.1.121 (M28 `3buwjux7`): the shadow list is the process's route, outside the
 * project prefix — mounted here beside the project router and answered by one
 * project's git service, as the server answers it from a built project.
 */
function shadowsRouterOf(svc: GitService): express.Router {
  return gitShadowsRouter({ listShadows: (repoRoot) => svc.listShadows(repoRoot) });
}

/** `GET /api/git/shadows?repoRoot=<the repository root of dir>` — the root as git reports it (realpath'd). */
function shadowsUrl(dir: string): string {
  let root = dir;
  try {
    root = fs.realpathSync(dir);
  } catch {
    // a missing dir: the route answers an empty list for it
  }
  return `/api/git/shadows?repoRoot=${encodeURIComponent(root)}`;
}

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

async function initRepo(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-b', 'main'], dir);
  await git(['config', 'user.email', 'test@example.com'], dir);
  await git(['config', 'user.name', 'Test'], dir);
}

function writeConfigJson(cwd: string, gitCfg: Record<string, unknown>): void {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify(
      { $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: '.', builtin: true }], git: gitCfg },
      null,
      2,
    ),
  );
}

/** Tracked files and their content + porcelain status — the working tree as a value. */
async function workingTreeSnapshot(dir: string): Promise<{ files: Record<string, string>; porcelain: string }> {
  const files: Record<string, string> = {};
  for (const rel of (await git(['ls-files'], dir)).split('\n').filter(Boolean)) {
    files[rel] = fs.readFileSync(path.join(dir, rel), 'utf8');
  }
  return { files, porcelain: await git(['status', '--porcelain'], dir) };
}

// Isolate from the developer's global/system git config (credential helpers,
// default branch, proxies) — the repos below carry their own identity.
const savedEnv: Record<string, string | undefined> = {};
let emptyGlobalConfig: string;
beforeAll(() => {
  emptyGlobalConfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-gitcfg-')), 'gitconfig');
  fs.writeFileSync(emptyGlobalConfig, '');
  for (const [k, v] of Object.entries({
    GIT_CONFIG_GLOBAL: emptyGlobalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
  })) {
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

describe('POST /api/git/fetch + GET /api/git/status (2.1.10)', () => {
  let base: string;
  let work: string;
  let bare: string;
  let other: string;

  function appFor(svc: GitService): express.Express {
    return express().use(express.json()).use('/api/git', gitRouter(svc)).use('/api/git', shadowsRouterOf(svc)).use(errorHandler);
  }

  beforeEach(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-fetch-'));
    work = path.join(base, 'work');
    bare = path.join(base, 'remote.git');
    other = path.join(base, 'other');

    await pexec('git', ['init', '--bare', '-b', 'main', bare]);
    await initRepo(work);
    writeConfigJson(work, {});
    fs.writeFileSync(path.join(work, 'page.md'), '# page v1\n');
    await git(['add', 'page.md'], work);
    await git(['commit', '-m', 'first'], work);
    await git(['remote', 'add', 'origin', bare], work);
    await git(['push', '-u', 'origin', 'main'], work);

    // A teammate pushes 3 commits the working repo has not fetched yet.
    await pexec('git', ['clone', bare, other]);
    await git(['config', 'user.email', 'mate@example.com'], other);
    await git(['config', 'user.name', 'Mate'], other);
    for (const n of [1, 2, 3]) {
      fs.writeFileSync(path.join(other, `remote-${n}.md`), `# remote ${n}\n`);
      await git(['add', '.'], other);
      await git(['commit', '-m', `remote ${n}`], other);
    }
    await git(['push', 'origin', 'main'], other);
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('[entity:post-api-git-fetch] [entity:git-fetch-response] POST /api/git/fetch → 200 with { status: fetched, ahead, behind, message: null }', async () => {
    const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['ahead', 'behind', 'message', 'status']);
    expect(res.body).toEqual({ status: 'fetched', ahead: 0, behind: 3, message: null });
  });

  it('[ac:ac-po-post-api-git-fetch-z-wynikiem-fetc] [entity:git-status-response] after a fetched POST /api/git/fetch, GET /api/git/status reports behind = upstream commits the local branch lacks', async () => {
    const app = appFor(new GitService(work, [work]));
    // Before the fetch the local remote-tracking ref knows nothing new.
    const before = await request(app).get('/api/git/status');
    expect(before.status).toBe(200);
    expect(before.body.behind).toBe(0);

    const fetched = await request(app).post('/api/git/fetch');
    expect(fetched.body.status).toBe('fetched');

    const after = await request(app).get('/api/git/status');
    expect(after.status).toBe(200);
    const upstreamOnly = Number((await git(['rev-list', '--count', 'main..origin/main'], work)).trim());
    expect(upstreamOnly).toBe(3);
    expect(after.body.behind).toBe(upstreamOnly);
    expect(after.body.ahead).toBe(0);
    // Every field of the DTO is present — ahead/behind/lastFetchedAt are no longer optional.
    expect(Object.keys(after.body).sort()).toEqual(
      ['ahead', 'behind', 'branch', 'detected', 'isDirty', 'lastFetchedAt', 'remoteUrl', 'rootPath'].sort(),
    );
  });

  it('[ac:ac-po-pierwszym-post-api-git-fetch-z-wyn] after the first fetched POST /api/git/fetch, GET /api/git/status returns a non-empty lastFetchedAt', async () => {
    const app = appFor(new GitService(work, [work]));
    const before = await request(app).get('/api/git/status');
    expect(before.body.lastFetchedAt).toBeNull(); // the repository never fetched

    const fetched = await request(app).post('/api/git/fetch');
    expect(fetched.body.status).toBe('fetched');

    const after = await request(app).get('/api/git/status');
    expect(typeof after.body.lastFetchedAt).toBe('string');
    expect(after.body.lastFetchedAt).not.toBe('');
    expect(Number.isNaN(Date.parse(after.body.lastFetchedAt))).toBe(false);
  });

  it('[entity:git-status-response] GET /api/git/status outside a repository → detected false with ahead/behind/lastFetchedAt null', async () => {
    const plain = path.join(base, 'plain');
    fs.mkdirSync(plain);
    writeConfigJson(plain, {});
    const res = await request(appFor(new GitService(plain, [plain]))).get('/api/git/status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      detected: false,
      rootPath: null,
      remoteUrl: null,
      branch: null,
      isDirty: false,
      ahead: null,
      behind: null,
      lastFetchedAt: null,
    });
  });

  it('[ac:ac-gdy-pagesdir-le-y-w-worktree-git-get-a] a root of kind `pages` inside a git worktree → GET /api/git/status detected:true with remoteUrl, branch, rootPath and isDirty', async () => {
    const app = appFor(new GitService(work, [work]));
    const toplevel = (await git(['rev-parse', '--show-toplevel'], work)).trim();

    // The working tree carries an untracked `.claude4spec/config.json` → dirty.
    const dirty = await request(app).get('/api/git/status');
    expect(dirty.status).toBe(200);
    expect(dirty.body.detected).toBe(true);
    expect(dirty.body.remoteUrl).toBe(bare);
    expect(dirty.body.branch).toBe('main');
    expect(fs.realpathSync(dirty.body.rootPath)).toBe(fs.realpathSync(toplevel));
    expect(dirty.body.isDirty).toBe(true);

    // Commit everything → the same probe reports a clean tree.
    await git(['add', '-A'], work);
    await git(['commit', '-m', 'all'], work);
    const clean = await request(app).get('/api/git/status');
    expect(clean.body.detected).toBe(true);
    expect(clean.body.isDirty).toBe(false);
  });

  it('[ac:ac-gdy-zaden-korzen-objety-detect-nie-le] no root covered by detect() (the `pages` roots and the `sources` root) inside a git worktree → GET /api/git/status detected:false', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-plain-'));
    try {
      writeConfigJson(plain, {});
      const pagesDir = path.join(plain, 'pages');
      fs.mkdirSync(pagesDir);
      // Both the page root and the `sources` root (dir `.`) lie outside any worktree.
      const svc = new GitService(plain, [pagesDir], undefined, null, null, { sourceRootDirs: ['.'] });
      const outside = await request(appFor(svc)).get('/api/git/status');
      expect(outside.status).toBe(200);
      expect(outside.body).toEqual({
        detected: false,
        rootPath: null,
        remoteUrl: null,
        branch: null,
        isDirty: false,
        ahead: null,
        behind: null,
        lastFetchedAt: null,
      });

      // Control: the `sources` root alone inside a worktree → detected:true.
      const inside = await request(
        appFor(new GitService(work, [pagesDir], undefined, null, null, { sourceRootDirs: ['.'] })),
      ).get('/api/git/status');
      expect(inside.body.detected).toBe(true);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });

  it('[entity:git-status-response] 2.1.14: on detached HEAD GET /api/git/status reports branch null (every field present, typed) — and with branch null a `current`-mode release commit does not run (null), the pull commit is skipped, `named` still commits', async () => {
    const head = (await git(['rev-parse', 'HEAD'], work)).trim();
    await git(['checkout', head], work);
    writeConfigJson(work, {});
    const svc = new GitService(work, [work]);

    const res = await request(appFor(svc)).get('/api/git/status');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      ['ahead', 'behind', 'branch', 'detected', 'isDirty', 'lastFetchedAt', 'remoteUrl', 'rootPath'].sort(),
    );
    expect(res.body.detected).toBe(true);
    expect(typeof res.body.rootPath).toBe('string');
    expect(typeof res.body.remoteUrl).toBe('string');
    expect(res.body.branch).toBeNull();
    expect(typeof res.body.isDirty).toBe('boolean');
    expect(res.body.ahead).toBeNull();
    expect(res.body.behind).toBeNull();
    expect(res.body.lastFetchedAt === null || typeof res.body.lastFetchedAt === 'string').toBe(true);

    fs.writeFileSync(path.join(work, 'page.md'), '# page v2\n');
    expect(await svc.commitOnRelease({ name: 'v1', description: 'd' })).toBeNull();
    expect(await svc.commitPull({ name: 'v1' })).toEqual({ status: 'skipped' });

    await git(['branch', 'release-target', 'main'], work);
    writeConfigJson(work, { commitTarget: { mode: 'named', branch: 'release-target' } });
    const named = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(named?.status).toBe('committed');
    expect(named?.branch).toBe('release-target');
  });

  it('[ac:ac-po-post-api-git-fetch-z-wynikiem-fetc-2] after a fetched POST /api/git/fetch the server emits git:status-changed to the project room', async () => {
    const gateway = { broadcast: vi.fn() };
    const ws = new ProjectWsEmitter(gateway as unknown as WsGateway, 'proj-1');
    const res = await request(appFor(new GitService(work, [work], () => false, ws))).post('/api/git/fetch');
    expect(res.body.status).toBe('fetched');
    expect(gateway.broadcast).toHaveBeenCalledWith('proj-1', { kind: 'git:status-changed', headChanged: false });
  });

  it('[ac:ac-post-api-git-fetch-nie-zmienia-head] POST /api/git/fetch does not change HEAD', async () => {
    const headBefore = (await git(['rev-parse', 'HEAD'], work)).trim();
    const branchBefore = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], work)).trim();
    const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
    expect(res.body.status).toBe('fetched');
    expect(res.body.behind).toBe(3); // the remote refs DID move…
    expect((await git(['rev-parse', 'HEAD'], work)).trim()).toBe(headBefore); // …HEAD did not
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], work)).trim()).toBe(branchBefore);
  });

  it('[ac:ac-post-api-git-fetch-nie-zmienia-plikow] POST /api/git/fetch does not change working-tree files', async () => {
    const before = await workingTreeSnapshot(work);
    const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
    expect(res.body.status).toBe('fetched');
    const after = await workingTreeSnapshot(work);
    expect(after).toEqual(before);
    // The upstream's new files were fetched, not checked out.
    expect(fs.existsSync(path.join(work, 'remote-1.md'))).toBe(false);
  });

  it('[ac:ac-post-api-git-fetch-na-galezi-bez-upst] POST /api/git/fetch on a branch without an upstream → no-upstream', async () => {
    await git(['checkout', '-b', 'feature'], work);
    const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'no-upstream', ahead: null, behind: null, message: null });
  });

  it('[ac:ac-post-api-git-fetch-przy-config-git-en] POST /api/git/fetch is skipped only without a repository — a legacy git.enabled = false is ignored', async () => {
    // 2.1.111 (M28): no switch — a legacy `git.enabled: false` loads and has no effect.
    writeConfigJson(work, { enabled: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'fetched', ahead: 0, behind: 3, message: null });
    } finally {
      warn.mockRestore();
    }

    // No repository: skipped, nothing fetched.
    const plain = path.join(base, 'plain');
    fs.mkdirSync(plain);
    writeConfigJson(plain, {});
    const res = await request(appFor(new GitService(plain, [plain]))).post('/api/git/fetch');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'skipped', ahead: null, behind: null, message: null });
  });

  it('[ac:ac-post-api-git-fetch-w-detached-head-zw] POST /api/git/fetch on a detached HEAD → skipped', async () => {
    await git(['checkout', '--detach'], work);
    const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'skipped', ahead: null, behind: null, message: null });
  });

  it('[ac:ac-post-api-git-fetch-przy-nieosiagalnym] POST /api/git/fetch to an unreachable remote → error carrying git\'s message', async () => {
    await git(['remote', 'set-url', 'origin', path.join(base, 'does-not-exist.git')], work);
    const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('error');
    expect(res.body.ahead).toBeNull();
    expect(res.body.behind).toBeNull();
    expect(typeof res.body.message).toBe('string');
    // git's own diagnostic, naming the remote it could not reach.
    expect(res.body.message).toContain('does-not-exist.git');
  });

  it('[ac:ac-post-api-git-fetch-do-remote-wymagaja] POST /api/git/fetch to a remote requiring missing credentials → error within 60 s', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="c4s-test"' });
      res.end('Unauthorized');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await git(['remote', 'set-url', 'origin', `http://127.0.0.1:${port}/repo.git`], work);
      const started = Date.now();
      const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
      const elapsed = Date.now() - started;
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('error');
      expect(typeof res.body.message).toBe('string');
      expect(res.body.message.length).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(60_000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 70_000);

  it('[ac:ac-post-api-git-fetch-przy-zmienionych-p] POST /api/git/fetch with modified tracked files → fetched', async () => {
    fs.writeFileSync(path.join(work, 'page.md'), '# page v2 — unsaved edit\n');
    expect((await git(['status', '--porcelain', '--untracked-files=no'], work)).trim()).not.toBe('');
    const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('fetched');
    expect(fs.readFileSync(path.join(work, 'page.md'), 'utf8')).toBe('# page v2 — unsaved edit\n');
  });

  it('[ac:ac-post-api-git-fetch-w-trakcie-tury-age] POST /api/git/fetch during an agent turn mutating disk → fetched', async () => {
    const inFlightTurn = () => true;
    const res = await request(appFor(new GitService(work, [work], inFlightTurn))).post('/api/git/fetch');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('fetched');
    expect(res.body.behind).toBe(3);
  });

  // 2.1.46 (M28 5eyq89gb): after the upstream, fetch() pulls the shadow
  // namespace separately — `+refs/runs/*:refs/runs/*`, forced, pruned only there.
  const refsUnderRuns = async (): Promise<string[]> =>
    (await git(['for-each-ref', '--format=%(refname)', 'refs/runs/'], work)).split('\n').filter(Boolean);

  it('[ac:ac-post-api-git-fetch-z-wynikiem-fetched] POST /api/git/fetch with result fetched brings the refs/runs/* refs of the upstream remote', async () => {
    fs.writeFileSync(path.join(other, 'page.md'), '# page (shadow)\n');
    await git(['commit', '-q', '-am', 'shadow turn'], other);
    const shadowTip = (await git(['rev-parse', 'HEAD'], other)).trim();
    await git(['push', '-q', 'origin', 'HEAD:refs/runs/run-1/spec'], other);
    expect(await refsUnderRuns()).toEqual([]);

    const res = await request(appFor(new GitService(work, [work]))).post('/api/git/fetch');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('fetched');
    expect(await refsUnderRuns()).toEqual(['refs/runs/run-1/spec']);
    expect((await git(['rev-parse', 'refs/runs/run-1/spec'], work)).trim()).toBe(shadowTip);
  });

  it('[ac:ac-ref-refs-runs-usuniety-na-remote-znik] a refs/runs/* ref deleted on the remote disappears locally after a fetch with result fetched', async () => {
    await git(['push', '-q', 'origin', 'HEAD:refs/runs/kept/spec', 'HEAD:refs/runs/gone/spec'], other);
    const app = appFor(new GitService(work, [work]));
    expect((await request(app).post('/api/git/fetch')).body.status).toBe('fetched');
    expect(await refsUnderRuns()).toEqual(['refs/runs/gone/spec', 'refs/runs/kept/spec']);

    await git(['push', '-q', 'origin', ':refs/runs/gone/spec'], other);
    const res = await request(app).post('/api/git/fetch');
    expect(res.body.status).toBe('fetched');
    expect(await refsUnderRuns()).toEqual(['refs/runs/kept/spec']);
  });

  it('[ac:ac-ref-refs-runs-przepisany-na-remote-ni] a refs/runs/* ref rewritten on the remote by a non-fast-forward equals the remote after fetched', async () => {
    fs.writeFileSync(path.join(other, 'page.md'), '# page (shadow v1)\n');
    await git(['commit', '-q', '-am', 'shadow v1'], other);
    const v1 = (await git(['rev-parse', 'HEAD'], other)).trim();
    await git(['push', '-q', 'origin', 'HEAD:refs/runs/run-1/spec'], other);
    const app = appFor(new GitService(work, [work]));
    expect((await request(app).post('/api/git/fetch')).body.status).toBe('fetched');
    expect((await git(['rev-parse', 'refs/runs/run-1/spec'], work)).trim()).toBe(v1);

    // Rewrite: the new tip does not descend from the old one.
    fs.writeFileSync(path.join(other, 'page.md'), '# page (shadow v2, rewritten)\n');
    await git(['commit', '-q', '--amend', '-am', 'shadow v2'], other);
    const v2 = (await git(['rev-parse', 'HEAD'], other)).trim();
    await git(['push', '-q', '--force', 'origin', 'HEAD:refs/runs/run-1/spec'], other);
    await expect(pexec('git', ['merge-base', '--is-ancestor', v1, v2], { cwd: other })).rejects.toBeTruthy();

    const res = await request(app).post('/api/git/fetch');
    expect(res.body.status).toBe('fetched');
    expect((await git(['rev-parse', 'refs/runs/run-1/spec'], work)).trim()).toBe(v2);
    expect((await git(['rev-parse', 'refs/runs/run-1/spec'], bare)).trim()).toBe(v2);
  });

  it('[ac:ac-fetch-z-wynikiem-fetched-nie-usuwa-lo] a fetch with result fetched does not remove a local ref outside refs/runs/* that the remote lacks', async () => {
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/topic', 'HEAD:refs/runs/run-1/spec'], other);
    const app = appFor(new GitService(work, [work]));
    expect((await request(app).post('/api/git/fetch')).body.status).toBe('fetched');
    expect((await git(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/topic'], work)).trim()).toBe(
      'refs/remotes/origin/topic',
    );
    // Local refs the remote never had, and a remote-tracking ref whose branch the remote then deletes.
    await git(['branch', 'local-only'], work);
    await git(['update-ref', 'refs/custom/keep', 'HEAD'], work);
    await git(['push', '-q', 'origin', ':refs/heads/topic', ':refs/runs/run-1/spec'], other);

    const res = await request(app).post('/api/git/fetch');
    expect(res.body.status).toBe('fetched');
    const refs = (await git(['for-each-ref', '--format=%(refname)'], work)).split('\n').filter(Boolean);
    expect(refs).toEqual(
      expect.arrayContaining(['refs/remotes/origin/topic', 'refs/heads/local-only', 'refs/custom/keep', 'refs/heads/main']),
    );
    // The pruning did run — inside refs/runs/ only.
    expect(await refsUnderRuns()).toEqual([]);
  });

  it('[section:5eyq89gb] [entity:git-shadows-response] a superseding shadow pruned by fetch() takes the relation with it — the superseded shadow stays listed and loses supersededBy', async () => {
    fs.writeFileSync(path.join(other, 'page.md'), '# page (parent shadow)\n');
    await git(['commit', '-q', '-am', 'parent turn'], other);
    await git(['push', '-q', 'origin', 'HEAD:refs/runs/parent/work'], other);
    fs.writeFileSync(path.join(other, 'page.md'), '# page (child shadow)\n');
    await git(['commit', '-q', '-am', 'child turn'], other);
    await git(['push', '-q', 'origin', 'HEAD:refs/runs/child/work'], other);

    const app = appFor(new GitService(work, [work]));
    expect((await request(app).post('/api/git/fetch')).body.status).toBe('fetched');
    const before = (await request(app).get(shadowsUrl(work))).body.shadows as Array<Record<string, unknown>>;
    expect(before.find((s) => s.id === 'parent/work')?.supersededBy).toEqual(['child/work']);

    await git(['push', '-q', 'origin', ':refs/runs/child/work'], other);
    expect((await request(app).post('/api/git/fetch')).body.status).toBe('fetched');
    expect(await refsUnderRuns()).toEqual(['refs/runs/parent/work']);
    const after = (await request(app).get(shadowsUrl(work))).body.shadows as Array<Record<string, unknown>>;
    expect(after.map((s) => s.id)).toEqual(['parent/work']);
    expect(after[0]).not.toHaveProperty('supersededBy');
  });
});

/**
 * 2.1.46 (endpoint get-api-git-shadows, dto git-shadows-response, M28
 * dadc3w49) — `GET /api/git/shadows` against a real repository whose page
 * root is `pages/` (a release-flag root); `notes/` lies outside every root and
 * `.claude4spec/releases` is the releases root. Shadows are `refs/runs/*` refs
 * created locally — the same source the fetch fills.
 */
describe('GET /api/git/shadows (2.1.46)', () => {
  let work: string;
  let first: string;
  let n = 0;

  function appFor(svc: GitService): express.Express {
    return express().use(express.json()).use('/api/git', gitRouter(svc)).use('/api/git', shadowsRouterOf(svc)).use(errorHandler);
  }

  function writeConfig(): void {
    const dir = path.join(work, '.claude4spec');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify(
        { $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }], git: {} },
        null,
        2,
      ),
    );
  }

  const service = (): GitService => new GitService(work, [path.join(work, 'pages')]);

  async function commit(files: Record<string, string>, message: string): Promise<string> {
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
      fs.writeFileSync(path.join(work, rel), content);
      await git(['add', '--', rel], work);
    }
    await git(['commit', '-q', '-m', message], work);
    return (await git(['rev-parse', 'HEAD'], work)).trim();
  }

  /** `refs/runs/<id>`: one commit with `files` on top of `from`; HEAD stays on `main`. */
  async function shadow(id: string, from: string, files: Record<string, string>, subject = `shadow ${id}`): Promise<string> {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], work);
    const tip = await commit(files, subject);
    await git(['update-ref', `refs/runs/${id}`, tip], work);
    await git(['checkout', '-q', 'main'], work);
    await git(['branch', '-q', '-D', tmp], work);
    return tip;
  }

  const ids = (body: { shadows: Array<{ id: string }> }): string[] => body.shadows.map((s) => s.id);

  beforeEach(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-shadows-'));
    await initRepo(work);
    writeConfig();
    first = await commit({ 'pages/spec.md': '# spec v1\n', 'notes/outside.md': '# notes v1\n' }, 'first');
    await commit({ 'pages/other.md': '# other (main)\n' }, 'second');
  });

  afterEach(() => {
    fs.rmSync(work, { recursive: true, force: true });
  });

  it('[entity:get-api-git-shadows] [entity:git-shadows-response] [ac:ac-get-api-git-shadows-zwraca-ref-refs-r] returns a refs/runs/* ref that shares an ancestor with HEAD, is not its ancestor and changes a release root — 200 { shadows: [{ id, tipSha, tipCommittedAt, tipSubject }] }', async () => {
    const tip = await shadow('run-1/spec', first, { 'pages/spec.md': '# spec (shadow)\n' }, 'Shadow turn 1');
    const res = await request(appFor(service())).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['shadows']);
    expect(Array.isArray(res.body.shadows)).toBe(true);
    expect(res.body.shadows).toEqual([
      {
        id: 'run-1/spec',
        tipSha: tip,
        tipCommittedAt: (await git(['log', '-1', '--format=%cI', tip], work)).trim(),
        tipSubject: 'Shadow turn 1',
      },
    ]);
    const [entry] = res.body.shadows;
    expect(Object.keys(entry).sort()).toEqual(['id', 'tipCommittedAt', 'tipSha', 'tipSubject']);
    for (const key of ['id', 'tipSha', 'tipCommittedAt', 'tipSubject']) expect(typeof entry[key]).toBe('string');
    expect(Number.isNaN(Date.parse(entry.tipCommittedAt))).toBe(false);
    expect(entry).not.toHaveProperty('current');
  });

  it('[ac:ac-get-api-git-shadows-nie-zwraca-refa-b] does not return a ref that is an ancestor of HEAD', async () => {
    await git(['update-ref', 'refs/runs/contained/spec', first], work);
    await shadow('run-1/spec', first, { 'pages/spec.md': '# spec (shadow)\n' });
    const res = await request(appFor(service())).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(['run-1/spec']);
  });

  it('[ac:ac-get-api-git-shadows-nie-zwraca-refa-b-2] does not return a ref without a common ancestor with HEAD', async () => {
    await git(['checkout', '-q', '--orphan', 'unrelated'], work);
    await git(['rm', '-q', '-rf', '--cached', '.'], work);
    fs.mkdirSync(path.join(work, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(work, 'pages', 'spec.md'), '# spec (unrelated history)\n');
    await git(['add', 'pages/spec.md'], work);
    await git(['commit', '-q', '-m', 'unrelated root'], work);
    await git(['update-ref', 'refs/runs/unrelated/spec', 'HEAD'], work);
    await git(['checkout', '-q', '-f', 'main'], work);
    await git(['branch', '-q', '-D', 'unrelated'], work);
    await shadow('run-1/spec', first, { 'pages/spec.md': '# spec (shadow)\n' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await request(appFor(service())).get(shadowsUrl(work));
      expect(res.status).toBe(200);
      expect(ids(res.body)).toEqual(['run-1/spec']);
      expect(warn.mock.calls.some((c) => String(c[0]).includes('unrelated/spec'))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('[ac:ac-get-api-git-shadows-nie-zwraca-refa-c] does not return a ref outside a Run whose diff from the base does not touch the release roots', async () => {
    await shadow('outside/spec', first, { 'notes/outside.md': '# notes (shadow)\n' });
    await shadow('releases-only/spec', first, { '.claude4spec/releases/v9.json': '{}\n' });
    await shadow('entities/spec', first, { '.claude4spec/entities/ac/x.json': '{}\n' });
    await shadow('run-1/spec', first, { 'pages/spec.md': '# spec (shadow)\n' });
    const res = await request(appFor(service())).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    // The entities root carries the `release` flag too; `notes/` and the releases root do not count.
    expect(ids(res.body)).toEqual(['entities/spec', 'run-1/spec']);
  });

  /**
   * 2.1.110 (M28 dadc3w49 / m28l13rt): the plan admission of the list, wired
   * as the project context wires it — the M56 rule (`shadowAdmittedByPlans`)
   * over a comparison scope for the project `projectId`. The workspace is
   * app-spec (its plans root `.claude4spec/plans`) + other-spec (in `other/`,
   * plans root `other/.claude4spec/plans`), both with git; the home is the
   * repository root.
   */
  function serviceFor(projectId: string, opts: { home?: string | null } = {}): GitService {
    const svc = service();
    const real = fs.realpathSync(work);
    const plansDir = (projectDir: string): string => path.join(projectDir, '.claude4spec', 'plans');
    const scope: Pick<ShadowDiffScope, 'registryRoots' | 'workspaceHome' | 'workspaceProjectIds' | 'projectId' | 'planRoots'> = {
      // The registry of the current project (its own plans root by the KIND).
      registryRoots: [
        { kind: 'pages', dir: path.join(real, 'pages') },
        { kind: 'plans', dir: plansDir(projectId === 'other-spec' ? path.join(real, 'other') : real) },
      ],
      workspaceHome: opts.home === undefined ? work : opts.home,
      workspaceProjectIds: new Set(['app-spec', 'other-spec']),
      projectId,
      planRoots: [
        { projectId: 'app-spec', rootId: 'plans', dir: plansDir(real) },
        { projectId: 'other-spec', rootId: 'plans', dir: plansDir(path.join(real, 'other')) },
      ],
    };
    svc.setShadowPlanAdmission((s, rootPath) => shadowAdmittedByPlans(svc, s, scope, rootPath));
    return svc;
  }
  /** 2.1.116: a Remote Run record carries the order's `task` (dto `remote-run-task`), read by M55 `j8svkkoq`. */
  const runRecord = (runId: string, task: unknown, extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ runId, task, outcome: 'done', ...extra }) + '\n';
  const recordPath = (runId: string): string => `.claude4spec/runs/${runId}/run.json`;
  /** A task of the Remote Run project app-spec whose artifact has the kind `kind`. */
  const taskOf = (kind: string, artifactPath: string, artifactProjectId = 'app-spec'): Record<string, unknown> => ({
    version: 1,
    projectId: 'app-spec',
    workflow: kind === 'plan' ? 'plan-execution' : 'brief-implementation',
    artifact: { kind, projectId: artifactProjectId, path: artifactPath },
  });
  /** A Remote Run of app-spec on the plan `entry.md`, which the shadows below do not change. */
  const PLAN_RUN_APP = taskOf('plan', 'entry.md');

  it('[ac:ac-cien-runu-dodajacy-wylacznie-plan-w-i] [entity:get-api-git-shadows] a Remote Run shadow (`task` of app-spec with an artifact of kind `plan`) adding only a plan in another workspace project is on the shadow list of the Run\'s project', async () => {
    await shadow('run-plan-0001/work', first, {
      [recordPath('run-plan-0001')]: runRecord('run-plan-0001', PLAN_RUN_APP),
      'other/.claude4spec/plans/new.md': '---\ntitle: New in other\n---\n# New\n',
    });
    const res = await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(['run-plan-0001/work']);
    const [entry] = res.body.shadows;
    expect(Object.keys(entry).sort()).toEqual(['id', 'tipCommittedAt', 'tipSha', 'tipSubject']);
    // A plan in the Run's own project's plans root admits it too.
    await shadow('run-plan-0002/work', first, {
      [recordPath('run-plan-0002')]: runRecord('run-plan-0002', PLAN_RUN_APP),
      '.claude4spec/plans/own.md': '---\ntitle: Own\n---\n# Own\n',
    });
    expect(ids((await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work))).body)).toEqual([
      'run-plan-0001/work',
      'run-plan-0002/work',
    ]);
  });

  it('[ac:ac-cien-runu-dodajacy-wylacznie-plan-w-i] [ac:ac-get-api-git-shadows-wywolany-z-dwoch] [entity:get-api-git-shadows] 2.1.121: a Run shadow adding only a plan in another workspace project is on the list of the repository — the project holding that plan reads the same list as the Run\'s project', async () => {
    await shadow('run-plan-0001/work', first, {
      [recordPath('run-plan-0001')]: runRecord('run-plan-0001', PLAN_RUN_APP),
      'other/.claude4spec/plans/new.md': '---\ntitle: New in other\n---\n# New\n',
    });
    const res = await request(appFor(serviceFor('other-spec'))).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(['run-plan-0001/work']);
    // The same repository, read from the Run's project: the same list.
    expect((await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work))).body).toEqual(res.body);
  });

  it('[ac:ac-cien-runu-ktorego-jedyna-zmiana-jest-2] [entity:get-api-git-shadows] a Remote Run shadow (`task` with an artifact of kind `plan`) whose only change is the entry plan (its flag of execution, 2.1.113 also its body and `title`) is on the shadow list of the repository; 2.1.121 (M28 `88mvpxhp`): any change of a plan file admits it, `applied: false` included', async () => {
    const base = await commit({ '.claude4spec/plans/p.md': '---\ntitle: P\napplied: false\n---\n# P\n\nThe entry plan.\n' }, 'the entry plan');
    const PLAN_APP = taskOf('plan', 'p.md');
    await shadow('run-flag-0001/work', base, {
      [recordPath('run-flag-0001')]: runRecord('run-flag-0001', PLAN_APP),
      '.claude4spec/plans/p.md': '---\ntitle: P\napplied: true\n---\n# P\n\nThe entry plan.\n',
    });
    // 2.1.113 (M56 88o6tt2w): the entry plan's body and `title` changed, `applied` kept — admitted too.
    await shadow('run-flag-0002/work', base, {
      [recordPath('run-flag-0002')]: runRecord('run-flag-0002', PLAN_APP),
      '.claude4spec/plans/p.md': '---\ntitle: P renamed\napplied: false\n---\n# P\n\nA new body.\n',
    });
    // `applied` going `true` → `false`: 2.1.121 — no plan exemption any more, any plan file change admits the shadow.
    const appliedBase = await commit({ '.claude4spec/plans/q.md': '---\ntitle: Q\napplied: true\n---\n# Q\n' }, 'an applied plan');
    await shadow('run-flag-0003/work', appliedBase, {
      [recordPath('run-flag-0003')]: runRecord('run-flag-0003', taskOf('plan', 'q.md')),
      '.claude4spec/plans/q.md': '---\ntitle: Q\napplied: false\n---\n# Q\n',
    });
    const res = await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(['run-flag-0001/work', 'run-flag-0002/work', 'run-flag-0003/work']);
    // 2.1.121: one list per repository — another project of it reads the same.
    expect(ids((await request(appFor(serviceFor('other-spec'))).get(shadowsUrl(work))).body)).toEqual([
      'run-flag-0001/work',
      'run-flag-0002/work',
      'run-flag-0003/work',
    ]);
  });

  it('[section:88mvpxhp] 2.1.121: the project type plays no part — a project without a `pages` root (a Codebase) reads the same shadow list of the repository as a project with `pages`', async () => {
    await shadow('run-brief-0002/work', first, {
      [recordPath('run-brief-0002')]: runRecord('run-brief-0002', taskOf('brief', 'b.md')),
      'pages/spec.md': '# spec (by a brief Run)\n',
    });
    await shadow('run-prmt-0002/work', first, {
      [recordPath('run-prmt-0002')]: runRecord('run-prmt-0002', PLAN_RUN_APP),
      'pages/spec.md': '# spec (by a plan Run)\n',
      '.claude4spec/plans/own.md': '---\ntitle: Own\n---\n# Own\n',
    });
    // A project with `pages`: the rule does not depend on the workflow — 2.1.116 no brief exclusion.
    const withPages = await request(appFor(service())).get(shadowsUrl(work));
    expect(withPages.status).toBe(200);
    expect(ids(withPages.body)).toEqual(['run-brief-0002/work', 'run-prmt-0002/work']);
    // A project without `pages` (e.g. Codebase): the same list — its code root carries the `release` flag too.
    const codebase = new GitService(work, [], undefined, null, null, { sourceRootDirs: [work], hasPages: false });
    const res = await request(appFor(codebase)).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(res.body).toEqual(withPages.body);
    expect((await git(['for-each-ref', '--format=%(refname)', 'refs/runs/'], work)).trim().split('\n')).toEqual([
      'refs/runs/run-brief-0002/work',
      'refs/runs/run-prmt-0002/work',
    ]);
  });

  it('[entity:get-api-git-shadows] the plan admission holds only for a Remote Run whose `task` carries an artifact of kind `plan` and a readable own record in the tip, under a workspace home', async () => {
    const plan = { 'other/.claude4spec/plans/new.md': '---\ntitle: New\n---\n# New\n' };
    // An artifact of kind `brief`: another kind of artifact, not admitted.
    await shadow('run-brief-0001/work', first, {
      [recordPath('run-brief-0001')]: runRecord('run-brief-0001', taskOf('brief', 'b.md')),
      ...plan,
    });
    // An unreadable record.
    await shadow('run-bad-00001/work', first, { [recordPath('run-bad-00001')]: '{not json', ...plan });
    // A record of another runId is not the shadow's own Run's record.
    await shadow('run-own-00001/work', first, { [recordPath('run-xyz-00099')]: runRecord('run-xyz-00099', PLAN_RUN_APP), ...plan });
    // A deletion of a plan under a shadow whose own record (of its runId) is missing — the record
    // in its tip is run-del-00001's — is not admitted (2.1.121: the missing record, not the deletion).
    const base = await commit({ '.claude4spec/plans/gone.md': '# Gone\n' }, 'a plan to delete');
    await shadow('run-del-00001/work', base, { [recordPath('run-del-00001')]: runRecord('run-del-00001', PLAN_RUN_APP) });
    await git(['update-ref', 'refs/runs/run-del-00002/work', 'refs/runs/run-del-00001/work'], work);
    {
      const tmp = 'tmp-del';
      await git(['checkout', '-q', '-b', tmp, 'refs/runs/run-del-00002/work'], work);
      await git(['rm', '-q', '--', '.claude4spec/plans/gone.md'], work);
      await git(['commit', '-q', '-m', 'delete a plan'], work);
      await git(['update-ref', 'refs/runs/run-del-00002/work', 'HEAD'], work);
      await git(['checkout', '-q', 'main'], work);
      await git(['branch', '-q', '-D', tmp], work);
    }
    await git(['update-ref', '-d', 'refs/runs/run-del-00001/work'], work);
    const res = await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([]);
    // A valid plan Run shadow without a workspace home: its record has no path, so it is not let in.
    await shadow('run-home-0001/work', first, { [recordPath('run-home-0001')]: runRecord('run-home-0001', PLAN_RUN_APP), ...plan });
    expect(ids((await request(appFor(serviceFor('app-spec', { home: null }))).get(shadowsUrl(work))).body)).toEqual([]);
    expect(ids((await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work))).body)).toEqual(['run-home-0001/work']);
    // 2.1.121 (M28 `88mvpxhp`): a task of another project of the repository is no obstacle — the list is the repository's.
    await shadow('run-othr-0001/work', first, {
      [recordPath('run-othr-0001')]: runRecord('run-othr-0001', { ...taskOf('plan', 'entry.md', 'other-spec'), projectId: 'other-spec' }),
      ...plan,
    });
    expect(ids((await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work))).body)).toEqual([
      'run-home-0001/work',
      'run-othr-0001/work',
    ]);
  });

  it('[ac:ac-get-api-git-shadows-nie-zwraca-refa-c] a shadow outside a Run that adds only a plan file is not on the list, also with the plan admission wired', async () => {
    await shadow('outside/spec', first, { '.claude4spec/plans/x.md': '---\ntitle: X\n---\n# X\n' });
    await shadow('outside-2/work', first, { 'other/.claude4spec/plans/y.md': '# Y\n' });
    const res = await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([]);
  });

  it('[ac:ac-cien-remote-runu-ktorego-jedyna-zmian] [entity:get-api-git-shadows] a Remote Run shadow whose only change is a plan file, with no readable `task` in the record in its tip, is not on the shadow list', async () => {
    const plan = { 'other/.claude4spec/plans/new.md': '---\ntitle: New\n---\n# New\n' };
    // The record of a Run before 2.1.116: an `input` of kind `plan` and no `task` — not read any more.
    await shadow('run-oldr-0001/work', first, {
      [recordPath('run-oldr-0001')]: JSON.stringify({ runId: 'run-oldr-0001', input: { kind: 'plan', projectId: 'app-spec', path: 'entry.md' }, outcome: 'done' }) + '\n',
      ...plan,
    });
    // A task of a version this master does not know.
    await shadow('run-vers-0001/work', first, { [recordPath('run-vers-0001')]: runRecord('run-vers-0001', { ...PLAN_RUN_APP, version: 2 }), ...plan });
    // A task that is no object.
    await shadow('run-arry-0001/work', first, { [recordPath('run-arry-0001')]: runRecord('run-arry-0001', ['plan-execution']), ...plan });
    const res = await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([]);
    // Control: the same change with a readable `task` is on the list.
    await shadow('run-good-0001/work', first, { [recordPath('run-good-0001')]: runRecord('run-good-0001', PLAN_RUN_APP), ...plan });
    expect(ids((await request(appFor(serviceFor('app-spec'))).get(shadowsUrl(work))).body)).toEqual(['run-good-0001/work']);
  });

  it('[entity:get-api-git-shadows] no repository → 200 { shadows: [] }', async () => {
    await shadow('run-1/spec', first, { 'pages/spec.md': '# spec (shadow)\n' });
    // Control: with the repository detected the shadow is listed.
    expect(ids((await request(appFor(service())).get(shadowsUrl(work))).body)).toEqual(['run-1/spec']);

    const noRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-shadows-norepo-'));
    try {
      fs.mkdirSync(path.join(noRepo, 'pages'));
      writeConfigJson(noRepo, {});
      const res = await request(appFor(new GitService(noRepo, [path.join(noRepo, 'pages')]))).get(shadowsUrl(work));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ shadows: [] });
    } finally {
      fs.rmSync(noRepo, { recursive: true, force: true });
    }
  });

  it('[ac:ac-get-api-git-shadows-odpowiada-na-scie] [entity:get-api-git-shadows] 2.1.121: GET /api/git/shadows answers on the path without the project prefix; the project router no longer serves it', async () => {
    await shadow('run-1/spec', first, { 'pages/spec.md': '# spec (shadow)\n' });
    const svc = service();
    // Mounted as the server mounts it: the process route beside the project dispatch.
    const app = express()
      .use(express.json())
      .use('/api/git', shadowsRouterOf(svc))
      .use('/api/projects/:id/git', gitRouter(svc))
      .use(errorHandler);
    const res = await request(app).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(['run-1/spec']);
    // Under the project prefix there is no shadow list any more.
    expect((await request(app).get(`/api/projects/app-spec/git/shadows?repoRoot=${encodeURIComponent(fs.realpathSync(work))}`)).status).toBe(404);
  });

  it('[entity:get-api-git-shadows] [entity:git-shadows-response] 2.1.121: a missing `repoRoot`, or one that is not the root of the project\'s repository, answers 200 { shadows: [] }', async () => {
    await shadow('run-1/spec', first, { 'pages/spec.md': '# spec (shadow)\n' });
    const app = appFor(service());
    expect((await request(app).get('/api/git/shadows')).body).toEqual({ shadows: [] });
    expect((await request(app).get('/api/git/shadows?repoRoot=')).body).toEqual({ shadows: [] });
    // A sub-directory of the repository is no repository root.
    const sub = await request(app).get(shadowsUrl(path.join(work, 'pages')));
    expect(sub.status).toBe(200);
    expect(sub.body).toEqual({ shadows: [] });
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-shadows-elsewhere-'));
    try {
      expect((await request(app).get(shadowsUrl(elsewhere))).body).toEqual({ shadows: [] });
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
    // Control: the repository root lists it.
    expect(ids((await request(app).get(shadowsUrl(work))).body)).toEqual(['run-1/spec']);
  });

  it('[ac:ac-get-api-git-shadows-wywolany-z-dwoch] [section:88mvpxhp] 2.1.121: two projects of one repository read the same list — a shadow changing only the release root of the second project is on the list of the first too', async () => {
    // A second project in `other/` with its own page root `other/pages`.
    fs.mkdirSync(path.join(work, 'other', 'pages'), { recursive: true });
    const otherBase = await commit({ 'other/pages/o.md': '# o v1\n' }, 'the other project');
    const app = service();
    const other = new GitService(path.join(work, 'other'), [path.join(work, 'other', 'pages')]);
    // Wired as the server wires it: each reads the registry roots of every project of the workspace.
    const all = () => [...app.projectRegistryRoots(), ...other.projectRegistryRoots()];
    app.setRepoProjectRoots(all);
    other.setRepoProjectRoots(all);
    await shadow('run-other/work', otherBase, { 'other/pages/o.md': '# o (shadow)\n' });
    await shadow('run-app/work', otherBase, { 'pages/spec.md': '# spec (shadow)\n' });
    const fromApp = await request(appFor(app)).get(shadowsUrl(work));
    const fromOther = await request(appFor(other)).get(shadowsUrl(work));
    expect(fromApp.status).toBe(200);
    expect(ids(fromApp.body)).toEqual(['run-app/work', 'run-other/work']);
    expect(fromOther.body).toEqual(fromApp.body);
  });

  // 2.1.68 (M28 dadc3w49, dto git-shadows-response): supersession from the
  // commit graph — `supersededBy?: string[]` on a superseded entry only.
  const byId = (body: { shadows: Array<Record<string, unknown>> }): Record<string, Record<string, unknown>> =>
    Object.fromEntries(body.shadows.map((s) => [String(s.id), s]));

  it('[entity:git-shadows-response] [ac:ac-pozycja-cienia-ktorego-tip-jest-przod] a shadow whose tip is an ancestor of another, non-superseded listed shadow\'s tip carries supersededBy with that shadow\'s id', async () => {
    const parentTip = await shadow('parent/work', first, { 'pages/spec.md': '# spec (parent)\n' });
    const childTip = await shadow('child/work', parentTip, { 'pages/spec.md': '# spec (child)\n' });
    const res = await request(appFor(service())).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['shadows']);
    const listed = byId(res.body);
    // The filter is unchanged: the superseded shadow stays on the list.
    expect(Object.keys(listed).sort()).toEqual(['child/work', 'parent/work']);
    expect(listed['parent/work']).toEqual({
      id: 'parent/work',
      tipSha: parentTip,
      tipCommittedAt: (await git(['log', '-1', '--format=%cI', parentTip], work)).trim(),
      tipSubject: 'shadow parent/work',
      supersededBy: ['child/work'],
    });
    // The superseding shadow itself is not superseded → it carries exactly the DTO's required fields.
    expect(listed['child/work']!.tipSha).toBe(childTip);
    expect(Object.keys(listed['child/work']!).sort()).toEqual(['id', 'tipCommittedAt', 'tipSha', 'tipSubject']);
    // Exactly the DTO's fields, the optional one included only where it applies.
    expect(Object.keys(listed['parent/work']!).sort()).toEqual(['id', 'supersededBy', 'tipCommittedAt', 'tipSha', 'tipSubject']);
  });

  it('[entity:git-shadows-response] [ac:ac-pozycja-cienia-niebedacego-przodkiem] a shadow that is not an ancestor of any other listed shadow carries no supersededBy', async () => {
    const parentTip = await shadow('parent/work', first, { 'pages/spec.md': '# spec (parent)\n' });
    await shadow('child/work', parentTip, { 'pages/spec.md': '# spec (child)\n' });
    await shadow('lone/work', first, { 'pages/other.md': '# other (lone)\n' });
    // A sibling with the same base as `parent/work`, diverging from it — neither is an ancestor of the other.
    await shadow('sibling/work', first, { 'pages/spec.md': '# spec (sibling)\n' });
    const res = await request(appFor(service())).get(shadowsUrl(work));
    expect(res.status).toBe(200);
    const listed = byId(res.body);
    expect(Object.keys(listed).sort()).toEqual(['child/work', 'lone/work', 'parent/work', 'sibling/work']);
    for (const id of ['child/work', 'lone/work', 'sibling/work']) {
      expect(listed[id], id).not.toHaveProperty('supersededBy');
      expect(Object.keys(listed[id]!).sort(), id).toEqual(['id', 'tipCommittedAt', 'tipSha', 'tipSubject']);
    }
    expect(listed['parent/work']!.supersededBy).toEqual(['child/work']);
  });

  it('[entity:git-shadows-response] [ac:ac-w-lancuchu-trzech-cieni-supersededby] in a chain of three shadows the first one\'s supersededBy holds only the last one\'s id — and two children of one parent give it both ids', async () => {
    const grandTip = await shadow('grand/work', first, { 'pages/spec.md': '# spec (grandparent)\n' });
    const parentTip = await shadow('parent/work', grandTip, { 'pages/spec.md': '# spec (parent)\n' });
    await shadow('child/work', parentTip, { 'pages/spec.md': '# spec (child)\n' });
    const chain = byId((await request(appFor(service())).get(shadowsUrl(work))).body);
    expect(Object.keys(chain).sort()).toEqual(['child/work', 'grand/work', 'parent/work']);
    expect(chain['grand/work']!.supersededBy).toEqual(['child/work']);
    expect(chain['parent/work']!.supersededBy).toEqual(['child/work']);
    expect(chain['child/work']).not.toHaveProperty('supersededBy');

    // A second child of the same parent: two terminal shadows.
    await shadow('child2/work', parentTip, { 'pages/other.md': '# other (child 2)\n' });
    const forked = byId((await request(appFor(service())).get(shadowsUrl(work))).body);
    expect([...(forked['parent/work']!.supersededBy as string[])].sort()).toEqual(['child/work', 'child2/work']);
    expect([...(forked['grand/work']!.supersededBy as string[])].sort()).toEqual(['child/work', 'child2/work']);
    expect(forked['child/work']).not.toHaveProperty('supersededBy');
    expect(forked['child2/work']).not.toHaveProperty('supersededBy');
  });
});

/**
 * 2.1.49 (endpoints get-api-git-status / get-api-git-branches, dtos
 * git-status-response / git-branches-response) — the two reads the `#git`
 * settings card and the header `GitStatusBadge` consume: method + path, the
 * documented 200 and the exact DTO shape (every required field, typed, nothing
 * else).
 */
describe('GET /api/git/status + GET /api/git/branches — the settings card and header reads (2.1.49)', () => {
  let base: string;
  let work: string;
  let bare: string;

  function appFor(svc: GitService): express.Express {
    return express().use(express.json()).use('/api/git', gitRouter(svc)).use('/api/git', shadowsRouterOf(svc)).use(errorHandler);
  }

  beforeEach(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-reads-'));
    work = path.join(base, 'work');
    bare = path.join(base, 'remote.git');
    await pexec('git', ['init', '--bare', '-b', 'main', bare]);
    await initRepo(work);
    writeConfigJson(work, {});
    fs.writeFileSync(path.join(work, 'page.md'), '# page v1\n');
    await git(['add', '-A'], work);
    await git(['commit', '-m', 'first'], work);
    await git(['remote', 'add', 'origin', bare], work);
    await git(['push', '-u', 'origin', 'main'], work);
    await git(['branch', 'feature'], work);
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('[entity:get-api-git-status] [entity:git-status-response] GET /api/git/status → 200 with exactly the GitStatusResponse fields, each with its type', async () => {
    fs.writeFileSync(path.join(work, 'page.md'), '# page v2\n');
    const res = await request(appFor(new GitService(work, [work]))).get('/api/git/status');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      ['ahead', 'behind', 'branch', 'detected', 'isDirty', 'lastFetchedAt', 'remoteUrl', 'rootPath'].sort(),
    );
    expect(res.body.detected).toBe(true);
    expect(fs.realpathSync(res.body.rootPath)).toBe(fs.realpathSync(work));
    expect(res.body.remoteUrl).toBe(bare);
    expect(res.body.branch).toBe('main');
    expect(res.body.isDirty).toBe(true);
    expect(res.body.ahead).toBe(0);
    expect(res.body.behind).toBe(0);
    // `git push -u` alone never fetched: no FETCH_HEAD yet.
    expect(res.body.lastFetchedAt).toBeNull();
  });

  it('[entity:get-api-git-status] [entity:git-status-response] with a legacy git.enabled = false GET /api/git/status answers as with no key — the switch is gone, ahead/behind are measured', async () => {
    writeConfigJson(work, { enabled: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await request(appFor(new GitService(work, [work]))).get('/api/git/status');
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(
        ['ahead', 'behind', 'branch', 'detected', 'isDirty', 'lastFetchedAt', 'remoteUrl', 'rootPath'].sort(),
      );
      expect(res.body.detected).toBe(true);
      expect(res.body.branch).toBe('main');
      // 2.1.111 (M28): ahead/behind need only a detected repository with an upstream.
      expect(res.body.ahead).toBe(0);
      expect(res.body.behind).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('[entity:get-api-git-branches] [entity:git-branches-response] GET /api/git/branches → 200 { current, branches } with the current branch and the local branches only', async () => {
    const app = appFor(new GitService(work, [work]));
    const res = await request(app).get('/api/git/branches');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['branches', 'current']);
    expect(res.body.current).toBe('main');
    expect([...res.body.branches].sort()).toEqual(['feature', 'main']);
    // Local branches only — no remote-tracking `origin/*`.
    expect(res.body.branches.some((b: string) => b.startsWith('origin/'))).toBe(false);
  });

  it('[entity:get-api-git-branches] [entity:git-branches-response] [ac:ac-get-api-git-branches-zwraca-current] on a branch → current + the local branches; detached HEAD → current null with a non-empty list; a legacy git.enabled = false is ignored; only no repository → current null with an empty list (always 200)', async () => {
    const onBranch = await request(appFor(new GitService(work, [work]))).get('/api/git/branches');
    expect(onBranch.status).toBe(200);
    expect(onBranch.body.current).toBe('main');
    expect([...onBranch.body.branches].sort()).toEqual(['feature', 'main']);

    const head = (await git(['rev-parse', 'HEAD'], work)).trim();
    await git(['checkout', head], work);
    const detached = await request(appFor(new GitService(work, [work]))).get('/api/git/branches');
    expect(detached.status).toBe(200);
    expect(detached.body.current).toBeNull();
    expect([...detached.body.branches].sort()).toEqual(['feature', 'main']);

    // 2.1.111 (M28 ja538czb): a legacy `git.enabled: false` has no effect.
    writeConfigJson(work, { enabled: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const legacy = await request(appFor(new GitService(work, [work]))).get('/api/git/branches');
      expect(legacy.status).toBe(200);
      expect(legacy.body.current).toBeNull(); // still detached
      expect([...legacy.body.branches].sort()).toEqual(['feature', 'main']);
    } finally {
      warn.mockRestore();
    }

    const plain = path.join(base, 'plain');
    fs.mkdirSync(plain);
    writeConfigJson(plain, {});
    const noRepo = await request(appFor(new GitService(plain, [plain]))).get('/api/git/branches');
    expect(noRepo.status).toBe(200);
    expect(noRepo.body).toEqual({ current: null, branches: [] });
  });
});

/**
 * 2.1.49 (endpoint get-api-git-status) — the edge cases of the repository
 * probe behind `GET /api/git/status`: no `git` binary, no repository, and roots
 * of kind `pages` outside the worktree. The probe never throws; "no repository"
 * is `detected: false` (the `null` of the M28 contract), always with 200.
 */
describe('GET /api/git/status — detection edge cases (2.1.49)', () => {
  let base: string;
  let work: string;

  function appFor(svc: GitService): express.Express {
    return express().use(express.json()).use('/api/git', gitRouter(svc)).use('/api/git', shadowsRouterOf(svc)).use(errorHandler);
  }

  beforeEach(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-detect-'));
    work = path.join(base, 'work');
    await initRepo(work);
    writeConfigJson(work, {});
    fs.mkdirSync(path.join(work, 'pages'));
    fs.writeFileSync(path.join(work, 'seed.txt'), 'seed');
    await git(['add', 'seed.txt'], work);
    await git(['commit', '-m', 'seed'], work);
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('[ac:ac-detect-przy-braku-git-w-path-lub] without `git` in PATH (and without a repository) detect() resolves to detected: false without throwing, and GET /api/git/status answers 200 with the not-detected payload', async () => {
    const svc = new GitService(work, [path.join(work, 'pages')]);
    expect((await svc.detect()).detected).toBe(true); // the repository is there…

    const savedPath = process.env.PATH;
    const emptyBin = path.join(base, 'empty-bin');
    fs.mkdirSync(emptyBin);
    process.env.PATH = emptyBin; // …but no `git` binary can be found
    try {
      await expect(svc.detect()).resolves.toMatchObject({ detected: false, rootPath: null });
      const res = await request(appFor(svc)).get('/api/git/status');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        detected: false,
        rootPath: null,
        remoteUrl: null,
        branch: null,
        isDirty: false,
        ahead: null,
        behind: null,
        lastFetchedAt: null,
      });
    } finally {
      process.env.PATH = savedPath;
    }

    // No repository at all (git present): the same answer.
    const plain = path.join(base, 'plain');
    fs.mkdirSync(path.join(plain, 'pages'), { recursive: true });
    writeConfigJson(plain, {});
    const noRepo = new GitService(plain, [path.join(plain, 'pages')]);
    await expect(noRepo.detect()).resolves.toMatchObject({ detected: false, rootPath: null });
    const res = await request(appFor(noRepo)).get('/api/git/status');
    expect(res.status).toBe(200);
    expect(res.body.detected).toBe(false);
    expect(res.body.rootPath).toBeNull();
  });

  it('[ac:ac-gdy-wszystkie-releasable-roota-leza-poza] every `pages` root outside the worktree → not detected (no repository, no commit); some inside, some outside → detected, the outside ones skipped with a log and the commit covers the roots inside', async () => {
    const outside = path.join(base, 'outside-pages'); // a sibling of the worktree, in no repository
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'ext.md'), '# outside\n');

    // All `pages` roots outside the worktree: treated as no repository.
    const allOutside = new GitService(work, [outside]);
    const none = await request(appFor(allOutside)).get('/api/git/status');
    expect(none.status).toBe(200);
    expect(none.body.detected).toBe(false);
    expect(none.body.rootPath).toBeNull();
    expect(await allOutside.commitOnRelease({ name: 'v0', description: 'nothing' })).toBeNull();
    expect((await git(['rev-list', '--count', 'HEAD'], work)).trim()).toBe('1');

    // One root outside (listed first), one inside: the inside one is detected.
    fs.writeFileSync(path.join(work, 'pages', 'a.md'), '# a\n');
    const mixed = new GitService(work, [outside, path.join(work, 'pages')]);
    const some = await request(appFor(mixed)).get('/api/git/status');
    expect(some.status).toBe(200);
    expect(some.body.detected).toBe(true);
    expect(fs.realpathSync(some.body.rootPath)).toBe(fs.realpathSync(work));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await mixed.commitOnRelease({ name: 'v1', description: 'first cut' });
      expect(result?.status).toBe('committed');
      expect(warn.mock.calls.some((c) => String(c[0]).includes(outside) && String(c[0]).includes('outside the repository'))).toBe(true);
    } finally {
      warn.mockRestore();
    }
    const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], work)).split('\n');
    expect(tracked).toContain('pages/a.md');
    expect(tracked.some((t) => t.includes('ext.md'))).toBe(false);
  });
});
