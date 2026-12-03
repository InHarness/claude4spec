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
 * The order of a Run with the workflow's input on a chosen host (`POST
 * /api/runs`). A Run carries the input, not the workflow: the agent follows
 * from the input kind. A `plan` input orders `plan-execution` (dto
 * `run-plan-request`); 2.1.115: a `brief` input, whose project is the spec
 * project holding the brief, orders `brief-implementation` (dto
 * `run-brief-request`). Another kind is refused in the window.
 */
export async function orderWorkflowInputRun(input: WorkflowRunInput, host: string): Promise<RunStartedResponse> {
  if (input.kind === 'plan') return runsApi.startPlan({ planPath: input.path, host });
  if (input.kind === 'brief') return runsApi.startBrief({ specProjectId: input.projectId, briefPath: input.path, host });
  throw new Error(`A Run cannot be ordered for an input of kind ${JSON.stringify(input.kind)}.`);
}

/**
 * 2.1.113 (M66 L5 `k4f5501k` „Okna”) — the `workflow-run-place` window: where a
 * workflow run starts. Payload `{ workflow, input }`; opened by a workflow
 * module's action at the screen of its input (M63: `Apply plan` on a plan;
 * M65: `Implement` at a brief in `spec-briefs-list`).
 *
 * - `Locally` stands first and is selected; confirming it closes the window
 *   with `{ place: 'local' }` and the action starts the run through `POST
 *   /api/workflow-runs` (a refusal there is a toast with the route's message).
 * - The other options are the workspace's runner hosts whose status is
 *   `connected` (`['runner-hosts']`, read when the window opens), named by
 *   their `label`, else `binding.hostName`.
 * - Confirming a host orders a Run through `POST /api/runs` with that host
 *   named explicitly; the window closes with `{ place: 'run', run }`.
 * - A refused order shows the route's `message` inside the window, and the
 *   window stays open.
 */
export function WorkflowRunPlace({ request, onClose }: ModalFormProps<'workflow-run-place'>) {
  const { workflow, input } = request.props;
  const [place, setPlace] = useState<string>(WORKFLOW_RUN_PLACE_LOCAL);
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
      onClose({ place: 'local' });
      return;
    }
    setSending(true);
    setError(null);
    try {
      const run = await orderWorkflowInputRun(input, place);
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
