import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openBlobReader } from './git-blob-reader.js';

/**
 * `openBlobReader` — many files at given states through ONE `git cat-file
 * --batch` process, with the contract of `GitService.showFile(state, absPath)`.
 */
describe('openBlobReader', () => {
  let dir: string;
  let c1: string;
  let c2: string;

  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir }).toString().trim();

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-blob-reader-')));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    fs.mkdirSync(path.join(dir, 'pages', 'with space'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# A\n\nfirst\n');
    fs.writeFileSync(path.join(dir, 'pages', 'with space', 'zażółć.md'), 'gęś — ünïcödé\n');
    fs.writeFileSync(path.join(dir, 'empty.txt'), '');
    fs.writeFileSync(path.join(dir, 'no-newline.txt'), 'tail without newline');
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
    c1 = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(dir, 'pages', 'a.md'), '# A\n\nsecond\n');
    fs.writeFileSync(path.join(dir, 'pages', 'new.md'), 'new\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'two');
    c2 = git('rev-parse', 'HEAD');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const neverFallback = () => vi.fn(async () => {
    throw new Error('fallback must not run');
  });

  it('reads files at different states, exactly as `git show` prints them', async () => {
    const fallback = neverFallback();
    const reader = openBlobReader(dir, fallback);
    const abs = (rel: string) => path.join(dir, rel);
    try {
      expect(await reader.read(c1, abs('pages/a.md'))).toBe('# A\n\nfirst\n');
      expect(await reader.read(c2, abs('pages/a.md'))).toBe('# A\n\nsecond\n');
      expect(await reader.read(`${c2}~1`, abs('pages/a.md'))).toBe('# A\n\nfirst\n');
      expect(await reader.read(c1, abs('pages/with space/zażółć.md'))).toBe('gęś — ünïcödé\n');
      expect(await reader.read(c1, abs('empty.txt'))).toBe('');
      expect(await reader.read(c1, abs('no-newline.txt'))).toBe('tail without newline');
      for (const rel of ['pages/a.md', 'pages/with space/zażółć.md', 'no-newline.txt']) {
        expect(await reader.read(c2, abs(rel))).toBe(git('show', `${c2}:${rel}`) + (rel === 'no-newline.txt' ? '' : '\n'));
      }
    } finally {
      reader.close();
    }
    expect(fallback).not.toHaveBeenCalled();
  });

  it('answers null for a file absent at that state, a directory, an unknown state and a path outside the root', async () => {
    const reader = openBlobReader(dir, neverFallback());
    try {
      expect(await reader.read(c1, path.join(dir, 'pages', 'new.md'))).toBeNull();
      expect(await reader.read(c1, path.join(dir, 'pages'))).toBeNull();
      expect(await reader.read('0000000000000000000000000000000000000000', path.join(dir, 'pages', 'a.md'))).toBeNull();
      expect(await reader.read(c1, path.join(os.tmpdir(), 'elsewhere.md'))).toBeNull();
      // Still in sync after the misses.
      expect(await reader.read(c2, path.join(dir, 'pages', 'new.md'))).toBe('new\n');
    } finally {
      reader.close();
    }
  });

  it('keeps answers in order under many concurrent reads', async () => {
    const reader = openBlobReader(dir, neverFallback());
    const asks = Array.from({ length: 200 }, (_, i) => {
      const state = i % 2 === 0 ? c1 : c2;
      const rel = ['pages/a.md', 'pages/new.md', 'empty.txt'][i % 3]!;
      return { state, rel };
    });
    try {
      const got = await Promise.all(asks.map((a) => reader.read(a.state, path.join(dir, a.rel))));
      got.forEach((text, i) => {
        const { state, rel } = asks[i]!;
        const expected = state === c1
          ? { 'pages/a.md': '# A\n\nfirst\n', 'pages/new.md': null, 'empty.txt': '' }[rel]
          : { 'pages/a.md': '# A\n\nsecond\n', 'pages/new.md': 'new\n', 'empty.txt': '' }[rel];
        expect(text).toBe(expected);
      });
    } finally {
      reader.close();
    }
  });

  it('falls back per file when the batch process cannot run, and after close()', async () => {
    const fallback = vi.fn(async (state: string, absPath: string) => `fallback:${state}:${path.basename(absPath)}`);
    // A root that is no repository: `cat-file` exits at once.
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-blob-reader-norepo-')));
    try {
      const broken = openBlobReader(outside, fallback);
      expect(await broken.read('HEAD', path.join(outside, 'x.md'))).toBe('fallback:HEAD:x.md');
      broken.close();
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }

    const reader = openBlobReader(dir, fallback);
    expect(await reader.read(c1, path.join(dir, 'pages', 'a.md'))).toBe('# A\n\nfirst\n');
    reader.close();
    expect(await reader.read(c1, path.join(dir, 'pages', 'a.md'))).toBe(`fallback:${c1}:a.md`);
  });
});
