import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { GitService, sanitizeRemoteUrl, type GitRepoRoot } from './git.js';
import type { GitErrorRecovery, GitPublishResult, GitUpstreamPathResult } from '../../shared/git.js';

/**
 * 2.1.64 (M28) — the three primitives for handing work to another machine:
 * `checkPathOnUpstream` (xp56ebqc) and `workspaceHomePath` (tmrix8ji);
 * 2.1.109 adds `publishBranch` (qq85qs6g); 2.1.121 removes `publishFile`.
 * Real repositories: a working clone `dir`
 * whose `main` tracks `origin/main` in a bare repository `bare`.
 */

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

async function configureUser(dir: string): Promise<void> {
  await git(['config', 'user.email', 'test@example.com'], dir);
  await git(['config', 'user.name', 'Test'], dir);
}

function writeConfigJson(cwd: string, gitCfg: Record<string, unknown>): void {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify(
      { $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: '.', kind: 'pages', builtin: true }], git: gitCfg },
      null,
      2,
    ),
  );
}

function write(dir: string, rel: string, content: string): void {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

describe('GitService contract (git-service-contract, 2.1.64 additions)', () => {
  it('git-service-contract: checkPathOnUpstream / publishBranch / workspaceHomePath signatures and result types', () => {
    expectTypeOf<GitService['checkPathOnUpstream']>().parameters.toEqualTypeOf<[string]>();
    expectTypeOf<GitService['checkPathOnUpstream']>().returns.resolves.toEqualTypeOf<GitUpstreamPathResult>();
    // 2.1.121: `publishFile` is no part of the contract any more.
    expect('publishFile' in GitService.prototype).toBe(false);
    // 2.1.158 (M28 qq85qs6g): publishBranch(repoRoot) — the GIT page's form; omitted, the quiet form of a Remote Run turn.
    expectTypeOf<GitService['publishBranch']>().parameters.toEqualTypeOf<[repoRoot?: string]>();
    expectTypeOf<GitService['publishBranch']>().returns.resolves.toEqualTypeOf<GitPublishResult>();
    expectTypeOf<GitService['workspaceHomePath']>().parameters.toEqualTypeOf<[home: string, precomputedStatus?: GitRepoRoot]>();
    expectTypeOf<GitService['workspaceHomePath']>().returns.resolves.toEqualTypeOf<string | null>();

    expectTypeOf<GitUpstreamPathResult>().toEqualTypeOf<
      | { status: 'on-upstream'; remote: string; branch: string; tipSha: string }
      | { status: 'skipped' }
      | { status: 'no-upstream' }
      | { status: 'busy' }
      | { status: 'path-dirty' }
      | { status: 'path-differs' }
      | { status: 'error'; message: string }
    >();
    expectTypeOf<GitPublishResult>().toEqualTypeOf<
      | { status: 'published'; sha: string; branch: string }
      | { status: 'nothing-to-publish' }
      | { status: 'skipped' }
      | { status: 'no-upstream' }
      | { status: 'busy' }
      | { status: 'error'; message: string; recovery: GitErrorRecovery }
    >();
  });
});

describe('sanitizeRemoteUrl (M28 xp56ebqc "Oczyszczony remote")', () => {
  it('http(s) loses the whole userinfo', () => {
    expect(sanitizeRemoteUrl('https://user:token@github.com/org/repo.git')).toBe('https://github.com/org/repo.git');
    expect(sanitizeRemoteUrl('https://token@github.com/org/repo.git')).toBe('https://github.com/org/repo.git');
    expect(sanitizeRemoteUrl('http://a:b@host:8080/r')).toBe('http://host:8080/r');
    expect(sanitizeRemoteUrl('https://github.com/org/repo.git')).toBe('https://github.com/org/repo.git');
  });

  it('SSH keeps the user and loses the password', () => {
    expect(sanitizeRemoteUrl('ssh://git:secret@host.example/org/repo.git')).toBe('ssh://git@host.example/org/repo.git');
    expect(sanitizeRemoteUrl('ssh://git@host.example:2222/org/repo.git')).toBe('ssh://git@host.example:2222/org/repo.git');
    expect(sanitizeRemoteUrl('git@github.com:org/repo.git')).toBe('git@github.com:org/repo.git');
    expect(sanitizeRemoteUrl('git:secret@github.com:org/repo.git')).toBe('git@github.com:org/repo.git');
  });

  it('a local path is returned as it is', () => {
    expect(sanitizeRemoteUrl('/srv/git/repo.git')).toBe('/srv/git/repo.git');
  });
});

describe('GitService — remote-run primitives (2.1.64)', () => {
  let tmp: string;
  let bare: string;
  let dir: string;

  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-remote-run-')));
    bare = path.join(tmp, 'remote.git');
    dir = path.join(tmp, 'work');
    await pexec('git', ['init', '--bare', '-b', 'main', bare]);
    fs.mkdirSync(dir);
    await git(['init', '-b', 'main'], dir);
    await configureUser(dir);
    writeConfigJson(dir, { enabled: true });
    write(dir, 'pages/brief.md', '# brief v1\n');
    write(dir, 'pages/other.md', '# other v1\n');
    await git(['add', '-A'], dir);
    await git(['commit', '-m', 'init'], dir);
    await git(['remote', 'add', 'origin', bare], dir);
    await git(['push', '-u', 'origin', 'main'], dir);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A second clone of `bare` that pushes a commit changing `rel`; returns the new remote tip. */
  async function pushFromOtherClone(rel: string, content: string): Promise<string> {
    const other = path.join(tmp, `other-${Math.random().toString(36).slice(2)}`);
    await pexec('git', ['clone', bare, other]);
    await configureUser(other);
    write(other, rel, content);
    await git(['add', '-A'], other);
    await git(['commit', '-m', `other: ${rel}`], other);
    await git(['push', 'origin', 'main'], other);
    return (await git(['rev-parse', 'HEAD'], other)).trim();
  }

  describe('checkPathOnUpstream(path)', () => {
    it('[ac:ac-sprawdzenie-sciezki-zwraca-sha-tipu-u] returns the upstream tip sha when the path has the same blob on HEAD and the upstream tip', async () => {
      // HEAD is ahead of the upstream in ANOTHER file — one blob is compared, not the tree.
      write(dir, 'pages/other.md', '# other v2\n');
      await git(['commit', '-am', 'local other'], dir);
      const svc = new GitService(dir, [dir]);

      const result = await svc.checkPathOnUpstream('pages/brief.md');

      const remoteTip = (await git(['rev-parse', 'main'], bare)).trim();
      expect(result).toEqual({ status: 'on-upstream', remote: bare, branch: 'main', tipSha: remoteTip });
      if (result.status !== 'on-upstream') throw new Error('unreachable');
      expect(result.tipSha).toMatch(/^[0-9a-f]{40}$/);
      expect(result.tipSha).not.toBe((await git(['rev-parse', 'HEAD'], dir)).trim());
    });

    it('fetches first: a tip pushed by someone else in another file is the tip returned', async () => {
      const newTip = await pushFromOtherClone('pages/other.md', '# other remote\n');
      const svc = new GitService(dir, [dir]);
      const result = await svc.checkPathOnUpstream('pages/brief.md');
      expect(result).toMatchObject({ status: 'on-upstream', tipSha: newTip });
    });

    it('[ac:ac-remote-zwracany-przez-sprawdzenie-sci] the remote returned for an http(s) upstream carries no userinfo', async () => {
      const svc = new GitService(dir, [dir]);
      // The real fetch already populated origin/main; the remote now points at an
      // http(s) address with credentials, and the network step is stubbed.
      await git(['fetch', 'origin'], dir);
      await git(['remote', 'set-url', 'origin', 'https://alice:s3cr3t-token@git.example.com/org/spec.git'], dir);
      vi.spyOn(svc as unknown as { gitNetwork: () => Promise<unknown> }, 'gitNetwork').mockResolvedValue({
        stdout: '',
        stderr: '',
      });

      const result = await svc.checkPathOnUpstream('pages/brief.md');

      expect(result).toMatchObject({ status: 'on-upstream', remote: 'https://git.example.com/org/spec.git' });
      if (result.status !== 'on-upstream') throw new Error('unreachable');
      expect(result.remote).not.toContain('alice');
      expect(result.remote).not.toContain('s3cr3t-token');
      expect(result.remote).not.toContain('@');
      // detect()'s remoteUrl stays raw.
      expect((await svc.detect()).remoteUrl).toBe('https://alice:s3cr3t-token@git.example.com/org/spec.git');
    });

    it('[ac:ac-sciezka-zmieniona-lokalnie-daje-path] a path changed locally gives path-dirty (working tree, index, untracked)', async () => {
      const svc = new GitService(dir, [dir]);

      write(dir, 'pages/brief.md', '# brief edited\n');
      expect(await svc.checkPathOnUpstream('pages/brief.md')).toEqual({ status: 'path-dirty' });

      await git(['add', 'pages/brief.md'], dir);
      expect(await svc.checkPathOnUpstream('pages/brief.md')).toEqual({ status: 'path-dirty' });

      write(dir, 'pages/new.md', '# new\n');
      expect(await svc.checkPathOnUpstream('pages/new.md')).toEqual({ status: 'path-dirty' });

      // A change in another file does not make this path dirty.
      expect(await svc.checkPathOnUpstream('pages/other.md')).toMatchObject({ status: 'on-upstream' });
    });

    it('path-differs when the blob on HEAD and on the upstream tip differ, or the file is missing on one side', async () => {
      const svc = new GitService(dir, [dir]);
      write(dir, 'pages/brief.md', '# brief local v2\n');
      await git(['commit', '-am', 'local brief'], dir);
      expect(await svc.checkPathOnUpstream('pages/brief.md')).toEqual({ status: 'path-differs' });

      write(dir, 'pages/only-local.md', '# local\n');
      await git(['add', '-A'], dir);
      await git(['commit', '-m', 'only local'], dir);
      expect(await svc.checkPathOnUpstream('pages/only-local.md')).toEqual({ status: 'path-differs' });
      expect(await svc.checkPathOnUpstream('pages/nowhere.md')).toEqual({ status: 'path-differs' });
    });

    it('gate and guards: skipped (no repository), no-upstream, busy (lock taken), error (fetch fails)', async () => {
      const plain = path.join(tmp, 'plain-check');
      fs.mkdirSync(plain);
      expect(await new GitService(plain, [plain]).checkPathOnUpstream('pages/brief.md')).toEqual({ status: 'skipped' });

      const svc = new GitService(dir, [dir]);
      let inner: unknown;
      await svc.tryWithRepoLock(async () => {
        inner = await svc.checkPathOnUpstream('pages/brief.md');
      });
      expect(inner).toEqual({ status: 'busy' });

      await git(['remote', 'set-url', 'origin', path.join(tmp, 'missing.git')], dir);
      const err = await svc.checkPathOnUpstream('pages/brief.md');
      expect(err.status).toBe('error');

      await git(['branch', '--unset-upstream'], dir);
      expect(await svc.checkPathOnUpstream('pages/brief.md')).toEqual({ status: 'no-upstream' });
    });
  });

  describe('publishBranch() (2.1.109, M28 qq85qs6g)', () => {
    it('[ac:ac-publishbranch-wypycha-biezaca-galaz-n] pushes the current branch to its upstream without creating a commit; index and working tree untouched', async () => {
      write(dir, 'pages/other.md', '# other committed locally\n');
      await git(['commit', '-am', 'local unpushed'], dir);
      const headBefore = (await git(['rev-parse', 'HEAD'], dir)).trim();
      const countBefore = (await git(['rev-list', '--count', 'HEAD'], dir)).trim();
      // Uncommitted state: a staged change, an unstaged change, an untracked file.
      write(dir, 'pages/brief.md', '# brief staged\n');
      await git(['add', 'pages/brief.md'], dir);
      write(dir, 'pages/other.md', '# other unstaged\n');
      write(dir, 'pages/untracked.md', '# untracked\n');
      const statusBefore = await git(['status', '--porcelain', '--untracked-files=all'], dir);
      const svc = new GitService(dir, [dir]);
      const syncSpy = vi.spyOn(svc, 'sync');

      const result = await svc.publishBranch();

      expect(result).toEqual({ status: 'published', sha: headBefore, branch: 'main' });
      // No commit: HEAD and the history length are as before.
      expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(headBefore);
      expect((await git(['rev-list', '--count', 'HEAD'], dir)).trim()).toBe(countBefore);
      // Pushed: the upstream's tip is the local HEAD.
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(headBefore);
      // Index and working tree untouched; uncommitted changes did not reach the upstream.
      expect(await git(['status', '--porcelain', '--untracked-files=all'], dir)).toBe(statusBefore);
      expect((await git(['diff', '--cached', '--name-only'], dir)).trim()).toBe('pages/brief.md');
      expect(fs.readFileSync(path.join(dir, 'pages/other.md'), 'utf8')).toBe('# other unstaged\n');
      expect(await git(['show', 'main:pages/brief.md'], bare)).toBe('# brief v1\n');
      expect(await git(['show', 'main:pages/other.md'], bare)).toBe('# other committed locally\n');
      await expect(git(['show', 'main:pages/untracked.md'], bare)).rejects.toThrow();
      expect(syncSpy).not.toHaveBeenCalled();
    });

    it('[ac:ac-publishbranch-na-galezi-bez-upstreamu] on a branch without an upstream returns no-upstream and pushes nothing', async () => {
      write(dir, 'pages/other.md', '# other local\n');
      await git(['commit', '-am', 'local unpushed'], dir);
      const remoteTip = (await git(['rev-parse', 'main'], bare)).trim();
      await git(['branch', '--unset-upstream'], dir);
      const svc = new GitService(dir, [dir]);

      expect(await svc.publishBranch()).toEqual({ status: 'no-upstream' });
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(remoteTip);

      // A new local branch that never had an upstream: the same.
      await git(['checkout', '-b', 'feature'], dir);
      expect(await svc.publishBranch()).toEqual({ status: 'no-upstream' });
      await expect(git(['rev-parse', '--verify', 'refs/heads/feature'], bare)).rejects.toThrow();
    });

    it('[ac:ac-publishbranch-odrzucony-przez-remote] a non-fast-forward rejection returns error with recovery.kind non-fast-forward; no sync follows', async () => {
      const remoteTip = await pushFromOtherClone('pages/other.md', '# other from elsewhere\n');
      write(dir, 'pages/brief.md', '# brief local\n');
      await git(['commit', '-am', 'local brief'], dir);
      const headBefore = (await git(['rev-parse', 'HEAD'], dir)).trim();
      const svc = new GitService(dir, [dir]);
      const syncSpy = vi.spyOn(svc, 'sync');

      const result = await svc.publishBranch();

      expect(result.status).toBe('error');
      if (result.status !== 'error') throw new Error('unreachable');
      expect(result.message).toBeTruthy();
      expect(result.recovery.kind).toBe('non-fast-forward');
      expect(result.recovery.operation).toBe('publish');
      // No synchronization: local commits stay ahead, the remote tip is not merged in.
      expect(syncSpy).not.toHaveBeenCalled();
      expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(headBefore);
      await expect(git(['merge-base', '--is-ancestor', remoteTip, 'HEAD'], dir)).rejects.toThrow();
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(remoteTip);
    });

    it('a branch not ahead of its upstream gives nothing-to-publish, also with uncommitted changes', async () => {
      const svc = new GitService(dir, [dir]);
      expect(await svc.publishBranch()).toEqual({ status: 'nothing-to-publish' });

      write(dir, 'pages/brief.md', '# brief uncommitted\n');
      expect(await svc.publishBranch()).toEqual({ status: 'nothing-to-publish' });
      expect((await git(['log', '-1', '--format=%s'], dir)).trim()).toBe('init');
      expect(fs.readFileSync(path.join(dir, 'pages/brief.md'), 'utf8')).toBe('# brief uncommitted\n');
    });

    it('gate and guards: skipped (no repository, detached HEAD), busy (lock taken, no wait)', async () => {
      write(dir, 'pages/other.md', '# other local\n');
      await git(['commit', '-am', 'local unpushed'], dir);
      const remoteTip = (await git(['rev-parse', 'main'], bare)).trim();

      const plain = path.join(tmp, 'plain-branch');
      fs.mkdirSync(plain);
      expect(await new GitService(plain, [plain]).publishBranch()).toEqual({ status: 'skipped' });

      const svc = new GitService(dir, [dir]);
      let inner: unknown;
      await svc.tryWithRepoLock(async () => {
        inner = await svc.publishBranch();
      });
      expect(inner).toEqual({ status: 'busy' });
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(remoteTip);

      await git(['checkout', '--detach'], dir);
      expect(await svc.publishBranch()).toEqual({ status: 'skipped' });
      expect((await git(['rev-parse', 'main'], bare)).trim()).toBe(remoteTip);
    });

    it('never throws: an unreachable remote gives error with recovery', async () => {
      write(dir, 'pages/other.md', '# other local\n');
      await git(['commit', '-am', 'local unpushed'], dir);
      await git(['remote', 'set-url', 'origin', path.join(tmp, 'missing.git')], dir);
      const svc = new GitService(dir, [dir]);

      const result = await svc.publishBranch();

      expect(result.status).toBe('error');
      if (result.status !== 'error') throw new Error('unreachable');
      expect(result.recovery.operation).toBe('publish');
    });

    it('a plain push failure builds the recovery as publish: the prompt describes the current branch, not a release push', async () => {
      write(dir, 'pages/other.md', '# other local\n');
      await git(['commit', '-am', 'local unpushed'], dir);
      // A remote URL that does not exist: an ordinary git failure, no `kind`.
      await git(['remote', 'set-url', 'origin', path.join(tmp, 'does-not-exist.git')], dir);
      const svc = new GitService(dir, [dir]);

      const result = await svc.publishBranch();

      expect(result.status).toBe('error');
      if (result.status !== 'error') throw new Error('unreachable');
      expect(result.recovery.operation).toBe('publish');
      expect(result.recovery.kind).toBeUndefined();
      expect(result.recovery.intentPrompt).toContain('current branch');
      expect(result.recovery.intentPrompt).not.toContain('release branch');
    });
  });

  describe('workspaceHomePath(home)', () => {
    it('[ac:ac-home-rowne-rootpath-daje] home equal to rootPath gives "."', async () => {
      const svc = new GitService(dir, [dir]);
      expect((await svc.detect()).rootPath).toBe(dir);
      expect(await svc.workspaceHomePath(dir)).toBe('.');
    });

    it('a home inside the repository gives its relative path; outside or without a repository → null', async () => {
      const svc = new GitService(dir, [dir]);
      fs.mkdirSync(path.join(dir, 'specs', 'app'), { recursive: true });
      expect(await svc.workspaceHomePath(path.join(dir, 'specs', 'app'))).toBe('specs/app');
      expect(await svc.workspaceHomePath(tmp)).toBeNull();

      const noRepo = path.join(tmp, 'plain');
      fs.mkdirSync(noRepo);
      expect(await new GitService(noRepo, [noRepo]).workspaceHomePath(noRepo)).toBeNull();
    });

    it('with a precomputed repository it uses its rootPath and never calls detect()', async () => {
      const svc = new GitService(dir, [dir]);
      const repo = await svc.probeRepo();
      expect(repo).not.toBeNull();
      fs.mkdirSync(path.join(dir, 'specs', 'app'), { recursive: true });
      const detect = vi.spyOn(svc, 'detect');
      expect(await svc.workspaceHomePath(dir, repo!)).toBe('.');
      expect(await svc.workspaceHomePath(path.join(dir, 'specs', 'app'), repo!)).toBe('specs/app');
      expect(await svc.workspaceHomePath(tmp, repo!)).toBeNull();
      expect(await svc.workspaceHomePath(dir, { detected: false, rootPath: null } satisfies GitRepoRoot)).toBeNull();
      expect(detect).not.toHaveBeenCalled();
      detect.mockRestore();
    });
  });
});
