/**
 * 2.1.114 (M66 — Workflow Runs, L5 `k4f5501k` „Sloty”) — the module's two
 * contributions to the `Overlay czatu` slot (M53 `9fg6yjcp`, `wraq0g4h`), for a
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
 * - {@link WorkflowThreadRowDecoration} — next to the title of a workflow
 *   thread's row in the panel's thread list: the Workflow project's name, the
 *   input, the run's state and the `Draft` marker of a draft run.
 * - {@link WorkflowThreadRowStatusIcon} — part of the row decoration: the run's
 *   state overrides the status icon at the start of the row (M53 „Dekoracja
 *   wiersza”), since `isLive` of a workflow thread is always false.
 *
 * The run of a thread: the thread DTO carries no run data (dto `chat-thread`),
 * so the thread is matched to its run through the list of runs, whose row
 * carries the `threadId` the server found by `workflow_run_pin.runPath`
 * (`get-api-workflow-runs`); the detail is the query `['workflow-run', rootId,
 * path]` (`get-api-workflow-runs-id`), refreshed by the `file:changed` of the
 * run file. Sub-threads come from the detail's `threads[]` — no thread event is
 * mapped.
 */
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatThread } from '../../../shared/entities.js';
import type { WorkflowRunDetail, WorkflowRunListRow, WorkflowRunStartRequest } from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { useOptionalThreadListContext } from '../../chat/ThreadListContext.js';
import {
  WORKFLOW_RUN_DETAIL_PREFIX,
  WORKFLOW_RUNS_LIST_PREFIX,
  WORKFLOW_RUNS_ROOT_ID,
  WORKSPACE_WORKFLOW_RUNS_PREFIX,
  workflowRunFilePath,
  workflowRunQueryKey,
  workflowRunRowOfThread,
  workflowRunsApi,
} from '../../lib/workflow-runs-api.js';
import { toast } from '../../ui/events.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { WorkflowRunStateBadge, useWorkflowRunsList, workflowInputLabel, workflowRunsPollInterval } from './WorkflowRunsList.js';
import { workflowStartRefusalMessage } from './WorkflowRunPage.js';
import { WORKFLOW_RUN_STATE_COLOR, WORKFLOW_RUN_STATE_LABEL, workflowWaitingReasonLabel } from './workflow-run-labels.js';
import { WorkflowInstanceTree } from './WorkflowInstanceTree.js';
import { ThreadStatusIcon } from '../../chat/ThreadStatusIcon.js';

/**
 * Opens a thread in the agent panel: the chat overlay shows it and opens. A
 * workflow thread just founded by a local start is not on the panel's thread
 * list yet, so the list is re-read first (M66 L5 `Stan`: the start invalidates
 * the panel's thread list right after the route answers with `threadId`).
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

function WorkflowRunPanelBody({ detail }: { detail: WorkflowRunDetail }) {
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState('');
  const openThread = useOpenThreadInAgentPanel();

  // M66 `k4f5501k` „Stan”: the answer, „Resume” and „Stop” invalidate the three prefixes right after the route answers.
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUN_DETAIL_PREFIX] });
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
    void qc.invalidateQueries({ queryKey: [...WORKSPACE_WORKFLOW_RUNS_PREFIX] });
  };

  async function call(action: () => Promise<unknown>): Promise<boolean> {
    if (sending) return false;
    setSending(true);
    try {
      await action();
      return true;
    } catch (err) {
      toast.error(workflowStartRefusalMessage(err));
      return false;
    } finally {
      setSending(false);
      invalidate();
    }
  }

  const start = (body: WorkflowRunStartRequest) => call(() => workflowRunsApi.start(body));
  const stop = () => call(() => workflowRunsApi.stop(detail.id));

  async function sendAnswer() {
    const text = answer.trim();
    if (!text || detail.state !== 'waiting') return;
    if (await start({ id: detail.id, answer: text })) setAnswer('');
  }

  const waiting = detail.state === 'waiting' ? detail.waiting : null;

  return (
    <div data-workflow-thread-panel={detail.state} data-workflow-run-id={detail.id} className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-auto nice-scroll px-3 py-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span data-workflow-thread-workflow className="text-[12.5px] font-mono font-semibold" style={{ color: 'var(--c-ink)' }}>
            {detail.workflowProject}
          </span>
          {detail.draft && (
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
        {detail.state === 'done' && (
          <div data-workflow-thread-done className="mt-2 text-[12px]" style={{ color: 'var(--c-muted)' }}>
            Workflow run done{detail.report ? ` — ${detail.report.summary}` : '.'}
          </div>
        )}
        <div data-workflow-thread-tree className="mt-3">
          <WorkflowInstanceTree detail={detail} onOpenThread={openThread} dense />
        </div>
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

/**
 * The status icon at the start of a workflow thread's row (M66 `k4f5501k`): the
 * run's state overrides the shell's icon — `running` → the spinner, `waiting` →
 * the cloud with a question mark; `done`, `interrupted` and a thread whose run
 * is not in the list keep the shell's icon (by `hasUnread`).
 */
export function WorkflowThreadRowStatusIcon({ thread, shellIcon }: { thread: ChatThread; shellIcon: ReactNode }) {
  const { row } = useRunOfThread(thread.id);
  if (row?.state === 'running') return <ThreadStatusIcon status="working" />;
  if (row?.state === 'waiting') return <ThreadStatusIcon status="needs-input" />;
  return <>{shellIcon}</>;
}

/** The decoration of a workflow thread's row in the panel's thread list (M66 `k4f5501k`): Workflow project, input, state and `Draft`. */
export function WorkflowThreadRowDecoration({ thread }: { thread: ChatThread }) {
  const { row } = useRunOfThread(thread.id);
  if (!row) return null;
  return (
    <span
      data-workflow-thread-row={row.id}
      data-state={row.state}
      className="inline-flex items-center gap-1.5 min-w-0 text-[10.5px] font-mono shrink-0"
      style={{ color: 'var(--c-muted)' }}
    >
      <span data-workflow-thread-row-workflow>{row.workflowProject}</span>
      {row.draft && <span data-workflow-thread-row-draft style={{ color: 'var(--c-yellow-ink)' }}>Draft</span>}
      <span data-workflow-thread-row-input className="truncate" title={workflowInputLabel(row.input)}>
        {row.input.kind} {row.input.path}
      </span>
      <span data-workflow-thread-row-state={row.state} style={{ color: WORKFLOW_RUN_STATE_COLOR[row.state], fontWeight: 600 }}>
        {WORKFLOW_RUN_STATE_LABEL[row.state]}
      </span>
    </span>
  );
}
