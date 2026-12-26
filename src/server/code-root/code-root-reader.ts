import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { kindDeclaration, type RegistryRoot } from '../../shared/root-kinds.js';
import type { GitCommitSummary, GitHistoryFile, GitRefs } from '../../shared/git.js';
import type { GitService } from '../services/git.js';
import { DEFAULT_BUDGET_CHARS, MAX_PATTERN_CHARS, SEARCH_TIME_BUDGET_MS } from '../discovery/budget.js';
import { namespaceExclusions, type RootNamespace } from '../roots/namespace.js';
import type { CodeRootErrorCode } from './code-tools-schema.js';

/**
 * 2.1.89 (M62 `m62l3ops`, `bo0doz5l`, `56jbdmmg`) — the one function per
 * operation of the eight code-root reads: `list_code_tree`, `get_code_file`,
 * `search_code`, `list_code_refs`, `list_code_commits`, `get_code_commit`,
 * `get_code_diff`, `get_code_blame`. Every channel (`code-tools` in `internal`,
 * the future REST preview of `get_code_file`) calls these methods and adds
 * nothing of its own.
 *
 * - The root is the registry root of kind `sources` (M62 `dntcorie`: found by
 *   kind, never by id or a config key); its exclusions come from the kind's
 *   declaration, read through `namespaceExclusions(kind, root)` — the same
 *   namespace the mount and the facade use, re-read (`.gitignore` included) at
 *   the start of every call.
 * - Root boundary: a path that leaves the root (`..`, an absolute path, a
 *   symlink whose target is outside) answers `CODE_PATH_NOT_FOUND`, as if it did
 *   not exist; an excluded path answers `CODE_PATH_EXCLUDED`.
 * - Text vs binary is decided by content (a NUL byte, or bytes that are not
 *   UTF-8), never by extension.
 * - History reads go through the M28 history primitives (`GitService.log`,
 *   `showCommit`, `blame`, `diffText`, `readFileAtRef`, `hashFileAtRef`,
 *   `listRefs`): no lock, never a checkout. 2.1.111 (M62 `56jbdmmg`): git is
 *   a system requirement and its gate is the detected repository alone — no
 *   config switch. `GIT_UNAVAILABLE` stays only as the primitives' defensive
 *   answer (a repository that vanished under a running project); the file
 *   operations never depend on it.
 *
 * Nothing here writes: no file, no index, no ref.
 */

const execFileP = promisify(execFile);

export class CodeRootError extends Error {
  constructor(
    readonly code: CodeRootErrorCode,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'CodeRootError';
  }
}

/** The M28 history primitives this module reads through. */
export type CodeHistoryGit = Pick<GitService, 'log' | 'showCommit' | 'blame' | 'diffText' | 'readFileAtRef' | 'hashFileAtRef' | 'listRefs'>;

export interface CodeRootReaderOptions {
  /** The project directory. */
  cwd: string;
  /** The registry root of kind `sources`. */
  root: RegistryRoot;
  git: CodeHistoryGit;
  /** Response budget in characters of serialized JSON (default: the discovery core's). */
  budgetChars?: number;
  /**
   * Pattern-execution budget of one `search_code` run (default: the discovery
   * core's): the accumulated time the caller's pattern runs, never the time of
   * enumerating or reading files (rule `pattern-barrier`, M39 `natn4nos`).
   */
  searchTimeBudgetMs?: number;
  /**
   * The clock the pattern budget measures with (default `Date.now`). Only a
   * test passes it, to trip — or not trip — the budget deterministically; no
   * transport exposes it.
   */
  searchClock?: () => number;
  /** A file is read up to this many bytes, in the working tree and at a ref (default 32 MiB). */
  maxFileBytes?: number;
}

export interface CodeTreeEntry {
  path: string;
  kind: 'file' | 'dir';
  size?: number;
}

export interface CodeTreeResult {
  /** 2.1.169 (M62 `bo0doz5l`): the code root the directory was listed in; `path` is relative to it. */
  rootId: string;
  path: string;
  entries: CodeTreeEntry[];
  total: number;
  hasMore: boolean;
}

export interface CodeFileResult {
  /** 2.1.169 (M62 `bo0doz5l`): the code root the file was read from; `path` is relative to it. */
  rootId: string;
  path: string;
  ref: string | null;
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  /**
   * 2.1.106 (M62 `m62l3ops`, mcp-tool `code-tools-get-code-file`) — sha256 (hex)
   * of the raw bytes of the WHOLE file (BOM and line endings included), the
   * same for a line window as for the whole file; with `ref`, of the version
   * at that ref. The conflict guard of the code write tools compares it; the
   * hash of a `ref` read is not an `expectedHash` input.
   */
  hash: string;
}

export interface CodeSearchHit {
  path: string;
  line: number;
  text: string;
}

