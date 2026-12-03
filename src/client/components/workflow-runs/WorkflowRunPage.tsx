/**
 * 2.1.113 (M66 — Workflow Runs, L5 `k4f5501k`) — the Workflow run page
 * (`ui-view` `workflow-run-page`, url `/workflow-runs/:id`, a project route
 * registered directly; `id` = the file name without `.json`).
 *
 * The steps in the layout of the workflow's step model (group → step → part);
 * at each step its status, round, open findings and the SHA of its commit.
 * Above the tree: "Resume" for an interrupted run, the decision log, and the
 * run's role threads (found by their step pin `workflow_step_pin.runPath`),
 * each opening the thread in the chat shell.
 *
 * States (the derived `state` of the detail):
 *  - `running` — the loop holds the lock for this run; the view refreshes the
 *    statuses (the `file:changed` of the runs root, and an interval while
 *    running) and the start buttons are inactive;
 *  - `waiting` — the reason and the question, and the answer field (window
 *    `workflow-run-answer`); sending it resumes the loop (`{ id, answer }`);
 *  - `interrupted` — not done, no `waiting`, no loop: "Resume" (`{ id }`);
 *  - `done` — the commit range of the run and its report.
 *
 * A refused start is a toast with the route's own (English) message.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, MessageSquare, Workflow } from 'lucide-react';
import {
  isWorkflowGroup,
  type WorkflowRunDetail,
  type WorkflowRunDetailGroup,
  type WorkflowRunDetailStep,
  type WorkflowRunReportView,
  type WorkflowRunRoleThread,
  type WorkflowRunStartRequest,
} from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { ApiError } from '../../lib/api-core.js';
import {
  WORKFLOW_RUN_DETAIL_PREFIX,
  WORKFLOW_RUNS_LIST_PREFIX,
  WORKFLOW_RUNS_ROOT_ID,
  workflowRunFilePath,
  workflowRunQueryKey,
  workflowRunsApi,
} from '../../lib/workflow-runs-api.js';
import { openModal, toast } from '../../ui/events.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { WorkflowRunStateBadge, workflowInputLabel, workflowRunsPollInterval } from './WorkflowRunsList.js';
import { WORKFLOW_STEP_STATUS_COLOR, workflowWaitingReasonLabel } from './workflow-run-labels.js';

/** The message a refused start shows in its toast: the route's own words. */
export function workflowStartRefusalMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/** The steps of the detail in plan order, groups flattened. */
function detailSteps(detail: WorkflowRunDetail): WorkflowRunDetailStep[] {
  return detail.steps.flatMap((n) => (isDetailGroup(n) ? n.steps : [n]));
}

function isDetailGroup(node: WorkflowRunDetailGroup | WorkflowRunDetailStep): node is WorkflowRunDetailGroup {
  return isWorkflowGroup(node as never);
}

/** The commit range of a run: from its `baseSha` to the last step commit. */
export function workflowRunCommitRange(detail: WorkflowRunDetail): { from: string; to: string | null } {
  const shas = detailSteps(detail)
    .map((s) => s.commitSha)
    .filter((s): s is string => !!s);
  return { from: detail.baseSha, to: shas[shas.length - 1] ?? null };
}

const short = (sha: string) => sha.slice(0, 7);

