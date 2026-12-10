import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileWatchRuntime, type WatchScope, type WatchSubscriber } from './watcher.js';
import { RecordStore, RecordConflictError, RecordPathError, RecordTargetExistsError } from './record-store.js';
import { markdownAdapter, jsonAdapter, bytesAdapter, type MarkdownRecord } from './record-adapters.js';
import { runMultiFileOperation, MultiFileOperationError } from './multi-file-operation.js';
import crypto from 'node:crypto';

/**
 * M42 — the six steps, and the two properties that are only true because they
 * run under one lock.
 *
 * Driven with `fsEvents: false`: nothing here is about the file provider. The
 * primitive's contract is stated without reference to the fs provider, and the cases
 * that genuinely need a provider live in `watcher.fs.test.ts`.
 */

const tmpDirs: string[] = [];
const runtimes: FileWatchRuntime[] = [];
const SOURCE = 'pages:pages';
const CTX: WatchScope = 'context:p1';

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m42-'));
  tmpDirs.push(d);
  return d;
}

function harness(): { store: RecordStore<MarkdownRecord>; runtime: FileWatchRuntime; dir: string } {
  const dir = tmp();
  const runtime = new FileWatchRuntime({ fsEvents: false });
  runtimes.push(runtime);
  runtime.mountSource({ source: SOURCE, dir, scope: CTX });
  const store = new RecordStore<MarkdownRecord>({
    registrar: runtime.scoped(CTX),
    source: SOURCE,
    dir,
    adapter: markdownAdapter,
    validatePath: (relPath) => {
      if (!/\.mdx?$/.test(relPath)) throw new RecordPathError(`only .md / .mdx paths allowed: ${relPath}`);
    },
  });
  return { store, runtime, dir };
}

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close();
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('M42 — the write sequence', () => {
  it('[ac:ac-odpowiedz-operacji-zapisu-niesie-hash] runs the chain in-band and answers with the hash and content of the state after write-back, not of the commit', async () => {
    const { store, runtime, dir } = harness();
    // A write-back that rewrites the very file the chain is handling — anchor
    // injection, in miniature. Under the new phase order it runs FIRST, and the
    // answer must carry what IT left, not what the caller sent.
    const injector: WatchSubscriber = {
      onChange: async (_scope, _source, relPath) => {
        const raw = fs.readFileSync(path.join(dir, relPath), 'utf-8');
        if (raw.includes('injected')) return;
        await store.write(relPath, { raw: `${raw}\ninjected\n` });
      },
      onUnlink: () => {},
    };
    runtime.subscribe(SOURCE, injector, { id: 'm06-anchor-injection', phase: 'write-back', scope: CTX });

    const res = await store.write('a.md', { body: '# A\n' });
    expect(res.content).toContain('injected');
    expect(res.hash).toBe(markdownAdapter.hash(fs.readFileSync(path.join(dir, 'a.md'), 'utf-8')));
    // The point of returning content at all: the hash alone could not have told
    // the caller its own text is no longer what is on disk.
    expect(res.content).not.toBe('# A\n');
    expect(res.hash).not.toBe(markdownAdapter.hash('# A\n'));
    // [section:f1sxk5gl] no version number: the owner of a source with a
    // version track adds it to its own operation's answer.
    expect(Object.keys(res).sort()).toEqual(['content', 'hash', 'record', 'staleProjections']);
  });

  it('a write-back into the chain’s own file neither deadlocks nor starts a second chain', async () => {
    const { store, runtime, dir } = harness();
    const chains: string[] = [];
    runtime.subscribe(
      SOURCE,
      {
        onChange: async (_s, _src, relPath) => {
          const raw = fs.readFileSync(path.join(dir, relPath), 'utf-8');
          if (raw.includes('once')) return;
          await store.write(relPath, { raw: `${raw}once\n` });
        },
        onUnlink: () => {},
      },
      { id: 'wb', phase: 'write-back', scope: CTX },
    );
    runtime.subscribe(
      SOURCE,
      { onChange: (_s, _src, relPath) => void chains.push(relPath), onUnlink: () => {} },
      { id: 'cap', phase: 'capture', scope: CTX },
    );

    // Would hang if the nested write re-took the path mutex the outer write holds.
    await store.write('a.md', { body: 'x\n' });
    expect(chains).toEqual(['a.md']);
  });

  it('refuses a stale expectedHash, and reports the state that is actually there', async () => {
    const { store } = harness();
    const first = await store.write('a.md', { body: 'one\n' });
    await expect(store.write('a.md', { body: 'two\n' }, { expectedHash: 'stale' })).rejects.toThrow(
      RecordConflictError,
    );
    await expect(store.write('a.md', { body: 'two\n' }, { expectedHash: 'stale' })).rejects.toMatchObject({
      currentHash: first.hash,
      currentContent: 'one\n',
    });
    // The refusal is CLEAN: nothing was written.
    expect(store.readRaw('a.md')).toBe('one\n');
  });

  it('[ac:ac-zapis-z-oczekiwaniem-braku-pliku-gdy] a write expecting no file, when the file exists, ends in a conflict and writes nothing', async () => {
    const { store, runtime, dir } = harness();
    const captured: string[] = [];
    runtime.subscribe(
      SOURCE,
      { onChange: (_s, _src, p) => void captured.push(p), onUnlink: () => {} },
      { id: 'cap', phase: 'capture', scope: CTX },
    );
    fs.writeFileSync(path.join(dir, 'a.md'), 'theirs\n');

    await expect(store.write('a.md', { body: 'mine\n' }, { expectAbsent: true })).rejects.toMatchObject({
      name: 'RecordConflictError',
      currentHash: markdownAdapter.hash('theirs\n'),
      currentContent: 'theirs\n',
    });
    // Refused in step 1: no overwrite, no chain.
    expect(fs.readFileSync(path.join(dir, 'a.md'), 'utf-8')).toBe('theirs\n');
    expect(captured).toEqual([]);

    // Absent — the expectation holds and the write creates the file.
    const created = await store.write('b.md', { body: 'new\n' }, { expectAbsent: true });
    expect(created.content).toBe('new\n');
  });

  it('[ac:ac-zapis-z-oczekiwaniem-braku-pliku-gdy] the absence is checked under the path lock: of two creators of one path the second gets a conflict', async () => {
    const { store } = harness();
    // Both callers looked and saw no file. Serialized on the path, the second
    // is checked against what the first left — a conflict, not an overwrite.
    const results = await Promise.allSettled([
      store.write('a.md', { body: 'first\n' }, { expectAbsent: true }),
      store.write('a.md', { body: 'second\n' }, { expectAbsent: true }),
    ]);
    expect(results[0]!.status).toBe('fulfilled');
    expect(results[1]!.status).toBe('rejected');
    expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(RecordConflictError);
    expect(store.readRaw('a.md')).toBe('first\n');
  });

  it('treats an absent file as no conflict — a write doubles as create-or-replace', async () => {
    const { store } = harness();
    const res = await store.write('new.md', { body: 'hi\n' }, { expectedHash: 'whatever' });
    expect(res.content).toBe('hi\n');
  });

  it('serializes two concurrent writes on one path, so the loser gets an ordinary conflict', async () => {
    const { store } = harness();
    const base = await store.write('a.md', { body: 'base\n' });

    // Both declare the SAME state. Serialized rather than refused: the second
    // waits for the first to fully settle and is then checked against what it
    // actually left — which is the intended outcome, not a lost update.
    const results = await Promise.allSettled([
      store.write('a.md', { body: 'first\n' }, { expectedHash: base.hash }),
      store.write('a.md', { body: 'second\n' }, { expectedHash: base.hash }),
    ]);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(RecordConflictError);
    // Whichever won, the file is one of the two writes whole — never interleaved.
    expect(['first\n', 'second\n']).toContain(store.readRaw('a.md'));
  });

  it('lets different paths in one source write in parallel', async () => {
    const { store } = harness();
    await Promise.all([store.write('a.md', { body: 'a\n' }), store.write('b.md', { body: 'b\n' })]);
    expect(store.readRaw('a.md')).toBe('a\n');
    expect(store.readRaw('b.md')).toBe('b\n');
  });

  it('refuses a path outside the source directory before serializing anything', async () => {
    const { store } = harness();
    await expect(store.write('../escape.md', { body: 'x' })).rejects.toThrow(RecordPathError);
    await expect(store.write('notes.txt', { body: 'x' })).rejects.toThrow(RecordPathError);
  });

  it('an adapter that throws leaves no trace at all — the one failure before the commit', async () => {
    const dir = tmp();
    const runtime = new FileWatchRuntime({ fsEvents: false });
    runtimes.push(runtime);
    runtime.mountSource({ source: SOURCE, dir, scope: CTX });
    const ran: string[] = [];
    runtime.subscribe(
      SOURCE,
      { onChange: () => void ran.push('cap'), onUnlink: () => {} },
      { id: 'cap', phase: 'capture', scope: CTX },
    );
    const store = new RecordStore<MarkdownRecord>({
      registrar: runtime.scoped(CTX),
      source: SOURCE,
      dir,
      adapter: {
        ...markdownAdapter,
        serialize: () => {
          throw new Error('nope');
        },
      },
    });
    fs.writeFileSync(path.join(dir, 'a.md'), 'before\n');

    await expect(store.write('a.md', { body: 'after\n' })).rejects.toThrow('nope');
    expect(fs.readFileSync(path.join(dir, 'a.md'), 'utf-8')).toBe('before\n');
    expect(ran).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'a.md.tmp'))).toBe(false);
  });

  it('a failed write hands its suppress token back, so the next genuine edit is not swallowed', async () => {
    const { store, runtime, dir } = harness();
    const seen: string[] = [];
    runtime.subscribe(
      SOURCE,
      { onChange: (_s, _src, p) => void seen.push(p), onUnlink: () => {} },
      { id: 'cap', phase: 'capture', scope: CTX },
    );
    // A directory where the file should be: the rename fails, the commit never lands.
    fs.mkdirSync(path.join(dir, 'a.md'));
    await expect(store.write('a.md', { body: 'x\n' })).rejects.toThrow();
    fs.rmSync(path.join(dir, 'a.md'), { recursive: true });

    // The watcher trigger must still see the next edit.
    await runtime.flush(CTX, SOURCE, 'a.md');
    expect(seen).toEqual(['a.md']);
  });
});

