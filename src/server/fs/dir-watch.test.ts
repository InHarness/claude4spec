import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DirWatch, type DirWatchEvent, type DirWatchMode } from './dir-watch.js';
import { isExcludedSubtree } from './watch-ignore.js';
import { namespaceExclusions } from '../roots/namespace.js';

/**
 * M40 2.1.60 (`vfyffo9a`) — the fs provider of a mount, against a real
 * filesystem: the whole subtree is observed, directory events expand into
 * per-file events, files are reported once settled, owner-declared exclusions
 * are dropped. Real system watches: every provider is closed in `afterEach`.
 */

const tmpDirs: string[] = [];
const watches: DirWatch[] = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m40-dw-'));
  tmpDirs.push(d);
  return d;
}

function watch(dir: string, exclude?: (rel: string, isDir?: boolean) => boolean, mode?: DirWatchMode): string[] {
  const log: string[] = [];
  watches.push(
    new DirWatch({
      dir,
      exclude,
      mode,
      onEvent: (event: DirWatchEvent, rel: string) => void log.push(`${event}:${rel}`),
      onError: (err) => {
        throw err;
      },
    }),
  );
  return log;
}

async function until(cond: () => boolean, timeoutMs = 4000, stepMs = 25): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return cond();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Rewrite a probe until the provider reports it — it is live and has listed the tree. */
async function waitLive(dir: string, log: string[]): Promise<void> {
  const probe = path.join(dir, 'probe.md');
  let live = false;
  for (let n = 0; n < 10 && !live; n++) {
    fs.writeFileSync(probe, `probe ${n}\n`);
    live = await until(() => log.some((e) => e.endsWith(':probe.md')), 1000);
  }
  expect(live).toBe(true);
  await sleep(200); // let a late probe echo pass
  log.length = 0;
}

