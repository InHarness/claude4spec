import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitService, SHADOW_SCAN_CONCURRENCY, parseMergeTreeConflicts, supportsTrialMerge, unmergedIndexFiles } from './git.js';
import { CODE_KIND_ADDRESSES, KIND_DECLARATIONS } from '../../shared/root-kinds.js';
import type { Root } from '../../shared/types.js';
import { RootRegistry } from '../roots/registry.js';
import { capabilityModelOf } from '../project-types/capabilities.js';
import { CODEBASE_PROJECT_TYPE, SPEC_PROJECT_TYPE } from '../project-types/entries.js';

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
  roots: Array<Record<string, unknown>> = [{ id: 'pages', name: 'Pages', dir: '.', kind: 'pages', builtin: true }],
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

    /**
     * 2.2.20 (M28 `jzw2t6pc`, `m28l13rt`; M17 `5vn4m7z2`, `p7tegdd8`): the
     * release commit of a project of a given type stages exactly the registry
     * roots whose kind carries `zapis = tak` or `release` (`withFlag`) plus
     * `config.json`. The expectation is computed from the project's
     * `RootRegistry` (the type's capabilities) and the kind flags — no list of
     * directories or kinds. A file is put in the dir of EVERY registry root and
     * in the fixed dir of every `code` kind (present or not), so a root without
     * either flag and a leftover dir of a kind the type lacks are both probed.
     */
    it.each([
      {
        type: SPEC_PROJECT_TYPE,
        // A user root with a legacy `releasable: false` — the flag of its kind decides, not that field.
        configRoots: [
          { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
          { id: 'notes', name: 'Notes', dir: 'notes', kind: 'pages', builtin: false, releasable: false },
        ] as Array<Record<string, unknown>>,
      },
      {
        type: CODEBASE_PROJECT_TYPE,
        configRoots: [{ id: 'code', name: 'Code', dir: 'src', kind: 'sources' }] as Array<Record<string, unknown>>,
      },
    ])('[ac:ac-git-commit-przy-createrelease-obejmuje-w] type $type.slug: the release commit stages the registry roots whose kind has `zapis = tak` or `release`, plus config.json — no user root skipped, also with legacy `releasable: false`', async ({ type, configRoots }) => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true }, configRoots);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      // config.json changes after the seed, so the release commit has it to stage.
      writeConfigJson(dir, { enabled: true, touched: true }, configRoots);

      // The registry reads only the fields it knows; a legacy `releasable` is ignored.
      const userRoots = configRoots as unknown as Root[];
      const registry = new RootRegistry(userRoots, { capabilities: capabilityModelOf(type.capabilities.subjects) });
      const abs = (r: { dir: string }) => path.resolve(dir, r.dir);
      // The service as the project context builds it from the registry.
      const svc = new GitService(dir, registry.byKind('pages').map(abs), undefined, null, null, {
        sourceRootDirs: registry.byKind('sources').map(abs),
        workflowRootDirs: registry.byKind('workflow').map(abs),
        systemRoots: registry
          .codeRoots()
          .filter((r) => r.kind !== 'workflow')
          .map((r) => ({ dir: abs(r), kind: r.kind })),
      });

      const flagged = [...new Set([...registry.withFlag('zapis'), ...registry.withFlag('release')])];
      const unflagged = [
        ...registry.list().filter((r) => !flagged.includes(r)),
        ...CODE_KIND_ADDRESSES.filter((a) => !registry.list().some((r) => r.kind === a.kind)),
      ];
      const rel = (d: string) => path.relative(dir, abs({ dir: d })).split(path.sep).join('/');
      const fileOf = (r: { dir: string }) => `${rel(r.dir)}/f.md`;
      for (const r of [...registry.list(), ...CODE_KIND_ADDRESSES]) {
        fs.mkdirSync(abs(r), { recursive: true });
        fs.writeFileSync(path.join(abs(r), 'f.md'), r.kind);
      }
      // Not under any root — must stay out of the release commit.
      fs.writeFileSync(path.join(dir, 'outside.txt'), 'x');

      // Every user root of a kind with `zapis` or `release` is in the set.
      expect(registry.list().filter((r) => KIND_DECLARATIONS[r.kind].source === 'config').every((r) => flagged.includes(r))).toBe(true);

      const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
      expect(result?.status).toBe('committed');

      const changed = (await git(['show', '--name-only', '--format=', 'HEAD'], dir)).split('\n').filter((l) => l.length > 0);
      const inside = (file: string, r: { dir: string }) => rel(r.dir) === '' || file.startsWith(`${rel(r.dir)}/`);
      const expected = [...flagged.map(fileOf), '.claude4spec/config.json'];
      expect([...changed].sort()).toEqual(
        // A probe file of an unflagged dir nested in a flagged one is staged with it.
        [...new Set([...expected, ...unflagged.map(fileOf).filter((f) => flagged.some((r) => inside(f, r)))])].sort(),
      );
      expect(changed).not.toContain('outside.txt');
    });

    it('[ac:ac-git-commit-przy-createrelease-obejmuje-w] 2.1.107: a root of a kind with `zapis = nie` (and no `release`) stays out of the release commit; the roots flagged `zapis`/`release` and config.json are still committed', async () => {
      const configRoots = [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }];
      const registry = new RootRegistry(configRoots as unknown as Root[], {
        capabilities: capabilityModelOf(SPEC_PROJECT_TYPE.capabilities.subjects),
      });
      // A `code` kind present in this registry, written (`zapis`) but without `release`.
      const target = registry
        .codeRoots()
        .find((r) => KIND_DECLARATIONS[r.kind].flags.zapis && !KIND_DECLARATIONS[r.kind].flags.release);
      expect(target).toBeDefined();
      const targetFlags = KIND_DECLARATIONS[target!.kind].flags as { zapis: boolean };
      const previous = targetFlags.zapis;
      targetFlags.zapis = false;
      try {
        await initRepo(dir);
        writeConfigJson(dir, { enabled: true }, configRoots);
        fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
        await git(['add', 'seed.txt'], dir);
        await git(['commit', '-m', 'seed'], dir);

        const abs = (r: { dir: string }) => path.resolve(dir, r.dir);
        const rel = (r: { dir: string }) => path.relative(dir, abs(r)).split(path.sep).join('/');
        const fileOf = (r: { dir: string }) => `${rel(r)}/f.md`;
        for (const r of registry.list()) {
          fs.mkdirSync(abs(r), { recursive: true });
          fs.writeFileSync(path.join(abs(r), 'f.md'), r.kind);
        }

        const svc = new GitService(dir, registry.byKind('pages').map(abs), undefined, null, null, {
          sourceRootDirs: registry.byKind('sources').map(abs),
          workflowRootDirs: registry.byKind('workflow').map(abs),
          systemRoots: registry
            .codeRoots()
            .filter((r) => r.kind !== 'workflow')
            .map((r) => ({ dir: abs(r), kind: r.kind })),
        });
        const result = await svc.commitOnRelease({ name: 'v1', description: 'desc' });
        expect(result?.status).toBe('committed');

        const flagged = [...new Set([...registry.withFlag('zapis'), ...registry.withFlag('release')])];
        expect(flagged).not.toContain(target);
        const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
        for (const r of flagged) expect(tracked).toContain(fileOf(r));
        expect(tracked).toContain('.claude4spec/config.json');
        expect(tracked).not.toContain(fileOf(target!));
      } finally {
        targetFlags.zapis = previous;
      }
    });

    it('[ac:ac-git-commit-przy-createrelease-obejmuje-w] 2.1.121: with the subject `sources`, its root of kind `sources` (`zapis = nie`, `release` = tak) is in the staging set — its uncommitted files enter the release commit', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true }, [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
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
          { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
          { id: 'ext', name: 'External', dir: 'ext', kind: 'pages', builtin: false },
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

    it('[section:sw1u84nn] push without an upstream is the silent no-upstream result — no recovery, never a throw', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      const svc = new GitService(dir, [dir]);
      const result = await svc.push();
      expect(result).toEqual({ status: 'no-upstream' });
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

    it('with a precomputed repository it uses its rootPath and never calls detect()', async () => {
      await initRepo(dir);
      writeConfigJson(dir, { enabled: true });
      fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'first'], dir);
      const reachable = (await git(['rev-parse', 'HEAD'], dir)).trim();
      await git(['checkout', '-b', 'side'], dir);
      fs.writeFileSync(path.join(dir, 'b.txt'), 'b');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'side commit'], dir);
      const unreachableFromMain = (await git(['rev-parse', 'HEAD'], dir)).trim();
      await git(['checkout', 'main'], dir);

      const svc = new GitService(dir, [dir]);
      const repo = await svc.probeRepo();
      expect(repo).not.toBeNull();
      const detect = vi.spyOn(svc, 'detect');
      expect(await svc.isAncestorOfHead(reachable, repo!)).toBe(true);
      expect(await svc.isAncestorOfHead(unreachableFromMain, repo!)).toBe(false);
      expect(await svc.isAncestorOfHead('no-such-sha', repo!)).toBe(false);
      expect(await svc.isAncestorOfHead(reachable, { detected: false, rootPath: null })).toBe(false);
      expect(detect).not.toHaveBeenCalled();
      detect.mockRestore();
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

  /**
   * 2.1.131 (M28): the release commit always lands on the current HEAD through
   * the real index — no commit-target modes, no switch after the commit.
   */
  describe('release commit on the current HEAD and push(branch) (2.1.131)', () => {
    it('[ac:ac-brak-pola-git-committarget-lub-mode-cur] the release commit lands on the current HEAD through the real index — the branch moves by one commit and git status is clean', async () => {
      await initRepo(dir);
      fs.writeFileSync(path.join(dir, 'seed.txt'), 'seed');
      writeConfigJson(dir, { enabled: true });
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);
      const headBefore = (await git(['rev-parse', 'HEAD'], dir)).trim();

      fs.writeFileSync(path.join(dir, 'new-spec.txt'), 'captured delta');
      const svc = new GitService(dir, [dir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');
      expect(result.branch).toBe('main');
      expect(result).not.toHaveProperty('switched');

      expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
      expect((await git(['rev-parse', 'HEAD~1'], dir)).trim()).toBe(headBefore);
      expect((await git(['status', '--porcelain'], dir)).trim()).toBe('');
      expect((await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n')).toContain('new-spec.txt');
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

    it('[section:sw1u84nn] push(branch) of a branch without an upstream is the silent no-upstream — nothing is pushed to any remote', async () => {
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
        expect(result).toEqual({ status: 'no-upstream' });
        const remoteBranches = (await pexec('git', ['branch', '--format=%(refname:short)'], { cwd: bareDir })).stdout;
        expect(remoteBranches).not.toContain('other');
      } finally {
        fs.rmSync(bareDir, { recursive: true, force: true });
      }
    });

    it('[ac:ac-plik-usuniety-z-drzewa-roboczego-prze] a file deleted from the working tree before the release is absent from the marker tree', async () => {
      const subDir = path.join(dir, 'sub');
      fs.mkdirSync(subDir, { recursive: true });
      await initRepo(dir);
      fs.writeFileSync(path.join(subDir, 'gone.md'), 'to be removed');
      fs.writeFileSync(path.join(subDir, 'kept.md'), 'kept');
      await git(['add', '.'], dir);
      await git(['commit', '-m', 'seed'], dir);

      writeConfigJson(dir, { enabled: true }, [{ id: 'pages', name: 'Pages', dir: 'sub', kind: 'pages', builtin: true }]);
      // The user removes a tracked page in the working tree (not staged).
      fs.rmSync(path.join(subDir, 'gone.md'));
      fs.writeFileSync(path.join(subDir, 'new.md'), 'release delta');

      const svc = new GitService(dir, [subDir]);
      const result = await svc.commit({ name: 'v1', description: '' });
      expect(result.status).toBe('committed');
      expect(result.branch).toBe('main');

      // The marker is the new HEAD commit.
      const tracked = (await git(['ls-tree', '-r', '--name-only', 'HEAD'], dir)).split('\n');
      expect(tracked).not.toContain('sub/gone.md');
      expect(tracked).toContain('sub/kept.md');
      expect(tracked).toContain('sub/new.md');
      expect((await git(['diff', '--cached', '--name-only'], dir)).trim()).toBe('');
    });

    it('commitOnRelease returns null on detached HEAD — the gate needs a named branch', async () => {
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
 * 2.1.131: the release commit always lands on the current HEAD; its message is
 * `{name}\n\n{description}`, no `Release ` prefix.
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

  it('[ac:ac-commit-release-u-ma-komunikat-name-pu] the release commit message is `{name}` + blank line + `{description}`, without a `Release ` prefix', async () => {
    await seed(dir);
    writeConfigJson(dir, { enabled: true });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

    const svc = new GitService(dir, [dir]);
    const result = await svc.commitOnRelease({ name: 'v1', description: 'first cut' });
    expect(result?.status).toBe('committed');
    expect(result?.branch).toBe('main');

    const message = (await git(['log', '-1', '--format=%B', 'HEAD'], dir)).trim();
    expect(message).toBe('v1\n\nfirst cut');
    expect(message.startsWith('Release ')).toBe(false);
  });

  it('commitOnRelease answers null on detached HEAD and on an unborn branch — no commit, no branch created', async () => {
    await initRepo(dir); // no commits: HEAD is unborn
    writeConfigJson(dir, { enabled: true });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# first');
    const svc = new GitService(dir, [dir]);
    expect(await svc.commitOnRelease({ name: 'v1', description: 'd' })).toBeNull();
    expect(await branchExists('main')).toBe(false);

    await git(['add', '.'], dir);
    await git(['commit', '-m', 'seed'], dir);
    const head = await detachHead();
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    expect(await svc.commitOnRelease({ name: 'v1', description: 'd' })).toBeNull();
    expect(await sha('HEAD')).toBe(head);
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
        { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
        { id: 'ext', name: 'External', dir: 'ext', kind: 'pages', builtin: false },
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
    writeConfigJson(dir, { enabled: true }, [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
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

  it('[ac:ac-brak-pola-git-committarget-lub-mode-cur] a legacy git.commitTarget / git.switchAfterRelease in config.json changes nothing: the release commit lands on the current HEAD, the other branch stays put, HEAD does not switch', async () => {
    await seed(dir);
    await git(['branch', 'release-target'], dir);
    const otherTip = await sha('release-target');
    const headBefore = await sha('HEAD');
    writeConfigJson(dir, { enabled: true, commitTarget: { mode: 'named', branch: 'release-target' }, switchAfterRelease: true });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

    const result = await new GitService(dir, [dir]).commitOnRelease({ name: 'v1', description: 'd' });
    expect(result).toEqual({ status: 'committed', sha: await sha('HEAD'), branch: 'main' });
    expect(await sha('HEAD~1')).toBe(headBefore);
    expect(await sha('release-target')).toBe(otherTip);
    expect((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).trim()).toBe('main');
    expect((await git(['status', '--porcelain'], dir)).trim()).toBe('');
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
 * `commit.branch` — the current branch the commit landed on, never HEAD at push
 * time; 2.1.158: a branch without an upstream ends the push in the silent
 * `no-upstream` (no `push -u` setup). The old HEAD-resolving entry and its
 * branch lookup are gone.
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

  it('[entity:git-service-contract] the contract members are on GitService — pushOnRelease(commit), push(branch?) and diffRefToWorkingTree among them — and the old push entry, its branch lookup and commitPull are gone; a committed result carries exactly sha, branch and status — no switched', async () => {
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
    // 2.1.131 (M28 dj6r1sam): the module never switches branches — no branch
    // list and no checkout.
    for (const removed of ['pushOnPush', 'branchContainingCommit', 'commitPull', 'listBranches', 'checkout']) {
      expect(removed in svc, removed).toBe(false);
    }

    writeConfigJson(dir, { enabled: true });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit).toEqual({ status: 'committed', sha: await localSha('HEAD'), branch: 'main' });
    expect(Object.keys(JSON.parse(JSON.stringify(commit))).sort()).toEqual(['branch', 'sha', 'status']);
    // 2.1.158 (M28): no config switch — a committed release commit is pushed.
    expect(await svc.pushOnRelease(commit)).toEqual({ status: 'pushed', branch: 'main' });
  });

  it('[ac:ac-gitservice-push-branch-pushuje-branch] pushOnRelease(commit) pushes commit.branch — the current branch the release commit landed on — even after HEAD has moved elsewhere', async () => {
    await git(['branch', 'release-target'], dir);
    await git(['push', '-u', 'origin', 'release-target'], dir);
    // main is ahead of its upstream too: a blind `git push` of HEAD would move origin/main.
    fs.writeFileSync(path.join(dir, 'local-only.txt'), 'x');
    await git(['add', 'local-only.txt'], dir);
    await git(['commit', '-m', 'local only'], dir);
    const remoteMainBefore = await remoteSha('main');
    // The release is cut on the checked-out release-target.
    await git(['checkout', '-q', 'release-target'], dir);
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');

    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit).toEqual({ status: 'committed', sha: await localSha('HEAD'), branch: 'release-target' });
    // HEAD moves back to main (outside the app) before the push.
    await git(['checkout', '-q', 'main'], dir);
    expect(await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).toBe('main\n');

    const pushed = await svc.pushOnRelease(commit);
    expect(pushed).toEqual({ status: 'pushed', branch: 'release-target' });
    expect(await remoteSha('release-target')).toBe(await localSha('release-target'));
    expect(await remoteSha('release-target')).toBe(commit?.sha);
    expect(await remoteSha('main')).toBe(remoteMainBefore);
  });

  it('[ac:ac-push-po-wydaniu-na-galezi-bez-upstrea] a release committed on a branch without an upstream ends the push in { status: no-upstream } — no recovery, nothing is pushed', async () => {
    await git(['checkout', '-q', '-b', 'lonely'], dir); // a branch without an upstream
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit).toMatchObject({ status: 'committed', branch: 'lonely' });

    const refused = await svc.pushOnRelease(commit);
    expect(refused).toEqual({ status: 'no-upstream' });
    expect(await remoteSha('lonely')).toBeNull();
  });

  it('[ac:ac-przy-git-syncpushonrelease-false-w-pl] git.syncPushOnRelease: false in config.json does not stop the push after a committed release', async () => {
    writeConfigJson(dir, { syncPushOnRelease: false });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit?.status).toBe('committed');
    expect(await svc.pushOnRelease(commit)).toEqual({ status: 'pushed', branch: 'main' });
    expect(await remoteSha('main')).toBe(commit?.sha);
  });

  it('[section:sw1u84nn] the gate: a commit other than committed (nothing-to-commit, skipped, error, null) → null, nothing pushed; a named HEAD is not a condition', async () => {
    fs.writeFileSync(path.join(dir, 'ahead.txt'), 'x');
    await git(['add', 'ahead.txt'], dir);
    await git(['commit', '-m', 'ahead'], dir);
    const head = await localSha('HEAD');
    const remoteBefore = await remoteSha('main');
    const committed = { status: 'committed' as const, sha: head, branch: 'main' };
    const svc = new GitService(dir, [dir]);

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
    writeConfigJson(dir, { enabled: false });
    fs.writeFileSync(path.join(dir, 'spec.md'), '# delta');
    const svc = new GitService(dir, [dir]);
    const commit = await svc.commitOnRelease({ name: 'v1', description: 'd' });
    expect(commit?.status).toBe('committed');
    expect(await svc.pushOnRelease(commit)).toEqual({ status: 'pushed', branch: 'main' });
  });
});
