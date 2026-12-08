import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import { RUNNER_HOSTS_QUERY_KEY, runnerHostsApi } from '../../lib/runner-hosts.js';

const CLASS_NAME = 'shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] hover:underline';
const STYLE = { color: 'var(--c-muted)' } as const;
const TITLE = 'Remote runs ordered from this workspace';

/**
 * 2.1.124 (M55, ui-view `workspace-runs`) — the „Remote runs” entry of the
 * header of the WORKSPACE route. Visible only when the workspace has at least
 * one runner host record (`runnerHostsApi.list()`, key
 * {@link RUNNER_HOSTS_QUERY_KEY}); a router `Link` to `/workspace/runs`.
 * 2.1.127: the project route has no such header entry — there „Remote runs”
 * is the last item of OTHERS (M50 `8h2a734u`).
 */
export function RemoteRunsEntry() {
  const { data } = useQuery({ queryKey: RUNNER_HOSTS_QUERY_KEY, queryFn: () => runnerHostsApi.list() });
  if (!data || data.length === 0) return null;
  return (
    <Link to="/workspace/runs" className={CLASS_NAME} style={STYLE} title={TITLE} data-remote-runs-entry>
      <Activity size={12} aria-hidden />
      Remote runs
    </Link>
  );
}
