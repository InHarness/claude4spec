import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { globToRegExp, kindDeclaration } from '../../shared/root-kinds.js';
import { GITIGNORE_EXCLUSION, namespaceExclusions, type RootNamespace } from '../roots/namespace.js';
import { isBinaryContent } from '../code-root/code-root-reader.js';
import { smartReplaceText, type MatchMode, type SmartEditReport, type SmartTextEdit } from './smart-replace.js';
import {
  RecordConflictError,
  RecordMissingError,
  RecordStore,
  RecordTargetExistsError,
  type RecordWriteOptions,
} from '../fs/record-store.js';
import { bytesAdapter } from '../fs/record-adapters.js';
import { FileWatchRuntime } from '../fs/watcher.js';
import type { ByteRecordMount } from '../workspace/root-registry-runtime.js';

/**
 * 2.1.106 (M65 `qcaf58bk`–`bvtqn4qk`, `eyds5h71`–`y0vekwau`, M62 `dntcorie`) —
 * the code changes of a `brief_implementation` thread: `write_code_file`,
 * `smart_replace`, `move_code_file`, `delete_code_file` of the
 * `implementation-tools` server (2.1.122: the exception belongs to the thread
 * type, not to a role — M65 `1zgve19j`, M62 `dntcorie`).
 *
 * - **Outside the roots facade.** The `sources` root keeps `zapis = nie`: its
 *   facade stays read-only for every generic content operation (the page
 *   writes). 2.1.134 (M02 `m02l13001`, L13 `l13slice0`): the flag gates only
 *   those operations, in every channel; the M42 primitive does not read it.
 *   These writes are not generic: the `brief_implementation` row admits them
 *   by mounting their tools, and the module that contributes them names them
 *   in its `Gated behavior`, with the reason (M62 `dntcorie`). They run in the
 *   host process on the code root, with the same path resolution as the code
 *   reads.
 * - **Write scope.** The code root minus the `sources` kind's exclusions, read
 *   from the kind's declaration (never a list here), WITHOUT the `.gitignore`
 *   value: the builder creates and changes files git ignores
 *   ({@link writeScopeExclusions}). The declaration excludes `.git` at any
 *   depth (M62 `fxwttx2v`), so a nested repository's `.git` is out of scope.
 * - **Address** (2.1.169, M65 `ws0n3s0l`). A file is the pair `(rootId, path)`:
 *   {@link CodeWriters} resolves `rootId` among the `sources` roots, and the
 *   root's {@link CodeWriter} resolves `path` in its own directory. An absolute
 *   path outside that directory — in a sibling code root's too — is
 *   `CODE_PATH_EXCLUDED`; `references[]` walks this root's files only.
 * - **Paths.** `./`, both separators and an absolute path inside the root are
 *   accepted. Scope and exclusions are checked on the logical path and on the
 *   real path of the deepest existing ancestor, case-insensitively; a path
 *   through a symlink is refused `CODE_PATH_EXCLUDED` with the real path.
 * - **Conflicts.** Overwriting an existing file needs `expectedHash` (the
 *   sha256 of the raw bytes, as `get_code_file` computes it).
 * - **Through the primitive** (M65 `gxaj90pk`, `vxbpjfo3`, `tu6rcgy4`). The
 *   bytes are built here and land through the M42 record store of the
 *   `sources` root (byte adapter), with the actor `agent`: one commit point,
 *   the conflict checked under the path lock, and the change event of origin
 *   `server`. The path handed over is spelled as the file lies on disk (the
 *   store's mutex and suppression are keyed by the literal path). A new file
 *   goes with `expectAbsent`, an existing one with the hash this tool read; a
 *   file outside the root's namespace (matching its `.gitignore`) goes with
 *   `chain: false`, membership asked on every write. `unchanged` is decided
 *   here, before the primitive, so identical bytes give no event.
 * - **File fidelity.** A write keeps the line endings, BOM and final newline of
 *   the existing file.
 * - Nothing is committed and the git index is never touched. 2.1.115 (M62
 *   `k5oiyjgd`, M66 `g7e2ozoz`): the commits of a brief implementation are the
 *   workflow engine's, in the step commit of the run `brief-implementation`.
 */

export type CodeWriteErrorCode =
  | 'ROOT_NOT_FOUND'
  | 'CODE_PATH_EXCLUDED'
  | 'CODE_PATH_NOT_FOUND'
  | 'CODE_PATH_EXISTS'
  | 'CODE_FILE_BINARY'
  | 'HASH_REQUIRED'
  | 'HASH_MISMATCH'
  | 'FIND_NOT_FOUND'
  | 'MATCH_COUNT_MISMATCH'
  | 'INVALID_ARGUMENT';

/** A refusal: its code, one sentence of what to do (`hint`), and the data a second try needs. */
export class CodeWriteError extends Error {
  constructor(
    readonly code: CodeWriteErrorCode,
    message: string,
    readonly hint: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'CodeWriteError';
  }
}

export interface ChangedRange {
  startLine: number;
  endLine: number;
}

export interface WriteCodeFileResult {
  /** 2.1.169 (M65 `bvtqn4qk`): the code root written in; `path` is relative to it. */
  rootId: string;
  path: string;
  status: 'created' | 'replaced' | 'unchanged';
  hash: string;
  totalLines: number;
  changedRanges: ChangedRange[];
}

export interface SmartReplaceResult {
  rootId: string;
  path: string;
  status: 'edited' | 'unchanged';
  hash: string;
  totalLines: number;
  /** Replacements made across the whole call. */
  replacements: number;
  /** One per text edit, in the call's order. */
  edits: SmartEditReport[];
}

