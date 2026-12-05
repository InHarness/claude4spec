/**
 * 2.1.112 (M28 52pqopcf / a43bhnvu / iaghoyxl / aetxfdew / l4jdpvxu / wkbql4d1 /
 * q7kn7w0w) — the operations without a project context (`repoRoot`,
 * `findFiles`, `pathsClean`, `movePaths`, `initRepo`; 2.1.113 `commitPaths`,
 * M28 xa4mrhx3). Against real
 * repositories, with the global and system git config isolated from the
 * machine's (so identity checks are deterministic and nothing global is written).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitService, isInsideWorktree, projectlessGit } from './git.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

/** A repository made by the test itself (not by `initRepo`), with a local identity. */
async function makeRepo(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '--quiet'], dir);
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], dir);
  await git(['config', 'user.email', 'test@example.com'], dir);
  await git(['config', 'user.name', 'Test'], dir);
}

function write(file: string, content = 'x\n'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_CEILING_DIRECTORIES',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
  'EMAIL',
] as const;

let base: string;
let globalConfig: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-projectless-')));
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  globalConfig = path.join(home, '.gitconfig');
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  // No repository above the temp dir is ever discovered.
  process.env.GIT_CEILING_DIRECTORIES = base;
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL'] as const) {
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  fs.rmSync(base, { recursive: true, force: true });
});

describe('repoRoot(dir) (M28 a43bhnvu)', () => {
  it('returns the absolute worktree root for a dir inside a repository', async () => {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    fs.mkdirSync(path.join(repo, 'a', 'b'), { recursive: true });
    expect(await projectlessGit.repoRoot(path.join(repo, 'a', 'b'))).toEqual({ status: 'root', root: repo });
  });

  it('[ac:ac-m28-reporoot-poza-repo] a dir outside any repository is `not-a-repo`, without throwing', async () => {
    const plain = path.join(base, 'plain');
    fs.mkdirSync(plain);
    await expect(projectlessGit.repoRoot(plain)).resolves.toEqual({ status: 'not-a-repo' });
    expect(await isInsideWorktree(plain)).toBe(false);
  });

  it('[ac:ac-m28-reporoot-blad-gita-nie-jest-nie-repo] a git failure other than "no repository" is `error`, not `not-a-repo`', async () => {
    // A broken `.git` (a gitdir file pointing nowhere) — git refuses to read
    // the directory; the caller must not offer to create a repository here.
    const broken = path.join(base, 'broken');
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, '.git'), `gitdir: ${path.join(base, 'nowhere')}\n`);
    const result = await projectlessGit.repoRoot(broken);
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.message.length).toBeGreaterThan(0);
    expect(await isInsideWorktree(broken)).toBe(false);
  });

  it('a missing directory is `error`, not `not-a-repo`', async () => {
    const result = await projectlessGit.repoRoot(path.join(base, 'missing'));
    expect(result.status).toBe('error');
  });

  it('GitService exposes it without a detect() gate or the project cwd', async () => {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    const service = new GitService(path.join(base, 'not-a-project'), []);
    expect(await service.repoRoot(repo)).toEqual({ status: 'root', root: repo });
  });
});

