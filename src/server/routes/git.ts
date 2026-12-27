import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request } from 'express';
import { projectlessGit, type GitService } from '../services/git.js';
import type {
  GitChangesResponse,
  GitFetchResponse,
  GitLogResponse,
  GitPushResponse,
  GitShadow,
  GitShadowsResponse,
  GitStatusResponse,
  GitSyncResponse,
} from '../../shared/git.js';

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

/** 2.1.158 (endpoint `get-api-git-log`): the default and the maximum of `limit`. */
export const GIT_LOG_MAX = 50;

/** `GET /api/git/status` with no repository to answer for. */
const NOT_DETECTED_STATUS: GitStatusResponse = {
  detected: false,
  rootPath: null,
  remoteUrl: null,
  branch: null,
  isDirty: false,
  ahead: null,
  behind: null,
  lastFetchedAt: null,
};

/**
 * 2.2.40 (dto `git-changes-response`): `GET /api/git/changes` with no
 * repository behind the gate — no Changed files section.
 */
const NOT_DETECTED_CHANGES: GitChangesResponse = {
  detected: false,
  error: null,
  groups: [],
  outsideProjects: [],
  total: 0,
  truncated: false,
};

export interface GitRouterDeps {
  /**
   * The git services of the workspace's built projects, read per request. The
   * route runs an operation through one lying in the repository named by
   * `repoRoot` (every project of one repository shares its git state).
   */
  services: () => readonly GitService[];
  /**
   * The workspace's repository — the repository root of the workspace home
   * directory; `null` for a workspace without a home (or a home outside any
   * repository). What an omitted `repoRoot` means.
   */
  workspaceRepoRoot: () => Promise<string | null>;
  /**
   * 2.1.10 / 2.1.158 (M31 `ic35jwy6`, `fx7bhlre`, M28 `wyfi1e4o`): the reload
   * contract after a HEAD change made from the app — sync `fast-forwarded`
   * or `merged`. Invalidates the cached `ProjectContext` of EVERY project of
   * the workspace lying in the repository at `repoRoot`, one entry per
   * context in the invalidation queue; each rebuild re-reads `config.json`,
   * restores the entities and the `spec_release` cache by one awaited M29
   * `indexAll()` and starts the M06 section reindex fire-and-forget (M31
   * `jq9syoj6`). A context with a turn in flight is not disposed — the turn
   * ends on it (M31 `x09lvb44`). Awaited before the response.
   */
  onHeadChanged?: (repoRoot: string) => void | Promise<void>;
}

/** Do `a` and `b` name the same directory (by realpath; a missing one by its resolved path)? */
function sameDir(a: string, b: string): boolean {
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}

/**
 * 2.1.158 (M28 `bd8ffw6w`, endpoint `get-api-git-status`): the workspace's
 * repository — the repository root of its home directory; `null` for a
 * workspace without a home or a home outside any repository. Never throws.
 */
export async function workspaceRepoRootOf(home: string | undefined | null): Promise<string | null> {
  if (!home) return null;
  try {
    const found = await projectlessGit.repoRoot(home);
    return found.status === 'root' ? found.root : null;
  } catch {
    return null;
  }
}

/**
 * 2.1.158 (M31 `ic35jwy6`, `fx7bhlre`, M28 `wyfi1e4o`): the reload contract
 * after sync `fast-forwarded`/`merged` — `invalidate` once for EVERY project of
 * the workspace whose directory lies in the repository at `repoRoot` (by its
 * repository root, compared by realpath); a project of another repository is
 * left alone. Returns the invalidated ids. Never throws.
 */
