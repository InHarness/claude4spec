/**
 * 2.1.113 (M66 — Workflow Runs, L5 `k4f5501k`) — the Workflow run page
 * (`ui-view` `workflow-run-page`, url `/workflow-runs/:id`, a project route
 * registered directly; `id` = the file name without `.json`).
 *
 * 2.1.114: the page is the run's report. 2.1.129: the tree of node instances
 * by their paths through the containers ({@link WorkflowInstanceTree}:
 * `forEach` and `loop` as expandable groups, iterations and passes as their
 * elements), at each instance its status, the pass number at a `loop` and the
 * commit SHA at a `commit` node; above the tree the decision log, the reason
 * the run ended with and the run's report. "Open thread" stands when the detail carries `threadId`
 * (the run has a workflow thread on this machine) and opens that thread in the
 * agent panel; "Resume" stands at `interrupted`. No live progress, no list of
 * sub-threads and no answer field: all of that is in the workflow thread
 * (`WorkflowThreadPanel`).
 *
 * States (the derived `state` of the detail):
 *  - `running` — the loop holds the lock for this run; the view shows the
 *    state at the moment of reading and "Resume" is inactive;
 *  - `waiting` — the reason and the question; the answer goes from the input
 *    field of the workflow thread;
 *  - `interrupted` — not done, no `waiting`, no loop (a restart, a stop):
 *    "Resume" (`{ id }`);
 *  - `done` — the commit range of the run and its report.
 *
 * A refused resume is a toast with the route's own (English) message.
 *
 * 2.2.43 (M66 L5 „Sloty”, `hh5isgym`, `5mi1wft5`):
 *  - `deferred` — the run waits in the repository's start queue: the page
 *    shows „Queued · {ahead} ahead” and „Resume” is inactive;
 *  - a run with a queue trace shows the refusal's code and message, or
 *    „Cancelled” (`not-started`);
 *  - a new start in `deferred` or `not-started` has no file: the detail is
 *    only its header ({@link isWorkflowRunQueuedDetail}), so the page has no
 *    instance tree, no decisions and no report;
 *  - a resume refused with `WORKFLOW_RUNNING` is a toast with the action
 *    „Queue”, which repeats the request with `queue: true`.
 */
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, MessageSquare, Workflow } from 'lucide-react';
import type {
  WorkflowRunDetail,
  WorkflowRunQueueExitTrace,
  WorkflowRunQueuePosition,
  WorkflowRunQueuedDetail,
  WorkflowRunReportView,
  WorkflowRunStartRequest,
  WorkflowRunState,
} from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { useOptionalThreadListContext } from '../../chat/ThreadListContext.js';
import { ApiError } from '../../lib/api-core.js';
import {
  QUEUE_ACTION_LABEL,
  WORKFLOW_RUNS_ROOT_ID,
  invalidateWorkflowRunQueries,
  isWorkflowRunQueuedDetail,
  isWorkflowRunningRefusal,
  queuedWorkflowRunStart,
  workflowRunFilePath,
  workflowRunQueryKey,
  workflowRunsApi,
  workflowRunsPollInterval,
} from '../../lib/workflow-runs-api.js';
import { toast } from '../../ui/events.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { WorkflowRunStateBadge, workflowInputLabel } from './WorkflowRunsList.js';
import { workflowWaitingReasonLabel } from './workflow-run-labels.js';
import { WorkflowInstanceTree } from './WorkflowInstanceTree.js';
import { queuedAheadLabel, workflowRunQueueExitTooltip } from './WorkspaceWorkflowRunsTab.js';

/** The message a refused start shows in its toast: the route's own words. */
export function workflowStartRefusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/**
 * 2.2.43 (M66 L5 „Sloty”, `hh5isgym`, `5mi1wft5`): the queue line of a local
 * run — „Queued · {ahead} ahead” for a `deferred` run with its position;
 * with a trace, the trace's words by the same rule as the lists
 * ({@link workflowRunQueueExitTooltip}); `null` otherwise.
 */
export function workflowRunQueueLine(run: {
  state?: WorkflowRunState | string;
  queuePosition?: WorkflowRunQueuePosition;
  queueExit?: WorkflowRunQueueExitTrace;
}): string | null {
  if (run.state === 'deferred' && run.queuePosition) return queuedAheadLabel(run.queuePosition.ahead);
  return workflowRunQueueExitTooltip(run.state, run.queueExit) ?? null;
}

