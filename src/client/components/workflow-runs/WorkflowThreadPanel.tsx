/**
 * 2.1.114 (M66 — Workflow Runs, L5 `k4f5501k` „Sloty”) — the module's two
 * contributions to the `Overlay czatu` slot (M53 `9fg6yjcp`, `wraq0g4h`), for a
 * thread of kind `workflow`:
 *
 * - {@link WorkflowThreadPanel} — the panel body in place of the message list:
 *   the tree group → step → part with its status, round and the SHA of the
 *   step's commit; the run's workflow sub-threads (`threads[]` of the run
 *   detail) as clickable items at their step and part, opened as a
 *   conversation; the `waiting` question (reason and text) above an input field
 *   that is active only at `waiting` — the sent answer starts the run with
 *   `{ id, answer }` (`POST /api/workflow-runs`); „Resume” at `interrupted`
 *   (`{ id }`, same route); „Stop” at `running` (`POST /api/workflow-runs/:id/stop`).
 *   An answer, „Resume” and „Stop” invalidate the prefixes `['workflow-run']`
 *   and `['workflow-runs']` right after the route answers; a refusal is a toast
 *   with the route's (English) message.
 * - {@link WorkflowThreadRowDecoration} — next to the title of a workflow
 *   thread's row in the panel's thread list: the workflow's name, the input and
 *   the run's state.
 *
 * The run of a thread: the thread DTO carries no run data (dto `chat-thread`),
 * so the thread is matched to its run through the list of runs, whose row
 * carries the `threadId` the server found by `workflow_run_pin.runPath`
 * (`get-api-workflow-runs`); the detail is the query `['workflow-run', rootId,
 * path]` (`get-api-workflow-runs-id`), refreshed by the `file:changed` of the
 * run file. Sub-threads come from the detail's `threads[]` — no thread event is
 * mapped.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare } from 'lucide-react';
import type { ChatThread } from '../../../shared/entities.js';
import {
  isWorkflowGroup,
  type WorkflowRunDetail,
  type WorkflowRunDetailGroup,
  type WorkflowRunDetailStep,
  type WorkflowRunListRow,
  type WorkflowRunRoleThread,
  type WorkflowRunStartRequest,
} from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { useOptionalThreadListContext } from '../../chat/ThreadListContext.js';
import {
  WORKFLOW_RUN_DETAIL_PREFIX,
  WORKFLOW_RUNS_LIST_PREFIX,
  WORKFLOW_RUNS_ROOT_ID,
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
import { WORKFLOW_RUN_STATE_COLOR, WORKFLOW_RUN_STATE_LABEL, WORKFLOW_STEP_STATUS_COLOR, workflowWaitingReasonLabel } from './workflow-run-labels.js';

const short = (sha: string) => sha.slice(0, 7);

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

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUN_DETAIL_PREFIX] });
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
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
  const threads = detail.threads ?? [];
  const threadsAt = (stepId: string, partId?: string): WorkflowRunRoleThread[] =>
    threads.filter((t) => t.stepId === stepId && (partId === undefined ? !t.partId : t.partId === partId));
  // A sub-thread whose step (or part) is not in the tree is listed under it, never lost.
  const places = new Set<string>();
  for (const s of detail.steps.flatMap((n) => (isDetailGroup(n) ? n.steps : [n]))) {
    places.add(`${s.id}/`);
    for (const p of s.parts ?? []) places.add(`${s.id}/${p.id}`);
  }

  const tree = detail.steps.map((n) =>
    isDetailGroup(n) ? (
      <li key={n.id} data-workflow-thread-group={n.id}>
        <div className="text-[12px] font-semibold" style={{ color: 'var(--c-ink)' }}>
          <span className="font-mono">{n.id}</span>
          {n.title ? ` · ${n.title}` : ''}
        </div>
        <ul className="pl-3 mt-1 flex flex-col gap-1.5">
          {n.steps.map((s) => (
            <StepNode key={s.id} step={s} threadsAt={threadsAt} onOpen={openThread} />
          ))}
        </ul>
      </li>
    ) : (
      <StepNode key={n.id} step={n} threadsAt={threadsAt} onOpen={openThread} />
    ),
  );
  const unplaced = threads.filter((t) => !t.stepId || !places.has(`${t.stepId}/${t.partId ?? ''}`));

  return (
    <div data-workflow-thread-panel={detail.state} data-workflow-run-id={detail.id} className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-auto nice-scroll px-3 py-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span data-workflow-thread-workflow className="text-[12.5px] font-mono font-semibold" style={{ color: 'var(--c-ink)' }}>
            {detail.workflow}
          </span>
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
        <ul data-workflow-thread-tree className="mt-3 flex flex-col gap-2">
          {detail.steps.length === 0 ? (
            <li data-workflow-thread-no-steps className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
              No steps yet — the run has not planned them.
            </li>
          ) : (
            tree
          )}
        </ul>
        {unplaced.length > 0 && (
          <ul data-workflow-thread-other-threads className="mt-3 flex flex-col gap-0.5">
            {unplaced.map((t) => (
              <SubThreadItem key={t.threadId} thread={t} onOpen={openThread} />
            ))}
          </ul>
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

function isDetailGroup(node: WorkflowRunDetailGroup | WorkflowRunDetailStep): node is WorkflowRunDetailGroup {
  return isWorkflowGroup(node as never);
}

function StepNode({
  step,
  threadsAt,
  onOpen,
}: {
  step: WorkflowRunDetailStep;
  threadsAt: (stepId: string, partId?: string) => WorkflowRunRoleThread[];
  onOpen: (threadId: string) => void;
}) {
  const stepThreads = threadsAt(step.id);
  return (
    <li data-workflow-thread-step={step.id} data-status={step.status}>
      <div className="flex items-baseline gap-1.5 flex-wrap">
        <span className="text-[12px] font-mono font-semibold" style={{ color: 'var(--c-ink)' }}>
          {step.id}
        </span>
        {step.title && (
          <span className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
            {step.title}
          </span>
        )}
        <span data-step-status={step.status}>
          <Badge label={step.status} mono small foreground={WORKFLOW_STEP_STATUS_COLOR[step.status]} />
        </span>
        <span data-step-round className="text-[10.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
          round {step.round}
        </span>
        {step.commitSha && (
          <code data-step-commit={step.commitSha} className="text-[10.5px] font-mono" style={{ color: 'var(--c-ink)' }}>
            {short(step.commitSha)}
          </code>
        )}
      </div>
      {stepThreads.length > 0 && (
        <ul className="pl-3 flex flex-col gap-0.5">
          {stepThreads.map((t) => (
            <SubThreadItem key={t.threadId} thread={t} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {(step.parts ?? []).length > 0 && (
        <ul className="pl-3 mt-0.5 flex flex-col gap-0.5">
          {step.parts!.map((p) => {
            const partThreads = threadsAt(step.id, p.id);
            return (
              <li key={p.id} data-workflow-thread-part={p.id} data-status={p.status} className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
                <span className="font-mono">{p.id}</span> · {p.status}
                {partThreads.length > 0 && (
                  <ul className="pl-3 flex flex-col gap-0.5">
                    {partThreads.map((t) => (
                      <SubThreadItem key={t.threadId} thread={t} onOpen={onOpen} />
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** A workflow sub-thread: a click opens it in the overlay as a conversation (read-only, M53 `9fg6yjcp`). */
function SubThreadItem({ thread, onOpen }: { thread: WorkflowRunRoleThread; onOpen: (threadId: string) => void }) {
  return (
    <li data-workflow-thread-subthread={thread.threadId} data-role={thread.role} className="text-[11.5px]">
      <button
        type="button"
        onClick={() => onOpen(thread.threadId)}
        className="inline-flex items-center gap-1.5 hover:underline text-left"
        style={{ color: 'var(--c-accent)' }}
      >
        <MessageSquare size={11} />
        <span className="font-mono">{thread.role}</span>
        {thread.title ? <span style={{ color: 'var(--c-ink)' }}>{thread.title}</span> : null}
      </button>
    </li>
  );
}

/** The decoration of a workflow thread's row in the panel's thread list (M66 `k4f5501k`): workflow, input and state. */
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
      <span data-workflow-thread-row-workflow>{row.workflow}</span>
      <span data-workflow-thread-row-input className="truncate" title={workflowInputLabel(row.input)}>
        {row.input.kind} {row.input.path}
      </span>
      <span data-workflow-thread-row-state={row.state} style={{ color: WORKFLOW_RUN_STATE_COLOR[row.state], fontWeight: 600 }}>
        {WORKFLOW_RUN_STATE_LABEL[row.state]}
      </span>
    </span>
  );
}
