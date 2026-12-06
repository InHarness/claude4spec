import fs from 'node:fs';
import path from 'node:path';
import type { ReleaseService } from '../services/release.js';
import { DomainError } from '../services/tags.js';
import { isPathWithin } from '../workspace/registry.js';

/**
 * 2.1.121 (M56 `22u3o5bx`, `2obw0p2u`) — the addressing of a shadow by the
 * pair repository + shadow id. The shadow routes (`/api/shadow-diff`,
 * `/api/shadow-conflict`, `/api/shadow-file-diff`, `/api/shadow-accept`,
 * `/api/shadow-reject`) are
 * mounted ONCE per process, outside the project prefix, beside the workspace
 * routes: their subject is a repository, not a project. The repository is
 * named by `repoRoot` — the absolute root of the repository, the same one the
 * shadow list names it by (M28 `dadc3w49`, `GET /api/git/shadows`) — in the
 * query of a `GET` route and in the body of a `POST` route.
 *
 * The operations themselves run on the release service of one built project
 * lying in that repository: every project of the repository sees the same
 * shadows, and the comparison reads the roots of all of them (the set R).
 */

/** What a shadow route asks of the project it runs on. */
export type ShadowRepoService = Pick<
  ReleaseService,
  'shadowDiff' | 'shadowConflict' | 'shadowFileDiff' | 'acceptShadow' | 'rejectShadow'
>;

/**
 * Resolves `repoRoot` to the release service of a built project of that
 * repository. Throws `VALIDATION` for a missing, empty or relative
 * `repoRoot` and for one holding the directory of no project of the
 * workspace; resolves to `null` when no built project lying in it detects a
 * repository rooted there — the route answers `GIT_UNAVAILABLE` after its own
 * validation.
 */
export type ShadowRepoResolver = (repoRoot: unknown) => Promise<ShadowRepoService | null>;

/** One project of the workspace as the resolver reads it: its directory, and its release service once its context is built. */
export interface ShadowRepoProject {
  dir: string;
  releases: (ShadowRepoService & Pick<ReleaseService, 'shadowRepoRoot'>) | null;
}

/** A directory compared by its canonical path (symlinks resolved); a path that does not exist stays as resolved. */
function canonical(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** `VALIDATION` (400) unless `repoRoot` is a non-empty absolute path — checked before anything touches git. */
export function requireRepoRoot(repoRoot: unknown): asserts repoRoot is string {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0 || !path.isAbsolute(repoRoot)) {
    throw new DomainError(
      'VALIDATION',
      "Parameter 'repoRoot' is required: the absolute root of the repository holding the shadow, as the shadow list names it.",
    );
  }
}

/**
 * The resolver over the workspace's projects (`projects`, read per call): the
 * projects whose directory lies in `repoRoot`; `VALIDATION` with none; the
 * first of them whose context is built and whose git service detects the
 * repository rooted at `repoRoot`, else `null`.
 */
export function workspaceShadowRepos(projects: () => ReadonlyArray<ShadowRepoProject>): ShadowRepoResolver {
  return async (repoRoot) => {
    requireRepoRoot(repoRoot);
    const root = canonical(repoRoot);
    const inRepo = projects().filter((p) => isPathWithin(root, canonical(p.dir)));
    if (inRepo.length === 0) {
      throw new DomainError(
        'VALIDATION',
        `'${repoRoot}' holds the directory of no project of this workspace — name the root of a repository holding one.`,
      );
    }
    for (const project of inRepo) {
      if (!project.releases) continue;
      const detected = await project.releases.shadowRepoRoot();
      if (detected !== null && canonical(detected) === root) return project.releases;
    }
    return null;
  };
}
