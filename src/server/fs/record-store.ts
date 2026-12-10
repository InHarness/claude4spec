import fs from 'node:fs';
import path from 'node:path';
import type { RecordContent, RecordFormatAdapter } from './record-adapters.js';
import { KeyedQueue } from './keyed-queue.js';
import type { ChainResult, ScopedWatchRegistrar, WatchActor, WatchEventKind, WatchOrigin } from './watcher.js';

/**
 * M42 — Record Store (0.2.76). The ONLY writer of specification content.
 *
 * Until 0.2.75 the shape of a write — check the conflict, swap the file
 * atomically, suppress your own event, bring the indexes back into agreement —
 * was written independently in several places: once for pages, once for entity
 * files, once for release metadata, and for chat artifacts not at all. Each
 * drifted at its own pace, and the most frequently written store (pages) did not
 * even claim atomicity.
 *
 * This primitive owns no directory it writes to, brings no tables, validates
 * nothing and knows nothing about what the content MEANS. It runs one fixed
 * sequence of six steps with ONE commit point:
 *
 *   1. Conflict check — `expectedHash` against the hash of the state on disk.
 *      Before the write and before serialization.
 *   2. Serialization through the format adapter. The only format-aware step.
 *   3. Atomic `temp → rename`. THE COMMIT POINT. Nothing past here is undone.
 *   4. Suppression token, issued immediately before step 3 and not earlier.
 *   5. The phase chain, run synchronously (`runChain`) — unless the caller
 *      switched it off (`chain: false`, 2.1.14). Then steps 1–4 run unchanged
 *      (conflict, atomicity and suppression hold the same), no phase runs
 *      in-band, and the answer carries nothing a chain would have produced.
 *   6. The answer, read off the state AFTER the `write-back` phase.
 *
 * Steps 1–2 can fail CLEANLY: nothing is written. From step 3 on there is no
 * "failure" left — only success, or success with a warning.
 *
 * ## Concurrency — serialized per path
 *
 * Two concurrent writes to the same path are SERIALIZED, not refused. The mutex
 * is keyed `(scope, source, relPath)`; the second writer waits until the first
 * has fully settled and only then enters step 1, so its `expectedHash` is
 * checked against what the first actually left. The usual outcome is an ordinary
 * conflict, and that is the INTENDED outcome: the second writer learns it was
 * writing against stale state instead of silently overwriting it.
 *
 * The critical section spans steps 1–6, not the write alone. Ending it at the
 * commit would let the second write's chain interleave with the first's on the
 * same file, and the `projection` phase would compute an index against state
 * that no longer exists.
 *
 * The mutex is per PATH, not per source or project — different files in one
 * source still write in parallel.
 *
 * What it does NOT protect: races BETWEEN PROCESSES over the same directory (one
 * `cwd` registered in two workspaces, or the app plus an external editor).
 * `temp → rename` protects a single write from being torn, not from a lost
 * update across processes. That gap is not closed here — it is CONSOLIDATED
 * into one place instead of seven.
 */

/**
 * Refused in step 1: the caller declared a state that is no longer on disk —
 * a hash that no longer matches, or an absence (`expectAbsent`) that no longer
 * holds. `currentContent` is carried as the store's adapter carries content:
 * text, or a `Buffer` for the byte adapter.
 */
export class RecordConflictError<C extends RecordContent = string> extends Error {
  constructor(
    readonly currentHash: string,
    readonly currentContent: C,
  ) {
    super('record changed since last read');
    this.name = 'RecordConflictError';
  }
}

/**
 * 0.2.77 — refused before the commit of a MOVE: the destination is taken.
 *
 * Its own class rather than a `RecordPathError` because the path is perfectly
 * well-formed and inside the source; what it is not is free. The caller's repair
 * differs too — pick another name, or delete the occupant deliberately.
 */
export class RecordTargetExistsError extends Error {
  constructor(readonly relPath: string) {
    super(`a record already exists at '${relPath}'`);
    this.name = 'RecordTargetExistsError';
  }
}

/** Refused in step 1, before serialization: an addressing error, not an authorization one. */
export class RecordPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordPathError';
  }
}