describe('findFiles(root, pattern) (M28 iaghoyxl)', () => {
  async function workspaceRepo(): Promise<string> {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    write(path.join(repo, 'tracked', 'workspace.json'), '{}\n');
    await git(['add', 'tracked/workspace.json'], repo);
    await git(['commit', '--quiet', '-m', 'tracked'], repo);
    write(path.join(repo, 'fresh', 'workspace.json'), '{}\n');
    write(path.join(repo, '.gitignore'), 'ignored/\n');
    write(path.join(repo, 'ignored', 'workspace.json'), '{}\n');
    return repo;
  }

  it('[ac:ac-m28-findfiles-zwraca-niesledzone] returns an untracked, not ignored file (and the tracked one)', async () => {
    const repo = await workspaceRepo();
    const result = await projectlessGit.findFiles(repo, '**/workspace.json');
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.paths).toContain('fresh/workspace.json');
    expect(result.paths).toContain('tracked/workspace.json');
  });

  it('[ac:ac-m28-findfiles-pomija-ignorowane] does not return a file ignored by .gitignore', async () => {
    const repo = await workspaceRepo();
    const result = await projectlessGit.findFiles(repo, '**/workspace.json');
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.paths).not.toContain('ignored/workspace.json');
    expect(result.paths).toEqual(['fresh/workspace.json', 'tracked/workspace.json']);
  });

  it('a root outside any repository is `error`', async () => {
    const plain = path.join(base, 'plain');
    fs.mkdirSync(plain);
    const result = await projectlessGit.findFiles(plain, '**/workspace.json');
    expect(result.status).toBe('error');
  });
});

describe('pathsClean(root, paths) (M28 aetxfdew)', () => {
  it('clean for committed paths; dirty for a modified tracked file or an untracked one; ignored files do not count', async () => {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    write(path.join(repo, 'a', 'one.md'));
    write(path.join(repo, 'b', 'two.md'));
    write(path.join(repo, '.gitignore'), '*.log\n');
    await git(['add', '.'], repo);
    await git(['commit', '--quiet', '-m', 'init'], repo);
    write(path.join(repo, 'a', 'debug.log'));

    expect(await projectlessGit.pathsClean(repo, ['a', 'b'])).toEqual({ status: 'clean' });

    write(path.join(repo, 'a', 'one.md'), 'changed\n');
    write(path.join(repo, 'b', 'new.md'));
    const dirty = await projectlessGit.pathsClean(repo, ['a', 'b']);
    expect(dirty.status).toBe('dirty');
    if (dirty.status === 'dirty') expect(dirty.paths.sort()).toEqual(['a/one.md', 'b/new.md']);
  });
});

describe('movePaths(root, moves) (M28 l4jdpvxu, q7kn7w0w)', () => {
  it('moves tracked paths with git mv (staged as renames, nothing committed)', async () => {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    write(path.join(repo, 'pages', 'one.md'), 'one\n');
    await git(['add', '.'], repo);
    await git(['commit', '--quiet', '-m', 'init'], repo);
    const head = (await git(['rev-parse', 'HEAD'], repo)).trim();

    const result = await projectlessGit.movePaths(repo, [{ from: 'pages', to: 'projects/spec/pages' }]);
    expect(result).toEqual({ status: 'moved', moves: [{ from: 'pages', to: 'projects/spec/pages' }] });
    expect(fs.existsSync(path.join(repo, 'projects', 'spec', 'pages', 'one.md'))).toBe(true);
    const status = await git(['status', '--porcelain'], repo);
    expect(status).toMatch(/^R {2}pages\/one\.md -> projects\/spec\/pages\/one\.md/m);
    expect((await git(['rev-parse', 'HEAD'], repo)).trim()).toBe(head);
  });

  it('a failing pair ends in `error` carrying the pairs moved before it', async () => {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    write(path.join(repo, 'one.md'));
    await git(['add', '.'], repo);
    await git(['commit', '--quiet', '-m', 'init'], repo);

    const result = await projectlessGit.movePaths(repo, [
      { from: 'one.md', to: 'moved.md' },
      { from: 'untracked-missing.md', to: 'x.md' },
    ]);
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.moved).toEqual([{ from: 'one.md', to: 'moved.md' }]);
  });

  it('waits for the lock of the repository the project operations use', async () => {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    write(path.join(repo, 'pages', 'one.md'));
    await git(['add', '.'], repo);
    await git(['commit', '--quiet', '-m', 'init'], repo);

    const service = new GitService(repo, ['pages']);
    let release!: () => void;
    let lockTaken!: () => void;
    const taken = new Promise<void>((r) => (lockTaken = r));
    let moveSettled = false;
    const holding = service.tryWithRepoLock(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
          lockTaken();
        }),
    );
    await taken;
    const move = projectlessGit.movePaths(repo, [{ from: 'pages', to: 'docs' }]).then((r) => {
      moveSettled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(moveSettled).toBe(false);
    release();
    await holding;
    expect((await move).status).toBe('moved');
  });
});