describe('M42 — the key is (scope, source, path), all three', () => {
  it('a write from another scope mid-dispatch runs its own chain instead of joining ours', async () => {
    // Two project contexts in ONE process, the same source name and the same
    // relative path — `pages:pages` / `index.md` exists in every context. The
    // re-entrancy shortcut reads a process-wide AsyncLocalStorage, so without
    // the scope in the comparison, B's write would silently take A's arm-2 path:
    // no chain, and a hash taken off pre-chain bytes.
    const a = harness();
    const other: WatchScope = 'context:p2';
    const dirB = tmp();
    a.runtime.mountSource({ source: SOURCE, dir: dirB, scope: other });
    const storeB = new RecordStore<MarkdownRecord>({
      registrar: a.runtime.scoped(other),
      source: SOURCE,
      dir: dirB,
      adapter: markdownAdapter,
    });

    let bChainRan = 0;
    a.runtime.subscribe(SOURCE, { onChange: () => void bChainRan++, onUnlink: () => {} }, { id: 'b-proj', phase: 'projection', scope: other });

    let fromInsideA: string | undefined;
    a.runtime.subscribe(
      SOURCE,
      {
        onChange: async () => {
          if (fromInsideA !== undefined) return;
          fromInsideA = (await storeB.write('index.md', { raw: 'from B\n' })).content;
        },
        onUnlink: () => {},
      },
      { id: 'a-proj', phase: 'projection', scope: CTX },
    );

    await a.store.write('index.md', { raw: 'from A\n' });
    expect(fromInsideA).toBe('from B\n');
    expect(bChainRan).toBe(1); // B got a real chain of its own, not A's
  });
});

