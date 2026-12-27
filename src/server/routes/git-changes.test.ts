import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { GitChangedFile, GitChangesResponse } from '../../shared/git.js';
import { GitService, setWorkspaceRepoProjects, type WorkspaceRepoProject } from '../services/git.js';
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

/**
 * 2.2.40 (M28 `dlxy98m9`, `iws4jep8`, `xruwzcmx`, `4j4o409v`): the entries cut
 * into the directories of the repository's projects — several projects in one
 * workspace repository, the project source (`setWorkspaceRepoProjects`) wired
 * as the process wires it.
 */
describe('GET /api/git/changes — groups by project directory (2.2.40)', () => {
  let base: string;
  let work: string;
  let a: string;
  let b: string;
  let root: string;
  let svc: GitService;

  /** Project A's config declares one root, `pages/` — the rest of its directory lies outside its roots. */
  const CONFIG_A = JSON.stringify(
    { $schemaVersion: 4, name: 'Alpha', roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }] },
    null,
    2,
  );

  beforeEach(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-changes-groups-'));
    work = path.join(base, 'work');
    a = path.join(work, 'a');
    b = path.join(work, 'b');
    fs.mkdirSync(work, { recursive: true });
    await git(['init', '-b', 'main'], work);
    await git(['config', 'user.email', 'test@example.com'], work);
    await git(['config', 'user.name', 'Test'], work);
    await commitFiles(
      work,
      {
        'a/.claude4spec/config.json': CONFIG_A,
        'a/pages/page.md': '# a\n',
        'b/.claude4spec/config.json': CONFIG_JSON,
        'b/page.md': '# b\n',
        'README.md': '# ws\n',
      },
      'first',
    );
    root = (await git(['rev-parse', '--show-toplevel'], work)).trim();
    svc = new GitService(a, [a]);
  });

  afterEach(() => {
    setWorkspaceRepoProjects(() => []);
    fs.rmSync(base, { recursive: true, force: true });
  });

  function wire(projects: WorkspaceRepoProject[]): void {
    setWorkspaceRepoProjects(() => projects);
  }

  function appFor(): express.Express {
    const router = gitRouter({ services: () => [svc], workspaceRepoRoot: async () => root });
    return express().use(express.json()).use('/api/git', router).use(errorHandler);
  }

  async function changes(): Promise<GitChangesResponse> {
    const res = await request(appFor()).get('/api/git/changes');
    expect(res.status).toBe(200);
    const body = res.body as GitChangesResponse;
    expect(body.detected).toBe(true);
    expect(body.error).toBeNull();
    return body;
  }

  const groupOf = (body: GitChangesResponse, id: string) => body.groups.find((g) => g.projectId === id);

  it('[ac:ac-get-api-git-changes-zwraca-niezacommi-2] returns an uncommitted file lying in a project directory in that project\'s group', async () => {
    wire([
      { id: 'a', name: 'Alpha', cwd: a },
      { id: 'b', name: 'Beta', cwd: b },
    ]);
    fs.writeFileSync(path.join(a, 'pages', 'page.md'), '# a changed\n');
    fs.writeFileSync(path.join(work, 'workspace.json'), '{}\n');
    const body = await changes();
    expect(body.groups).toEqual([
      { projectId: 'a', projectName: 'Alpha', files: [{ path: 'a/pages/page.md', index: 'unmodified', worktree: 'modified' }] },
    ]);
    expect(body.outsideProjects.map((f) => f.path)).toEqual(['workspace.json']);
    expect(body.total).toBe(2);
  });

  it('without the project source wired every entry lies outside the projects', async () => {
    fs.writeFileSync(path.join(a, 'pages', 'page.md'), '# a changed\n');
    const body = await changes();
    expect(body.groups).toEqual([]);
    expect(body.outsideProjects.map((f) => f.path)).toEqual(['a/pages/page.md']);
  });

  it('[ac:ac-get-api-git-changes-zwraca-niezacommi-3] returns an uncommitted file of a project directory lying outside the project\'s roots in that project\'s group', async () => {
    wire([{ id: 'a', name: 'Alpha', cwd: a }]);
    fs.mkdirSync(path.join(a, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(a, 'notes', 'draft.md'), 'x\n');
    fs.writeFileSync(path.join(a, '.claude4spec', 'config.json'), CONFIG_A + '\n');
    const body = await changes();
    expect(groupOf(body, 'a')?.files.map((f) => f.path)).toEqual(['a/.claude4spec/config.json', 'a/notes/draft.md']);
    expect(body.outsideProjects).toEqual([]);
  });

  it('[ac:ac-get-api-git-changes-zwraca-plik-z-now] returns a file of a new untracked directory holding several project directories in the group of the project whose directory holds it; groups ascend by name, then id', async () => {
    const p1 = path.join(work, 'new', 'p1');
    const p2 = path.join(work, 'new', 'p2');
    for (const [dir, file] of [
      [p1, 'one.md'],
      [p2, 'two.md'],
    ] as const) {
      fs.mkdirSync(path.join(dir, '.claude4spec'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude4spec', 'config.json'), CONFIG_JSON);
      fs.writeFileSync(path.join(dir, file), 'x\n');
    }
    fs.writeFileSync(path.join(work, 'new', 'loose.md'), 'x\n');
    wire([
      { id: 'p1', name: 'Zeta', cwd: p1 },
      { id: 'p2', name: 'Same', cwd: p2 },
      { id: 'b', name: 'Same', cwd: b },
    ]);
    fs.writeFileSync(path.join(b, 'page.md'), '# b changed\n');
    const body = await changes();
    expect(body.groups.map((g) => g.projectId)).toEqual(['b', 'p2', 'p1']);
    expect(groupOf(body, 'p1')?.files.map((f) => f.path)).toEqual(['new/p1/.claude4spec/config.json', 'new/p1/one.md']);
    expect(groupOf(body, 'p2')?.files.map((f) => f.path)).toEqual(['new/p2/.claude4spec/config.json', 'new/p2/two.md']);
    expect(body.outsideProjects.map((f) => f.path)).toEqual(['new/loose.md']);
  });

  it('[ac:ac-get-api-git-changes-nie-zwraca-grupy] does not return a group for a project whose directory lies in a separate repository nested in the workspace repository', async () => {
    const nested = path.join(work, 'nested');
    fs.mkdirSync(path.join(nested, '.claude4spec'), { recursive: true });
    await git(['init', '-b', 'main'], nested);
    fs.writeFileSync(path.join(nested, '.claude4spec', 'config.json'), CONFIG_JSON);
    fs.writeFileSync(path.join(nested, 'page.md'), 'x\n');
    wire([
      { id: 'a', name: 'Alpha', cwd: a },
      { id: 'nested', name: 'Nested', cwd: nested },
    ]);
    const body = await changes();
    expect(groupOf(body, 'nested')).toBeUndefined();
    expect(body.groups).toEqual([]);
    // Git does not descend into it: at most its directory, outside the projects.
    const nestedPaths = allPaths(body).filter((p) => p.startsWith('nested'));
    expect(nestedPaths.every((p) => p === 'nested/')).toBe(true);
    for (const p of nestedPaths) expect(body.outsideProjects.map((f) => f.path)).toContain(p);
  });

  it('[ac:ac-get-api-git-changes-nie-zwraca-grupy-2] does not return a group for a project whose directory was removed from disk', async () => {
    wire([
      { id: 'a', name: 'Alpha', cwd: a },
      { id: 'b', name: 'Beta', cwd: b },
    ]);
    fs.rmSync(b, { recursive: true, force: true });
    const body = await changes();
    expect(groupOf(body, 'b')).toBeUndefined();
    expect(body.groups).toEqual([]);
    expect(body.outsideProjects).toEqual([
      { path: 'b/.claude4spec/config.json', index: 'unmodified', worktree: 'deleted' },
      { path: 'b/page.md', index: 'unmodified', worktree: 'deleted' },
    ]);
  });

  it('[ac:ac-get-api-git-changes-zwraca-rename-z-k] returns a rename from one project directory to another in the group of the target path\'s project', async () => {
    wire([
      { id: 'a', name: 'Alpha', cwd: a },
      { id: 'b', name: 'Beta', cwd: b },
    ]);
    await git(['mv', 'a/pages/page.md', 'b/moved.md'], work);
    const body = await changes();
    expect(groupOf(body, 'a')).toBeUndefined();
    expect(body.groups).toEqual([
      {
        projectId: 'b',
        projectName: 'Beta',
        files: [{ path: 'b/moved.md', index: 'renamed', worktree: 'unmodified', origPath: 'a/pages/page.md' }],
      },
    ]);
    expect(body.outsideProjects).toEqual([]);
  });

  it('[ac:ac-get-api-git-changes-zwraca-rename-z-k-2] returns a rename from a project directory to a place outside the project directories in outsideProjects', async () => {
    wire([
      { id: 'a', name: 'Alpha', cwd: a },
      { id: 'b', name: 'Beta', cwd: b },
    ]);
    await git(['mv', 'a/pages/page.md', 'top.md'], work);
    const body = await changes();
    expect(body.groups).toEqual([]);
    expect(body.outsideProjects).toEqual([
      { path: 'top.md', index: 'renamed', worktree: 'unmodified', origPath: 'a/pages/page.md' },
    ]);
  });

  it('a project registered through a symbolic link to its directory in the repository gets its files in its group', async () => {
    const link = path.join(base, 'link-to-b');
    fs.symlinkSync(b, link, 'dir');
    wire([{ id: 'b', name: 'Beta', cwd: link }]);
    fs.writeFileSync(path.join(b, 'page.md'), '# b changed\n');
    const body = await changes();
    expect(groupOf(body, 'b')?.files.map((f) => f.path)).toEqual(['b/page.md']);
    expect(body.outsideProjects).toEqual([]);
  });

  it('letter case of the project directory counts as the file system counts it', async () => {
    const onDisk = path.join(work, 'Proj');
    await commitFiles(work, { 'Proj/.claude4spec/config.json': CONFIG_JSON }, 'proj');
    fs.writeFileSync(path.join(onDisk, 'page.md'), 'x\n');
    const otherCase = path.join(work, 'proj');
    wire([{ id: 'proj', name: 'Proj', cwd: otherCase }]);
    const caseInsensitive = fs.existsSync(otherCase);
    const body = await changes();
    if (caseInsensitive) {
      // One directory under two spellings: the file is in the project's group.
      expect(groupOf(body, 'proj')?.files.map((f) => f.path)).toEqual(['Proj/page.md']);
      expect(body.outsideProjects).toEqual([]);
    } else {
      // `…/proj` does not exist: no repository root, no group.
      expect(body.groups).toEqual([]);
      expect(body.outsideProjects.map((f) => f.path)).toEqual(['Proj/page.md']);
    }
  });
});
