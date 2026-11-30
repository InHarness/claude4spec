/**
 * 2.1.103 — M65 (Brief Implementation): the module's own git capability in the
 * code root of a Codebase project (M65 `7x7v80zd`, `yobq3eyb`) — separate from
 * the commits of specification artifacts, used only by the implementation loop.
 *
 * What it does: read HEAD, read the tree's state (`git status --porcelain`,
 * plus the content of every changed path, so a second edit of an already
 * modified file is still a change — M65 `iwlvtnj7`), ask whether the
 * implementations directory is ignored (`git check-ignore`), find the
 * implementation's commits by their trailers, make one commit of the unit's
 * files, and redo that commit's index sync when it failed. What it never does (M65 `7x7v80zd`): `checkout`, `reset`,
 * `stash`, `amend`, push, or a branch switch.
 *
 * 2.1.107 (M65 `on2dufms`): the implementations directory is the one of the
 * `implementations` root resolved from the registry ({@link ImplementationsRoot});
 * nothing here assumes it lies under the code root — every path of it is
 * taken relative to the repository's top.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { IMPLEMENTATIONS_DIR } from '../../shared/implementations.js';
import type { ImplementationsRoot } from './implementation-file.js';

const execFileP = promisify(execFile);

/** The trailers that identify an implementation's commits (M65 `yobq3eyb`). */
export const TRAILER_IMPLEMENTATION = 'C4s-Implementation';
export const TRAILER_UNIT = 'C4s-Unit';
export const TRAILER_DONE = 'C4s-Done';
/** `C4s-Unit` of the plan's commit. */
export const PLAN_UNIT_ID = 'plan';

export class CodeGitError extends Error {
  constructor(
    readonly args: string[],
    message: string,
  ) {
    super(message);
    this.name = 'CodeGitError';
  }
}

