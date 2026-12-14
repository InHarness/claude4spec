import { useQuery } from '@tanstack/react-query';
import { Server } from 'lucide-react';
import {
  RUNNER_HOSTS_DOT_COLOR,
  RUNNER_HOSTS_QUERY_KEY,
  runnerHostsAggregate,
  runnerHostsApi,
  type RunnerHostsAggregate,
} from '../../lib/runner-hosts.js';
import { RUNNER_HOSTS_POLL_MS } from './WorkspaceHostsPage.js';

/** The ui-view `workspace-hosts` route the Hosts button leads to and is highlighted on. */
export const WORKSPACE_HOSTS_PATH = '/workspace/hosts';

/** The label under the icon (M54 `wzku2ck1` „Sloty”). */
export const HOSTS_RAIL_LABEL = 'Hosts';

/** The tooltip without an indicator (M54 `wzku2ck1`). */
export const HOSTS_RAIL_PLAIN_TOOLTIP = 'Runner hosts';

/**
 * The tooltip of the Hosts button: with an indicator `Hosts connected: <N> of
 * <M>` (N — the `connected` hosts, M — every host record), without one
 * `Runner hosts`.
 */
export function hostsRailTooltip(aggregate: RunnerHostsAggregate | null, total: number): string {
  if (!aggregate || aggregate.state === 'none') return HOSTS_RAIL_PLAIN_TOOLTIP;
  return `Hosts connected: ${aggregate.connected} of ${total}`;
}

export interface HostsRailButtonProps {
  /** The current route is `/workspace/hosts`: the button is highlighted. */
  active: boolean;
}

/**
 * 2.1.161 (M54 `wzku2ck1` „Sloty”, `Stopka szyny`; M50 `8h2a734u`) — M54's entry
 * in the rail footer, below GIT: the Hosts button. A host icon with the label
 * `Hosts` under it; when the aggregate host state (M54 `r53lzkhh`) has a value
 * other than `none`, an indicator stands by the icon: a dot in the state's
 * theme colour and the number of `connected` hosts. Before the first
 * successful read there is no state, so no indicator; after a failed read the
 * query keeps the last successful data, so the indicator shows that state.
 *
 * The button drives the polling of `["runner-hosts"]` every 5 s while the
 * window is visible, on every route with the rail. It is a real `<a>` to
 * `/workspace/hosts` (from a project route another document; Cmd/Ctrl+click
 * opens a new tab), highlighted on that route. It stands on project and
 * workspace routes in every project type, whatever the host records or the
 * repository.
 */
export function HostsRailButton({ active }: HostsRailButtonProps) {
  const { data } = useQuery({
    queryKey: RUNNER_HOSTS_QUERY_KEY,
    queryFn: () => runnerHostsApi.list(),
    refetchInterval: RUNNER_HOSTS_POLL_MS,
  });
  const hosts = Array.isArray(data) ? data : undefined;
  const aggregate = runnerHostsAggregate(hosts);
  const indicator = aggregate && aggregate.state !== 'none' ? aggregate : null;
  const tooltip = hostsRailTooltip(aggregate, hosts?.length ?? 0);

  return (
    <a
      href={WORKSPACE_HOSTS_PATH}
      title={tooltip}
      aria-label={indicator ? `${HOSTS_RAIL_LABEL}: ${tooltip}` : HOSTS_RAIL_LABEL}
      aria-current={active ? 'page' : undefined}
      data-testid="type-rail-hosts"
      data-hosts-state={indicator?.state}
      className="mx-1 flex flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] leading-tight hover:bg-black/5"
      style={{
        background: active ? 'var(--c-accent-soft)' : undefined,
        color: active ? 'var(--c-ink)' : 'var(--c-muted)',
        textDecoration: 'none',
      }}
    >
      <span className="relative inline-flex" style={{ flexShrink: 0 }}>
        <Server size={18} aria-hidden="true" style={{ color: active ? 'var(--c-accent)' : undefined }} />
        {indicator && (
          <span
            data-hosts-rail-indicator
            aria-hidden="true"
            className="absolute inline-flex items-center gap-0.5 font-semibold"
            style={{ top: -3, right: -14, fontSize: 8.5, lineHeight: '10px', color: 'var(--c-ink)' }}
          >
            <span
              data-hosts-rail-dot
              className="rounded-full"
              style={{
                width: 7,
                height: 7,
                background: RUNNER_HOSTS_DOT_COLOR[indicator.state as keyof typeof RUNNER_HOSTS_DOT_COLOR],
                border: '1px solid var(--c-panel)',
              }}
            />
            <span data-hosts-rail-count>{indicator.connected}</span>
          </span>
        )}
      </span>
      <span className="max-w-full truncate">{HOSTS_RAIL_LABEL}</span>
    </a>
  );
}
