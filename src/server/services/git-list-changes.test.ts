import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GIT_CHANGES_MAX, GitService, parsePorcelainV2Changes } from './git.js';
import type { GitChangesResult } from '../../shared/git.js';

/**
 * 2.2.40 (M28 3xgx7q48, code-snippet `git-changes-result`) —
 * `GitService.listChanges(repoRoot)`: one porcelain v2 status read without the
 * repository lock and without git's optional locks; entry states, renames,
 * merge conflicts, the 1000-entry limit, the gate and the error result.
 * Real repositories in tmp.
 */

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

/** A git command expected to fail (a conflicting merge). */
async function gitMayFail(args: string[], cwd: string): Promise<void> {
  try {
    await pexec('git', args, { cwd });
  } catch {
    /* expected */
  }
}

function writeConfigJson(cwd: string): void {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify(
      { $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: '.', kind: 'pages', builtin: true }], git: { enabled: true } },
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

function ok(result: GitChangesResult | null): Extract<GitChangesResult, { status: 'ok' }> {
  expect(result).not.toBeNull();
  expect(result!.status).toBe('ok');
  return result as Extract<GitChangesResult, { status: 'ok' }>;
}

type GitSpyTarget = {
  git: (
    args: string[],
    dir: string,
    env?: NodeJS.ProcessEnv,
    timeoutMs?: number,
    maxBuffer?: number,
  ) => Promise<{ stdout: string; stderr: string }>;
};