/** 2.1.169 (M62 `56jbdmmg`): the hits of one code root; `path` relative to it. */
export interface CodeSearchGroup {
  rootId: string;
  hits: CodeSearchHit[];
}

/** 2.1.169: hits grouped by code root; `total`, `limit` and `offset` count hits over the groups. */
export interface CodeSearchResult {
  roots: CodeSearchGroup[];
  total: number;
  hasMore: boolean;
  truncated: boolean;
}

export interface CodeCommitsResult {
  commits: GitCommitSummary[];
  hasMore: boolean;
}

/** 2.1.169 (M62 `56jbdmmg`): the changed files of one code root; `path` relative to it. */
export interface CodeRootFiles {
  rootId: string;
  files: GitHistoryFile[];
}

export interface CodeCommitResult extends GitCommitSummary {
  body: string;
  parents: string[];
  roots: CodeRootFiles[];
  /** Changed files outside the directories of every code root: counted, never listed. */
  omittedOutsideRoots: number;
  diff: string;
  truncated: boolean;
}

export interface CodeDiffResult {
  from: string;
  /** 2.2.38 (M62): `null` when `from` is compared with the working tree of the code roots. */
  to: string | null;
  roots: CodeRootFiles[];
  /** Changed files outside the directories of every code root: counted, never listed. */
  omittedOutsideRoots: number;
  diff: string;
  truncated: boolean;
}

/** A history read before grouping: repository-relative files and the whole patch. */
export interface RawHistoryChange {
  files: GitHistoryFile[];
  patch: string;
}

export interface CodeBlameResult {
  /** 2.1.169 (M62 `bo0doz5l`): the code root of the file; `path` is relative to it. */
  rootId: string;
  path: string;
  ref: string;
  lines: Array<{ line: number; sha: string; authorName: string; authoredAt: string; text: string }>;
  /** The range was cut from its end to the response budget (the record's marker). ASSUMPTION:dev-0898 */
  truncated: boolean;
}

/** A matched line longer than this is cut, with {@link CUT_MARKER}. */
export const SEARCH_HIT_MAX_CHARS = 400;
const CUT_MARKER = '…';
/** A file larger than this is read up to it (working tree and ref alike). */
const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** Room left in the budget for the envelope's own fields. */
const ENVELOPE_RESERVE = 512;

const byPath = <T extends { path: string }>(a: T, b: T): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const sortedNames = (names: string[]): string[] => [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Text by content: no NUL byte and valid UTF-8. */
export function isBinaryContent(buf: Buffer): boolean {
  if (buf.subarray(0, 8000).includes(0)) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return false;
  } catch {
    return true;
  }
}

/** The lines of a text; a final newline does not open a line, an empty text has none. */
function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function nonNegativeInt(value: unknown, name: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new CodeRootError('INVALID_ARGUMENT', `\`${name}\` must be an integer ≥ ${min}`);
  }
  return value;
}

export class CodeRootReader {
  private readonly rootAbs: string;
  private readonly namespace: RootNamespace;
  private readonly budget: number;
  private readonly searchTimeBudgetMs: number;
  private readonly maxFileBytes: number;

  constructor(private readonly opts: CodeRootReaderOptions) {
    this.rootAbs = path.resolve(opts.cwd, opts.root.dir);
    this.namespace = namespaceExclusions(kindDeclaration(opts.root.kind), opts.root, opts.cwd);
    this.budget = opts.budgetChars ?? DEFAULT_BUDGET_CHARS;
    this.searchTimeBudgetMs = opts.searchTimeBudgetMs ?? SEARCH_TIME_BUDGET_MS;
    this.maxFileBytes = opts.maxFileBytes ?? MAX_FILE_BYTES;
  }

  /** The root's id (the registry entry of kind `sources`). */
  get rootId(): string {
    return this.opts.root.id;
  }

  // --- the root boundary ---------------------------------------------------

  /** Re-read the namespace's `.gitignore`, so a change applies to the next call. */
  private refresh(): void {
    this.namespace.reload();
  }

