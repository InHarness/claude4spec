import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { GitChangedFile, GitChangesResponse } from '../../shared/git.js';
import { GitService } from '../services/git.js';
import { gitRouter, workspaceRepoRootOf } from './git.js';
import { errorHandler } from './errors.js';

/**
 * 2.2.40 (M28 `3xgx7q48`, `3qi4ngzc`, `9w16auoy`, `3buwjux7`, endpoint
 * `get-api-git-changes`, dto `git-changes-response`) — `GET /api/git/changes`
 * on the process git router: mounted outside the project prefix, read-only
 * (no repository lock, no git optional locks), every domain outcome a 200.
 */

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

async function commitFiles(dir: string, files: Record<string, string>, message: string): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
    await git(['add', rel], dir);
  }
  await git(['commit', '-m', message], dir);
}

const CONFIG_JSON = JSON.stringify(
  { $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: '.', kind: 'pages', builtin: true }] },
  null,
  2,
);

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

const NOT_DETECTED: GitChangesResponse = {
  detected: false,
  error: null,
  groups: [],
  outsideProjects: [],
  total: 0,
  truncated: false,
};

/** Every path the response names, in groups and outside them. */
function allPaths(body: GitChangesResponse): string[] {
  return [...body.groups.flatMap((g) => g.files), ...body.outsideProjects].map((f: GitChangedFile) => f.path);
}

