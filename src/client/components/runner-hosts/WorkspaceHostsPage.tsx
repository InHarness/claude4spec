import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { useToast } from '../../host-ui-kit/overlay-feedback/useToast.js';
import { confirmDestructive, openModal } from '../../ui/events.js';
import {
  RUNNER_HOST_STATUS_LABEL,
  RUNNER_HOSTS_QUERY_KEY,
  editToast,
  maskedToken,
  runnerHostName,
  runnerHostsApi,
  testToast,
  type RunnerHostResponse,
  type RunnerHostStatus,
  type ToastOutcome,
} from '../../lib/runner-hosts.js';

/**
 * M54 L5 `wzku2ck1`: the list under `["runner-hosts"]` is polled every 5 s
 * while the application window is visible (TanStack Query stops an interval
 * refetch in a hidden tab — `refetchIntervalInBackground` stays `false`).
 */
export const RUNNER_HOSTS_POLL_MS = 5_000;

/** ui-view `workspace-hosts` → „Nagłówek”: the page title and its one add action. */
export const RUNNER_HOSTS_TITLE = 'Runner hosts';
export const ADD_RUNNER_HOST_LABEL = 'Add runner host';

/** ui-view `workspace-hosts` → „Nagłówek”: the note under the header (M54 `k5gwlckc`). */
export const RUNNER_HOSTS_HTTP_NOTE = 'Tokens sent to http:// addresses travel unencrypted.';

/** ui-view `workspace-hosts` → states `hosts-empty` / `hosts-error`. */
export const RUNNER_HOSTS_EMPTY_MESSAGE = 'No runner hosts in this workspace.';
export const RUNNER_HOSTS_ERROR_MESSAGE = 'Could not load runner hosts.';

/** ui-view `workspace-hosts` → „Wiersz listy” / `75pb3ugi`: the hint under a `Token rejected` badge. */
export const TOKEN_REJECTED_HINT =
  'The runner rejected the token, or cannot read its token store. Fix it on the host, then use Test connection.';

const RED = 'var(--c-red, #c45a3b)';
const AMBER = '#a87033';

