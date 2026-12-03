/**
 * 2.1.103 — M65 (Brief Implementation): the module's git reads in the code
 * root of a Codebase project.
 *
 * 2.1.115: the brief implementation is a run of the workflow
 * `brief-implementation` (`./workflow.ts`); its step commits, its trailers and
 * its index handling are the M66 engine's. The module's own unit commit, its
 * own trailers' writing, the index sync after it and the commit body lines of
 * the checks are gone. What stays are reads: HEAD, the tree's state (`git
 * status --porcelain`, plus the content of every changed path, so a second
 * edit of an already modified file is still a change — M65 `iwlvtnj7`),
 * whether the implementations directory is ignored (`git check-ignore`) and
 * the commits an earlier version of the module left in history, found by
 * their trailers — read by the module's own surface until it is removed.
 * Nothing here writes to the repository.
 *
 * 2.1.107 (M65 `on2dufms`): the implementations directory is the one of the
 * `implementations` root resolved from the registry ({@link ImplementationsRoot});
 * nothing here assumes it lies under the code root — every path of it is
 * taken relative to the repository's top.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { IMPLEMENTATIONS_DIR } from '../../shared/implementations.js';
import type { ImplementationsRoot } from './implementations-root.js';

const execFileP = promisify(execFile);

/** The trailers by which the commits of an earlier version of the module are found in history (M65 `yobq3eyb`, read only). */
export const TRAILER_IMPLEMENTATION = 'C4s-Implementation';
export const TRAILER_UNIT = 'C4s-Unit';
export const TRAILER_DONE = 'C4s-Done';

export class CodeGitError extends Error {
  constructor(
    readonly args: string[],
    message: string,
  ) {
    super(message);
    this.name = 'CodeGitError';
  }
}

async function git(codeRoot: string, args: string[], opts: { okCodes?: number[] } = {}): Promise<{ stdout: string; code: number }> {
  // An inherited `GIT_INDEX_FILE` (a server started from a git hook) never leaks into the repository's own index.
  const { GIT_INDEX_FILE: _inherited, ...env } = process.env;
  try {
    const { stdout } = await execFileP('git', args, {
      cwd: codeRoot,
      env: { ...env, GIT_OPTIONAL_LOCKS: '0' },
      maxBuffer: 256 * 1024 * 1024,
    });
    return { stdout, code: 0 };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: string };
    if (typeof e.code === 'number' && opts.okCodes?.includes(e.code)) {
      return { stdout: typeof e.stdout === 'string' ? e.stdout : '', code: e.code };
    }
    const stderr = typeof e.stderr === 'string' ? e.stderr.trim() : '';
    throw new CodeGitError(args, `git ${args[0]} failed: ${stderr || e.message || 'unknown error'}`);
  }
}