describe('M42 — nothing past the commit point may fail the write', () => {
  it('a settled file the adapter cannot parse still reports success and its bytes', async () => {
    const dir = tmp();
    const runtime = new FileWatchRuntime({ fsEvents: false });
    runtimes.push(runtime);
    runtime.mountSource({ source: SOURCE, dir, scope: CTX });
    // Serializes fine, cannot read back — gray-matter on a historic snapshot
    // whose frontmatter it chokes on, which is exactly what `restorePage` feeds
    // it. The file IS written and the chain HAS run: reporting a failure here
    // would tell the caller a completed restore had failed.
    const store = new RecordStore<MarkdownRecord>({
      registrar: runtime.scoped(CTX),
      source: SOURCE,
      dir,
      adapter: {
        ...markdownAdapter,
        deserialize: () => {
          throw new Error('unparseable frontmatter');
        },
      },
    });

    const res = await store.write('a.md', { raw: '---\nbad: [\n---\nbody\n' });
    expect(res.content).toBe('---\nbad: [\n---\nbody\n');
    expect(fs.readFileSync(path.join(dir, 'a.md'), 'utf-8')).toBe(res.content);
  });

  it('a delete issued from inside the chain for that same file does not deadlock', async () => {
    const { store, runtime, dir } = harness();
    let removed: boolean | undefined;
    runtime.subscribe(
      SOURCE,
      {
        onChange: async (_scope, _source, relPath) => {
          if (removed !== undefined) return;
          // `write` has the arm-2 shortcut; `remove` must have it too, or this
          // awaits the path mutex its own enclosing write still holds — forever.
          removed = await store.remove(relPath);
        },
        onUnlink: () => {},
      },
      { id: 'reaper', phase: 'write-back', scope: CTX },
    );

    await store.write('a.md', { raw: 'gone in a moment\n' });
    expect(removed).toBe(true);
    expect(fs.existsSync(path.join(dir, 'a.md'))).toBe(false);
  });
});

describe('M42 — phase error classes', () => {
  it('retries a failed projection once, then reports it stale and still succeeds', async () => {
    const { store, runtime } = harness();
    let calls = 0;
    runtime.subscribe(
      SOURCE,
      {
        onChange: () => {
          calls++;
          throw new Error('index is down');
        },
        onUnlink: () => {},
      },
      { id: 'm06-section-indexer', phase: 'projection', scope: CTX },
    );

    const res = await store.write('a.md', { body: 'x\n' });
    // Success WITH A WARNING — never a failure. The commit point is the file.
    expect(res.content).toBe('x\n');
    expect(res.staleProjections).toEqual(['m06-section-indexer']);
    expect(calls).toBe(2);
  });

  it('a projection that recovers on the retry is not reported stale', async () => {
    const { store, runtime } = harness();
    let calls = 0;
    runtime.subscribe(
      SOURCE,
      {
        onChange: () => {
          if (++calls === 1) throw new Error('transient');
        },
        onUnlink: () => {},
      },
      { id: 'm06-section-indexer', phase: 'projection', scope: CTX },
    );
    const res = await store.write('a.md', { body: 'x\n' });
    expect(res.staleProjections).toEqual([]);
    expect(calls).toBe(2);
  });

  it('an incidental phase is logged and retried NEVER, and changes no result', async () => {
    const { store, runtime } = harness();
    let calls = 0;
    runtime.subscribe(
      SOURCE,
      {
        onChange: () => {
          calls++;
          throw new Error('no version log today');
        },
        onUnlink: () => {},
      },
      { id: 'm17-capture', phase: 'capture', scope: CTX },
    );
    const res = await store.write('a.md', { body: 'x\n' });
    expect(res.staleProjections).toEqual([]);
    expect(calls).toBe(1);
  });
});