  /** Root-relative posix path of `input`, `''` for the root itself; `null` when it leaves the root. */
  private lexical(input: string): string | null {
    let p = input.replace(/\\/g, '/');
    if (path.posix.isAbsolute(p) || /^[A-Za-z]:\//.test(p)) return null;
    p = path.posix.normalize(p === '' ? '.' : p).replace(/\/+$/, '');
    if (p === '.' || p === '') return '';
    if (p === '..' || p.startsWith('../')) return null;
    return p.replace(/^\.\//, '');
  }

  /** Is `rel` (or one of its ancestors) outside the root's namespace? */
  private excluded(rel: string, isDir: boolean): boolean {
    if (rel === '') return false;
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      if (this.namespace.excludes(parts.slice(0, i).join('/'), true)) return true;
    }
    return this.namespace.excludes(rel, isDir);
  }

  /** The addressed path, lexically: outside → `CODE_PATH_NOT_FOUND`, excluded → `CODE_PATH_EXCLUDED`. */
  private address(input: string, notFound: CodeRootErrorCode = 'CODE_PATH_NOT_FOUND'): string {
    const rel = this.lexical(input);
    if (rel === null) throw new CodeRootError(notFound, `path '${input}' is not in the code root`);
    if (this.excluded(rel, false)) {
      throw new CodeRootError('CODE_PATH_EXCLUDED', `path '${rel}' is excluded from the code root`);
    }
    return rel;
  }

  private async rootReal(): Promise<string> {
    return fs.promises.realpath(this.rootAbs);
  }

  /**
   * The file-system object at `rel`, symlinks resolved. Missing, or resolving
   * outside the root → `CODE_PATH_NOT_FOUND`; resolving to an excluded path →
   * `CODE_PATH_EXCLUDED`.
   */
  private async existing(rel: string): Promise<{ abs: string; stat: fs.Stats }> {
    const notFound = () => new CodeRootError('CODE_PATH_NOT_FOUND', `path '${rel}' does not exist in the code root`);
    const rootReal = await this.rootReal();
    let real: string;
    try {
      real = await fs.promises.realpath(path.join(this.rootAbs, rel));
    } catch {
      throw notFound();
    }
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) throw notFound();
    const stat = await fs.promises.stat(real).catch(() => null);
    if (!stat) throw notFound();
    const realRel = path.relative(rootReal, real).split(path.sep).join('/');
    if (this.excluded(realRel, stat.isDirectory())) {
      throw new CodeRootError('CODE_PATH_EXCLUDED', `path '${rel}' is excluded from the code root`);
    }
    return { abs: real, stat };
  }

  /** One directory entry as the tree shows it, or `null` when it is not in the namespace. */
  private async entryOf(rootReal: string, rel: string, dirent: fs.Dirent): Promise<CodeTreeEntry | null> {
    let isDir = dirent.isDirectory();
    let size: number | undefined;
    if (dirent.isSymbolicLink()) {
      let real: string;
      try {
        real = await fs.promises.realpath(path.join(rootReal, rel));
      } catch {
        return null; // dangling link
      }
      if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return null; // leaves the root
      const st = await fs.promises.stat(real).catch(() => null);
      if (!st) return null;
      isDir = st.isDirectory();
      if (!isDir) size = st.size;
      if (this.excluded(path.relative(rootReal, real).split(path.sep).join('/'), isDir)) return null;
    } else if (!isDir) {
      if (!dirent.isFile()) return null;
      size = (await fs.promises.stat(path.join(rootReal, rel)).catch(() => null))?.size;
    }
    if (this.excluded(rel, isDir)) return null;
    return isDir ? { path: rel, kind: 'dir' } : { path: rel, kind: 'file', ...(size !== undefined ? { size } : {}) };
  }

  // --- file operations (no repository needed) ------------------------------

  /** `list_code_tree` — one directory level, exclusions subtracted, by path ascending, paged. */
  async listTree(args: { path?: string; limit?: number; offset?: number }): Promise<CodeTreeResult> {
    this.refresh();
    const limit = nonNegativeInt(args.limit ?? 200, 'limit', 1);
    const offset = nonNegativeInt(args.offset ?? 0, 'offset');
    const rel = this.address(args.path ?? '');
    const { abs, stat } = await this.existing(rel);
    if (!stat.isDirectory()) throw new CodeRootError('INVALID_ARGUMENT', `path '${rel}' is a file, not a directory`);
    const rootReal = await this.rootReal();
    const dirRel = path.relative(rootReal, abs).split(path.sep).join('/');
    const dirents = await fs.promises.readdir(abs, { withFileTypes: true });
    const all: CodeTreeEntry[] = [];
    for (const d of dirents) {
      const entryRel = dirRel === '' ? d.name : `${dirRel}/${d.name}`;
      const entry = await this.entryOf(rootReal, entryRel, d);
      if (!entry) continue;
      // Paths are reported under the addressed path (a symlinked dir keeps its own name).
      if (rel !== dirRel) {
        entry.path = rel === '' ? d.name : `${rel}/${d.name}`;
        // The reported path is checked too, as in search_code and get_code_file.
        if (this.excluded(entry.path, entry.kind === 'dir')) continue;
      }
      all.push(entry);
    }
    all.sort(byPath);
    const page = all.slice(offset, offset + limit);
    const fitted = this.fit(page);
    return {
      rootId: this.rootId,
      path: rel,
      entries: fitted,
      total: all.length,
      hasMore: offset + fitted.length < all.length,
    };
  }

  /** Items from the front that fit the response budget (at least one). */
  fit<T>(items: readonly T[], reserve = ENVELOPE_RESERVE): T[] {
    const out: T[] = [];
    let size = reserve;
    for (const item of items) {
      size += JSON.stringify(item).length + 1;
      if (size > this.budget && out.length > 0) break;
      out.push(item);
    }
    return out;
  }

