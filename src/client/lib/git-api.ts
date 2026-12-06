import type {
  GitBranchesResponse,
  GitCheckoutResponse,
  GitFetchResponse,
  GitShadowsResponse,
  GitStatusResponse,
  GitSyncResponse,
} from '../../shared/git.js';
import { handle, apiFetch } from './api-core.js';

/** M28 — client for `/api/git/*`. */
export const gitApi = {
  async status(): Promise<GitStatusResponse> {
    return handle<GitStatusResponse>(await apiFetch('/api/git/status'));
  },
  /** 0.1.123: local branches — the header git badge dropdown and (2.1.49) the
   *  `#git` settings card's commit-target lists. */
  async branches(): Promise<GitBranchesResponse> {
    return handle<GitBranchesResponse>(await apiFetch('/api/git/branches'));
  },
  /** 2.1.46 (M28 846dmtbu, endpoint `get-api-git-shadows`): the shadows for the
   *  header's „Shadows” section and the Shadows tab's picker. Read-only; no
   *  repository answers an empty list. 2.1.121 (M28 `3buwjux7`): one list per
   *  repository — the route lies OUTSIDE the project prefix (plain `fetch`, not
   *  `apiFetch`) and names the repository by `repoRoot`, the `rootPath` of the
   *  git status. */
  async shadows(repoRoot: string): Promise<GitShadowsResponse> {
    return handle<GitShadowsResponse>(await fetch(`/api/git/shadows?repoRoot=${encodeURIComponent(repoRoot)}`));
  },
  /** 0.1.123: switch HEAD to an existing local branch. Never rejects on a
   *  domain outcome (dirty tree, unknown branch, busy) — see `status` on the
   *  resolved `GitCheckoutResponse`. */
  async checkout(branch: string): Promise<GitCheckoutResponse> {
    return handle<GitCheckoutResponse>(
      await apiFetch('/api/git/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch }),
      }),
    );
  },
  /** 2.1.10 (M28, endpoint `post-api-git-fetch`): fetch the upstream's refs.
   *  No body; never rejects on a domain outcome — see `status`. */
  async fetch(): Promise<GitFetchResponse> {
    return handle<GitFetchResponse>(await apiFetch('/api/git/fetch', { method: 'POST' }));
  },
  /** 2.1.10 (M28, endpoint `post-api-git-sync`): pull the upstream into HEAD
   *  (fast-forward or a conflict-free merge commit). No body; never rejects on a
   *  domain outcome — see `status`. After `fast-forwarded`/`merged` the caller
   *  reloads the project route (M31 reload contract). */
  async sync(): Promise<GitSyncResponse> {
    return handle<GitSyncResponse>(await apiFetch('/api/git/sync', { method: 'POST' }));
  },
};
