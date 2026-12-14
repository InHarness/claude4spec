import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import { workspaceRunsApi } from '../../lib/workspace-runs-api.js';
import { WORKFLOW_RUNS_LIST_PREFIX, WORKSPACE_WORKFLOW_RUNS_PREFIX } from '../../lib/workflow-runs-api.js';
import { toast } from '../events.js';
import type { ModalFormProps } from '../ModalHost.js';

/** The prefix of the `/workspace/runs` queries, invalidated after a cancel. */
const REMOTE_RUNS_PREFIX = ['remote-runs'] as const;

export const REMOTE_RUN_CANCEL_TITLE = 'Cancel remote run';
export const REMOTE_RUN_CANCEL_CONFIRM = 'Cancel run';
/** The toast after a cancel the route answered with the Remote Run still `running` (the grace period). */
export const REMOTE_RUN_STOP_REQUESTED = 'Stop requested — the run will finish within its grace period';
/** The toast after a cancel that ended the Remote Run at once. */
export const REMOTE_RUN_CANCELLED = 'Run cancelled';

/** The body of the window for a Remote Run that has not started its work (`queued`, `preparing`) — verbatim from the brief. */
export const REMOTE_RUN_CANCEL_PENDING_BODY = 'The run will be cancelled immediately.';
/**
 * The body of the window for a Remote Run in `running`, verbatim from the
 * brief: the first sentence is the body, the second the marked warning
 * (`data-remote-run-cancel-warning`) that cancelling again discards the work
 * in progress.
 */
export const REMOTE_RUN_CANCEL_RUNNING_BODY =
  'The run will stop within its grace period and keep the work of closed steps.';
export const REMOTE_RUN_CANCEL_RUNNING_WARNING = 'Cancelling it again before it stops discards the work in progress.';

function refusalMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * 2.1.124 (M55, ui-view `workspace-runs`) — the `remote-run-cancel` window,
 * opened by Cancel on a row of `/workspace/runs` in `queued`, `preparing` or
 * `running`. Payload `{ runId, state, hostLabel }`. „Cancel run” sends
 * `POST /api/workspace/runs/:runId/cancel` itself; on success it invalidates
 * `['remote-runs']`, `['workflow-runs']` and (2.1.161, M55 `odxso9ah`)
 * `['workspace-workflow-runs']`, tells with a toast that the stop
 * was requested (the Remote Run still `running`) or done, and answers the
 * window with the route's answer. A refusal is a toast with the route's
 * message and closes the window unanswered.
 */
export function RemoteRunCancel({ request, onClose }: ModalFormProps<'remote-run-cancel'>) {
  const { runId, state, hostLabel } = request.props;
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const running = state === 'running';

  const confirm = async () => {
    setBusy(true);
    try {
      const answer = await workspaceRunsApi.cancel(runId);
      void qc.invalidateQueries({ queryKey: [...REMOTE_RUNS_PREFIX] });
      void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
      void qc.invalidateQueries({ queryKey: [...WORKSPACE_WORKFLOW_RUNS_PREFIX] });
      if (answer.state === 'running') toast.success(REMOTE_RUN_STOP_REQUESTED);
      else toast.success(REMOTE_RUN_CANCELLED);
      onClose(answer);
    } catch (err) {
      toast.error(refusalMessage(err));
      onClose(null);
    }
  };

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose(null);
      }}
      title={REMOTE_RUN_CANCEL_TITLE}
      size="md"
      footer={
        <>
          <button
            type="button"
            data-remote-run-cancel-dismiss
            disabled={busy}
            onClick={() => onClose(null)}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, color: 'var(--c-muted)' }}
          >
            Keep running
          </button>
          <button
            type="button"
            data-remote-run-cancel-submit
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void confirm()}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              borderRadius: 4,
              fontWeight: 500,
              background: '#dc2626',
              color: '#fff',
              opacity: busy ? 0.6 : 1,
            }}
          >
            {REMOTE_RUN_CANCEL_CONFIRM}
          </button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        Remote run <span className="font-mono">{runId}</span> on <span data-remote-run-cancel-host>{hostLabel}</span>,
        state <span data-remote-run-cancel-state>{state}</span>.
      </div>
      {running ? (
        <div data-remote-run-cancel-body="running">
          <div style={{ fontSize: 12.5, color: 'var(--c-ink)', marginBottom: 8 }}>{REMOTE_RUN_CANCEL_RUNNING_BODY}</div>
          <div style={{ fontSize: 12.5, color: '#dc2626' }} data-remote-run-cancel-warning>
            {REMOTE_RUN_CANCEL_RUNNING_WARNING}
          </div>
        </div>
      ) : (
        <div data-remote-run-cancel-body="pending" style={{ fontSize: 12.5, color: 'var(--c-ink)' }}>
          {REMOTE_RUN_CANCEL_PENDING_BODY}
        </div>
      )}
    </Dialog>
  );
}
