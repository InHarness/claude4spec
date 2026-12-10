import { Router } from 'express';
import type { GitService } from '../services/git.js';
import type { GitFetchResponse, GitShadow, GitShadowsResponse, GitStatusResponse, GitSyncResponse } from '../../shared/git.js';

/**
 * 2.1.121 (M28 `3buwjux7`, `qdgstq7n`, endpoint `get-api-git-shadows`, dto
 * `git-shadows-response`) — `GET /api/git/shadows?repoRoot=<abs>`, mounted ONCE
 * per process, outside the project prefix, beside the workspace routes: the
 * subject of the list is a repository, not a project, so there is no prefix to
 * fill. `repoRoot` is the absolute root of the repository — the `rootPath` of
 * the git status. The answer is `listShadows(repoRoot)` (one list per
 * repository, the same whichever project asks); a `repoRoot` that is not the
 * root of a detected repository holding a workspace project (`null`), a
 * missing or non-string one → an empty list. Read-only, no body, no
 * repository lock; every outcome is a 200.
 */
export function gitShadowsRouter(deps: { listShadows: (repoRoot: string) => Promise<GitShadow[] | null> }): Router {
  const router = Router();
  router.get('/shadows', async (req, res, next) => {
    try {
      const repoRoot = typeof req.query.repoRoot === 'string' ? req.query.repoRoot : '';
      const body: GitShadowsResponse = { shadows: repoRoot ? ((await deps.listShadows(repoRoot)) ?? []) : [] };
      res.json(body);
    } catch (err) {
      next(err);
    }
  });
  return router;
}

/**
 * M28 — `/api/git/*` under the project prefix. Own prefix (exception to the L4
 * convention). `GET /status` is read-only; 2.1.121: the
 * shadow list is not here — it is the process's (`gitShadowsRouter`). `POST /sync` (HEAD and
 * working tree) and `POST /fetch` (remote-tracking refs) write to `.git` but never
 * surface an HTTP error for a domain outcome (dirty tree, diverged, busy, git
 * failure): every result rides `status`/`message` in a 200 body. 2.1.131 (M28
 * `dj6r1sam`): the module never switches branches — there is no branch list and
 * no checkout route. 2.1.111 (M28): no route reads a config switch — every gate is
 * the repository `gitService` detects; with none, the read answers its empty
 * shape and the writes `skipped`.
 */
export function gitRouter(
  gitService: GitService,
  opts: {
    /**
     * 2.1.10 (M31 ic35jwy6): the reload contract after a HEAD change made from
     * the app — 2.1.131: only sync `fast-forwarded`/`merged` (there is no
     * checkout). Invalidates the cached `ProjectContext`; the next build
     * re-reads `config.json`, restores the entities and the `spec_release`
     * cache by one awaited M29 `indexAll()` and starts the M06 section reindex
     * fire-and-forget (M31 jq9syoj6). A context with a turn in flight is not
     * disposed — the turn ends on it (M31 x09lvb44). Called synchronously,
     * before the response.
     */
    onHeadChanged?: () => void;
  } = {},
): Router {
  const router = Router();

  // GET /api/git/status — repo detection; consumers (2.1.49, endpoint
  // get-api-git-status): the `#git` settings card and the header's
  // `GitStatusBadge`.
  router.get('/status', async (_req, res, next) => {
    try {
      // 2.1.10 (dto git-status-response): ALWAYS ahead/behind + lastFetchedAt.
      // A local read — no repository lock.
      const status = await gitService.detect();
      const [aheadBehind, lastFetchedAt] = await Promise.all([
        gitService.statusAheadBehind(status),
        gitService.lastFetchedAt(status),
      ]);
      const body: GitStatusResponse = {
        ...status,
        ahead: aheadBehind?.ahead ?? null,
        behind: aheadBehind?.behind ?? null,
        lastFetchedAt,
      };
      res.json(body);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/git/fetch — 2.1.10 (endpoint post-api-git-fetch, M28 5eyq89gb).
  // No body. Fetches the upstream remote's refs without touching HEAD or the
  // working tree, so — unlike sync — no project reload. Every outcome
  // (skipped / no-upstream / busy / error / fetched) rides a 200 body; the
  // `git:status-changed` emission after `fetched` happens inside gitService.
  router.post('/fetch', async (_req, res, next) => {
    try {
      const result: GitFetchResponse = await gitService.fetch();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/git/sync — 2.1.10 (endpoint post-api-git-sync, M28 9j5dmxyp).
  // No body. Pulls the upstream into HEAD by fast-forward or a conflict-free
  // merge commit, or refuses (`dirty-blocked`, `diverged`, `busy`) without
  // changing anything. Inside gitService: label changed paths (M40) → move
  // HEAD → `git:status-changed`. Here, on `fast-forwarded`/`merged`: the M31
  // reload contract, synchronously, before answering — no status snapshot in
  // the body. Every outcome rides a 200.
  router.post('/sync', async (_req, res, next) => {
    try {
      const result: GitSyncResponse = await gitService.sync();
      if (result.status === 'fast-forwarded' || result.status === 'merged') opts.onHeadChanged?.();
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
