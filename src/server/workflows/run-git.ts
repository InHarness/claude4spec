/**
 * 2.1.113 — M66 (Workflow Runs) — the few repository reads the engine makes
 * itself: HEAD, whether the runs directory is ignored, and the run's commits
 * found by their trailers (the run file carries no SHA, M66 `vhzwphy5`), and
 * the paths changed against HEAD that the engine's tree snapshot reads
 * ({@link changedPaths}). Commits go through the git service's projectless
 * `commitPaths` (M28 `xa4mrhx3`), never through here.
 *
 * Read only: never `checkout`, `reset`, `stash`, `amend`, push or a hook.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { TRAILER_STEP, TRAILER_STOP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';

const execFileP = promisify(execFile);

export class WorkflowGitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowGitError';
  }
}

async function git(repoRoot: string, args: string[], okCodes: number[] = []): Promise<{ stdout: string; code: number }> {
  const { GIT_INDEX_FILE: _inherited, ...env } = process.env;
  try {
    const { stdout } = await execFileP('git', args, {
      cwd: repoRoot,
      env: { ...env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      maxBuffer: 64 * 1024 * 1024,
    });
    return { stdout, code: 0 };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: string };
    if (typeof e.code === 'number' && okCodes.includes(e.code)) {
      return { stdout: typeof e.stdout === 'string' ? e.stdout : '', code: e.code };
    }
    const stderr = typeof e.stderr === 'string' ? e.stderr.trim() : '';
    throw new WorkflowGitError(`git ${args[0]} failed: ${stderr || e.message || 'unknown error'}`);
  }
}

/** The answer of {@link changedPaths}. */
export type WorkflowChangedPathsResult =
  | { status: 'clean' }
  | { status: 'dirty'; paths: string[] }
  | { status: 'error'; message: string };

/** The tree read the engine's snapshot takes; injectable in tests. */
export interface WorkflowTreeReader {
  changedPaths(repoRoot: string, paths: string[]): Promise<WorkflowChangedPathsResult>;
}

/**
 * 2.1.121 (M66 `vhzwphy5`): the repository-relative paths under `paths` changed
 * against HEAD (working tree or index) and the untracked, not ignored ones, as
 * `git status` names them (a rename gives both paths). `clean` when there is
 * none. Ignored files are never named. Reads only, no lock, never throws.
 */
