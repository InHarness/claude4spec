/**
 * 2.1.106 — M65 (Brief Implementation): the loop's own git capability
 * (`code-git.ts`, M65 `7x7v80zd`), over real temporary git repositories.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  commitFiles,
  commitMessage,
  implementationFilePathspec,
  implementationsDirIgnored,
  implementationsDirInRepo,
  syncIndexAfterLoopCommit,
  treeCleanExceptImplementations,
  treeFingerprint,
  treeUnchangedSince,
  TRAILER_IMPLEMENTATION,
  TRAILER_UNIT,
} from './code-git.js';
import { implementationAbsPath, implementationsRoot, type ImplementationsRoot } from './implementation-file.js';
import { RootRegistry } from '../roots/registry.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-code-git-'));
  dirs.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(root, 'a.ts'), 'v1\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

const loopMessage = () => commitMessage('Unit u1', '', [[TRAILER_IMPLEMENTATION, 'impl'], [TRAILER_UNIT, 'u1']]);
const staged = (root: string) => git(root, 'diff', '--cached', '--name-only').split('\n').filter(Boolean);

/**
 * Installs hooks that record their run in a marker file outside the tree — in
 * `.git/hooks/` and in the repository's `core.hooksPath` directory. Called
 * after every setup git call of the test, so only the loop's calls can run them.
 */
function installHooks(root: string): string {
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-code-git-marker-')), 'HOOKS_RAN');
  dirs.push(path.dirname(marker));
  fs.mkdirSync(path.join(root, 'hooks'), { recursive: true });
  for (const name of ['post-index-change', 'pre-commit', 'post-commit']) {
    const body = `#!/bin/sh\necho ${name} >> "${marker}"\n`;
    fs.writeFileSync(path.join(root, '.git', 'hooks', name), body, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'hooks', name), body, { mode: 0o755 });
  }
  return marker;
}

/**
 * 2.1.107 (M65 `on2dufms`) — the implementations directory is the registry
 * entry's of kind `implementations`, and nothing assumes it lies under the
 * code root: the code root here is `app/`, a subdirectory of the repository.
 */
describe('M65 code git — the implementations root from the registry, wherever it lies (2.1.107)', () => {
  function nested(): { top: string; codeRoot: string; impl: ImplementationsRoot } {
    const top = makeRepo();
    const codeRoot = path.join(top, 'app');
    fs.mkdirSync(codeRoot);
    fs.writeFileSync(path.join(codeRoot, 'x.ts'), 'x\n');
    git(top, 'add', '-A');
    git(top, 'commit', '-q', '-m', 'app');
    const registry = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }], {
      capabilities: new Set(['code-root', 'code-write']),
    });
    return { top, codeRoot, impl: implementationsRoot(codeRoot, registry)! };
  }

  it('the directory is resolved repository-relative from the root, not joined onto the code root', async () => {
    const { codeRoot, impl } = nested();
    expect(await implementationsDirInRepo(codeRoot, impl)).toBe('app/.claude4spec/implementations');
    const elsewhere: ImplementationsRoot = { rootId: 'implementations', dir: path.join(codeRoot, '..', 'records') };
    expect(await implementationsDirInRepo(codeRoot, elsewhere)).toBe('records');
    expect(await implementationsDirInRepo(codeRoot, { rootId: 'implementations', dir: os.tmpdir() })).toBeNull();
  });

  it('[section:ao0op0lo] the start\'s refusal check asks git about the root\'s directory — under the code root or beside it', async () => {
    const { top, codeRoot, impl } = nested();
    expect(await implementationsDirIgnored(codeRoot, impl)).toBe(false);
    fs.writeFileSync(path.join(codeRoot, '.gitignore'), '.claude4spec/\n');
    expect(await implementationsDirIgnored(codeRoot, impl)).toBe(true);

    const elsewhere: ImplementationsRoot = { rootId: 'implementations', dir: path.join(top, 'records') };
    expect(await implementationsDirIgnored(codeRoot, elsewhere)).toBe(false);
    fs.writeFileSync(path.join(top, '.gitignore'), 'records/\n');
    expect(await implementationsDirIgnored(codeRoot, elsewhere)).toBe(true);
  });

  it('the tree checks leave out exactly the root\'s directory', async () => {
    const { codeRoot, impl } = nested();
    const snapshot = await treeFingerprint(codeRoot, { withoutImplementations: impl });
    fs.mkdirSync(impl.dir, { recursive: true });
    fs.writeFileSync(implementationAbsPath(impl, 'v1'), '{}\n');
    expect(await treeCleanExceptImplementations(codeRoot, impl)).toBe(true);
    expect(await treeUnchangedSince(codeRoot, impl, snapshot)).toBe(true);
    fs.writeFileSync(path.join(codeRoot, 'x.ts'), 'changed\n');
    expect(await treeCleanExceptImplementations(codeRoot, impl)).toBe(false);
    expect(await treeUnchangedSince(codeRoot, impl, snapshot)).toBe(false);
  });

  it('[section:7x7v80zd] the loop commit carries the implementation file by its own pathspec, also when the root lies outside the code root', async () => {
    const { top, codeRoot } = nested();
    const elsewhere: ImplementationsRoot = { rootId: 'implementations', dir: path.join(top, 'records') };
    fs.mkdirSync(elsewhere.dir);
    fs.writeFileSync(implementationAbsPath(elsewhere, 'v1'), '{}\n');
    fs.writeFileSync(path.join(codeRoot, 'x.ts'), 'unit\n');
    fs.writeFileSync(path.join(top, 'unrelated.ts'), 'not the unit\n');

    const spec = await implementationFilePathspec(codeRoot, implementationAbsPath(elsewhere, 'v1'));
    expect(spec).toBe(':(top,literal)records/v1.json');
    await commitFiles(codeRoot, loopMessage(), ['.', spec]);

    expect(git(top, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()).toEqual(['app/x.ts', 'records/v1.json']);
    // Outside the code root and not the implementation file: not in the unit's commit.
    expect(git(top, 'status', '--porcelain', '--', 'unrelated.ts').trim()).toBe('?? unrelated.ts');
  });
});