async function git(
  codeRoot: string,
  args: string[],
  opts: { okCodes?: number[]; indexFile?: string; noHooks?: string } = {},
): Promise<{ stdout: string; code: number }> {
  // 2.1.106 (M65 `7x7v80zd`): `noHooks` — an empty directory — turns every git hook off for this call.
  if (opts.noHooks) args = ['-c', `core.hooksPath=${opts.noHooks}`, ...args];
  // An inherited `GIT_INDEX_FILE` (a server started from a git hook) never leaks into the repository's own index.
  const { GIT_INDEX_FILE: _inherited, ...env } = process.env;
  try {
    const { stdout } = await execFileP('git', args, {
      cwd: codeRoot,
      env: { ...env, GIT_OPTIONAL_LOCKS: '0', ...(opts.indexFile ? { GIT_INDEX_FILE: opts.indexFile } : {}) },
      maxBuffer: 256 * 1024 * 1024,
    });
    return { stdout, code: 0 };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: string };
    if (typeof e.code === 'number' && opts.okCodes?.includes(e.code)) {
      return { stdout: typeof e.stdout === 'string' ? e.stdout : '', code: e.code };
    }
    const stderr = typeof e.stderr === 'string' ? e.stderr.trim() : '';
    const sub = args[0] === '-c' ? args[2] : args[0];
    throw new CodeGitError(args, `git ${sub} failed: ${stderr || e.message || 'unknown error'}`);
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
 * Every exclusion and every pathspec of the root goes through it, so none
 * assumes the directory lies under the code root.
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
 * code repository (`git check-ignore`, M65 `ao0op0lo`): the loop then refuses
 * to start. The directory is the registry entry's, not a literal.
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

/** `true` when the only changes under the code root are inside the implementations root's directory. */
export async function treeCleanExceptImplementations(codeRoot: string, root: ImplementationsRoot): Promise<boolean> {
  const implDir = await implementationsDirInRepo(codeRoot, root);
  return (await statusEntries(codeRoot)).every((e) => inDir(e.path, implDir));
}

/** `true` when nothing under the code root is changed or untracked (ignored files aside). */
export async function treeClean(codeRoot: string): Promise<boolean> {
  return (await statusEntries(codeRoot)).length === 0;
}

async function repoTop(codeRoot: string): Promise<string> {
  return (await git(codeRoot, ['rev-parse', '--show-toplevel'])).stdout.trim();
}

/**
 * The tree's state as the second layer compares it (M65 `iwlvtnj7`): HEAD and
 * `git status --porcelain`, each changed path with a hash of its content. Two
 * equal fingerprints mean no commit and no change of a tracked or untracked
 * file in between.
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

/** One commit of the implementation, found by its trailers. */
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

/**
 * Makes one commit of the unit's files (M65 `7x7v80zd`): every change under the
 * code root since the unit's base — tracked and untracked, ignored ones left
 * out — plus the implementation file. `paths` names what enters (pathspecs
 * relative to the code root; see {@link implementationFilePathspec} for the
 * implementation file, wherever its root lies). Returns the new HEAD.
 *
 * The commit is built in a throw-away index (`GIT_INDEX_FILE`) holding HEAD's
 * tree plus `paths`, so nothing the user staged elsewhere in the repository —
 * outside the code root, before the start or during a gate — enters it, and
 * stays staged. Git hooks do not run on any of its git calls (2.1.106). A failed `add` or commit (a lock) leaves the
 * repository's index exactly as it was. Only after the commit are `paths`
 * brought in line with the new HEAD in the repository's index, so `git status`
 * shows nothing staged for them. That sync is best-effort: the commit exists
 * already, so a failed sync (an `index.lock` held by another git command) is
 * logged and the new HEAD still returned; `syncIndexAfterLoopCommit` redoes it
 * before the loop next checks the tree.
 */
export async function commitFiles(
  codeRoot: string,
  message: string,
  paths: string[] = ['.'],
  opts: { log?: (message: string, err?: unknown) => void } = {},
): Promise<string> {
  // 2.1.106 (M65 `7x7v80zd`): git hooks off — the repository's and the global ones — on every git
  // call that writes an index or a commit (`read-tree`, both `add`s, `commit`), so neither
  // `pre-commit` nor `post-index-change` ever runs. The loop runs from the tree only the check
  // commands of the configuration (2.1.109, `settings.checks`), and the builder can write a hook file: `core.hooksPath` points at an empty directory (it overrides the
  // repository's and the global setting and `.git/hooks/`), and `--no-verify` skips `pre-commit`
  // and `commit-msg` on top.
  return withNoHooks(async (noHooks, tmp) => {
    const indexFile = path.join(tmp, 'index');
    await seedHeadIndex(codeRoot, indexFile, noHooks);
    // `add` without `--force`: a file matching `.gitignore` never enters the unit's commit.
    await git(codeRoot, ['add', '-A', '--', ...paths], { indexFile, noHooks });
    try {
      await git(codeRoot, ['commit', '--no-verify', '-q', '-m', message], { indexFile, noHooks });
    } finally {
      await fs.rm(indexFile, { force: true });
    }
    try {
      await git(codeRoot, ['add', '-A', '--', ...paths], { noHooks });
    } catch (err) {
      opts.log?.('the commit is made, but syncing the repository index with it failed; it is redone before the next tree check', err);
    }
    return headSha(codeRoot);
  });
}

/**
 * 2.1.107 — the pathspec of the implementation file `<abs>` for
 * {@link commitFiles}: repository-top-relative and literal, so it names the
 * file whether or not its root lies under the code root. Throws when the file
 * lies outside the repository (it could never be committed).
 */
export async function implementationFilePathspec(codeRoot: string, abs: string): Promise<string> {
  const [top, real] = await Promise.all([repoTop(codeRoot), realPathOf(abs)]);
  const rel = path.relative(top, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new CodeGitError(['add'], `the implementation file ${abs} lies outside the code repository ${top}`);
  }
  return `:(top,literal)${rel.split(path.sep).join('/')}`;
}

/** Runs `fn` with an empty directory for `core.hooksPath` (and a scratch directory around it), removed afterwards. */
async function withNoHooks<T>(fn: (noHooks: string, tmp: string) => Promise<T>): Promise<T> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-unit-commit-'));
  try {
    const noHooks = path.join(tmp, 'no-hooks');
    await fs.mkdir(noHooks);
    return await fn(noHooks, tmp);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/**
 * Redoes the index sync of `commitFiles` when it failed: when HEAD is a loop
 * commit (it carries `C4s-Implementation`), every path that commit changed
 * whose repository index entry differs from HEAD while the working tree
 * matches HEAD is a stale entry left by that failed sync, and is brought in
 * line (`git add -A`, never `reset`). A path whose working tree differs from
 * HEAD is left as it is. Best-effort: a failure is logged, and the tree check
 * that follows decides.
 */
export async function syncIndexAfterLoopCommit(codeRoot: string, log?: (message: string, err?: unknown) => void): Promise<void> {
  try {
    const body = (await git(codeRoot, ['log', '-1', `--format=%(trailers:key=${TRAILER_IMPLEMENTATION},valueonly)`, 'HEAD'])).stdout.trim();
    if (!body) return;
    const nul = (out: string) => out.split('\0').filter((p) => p !== '');
    const [committed, staged, top] = await Promise.all([
      git(codeRoot, ['diff-tree', '--root', '--no-commit-id', '--no-renames', '-r', '--name-only', '-z', 'HEAD']).then((r) => nul(r.stdout)),
      git(codeRoot, ['diff', '--cached', '--no-renames', '--name-only', '-z', 'HEAD', '--', '.']).then((r) => new Set(nul(r.stdout))),
      repoTop(codeRoot),
    ]);
    const stale: string[] = [];
    for (const p of committed) {
      if (!staged.has(p)) continue;
      if ((await worktreeBlob(codeRoot, path.join(top, p))) === (await headBlob(codeRoot, p))) stale.push(p);
    }
    if (stale.length === 0) return;
    // git hooks off, as in `commitFiles`: this `add` writes the repository's index.
    await withNoHooks((noHooks) => git(codeRoot, ['add', '-A', '--', ...stale.map((p) => `:(top,literal)${p}`)], { noHooks }));
  } catch (err) {
    log?.('syncing the repository index with the last loop commit failed', err);
  }
}

/** The blob id of `<rel>` (repository-relative) in HEAD; `null` when HEAD has no such file. */
async function headBlob(codeRoot: string, rel: string): Promise<string | null> {
  const out = await git(codeRoot, ['rev-parse', '--verify', '-q', `HEAD:${rel}`], { okCodes: [1, 128] });
  return out.code === 0 ? out.stdout.trim() : null;
}

/** The blob id `git add` would store for the working-tree file `<abs>`; `null` when it is absent (or not a file). */
async function worktreeBlob(codeRoot: string, abs: string): Promise<string | null> {
  try {
    if (!(await fs.lstat(abs)).isFile()) return null;
  } catch {
    return null;
  }
  return (await git(codeRoot, ['hash-object', '--', abs])).stdout.trim();
}

/**
 * The throw-away index with HEAD's tree. Seeded from a copy of the
 * repository's index, `read-tree -m` keeps the stat data of the entries that
 * match HEAD (and drops whatever is staged); without a usable copy a plain
 * `read-tree` gives the same entries without the cache.
 */
async function seedHeadIndex(codeRoot: string, indexFile: string, noHooks: string): Promise<void> {
  const repoIndex = (await git(codeRoot, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).stdout.trim();
  try {
    await fs.copyFile(repoIndex, indexFile);
    await git(codeRoot, ['read-tree', '-m', 'HEAD'], { indexFile, noHooks });
    return;
  } catch {
    await fs.rm(indexFile, { force: true });
  }
  await git(codeRoot, ['read-tree', 'HEAD'], { indexFile, noHooks });
}

/**
 * 2.1.109 (M65 `7x7v80zd`): one line of a unit commit's body for one check of
 * one round — the check's name, its exit code and the round's number; a check
 * killed past its `timeoutSeconds` has no exit code and says so.
 */
export function checkResultLine(round: number, result: { name: string; exitCode: number | null; timedOut: boolean }, timeoutSeconds?: number): string {
  const outcome = result.timedOut
    ? `no exit code, killed past its time limit${timeoutSeconds !== undefined ? ` of ${timeoutSeconds} s` : ''}`
    : `exit code ${result.exitCode ?? 'none'}`;
  return `Round ${round} — check ${result.name}: ${outcome}`;
}

/** A commit message: the title, a body, and the trailers last. */
export function commitMessage(title: string, body: string, trailers: Array<[string, string]>): string {
  const head = title.replace(/\s+/g, ' ').trim() || 'implementation';
  const parts = [head];
  if (body.trim()) parts.push(body.trim());
  parts.push(trailers.map(([k, v]) => `${k}: ${v}`).join('\n'));
  return `${parts.join('\n\n')}\n`;
}