export function WorkflowRunPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [sending, setSending] = useState(false);
  const detail = useQuery({
    queryKey: workflowRunQueryKey(WORKFLOW_RUNS_ROOT_ID, workflowRunFilePath(id)),
    queryFn: () => workflowRunsApi.get(id),
    refetchInterval: (query) => workflowRunsPollInterval(query.state.data),
    retry: false,
  });

  async function send(body: WorkflowRunStartRequest) {
    setSending(true);
    try {
      await workflowRunsApi.start(body);
    } catch (err) {
      toast.error(workflowStartRefusalMessage(err));
    } finally {
      setSending(false);
      void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUN_DETAIL_PREFIX] });
      void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
    }
  }

  async function answer(d: WorkflowRunDetail) {
    if (!d.waiting) return;
    const result = await openModal('workflow-run-answer', {
      id: d.id,
      reason: d.waiting.reason,
      question: d.waiting.question,
    });
    if (result) await send({ id: d.id, answer: result.answer });
  }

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
  } else {
    const d = detail.data;
    body = (
      <div data-workflow-run-page-state={d.state}>
        <Controls detail={d} sending={sending} onResume={() => void send({ id: d.id })} onAnswer={() => void answer(d)} />
        {d.report && <Report report={d.report} />}
        <DecisionLog detail={d} />
        <RoleThreads threads={d.threads ?? []} />
        <div data-workflow-run-tree className="mt-6 flex flex-col gap-4">
          {d.steps.length === 0 ? (
            <div data-workflow-run-no-steps className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
              No steps yet — the run has not planned them.
            </div>
          ) : (
            d.steps.map((n) =>
              isDetailGroup(n) ? (
                <section key={n.id} data-workflow-run-group={n.id}>
                  <h3 className="text-[13px] font-semibold mb-2" style={{ color: 'var(--c-ink)' }}>
                    <span className="font-mono">{n.id}</span>
                    {n.title ? ` · ${n.title}` : ''}
                  </h3>
                  <div className="flex flex-col gap-2">
                    {n.steps.map((s) => (
                      <StepCard key={s.id} step={s} />
                    ))}
                  </div>
                </section>
              ) : (
                <StepCard key={n.id} step={n} />
              ),
            )
          )}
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
            {detail.data.workflow} · {workflowInputLabel(detail.data.input)}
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

/** Above the tree: the state's own controls. */
function Controls({
  detail,
  sending,
  onResume,
  onAnswer,
}: {
  detail: WorkflowRunDetail;
  sending: boolean;
  onResume: () => void;
  onAnswer: () => void;
}) {
  switch (detail.state) {
    case 'running':
      return (
        <div data-workflow-run-running className="flex items-center gap-3 text-[13px]" style={{ color: 'var(--c-muted)' }}>
          <span>The loop is running this workflow run.</span>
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
          <div className="mt-1 text-[12px] font-mono" style={{ color: 'var(--c-muted)' }}>
            at {w.at.step}
            {w.at.part ? ` / ${w.at.part}` : ''}
          </div>
          <div data-workflow-run-waiting-question className="mt-2" style={{ whiteSpace: 'pre-wrap' }}>
            {w.question}
          </div>
          <div className="mt-3" data-workflow-run-answer>
            <ActionButton label={sending ? 'Sending…' : 'Answer…'} variant="primary" disabled={sending} onClick={onAnswer} />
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
        </div>
      );
    }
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
                {d.at.step}
                {d.at.part ? `/${d.at.part}` : ''}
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

/** The run's role threads (by their step pin), each a link to the thread in the chat shell. */
function RoleThreads({ threads }: { threads: WorkflowRunRoleThread[] }) {
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const open = (threadId: string) => {
    setChatThreadId(threadId);
    setChatOpen(true);
  };
  return (
    <section data-workflow-run-threads className="mt-5">
      <h3 className="text-[13px] font-semibold mb-2" style={{ color: 'var(--c-ink)' }}>
        Role threads
      </h3>
      {threads.length === 0 ? (
        <div className="text-[12.5px]" style={{ color: 'var(--c-subtle)' }}>
          No role threads yet.
        </div>
      ) : (
        <ul className="flex flex-col gap-1">
          {threads.map((t) => (
            <li key={t.threadId} data-workflow-run-thread={t.threadId} data-role={t.role} className="text-[12.5px]">
              <button
                type="button"
                onClick={() => open(t.threadId)}
                className="inline-flex items-center gap-1.5 hover:underline"
                style={{ color: 'var(--c-accent)' }}
              >
                <MessageSquare size={13} />
                <span className="font-mono">{t.role}</span>
                {t.stepId ? (
                  <span className="font-mono" style={{ color: 'var(--c-subtle)' }}>
                    {t.stepId}
                    {t.partId ? `/${t.partId}` : ''}
                  </span>
                ) : null}
                {t.title ? <span style={{ color: 'var(--c-ink)' }}>{t.title}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function StepCard({ step }: { step: WorkflowRunDetailStep }) {
  return (
    <div
      data-workflow-run-step={step.id}
      data-status={step.status}
      className="rounded-md px-4 py-3"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
    >
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="text-[13px] font-mono font-semibold" style={{ color: 'var(--c-ink)' }}>
          {step.id}
        </span>
        {step.title && (
          <span className="text-[12.5px]" style={{ color: 'var(--c-muted)' }}>
            {step.title}
          </span>
        )}
        <span data-step-status={step.status}>
          <Badge label={step.status} mono small foreground={WORKFLOW_STEP_STATUS_COLOR[step.status]} />
        </span>
        <span data-step-round className="text-[11.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
          round {step.round}
        </span>
        {step.commitSha && (
          <code data-step-commit={step.commitSha} className="text-[11.5px] font-mono" style={{ color: 'var(--c-ink)' }}>
            {short(step.commitSha)}
          </code>
        )}
      </div>
      {(step.parts ?? []).length > 0 && (
        <ul data-step-parts className="mt-2 flex flex-col gap-0.5">
          {step.parts!.map((p) => (
            <li key={p.id} data-step-part={p.id} data-status={p.status} className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
              <span className="font-mono">{p.id}</span> · {p.status}
              {typeof p.fields.scope === 'string' ? ` · ${p.fields.scope}` : ''}
            </li>
          ))}
        </ul>
      )}
      {step.findings.length > 0 && (
        <ul data-step-findings className="mt-2 flex flex-col gap-0.5">
          {step.findings.map((f, i) => (
            <li key={i} data-step-finding={f.from} className="text-[12px]" style={{ color: 'var(--c-ink)' }}>
              <span className="font-mono" style={{ color: 'var(--c-subtle)' }}>
                {f.from}
              </span>{' '}
              {f.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
