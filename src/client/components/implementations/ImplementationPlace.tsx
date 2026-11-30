import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import type { ModalFormProps } from '../../ui/ModalHost.js';
import { ApiError } from '../../lib/api-core.js';
import { RUNNER_HOSTS_QUERY_KEY, connectedRunnerHosts, runnerHostName, runnerHostsApi } from '../../lib/runner-hosts.js';
import { runsApi } from '../../lib/runs-api.js';

/** The value of the `Locally` option; a host option's value is the host record's id. */
export const IMPLEMENTATION_PLACE_LOCAL = 'local';

/**
 * 2.1.109 (M65 L5 `4e4yjrq8` „Okna”) — the `implementation-place` window: where
 * a brief is implemented. Payload `{ specProjectId, briefPath }`.
 *
 * - `Locally` stands first and is selected; confirming it closes the window
 *   with `{ place: 'local' }` and the `Implement` action starts the
 *   implementation as before (`POST /api/implementations`).
 * - The other options are the workspace's runner hosts whose status is
 *   `connected` (`['runner-hosts']`, read when the window opens), named by
 *   their `label`, else `binding.hostName`. The window reads nothing else of a
 *   host — not its capabilities.
 * - Confirming a host orders a Run through `POST /api/runs` with that host
 *   named explicitly; the window closes with `{ place: 'run', run }`.
 * - A refused order — a host without Runs included — shows the route's
 *   `message` inside the window, and the window stays open.
 *
 * The implementation is the same process in both places (M65 `m737nwsx`): the
 * Run is a place, not a mode, so the window carries no other switch.
 */
export function ImplementationPlace({ request, onClose }: ModalFormProps<'implementation-place'>) {
  const { specProjectId, briefPath } = request.props;
  const [place, setPlace] = useState<string>(IMPLEMENTATION_PLACE_LOCAL);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hostsQuery = useQuery({
    queryKey: RUNNER_HOSTS_QUERY_KEY,
    queryFn: () => runnerHostsApi.list(),
    refetchOnMount: 'always',
    retry: false,
  });
  const hosts = connectedRunnerHosts(hostsQuery.data);

  async function submit() {
    if (sending) return;
    if (place === IMPLEMENTATION_PLACE_LOCAL) {
      onClose({ place: 'local' });
      return;
    }
    setSending(true);
    setError(null);
    try {
      const run = await runsApi.startBrief({ specProjectId, briefPath, host: place });
      onClose({ place: 'run', run });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
      setSending(false);
    }
  }

  const option = (value: string, label: string, hint?: string) => (
    <label
      key={value}
      data-implementation-place-option={value}
      className="flex items-center gap-2 py-1.5 cursor-pointer"
      style={{ fontSize: 13, color: 'var(--c-ink)' }}
    >
      <input
        type="radio"
        name="implementation-place"
        value={value}
        checked={place === value}
        disabled={sending}
        onChange={() => {
          setPlace(value);
          setError(null);
        }}
      />
      <span>{label}</span>
      {hint && (
        <span className="font-mono" style={{ fontSize: 11, color: 'var(--c-subtle)' }}>
          {hint}
        </span>
      )}
    </label>
  );

  return (
    <Dialog
      open
      onClose={() => onClose(null)}
      title="Implement brief"
      size="md"
      footer={
        <>
          <button
            type="button"
            data-implementation-place-cancel
            onClick={() => onClose(null)}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-implementation-place-submit
            disabled={sending}
            onClick={() => void submit()}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              borderRadius: 4,
              fontWeight: 500,
              background: 'var(--c-accent)',
              color: '#fff',
              opacity: sending ? 0.4 : 1,
            }}
          >
            {sending ? 'Ordering…' : 'Implement'}
          </button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        Where should <span className="font-mono">{briefPath}</span> be implemented?
      </div>
      <div data-implementation-place-options role="radiogroup">
        {option(IMPLEMENTATION_PLACE_LOCAL, 'Locally', 'on this machine')}
        {hosts.map((h) => option(h.id, runnerHostName(h), 'Run on a runner host'))}
      </div>
      {error && (
        <div
          data-implementation-place-error
          role="alert"
          className="mt-2 rounded-md px-3 py-2"
          style={{ fontSize: 12.5, color: 'var(--c-red, #c45a3b)', border: '1px solid var(--c-hair)', whiteSpace: 'pre-wrap' }}
        >
          {error}
        </div>
      )}
    </Dialog>
  );
}
