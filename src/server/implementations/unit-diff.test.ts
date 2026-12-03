/**
 * 2.1.106 — M65 (Brief Implementation): `unitDiff`, the chunks of the diff
 * text matched to `files[]` by their header paths, over real temporary git
 * repositories — the cases where one file has more than one `diff --git`
 * chunk (a type change) and the counts and the budget still hold.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { unitDiff } from './unit-diff.js';
import { implementationAbsPath, implementationsRoot, type ImplementationsRoot } from './implementations-root.js';
import { RootRegistry } from '../roots/registry.js';

/** The `implementations` root of a `code-write` project at `projectDir`, resolved from the registry by kind. */
function implOf(projectDir: string): ImplementationsRoot {
  const registry = new RootRegistry([{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }], {
    capabilities: new Set(['code-root', 'code-write']),
  });
  return implementationsRoot(projectDir, registry)!;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeRepo(files: Record<string, string>): { root: string; base: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-unit-diff-'));
  dirs.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return { root, base: git(root, 'rev-parse', 'HEAD').trim() };
}

const GONE = 'export const g1 = 1;\nexport const g2 = 2;\nexport const g3 = 3;\nexport const g4 = 4;\n';

/** A file turned into a symlink: one `T` entry of `--name-status`, two `diff --git` chunks. */
function typeChange(root: string, rel: string, target: string): void {
  fs.rmSync(path.join(root, rel));
  fs.symlinkSync(target, path.join(root, rel));
}

describe('M65 unit diff — without the implementations root (2.1.107, on2dufms)', () => {
  it('[entity:implementation-tools-get-unit-diff] the directory of the `implementations` root, from its registry entry, is left out of the diff — tracked and untracked files alike', async () => {
    const { root, base } = makeRepo({ 'src/a.ts': 'a\n', '.claude4spec/implementations/v1.json': '{}\n' });
    const impl = implOf(root);
    fs.writeFileSync(implementationAbsPath(impl, 'v1'), '{ "changed": true }\n');
    fs.writeFileSync(implementationAbsPath(impl, 'v2'), '{}\n');
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'A\n');

    const r = await unitDiff(root, impl, base);
    expect(r.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(r.diff).not.toContain('implementations');
  });

  it('no assumption that the root lies under the code root: a root beside it (code root `app/`) is excluded where it is', async () => {
    const { root: top, base } = makeRepo({ 'app/a.ts': 'a\n', 'app/records/keep.ts': 'k\n' });
    const codeRoot = path.join(top, 'app');
    // A root whose directory is not `<code root>/.claude4spec/implementations`.
    const impl: ImplementationsRoot = { rootId: 'implementations', dir: path.join(codeRoot, 'records', 'impl') };
    fs.mkdirSync(impl.dir, { recursive: true });
    fs.writeFileSync(implementationAbsPath(impl, 'v1'), '{}\n');
    fs.writeFileSync(path.join(codeRoot, 'records', 'keep.ts'), 'K\n');
    // `.claude4spec/implementations/` under the code root is no longer special: it is the unit's file here.
    fs.mkdirSync(path.join(codeRoot, '.claude4spec', 'implementations'), { recursive: true });
    fs.writeFileSync(path.join(codeRoot, '.claude4spec', 'implementations', 'x.json'), '{}\n');

    const r = await unitDiff(codeRoot, impl, base);
    expect(r.files.map((f) => f.path)).toEqual(['app/.claude4spec/implementations/x.json', 'app/records/keep.ts']);
  });
});

describe('M65 unit diff — chunks matched to files by their header paths (2.1.106)', () => {
  it('a type change (file → symlink) is one file with both chunks, its counts summed; the files after it keep their own counts and text', async () => {
    const { root, base } = makeRepo({ 'src/a.ts': 'one\ntwo\n', 'src/b.ts': 'x\n', 'src/c.ts': 'c\n' });
    typeChange(root, 'src/a.ts', 'b.ts');
    fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'x\ny\nz\n');
    fs.writeFileSync(path.join(root, 'src', 'c.ts'), 'C\n');
    // the mis-alignment the old positional match tripped on: 3 entries, 4 chunks
    expect(git(root, 'diff', '--name-status', base).trim().split('\n')).toHaveLength(3);
    expect(git(root, 'diff', base).match(/^diff --git /gm)).toHaveLength(4);

    const r = await unitDiff(root, implOf(root), base);
    expect(r.files).toEqual([
      { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 2 },
      { path: 'src/b.ts', status: 'modified', additions: 2, deletions: 0 },
      { path: 'src/c.ts', status: 'modified', additions: 1, deletions: 1 },
    ]);
    expect(r.truncated).toBeUndefined();
    expect(r.diff!.match(/^diff --git a\/src\/a\.ts b\/src\/a\.ts$/gm)).toHaveLength(2);
    expect(r.diff).toContain('+y\n+z\n');

    // `path` narrows to the type-changed file with both of its chunks, and nothing of the others.
    const only = await unitDiff(root, implOf(root), base, { path: 'src/a.ts' });
    expect(only.files).toEqual([r.files[0]]);
    expect(only.diff).toContain('deleted file mode 100644');
    expect(only.diff).toContain('new file mode 120000');
    expect(only.diff).not.toContain('src/b.ts b/src/b.ts');
  });

  it('with a type change the budget still holds: the answer ends on a whole file with `truncated` and `nextPath`, and `fromPath` gives the rest', async () => {
    const big = (n: string) => `${`export const ${n} = '${'x'.repeat(200)}';\n`.repeat(3)}`;
    const { root, base } = makeRepo({ 'src/a.ts': 'one\ntwo\n', 'src/b1.ts': 'b1\n', 'src/b2.ts': 'b2\n' });
    typeChange(root, 'src/a.ts', 'b1.ts');
    fs.writeFileSync(path.join(root, 'src', 'b1.ts'), big('b1'));
    fs.writeFileSync(path.join(root, 'src', 'b2.ts'), big('b2'));

    const first = await unitDiff(root, implOf(root), base, { budgetChars: 1800 });
    expect(first.truncated).toBe(true);
    const shown = first.files.map((f) => f.path);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(3);
    for (const p of shown) expect(first.diff).toContain(`diff --git a/${p} b/${p}`);
    expect(first.nextPath).toBe(['src/a.ts', 'src/b1.ts', 'src/b2.ts'][shown.length]);
    expect(first.diff).not.toContain(`b/${first.nextPath}`);
    // the stat counts are the real ones, not 0/0
    expect(first.files[0]).toEqual({ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 2 });

    const rest = await unitDiff(root, implOf(root), base, { fromPath: first.nextPath! });
    expect(rest.files[0]!.path).toBe(first.nextPath);
    for (const f of rest.files) expect(f.additions).toBe(3);
  });

  it('paths with a space and with a non-ASCII letter (C-quoted in the header) and a move of an untracked file get their own chunk and counts', async () => {
    const { root, base } = makeRepo({ 'sp ace/f b.txt': 'q\n', 'ż.txt': 'z\n', 'src/gone.ts': GONE });
    fs.writeFileSync(path.join(root, 'sp ace', 'f b.txt'), 'q\nw\n');
    fs.mkdirSync(path.join(root, 'src', 'lib'));
    fs.renameSync(path.join(root, 'src', 'gone.ts'), path.join(root, 'src', 'lib', 'kept.ts'));
    typeChange(root, 'ż.txt', 'sp ace/f b.txt');
    fs.writeFileSync(path.join(root, 'src', 'lib', 'kept.ts'), `${GONE}export const h = 2;\n`);

    const r = await unitDiff(root, implOf(root), base);
    expect(r.files).toEqual([
      { path: 'sp ace/f b.txt', status: 'modified', additions: 1, deletions: 0 },
      { path: 'src/lib/kept.ts', status: 'renamed', from: 'src/gone.ts', additions: 1, deletions: 0 },
      { path: 'ż.txt', status: 'modified', additions: 1, deletions: 1 },
    ]);
    const stat = await unitDiff(root, implOf(root), base, { stat: true });
    expect(stat).toEqual({ files: r.files });
  });
});
