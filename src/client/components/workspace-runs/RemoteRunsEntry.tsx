import type { MouseEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import { RUNNER_HOSTS_QUERY_KEY, runnerHostsApi } from '../../lib/runner-hosts.js';
import { workspaceNavigation, workspaceRunsHref } from '../../lib/workspace-shadows.js';

const CLASS_NAME = 'shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] hover:underline';
const STYLE = { color: 'var(--c-muted)' } as const;
const TITLE = 'Remote runs ordered from this workspace';

/**
 * 2.1.124 (M55, ui-view `workspace-runs`) — the „Remote runs” entry of the
 * header of the project route AND the workspace route. Visible only when the
 * workspace has at least one runner host record (`runnerHostsApi.list()`, key
 * {@link RUNNER_HOSTS_QUERY_KEY}); it leads to `/workspace/runs`. On the
 * workspace route it is a router `Link`; on the project route the screen is
 * not mounted by the project document, so a click loads the workspace
 * document at that address ({@link workspaceNavigation}).
 */
export function RemoteRunsEntry({ route }: { route: 'workspace' | 'project' }) {
  const { data } = useQuery({ queryKey: RUNNER_HOSTS_QUERY_KEY, queryFn: () => runnerHostsApi.list() });
  if (!data || data.length === 0) return null;
  const content = (
    <>
      <Activity size={12} aria-hidden />
      Remote runs
    </>
  );
  if (route === 'workspace') {
    return (
      <Link to="/workspace/runs" className={CLASS_NAME} style={STYLE} title={TITLE} data-remote-runs-entry>
        {content}
      </Link>
    );
  }
  const href = workspaceRunsHref();
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    workspaceNavigation.assign(href);
  };
  return (
    <a href={href} onClick={onClick} className={CLASS_NAME} style={STYLE} title={TITLE} data-remote-runs-entry>
      {content}
    </a>
  );
}
