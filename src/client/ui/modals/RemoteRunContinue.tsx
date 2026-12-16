import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog } from '../../host-ui-kit/overlay/Dialog.js';
import { workspaceRunsApi, type RemoteRunContinuation } from '../../lib/workspace-runs-api.js';
import { WORKFLOW_RUNS_LIST_PREFIX, WORKSPACE_WORKFLOW_RUNS_PREFIX } from '../../lib/workflow-runs-api.js';
import { RUNNER_HOSTS_QUERY_KEY, connectedRunnerHosts, runnerHostName, runnerHostsApi } from '../../lib/runner-hosts.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { parseTimeoutMinutes } from '../../components/workflow-runs/WorkflowRunPlace.js';
import type { RunStartedResponse } from '../../../shared/runs.js';
import { toast } from '../events.js';
import type { ModalFormProps } from '../ModalHost.js';

/** The prefix of the `/workspace/runs` queries, invalidated after a continuation. */
const REMOTE_RUNS_PREFIX = ['remote-runs'] as const;

export const REMOTE_RUN_CONTINUE_TITLE = 'Continue remote run';
export const REMOTE_RUN_ANSWER_TITLE = 'Answer remote run';
export const REMOTE_RUN_CONTINUE_CONFIRM = 'Continue run';
/** 2.1.193 (M55 L5 „Okna”): the button at `runState = waiting`. */
export const REMOTE_RUN_ANSWER_CONFIRM = 'Send answer';
export const REMOTE_RUN_CONTINUE_TIMEOUT_LABEL = 'Timeout (minutes)';
export const REMOTE_RUN_CONTINUE_HOST_LABEL = 'Host';
export const REMOTE_RUN_ANSWER_LABEL = 'Answer';
export const REMOTE_RUN_CONTINUE_TIMEOUT_INVALID =
  "Timeout (minutes) must be a positive number, or empty for the host's default.";

/** The body of the window, verbatim from M55 L5 „Okna”: `stopSignal = deadline` adds the first sentence. */
export function remoteRunContinueBody(stopSignal: 'deadline' | 'cancel' | undefined, host: string): string {
  const resume = `Continuing resumes it on ${host} from its last commit; work after that commit is redone.`;
  return stopSignal === 'deadline' ? `The run stopped at its time limit. ${resume}` : resume;
}

/** 2.1.193 — the body of the window at `runState = waiting`, verbatim from M55 L5 „Okna”. */
export function remoteRunAnswerBody(host: string): string {
  return `Your answer resumes the run on ${host} from its last commit.`;
}

/** The toast after the route accepted the continuation (M55 L5 „Toasty kontynuacji”). */
export function remoteRunContinuedMessage(childRunId: string, host: string): string {
  return `Remote run ${shortRunId(childRunId)} continued on ${host}`;
}

/** The toast after a continuation the host did not confirm. */
export function remoteRunContinueUnconfirmedMessage(childRunId: string, host: string): string {
  return `Remote run ${shortRunId(childRunId)} sent to ${host}, but the host did not confirm it`;
}

/** 2.1.193: „{host}” of the continuation toasts comes from the route's answer. */
export function startedHostLabel(child: RunStartedResponse): string {
  return child.host.name ?? child.host.id;
}

/** The continuation toast, with „View” to the page of the child. */
export function toastRemoteRunContinued(child: RunStartedResponse, host: string = startedHostLabel(child)): void {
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
 * `workspace-run`) — the `remote-run-continue` window. 2.1.193: opened by
 * Continue at `handoff.runState = interrupted` or by „Answer…” at
 * `handoff.runState = waiting`. Payload `{ runId, projectId, runState, summary,
 * stopSignal, parentHostId, parentHostLabel, timeoutMinutes }`.
 *
 *  - „Timeout (minutes)” is prefilled with the parent's limit; empty leaves the
 *    host's default deadline (no `timeoutMinutes` in the body).
 *  - „Host” lists the `connected` hosts of `['runner-hosts']`, named by
 *    `label`, else `binding.hostName`, with the parent's host preselected. The
 *    window does not filter by the continuation capability (the host response
 *    carries no `capabilities`), so a host without `run-continuation` is the
 *    route's `RUN_HOST_WITHOUT_CONTINUATION`. The chosen host goes as `host`,
 *    and „{host}” in the body is the host chosen in the field.
 *  - At `waiting` the window shows the run's question (`summary`) and the
 *    required field „Answer”, sent as `instruction`.
 *
 * „Continue run” („Send answer” at `waiting`) sends `POST /api/runs` of the
 * row's project with `fromRunId` and stays disabled until the route answers —
 * and at `waiting` while „Answer” is empty. On success it invalidates
 * `['remote-runs']`, `['workflow-runs']` and `['workspace-workflow-runs']`,
 * shows the continuation toast with „View” to the child's page (the host from
 * the route's answer) and closes with the route's answer. A refusal shows the
 * route's `message` in the window, which stays open.
 */
