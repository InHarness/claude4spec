import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitService, SHADOW_SCAN_CONCURRENCY, parseMergeTreeConflicts, supportsTrialMerge, unmergedIndexFiles } from './git.js';
import { KIND_DECLARATIONS } from '../../shared/root-kinds.js';

const pexec = promisify(execFile);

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

/**
 * 2.1.8: the staging set is the dir of every ROOT REGISTRY entry (+ config.json),
 * read from `config.roots[]` — so the fixture declares its base page root
 * explicitly. Default `.` = the whole repo is the page root (what the tests
 * used to get from `new GitService(dir, [dir])`).
 */
function writeConfigJson(
  cwd: string,
  git: Record<string, unknown>,
  roots: Array<Record<string, unknown>> = [{ id: 'pages', name: 'Pages', dir: '.', builtin: true }],
): void {
  const dir = path.join(cwd, '.claude4spec');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ $schemaVersion: 4, name: 'test', roots, git }, null, 2),
  );
}

describe('GitService — 0.1.118 read-only methods', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-svc-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('gated on a detected repository (2.1.111)', () => {
    it('[ac:ac-gitservice-wystawia-resolvereleasecommit] a legacy git.enabled = false is ignored — with a detected repository the reads run', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: false });
      fs.writeFileSync(path.join(dir, 'foo.md'), 'foo');
      await git(['add', 'foo.md'], dir);
      await git(['commit', '-m', 'foo'], dir);
      const svc = new GitService(dir, [dir]);

      expect(await svc.statusAheadBehind()).toEqual({ branch: 'main', isDirty: true, ahead: null, behind: null });
      expect(await svc.showFile('HEAD', path.join(dir, 'foo.md'))).toBe('foo');
    });

    it('[ac:ac-m28-isinsideworktree-falsz-poza-repo] isInsideWorktree is false outside any repository (also a missing dir), never a throw; true inside one', async () => {
      const svc = new GitService(dir, [dir]);
      expect(await svc.isInsideWorktree(dir)).toBe(false);
      expect(await svc.isInsideWorktree(path.join(dir, 'does-not-exist'))).toBe(false);
      await initRepo(dir);
      fs.mkdirSync(path.join(dir, 'sub'));
      expect(await svc.isInsideWorktree(dir)).toBe(true);
      expect(await svc.isInsideWorktree(path.join(dir, 'sub'))).toBe(true);
    });

    it('[section:mm4bidri] detect() needs the project dir itself inside a worktree, not only a root', async () => {
      const repo = path.join(dir, 'repo');
      await initRepo(repo);
      const project = path.join(dir, 'project');
      fs.mkdirSync(project);
      expect((await new GitService(project, [repo]).detect()).detected).toBe(false);
      expect((await new GitService(repo, [repo]).detect()).detected).toBe(true);
    });

    it('all return null (not throw) when no repo exists', async () => {
      fs.mkdirSync(dir, { recursive: true });
      writeConfigJson(dir, {});
      const svc = new GitService(dir, [dir]);

      expect(await svc.resolveReleaseCommit(path.join(dir, 'foo.json'))).toBeNull();
      expect(await svc.diffRefs('HEAD~1', 'HEAD', [dir])).toBeNull();
      expect(await svc.statusAheadBehind()).toBeNull();
      expect(await svc.showFile('HEAD', path.join(dir, 'foo.md'))).toBeNull();
    });
  });

  describe('with a real repo, git.enabled = true', () => {
    beforeEach(async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
    });

    it('resolveReleaseCommit returns the SHA that first added the file, null for an uncommitted file', async () => {
      const svc = new GitService(dir, [dir]);
      const releasesDir = path.join(dir, 'releases');
      fs.mkdirSync(releasesDir, { recursive: true });
      const filePath = path.join(releasesDir, 'v1.json');
      fs.writeFileSync(filePath, '{}');

      // Not committed yet.
      expect(await svc.resolveReleaseCommit(filePath)).toBeNull();

      await git(['add', '.'], dir);
      await git(['commit', '-m', 'add v1'], dir);
      const sha = await svc.resolveReleaseCommit(filePath);
      expect(sha).toMatch(/^[0-9a-f]{40}$/);

      const headSha = (await git(['rev-parse', 'HEAD'], dir)).trim();
      expect(sha).toBe(headSha);
    });

    it('resolveReleaseCommit returns null for a path outside the repo', async () => {
      const svc = new GitService(dir, [dir]);
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-outside-'));
      const outsideFile = path.join(outside, 'x.json');
      fs.writeFileSync(outsideFile, '{}');
      try {
        expect(await svc.resolveReleaseCommit(outsideFile)).toBeNull();
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it('diffRefs reports A/M across two commits scoped to given paths', async () => {
      const svc = new GitService(dir, [dir]);
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A v1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A v2');
      fs.writeFileSync(path.join(pagesDir, 'b.md'), '# B v1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'second'], dir);
      const shaB = (await git(['rev-parse', 'HEAD'], dir)).trim();

      const diff = await svc.diffRefs(shaA, shaB, [pagesDir]);
      expect(diff).not.toBeNull();
      const byPath = new Map(diff!.files.map((f) => [path.basename(f.path), f.status]));
      expect(byPath.get('a.md')).toBe('M');
      expect(byPath.get('b.md')).toBe('A');
    });

    it('diffRefs flattens a rename into delete(old) + create(new)', async () => {
      const svc = new GitService(dir, [dir]);
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      // Content long/distinctive enough for git's rename heuristic to detect it.
      const body = '# Renamed page\n' + 'lorem ipsum '.repeat(50);
      fs.writeFileSync(path.join(pagesDir, 'old-name.md'), body);
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      fs.renameSync(path.join(pagesDir, 'old-name.md'), path.join(pagesDir, 'new-name.md'));
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'rename'], dir);
      const shaB = (await git(['rev-parse', 'HEAD'], dir)).trim();

      const diff = await svc.diffRefs(shaA, shaB, [pagesDir]);
      expect(diff).not.toBeNull();
      const byName = new Map(diff!.files.map((f) => [path.basename(f.path), f.status]));
      expect(byName.get('old-name.md')).toBe('D');
      expect(byName.get('new-name.md')).toBe('A');
    });

    it('diffRefs surfaces a "T" type-change (file → symlink) as modified rather than dropping it', async () => {
      const svc = new GitService(dir, [dir]);
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const target = path.join(pagesDir, 'a.md');
      fs.writeFileSync(target, '# A');
      fs.writeFileSync(path.join(pagesDir, 'b.md'), '# B');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      fs.rmSync(target);
      fs.symlinkSync('b.md', target);
      await git(['add', '.'], dir);
      const status = (await git(['diff', '--cached', '--name-status'], dir)).trim();
      if (!status.startsWith('T\t')) {
        // Some git configs/platforms report a symlink type-change as D+A
        // instead of T — skip rather than assert a false failure on those.
        return;
      }
      await git(['commit', '-m', 'typechange'], dir);
      const shaB = (await git(['rev-parse', 'HEAD'], dir)).trim();

      const diff = await svc.diffRefs(shaA, shaB, [pagesDir]);
      expect(diff).not.toBeNull();
      const byName = new Map(diff!.files.map((f) => [path.basename(f.path), f.status]));
      expect(byName.get('a.md')).toBe('M');
    });

    it('showFile returns a file\'s content at a given commit, verbatim', async () => {
      const svc = new GitService(dir, [dir]);
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const filePath = path.join(pagesDir, 'a.md');
      fs.writeFileSync(filePath, '# A v1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      fs.writeFileSync(filePath, '# A v2');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'second'], dir);
      const shaB = (await git(['rev-parse', 'HEAD'], dir)).trim();

      expect(await svc.showFile(shaA, filePath)).toBe('# A v1');
      expect(await svc.showFile(shaB, filePath)).toBe('# A v2');
    });

    it('showFile accepts a precomputed detect() status to skip its own probe', async () => {
      const svc = new GitService(dir, [dir]);
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const filePath = path.join(pagesDir, 'a.md');
      fs.writeFileSync(filePath, '# A v1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      const precomputed = await svc.detect();
      expect(await svc.showFile(shaA, filePath, precomputed)).toBe('# A v1');
    });

    it('showFile returns null (not throw) for a path that did not exist at that commit', async () => {
      const svc = new GitService(dir, [dir]);
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      const newFile = path.join(pagesDir, 'b.md');
      fs.writeFileSync(newFile, '# B');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'second'], dir);

      expect(await svc.showFile(shaA, newFile)).toBeNull();
    });

    it('showFile returns null for a path outside the repo', async () => {
      const svc = new GitService(dir, [dir]);
      fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-outside-'));
      try {
        expect(await svc.showFile(shaA, path.join(outside, 'x.txt'))).toBeNull();
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it('statusAheadBehind returns branch/dirty with null ahead/behind when there is no upstream', async () => {
      const svc = new GitService(dir, [dir]);
      fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);

      const status = await svc.statusAheadBehind();
      expect(status).toEqual({ branch: 'main', isDirty: false, ahead: null, behind: null });
    });

    it('statusAheadBehind reports ahead count against a configured upstream', async () => {
      const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-bare-'));
      await pexec('git', ['init', '--bare', '-b', 'main', bareDir]);
      try {
        const svc = new GitService(dir, [dir]);
        fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'first'], dir);
        await git(['remote', 'add', 'origin', bareDir], dir);
        await git(['push', '-u', 'origin', 'main'], dir);

        // One more local commit not yet pushed ⇒ ahead by 1, behind 0.
        fs.writeFileSync(path.join(dir, 'y.txt'), 'y');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'second'], dir);

        const status = await svc.statusAheadBehind();
        expect(status).toEqual({ branch: 'main', isDirty: false, ahead: 1, behind: 0 });
      } finally {
        fs.rmSync(bareDir, { recursive: true, force: true });
      }
    });

    it('resolveReleaseCommit anchors to the FIRST add, not the most recent, when a file is deleted then re-created at the same path', async () => {
      const svc = new GitService(dir, [dir]);
      const releasesDir = path.join(dir, 'releases');
      fs.mkdirSync(releasesDir, { recursive: true });
      const filePath = path.join(releasesDir, 'v1.json');

      fs.writeFileSync(filePath, '{"n":1}');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first add'], dir);
      const firstAddSha = (await git(['rev-parse', 'HEAD'], dir)).trim();

      fs.rmSync(filePath);
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'delete'], dir);

      fs.writeFileSync(filePath, '{"n":2}');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 're-add'], dir);

      const resolved = await svc.resolveReleaseCommit(filePath);
      expect(resolved).toBe(firstAddSha);
    });

    it('diffRefs correctly reports status for a file with a non-ASCII (accented) filename', async () => {
      const svc = new GitService(dir, [dir]);
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      const accentedName = 'Wydajność.md';
      fs.writeFileSync(path.join(pagesDir, accentedName), '# v1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      fs.writeFileSync(path.join(pagesDir, accentedName), '# v2');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'second'], dir);
      const shaB = (await git(['rev-parse', 'HEAD'], dir)).trim();

      const diff = await svc.diffRefs(shaA, shaB, [pagesDir]);
      expect(diff).not.toBeNull();
      const byName = new Map(diff!.files.map((f) => [path.basename(f.path), f.status]));
      expect(byName.get(accentedName)).toBe('M');
      // No literal quote/backslash-escaped garbage path leaked through.
      expect(diff!.files.some((f) => f.path.includes('\\') || f.path.includes('"'))).toBe(false);
    });

    it('[section:m28aug01] statusAheadBehind on detached HEAD is not null (null only without a repo): branch null, nothing to compare ahead/behind against', async () => {
      const svc = new GitService(dir, [dir]);
      fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const sha = (await git(['rev-parse', 'HEAD'], dir)).trim();
      await git(['checkout', sha], dir);

      expect(await svc.statusAheadBehind()).toEqual({ branch: null, isDirty: false, ahead: null, behind: null });
    });
  });

  describe('commitOnRelease gating (2.1.111: a detected repository)', () => {
    it('[ac:ac-m28-commitonrelease-null-bez-repo] commitOnRelease returns null without a detected repository', async () => {
      fs.mkdirSync(dir, { recursive: true });
      writeConfigJson(dir, {});
      const svc = new GitService(dir, [dir]);
      const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
      expect(result).toBeNull();
    });

    it('commitOnRelease proceeds with a detected repository, a legacy git.enabled = false ignored', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: false });
      // detect()'s branch probe (`rev-parse --abbrev-ref HEAD`) fails on an
      // unborn branch (zero commits) — seed an initial commit first, same as
      // the other detect()-dependent tests above.
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      fs.writeFileSync(path.join(dir, 'x.txt'), 'x');
      const svc = new GitService(dir, [dir]);
      const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
      expect(result?.status).toBe('committed');
    });

    it('commitOnRelease stages briefsDir/patchesDir too, so they are actually committed once ensureGitignore un-gitignores them', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      // 2.1.8: fixed system-root dirs .claude4spec/briefs and .claude4spec/patches.
      fs.mkdirSync(path.join(dir, '.claude4spec', 'briefs'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude4spec', 'briefs', 'a.md'), '# brief');
      fs.mkdirSync(path.join(dir, '.claude4spec', 'patches'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude4spec', 'patches', 'a.md'), '# patch');

      const svc = new GitService(dir, [dir]);
      const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
      expect(result?.status).toBe('committed');

      const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
      expect(tracked).toContain('.claude4spec/briefs/a.md');
      expect(tracked).toContain('.claude4spec/patches/a.md');
    });

    it('[ac:ac-git-commit-przy-createrelease-obejmuje-w] 2.1.107: stages the dir of every root of a kind with `zapis = tak` — a page root whose config entry carries legacy `releasable: false` is still staged, plus all six writable system dirs (2.1.52: `skills` among them)', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true }, [
        { id: 'pages', name: 'Pages', dir: 'pages', builtin: true },
        { id: 'notes', name: 'Notes', dir: 'notes', builtin: false, releasable: false },
      ]);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# a');
      fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'notes', 'n.md'), '# n');
      for (const kind of ['plans', 'briefs', 'patches', 'skills', 'entities', 'releases']) {
        fs.mkdirSync(path.join(dir, '.claude4spec', kind), { recursive: true });
        fs.writeFileSync(path.join(dir, '.claude4spec', kind, 'f.md'), kind);
      }
      fs.writeFileSync(path.join(dir, '.claude4spec', 'entities', 'tags.json'), '[]');
      // Not under any root — must stay out of the release commit.
      fs.writeFileSync(path.join(dir, 'outside.txt'), 'x');

      const svc = new GitService(dir, [path.join(dir, 'pages'), path.join(dir, 'notes')]);
      const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
      expect(result?.status).toBe('committed');

      const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
      expect(tracked).toContain('pages/a.md');
      expect(tracked).toContain('notes/n.md');
      for (const kind of ['plans', 'briefs', 'patches', 'skills', 'entities', 'releases']) {
        expect(tracked).toContain(`.claude4spec/${kind}/f.md`);
      }
      expect(tracked).toContain('.claude4spec/entities/tags.json');
      expect(tracked).toContain('.claude4spec/config.json');
      expect(tracked).not.toContain('outside.txt');
    });

    it('[ac:ac-git-commit-przy-createrelease-obejmuje-w] 2.1.107: a root of a kind with `zapis = nie` stays out of the release commit; the writable roots and config.json are still committed', async () => {
      const plansFlags = KIND_DECLARATIONS.plans.flags as { zapis: boolean };
      const previous = plansFlags.zapis;
      plansFlags.zapis = false;
      try {
        await initRepo(dir);
        writeConfigJson(dir, { enabled: true }, [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }]);
        fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
        await git(['add', 'seed.txt'], dir);
        await git(['commit', '-m', 'seed'], dir);

        fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# a');
        for (const kind of ['plans', 'briefs']) {
          fs.mkdirSync(path.join(dir, '.claude4spec', kind), { recursive: true });
          fs.writeFileSync(path.join(dir, '.claude4spec', kind, 'f.md'), kind);
        }

        const svc = new GitService(dir, [path.join(dir, 'pages')]);
        const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
        expect(result?.status).toBe('committed');

        const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
        expect(tracked).toContain('pages/a.md');
        expect(tracked).toContain('.claude4spec/briefs/f.md');
        expect(tracked).toContain('.claude4spec/config.json');
        expect(tracked).not.toContain('.claude4spec/plans/f.md');
      } finally {
        plansFlags.zapis = previous;
      }
    });

    it('[ac:ac-git-commit-przy-createrelease-obejmuje-w] 2.1.121: the `sources` root (`zapis = nie`, `release` = tak) is in the staging set — its uncommitted files enter the release commit', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true }, [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }]);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', 'seed.txt'], dir);
      await git(['commit', '-m', 'seed'], dir);

      fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# a');
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src', 'code.ts'), 'export {};');

      const svc = new GitService(dir, [path.join(dir, 'pages')], undefined, null, null, {
        sourceRootDirs: [path.join(dir, 'src')],
      });
      const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
      expect(result?.status).toBe('committed');

      const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
      expect(tracked).toContain('pages/a.md');
      expect(tracked).toContain('src/code.ts');
      expect(tracked).toContain('.claude4spec/config.json');
    });

    it('2.1.8: a root whose dir resolves outside the repository is skipped with a warning; the rest is still committed', async () => {
      const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-ext-'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await initRepo(dir);
        fs.writeFileSync(path.join(extDir, 'e.md'), '# external');
        fs.symlinkSync(extDir, path.join(dir, 'ext'));
        writeConfigJson(dir, { enabled: true }, [
          { id: 'pages', name: 'Pages', dir: 'pages', builtin: true },
          { id: 'ext', name: 'External', dir: 'ext', builtin: false },
        ]);
        fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
        await git(['add', 'seed.txt'], dir);
        await git(['commit', '-m', 'seed'], dir);

        fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# a');

        const svc = new GitService(dir, [path.join(dir, 'pages'), path.join(dir, 'ext')]);
        const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
        expect(result?.status).toBe('committed');

        const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
        expect(tracked).toContain('pages/a.md');
        expect(tracked.some((t) => t.startsWith('ext'))).toBe(false);
        expect(warn.mock.calls.some((c) => String(c[0]).includes('outside the repository'))).toBe(true);
      } finally {
        warn.mockRestore();
        fs.rmSync(extDir, { recursive: true, force: true });
      }
    });
  });

  /** Install a pre-commit hook that always rejects — deterministically forces `git commit` to fail, independent of any ambient global git config (unlike unsetting user.name/email, which can silently fall back to it). */
  function installFailingPreCommitHook(repoDir: string): void {
    const hooksDir = path.join(repoDir, '.git', 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    const hookPath = path.join(hooksDir, 'pre-commit');
    fs.writeFileSync(hookPath, '#!/bin/sh\necho "rejected by test hook" >&2\nexit 1\n');
    fs.chmodSync(hookPath, 0o755);
  }

  describe('GitErrorRecovery (0.1.124)', () => {
    it('commit failure populates recovery with operation "commit-on-release", reason, gitStderr, and an intentPrompt', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      installFailingPreCommitHook(dir);
      fs.writeFileSync(path.join(dir, 'x.txt'), 'x');

      const svc = new GitService(dir, [dir]);
      const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
      expect(result?.status).toBe('error');
      expect(result?.recovery?.operation).toBe('commit-on-release');
      expect(result?.recovery?.reason).toBeTruthy();
      expect(result?.recovery?.gitStderr).toContain('rejected by test hook');
      expect(result?.recovery?.intentPrompt).toContain('committing the spec on release');
      expect(result?.recovery?.intentPrompt.toLowerCase()).toContain('--force');
    });

    it('push failure (no upstream) populates recovery with operation "push"', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      const svc = new GitService(dir, [dir]);
      const result = await svc.push();
      expect(result.status).toBe('error');
      expect(result.recovery?.operation).toBe('push');
      expect(result.recovery?.gitStderr).toBeTruthy();
    });
  });

  describe('isAncestorOfHead (0.1.124)', () => {
    it('returns false without a repository', async () => {
      fs.mkdirSync(dir, { recursive: true });
      writeConfigJson(dir, {});
      const svc = new GitService(dir, [dir]);
      expect(await svc.isAncestorOfHead('HEAD')).toBe(false);
    });

    it('returns true for a commit reachable from HEAD, false for one that is not', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const reachable = (await git(['rev-parse', 'HEAD'], dir)).trim();

      // A commit on an unrelated branch, never merged into main, is NOT an
      // ancestor of main's HEAD.
      await git(['checkout', '-b', 'side'], dir);
      fs.writeFileSync(path.join(dir, 'b.txt'), 'b');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'side commit'], dir);
      const unreachableFromMain = (await git(['rev-parse', 'HEAD'], dir)).trim();
      await git(['checkout', 'main'], dir);

      const svc = new GitService(dir, [dir]);
      expect(await svc.isAncestorOfHead(reachable)).toBe(true);
      expect(await svc.isAncestorOfHead(unreachableFromMain)).toBe(false);
    });
  });

  describe('diffRefToWorkingTree (0.1.124)', () => {
    it('reports uncommitted working-tree changes against a commit', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A v1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const shaA = (await git(['rev-parse', 'HEAD'], dir)).trim();

      // Uncommitted: a.md modified, b.md created — never committed.
      fs.writeFileSync(path.join(pagesDir, 'a.md'), '# A v2');
      fs.writeFileSync(path.join(pagesDir, 'b.md'), '# B v1');

      const svc = new GitService(dir, [dir]);
      const diff = await svc.diffRefToWorkingTree(shaA, [pagesDir]);
      expect(diff).not.toBeNull();
      const byPath = new Map(diff!.files.map((f) => [path.basename(f.path), f.status]));
      expect(byPath.get('a.md')).toBe('M');
      expect(byPath.get('b.md')).toBe('A');
    });

    it('returns null without a repository', async () => {
      fs.mkdirSync(dir, { recursive: true });
      writeConfigJson(dir, {});
      const svc = new GitService(dir, [dir]);
      expect(await svc.diffRefToWorkingTree('HEAD', [dir])).toBeNull();
    });
  });

  describe('listBranches (0.1.123)', () => {
    it('[ac:ac-get-api-git-branches-zwraca-current] a legacy git.enabled = false is ignored — a detected repository is the gate', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: false });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      const svc = new GitService(dir, [dir]);
      expect(await svc.listBranches()).toEqual({ current: 'main', branches: ['main'] });
    });

    it('returns {current: null, branches: []} when no repo exists', async () => {
      fs.mkdirSync(dir, { recursive: true });
      writeConfigJson(dir, {});
      const svc = new GitService(dir, [dir]);
      expect(await svc.listBranches()).toEqual({ current: null, branches: [] });
    });

    it('lists local branches with the correct current branch', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['checkout', '-b', 'feature'], dir);
      await git(['checkout', 'main'], dir);

      const svc = new GitService(dir, [dir]);
      const result = await svc.listBranches();
      expect(result.current).toBe('main');
      expect(result.branches.sort()).toEqual(['feature', 'main']);
    });

    it('is non-empty in detached HEAD, with current: null', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      const sha = (await git(['rev-parse', 'HEAD'], dir)).trim();
      await git(['checkout', sha], dir);

      const svc = new GitService(dir, [dir]);
      const result = await svc.listBranches();
      expect(result.current).toBeNull();
      // Branch names only — not git's `(HEAD detached at <sha>)` line.
      expect(result.branches).toEqual(['main']);
    });
  });

  describe('checkout (0.1.123)', () => {
    it('[ac:ac-checkout-przy-master-gate-off-conf] returns skipped when no repo exists', async () => {
      fs.mkdirSync(dir, { recursive: true });
      writeConfigJson(dir, {});
      const svc = new GitService(dir, [dir]);
      expect(await svc.checkout('main')).toEqual({ status: 'skipped', branch: null, message: null });
    });

    it('returns busy when an agent turn is in flight, before any git mutation', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['checkout', '-b', 'feature'], dir);
      await git(['checkout', 'main'], dir);

      const svc = new GitService(dir, [dir], () => true);
      const result = await svc.checkout('feature');
      expect(result.status).toBe('busy');
      expect(result.message).toMatch(/background task/i);
      // HEAD did not move.
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
    });

    it('returns dirty-blocked when a tracked file is modified (uncommitted)', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'v1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['checkout', '-b', 'feature'], dir);
      await git(['checkout', 'main'], dir);
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'v2 (uncommitted)');

      const svc = new GitService(dir, [dir]);
      const result = await svc.checkout('feature');
      expect(result.status).toBe('dirty-blocked');
      expect(result.message).toMatch(/commit or stash/i);
    });

    it('does NOT block on an untracked file alone (regression)', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['checkout', '-b', 'feature'], dir);
      await git(['checkout', 'main'], dir);
      fs.writeFileSync(path.join(dir, 'untracked.txt'), 'never added');

      const svc = new GitService(dir, [dir]);
      const result = await svc.checkout('feature');
      expect(result.status).toBe('switched');
      expect(result.branch).toBe('feature');
    });

    it('returns not-found for a nonexistent branch', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      const svc = new GitService(dir, [dir]);
      const result = await svc.checkout('does-not-exist');
      expect(result).toEqual({
        status: 'not-found',
        branch: null,
        message: 'Branch "does-not-exist" was not found.',
      });
    });

    it('switches HEAD on the happy path', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['checkout', '-b', 'feature'], dir);
      await git(['checkout', 'main'], dir);

      const svc = new GitService(dir, [dir]);
      const result = await svc.checkout('feature');
      expect(result).toEqual({ status: 'switched', branch: 'feature', message: null });
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('feature');
    });

    it('returns error (not dirty-blocked) when git refuses the checkout due to an untracked-file collision', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      // main: seed commit.
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      // feature: tracks x.txt with content A.
      await git(['checkout', '-b', 'feature'], dir);
      fs.writeFileSync(path.join(dir, 'x.txt'), 'content on feature');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'add x on feature'], dir);
      // Back on main: x.txt is untracked here, with DIFFERENT content — git
      // refuses to check out feature because it would overwrite it.
      await git(['checkout', 'main'], dir);
      fs.writeFileSync(path.join(dir, 'x.txt'), 'different untracked content on main');

      const svc = new GitService(dir, [dir]);
      const result = await svc.checkout('feature');
      expect(result.status).toBe('error');
      expect(result.message).toBeTruthy();
      // Still on main — the checkout never happened.
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
    });
  });

  describe('commitTarget (0.1.125)', () => {
    it('mode "named" commits onto an existing branch tip via temp index — HEAD/working tree/real index untouched', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['branch', 'release-target'], dir);
      const mainShaBefore = (await git(['rev-parse', 'main'], dir)).trim();

      writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' } });
      // Uncommitted "captured spec delta" on main — never staged to the real index.
      fs.writeFileSync(path.join(dir, 'new-spec.txt'), 'captured delta');

      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');
      expect(result.branch).toBe('release-target');

      // HEAD/current branch untouched.
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
      expect((await git(['rev-parse', 'main'], dir)).trim()).toBe(mainShaBefore);
      // Real index/working tree untouched — the new file is still untracked on main.
      const porcelain = (await git(['status', '--porcelain'], dir)).trim();
      expect(porcelain).toContain('?? new-spec.txt');
      // The new commit landed on release-target and contains the file.
      const tracked = (await git(['ls-tree', '-r', '--name-only', 'release-target'], dir)).split('\n');
      expect(tracked).toContain('new-spec.txt');
    });

    it('mode "named" returns nothing-to-commit when the tree is already identical to the target tip', async () => {
      await initRepo(dir);
      // Write + commit config.json itself, so it's already identical on both
      // branches — writing it AFTER the seed commit would introduce a real
      // (untracked config.json) diff and defeat the nothing-to-commit case.
      writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' } });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['branch', 'release-target'], dir);

      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('nothing-to-commit');
    });

    it('mode "named" returns branch-missing when the configured branch does not exist', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'does-not-exist' } });
      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('error');
      expect(result.recovery?.kind).toBe('branch-missing');
    });

    it('mode "new" grows the new branch from the BASE tip, never from HEAD, even when HEAD is elsewhere', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      const mainTip = (await git(['rev-parse', 'main'], dir)).trim();

      // HEAD moves to a divergent branch with its own extra commit.
      await git(['checkout', '-b', 'other'], dir);
      fs.writeFileSync(path.join(dir, 'other-only.txt'), 'other');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'other commit'], dir);

      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'new', template: 'release-{date}', base: 'main' },
      });
      fs.writeFileSync(path.join(dir, 'new-spec.txt'), 'captured delta');

      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');
      expect(result.branch).toBeTruthy();

      const parentSha = (await git(['rev-parse', `${result.branch}~1`], dir)).trim();
      expect(parentSha).toBe(mainTip);
      // HEAD is still on 'other' — never touched.
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('other');
    });

    it('mode "new" suffixes the rendered branch name on collision', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['branch', 'release-fixed'], dir);

      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'new', template: 'release-fixed', base: 'main' },
      });
      fs.writeFileSync(path.join(dir, 'new-spec.txt'), 'captured delta');

      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');
      expect(result.branch).toBe('release-fixed-2');
    });

    it('mode "new" returns base-missing when the explicit base branch does not exist', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'new', template: 'release-{date}', base: 'does-not-exist' },
      });
      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('error');
      expect(result.recovery?.kind).toBe('base-missing');
    });

    it('mode "new" with base: null returns base-missing in a repo with no commits at all', async () => {
      fs.mkdirSync(dir, { recursive: true });
      await pexec('git', ['init', '-b', 'main'], { cwd: dir });
      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'new', template: 'release-{date}', base: null },
      });
      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('error');
      expect(result.recovery?.kind).toBe('base-missing');
    });

    it('switchAfterRelease switches HEAD to the target branch on success', async () => {
      await initRepo(dir);
      // Write + commit config.json itself, so checkout doesn't have to adopt
      // it as a brand-new untracked file (see the nothing-to-commit test's
      // comment above for why that matters).
      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'named', branch: 'release-target' },
        switchAfterRelease: true,
      });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['branch', 'release-target'], dir);

      fs.writeFileSync(path.join(dir, 'new-spec.txt'), 'captured delta');

      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');
      expect(result.switched).toBe(true);
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('release-target');
    });

    it('switchAfterRelease reports switch-dirty (commit still durable) when an out-of-scope tracked file genuinely conflicts', async () => {
      // Narrow the page root to `pages/` only, so README.md (repo root)
      // is "outside spec" — the brief's switch-dirty scenario needs a
      // conflicting file that ISN'T part of what commitForRelease stages
      // (a staged file's target-branch content always matches the working
      // tree exactly right after the commit, so it can never itself produce
      // a real checkout conflict).
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'README.md'), 'orig');
      fs.writeFileSync(path.join(pagesDir, 'index.md'), 'page1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      await git(['checkout', '-b', 'release-target'], dir);
      fs.writeFileSync(path.join(dir, 'README.md'), 'target-version');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'readme on target'], dir);
      await git(['checkout', 'main'], dir);

      // Uncommitted, tracked, out-of-scope change that conflicts with BOTH
      // main's and release-target's committed README.md.
      fs.writeFileSync(path.join(dir, 'README.md'), 'dirty-version');
      // A genuine in-scope spec delta so the commit itself has something to do.
      fs.writeFileSync(path.join(pagesDir, 'index2.md'), 'page2');

      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'named', branch: 'release-target' },
        switchAfterRelease: true,
      }, [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }]);
      const svc = new GitService(dir, [pagesDir]);
      const result = await svc.commit({ name: 'v1', description: '' });

      expect(result.status).toBe('error');
      expect(result.branch).toBe('release-target');
      expect(result.recovery?.kind).toBe('switch-dirty');
      // Still on main — the switch never happened, but the commit is durable.
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
      const tracked = (await git(['ls-tree', '-r', '--name-only', 'release-target'], dir)).split('\n');
      expect(tracked).toContain('pages/index2.md');
    });

    it('[ac:ac-przy-switchafterrelease-off-z-commitem-n] switchAfterRelease=off with a commit to another branch: the release file and the spec text stay on disk, HEAD does not move, and resolveReleaseCommit — searching every ref outside refs/runs/* — finds the marker on the target branch', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['branch', 'release-target'], dir);
      const headBefore = (await git(['rev-parse', 'HEAD'], dir)).trim();

      // The release identity file and the spec text are written to disk
      // before the commit hook (M17 m17reldisk), then committed — for the
      // first time — onto release-target by the temp-index path; main
      // (current HEAD) never has the file in its history.
      const filePath = path.join(dir, '.claude4spec', 'releases', 'v1.json');
      const pagePath = path.join(dir, 'spec.md');
      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'named', branch: 'release-target' },
        switchAfterRelease: false,
      });
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, '{"name":"v1"}');
      fs.writeFileSync(pagePath, '# spec at v1');
      const svc = new GitService(dir, [dir]);
      const commitResult = await svc.commitOnRelease({ name: 'v1', description: 'd' });
      expect(commitResult?.status).toBe('committed');
      expect(commitResult?.branch).toBe('release-target');
      expect(commitResult?.switched ?? false).toBe(false); // `switched` is additive: absent = not switched

      // HEAD did not move (no ProjectContext reload is due) and the files the
      // SQLite cache derives from are still on disk, byte for byte — the
      // cache stays consistent with the disk.
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
      expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(headBefore);
      expect(fs.readFileSync(filePath, 'utf8')).toBe('{"name":"v1"}');
      expect(fs.readFileSync(pagePath, 'utf8')).toBe('# spec at v1');
      expect((await git(['log', '--diff-filter=A', '--format=%H', '--', filePath], dir)).trim()).toBe('');

      // The marker is the release-target commit that introduced the file.
      const targetTip = (await git(['rev-parse', 'release-target'], dir)).trim();
      expect(await svc.resolveReleaseCommit(filePath)).toBe(targetTip);
    });

    it('[section:sw1u84nn] push(branch) pushes an explicit non-current branch to ITS upstream, not the current HEAD', async () => {
      const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-bare-'));
      await pexec('git', ['init', '--bare', '-b', 'main', bareDir], {});
      try {
        await initRepo(dir);
        fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'seed'], dir);
        await git(['remote', 'add', 'origin', bareDir], dir);
        await git(['push', '-u', 'origin', 'main'], dir);
        await git(['branch', 'other'], dir);
        await git(['push', '-u', 'origin', 'other'], dir);
        // `other` moves ahead of its upstream; `main` (HEAD) does too.
        await git(['checkout', '-q', 'other'], dir);
        fs.writeFileSync(path.join(dir, 'other.txt'), 'other');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'on other'], dir);
        await git(['checkout', '-q', 'main'], dir);
        fs.writeFileSync(path.join(dir, 'main.txt'), 'main');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'on main'], dir);
        const remoteMainBefore = (await git(['rev-parse', 'main'], bareDir)).trim();

        writeConfigJson(dir, { enabled: true });
        const svc = new GitService(dir, [dir]);
        const result = await svc.push('other');
        expect(result.status).toBe('pushed');
        expect(result.branch).toBe('other');

        expect((await git(['rev-parse', 'other'], bareDir)).trim()).toBe((await git(['rev-parse', 'other'], dir)).trim());
        expect((await git(['rev-parse', 'main'], bareDir)).trim()).toBe(remoteMainBefore);
      } finally {
        fs.rmSync(bareDir, { recursive: true, force: true });
      }
    });

    it('[section:sw1u84nn] push(branch) of a branch without an upstream is an error — nothing is pushed to any remote', async () => {
      const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-bare-'));
      await pexec('git', ['init', '--bare', '-b', 'main', bareDir], {});
      try {
        await initRepo(dir);
        fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'seed'], dir);
        await git(['remote', 'add', 'origin', bareDir], dir);
        await git(['push', '-u', 'origin', 'main'], dir);
        await git(['branch', 'other'], dir);

        writeConfigJson(dir, { enabled: true });
        const result = await new GitService(dir, [dir]).push('other');
        expect(result.status).toBe('error');
        expect(result.message).toContain("'other' has no upstream");
        expect(result.recovery?.operation).toBe('push');
        const remoteBranches = (await pexec('git', ['branch', '--format=%(refname:short)'], { cwd: bareDir })).stdout;
        expect(remoteBranches).not.toContain('other');
      } finally {
        fs.rmSync(bareDir, { recursive: true, force: true });
      }
    });

    it('mode "named" preserves content unique to the target branch that current HEAD never had (code review regression)', async () => {
      // Narrow the page root to `sub/` so `sub/fileA.txt` (present on the
      // target branch's own history, absent from current HEAD's) is
      // in-scope, and the bug (naively `git add`-ing from a target-tip-seeded
      // index silently stages a deletion for anything tracked-there-but-
      // missing-on-disk) would otherwise delete it.
      const subDir = path.join(dir, 'sub');
      fs.mkdirSync(subDir, { recursive: true });
      await initRepo(dir);
      fs.writeFileSync(path.join(subDir, 'fileA.txt'), 'a');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed with fileA'], dir);
      await git(['branch', 'release-target'], dir);

      // On CURRENT branch (main), fileA.txt is removed — it never existed
      // as far as main's own history is concerned going forward.
      fs.rmSync(path.join(subDir, 'fileA.txt'));
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'remove fileA on main'], dir);

      writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' } }, [
        { id: 'pages', name: 'Pages', dir: 'sub', builtin: true },
      ]);
      fs.writeFileSync(path.join(subDir, 'fileB.txt'), 'b');

      const svc = new GitService(dir, [subDir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');

      const tracked = (await git(['ls-tree', '-r', '--name-only', 'release-target'], dir)).split('\n');
      expect(tracked).toContain('sub/fileA.txt'); // preserved — unrelated to this release
      expect(tracked).toContain('sub/fileB.txt'); // the actual release delta
    });

    it.each([
      ['named', { mode: 'named', branch: 'release-target' }],
      ['new', { mode: 'new', template: 'release/{release_slug}', base: 'release-target' }],
    ] as const)(
      '[ac:ac-plik-usuniety-z-drzewa-roboczego-prze] mode "%s": a file deleted from the working tree before the release is absent from the marker tree',
      async (_mode, commitTarget) => {
        const subDir = path.join(dir, 'sub');
        fs.mkdirSync(subDir, { recursive: true });
        await initRepo(dir);
        fs.writeFileSync(path.join(subDir, 'gone.md'), 'to be removed');
        fs.writeFileSync(path.join(subDir, 'kept.md'), 'kept');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'seed'], dir);
        await git(['branch', 'release-target'], dir);

        writeConfigJson(dir, { enabled: true, commitTarget }, [
          { id: 'pages', name: 'Pages', dir: 'sub', builtin: true },
        ]);
        // The user removes a tracked page in the working tree (not staged).
        fs.rmSync(path.join(subDir, 'gone.md'));
        fs.writeFileSync(path.join(subDir, 'new.md'), 'release delta');

        const svc = new GitService(dir, [subDir]);
        const result = await svc.commit({ name: 'v1', description: '' });
        expect(result.status).toBe('committed');

        const tracked = (await git(['ls-tree', '-r', '--name-only', result.branch!], dir)).split('\n');
        expect(tracked).not.toContain('sub/gone.md');
        expect(tracked).toContain('sub/kept.md');
        expect(tracked).toContain('sub/new.md');
        // HEAD still tracks the file; the deletion stays an unstaged working-tree change.
        expect((await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n')).toContain('sub/gone.md');
        expect((await git(['diff', '--cached', '--name-only'], dir)).trim()).toBe('');
      },
    );

    it.each([
      ['named', { mode: 'named', branch: 'release-target' }],
      ['new', { mode: 'new', template: 'release/{release_slug}', base: 'release-target' }],
    ] as const)(
      '[ac:ac-plik-obecny-tylko-na-galezi-docelowej] mode "%s": a file present only on the target branch and untracked in HEAD stays in the marker tree',
      async (_mode, commitTarget) => {
        const subDir = path.join(dir, 'sub');
        fs.mkdirSync(subDir, { recursive: true });
        await initRepo(dir);
        fs.writeFileSync(path.join(subDir, 'base.md'), 'base');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'seed'], dir);

        // The target branch gains a file the current branch never had
        // (e.g. a release file from another machine).
        await git(['checkout', '-b', 'release-target'], dir);
        fs.writeFileSync(path.join(subDir, 'target-only.md'), 'from elsewhere');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'target-only file'], dir);
        await git(['checkout', 'main'], dir);
        expect(fs.existsSync(path.join(subDir, 'target-only.md'))).toBe(false);

        writeConfigJson(dir, { enabled: true, commitTarget }, [
          { id: 'pages', name: 'Pages', dir: 'sub', builtin: true },
        ]);
        fs.writeFileSync(path.join(subDir, 'new.md'), 'release delta');

        const svc = new GitService(dir, [subDir]);
        const result = await svc.commit({ name: 'v1', description: '' });
        expect(result.status).toBe('committed');

        const tracked = (await git(['ls-tree', '-r', '--name-only', result.branch!], dir)).split('\n');
        expect(tracked).toContain('sub/target-only.md');
        expect(tracked).toContain('sub/base.md');
        expect(tracked).toContain('sub/new.md');
      },
    );

    it('[ac:ac-w-trybie-config-git-committarget-mode-n] mode "named" commits onto the existing branch tip via a temp index, leaving the working tree, HEAD and the real index untouched — also with a working-tree deletion', async () => {
      const subDir = path.join(dir, 'sub');
      fs.mkdirSync(subDir, { recursive: true });
      await initRepo(dir);
      fs.writeFileSync(path.join(subDir, 'gone.md'), 'to be removed');
      fs.writeFileSync(path.join(subDir, 'edited.md'), 'v0');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['branch', 'release-target'], dir);
      const targetTipBefore = (await git(['rev-parse', 'release-target'], dir)).trim();
      const headBefore = (await git(['rev-parse', 'HEAD'], dir)).trim();

      writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' } }, [
        { id: 'pages', name: 'Pages', dir: 'sub', builtin: true },
      ]);
      fs.rmSync(path.join(subDir, 'gone.md'));
      fs.writeFileSync(path.join(subDir, 'edited.md'), 'v1');
      fs.writeFileSync(path.join(subDir, 'new.md'), 'release delta');
      const statusBefore = await git(['status', '--porcelain', '--untracked-files=all'], dir);
      const indexBefore = await git(['ls-files', '--stage'], dir);

      const svc = new GitService(dir, [subDir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');
      expect(result.branch).toBe('release-target');
      expect(result.switched ?? false).toBe(false);

      // The commit sits on the existing branch tip.
      expect((await git(['rev-parse', 'release-target~1'], dir)).trim()).toBe(targetTipBefore);
      // HEAD, the real index and the working tree are untouched.
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
      expect((await git(['rev-parse', 'HEAD'], dir)).trim()).toBe(headBefore);
      expect(await git(['ls-files', '--stage'], dir)).toBe(indexBefore);
      expect(await git(['status', '--porcelain', '--untracked-files=all'], dir)).toBe(statusBefore);
      expect(fs.existsSync(path.join(subDir, 'gone.md'))).toBe(false);
      expect(fs.readFileSync(path.join(subDir, 'edited.md'), 'utf8')).toBe('v1');
      expect(fs.readFileSync(path.join(subDir, 'new.md'), 'utf8')).toBe('release delta');
    });

    it('mode "named" targeting the CURRENTLY CHECKED-OUT branch commits via the real index, leaving git status clean (code review regression)', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'main' } });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      fs.writeFileSync(path.join(dir, 'new-spec.txt'), 'captured delta');
      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');
      expect(result.branch).toBe('main');

      const porcelain = (await git(['status', '--porcelain'], dir)).trim();
      expect(porcelain).toBe(''); // clean — not the "staged-deletion + untracked" corruption
      expect((await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n')).toContain('new-spec.txt');
    });

    it('commitOnRelease commits on detached HEAD when mode is "named" (branch-independent by design; code review regression)', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['branch', 'release-target'], dir);
      const sha = (await git(['rev-parse', 'HEAD'], dir)).trim();
      await git(['checkout', sha], dir); // detached HEAD

      writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' } });
      fs.writeFileSync(path.join(dir, 'new-spec.txt'), 'captured delta');

      const svc = new GitService(dir, [dir]);
      const result = await svc.commitOnRelease({ name: 'v1', description: '' });
      expect(result?.status).toBe('committed');
      expect(result?.branch).toBe('release-target');
    });

    it('commitOnRelease still returns null on detached HEAD when mode is "current" (unchanged default behavior)', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      const sha = (await git(['rev-parse', 'HEAD'], dir)).trim();
      await git(['checkout', sha], dir); // detached HEAD

      writeConfigJson(dir, { enabled: true });
      const svc = new GitService(dir, [dir]);
      const result = await svc.commitOnRelease({ name: 'v1', description: '' });
      expect(result).toBeNull();
    });

    it('push(branch) pushes an explicit branch even on detached HEAD (code review regression)', async () => {
      const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-bare-'));
      await pexec('git', ['init', '--bare', '-b', 'main', bareDir], {});
      try {
        await initRepo(dir);
        fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'seed'], dir);
        await git(['remote', 'add', 'origin', bareDir], dir);
        await git(['push', '-u', 'origin', 'main'], dir);
        await git(['branch', 'other'], dir);
        await git(['push', '-u', 'origin', 'other'], dir);
        await git(['checkout', '-q', 'other'], dir);
        fs.writeFileSync(path.join(dir, 'other.txt'), 'other');
        await git(['add', '.'], dir);
        await git(['commit', '-m', 'on other'], dir);
        const sha = (await git(['rev-parse', 'HEAD'], dir)).trim();
        await git(['checkout', sha], dir); // detached HEAD

        writeConfigJson(dir, { enabled: true });
        const svc = new GitService(dir, [dir]);
        const result = await svc.push('other');
        expect(result.status).toBe('pushed');
        expect(result.branch).toBe('other');
      } finally {
        fs.rmSync(bareDir, { recursive: true, force: true });
      }
    });

    it('push() with no explicit branch still returns skipped on detached HEAD (unchanged default behavior)', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      const sha = (await git(['rev-parse', 'HEAD'], dir)).trim();
      await git(['checkout', sha], dir);

      writeConfigJson(dir, { enabled: true });
      const svc = new GitService(dir, [dir]);
      const result = await svc.push();
      expect(result).toEqual({ status: 'skipped', message: 'detached HEAD' });
    });

    it('switchAfterRelease rolls back the real-index staging when the switch fails (code review regression)', async () => {
      const pagesDir = path.join(dir, 'pages');
      fs.mkdirSync(pagesDir, { recursive: true });
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'README.md'), 'orig');
      fs.writeFileSync(path.join(pagesDir, 'index.md'), 'page1');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      await git(['checkout', '-b', 'release-target'], dir);
      fs.writeFileSync(path.join(dir, 'README.md'), 'target-version');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'readme on target'], dir);
      await git(['checkout', 'main'], dir);

      fs.writeFileSync(path.join(dir, 'README.md'), 'dirty-version');
      fs.writeFileSync(path.join(pagesDir, 'index2.md'), 'page2');

      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'named', branch: 'release-target' },
        switchAfterRelease: true,
      }, [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }]);
      const svc = new GitService(dir, [pagesDir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('error');
      expect(result.recovery?.kind).toBe('switch-dirty');

      // The real index must NOT be left holding pages/index2.md staged on
      // main — that would be invisible to the caller and would land inside
      // whatever main's NEXT unrelated commit happens to be.
      const staged = (await git(['diff', '--cached', '--name-only'], dir)).trim();
      expect(staged).toBe('');
    });

    it('switchAfterCommit refuses to switch while an agent turn is in flight (code review regression)', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      await git(['branch', 'release-target'], dir);

      writeConfigJson(dir, {
        enabled: true,
        commitTarget: { mode: 'named', branch: 'release-target' },
        switchAfterRelease: true,
      });
      fs.writeFileSync(path.join(dir, 'new-spec.txt'), 'captured delta');

      const svc = new GitService(dir, [dir], () => true); // always busy
      const result = await svc.commit({ name: 'v1', description: '' });
      // The commit itself still succeeds — only the switch is refused.
      expect(result.status).toBe('error');
      expect(result.recovery?.kind).toBe('switch-failed');
      expect(result.branch).toBe('release-target');
      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
      const tracked = (await git(['ls-tree', '-r', '--name-only', 'release-target'], dir)).split('\n');
      expect(tracked).toContain('new-spec.txt');
    });
  });

  /**
   * 2.1.46 (M28 eu1rffp6 / aqys9dje / m28aug01): HEAD's history first, then
   * every ref outside the shadow namespace `refs/runs/*`; the oldest add wins.
   * A marker present only in a shadow ref resolves to `null`.
   */
  describe('resolveReleaseCommit search order (2.1.46)', () => {
    let dir2: string;
    beforeEach(() => {
      dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-svc-2-'));
    });
    afterEach(() => {
      fs.rmSync(dir2, { recursive: true, force: true });
    });

    const rev = async (ref: string): Promise<string> => (await git(['rev-parse', ref], dir2)).trim();

    /** Repo with a seed commit on main and git.enabled; config.json stays untracked. */
    async function seedRepo(): Promise<GitService> {
      await initRepo(dir2);
      fs.writeFileSync(path.join(dir2, 'seed.txt'), 'seed');
      await git(['add', 'seed.txt'], dir2);
      await git(['commit', '-m', 'seed'], dir2);
      writeConfigJson(dir2, { enabled: true });
      return new GitService(dir2, [dir2]);
    }

    let markerDay = 0;
    /**
     * Commit `v1.json` on a throw-away branch off main and return its sha; back
     * on main afterwards. Each call is dated one day after the previous one, so
     * "oldest add" does not hinge on commits made within the same second.
     */
    async function addMarkerOffMain(content: string): Promise<string> {
      markerDay += 1;
      const date = `2020-01-${String(markerDay).padStart(2, '0')}T12:00:00Z`;
      await git(['checkout', '-q', '-b', 'tmp-marker', 'main'], dir2);
      fs.writeFileSync(path.join(dir2, 'v1.json'), content);
      await git(['add', 'v1.json'], dir2);
      await pexec('git', ['commit', '-q', '-m', `marker ${content}`], {
        cwd: dir2,
        env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
      const sha = await rev('HEAD');
      await git(['checkout', '-q', 'main'], dir2);
      await git(['branch', '-q', '-D', 'tmp-marker'], dir2);
      return sha;
    }

    it('[ac:ac-resolvereleasecommit-uzywa-git-log-all] searches HEAD history first: a marker reachable from HEAD wins over an older add of the same path on another branch', async () => {
      const svc = await seedRepo();
      const filePath = path.join(dir2, 'v1.json');
      // Older add, reachable only from `other`.
      const olderOnOther = await addMarkerOffMain('{"on":"other"}');
      await git(['branch', 'other', olderOnOther], dir2);
      // Newer add on main (HEAD).
      fs.writeFileSync(filePath, '{"on":"main"}');
      await git(['add', 'v1.json'], dir2);
      await git(['commit', '-q', '-m', 'marker on main'], dir2);
      const onHead = await rev('HEAD');

      expect(await svc.resolveReleaseCommit(filePath)).toBe(onHead);
      expect(onHead).not.toBe(olderOnOther);
    });

    it('[ac:ac-resolvereleasecommit-uzywa-git-log-all] a marker outside HEAD history is found on another branch regardless of the current one; among the hits the oldest add wins', async () => {
      const svc = await seedRepo();
      const filePath = path.join(dir2, 'v1.json');
      const oldest = await addMarkerOffMain('{"n":1}');
      await git(['branch', 'release-a', oldest], dir2);
      const newer = await addMarkerOffMain('{"n":2}');
      await git(['branch', 'release-b', newer], dir2);
      fs.writeFileSync(filePath, '{"n":1}'); // on disk, uncommitted on main

      expect((await git(['log', '--diff-filter=A', '--format=%H', '--', filePath], dir2)).trim()).toBe('');
      expect(await svc.resolveReleaseCommit(filePath)).toBe(oldest);
      // On release-b the file is in HEAD's history, so that add is the answer.
      fs.rmSync(filePath);
      await git(['checkout', '-q', 'release-b'], dir2);
      expect(await svc.resolveReleaseCommit(filePath)).toBe(newer);
      // From a third, unrelated current branch the widened search answers again.
      await git(['checkout', '-q', '-b', 'unrelated', 'main'], dir2);
      fs.writeFileSync(filePath, '{"n":1}');
      expect(await svc.resolveReleaseCommit(filePath)).toBe(oldest);
    });

    it('[ac:ac-resolvereleasecommit-uzywa-git-log-all] refs/runs/* are excluded: a marker only in a shadow ref resolves to null, and an older shadow add never beats a branch add', async () => {
      const svc = await seedRepo();
      const filePath = path.join(dir2, 'v1.json');
      const inShadow = await addMarkerOffMain('{"shadow":true}');
      await git(['update-ref', 'refs/runs/alice/1', inShadow], dir2);
      fs.writeFileSync(filePath, '{"local":true}'); // on disk, uncommitted on main

      // An unrestricted all-refs search would see it; the marker search must not.
      expect((await git(['log', '--all', '--diff-filter=A', '--format=%H', '--', filePath], dir2)).trim()).toBe(inShadow);
      expect(await svc.resolveReleaseCommit(filePath)).toBeNull();

      // A later add on a regular branch is the marker, even though the shadow add is older.
      const onBranch = await addMarkerOffMain('{"branch":true}');
      await git(['branch', 'release-target', onBranch], dir2);
      fs.writeFileSync(filePath, '{"local":true}');
      expect(await svc.resolveReleaseCommit(filePath)).toBe(onBranch);
    });
  });
});