export async function changedPaths(repoRoot: string, paths: string[]): Promise<WorkflowChangedPathsResult> {
  if (paths.length === 0) return { status: 'clean' };
  try {
    const { stdout } = await git(repoRoot, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--',
      ...paths.map((p) => `:(literal)${p}`),
    ]);
    const out: string[] = [];
    const entries = stdout.split('\0').filter((e) => e.length > 0);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const xy = entry.slice(0, 2);
      out.push(entry.slice(3));
      // A rename/copy carries its source path as the next entry.
      if ((xy.includes('R') || xy.includes('C')) && i + 1 < entries.length) out.push(entries[++i]!);
    }
    const unique = [...new Set(out.filter((p) => p.length > 0))];
    return unique.length === 0 ? { status: 'clean' } : { status: 'dirty', paths: unique };
  } catch (err) {
    return { status: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

/** The default {@link WorkflowTreeReader}. */
export const workflowTree: WorkflowTreeReader = { changedPaths };

/** HEAD's sha; `null` in a repository without commits. */
export async function headSha(repoRoot: string): Promise<string | null> {
  const out = await git(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'], [1]);
  return out.code === 0 ? out.stdout.trim() : null;
}

/**
 * The text of the repository-relative `relPath` as HEAD has it; `null` when
 * HEAD is unborn or does not carry the path.
 */
export async function fileAtHead(repoRoot: string, relPath: string): Promise<string | null> {
  if ((await headSha(repoRoot)) === null) return null;
  const out = await git(repoRoot, ['show', `HEAD:${relPath}`], [128]);
  return out.code === 0 ? out.stdout : null;
}

/**
 * The real path of `abs`, also when it does not exist yet: the real path of its
 * nearest existing ancestor with the rest appended (macOS `/var` → `/private/var`).
 */
export function realPathOf(abs: string): string {
  const rest: string[] = [];
  let cur = path.resolve(abs);
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(abs);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** `abs` relative to the repository root, POSIX, `.` for the root itself; `null` when outside it. */
export function repoRelative(repoRoot: string, abs: string): string | null {
  const rel = path.relative(realPathOf(repoRoot), realPathOf(abs));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel === '' ? '.' : rel.split(path.sep).join('/');
}

/**
 * `true` when the runs root's directory is ignored by git (`git check-ignore`):
 * the start then refuses with `409 WORKFLOW_DIR_IGNORED` (M66 `1rjdg8u6`),
 * because a run file nobody can commit cannot carry a run between machines.
 */
export async function runsDirIgnored(repoRoot: string, runsDirAbs: string): Promise<boolean> {
  const rel = repoRelative(repoRoot, runsDirAbs);
  if (rel === null || rel === '.') return false;
  const out = await git(repoRoot, ['check-ignore', '--no-index', '--', `${rel}/`, `${rel}/probe.json`], [1]);
  return out.code === 0;
}

/** One commit of a run, newest first in {@link runCommits}. */
export interface WorkflowRunCommit {
  sha: string;
  subject: string;
  /** The `C4s-Step` value: a step id, `start` (2.1.121), `plan`, `waiting` or `close` (`base` in runs before 2.1.121). */
  step: string | null;
  /** 2.1.176 (M66 `g7e2ozoz`): the `C4s-Stop` value of a stop commit — `waiting` or `interrupted`; `null` for any other commit. */
  stop: string | null;
}

/**
 * The commits of run `runId` reachable from HEAD, newest first — the commits
 * whose `C4s-Workflow-Run` trailer is exactly `runId`.
 */
export async function runCommits(repoRoot: string, runId: string): Promise<WorkflowRunCommit[]> {
  if ((await headSha(repoRoot)) === null) return [];
  const SEP = '\x1f';
  const END = '\x1e';
  const { stdout } = await git(repoRoot, [
    'log',
    '--fixed-strings',
    `--grep=${TRAILER_WORKFLOW_RUN}: ${runId}`,
    `--format=%H${SEP}%s${SEP}%(trailers:key=${TRAILER_WORKFLOW_RUN},valueonly,separator=%x2C)${SEP}%(trailers:key=${TRAILER_STEP},valueonly,separator=%x2C)${SEP}%(trailers:key=${TRAILER_STOP},valueonly,separator=%x2C)${END}`,
    'HEAD',
  ]);
  const out: WorkflowRunCommit[] = [];
  for (const record of stdout.split(END)) {
    const line = record.replace(/^\s+/, '');
    if (!line) continue;
    const [sha, subject, runs, steps, stops] = line.split(SEP);
    const runValues = (runs ?? '').split(',').map((v) => v.trim());
    if (!sha || !runValues.includes(runId)) continue;
    const step = (steps ?? '').split(',')[0]?.trim() || null;
    const stop = (stops ?? '').split(',')[0]?.trim() || null;
    out.push({ sha: sha.trim(), subject: subject ?? '', step, stop });
  }
  return out;
}

/**
 * 2.1.116 (M66 `surkms5e`, `1rjdg8u6`): the HEAD rule of the base posture —
 * `true` when HEAD is `expected` (the run's last commit), or a descendant of it
 * whose commits since `expected` touch none of `scope` (repository-relative
 * paths, `.` for the whole tree; the run file lies under one of them). The
 * repository-relative `excluded` paths (the directory of the Remote Run
 * records, M66 `0funew1v`) never count as touched. A general rule, not an
 * exception for the commit of a Remote Run record.
 */
export async function headFollows(
  repoRoot: string,
  expected: string,
  scope: readonly string[],
  excluded: readonly string[] = [],
): Promise<boolean> {
  const head = await headSha(repoRoot);
  if (head === null) return false;
  if (head === expected) return true;
  const ancestor = await git(repoRoot, ['merge-base', '--is-ancestor', expected, 'HEAD'], [1, 128]);
  if (ancestor.code !== 0) return false;
  if (scope.length === 0) return true;
  const pathspecs = [
    ...scope.map((p) => (p === '.' ? ':/' : `:(top,literal)${p}`)),
    ...excluded.map((p) => `:(top,literal,exclude)${p}`),
  ];
  const touched = await git(repoRoot, ['log', '--format=%H', `${expected}..HEAD`, '--', ...pathspecs]);
  return touched.stdout.trim().length === 0;
}

/**
 * 2.1.121 (M66 `surkms5e`): the repository-relative paths the commits `shas`
 * changed, each commit against its first parent (renames as a deletion and an
 * addition, so both paths count). `[]` for no commit.
 */
export async function commitsChangedPaths(repoRoot: string, shas: readonly string[]): Promise<string[]> {
  if (shas.length === 0) return [];
  const { stdout } = await git(repoRoot, ['log', '--no-walk=unsorted', '--format=', '--name-only', '--no-renames', '-z', ...shas]);
  const out = stdout
    .split('\0')
    .map((p) => p.replace(/^\n+/, ''))
    .filter((p) => p.length > 0);
  return [...new Set(out)].sort();
}

/** 2.1.176: the full message (subject, body and trailers) of commit `sha`. */
export async function commitMessage(repoRoot: string, sha: string): Promise<string> {
  const { stdout } = await git(repoRoot, ['log', '-1', '--format=%B', sha]);
  return stdout;
}

/** The last commit of run `runId` reachable from HEAD; `null` when it has none. */
export async function lastRunCommit(repoRoot: string, runId: string): Promise<WorkflowRunCommit | null> {
  return (await runCommits(repoRoot, runId))[0] ?? null;
}
