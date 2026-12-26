/**
 * 2.1.89 (M28 mm4bidri / dj6r1sam / 43k2laa1 / q0ez9vkq) — `detect()` over the
 * roots of kind `pages` plus, read from the subject `sources` (2.2.8, M28
 * `9k88kd4v`), the roots of kind `sources`; the history-read
 * primitives (`log`, `showCommit`, `blame`, `diffText`, `readFileAtRef`,
 * `listRefs`); 2.1.111: every gate of the service is a detected repository —
 * a legacy `git.enabled = false` is ignored, with or without `pages`.
 * Against real repositories.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitService } from './git.js';

const pexec = promisify(execFile);

/** The environment without an inherited git identity, so the repository's own `user.*` config decides the author. */
const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^GIT_(AUTHOR|COMMITTER)_/.test(key)),
);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd, env: gitEnv });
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
      { $schemaVersion: 4, name: 'test', roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }], git: gitCfg },
      null,
      2,
    ),
  );
}

/** HEAD, index, refs and working tree as a value — a read must leave all of them as they were. */
async function repoSnapshot(dir: string): Promise<string> {
  const refs = await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir);
  const head = await git(['rev-parse', 'HEAD'], dir);
  const symbolic = await git(['symbolic-ref', '-q', 'HEAD'], dir).catch(() => 'detached');
  const index = await git(['ls-files', '-s'], dir);
  const status = await git(['status', '--porcelain'], dir);
  return [refs, head, symbolic, index, status].join('\n--\n');
}

let base: string;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-multi-root-'));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe('detect() — the roots of kind pages and, with the subject sources, the roots of kind sources (M28 mm4bidri, 9k88kd4v)', () => {
  it('[ac:ac-detect-wykrywa-repozytorium-gdy-w-wor] detect() of a project with the subject `sources` finds the repository when only its root of kind `sources` lies in a worktree', async () => {
    // The project dir is a worktree (the `sources` root, dir `.`); the page
    // root lives outside any worktree.
    const project = path.join(base, 'project');
    await initRepo(project);
    writeConfigJson(project, { enabled: false });
    fs.writeFileSync(path.join(project, 'main.ts'), 'export {};\n');
    await git(['add', 'main.ts'], project);
    await git(['commit', '-m', 'code'], project);
    const pagesOutside = path.join(base, 'plain-pages');
    fs.mkdirSync(pagesOutside);

    const withSources = new GitService(project, [pagesOutside], undefined, null, null, { sourceRootDirs: ['.'] });
    const info = await withSources.detect();
    expect(info.detected).toBe(true);
    expect(fs.realpathSync(info.rootPath!)).toBe(fs.realpathSync(project));
    expect(info.branch).toBe('main');

    // Control: the same page root without the subject `sources` (no `sources` root) — no repository.
    const pagesOnly = new GitService(project, [pagesOutside]);
    expect((await pagesOnly.detect()).detected).toBe(false);
  });
});