describe('commitPaths(root, opts) (M28 xa4mrhx3, q7kn7w0w)', () => {
  async function committedRepo(): Promise<{ repo: string; head: string }> {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    write(path.join(repo, 'plans', 'plan.md'), 'v1\n');
    write(path.join(repo, 'other', 'keep.md'), 'v1\n');
    write(path.join(repo, '.gitignore'), '*.log\n');
    await git(['add', '.'], repo);
    await git(['commit', '--quiet', '-m', 'init'], repo);
    return { repo, head: (await git(['rev-parse', 'HEAD'], repo)).trim() };
  }

  const opts = (paths: string[]) => ({
    paths,
    subject: 'plan: step done',
    body: 'Why the step changed the plan.',
    trailers: { 'C4s-Step': 'plan', 'C4s-Run': 'r1' },
  });

  it('commits the given paths with subject, body and trailers, on the current branch, without a push', async () => {
    const { repo, head } = await committedRepo();
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');
    write(path.join(repo, 'plans', 'new.md'), 'new\n');
    write(path.join(repo, 'plans', 'debug.log'), 'ignored\n');

    const result = await projectlessGit.commitPaths(repo, opts(['plans']));
    expect(result.status).toBe('committed');
    if (result.status !== 'committed') return;
    expect((await git(['rev-parse', 'HEAD'], repo)).trim()).toBe(result.sha);
    expect((await git(['rev-parse', 'HEAD~1'], repo)).trim()).toBe(head);
    expect((await git(['symbolic-ref', 'HEAD'], repo)).trim()).toBe('refs/heads/main');
    expect((await git(['log', '-1', '--format=%s'], repo)).trim()).toBe('plan: step done');
    expect((await git(['log', '-1', '--format=%b'], repo))).toContain('Why the step changed the plan.');
    expect((await git(['log', '-1', '--format=%(trailers:key=C4s-Step,valueonly)'], repo)).trim()).toBe('plan');
    expect((await git(['log', '-1', '--format=%(trailers:key=C4s-Run,valueonly)'], repo)).trim()).toBe('r1');
    const changed = (await git(['show', '--name-only', '--format=', 'HEAD'], repo)).trim().split('\n').sort();
    expect(changed).toEqual(['plans/new.md', 'plans/plan.md']);
    // The committed paths are clean afterwards; the ignored file stays untracked.
    expect(await projectlessGit.pathsClean(repo, ['plans'])).toEqual({ status: 'clean' });
  });

  it('[ac:ac-commit-wskazanych-sciezek-zostawia-po] leaves changes in other paths out of the commit, staged ones included', async () => {
    const { repo } = await committedRepo();
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');
    write(path.join(repo, 'other', 'keep.md'), 'staged\n');
    await git(['add', 'other/keep.md'], repo);
    write(path.join(repo, 'other', 'keep.md'), 'staged then edited\n');
    write(path.join(repo, 'other', 'untracked.md'), 'mine\n');

    const result = await projectlessGit.commitPaths(repo, opts(['plans']));
    expect(result.status).toBe('committed');
    const changed = (await git(['show', '--name-only', '--format=', 'HEAD'], repo)).trim().split('\n');
    expect(changed).toEqual(['plans/plan.md']);
    expect((await git(['show', 'HEAD:other/keep.md'], repo))).toBe('v1\n');
    // The other changes are where they were: staged version in the index, the edit in the working tree.
    expect(await git(['show', ':other/keep.md'], repo)).toBe('staged\n');
    expect(fs.readFileSync(path.join(repo, 'other', 'keep.md'), 'utf8')).toBe('staged then edited\n');
    const status = await git(['status', '--porcelain', '--untracked-files=all'], repo);
    expect(status).toMatch(/^MM other\/keep\.md$/m);
    expect(status).toMatch(/^\?\? other\/untracked\.md$/m);
    expect(status).not.toMatch(/plans\//);
  });

  it('no change in the given paths → nothing-to-commit, HEAD unchanged', async () => {
    const { repo, head } = await committedRepo();
    write(path.join(repo, 'other', 'keep.md'), 'changed\n');
    expect(await projectlessGit.commitPaths(repo, opts(['plans']))).toEqual({ status: 'nothing-to-commit' });
    expect((await git(['rev-parse', 'HEAD'], repo)).trim()).toBe(head);
  });

  it('[ac:ac-commit-wskazanych-sciezek-nie-urucham] runs no git hooks — neither the repository\'s nor a global one', async () => {
    const { repo } = await committedRepo();
    const marker = path.join(base, 'hook-ran');
    const hookBody = `#!/bin/sh\necho "$0" >> "${marker}"\nexit 1\n`;
    const names = ['pre-commit', 'commit-msg', 'prepare-commit-msg', 'post-commit', 'reference-transaction', 'pre-push'];
    const repoHooks = path.join(repo, '.git', 'hooks');
    const globalHooks = path.join(base, 'global-hooks');
    for (const dir of [repoHooks, globalHooks]) {
      fs.mkdirSync(dir, { recursive: true });
      for (const name of names) {
        fs.writeFileSync(path.join(dir, name), hookBody);
        fs.chmodSync(path.join(dir, name), 0o755);
      }
    }
    // A global core.hooksPath would override the repository's own hooks dir for plain git.
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');
    const first = await projectlessGit.commitPaths(repo, opts(['plans']));
    expect(first.status).toBe('committed');

    fs.writeFileSync(globalConfig, `[core]\n\thooksPath = ${globalHooks}\n`);
    write(path.join(repo, 'plans', 'plan.md'), 'v3\n');
    const second = await projectlessGit.commitPaths(repo, opts(['plans']));
    expect(second.status).toBe('committed');

    expect(fs.existsSync(marker)).toBe(false);
  });

  it('[ac:ac-przy-zakresie-commitu-cale-drzewo-bez] the whole tree (`.`) leaves a file matching .gitignore out of the commit', async () => {
    const { repo } = await committedRepo();
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');
    write(path.join(repo, 'src', 'new.ts'), 'export {};\n');
    write(path.join(repo, 'debug.log'), 'ignored\n');
    write(path.join(repo, 'src', 'trace.log'), 'ignored\n');

    const result = await projectlessGit.commitPaths(repo, opts(['.']));
    expect(result.status).toBe('committed');
    const changed = (await git(['show', '--name-only', '--format=', 'HEAD'], repo)).trim().split('\n').sort();
    expect(changed).toEqual(['plans/plan.md', 'src/new.ts']);
    expect(fs.existsSync(path.join(repo, 'debug.log'))).toBe(true);
    expect(await projectlessGit.pathsClean(repo, ['.'])).toEqual({ status: 'clean' });
  });

  it('[ac:ac-commit-kroku-nie-uruchamia-hooka-pre] runs no `pre-commit` hook kept in the working tree (core.hooksPath of the repository)', async () => {
    const { repo } = await committedRepo();
    const marker = path.join(base, 'tree-hook-ran');
    write(path.join(repo, '.githooks', 'pre-commit'), `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`);
    fs.chmodSync(path.join(repo, '.githooks', 'pre-commit'), 0o755);
    await git(['config', 'core.hooksPath', '.githooks'], repo);
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');

    const result = await projectlessGit.commitPaths(repo, opts(['.']));
    expect(result.status).toBe('committed');
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('[ac:ac-commit-wskazanych-sciezek-w-katalogu] a dir outside any repository is `error`', async () => {
    const plain = path.join(base, 'plain');
    write(path.join(plain, 'plans', 'plan.md'));
    const result = await projectlessGit.commitPaths(plain, opts(['plans']));
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.message.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(plain, '.git'))).toBe(false);
  });

  it('[ac:ac-commit-wskazanych-sciezek-przy-zajete] waits for the lock of the given root\'s repository when it is taken', async () => {
    const { repo } = await committedRepo();
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');

    const service = new GitService(repo, ['plans']);
    let release!: () => void;
    let lockTaken!: () => void;
    const taken = new Promise<void>((r) => (lockTaken = r));
    let settled = false;
    const holding = service.tryWithRepoLock(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
          lockTaken();
        }),
    );
    await taken;
    const commit = projectlessGit.commitPaths(repo, opts(['plans'])).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBe(false);
    release();
    await holding;
    expect((await commit).status).toBe('committed');
  });

  it('the whole tree (`.`) of a repository with more files than fit in argv commits them all (no spawn E2BIG)', async () => {
    const { repo } = await committedRepo();
    // ~25 000 paths of ~100 chars ≈ 2.5 MB of arguments — past macOS/Linux ARG_MAX.
    const dir = path.join(repo, 'bulk', 'a-rather-long-directory-name-to-make-every-path-in-the-list-take-more-bytes');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 25_000; i++) fs.writeFileSync(path.join(dir, `file-${i}.md`), '');
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');

    const result = await projectlessGit.commitPaths(repo, opts(['.']));
    expect(result.status).toBe('committed');
    const rel = path.relative(repo, dir);
    for (const i of [0, 12_345, 24_999]) await git(['cat-file', '-e', `HEAD:${rel}/file-${i}.md`], repo);
    expect(await projectlessGit.pathsClean(repo, ['.'])).toEqual({ status: 'clean' });
    expect((await git(['diff', '--cached', '--name-only'], repo)).trim()).toBe('');
  }, 60_000);

  it('the whole tree (`.`) commits a change in a tracked file under an ignored directory, but no untracked file there', async () => {
    const { repo } = await committedRepo();
    write(path.join(repo, 'dist', 'a.js'), 'v1\n');
    await git(['add', 'dist/a.js'], repo);
    await git(['commit', '--quiet', '-m', 'tracked dist'], repo);
    write(path.join(repo, '.gitignore'), '*.log\ndist/\n');
    write(path.join(repo, 'dist', 'a.js'), 'v2\n');
    write(path.join(repo, 'dist', 'new.js'), 'untracked\n');
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');

    const result = await projectlessGit.commitPaths(repo, opts(['.']));
    expect(result.status).toBe('committed');
    const changed = (await git(['show', '--name-only', '--format=', 'HEAD'], repo)).trim().split('\n').sort();
    expect(changed).toEqual(['.gitignore', 'dist/a.js', 'plans/plan.md']);
  });

  it('a path climbing out of the root is `error`, nothing committed', async () => {
    const { repo, head } = await committedRepo();
    const result = await projectlessGit.commitPaths(repo, opts(['../elsewhere']));
    expect(result.status).toBe('error');
    expect((await git(['rev-parse', 'HEAD'], repo)).trim()).toBe(head);
  });

  it('GitService exposes it without a detect() gate or the project cwd', async () => {
    const { repo } = await committedRepo();
    write(path.join(repo, 'plans', 'plan.md'), 'v2\n');
    const service = new GitService(path.join(base, 'not-a-project'), []);
    expect((await service.commitPaths(repo, opts(['plans']))).status).toBe('committed');
  });
});

