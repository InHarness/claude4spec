import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { globToRegExp, kindDeclaration } from '../../shared/root-kinds.js';
import { GITIGNORE_EXCLUSION, namespaceExclusions, type RootNamespace } from '../roots/namespace.js';
import { isBinaryContent } from '../code-root/code-root-reader.js';
import { smartReplaceText, type MatchMode, type SmartEditReport, type SmartTextEdit } from './smart-replace.js';

/**
 * 2.1.106 (M65 `qcaf58bk`–`bvtqn4qk`, `eyds5h71`–`y0vekwau`, M62 `dntcorie`) —
 * the code changes of a `brief_implementation` thread: `write_code_file`,
 * `smart_replace`, `move_code_file`, `delete_code_file` of the
 * `implementation-tools` server (2.1.122: the exception belongs to the thread
 * type, not to a role — M65 `1zgve19j`, M62 `dntcorie`).
 *
 * - **Outside the roots facade.** The `sources` root keeps `zapis = nie`: its
 *   facade stays read-only for every other write. These writes are the one
 *   exception M62 `dntcorie` names in its `Gated behavior` (M02 `m02l13001`:
 *   a write past the facade is declared by its consumer, there only). They run
 *   in the host process on the code root, with the same path resolution as the
 *   code reads.
 * - **Write scope.** The code root minus the `sources` kind's exclusions, read
 *   from the kind's declaration (never a list here), WITHOUT the `.gitignore`
 *   value: the builder creates and changes files git ignores. A root-anchored
 *   exclusion (`.git/**`) applies at any depth ({@link writeScopeExclusions}).
 * - **Paths.** `./`, both separators and an absolute path inside the root are
 *   accepted. Scope and exclusions are checked on the logical path and on the
 *   real path of the deepest existing ancestor, case-insensitively; a path
 *   through a symlink is refused `CODE_PATH_EXCLUDED` with the real path.
 * - **Conflicts.** Overwriting an existing file needs `expectedHash` (the
 *   sha256 of the raw bytes, as `get_code_file` computes it).
 * - **File fidelity.** A write keeps the line endings, BOM and final newline of
 *   the existing file.
 * - Nothing is committed and the git index is never touched. 2.1.115 (M62
 *   `k5oiyjgd`, M66 `g7e2ozoz`): the commits of a brief implementation are the
 *   workflow engine's, in the step commit of the run `brief-implementation`.
 */

export type CodeWriteErrorCode =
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
  path: string;
  status: 'created' | 'replaced' | 'unchanged';
  hash: string;
  totalLines: number;
  changedRanges: ChangedRange[];
}

export interface SmartReplaceResult {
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
  from: string;
  to: string;
  status: 'moved';
  hash: string;
  references: CodeReferences;
}

