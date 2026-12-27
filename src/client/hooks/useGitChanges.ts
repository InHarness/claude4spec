import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { gitApi } from '../lib/git-api.js';
import { GIT_CHANGES_KEY } from '../lib/git-ws.js';

/**
 * 2.2.40 (M28 8i5qf0xx "Stan", endpoint `get-api-git-changes`) — the
 * uncommitted files of the workspace repository for the GIT page's
 * "Changed files" section. Only the GIT page reads `["git-changes"]`; it
 * enables the query once the status says `detected: true`.
 *
 * Freshness: the WS map (`git:status-changed` → `GIT_STATUS_CHANGED_KEYS`,
 * `lib/git-ws.ts`) invalidates the key, and — like `useGitStatus` — it is read
 * again when the window regains focus (`focus` and the page becoming visible),
 * `cancelRefetch: false` deduping the two onto one request. No polling and no
 * refresh on background writes (M28 open question #109).
 */
export function useGitChanges(opts: { enabled?: boolean } = {}) {
  const enabled = opts.enabled ?? true;
  const qc = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    const refetch = () => {
      void qc.refetchQueries({ queryKey: GIT_CHANGES_KEY, type: 'active' }, { cancelRefetch: false });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refetch();
    };
    window.addEventListener('focus', refetch);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refetch);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [qc, enabled]);

  return useQuery({
    queryKey: GIT_CHANGES_KEY,
    queryFn: () => gitApi.changes(),
    enabled,
  });
}