describe('initRepo(dir, identity?) (M28 wkbql4d1)', () => {
  const identity = { name: 'Ada Lovelace', email: 'ada@example.com' };

  async function initialized(): Promise<{ dir: string; sha: string }> {
    const dir = path.join(base, 'project');
    write(path.join(dir, 'notes.md'), 'mine\n');
    write(path.join(dir, 'pages', 'index.md'), '# hi\n');
    const result = await projectlessGit.initRepo(dir, identity);
    expect(result.status).toBe('initialized');
    if (result.status !== 'initialized') throw new Error('not initialized');
    expect(result.root).toBe(dir);
    expect(result.branch).toBe('main');
    return { dir, sha: result.sha };
  }

  it('[ac:ac-m28-initrepo-galaz-main] HEAD points at branch main', async () => {
    const { dir } = await initialized();
    expect((await git(['symbolic-ref', 'HEAD'], dir)).trim()).toBe('refs/heads/main');
  });

  it('[ac:ac-m28-initrepo-jeden-pusty-commit] the history is exactly one commit with an empty tree', async () => {
    const { dir, sha } = await initialized();
    expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(sha);
    expect((await git(['rev-list', '--count', 'HEAD'], dir)).trim()).toBe('1');
    expect((await git(['ls-tree', '-r', 'HEAD'], dir)).trim()).toBe('');
    // The well-known empty tree (SHA-1 repositories, the git default).
    expect((await git(['rev-parse', 'HEAD^{tree}'], dir)).trim()).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    expect((await git(['remote'], dir)).trim()).toBe('');
  });

  it('[ac:ac-m28-initrepo-pliki-uzytkownika-niesledzone] files already in the dir stay untracked', async () => {
    const { dir } = await initialized();
    expect((await git(['ls-files'], dir)).trim()).toBe('');
    const untracked = (await git(['ls-files', '--others', '--exclude-standard'], dir)).trim().split('\n').sort();
    expect(untracked).toEqual(['notes.md', 'pages/index.md']);
  });

  it('[ac:ac-m28-initrepo-tozsamosc-w-konfiguracji-repo] the given identity is written to the repository config only, never the global one', async () => {
    const { dir } = await initialized();
    expect((await git(['config', '--local', 'user.name'], dir)).trim()).toBe(identity.name);
    expect((await git(['config', '--local', 'user.email'], dir)).trim()).toBe(identity.email);
    await expect(git(['config', '--global', 'user.name'], dir)).rejects.toThrow();
    await expect(git(['config', '--global', 'user.email'], dir)).rejects.toThrow();
    const globalText = fs.existsSync(globalConfig) ? fs.readFileSync(globalConfig, 'utf8') : '';
    expect(globalText).not.toContain(identity.email);
    expect((await git(['log', '-1', '--format=%an <%ae>'], dir)).trim()).toBe(`${identity.name} <${identity.email}>`);
  });

  it('no identity given and none configured → identity-missing, no repository left behind', async () => {
    const dir = path.join(base, 'project');
    write(path.join(dir, 'notes.md'));
    expect(await projectlessGit.initRepo(dir)).toEqual({ status: 'identity-missing' });
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
  });

  it('no identity given → the one from the git config is used', async () => {
    fs.writeFileSync(globalConfig, '[user]\n\tname = Global Person\n\temail = global@example.com\n');
    const dir = path.join(base, 'project');
    fs.mkdirSync(dir);
    const result = await projectlessGit.initRepo(dir);
    expect(result.status).toBe('initialized');
    expect((await git(['log', '-1', '--format=%ae'], dir)).trim()).toBe('global@example.com');
  });

  it('a dir already inside a repository is `error`, with no change on disk', async () => {
    const repo = path.join(base, 'repo');
    await makeRepo(repo);
    const sub = path.join(repo, 'sub');
    fs.mkdirSync(sub);
    const result = await projectlessGit.initRepo(sub, identity);
    expect(result.status).toBe('error');
    expect(fs.existsSync(path.join(sub, '.git'))).toBe(false);
  });
});