  /** The line window of `text` (see {@link getFile}). */
  private window(
    rel: string,
    ref: string | null,
    text: string,
    args: { startLine?: number; endLine?: number },
  ): Omit<CodeFileResult, 'hash'> {
    const start = nonNegativeInt(args.startLine ?? 1, 'startLine', 1);
    const end = args.endLine === undefined ? undefined : nonNegativeInt(args.endLine, 'endLine', 1);
    if (end !== undefined && end < start) throw new CodeRootError('INVALID_ARGUMENT', '`endLine` is before `startLine`');
    const lines = splitLines(text);
    const totalLines = lines.length;
    if (totalLines === 0) {
      return { rootId: this.rootId, path: rel, ref, content: '', startLine: 1, endLine: 0, totalLines: 0, truncated: false };
    }
    if (start > totalLines) {
      throw new CodeRootError('INVALID_ARGUMENT', `\`startLine\` ${start} is past the end of the file (${totalLines} lines)`);
    }
    const wanted = Math.min(end ?? totalLines, totalLines);
    const room = Math.max(1, this.budget - ENVELOPE_RESERVE);
    const taken: string[] = [];
    let size = 0;
    let cutLine = false;
    for (let n = start; n <= wanted; n += 1) {
      const line = lines[n - 1]!;
      // JSON escaping counts too: measure the serialized line.
      const cost = JSON.stringify(line).length - 1;
      if (size + cost > room) {
        if (taken.length === 0) {
          // A single line over the whole budget: its head, with the marker (ASSUMPTION:dev-0898).
          taken.push(line.slice(0, Math.max(0, Math.floor(room / 2))) + CUT_MARKER);
          cutLine = true;
        }
        break;
      }
      taken.push(line);
      size += cost;
    }
    const last = start + taken.length - 1;
    return {
      rootId: this.rootId,
      path: rel,
      ref,
      content: taken.join('\n'),
      startLine: start,
      endLine: last,
      totalLines,
      truncated: cutLine || last < wanted,
    };
  }

  /**
   * `get_code_file` — a line window of one text file, from the working tree or
   * (with `ref`) from a ref through the M28 primitive, which never touches the
   * working tree, the index or HEAD. `GIT_UNAVAILABLE` only with `ref`.
   */
  async getFile(args: { path: string; ref?: string; startLine?: number; endLine?: number }): Promise<CodeFileResult> {
    this.refresh();
    if (typeof args.path !== 'string' || args.path.trim() === '') {
      throw new CodeRootError('INVALID_ARGUMENT', '`path` is required');
    }
    const rel = this.address(args.path);
    if (rel === '') throw new CodeRootError('INVALID_ARGUMENT', '`path` names the root directory, not a file');
    const ref = args.ref === undefined || args.ref === '' ? null : args.ref;
    if (ref === null) {
      const { abs, stat } = await this.existing(rel);
      if (!stat.isFile()) throw new CodeRootError('INVALID_ARGUMENT', `path '${rel}' is a directory, not a file`);
      const { buf, truncated } = await readCapped(abs, this.maxFileBytes);
      if (isBinaryContent(buf)) throw new CodeRootError('CODE_FILE_BINARY', `file '${rel}' is binary`);
      const win = markCut(this.window(rel, null, buf.toString('utf8'), args), truncated);
      // The hash is of the whole file: a capped read hashes the file again, streamed.
      return { ...win, hash: truncated ? await hashFile(abs) : sha256(buf) };
    }
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    const result = await this.opts.git.readFileAtRef(ref, this.toRepo(prefix, rel), this.maxFileBytes);
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    if (result.status === 'path-not-found') {
      throw new CodeRootError('CODE_PATH_NOT_FOUND', `path '${rel}' does not exist at ref '${ref}'`);
    }
    if (result.status === 'binary') throw new CodeRootError('CODE_FILE_BINARY', `file '${rel}' is binary`);
    const win = markCut(this.window(rel, ref, result.content, args), result.truncated);
    // An uncapped read is the whole blob, and valid UTF-8, so its text gives back
    // the exact bytes; a capped one hashes the blob at the ref through the M28
    // primitive, streamed — its failure is GIT_UNAVAILABLE, as every history read.
    const hash = result.truncated
      ? await this.opts.git.hashFileAtRef(ref, this.toRepo(prefix, rel))
      : sha256(Buffer.from(result.content, 'utf8'));
    if (hash === null) throw gitUnavailable();
    return { ...win, hash };
  }