export function RemoteRunContinue({ request, onClose }: ModalFormProps<'remote-run-continue'>) {
  const { runId, projectId, runState, summary, stopSignal, parentHostId, parentHostLabel, timeoutMinutes } = request.props;
  const waiting = runState === 'waiting';
  const qc = useQueryClient();
  const hostsQuery = useQuery({ queryKey: RUNNER_HOSTS_QUERY_KEY, queryFn: () => runnerHostsApi.list() });
  const hosts = connectedRunnerHosts(hostsQuery.data);
  const parentRecord = hosts.find((h) => h.binding?.hostId === parentHostId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timeoutText, setTimeoutText] = useState(timeoutMinutes !== undefined ? String(timeoutMinutes) : '');
  const [answer, setAnswer] = useState('');
  /** The host chosen in the field; `null` — not touched: the parent's host. */
  const [chosenHost, setChosenHost] = useState<string | null>(null);
  const selectedHostId = chosenHost ?? parentRecord?.id ?? '';
  const selectedRecord = hosts.find((h) => h.id === selectedHostId);
  const hostLabel = selectedRecord ? runnerHostName(selectedRecord) : parentHostLabel;
  const answerMissing = waiting && answer.trim() === '';

  const confirm = async () => {
    if (busy || answerMissing) return;
    const limit = parseTimeoutMinutes(timeoutText);
    if (limit === null) {
      setError(REMOTE_RUN_CONTINUE_TIMEOUT_INVALID);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body: RemoteRunContinuation = {
        fromRunId: runId,
        ...(waiting ? { instruction: answer } : {}),
        ...(selectedHostId !== '' ? { host: selectedHostId } : {}),
        ...(limit !== undefined ? { timeoutMinutes: limit } : {}),
      };
      const child = await workspaceRunsApi.continue(projectId, body);
      void qc.invalidateQueries({ queryKey: [...REMOTE_RUNS_PREFIX] });
      void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
      void qc.invalidateQueries({ queryKey: [...WORKSPACE_WORKFLOW_RUNS_PREFIX] });
      toastRemoteRunContinued(child);
      onClose(child);
    } catch (err) {
      setError(refusalMessage(err));
      setBusy(false);
    }
  };

  const fieldStyle = { fontSize: 12, border: '1px solid var(--c-hair)' } as const;

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose(null);
      }}
      title={waiting ? REMOTE_RUN_ANSWER_TITLE : REMOTE_RUN_CONTINUE_TITLE}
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
            disabled={busy || answerMissing}
            aria-busy={busy || undefined}
            onClick={() => void confirm()}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              borderRadius: 4,
              fontWeight: 500,
              background: 'var(--c-accent)',
              color: '#fff',
              opacity: busy || answerMissing ? 0.6 : 1,
            }}
          >
            {waiting ? REMOTE_RUN_ANSWER_CONFIRM : REMOTE_RUN_CONTINUE_CONFIRM}
          </button>
        </>
      }
    >
      <div style={{ fontSize: 12.5, color: 'var(--c-muted)', marginBottom: 8 }}>
        Remote run <span className="font-mono">{runId}</span> on <span data-remote-run-continue-host>{hostLabel}</span>.
      </div>
      {waiting && summary && (
        <div
          data-remote-run-continue-question
          className="whitespace-pre-wrap break-words"
          style={{ fontSize: 12.5, color: 'var(--c-ink)', marginBottom: 10 }}
        >
          {summary}
        </div>
      )}
      <div
        data-remote-run-continue-body={waiting ? 'waiting' : stopSignal === 'deadline' ? 'deadline' : 'other'}
        style={{ fontSize: 12.5, color: 'var(--c-ink)', marginBottom: 10 }}
      >
        {waiting ? remoteRunAnswerBody(hostLabel) : remoteRunContinueBody(stopSignal, hostLabel)}
      </div>
      {waiting && (
        <label className="flex flex-col gap-1" style={{ fontSize: 13, color: 'var(--c-ink)', marginBottom: 10 }}>
          <span>{REMOTE_RUN_ANSWER_LABEL}</span>
          <textarea
            data-remote-run-continue-answer
            required
            rows={4}
            value={answer}
            disabled={busy}
            onChange={(e) => {
              setAnswer(e.target.value);
              setError(null);
            }}
            className="rounded px-2 py-1"
            style={{ ...fieldStyle, width: '100%' }}
          />
        </label>
      )}
      <label className="flex items-center gap-2" style={{ fontSize: 13, color: 'var(--c-ink)', marginBottom: 8 }}>
        <span>{REMOTE_RUN_CONTINUE_HOST_LABEL}</span>
        <select
          data-remote-run-continue-host-select
          value={selectedHostId}
          disabled={busy}
          onChange={(e) => {
            setChosenHost(e.target.value);
            setError(null);
          }}
          className="rounded px-2 py-1 font-mono"
          style={fieldStyle}
        >
          {parentRecord === undefined && <option value="">{parentHostLabel}</option>}
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>
              {runnerHostName(h)}
            </option>
          ))}
        </select>
      </label>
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
          style={{ width: 120, ...fieldStyle }}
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