/**
 * A move whose SOURCE is not there — separated from its parent in 0.2.78.
 *
 * Both are addressing failures, which is why this is a subclass rather than a
 * sibling: a caller that only cares "the path was no good" keeps working
 * unchanged. But the two ask different things of the caller, and a move is where
 * that first bites. `RecordPathError` proper means the path is UNUSABLE — it
 * escapes the source, or names the file it is already on — and no state of the
 * world makes it valid, so the repair is in the request. This one means the path
 * was fine and the record is gone, which is what a REPLAYED move looks like:
 * the operation is not idempotent, and the second call has to be able to say
 * "not found" rather than "bad argument", or a retrying client cannot tell a
 * mistyped path from work that already succeeded.
 */
export class RecordMissingError extends RecordPathError {
  constructor(readonly relPath: string) {
    super(`no record at '${relPath}'`);
    this.name = 'RecordMissingError';
  }
}

export interface RecordWriteOptions {
  /** The state the caller believes it is writing over. Omitted ⇒ no check. */
  expectedHash?: string;
  /**
   * The caller expects NO file at the path (M42 `544jcpq5`, step 1). Checked
   * under the path lock exactly like `expectedHash`: a file created between the
   * caller's own check and the write ends in a {@link RecordConflictError}, not
   * an overwrite.
   */
  expectAbsent?: boolean;
  /** Who performed the write; feeds M17's `changed_by` through `peekActor`. */
  actor?: WatchActor;
  /** Defaults to `'server'` — this primitive is only ever driven by the app. */
  origin?: WatchOrigin;
  /**
   * Run the phase chain in-band (step 5). Default true.
   *
   * 2.1.14 — the chain is called unconditionally after the commit ONLY while
   * the caller has not switched it off. `false` skips step 5 entirely: steps
   * 1–4 run unchanged (conflict check, serialization, atomic commit, the
   * suppression token), no phase runs in-band, and the answer of step 6 is the
   * committed bytes with no stale projections — nothing a chain would have
   * produced. Whatever the write needs from the phases, the caller does itself
   * and answers for itself.
   *
   * It exists for a write whose version row carries data absent from the
   * event — a plan's change summary (M10), M36's artifacts' `change_summary` —
   * which the `capture` phase has no way to receive. Such a caller still gets
   * the commit, the path serialization and the suppression; it simply keeps the
   * bookkeeping it already owns instead of having it done twice.
   *
   * It costs nothing there: briefs and patches register no `write-back`, and
   * `PlanService` injects its anchors synchronously before writing, so the
   * settled state IS the committed state on those sources.
   */
  chain?: boolean;
}

/** The answer of a settled {@link RecordStore.move}. */
export interface RecordMoveResult<C extends RecordContent = string> {
  /** Where the record now lives — the destination, echoed after settling. */
  path: string;
  /** Hash of the bytes on disk once both chains have run. */
  hash: string;
  content: C;
  /** Subscription ids whose critical phase failed twice, across BOTH paths. */
  staleProjections: string[];
}

/**
 * The answer of a settled {@link RecordStore.restore}: a write without a parsed record.
 *
 * No version number, on purpose (M42 `f1sxk5gl`): the version track is not a
 * property of every source and the primitive does not know which have one. The
 * owner of a source with a `file_version` track reads it after settling and
 * adds it to the answer of its own operation.
 */
export interface RecordRestoreResult<C extends RecordContent = string> {
  /** Hash of the bytes on disk after the chain settled. */
  hash: string;
  content: C;
  /** Subscription ids whose critical phase failed twice; empty on a clean run. */
  staleProjections: string[];
}

/** The answer of a settled {@link RecordStore.write} — hash and content, no version number. */
export interface RecordWriteResult<T, C extends RecordContent = string> {
  /** Hash of the bytes on disk after the chain settled. */
  hash: string;
  content: C;
  record: T;
  /** Subscription ids whose critical phase failed twice; empty on a clean run. */
  staleProjections: string[];
}

/** `lstat` of a path, or null when nothing is there. */
function lstatOrNull(abs: string): fs.Stats | null {
  try {
    return fs.lstatSync(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') {
      return null;
    }
    throw err;
  }
}

