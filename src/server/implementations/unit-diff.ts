/**
 * 2.1.115: the module's own `get_unit_diff` is removed (read from the release
 * delta 2.1.114 → 2.1.115); this diff is what the engine's `get_run_diff`
 * (`workflow-tools`, M66) answers with, over the commit scope.
 *
 * 2.1.103 — M65 (Brief Implementation): the unit's diff (mcp-tool
 * `implementation-tools-get-unit-diff`) — the working tree against the unit's
 * `baseSha`, tracked files and untracked files that are not ignored alike,
 * without the directory of one excluded root ({@link ExcludedRoot}; 2.1.115:
 * the engine's `workflow-runs` root — the `implementations` root kind is gone),
 * wherever that directory lies in the repository.
 *
 * 2.1.106 (`implementation-tools-get-unit-diff` at 2.1.106): every file carries
 * its `additions` and `deletions`; a moved file is `renamed` with its old path
 * in `from`, also when the new path is not tracked yet (the builder's
 * `move_code_file` leaves an untracked file and a deleted one); `stat: true`
 * answers `files[]` alone; an answer over the response budget ends on a whole
 * file with `truncated: true` and `nextPath`, the `fromPath` of the next call.
 *
 * The repository is left exactly as it was: the working tree, the index and
 * the object store. Nothing is staged and nothing lands in the repository's
 * objects —
 *   - the diff is `git diff -M <baseSha>` over a throw-away index
 *     (`GIT_INDEX_FILE` in a temp directory) holding `baseSha`'s tree, read with
 *     `read-tree -m` from a copy of the repository's index so its stat cache
 *     spares re-hashing unchanged files;
 *   - every other file that `.gitignore` does not exclude (untracked, or
 *     committed after `baseSha`) enters that index as intent-to-add, so git
 *     pairs a deleted file with its moved copy;
 *   - whatever those commands write as objects (the empty blob of an
 *     intent-to-add entry) goes to a temp object directory
 *     (`GIT_OBJECT_DIRECTORY`), with the repository's objects as its alternate.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
import { DomainError } from '../services/tags.js';

const execFileP = promisify(execFile);

/**
 * The root whose directory is left out of the diff: its registry id and its
 * directory, absolute (the engine passes its `workflow-runs` root).
 */
export interface ExcludedRoot {
  readonly rootId: string;
  /** Absolute directory of the root. */
  readonly dir: string;
}

/**
 * The real path of `abs`, also when it does not exist yet: the real path of
 * its nearest existing ancestor with the rest appended (macOS `/var` →
 * `/private/var`, as `--show-toplevel` answers it).
 */