describe('GET /api/git/changes (2.2.40)', () => {
  let base: string;
  /** The workspace repository (its home). */
  let work: string;
  /** A project directory inside the workspace repository. */
  let proj: string;
  /** Another repository, holding no project. */
  let other: string;
  let root: string;
  let svc: GitService;

  beforeEach(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-changes-'));
    work = path.join(base, 'work');
    proj = path.join(work, 'proj');
    other = path.join(base, 'other');
    fs.mkdirSync(work, { recursive: true });
    await git(['init', '-b', 'main'], work);
    await git(['config', 'user.email', 'test@example.com'], work);
    await git(['config', 'user.name', 'Test'], work);
    await commitFiles(work, { 'proj/.claude4spec/config.json': CONFIG_JSON, 'proj/page.md': '# page\n', 'README.md': '# ws\n' }, 'first');
    fs.mkdirSync(other, { recursive: true });
    await git(['init', '-b', 'main'], other);
    root = (await git(['rev-parse', '--show-toplevel'], work)).trim();
    svc = new GitService(proj, [proj]);
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  /** The process mount: the router under `/api/git`, beside the shared error handler. */
  function appFor(services: GitService[], opts: { workspaceRepoRoot?: string | null } = {}): express.Express {
    const router = gitRouter({
      services: () => services,
      workspaceRepoRoot: async () => (opts.workspaceRepoRoot === undefined ? root : opts.workspaceRepoRoot),
    });
    return express().use(express.json()).use('/api/git', router).use(errorHandler);
  }

  it('[ac:ac-get-api-git-changes-zwraca-niezacommi] [entity:get-api-git-changes] returns an uncommitted file outside the project directories (workspace.json) in outsideProjects', async () => {
    fs.writeFileSync(path.join(work, 'workspace.json'), '{}\n');
    const res = await request(appFor([svc])).get('/api/git/changes');
    expect(res.status).toBe(200);
    const body = res.body as GitChangesResponse;
    expect(body.detected).toBe(true);
    expect(body.error).toBeNull();
    expect(body.outsideProjects).toContainEqual({ path: 'workspace.json', index: 'unmodified', worktree: 'untracked' });
    expect(body.groups.flatMap((g) => g.files).map((f) => f.path)).not.toContain('workspace.json');
    expect(body.total).toBe(1);
    expect(body.truncated).toBe(false);
    expect(Object.keys(body).sort()).toEqual(['detected', 'error', 'groups', 'outsideProjects', 'total', 'truncated']);
  });

  it('[ac:ac-get-api-git-changes-nie-zaklada-pliku] does not create index.lock in the repository', async () => {
    fs.writeFileSync(path.join(work, 'workspace.json'), '{}\n');
    fs.writeFileSync(path.join(work, 'README.md'), '# ws changed\n');
    const lock = path.join(work, '.git', 'index.lock');
    const res = await request(appFor([svc])).get('/api/git/changes');
    expect(res.status).toBe(200);
    expect(res.body.error).toBeNull();
    expect(fs.existsSync(lock)).toBe(false);

    // A git operation in progress holds index.lock: the read still answers,
    // because it never tries to take that lock.
    fs.writeFileSync(lock, '');
    try {
      const held = await request(appFor([svc])).get('/api/git/changes');
      expect(held.status).toBe(200);
      expect(held.body.detected).toBe(true);
      expect(held.body.error).toBeNull();
      expect(allPaths(held.body)).toEqual(expect.arrayContaining(['README.md', 'workspace.json']));
    } finally {
      fs.rmSync(lock, { force: true });
    }
  });

  it('[ac:ac-get-api-git-changes-odpowiada-gdy-blo] answers while a running git operation holds the repository lock', async () => {
    fs.writeFileSync(path.join(work, 'workspace.json'), '{}\n');
    const app = appFor([svc]);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const inLock = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held = svc.tryWithRepoLock(async () => {
      entered();
      await pending;
      return 'done';
    });
    await inLock;
    try {
      // The lock is taken right now.
      expect(await svc.tryWithRepoLock(async () => 'free')).toBeNull();
      const res = await request(app).get('/api/git/changes');
      expect(res.status).toBe(200);
      expect(res.body.detected).toBe(true);
      expect(res.body.error).toBeNull();
      expect(res.body.outsideProjects.map((f: GitChangedFile) => f.path)).toContain('workspace.json');
    } finally {
      release();
    }
    expect(await held).toBe('done');
  });

  it('[ac:ac-get-api-git-changes-odpowiada-na-scie] answers on the path without the project prefix', async () => {
    const app = appFor([svc]);
    const res = await request(app).get('/api/git/changes');
    expect(res.status).toBe(200);
    expect(res.body.detected).toBe(true);
    // An explicit `repoRoot` names the same repository.
    const named = await request(app).get('/api/git/changes').query({ repoRoot: root });
    expect(named.status).toBe(200);
    expect(named.body.detected).toBe(true);
  });

  it('[ac:ac-get-api-git-changes-nie-zwraca-pliku] does not return a file ignored by .gitignore', async () => {
    await commitFiles(work, { '.gitignore': 'ignored.log\nbuild/\n' }, 'ignore');
    fs.writeFileSync(path.join(work, 'ignored.log'), 'x\n');
    fs.mkdirSync(path.join(proj, 'build'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'build', 'out.js'), 'x\n');
    fs.writeFileSync(path.join(work, 'workspace.json'), '{}\n');
    const res = await request(appFor([svc])).get('/api/git/changes');
    expect(res.status).toBe(200);
    const paths = allPaths(res.body);
    expect(paths).toContain('workspace.json');
    expect(paths).not.toContain('ignored.log');
    expect(paths.some((p) => p.includes('build/'))).toBe(false);
    expect(res.body.total).toBe(1);
  });

  it('[ac:ac-get-api-git-changes-bez-parametrow-w] without parameters in a workspace without a home answers detected: false', async () => {
    fs.writeFileSync(path.join(work, 'workspace.json'), '{}\n');
    expect(await workspaceRepoRootOf(undefined)).toBeNull();
    const res = await request(appFor([svc], { workspaceRepoRoot: null })).get('/api/git/changes');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(NOT_DETECTED);
  });

  it('[ac:ac-get-api-git-changes-z-reporoot-ktory] with a repoRoot that does not meet the repository gate answers detected: false', async () => {
    fs.writeFileSync(path.join(other, 'stray.md'), '# stray\n');
    const app = appFor([svc]);
    // Another repository, holding no built project of the workspace.
    const elsewhere = await request(app).get('/api/git/changes').query({ repoRoot: other });
    expect(elsewhere.status).toBe(200);
    expect(elsewhere.body).toEqual(NOT_DETECTED);
    // A subdirectory of the repository is not its root.
    const sub = await request(app).get('/api/git/changes').query({ repoRoot: proj });
    expect(sub.status).toBe(200);
    expect(sub.body).toEqual(NOT_DETECTED);
    // A directory outside any repository.
    const plain = path.join(base, 'plain');
    fs.mkdirSync(plain);
    const none = await request(app).get('/api/git/changes').query({ repoRoot: plain });
    expect(none.status).toBe(200);
    expect(none.body).toEqual(NOT_DETECTED);
  });

  it('[ac:ac-get-api-git-changes-przy-nieudanym-od] on a failed status read in a detected repository answers 200 with a non-empty error', async () => {
    fs.writeFileSync(path.join(work, 'workspace.json'), '{}\n');
    // A corrupt index: the gate (rev-parse) passes, `git status` fails.
    fs.writeFileSync(path.join(work, '.git', 'index'), 'not an index file');
    const res = await request(appFor([svc])).get('/api/git/changes');
    expect(res.status).toBe(200);
    expect(res.body.detected).toBe(true);
    expect(typeof res.body.error).toBe('string');
    expect(res.body.error.length).toBeGreaterThan(0);
    expect(res.body.groups).toEqual([]);
    expect(res.body.outsideProjects).toEqual([]);
    expect(res.body.total).toBe(0);
    expect(res.body.truncated).toBe(false);
  });

  it('an unexpected throw in the route goes to the shared error handler (500 INTERNAL), like /status', async () => {
    const router = gitRouter({
      services: () => {
        throw new Error('services exploded');
      },
      workspaceRepoRoot: async () => root,
    });
    const app = express().use('/api/git', router).use(errorHandler);
    const errSpy = console.error;
    console.error = () => {};
    try {
      const res = await request(app).get('/api/git/changes');
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL');
    } finally {
      console.error = errSpy;
    }
  });
});
