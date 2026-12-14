/**
 * 2.1.121 (M28 `33dtpmme`, `svbcdiz8`, `av612dpe`, `m28l13rt`; M62 `fxwttx2v`):
 * the staging set of the scope "the whole project" — this project's roots of
 * kinds with `zapis` or `release`, each with its kind's exclusions, plus
 * `config.json`, nothing of another project of the repository — shared by the
 * release commit and `commitProject`.
 *
 * Fixture: one repository `base` holding two projects — the code project
 * `base/app` (its code root `sources` at `.`, no page root) and a specification
 * project `base/spec` (page root `base/spec/pages`).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitService } from './git.js';

const pexec = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await pexec('git', args, { cwd });
  return stdout;
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function writeConfigJson(cwd: string, roots: Array<Record<string, unknown>>): void {
  write(
    path.join(cwd, '.claude4spec', 'config.json'),
    JSON.stringify({ $schemaVersion: 4, name: path.basename(cwd), roots, git: {} }, null, 2),
  );
}

async function filesOf(sha: string, cwd: string): Promise<string[]> {
  const out = await git(['show', '--name-only', '--format=', sha], cwd);
  return out.split('\n').filter((l) => l.length > 0).sort();
}

async function commitCount(cwd: string): Promise<number> {
  return Number((await git(['rev-list', '--count', 'HEAD'], cwd)).trim());
}

describe('M28 2.1.121 — the staging set of the scope "the whole project"', () => {
  let base: string;
  let app: string;
  let spec: string;

  /** The code project's service: no page root, the code root at the project directory. */
  const codeService = (): GitService =>
    new GitService(app, [], () => false, null, null, { sourceRootDirs: [app], hasPages: false });

  beforeEach(async () => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-scopes-')));
    app = path.join(base, 'app');
    spec = path.join(base, 'spec');
    await git(['init', '-b', 'main'], base);
    await git(['config', 'user.email', 'test@example.com'], base);
    await git(['config', 'user.name', 'Test'], base);
    writeConfigJson(app, [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
    writeConfigJson(spec, [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
    write(path.join(app, 'src', 'seed.ts'), 'export {};\n');
    write(path.join(spec, 'pages', 'seed.md'), '# seed\n');
    await git(['add', '-A'], base);
    await git(['commit', '-m', 'seed'], base);
  });

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  describe('the release commit', () => {
    it('[ac:ac-commit-wydania-w-projekcie-z-korzenie] in a project with a root of a kind with `release` and `zapis: nie` (the code root) commits the uncommitted file of that root', async () => {
      write(path.join(app, 'src', 'feature.ts'), 'export const x = 1;\n');
      const result = await codeService().commitOnRelease({ name: 'v1', description: 'first' });
      expect(result?.status).toBe('committed');
      expect(await filesOf('HEAD', base)).toContain('app/src/feature.ts');
    });

    it('[ac:ac-commit-wydania-nie-obejmuje-pliku-pas] leaves out a file matching the exclusions of the root; the system roots under `.claude4spec` still go in', async () => {
      write(path.join(app, 'src', 'feature.ts'), 'export const x = 1;\n');
      write(path.join(app, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n');
      write(path.join(app, 'lib', 'node_modules', 'dep', 'index.js'), 'module.exports = {};\n');
      write(path.join(app, 'vendor', '.claude4spec', 'notes.md'), '# nested\n');
      write(path.join(app, '.claude4spec', 'briefs', 'b.md'), '# brief\n');
      write(path.join(app, '.claude4spec', 'workflow-runs', 'run-1.json'), '{}\n');

      const result = await codeService().commitOnRelease({ name: 'v1', description: 'first' });
      expect(result?.status).toBe('committed');

      const files = await filesOf('HEAD', base);
      expect(files).toContain('app/src/feature.ts');
      expect(files).toContain('app/.claude4spec/briefs/b.md');
      expect(files).toContain('app/.claude4spec/config.json');
      expect(files).not.toContain('app/node_modules/pkg/index.js');
      expect(files).not.toContain('app/lib/node_modules/dep/index.js');
      expect(files).not.toContain('app/vendor/.claude4spec/notes.md');
      // `workflow-runs` has neither `zapis` nor `release`.
      expect(files).not.toContain('app/.claude4spec/workflow-runs/run-1.json');
    });

    it('[ac:ac-commit-wydania-nie-obejmuje-niezacomm] leaves out an uncommitted file in a root of another project of the repository', async () => {
      write(path.join(app, 'src', 'feature.ts'), 'export const x = 1;\n');
      write(path.join(spec, 'pages', 'other.md'), '# other project\n');
      write(path.join(spec, '.claude4spec', 'patches', 'p.md'), '# patch\n');

      const result = await codeService().commitOnRelease({ name: 'v1', description: 'first' });
      expect(result?.status).toBe('committed');

      const files = await filesOf('HEAD', base);
      expect(files).toContain('app/src/feature.ts');
      expect(files.some((f) => f.startsWith('spec/'))).toBe(false);
      const status = await git(['status', '--porcelain', '--untracked-files=all'], base);
      expect(status).toContain('spec/pages/other.md');
      expect(status).toContain('spec/.claude4spec/patches/p.md');
    });

    it('[ac:ac-git-commit-przy-createrelease-obejmuje-w] [ac:ac-przy-w-czonym-config-git-synccommitonre] covers the roots of kinds with `zapis` and the roots of kinds with `release`, plus config.json, under one message from the name and description', async () => {
      const pagesProject = new GitService(spec, [path.join(spec, 'pages')]);
      write(path.join(spec, 'pages', 'a.md'), '# a\n');
      write(path.join(spec, '.claude4spec', 'entities', 'tags.json'), '[]\n');
      write(path.join(spec, '.claude4spec', 'plans', 'p.md'), '# plan\n');
      write(path.join(spec, '.claude4spec', 'config.json'), '{"$schemaVersion":4,"name":"spec","roots":[{"id":"pages","name":"Pages","dir":"pages","kind":"pages","builtin":true}],"git":{"x":1}}');

      const result = await pagesProject.commitOnRelease({ name: 'v1', description: 'first' });
      expect(result?.status).toBe('committed');
      const files = await filesOf('HEAD', base);
      expect(files).toEqual(
        expect.arrayContaining([
          'spec/pages/a.md',
          'spec/.claude4spec/entities/tags.json',
          'spec/.claude4spec/plans/p.md',
          'spec/.claude4spec/config.json',
        ]),
      );
      expect((await git(['log', '-1', '--format=%B'], base)).trim()).toBe('v1\n\nfirst');
    });
  });

  describe('commitProject(opts) (M28 av612dpe)', () => {
    const opts = { subject: 'c4s: start run', body: 'the whole project', trailers: { 'C4s-Step': 'start' } };

    it('[ac:ac-commitproject-commituje-niezacommitow] commits an uncommitted file of a root of the current project without adding a release marker file', async () => {
      write(path.join(app, 'src', 'feature.ts'), 'export const x = 1;\n');
      write(path.join(app, '.claude4spec', 'briefs', 'b.md'), '# brief\n');

      const result = await codeService().commitProject(opts);
      expect(result.status).toBe('committed');
      if (result.status !== 'committed') return;
      expect(result).not.toHaveProperty('switched');
      expect(result.branch).toBe('main');
      expect((await git(['rev-parse', 'HEAD'], base)).trim()).toBe(result.sha);

      const files = await filesOf('HEAD', base);
      expect(files).toContain('app/src/feature.ts');
      expect(files).toContain('app/.claude4spec/briefs/b.md');
      expect(files.some((f) => f.includes('.claude4spec/releases/'))).toBe(false);

      const message = await git(['log', '-1', '--format=%B'], base);
      expect(message.split('\n')[0]).toBe('c4s: start run');
      expect(message).toContain('the whole project');
      expect((await git(['log', '-1', '--format=%(trailers:key=C4s-Step,valueonly)'], base)).trim()).toBe('start');
    });

    it('[ac:ac-commitproject-nie-commituje-niezacomm] does not commit an uncommitted file in a root of another project of the repository', async () => {
      write(path.join(app, 'src', 'feature.ts'), 'export const x = 1;\n');
      write(path.join(spec, 'pages', 'other.md'), '# other project\n');

      const result = await codeService().commitProject(opts);
      expect(result.status).toBe('committed');
      const files = await filesOf('HEAD', base);
      expect(files.some((f) => f.startsWith('spec/'))).toBe(false);
      expect(await git(['status', '--porcelain', '--untracked-files=all'], base)).toContain('spec/pages/other.md');
    });

    it('[ac:ac-commitproject-przy-braku-zmian-w-zest] with no change in the staging set returns nothing-to-commit and creates no commit', async () => {
      // A change outside the staging set (another project) does not count.
      write(path.join(spec, 'pages', 'other.md'), '# other project\n');
      const before = await commitCount(base);
      expect(await codeService().commitProject(opts)).toEqual({ status: 'nothing-to-commit' });
      expect(await commitCount(base)).toBe(before);
    });

    it('runs no git hook', async () => {
      const hook = path.join(base, '.git', 'hooks', 'pre-commit');
      write(hook, '#!/bin/sh\nexit 1\n');
      fs.chmodSync(hook, 0o755);
      write(path.join(app, 'src', 'feature.ts'), 'export const x = 1;\n');
      expect((await codeService().commitProject(opts)).status).toBe('committed');
    });

    it('a taken repository lock without a handle is busy, without waiting; with the holder\'s handle it commits under the held lock', async () => {
      write(path.join(app, 'src', 'feature.ts'), 'export const x = 1;\n');
      const svc = codeService();
      const inner = await svc.tryWithRepoLock(async (lock) => {
        const busy = await svc.commitProject(opts);
        const held = await svc.commitProject(opts, lock);
        return { busy, held };
      });
      expect(inner?.busy).toEqual({ status: 'busy' });
      expect(inner?.held.status).toBe('committed');
    });

    it('without a named HEAD (detached) or outside a repository it is skipped', async () => {
      const head = (await git(['rev-parse', 'HEAD'], base)).trim();
      await git(['checkout', '-q', head], base);
      expect(await codeService().commitProject(opts)).toEqual({ status: 'skipped' });

      const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-git-scopes-plain-')));
      try {
        const outside = new GitService(plain, [], () => false, null, null, { sourceRootDirs: [plain] });
        expect(await outside.commitProject(opts)).toEqual({ status: 'skipped' });
      } finally {
        fs.rmSync(plain, { recursive: true, force: true });
      }
    });
  });
});