  /**
   * Every text-candidate file under `startDir` — a root-relative path of the
   * resolved directory (symlinks already followed), so every exclusion is
   * checked against real paths — exclusions subtracted, symlinked dirs inside
   * not followed.
   */
  private async collectFiles(startDir: string): Promise<string[]> {
    const rootReal = await this.rootReal();
    const out: string[] = [];
    const walk = async (dirRel: string): Promise<void> => {
      const dirents = await fs.promises.readdir(path.join(rootReal, dirRel), { withFileTypes: true }).catch(() => []);
      for (const d of dirents) {
        const rel = dirRel === '' ? d.name : `${dirRel}/${d.name}`;
        if (d.isDirectory()) {
          if (!this.excluded(rel, true)) await walk(rel);
          continue;
        }
        if (d.isSymbolicLink()) {
          const entry = await this.entryOf(rootReal, rel, d);
          if (entry?.kind === 'file') out.push(rel);
          continue;
        }
        if (d.isFile() && !this.excluded(rel, false)) out.push(rel);
      }
    };
    await walk(startDir);
    return sortedNames(out);
  }

  /**
   * 2.2.30 (rule `pattern-barrier`, M39 `natn4nos`) — the pattern-execution
   * budget of a `search_code` run starting now, with this reader's budget and
   * clock. One run creates it once and shares it across all its roots.
   */
  startPatternBudget(): PatternBudget {
    return new PatternBudget(this.searchTimeBudgetMs, this.opts.searchClock ?? (() => Date.now()));
  }

  /**
   * `search_code` over this root — every hit of `re`, per line over the text
   * files of the root (exclusions and binary files skipped), by path then
   * line, unpaged: the caller ({@link CodeRoots}) pages one order over the
   * roots. Only the pattern's own execution is charged to `budget` — walking
   * the tree and reading the files are not; a run whose pattern execution
   * uses up the budget refuses `SEARCH_BUDGET_EXCEEDED`.
   */
  async searchHits(args: { re: RegExp; pathPrefix?: string }, budget: PatternBudget): Promise<CodeSearchHit[]> {
    this.refresh();
    const re = args.re;
    const prefix = args.pathPrefix === undefined || args.pathPrefix === '' ? '' : this.address(args.pathPrefix);
    // A prefix naming an excluded directory (`node_modules`) is excluded as a whole.
    if (prefix !== '' && this.excluded(prefix, true)) {
      throw new CodeRootError('CODE_PATH_EXCLUDED', `path '${prefix}' is excluded from the code root`);
    }
    // The scan starts at the addressed directory (the prefix itself, or its
    // parent for a name prefix). It walks from that directory's resolved real
    // path, so a symlinked prefix (`self -> .`, `s -> src`) is checked against
    // the same exclusions as the path it leads to, as in get_code_file. Hits
    // are reported under the addressed path. Not found → the parent; resolving
    // to an excluded path → CODE_PATH_EXCLUDED.
    const rootReal = await this.rootReal();
    let startDir = '';
    let startReal = '';
    if (prefix !== '') {
      const asDir = await this.existing(prefix).then(
        (e) => (e.stat.isDirectory() ? e : null),
        (err: unknown) => {
          if (err instanceof CodeRootError && err.code === 'CODE_PATH_EXCLUDED') throw err;
          return null;
        },
      );
      startDir = asDir ? prefix : path.posix.dirname(prefix) === '.' ? '' : path.posix.dirname(prefix);
      const start = asDir ?? (startDir !== '' ? await this.existing(startDir) : null);
      if (start) startReal = path.relative(rootReal, start.abs).split(path.sep).join('/');
    }
    const shown = (realRel: string): string => {
      if (startReal === startDir) return realRel;
      const tail = startReal === '' ? realRel : realRel.slice(startReal.length + 1);
      return startDir === '' ? tail : `${startDir}/${tail}`;
    };
    const files = (await this.collectFiles(startReal))
      .map((real) => ({ real, rel: shown(real) }))
      // The reported path is checked too: excluded by its own name is excluded.
      .filter((f) => (prefix === '' || f.rel.startsWith(prefix)) && !this.excluded(f.rel, false)); // one shared prefix swapped: order kept
    const hits: CodeSearchHit[] = [];
    const matcher = new LineMatcher(re);
    for (const { real, rel } of files) {
      // Between files: an exhausted pattern budget stops the run here.
      budget.assertNotExhausted();
      const read = await readCapped(path.join(rootReal, real), this.maxFileBytes).catch(() => null);
      if (!read || isBinaryContent(read.buf)) continue;
      const lines = splitLines(read.buf.toString('utf8'));
      // The pattern runs under the remaining pattern budget: a pattern that
      // backtracks catastrophically is stopped, not left to block the event
      // loop.
      for (const i of matcher.match(lines, budget)) {
        const line = lines[i]!;
        const text = line.length > SEARCH_HIT_MAX_CHARS ? line.slice(0, SEARCH_HIT_MAX_CHARS) + CUT_MARKER : line;
        hits.push({ path: rel, line: i + 1, text });
      }
    }
    return hits;
  }

  // --- history operations (M28 primitives) ----------------------------------

