import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isInsideWorktree } from '../services/git.js';

/**
 * 2.1.111 (M31 `bzgfftsf`, M01 `uxlvmu4n`): a project must lie in a git
 * repository. The registration core refuses a directory outside any git work
 * tree with `PROJECT_NOT_IN_REPO` before it writes anything — no record in the
 * registry, no `workspace.json` entry, no machine-local trust. The refusal
 * carries the repair: `git init && git commit --allow-empty` (a bare `git init`
 * leaves HEAD without a commit).
 *
 * Met on every registration path: `POST /api/workspace/projects` (both the
 * new-project and the existing-directory path, and so the create-project page)
 * and `c4s trust-plugins` / `c4s confirm-skill-uses` (step 3 of their `logic`,
 * the on-demand registration in a registry workspace).
 *
 * 2.1.112 (M31 `p0iwgg4o`): the repair the refusal names depends on the
 * channel. The interface (the registration route, the create-project page, an
 * activation error state) names `git init && git commit --allow-empty`; the
 * terminal (the `registry-write` CLI commands) names running `claude4spec` in
 * that directory — its start creates the repository with the user's consent.
 * Registration itself never creates a repository.
 */
export const PROJECT_NOT_IN_REPO_HINT = 'git init && git commit --allow-empty';

export class ProjectNotInRepoError extends Error {
  readonly code = 'PROJECT_NOT_IN_REPO';
  /** The interface's repair (the default `message` / `hint` carry it). */
  readonly hint = `run \`${PROJECT_NOT_IN_REPO_HINT}\` in the directory (or a parent of it), then try again — git init alone leaves HEAD without a commit`;
  /** 2.1.112 — the terminal's repair: the start of `claude4spec` there creates the repository. */
  readonly terminalHint: string;
  /** 2.1.112 — the refusal as the terminal states it, without the interface's repair. */
  readonly terminalMessage: string;
  constructor(readonly dir: string) {
    super(
      `${dir} does not lie in a git repository; a project must. Create one: ${PROJECT_NOT_IN_REPO_HINT}`,
    );
    this.name = 'ProjectNotInRepoError';
    this.terminalMessage = `${dir} does not lie in a git repository; a project must`;
    this.terminalHint = `run \`claude4spec\` in ${dir} (\`cd ${dir} && npx @inharness-ai/claude4spec\`) — its start offers to create the repository — then re-run`;
  }
}

/**
 * The synchronous twin of {@link isInsideWorktree} for the server-free CLI
 * core (`registry-write` commands run synchronously): `git rev-parse
 * --show-toplevel` in the directory. Never throws — a missing directory, a
 * failing command or a missing `git` binary read as `false`.
 */
export function isInsideWorktreeSync(dir: string): boolean {
  let real: string;
  try {
    real = fs.realpathSync(dir);
  } catch {
    return false;
  }
  const res = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: real,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  if (res.error !== undefined || res.status !== 0) return false;
  return (res.stdout ?? '').trim().length > 0;
}

/**
 * 2.1.113 (M66) — the root of the git work tree `dir` lies in (`git rev-parse
 * --show-toplevel`, symlink-resolved); `null` outside any work tree. Never
 * throws: a missing directory, a failing command or a missing `git` binary
 * read as `null`.
 */
export function gitToplevelSync(dir: string): string | null {
  let real: string;
  try {
    real = fs.realpathSync(dir);
  } catch {
    return null;
  }
  const res = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: real,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  if (res.error !== undefined || res.status !== 0) return null;
  const top = (res.stdout ?? '').trim();
  return top.length > 0 ? top : null;
}

/**
 * Throws {@link ProjectNotInRepoError} when `dir` lies in no git work tree.
 *
 * ASSUMPTION — a directory that does not exist on this machine is not judged:
 * `c4s trust-plugins` writes the record ahead of a directory that only appears
 * later (`docker/setup-plugin-env.sh` names the container path `/workspace`
 * from the host, and the container's start creates the repository there with
 * `--yes --init-repo`). Where it will lie is not
 * known yet; the activation (M01) checks the repository once it exists.
 */
export function assertProjectInRepoSync(dir: string): void {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) return;
  if (!isInsideWorktreeSync(abs)) throw new ProjectNotInRepoError(abs);
}

/** The async form for the server's registration route — the same predicate as `detect()`. */
export async function assertProjectInRepo(dir: string): Promise<void> {
  const abs = path.resolve(dir);
  if (!(await isInsideWorktree(abs))) throw new ProjectNotInRepoError(abs);
}