describe('history reads — gated on a detected repository only (M28 dj6r1sam, 43k2laa1)', () => {
  let repo: string;
  let first: string;
  let second: string;

  beforeEach(async () => {
    repo = path.join(base, 'repo');
    await initRepo(repo);
    writeConfigJson(repo, { enabled: false });
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
    await git(['add', 'a.txt'], repo);
    await git(['commit', '-m', 'first'], repo);
    first = (await git(['rev-parse', 'HEAD'], repo)).trim();
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\nthree\n');
    fs.writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    await git(['add', 'a.txt', 'bin.dat'], repo);
    await git(['commit', '-m', 'second', '-m', 'the body'], repo);
    second = (await git(['rev-parse', 'HEAD'], repo)).trim();
    await git(['tag', 'v1', first], repo);
    await git(['branch', 'side', first], repo);
  });

  it('[ac:ac-prymitywy-odczytu-historii-log-showco] log, showCommit, blame, diffText, readFileAtRef and listRefs return a result with git.enabled = false and a detected repository', async () => {
    const svc = new GitService(repo, [repo]);
    const before = await repoSnapshot(repo);

    const log = await svc.log(null, null, 10);
    expect(log).toMatchObject({ status: 'ok', hasMore: false });
    expect(log?.status === 'ok' && log.commits.map((c) => [c.sha, c.subject, c.authorName])).toEqual([
      [second, 'second', 'Test'],
      [first, 'first', 'Test'],
    ]);
    const limited = await svc.log(null, 'a.txt', 1);
    expect(limited).toMatchObject({ status: 'ok', hasMore: true });
    expect(limited?.status === 'ok' && limited.commits.map((c) => c.sha)).toEqual([second]);
    const range = await svc.log(`${first}..${second}`, null, 10);
    expect(range?.status === 'ok' && range.commits.map((c) => c.sha)).toEqual([second]);

    const shown = await svc.showCommit(second, 100_000);
    expect(shown?.status).toBe('ok');
    if (shown?.status === 'ok') {
      expect(shown.commit).toMatchObject({ sha: second, subject: 'second', body: 'the body', parents: [first] });
      expect(Number.isNaN(Date.parse(shown.commit.authoredAt))).toBe(false);
      expect(shown.files).toEqual(
        expect.arrayContaining([
          { path: 'a.txt', status: 'M' },
          { path: 'bin.dat', status: 'A' },
        ]),
      );
      expect(shown.diff).toContain('+TWO');
      expect(shown.truncated).toBe(false);
    }
    const cut = await svc.showCommit(second, 10);
    expect(cut?.status === 'ok' && [cut.diff.length, cut.truncated]).toEqual([10, true]);

    const blame = await svc.blame('a.txt', 'HEAD', { from: 1, to: 3 });
    expect(blame?.status).toBe('ok');
    if (blame?.status === 'ok') {
      expect(blame.lines.map((l) => [l.line, l.sha, l.text, l.authorName])).toEqual([
        [1, first, 'one', 'Test'],
        [2, second, 'TWO', 'Test'],
        [3, second, 'three', 'Test'],
      ]);
    }

    const diff = await svc.diffText(first, second, null, 100_000);
    expect(diff?.status).toBe('ok');
    if (diff?.status === 'ok') {
      expect(diff.files).toEqual(
        expect.arrayContaining([
          { path: 'a.txt', status: 'M' },
          { path: 'bin.dat', status: 'A' },
        ]),
      );
      expect(diff.diff).toContain('-two');
    }
    const scoped = await svc.diffText(first, second, 'a.txt', 100_000);
    expect(scoped?.status === 'ok' && scoped.files).toEqual([{ path: 'a.txt', status: 'M' }]);

    expect(await svc.readFileAtRef(first, 'a.txt', 1000)).toEqual({ status: 'ok', content: 'one\ntwo\n', truncated: false });
    expect(await svc.readFileAtRef('HEAD', 'a.txt', 3)).toEqual({ status: 'ok', content: 'one', truncated: true });
    expect(await svc.readFileAtRef('HEAD', 'bin.dat', 1000)).toEqual({ status: 'binary' });
    expect(await svc.readFileAtRef('HEAD', 'missing.txt', 1000)).toEqual({ status: 'path-not-found' });

    expect(await svc.listRefs()).toEqual({
      head: { branch: 'main', sha: second },
      localBranches: ['main', 'side'],
      remoteBranches: [],
      tags: ['v1'],
    });

    // Read-only: HEAD, refs, index and working tree are untouched.
    expect(await repoSnapshot(repo)).toBe(before);
  });

  it('[entity:git-service-contract] history reads: an unknown ref or SHA → ref-not-found, a missing path → path-not-found; no repository → null', async () => {
    const svc = new GitService(repo, [repo]);
    expect(await svc.log('nope..HEAD', null, 5)).toEqual({ status: 'ref-not-found', ref: 'nope' });
    expect(await svc.showCommit('0'.repeat(40), 100)).toEqual({ status: 'ref-not-found', ref: '0'.repeat(40) });
    expect(await svc.blame('a.txt', 'nope', { from: 1, to: 1 })).toEqual({ status: 'ref-not-found', ref: 'nope' });
    expect(await svc.blame('missing.txt', 'HEAD', { from: 1, to: 1 })).toEqual({ status: 'path-not-found' });
    expect(await svc.diffText(first, 'nope', null, 100)).toEqual({ status: 'ref-not-found', ref: 'nope' });
    expect(await svc.readFileAtRef('nope', 'a.txt', 100)).toEqual({ status: 'ref-not-found', ref: 'nope' });

    // Detached HEAD → head.branch null, sha set.
    await git(['checkout', '--detach', first], repo);
    expect((await svc.listRefs())?.head).toEqual({ branch: null, sha: first });

    const plain = path.join(base, 'plain');
    fs.mkdirSync(plain);
    writeConfigJson(plain, { enabled: false });
    const none = new GitService(plain, [plain]);
    expect(await none.log(null, null, 5)).toBeNull();
    expect(await none.showCommit('HEAD', 100)).toBeNull();
    expect(await none.blame('a.txt', 'HEAD', { from: 1, to: 1 })).toBeNull();
    expect(await none.diffText('HEAD', 'HEAD', null, 100)).toBeNull();
    expect(await none.readFileAtRef('HEAD', 'a.txt', 100)).toBeNull();
    expect(await none.listRefs()).toBeNull();
  });

  it('[entity:git-service-contract] 2.1.89: the history-read members are on GitService next to the rest of the contract', () => {
    const svc = new GitService(repo, [repo]);
    for (const member of ['log', 'showCommit', 'blame', 'diffText', 'readFileAtRef', 'listRefs'] as const) {
      expect(typeof svc[member], member).toBe('function');
    }
    // Arity of the contract's signatures.
    expect(svc.log.length).toBe(4); // range, path, limit, repoRoot? (2.1.158)
    expect(svc.showCommit.length).toBe(2);
    expect(svc.blame.length).toBe(3);
    expect(svc.diffText.length).toBe(4);
    expect(svc.readFileAtRef.length).toBe(3);
    expect(svc.listRefs.length).toBe(0);
  });
});