describe('M42 — the json adapter', () => {
  it('is byte-stable under key reordering, so an unchanged record round-trips identically', () => {
    const a = jsonAdapter.serialize({ b: 1, a: { d: 2, c: 3 } });
    const b = jsonAdapter.serialize({ a: { c: 3, d: 2 }, b: 1 });
    expect(a).toBe(b);
    expect(a.endsWith('\n')).toBe(true);
    expect(jsonAdapter.hash(a)).toBe(jsonAdapter.hash(b));
  });
});

describe('M42 — the markdown adapter', () => {
  it('writes a bare body when there is no frontmatter, and hashes the whole file', () => {
    expect(markdownAdapter.serialize({ body: '# A\n' })).toBe('# A\n');
    expect(markdownAdapter.serialize({ body: '# A\n', frontmatter: {} })).toBe('# A\n');
    const withFm = markdownAdapter.serialize({ body: '# A\n', frontmatter: { title: 'A' } });
    expect(withFm.startsWith('---')).toBe(true);
    // Over frontmatter + body together — the value `expectedHash` is compared against.
    expect(markdownAdapter.hash(withFm)).not.toBe(markdownAdapter.hash('# A\n'));
  });

  it('passes `raw` through untouched, which is what byte-for-byte restore needs', () => {
    const bytes = '---\nz: 1\na: 2\n---\nbody';
    expect(markdownAdapter.serialize({ raw: bytes })).toBe(bytes);
  });
});

/**
 * 0.2.77 — the MOVE sequence: the primitive's second sequence, equal in standing
 * to the write.
 */
describe('M42 — the move sequence', () => {
  it('[ac:ac-przeniesienie-rekordu-na-sciezke-juz] refuses an occupied destination BEFORE the commit', async () => {
    const { store, dir } = harness();
    await store.write('from.md', { body: '# from' });
    await store.write('to.md', { body: '# occupied' });

    await expect(store.move('from.md', 'to.md')).rejects.toBeInstanceOf(RecordTargetExistsError);

    /**
     * The refusal has to land BEFORE the commit, and these two reads are what
     * says so. `fs.renameSync` would happily clobber the destination, so a check
     * made after it — or not at all — would destroy the occupant and leave no
     * trace of it. The source staying put is the other half: a move that refused
     * must not have half-happened.
     */
    expect(fs.readFileSync(path.join(dir, 'from.md'), 'utf-8')).toContain('# from');
    expect(fs.readFileSync(path.join(dir, 'to.md'), 'utf-8')).toContain('# occupied');
  });

  it('[ac:ac-przeniesienie-rekordu-ktorego-sciezka] refuses a destination in another source instead of writing plus deleting', async () => {
    const { store, dir } = harness();
    await store.write('from.md', { body: '# from' });

    /**
     * A destination outside this store's directory is a destination in ANOTHER
     * source. It is refused as an ADDRESSING error, and — the part that matters
     * — it is not quietly emulated as "write the content over there, then delete
     * it here". That emulation would need two mutexes and two chains, so it is a
     * different operation with a different failure surface, not a move.
     */
    await expect(store.move('from.md', '../elsewhere/to.md')).rejects.toBeInstanceOf(RecordPathError);
    expect(fs.readFileSync(path.join(dir, 'from.md'), 'utf-8')).toContain('# from');
    expect(fs.existsSync(path.join(dir, '..', 'elsewhere', 'to.md'))).toBe(false);
  });

  it('renames atomically without re-serializing, and runs the chain on BOTH paths', async () => {
    const { store, runtime, dir } = harness();
    const events: string[] = [];
    runtime.scoped(CTX).subscribe(
      SOURCE,
      {
        onChange: (_s, _src, relPath) => void events.push(`add:${relPath}`),
        onUnlink: (_s, _src, relPath) => void events.push(`unlink:${relPath}`),
      },
      { id: 'move-probe', phase: 'projection' },
    );
    // Frontmatter whose key order `matter.stringify` would normalise: if the
    // adapter took part, these bytes would come back different.
    const raw = '---\nb: 2\na: 1\n---\nbody\n';
    fs.writeFileSync(path.join(dir, 'from.md'), raw, 'utf-8');

    const res = await store.move('from.md', 'to.md');

    expect(res.path).toBe('to.md');
    // Byte-for-byte: the format adapter does not participate in a move, so the
    // record's hash is unchanged by definition.
    expect(fs.readFileSync(path.join(dir, 'to.md'), 'utf-8')).toBe(raw);
    expect(res.hash).toBe(markdownAdapter.hash(raw));
    expect(fs.existsSync(path.join(dir, 'from.md'))).toBe(false);
    // Old path first — its projection row must be gone before the new one is built.
    expect(events).toEqual(['unlink:from.md', 'add:to.md']);
  });

  it('checks expectedHash on the SOURCE, like a write', async () => {
    const { store } = harness();
    await store.write('from.md', { body: '# from' });
    await expect(store.move('from.md', 'to.md', { expectedHash: 'f'.repeat(64) })).rejects.toBeInstanceOf(
      RecordConflictError,
    );
  });

  it('[ac:ac-przeniesienie-pliku-na-te-sama-sciezk] a move to the same path differing only in letter case is not refused as an occupied destination', async () => {
    const { store, dir } = harness();
    const raw = '# readme\n';
    fs.writeFileSync(path.join(dir, 'Readme.md'), raw, 'utf-8');
    // On a case-insensitive file system the destination "exists" — it is the
    // source itself (same ino/dev). On a case-sensitive one it is free. The
    // move must succeed either way.
    const caseInsensitive = fs.existsSync(path.join(dir, 'README.md'));

    const res = await store.move('Readme.md', 'README.md');

    expect(res.path).toBe('README.md');
    expect(res.hash).toBe(markdownAdapter.hash(raw));
    // Only the case of the name changed: one entry, the new spelling, same bytes.
    expect(fs.readdirSync(dir).filter((n) => !n.startsWith('.'))).toEqual(['README.md']);
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf-8')).toBe(raw);
    if (caseInsensitive) expect(fs.existsSync(path.join(dir, 'Readme.md'))).toBe(true);
  });

  it('[section:hw8tsqdt] a destination that is a DIFFERENT file with the same inode under an unrelated name is still refused', async () => {
    const { store, dir } = harness();
    fs.writeFileSync(path.join(dir, 'a.md'), 'x\n', 'utf-8');
    fs.linkSync(path.join(dir, 'a.md'), path.join(dir, 'b.md'));
    // A rename between two hard links is a silent no-op — never a move.
    await expect(store.move('a.md', 'b.md')).rejects.toBeInstanceOf(RecordTargetExistsError);
    expect(fs.existsSync(path.join(dir, 'a.md'))).toBe(true);
  });
});

