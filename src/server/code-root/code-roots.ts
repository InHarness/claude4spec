import type { GitHistoryFile } from '../../shared/git.js';
import {
  CodeRootError,
  compileSearchPattern,
  gitUnavailable,
  nonNegativeInt,
  type CodeBlameResult,
  type CodeCommitResult,
  type CodeCommitsResult,
  type CodeDiffResult,
  type CodeRootFiles,
  type CodeRootReader,
  type CodeSearchGroup,
  type CodeSearchHit,
  type CodeSearchResult,
  worktreeOrRef,
} from './code-root-reader.js';

/**
 * 2.1.169 (M62 `bo0doz5l`, `dntcorie`, `m62l3ops`) — the code roots of a
 * project: one {@link CodeRootReader} per registry root of kind `sources`,
 * keyed by its `rootId`. A file operation addresses its file by the pair
 * `(rootId, path)`: the reader of `rootId` resolves `path` inside its own
 * directory, with its own exclusions, its own `.gitignore` and its own
 * boundary (a symlink into a sibling code root leaves the root, so it reads
 * as non-existent).
 *
 * The domain of `rootId` is the roots of kind `sources`: an id outside it —
 * unknown, or a root of another kind (`pages`) — refuses `ROOT_NOT_FOUND`
 * (M02 `o01s9mwl`); a missing `rootId` is a bad argument.
 *
 * 2.1.169 (M62 `56jbdmmg`) — search and the history reads across the roots.
 * The repository is one per project, whatever the number of code roots: a
 * commit is read without a root, the commit list and the diff may be narrowed
 * by an optional `(rootId[, path])`. The history primitives answer
 * repository paths; each is mapped onto the `(rootId, path)` of the code root
 * whose directory holds it, and the files come grouped by root in registry
 * order. A file outside the directories of every code root is not listed,
 * only counted in `omittedOutsideRoots`, and the diff carries the files of the
 * roots alone.
 */
export class CodeRoots {
  private readonly byId: ReadonlyMap<string, CodeRootReader>;

  constructor(readers: readonly CodeRootReader[]) {
    this.byId = new Map(readers.map((r) => [r.rootId, r] as const));
  }

  /** The ids of the code roots, in registry order. */
  get ids(): string[] {
    return [...this.byId.keys()];
  }

  /** Every reader, in registry order. */
  all(): CodeRootReader[] {
    return [...this.byId.values()];
  }

  /** The reader of `rootId`: missing → `INVALID_ARGUMENT`, outside the `sources` roots → `ROOT_NOT_FOUND`. */
  resolve(rootId: unknown): CodeRootReader {
    if (typeof rootId !== 'string' || rootId.trim() === '') {
      throw new CodeRootError('INVALID_ARGUMENT', '`rootId` is required', `pass one of the code roots: ${this.idList()}`);
    }
    const reader = this.byId.get(rootId);
    if (!reader) {
      throw new CodeRootError('ROOT_NOT_FOUND', `'${rootId}' is not a code root of this project`, `the code roots are: ${this.idList()}`);
    }
    return reader;
  }

  private idList(): string {
    const ids = this.ids;
    return ids.length === 0 ? '(none)' : ids.map((id) => `'${id}'`).join(', ');
  }

  /** The reader of an optional `rootId` (`undefined` = none), and a `path` that needs one refused without it. */
  private optionalRoot(rootId: unknown, pathValue: unknown, pathName: string): CodeRootReader | null {
    if (rootId === undefined) {
      if (typeof pathValue === 'string' && pathValue !== '') {
        throw new CodeRootError('INVALID_ARGUMENT', `\`${pathName}\` needs \`rootId\`: the path is relative to a code root`, `pass one of the code roots: ${this.idList()}`);
      }
      return null;
    }
    return this.resolve(rootId);
  }

  /** Any reader for the reads of the one repository; none → `GIT_UNAVAILABLE`. */
  private anyReader(): CodeRootReader {
    const first = this.all()[0];
    if (!first) throw gitUnavailable();
    return first;
  }

  // --- search_code -----------------------------------------------------------

