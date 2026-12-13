import { useQuery } from '@tanstack/react-query';
import type { GitStatusResponse } from '../../shared/git.js';
import { handle } from '../lib/api-core.js';
import { gitApi } from '../lib/git-api.js';
import { GIT_SHADOWS_KEY } from '../lib/git-ws.js';

/**
 * 2.1.121 (M56 L5 mom65nly, ui-view `workspace-shadows`) — the shadow reads of
 * the WORKSPACE route. A workspace route has no project, so the project's
 * `useGitShadows` is not at hand:
 *
 * - the repository root comes from the screen's `repoRoot` param, else from
 *   the workspace's repository — the `rootPath` of `GET /api/git/status`
 *   without parameters (2.1.158: the git router is mounted once per process,
 *   outside the project prefix, and answers the status of the repository of
 *   the workspace home);
 * - the shadow list `['git-shadows', <repoRoot>]` from `GET /api/git/shadows`
 *   (no project prefix). The key lies under the `['git-shadows']` prefix, so
 *   the acceptance, the rejection and `git:status-changed` refresh it as they
 *   refresh the project route's list.
 */
export const WORKSPACE_REPO_ROOT_KEY = ['workspace-repo-root'] as const;

/** The git status of the workspace's repository, outside the project prefix. */
async function workspaceGitStatus(): Promise<GitStatusResponse> {
  return handle<GitStatusResponse>(await fetch('/api/git/status'));
}

/**
 * The repository root of the workspace screen: `requested` when given, else
 * the workspace's repository (`null` when the workspace has none or its status
 * cannot be read). `isLoading` while that is still being found out.
 */
export function useWorkspaceRepoRoot(requested?: string): { repoRoot: string | null; isLoading: boolean } {
  const { data, isLoading } = useQuery({
    queryKey: [...WORKSPACE_REPO_ROOT_KEY],
    queryFn: async (): Promise<string | null> => {
      try {
        const status = await workspaceGitStatus();
        return status.detected && status.rootPath ? status.rootPath : null;
      } catch {
        return null;
      }
    },
    enabled: !requested,
  });
  if (requested) return { repoRoot: requested, isLoading: false };
  return { repoRoot: data ?? null, isLoading };
}

/** The shadow list of the repository `repoRoot`, `['git-shadows', <repoRoot>]`; disabled without one. */
export function useWorkspaceShadowList(repoRoot: string | null) {
  return useQuery({
    queryKey: [...GIT_SHADOWS_KEY, repoRoot ?? ''],
    queryFn: () => gitApi.shadows(repoRoot!),
    enabled: !!repoRoot,
  });
}