/** M42 `nropw0gb` — the DELETE sequence: the primitive's third sequence. */
describe('M42 — the delete sequence', () => {
  function probe(runtime: FileWatchRuntime): string[] {
    const seen: string[] = [];
    runtime.subscribe(
      SOURCE,
      {
        onChange: (_s, _src, p) => void seen.push(`change:${p}`),
        onUnlink: (_s, _src, p) => void seen.push(`unlink:${p}`),
      },
      { id: 'probe', phase: 'capture', scope: CTX },
    );
    return seen;
  }

  it('[ac:ac-usuniecie-pliku-przez-prymityw-nie-wy] a delete through the primitive gives no watcher event for that delete — its chain runs in-band, once', async () => {
    const { store, runtime, dir } = harness();
    fs.writeFileSync(path.join(dir, 'a.md'), 'x\n', 'utf-8');
    const seen = probe(runtime);

    expect(await store.remove('a.md')).toBe(true);
    expect(fs.existsSync(path.join(dir, 'a.md'))).toBe(false);
    // Step 5: the chain with the unlink event, run by the primitive itself.
    expect(seen).toEqual(['unlink:a.md']);

    // What the provider reports for that unlink reaches no reaction.
    await runtime.flush(CTX, SOURCE, 'a.md', 'unlink');
    expect(seen).toEqual(['unlink:a.md']);
  });

  it('[ac:ac-usuniecie-przez-prymityw-nieistniejac] deleting a path with no file ends with "no change", not a refusal — no token and no chain', async () => {
    const { store, runtime, dir } = harness();
    const seen = probe(runtime);

    await expect(store.remove('missing.md')).resolves.toBe(false);
    expect(store.removeSync('missing/deeper.md')).toBe(false);
    // No chain ran for a delete that changed nothing.
    expect(seen).toEqual([]);

    // No token was issued: a genuine later change on that path is not swallowed.
    fs.writeFileSync(path.join(dir, 'missing.md'), 'theirs\n', 'utf-8');
    await runtime.flush(CTX, SOURCE, 'missing.md', 'add');
    expect(seen).toEqual(['change:missing.md']);
  });

  it('[section:nropw0gb] an address outside the source is still a refusal, and empty parent directories stay on disk', async () => {
    const { store, dir } = harness();
    await expect(store.remove('../elsewhere.md')).rejects.toBeInstanceOf(RecordPathError);

    await store.write('nested/only.md', { body: 'x\n' });
    expect(await store.remove('nested/only.md')).toBe(true);
    expect(fs.existsSync(path.join(dir, 'nested'))).toBe(true);
  });
});