  /**
   * The root's directory relative to the repository's worktree root (`''` when
   * the root is the worktree root), or `null` without a repository. The M28
   * primitives address paths from the worktree root.
   * ASSUMPTION:dev-0899 — history arguments and results are project-relative
   * (outside → `../…`), not filtered by exclusions; a path leaving the root is
   * INVALID_ARGUMENT where the record has no not-found code.
   */
  private async repoPrefix(): Promise<string | null> {
    try {
      const rootReal = await this.rootReal();
      const { stdout } = await execFileP('git', ['--no-optional-locks', 'rev-parse', '--show-toplevel'], { cwd: rootReal });
      const top = await fs.promises.realpath(stdout.trim());
      return path.relative(top, rootReal).split(path.sep).join('/');
    } catch {
      return null;
    }
  }

  /**
   * 2.1.169 (M62 `56jbdmmg`) — the root's directory relative to the
   * repository's worktree root (`''` when it is the worktree root), or `null`
   * when the root is in no repository: history paths are mapped back to
   * `(rootId, path)` with it.
   */
  async repoDir(): Promise<string | null> {
    return this.repoPrefix();
  }

  private toRepo(prefix: string, rel: string): string {
    return prefix === '' ? rel : rel === '' ? prefix : `${prefix}/${rel}`;
  }

  /** A path argument of a history read: outside the root is a bad argument (these reads have no not-found code). */
  private historyPath(input: string | undefined): string | null {
    if (input === undefined || input === '') return null;
    return this.address(input, 'INVALID_ARGUMENT');
  }

  /** `list_code_refs` — HEAD, local and remote branches, tags; names ascending in each group. */
  async listRefs(): Promise<GitRefs> {
    const refs = await this.opts.git.listRefs();
    if (refs === null) throw gitUnavailable();
    return {
      head: refs.head,
      localBranches: sortedNames(refs.localBranches),
      remoteBranches: sortedNames(refs.remoteBranches),
      tags: sortedNames(refs.tags),
    };
  }

  /**
   * `list_code_commits` — newest first, `hasMore` past `limit`. 2.1.169 (M62
   * `56jbdmmg`): scope `root` reads the commits touching this root's
   * directory (or `path` in it); scope `repo` the whole repository (`path`
   * not allowed — {@link CodeRoots} refuses it before).
   */
  async listCommits(
    args: { range?: string; path?: string; limit?: number },
    scope: 'root' | 'repo' = 'root',
  ): Promise<CodeCommitsResult> {
    this.refresh();
    const limit = nonNegativeInt(args.limit ?? 50, 'limit', 1);
    const rel = scope === 'root' ? this.historyPath(args.path) : null;
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    const range = args.range === undefined || args.range === '' ? null : args.range;
    const result = await this.opts.git.log(range, scope === 'root' ? this.scopePath(prefix, rel) : null, limit);
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    const commits = this.fit(result.commits);
    return { commits, hasMore: result.hasMore || commits.length < result.commits.length };
  }

  /** The repository path a `root`-scoped history read is limited to: `rel` in the root, or the root's directory; `null` = the whole repository. */
  private scopePath(prefix: string, rel: string | null): string | null {
    const p = this.toRepo(prefix, rel ?? '');
    return p === '' ? null : p;
  }

  /**
   * `get_code_commit`, before grouping — the commit's metadata, its changed
   * files (repository-relative) and its whole patch. The commit is addressed
   * without a root: the repository is one per project (M62 `56jbdmmg`);
   * {@link CodeRoots.getCommit} groups the files by root and cuts the diff.
   */
  async readCommit(
    args: { sha: string },
  ): Promise<RawHistoryChange & { commit: GitCommitSummary & { body: string; parents: string[] } }> {
    if (typeof args.sha !== 'string' || args.sha.trim() === '') throw new CodeRootError('INVALID_ARGUMENT', '`sha` is required');
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    // The whole patch: only the files of the code roots stay in it, and the
    // cut to the budget comes after that filter.
    const result = await this.opts.git.showCommit(args.sha.trim(), Number.MAX_SAFE_INTEGER);
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    return { commit: result.commit, files: result.files, patch: result.diff };
  }

  /**
   * `get_code_diff`, before grouping — the changed files (repository-relative)
   * and the whole patch of two refs. Scope `root`: this root's directory, or
   * `path` in it; scope `repo`: the whole repository. 2.2.38 (M62): `to`
   * omitted (or empty — empty means absent in this file) compares `from` with
   * the working tree, untracked files included; no repository is still
   * `GIT_UNAVAILABLE`.
   */
  async readDiff(args: { from: string; to?: string; path?: string }, scope: 'root' | 'repo' = 'root'): Promise<RawHistoryChange> {
    this.refresh();
    if (typeof args.from !== 'string' || args.from.trim() === '') {
      throw new CodeRootError('INVALID_ARGUMENT', '`from` is required');
    }
    if (args.to !== undefined && args.to !== null && typeof args.to !== 'string') {
      throw new CodeRootError('INVALID_ARGUMENT', '`to` must be a string');
    }
    const to = worktreeOrRef(args.to);
    const rel = scope === 'root' ? this.historyPath(args.path) : null;
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    const result = await this.opts.git.diffText(
      args.from,
      to,
      scope === 'root' ? this.scopePath(prefix, rel) : null,
      Number.MAX_SAFE_INTEGER,
    );
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    return { files: result.files, patch: result.diff };
  }