/** The temp file's path relative to the source dir: `relPath`'s directory, the temp name. */
function tempRelPath(relPath: string, tmpName: string): string {
  const dir = path.posix.dirname(relPath.split(path.sep).join('/'));
  return dir === '.' ? tmpName : `${dir}/${tmpName}`;
}

export class RecordStore<T, C extends RecordContent = string> {
  /** Serializes writers on one relPath; a writer that refused still releases it. */
  private readonly locks = new KeyedQueue();

  constructor(
    private readonly opts: {
      readonly registrar: ScopedWatchRegistrar;
      readonly source: string;
      readonly dir: string;
      readonly adapter: RecordFormatAdapter<T, C>;
      /**
       * Refuse a path before serialization. The source owner supplies its own
       * rule (markdown extensions, `<type>/<slug>.json`, …); the primitive only
       * enforces that the result stays inside `dir`.
       */
      readonly validatePath?: (relPath: string) => void;
    },
  ) {}

  get dir(): string {
    return this.opts.dir;
  }

  get adapter(): RecordFormatAdapter<T, C> {
    return this.opts.adapter;
  }

  /**
   * Resolve and refuse anything outside the source directory.
   *
   * Step 1, before serialization, and deliberately classified as an ADDRESSING
   * error rather than an authorization one: nobody is being denied access, the
   * path simply does not name a record of this source.
   */
  absFor(relPath: string): string {
    if (!relPath || relPath.includes('\0')) throw new RecordPathError(`invalid path: ${relPath}`);
    this.opts.validatePath?.(relPath);
    const abs = path.resolve(this.opts.dir, relPath);
    const rel = path.relative(this.opts.dir, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new RecordPathError(`path escapes source '${this.opts.source}': ${relPath}`);
    }
    return abs;
  }

  /** The bytes on disk, as the adapter carries content, or null when the file is absent. */
  readRaw(relPath: string): C | null {
    let onDisk: Buffer;
    try {
      onDisk = fs.readFileSync(this.absFor(relPath));
    } catch {
      return null;
    }
    return this.opts.adapter.decode(onDisk);
  }

  /** The settled content of a path a chain may have removed: empty when absent. */
  private settledContent(relPath: string): C {
    return this.readRaw(relPath) ?? this.opts.adapter.decode(Buffer.alloc(0));
  }

  read(relPath: string): T | null {
    const raw = this.readRaw(relPath);
    return raw === null ? null : this.opts.adapter.deserialize(raw);
  }

  /** Canonical hash of the state on disk, or null when absent. */
  hashOf(relPath: string): string | null {
    const raw = this.readRaw(relPath);
    return raw === null ? null : this.opts.adapter.hash(raw);
  }

  /**
   * Is this call already inside the chain for THIS very file?
   *
   * A `write-back` writing into the file its own chain is handling must not take
   * the path mutex (the enclosing chain holds it — it would deadlock) and must
   * not start a second chain (it would recurse). It collapses to steps 1–4 and
   * becomes a step inside the run already in progress. This is arm 2 of
   * `suppress`.
   *
   * A write-back to a DIFFERENT file is not this case: it goes the normal route,
   * with its own conflict check, its own commit and its own full chain on its
   * own path.
   */
  private isInOwnChain(relPath: string): boolean {
    const ctx = this.opts.registrar.currentDispatch();
    /**
     * All THREE parts of the key, scope included. `currentDispatch()` reads one
     * process-wide `AsyncLocalStorage`, and a source name is only unique WITHIN
     * a scope — `pages:pages` exists in every project context. Comparing source
     * and path alone let a write from project B, issued while project A was
     * dispatching the same source and path, take this shortcut: no mutex, no
     * chain, no version row, and a hash taken off pre-chain bytes.
     */
    return (
      ctx !== undefined &&
      ctx.scope === this.opts.registrar.scope &&
      ctx.source === this.opts.source &&
      ctx.relPath === relPath
    );
  }