describe('M42 — a write without the chain (2.1.14)', () => {
  /** One subscriber per phase that could leave a trace in the answer or on disk. */
  function recordPhases(runtime: FileWatchRuntime, dir: string, store: RecordStore<MarkdownRecord>): string[] {
    const ran: string[] = [];
    runtime.subscribe(
      SOURCE,
      {
        onChange: async (_s, _src, relPath) => {
          ran.push('write-back');
          const raw = fs.readFileSync(path.join(dir, relPath), 'utf-8');
          if (raw.includes('injected')) return;
          await store.write(relPath, { raw: `${raw}injected\n` });
        },
        onUnlink: () => {},
      },
      { id: 'wb', phase: 'write-back', scope: CTX },
    );
    runtime.subscribe(
      SOURCE,
      {
        onChange: () => {
          ran.push('projection');
          throw new Error('projection down');
        },
        onUnlink: () => {},
      },
      { id: 'proj', phase: 'projection', scope: CTX },
    );
    runtime.subscribe(
      SOURCE,
      { onChange: () => void ran.push('capture'), onUnlink: () => {} },
      { id: 'cap', phase: 'capture', scope: CTX },
    );
    return ran;
  }

  it('[section:544jcpq5] chain: false runs no phase in-band and answers with nothing a chain would have produced', async () => {
    const { store, runtime, dir } = harness();
    const ran = recordPhases(runtime, dir, store);

    const res = await store.write('a.md', { body: '# A\n' }, { chain: false });

    // No phase ran: no write-back, no projection, no capture.
    expect(ran).toEqual([]);
    // The answer is the committed bytes: no injected line, no stale projection.
    expect(res.content).toBe('# A\n');
    expect(res.content).not.toContain('injected');
    expect(res.staleProjections).toEqual([]);
    expect(res.hash).toBe(markdownAdapter.hash('# A\n'));
    expect(fs.readFileSync(path.join(dir, 'a.md'), 'utf-8')).toBe('# A\n');

    // Contrast — the default still runs the chain and answers its settled state.
    const chained = await store.write('b.md', { body: '# B\n' });
    expect(ran).toEqual(expect.arrayContaining(['write-back', 'projection', 'capture']));
    expect(chained.content).toContain('injected');
    expect(chained.staleProjections).toEqual(['proj']);
  });

  it('[section:544jcpq5] chain: false keeps steps 1–4 — conflict check, atomic commit and suppression hold the same', async () => {
    const { store, runtime, dir } = harness();
    const seen: string[] = [];
    runtime.subscribe(
      SOURCE,
      { onChange: (_s, _src, p) => void seen.push(p), onUnlink: () => {} },
      { id: 'cap', phase: 'capture', scope: CTX },
    );
    const first = await store.write('a.md', { body: 'one\n' }, { chain: false });

    // 1 — a stale expectedHash is refused cleanly, nothing written.
    await expect(store.write('a.md', { body: 'two\n' }, { expectedHash: 'stale', chain: false })).rejects.toThrow(
      RecordConflictError,
    );
    expect(store.readRaw('a.md')).toBe('one\n');

    // 3 — the matching hash commits through temp→rename: no temp file left behind.
    const second = await store.write('a.md', { body: 'two\n' }, { expectedHash: first.hash, chain: false });
    expect(second.content).toBe('two\n');
    expect(fs.existsSync(path.join(dir, '.a.md.tmp'))).toBe(false);

    // 4 — the token is still up: the provider's echo of our own write runs nothing.
    await runtime.flush(CTX, SOURCE, 'a.md');
    expect(seen).toEqual([]);
  });

  it('[section:79m2bhz3] the chain runs after every commit, an unchanged one included, unless the caller switched it off', async () => {
    const { store, runtime } = harness();
    const captured: string[] = [];
    runtime.subscribe(
      SOURCE,
      { onChange: (_s, _src, p) => void captured.push(p), onUnlink: () => {} },
      { id: 'cap', phase: 'capture', scope: CTX },
    );

    await store.write('a.md', { body: 'same\n' });
    // Not a byte changed — the primitive does not compare, the chain still runs.
    await store.write('a.md', { body: 'same\n' });
    expect(captured).toEqual(['a.md', 'a.md']);

    // Switched off: the commit happens, the chain does not — changed bytes or not.
    await store.write('a.md', { body: 'same\n' }, { chain: false });
    await store.write('a.md', { body: 'different\n' }, { chain: false });
    expect(captured).toEqual(['a.md', 'a.md']);
    expect(store.readRaw('a.md')).toBe('different\n');
  });

  it('[section:79m2bhz3] the suppress token goes up immediately before the commit — a write refused at the conflict check leaves none', async () => {
    const { store, runtime, dir } = harness();
    const seen: string[] = [];
    runtime.subscribe(
      SOURCE,
      { onChange: (_s, _src, p) => void seen.push(p), onUnlink: () => {} },
      { id: 'cap', phase: 'capture', scope: CTX },
    );
    // A file put there by someone else — no token of ours on it.
    fs.writeFileSync(path.join(dir, 'a.md'), 'theirs\n');

    // Refused in step 1, before step 3: had the token been issued earlier it
    // would now swallow the event about the OTHER writer's change.
    await expect(store.write('a.md', { body: 'mine\n' }, { expectedHash: 'stale', chain: false })).rejects.toThrow(
      RecordConflictError,
    );
    await runtime.flush(CTX, SOURCE, 'a.md');
    expect(seen).toEqual(['a.md']);
  });
});

/** A subscriber in every phase, both callbacks: any phase that runs leaves a trace. */
function anyPhase(runtime: FileWatchRuntime): string[] {
  const ran: string[] = [];
  for (const phase of ['write-back', 'projection', 'capture'] as const) {
    runtime.subscribe(
      SOURCE,
      {
        onChange: (_s, _src, p) => void ran.push(`${phase}:change:${p}`),
        onUnlink: (_s, _src, p) => void ran.push(`${phase}:unlink:${p}`),
      },
      { id: `any-${phase}`, phase, scope: CTX },
    );
  }
  return ran;
}

