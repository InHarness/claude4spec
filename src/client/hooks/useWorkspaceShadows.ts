import { useQuery } from '@tanstack/react-query';
import type { GitStatusResponse } from '../../shared/git.js';
import { handle } from '../lib/api-core.js';
import { gitApi } from '../lib/git-api.js';
import { GIT_SHADOWS_KEY } from '../lib/git-ws.js';
import { useWorkspace } from './useWorkspace.js';

/**
 * 2.1.121 (M56 L5 mom65nly, ui-view `workspace-shadows`) — the shadow reads of
 * the WORKSPACE route. A workspace route has no project, so neither the
 * project-prefixed git status nor the project's `useGitShadows` is at hand:
 *
 * - the repository root comes from the screen's `repoRoot` param, else from
 *   the workspace's repository — the `rootPath` of the git status of the first
 *   project of the workspace with a ready context that detects one (a
 *   workspace whose home directory is in git has one repository);
 * - the shadow list `['git-shadows', <repoRoot>]` from `GET /api/git/shadows`
 *   (no project prefix). The key lies under the `['git-shadows']` prefix, so
 *   the acceptance, the rejection and `git:status-changed` refresh it as they
 *   refresh the project route's list.
 */
export const WORKSPACE_REPO_ROOT_KEY = ['workspace-repo-root'] as const;

/** The git status of one project, read by its id from outside the project prefix. */
async function projectGitStatus(projectId: string): Promise<GitStatusResponse> {
  return handle<GitStatusResponse>(await fetch(`/api/projects/${encodeURIComponent(projectId)}/git/status`));
}

/**
 * The repository root of the workspace screen: `requested` when given, else
 * the workspace's repository (`null` when no project with a ready context
 * detects one). `isLoading` while that is still being found out.
 */
export function useWorkspaceRepoRoot(requested?: string): { repoRoot: string | null; isLoading: boolean } {
  const { data: workspace, isLoading: workspaceLoading } = useWorkspace({ enabled: !requested });
  const live = (workspace?.projects ?? []).filter((p) => p.live).map((p) => p.id);
  const { data, isLoading } = useQuery({
    queryKey: [...WORKSPACE_REPO_ROOT_KEY, ...live],
    queryFn: async (): Promise<string | null> => {
      for (const id of live) {
        try {
          const status = await projectGitStatus(id);
          if (status.detected && status.rootPath) return status.rootPath;
        } catch {
          // A project whose status cannot be read is skipped.
        }
      }
      return null;
    },
    enabled: !requested && workspace !== undefined,
  });
  if (requested) return { repoRoot: requested, isLoading: false };
  return { repoRoot: data ?? null, isLoading: workspaceLoading || (workspace !== undefined && isLoading) };
}

/** The shadow list of the repository `repoRoot`, `['git-shadows', <repoRoot>]`; disabled without one. */
export function useWorkspaceShadowList(repoRoot: string | null) {
  return useQuery({
    queryKey: [...GIT_SHADOWS_KEY, repoRoot ?? ''],
    queryFn: () => gitApi.shadows(repoRoot!),
    enabled: !!repoRoot,
  });
}