afterEach(() => {
  for (const w of watches.splice(0)) w.close();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('M40 2.1.60 — the mount observes its whole subtree', () => {
  it('[ac:ac-katalog-z-plikami-przeniesiony-do-obs] a dir with files moved into the observed root emits `add` for each of its files', async () => {
    const dir = tmp();
    const outside = tmp();
    fs.mkdirSync(path.join(outside, 'pkg', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'pkg', 'a.md'), 'a\n');
    fs.writeFileSync(path.join(outside, 'pkg', 'nested', 'b.md'), 'b\n');
    const log = watch(dir);
    await waitLive(dir, log);

    fs.renameSync(path.join(outside, 'pkg'), path.join(dir, 'pkg'));

    expect(await until(() => log.length >= 2)).toBe(true);
    await sleep(300); // nothing else may follow
    expect([...log].sort()).toEqual(['add:pkg/a.md', 'add:pkg/nested/b.md']);
  });

  it('[ac:ac-katalog-z-plikami-przeniesiony-poza-o] a dir with files moved out of the observed root emits `unlink` for each of its files', async () => {
    const dir = tmp();
    const outside = tmp();
    fs.mkdirSync(path.join(dir, 'pkg', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pkg', 'a.md'), 'a\n');
    fs.writeFileSync(path.join(dir, 'pkg', 'nested', 'b.md'), 'b\n');
    const log = watch(dir);
    await waitLive(dir, log);

    fs.renameSync(path.join(dir, 'pkg'), path.join(outside, 'pkg'));

    expect(await until(() => log.length >= 2)).toBe(true);
    await sleep(300);
    expect([...log].sort()).toEqual(['unlink:pkg/a.md', 'unlink:pkg/nested/b.md']);

    // A file written into the moved-out dir is no longer observed.
    fs.writeFileSync(path.join(outside, 'pkg', 'c.md'), 'c\n');
    await sleep(400);
    expect(log.some((e) => e.includes('c.md'))).toBe(false);
  });

  it('[ac:ac-plik-utworzony-w-nowym-podkatalogu-ob] a file created in a new subdir of the observed root emits `add` without remounting the source', async () => {
    const dir = tmp();
    const log = watch(dir); // the one and only provider of this mount
    await waitLive(dir, log);

    fs.mkdirSync(path.join(dir, 'fresh', 'deeper'), { recursive: true });
    await sleep(200); // the new dirs are seen first, as their own event
    fs.writeFileSync(path.join(dir, 'fresh', 'deeper', 'x.md'), 'x\n');

    expect(await until(() => log.includes('add:fresh/deeper/x.md'))).toBe(true);
    // The same provider keeps observing the new dir: a later file there is reported too.
    fs.writeFileSync(path.join(dir, 'fresh', 'y.md'), 'y\n');
    expect(await until(() => log.includes('add:fresh/y.md'))).toBe(true);
  });

  it('[section:vfyffo9a] a file being written is reported once, after it has settled', async () => {
    const dir = tmp();
    const sizes: number[] = [];
    const file = path.join(dir, 'big.md');
    const log: string[] = [];
    watches.push(
      new DirWatch({
        dir,
        onEvent: (event, rel) => {
          log.push(`${event}:${rel}`);
          if (rel === 'big.md') sizes.push(fs.statSync(file).size);
        },
        onError: (err) => {
          throw err;
        },
      }),
    );
    await waitLive(dir, log);

    const fd = fs.openSync(file, 'w');
    for (let i = 0; i < 5; i++) {
      fs.writeSync(fd, 'x'.repeat(1000));
      await sleep(30); // well inside the settle window: every chunk re-arms it
    }
    fs.closeSync(fd);

    expect(await until(() => log.includes('add:big.md'))).toBe(true);
    await sleep(300);
    expect(log.filter((e) => e.endsWith(':big.md'))).toEqual(['add:big.md']);
    expect(sizes).toEqual([5000]);
  });

  it('[section:vfyffo9a] subtrees the owner excludes at mount produce no event', async () => {
    const dir = tmp();
    const log = watch(dir, isExcludedSubtree);
    await waitLive(dir, log);

    fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'x\n');
    fs.mkdirSync(path.join(dir, '.hidden'));
    fs.writeFileSync(path.join(dir, '.hidden', 'y.md'), 'y\n');
    fs.writeFileSync(path.join(dir, '.page.md.tmp'), 'tmp\n');
    fs.writeFileSync(path.join(dir, 'kept.md'), 'kept\n');

    expect(await until(() => log.includes('add:kept.md'))).toBe(true);
    await sleep(300);
    expect(log).toEqual(['add:kept.md']);
  });
});

/** System observations the process holds (`fs.watch` handles). */
function watchHandles(): number {
  return process.getActiveResourcesInfo().filter((r) => r === 'FSEventWrap').length;
}

function mkfile(dir: string, rel: string, text = 'x\n'): void {
  const abs = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

describe('M40 2.1.89 — exclusions of the mount (`vfyffo9a`, `tuy3l3eu`)', () => {
  it('[ac-katalog-wykluczony-z-mountu-nie-zajmu] directory variant: an excluded directory is not descended into, so it holds no system observation — neither at mount nor when it grows', async () => {
    const dir = tmp();
    mkfile(dir, 'kept/a.md');
    for (let i = 0; i < 10; i++) mkfile(dir, `node_modules/pkg${i}/lib/index.js`);
    mkfile(dir, 'out/deep/x/bundle.js');
    // The owner's exclusion: the heavy dirs + `out/` (a `.gitignore`-style pattern).
    const exclude = (rel: string) => isExcludedSubtree(rel) || rel === 'out' || rel.startsWith('out/');

    const log = watch(dir, exclude, 'per-directory');
    // The mount's own system observations (one `fs.watch` handle each): counted
    // on the provider itself, so handles other tests open or close in this
    // worker cannot move the number.
    const own = watches[watches.length - 1] as unknown as { watchers: Map<string, unknown> };
    await waitLive(dir, log);
    // One observation per NON-excluded directory: the mount dir and `kept`. The
    // 10×2 dirs under node_modules and the 3 under out hold none.
    expect([...own.watchers.keys()].sort()).toEqual(['', 'kept']);

    // The excluded dirs grow by 20 subdirectories: still no observation for them…
    for (let i = 0; i < 20; i++) mkfile(dir, `node_modules/new${i}/index.js`);
    mkfile(dir, 'out/more/y.js');
    await sleep(400);
    expect(own.watchers.size).toBe(2);
    // …while a new NON-excluded dir does get one (the counter measures the mount).
    mkfile(dir, 'kept/sub/b.md');
    expect(await until(() => log.includes('add:kept/sub/b.md'))).toBe(true);
    expect([...own.watchers.keys()].sort()).toEqual(['', 'kept', 'kept/sub']);
  });

  it('[ac-katalog-wykluczony-z-mountu-nie-zajmu] system variant: an excluded directory that grows adds no system observation to the mount', async () => {
    const dir = tmp();
    mkfile(dir, 'kept/a.md');
    const log = watch(dir, isExcludedSubtree);
    await waitLive(dir, log);
    const before = watchHandles();
    expect(before).toBeGreaterThan(0);

    for (let i = 0; i < 30; i++) mkfile(dir, `node_modules/pkg${i}/lib/index.js`);
    await sleep(400);
    expect(watchHandles()).toBeLessThanOrEqual(before);
    expect(log).toEqual([]);
  });

  it('[ac-zmiana-pliku-w-katalogu-wykluczonym-z] a change, add or delete of a file in an excluded directory gives no event — in both variants — while the same change outside it does', async () => {
    for (const mode of ['per-directory', 'recursive'] as const) {
      const dir = tmp();
      mkfile(dir, 'node_modules/pkg/index.js', 'v1\n');
      mkfile(dir, 'kept/a.md', 'v1\n');
      const log = watch(dir, isExcludedSubtree, mode);
      await waitLive(dir, log);

      fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'v2 changed\n');
      mkfile(dir, 'node_modules/pkg/added.js');
      mkfile(dir, 'node_modules/fresh/deep/new.js');
      fs.rmSync(path.join(dir, 'node_modules', 'pkg', 'added.js'));
      fs.writeFileSync(path.join(dir, 'kept', 'a.md'), 'v2 changed\n');

      expect(await until(() => log.includes('change:kept/a.md')), mode).toBe(true);
      await sleep(300);
      expect(log, mode).toEqual(['change:kept/a.md']);
    }
  });

  it("[ac-zmiana-pliku-w-katalogu-wykluczonym-z] exclusions from the root's .gitignore: a change of a file in a directory it ignores gives no event", async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, '.gitignore'), 'build-out/\n');
    mkfile(dir, 'build-out/app.js', 'v1\n');
    mkfile(dir, 'src/main.ts', 'v1\n');
    const ns = namespaceExclusions({ exclusions: ['**/node_modules/**', '.gitignore'] }, { id: 'sources', dir: '.' }, dir);
    const log = watch(dir, (rel) => ns.excludes(rel, true), 'per-directory');
    await waitLive(dir, log);

    fs.writeFileSync(path.join(dir, 'build-out', 'app.js'), 'v2 changed\n');
    mkfile(dir, 'build-out/chunk.js');
    fs.writeFileSync(path.join(dir, 'src', 'main.ts'), 'v2 changed\n');

    expect(await until(() => log.includes('change:src/main.ts'))).toBe(true);
    await sleep(300);
    expect(log).toEqual(['change:src/main.ts']);
  });
});

describe('M40 — the kind of a path decides a directory-only exclusion (root-kinds rev-0003)', () => {
  it("a `.gitignore` `build/` excludes a directory named build, not a plain file named build — in both variants", async () => {
    for (const mode of ['per-directory', 'recursive'] as const) {
      const dir = tmp();
      fs.writeFileSync(path.join(dir, '.gitignore'), 'build/\n');
      mkfile(dir, 'pkg/build/out.js', 'v1\n');
      const ns = namespaceExclusions({ exclusions: ['.gitignore'] }, { id: 'sources', dir: '.' }, dir);
      const log = watch(dir, (rel, isDir) => ns.excludes(rel, isDir ?? false), mode);
      await waitLive(dir, log);
      fs.writeFileSync(path.join(dir, 'build'), 'a plain file\n');
      mkfile(dir, 'pkg/build/more.js', 'v1\n');
      mkfile(dir, 'other/build/x.js', 'v1\n');
      expect(await until(() => log.includes('add:build')), mode).toBe(true);
      await sleep(300);
      expect(log.filter((e) => e.includes('build/')), mode).toEqual([]);
    }
  });
});
