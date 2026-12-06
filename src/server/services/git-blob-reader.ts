import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Reads many files at given states of ONE repository through a single
 * `git cat-file --batch` process, instead of one `git show <state>:<path>`
 * process per file.
 *
 * Why: a release snapshot or a two-state delta reads thousands of files (every
 * entity of a large spec). Spawning a process per file kept the server's event
 * loop busy for minutes per `release_diff` call and starved every other request
 * (e.g. `search_code` running out of its time budget).
 *
 * Contract — the same as `GitService.showFile(state, absPath, repo)`:
 *   - `absPath` is realpath'd (a missing file keeps the as-given path) and made
 *     relative to the repository root; a path outside the root → `null`;
 *   - a file absent at that state → `null`;
 *   - never throws.
 * One difference: an object that is not a blob (a directory) → `null`, where
 * `git show` would print a tree listing. Callers only read files.
 *
 * Requests are answered strictly in order (the batch protocol is a FIFO), so any
 * number of concurrent `read()` calls is safe. If the process cannot start or
 * dies, the pending and all later reads fall back to `fallback` (one process per
 * file — the old path), so a failure here only costs speed, never correctness.
 */
export interface BlobReader {
  read(state: string, absPath: string): Promise<string | null>;
  /**
   * 2.1.121 (M17 `87eua06x`) — the same read as bytes, for a file that may be
   * binary (the `files` dimension of a release delta): its size is the blob's,
   * not that of a UTF-8 decoding. Optional so a reader without it stays one.
   */
  readBytes?(state: string, absPath: string): Promise<Buffer | null>;
  /** Ends the batch process. Reads after `close()` use the fallback. */
  close(): void;
}

type Fallback = (state: string, absPath: string) => Promise<string | null>;

interface Pending {
  state: string;
  absPath: string;
  /** The body as bytes (`readBytes`), not as text. */
  raw: boolean;
  resolve: (value: string | Buffer | null) => void;
}

/** The fallback's answer as the pending read wants it. */
function viaFallback(fallback: Fallback, p: Pick<Pending, 'state' | 'absPath' | 'raw'>): Promise<string | Buffer | null> {
  return fallback(p.state, p.absPath).then((t) => (t === null || !p.raw ? t : Buffer.from(t, 'utf8')));
}

export function openBlobReader(rootPath: string, fallback: Fallback): BlobReader {
  let child: ChildProcessWithoutNullStreams | null = null;
  let broken = false;
  let closed = false;
  const queue: Pending[] = [];
  let buf: Buffer = Buffer.alloc(0);

  const fail = (): void => {
    if (broken) return;
    broken = true;
    const stranded = queue.splice(0);
    for (const p of stranded) void viaFallback(fallback, p).then(p.resolve, () => p.resolve(null));
    try {
      child?.stdin.destroy();
      child?.kill();
    } catch {
      // already gone
    }
    child = null;
  };

  /** Consumes every complete response at the front of `buf`. */
  const drain = (): void => {
    while (queue.length > 0) {
      const nl = buf.indexOf(0x0a);
      if (nl === -1) return;
      const header = buf.subarray(0, nl).toString('utf8');
      // `<object> missing` / `<object> ambiguous` carry no body.
      if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
        buf = buf.subarray(nl + 1);
        queue.shift()!.resolve(null);
        continue;
      }
      const m = /^[0-9a-f]+ (\S+) (\d+)$/.exec(header);
      if (!m) {
        // Out of sync with the protocol — stop trusting the stream.
        fail();
        return;
      }
      const size = Number(m[2]);
      const end = nl + 1 + size;
      if (buf.length < end + 1) return; // body (+ its trailing newline) not complete yet
      const body = buf.subarray(nl + 1, end);
      buf = buf.subarray(end + 1);
      const pending = queue.shift()!;
      pending.resolve(m[1] === 'blob' ? (pending.raw ? Buffer.from(body) : body.toString('utf8')) : null);
    }
  };

  const start = (): ChildProcessWithoutNullStreams | null => {
    if (broken) return null;
    if (child) return child;
    try {
      const c = spawn('git', ['cat-file', '--batch'], { cwd: rootPath, stdio: ['pipe', 'pipe', 'pipe'] });
      c.stdout.on('data', (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        drain();
      });
      c.stderr.resume();
      c.on('error', fail);
      c.stdin.on('error', fail);
      c.on('close', () => {
        if (queue.length > 0) fail();
        child = null;
      });
      child = c;
      return c;
    } catch {
      fail();
      return null;
    }
  };

  const relOf = (absPath: string): string | null => {
    let real: string;
    try {
      real = fs.realpathSync(absPath);
    } catch {
      real = absPath;
    }
    const rel = path.relative(rootPath, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel;
  };

  const request = (state: string, absPath: string, raw: boolean): Promise<string | Buffer | null> => {
    const rel = relOf(absPath);
    if (rel === null) return Promise.resolve(null);
    // A newline cannot be expressed on one batch line — take the old path.
    if (rel.includes('\n') || state.includes('\n')) return viaFallback(fallback, { state, absPath, raw });
    const c = closed ? null : start();
    if (!c) return viaFallback(fallback, { state, absPath, raw });
    return new Promise<string | Buffer | null>((resolve) => {
      queue.push({ state, absPath, raw, resolve });
      c.stdin.write(`${state}:${rel}\n`);
    });
  };

  return {
    read(state, absPath) {
      return request(state, absPath, false) as Promise<string | null>;
    },
    readBytes(state, absPath) {
      return request(state, absPath, true) as Promise<Buffer | null>;
    },
    close() {
      closed = true;
      // git answers what is already queued, then exits on end of input.
      try {
        child?.stdin.end();
      } catch {
        // already gone
      }
    },
  };
}
