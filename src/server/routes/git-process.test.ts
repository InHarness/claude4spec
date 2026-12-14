import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitService } from '../services/git.js';
import { ProjectWsEmitter } from '../ws/project-emitter.js';
import type { WsGateway } from '../ws/gateway.js';
import { gitRouter, reloadProjectsOfRepo, workspaceRepoRootOf } from './git.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.158 (M28 `3buwjux7`, `qdgstq7n`, `wyfi1e4o`; M31 `ic35jwy6`; M49
 * `7xmafzkd`) — the git router of the process: mounted once, outside the
 * project prefix, the repository named by `repoRoot` (query or body) or the
 * workspace's by default; `POST /push` and `GET /log`; the reload of every
 * project of the synced repository.
 */

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

async function head(dir: string): Promise<string> {
  return (await git(['rev-parse', 'HEAD'], dir)).trim();
}

async function identity(dir: string, name: string, email: string): Promise<void> {
  await git(['config', 'user.email', email], dir);
  await git(['config', 'user.name', name], dir);
}

async function commitFiles(dir: string, files: Record<string, string>, message: string): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
    await git(['add', rel], dir);
  }
  await git(['commit', '-m', message], dir);
}

function writeConfigJson(cwd: string): void {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: '.', kind: 'pages', builtin: true }] }, null, 2),
  );
}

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