describe('diffText with to null — from against the working tree, untracked files included (M28 43k2laa1, 2.2.38)', () => {
  let repo: string;
  let first: string;

  beforeEach(async () => {
    repo = path.join(base, 'repo');
    await initRepo(repo);
    writeConfigJson(repo, { enabled: false });
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.log\n');
    await git(['add', '-A'], repo);
    await git(['commit', '-m', 'first'], repo);
    first = (await git(['rev-parse', 'HEAD'], repo)).trim();
  });

  /** Index tree, HEAD and status — what a read with to null must leave as it was. */
  async function indexAndHead(): Promise<string> {
    const tree = await git(['write-tree'], repo);
    const head = await git(['rev-parse', 'HEAD'], repo);
    const status = await git(['status', '--porcelain'], repo);
    return [tree, head, status].join('\n--\n');
  }

  it('[ac:ac-get-code-diff-bez-to-nie-zmienia-inde] a changed tracked file is M, an untracked file is A with its content, a .gitignore match is left out; index and HEAD stay unchanged', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\n');
    fs.writeFileSync(path.join(repo, 'new.txt'), 'brand\nnew\n');
    fs.writeFileSync(path.join(repo, 'ignored.log'), 'noise\n');
    const svc = new GitService(repo, [repo]);
    const before = await indexAndHead();

    const diff = await svc.diffText('HEAD', null, null, 100_000);
    expect(diff?.status).toBe('ok');
    if (diff?.status === 'ok') {
      expect(diff.files).toEqual([
        { path: 'a.txt', status: 'M' },
        { path: 'new.txt', status: 'A' },
      ]);
      expect(diff.diff).toContain('-two');
      expect(diff.diff).toContain('+TWO');
      expect(diff.diff).toContain('new file');
      expect(diff.diff).toContain('+brand');
      expect(diff.diff).toContain('+new');
      expect(diff.diff).not.toContain('ignored.log');
      expect(diff.truncated).toBe(false);
    }

    // Scoped to one path: only that file, tracked or untracked.
    const scoped = await svc.diffText(first, null, 'new.txt', 100_000);
    expect(scoped?.status === 'ok' && scoped.files).toEqual([{ path: 'new.txt', status: 'A' }]);

    // Cut to the budget together.
    const cut = await svc.diffText('HEAD', null, null, 10);
    expect(cut?.status === 'ok' && [cut.diff.length, cut.truncated]).toEqual([10, true]);
    // The list of files stays complete under a small budget.
    expect(cut?.status === 'ok' && cut.files).toEqual([
      { path: 'a.txt', status: 'M' },
      { path: 'new.txt', status: 'A' },
    ]);

    // Nothing written to the index or HEAD; new.txt is still untracked.
    expect(await indexAndHead()).toBe(before);
    expect(await git(['ls-files', '--others', '--exclude-standard'], repo)).toBe('new.txt\n');
  });

  it('[ac:ac-get-code-diff-bez-to-nie-zmienia-inde] a committed and an uncommitted change both count against from; a clean tree with from HEAD is an empty list', async () => {
    const svc = new GitService(repo, [repo]);
    expect(await svc.diffText('HEAD', null, null, 100_000)).toEqual({ status: 'ok', files: [], diff: '', truncated: false });

    fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
    await git(['add', 'b.txt'], repo);
    await git(['commit', '-m', 'second'], repo);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    const before = await indexAndHead();
    const diff = await svc.diffText(first, null, null, 100_000);
    expect(diff?.status === 'ok' && diff.files).toEqual([
      { path: 'a.txt', status: 'M' },
      { path: 'b.txt', status: 'A' },
    ]);
    expect(await indexAndHead()).toBe(before);
  });

  it('[ac:ac-get-code-diff-bez-to-nie-zmienia-inde] an untracked nested repository next to a changed tracked file does not hide the diff', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\n');
    const nested = path.join(repo, 'sub');
    await initRepo(nested);
    fs.writeFileSync(path.join(nested, 'inner.txt'), 'inner\n');
    await git(['add', '-A'], nested);
    await git(['commit', '-m', 'inner'], nested);
    fs.writeFileSync(path.join(repo, 'new.txt'), 'brand\n');
    const svc = new GitService(repo, [repo]);
    const before = await indexAndHead();

    const diff = await svc.diffText('HEAD', null, null, 100_000);
    expect(diff?.status).toBe('ok');
    if (diff?.status === 'ok') {
      expect(diff.files).toContainEqual({ path: 'a.txt', status: 'M' });
      expect(diff.files).toContainEqual({ path: 'new.txt', status: 'A' });
      expect(diff.files.some((f) => f.path.startsWith('sub'))).toBe(false);
      expect(diff.diff).toContain('+TWO');
      expect(diff.diff).toContain('+brand');
    }
    expect(await indexAndHead()).toBe(before);
  });

  it('[entity:git-service-contract] with to null an unknown from is ref-not-found; no repository → null', async () => {
    const svc = new GitService(repo, [repo]);
    expect(await svc.diffText('nope', null, null, 100)).toEqual({ status: 'ref-not-found', ref: 'nope' });
    const plain = path.join(base, 'plain-worktree');
    fs.mkdirSync(plain);
    writeConfigJson(plain, { enabled: false });
    expect(await new GitService(plain, [plain]).diffText('HEAD', null, null, 100)).toBeNull();
  });
});