/** HEAD's sha. */
export async function headSha(codeRoot: string): Promise<string> {
  return (await git(codeRoot, ['rev-parse', 'HEAD'])).stdout.trim();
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
 * The implementations root's directory relative to the repository's top
 * (POSIX, no trailing slash); `null` when it lies outside the repository.
 * Every exclusion of the root goes through it, so none assumes the directory
 * lies under the code root.
 */
export async function implementationsDirInRepo(codeRoot: string, root: ImplementationsRoot): Promise<string | null> {
  const [top, real] = await Promise.all([repoTop(codeRoot), realPathOf(root.dir)]);
  const rel = path.relative(top, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** `true` when the repository-relative `p` is the implementations directory or under it. */
function inDir(p: string, dir: string | null): boolean {
  return dir !== null && (p === dir || p.startsWith(`${dir}/`));
}

/**
 * `true` when the directory of the `implementations` root is ignored in the
 * code repository (`git check-ignore`). The directory is the registry
 * entry's, not a literal.
 */
export async function implementationsDirIgnored(codeRoot: string, root: ImplementationsRoot): Promise<boolean> {
  if ((await implementationsDirInRepo(codeRoot, root)) === null) return false;
  // `check-ignore` takes plain paths (no pathspec magic), relative to its cwd — `../` included.
  const [realRoot, realDir] = await Promise.all([fs.realpath(codeRoot), realPathOf(root.dir)]);
  const dir = path.relative(realRoot, realDir).split(path.sep).join('/') || '.';
  const out = await git(codeRoot, ['check-ignore', '--no-index', '--', `${dir}/`, `${dir}/probe.json`], { okCodes: [1] });
  return out.code === 0;
}

/**
 * The `.gitignore` line that lifts the ignore of the implementations directory
 * — the directory of the kind's registry entry, relative to the project
 * directory (where the project's `.gitignore` lies).
 */
export const IMPLEMENTATIONS_DIR_UNIGNORE_LINE = `!${IMPLEMENTATIONS_DIR}/`;

/** One entry of `git status --porcelain=v1 -z --untracked-files=all` under the code root. */
export interface StatusEntry {
  xy: string;
  path: string;
}

/** The changed paths under the code root (tracked and untracked, ignored left out), relative to the repository root. */
export async function statusEntries(codeRoot: string): Promise<StatusEntry[]> {
  const { stdout } = await git(codeRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--', '.']);
  const parts = stdout.split('\0').filter((p) => p !== '');
  return parts.map((p) => ({ xy: p.slice(0, 2), path: p.slice(3) }));
}

async function repoTop(codeRoot: string): Promise<string> {
  return (await git(codeRoot, ['rev-parse', '--show-toplevel'])).stdout.trim();
}

/**
 * The tree's state (M65 `iwlvtnj7`): HEAD and `git status --porcelain`, each
 * changed path with a hash of its content. Two equal fingerprints mean no
 * commit and no change of a tracked or untracked file in between.
 */
export interface TreeFingerprint {
  head: string;
  status: string;
}

export async function treeFingerprint(
  codeRoot: string,
  opts: { withoutImplementations?: ImplementationsRoot } = {},
): Promise<TreeFingerprint> {
  const [head, entries, top] = await Promise.all([headSha(codeRoot), statusEntries(codeRoot), repoTop(codeRoot)]);
  const implDir = opts.withoutImplementations ? await implementationsDirInRepo(codeRoot, opts.withoutImplementations) : null;
  const lines: string[] = [];
  for (const e of entries) {
    if (inDir(e.path, implDir)) continue;
    let digest = '-';
    try {
      const buf = await fs.readFile(path.join(top, e.path));
      digest = crypto.createHash('sha1').update(buf).digest('hex');
    } catch {
      // deleted, or a directory entry (nested repository): the status letters say it
    }
    lines.push(`${e.xy} ${e.path} ${digest}`);
  }
  return { head, status: lines.sort().join('\n') };
}

/**
 * 2.1.106 (M65 `1zgve19j`) — `true` when the tree (without the implementation
 * file) is as `snapshot` saw it: no tracked or untracked file changed, appeared
 * or went away since. `snapshot` is a {@link treeFingerprint} taken with
 * `withoutImplementations` of the same root.
 */
export async function treeUnchangedSince(codeRoot: string, root: ImplementationsRoot, snapshot: TreeFingerprint): Promise<boolean> {
  const now = await treeFingerprint(codeRoot, { withoutImplementations: root });
  return now.status === snapshot.status;
}

/** One commit of an earlier version's implementation, found by its trailers. */
export interface ImplementationCommit {
  sha: string;
  unit: string;
  done: boolean;
}

/**
 * The commits of implementation `<id>` reachable from HEAD, newest first,
 * recognised by `C4s-Implementation: <id>` (M65 `yobq3eyb`). `[]` when none.
 */
export async function implementationCommits(codeRoot: string, id: string): Promise<ImplementationCommit[]> {
  const sep = '\x1f';
  const end = '\x1e';
  const format = [
    '%H',
    `%(trailers:key=${TRAILER_IMPLEMENTATION},valueonly,separator=%x2c)`,
    `%(trailers:key=${TRAILER_UNIT},valueonly,separator=%x2c)`,
    `%(trailers:key=${TRAILER_DONE},valueonly,separator=%x2c)`,
  ].join('%x1f');
  const { stdout } = await git(codeRoot, ['log', `--format=${format}%x1e`, `--grep=^${TRAILER_IMPLEMENTATION}: `, 'HEAD']);
  const out: ImplementationCommit[] = [];
  for (const rec of stdout.split(end)) {
    const fields = rec.replace(/^\n/, '').split(sep);
    if (fields.length < 4 || !fields[0]) continue;
    const impl = fields[1]!.trim();
    if (impl !== id) continue;
    out.push({ sha: fields[0]!.trim(), unit: fields[2]!.trim(), done: fields[3]!.trim() === 'true' });
  }
  return out;
}

/** The sha of each committed unit of `<id>`, from history (the file holds no sha). */
export async function unitCommitShas(codeRoot: string, id: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const c of await implementationCommits(codeRoot, id)) if (!map.has(c.unit)) map.set(c.unit, c.sha);
  return map;
}