/**
 * 2.1.14 (M28 eu1rffp6 / aqys9dje / yn1oesly / sw1u84nn / rslvdfbr) — the gated
 * entries (`commitOnRelease`, `pushOnRelease`) vs the executions (`commit`, `push`):
 * only an entry answers `null` (gate not met); `skipped` comes from an execution.
 * `named`/`new` never read HEAD, so they commit on detached
 * HEAD and end in a target error (not `null`) in a repository with no commits.
 * One message for every mode: `{name}\n\n{description}`, no `Release ` prefix.
 */
describe('GitService — gated entry vs execution (2.1.14)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-214-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function seed(repo: string): Promise<void> {
    await initRepo(repo);
    fs.writeFileSync(path.join(repo, 'seed.txt'), 'seed');
    await git(['add', '.'], repo);
    await git(['commit', '-m', 'seed'], repo);
  }

  async function sha(ref: string, repo = dir): Promise<string> {
    return (await git(['rev-parse', ref], repo)).trim();
  }

  async function branchExists(name: string, repo = dir): Promise<boolean> {
    return pexec('git', ['rev-parse', '--verify', `refs/heads/${name}`], { cwd: repo })
      .then(() => true)
      .catch(() => false);
  }

  async function detachHead(repo = dir): Promise<string> {
    const head = await sha('HEAD', repo);
    await git(['checkout', head], repo);
    return head;
  }

  it.each([
    ['current', {}],
    ['named', { mode: 'named', branch: 'release-target' }],
    ['new', { mode: 'new', template: 'release/{release_slug}', base: 'main' }],
  ])(
    '[ac:ac-commit-release-u-ma-komunikat-name-pu] mode %s: the release commit message is `{name}` + blank line + `{description}`, without a `Release ` prefix',
    async (_mode, commitTarget) => {
      await seed(dir);
      await git(['branch', 'release-target'], dir);
      writeConfigJson(dir, { enabled: true, commitTarget });
      fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

      const svc = new GitService(dir, [dir]);
      const result = await svc.commitOnRelease({ name: 'v1', description: 'first cut' });
      expect(result?.status).toBe('committed');

      const ref = result?.branch ?? 'HEAD';
      const message = (await git(['log', '-1', '--format=%B', ref], dir)).trim();
      expect(message).toBe('v1\n\nfirst cut');
      expect(message.startsWith('Release ')).toBe(false);
    },
  );

  it('[ac:ac-przy-committarget-named-bez-branch-al] named without `branch` (or new without `template`) on detached HEAD → commitOnRelease returns { status: skipped, message: detached HEAD }', async () => {
    await seed(dir);
    await detachHead();
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const svc = new GitService(dir, [dir]);

    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: null } });
    expect(await svc.commitOnRelease({ name: 'v1', description: 'd' })).toEqual({
      status: 'skipped',
      message: 'detached HEAD',
    });

    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'new', template: null, base: 'main' } });
    expect(await svc.commitOnRelease({ name: 'v1', description: 'd' })).toEqual({
      status: 'skipped',
      message: 'detached HEAD',
    });
  });

  it('[ac:ac-w-swiezym-repo-bez-commitow-commitonr] in a fresh repository with no commits commitOnRelease in mode `named` returns status error with recovery.kind branch-missing', async () => {
    await initRepo(dir); // no commits: HEAD is unborn
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'main' } });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# first');

    const result = await new GitService(dir, [dir]).commitOnRelease({ name: 'v1', description: 'd' });
    expect(result).not.toBeNull();
    expect(result?.status).toBe('error');
    expect(result?.recovery?.kind).toBe('branch-missing');
    expect(await branchExists('main')).toBe(false);
  });

  it('[ac:ac-w-swiezym-repo-bez-commitow-commitonr-2] in a fresh repository with no commits commitOnRelease in mode `new` returns status error with recovery.kind base-missing', async () => {
    await initRepo(dir);
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'new', template: 'release/{release_slug}', base: null } });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# first');

    const result = await new GitService(dir, [dir]).commitOnRelease({ name: 'v1', description: 'd' });
    expect(result).not.toBeNull();
    expect(result?.status).toBe('error');
    expect(result?.recovery?.kind).toBe('base-missing');
    expect(await branchExists('release/v1')).toBe(false);
  });

  it('[ac:ac-w-trybie-committarget-named-przy-deta] in mode `named` on detached HEAD commitOnRelease commits onto the tip of the target branch', async () => {
    await seed(dir);
    await git(['branch', 'release-target'], dir);
    const tipBefore = await sha('release-target');
    const head = await detachHead();
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' } });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

    const result = await new GitService(dir, [dir]).commitOnRelease({ name: 'v1', description: 'd' });
    expect(result?.status).toBe('committed');
    expect(result?.branch).toBe('release-target');
    expect(await sha('release-target~1')).toBe(tipBefore);
    expect((await git(['ls-tree', '-r', '--name-only', 'release-target'], dir)).split('\n')).toContain('spec.md');
    // HEAD stays detached where it was.
    expect(await sha('HEAD')).toBe(head);
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('HEAD');
  });

  it('[ac:ac-commitforrelease-przed-git-add-kan] commitOnRelease canonicalizes staging targets (realpath per root): a cwd/root reached through a symlink commits without "outside repository"; a root resolving outside the repo is skipped, not fatal', async () => {
    const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-link-'));
    const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-ext-'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await seed(dir);
      fs.writeFileSync(path.join(extDir, 'e.md'), '# external');
      fs.symlinkSync(extDir, path.join(dir, 'ext'));
      writeConfigJson(dir, { enabled: true }, [
        { id: 'pages', name: 'Pages', dir: 'pages', builtin: true },
        { id: 'ext', name: 'External', dir: 'ext', builtin: false },
      ]);
      fs.mkdirSync(path.join(dir, 'pages'));
      fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# a');
      // The project is opened through a symlink to the repository.
      const link = path.join(linkParent, 'project');
      fs.symlinkSync(dir, link);

      const svc = new GitService(link, [path.join(link, 'pages'), path.join(link, 'ext')]);
      const result = await svc.commitOnRelease({ name: 'v1', description: 'd' });
      expect(result?.status).toBe('committed');
      expect(result?.message ?? '').not.toMatch(/outside repository/);

      const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
      expect(tracked).toContain('pages/a.md');
      expect(tracked).toContain('.claude4spec/config.json');
      expect(tracked.some((t) => t.startsWith('ext'))).toBe(false);
      expect(warn.mock.calls.some((c) => String(c[0]).includes('outside the repository'))).toBe(true);
    } finally {
      warn.mockRestore();
      fs.rmSync(linkParent, { recursive: true, force: true });
      fs.rmSync(extDir, { recursive: true, force: true });
    }
  });

  it('[ac:ac-commitforrelease-staguje-tez-releasesdir] commitOnRelease stages the releases root <slug>.json next to the other registry roots and config.json — the file lands in the commit as its anchor', async () => {
    await seed(dir);
    writeConfigJson(dir, { enabled: true }, [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }]);
    fs.mkdirSync(path.join(dir, 'pages'));
    fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# a');
    const releaseFile = path.join(dir, '.claude4spec', 'releases', 'v1.json');
    fs.mkdirSync(path.dirname(releaseFile), { recursive: true });
    fs.writeFileSync(releaseFile, '{"name":"v1"}');

    const svc = new GitService(dir, [path.join(dir, 'pages')]);
    const result = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(result?.status).toBe('committed');

    const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
    expect(tracked).toContain('.claude4spec/releases/v1.json');
    expect(tracked).toContain('pages/a.md');
    expect(tracked).toContain('.claude4spec/config.json');
    // The release commit is the anchor resolved from the file's history.
    expect(await svc.resolveReleaseCommit(releaseFile)).toBe(await sha('HEAD'));
  });

  it('[ac:ac-gdy-git-add-niczego-nie-wniosl-commi] when `git add` brings nothing, commitOnRelease returns exactly { status: nothing-to-commit } — no message, no recovery', async () => {
    await initRepo(dir);
    writeConfigJson(dir, { enabled: true });
    fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'seed'], dir); // config.json included: nothing left to stage
    const headBefore = await sha('HEAD');

    const result = await new GitService(dir, [dir]).commitOnRelease({ name: 'v1', description: 'd' });
    expect(result).toEqual({ status: 'nothing-to-commit' });
    expect(await sha('HEAD')).toBe(headBefore);
  });

  it('[ac:ac-gdy-wyrenderowana-nazwa-nowego-brancha] mode `new`: a rendered name colliding with existing branches gets the next free numeric suffix (-2, -3, …) — a fresh branch', async () => {
    await seed(dir);
    await git(['branch', 'release/v1'], dir);
    await git(['branch', 'release/v1-2'], dir);
    const takenTip = await sha('release/v1');
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'new', template: 'release/{release_slug}', base: 'main' } });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

    const result = await new GitService(dir, [dir]).commitOnRelease({ name: 'v1', description: 'd' });
    expect(result?.status).toBe('committed');
    expect(result?.branch).toBe('release/v1-3');
    expect(await branchExists('release/v1-3')).toBe(true);
    // The colliding branches are left as they were.
    expect(await sha('release/v1')).toBe(takenTip);
    expect(await sha('release/v1-2')).toBe(takenTip);
  });

  it('[ac:ac-w-trybie-config-git-committarget-mode-n] mode `named`: commitOnRelease commits the spec deltas onto the existing branch tip via a temp index (commit-tree -p <tip> + update-ref) — working tree, HEAD and the real index untouched', async () => {
    await seed(dir);
    await git(['branch', 'release-target'], dir);
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' } });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const tipBefore = await sha('release-target');
    const headBefore = await sha('HEAD');
    const indexBefore = await git(['ls-files', '--stage'], dir);
    const porcelainBefore = await git(['status', '--porcelain'], dir);

    const result = await new GitService(dir, [dir]).commitOnRelease({ name: 'v1', description: 'd' });
    expect(result?.status).toBe('committed');
    expect(result?.branch).toBe('release-target');

    // The branch fast-forwarded by exactly one commit whose parent is the old tip.
    expect(await sha('release-target~1')).toBe(tipBefore);
    expect((await git(['ls-tree', '-r', '--name-only', 'release-target'], dir)).split('\n')).toContain('spec.md');
    // HEAD, the real index and the working tree are as they were.
    expect(await sha('HEAD')).toBe(headBefore);
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
    expect(await git(['ls-files', '--stage'], dir)).toBe(indexBefore);
    expect(await git(['status', '--porcelain'], dir)).toBe(porcelainBefore);
    expect(fs.readFileSync(path.join(dir, 'spec.md'), 'utf8')).toBe('# delta');
  });

  it('[ac:ac-w-trybie-named-new-gdy-tree-po-stage-je] mode named/new: when the staged tree equals the target tip tree, commitOnRelease returns nothing-to-commit — no empty commit, no new branch', async () => {
    await initRepo(dir);
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' } });
    fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'seed'], dir);
    await git(['branch', 'release-target'], dir);
    const tip = await sha('release-target');
    const svc = new GitService(dir, [dir]);

    expect(await svc.commitOnRelease({ name: 'v1', description: 'd' })).toEqual({ status: 'nothing-to-commit' });
    expect(await sha('release-target')).toBe(tip);

    // Same for `new`: rewrite config.json identically to what is committed, then switch the mode in a commit.
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'new', template: 'release/{release_slug}', base: 'main' } });
    await git(['commit', '-am', 'mode new'], dir);
    const mainTip = await sha('main');
    expect(await svc.commitOnRelease({ name: 'v1', description: 'd' })).toEqual({ status: 'nothing-to-commit' });
    expect(await branchExists('release/v1')).toBe(false);
    expect(await sha('main')).toBe(mainTip);
  });

  it('[ac:ac-w-trybie-new-commitforrelease-tworzy-n] mode `new`: commitOnRelease creates the release branch from the base tip (explicit base, or the private default-branch resolution when base is null) via commit-tree -p <base-tip> + update-ref, named from the rendered template', async () => {
    await seed(dir);
    const mainTip = await sha('main');
    // HEAD elsewhere, with its own commit — the new branch must not grow from it.
    await git(['checkout', '-b', 'work'], dir);
    fs.writeFileSync(path.join(dir, 'work-only.txt'), 'w');
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'work'], dir);
    const workTip = await sha('work');
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const svc = new GitService(dir, [dir]);

    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'new', template: 'release/{release_slug}', base: 'main' } });
    const explicit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(explicit?.status).toBe('committed');
    expect(explicit?.branch).toBe('release/v1');
    expect(await sha('release/v1~1')).toBe(mainTip);
    expect((await git(['ls-tree', '-r', '--name-only', 'release/v1'], dir)).split('\n')).toContain('spec.md');

    // base: null → the default branch is resolved privately (local `main` here).
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'new', template: 'auto/{release_slug}', base: null } });
    const auto = await svc.commitOnRelease({ name: 'v2', description: 'd' });
    expect(auto?.status).toBe('committed');
    expect(auto?.branch).toBe('auto/v2');
    expect(await sha('auto/v2~1')).toBe(mainTip);

    // HEAD never moved.
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('work');
    expect(await sha('work')).toBe(workTip);
    // resolveDefaultBranch is private — outside the public GitService surface (checked by the type checker).
    const callsPrivate = (): unknown =>
      // @ts-expect-error resolveDefaultBranch is a private method of GitService
      svc.resolveDefaultBranch(dir);
    expect(typeof callsPrivate).toBe('function');
  });
});

