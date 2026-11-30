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
 */
export const PROJECT_NOT_IN_REPO_HINT = 'git init && git commit --allow-empty';

export class ProjectNotInRepoError extends Error {
  readonly code = 'PROJECT_NOT_IN_REPO';
  readonly hint = `run \`${PROJECT_NOT_IN_REPO_HINT}\` in the directory (or a parent of it), then try again — git init alone leaves HEAD without a commit`;
  constructor(readonly dir: string) {
    super(
      `${dir} does not lie in a git repository; a project must. Create one: ${PROJECT_NOT_IN_REPO_HINT}`,
    );
    this.name = 'ProjectNotInRepoError';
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
 * Throws {@link ProjectNotInRepoError} when `dir` lies in no git work tree.
 *
 * ASSUMPTION — a directory that does not exist on this machine is not judged:
 * `c4s trust-plugins` writes the record ahead of a directory that only appears
 * later (`docker/setup-plugin-env.sh` names the container path
 * `/workspace/project` from the host, and the container's entrypoint creates
 * the repository before the server registers it). Where it will lie is not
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
