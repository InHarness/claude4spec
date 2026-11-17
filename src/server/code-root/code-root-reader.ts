import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { kindDeclaration, type RegistryRoot } from '../../shared/root-kinds.js';
import type { GitCommitSummary, GitHistoryFile, GitRefs } from '../../shared/git.js';
import type { GitService } from '../services/git.js';
import { DEFAULT_BUDGET_CHARS, SEARCH_TIME_BUDGET_MS } from '../discovery/budget.js';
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
 *   `showCommit`, `blame`, `diffText`, `readFileAtRef`, `listRefs`): no lock, no
 *   dependence on `git.enabled`, never a checkout. No repository → only these
 *   refuse, with `GIT_UNAVAILABLE`; the file operations go on working.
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
export type CodeHistoryGit = Pick<GitService, 'log' | 'showCommit' | 'blame' | 'diffText' | 'readFileAtRef' | 'listRefs'>;

export interface CodeRootReaderOptions {
  /** The project directory. */
  cwd: string;
  /** The registry root of kind `sources`. */
  root: RegistryRoot;
  git: CodeHistoryGit;
  /** Response budget in characters of serialized JSON (default: the discovery core's). */
  budgetChars?: number;
  /** Time budget of one `search_code` run (default: the discovery core's). */
  searchTimeBudgetMs?: number;
}

export interface CodeTreeEntry {
  path: string;
  kind: 'file' | 'dir';
  size?: number;
}

export interface CodeTreeResult {
  path: string;
  entries: CodeTreeEntry[];
  total: number;
  hasMore: boolean;
}

export interface CodeFileResult {
  path: string;
  ref: string | null;
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
}

export interface CodeSearchHit {
  path: string;
  line: number;
  text: string;
}

export interface CodeSearchResult {
  hits: CodeSearchHit[];
  total: number;
  hasMore: boolean;
  truncated: boolean;
}

export interface CodeCommitsResult {
  commits: GitCommitSummary[];
  hasMore: boolean;
}

export interface CodeCommitResult extends GitCommitSummary {
  body: string;
  parents: string[];
  files: GitHistoryFile[];
  diff: string;
  truncated: boolean;
}

export interface CodeDiffResult {
  from: string;
  to: string;
  files: GitHistoryFile[];
  diff: string;
  truncated: boolean;
}

export interface CodeBlameResult {
  path: string;
  ref: string;
  lines: Array<{ line: number; sha: string; authorName: string; authoredAt: string; text: string }>;
  /** The range was cut from its end to the response budget (the record's marker). ASSUMPTION:dev-0898 */
  truncated: boolean;
}

/** A matched line longer than this is cut, with {@link CUT_MARKER}. */
export const SEARCH_HIT_MAX_CHARS = 400;
const CUT_MARKER = '…';
/** A file read from a ref larger than this is read up to it. */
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