/**
 * 2.1.46 (M28 eu1rffp6 / dadc3w49, tech-stack row Git) — the shadow layer of
 * the git service against a real temporary repository: `listShadows`,
 * `resolveShadow` (its `baseSha` is the merge-base), `mergeTree` (trial merge), `showFile` on a
 * tree, `isAncestorOfHead` and `diffRefs` with a tree on the right side. Every
 * one of them is read-only: the repository state (refs, HEAD, index, working
 * tree, merge state) is the same before and after.
 */
describe('GitService — 2.1.46 shadow layer', () => {
  let dir: string;
  let n = 0;

  async function commit(files: Record<string, string>, message: string): Promise<string> {
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
      await git(['add', '--', rel], dir);
    }
    await git(['commit', '-q', '-m', message], dir);
    return (await git(['rev-parse', 'HEAD'], dir)).trim();
  }

  /** A `refs/runs/<id>` ref: one commit with `files` on top of `from`; HEAD stays on `main`. */
  async function shadow(id: string, from: string, files: Record<string, string>, subject = `shadow ${id}`): Promise<string> {
    const tmp = `tmp-shadow-${++n}`;
    await git(['checkout', '-q', '-b', tmp, from], dir);
    const tip = await commit(files, subject);
    await git(['update-ref', `refs/runs/${id}`, tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    return tip;
  }

  /** The repository as a value — read without optional locks, the index read first. */
  async function repoState(): Promise<Record<string, unknown>> {
    const index = fs.readFileSync(path.join(dir, '.git', 'index')).toString('base64');
    return {
      index,
      head: (await git(['rev-parse', 'HEAD'], dir)).trim(),
      symbolicHead: (await git(['symbolic-ref', '-q', 'HEAD'], dir)).trim(),
      refs: await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
      status: await git(['--no-optional-locks', 'status', '--porcelain'], dir),
      files: Object.fromEntries(
        ['spec.md', 'other.md'].map((f) => [f, fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null]),
      ),
      mergeInProgress: fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')),
    };
  }

  let first: string;
  let second: string;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-shadow-'));
    await initRepo(dir);
    writeConfigJson(dir, { enabled: true });
    first = await commit({ 'spec.md': '# spec v1\n', 'other.md': '# other v1\n' }, 'first');
    second = await commit({ 'other.md': '# other v2 (main)\n' }, 'second');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[entity:tech-stack#Git] the trial merge needs git ≥ 2.38 — 2.38 and newer are supported, older is reported unsupported (version injected, not read from the host)', async () => {
    expect(supportsTrialMerge('git version 2.38.0')).toBe(true);
    expect(supportsTrialMerge('git version 2.39.3 (Apple Git-145)')).toBe(true);
    expect(supportsTrialMerge('git version 2.50.1')).toBe(true);
    expect(supportsTrialMerge('git version 3.0.0')).toBe(true);
    expect(supportsTrialMerge('git version 2.37.9')).toBe(false);
    expect(supportsTrialMerge('git version 1.9.5')).toBe(false);
    expect(supportsTrialMerge('not a version')).toBe(false);

    const tip = await shadow('run-1/spec', first, { 'spec.md': '# spec (shadow)\n' });
    const svc = new GitService(dir, [dir]);
    const version = vi.spyOn(GitService.prototype as unknown as { gitVersion(): Promise<string | null> }, 'gitVersion');

    version.mockResolvedValue('git version 2.37.1');
    expect(await svc.mergeTree(second, tip)).toEqual({ status: 'unsupported' });

    version.mockResolvedValue('git version 2.38.0');
    const supported = await svc.mergeTree(second, tip);
    expect(supported?.status).toBe('clean');
  });

  it('[section:eu1rffp6] mergeTree: a clean trial merge returns the result tree; showFile reads it; diffRefs takes it as the right side — all read-only', async () => {
    const tip = await shadow('run-1/spec', first, { 'spec.md': '# spec (shadow)\n' });
    const svc = new GitService(dir, [dir]);
    const before = await repoState();

    const merged = await svc.mergeTree(second, tip);
    expect(merged?.status).toBe('clean');
    const tree = merged?.status === 'clean' ? merged.tree : '';
    expect(tree).toMatch(/^[0-9a-f]{40}$/);
    expect((await git(['cat-file', '-t', tree], dir)).trim()).toBe('tree');

    expect(await svc.showFile(tree, path.join(dir, 'spec.md'))).toBe('# spec (shadow)\n');
    expect(await svc.showFile(tree, path.join(dir, 'other.md'))).toBe('# other v2 (main)\n');
    expect(await svc.showFile(tree, path.join(dir, 'missing.md'))).toBeNull();

    const diff = await svc.diffRefs(second, tree, [dir]);
    expect(diff?.files).toEqual([{ path: path.join(fs.realpathSync(dir), 'spec.md'), status: 'M' }]);

    expect(await repoState()).toEqual(before);
  });

  it('[section:eu1rffp6] [section:ng0h4t5o] mergeTree: a conflicting trial merge returns the conflicted files { path, kind, versions } — no bare list of paths — and leaves no merge state behind', async () => {
    const tip = await shadow('run-2/spec', first, { 'other.md': '# other (shadow)\n' });
    const svc = new GitService(dir, [dir]);
    const before = await repoState();

    const blob = async (rev: string) => (await git(['rev-parse', `${rev}:other.md`], dir)).trim();
    const merged = await svc.mergeTree(second, tip);
    expect(merged).toEqual({
      status: 'conflicts',
      files: [{ path: 'other.md', kind: 'content', versions: { base: await blob(first), ours: await blob(second), theirs: await blob(tip) } }],
    });
    expect(merged).not.toHaveProperty('paths');
    expect(await svc.mergeTree(second, 'not-a-ref')).toEqual({ status: 'error' });

    expect(await repoState()).toEqual(before);
  });

  it('[section:ng0h4t5o] mergeTree classifies each conflicted file from the structured conflict types — content (add/add too), modify-delete, rename, binary — and a missing stage is a missing field of versions', async () => {
    const base = await commit(
      { 'gone.md': '# gone v1\n', 'moved.md': '# moved\n', 'pic.bin': '\u0000\u0001base' },
      'base of the kinds',
    );
    const tmp = 'tmp-kinds';
    await git(['checkout', '-q', '-b', tmp, base], dir);
    await git(['rm', '-q', 'gone.md'], dir);
    await git(['mv', 'moved.md', 'renamed.md'], dir);
    const tip = await commit({ 'both.md': '# both (shadow)\n', 'pic.bin': '\u0000\u0002shadow' }, 'shadow of the kinds');
    await git(['update-ref', 'refs/runs/run-k/spec', tip], dir);
    await git(['checkout', '-q', 'main'], dir);
    await git(['branch', '-q', '-D', tmp], dir);
    await git(['rm', '-q', 'moved.md'], dir);
    const ours = await commit({ 'both.md': '# both (main)\n', 'gone.md': '# gone v2\n', 'pic.bin': '\u0000\u0003main' }, 'main of the kinds');

    const svc = new GitService(dir, [dir]);
    const before = await repoState();
    const merged = await svc.mergeTree(ours, tip);
    expect(merged?.status).toBe('conflicts');
    const files = merged?.status === 'conflicts' ? merged.files : [];
    const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
    const sha = async (rev: string, p: string) => (await git(['rev-parse', `${rev}:${p}`], dir)).trim();

    expect(Object.keys(byPath).sort()).toEqual(['both.md', 'gone.md', 'pic.bin', 'renamed.md']);
    // add/add: a content conflict with no base stage.
    expect(byPath['both.md']).toEqual({ path: 'both.md', kind: 'content', versions: { ours: await sha(ours, 'both.md'), theirs: await sha(tip, 'both.md') } });
    // modify/delete: the shadow deleted it — no theirs stage.
    expect(byPath['gone.md']).toEqual({ path: 'gone.md', kind: 'modify-delete', versions: { base: await sha(base, 'gone.md'), ours: await sha(ours, 'gone.md') } });
    // rename/delete: renamed in the shadow, deleted on the master — no ours stage.
    expect(byPath['renamed.md']).toEqual({ path: 'renamed.md', kind: 'rename', versions: { base: await sha(base, 'moved.md'), theirs: await sha(tip, 'renamed.md') } });
    expect(byPath['pic.bin']).toEqual({
      path: 'pic.bin',
      kind: 'binary',
      versions: { base: await sha(base, 'pic.bin'), ours: await sha(ours, 'pic.bin'), theirs: await sha(tip, 'pic.bin') },
    });
    expect(await repoState()).toEqual(before);
  });

  it('[section:ng0h4t5o] showFile takes a file\'s object SHA without a path — the versions of a mergeTree conflict read back as their content; a non-blob or unknown SHA → null', async () => {
    const tip = await shadow('run-2/spec', first, { 'other.md': '# other (shadow)\n' });
    const svc = new GitService(dir, [dir]);
    const merged = await svc.mergeTree(second, tip);
    const versions = merged?.status === 'conflicts' ? merged.files[0]!.versions : {};

    expect(await svc.showFile(versions.base!)).toBe('# other v1\n');
    expect(await svc.showFile(versions.ours!)).toBe('# other v2 (main)\n');
    expect(await svc.showFile(versions.theirs!)).toBe('# other (shadow)\n');
    expect(await svc.showFile(second)).toBeNull();
    expect(await svc.showFile('0'.repeat(40))).toBeNull();
    // only a bare object id reaches git — not a revision expression, not an option
    expect(await svc.showFile(`${tip}:other.md`)).toBeNull();
    expect(await svc.showFile('HEAD:other.md')).toBeNull();
    expect(await svc.showFile('--batch')).toBeNull();
    // The path form is unchanged.
    expect(await svc.showFile(tip, path.join(dir, 'other.md'))).toBe('# other (shadow)\n');
  });

  it('[ac:ac-probne-scalenie-nie-zmienia-refow] the trial merge changes no ref — every ref, HEAD and its symbolic target are the same after a clean and after a conflicting trial merge', async () => {
    const clean = await shadow('run-1/spec', first, { 'spec.md': '# spec (shadow)\n' });
    const conflicting = await shadow('run-2/spec', first, { 'other.md': '# other (shadow)\n' });
    const svc = new GitService(dir, [dir]);
    const refs = async () => ({
      all: await git(['for-each-ref', '--format=%(refname) %(objectname)'], dir),
      head: (await git(['rev-parse', 'HEAD'], dir)).trim(),
      symbolicHead: (await git(['symbolic-ref', '-q', 'HEAD'], dir)).trim(),
      mergeHead: fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')),
    });
    const before = await refs();
    expect(before.all).toContain('refs/runs/run-1/spec');

    expect((await svc.mergeTree(second, clean))?.status).toBe('clean');
    expect(await refs()).toEqual(before);
    expect((await svc.mergeTree(second, conflicting))?.status).toBe('conflicts');
    expect(await refs()).toEqual(before);
  });

  it('[section:ng0h4t5o] parseMergeTreeConflicts: content wins among several conflicts of one file, else the first conflict\'s kind; an unrecognised type is other; informational types are ignored; no tree OID → null', () => {
    const t = 'a'.repeat(40);
    const o = (c: string) => c.repeat(40);
    const out = [
      t,
      `100644 ${o('1')} 1\tx.md`,
      `100644 ${o('2')} 2\tx.md`,
      `100644 ${o('3')} 3\tx.md`,
      `100644 ${o('4')} 2\ty.md`,
      `100644 ${o('5')} 3\tz.md`,
      '',
      '1', 'x.md', 'CONFLICT (modify/delete)', 'msg',
      '1', 'x.md', 'Auto-merging', 'Auto-merging x.md',
      '1', 'x.md', 'CONFLICT (contents)', 'msg',
      '2', 'y.md', 'z.md', 'CONFLICT (rename/rename)', 'msg',
      '1', 'y.md', 'CONFLICT (contents)', 'msg',
      '1', 'z.md', 'CONFLICT (something new)', 'msg',
      '',
    ].join('\0');
    expect(parseMergeTreeConflicts(out)).toEqual([
      { path: 'x.md', kind: 'content', versions: { base: o('1'), ours: o('2'), theirs: o('3') } },
      { path: 'y.md', kind: 'content', versions: { ours: o('4') } },
      { path: 'z.md', kind: 'rename', versions: { theirs: o('5') } },
    ]);
    const unknown = [t, `100644 ${o('6')} 2\tq.md`, '', '1', 'q.md', 'CONFLICT (file/directory)', 'msg', ''].join('\0');
    expect(parseMergeTreeConflicts(unknown)).toEqual([{ path: 'q.md', kind: 'other', versions: { ours: o('6') } }]);
    expect(parseMergeTreeConflicts('fatal: not a valid object name\n')).toBeNull();
  });

  it('[section:1v6myis5] unmergedIndexFiles: the real merge\'s unmerged entries in the trial-merge shape — both sides → content, one side beside a base → modify-delete', () => {
    const o = (c: string) => c.repeat(40);
    const out = [
      `100644 ${o('1')} 1\ta.md`,
      `100644 ${o('2')} 2\ta.md`,
      `100644 ${o('3')} 3\ta.md`,
      `100644 ${o('4')} 1\tb.md`,
      `100644 ${o('5')} 2\tb.md`,
      '',
    ].join('\0');
    expect(unmergedIndexFiles(out)).toEqual([
      { path: 'a.md', kind: 'content', versions: { base: o('1'), ours: o('2'), theirs: o('3') } },
      { path: 'b.md', kind: 'modify-delete', versions: { base: o('4'), ours: o('5') } },
    ]);
  });

  it('[section:eu1rffp6] [review:rev-0002] isAncestorOfHead / resolveShadow (its baseSha = merge-base) answer from the commit graph — read-only', async () => {
    const tip = await shadow('run-1/spec', first, { 'spec.md': '# spec (shadow)\n' });
    const onHead = await shadow('on-head', second, { 'spec.md': '# spec (on head)\n' });
    await git(['update-ref', 'refs/runs/contained', first], dir);
    await git(['checkout', '-q', '--orphan', 'unrelated'], dir);
    await git(['rm', '-q', '-rf', '--cached', '.'], dir);
    fs.writeFileSync(path.join(dir, 'lonely.md'), '# lonely\n');
    await git(['add', 'lonely.md'], dir);
    await git(['commit', '-q', '-m', 'unrelated root'], dir);
    const unrelated = (await git(['rev-parse', 'HEAD'], dir)).trim();
    await git(['update-ref', 'refs/runs/unrelated', unrelated], dir);
    fs.rmSync(path.join(dir, 'lonely.md'));
    await git(['checkout', '-q', '-f', 'main'], dir);
    await git(['branch', '-q', '-D', 'unrelated'], dir);

    const svc = new GitService(dir, [dir]);
    const before = await repoState();

    expect(await svc.isAncestorOfHead(first)).toBe(true);
    expect(await svc.isAncestorOfHead(tip)).toBe(false);

    // The merge-base answer: the commit the shadow branched from.
    expect(await svc.resolveShadow('run-1/spec')).toEqual({ id: 'run-1/spec', tipSha: tip, baseSha: first, masterAhead: 1, headSha: second });
    expect(await svc.resolveShadow('on-head')).toEqual({ id: 'on-head', tipSha: onHead, baseSha: second, masterAhead: 0, headSha: second });
    expect(await svc.resolveShadow('contained')).toBeNull(); // already an ancestor of HEAD
    expect(await svc.resolveShadow('unrelated')).toBeNull(); // no common ancestor
    expect(await svc.resolveShadow('missing')).toBeNull();

    expect(await repoState()).toEqual(before);
  });

  it('[section:dadc3w49] listShadows keeps only refs/runs/* refs that share an ancestor with HEAD, are not its ancestors and change a release-flag root (not the releases root) — read-only, no lock', async () => {
    const listed = await shadow('run-1/spec', first, { 'spec.md': '# spec (shadow)\n' }, 'Shadow turn 1');
    await git(['update-ref', 'refs/runs/contained', first], dir);
    await shadow('releases-only', first, { '.claude4spec/releases/v9.json': '{}\n' });
    await git(['update-ref', 'refs/heads/not-a-shadow', listed], dir);

    const svc = new GitService(dir, [dir]);
    const before = await repoState();
    const shadows = await svc.listShadows();
    expect(shadows).toEqual([
      {
        id: 'run-1/spec',
        tipSha: listed,
        tipCommittedAt: (await git(['log', '-1', '--format=%cI', listed], dir)).trim(),
        tipSubject: 'Shadow turn 1',
      },
    ]);
    expect(Object.keys(shadows![0]!).sort()).toEqual(['id', 'tipCommittedAt', 'tipSha', 'tipSubject']);
    expect(await repoState()).toEqual(before);
  });

  type GitRunner = { git(args: string[], dir: string, ...rest: unknown[]): Promise<{ stdout: string; stderr: string }> };

  it('[review:rev-0001] listShadows checks at most SHADOW_SCAN_CONCURRENCY shadows at once, and ancestors of HEAD cost no per-ref subprocess', async () => {
    const tip = await shadow('run-1/spec', first, { 'spec.md': '# spec (shadow)\n' });
    const ids = ['run-1/spec'];
    for (let i = 0; i < 11; i++) {
      const id = `extra-${String(i).padStart(2, '0')}`;
      await git(['update-ref', `refs/runs/${id}`, tip], dir);
      ids.push(id);
    }
    for (let i = 0; i < 5; i++) await git(['update-ref', `refs/runs/contained-${i}`, first], dir);

    const proto = GitService.prototype as unknown as GitRunner;
    const original = proto.git;
    let inFlight = 0;
    let peak = 0;
    let mergeBases = 0;
    vi.spyOn(proto, 'git').mockImplementation(async function (this: unknown, ...args: Parameters<GitRunner['git']>) {
      const perRef = args[0][0] === 'merge-base' || args[0][0] === 'diff';
      if (args[0][0] === 'merge-base') mergeBases++;
      if (perRef) peak = Math.max(peak, ++inFlight);
      try {
        return await original.apply(this, args);
      } finally {
        if (perRef) inFlight--;
      }
    });

    const svc = new GitService(dir, [dir]);
    const before = await repoState();
    const shadows = await svc.listShadows();
    expect(shadows?.map((s) => s.id).sort()).toEqual([...ids].sort());
    expect(peak).toBeLessThanOrEqual(SHADOW_SCAN_CONCURRENCY);
    expect(peak).toBeGreaterThan(1); // still parallel, only bounded
    expect(mergeBases).toBe(ids.length); // the five contained refs were dropped by for-each-ref --no-merged
    expect(await repoState()).toEqual(before);
  });

  it('[review:rev-0001] [review:rev-0002] a failed git command is told apart from "no common ancestor" — logged as a failure, never as a missing ancestor', async () => {
    const listed = await shadow('run-1/spec', first, { 'spec.md': '# spec (shadow)\n' });
    const mbBroken = await shadow('mb-broken', first, { 'spec.md': '# spec (mb)\n' });
    const diffBroken = await shadow('diff-broken', first, { 'spec.md': '# spec (diff)\n' });
    await git(['checkout', '-q', '--orphan', 'unrelated'], dir);
    await git(['rm', '-q', '-rf', '--cached', '.'], dir);
    fs.writeFileSync(path.join(dir, 'lonely.md'), '# lonely\n');
    await git(['add', 'lonely.md'], dir);
    await git(['commit', '-q', '-m', 'unrelated root'], dir);
    await git(['update-ref', 'refs/runs/unrelated', (await git(['rev-parse', 'HEAD'], dir)).trim()], dir);
    fs.rmSync(path.join(dir, 'lonely.md'));
    await git(['checkout', '-q', '-f', 'main'], dir);
    await git(['branch', '-q', '-D', 'unrelated'], dir);

    const proto = GitService.prototype as unknown as GitRunner;
    const original = proto.git;
    const spawnFailure = (): Error => Object.assign(new Error('spawn git EAGAIN'), { code: 'EAGAIN' });
    vi.spyOn(proto, 'git').mockImplementation(async function (this: unknown, ...args: Parameters<GitRunner['git']>) {
      const [argv] = args;
      if (argv[0] === 'merge-base' && argv.includes(mbBroken)) throw spawnFailure();
      if (argv[0] === 'diff' && argv.includes(diffBroken)) throw spawnFailure();
      return original.apply(this, args);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const warned = (): string[] => warn.mock.calls.map((c) => c.map(String).join(' '));

    const svc = new GitService(dir, [dir]);
    expect((await svc.listShadows())?.map((s) => s.id)).toEqual(['run-1/spec']);
    const lines = warned();
    expect(lines.some((l) => l.includes('mb-broken') && l.includes('merge-base failed') && l.includes('EAGAIN'))).toBe(true);
    expect(lines.some((l) => l.includes('mb-broken') && l.includes('no common ancestor'))).toBe(false);
    expect(lines.some((l) => l.includes('diff-broken') && l.includes('diff failed') && l.includes('EAGAIN'))).toBe(true);
    expect(lines.some((l) => l.includes('unrelated') && l.includes('no common ancestor'))).toBe(true);

    warn.mockClear();
    expect(await svc.resolveShadow('mb-broken')).toBeNull(); // never throws
    expect(warned().some((l) => l.includes('mb-broken') && l.includes('merge-base failed') && l.includes('EAGAIN'))).toBe(true);
    expect(await svc.resolveShadow('run-1/spec')).toMatchObject({ tipSha: listed, baseSha: first });
  });

  it('[review:rev-0002] resolveShadow names a ref exactly — a revision suffix never resolves to a commit that is not a shadow tip', async () => {
    const inner = await shadow('tmp-inner', first, { 'spec.md': '# spec (shadow 1)\n' });
    const tip = await shadow('run-1/spec', inner, { 'spec.md': '# spec (shadow 2)\n' });
    await git(['update-ref', '-d', 'refs/runs/tmp-inner'], dir);
    await git(['update-ref', 'refs/runs/run-1/spec-sibling', tip], dir);

    const svc = new GitService(dir, [dir]);
    const before = await repoState();
    expect(await svc.resolveShadow('run-1/spec')).toEqual({ id: 'run-1/spec', tipSha: tip, baseSha: first, masterAhead: 1, headSha: second });
    // `run-1/spec~1` / `^` would name `inner` — not the tip of any shadow ref.
    for (const id of ['run-1/spec~1', 'run-1/spec^', 'run-1/spec^1', 'run-1/spec^{commit}', 'run-1/spec@{0}', 'run-1/spec@{1}', 'run-1', 'run-1/*', 'run-1/spec*', '', '../heads/main', inner]) {
      expect(await svc.resolveShadow(id)).toBeNull();
    }
    expect(await repoState()).toEqual(before);
  });

  it('[section:ng0h4t5o] [section:dadc3w49] [entity:git-shadows-response] resolveShadow of a superseded shadow carries supersededBy (the terminal shadows of the list); a non-superseded one does not — read-only', async () => {
    const grand = await shadow('grand/work', first, { 'spec.md': '# spec (grandparent)\n' });
    const parent = await shadow('parent/work', grand, { 'spec.md': '# spec (parent)\n' });
    const child = await shadow('child/work', parent, { 'spec.md': '# spec (child)\n' });
    // Same tip as `child/work`: neither supersedes the other (2.1.69 dadc3w49) — both are terminal.
    await git(['update-ref', 'refs/runs/twin/work', child], dir);
    const svc = new GitService(dir, [dir]);
    const before = await repoState();

    const withSupersession = { supersession: true } as const;
    expect(await svc.resolveShadow('grand/work', undefined, withSupersession)).toEqual({
      id: 'grand/work',
      tipSha: grand,
      baseSha: first,
      masterAhead: 1,
      headSha: second,
      supersededBy: ['child/work', 'twin/work'],
    });
    expect((await svc.resolveShadow('parent/work', undefined, withSupersession))?.supersededBy).toEqual(['child/work', 'twin/work']);
    expect(await svc.resolveShadow('child/work', undefined, withSupersession)).toEqual({ id: 'child/work', tipSha: child, baseSha: first, masterAhead: 1, headSha: second });
    expect(await svc.resolveShadow('twin/work', undefined, withSupersession)).not.toHaveProperty('supersededBy');

    // The list answers the same, from the same graph.
    const listed = Object.fromEntries((await svc.listShadows())!.map((s) => [s.id, s.supersededBy]));
    expect(listed).toEqual({
      'child/work': undefined,
      'grand/work': ['child/work', 'twin/work'],
      'parent/work': ['child/work', 'twin/work'],
      'twin/work': undefined,
    });
    expect(await repoState()).toEqual(before);
  });

  it('[section:r1eeccsx] [entity:shadow-diff-response] resolveShadow with `rejectSet: true` gives a shadow without supersededBy its reject set (itself, then every listed shadow whose supersededBy is it alone) and a superseded one none — read-only', async () => {
    const grand = await shadow('grand/work', first, { 'spec.md': '# spec (grandparent)\n' });
    const parent = await shadow('parent/work', grand, { 'spec.md': '# spec (parent)\n' });
    const child = await shadow('child/work', parent, { 'spec.md': '# spec (child)\n' });
    const svc = new GitService(dir, [dir]);
    const before = await repoState();
    const withRejectSet = { rejectSet: true } as const;

    expect(await svc.resolveShadow('child/work', undefined, withRejectSet)).toEqual({
      id: 'child/work',
      tipSha: child,
      baseSha: first,
      masterAhead: 1,
      headSha: second,
      rejectSet: [
        { id: 'child/work', tipSha: child },
        { id: 'grand/work', tipSha: grand },
        { id: 'parent/work', tipSha: parent },
      ],
    });
    const superseded = await svc.resolveShadow('parent/work', undefined, withRejectSet);
    expect(superseded?.supersededBy).toEqual(['child/work']);
    expect(superseded).not.toHaveProperty('rejectSet');
    // Without the option the answer is unchanged — no rejectSet.
    expect(await svc.resolveShadow('child/work', undefined, { supersession: true })).not.toHaveProperty('rejectSet');

    // A second end of the chain (a twin of the child's tip) keeps the ancestors out.
    await git(['update-ref', 'refs/runs/twin/work', child], dir);
    expect((await svc.resolveShadow('child/work', undefined, withRejectSet))?.rejectSet).toEqual([{ id: 'child/work', tipSha: child }]);
    await git(['update-ref', '-d', 'refs/runs/twin/work'], dir);
    expect(await repoState()).toEqual(before);
  });

  it('[ac:ac-dwa-cienie-o-tym-samym-tipie-sa-oba-c] [section:dadc3w49] two shadows with the same tip are both terminal shadows — neither supersedes the other, and a shadow below them is superseded by both', async () => {
    const tip = await shadow('one/work', first, { 'spec.md': '# spec (same tip)\n' });
    await git(['update-ref', 'refs/runs/two/work', tip], dir);
    const svc = new GitService(dir, [dir]);
    const before = await repoState();

    // Alone on the list (read-only): both listed, neither carries supersededBy.
    const alone = (await svc.listShadows())!;
    expect(alone.map((s) => s.id).sort()).toEqual(['one/work', 'two/work']);
    for (const s of alone) {
      expect(s.tipSha, s.id).toBe(tip);
      expect(s, s.id).not.toHaveProperty('supersededBy');
    }
    for (const id of ['one/work', 'two/work']) {
      expect(await svc.resolveShadow(id, undefined, { supersession: true }), id).toEqual({ id, tipSha: tip, baseSha: first, masterAhead: 1, headSha: second });
    }
    expect(await repoState()).toEqual(before);

    // With an older shadow whose tip is their ancestor: both are its terminal shadows, and still not superseded themselves.
    const older = await shadow('older/work', first, { 'spec.md': '# spec (older)\n' });
    const top = await shadow('three/work', older, { 'spec.md': '# spec (same tip, again)\n' });
    await git(['update-ref', 'refs/runs/four/work', top], dir);
    const listed = Object.fromEntries((await svc.listShadows())!.map((s) => [s.id, s.supersededBy]));
    expect(listed).toEqual({
      'four/work': undefined,
      'older/work': ['four/work', 'three/work'],
      'one/work': undefined,
      'three/work': undefined,
      'two/work': undefined,
    });
    expect((await svc.resolveShadow('older/work', undefined, { supersession: true }))?.supersededBy).toEqual(['four/work', 'three/work']);
    expect(await svc.resolveShadow('three/work', undefined, { supersession: true })).not.toHaveProperty('supersededBy');
    expect(await svc.resolveShadow('four/work', undefined, { supersession: true })).not.toHaveProperty('supersededBy');
  });

  /** Brute-force oracle: the supersession rule of dadc3w49 by one `--is-ancestor` per ordered pair of distinct tips. */
  async function supersessionOracle(shadows: { id: string; tipSha: string }[]): Promise<Record<string, string[] | undefined>> {
    const isAncestor = async (a: string, b: string): Promise<boolean> =>
      a !== b && (await git(['merge-base', '--is-ancestor', a, b], dir).then(() => true, () => false));
    const below = new Map<string, string[]>();
    for (const a of shadows) {
      const over: string[] = [];
      for (const b of shadows) if (await isAncestor(a.tipSha, b.tipSha)) over.push(b.tipSha);
      below.set(a.id, over);
    }
    const out: Record<string, string[] | undefined> = {};
    for (const a of shadows) {
      const over = below.get(a.id)!;
      const ids = shadows.filter((o) => over.includes(o.tipSha) && below.get(o.id)!.length === 0).map((o) => o.id);
      out[a.id] = ids.length > 0 ? ids : undefined;
    }
    return out;
  }

  it('[review:rev-0001] [section:dadc3w49] [entity:git-shadows-response] supersession on a chain and a fork takes about n+1 git calls (one merge-base --independent, one for-each-ref --contains per non-terminal tip, no pairwise --is-ancestor) and gives the same supersededBy as the pairwise rule', async () => {
    // Chain: a1 → a2 → a3.
    const a1 = await shadow('chain-1/work', first, { 'spec.md': '# spec (chain 1)\n' });
    const a2 = await shadow('chain-2/work', a1, { 'spec.md': '# spec (chain 2)\n' });
    await shadow('chain-3/work', a2, { 'spec.md': '# spec (chain 3)\n' });
    // Fork: f0 with two children f1, f2; f1 has a twin (same tip, 2.1.69 dadc3w49).
    const f0 = await shadow('fork-0/work', first, { 'spec.md': '# spec (fork 0)\n' });
    const f1 = await shadow('fork-1/work', f0, { 'spec.md': '# spec (fork 1)\n' });
    await shadow('fork-2/work', f0, { 'spec.md': '# spec (fork 2)\n' });
    await git(['update-ref', 'refs/runs/fork-1-twin/work', f1], dir);
    // A lone shadow, related to none of them.
    await shadow('lone/work', first, { 'spec.md': '# spec (lone)\n' });

    const proto = GitService.prototype as unknown as GitRunner;
    const original = proto.git;
    const calls: string[][] = [];
    vi.spyOn(proto, 'git').mockImplementation(async function (this: unknown, ...args: Parameters<GitRunner['git']>) {
      calls.push(args[0]);
      return original.apply(this, args);
    });

    const svc = new GitService(dir, [dir]);
    const before = await repoState();
    const shadows = (await svc.listShadows())!;
    const listed = Object.fromEntries(shadows.map((s) => [s.id, s.supersededBy]));
    expect(listed).toEqual({
      'chain-1/work': ['chain-3/work'],
      'chain-2/work': ['chain-3/work'],
      'chain-3/work': undefined,
      'fork-0/work': ['fork-1-twin/work', 'fork-1/work', 'fork-2/work'],
      'fork-1-twin/work': undefined,
      'fork-1/work': undefined,
      'fork-2/work': undefined,
      'lone/work': undefined,
    });
    vi.restoreAllMocks();
    expect(listed).toEqual(await supersessionOracle(shadows));

    const distinctTips = new Set(shadows.map((s) => s.tipSha)).size; // 7 (the twin shares fork-1's tip)
    const independent = calls.filter((a) => a[0] === 'merge-base' && a.includes('--independent'));
    const contains = calls.filter((a) => a[0] === 'for-each-ref' && a.some((x) => x.startsWith('--contains')));
    expect(calls.filter((a) => a[0] === 'merge-base' && a.includes('--is-ancestor'))).toHaveLength(0);
    expect(independent).toHaveLength(1);
    expect(independent[0]!.filter((x) => /^[0-9a-f]{40}$/.test(x))).toHaveLength(distinctTips);
    expect(contains).toHaveLength(3); // chain-1, chain-2, fork-0 — the non-terminal tips
    expect(independent.length + contains.length).toBeLessThanOrEqual(distinctTips + 1);
    expect(await repoState()).toEqual(before);
  });

  it('[review:rev-0002] [section:ng0h4t5o] resolveShadow computes supersededBy only when asked — the default (shadow diff, Accept, Run read) runs no list filter and no supersession scan', async () => {
    const parent = await shadow('parent/work', first, { 'spec.md': '# spec (parent)\n' });
    const child = await shadow('child/work', parent, { 'spec.md': '# spec (child)\n' });
    await shadow('other/work', first, { 'spec.md': '# spec (other)\n' });

    const proto = GitService.prototype as unknown as GitRunner;
    const original = proto.git;
    const calls: string[][] = [];
    vi.spyOn(proto, 'git').mockImplementation(async function (this: unknown, ...args: Parameters<GitRunner['git']>) {
      calls.push(args[0]);
      return original.apply(this, args);
    });
    const svc = new GitService(dir, [dir]);
    const before = await repoState();

    // Default — the cheap path: no supersededBy, and none of the list's per-ref work.
    expect(await svc.resolveShadow('parent/work')).toEqual({ id: 'parent/work', tipSha: parent, baseSha: first, masterAhead: 1, headSha: second });
    expect(calls.filter((a) => a[0] === 'diff')).toHaveLength(0);
    expect(calls.filter((a) => a.includes('--independent') || a.some((x) => x.startsWith('--contains')) || a.some((x) => x.startsWith('--no-merged')))).toHaveLength(0);
    expect(calls.filter((a) => a[0] === 'merge-base')).toHaveLength(1); // its own base only

    // Opt-in — the computing path: the same answer the list gives.
    calls.length = 0;
    const resolved = await svc.resolveShadow('parent/work', undefined, { supersession: true });
    expect(resolved).toEqual({ id: 'parent/work', tipSha: parent, baseSha: first, masterAhead: 1, headSha: second, supersededBy: ['child/work'] });
    expect(calls.filter((a) => a.includes('--independent'))).toHaveLength(1);
    expect((await svc.listShadows())!.find((s) => s.id === 'parent/work')?.supersededBy).toEqual(resolved!.supersededBy);
    expect(await svc.resolveShadow('child/work', undefined, { supersession: true })).toEqual({ id: 'child/work', tipSha: child, baseSha: first, masterAhead: 1, headSha: second });
    expect(await repoState()).toEqual(before);
  });

  it('[section:eu1rffp6] the shadow layer is gated on a detected repository alone — null without one, never a throw', async () => {
    const tip = await shadow('run-1/spec', first, { 'spec.md': '# spec (shadow)\n' });
    // A legacy git.enabled = false is ignored.
    writeConfigJson(dir, { enabled: false });
    const legacy = new GitService(dir, [dir]);
    expect(await legacy.listShadows()).not.toBeNull();
    expect(await legacy.resolveShadow('run-1/spec')).not.toBeNull();
    expect(await legacy.mergeTree(second, tip)).not.toBeNull();

    const noRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-norepo-'));
    try {
      writeConfigJson(noRepo, {});
      const svc = new GitService(noRepo, [noRepo]);
      expect(await svc.listShadows()).toBeNull();
      expect(await svc.resolveShadow('run-1/spec')).toBeNull();
      expect(await svc.mergeTree('HEAD', 'HEAD')).toBeNull();
    } finally {
      fs.rmSync(noRepo, { recursive: true, force: true });
    }
  });
});

/**
 * 2.1.55 (M28 sw1u84nn / dj6r1sam / 43k2laa1) — push on release: the gated
 * entry `pushOnRelease(commit)` takes the release commit's result and pushes
 * `commit.branch` — the branch the commit landed on, never HEAD; a branch the
 * commit created (`new`) gets its upstream from the base branch's remote. The
 * old HEAD-resolving entry and its branch lookup are gone.
 */
describe('GitService — push on release (2.1.55)', () => {
  let base: string;
  let dir: string;
  let bare: string;

  beforeEach(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-por-'));
    dir = path.join(base, 'work');
    bare = path.join(base, 'remote.git');
    await pexec('git', ['init', '--bare', '-b', 'main', bare]);
    await initRepo(dir);
    fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
    await git(['add', '.'], dir);
    await git(['commit', '-m', 'seed'], dir);
    await git(['remote', 'add', 'origin', bare], dir);
    await git(['push', '-u', 'origin', 'main'], dir);
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  const remoteSha = async (ref: string): Promise<string | null> =>
    pexec('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}`], { cwd: bare })
      .then((r) => r.stdout.trim())
      .catch(() => null);
  const localSha = async (ref: string): Promise<string> => (await git(['rev-parse', ref], dir)).trim();

  it('[entity:git-service-contract] the contract members are on GitService — pushOnRelease(commit), push(branch?) and diffRefToWorkingTree among them — and the old push entry, its branch lookup and commitPull are gone; a committed result carries sha, branch and switched', async () => {
    const svc = new GitService(dir, [dir]);
    for (const member of [
      'detect',
      'commitOnRelease',
      'commit',
      'commitProject',
      'pushOnRelease',
      'push',
      'resolveReleaseCommit',
      'diffRefs',
      // 2.1.125: the diff to the working tree.
      'diffRefToWorkingTree',
      'statusAheadBehind',
      'listBranches',
      'checkout',
      'listShadows',
      'resolveShadow',
      'mergeTree',
      'showFile',
      'isAncestorOfHead',
      // 2.1.89: the history reads.
      'log',
      'showCommit',
      'blame',
      'diffText',
      'readFileAtRef',
      'listRefs',
      'tryWithRepoLock',
      'pendingChanges',
      'mergeIntoIndex',
      'abortMerge',
    ] as const) {
      expect(typeof svc[member], member).toBe('function');
    }
    // 2.1.125 (M28): no pull commit any more.
    for (const removed of ['pushOnPush', 'branchContainingCommit', 'commitPull']) {
      expect(removed in svc, removed).toBe(false);
    }

    writeConfigJson(dir, { enabled: true });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit).toEqual({ status: 'committed', sha: await localSha('HEAD'), branch: 'main', switched: false });
    // Gate not met → null from the entry, never `skipped`.
    expect(await svc.pushOnRelease(commit)).toBeNull();
  });

  it('[ac:ac-gitservice-push-branch-pushuje-branch] pushOnRelease(commit) pushes commit.branch — the branch the release commit landed on — and not the current HEAD', async () => {
    await git(['branch', 'release-target'], dir);
    await git(['push', '-u', 'origin', 'release-target'], dir);
    // HEAD (main) is ahead of its upstream too: a blind `git push` of HEAD would move origin/main.
    fs.writeFileSync(path.join(dir, 'local-only.txt'), 'x');
    await git(['add', 'local-only.txt'], dir);
    await git(['commit', '-m', 'local only'], dir);
    const remoteMainBefore = await remoteSha('main');
    writeConfigJson(dir, { enabled: true, syncPushOnRelease: true, commitTarget: { mode: 'named', branch: 'release-target' } });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit).toMatchObject({ status: 'committed', branch: 'release-target', switched: false });
    expect(await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).toBe('main\n');

    const pushed = await svc.pushOnRelease(commit);
    expect(pushed).toEqual({ status: 'pushed', branch: 'release-target' });
    expect(await remoteSha('release-target')).toBe(await localSha('release-target'));
    expect(await remoteSha('release-target')).toBe(commit?.sha);
    expect(await remoteSha('main')).toBe(remoteMainBefore);
  });

  it('[ac:ac-push-po-commicie-wydania-na-branch-ut] a push after a release commit onto a branch created in this run (commitTarget new) sets that branch\'s upstream', async () => {
    writeConfigJson(dir, {
      enabled: true,
      syncPushOnRelease: true,
      commitTarget: { mode: 'new', template: 'release/{release_slug}', base: 'main' },
    });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit).toMatchObject({ status: 'committed', branch: 'release/v1' });

    const pushed = await svc.pushOnRelease(commit);
    expect(pushed).toEqual({ status: 'pushed', branch: 'release/v1' });
    // The upstream is set: the remote of the base branch's upstream, the same name.
    expect((await git(['config', '--get', 'branch.release/v1.remote'], dir)).trim()).toBe('origin');
    expect((await git(['config', '--get', 'branch.release/v1.merge'], dir)).trim()).toBe('refs/heads/release/v1');
    expect(await remoteSha('release/v1')).toBe(await localSha('release/v1'));
  });

  it('[section:sw1u84nn] a branch created in this run whose base has no upstream ends in { status: error, message, recovery } — nothing is pushed; with base null the default branch is the base', async () => {
    await git(['branch', 'lonely'], dir); // a base without an upstream
    writeConfigJson(dir, {
      enabled: true,
      syncPushOnRelease: true,
      commitTarget: { mode: 'new', template: 'release/{release_slug}', base: 'lonely' },
    });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit?.status).toBe('committed');

    const refused = await svc.pushOnRelease(commit);
    expect(refused?.status).toBe('error');
    expect(refused?.message).toContain("'lonely' has no upstream");
    expect(refused?.recovery).toMatchObject({ operation: 'push' });
    expect(await remoteSha('release/v1')).toBeNull();

    // base null → the default branch (main, which tracks origin) is the base.
    writeConfigJson(dir, {
      enabled: true,
      syncPushOnRelease: true,
      commitTarget: { mode: 'new', template: 'release/{release_slug}', base: null },
    });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta 2');
    const second = await svc.commitOnRelease({ name: 'v2', description: 'd' });
    expect(await svc.pushOnRelease(second)).toEqual({ status: 'pushed', branch: 'release/v2' });
    expect((await git(['config', '--get', 'branch.release/v2.remote'], dir)).trim()).toBe('origin');
  });

  it('[ac:ac-push-po-commicie-wydania-na-branch-ut] a branch created in this run keeps its upstream even when, after switchAfterRelease, the default-branch fallback would name the new branch itself (base null, no origin/HEAD, no main/master) — the base travels with the commit, not re-derived at push time', async () => {
    // Default branch `develop`: no local main/master, and `remote add` sets no origin/HEAD.
    await git(['branch', '-m', 'main', 'develop'], dir);
    await git(['push', '-u', 'origin', 'develop'], dir);
    expect(await git(['branch', '--list', 'main', 'master'], dir)).toBe('');
    await expect(git(['symbolic-ref', 'refs/remotes/origin/HEAD'], dir)).rejects.toThrow();
    writeConfigJson(dir, {
      enabled: true,
      syncPushOnRelease: true,
      switchAfterRelease: true,
      commitTarget: { mode: 'new', template: 'release/{release_slug}', base: null },
    });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit).toMatchObject({ status: 'committed', branch: 'release/v1', switched: true });
    // HEAD is now the new branch — the current-branch fallback would answer the branch itself.
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('release/v1');
    // The marker stays internal: the serialized gitSync carries only the contract fields.
    expect(Object.keys(JSON.parse(JSON.stringify(commit))).sort()).toEqual(['branch', 'sha', 'status', 'switched']);
    // A config edit between commit and push does not change what the commit did.
    writeConfigJson(dir, { enabled: true, syncPushOnRelease: true, commitTarget: { mode: 'current' } });

    const pushed = await svc.pushOnRelease(commit);
    expect(pushed).toEqual({ status: 'pushed', branch: 'release/v1' });
    expect((await git(['config', '--get', 'branch.release/v1.remote'], dir)).trim()).toBe('origin');
    expect((await git(['config', '--get', 'branch.release/v1.merge'], dir)).trim()).toBe('refs/heads/release/v1');
    expect(await remoteSha('release/v1')).toBe(await localSha('release/v1'));
  });

  it('[section:sw1u84nn] the gate: push-on-release off, or a commit other than committed (nothing-to-commit, skipped, error, null) → null, nothing pushed; a named HEAD is not a condition', async () => {
    fs.writeFileSync(path.join(dir, 'ahead.txt'), 'x');
    await git(['add', 'ahead.txt'], dir);
    await git(['commit', '-m', 'ahead'], dir);
    const head = await localSha('HEAD');
    const remoteBefore = await remoteSha('main');
    const committed = { status: 'committed' as const, sha: head, branch: 'main', switched: false };
    const svc = new GitService(dir, [dir]);

    writeConfigJson(dir, { syncPushOnRelease: false });
    expect(await svc.pushOnRelease(committed)).toBeNull();

    writeConfigJson(dir, { syncPushOnRelease: true });
    for (const notCommitted of [
      null,
      { status: 'nothing-to-commit' as const },
      { status: 'skipped' as const, message: 'detached HEAD' },
      { status: 'error' as const, message: 'boom', branch: 'main' },
    ]) {
      expect(await svc.pushOnRelease(notCommitted)).toBeNull();
    }
    expect(await remoteSha('main')).toBe(remoteBefore);

    // Detached HEAD: the branch comes from the commit, so the push still runs.
    await git(['checkout', '-q', head], dir);
    expect(await svc.pushOnRelease(committed)).toEqual({ status: 'pushed', branch: 'main' });
    expect(await remoteSha('main')).toBe(head);
  });

  it('[ac:ac-m28-config-git-enabled-wczytuje-sie] 2.1.111: a legacy git.enabled = false loads and is ignored — with a detected repository the release commit and the push run', async () => {
    writeConfigJson(dir, { enabled: false, syncPushOnRelease: true });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit?.status).toBe('committed');
    expect(await svc.pushOnRelease(commit)).toEqual({ status: 'pushed', branch: 'main' });
  });
});
