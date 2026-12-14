import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import { workspaceRunsApi } from '../../lib/workspace-runs-api.js';
import { WORKFLOW_RUNS_LIST_PREFIX, WORKSPACE_WORKFLOW_RUNS_PREFIX } from '../../lib/workflow-runs-api.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { parseTimeoutMinutes } from '../../components/workflow-runs/WorkflowRunPlace.js';
import type { RunStartedResponse } from '../../../shared/runs.js';
import { toast } from '../events.js';
import type { ModalFormProps } from '../ModalHost.js';

/** The prefix of the `/workspace/runs` queries, invalidated after a continuation. */
const REMOTE_RUNS_PREFIX = ['remote-runs'] as const;

export const REMOTE_RUN_CONTINUE_TITLE = 'Continue remote run';
export const REMOTE_RUN_CONTINUE_CONFIRM = 'Continue run';
export const REMOTE_RUN_CONTINUE_TIMEOUT_LABEL = 'Timeout (minutes)';
export const REMOTE_RUN_CONTINUE_TIMEOUT_INVALID =
  "Timeout (minutes) must be a positive number, or empty for the host's default.";

/** The body of the window, verbatim from M55 L5 „Okna”: `stopSignal = deadline` adds the first sentence. */
export function remoteRunContinueBody(stopSignal: 'deadline' | 'cancel' | undefined, host: string): string {
  const resume = `Continuing resumes it on ${host} from its last commit; work after that commit is redone.`;
  return stopSignal === 'deadline' ? `The run stopped at its time limit. ${resume}` : resume;
}

/** The toast after the route accepted the continuation (M55 L5 „Toasty kontynuacji”). */
export function remoteRunContinuedMessage(childRunId: string, host: string): string {
  return `Remote run ${shortRunId(childRunId)} continued on ${host}`;
}

/** The toast after a continuation the host did not confirm. */
export function remoteRunContinueUnconfirmedMessage(childRunId: string, host: string): string {
  return `Remote run ${shortRunId(childRunId)} sent to ${host}, but the host did not confirm it`;
}

/** The continuation toast, with „View” to the page of the child. */
export function toastRemoteRunContinued(child: RunStartedResponse, host: string): void {
  const message = child.unconfirmed
    ? remoteRunContinueUnconfirmedMessage(child.runId, host)
    : remoteRunContinuedMessage(child.runId, host);
  toast.success(message, { label: 'View', onClick: () => workspaceNavigation.assign(workspaceRunHref(child.runId)) });
}

function refusalMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * 2.1.149 (M55 L5 `odxso9ah` „Okna”, ui-views `workspace-runs` and
 * `workspace-run`) — the `remote-run-continue` window, opened by Continue on an
 * interrupted Remote Run. Payload `{ runId, stopSignal, hostLabel,
 * timeoutMinutes }`; the field „Timeout (minutes)” is prefilled with the
 * parent's limit, and an empty field leaves the host's default deadline (no
 * `timeoutMinutes` in the body). „Continue run” sends
 * `POST /api/workspace/runs/:runId/continue` and stays disabled until the route
 * answers. On success it invalidates `['remote-runs']`, `['workflow-runs']` and
 * (2.1.161, M55 `odxso9ah`) `['workspace-workflow-runs']`,
 * shows the continuation toast with „View” to the child's page (or the
 * unconfirmed one) and closes with the route's answer. A refusal shows the
 * route's `message` in the window, which stays open.
 */
export function RemoteRunContinue({ request, onClose }: ModalFormProps<'remote-run-continue'>) {
  const { runId, stopSignal, hostLabel, timeoutMinutes } = request.props;
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeoutText, setTimeoutText] = useState(timeoutMinutes !== undefined ? String(timeoutMinutes) : '');

  const confirm = async () => {
    if (busy) return;
    const limit = parseTimeoutMinutes(timeoutText);
    if (limit === null) {
      setError(REMOTE_RUN_CONTINUE_TIMEOUT_INVALID);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const child = await workspaceRunsApi.continue(runId, limit !== undefined ? { timeoutMinutes: limit } : {});
      void qc.invalidateQueries({ queryKey: [...REMOTE_RUNS_PREFIX] });
      void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
      void qc.invalidateQueries({ queryKey: [...WORKSPACE_WORKFLOW_RUNS_PREFIX] });
      toastRemoteRunContinued(child, hostLabel);
      onClose(child);
    } catch (err) {
      setError(refusalMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose(null);
      }}
      title={REMOTE_RUN_CONTINUE_TITLE}
      size="md"
      footer={
        <>
          <button
            type="button"
            data-remote-run-continue-dismiss
            disabled={busy}
            onClick={() => onClose(null)}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
          >
            Close
          </button>
          <button
            type="button"
            data-remote-run-continue-submit
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void confirm()}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              borderRadius: 4,
              fontWeight: 500,
              background: 'var(--c-accent)',
              color: '#fff',
              opacity: busy ? 0.6 : 1,
            }}
          >
            {REMOTE_RUN_CONTINUE_CONFIRM}
          </button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        Remote run <span className="font-mono">{runId}</span> on <span data-remote-run-continue-host>{hostLabel}</span>.
      </div>
      <div
        data-remote-run-continue-body={stopSignal === 'deadline' ? 'deadline' : 'other'}
        style={{ fontSize: 12.5, color: 'var(--c-ink)', marginBottom: 10 }}
      >
        {remoteRunContinueBody(stopSignal, hostLabel)}
      </div>
      <label className="flex items-center gap-2" style={{ fontSize: 13, color: 'var(--c-ink)' }}>
        <span>{REMOTE_RUN_CONTINUE_TIMEOUT_LABEL}</span>
        <input
          type="number"
          min={1}
          data-remote-run-continue-timeout
          value={timeoutText}
          placeholder="host default"
          disabled={busy}
          onChange={(e) => {
            setTimeoutText(e.target.value);
            setError(null);
          }}
          className="rounded px-2 py-1 font-mono"
          style={{ width: 120, fontSize: 12, border: '1px solid var(--c-hair)' }}
        />
      </label>
      {error && (
        <div
          data-remote-run-continue-error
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
