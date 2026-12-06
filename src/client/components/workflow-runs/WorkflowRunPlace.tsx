import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import type { ModalFormProps } from '../../ui/ModalHost.js';
import { ApiError } from '../../lib/api-core.js';
import { RUNNER_HOSTS_QUERY_KEY, connectedRunnerHosts, runnerHostName, runnerHostsApi } from '../../lib/runner-hosts.js';
import { runsApi } from '../../lib/runs-api.js';
import type { RunStartedResponse } from '../../../shared/runs.js';
import type { WorkflowRunInput } from '../../../shared/workflow-runs.js';

/** The value of the `Locally` option; a host option's value is the host record's id. */
export const WORKFLOW_RUN_PLACE_LOCAL = 'local';

/**
 * The order of a Remote Run of the workflow with its input on a chosen host
 * (`POST /api/runs`). 2.1.116 (dto `remote-run-request`): one shape for every
 * workflow and every artifact kind — the workflow and the artifact; the master
 * resolves them with the workflow engine. 2.1.121 (M55 `7afo6tc0`): no
 * `inputProjectId` — the artifact lies in the Remote Run's project, the
 * project of the route.
 */
export async function orderWorkflowInputRun(
  workflow: string,
  input: WorkflowRunInput,
  host: string,
  options: { timeoutMinutes?: number; new?: boolean } = {},
): Promise<RunStartedResponse> {
  return runsApi.start({
    workflow,
    artifact: input.path,
    host,
    ...(options.timeoutMinutes !== undefined ? { timeoutMinutes: options.timeoutMinutes } : {}),
    ...(options.new ? { new: true } : {}),
  });
}

/**
 * The `Timeout (minutes)` field's text as the order's `timeoutMinutes`: an
 * empty field leaves the host's default (`undefined`); anything that is not a
 * positive number is `null` — the window refuses it before ordering.
 */
export function parseTimeoutMinutes(text: string): number | undefined | null {
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 2.1.113 (M66 L5 `k4f5501k` „Okna”) — the `workflow-run-place` window: where a
 * workflow run starts. Payload `{ workflow, input }`; opened by a workflow
 * module's action at the screen of its input (M63: `Apply plan` on a plan;
 * M65: `Implement` at a brief in `spec-briefs-list`).
 *
 * - `Locally` stands first and is selected; confirming it closes the window
 *   with `{ place: 'local', new }` and the action starts the run through `POST
 *   /api/workflow-runs` (a refusal there is a toast with the route's message).
 * - The other options are the workspace's runner hosts whose status is
 *   `connected` (`['runner-hosts']`, read when the window opens), named by
 *   their `label`, else `binding.hostName`.
 * - Confirming a host orders a Remote Run through `POST /api/runs` in one
 *   order shape, the same for every workflow (2.1.116): the workflow and the
 *   input from the payload, the host named explicitly, the time limit and
 *   `new`; the window closes with `{ place: 'run', run }`.
 * - 2.1.116: `Timeout (minutes)` is active only while a host is selected; empty,
 *   it leaves the host's default term (no `timeoutMinutes` in the order).
 * - 2.1.116: `New run`, unchecked by default, starts a new run of this input
 *   instead of resuming an existing one; it goes as `new` both to the local
 *   start (`{ place: 'local', new }`) and to the order.
 * - A refused order shows the route's `message` inside the window, and the
 *   window stays open.
 */
export function WorkflowRunPlace({ request, onClose }: ModalFormProps<'workflow-run-place'>) {
  const { workflow, input } = request.props;
  const [place, setPlace] = useState<string>(WORKFLOW_RUN_PLACE_LOCAL);
  const [timeoutText, setTimeoutText] = useState('');
  const [newRun, setNewRun] = useState(false);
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
    if (place === WORKFLOW_RUN_PLACE_LOCAL) {
      onClose({ place: 'local', new: newRun });
      return;
    }
    const timeoutMinutes = parseTimeoutMinutes(timeoutText);
    if (timeoutMinutes === null) {
      setError('Timeout (minutes) must be a positive number, or empty for the host\'s default.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const run = await orderWorkflowInputRun(workflow, input, place, { timeoutMinutes, new: newRun });
      onClose({ place: 'run', run });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
      setSending(false);
    }
  }

  const option = (value: string, label: string, hint?: string) => (
    <label
      key={value}
      data-workflow-run-place-option={value}
      className="flex items-center gap-2 py-1.5 cursor-pointer"
      style={{ fontSize: 13, color: 'var(--c-ink)' }}
    >
      <input
        type="radio"
        name="workflow-run-place"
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
      title="Start workflow run"
      size="md"
      footer={
        <>
          <button
            type="button"
            data-workflow-run-place-cancel
            onClick={() => onClose(null)}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-workflow-run-place-submit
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
            {sending ? 'Ordering…' : 'Start'}
          </button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        Where should <span className="font-mono">{workflow}</span> run on{' '}
        <span className="font-mono">
          {input.kind} {input.path}
        </span>
        ?
      </div>
      <div data-workflow-run-place-options role="radiogroup">
        {option(WORKFLOW_RUN_PLACE_LOCAL, 'Locally', 'on this machine')}
        {hosts.map((h) => option(h.id, runnerHostName(h), 'Run on a runner host'))}
      </div>
      <div className="mt-3 flex flex-col gap-2" style={{ fontSize: 13, color: 'var(--c-ink)' }}>
        <label className="flex items-center gap-2" style={{ opacity: place === WORKFLOW_RUN_PLACE_LOCAL ? 0.5 : 1 }}>
          <span>Timeout (minutes)</span>
          <input
            type="number"
            min={1}
            data-workflow-run-place-timeout
            value={timeoutText}
            placeholder="host default"
            disabled={sending || place === WORKFLOW_RUN_PLACE_LOCAL}
            onChange={(e) => {
              setTimeoutText(e.target.value);
              setError(null);
            }}
            className="rounded px-2 py-1 font-mono"
            style={{ width: 120, fontSize: 12, border: '1px solid var(--c-hair)' }}
          />
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            data-workflow-run-place-new
            checked={newRun}
            disabled={sending}
            onChange={(e) => setNewRun(e.target.checked)}
          />
          <span>New run</span>
          <span className="font-mono" style={{ fontSize: 11, color: 'var(--c-subtle)' }}>
            start a new run of this input instead of resuming one
          </span>
        </label>
      </div>
      {error && (
        <div
          data-workflow-run-place-error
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
