import { useMutation, useQueryClient } from '@tanstack/react-query';
import { gitApi } from '../lib/git-api.js';
import { GIT_STATUS_CHANGED_KEYS, GIT_STATUS_KEY } from '../lib/git-ws.js';
import { useGitOpsStore } from '../state/gitOps.js';
import type { GitFetchResponse, GitPushResponse, GitSyncResponse } from '../../shared/git.js';

/**
 * 2.1.158 (M28 8i5qf0xx „Sloty”, `Stopka szyny`) — the mutation key shared by
 * fetch, sync and push, so the GIT button of the rail footer can show its
 * spinner while any of them runs (`useIsMutating({ mutationKey })`), whichever
 * component started it.
 */
export const GIT_REMOTE_OP_MUTATION_KEY = ['git-remote-op'] as const;

const headChanged = (r: GitSyncResponse | undefined) =>
  r?.status === 'fast-forwarded' || r?.status === 'merged';

/**
 * Outcome handlers of one `useGitSync` caller. They run as mutation-level
 * callbacks, so — unlike callbacks passed to `mutate()`, which TanStack Query
 * drops once the component unmounts — they still fire when the caller is gone
 * (a `git-sync-recover` window replaced by another modal while Sync is in
 * flight): the reload after a HEAD change still happens, and with it the
 * own-op entry of the sync (`useGitOpsStore`, `op: 'sync'`) is consumed
 * instead of lingering.
 */
export interface GitSyncHandlers {
  onSuccess?: (result: GitSyncResponse) => void;
  onError?: (error: Error) => void;
}

export interface GitSyncOptions {
  /**
   * 2.1.158 (M28 8i5qf0xx „Stan”, M50 `1bd92aq2`): the sync runs on a
   * WORKSPACE route (the GIT page, or the `git-sync-recover` window opened
   * from it). There the document never reloads after HEAD moved: the client
   * only invalidates its keys (`["git-status"]`, `["git-log"]`,
   * `["git-shadows"]`), and no own-op mark is kept — the workspace frame's WS
   * map never attributes HEAD events.
   */
  workspaceRoute?: boolean;
}

/** The keys a workspace route refreshes after its own git operation. */
function invalidateWorkspaceGitKeys(qc: ReturnType<typeof useQueryClient>): void {
  for (const key of GIT_STATUS_CHANGED_KEYS) void qc.invalidateQueries({ queryKey: [...key] });
}

/**
 * 2.1.10 — `POST /api/git/sync`. On a project route, after
 * `fast-forwarded`/`merged` the caller reloads the project route (M31
 * ic35jwy6), and the own-op mark stays until then, so the WS map does not
 * mistake this sync's `headChanged` event for another client's. On a
 * workspace route (`workspaceRoute`) nothing reloads — see `GitSyncOptions`.
 */
export function useGitSync(handlers: GitSyncHandlers = {}, opts: GitSyncOptions = {}) {
  const qc = useQueryClient();
  const workspace = opts.workspaceRoute === true;
  return useMutation<GitSyncResponse, Error, void>({
    mutationKey: [...GIT_REMOTE_OP_MUTATION_KEY, 'sync'],
    mutationFn: () => gitApi.sync(),
    onMutate: () => {
      if (!workspace) useGitOpsStore.getState().begin('sync');
    },
    onSuccess: (result) => {
      if (workspace) invalidateWorkspaceGitKeys(qc);
      else if (!headChanged(result)) void qc.invalidateQueries({ queryKey: GIT_STATUS_KEY });
      handlers.onSuccess?.(result);
    },
    onError: (error) => handlers.onError?.(error),
    onSettled: (result) => {
      if (!workspace && !headChanged(result)) useGitOpsStore.getState().end('sync');
    },
  });
}

/**
 * 2.1.158 (ui-view `workspace-git`) — Fetch of the GIT page, `POST /api/git/fetch`.
 * Remote-tracking refs only; afterwards the page's keys are invalidated.
 */
export function useGitFetch() {
  const qc = useQueryClient();
  return useMutation<GitFetchResponse, Error, void>({
    mutationKey: [...GIT_REMOTE_OP_MUTATION_KEY, 'fetch'],
    mutationFn: () => gitApi.fetch(),
    onSettled: () => invalidateWorkspaceGitKeys(qc),
  });
}

/**
 * 2.1.158 (ui-view `workspace-git`, M28 `qq85qs6g`) — `Push ↑N` of the GIT
 * page, `POST /api/git/push`; afterwards the page's keys are invalidated.
 */
export function useGitPush() {
  const qc = useQueryClient();
  return useMutation<GitPushResponse, Error, void>({
    mutationKey: [...GIT_REMOTE_OP_MUTATION_KEY, 'push'],
    mutationFn: () => gitApi.push(),
    onSettled: () => invalidateWorkspaceGitKeys(qc),
  });
}