  /**
   * `search_code` — with `rootId` one code root, without it every root of kind
   * `sources` in registry order; in a root paths ascending, in a file lines
   * ascending. One `limit`/`offset` window cuts that one order, and only then
   * are the hits grouped by root; a root without a hit in the window has no
   * group. `pathPrefix` without `rootId` is a bad argument.
   */
  async search(args: { pattern: string; rootId?: string; pathPrefix?: string; limit?: number; offset?: number }): Promise<CodeSearchResult> {
    const limit = nonNegativeInt(args.limit ?? 100, 'limit', 1);
    const offset = nonNegativeInt(args.offset ?? 0, 'offset');
    const re = compileSearchPattern(args.pattern);
    const one = this.optionalRoot(args.rootId, args.pathPrefix, 'pathPrefix');
    const readers = one ? [one] : this.all();
    const first = readers[0];
    if (!first) return { roots: [], total: 0, hasMore: false, truncated: false };
    // 2.2.30 (rule `pattern-barrier`): one pattern-execution budget per run,
    // shared across its roots; enumeration and reads are never charged to it.
    const budget = first.startPatternBudget();
    const all: Array<{ rootId: string; hit: CodeSearchHit }> = [];
    for (const reader of readers) {
      const hits = await reader.searchHits({ re, ...(one ? { pathPrefix: args.pathPrefix } : {}) }, budget);
      for (const hit of hits) all.push({ rootId: reader.rootId, hit });
    }
    const page = all.slice(offset, offset + limit);
    // The budget is measured on the hits with their root, an upper bound of the grouped answer.
    const fitted = first.fit(page);
    const roots: CodeSearchGroup[] = [];
    for (const { rootId, hit } of fitted) {
      const last = roots[roots.length - 1];
      if (last && last.rootId === rootId) last.hits.push(hit);
      else roots.push({ rootId, hits: [hit] });
    }
    return {
      roots,
      total: all.length,
      hasMore: offset + fitted.length < all.length,
      truncated: fitted.length < page.length,
    };
  }

  // --- history reads ------------------------------------------------------------

  /**
   * `list_code_commits` — without `rootId` the history of the whole
   * repository, with `rootId` the commits touching that root's directory, with
   * `rootId` + `path` those touching that path in the root.
   */
  async listCommits(args: { range?: string; rootId?: string; path?: string; limit?: number }): Promise<CodeCommitsResult> {
    const one = this.optionalRoot(args.rootId, args.path, 'path');
    const { range, path, limit } = args;
    if (one) return one.listCommits({ range, path, limit }, 'root');
    return this.anyReader().listCommits({ range, limit }, 'repo');
  }

  /** `get_code_commit` — one commit, its files grouped by code root, the diff of the roots' files cut to the budget. */
  async getCommit(args: { sha: string }): Promise<CodeCommitResult> {
    const reader = this.anyReader();
    const raw = await reader.readCommit(args);
    const grouped = await this.group(raw.files, raw.patch, reader.diffBudget());
    return {
      ...raw.commit,
      roots: grouped.roots,
      omittedOutsideRoots: grouped.omittedOutsideRoots,
      diff: grouped.diff,
      truncated: grouped.truncated,
    };
  }

  /**
   * `get_code_diff` — without `rootId` every code root, with `rootId` that
   * root's directory, with `rootId` + `path` that path in the root. The file
   * list is always whole; only the diff is cut.
   *
   * 2.2.38 (M62): `to` omitted compares `from` with the working tree of the
   * code roots, untracked files included (`A`), and answers `to: null`. A
   * file the root excludes — `.git`, `node_modules`, `.claude4spec`, the
   * root's `.gitignore` — is neither listed nor in the diff, tracked or
   * untracked alike, as it is never staged into a release commit.
   */
  async getDiff(args: { from: string; to?: string; rootId?: string; path?: string }): Promise<CodeDiffResult> {
    const one = this.optionalRoot(args.rootId, args.path, 'path');
    const reader = one ?? this.anyReader();
    const raw = await reader.readDiff({ from: args.from, to: args.to, path: args.path }, one ? 'root' : 'repo');
    const to = worktreeOrRef(args.to);
    const grouped = await this.group(raw.files, raw.patch, reader.diffBudget(), to === null);
    return {
      from: args.from,
      to,
      roots: grouped.roots,
      omittedOutsideRoots: grouped.omittedOutsideRoots,
      diff: grouped.diff,
      truncated: grouped.truncated,
    };
  }

