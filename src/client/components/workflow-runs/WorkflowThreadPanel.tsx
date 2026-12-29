/**
 * 2.1.114 (M66 — Workflow Runs, L5 `k4f5501k` „Sloty”) — the module's
 * contribution to the `Overlay czatu` slot (M53 `9fg6yjcp`, `wraq0g4h`), for a
 * thread of kind `workflow`:
 *
 * - {@link WorkflowThreadPanel} — the panel body in place of the message list:
 *   2.1.129 — the tree of node instances by their paths through the
 *   containers ({@link WorkflowInstanceTree}: `forEach` and `loop` as
 *   expandable groups, iterations and passes as their elements, the state of
 *   each instance, the pass number at a `loop` and the commit SHA at a
 *   `commit` node instance); the run's workflow sub-threads (`threads[]` of
 *   the run detail) as clickable items at their instance (`path` of the pin),
 *   opened as a conversation; the `waiting` question (reason and text) above an input field
 *   that is active only at `waiting` — the sent answer starts the run with
 *   `{ id, answer }` (`POST /api/workflow-runs`); „Resume” at `interrupted`
 *   (`{ id }`, same route); „Stop” at `running` (`POST /api/workflow-runs/:id/stop`).
 *   An answer, „Resume” and „Stop” invalidate the prefixes `['workflow-run']`,
 *   `['workflow-runs']` and (2.1.161) `['workspace-workflow-runs']` right after
 *   the route answers; a refusal is a toast
 *   with the route's (English) message.
 *
 * 2.2.43 (M66 L5 „Sloty”, `ewp8o2w6`): a refusal `WORKFLOW_RUNNING` of the
 * answer or of „Resume” is a toast with the action „Queue”, which repeats the
 * same request with `queue: true`; at `deferred` the panel shows „Queued” and
 * the action „Cancel” in place of „Stop” (the same stop route). „Queue” and
 * „Cancel” invalidate the same three prefixes right after the route answers.
 *
 * 2.2.8: the row decoration of a workflow thread (and its spinner and cloud
 * status icons) is gone — the thread list holds only `agent` threads.
 *
 * The run of a thread: the thread DTO carries no run data (dto `chat-thread`),
 * so the thread is matched to its run through the list of runs, whose row
 * carries the `threadId` the server found by `workflow_run_pin.runPath`
 * (`get-api-workflow-runs`); the detail is the query `['workflow-run', rootId,
 * path]` (`get-api-workflow-runs-id`), refreshed by the `file:changed` of the
 * run file. Sub-threads come from the detail's `threads[]` — no thread event is
 * mapped.
 */
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatThread } from '../../../shared/entities.js';
import type {
  WorkflowRunDetail,
  WorkflowRunListRow,
  WorkflowRunQueuedDetail,
  WorkflowRunStartRequest,
} from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { useOptionalThreadListContext } from '../../chat/ThreadListContext.js';
import {
  QUEUE_ACTION_LABEL,
  WORKFLOW_RUNS_ROOT_ID,
  invalidateWorkflowRunQueries,
  isWorkflowRunQueuedDetail,
  isWorkflowRunningRefusal,
  queuedWorkflowRunStart,
  useWorkflowRunsList,
  workflowRunsPollInterval,
  workflowRunFilePath,
  workflowRunQueryKey,
  workflowRunRowOfThread,
  workflowRunsApi,
} from '../../lib/workflow-runs-api.js';
import { toast } from '../../ui/events.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { WorkflowRunStateBadge, workflowInputLabel } from './WorkflowRunsList.js';
import { workflowRunQueueLine, workflowStartRefusalMessage } from './WorkflowRunPage.js';
import { CANCEL_QUEUED_RUN_LABEL, CANCELLING_QUEUED_RUN_LABEL } from './WorkspaceWorkflowRunsTab.js';
import { workflowWaitingReasonLabel } from './workflow-run-labels.js';
import { WorkflowInstanceTree } from './WorkflowInstanceTree.js';
import { releaseKeyboardAfterSend } from '../../lib/touch-keyboard.js';

/**
 * Opens a thread in the agent panel: the chat overlay shows it and opens.
 * `refreshList` re-reads the panel's thread list first. 2.2.8 (M66 L5 `Stan`):
 * a local start does not ask for it — it invalidates only `['workflow-runs']`
 * and `['workspace-workflow-runs']`, as the list holds only agent threads.
 */
