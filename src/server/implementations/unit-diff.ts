/**
 * 2.1.103 — M65 (Brief Implementation): the unit's diff (mcp-tool
 * `implementation-tools-get-unit-diff`) — the working tree against the unit's
 * `baseSha`, tracked files and untracked files that are not ignored alike,
 * without `.claude4spec/implementations/`. The same set as "the unit's files"
 * the loop commits (M65 `7x7v80zd`), minus the implementation file.
 *
 * The repository is left exactly as it was: the working tree, the index and
 * the object store. Nothing is staged and no blob is hashed into the
 * repository —
 *   - the files of `baseSha`'s tree (modified or deleted since) come from
 *     `git diff <baseSha>` over a throw-away index (`GIT_INDEX_FILE` in a temp
 *     directory) holding exactly that tree, read with `read-tree -m` from a
 *     copy of the repository's index so its stat cache spares re-hashing
 *     unchanged files;
 *   - every other file that `.gitignore` does not exclude (untracked, or
 *     committed after `baseSha`) is `ls-files --others` against that index,
 *     each one diffed against nothing with `git diff --no-index`.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { IMPLEMENTATIONS_DIR } from '../../shared/implementations.js';
import { DomainError } from '../services/tags.js';

const execFileP = promisify(execFile);

export type UnitDiffFileStatus = 'added' | 'modified' | 'deleted';

export interface UnitDiffResult {
  /** Unified diff text. */
  diff: string;
  /** Paths relative to the repository root. */
  files: Array<{ path: string; status: UnitDiffFileStatus }>;
}

/** A `path` that is not relative to the repository root (absolute, a drive letter, `..`). */
function outsideRepo(rel: string): boolean {
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel)) return true;
  return rel.split(/[\\/]/).includes('..');
}

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-renames'];

/**
 * The diff of the working tree under `codeRoot` against `baseSha`. `path`
 * limits it to one file relative to the repository root; a path outside it is
 * `INVALID_ARGUMENT`.
 */
export async function unitDiff(codeRoot: string, baseSha: string, filePath?: string): Promise<UnitDiffResult> {
  if (filePath !== undefined && (filePath.trim() === '' || outsideRepo(filePath))) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `path '${filePath}' is not a file path relative to the repository root`,
      'pass a path from `files` of an unfiltered call, or omit `path`',
    );
  }
  const exclude = `:(exclude)${IMPLEMENTATIONS_DIR}`;
  const pathspec = filePath === undefined ? ['.', exclude] : [`:(top,literal)${filePath}`, exclude];

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-unit-diff-'));
  const indexFile = path.join(tmp, 'index');
  const env = { ...process.env, GIT_INDEX_FILE: indexFile, GIT_OPTIONAL_LOCKS: '0' };
  const git = async (args: string[], opts: { cwd?: string; diffExit?: boolean } = {}): Promise<string> => {
    try {
      const { stdout } = await execFileP('git', args, { cwd: opts.cwd ?? codeRoot, env, maxBuffer: 256 * 1024 * 1024 });
      return stdout;
    } catch (err) {
      // `diff --no-index` exits 1 when the files differ — that is its answer.
      const e = err as { code?: unknown; stdout?: unknown };
      if (opts.diffExit && e.code === 1 && typeof e.stdout === 'string') return e.stdout;
      throw err;
    }
  };
  try {
    try {
      await git(['rev-parse', '--verify', '--quiet', `${baseSha}^{commit}`]);
    } catch {
      throw new DomainError('UNIT_BASE_NOT_FOUND', `the unit's base commit '${baseSha}' is not in the repository`);
    }
    await readBaseTree(codeRoot, baseSha, indexFile, git);

    // Files of the base tree: modified and deleted.
    const nameStatus = await git(['diff', ...DIFF_FLAGS, '--name-status', '-z', baseSha, '--', ...pathspec]);
    const tracked = parseNameStatus(nameStatus);
    let diff = await git(['diff', ...DIFF_FLAGS, baseSha, '--', ...pathspec]);

    // Files outside the base tree that `.gitignore` does not exclude: added.
    const top = (await git(['rev-parse', '--show-toplevel'])).trim();
    const others = (await git(['ls-files', '-z', '--others', '--exclude-standard', '--full-name', '--', ...pathspec]))
      .split('\0')
      .filter((p) => p !== '');
    const added: UnitDiffResult['files'] = [];
    for (const rel of others) {
      // A nested repository is listed as `dir/`: an added path with no text to diff.
      if (!rel.endsWith('/')) diff += await git(['diff', ...DIFF_FLAGS, '--no-index', '--', '/dev/null', rel], { cwd: top, diffExit: true });
      added.push({ path: rel, status: 'added' });
    }

    const files = [...tracked, ...added].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { diff, files };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/**
 * Fill the throw-away index with `baseSha`'s tree. Seeded from a copy of the
 * repository's index, `read-tree -m` keeps the stat data of the entries that
 * match the tree; without a usable index (none yet, unmerged entries) a plain
 * `read-tree` gives the same entries without the cache.
 */
async function readBaseTree(
  codeRoot: string,
  baseSha: string,
  indexFile: string,
  git: (args: string[]) => Promise<string>,
): Promise<void> {
  const { GIT_INDEX_FILE: _ownIndex, ...repoEnv } = process.env;
  const { stdout } = await execFileP('git', ['rev-parse', '--path-format=absolute', '--git-path', 'index'], {
    cwd: codeRoot,
    env: repoEnv,
  });
  try {
    await fs.copyFile(stdout.trim(), indexFile);
    await git(['read-tree', '-m', baseSha]);
    return;
  } catch {
    await fs.rm(indexFile, { force: true });
  }
  await git(['read-tree', baseSha]);
}

function parseNameStatus(z: string): UnitDiffResult['files'] {
  const parts = z.split('\0').filter((s) => s !== '');
  const files: UnitDiffResult['files'] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const letter = parts[i]![0];
    const status: UnitDiffFileStatus = letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified';
    files.push({ path: parts[i + 1]!, status });
  }
  return files;
}