describe('history reads — review fixes (git-multi-root rev-0001…rev-0003)', () => {
  let repo: string;

  beforeEach(async () => {
    repo = path.join(base, 'repo');
    await initRepo(repo);
    writeConfigJson(repo, { enabled: false });
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    await git(['add', '-A'], repo);
    await git(['commit', '-m', 'first'], repo);
  });

  it('blame: a range with no line of the file is an empty result, never null (rev-0001)', async () => {
    const svc = new GitService(repo, [repo]);
    expect(await svc.blame('a.txt', 'HEAD', { from: 5, to: 9 })).toEqual({ status: 'ok', lines: [] });
    expect(await svc.blame('a.txt', 'HEAD', { from: 3, to: 1 })).toEqual({ status: 'ok', lines: [] });
    expect(await svc.blame('a.txt', 'HEAD', { from: Number.NaN, to: 2 })).toEqual({ status: 'ok', lines: [] });
    const past = await svc.blame('a.txt', 'HEAD', { from: 2, to: 99 });
    expect(past?.status === 'ok' && past.lines.map((l) => l.line)).toEqual([2, 3]);
  });

  it('showCommit on a merge commit: the file list and the diff are both against the first parent (rev-0002)', async () => {
    await git(['checkout', '-q', '-b', 'side'], repo);
    fs.writeFileSync(path.join(repo, 'b.txt'), 'side\n');
    await git(['add', 'b.txt'], repo);
    await git(['commit', '-m', 'side'], repo);
    await git(['checkout', '-q', 'main'], repo);
    fs.writeFileSync(path.join(repo, 'c.txt'), 'main\n');
    await git(['add', 'c.txt'], repo);
    await git(['commit', '-m', 'main'], repo);
    await git(['merge', '--no-ff', '-q', '-m', 'merge side', 'side'], repo);
    const svc = new GitService(repo, [repo]);
    const shown = await svc.showCommit('HEAD', 100_000);
    expect(shown?.status).toBe('ok');
    if (shown?.status === 'ok') {
      expect(shown.commit.parents).toHaveLength(2);
      expect(shown.files).toEqual([{ path: 'b.txt', status: 'A' }]);
      expect(shown.diff).toContain('+side');
    }
  });

  it('readFileAtRef reads only up to the limit of a large blob, and bytes that are not UTF-8 are binary (rev-0003)', async () => {
    fs.writeFileSync(path.join(repo, 'big.txt'), 'x'.repeat(2 * 1024 * 1024));
    fs.writeFileSync(path.join(repo, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    await git(['add', '-A'], repo);
    await git(['commit', '-m', 'big'], repo);
    const svc = new GitService(repo, [repo]);
    expect(await svc.readFileAtRef('HEAD', 'big.txt', 10)).toEqual({ status: 'ok', content: 'x'.repeat(10), truncated: true });
    const whole = await svc.readFileAtRef('HEAD', 'big.txt', 4 * 1024 * 1024);
    expect(whole?.status === 'ok' && [whole.content.length, whole.truncated]).toEqual([2 * 1024 * 1024, false]);
    expect(await svc.readFileAtRef('HEAD', 'latin1.txt', 100)).toEqual({ status: 'binary' });
  });

  it('hashFileAtRef is the sha256 of the whole blob at the ref, streamed; null without a repository or for a missing object', async () => {
    const big = 'y'.repeat(3 * 1024 * 1024);
    fs.writeFileSync(path.join(repo, 'big.txt'), big);
    await git(['add', '-A'], repo);
    await git(['commit', '-m', 'big'], repo);
    const svc = new GitService(repo, [repo]);
    expect(await svc.hashFileAtRef('HEAD', 'big.txt')).toBe(createHash('sha256').update(big, 'utf8').digest('hex'));
    expect(await svc.hashFileAtRef('HEAD', 'missing.txt')).toBeNull();
    const plain = path.join(base, 'plain-hash');
    fs.mkdirSync(plain);
    writeConfigJson(plain, { enabled: false });
    expect(await new GitService(plain, [plain]).hashFileAtRef('HEAD', 'big.txt')).toBeNull();
  });
});