/**
 * The commit range of a run: from its `baseSha` to the commit of the last
 * `commit` node instance that ended with one (instances in the order the file
 * recorded them).
 */
export function workflowRunCommitRange(detail: WorkflowRunDetail): { from: string; to: string | null } {
  const shas = Object.values(detail.nodes ?? {})
    .map((s) => s.commitSha)
    .filter((s): s is string => !!s);
  return { from: detail.baseSha, to: shas[shas.length - 1] ?? null };
}

const short = (sha: string) => sha.slice(0, 7);

/** Opens a workflow thread in the agent panel: the chat overlay shows it and opens. */
export function useOpenWorkflowThread(): (threadId: string) => void {
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  return (threadId) => {
    setChatThreadId(threadId);
    setChatOpen(true);
  };
}

/**
 * "Resume" of an `interrupted` run from the report (`POST /api/workflow-runs`
 * with `{ id }`): invalidates `['workflow-run']`, `['workflow-runs']` and
 * (2.1.161) `['workspace-workflow-runs']` right after the route answers, and re-reads the agent panel's thread list (a resume
 * may found the run's workflow thread anew); a refusal is a toast with the
 * route's (English) message. 2.2.43 (M66 L5 „Sloty”): a refusal
 * `WORKFLOW_RUNNING` carries the toast action „Queue”, which repeats the
 * request with `queue: true` (and invalidates the same prefixes).
 */
export function useResumeWorkflowRun(): { resume: (id: string) => Promise<void>; resuming: string | null } {
  const qc = useQueryClient();
  const threadList = useOptionalThreadListContext();
  const [resuming, setResuming] = useState<string | null>(null);
  const busy = useRef(false);
  async function send(body: Extract<WorkflowRunStartRequest, { id: string }>) {
    if (busy.current) return;
    busy.current = true;
    setResuming(body.id);
    try {
      await workflowRunsApi.start(body);
      void threadList?.refresh();
    } catch (err) {
      if (!body.queue && isWorkflowRunningRefusal(err)) {
        toast.error(workflowStartRefusalMessage(err), {
          label: QUEUE_ACTION_LABEL,
          onClick: () => void send(queuedWorkflowRunStart(body)),
        });
      } else {
        toast.error(workflowStartRefusalMessage(err));
      }
    } finally {
      busy.current = false;
      setResuming(null);
      invalidateWorkflowRunQueries(qc);
    }
  }
  return { resume: (id: string) => send({ id }), resuming };
}

