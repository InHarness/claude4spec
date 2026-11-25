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
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { IMPLEMENTATIONS_DIR } from '../../shared/implementations.js';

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
  opts: { okCodes?: number[]; indexFile?: string } = {},
): Promise<{ stdout: string; code: number }> {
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
    throw new CodeGitError(args, `git ${args[0]} failed: ${stderr || e.message || 'unknown error'}`);
  }
}

/** HEAD's sha. */
export async function headSha(codeRoot: string): Promise<string> {
  return (await git(codeRoot, ['rev-parse', 'HEAD'])).stdout.trim();
}

/**
 * `true` when `.claude4spec/implementations/` is ignored in the code repository
 * (`git check-ignore`, M65 `ao0op0lo`): the loop then refuses to start.
 */
export async function implementationsDirIgnored(codeRoot: string): Promise<boolean> {
  const probe = `${IMPLEMENTATIONS_DIR}/probe.json`;
  const out = await git(codeRoot, ['check-ignore', '--no-index', '--', `${IMPLEMENTATIONS_DIR}/`, probe], { okCodes: [1] });
  return out.code === 0;
}

/** The `.gitignore` line that lifts the ignore of the implementations directory. */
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

/** `true` when the only changes under the code root are inside `.claude4spec/implementations/`. */
export async function treeCleanExceptImplementations(codeRoot: string): Promise<boolean> {
  // `--show-toplevel` answers the real path (macOS `/var` → `/private/var`), so the code root is resolved too.
  const [top, realRoot] = await Promise.all([repoTop(codeRoot), fs.realpath(codeRoot)]);
  const implDir = path.relative(top, path.join(realRoot, ...IMPLEMENTATIONS_DIR.split('/'))).split(path.sep).join('/');
  return (await statusEntries(codeRoot)).every((e) => e.path === implDir || e.path.startsWith(`${implDir}/`));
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

export async function treeFingerprint(codeRoot: string): Promise<TreeFingerprint> {
  const [head, entries, top] = await Promise.all([headSha(codeRoot), statusEntries(codeRoot), repoTop(codeRoot)]);
  const lines: string[] = [];
  for (const e of entries) {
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
 * out — plus the implementation file. `paths` narrows it (the plan's commit
 * takes only the implementation file). Returns the new HEAD.
 *
 * The commit is built in a throw-away index (`GIT_INDEX_FILE`) holding HEAD's
 * tree plus `paths`, so nothing the user staged elsewhere in the repository —
 * outside the code root, before the start or during a gate — enters it, and
 * stays staged. A failed `add` or commit (a hook, a lock) leaves the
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
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-unit-commit-'));
  const indexFile = path.join(tmp, 'index');
  try {
    await seedHeadIndex(codeRoot, indexFile);
    await git(codeRoot, ['add', '-A', '--', ...paths], { indexFile });
    await git(codeRoot, ['commit', '-q', '-m', message], { indexFile });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
  try {
    await git(codeRoot, ['add', '-A', '--', ...paths]);
  } catch (err) {
    opts.log?.('the commit is made, but syncing the repository index with it failed; it is redone before the next tree check', err);
  }
  return headSha(codeRoot);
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
    await git(codeRoot, ['add', '-A', '--', ...stale.map((p) => `:(top,literal)${p}`)]);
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
async function seedHeadIndex(codeRoot: string, indexFile: string): Promise<void> {
  const repoIndex = (await git(codeRoot, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).stdout.trim();
  try {
    await fs.copyFile(repoIndex, indexFile);
    await git(codeRoot, ['read-tree', '-m', 'HEAD'], { indexFile });
    return;
  } catch {
    await fs.rm(indexFile, { force: true });
  }
  await git(codeRoot, ['read-tree', 'HEAD'], { indexFile });
}

/** A commit message: the title, a body, and the trailers last. */
export function commitMessage(title: string, body: string, trailers: Array<[string, string]>): string {
  const head = title.replace(/\s+/g, ' ').trim() || 'implementation';
  const parts = [head];
  if (body.trim()) parts.push(body.trim());
  parts.push(trailers.map(([k, v]) => `${k}: ${v}`).join('\n'));
  return `${parts.join('\n\n')}\n`;
}