  /**
   * Steps 1–4: check, serialize, suppress, commit. Synchronous, no chain.
   *
   * Split out because it is also the whole of what an in-chain write-back does,
   * and because the two JSON stores (M29 entities, M17 releases) are synchronous
   * to their callers all the way up.
   */
  private commit(
    relPath: string,
    produce: () => C,
    check: Pick<RecordWriteOptions, 'expectedHash' | 'expectAbsent'>,
    owner: 'chain' | 'primitive',
  ): C {
    const abs = this.absFor(relPath);

    // 1 — conflict check, over the state on disk, before anything is produced.
    // Under the path lock (the caller holds it), so a file created between the
    // caller's own look and this write is caught here, not overwritten.
    if (check.expectAbsent === true || check.expectedHash !== undefined) {
      const raw = this.readRaw(relPath);
      if (raw !== null) {
        const currentHash = this.opts.adapter.hash(raw);
        // The caller expected NO file: any file there is a conflict.
        if (check.expectAbsent === true) throw new RecordConflictError(currentHash, raw);
        // An ABSENT file is not a hash conflict: a write doubles as create-or-replace.
        if (currentHash !== check.expectedHash) throw new RecordConflictError(currentHash, raw);
      }
    }

    // 2 — the last step that can still fail cleanly. An adapter throwing here
    // leaves the file exactly as it was: no version row, no phase, no trace.
    // A `restore` hands in bytes a serialization produced earlier, verbatim.
    const bytes = produce();

    fs.mkdirSync(path.dirname(abs), { recursive: true });
    /**
     * DOT-PREFIXED, so a registry root whose namespace excludes dot-segment
     * subtrees (`isExcludedSubtree`) never even sees the temp file, and a crash
     * between the write and the rename leaves no visible `foo.md.tmp` beside
     * `foo.md` in the user's own directory.
     */
    const tmpName = `.${path.basename(abs)}.tmp`;
    const tmp = path.join(path.dirname(abs), tmpName);
    const tmpRel = tempRelPath(relPath, tmpName);
    // 4 — the token goes up immediately before the write, never earlier.
    this.opts.registrar.suppress(this.opts.source, relPath, owner);
    /**
     * M42 `79m2bhz3` — the temp file gives no change event. A root with its OWN
     * exclusions (kind `sources`: only `.git`) does not apply the dot rule, so
     * the temp file lies in the observed namespace and its creation and removal
     * would reach the reactions as a change to a file its owner never wrote.
     * Its path carries a token of its own, retired by this issuer after the
     * guard window like any primitive token — whatever the mount excludes.
     */
    this.opts.registrar.suppress(this.opts.source, tmpRel, 'primitive');
    /**
     * The permission bits of the file being replaced are kept: the swap puts a
     * NEW inode in place, and without them an executable script in a `sources`
     * root would lose its `x` bit on every write.
     */
    const prev = lstatOrNull(abs);
    const prevMode = prev?.isFile() ? prev.mode : undefined;
    // 3 — THE COMMIT POINT.
    try {
      fs.writeFileSync(tmp, bytes);
      if (prevMode !== undefined) fs.chmodSync(tmp, prevMode & 0o7777);
      fs.renameSync(tmp, abs);
    } catch (err) {
      // The write never landed, so its token has no event of its own to swallow
      // and would eat the next genuine one. Hand it back.
      this.opts.registrar.unsuppress(this.opts.source, relPath);
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* the temp file is not worth a second failure */
      }
      // The temp path may have produced events of its own: keep its guard window.
      this.opts.registrar.releaseSuppress(this.opts.source, tmpRel);
      throw err;
    }
    this.opts.registrar.releaseSuppress(this.opts.source, tmpRel);
    return bytes;
  }

  /**
   * The full six steps. Answers with the SETTLED state.
   *
   * The response carries content and not only a hash because the chain may have
   * changed the file after the commit: anchor injection adds lines the caller
   * could not have predicted. A caller holding its pre-injection text would
   * otherwise write it straight back and undo the write-back on every cycle —
   * and a hash alone cannot tell it that.
   */
  async write(relPath: string, record: T, opts: RecordWriteOptions = {}): Promise<RecordWriteResult<T, C>> {
    const produce = () => this.opts.adapter.serialize(record);
    if (this.isInOwnChain(relPath)) {
      const bytes = this.commit(relPath, produce, opts, 'chain');
      return { hash: this.opts.adapter.hash(bytes), content: bytes, record, staleProjections: [] };
    }
    return await this.locks.run(relPath, async () => {
      const settled = await this.commitAndSettle(relPath, produce, opts);
      return {
        ...settled,
        /**
         * Parsing the settled bytes must NOT be able to fail the operation. We
         * are past the commit point: the file is written, the chain has run, the
         * version row exists. An adapter throwing here — gray-matter on a `raw`
         * restore of a historic snapshot whose frontmatter it cannot parse — would
         * report a 500 for a write that fully succeeded, and the caller would
         * believe it had failed. `content` is the authoritative answer; `record`
         * is a convenience, so it falls back to what was handed in.
         */
        record: this.parseSettled(settled.content, record),
      };
    });
  }

  /**
   * 2.1.57 — put back bytes captured EARLIER, verbatim: the same six steps as
   * {@link write}, except that step 2 is skipped — the bytes were produced by a
   * serialization of this same source already, and re-parsing them through the
   * adapter would normalise them (frontmatter key order, a trailing newline) so
   * the file would no longer compare equal to what it was.
   *
   * It exists for the rollback of a multi-file operation
   * (`multi-file-operation.ts`), which restores files it already
   * wrote "by further writes through the primitive" — so with the conflict check,
   * the commit, the suppression and the chain of any other write.
   */
  async restore(relPath: string, bytes: C, opts: RecordWriteOptions = {}): Promise<RecordRestoreResult<C>> {
    if (this.isInOwnChain(relPath)) {
      this.commit(relPath, () => bytes, opts, 'chain');
      return { hash: this.opts.adapter.hash(bytes), content: bytes, staleProjections: [] };
    }
    return await this.locks.run(relPath, () => this.commitAndSettle(relPath, () => bytes, opts));
  }

  /** Steps 1–6 under the path lock the caller already holds. */
  private async commitAndSettle(
    relPath: string,
    produce: () => C,
    opts: RecordWriteOptions,
  ): Promise<RecordRestoreResult<C>> {
    const exists = this.readRaw(relPath) !== null;
    this.commit(relPath, produce, opts, 'primitive');
    // 5 — `runChain` holds the `chain: false` rule for the write, the move and
    // the delete alike.
    const chain = await this.runChain(relPath, exists ? 'change' : 'add', opts);
    // 6 — read the settled state, NOT what was handed in. The chain's
    // write-back phase may have rewritten the file after the commit. No version
    // number: that belongs to the owner of a source with a version track.
    const content = this.settledContent(relPath);
    return { hash: this.opts.adapter.hash(content), content, staleProjections: chain.staleProjections };
  }

  /** Best-effort parse of the settled bytes; the handed-in record on failure. */
  private parseSettled(content: C, fallback: T): T {
    try {
      return this.opts.adapter.deserialize(content);
    } catch {
      return fallback;
    }
  }

  /**
   * 0.2.77 — MOVE: the primitive's second sequence, equal in standing to the write.
   *
   * A move is not a write. The content is not touched, so there is nothing to
   * serialize and **the format adapter does not participate at all** — there are
   * no bytes to produce, and the record's hash comes out unchanged. What differs
   * from a write, step by step:
   *
   *   1. Conflict check on the SOURCE, via `expectedHash`, exactly as a write does.
   *   2. Destination check: same source, and not already occupied. Both refusals
   *      land BEFORE the commit — the source file stays where it is and the
   *      destination is left untouched. A destination in ANOTHER source is refused
   *      in the same step and must NOT be emulated as write-plus-delete: that
   *      would need two mutexes and two chains, which is a different operation
   *      with a different failure surface, not a move.
   *   3. The atomic `rename` IS the commit point.
   *   4. Suppression on BOTH paths. The number of events a rename produces cannot
   *      be predicted — one `change`, or an `unlink` + `add` pair, depending on
   *      the provider — which is exactly the case a token retired by its ISSUER
   *      after a guard window handles and a one-shot token cannot.
   *   5. The phase chain runs on both paths: `unlink` on the old (its projection
   *      row goes), `add` on the new (a fresh one is built, capture records the
   *      move, link propagation goes out as write-back).
   *   6. The answer is read after settling: new path and hash. The version
   *      number is added by the owner of a source with a `file_version` track.
   *
   * ## Both paths, one critical section
   *
   * The mutex is taken on BOTH paths at once, in a deterministic order by the
   * `(scope, source, relPath)` key — here that reduces to comparing `relPath`,
   * since a move cannot leave its source. Without a fixed order two crossing
   * moves (a→b and b→a) would each hold one lock and wait for the other forever.
   * This is the only place where a critical section spans more than one path.
   */
  async move(fromRel: string, toRel: string, opts: RecordWriteOptions = {}): Promise<RecordMoveResult<C>> {
    // Step 2, first half — done before any lock, because a destination outside
    // this source can never become valid by waiting. `absFor` refuses anything
    // that escapes `dir`, which is precisely "a different source".
    const fromAbs = this.absFor(fromRel);
    const toAbs = this.absFor(toRel);
    if (fromRel === toRel) throw new RecordPathError(`move source and destination are the same: ${fromRel}`);

    // Deterministic lock order — see the docblock. Both paths, one nesting.
    const [first, second] = fromRel < toRel ? [fromRel, toRel] : [toRel, fromRel];
    return await this.locks.run(first, async () =>
      await this.locks.run(second, async () => {
        // 1 — the source must exist and match what the caller believes it wrote over.
        const raw = this.readRaw(fromRel);
        if (raw === null) throw new RecordMissingError(fromRel);
        if (opts.expectedHash !== undefined) {
          const currentHash = this.opts.adapter.hash(raw);
          if (currentHash !== opts.expectedHash) throw new RecordConflictError(currentHash, raw);
        }
        // 2, second half — an occupied destination is refused, never overwritten.
        // `fs.renameSync` would silently clobber it, which is the one outcome a
        // move must not have. A destination occupied by the SAME file — a path
        // differing only in letter case, on a case-insensitive file system — is
        // not occupied: the move then changes the case of the name alone.
        if (this.occupiedByOther(fromRel, fromAbs, toRel, toAbs)) throw new RecordTargetExistsError(toRel);

        fs.mkdirSync(path.dirname(toAbs), { recursive: true });
        // 4 — tokens up on both paths, immediately before the commit and not earlier.
        this.opts.registrar.suppress(this.opts.source, fromRel, 'primitive');
        this.opts.registrar.suppress(this.opts.source, toRel, 'primitive');
        try {
          // 3 — THE COMMIT POINT. No serialization: the bytes move as they are.
          fs.renameSync(fromAbs, toAbs);
        } catch (err) {
          // Nothing landed, so neither token has an event of its own to swallow
          // and both would eat somebody else's next genuine one.
          this.opts.registrar.unsuppress(this.opts.source, fromRel);
          this.opts.registrar.unsuppress(this.opts.source, toRel);
          throw err;
        }

        // 5 — the chain on both paths. Old first: its projection row must be gone
        // before the new one is built, or an index keyed on content could see the
        // same record under two paths at once.
        const gone = await this.runChain(fromRel, 'unlink', opts);
        const landed = await this.runChain(toRel, 'add', opts);

        // 6 — settled state, read off the destination.
        const content = this.settledContent(toRel);
        return {
          path: toRel,
          hash: this.opts.adapter.hash(content),
          content,
          staleProjections: [...gone.staleProjections, ...landed.staleProjections],
        };
      }),
    );
  }

  /**
   * Is the destination of a move taken by a file OTHER than the source?
   *
   * M42 `hw8tsqdt`, step 2: a destination occupied by the very same file is
   * not a refusal. On a case-insensitive file system `Readme.md` → `README.md`
   * finds the destination "existing" — it is the source itself, which `ino` and
   * `dev` prove. Only a path that differs in letter case alone qualifies: two
   * hard links to one inode under unrelated names are two paths, and a rename
   * between them would be a silent no-op, so that stays a refusal.
   */
  private occupiedByOther(fromRel: string, fromAbs: string, toRel: string, toAbs: string): boolean {
    const to = lstatOrNull(toAbs);
    if (to === null) return false;
    if (fromRel.toLowerCase() !== toRel.toLowerCase()) return true;
    const from = lstatOrNull(fromAbs);
    return from === null || from.ino !== to.ino || from.dev !== to.dev;
  }

  /** Steps 1–4 only, for callers that are synchronous all the way up. */
  writeSync(relPath: string, record: T, opts: RecordWriteOptions = {}): C {
    const owner = this.isInOwnChain(relPath) ? 'chain' : 'primitive';
    const bytes = this.commit(relPath, () => this.opts.adapter.serialize(record), opts, owner);
    if (owner === 'primitive') this.opts.registrar.releaseSuppress(this.opts.source, relPath);
    return bytes;
  }

  /**
   * DELETE — the primitive's third sequence (M42 `nropw0gb`), equal in standing
   * to the write and the move, under the same per-path mutex:
   *
   *   1. The path lock, held for the whole sequence.
   *   2. The path must lie in the source (an addressing refusal otherwise). No
   *      file there ⇒ the sequence ends HERE with `false` — "no change", not a
   *      refusal: the state the caller asks for already holds, so there is
   *      nothing to suppress and no chain to run.
   *   3. The suppression token, issued immediately before step 4.
   *   4. The unlink — THE COMMIT POINT. No format adapter: nothing to serialize.
   *   5. The phase chain with the unlink event, in-band.
   *   6. The token retired by its issuer, after the chain and the guard window.
   *
   * Empty parent directories are left on disk: whether an empty directory means
   * something belongs to the owner of the source.
   */
  async remove(relPath: string, opts: RecordWriteOptions = {}): Promise<boolean> {
    /**
     * The same arm-2 shortcut `write` takes, for the same reason. Without it a
     * subscriber deleting the file its own chain is handling would await the
     * path mutex its enclosing `write` still holds — a permanent hang rather
     * than an error. No subscriber does this today; a primitive whose purpose is
     * that callers stop hand-rolling this must not leave the trap open.
     */
    if (this.isInOwnChain(relPath)) return this.removeSync(relPath);
    return await this.locks.run(relPath, async () => {
      // 1–4. Absent: no token was issued and no chain runs.
      if (!this.unlinkCommit(relPath, 'primitive')) return false;
      // 5–6 — the chain, then the token retired after its guard window.
      await this.runChain(relPath, 'unlink', opts);
      return true;
    });
  }

  /** The delete half of {@link writeSync}: steps 1–4, no chain. `false` ⇒ no change. */
  removeSync(relPath: string): boolean {
    const owner = this.isInOwnChain(relPath) ? 'chain' : 'primitive';
    const removed = this.unlinkCommit(relPath, owner);
    if (removed && owner === 'primitive') this.opts.registrar.releaseSuppress(this.opts.source, relPath);
    return removed;
  }

  /**
   * Steps 2–4 of the delete. Returns `false` — no change, no token, nothing
   * thrown — when there is no file at the path.
   */
  private unlinkCommit(relPath: string, owner: 'chain' | 'primitive'): boolean {
    const abs = this.absFor(relPath);
    // 2 — nothing there: the requested state already holds.
    if (lstatOrNull(abs) === null) return false;
    // 3 — the token, immediately before the commit and not earlier.
    this.opts.registrar.suppress(this.opts.source, relPath, owner);
    try {
      // 4 — THE COMMIT POINT.
      fs.unlinkSync(abs);
    } catch (err) {
      // Nothing was removed by us, so the token has no event of its own to swallow.
      this.opts.registrar.unsuppress(this.opts.source, relPath);
      // Gone between the look and the unlink (another process): still no change.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
    return true;
  }

  /** Step 5 — the chain, in-band, then the token retired after its guard window. */
  private async runChain(relPath: string, event: WatchEventKind, opts: RecordWriteOptions): Promise<ChainResult> {
    /**
     * `chain: false` holds for the move and the delete as for the write: no
     * phase runs, the token is still retired by its issuer (M65 `gxaj90pk` — a
     * code file outside the root's namespace gives no event).
     */
    if (opts.chain === false) {
      this.opts.registrar.releaseSuppress(this.opts.source, relPath);
      return { staleProjections: [] };
    }
    try {
      return await this.opts.registrar.runChain(
        this.opts.source,
        relPath,
        event,
        opts.origin ?? 'server',
        opts.actor,
      );
    } finally {
      this.opts.registrar.releaseSuppress(this.opts.source, relPath);
    }
  }
}