  /** `get_code_blame` — one file of root `rootId` (required). */
  async getBlame(args: { rootId: string; path: string; ref?: string; startLine: number; endLine: number }): Promise<CodeBlameResult> {
    const { rootId, ...rest } = args;
    return this.resolve(rootId).getBlame(rest);
  }

  /**
   * Repository paths → `(rootId, path)`: each file goes to the code root whose
   * directory holds it (the deepest, should directories nest), groups in
   * registry order, paths ascending in a group; a file outside every root is
   * only counted. The patch keeps the blocks of the roots' files, then is cut
   * to `budget` on a line boundary, with a marker. With `dropExcluded`
   * (2.2.38, the working tree) a file its root excludes is dropped — neither
   * listed, nor counted, nor in the patch.
   */
  private async group(
    files: GitHistoryFile[],
    patch: string,
    budget: number,
    dropExcluded = false,
  ): Promise<{ roots: CodeRootFiles[]; omittedOutsideRoots: number; diff: string; truncated: boolean }> {
    const dirs: Array<{ rootId: string; dir: string; excludes: ((rel: string) => boolean) | null }> = [];
    for (const reader of this.all()) {
      const dir = await reader.repoDir();
      if (dir !== null) dirs.push({ rootId: reader.rootId, dir, excludes: dropExcluded ? reader.exclusionFilter() : null });
    }
    const owner = (repoPath: string): { rootId: string; path: string; excluded: boolean } | null => {
      let best: (typeof dirs)[number] | null = null;
      for (const d of dirs) {
        const inside = d.dir === '' || repoPath === d.dir || repoPath.startsWith(`${d.dir}/`);
        if (inside && (best === null || d.dir.length > best.dir.length)) best = d;
      }
      if (!best) return null;
      const rel = best.dir === '' ? repoPath : repoPath.slice(best.dir.length + 1);
      return { rootId: best.rootId, path: rel, excluded: best.excludes !== null && best.excludes(rel) };
    };
    const byRoot = new Map<string, GitHistoryFile[]>();
    const kept = new Set<string>();
    let omittedOutsideRoots = 0;
    for (const file of files) {
      const own = owner(file.path);
      if (!own) {
        omittedOutsideRoots += 1;
        continue;
      }
      if (own.excluded) continue;
      kept.add(file.path);
      const list = byRoot.get(own.rootId) ?? [];
      list.push({ path: own.path, status: file.status });
      byRoot.set(own.rootId, list);
    }
    const roots: CodeRootFiles[] = [];
    for (const rootId of this.ids) {
      const list = byRoot.get(rootId);
      if (list) roots.push({ rootId, files: [...list].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) });
    }
    const filtered = kept.size === files.length ? patch : keepBlocks(patch, files, kept);
    const cut = cutAtLine(filtered.replace(/^\n+/, ''), budget);
    return { roots, omittedOutsideRoots, diff: cut.text, truncated: cut.truncated };
  }
}

/** The marker closing a diff cut to the response budget. */
const DIFF_CUT_MARKER = '…';

/**
 * The blocks (`diff --git …`) of `patch` whose file is in `kept`. A block is
 * matched to its file by the header's `b/<path>`; a header git quoted falls
 * back to the order of the file list, which is the order of the patch.
 */
function keepBlocks(patch: string, files: GitHistoryFile[], kept: ReadonlySet<string>): string {
  const blocks: string[][] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) blocks.push([line]);
    else if (blocks.length > 0) blocks[blocks.length - 1]!.push(line);
  }
  const out: string[] = [];
  blocks.forEach((block, i) => {
    const header = block[0]!;
    const named = files.find((f) => header.endsWith(` b/${f.path}`));
    const file = named ?? (blocks.length === files.length ? files[i] : undefined);
    if (file && kept.has(file.path)) out.push(block.join('\n'));
  });
  return out.join('\n');
}

/** `text` cut to `budget` characters on a line boundary, with {@link DIFF_CUT_MARKER}. */
function cutAtLine(text: string, budget: number): { text: string; truncated: boolean } {
  const max = Math.max(0, Math.floor(budget));
  if (text.length <= max) return { text, truncated: false };
  const room = Math.max(0, max - DIFF_CUT_MARKER.length - 1);
  const head = text.slice(0, room);
  const nl = head.lastIndexOf('\n');
  const kept = nl > 0 ? head.slice(0, nl) : head;
  return { text: `${kept}\n${DIFF_CUT_MARKER}`, truncated: true };
}