async function realPathOf(abs: string): Promise<string> {
  const rest: string[] = [];
  let cur = path.resolve(abs);
  for (;;) {
    try {
      return path.join(await fs.realpath(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(abs);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * The excluded root's directory relative to the repository's top (POSIX, no
 * trailing slash); `null` when it lies outside the repository.
 */
async function rootDirInRepo(top: string, root: ExcludedRoot): Promise<string | null> {
  const [realTop, real] = await Promise.all([realPathOf(top), realPathOf(root.dir)]);
  const rel = path.relative(realTop, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

export type UnitDiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface UnitDiffFile {
  /** Path relative to the repository root. */
  path: string;
  status: UnitDiffFileStatus;
  /** The old path of a `renamed` file. */
  from?: string;
  additions: number;
  deletions: number;
}

export interface UnitDiffResult {
  /** Unified diff text; absent with `stat: true`. */
  diff?: string;
  files: UnitDiffFile[];
  /** The answer stopped on a whole file before the budget ran out. */
  truncated?: true;
  /** The first file left out: the `fromPath` of the next call. */
  nextPath?: string;
}

export interface UnitDiffOptions {
  /** Limit the diff to one file path relative to the repository root (its old path of a rename too). */
  path?: string;
  /** Answer `files[]` only, without the diff text. */
  stat?: boolean;
  /** Continue from this file (the `nextPath` of a truncated answer); files sorting before it are left out. */
  fromPath?: string;
  /** Response budget in characters of serialized JSON (default: the discovery core's). */
  budgetChars?: number;
  /**
   * M66 (`workflow-tools-get-run-diff`): limit the diff to these paths,
   * relative to `codeRoot` (`.` for the whole tree) — a workflow's commit
   * scope. Absent = the whole tree. An empty list is an empty diff.
   */
  include?: readonly string[];
}

/** A `path` that is not relative to the repository root (absolute, a drive letter, `..`). */
function outsideRepo(rel: string): boolean {
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel)) return true;
  return rel.split(/[\\/]/).includes('..');
}

function checkRelPath(name: string, value: string | undefined): void {
  if (value !== undefined && (value.trim() === '' || outsideRepo(value))) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${name} '${value}' is not a file path relative to the repository root`,
      name === 'path' ? 'pass a path from `files` of an unfiltered call, or omit `path`' : 'pass the `nextPath` of the previous answer',
    );
  }
}

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '-M'];
/** Fixed `a/` and `b/` prefixes, whatever `diff.noprefix` / `diff.mnemonicPrefix` the user set: the chunk headers are parsed. */
const TEXT_FLAGS = ['--src-prefix=a/', '--dst-prefix=b/'];
/** Room left in the budget for the envelope's own fields. */
const ENVELOPE_RESERVE = 512;
/** Paths per `git add -N` call. */
const ADD_CHUNK = 200;

/**
 * The diff of the working tree under `codeRoot` against `baseSha`, without
 * the directory of `excluded`. `opts.path` limits it to one file relative to
 * the repository root; a path outside it is `INVALID_ARGUMENT`.
 */
export async function unitDiff(
  codeRoot: string,
  excluded: ExcludedRoot,
  baseSha: string,
  opts: UnitDiffOptions = {},
): Promise<UnitDiffResult> {
  checkRelPath('path', opts.path);
  checkRelPath('fromPath', opts.fromPath);

  const { GIT_INDEX_FILE: _ownIndex, GIT_OBJECT_DIRECTORY: _ownObjects, GIT_ALTERNATE_OBJECT_DIRECTORIES: _ownAlt, ...repoEnv } = process.env;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-unit-diff-'));
  const indexFile = path.join(tmp, 'index');
  const objects = path.join(tmp, 'objects');
  try {
    const gitPath = async (name: string) =>
      (await execFileP('git', ['rev-parse', '--path-format=absolute', '--git-path', name], { cwd: codeRoot, env: repoEnv })).stdout.trim();
    let repoIndex: string;
    let repoObjects: string;
    try {
      [repoIndex, repoObjects] = await Promise.all([gitPath('index'), gitPath('objects')]);
    } catch {
      throw new DomainError('UNIT_BASE_NOT_FOUND', `the code root is not a git repository, so the unit's base commit '${baseSha}' cannot be read`);
    }
    await fs.mkdir(objects);
    const env = {
      ...repoEnv,
      GIT_INDEX_FILE: indexFile,
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: repoObjects,
      GIT_OPTIONAL_LOCKS: '0',
    };
    const git = async (args: string[], cwd = codeRoot): Promise<string> =>
      (await execFileP('git', args, { cwd, env, maxBuffer: 256 * 1024 * 1024 })).stdout;

    try {
      await git(['rev-parse', '--verify', '--quiet', `${baseSha}^{commit}`]);
    } catch {
      throw new DomainError('UNIT_BASE_NOT_FOUND', `the unit's base commit '${baseSha}' is not in the repository`);
    }
    await readBaseTree(repoIndex, baseSha, indexFile, git);

    const top = (await git(['rev-parse', '--show-toplevel'])).trim();
    // The excluded root's directory, repository-top-relative: excluded wherever it lies.
    const excludedDir = await rootDirInRepo(top, excluded);
    const included = opts.include === undefined ? ['.'] : opts.include.map((p) => (p === '.' ? '.' : `:(literal)${p}`));
    if (included.length === 0) return cut([], opts.stat === true, opts.budgetChars ?? DEFAULT_BUDGET_CHARS);
    const pathspec = excludedDir === null ? included : [...included, `:(top,exclude,literal)${excludedDir}`];

    // Files outside the base tree that `.gitignore` does not exclude enter the throw-away index as intent-to-add.
    const others = (await git(['ls-files', '-z', '--others', '--exclude-standard', '--full-name', '--', ...pathspec]))
      .split('\0')
      .filter((p) => p !== '');
    // A nested repository is listed as `dir/`: an added path with no text to diff.
    const nested = others.filter((p) => p.endsWith('/'));
    const plain = others.filter((p) => !p.endsWith('/'));
    for (let i = 0; i < plain.length; i += ADD_CHUNK) {
      await git(['add', '-N', '--', ...plain.slice(i, i + ADD_CHUNK).map((p) => `:(top,literal)${p}`)], top);
    }

    const entries = parseNameStatus(await git(['diff', ...DIFF_FLAGS, '--name-status', '-z', baseSha, '--', ...pathspec]));
    const text = await git(['diff', ...DIFF_FLAGS, ...TEXT_FLAGS, baseSha, '--', ...pathspec]);
    let items = matchChunks(entries, splitDiff(text));
    for (const p of nested) items.push({ file: { path: p, status: 'added', additions: 0, deletions: 0 }, chunk: '' });
    items.sort((a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));

    if (opts.path !== undefined) {
      const want = opts.path.replace(/\\/g, '/').replace(/^\.\//, '');
      items = items.filter((x) => x.file.path === want || x.file.from === want);
    }
    if (opts.fromPath !== undefined) {
      const from = opts.fromPath.replace(/\\/g, '/').replace(/^\.\//, '');
      items = items.filter((x) => x.file.path >= from);
    }
    return cut(items, opts.stat === true, opts.budgetChars ?? DEFAULT_BUDGET_CHARS);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/**
 * 2.1.129 (mcp-tool `workflow-tools-get-run-diff`, `scope`): what a composed
 * diff carries — the changes of some commits, each against its first parent,
 * oldest first, and optionally the uncommitted changes of the working tree
 * since one commit.
 */
export interface ComposedDiffPlan {
  /** The commits whose changes the diff carries, oldest first; commits between them that are not listed are left out. */
  readonly commits: readonly string[];
  /** Also carry the working tree's uncommitted changes since this commit (untracked, not ignored files included); `null` for none. */
  readonly worktreeSince: string | null;
}

/** The tree of no file (SHA-1 repositories). */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * 2.1.129 — the diff of a chosen set of changes, not of a range: starting from
 * the tree before the first of `plan.commits` (or `plan.worktreeSince` when no
 * commit is listed), the changes of every listed commit and then the working
 * tree's changes since `plan.worktreeSince` are applied to a throw-away index;
 * the answer is the diff of the starting tree against the tree that index
 * writes, with renames detected — so a commit not listed, even one between two
 * listed ones, adds nothing of its own. The same file shapes, `stat`,
 * `fromPath`, `path` and budget as {@link unitDiff}, without the directory of
 * `excluded` and limited to `opts.include`. The repository stays as it was:
 * every object goes to a temp object directory.
 *
 * ASSUMPTION:run-diff-compose — a listed commit whose patch does not apply to
 * the composed index (a file a commit left out changed in between) carries
 * that commit's version of its files instead of its patch.
 */
export async function composedDiff(
  codeRoot: string,
  excluded: ExcludedRoot,
  plan: ComposedDiffPlan,
  opts: UnitDiffOptions = {},
): Promise<UnitDiffResult> {
  checkRelPath('path', opts.path);
  checkRelPath('fromPath', opts.fromPath);
  const budget = opts.budgetChars ?? DEFAULT_BUDGET_CHARS;
  const stat = opts.stat === true;
  const startFrom = plan.commits[0] ?? plan.worktreeSince;
  if (startFrom === undefined || startFrom === null) return cut([], stat, budget);

  const { GIT_INDEX_FILE: _ownIndex, GIT_OBJECT_DIRECTORY: _ownObjects, GIT_ALTERNATE_OBJECT_DIRECTORIES: _ownAlt, ...repoEnv } = process.env;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-run-diff-'));
  const composeIndex = path.join(tmp, 'compose-index');
  const worktreeIndex = path.join(tmp, 'worktree-index');
  const patchFile = path.join(tmp, 'patch');
  const objects = path.join(tmp, 'objects');
  try {
    const gitPath = async (name: string) =>
      (await execFileP('git', ['rev-parse', '--path-format=absolute', '--git-path', name], { cwd: codeRoot, env: repoEnv })).stdout.trim();
    let repoIndex: string;
    let repoObjects: string;
    try {
      [repoIndex, repoObjects] = await Promise.all([gitPath('index'), gitPath('objects')]);
    } catch {
      throw new DomainError('UNIT_BASE_NOT_FOUND', `the code root is not a git repository, so the commit '${startFrom}' cannot be read`);
    }
    await fs.mkdir(objects);
    const envOf = (indexFile: string) => ({
      ...repoEnv,
      GIT_INDEX_FILE: indexFile,
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: repoObjects,
      GIT_OPTIONAL_LOCKS: '0',
    });
    const gitIn = (indexFile: string) => async (args: string[], cwd = codeRoot): Promise<string> =>
      (await execFileP('git', args, { cwd, env: envOf(indexFile), maxBuffer: 256 * 1024 * 1024 })).stdout;
    const git = gitIn(composeIndex);
    const gitW = gitIn(worktreeIndex);

    for (const sha of [...plan.commits, ...(plan.worktreeSince ? [plan.worktreeSince] : [])]) {
      try {
        await git(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
      } catch {
        throw new DomainError('UNIT_BASE_NOT_FOUND', `the commit '${sha}' is not in the repository`);
      }
    }
    const top = (await git(['rev-parse', '--show-toplevel'])).trim();
    const excludedDir = await rootDirInRepo(top, excluded);
    const included = opts.include === undefined ? ['.'] : opts.include.map((p) => (p === '.' ? '.' : `:(literal)${p}`));
    if (included.length === 0) return cut([], stat, budget);
    const pathspec = excludedDir === null ? included : [...included, `:(top,exclude,literal)${excludedDir}`];

    // The starting tree: before the first listed commit (its first parent; none — the empty tree).
    let start: string;
    if (plan.commits.length > 0) {
      try {
        start = (await git(['rev-parse', '--verify', '--quiet', `${plan.commits[0]}^1^{tree}`])).trim();
      } catch {
        start = EMPTY_TREE;
      }
    } else {
      start = (await git(['rev-parse', `${plan.worktreeSince}^{tree}`])).trim();
    }
    await git(['read-tree', start]);

    /** Applies `patch` (top-relative paths) to the composed index; `false` when it does not apply. */
    const apply = async (patch: string): Promise<boolean> => {
      if (patch.trim() === '') return true;
      await fs.writeFile(patchFile, patch);
      try {
        await git(['apply', '--cached', '--binary', '--whitespace=nowarn', patchFile], top);
        return true;
      } catch {
        return false;
      }
    };
    // Top-relative paths whatever `diff.relative` says: `git apply` runs at the top.
    const PATCH_FLAGS = ['--no-color', '--no-ext-diff', '--no-relative', '--no-renames', '--binary', '--full-index', ...TEXT_FLAGS];

    for (const sha of plan.commits) {
      let parent: string;
      try {
        parent = (await git(['rev-parse', '--verify', '--quiet', `${sha}^1`])).trim();
      } catch {
        parent = EMPTY_TREE;
      }
      const patch = await git(['diff', ...PATCH_FLAGS, parent, sha, '--', ...pathspec]);
      if (await apply(patch)) continue;
      // The patch does not apply: the commit's version of each file it changed.
      const changed = parseNameStatus(await git(['diff', '--no-renames', '--name-status', '-z', parent, sha, '--', ...pathspec]));
      for (const f of changed) {
        if (f.status === 'deleted') {
          await git(['update-index', '--force-remove', '--', f.path], top);
          continue;
        }
        const entry = (await git(['ls-tree', '-z', '--full-tree', sha, '--', f.path], top)).split('\0')[0] ?? '';
        const m = /^(\d+) \w+ ([0-9a-f]+)\t/.exec(entry);
        if (m) await git(['update-index', '--add', '--cacheinfo', `${m[1]},${m[2]},${f.path}`], top);
      }
    }

    if (plan.worktreeSince) {
      // The working tree against `worktreeSince` over its own throw-away index, untracked files as intent-to-add.
      await readBaseTree(repoIndex, plan.worktreeSince, worktreeIndex, gitW);
      const others = (await gitW(['ls-files', '-z', '--others', '--exclude-standard', '--full-name', '--', ...pathspec]))
        .split('\0')
        .filter((p) => p !== '' && !p.endsWith('/'));
      for (let i = 0; i < others.length; i += ADD_CHUNK) {
        await gitW(['add', '-N', '--', ...others.slice(i, i + ADD_CHUNK).map((p) => `:(top,literal)${p}`)], top);
      }
      const patch = await gitW(['diff', ...PATCH_FLAGS, plan.worktreeSince, '--', ...pathspec]);
      if (!(await apply(patch))) {
        throw new DomainError('UNIT_BASE_NOT_FOUND', `the uncommitted changes since '${plan.worktreeSince}' do not apply to the scope's changes`);
      }
    }

    const end = (await git(['write-tree'])).trim();
    const entries = parseNameStatus(await git(['diff', ...DIFF_FLAGS, '--name-status', '-z', start, end, '--', ...pathspec]));
    const text = await git(['diff', ...DIFF_FLAGS, ...TEXT_FLAGS, start, end, '--', ...pathspec]);
    let items = matchChunks(entries, splitDiff(text));
    items.sort((a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
    if (opts.path !== undefined) {
      const want = opts.path.replace(/\\/g, '/').replace(/^\.\//, '');
      items = items.filter((x) => x.file.path === want || x.file.from === want);
    }
    if (opts.fromPath !== undefined) {
      const from = opts.fromPath.replace(/\\/g, '/').replace(/^\.\//, '');
      items = items.filter((x) => x.file.path >= from);
    }
    return cut(items, stat, budget);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/**
 * The files from the front whose entries (and diff text) fit the budget — at least one.
 * ASSUMPTION:dev-1069 — a truncated answer's `files[]` lists only the files whose
 * diff it carries; `stat: true` is cut by the same rule.
 */
function cut(items: Array<{ file: UnitDiffFile; chunk: string }>, stat: boolean, budget: number): UnitDiffResult {
  const room = Math.max(1, budget - ENVELOPE_RESERVE);
  const files: UnitDiffFile[] = [];
  let diff = '';
  let used = 0;
  for (let i = 0; i < items.length; i++) {
    const { file, chunk } = items[i]!;
    const size = JSON.stringify(file).length + 1 + (stat ? 0 : JSON.stringify(chunk).length - 2);
    if (files.length > 0 && used + size > room) {
      return stat ? { files, truncated: true, nextPath: file.path } : { diff, files, truncated: true, nextPath: file.path };
    }
    used += size;
    files.push(file);
    if (!stat) diff += chunk;
  }
  return stat ? { files } : { diff, files };
}

/** The diff text cut into one chunk per file (each starting at its `diff --git` line). */
function splitDiff(text: string): string[] {
  if (text === '') return [];
  const starts: number[] = [];
  const re = /^diff --git /gm;
  for (let m = re.exec(text); m; m = re.exec(text)) starts.push(m.index);
  return starts.map((s, i) => text.slice(s, starts[i + 1] ?? text.length));
}

/**
 * The diff chunks matched to the `--name-status` entries by the path each
 * chunk's header names — not by position: one entry may have more than one
 * chunk (a type change, `T`, is a deletion chunk and a creation chunk of the
 * same path), so the counts are summed over a file's chunks and its text is
 * their concatenation. A chunk whose path is an entry's old path (`from`) goes
 * to that entry; a chunk no entry names (not expected) becomes a file of its
 * own, so its text is never lost and the budget still holds.
 */
function matchChunks(
  entries: Array<Omit<UnitDiffFile, 'additions' | 'deletions'>>,
  chunks: string[],
): Array<{ file: UnitDiffFile; chunk: string }> {
  const items = entries.map((e) => ({ file: { ...e, additions: 0, deletions: 0 } as UnitDiffFile, chunk: '' }));
  const byPath = new Map<string, (typeof items)[number]>();
  for (const it of items) byPath.set(it.file.path, it);
  for (const it of items) if (it.file.from !== undefined && !byPath.has(it.file.from)) byPath.set(it.file.from, it);
  for (const chunk of chunks) {
    const header = chunkHeader(chunk);
    let it = byPath.get(header.path) ?? (header.from !== undefined ? byPath.get(header.from) : undefined);
    if (!it) {
      it = { file: { path: header.path, status: header.status, additions: 0, deletions: 0 }, chunk: '' };
      if (header.from !== undefined) it.file.from = header.from;
      items.push(it);
      byPath.set(header.path, it);
    }
    const counts = lineCounts(chunk);
    it.file.additions += counts.additions;
    it.file.deletions += counts.deletions;
    it.chunk += chunk;
  }
  return items;
}

/**
 * The path a chunk is about (its new path), its old path for a rename, and the
 * status its extended header says. Read from `rename from` / `rename to` (and
 * `copy to`) when present, otherwise from `diff --git a/<p> b/<p>`, where both
 * halves are the same path.
 */
function chunkHeader(chunk: string): { path: string; from?: string; status: UnitDiffFileStatus } {
  const lines = chunk.split('\n');
  let renameFrom: string | undefined;
  let renameTo: string | undefined;
  let copyTo: string | undefined;
  let status: UnitDiffFileStatus = 'modified';
  for (const line of lines.slice(1)) {
    if (line.startsWith('@@') || line.startsWith('--- ') || line.startsWith('Binary files ')) break;
    if (line.startsWith('rename from ')) renameFrom = unquotePath(line.slice('rename from '.length));
    else if (line.startsWith('rename to ')) renameTo = unquotePath(line.slice('rename to '.length));
    else if (line.startsWith('copy to ')) copyTo = unquotePath(line.slice('copy to '.length));
    else if (line.startsWith('new file mode ')) status = 'added';
    else if (line.startsWith('deleted file mode ')) status = 'deleted';
  }
  if (renameTo !== undefined) return renameFrom !== undefined ? { path: renameTo, from: renameFrom, status: 'renamed' } : { path: renameTo, status: 'renamed' };
  if (copyTo !== undefined) return { path: copyTo, status: 'added' };
  return { path: headerPath(lines[0]!.slice('diff --git '.length)), status };
}

/** `a/<p> b/<p>` (either half C-quoted by git) → `<p>`. */
function headerPath(rest: string): string {
  if (rest.startsWith('"')) {
    const { value } = readQuoted(rest);
    return value.startsWith('a/') ? value.slice(2) : value;
  }
  // Unquoted, both halves the same path: `a/` + p + ` b/` + p.
  const n = (rest.length - 5) / 2;
  if (Number.isInteger(n) && n > 0 && rest.startsWith('a/') && rest.slice(n + 2, n + 5) === ' b/') return rest.slice(2, n + 2);
  const at = rest.indexOf(' b/');
  return at > 2 ? rest.slice(2, at) : rest;
}

/** A path as git prints it in a header: as is, or C-quoted (`"..."` with `\ooo` bytes). */
function unquotePath(raw: string): string {
  return raw.startsWith('"') ? readQuoted(raw).value : raw;
}

/** Reads one C-quoted string at the start of `s`; octal escapes are UTF-8 bytes. */
function readQuoted(s: string): { value: string; end: number } {
  const bytes: number[] = [];
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, '"': 34 };
  let i = 1;
  for (; i < s.length; i++) {
    const c = s[i]!;
    if (c === '"') break;
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    const next = s[i + 1]!;
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(s.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(simple[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return { value: Buffer.from(bytes).toString('utf8'), end: i + 1 };
}

/** Added and removed lines of one file's chunk (0 and 0 for a binary file or a pure rename). */
function lineCounts(chunk: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of chunk.split('\n')) {
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}

/**
 * Fill the throw-away index with `baseSha`'s tree. Seeded from a copy of the
 * repository's index, `read-tree -m` keeps the stat data of the entries that
 * match the tree; without a usable index (none yet, unmerged entries) a plain
 * `read-tree` gives the same entries without the cache.
 */
async function readBaseTree(
  repoIndex: string,
  baseSha: string,
  indexFile: string,
  git: (args: string[]) => Promise<string>,
): Promise<void> {
  try {
    await fs.copyFile(repoIndex, indexFile);
    await git(['read-tree', '-m', baseSha]);
    return;
  } catch {
    await fs.rm(indexFile, { force: true });
  }
  await git(['read-tree', baseSha]);
}

/** `--name-status -z -M`: `X\0path\0`, or `Rnnn\0from\0to\0` (and `Cnnn` alike). */
function parseNameStatus(z: string): Array<Omit<UnitDiffFile, 'additions' | 'deletions'>> {
  const parts = z.split('\0').filter((s) => s !== '');
  const files: Array<Omit<UnitDiffFile, 'additions' | 'deletions'>> = [];
  for (let i = 0; i < parts.length; ) {
    const letter = parts[i]![0];
    if (letter === 'R' || letter === 'C') {
      const from = parts[i + 1]!;
      const to = parts[i + 2]!;
      files.push(letter === 'R' ? { path: to, status: 'renamed', from } : { path: to, status: 'added' });
      i += 3;
      continue;
    }
    const status: UnitDiffFileStatus = letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified';
    files.push({ path: parts[i + 1]!, status });
    i += 2;
  }
  return files;
}