describe('M42 — the move and the delete without the chain', () => {
  it('[section:544jcpq5] chain: false holds for the move: no phase runs on either path, and the issuer retires the token on both', async () => {
    const { store, runtime, dir } = harness();
    fs.writeFileSync(path.join(dir, 'a.md'), 'x\n', 'utf-8');
    const ran = anyPhase(runtime);
    const release = vi.spyOn(runtime, 'releaseSuppress');

    const res = await store.move('a.md', 'b.md', { chain: false });
    expect(res.path).toBe('b.md');
    expect(res.staleProjections).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'a.md'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'b.md'), 'utf-8')).toBe('x\n');
    expect(ran).toEqual([]);
    expect(release.mock.calls).toEqual([
      [CTX, SOURCE, 'a.md'],
      [CTX, SOURCE, 'b.md'],
    ]);

    // The tokens are still up for the guard window: the provider's echo runs nothing.
    await runtime.flush(CTX, SOURCE, 'a.md', 'unlink');
    await runtime.flush(CTX, SOURCE, 'b.md', 'add');
    expect(ran).toEqual([]);

    // Contrast — the default runs the chain on both paths.
    await store.move('b.md', 'c.md');
    expect(ran).toEqual(expect.arrayContaining(['capture:unlink:b.md', 'capture:change:c.md']));
    release.mockRestore();
  });

  it('[section:544jcpq5] chain: false holds for the delete: no phase runs, and the issuer retires the token', async () => {
    const { store, runtime, dir } = harness();
    fs.writeFileSync(path.join(dir, 'a.md'), 'x\n', 'utf-8');
    const ran = anyPhase(runtime);
    const release = vi.spyOn(runtime, 'releaseSuppress');

    expect(await store.remove('a.md', { chain: false })).toBe(true);
    expect(fs.existsSync(path.join(dir, 'a.md'))).toBe(false);
    expect(ran).toEqual([]);
    expect(release.mock.calls).toEqual([[CTX, SOURCE, 'a.md']]);

    await runtime.flush(CTX, SOURCE, 'a.md', 'unlink');
    expect(ran).toEqual([]);
    release.mockRestore();
  });

  it('[section:544jcpq5] the rollback of a multi-file operation removes a file a chain: false write created, without the chain', async () => {
    const { store, runtime, dir } = harness();
    const ran = anyPhase(runtime);
    const remove = vi.spyOn(store, 'remove');

    await expect(
      runMultiFileOperation(async (op) => {
        await op.write(store, 'made.md', { body: 'x\n' }, { chain: false, actor: 'agent' });
        throw new Error('step two failed');
      }),
    ).rejects.toBeInstanceOf(MultiFileOperationError);

    expect(fs.existsSync(path.join(dir, 'made.md'))).toBe(false);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0]![0]).toBe('made.md');
    expect(remove.mock.calls[0]![1]).toMatchObject({ chain: false, actor: 'agent' });
    // Neither the write nor its undo ran a phase.
    expect(ran).toEqual([]);
    remove.mockRestore();
  });
});

describe('M42 — the permission bits of a replaced file', () => {
  it('a write over an existing file keeps its mode; a new file gets the default mode', async () => {
    const { store, dir } = harness();
    const abs = path.join(dir, 'run.md');
    fs.writeFileSync(abs, 'one\n');
    fs.chmodSync(abs, 0o755);

    await store.write('run.md', { body: 'two\n' });
    expect(fs.readFileSync(abs, 'utf-8')).toBe('two\n');
    expect(fs.statSync(abs).mode & 0o7777).toBe(0o755);

    // A file with no predecessor: the mode any plain write gives in that directory.
    const reference = path.join(dir, 'reference.md');
    fs.writeFileSync(reference, '');
    await store.write('new.md', { body: 'n\n' });
    expect(fs.statSync(path.join(dir, 'new.md')).mode & 0o7777).toBe(fs.statSync(reference).mode & 0o7777);
  });
});

describe('M42 — the temp file of a write (79m2bhz3)', () => {
  it('[ac:ac-plik-tymczasowy-zapisu-nie-wywoluje-z] the temp file gives no change event, also in a root with its own exclusions', async () => {
    const dir = tmp();
    const runtime = new FileWatchRuntime({ fsEvents: false });
    runtimes.push(runtime);
    // A root of kind `sources` excludes only `.git` — no dot rule, so the
    // dot-prefixed temp file lies in the observed namespace.
    const exclude = (rel: string) => rel === '.git' || rel.startsWith('.git/') || rel.includes('/.git/');
    runtime.mountSource({ source: 'sources', dir, scope: CTX, exclude });
    const store = new RecordStore<Buffer, Buffer>({
      registrar: runtime.scoped(CTX),
      source: 'sources',
      dir,
      adapter: bytesAdapter,
    });
    const seen: string[] = [];
    runtime.subscribe(
      'sources',
      {
        onChange: (_s, _src, p) => void seen.push(`change:${p}`),
        onUnlink: (_s, _src, p) => void seen.push(`unlink:${p}`),
      },
      { id: 'probe', phase: 'projection', scope: CTX },
    );

    await store.write('src/a.ts', Buffer.from('export {};\n'));
    seen.length = 0;

    // What a provider reports for the temp file — its creation and its
    // disappearance in the rename — reaches no reaction.
    expect(exclude('src/.a.ts.tmp')).toBe(false);
    await runtime.flush(CTX, 'sources', 'src/.a.ts.tmp', 'add');
    await runtime.flush(CTX, 'sources', 'src/.a.ts.tmp', 'unlink');
    expect(seen).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'src', '.a.ts.tmp'))).toBe(false);

    // The same for a file at the top of the root.
    await store.write('top.txt', Buffer.from('x'));
    seen.length = 0;
    await runtime.flush(CTX, 'sources', '.top.txt.tmp', 'add');
    expect(seen).toEqual([]);
  });
});