export function useOpenThreadInAgentPanel(): (threadId: string, opts?: { refreshList?: boolean }) => void {
  const threadList = useOptionalThreadListContext();
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  return (threadId, opts) => {
    if (opts?.refreshList) void threadList?.refresh();
    setChatThreadId(threadId);
    setChatOpen(true);
  };
}

/** The run of a workflow thread, from the shared list query; `null` while it loads or when no row carries the thread. */
function useRunOfThread(threadId: string): { row: WorkflowRunListRow | null; pending: boolean; error: unknown } {
  const list = useWorkflowRunsList();
  return {
    row: workflowRunRowOfThread(list.data?.data, threadId),
    pending: list.isPending,
    error: list.isError ? list.error : null,
  };
}

/** The panel body of a workflow thread (M66 `k4f5501k`, slot `Overlay czatu`). */
export function WorkflowThreadPanel({ thread }: { thread: ChatThread }) {
  const run = useRunOfThread(thread.id);
  const id = run.row?.id ?? null;
  const detail = useQuery({
    queryKey: workflowRunQueryKey(WORKFLOW_RUNS_ROOT_ID, workflowRunFilePath(id ?? '')),
    queryFn: () => workflowRunsApi.get(id!),
    enabled: id != null,
    refetchInterval: (query) => workflowRunsPollInterval(query.state.data),
    retry: false,
  });

  if (run.pending || (id != null && detail.isPending)) {
    return (
      <div data-workflow-thread-panel="loading" className="px-3 py-3">
        <LoadingState lines={5} height={12} />
      </div>
    );
  }
  if (run.error || detail.isError) {
    const err = run.error ?? detail.error;
    return (
      <div data-workflow-thread-panel="error" className="px-3 py-3 text-[12.5px]" style={{ color: 'var(--c-muted)' }}>
        Could not read the workflow run: {workflowStartRefusalMessage(err)}
      </div>
    );
  }
  if (id == null || !detail.data) {
    return (
      <div data-workflow-thread-panel="no-run" className="px-3 py-3 text-[12.5px]" style={{ color: 'var(--c-muted)' }}>
        No workflow run of this thread on this machine.
      </div>
    );
  }
  return <WorkflowRunPanelBody detail={detail.data} />;
}