describe('M65 code git — hooks off on every index-writing call of the loop commit (2.1.106, 7x7v80zd)', () => {
  it('commitFiles runs no `post-index-change` hook: not on the seed `read-tree`, the throw-away `add`, the commit nor the index sync', async () => {
    const root = makeRepo();
    fs.writeFileSync(path.join(root, 'a.ts'), 'v2\n');
    fs.writeFileSync(path.join(root, 'b.ts'), 'new\n');
    const marker = installHooks(root);
    git(root, 'config', 'core.hooksPath', 'hooks');

    const sha = await commitFiles(root, loopMessage(), ['a.ts', 'b.ts']);

    expect(fs.existsSync(marker)).toBe(false);
    expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(sha);
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()).toEqual(['a.ts', 'b.ts']);
    // the index sync ran (with hooks off): nothing of the commit is left staged or unstaged
    expect(git(root, 'status', '--porcelain', '--', 'a.ts', 'b.ts')).toBe('');
  });

  it('commitFiles keeps hooks off with the default `.git/hooks/` (no core.hooksPath set)', async () => {
    const root = makeRepo();
    fs.writeFileSync(path.join(root, 'a.ts'), 'v2\n');
    const marker = installHooks(root);

    await commitFiles(root, loopMessage(), ['a.ts']);

    expect(fs.existsSync(marker)).toBe(false);
    expect(git(root, 'show', 'HEAD:a.ts')).toBe('v2\n');
  });

  it('syncIndexAfterLoopCommit brings a stale index entry in line without running a `post-index-change` hook', async () => {
    const root = makeRepo();
    fs.writeFileSync(path.join(root, 'a.ts'), 'v2\n');
    await commitFiles(root, loopMessage(), ['a.ts']);
    // a failed sync's leftover: the index holds an older content while the working tree matches HEAD
    fs.writeFileSync(path.join(root, 'a.ts'), 'stale\n');
    git(root, 'add', 'a.ts');
    fs.writeFileSync(path.join(root, 'a.ts'), 'v2\n');
    expect(staged(root)).toEqual(['a.ts']);
    const marker = installHooks(root);
    git(root, 'config', 'core.hooksPath', 'hooks');

    const errors: unknown[] = [];
    await syncIndexAfterLoopCommit(root, (_m, err) => errors.push(err));

    expect(fs.existsSync(marker)).toBe(false);
    expect(errors).toEqual([]);
    expect(staged(root)).toEqual([]);
  });
});