const STATUS_INK: Record<RunnerHostStatus, string> = {
  connecting: 'var(--c-muted)',
  connected: 'var(--c-accent)',
  unreachable: RED,
  retrying: AMBER,
  stopped: AMBER,
  'token-rejected': RED,
  'token-unreadable': RED,
  'protocol-mismatch': RED,
  'other-host': AMBER,
  'bad-response': RED,
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/**
 * 2.1.161 (M54 L5 `wzku2ck1`, ui-view `workspace-hosts`) — the workspace page
 * `/workspace/hosts`: the runner hosts of this workspace, outside the project
 * prefix, in the workspace route frame. Header `Runner hosts` with the one add
 * action `[Add runner host]` (available in every page state, `hosts-error`
 * included), the `http://` note under it, then the rows — or one of the states
 * `hosts-loading`, `hosts-empty`, `hosts-error` in place of the list.
 *
 * It reads and writes only through `/api/workspace/runner-hosts`: the list
 * under the key `["runner-hosts"]`, polled every 5 s while the window is
 * visible (no WS event map), invalidated after every mutation. The windows
 * (`runner-host-create`, `runner-host-edit`, `runner-host-remove`) and the
 * toasts are the module's, unchanged from the former settings card.
 */
export function WorkspaceHostsPage() {
  const { data, isError } = useQuery({
    queryKey: RUNNER_HOSTS_QUERY_KEY,
    queryFn: () => runnerHostsApi.list(),
    refetchInterval: RUNNER_HOSTS_POLL_MS,
  });
  const queryClient = useQueryClient();
  const toast = useToast();

  const refresh = () => queryClient.invalidateQueries({ queryKey: RUNNER_HOSTS_QUERY_KEY });
  const show = (o: ToastOutcome) => (o.kind === 'success' ? toast.success(o.message) : toast.error(o.message));

  async function add() {
    const host = await openModal('runner-host-create', {});
    if (!host) return;
    await refresh();
    toast.success('Runner host added.');
  }

  async function edit(host: RunnerHostResponse) {
    const result = await openModal('runner-host-edit', { host });
    if (!result) return;
    await refresh();
    show(editToast(host, result.host, result.tokenChanged));
  }

  async function remove(host: RunnerHostResponse) {
    const name = runnerHostName(host);
    await confirmDestructive('runner-host-remove', {
      title: 'Remove runner host',
      body: `Remove runner host ${name}? The token stored for it is deleted.`,
      confirmLabel: 'Remove',
      action: async () => {
        try {
          await runnerHostsApi.remove(host.id);
        } catch (err) {
          toast.error(err instanceof Error ? err.message : 'Could not remove the runner host.');
          return false;
        }
        await refresh();
        toast.success('Runner host removed.');
        return true;
      },
    });
  }

  async function test(host: RunnerHostResponse, rebind: boolean) {
    try {
      const after = await runnerHostsApi.test(host.id, rebind ? { rebind: true } : {});
      show(testToast(host, after, rebind));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Connection test failed.');
    }
    await refresh();
  }

  let body;
  if (data) {
    body =
      data.length === 0 ? (
        <div data-testid="hosts-empty">
          <EmptyState title={RUNNER_HOSTS_EMPTY_MESSAGE} />
        </div>
      ) : (
        <div className="flex flex-col gap-2" data-testid="runner-hosts-list">
          {data.map((host) => (
            <RunnerHostRow
              key={host.id}
              host={host}
              onTest={(rebind) => test(host, rebind)}
              onEdit={() => void edit(host)}
              onRemove={() => void remove(host)}
            />
          ))}
        </div>
      );
  } else if (isError) {
    body = (
      <div
        data-testid="hosts-error"
        role="alert"
        className="rounded-lg px-4 py-3 text-[13px]"
        style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair-strong)', color: RED }}
      >
        {RUNNER_HOSTS_ERROR_MESSAGE}
      </div>
    );
  } else {
    body = (
      <div data-testid="hosts-loading" aria-busy="true">
        <LoadingState lines={3} height={18} />
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto nice-scroll flex flex-col gap-4 px-8 py-6" data-testid="workspace-hosts">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-[18px] font-semibold" style={{ color: 'var(--c-ink)' }}>
            {RUNNER_HOSTS_TITLE}
          </h1>
          <ActionButton label={ADD_RUNNER_HOST_LABEL} variant="primary" onClick={() => void add()} />
        </div>
        <p className="text-[11.5px]" style={{ color: 'var(--c-subtle)' }} data-testid="runner-hosts-note">
          {RUNNER_HOSTS_HTTP_NOTE}
        </p>
      </div>
      {body}
    </div>
  );
}

function RunnerHostRow({
  host,
  onTest,
  onEdit,
  onRemove,
}: {
  host: RunnerHostResponse;
  onTest: (rebind: boolean) => Promise<void>;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const [testing, setTesting] = useState(false);
  const run = (rebind: boolean) => {
    if (testing) return;
    setTesting(true);
    void onTest(rebind).finally(() => setTesting(false));
  };

  return (
    <div
      className="rounded-md px-3 py-2"
      style={{ background: 'var(--c-bg)', border: '1px solid var(--c-hair)' }}
      data-testid="runner-host-row"
      data-host-id={host.id}
      data-status={host.status}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="min-w-0 truncate text-[13px] font-medium" style={{ color: 'var(--c-ink)' }} data-testid="runner-host-name">
          {runnerHostName(host)}
        </span>
        <span className="min-w-0 truncate text-[11.5px] font-mono" style={{ color: 'var(--c-subtle)' }} data-testid="runner-host-url">
          {host.url}
        </span>
        <span className="flex-1" />
        <span className="text-[11.5px] font-mono" style={{ color: 'var(--c-muted)' }} data-testid="runner-host-token">
          {maskedToken(host)}
        </span>
      </div>

      <div className="mt-1.5 flex items-center gap-2 flex-wrap text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
        <span data-testid="runner-host-status">
          <Badge small label={RUNNER_HOST_STATUS_LABEL[host.status]} foreground={STATUS_INK[host.status]} />
        </span>
        <span data-testid="runner-host-status-since">since {formatTime(host.statusSince)}</span>
        {host.binding ? <span data-testid="runner-host-version">v{host.binding.runnerVersion}</span> : null}
        {host.restartedAt ? (
          <span data-testid="runner-host-restarted" style={{ color: AMBER }}>
            Restarted {formatTime(host.restartedAt)}
          </span>
        ) : null}
      </div>

      {host.lastError ? (
        <div className="mt-1 text-[11.5px]" style={{ color: 'var(--c-muted)' }} data-testid="runner-host-last-error">
          {host.lastError.message}
        </div>
      ) : null}
      {host.status === 'token-rejected' ? (
        <div className="mt-1 text-[11.5px]" style={{ color: RED }} data-testid="runner-host-token-rejected-hint">
          {TOKEN_REJECTED_HINT}
        </div>
      ) : null}

      <div className="mt-2 flex items-center gap-2 flex-wrap">
        <ActionButton label={testing ? 'Testing…' : 'Test connection'} disabled={testing} onClick={() => run(false)} />
        {host.status === 'other-host' ? (
          <ActionButton label="Bind to this host" variant="primary" disabled={testing} onClick={() => run(true)} />
        ) : null}
        <ActionButton label="Edit" variant="ghost" onClick={onEdit} />
        <ActionButton label="Remove" variant="ghost" onClick={onRemove} />
      </div>
    </div>
  );
}