export async function reloadProjectsOfRepo(
  repoRoot: string,
  projects: ReadonlyArray<{ id: string; cwd: string }>,
  invalidate: (projectId: string) => void,
): Promise<string[]> {
  const roots = await Promise.all(projects.map((p) => projectlessGit.repoRoot(p.cwd).catch(() => null)));
  const reloaded: string[] = [];
  projects.forEach((p, i) => {
    const found = roots[i];
    if (found?.status !== 'root' || !sameDir(found.root, repoRoot) || reloaded.includes(p.id)) return;
    reloaded.push(p.id);
    try {
      invalidate(p.id);
    } catch (err) {
      console.warn('[git] reload of project failed:', p.id, err instanceof Error ? err.message : String(err));
    }
  });
  return reloaded;
}

/** `repoRoot` of the query (GET) or the body (POST): a non-empty string, else omitted. */
function requestedRepoRoot(req: Request): string | undefined {
  const fromBody = req.body && typeof req.body === 'object' ? (req.body as { repoRoot?: unknown }).repoRoot : undefined;
  const raw = req.method === 'GET' ? req.query.repoRoot : fromBody;
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

/**
 * M28 — `/api/git/*`, 2.1.158 (M28 `3buwjux7`, `qdgstq7n`): mounted ONCE per
 * process, outside the project prefix, beside the workspace routes — the
 * subject of every route is a repository, not a project. The repository is
 * named by `repoRoot` (query of a GET, body of a POST) — the absolute root,
 * the same as the status's `rootPath`; omitted, the workspace's repository
 * (M28 `bd8ffw6w`). A root no built project of the workspace lies in is
 * outside the gate: the status and the changed files answer
 * `detected: false`, the log an empty list, fetch/sync/push `skipped`.
 *
 * `GET /status`, `GET /log` and (2.2.40, endpoint `get-api-git-changes`)
 * `GET /changes` are read-only; `POST /sync` (HEAD and working tree),
 * `POST /fetch` (remote-tracking refs) and `POST /push` (the upstream) write
 * but never surface an HTTP error for a domain outcome: every result rides a
 * 200 body. 2.1.131 (M28 `dj6r1sam`): no branch list, no checkout.
 */
export function gitRouter(deps: GitRouterDeps): Router {
  const router = Router();

  /** The repository root of the request (given or the workspace's), or `null`. */
  const rootOf = async (req: Request): Promise<string | null> => requestedRepoRoot(req) ?? (await deps.workspaceRepoRoot());

  /** A built project's git service lying in the repository at `root`, or `null`. */
  const serviceIn = async (root: string): Promise<GitService | null> => {
    for (const svc of deps.services()) {
      const probed = await svc.probeRepo().catch(() => null);
      if (probed?.rootPath && sameDir(probed.rootPath, root)) return svc;
    }
    return null;
  };

  // GET /api/git/status — endpoint `get-api-git-status`: the status of one
  // repository. A local read — no repository lock. Never throws on no repo.
  router.get('/status', async (req, res, next) => {
    try {
      const root = await rootOf(req);
      const svc = root ? await serviceIn(root) : null;
      const status = root && svc ? await svc.statusAheadBehind(root) : null;
      if (!root || !svc || !status) {
        res.json(NOT_DETECTED_STATUS);
        return;
      }
      const info = await svc.detect();
      const body: GitStatusResponse = {
        detected: true,
        rootPath: info.rootPath ?? root,
        remoteUrl: info.remoteUrl,
        branch: status.branch,
        isDirty: status.isDirty,
        ahead: status.ahead,
        behind: status.behind,
        lastFetchedAt: status.lastFetchedAt,
      };
      res.json(body);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/git/changes — endpoint `get-api-git-changes`, dto
  // `git-changes-response`, M28 `3xgx7q48`: the uncommitted files of one
  // repository grouped by its projects (`listChanges`). Read-only: no
  // repository lock, no git optional locks, no WS event; separate from
  // `/status`, which stays unchanged. Every domain outcome is a 200: outside
  // the gate (a workspace without a home, a `repoRoot` failing the gate) →
  // `detected: false`; a failed status read → `detected: true` with a
  // non-empty `error`. An unexpected throw goes to `errorHandler` like `/status`.
  router.get('/changes', async (req, res, next) => {
    try {
      const root = await rootOf(req);
      const svc = root ? await serviceIn(root) : null;
      const result = root && svc ? await svc.listChanges(root) : null;
      if (!root || !svc || result === null) {
        res.json(NOT_DETECTED_CHANGES);
        return;
      }
      const body: GitChangesResponse =
        result.status === 'error'
          ? { detected: true, error: result.message, groups: [], outsideProjects: [], total: 0, truncated: false }
          : {
              detected: true,
              error: null,
              groups: result.groups,
              outsideProjects: result.outsideProjects,
              total: result.total,
              truncated: result.truncated,
            };
      res.json(body);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/git/log — endpoint `get-api-git-log`: the current branch's
  // commits, newest first, at most `limit` (default and maximum 50). Outside
  // the gate or an unborn branch → an empty list. No lock.
  router.get('/log', async (req, res, next) => {
    try {
      const raw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : NaN;
      const limit = Number.isFinite(raw) && raw >= 1 ? Math.min(raw, GIT_LOG_MAX) : GIT_LOG_MAX;
      const root = await rootOf(req);
      const svc = root ? await serviceIn(root) : null;
      const result = root && svc ? await svc.log(null, null, limit, root) : null;
      const body: GitLogResponse = { commits: result?.status === 'ok' ? result.commits : [] };
      res.json(body);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/git/fetch — endpoint `post-api-git-fetch`, M28 `5eyq89gb`. Body
  // `{ repoRoot? }`. No HEAD or working-tree change, so no reload; the
  // `git:status-changed` to every project room of the repository after
  // `fetched` happens inside gitService.
  router.post('/fetch', async (req, res, next) => {
    try {
      const root = await rootOf(req);
      const svc = root ? await serviceIn(root) : null;
      const result: GitFetchResponse =
        root && svc ? await svc.fetch(root) : { status: 'skipped', ahead: null, behind: null, message: null };
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/git/sync — endpoint `post-api-git-sync`, M28 `9j5dmxyp`. Body
  // `{ repoRoot? }`. Inside gitService: label changed paths (M40) → move HEAD
  // → `git:status-changed` to every project room of the repository. Here, on
  // `fast-forwarded`/`merged`: the M31 reload contract for every project of
  // the repository, before answering — no status snapshot in the body.
  router.post('/sync', async (req, res, next) => {
    try {
      const root = await rootOf(req);
      const svc = root ? await serviceIn(root) : null;
      if (!root || !svc) {
        const skipped: GitSyncResponse = { status: 'skipped', paths: null, reason: null, message: null };
        res.json(skipped);
        return;
      }
      const result: GitSyncResponse = await svc.sync(root);
      if (result.status === 'fast-forwarded' || result.status === 'merged') {
        try {
          await deps.onHeadChanged?.(root);
        } catch (err) {
          console.warn('[git] reload after sync failed:', err instanceof Error ? err.message : String(err));
        }
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/git/push — endpoint `post-api-git-push`, M28 `qq85qs6g`. Body
  // `{ repoRoot? }`. `publishBranch(repoRoot)`: `busy` on a taken lock or a
  // disk-mutating turn of any project of the repository; after `published`
  // the event reaches every project room of the repository (gitService).
  router.post('/push', async (req, res, next) => {
    try {
      const root = await rootOf(req);
      const svc = root ? await serviceIn(root) : null;
      const empty = { sha: null, branch: null, message: null };
      let body: GitPushResponse;
      if (!root || !svc) {
        body = { status: 'skipped', ...empty };
      } else {
        const result = await svc.publishBranch(root);
        switch (result.status) {
          case 'published':
            body = { status: 'published', sha: result.sha, branch: result.branch, message: null };
            break;
          case 'error':
            body = { status: 'error', sha: null, branch: null, message: result.message, recovery: result.recovery };
            break;
          default:
            body = { status: result.status, ...empty };
        }
      }
      res.json(body);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