export function WorkflowRunPage({ id }: { id: string }) {
  const navigate = useNavigate();
  const { resume, resuming } = useResumeWorkflowRun();
  const openThread = useOpenWorkflowThread();
  const detail = useQuery({
    queryKey: workflowRunQueryKey(WORKFLOW_RUNS_ROOT_ID, workflowRunFilePath(id)),
    queryFn: () => workflowRunsApi.get(id),
    // 2.2.43 (M66 L5 „Stan”): `deferred → not-started` writes no file — only polling sees it.
    refetchInterval: (query) => workflowRunsPollInterval(query.state.data),
    retry: false,
  });
  const threadId = detail.data && !isWorkflowRunQueuedDetail(detail.data) ? (detail.data.threadId ?? null) : null;

  let body;
  if (detail.isPending) {
    body = (
      <div data-workflow-run-page-state="loading">
        <LoadingState lines={6} height={14} />
      </div>
    );
  } else if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.code === 'WORKFLOW_RUN_NOT_FOUND';
    body = (
      <div data-workflow-run-page-state={notFound ? 'not-found' : 'error'}>
        <EmptyState
          title={notFound ? 'No such workflow run.' : 'Could not read the workflow run.'}
          hint={detail.error instanceof ApiError ? `${detail.error.code}: ${detail.error.message}` : String(detail.error)}
          action={<ActionButton label="Retry" onClick={() => void detail.refetch()} />}
        />
      </div>
    );
  } else if (isWorkflowRunQueuedDetail(detail.data)) {
    // 2.2.43: a new start without a file — no instance tree, no decisions, no report.
    const d = detail.data;
    body = (
      <div data-workflow-run-page-state={d.state} data-workflow-run-fileless="">
        <QueueControls detail={d} />
      </div>
    );
  } else {
    const d = detail.data;
    const queueLine = workflowRunQueueLine(d);
    body = (
      <div data-workflow-run-page-state={d.state}>
        {d.state === 'deferred' ? (
          <QueueControls detail={d} />
        ) : (
          <>
            <Controls detail={d} sending={resuming != null} onResume={() => void resume(d.id)} />
            {queueLine && (
              <div data-workflow-run-queue-exit={d.queueExit?.exit} className="mt-2 text-[12.5px] font-mono" style={{ color: 'var(--c-muted)' }}>
                {queueLine}
              </div>
            )}
          </>
        )}
        {d.report && <Report report={d.report} />}
        <DecisionLog detail={d} />
        <div data-workflow-run-tree className="mt-6">
          <WorkflowInstanceTree detail={d} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div className="flex items-center gap-3 px-8 py-4 flex-wrap" style={{ borderBottom: '1px solid var(--c-hair)' }}>
        <ActionButton
          label="Workflow runs"
          variant="ghost"
          icon={<ArrowLeft size={14} />}
          onClick={() => void navigate({ to: '/workflow-runs' } as never)}
        />
        <Workflow size={18} style={{ color: 'var(--c-accent)' }} />
        <h2 data-workflow-run-title className="text-[18px] font-semibold tracking-tight font-mono" style={{ color: 'var(--c-ink)' }}>
          {id}
        </h2>
        {detail.data && <WorkflowRunStateBadge state={detail.data.state} />}
        {detail.data && (
          <span data-workflow-run-input className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
            {detail.data.workflowProject}
            {'draft' in detail.data && detail.data.draft ? ' · Draft' : ''} · {workflowInputLabel(detail.data.input)}
          </span>
        )}
        <span className="flex-1" />
        {threadId && (
          <span data-workflow-run-open-thread={threadId}>
            <ActionButton label="Open thread" icon={<MessageSquare size={14} />} onClick={() => openThread(threadId)} />
          </span>
        )}
      </div>
      <div className="flex-1 overflow-auto nice-scroll">
        <div className="mx-auto" style={{ maxWidth: 1000, padding: '24px 32px 48px' }}>
          {body}
        </div>
      </div>
    </div>
  );
}

/**
 * 2.2.43 (M66 L5 „Sloty”): the controls of a run in the start queue or of a
 * new start's exit trace — the queue line („Queued · {ahead} ahead”, the
 * refusal's code and message, or „Cancelled”); at `deferred` „Resume” stands
 * inactive.
 */
function QueueControls({ detail }: { detail: WorkflowRunDetail | WorkflowRunQueuedDetail }) {
  const line = workflowRunQueueLine(detail);
  return (
    <div
      data-workflow-run-queue={detail.state}
      data-workflow-run-queue-exit={detail.queueExit?.exit}
      className="flex items-center gap-3 text-[13px]"
      style={{ color: 'var(--c-muted)' }}
    >
      {line && (
        <span data-workflow-run-queue-line className="font-mono">
          {line}
        </span>
      )}
      {detail.state === 'deferred' && (
        <span data-workflow-run-resume>
          <ActionButton label="Resume" disabled title="The run waits in the start queue." />
        </span>
      )}
    </div>
  );
}

