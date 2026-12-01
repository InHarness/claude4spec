import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { gitApi } from '../lib/git-api.js';
import { GIT_STATUS_KEY } from '../lib/git-ws.js';

/**
 * M28 — git repo detection (`GET /api/git/status`). 2.1.49 (M28 rhj0h9rl):
 * consumers — the `#git` settings card, the header's `GitStatusBadge` and the
 * `/releases` Shadows tab. No config switch gates the git entry nor the
 * shadows: they exist with every detected repository, so callers gate the
 * query only on what they need loaded first (e.g. the config, which decides
 * the entry's shape).
 *
 * 2.1.10 (M28 8i5qf0xx "Stan"): besides the WS map (`git:status-changed` →
 * invalidate, `lib/git-ws.ts`), `["git-status"]` is read again when the window
 * regains focus — a change made outside the app (a terminal `git pull`) emits
 * no event. The app-wide `refetchOnWindowFocus` is off and React Query's own
 * focus manager only watches `visibilitychange`, so this hook listens to both
 * the window `focus` and the page becoming visible. `cancelRefetch: false`
 * dedupes the two (and several mounted callers) onto one request.
 */
export function useGitStatus(opts: { enabled?: boolean } = {}) {
  const enabled = opts.enabled ?? true;
  const qc = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    const refetch = () => {
      void qc.refetchQueries({ queryKey: GIT_STATUS_KEY, type: 'active' }, { cancelRefetch: false });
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
    queryKey: GIT_STATUS_KEY,
    queryFn: () => gitApi.status(),
    enabled,
  });
}