  /** `get_code_blame` — per line of the range (ascending), the commit that last changed it; cut from the end to the budget. */
  async getBlame(args: { path: string; ref?: string; startLine: number; endLine: number }): Promise<CodeBlameResult> {
    this.refresh();
    if (typeof args.path !== 'string' || args.path.trim() === '') throw new CodeRootError('INVALID_ARGUMENT', '`path` is required');
    const start = nonNegativeInt(args.startLine, 'startLine', 1);
    const end = nonNegativeInt(args.endLine, 'endLine', 1);
    if (end < start) throw new CodeRootError('INVALID_ARGUMENT', '`endLine` is before `startLine`');
    const rel = this.address(args.path);
    const ref = args.ref === undefined || args.ref === '' ? 'HEAD' : args.ref;
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    const repoPath = this.toRepo(prefix, rel);
    // The file at the ref first: its kind (binary) and its length bound the range.
    const file = await this.opts.git.readFileAtRef(ref, repoPath, this.maxFileBytes);
    if (file === null) throw gitUnavailable();
    if (file.status === 'ref-not-found') throw refNotFound(file.ref);
    if (file.status === 'path-not-found') throw new CodeRootError('CODE_PATH_NOT_FOUND', `path '${rel}' does not exist at ref '${ref}'`);
    if (file.status === 'binary') throw new CodeRootError('CODE_FILE_BINARY', `file '${rel}' is binary`);
    // A file cut at MAX_FILE_BYTES has more lines than were read: its length
    // bounds nothing, and git cuts the range's end itself.
    const totalLines = file.truncated ? Number.POSITIVE_INFINITY : splitLines(file.content).length;
    if (start > totalLines) {
      throw new CodeRootError('INVALID_ARGUMENT', `\`startLine\` ${start} is past the end of the file (${totalLines} lines)`);
    }
    const result = await this.opts.git.blame(repoPath, ref, { from: start, to: Math.min(end, totalLines) });
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    if (result.status === 'path-not-found') throw new CodeRootError('CODE_PATH_NOT_FOUND', `path '${rel}' does not exist at ref '${ref}'`);
    const sorted = [...result.lines].sort((a, b) => a.line - b.line);
    const lines = this.fit(sorted);
    return { rootId: this.rootId, path: rel, ref, lines, truncated: lines.length < sorted.length || end > totalLines };
  }

  /**
   * 2.2.38 (M62): a predicate over root-relative paths — true when the root
   * excludes the path (`.git`, `node_modules`, `.claude4spec`, the root's
   * `.gitignore`). The `.gitignore` is re-read once, when the predicate is made.
   */
  exclusionFilter(): (rel: string) => boolean {
    this.refresh();
    return (rel: string) => this.excluded(rel, false);
  }

  /** The diff's share of the response budget (JSON escaping may double a diff's length). */
  diffBudget(): number {
    return Math.max(1_000, Math.floor((this.budget - ENVELOPE_RESERVE) / 2));
  }
}

/**
 * 2.2.38 (M62): the compared ref of `get_code_diff` — `null` (the working
 * tree) when `to` is omitted or empty, the ref otherwise.
 */
export function worktreeOrRef(to: string | null | undefined): string | null {
  return typeof to !== 'string' || to.trim() === '' ? null : to;
}

