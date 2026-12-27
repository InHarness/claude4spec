import type {
  GitChangesResponse,
  GitFetchResponse,
  GitLogResponse,
  GitPushResponse,
  GitShadowsResponse,
  GitStatusResponse,
  GitSyncResponse,
} from '../../shared/git.js';
import { handle } from './api-core.js';

/**
 * M28 — client for `/api/git/*`. 2.1.158 (M28 `3buwjux7`): the router is
 * mounted ONCE per process, outside the project prefix — every call is a plain
 * `fetch` of the unprefixed path (never `apiFetch`), on a project route and on
 * a workspace route alike. Omitted `repoRoot` means the workspace's
 * repository (M28 `bd8ffw6w`).
 */
const post = (path: string) =>
  fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

export const gitApi = {
  async status(): Promise<GitStatusResponse> {
    return handle<GitStatusResponse>(await fetch('/api/git/status'));
  },
  /** 2.1.46 (M28 846dmtbu, endpoint `get-api-git-shadows`): the shadows of one
   *  repository. Read-only; no repository answers an empty list. 2.1.121 (M28
   *  `3buwjux7`): names the repository by `repoRoot`, the `rootPath` of the
   *  git status. */
  async shadows(repoRoot: string): Promise<GitShadowsResponse> {
    return handle<GitShadowsResponse>(await fetch(`/api/git/shadows?repoRoot=${encodeURIComponent(repoRoot)}`));
  },
  /** 2.1.158 (endpoint `get-api-git-log`): the current branch's commits, newest
   *  first, at most 50 (the server's default and maximum). */
  async log(): Promise<GitLogResponse> {
    return handle<GitLogResponse>(await fetch('/api/git/log'));
  },
  /** 2.2.40 (M28 3xgx7q48, endpoint `get-api-git-changes`): the uncommitted
   *  files of the workspace repository, grouped by the repository's projects.
   *  Read-only; a domain failure is a `200` with `error`, never a rejection. */
  async changes(): Promise<GitChangesResponse> {
    return handle<GitChangesResponse>(await fetch('/api/git/changes'));
  },
  /** 2.1.10 (M28, endpoint `post-api-git-fetch`): fetch the upstream's refs.
   *  Never rejects on a domain outcome — see `status`. */
  async fetch(): Promise<GitFetchResponse> {
    return handle<GitFetchResponse>(await post('/api/git/fetch'));
  },
  /** 2.1.10 (M28, endpoint `post-api-git-sync`): pull the upstream into HEAD
   *  (fast-forward or a conflict-free merge commit). Never rejects on a domain
   *  outcome — see `status`. After `fast-forwarded`/`merged` a project route
   *  reloads (M31 reload contract); a workspace route only invalidates its keys. */
  async sync(): Promise<GitSyncResponse> {
    return handle<GitSyncResponse>(await post('/api/git/sync'));
  },
  /** 2.1.158 (M28 `qq85qs6g`, endpoint `post-api-git-push`): `Push ↑N` of the
   *  GIT page — push the current branch to its upstream. Never rejects on a
   *  domain outcome; `error` carries `recovery` (operation `publish`). */
  async push(): Promise<GitPushResponse> {
    return handle<GitPushResponse>(await post('/api/git/push'));
  },
};