export interface DeleteCodeFileResult {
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

/** Write `bytes` to `abs` whole or not at all: a temporary sibling, then a rename. */
async function writeAtomic(abs: string, bytes: Buffer, mode?: number): Promise<void> {
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.c4s-${randomBytes(6).toString('hex')}.tmp`);
  try {
    await fs.promises.writeFile(tmp, bytes, mode === undefined ? undefined : { mode });
    if (mode !== undefined) await fs.promises.chmod(tmp, mode);
    await fs.promises.rename(tmp, abs);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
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
}

/**
 * The write scope's exclusions, from the `sources` kind's declaration: the
 * `.gitignore` value dropped (the builder writes ignored files), and every
 * pattern anchored at the root (`.git/**`) also applied at any depth
 * (`**\/.git/**`), so a nested repository's `.git` (its hooks, its config, a
 * submodule's `gitdir:` file) is out of scope like the root's.
 *
 * ASSUMPTION:code-write-nested-git — the declaration anchors `.git/**` at the
 * root because the code reads see one repository; for writes, a nested `.git`
 * is the same hazard (a planted hook runs on the next git command there).
 */
export function writeScopeExclusions(declared: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of declared) {
    if (p === GITIGNORE_EXCLUSION) continue;
    if (!out.includes(p)) out.push(p);
    if (!p.startsWith('**/')) {
      const deep = `**/${p}`;
      if (!out.includes(deep)) out.push(deep);
    }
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
  private readonly rootAbs: string;
  /** The `sources` kind's exclusions without the `.gitignore` value, compared case-insensitively. */
  private readonly exclusions: readonly string[];
  private readonly patterns: readonly RegExp[];

  constructor(opts: CodeWriterOptions) {
    this.rootAbs = path.resolve(opts.codeRoot);
    this.exclusions = writeScopeExclusions(kindDeclaration('sources').exclusions ?? []);
    this.patterns = this.exclusions.map((p) => {
      const re = globToRegExp(p);
      return new RegExp(re.source, `${re.flags}i`);
    });
  }

  /** The write scope as a refusal carries it. */
  private scope(): { root: string; exclusions: readonly string[] } {
    return { root: this.rootAbs, exclusions: this.exclusions };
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
      `path '${input}' is outside the write scope of the code root`,
      'write only inside the code root, outside .git/, .claude4spec/ and node_modules/, and not through a symlink',
      { path: input, scope: this.scope(), ...extra },
    );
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
    if (this.excluded(realRel)) throw this.outOfScope(rel, { realPath: path.join(rootReal, ...realRel.split('/')) });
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
      await fs.promises.mkdir(path.dirname(r.abs), { recursive: true });
      await writeAtomic(r.abs, bytes);
      const text = bytes.toString('utf8');
      return { path: r.rel, status: 'created', hash: sha256(bytes), totalLines: splitLines(text).length, changedRanges: changedRanges(null, text) };
    }
    const existing = await fs.promises.readFile(r.abs);
    const currentHash = sha256(existing);
    if (isBinaryContent(existing)) {
      throw new CodeWriteError(
        'CODE_FILE_BINARY',
        `file '${r.rel}' is binary`,
        'binary files cannot be written through this tool: report the file you need as a deviation',
        { path: r.rel },
      );
    }
    const bytes = fitToFile(existing, args.content);
    const oldText = existing.toString('utf8');
    // Identical content is checked before the hash: a repeated call changes nothing.
    if (bytes.equals(existing)) {
      return { path: r.rel, status: 'unchanged', hash: currentHash, totalLines: splitLines(oldText).length, changedRanges: [] };
    }
    if (expectedHash === undefined) {
      throw new CodeWriteError(
        'HASH_REQUIRED',
        `file '${r.rel}' exists: overwriting it needs \`expectedHash\``,
        're-read the file with get_code_file, then retry with its hash as `expectedHash` (`currentHash` is the hash now)',
        { path: r.rel, currentHash },
      );
    }
    if (expectedHash !== currentHash) {
      throw new CodeWriteError(
        'HASH_MISMATCH',
        `file '${r.rel}' changed since \`expectedHash\` was read`,
        're-read the file with get_code_file, re-apply your change, and retry with the new hash',
        { path: r.rel, currentHash },
      );
    }
    await writeAtomic(r.abs, bytes, r.stat.mode & 0o7777);
    const text = bytes.toString('utf8');
    return {
      path: r.rel,
      status: 'replaced',
      hash: sha256(bytes),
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
    const existing = await fs.promises.readFile(r.abs);
    const currentHash = sha256(existing);
    if (isBinaryContent(existing)) {
      throw new CodeWriteError(
        'CODE_FILE_BINARY',
        `file '${r.rel}' is binary`,
        'binary files cannot be edited through this tool: report the change you need as a deviation',
        { path: r.rel },
      );
    }
    const stale = (): CodeWriteError =>
      new CodeWriteError(
        'HASH_MISMATCH',
        `file '${r.rel}' changed since \`expectedHash\` was read`,
        're-read the file with get_code_file, rebuild your edits on it, and retry with the new hash (or omit `expectedHash`)',
        { path: r.rel, currentHash },
      );
    const hadBom = existing.subarray(0, 3).equals(BOM);
    const oldText = (hadBom ? existing.subarray(3) : existing).toString('utf8');
    const outcome = smartReplaceText(oldText, edits, mode);
    if (!outcome.ok) {
      if (expectedHash !== undefined && expectedHash !== currentHash) throw stale();
      throw new CodeWriteError(outcome.code, outcome.message, outcome.hint, { path: r.rel, ...outcome.data });
    }
    const body = Buffer.from(outcome.text, 'utf8');
    const bytes = hadBom ? Buffer.concat([BOM, body]) : body;
    const result = { replacements: outcome.replacements, edits: outcome.edits };
    // Identical content is checked before the hash: a repeated call changes nothing.
    if (bytes.equals(existing)) {
      return { path: r.rel, status: 'unchanged', hash: currentHash, totalLines: splitLines(oldText).length, ...result };
    }
    if (expectedHash !== undefined && expectedHash !== currentHash) throw stale();
    await writeAtomic(r.abs, bytes, r.stat.mode & 0o7777);
    return { path: r.rel, status: 'edited', hash: sha256(bytes), totalLines: splitLines(outcome.text).length, ...result };
  }

  /** `move_code_file` — move or rename one file, text or binary. */
  async moveFile(args: { from: unknown; to: unknown }): Promise<MoveCodeFileResult> {
    const from = await this.resolve(args.from, 'from');
    if (from.stat === null) throw await this.notFound(from);
    if (!from.stat.isFile()) {
      throw new CodeWriteError('INVALID_ARGUMENT', `path '${from.rel}' is a directory: only files are moved`, 'move the files of the directory one by one', { path: from.rel });
    }
    const to = await this.resolve(args.to, 'to');
    if (to.stat !== null) {
      const sameFile = to.stat.ino === from.stat.ino && to.stat.dev === from.stat.dev;
      const caseOnly = sameFile && from.rel !== to.rel && from.rel.toLowerCase() === to.rel.toLowerCase();
      if (!caseOnly) {
        const currentHash = to.stat.isFile() ? await hashFile(to.abs) : null;
        throw new CodeWriteError(
          'CODE_PATH_EXISTS',
          `target '${to.rel}' already exists`,
          'choose another target, or overwrite the target deliberately with write_code_file using `currentHash` as `expectedHash`',
          { to: to.rel, currentHash },
        );
      }
    }
    await fs.promises.mkdir(path.dirname(to.abs), { recursive: true });
    if (to.stat !== null) {
      // A case-only rename of the same file: the target IS the source.
      await fs.promises.rename(from.abs, to.abs);
    } else {
      await this.moveNoClobber(from.abs, to.abs, to.rel);
    }
    const hash = await hashFile(to.abs);
    return { from: from.rel, to: to.rel, status: 'moved', hash, references: await this.references(from.rel) };
  }

  /**
   * Move `fromAbs` to `toAbs` without ever replacing a file at `toAbs`: a hard
   * link (which fails on an existing target) and then the source unlinked, so
   * a target created after the existence check is refused `CODE_PATH_EXISTS`
   * instead of being overwritten as `rename` would. Where hard links are not
   * possible (another device, a file system without them), an exclusive copy
   * (`COPYFILE_EXCL`, the same guarantee) replaces the link.
   */
  private async moveNoClobber(fromAbs: string, toAbs: string, toRel: string): Promise<void> {
    const exists = async (): Promise<CodeWriteError> => {
      const st = await fs.promises.lstat(toAbs).catch(() => null);
      const currentHash = st?.isFile() ? await hashFile(toAbs).catch(() => null) : null;
      return new CodeWriteError(
        'CODE_PATH_EXISTS',
        `target '${toRel}' already exists`,
        'choose another target, or overwrite the target deliberately with write_code_file using `currentHash` as `expectedHash`',
        { to: toRel, currentHash },
      );
    };
    try {
      await fs.promises.link(fromAbs, toAbs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') throw await exists();
      try {
        await fs.promises.copyFile(fromAbs, toAbs, fs.constants.COPYFILE_EXCL);
      } catch (copyErr) {
        if ((copyErr as NodeJS.ErrnoException).code === 'EEXIST') throw await exists();
        throw copyErr;
      }
    }
    await fs.promises.unlink(fromAbs);
  }

  /** `delete_code_file` — delete one file, text or binary; a missing file is `unchanged`. */
  async deleteFile(args: { path: unknown }): Promise<DeleteCodeFileResult> {
    const r = await this.resolve(args.path, 'path');
    if (r.stat === null) return { path: r.rel, status: 'unchanged', references: await this.references(r.rel) };
    if (!r.stat.isFile()) {
      throw new CodeWriteError('INVALID_ARGUMENT', `path '${r.rel}' is a directory: only files are deleted`, 'delete the files of the directory one by one', { path: r.rel });
    }
    await fs.promises.unlink(r.abs);
    return { path: r.rel, status: 'deleted', references: await this.references(r.rel) };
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
    const namespace: RootNamespace = namespaceExclusions(kindDeclaration('sources'), { id: 'sources', dir: this.rootAbs }, this.rootAbs);
    const hits: Array<{ path: string; lines: number[] }> = [];
    const walk = async (dirRel: string): Promise<void> => {
      const dirents = await fs.promises.readdir(path.join(this.rootAbs, dirRel), { withFileTypes: true }).catch(() => []);
      dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const d of dirents) {
        const rel = dirRel === '' ? d.name : `${dirRel}/${d.name}`;
        if (d.isDirectory()) {
          if (!namespace.excludes(rel, true)) await walk(rel);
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