/** Above the tree: the state's own controls. */
function Controls({
  detail,
  sending,
  onResume,
}: {
  detail: WorkflowRunDetail;
  sending: boolean;
  onResume: () => void;
}) {
  switch (detail.state) {
    case 'running':
      return (
        <div data-workflow-run-running className="flex items-center gap-3 text-[13px]" style={{ color: 'var(--c-muted)' }}>
          <span>The loop was running this workflow run when it was read; follow it in the workflow thread.</span>
          <ActionButton label="Resume" disabled title="The loop is already running." />
        </div>
      );
    case 'interrupted':
      return (
        <div data-workflow-run-interrupted className="flex items-center gap-3 text-[13px]" style={{ color: 'var(--c-muted)' }}>
          <span>The run stopped and no loop is running it.</span>
          <span data-workflow-run-resume>
            <ActionButton label={sending ? 'Resuming…' : 'Resume'} variant="primary" disabled={sending} onClick={onResume} />
          </span>
        </div>
      );
    case 'waiting': {
      const w = detail.waiting!;
      return (
        <div
          data-workflow-run-waiting={w.reason}
          className="rounded-md px-4 py-3 text-[13px]"
          style={{ background: 'var(--c-card)', border: '1px solid var(--c-yellow-ink)', color: 'var(--c-ink)' }}
        >
          <div data-workflow-run-waiting-reason className="font-medium">
            Waiting for you — {workflowWaitingReasonLabel(w.reason)}
          </div>
          <div data-workflow-run-waiting-at={w.at} className="mt-1 text-[12px] font-mono" style={{ color: 'var(--c-muted)' }}>
            at {w.at}
          </div>
          <div data-workflow-run-waiting-question className="mt-2" style={{ whiteSpace: 'pre-wrap' }}>
            {w.question}
          </div>
          <div data-workflow-run-waiting-hint className="mt-2 text-[12px]" style={{ color: 'var(--c-muted)' }}>
            Answer it in the input field of the workflow thread.
          </div>
        </div>
      );
    }
    case 'done': {
      const range = workflowRunCommitRange(detail);
      return (
        <div data-workflow-run-done className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
          Workflow run done. Commits{' '}
          <code data-workflow-run-commit-range className="font-mono" style={{ color: 'var(--c-ink)' }}>
            {short(range.from)}..{range.to ? short(range.to) : 'HEAD'}
          </code>
          {detail.endReason && (
            <span data-workflow-run-end-reason={detail.endReason}>
              {' '}· ended with{' '}
              <code className="font-mono" style={{ color: 'var(--c-ink)' }}>
                {detail.endReason}
              </code>
            </span>
          )}
        </div>
      );
    }
    default:
      // `deferred` and `not-started` have their own controls ({@link QueueControls}).
      return null;
  }
}

/** The report of a run that is not running (M66 `6eai970x`), in the runner's handoff shape. */
function Report({ report }: { report: WorkflowRunReportView }) {
  const list = (label: string, key: string, items: string[]) =>
    items.length > 0 && (
      <div data-workflow-run-report-list={key} className="mt-2">
        <div className="text-[12px] font-medium" style={{ color: 'var(--c-muted)' }}>
          {label}
        </div>
        <ul className="flex flex-col gap-0.5">
          {items.map((t, i) => (
            <li key={i} className="text-[12.5px]" style={{ color: 'var(--c-ink)', whiteSpace: 'pre-wrap' }}>
              {t}
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <section
      data-workflow-run-report={report.outcome}
      className="mt-5 rounded-md px-4 py-3"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
    >
      <div className="flex items-baseline gap-2">
        <h3 className="text-[13px] font-semibold" style={{ color: 'var(--c-ink)' }}>
          Report
        </h3>
        <Badge label={report.outcome} mono small />
      </div>
      <div data-workflow-run-report-summary className="mt-1 text-[12.5px]" style={{ color: 'var(--c-ink)', whiteSpace: 'pre-wrap' }}>
        {report.summary}
      </div>
      {list('Commits', 'commits', report.commits)}
      {list('Decisions', 'decisions', report.decisions)}
      {list('Conflicts', 'conflicts', report.conflicts)}
    </section>
  );
}

function DecisionLog({ detail }: { detail: WorkflowRunDetail }) {
  return (
    <section data-workflow-run-decisions className="mt-5">
      <h3 className="text-[13px] font-semibold mb-2" style={{ color: 'var(--c-ink)' }}>
        Decisions
      </h3>
      {detail.decisions.length === 0 ? (
        <div className="text-[12.5px]" style={{ color: 'var(--c-subtle)' }}>
          No decisions yet.
        </div>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {detail.decisions.map((d, i) => (
            <li key={i} data-workflow-run-decision={d.reason ?? ''} className="text-[12.5px]" style={{ color: 'var(--c-ink)' }}>
              <span className="font-mono" style={{ color: 'var(--c-subtle)' }}>
                {d.at}
                {d.reason ? ` · ${d.reason}` : ''}
              </span>{' '}
              {d.question} — <strong>{d.answer}</strong>{' '}
              <span style={{ color: 'var(--c-subtle)' }}>
                ({d.answeredBy}, {d.answeredAt})
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