function WorkflowRunPanelBody({ detail }: { detail: WorkflowRunDetail | WorkflowRunQueuedDetail }) {
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const [answer, setAnswer] = useState('');
  const openThread = useOpenThreadInAgentPanel();
  const panelRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);

  // M66 `k4f5501k` „Stan”: the answer, „Resume” and „Stop” invalidate the three prefixes right after the route answers.
  const invalidate = () => invalidateWorkflowRunQueries(qc);

  /**
   * Runs one action; a refusal is a toast with the route's message. `onRunning`:
   * the toast action „Queue” of a `WORKFLOW_RUNNING` refusal.
   */
  async function call(action: () => Promise<unknown>, onRunning?: () => void): Promise<boolean> {
    if (busy.current) return false;
    busy.current = true;
    setSending(true);
    try {
      await action();
      return true;
    } catch (err) {
      if (onRunning && isWorkflowRunningRefusal(err)) {
        toast.error(workflowStartRefusalMessage(err), { label: QUEUE_ACTION_LABEL, onClick: onRunning });
      } else {
        toast.error(workflowStartRefusalMessage(err));
      }
      return false;
    } finally {
      busy.current = false;
      setSending(false);
      invalidate();
    }
  }

  /**
   * A start from the panel (the answer or „Resume”). A `WORKFLOW_RUNNING`
   * refusal offers „Queue”: the same request with `queue: true`; `onDone` runs
   * after the request — or its queued repeat — is accepted.
   */
  async function start(body: WorkflowRunStartRequest, onDone?: () => void): Promise<boolean> {
    const queue = body.queue
      ? undefined
      : () => {
          void start(queuedWorkflowRunStart(body), onDone);
        };
    const ok = await call(() => workflowRunsApi.start(body), queue);
    if (ok) onDone?.();
    return ok;
  }
  const stop = () => call(() => workflowRunsApi.stop(detail.id));

  async function sendAnswer() {
    const text = answer.trim();
    if (!text || detail.state !== 'waiting') return;
    // M50 `8aa780te` „Wysłanie”: the field is disabled while the answer goes out, so on a
    // touch screen the keyboard goes down as the send starts; focus stays in the panel.
    releaseKeyboardAfterSend(answerRef.current, panelRef.current);
    await start({ id: detail.id, answer: text }, () => setAnswer(''));
  }

  const fileless = isWorkflowRunQueuedDetail(detail);
  const run = fileless ? null : detail;
  const waiting = run && run.state === 'waiting' ? run.waiting : null;
  const queueLine = workflowRunQueueLine(detail);

  return (
    <div ref={panelRef} data-workflow-thread-panel={detail.state} data-workflow-run-id={detail.id} className="flex-1 flex flex-col min-h-0 focus:outline-none">
      <div className="flex-1 overflow-auto nice-scroll px-3 py-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span data-workflow-thread-workflow className="text-[12.5px] font-mono font-semibold" style={{ color: 'var(--c-ink)' }}>
            {detail.workflowProject}
          </span>
          {run?.draft && (
            <span data-workflow-thread-draft>
              <Badge label="Draft" mono small foreground="var(--c-yellow-ink)" />
            </span>
          )}
          <span data-workflow-thread-input className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
            {workflowInputLabel(detail.input)}
          </span>
          <WorkflowRunStateBadge state={detail.state} />
          <span className="flex-1" />
          {detail.state === 'running' && (
            <span data-workflow-thread-stop>
              <ActionButton label={sending ? 'Stopping…' : 'Stop'} disabled={sending} onClick={() => void stop()} />
            </span>
          )}
          {detail.state === 'deferred' && (
            <span data-workflow-thread-cancel>
              <ActionButton
                label={sending ? CANCELLING_QUEUED_RUN_LABEL : CANCEL_QUEUED_RUN_LABEL}
                disabled={sending}
                onClick={() => void stop()}
              />
            </span>
          )}
          {detail.state === 'interrupted' && (
            <span data-workflow-thread-resume>
              <ActionButton
                label={sending ? 'Resuming…' : 'Resume'}
                variant="primary"
                disabled={sending}
                onClick={() => void start({ id: detail.id })}
              />
            </span>
          )}
        </div>
        {queueLine && (
          <div
            data-workflow-thread-queue={detail.state}
            data-workflow-thread-queue-exit={detail.queueExit?.exit}
            className="mt-2 text-[12px] font-mono"
            style={{ color: 'var(--c-muted)' }}
          >
            {queueLine}
          </div>
        )}
        {run?.state === 'done' && (
          <div data-workflow-thread-done className="mt-2 text-[12px]" style={{ color: 'var(--c-muted)' }}>
            Workflow run done{run.report ? ` — ${run.report.summary}` : '.'}
          </div>
        )}
        {run && (
          <div data-workflow-thread-tree className="mt-3">
            <WorkflowInstanceTree detail={run} onOpenThread={openThread} dense />
          </div>
        )}
      </div>
      <div className="p-2.5" style={{ borderTop: '1px solid var(--c-hair)' }}>
        {waiting && (
          <div data-workflow-thread-waiting={waiting.reason} className="mb-2 text-[12.5px]" style={{ color: 'var(--c-ink)' }}>
            <div data-workflow-thread-waiting-reason className="font-medium">
              Waiting for you — {workflowWaitingReasonLabel(waiting.reason)}
            </div>
            <div data-workflow-thread-waiting-question className="mt-1" style={{ whiteSpace: 'pre-wrap' }}>
              {waiting.question}
            </div>
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={answerRef}
            data-workflow-thread-answer
            value={answer}
            disabled={!waiting || sending}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendAnswer();
              }
            }}
            rows={2}
            placeholder={waiting ? 'Answer the run…' : 'The run asks nothing now.'}
            className="flex-1 resize-none rounded-md px-2 py-1.5 text-[12.5px]"
            style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
          />
          <span data-workflow-thread-answer-send>
            <ActionButton
              label={sending && waiting ? 'Sending…' : 'Send'}
              variant="primary"
              disabled={!waiting || sending || answer.trim() === ''}
              onClick={() => void sendAnswer()}
            />
          </span>
        </div>
      </div>
    </div>
  );
}