describe('GitService.listChanges (2.2.40)', () => {
  let tmp: string;
  let dir: string;

  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-list-changes-')));
    dir = path.join(tmp, 'work');
    fs.mkdirSync(dir);
    await git(['init', '-b', 'main'], dir);
    await git(['config', 'user.email', 'test@example.com'], dir);
    await git(['config', 'user.name', 'Test'], dir);
    writeConfigJson(dir);
    write(dir, 'pages/brief.md', '# brief\n\nsome content that stays the same\n');
    write(dir, 'pages/other.md', '# other\n');
    await git(['add', '-A'], dir);
    await git(['commit', '-m', 'init'], dir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('a clean repository → ok with no entries; every entry lands in outsideProjects without a project source', async () => {
    const svc = new GitService(dir, [dir]);
    expect(ok(await svc.listChanges(dir))).toEqual({
      status: 'ok',
      groups: [],
      outsideProjects: [],
      total: 0,
      truncated: false,
    });

    write(dir, 'pages/other.md', '# other v2\n');
    write(dir, 'new dir/ünï cöde.md', 'x\n');
    const result = ok(await svc.listChanges(dir));
    expect(result.groups).toEqual([]);
    expect(result.outsideProjects).toEqual([
      { path: 'new dir/ünï cöde.md', index: 'unmodified', worktree: 'untracked' },
      { path: 'pages/other.md', index: 'unmodified', worktree: 'modified' },
    ]);
    expect(result.total).toBe(2);
    expect(result.truncated).toBe(false);
  });

  it('[ac:ac-pozycja-gitchangedfile-ze-stanem-rena] a staged rename is one entry under the target path with the source path in origPath', async () => {
    fs.mkdirSync(path.join(dir, 'moved'));
    await git(['mv', 'pages/brief.md', 'moved/brief.md'], dir);
    const svc = new GitService(dir, [dir]);
    const { outsideProjects } = ok(await svc.listChanges(dir));
    expect(outsideProjects).toEqual([
      { path: 'moved/brief.md', index: 'renamed', worktree: 'unmodified', origPath: 'pages/brief.md' },
    ]);
  });

  it('an unstaged move is two entries — deleted under the old path, untracked under the new — without origPath', async () => {
    fs.renameSync(path.join(dir, 'pages/brief.md'), path.join(dir, 'moved.md'));
    const svc = new GitService(dir, [dir]);
    const { outsideProjects } = ok(await svc.listChanges(dir));
    expect(outsideProjects).toEqual([
      { path: 'moved.md', index: 'unmodified', worktree: 'untracked' },
      { path: 'pages/brief.md', index: 'unmodified', worktree: 'deleted' },
    ]);
  });

  it('[ac:ac-pozycja-gitchangedfile-pliku-w-konfli] every file in a merge conflict is unmerged in both index and worktree, without origPath', async () => {
    write(dir, 'gone.md', 'base\n');
    await git(['add', '-A'], dir);
    await git(['commit', '-m', 'base'], dir);
    await git(['checkout', '-b', 'side'], dir);
    write(dir, 'pages/other.md', '# other from side\n');
    write(dir, 'both-added.md', 'side\n');
    fs.rmSync(path.join(dir, 'gone.md'));
    await git(['add', '-A'], dir);
    await git(['commit', '-m', 'side'], dir);
    await git(['checkout', 'main'], dir);
    write(dir, 'pages/other.md', '# other from main\n');
    write(dir, 'both-added.md', 'main\n');
    write(dir, 'gone.md', 'changed on main\n');
    await git(['add', '-A'], dir);
    await git(['commit', '-m', 'main'], dir);
    await gitMayFail(['merge', 'side'], dir);

    const svc = new GitService(dir, [dir]);
    const { outsideProjects } = ok(await svc.listChanges(dir));
    expect(outsideProjects).toEqual([
      { path: 'both-added.md', index: 'unmerged', worktree: 'unmerged' }, // AA
      { path: 'gone.md', index: 'unmerged', worktree: 'unmerged' }, // UD
      { path: 'pages/other.md', index: 'unmerged', worktree: 'unmerged' }, // UU
    ]);
  });

  it('[ac:ac-odpowiedz-gitchangesresponse-przy-lic] [ac:ac-odpowiedz-gitchangesresponse-przy-uci] [ac:ac-odpowiedz-gitchangesresponse-przy-uci-2] more entries than the limit → truncated, total of all, the first 1000 paths ascending', async () => {
    const names: string[] = [];
    fs.mkdirSync(path.join(dir, 'many'));
    for (let i = 0; i < GIT_CHANGES_MAX + 7; i++) {
      const name = `many/f-${i}.txt`;
      names.push(name);
      fs.writeFileSync(path.join(dir, name), '');
    }
    write(dir, 'pages/other.md', '# other v2\n');
    const all = [...names, 'pages/other.md'].sort();

    const svc = new GitService(dir, [dir]);
    const result = ok(await svc.listChanges(dir));
    expect(GIT_CHANGES_MAX).toBe(1000);
    expect(result.truncated).toBe(true);
    expect(result.total).toBe(GIT_CHANGES_MAX + 8);
    expect(result.outsideProjects).toHaveLength(GIT_CHANGES_MAX);
    expect(result.outsideProjects.map((f) => f.path)).toEqual(all.slice(0, GIT_CHANGES_MAX));
  });

  it('reads with --no-optional-locks, every untracked file, renames on, no --ignored — and leaves no index.lock', async () => {
    const svc = new GitService(dir, [dir]);
    const target = svc as unknown as GitSpyTarget;
    const original = target.git.bind(svc);
    const spy = vi.spyOn(target, 'git').mockImplementation((...a) => original(...a));
    write(dir, 'pages/other.md', '# other v2\n');
    ok(await svc.listChanges(dir));
    const statusCalls = spy.mock.calls.filter(([args]) => args.includes('status'));
    expect(statusCalls).toHaveLength(1);
    expect(statusCalls[0]![0]).toEqual(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=all']);
    // The status of a large repository exceeds Node's 1 MiB default buffer.
    expect(statusCalls[0]![4]).toBeGreaterThanOrEqual(64 * 1024 * 1024);
    expect(fs.existsSync(path.join(dir, '.git', 'index.lock'))).toBe(false);
  });

  it('[ac:ac-odpowiedz-gitchangesresponse-przy-uci] a status output larger than 1 MiB still answers ok with truncated, total and 1000 entries', async () => {
    const svc = new GitService(dir, [dir]);
    const target = svc as unknown as GitSpyTarget;
    const original = target.git.bind(svc);
    const count = 30_000;
    const records: string[] = [];
    for (let i = 0; i < count; i++) records.push(`? untracked/some-longer-directory-name/file-${String(i).padStart(6, '0')}.txt`);
    const stdout = records.join('\0') + '\0';
    expect(stdout.length).toBeGreaterThan(1024 * 1024);
    vi.spyOn(target, 'git').mockImplementation((...a) => {
      if (a[0].includes('status')) return Promise.resolve({ stdout, stderr: '' });
      return original(...a);
    });
    const result = ok(await svc.listChanges(dir));
    expect(result.truncated).toBe(true);
    expect(result.total).toBe(count);
    expect(result.outsideProjects).toHaveLength(GIT_CHANGES_MAX);
    expect(result.outsideProjects[0]).toEqual({
      path: 'untracked/some-longer-directory-name/file-000000.txt',
      index: 'unmodified',
      worktree: 'untracked',
    });
    expect(result.outsideProjects[GIT_CHANGES_MAX - 1]!.path).toBe('untracked/some-longer-directory-name/file-000999.txt');
  });

  it('answers while the repository lock is held', async () => {
    const svc = new GitService(dir, [dir]);
    write(dir, 'pages/other.md', '# other v2\n');
    let inside: GitChangesResult | null = null;
    await svc.tryWithRepoLock(async () => {
      inside = await svc.listChanges(dir);
    });
    expect(ok(inside).total).toBe(1);
  });

  it('a repoRoot that does not meet the gate → null', async () => {
    const foreign = path.join(tmp, 'foreign');
    fs.mkdirSync(foreign);
    await git(['init', '-b', 'main'], foreign);
    const svc = new GitService(dir, [dir]);
    expect(await svc.listChanges(foreign)).toBeNull();
    expect(await svc.listChanges(path.join(tmp, 'missing'))).toBeNull();

    const noRepo = path.join(tmp, 'plain');
    fs.mkdirSync(noRepo);
    writeConfigJson(noRepo);
    expect(await new GitService(noRepo, [noRepo]).listChanges(noRepo)).toBeNull();
  });

  it('a failed status read after the gate → error with git\'s message, never a throw; an empty message gets a fallback', async () => {
    const svc = new GitService(dir, [dir]);
    const target = svc as unknown as GitSpyTarget;
    const original = target.git.bind(svc);
    vi.spyOn(target, 'git').mockImplementation((...a) => {
      if (a[0].includes('status')) {
        return Promise.reject(Object.assign(new Error('Command failed'), { stderr: 'fatal: index file corrupt\n' }));
      }
      return original(...a);
    });
    const failed = await svc.listChanges(dir);
    expect(failed).toEqual({ status: 'error', message: expect.stringContaining('index file corrupt') });

    vi.restoreAllMocks();
    vi.spyOn(target, 'git').mockImplementation((...a) => {
      if (a[0].includes('status')) return Promise.reject(Object.assign(new Error(''), { stderr: '' }));
      return original(...a);
    });
    const empty = await svc.listChanges(dir);
    expect(empty?.status).toBe('error');
    expect((empty as { message: string }).message.length).toBeGreaterThan(0);
  });
});

describe('parsePorcelainV2Changes (2.2.40)', () => {
  const H = '0000000000000000000000000000000000000000';
  const M = '100644 100644 100644';

  it('maps index and worktree codes separately: . unmodified, M/T modified, A added, D deleted', () => {
    const out = parsePorcelainV2Changes(
      [
        `1 M. N... ${M} ${H} ${H} a b.md`,
        `1 .T N... ${M} ${H} ${H} t.md`,
        `1 A. N... 000000 100644 100644 ${H} ${H} added.md`,
        `1 .D N... ${M} ${H} ${H} del.md`,
        '? new file.md',
        '! ignored.md',
        '',
      ].join('\0'),
    );
    expect(out).toEqual([
      { path: 'a b.md', index: 'modified', worktree: 'unmodified' },
      { path: 't.md', index: 'unmodified', worktree: 'modified' },
      { path: 'added.md', index: 'added', worktree: 'unmodified' },
      { path: 'del.md', index: 'unmodified', worktree: 'deleted' },
      { path: 'new file.md', index: 'unmodified', worktree: 'untracked' },
    ]);
  });

  it('a rename carries origPath from the next NUL field; a copy is added without origPath; u lines are unmerged on both sides', () => {
    const out = parsePorcelainV2Changes(
      [
        `2 R. N... ${M} ${H} ${H} R100 to dir/new.md`,
        'from dir/old.md',
        `2 C. N... ${M} ${H} ${H} C90 copy.md`,
        'source.md',
        `u DU N... 100644 100644 000000 100644 ${H} ${H} ${H} conflict me.md`,
        `u AA N... 000000 100644 100644 100644 ${H} ${H} ${H} aa.md`,
        '',
      ].join('\0'),
    );
    expect(out).toEqual([
      { path: 'to dir/new.md', index: 'renamed', worktree: 'unmodified', origPath: 'from dir/old.md' },
      { path: 'copy.md', index: 'added', worktree: 'unmodified' },
      { path: 'conflict me.md', index: 'unmerged', worktree: 'unmerged' },
      { path: 'aa.md', index: 'unmerged', worktree: 'unmerged' },
    ]);
  });
});