function nonNegativeInt(value: unknown, name: string, min = 0): number {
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

  constructor(private readonly opts: CodeRootReaderOptions) {
    this.rootAbs = path.resolve(opts.cwd, opts.root.dir);
    this.namespace = namespaceExclusions(kindDeclaration(opts.root.kind), opts.root, opts.cwd);
    this.budget = opts.budgetChars ?? DEFAULT_BUDGET_CHARS;
    this.searchTimeBudgetMs = opts.searchTimeBudgetMs ?? SEARCH_TIME_BUDGET_MS;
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
      if (rel !== dirRel) entry.path = rel === '' ? d.name : `${rel}/${d.name}`;
      all.push(entry);
    }
    all.sort(byPath);
    const page = all.slice(offset, offset + limit);
    const fitted = this.fit(page);
    return {
      path: rel,
      entries: fitted,
      total: all.length,
      hasMore: offset + fitted.length < all.length,
    };
  }

  /** Items from the front that fit the response budget (at least one). */
  private fit<T>(items: readonly T[], reserve = ENVELOPE_RESERVE): T[] {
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
  ): CodeFileResult {
    const start = nonNegativeInt(args.startLine ?? 1, 'startLine', 1);
    const end = args.endLine === undefined ? undefined : nonNegativeInt(args.endLine, 'endLine', 1);
    if (end !== undefined && end < start) throw new CodeRootError('INVALID_ARGUMENT', '`endLine` is before `startLine`');
    const lines = splitLines(text);
    const totalLines = lines.length;
    if (totalLines === 0) {
      return { path: rel, ref, content: '', startLine: 1, endLine: 0, totalLines: 0, truncated: false };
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
      const buf = await fs.promises.readFile(abs);
      if (isBinaryContent(buf)) throw new CodeRootError('CODE_FILE_BINARY', `file '${rel}' is binary`);
      return this.window(rel, null, buf.toString('utf8'), args);
    }
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    const result = await this.opts.git.readFileAtRef(ref, this.toRepo(prefix, rel), MAX_FILE_BYTES);
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    if (result.status === 'path-not-found') {
      throw new CodeRootError('CODE_PATH_NOT_FOUND', `path '${rel}' does not exist at ref '${ref}'`);
    }
    if (result.status === 'binary') throw new CodeRootError('CODE_FILE_BINARY', `file '${rel}' is binary`);
    return this.window(rel, ref, result.content, args);
  }

  /**
   * Every text-candidate file under `startDir` — a root-relative path of the
   * resolved directory (symlinks already followed), so every exclusion is
   * checked against real paths — exclusions subtracted, symlinked dirs inside
   * not followed.
   */
  private async collectFiles(startDir: string, deadline: number): Promise<string[]> {
    const rootReal = await this.rootReal();
    const out: string[] = [];
    const walk = async (dirRel: string): Promise<void> => {
      if (Date.now() > deadline) throw searchBudgetExceeded();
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
   * `search_code` — a regular expression matched per line over the text files
   * of the root (exclusions and binary files skipped), by path then line, paged.
   * A run past the time budget refuses `SEARCH_BUDGET_EXCEEDED`.
   */
  async search(args: { pattern: string; pathPrefix?: string; limit?: number; offset?: number }): Promise<CodeSearchResult> {
    this.refresh();
    const limit = nonNegativeInt(args.limit ?? 100, 'limit', 1);
    const offset = nonNegativeInt(args.offset ?? 0, 'offset');
    if (typeof args.pattern !== 'string' || args.pattern === '') {
      throw new CodeRootError('INVALID_ARGUMENT', '`pattern` is required');
    }
    let re: RegExp;
    try {
      re = new RegExp(args.pattern);
    } catch (err) {
      throw new CodeRootError('INVALID_ARGUMENT', `\`pattern\` is not a valid regular expression: ${(err as Error).message}`);
    }
    const deadline = Date.now() + this.searchTimeBudgetMs;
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
    const files = (await this.collectFiles(startReal, deadline))
      .map((real) => ({ real, rel: shown(real) }))
      // The reported path is checked too: excluded by its own name is excluded.
      .filter((f) => (prefix === '' || f.rel.startsWith(prefix)) && !this.excluded(f.rel, false)); // one shared prefix swapped: order kept
    const hits: CodeSearchHit[] = [];
    for (const { real, rel } of files) {
      if (Date.now() > deadline) throw searchBudgetExceeded();
      const buf = await fs.promises.readFile(path.join(rootReal, real)).catch(() => null);
      if (!buf || isBinaryContent(buf)) continue;
      const lines = splitLines(buf.toString('utf8'));
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]!;
        if (!re.test(line)) continue;
        const text = line.length > SEARCH_HIT_MAX_CHARS ? line.slice(0, SEARCH_HIT_MAX_CHARS) + CUT_MARKER : line;
        hits.push({ path: rel, line: i + 1, text });
      }
    }
    const page = hits.slice(offset, offset + limit);
    const fitted = this.fit(page);
    return {
      hits: fitted,
      total: hits.length,
      hasMore: offset + fitted.length < hits.length,
      truncated: fitted.length < page.length,
    };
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

  private toRepo(prefix: string, rel: string): string {
    return prefix === '' ? rel : rel === '' ? prefix : `${prefix}/${rel}`;
  }

  private fromRepo(prefix: string, files: GitHistoryFile[]): GitHistoryFile[] {
    return files.map((f) => ({ ...f, path: prefix === '' ? f.path : path.posix.relative(prefix, f.path) })).sort(byPath);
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

  /** `list_code_commits` — newest first, `hasMore` past `limit`. */
  async listCommits(args: { range?: string; path?: string; limit?: number }): Promise<CodeCommitsResult> {
    this.refresh();
    const limit = nonNegativeInt(args.limit ?? 50, 'limit', 1);
    const rel = this.historyPath(args.path);
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    const range = args.range === undefined || args.range === '' ? null : args.range;
    const result = await this.opts.git.log(range, rel === null ? null : this.toRepo(prefix, rel), limit);
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    const commits = this.fit(result.commits);
    return { commits, hasMore: result.hasMore || commits.length < result.commits.length };
  }

  /** `get_code_commit` — one commit, its diff cut to the budget with `truncated`. */
  async getCommit(args: { sha: string }): Promise<CodeCommitResult> {
    if (typeof args.sha !== 'string' || args.sha.trim() === '') throw new CodeRootError('INVALID_ARGUMENT', '`sha` is required');
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    const result = await this.opts.git.showCommit(args.sha.trim(), this.diffBudget());
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    return {
      ...result.commit,
      files: this.fromRepo(prefix, result.files),
      diff: result.diff,
      truncated: result.truncated,
    };
  }

  /** `get_code_diff` — two refs, optionally one path; the file list whole, the diff cut to the budget. */
  async getDiff(args: { from: string; to: string; path?: string }): Promise<CodeDiffResult> {
    this.refresh();
    for (const name of ['from', 'to'] as const) {
      if (typeof args[name] !== 'string' || args[name].trim() === '') {
        throw new CodeRootError('INVALID_ARGUMENT', `\`${name}\` is required`);
      }
    }
    const rel = this.historyPath(args.path);
    const prefix = await this.repoPrefix();
    if (prefix === null) throw gitUnavailable();
    const result = await this.opts.git.diffText(
      args.from,
      args.to,
      rel === null ? null : this.toRepo(prefix, rel),
      this.diffBudget(),
    );
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    return { from: args.from, to: args.to, files: this.fromRepo(prefix, result.files), diff: result.diff, truncated: result.truncated };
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
    const file = await this.opts.git.readFileAtRef(ref, repoPath, MAX_FILE_BYTES);
    if (file === null) throw gitUnavailable();
    if (file.status === 'ref-not-found') throw refNotFound(file.ref);
    if (file.status === 'path-not-found') throw new CodeRootError('CODE_PATH_NOT_FOUND', `path '${rel}' does not exist at ref '${ref}'`);
    if (file.status === 'binary') throw new CodeRootError('CODE_FILE_BINARY', `file '${rel}' is binary`);
    const totalLines = splitLines(file.content).length;
    if (start > totalLines) {
      throw new CodeRootError('INVALID_ARGUMENT', `\`startLine\` ${start} is past the end of the file (${totalLines} lines)`);
    }
    const result = await this.opts.git.blame(repoPath, ref, { from: start, to: Math.min(end, totalLines) });
    if (result === null) throw gitUnavailable();
    if (result.status === 'ref-not-found') throw refNotFound(result.ref);
    if (result.status === 'path-not-found') throw new CodeRootError('CODE_PATH_NOT_FOUND', `path '${rel}' does not exist at ref '${ref}'`);
    const sorted = [...result.lines].sort((a, b) => a.line - b.line);
    const lines = this.fit(sorted);
    return { path: rel, ref, lines, truncated: lines.length < sorted.length || end > totalLines };
  }

  /** The diff's share of the response budget (JSON escaping may double a diff's length). */
  private diffBudget(): number {
    return Math.max(1_000, Math.floor((this.budget - ENVELOPE_RESERVE) / 2));
  }
}

function gitUnavailable(): CodeRootError {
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
    'the search ran out of its time budget before scanning every file',
    'narrow the scan with `pathPrefix`',
  );
}