export interface CodeReferences {
  files: Array<{ path: string; lines: number[] }>;
  total: number;
  truncated: boolean;
}

export interface MoveCodeFileResult {
  /** The one code root of both paths. */
  rootId: string;
  from: string;
  to: string;
  status: 'moved';
  hash: string;
  references: CodeReferences;
}

export interface DeleteCodeFileResult {
  rootId: string;
  path: string;
  status: 'deleted' | 'unchanged';
  references: CodeReferences;
}

/** `references.files` holds at most this many files; `total` counts them all. */
export const REFERENCES_LIMIT = 50;
/** Hit lines listed per file of `references`. */
export const REFERENCE_LINES_LIMIT = 20;
/** Candidates listed with `CODE_PATH_NOT_FOUND`. */
const NEAREST_LIMIT = 5;
/** A file larger than this is not scanned for references. */
const REFERENCE_SCAN_MAX_BYTES = 4 * 1024 * 1024;

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function hashFile(abs: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const h = createHash('sha256');
    fs.createReadStream(abs)
      .on('data', (chunk) => h.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** The lines of a text; a final newline does not open a line (as `get_code_file` counts them). */
function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** One range of the new file's lines that differ from the old file (common head and tail removed). */
function changedRanges(oldText: string | null, newText: string): ChangedRange[] {
  const next = splitLines(newText);
  if (oldText === null) return next.length === 0 ? [] : [{ startLine: 1, endLine: next.length }];
  const prev = splitLines(oldText);
  let head = 0;
  while (head < prev.length && head < next.length && prev[head] === next[head]) head += 1;
  let tail = 0;
  while (
    tail < prev.length - head &&
    tail < next.length - head &&
    prev[prev.length - 1 - tail] === next[next.length - 1 - tail]
  ) {
    tail += 1;
  }
  if (head === prev.length && head === next.length) return [];
  const start = head + 1;
  const end = next.length - tail;
  if (end >= start) return [{ startLine: start, endLine: end }];
  // Lines were only removed: the range is the line where they were.
  if (next.length === 0) return [];
  const at = Math.min(start, next.length);
  return [{ startLine: at, endLine: at }];
}

/**
 * The agent's text shaped like the existing file's bytes: its BOM, its line
 * endings (CRLF when the file uses them) and its final newline (present or
 * absent) are kept. A new file is written as given.
 */
export function fitToFile(existing: Buffer | null, content: string): Buffer {
  if (existing === null) return Buffer.from(content, 'utf8');
  const hadBom = existing.subarray(0, 3).equals(BOM);
  const oldText = (hadBom ? existing.subarray(3) : existing).toString('utf8');
  const crlf = oldText.includes('\r\n');
  const finalNewline = oldText.endsWith('\n');
  let text = content.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (oldText !== '') {
    if (finalNewline && !text.endsWith('\n') && text !== '') text += '\n';
    if (!finalNewline) text = text.replace(/\n+$/, '');
  }
  if (crlf) text = text.replace(/\n/g, '\r\n');
  const body = Buffer.from(text, 'utf8');
  return hadBom ? Buffer.concat([BOM, body]) : body;
}

/**
 * How many times `smart_replace` without `expectedHash` re-reads, re-matches
 * and retries a write the primitive refused as a conflict (M65 `tu6rcgy4`).
 */
export const SMART_REPLACE_ATTEMPTS = 3;

/** The root-relative parent directory of `rel` (`''` for the root). */
function parentOf(rel: string): string {
  const parent = path.posix.dirname(rel);
  return parent === '.' ? '' : parent;
}

/** The process-wide runtime behind {@link detachedStore}: no source is ever mounted in it. */
let detachedRuntime: FileWatchRuntime | null = null;

/**
 * A byte record store over `dir` for a writer built without a project
 * context's mount (a caller with no registry, e.g. a test of the tool alone):
 * the same primitive sequence, in a scope where nothing observes the source,
 * so its chain runs no phase.
 */
function detachedStore(dir: string): ByteRecordMount {
  detachedRuntime ??= new FileWatchRuntime({ fsEvents: false });
  return {
    store: new RecordStore<Buffer, Buffer>({
      registrar: detachedRuntime.scoped('context:code-write-detached'),
      source: 'sources',
      dir,
      adapter: bytesAdapter,
    }),
    inNamespace: () => true,
  };
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}

interface Resolved {
  /** Root-relative posix path (the logical one, normalized). */
  rel: string;
  /** Absolute path under the root. */
  abs: string;
  /** The object at the path, `null` when it does not exist. */
  stat: fs.Stats | null;
  /** Root-relative path of the deepest existing ancestor (or the path itself). */
  deepest: string;
}

export interface CodeWriterOptions {
  /** The code root: the directory of the registry root of kind `sources`. */
  codeRoot: string;
  /**
   * 2.1.169 (M65 `ws0n3s0l`): the id of that registry root, echoed in every
   * answer. Default `sources` (a writer built without a registry).
   */
  rootId?: string;
  /**
   * 2.1.169 (M65 `bvtqn4qk`, `gxaj90pk`): the directories of the project's
   * OTHER code roots. `references[]` walks only this root's files, so a
   * sibling root nested in this root's directory is skipped.
   */
  otherRootDirs?: readonly string[];
  /**
   * The byte record store of the `sources` root, bound to the project
   * context's registrar (M65 `gxaj90pk`). Absent: a store over `codeRoot`
   * that nothing observes.
   */
  store?: ByteRecordMount;
}

/**
 * The write scope's exclusions: the `sources` kind's declaration with the
 * `.gitignore` value dropped (the builder writes ignored files). The
 * declaration already excludes `.git` at any depth (`**\/.git/**`, M62
 * `fxwttx2v`), so a nested repository's `.git` (its hooks, its config, a
 * submodule's `gitdir:` file) is out of scope like the root's.
 */
export function writeScopeExclusions(declared: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of declared) {
    if (p === GITIGNORE_EXCLUSION) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** `textEdits` as `smart_replace` takes it: a non-empty list of `{ find, replaceWith, expectedMatches? }`. */
function parseTextEdits(input: unknown): SmartTextEdit[] {
  const shape = 'pass `textEdits` as a non-empty list of `{ find, replaceWith, expectedMatches? }`';
  if (!Array.isArray(input) || input.length === 0) {
    throw new CodeWriteError('INVALID_ARGUMENT', '`textEdits` must be a non-empty array', shape);
  }
  return input.map((e, i) => {
    const edit = e as Record<string, unknown> | null;
    if (typeof edit?.find !== 'string' || edit.find === '') {
      throw new CodeWriteError('INVALID_ARGUMENT', `edit ${i} needs a non-empty \`find\``, shape, { edit: i });
    }
    if (typeof edit.replaceWith !== 'string') {
      throw new CodeWriteError('INVALID_ARGUMENT', `edit ${i} needs \`replaceWith\` (pass "" to delete the matched text)`, shape, { edit: i });
    }
    const n = edit.expectedMatches;
    if (n !== undefined && n !== null && n !== 'all' && (typeof n !== 'number' || !Number.isInteger(n) || n < 1)) {
      throw new CodeWriteError('INVALID_ARGUMENT', `edit ${i}: \`expectedMatches\` must be an integer >= 1 or "all"`, 'omit it to declare exactly one match', { edit: i });
    }
    return {
      find: edit.find,
      replaceWith: edit.replaceWith,
      ...(n === undefined || n === null ? {} : { expectedMatches: n as number | 'all' }),
    };
  });
}

export class CodeWriter {
  /** 2.1.169 (M65 `ws0n3s0l`): the code root this writer resolves every path in. */
  readonly rootId: string;
  private readonly rootAbs: string;
  /**
   * The other code roots nested in this root's directory, as root-relative
   * posix paths in lower case: their files belong to those roots — a write
   * there is out of this root's scope, and `references[]` does not walk them.
   * Compared case-insensitively, like the exclusions.
   */
  private readonly otherRootRels: readonly string[];
  /** The `sources` kind's exclusions without the `.gitignore` value, compared case-insensitively. */
  private readonly exclusions: readonly string[];
  private readonly patterns: readonly RegExp[];
  private readonly mount: ByteRecordMount;

  constructor(opts: CodeWriterOptions) {
    this.rootId = opts.rootId ?? 'sources';
    this.rootAbs = path.resolve(opts.codeRoot);
    // Only the other roots whose directory lies INSIDE this one matter: a
    // root enclosing this one does not take this root's files away.
    this.otherRootRels = nestedRootRels(this.rootAbs, opts.otherRootDirs ?? []);
    this.mount = opts.store ?? detachedStore(this.rootAbs);
    this.exclusions = writeScopeExclusions(kindDeclaration('sources').exclusions ?? []);
    this.patterns = this.exclusions.map((p) => {
      const re = globToRegExp(p);
      return new RegExp(re.source, `${re.flags}i`);
    });
  }

  /** The write scope as a refusal carries it. */
  private scope(): { rootId: string; root: string; exclusions: readonly string[] } {
    return { rootId: this.rootId, root: this.rootAbs, exclusions: this.exclusions };
  }

  private excludedOne(p: string, isDir: boolean): boolean {
    if (p === '') return false;
    return this.patterns.some((re) => re.test(p) || (isDir && re.test(`${p}/`)));
  }

  /**
   * Is `rel`, or one of its ancestors, excluded from the write scope? The last
   * segment is tested as a directory too: an `X/**` exclusion covers the entry
   * named `X` itself, so a `.git` FILE (a worktree's or a submodule's
   * `gitdir:` pointer) is out of scope like the `.git/` directory.
   */
  private excluded(rel: string): boolean {
    if (rel === '') return false;
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i += 1) {
      if (this.excludedOne(parts.slice(0, i).join('/'), true)) return true;
    }
    return false;
  }

  private outOfScope(input: string, extra: Record<string, unknown> = {}): CodeWriteError {
    return new CodeWriteError(
      'CODE_PATH_EXCLUDED',
      `path '${input}' is outside the write scope of the code root '${this.rootId}'`,
      `write only inside the directory of the code root '${this.rootId}' (a file of another code root takes that root's \`rootId\`), outside .git/, .claude4spec/ and node_modules/, and not through a symlink`,
      { path: input, scope: this.scope(), ...extra },
    );
  }

  /** Does root-relative `rel` lie in (or name) the directory of another code root nested in this one? */
  private inOtherRoot(rel: string): boolean {
    return inNestedRoot(rel, this.otherRootRels);
  }

  private async rootReal(): Promise<string> {
    return fs.promises.realpath(this.rootAbs);
  }

  /** Root-relative posix path of `input`; `null` when it leaves the root. */
  private async lexical(input: string): Promise<string | null> {
    let p = input.replace(/\\/g, '/');
    const absolute = path.posix.isAbsolute(p) || /^[A-Za-z]:\//.test(p);
    if (absolute) {
      const native = path.resolve(p);
      const bases = [this.rootAbs, await this.rootReal().catch(() => this.rootAbs)];
      let inside: string | null = null;
      for (const base of bases) {
        const r = path.relative(base, native);
        if (r === '' || (!r.startsWith('..') && !path.isAbsolute(r))) {
          inside = r.split(path.sep).join('/');
          break;
        }
      }
      if (inside === null) return null;
      p = inside;
    }
    p = path.posix.normalize(p === '' ? '.' : p).replace(/\/+$/, '');
    if (p === '.' || p === '') return '';
    if (p === '..' || p.startsWith('../')) return null;
    return p.replace(/^\.\//, '');
  }

  /**
   * The addressed path within the write scope. Outside the root, excluded (on
   * the logical path or on the real path of the deepest existing ancestor,
   * case-insensitively) or through a symlink → `CODE_PATH_EXCLUDED`.
   */
  private async resolve(input: unknown, name: string): Promise<Resolved> {
    if (typeof input !== 'string' || input.trim() === '') {
      throw new CodeWriteError('INVALID_ARGUMENT', `\`${name}\` is required`, `pass \`${name}\` as a path relative to the code root`);
    }
    const rel = await this.lexical(input);
    if (rel === null) throw this.outOfScope(input);
    if (rel === '') {
      throw new CodeWriteError('INVALID_ARGUMENT', `\`${name}\` names the code root itself, not a file`, `pass the path of a file inside the code root`);
    }
    if (this.excluded(rel)) throw this.outOfScope(rel);
    // 2.1.169 (M65 `ws0n3s0l`): a path in the directory of another code root
    // is that root's file, addressed by its own `rootId`.
    if (this.inOtherRoot(rel)) throw this.outOfScope(rel);
    const parts = rel.split('/');
    let stat: fs.Stats | null = null;
    let deepest = '';
    for (let i = 1; i <= parts.length; i += 1) {
      const sub = parts.slice(0, i).join('/');
      const abs = path.join(this.rootAbs, sub);
      const st = await fs.promises.lstat(abs).catch(() => null);
      if (!st) break;
      if (st.isSymbolicLink()) {
        // The real path of the target: the link resolved, the part below it appended.
        const linkReal = await fs.promises.realpath(abs).catch(() => abs);
        throw this.outOfScope(rel, { realPath: path.join(linkReal, ...parts.slice(i)) });
      }
      deepest = sub;
      if (i < parts.length && !st.isDirectory()) {
        throw new CodeWriteError('INVALID_ARGUMENT', `'${sub}' is a file, not a directory`, `choose a path whose parent directories are directories`, { path: rel });
      }
      if (i === parts.length) stat = st;
    }
    // The real path of the deepest existing ancestor, plus the part that does not exist yet.
    const rootReal = await this.rootReal();
    const deepReal = deepest === '' ? rootReal : await fs.promises.realpath(path.join(this.rootAbs, deepest));
    const realRelHead = path.relative(rootReal, deepReal);
    if (realRelHead.startsWith('..') || path.isAbsolute(realRelHead)) throw this.outOfScope(rel, { realPath: deepReal });
    const rest = deepest === '' ? parts : parts.slice(deepest.split('/').length);
    const realRel = [...(realRelHead === '' ? [] : realRelHead.split(path.sep)), ...rest].join('/');
    if (this.excluded(realRel) || this.inOtherRoot(realRel)) {
      throw this.outOfScope(rel, { realPath: path.join(rootReal, ...realRel.split('/')) });
    }
    return { rel, abs: path.join(this.rootAbs, rel), stat, deepest };
  }

  /** `CODE_PATH_NOT_FOUND` with the nearest existing files of the deepest existing directory. */
  private async notFound(r: Resolved): Promise<CodeWriteError> {
    const dirRel = r.deepest;
    const dirents = await fs.promises.readdir(path.join(this.rootAbs, dirRel), { withFileTypes: true }).catch(() => []);
    const wanted = path.posix.basename(r.rel).toLowerCase();
    const nearest = dirents
      .filter((d) => d.isFile())
      .map((d) => (dirRel === '' ? d.name : `${dirRel}/${d.name}`))
      .filter((p) => !this.excluded(p))
      .map((p) => ({ p, d: levenshtein(path.posix.basename(p).toLowerCase(), wanted) }))
      .sort((a, b) => a.d - b.d || (a.p < b.p ? -1 : a.p > b.p ? 1 : 0))
      .slice(0, NEAREST_LIMIT)
      .map((x) => x.p);
    return new CodeWriteError(
      'CODE_PATH_NOT_FOUND',
      `path '${r.rel}' does not exist in the code root`,
      'pick an existing file, e.g. one of `nearest`, or list the directory with list_code_tree',
      { path: r.rel, nearest },
    );
  }

  /**
   * `r.rel` spelled as the existing part of it lies on disk (M65 `vxbpjfo3`):
   * the primitive's mutex and suppression are keyed by the literal path, so one
   * file must not reach it under two spellings. Only the segments that exist
   * are re-spelled — on a case-sensitive file system a new `Foo.ts` beside
   * `foo.ts` is a file of its own and keeps its name.
   */
  private async onDisk(r: Resolved): Promise<string> {
    if (r.deepest === '') return r.rel;
    const parts = r.rel.split('/');
    const existing = r.deepest.split('/').length;
    const out: string[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const seg = parts[i]!;
      if (i >= existing) {
        out.push(seg);
        continue;
      }
      const names = await fs.promises.readdir(path.join(this.rootAbs, ...out)).catch(() => [] as string[]);
      if (names.includes(seg)) {
        out.push(seg);
        continue;
      }
      const lower = seg.toLowerCase();
      const hits = names.filter((n) => n.toLowerCase() === lower);
      out.push(hits.length === 1 ? hits[0]! : seg);
    }
    return out.join('/');
  }

  /**
   * The options of a primitive write: the actor `agent`, the caller's check,
   * and no reaction chain for a file outside the root's namespace (M65
   * `gxaj90pk`) — membership asked now, at this write.
   */
  private writeOptions(rel: string, check: Pick<RecordWriteOptions, 'expectedHash' | 'expectAbsent'>): RecordWriteOptions {
    return { ...check, actor: 'agent', ...(this.mount.inNamespace(rel) ? {} : { chain: false }) };
  }

  /** `write_code_file` — create or overwrite one text file. */
  async writeFile(args: { path: unknown; content: unknown; expectedHash?: unknown }): Promise<WriteCodeFileResult> {
    if (typeof args.content !== 'string') {
      throw new CodeWriteError('INVALID_ARGUMENT', '`content` must be a string', 'pass the full new text of the file as `content`');
    }
    const expectedHash = args.expectedHash === undefined || args.expectedHash === null ? undefined : String(args.expectedHash);
    const r = await this.resolve(args.path, 'path');
    if (r.stat && !r.stat.isFile()) {
      throw new CodeWriteError('INVALID_ARGUMENT', `path '${r.rel}' is a directory, not a file`, 'pass the path of a file', { path: r.rel });
    }
    if (r.stat === null) {
      if (expectedHash !== undefined) {
        throw new CodeWriteError(
          'HASH_MISMATCH',
          `file '${r.rel}' does not exist, but \`expectedHash\` was given`,
          'omit `expectedHash` to create the file, or check the path',
          { path: r.rel, currentHash: null },
        );
      }
      const bytes = fitToFile(null, args.content);
      const rel = await this.onDisk(r);
      let written: { hash: string; content: Buffer };
      try {
        // A new file goes with `expectAbsent`: a file created between the look
        // above and the write is a conflict under the path lock, not overwritten.
        written = await this.mount.store.write(rel, bytes, this.writeOptions(rel, { expectAbsent: true }));
      } catch (err) {
        if (!(err instanceof RecordConflictError)) throw err;
        throw new CodeWriteError(
          'HASH_REQUIRED',
          `file '${rel}' exists: overwriting it needs \`expectedHash\``,
          're-read the file with get_code_file, then retry with its hash as `expectedHash` (`currentHash` is the hash now)',
          { path: rel, currentHash: err.currentHash },
        );
      }
      const text = written.content.toString('utf8');
      return { rootId: this.rootId, path: rel, status: 'created', hash: written.hash, totalLines: splitLines(text).length, changedRanges: changedRanges(null, text) };
    }
    // Every refusal below names the path as it lies on disk, like the
    // primitive's own conflict does (M65 `vxbpjfo3`).
    const rel = await this.onDisk(r);
    const existing = await fs.promises.readFile(path.join(this.rootAbs, rel));
    const currentHash = sha256(existing);
    if (isBinaryContent(existing)) {
      throw new CodeWriteError(
        'CODE_FILE_BINARY',
        `file '${rel}' is binary`,
        'binary files cannot be written through this tool: report the file you need as a deviation',
        { path: rel },
      );
    }
    const bytes = fitToFile(existing, args.content);
    const oldText = existing.toString('utf8');
    // Identical content is checked before the hash: a repeated call changes nothing.
    if (bytes.equals(existing)) {
      return { rootId: this.rootId, path: rel, status: 'unchanged', hash: currentHash, totalLines: splitLines(oldText).length, changedRanges: [] };
    }
    if (expectedHash === undefined) {
      throw new CodeWriteError(
        'HASH_REQUIRED',
        `file '${rel}' exists: overwriting it needs \`expectedHash\``,
        're-read the file with get_code_file, then retry with its hash as `expectedHash` (`currentHash` is the hash now)',
        { path: rel, currentHash },
      );
    }
    if (expectedHash !== currentHash) {
      throw new CodeWriteError(
        'HASH_MISMATCH',
        `file '${rel}' changed since \`expectedHash\` was read`,
        're-read the file with get_code_file, re-apply your change, and retry with the new hash',
        { path: rel, currentHash },
      );
    }
    let written: { hash: string; content: Buffer };
    try {
      // The hash is checked again by the primitive, under the path lock: a
      // change between the read above and the write (a parallel call, a command
      // of `run_command`) is a conflict, not a lost update.
      written = await this.mount.store.write(rel, bytes, this.writeOptions(rel, { expectedHash }));
    } catch (err) {
      if (!(err instanceof RecordConflictError)) throw err;
      throw new CodeWriteError(
        'HASH_MISMATCH',
        `file '${rel}' changed since \`expectedHash\` was read`,
        're-read the file with get_code_file, re-apply your change, and retry with the new hash',
        { path: rel, currentHash: err.currentHash },
      );
    }
    const text = written.content.toString('utf8');
    return {
      rootId: this.rootId,
      path: rel,
      status: 'replaced',
      hash: written.hash,
      totalLines: splitLines(text).length,
      changedRanges: changedRanges(oldText, text),
    };
  }

  /**
   * `smart_replace` — find-and-replace edits on one existing text file, all or
   * none (M65 `eyds5h71`–`y0vekwau`; the matching in {@link smartReplaceText}).
   * The path checks, the binary refusal, the hash and the file fidelity are the
   * writes' own: BOM and line endings are kept, and `expectedHash` is optional
   * (the `find` checks the content). Order: the matching, then identical
   * content (`unchanged`, before the hash), then the hash guard — a stale hash
   * wins over a matching refusal, because the file the agent read is gone.
   */
  async smartReplace(args: { path: unknown; textEdits: unknown; match?: unknown; expectedHash?: unknown }): Promise<SmartReplaceResult> {
    const edits = parseTextEdits(args.textEdits);
    const mode: MatchMode = args.match === undefined || args.match === null ? 'smart' : (args.match as MatchMode);
    if (mode !== 'smart' && mode !== 'literal') {
      throw new CodeWriteError('INVALID_ARGUMENT', '`match` must be "smart" or "literal"', 'omit `match` for smart matching, or pass "literal" where whitespace is content');
    }
    const expectedHash = args.expectedHash === undefined || args.expectedHash === null ? undefined : String(args.expectedHash);
    const r = await this.resolve(args.path, 'path');
    if (r.stat === null) throw await this.notFound(r);
    if (!r.stat.isFile()) {
      throw new CodeWriteError('INVALID_ARGUMENT', `path '${r.rel}' is a directory, not a file`, 'pass the path of a file', { path: r.rel });
    }
    const rel = await this.onDisk(r);
    const stale = (currentHash: string | null): CodeWriteError =>
      new CodeWriteError(
        'HASH_MISMATCH',
        `file '${rel}' changed since \`expectedHash\` was read`,
        're-read the file with get_code_file, rebuild your edits on it, and retry with the new hash (or omit `expectedHash`)',
        { path: rel, currentHash },
      );
    /**
     * M65 `tu6rcgy4`: without `expectedHash` the edit hands the primitive the
     * hash of the version it read; on a conflict it reads the file again,
     * matches `find` again and retries, a bounded number of times — parallel
     * calls in one node must not lose a change. With `expectedHash` the
     * primitive's conflict is the agent's `HASH_MISMATCH`.
     */
    let lastHash: string | null = null;
    for (let attempt = 0; attempt < SMART_REPLACE_ATTEMPTS; attempt += 1) {
      const existing = await fs.promises.readFile(path.join(this.rootAbs, rel)).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
      // Deleted between the calls of a retry: the file the edit needs is gone.
      if (existing === null) {
        const parent = path.posix.dirname(rel);
        throw await this.notFound({ ...r, rel, stat: null, deepest: parent === '.' ? '' : parent });
      }
      const currentHash = sha256(existing);
      lastHash = currentHash;
      if (isBinaryContent(existing)) {
        throw new CodeWriteError(
          'CODE_FILE_BINARY',
          `file '${rel}' is binary`,
          'binary files cannot be edited through this tool: report the change you need as a deviation',
          { path: rel },
        );
      }
      const hadBom = existing.subarray(0, 3).equals(BOM);
      const oldText = (hadBom ? existing.subarray(3) : existing).toString('utf8');
      const outcome = smartReplaceText(oldText, edits, mode);
      if (!outcome.ok) {
        if (expectedHash !== undefined && expectedHash !== currentHash) throw stale(currentHash);
        throw new CodeWriteError(outcome.code, outcome.message, outcome.hint, { path: rel, ...outcome.data });
      }
      const body = Buffer.from(outcome.text, 'utf8');
      const bytes = hadBom ? Buffer.concat([BOM, body]) : body;
      const result = { replacements: outcome.replacements, edits: outcome.edits };
      // Identical content is checked before the hash and before the primitive:
      // a repeated call changes nothing and gives no change event.
      if (bytes.equals(existing)) {
        return { rootId: this.rootId, path: rel, status: 'unchanged', hash: currentHash, totalLines: splitLines(oldText).length, ...result };
      }
      if (expectedHash !== undefined && expectedHash !== currentHash) throw stale(currentHash);
      try {
        const written = await this.mount.store.write(rel, bytes, this.writeOptions(rel, { expectedHash: expectedHash ?? currentHash }));
        // BOM checked on the bytes, like the rest of this file: a literal
        // invisible character in the source is too easy to lose.
        const settledBytes = written.content.subarray(0, 3).equals(BOM) ? written.content.subarray(3) : written.content;
        const settled = settledBytes.toString('utf8');
        return { rootId: this.rootId, path: rel, status: 'edited', hash: written.hash, totalLines: splitLines(settled).length, ...result };
      } catch (err) {
        if (!(err instanceof RecordConflictError)) throw err;
        if (expectedHash !== undefined) throw stale(err.currentHash);
        lastHash = err.currentHash;
        // The file changed under the edit: read it again and match again.
      }
    }
    throw new CodeWriteError(
      'HASH_MISMATCH',
      `file '${rel}' kept changing while the edit was applied (${SMART_REPLACE_ATTEMPTS} attempts)`,
      're-read the file with get_code_file and retry the edit',
      { path: rel, currentHash: lastHash },
    );
  }

  /** `move_code_file` — move or rename one file, text or binary. */
  async moveFile(args: { from: unknown; to: unknown }): Promise<MoveCodeFileResult> {
    const from = await this.resolve(args.from, 'from');
    if (from.stat === null) throw await this.notFound(from);
    if (!from.stat.isFile()) {
      throw new CodeWriteError('INVALID_ARGUMENT', `path '${from.rel}' is a directory: only files are moved`, 'move the files of the directory one by one', { path: from.rel });
    }
    const to = await this.resolve(args.to, 'to');
    // Both paths as they lie on disk (M65 `vxbpjfo3`); of the target only its
    // directories — its file name is the one the agent asks for, which a
    // case-only rename must keep.
    const fromRel = await this.onDisk(from);
    const toRel = await this.onDiskTarget(to);
    const exists = async (): Promise<CodeWriteError> => {
      const st = await fs.promises.lstat(path.join(this.rootAbs, toRel)).catch(() => null);
      const currentHash = st?.isFile() ? await hashFile(path.join(this.rootAbs, toRel)).catch(() => null) : null;
      return new CodeWriteError(
        'CODE_PATH_EXISTS',
        `target '${toRel}' already exists`,
        'choose another target, or overwrite the target deliberately with write_code_file using `currentHash` as `expectedHash`',
        { to: toRel, currentHash },
      );
    };
    if (to.stat !== null) {
      const sameFile = to.stat.ino === from.stat.ino && to.stat.dev === from.stat.dev;
      const caseOnly = sameFile && fromRel !== toRel && fromRel.toLowerCase() === toRel.toLowerCase();
      // Taken by another file, by the same file under another name (a hard
      // link), or by the source itself: only a case-only rename passes.
      if (!caseOnly) throw await exists();
    }
    /**
     * Spelled on disk, the target is the source itself (only the case of a
     * directory differed): the target exists, so the call is refused
     * `CODE_PATH_EXISTS`, as the mcp-tool `implementation-tools-move-code-file`
     * (2.1.134) answers an existing target — it has no `unchanged` status.
     */
    if (fromRel === toRel) throw await exists();
    /**
     * M65 `vxbpjfo3`: the move goes through the primitive with the hash of the
     * source this tool read — the move itself does not depend on the bytes, so a
     * source changed meanwhile is read again and the move retried, a bounded
     * number of times. An occupied target is refused under the path locks, never
     * overwritten; a case-only rename of the same file is not occupied (M42).
     */
    let lastHash: string | null = null;
    for (let attempt = 0; attempt < SMART_REPLACE_ATTEMPTS; attempt += 1) {
      const fromHash = await hashFile(path.join(this.rootAbs, fromRel)).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
      if (fromHash === null) throw await this.notFound({ ...from, rel: fromRel, stat: null, deepest: parentOf(fromRel) });
      lastHash = fromHash;
      try {
        const moved = await this.mount.store.move(fromRel, toRel, this.moveOptions(fromRel, toRel, fromHash));
        return { rootId: this.rootId, from: fromRel, to: toRel, status: 'moved', hash: moved.hash, references: await this.references(fromRel) };
      } catch (err) {
        if (err instanceof RecordTargetExistsError) throw await exists();
        if (err instanceof RecordMissingError) {
          throw await this.notFound({ ...from, rel: fromRel, stat: null, deepest: parentOf(fromRel) });
        }
        if (!(err instanceof RecordConflictError)) throw err;
        lastHash = err.currentHash;
      }
    }
    throw new CodeWriteError(
      'HASH_MISMATCH',
      `file '${fromRel}' kept changing while it was moved (${SMART_REPLACE_ATTEMPTS} attempts)`,
      're-read the file with get_code_file and retry the move',
      { path: fromRel, currentHash: lastHash },
    );
  }

  /**
   * The options of a primitive move: the actor `agent`, the source's hash, and
   * no reaction chain only when BOTH paths lie outside the root's namespace —
   * the primitive runs one chain setting for both paths, and an event about a
   * file the interface shows must not be lost.
   */
  private moveOptions(fromRel: string, toRel: string, expectedHash: string): RecordWriteOptions {
    const outside = !this.mount.inNamespace(fromRel) && !this.mount.inNamespace(toRel);
    return { expectedHash, actor: 'agent', ...(outside ? { chain: false } : {}) };
  }

  /**
   * The target of a move spelled on disk in its directories only (M65
   * `vxbpjfo3`): the file name stays as asked, so `readme.md` → `README.md`
   * keeps the new case.
   */
  private async onDiskTarget(r: Resolved): Promise<string> {
    const slash = r.rel.lastIndexOf('/');
    if (slash < 0) return r.rel;
    const dirRel = r.rel.slice(0, slash);
    const deepest = r.deepest.length > dirRel.length ? dirRel : r.deepest;
    const dir = await this.onDisk({ ...r, rel: dirRel, deepest });
    return `${dir}/${r.rel.slice(slash + 1)}`;
  }

  /** `delete_code_file` — delete one file, text or binary; a missing file is `unchanged`. */
  async deleteFile(args: { path: unknown }): Promise<DeleteCodeFileResult> {
    const r = await this.resolve(args.path, 'path');
    if (r.stat === null) return { rootId: this.rootId, path: r.rel, status: 'unchanged', references: await this.references(r.rel) };
    if (!r.stat.isFile()) {
      throw new CodeWriteError('INVALID_ARGUMENT', `path '${r.rel}' is a directory: only files are deleted`, 'delete the files of the directory one by one', { path: r.rel });
    }
    // M65 `vxbpjfo3`: through the primitive, spelled as the file lies on disk,
    // with the actor `agent` — its event carries `origin: server` (M40
    // `j37qjvvh`). A file gone meanwhile is the primitive's "no change".
    const rel = await this.onDisk(r);
    const removed = await this.mount.store.remove(rel, this.writeOptions(rel, {}));
    return { rootId: this.rootId, path: rel, status: removed ? 'deleted' : 'unchanged', references: await this.references(rel) };
  }

  /**
   * Candidates to update after a move or a delete: the text files of the root
   * (its namespace, as the code reads see it) whose lines contain the old
   * root-relative path, with its extension or without. Unverified: a relative
   * import (`../`) may not be listed.
   *
   * ASSUMPTION:code-write-references-namespace — the scan covers the root's
   * namespace as the code reads see it (the `.gitignore` patterns subtracted),
   * not the write scope: an ignored build output is no file to update.
   */
  private async references(oldRel: string): Promise<CodeReferences> {
    const ext = path.posix.extname(oldRel);
    const stem = ext === '' ? oldRel : oldRel.slice(0, -ext.length);
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![A-Za-z0-9_-])${esc(stem)}(?![A-Za-z0-9_-])`);
    const namespace: RootNamespace = namespaceExclusions(kindDeclaration('sources'), { id: this.rootId, dir: this.rootAbs }, this.rootAbs);
    const hits: Array<{ path: string; lines: number[] }> = [];
    const walk = async (dirRel: string): Promise<void> => {
      const dirents = await fs.promises.readdir(path.join(this.rootAbs, dirRel), { withFileTypes: true }).catch(() => []);
      dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const d of dirents) {
        const rel = dirRel === '' ? d.name : `${dirRel}/${d.name}`;
        if (d.isDirectory()) {
          // 2.1.169 (M65 `bvtqn4qk`): the files of another code root are not searched.
          if (!namespace.excludes(rel, true) && !this.inOtherRoot(rel)) await walk(rel);
          continue;
        }
        if (!d.isFile() || namespace.excludes(rel, false)) continue;
        const abs = path.join(this.rootAbs, rel);
        const st = await fs.promises.stat(abs).catch(() => null);
        if (!st || st.size > REFERENCE_SCAN_MAX_BYTES) continue;
        const buf = await fs.promises.readFile(abs).catch(() => null);
        if (!buf || isBinaryContent(buf)) continue;
        const lines: number[] = [];
        splitLines(buf.toString('utf8')).forEach((line, i) => {
          if (re.test(line)) lines.push(i + 1);
        });
        if (lines.length > 0) hits.push({ path: rel, lines: lines.slice(0, REFERENCE_LINES_LIMIT) });
      }
    };
    await walk('');
    return { files: hits.slice(0, REFERENCES_LIMIT), total: hits.length, truncated: hits.length > REFERENCES_LIMIT };
  }
}

/**
 * The directories of `otherDirs` that lie strictly inside `rootDir`, as
 * root-relative posix paths in lower case (a root enclosing this one does not
 * take this root's files away).
 */
export function nestedRootRels(rootDir: string, otherDirs: readonly string[]): string[] {
  const rootAbs = path.resolve(rootDir);
  const out: string[] = [];
  for (const d of otherDirs) {
    const r = path.relative(rootAbs, path.resolve(d));
    if (r === '' || r.startsWith('..') || path.isAbsolute(r)) continue;
    const rel = r.split(path.sep).join('/').toLowerCase();
    if (!out.includes(rel)) out.push(rel);
  }
  return out;
}

/**
 * Does root-relative posix `rel` lie in (or name) one of `nestedRels` (from
 * {@link nestedRootRels})? Compared by whole segments and case-insensitively,
 * like the write scope's exclusions: on a case-insensitive file system
 * `WEB/x.ts` lands in the directory `web`.
 */
export function inNestedRoot(rel: string, nestedRels: readonly string[]): boolean {
  if (nestedRels.length === 0 || rel === '') return false;
  const p = rel.replace(/\\/g, '/').toLowerCase();
  return nestedRels.some((d) => p === d || p.startsWith(`${d}/`));
}

/** One code root a {@link CodeWriters} writes in: its registry id, its directory and its byte record store. */
export interface CodeWriteRoot {
  rootId: string;
  /** Absolute directory of the root. */
  dir: string;
  /** The byte record store of the root (M65 `gxaj90pk`); absent: a store nothing observes. */
  store?: ByteRecordMount;
}

/**
 * 2.1.169 (M65 `ws0n3s0l`, `gxaj90pk`) — the code writers of a project: one
 * {@link CodeWriter} per registry root of kind `sources`, keyed by `rootId`.
 * Every code write addresses its file by `(rootId, path)`; the root is
 * resolved from the registry by `rootId`, never derived from the path, and the
 * others are not iterated. A `rootId` outside the `sources` roots — unknown, or
 * a root of another kind — refuses `ROOT_NOT_FOUND` (M02 `o01s9mwl`); a missing
 * `rootId` is a bad argument. Each writer knows the directories of the other
 * roots, so a path in a sibling root nested in its directory is out of its
 * scope and `references[]` stays inside its own files.
 */
export class CodeWriters {
  private readonly byId: ReadonlyMap<string, CodeWriter>;

  constructor(roots: readonly CodeWriteRoot[]) {
    const dirs = roots.map((r) => path.resolve(r.dir));
    this.byId = new Map(
      roots.map((r) => {
        const own = path.resolve(r.dir);
        const writer = new CodeWriter({
          codeRoot: r.dir,
          rootId: r.rootId,
          otherRootDirs: dirs.filter((d) => d !== own),
          ...(r.store ? { store: r.store } : {}),
        });
        return [r.rootId, writer] as const;
      }),
    );
  }

  /** The ids of the code roots, in registry order. */
  get ids(): string[] {
    return [...this.byId.keys()];
  }

  /** The writer of `rootId`: missing → `INVALID_ARGUMENT`, outside the `sources` roots → `ROOT_NOT_FOUND`. */
  resolve(rootId: unknown): CodeWriter {
    const ids = this.ids.length === 0 ? '(none)' : this.ids.map((id) => `'${id}'`).join(', ');
    if (typeof rootId !== 'string' || rootId.trim() === '') {
      throw new CodeWriteError('INVALID_ARGUMENT', '`rootId` is required', `pass one of the code roots: ${ids}`, { codeRoots: this.ids });
    }
    const writer = this.byId.get(rootId);
    if (!writer) {
      throw new CodeWriteError('ROOT_NOT_FOUND', `'${rootId}' is not a code root of this project`, `pass one of the code roots: ${ids}`, {
        rootId,
        codeRoots: this.ids,
      });
    }
    return writer;
  }
}
