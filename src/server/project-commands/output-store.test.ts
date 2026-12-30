/**
 * 2.2.47 — M68 `nr8w64oi` (Zachowane wyjście), `edzces61` (Project Scoping):
 * the per-thread temp store of retained command output, and the executor's
 * retained executions (executionId, short fragment).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COMMAND_DEADLINE_RESERVE_MS, executeProjectCommand, RETAINED_FRAGMENT_CHAR_LIMIT, ShortOutputClip } from './executor.js';
import {
  EXECUTION_ID_PREFIX,
  RETAINED_OUTPUT_DIR_PREFIX,
  RetainedOutputStore,
  cleanOrphanedOutputDirs,
  countLines,
} from './output-store.js';

const posix = process.platform !== 'win32';

let base: string;
let project: string;
let store: RetainedOutputStore;
beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-out-base-')));
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-out-project-')));
  store = new RetainedOutputStore({ baseDir: base });
});
afterEach(() => {
  store.clear();
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

function write(s: RetainedOutputStore, threadId: string, text: string): string {
  const w = s.begin(threadId);
  w.push(text);
  w.end();
  return w.executionId;
}

describe('retained output store (M68 nr8w64oi)', () => {
  it('keeps the whole stream in one file outside the project, with an opaque id', () => {
    const id = write(store, 't1', 'a\nb\nc');
    expect(id.startsWith(EXECUTION_ID_PREFIX)).toBe(true);
    expect(id).toMatch(/^cx_[0-9a-f]{24}$/);
    expect(write(store, 't1', 'x')).not.toBe(id);
    expect(store.read('t1', id)).toEqual({ executionId: id, commandId: null, text: 'a\nb\nc', lines: 3, chars: 5 });
    expect(store.dir).not.toBeNull();
    expect(path.dirname(store.dir!)).toBe(base);
    expect(path.basename(store.dir!).startsWith(`${RETAINED_OUTPUT_DIR_PREFIX}${process.pid}-`)).toBe(true);
  });

  it('C-RT1 beyond the per-thread limit the oldest output is evicted', () => {
    const small = new RetainedOutputStore({ baseDir: base, perThreadLimit: 2 });
    try {
      const first = write(small, 't1', 'one');
      const second = write(small, 't1', 'two');
      const other = write(small, 't2', 'other');
      const third = write(small, 't1', 'three');
      expect(small.read('t1', first)).toBeNull();
      expect(small.read('t1', second)?.text).toBe('two');
      expect(small.read('t1', third)?.text).toBe('three');
      expect(small.executionIds('t1')).toEqual([second, third]);
      // Another thread's outputs are not counted against this thread's limit.
      expect(small.read('t2', other)?.text).toBe('other');
      // The evicted file is removed.
      expect(fs.readdirSync(small.dir!).sort()).toEqual([`${second}.log`, `${third}.log`, `${other}.log`].sort());
    } finally {
      small.clear();
    }
  });

  it("another thread's id reads as unknown", () => {
    const id = write(store, 't1', 'secret');
    expect(store.read('t2', id)).toBeNull();
    expect(store.read('t1', 'cx_000000000000000000000000')).toBeNull();
    expect(store.read('t1', id)?.text).toBe('secret');
  });

  it('caps the stored output at a fixed size and leaves it unchanged after end', () => {
    const capped = new RetainedOutputStore({ baseDir: base, maxChars: 10 });
    try {
      const w = capped.begin('t1');
      w.push('0123456789abcdef');
      w.push('more');
      w.end();
      w.push('after end');
      const r = capped.read('t1', w.executionId)!;
      expect(r.text.startsWith('0123456789\n')).toBe(true);
      expect(r.text).toContain('cut at 10 characters');
      expect(r.text).not.toContain('more');
      expect(r.text).not.toContain('after end');
    } finally {
      capped.clear();
    }
  });

  it('clear removes every output and the directory', () => {
    const id = write(store, 't1', 'x');
    const dir = store.dir!;
    store.clear();
    expect(fs.existsSync(dir)).toBe(false);
    expect(store.read('t1', id)).toBeNull();
  });

  it('cleans directories orphaned by dead processes, keeping live ones and its own', () => {
    const dead = path.join(base, `${RETAINED_OUTPUT_DIR_PREFIX}999999-abc`);
    const alive = path.join(base, `${RETAINED_OUTPUT_DIR_PREFIX}888888-def`);
    const own = path.join(base, `${RETAINED_OUTPUT_DIR_PREFIX}${process.pid}-ghi`);
    const foreign = path.join(base, 'something-else-999999-x');
    for (const d of [dead, alive, own, foreign]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(dead, 'cx_1.log'), 'old');
    const removed = cleanOrphanedOutputDirs(base, (pid) => pid === 888888);
    expect(removed).toEqual([path.basename(dead)]);
    expect(fs.existsSync(dead)).toBe(false);
    for (const d of [alive, own, foreign]) expect(fs.existsSync(d)).toBe(true);
  });

  it('countLines counts a last line without a newline', () => {
    expect(countLines('')).toBe(0);
    expect(countLines('a')).toBe(1);
    expect(countLines('a\n')).toBe(1);
    expect(countLines('a\nb')).toBe(2);
  });
});

describe('short fragment of a retained execution (M68 ek6cb95o)', () => {
  it('keeps a short output whole', () => {
    const clip = new ShortOutputClip();
    clip.push('a\nb\n');
    expect(clip.text()).toBe('a\nb\n');
    expect(clip.truncated).toBe(false);
    expect(clip.lines).toBe(2);
  });

  it('cuts to about 20 head and 40 tail lines', () => {
    const clip = new ShortOutputClip();
    const all = Array.from({ length: 200 }, (_, i) => `line ${i + 1}\n`).join('');
    clip.push(all.slice(0, 777));
    clip.push(all.slice(777));
    const text = clip.text();
    expect(clip.truncated).toBe(true);
    expect(clip.lines).toBe(200);
    expect(text.startsWith('line 1\n')).toBe(true);
    expect(text).toContain('line 20\n');
    expect(text).not.toContain('line 21\n');
    expect(text).not.toContain('line 160\n');
    expect(text).toContain('line 161\n');
    expect(text.endsWith('line 200\n')).toBe(true);
  });

  it('keeps within the character limit for long lines', () => {
    const clip = new ShortOutputClip();
    clip.push(`${'x'.repeat(50_000)}\n${'y'.repeat(50_000)}\n`);
    expect(clip.truncated).toBe(true);
    expect(clip.text().length).toBeLessThan(RETAINED_FRAGMENT_CHAR_LIMIT + 200);
  });
});

describe.runIf(posix)('retained executions (M68 nr8w64oi)', () => {
  it('a retained execution gets an executionId, a short fragment and the whole output retained', async () => {
    const r = await executeProjectCommand(
      { run: 'i=1; while [ $i -le 200 ]; do echo "line $i"; i=$((i+1)); done', timeoutSeconds: 20 },
      { cwd: project, retain: { threadId: 't1', store } },
    );
    expect(r.exitCode).toBe(0);
    expect(r.executionId).toMatch(/^cx_/);
    expect(r.truncated).toBe(true);
    expect(r.lines).toBe(200);
    expect(r.output).toContain('line 1\n');
    expect(r.output).not.toContain('line 100\n');
    expect(r.output).toContain('line 200');
    const kept = store.read('t1', r.executionId!)!;
    expect(kept.lines).toBe(200);
    expect(kept.text).toContain('line 100\n');
    expect(store.read('t2', r.executionId!)).toBeNull();
  });

  it('a non-retained execution has no executionId and keeps the long fragment', async () => {
    const r = await executeProjectCommand(
      { run: 'i=1; while [ $i -le 200 ]; do echo "line $i"; i=$((i+1)); done', timeoutSeconds: 20 },
      { cwd: project },
    );
    expect(r.executionId).toBeUndefined();
    expect(r.truncated).toBe(false);
    expect(r.output).toContain('line 100\n');
  });

  it('a not-started retained execution still gets an executionId with empty retained output', async () => {
    const now = 1_000_000;
    const r = await executeProjectCommand(
      { run: 'echo never', timeoutSeconds: 20 },
      { cwd: project, retain: { threadId: 't1', store }, deadline: now + COMMAND_DEADLINE_RESERVE_MS, now: () => now },
    );
    expect(r.timeoutCause).toBe('deadline');
    expect(r.executionId).toMatch(/^cx_/);
    expect(store.read('t1', r.executionId!)).toEqual({ executionId: r.executionId, commandId: null, text: '', lines: 0, chars: 0 });
  });

  it('C-RT2 retention does not change the working tree', async () => {
    const git = (...args: string[]) => spawnSync('git', args, { cwd: project, encoding: 'utf8' });
    expect(git('init', '-q').status).toBe(0);
    fs.writeFileSync(path.join(project, 'tracked.txt'), 'x\n');
    const before = git('status', '--porcelain', '--untracked-files=all', '--ignored').stdout;
    const r = await executeProjectCommand(
      { run: 'echo out; echo err >&2', timeoutSeconds: 20 },
      { cwd: project, retain: { threadId: 't1', store } },
    );
    expect(r.exitCode).toBe(0);
    expect(store.read('t1', r.executionId!)?.text).toContain('out');
    const after = git('status', '--porcelain', '--untracked-files=all', '--ignored').stdout;
    expect(after).toBe(before);
    expect(store.dir!.startsWith(project)).toBe(false);
  });
});
