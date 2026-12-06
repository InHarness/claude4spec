import { useQuery } from '@tanstack/react-query';
import { gitApi } from '../lib/git-api.js';
import { GIT_SHADOWS_KEY } from '../lib/git-ws.js';
import { useGitStatus } from './useGitStatus.js';

/**
 * 2.1.46 (M28 8i5qf0xx / 846dmtbu) — the shadow list `["git-shadows"]` from
 * `GET /api/git/shadows`, read by the header's „Shadows” section and by the
 * Shadows tab's picker on `/releases` (one query, one cache entry). Callers gate
 * `enabled`: the header only while its dropdown is open, the tab only with a
 * detected repository. `git:status-changed` invalidates it (`lib/git-ws.ts`).
 *
 * 2.1.121 (M28 `dadc3w49`, `3buwjux7`): the list is one per repository — the
 * route lies outside the project prefix and takes the repository root
 * (`repoRoot`), which is the `rootPath` of the git status (`["git-status"]`,
 * shared with every other reader). Without a detected repository the list is
 * not asked for.
 */
export function useGitShadows(opts: { enabled?: boolean } = {}) {
  const enabled = opts.enabled ?? true;
  const { data: status } = useGitStatus({ enabled });
  const repoRoot = status?.detected ? status.rootPath : null;
  return useQuery({
    queryKey: GIT_SHADOWS_KEY,
    queryFn: () => gitApi.shadows(repoRoot!),
    enabled: enabled && !!repoRoot,
  });
}