describe('M42 — the byte adapter (m38c6f3u)', () => {
  function bytesHarness(): { store: RecordStore<Buffer, Buffer>; dir: string } {
    const dir = tmp();
    const runtime = new FileWatchRuntime({ fsEvents: false });
    runtimes.push(runtime);
    runtime.mountSource({ source: 'sources', dir, scope: CTX });
    const store = new RecordStore<Buffer, Buffer>({
      registrar: runtime.scoped(CTX),
      source: 'sources',
      dir,
      adapter: bytesAdapter,
    });
    return { store, dir };
  }

  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

  it('[section:m38c6f3u] writes the caller’s bytes unchanged and answers them as a Buffer', async () => {
    const { store, dir } = bytesHarness();
    // A BOM, CRLF line endings and bytes that are not valid UTF-8.
    const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0xff, 0xfe, 0x00, 0x80, 0x0d, 0x0a]);

    const res = await store.write('bin/blob.dat', bytes);

    const onDisk = fs.readFileSync(path.join(dir, 'bin', 'blob.dat'));
    expect(onDisk.equals(bytes)).toBe(true);
    expect(Buffer.isBuffer(res.content)).toBe(true);
    expect(res.content.equals(bytes)).toBe(true);
    expect(Buffer.isBuffer(store.readRaw('bin/blob.dat'))).toBe(true);
  });

  it('[section:m38c6f3u] hashes the bytes on disk, not text decoded as UTF-8', async () => {
    const { store } = bytesHarness();
    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80]);
    const res = await store.write('blob.dat', bytes);
    expect(res.hash).toBe(sha(bytes));
    expect(store.hashOf('blob.dat')).toBe(sha(bytes));
    // Decoding to UTF-8 would replace the invalid bytes and hash differently.
    expect(res.hash).not.toBe(markdownAdapter.hash(bytes.toString('utf-8')));
  });

  it('[section:544jcpq5] checks expectedHash against the byte hash and refuses with the bytes on disk', async () => {
    const { store } = bytesHarness();
    const first = await store.write('blob.dat', Buffer.from([1, 2, 3]));
    const second = await store.write('blob.dat', Buffer.from([4, 5]), { expectedHash: first.hash });
    expect(second.hash).toBe(sha(Buffer.from([4, 5])));

    const err = await store
      .write('blob.dat', Buffer.from([6]), { expectedHash: first.hash })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RecordConflictError);
    const conflict = err as RecordConflictError<Buffer>;
    expect(conflict.currentHash).toBe(second.hash);
    expect(Buffer.isBuffer(conflict.currentContent)).toBe(true);
    expect(conflict.currentContent.equals(Buffer.from([4, 5]))).toBe(true);
  });
});

describe('M40 edge cases at the write primitive', () => {
  it('[ac:ac-zapis-wlasny-ktory-nie-zmienil-bajtow] an own write that changed no byte of the file runs that path’s reaction chain', async () => {
    const { store, runtime, dir } = harness();
    const ran: string[] = [];
    const phase = (name: string): WatchSubscriber => ({
      onChange: (_s, _src, relPath, origin) => void ran.push(`${name}:${relPath}:${origin}`),
      onUnlink: () => {},
    });
    runtime.subscribe(SOURCE, phase('write-back'), { id: 'wb', phase: 'write-back', scope: CTX });
    runtime.subscribe(SOURCE, phase('projection'), { id: 'proj', phase: 'projection', scope: CTX });
    runtime.subscribe(SOURCE, phase('capture'), { id: 'cap', phase: 'capture', scope: CTX });

    await store.write('a.md', { body: '# Same\n' });
    const before = fs.readFileSync(path.join(dir, 'a.md'));
    ran.length = 0;

    // The same bytes again: nothing on disk changes, and a file provider would
    // report no event at all — the chain still runs, in-band, on that path.
    const res = await store.write('a.md', { body: '# Same\n' });
    expect(fs.readFileSync(path.join(dir, 'a.md')).equals(before)).toBe(true);
    expect(ran).toEqual(['write-back:a.md:server', 'projection:a.md:server', 'capture:a.md:server']);
    expect(res.staleProjections).toEqual([]);
    expect(res.content).toBe('# Same\n');
  });
});