/** A file's first `max` bytes, never split inside a UTF-8 sequence; `truncated` when the file is longer. */
async function readCapped(abs: string, max: number): Promise<{ buf: Buffer; truncated: boolean }> {
  const fh = await fs.promises.open(abs, 'r');
  try {
    const size = (await fh.stat()).size;
    const want = Math.min(size, max);
    const buf = Buffer.alloc(want);
    let read = 0;
    while (read < want) {
      const { bytesRead } = await fh.read(buf, read, want - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    const truncated = size > max;
    let end = read;
    if (truncated) {
      // Step back over a UTF-8 sequence the cut would split.
      let back = 0;
      while (end - back - 1 >= 0 && back < 4 && (buf[end - back - 1]! & 0xc0) === 0x80) back += 1;
      const lead = buf[end - back - 1];
      if (lead !== undefined && lead >= 0xc0) {
        const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2;
        if (back + 1 < need) end = end - back - 1;
      }
    }
    return { buf: buf.subarray(0, end), truncated };
  } finally {
    await fh.close();
  }
}

/** sha256 (hex) of a byte buffer. */
function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** sha256 (hex) of a whole file on disk, streamed — never held in memory at once. */
function hashFile(abs: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const h = createHash('sha256');
    fs.createReadStream(abs)
      .on('data', (chunk) => h.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** A window of a file that was read only up to its cap is marked `truncated`. */
function markCut<T extends Omit<CodeFileResult, 'hash'>>(result: T, cut: boolean): T {
  return cut ? { ...result, truncated: true } : result;
}

/**
 * 2.2.30 (rule `pattern-barrier`, M39 `natn4nos`, `imdnjxvd`) — the
 * pattern-execution budget of ONE `search_code` run, shared by every root the
 * run scans. An accumulator, not a deadline: only the time spent inside
 * {@link PatternBudget.run} — the caller's pattern executing over a file's
 * lines — is charged; enumerating the tree, reading files, awaiting I/O,
 * paging and serializing cost it nothing, however long they take.
 */
export class PatternBudget {
  private spentMs = 0;

  constructor(
    readonly budgetMs: number,
    private readonly now: () => number,
  ) {}

  /** The pattern time still left (may be ≤ 0 once spent). */
  remainingMs(): number {
    return this.budgetMs - this.spentMs;
  }

  /** Executes `fn` — pattern execution only — and charges its elapsed time, also when it throws. */
  run<T>(fn: () => T): T {
    const started = this.now();
    try {
      return fn();
    } finally {
      this.spentMs += this.now() - started;
    }
  }

  /** `SEARCH_BUDGET_EXCEEDED` once the pattern time used up the budget; called between files. */
  assertNotExhausted(): void {
    if (this.spentMs >= this.budgetMs) throw searchBudgetExceeded();
  }
}

/**
 * Runs the agent's pattern over the lines of a file inside a `vm` context with
 * a timeout set to the REMAINING pattern budget, so a catastrophically
 * backtracking pattern is interrupted once the budget is spent
 * (`SEARCH_BUDGET_EXCEEDED`). Its own elapsed time is charged to the budget.
 */
class LineMatcher {
  private readonly context: vm.Context;
  private static readonly script = new vm.Script(
    'var out = []; for (var i = 0; i < lines.length; i += 1) { if (re.test(lines[i])) out.push(i); } out;',
  );

  constructor(re: RegExp) {
    // `test` on a non-global pattern keeps no state between lines.
    this.context = vm.createContext({ re: new RegExp(re.source, re.flags.replace(/[gy]/g, '')), lines: [] as string[] });
  }

  match(lines: string[], budget: PatternBudget): number[] {
    const timeout = Math.max(1, Math.ceil(budget.remainingMs()));
    this.context.lines = lines;
    try {
      return budget.run(() => LineMatcher.script.runInContext(this.context, { timeout }) as number[]);
    } catch (err) {
      if ((err as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw searchBudgetExceeded();
      throw err;
    } finally {
      this.context.lines = [];
    }
  }
}

export function gitUnavailable(): CodeRootError {
  return new CodeRootError(
    'GIT_UNAVAILABLE',
    'the code directory is not in a git repository',
    'history reads need a repository; the file operations (list_code_tree, get_code_file without ref, search_code) still work',
  );
}

function refNotFound(ref: string): CodeRootError {
  return new CodeRootError('GIT_REF_NOT_FOUND', `ref '${ref}' does not exist in the repository`, 'list the refs with list_code_refs');
}

function searchBudgetExceeded(): CodeRootError {
  return new CodeRootError(
    'SEARCH_BUDGET_EXCEEDED',
    'executing the pattern used up its time budget before every file was scanned; the pattern is valid, the scope is too wide for it',
    'narrow the scan to one code root with `rootId`, or to a directory with `pathPrefix`, and retry with the same pattern',
  );
}

/**
 * 2.1.169: the `pattern` of `search_code`, compiled; missing or invalid →
 * `INVALID_ARGUMENT`. 2.2.30 (rule `pattern-barrier`, M39 `natn4nos`): a
 * pattern longer than `MAX_PATTERN_CHARS` is refused BEFORE it is compiled —
 * compiling is itself the cost the ceiling exists to refuse.
 */
export function compileSearchPattern(pattern: unknown): RegExp {
  if (typeof pattern !== 'string' || pattern === '') {
    throw new CodeRootError('INVALID_ARGUMENT', '`pattern` is required');
  }
  if (pattern.length > MAX_PATTERN_CHARS) {
    throw new CodeRootError(
      'INVALID_ARGUMENT',
      `\`pattern\` is ${pattern.length} characters; search_code accepts at most ${MAX_PATTERN_CHARS}`,
      'shorten the pattern — a long alternation is almost always several narrower searches',
    );
  }
  try {
    return new RegExp(pattern);
  } catch (err) {
    throw new CodeRootError('INVALID_ARGUMENT', `\`pattern\` is not a valid regular expression: ${(err as Error).message}`);
  }
}