describe('the process git router (2.1.158)', () => {
  let base: string;
  let work: string;
  let bare: string;
  let other: string;
  let root: string;

  beforeEach(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-process-'));
    work = path.join(base, 'work');
    bare = path.join(base, 'remote.git');
    other = path.join(base, 'other');
    await pexec('git', ['init', '--bare', '-b', 'main', bare]);
    fs.mkdirSync(work, { recursive: true });
    await git(['init', '-b', 'main'], work);
    await identity(work, 'Test', 'test@example.com');
    writeConfigJson(work);
    await commitFiles(work, { 'page.md': '# page v1\n', '.claude4spec/config.json': fs.readFileSync(path.join(work, '.claude4spec', 'config.json'), 'utf8') }, 'first');
    await git(['remote', 'add', 'origin', bare], work);
    await git(['push', '-u', 'origin', 'main'], work);
    await pexec('git', ['clone', bare, other]);
    await identity(other, 'Mate', 'mate@example.com');
    root = (await git(['rev-parse', '--show-toplevel'], work)).trim();
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  /** The process mount: the router under `/api/git`. */
  function appFor(
    services: GitService[],
    opts: { workspaceRepoRoot?: string | null; onHeadChanged?: (repoRoot: string) => void } = {},
  ): express.Express {
    const router = gitRouter({
      services: () => services,
      workspaceRepoRoot: async () => (opts.workspaceRepoRoot === undefined ? root : opts.workspaceRepoRoot),
      onHeadChanged: opts.onHeadChanged,
    });
    return express()
      .use(express.json())
      .use('/api/git', router)
      .use(errorHandler);
  }

  it('[ac:ac-get-api-git-status-odpowiada-na-sciez] [entity:get-api-git-status] GET /api/git/status answers on the path without the project prefix', async () => {
    const app = appFor([new GitService(work, [work])]);
    const res = await request(app).get('/api/git/status');
    expect(res.status).toBe(200);
    expect(res.body.detected).toBe(true);
    expect(res.body.branch).toBe('main');
    // That no project-prefixed mount remains is checked on the source in git-sync.test.ts.
  });

  it('[ac:ac-gdy-pagesdir-le-y-w-worktree-git-get-a] GET /api/git/status without parameters answers the status of the repository of the workspace home', async () => {
    const homeRoot = await workspaceRepoRootOf(work);
    expect(homeRoot).not.toBeNull();
    expect(fs.realpathSync(homeRoot!)).toBe(fs.realpathSync(root));
    const res = await request(appFor([new GitService(work, [work])], { workspaceRepoRoot: homeRoot })).get('/api/git/status');
    expect(res.body.detected).toBe(true);
    expect(fs.realpathSync(res.body.rootPath)).toBe(fs.realpathSync(root));
    expect(res.body.remoteUrl).toBe(bare);
    expect(Object.keys(res.body).sort()).toEqual(
      ['ahead', 'behind', 'branch', 'detected', 'isDirty', 'lastFetchedAt', 'remoteUrl', 'rootPath'].sort(),
    );
  });

  it('[ac:ac-gdy-zaden-korzen-objety-detect-nie-le] in a workspace without a home GET /api/git/status without parameters answers detected: false', async () => {
    expect(await workspaceRepoRootOf(undefined)).toBeNull();
    const res = await request(appFor([new GitService(work, [work])], { workspaceRepoRoot: null })).get('/api/git/status');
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
    // An explicit `repoRoot` still names the repository.
    const named = await request(appFor([new GitService(work, [work])], { workspaceRepoRoot: null }))
      .get('/api/git/status')
      .query({ repoRoot: root });
    expect(named.body.detected).toBe(true);
  });

  it('[ac:ac-get-api-git-log-zwraca-commity-biezac] [entity:get-api-git-log] GET /api/git/log answers the commits of the current branch, newest first', async () => {
    await commitFiles(work, { 'a.md': '# a\n' }, 'second');
    await commitFiles(work, { 'b.md': '# b\n' }, 'third');
    const app = appFor([new GitService(work, [work])]);
    const res = await request(app).get('/api/git/log').query({ repoRoot: root });
    expect(res.status).toBe(200);
    expect(res.body.commits.map((c: { subject: string }) => c.subject)).toEqual(['third', 'second', 'first']);
    expect(res.body.commits[0].sha).toBe(await head(work));
    const limited = await request(app).get('/api/git/log').query({ limit: '2' });
    expect(limited.body.commits).toHaveLength(2);
    // `limit` 0, negative or not a number → the default (here: every commit of the three).
    for (const bad of ['0', '-1', 'x']) {
      const res2 = await request(app).get('/api/git/log').query({ limit: bad });
      expect(res2.body.commits).toHaveLength(3);
    }
    // A root outside the gate → an empty list.
    const elsewhere = await request(app).get('/api/git/log').query({ repoRoot: other });
    expect(elsewhere.body).toEqual({ commits: [] });
  });

  it('[ac:ac-post-api-git-push-na-galezi-przed-ups] [entity:post-api-git-push] POST /api/git/push on a branch ahead of its upstream pushes it there', async () => {
    await commitFiles(work, { 'local.md': '# local\n' }, 'local');
    const local = await head(work);
    const res = await request(appFor([new GitService(work, [work])])).post('/api/git/push').send({ repoRoot: root });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'published', sha: local, branch: 'main', message: null });
    expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(local);
  });

  it('[ac:ac-post-api-git-push-na-galezi-bez-upstr] POST /api/git/push on a branch without an upstream answers no-upstream', async () => {
    await git(['checkout', '-b', 'feature'], work);
    await commitFiles(work, { 'f.md': '# f\n' }, 'feature');
    const res = await request(appFor([new GitService(work, [work])])).post('/api/git/push');
    expect(res.body.status).toBe('no-upstream');
  });

  it('[ac:ac-post-api-git-push-odrzucony-przez-rem] POST /api/git/push rejected as non-fast-forward answers error with recovery.kind non-fast-forward', async () => {
    await commitFiles(other, { 'mate.md': '# mate\n' }, 'mate');
    await git(['push', 'origin', 'main'], other);
    await commitFiles(work, { 'local.md': '# local\n' }, 'local');
    const res = await request(appFor([new GitService(work, [work])])).post('/api/git/push').send({ repoRoot: root });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('error');
    expect(res.body.recovery.kind).toBe('non-fast-forward');
    expect(res.body.recovery.operation).toBe('publish');
  });

  it('[ac:ac-post-api-git-push-przy-aktywnej-turze] POST /api/git/push during an agent turn mutating the disk answers busy', async () => {
    await commitFiles(work, { 'local.md': '# local\n' }, 'local');
    const res = await request(appFor([new GitService(work, [work], () => true)])).post('/api/git/push').send({ repoRoot: root });
    expect(res.body).toEqual({ status: 'busy', sha: null, branch: null, message: null });
    expect((await git(['rev-parse', 'main'], bare)).trim()).not.toBe(await head(work));
  });

  it('[ac:ac-post-api-git-sync-z-korzeniem-spoza-b] POST /api/git/sync with a root outside the repository gate answers skipped', async () => {
    const onHeadChanged = vi.fn();
    const res = await request(appFor([new GitService(work, [work])], { onHeadChanged })).post('/api/git/sync').send({ repoRoot: other });
    expect(res.body).toEqual({ status: 'skipped', paths: null, reason: null, message: null });
    expect(onHeadChanged).not.toHaveBeenCalled();
  });

  /** Two projects of one repository (`work` and `work/sub`) and one of another repository (`other`). */
  function threeProjects(turnInSub = false): {
    services: GitService[];
    gateway: { broadcast: ReturnType<typeof vi.fn> };
  } {
    const sub = path.join(work, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    const gateway = { broadcast: vi.fn() };
    const emitter = (id: string) => new ProjectWsEmitter(gateway as unknown as WsGateway, id);
    const a = new GitService(work, [work], () => false, emitter('proj-a'));
    const b = new GitService(sub, [sub], () => turnInSub, emitter('proj-b'));
    const c = new GitService(other, [other], () => false, emitter('proj-c'));
    const services = [a, b, c];
    for (const svc of services) svc.setRepoPeers(() => services);
    return { services, gateway };
  }

  it('[ac:ac-post-api-git-sync-przy-aktywnej-turze] POST /api/git/sync during a disk-mutating agent turn in another project of the repository answers busy', async () => {
    await commitFiles(other, { 'mate.md': '# mate\n' }, 'mate');
    await git(['push', 'origin', 'main'], other);
    const before = await head(work);
    const { services } = threeProjects(true);
    const res = await request(appFor(services)).post('/api/git/sync').send({ repoRoot: root });
    expect(res.body).toEqual({ status: 'busy', paths: null, reason: null, message: null });
    expect(await head(work)).toBe(before);
  });

  it('[ac:ac-po-post-api-git-fetch-z-wynikiem-fetc-2] after a fetched POST /api/git/fetch git:status-changed reaches the room of every project of the repository', async () => {
    await commitFiles(other, { 'mate.md': '# mate\n' }, 'mate');
    await git(['push', 'origin', 'main'], other);
    const { services, gateway } = threeProjects();
    const res = await request(appFor(services)).post('/api/git/fetch').send({ repoRoot: root });
    expect(res.body.status).toBe('fetched');
    const rooms = gateway.broadcast.mock.calls.map((c) => c[0]);
    expect(rooms).toContain('proj-a');
    expect(rooms).toContain('proj-b');
    expect(rooms).not.toContain('proj-c');
  });

  it('[ac:ac-po-sync-z-wynikiem-fast-forwarded-zda] after a fast-forwarded sync git:status-changed does not reach the room of a project of another repository', async () => {
    await commitFiles(other, { 'mate.md': '# mate\n' }, 'mate');
    await git(['push', 'origin', 'main'], other);
    const { services, gateway } = threeProjects();
    const onHeadChanged = vi.fn();
    const res = await request(appFor(services, { onHeadChanged })).post('/api/git/sync').send({ repoRoot: root });
    expect(res.body.status).toBe('fast-forwarded');
    const headChanged = gateway.broadcast.mock.calls.filter((c) => (c[1] as { headChanged?: boolean }).headChanged === true);
    expect(headChanged.map((c) => c[0]).sort()).toEqual(['proj-a', 'proj-b']);
    expect(gateway.broadcast.mock.calls.map((c) => c[0])).not.toContain('proj-c');
    expect(onHeadChanged).toHaveBeenCalledTimes(1);
    expect(fs.realpathSync(onHeadChanged.mock.calls[0]![0] as string)).toBe(fs.realpathSync(root));
  });

  it('[ac:ac-po-sync-z-wynikiem-fast-forwarded-alb] [section:fx7bhlre] the reload after sync invalidates every project of the repository once, and no project of another repository', async () => {
    const sub = path.join(work, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    const plain = path.join(base, 'plain');
    fs.mkdirSync(plain);
    const invalidate = vi.fn();
    const reloaded = await reloadProjectsOfRepo(
      root,
      [
        { id: 'proj-a', cwd: work },
        { id: 'proj-b', cwd: sub },
        { id: 'proj-c', cwd: other },
        { id: 'proj-d', cwd: plain },
      ],
      invalidate,
    );
    expect(reloaded).toEqual(['proj-a', 'proj-b']);
    expect(invalidate.mock.calls.map((c) => c[0])).toEqual(['proj-a', 'proj-b']);
  });
});
