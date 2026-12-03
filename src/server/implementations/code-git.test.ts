/**
 * 2.1.106 — M65 (Brief Implementation): the module's git reads
 * (`code-git.ts`), over real temporary git repositories. 2.1.115: the
 * module's own unit commit is gone (the M66 engine commits the steps of the
 * workflow `brief-implementation`); the reads stay.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  implementationsDirIgnored,
  implementationsDirInRepo,
  treeFingerprint,
  treeUnchangedSince,
  TRAILER_IMPLEMENTATION,
  TRAILER_UNIT,
  unitCommitShas,
} from './code-git.js';
import { implementationAbsPath, implementationsRoot, type ImplementationsRoot } from './implementations-root.js';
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

  it('git is asked whether the root\'s directory is ignored — under the code root or beside it', async () => {
    const { top, codeRoot, impl } = nested();
    expect(await implementationsDirIgnored(codeRoot, impl)).toBe(false);
    fs.writeFileSync(path.join(codeRoot, '.gitignore'), '.claude4spec/\n');
    expect(await implementationsDirIgnored(codeRoot, impl)).toBe(true);

    const elsewhere: ImplementationsRoot = { rootId: 'implementations', dir: path.join(top, 'records') };
    expect(await implementationsDirIgnored(codeRoot, elsewhere)).toBe(false);
    fs.writeFileSync(path.join(top, '.gitignore'), 'records/\n');
    expect(await implementationsDirIgnored(codeRoot, elsewhere)).toBe(true);
  });

  it('the tree check leaves out exactly the root\'s directory', async () => {
    const { codeRoot, impl } = nested();
    const snapshot = await treeFingerprint(codeRoot, { withoutImplementations: impl });
    fs.mkdirSync(impl.dir, { recursive: true });
    fs.writeFileSync(implementationAbsPath(impl, 'v1'), '{}\n');
    expect(await treeUnchangedSince(codeRoot, impl, snapshot)).toBe(true);
    fs.writeFileSync(path.join(codeRoot, 'x.ts'), 'changed\n');
    expect(await treeUnchangedSince(codeRoot, impl, snapshot)).toBe(false);
  });
});

describe('M65 code git — the commits an earlier version left in history are read by their trailers', () => {
  it('unitCommitShas maps each unit of the implementation to its newest commit; other implementations are left out', async () => {
    const root = makeRepo();
    const commit = (file: string, impl: string, unit: string) => {
      fs.writeFileSync(path.join(root, file), `${impl}/${unit}\n`);
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', `Unit ${unit}\n\n${TRAILER_IMPLEMENTATION}: ${impl}\n${TRAILER_UNIT}: ${unit}\n`);
      return git(root, 'rev-parse', 'HEAD').trim();
    };
    const u1 = commit('a.ts', 'impl', 'u1');
    commit('b.ts', 'other', 'u1');
    const u2 = commit('c.ts', 'impl', 'u2');
    const shas = await unitCommitShas(root, 'impl');
    expect(Object.fromEntries(shas)).toEqual({ u1, u2 });
  });
});
