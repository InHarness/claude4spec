/**
 * 2.1.127 (M55 L5 `odxso9ah`, ui-view `workspace-run`) — the workspace page
 * `/workspace/runs/:runId`: one Remote Run ordered from this workspace on this
 * machine — its whole state, the cause of its outcome and the way to its
 * shadow. A WORKSPACE route, outside the project prefix; it reads only
 * `GET /api/workspace/runs?runId=` (spec-operation `list-runs`) and
 * `GET /api/workspace/runner-hosts`, and calls
 * `POST /api/workspace/runs/:runId/cancel` through the `remote-run-cancel`
 * window and, 2.1.193, `POST /api/projects/:projectId/runs` with `fromRunId`
 * through the `remote-run-continue` window (Continue… / Answer…). It never
 * reads the Run record in git itself.
 *
 * Queries (M55 L5 „Stan”):
 * - `['remote-runs', { runId }]` — the row of this Remote Run;
 * - `['runner-hosts']` — the host label.
 *
 * Polling as the list: every 5 s while the row is in a known non-terminal
 * state, every 30 s while it is „State unknown” or (2.1.158) its shadow is
 * `pending`, and not at all once the Remote Run is terminal with a settled
 * shadow.
 *
 * 2.2.30 (ui-view `workspace-run` → „Stages”, M55 `1btn7zo7`): the block of the
 * Remote Run's stages between the header and the cause of the outcome — the
 * tree of `stages` laid out as the workflow thread panel's tree, without
 * „Open thread”, with „Updated {progressAt}” above it; without stages the
 * message of `stagesStatus`, and no block without `stagesStatus`. It refreshes
 * with the row's own query above, never with a query of its own.
 *
 * States: `run-loading`, `run-error` (the route refused, e.g. `400
 * INVALID_ARGS` for a bad runId), `run-unreadable` (the row has `readError`),
 * `run-not-found` (the registry of this machine has no such row).
 */
import { useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RemoteRunStage, RemoteRunStagesStatus } from '../../../shared/runs.js';
import type { WorkflowNodeInstanceStatus, WorkflowRunDetailInstance } from '../../../shared/workflow-runs.js';
import { WorkflowInstanceTree, type WorkflowInstanceTreeSource } from '../workflow-runs/WorkflowInstanceTree.js';
import { RUNNER_HOSTS_QUERY_KEY, runnerHostsApi } from '../../lib/runner-hosts.js';
import { formatServerDate } from '../../lib/server-time.js';
import { workspaceRunsApi, type RemoteRunRow } from '../../lib/workspace-runs-api.js';
import { shortRunId, workspaceRunHref, workspaceRunsHref } from '../../lib/workspace-shadows.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { openModal } from '../../ui/events.js';
import { CopyRunIdButton } from './CopyRunIdButton.js';
import { useWorkspace } from '../../hooks/useWorkspace.js';
import {
  CANCEL_RUN_LABEL,
  ANSWER_RUN_LABEL,
  CONTINUE_RUN_LABEL,
  GONE_LABEL,
  OPEN_SHADOW_LABEL,
  SHADOW_ACCEPTED_LABEL,
  SHADOW_FILTERED_LABEL,
  SHADOW_MISSING_LABEL,
  SHADOW_PENDING_LABEL,
  SHADOW_SUPERSEDED_LABEL,
  STATE_UNKNOWN_LABEL,
  hostLabelOf,
  RESUME_FROM_LAST_COMMIT_NOTE,
  isAnswerable,
  isCancellable,
  isContinuable,
  isInterruptedHandoff,
  isPatchArtifactKind,
  isStateUnknown,
  projectHasPages,
  remoteRunContinueProps,
  remoteRunKey,
  remoteRunInputHref,
  remoteRunShadowHref,
  remoteRunsPollInterval,
  stopLabelOf,
} from './remote-runs-shared.js';

/** The permanent link back to the list (ui-view `workspace-run` → „Akcje”). */
export const ALL_REMOTE_RUNS_LABEL = 'All remote runs';

/** The `run-not-found` message (ui-view `workspace-run` → states), with the FULL runId. */
export function runNotFoundMessage(runId: string): string {
  return `This machine has no record of run ${runId}. Its state is known to the host that ran it and to the run record committed to the repository.`;
}

/** The heading of the block of the cause of a `failed` report. */
export const FAILURE_CAUSE_HEADING = 'Why it failed';

/** The heading of the block of the stages (ui-view `workspace-run` → „Stages”). */
export const STAGES_HEADING = 'Stages';

/** The message of the stages block without stages, by `stagesStatus` (ui-view `workspace-run` → „Stages”). */
export const STAGES_STATUS_MESSAGE: Record<Exclude<RemoteRunStagesStatus, 'present'>, string> = {
  pending: 'No stage progress yet.',
  'not-requested': 'This run does not report stage progress.',
  unreadable: 'Stage progress is unreadable.',
  missing: 'Stage progress was not recorded for this run.',
};

/**
 * „Updated {progressAt}” above the stage tree: the moment of the mirror, as a
 * local time like the page's other times. It only shows the mirror's age; the
 * page never infers the Remote Run's state from it.
 */
export function stagesUpdatedText(progressAt: string): string {
  return `Updated ${formatTime(progressAt)}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * A run time as local date and time. `createdAt` is the registry's
 * `datetime('now')` (SQLite, UTC without a zone); the runner's times are ISO
 * with a zone — `formatServerDate` reads both as the same instant. An
 * unparseable value shows as is.
 */
function formatTime(iso: string | undefined): string {
  if (!iso) return '';
  return formatServerDate(iso, { time: true, fallback: iso });
}

/** Whether the row carries a `failed` report of its workflow run. */
function isFailedReport(row: RemoteRunRow): boolean {
  const h = row.handoff;
  return !!h && (h.runState === 'failed' || !!h.code || !!h.message);
}

const LINK_STYLE = { color: 'var(--c-ink)', textDecoration: 'underline' } as const;
const MUTED_STYLE = { color: 'var(--c-subtle)' } as const;
const CARD_STYLE = { background: 'var(--c-card)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' } as const;

/** A link to the page of another Remote Run, the short runId as its label and the full one in the tooltip. */
function RunLink({ runId }: { runId: string }) {
  return (
    <a href={workspaceRunHref(runId)} title={runId} style={LINK_STYLE} className="font-mono" data-testid="run-link">
      {shortRunId(runId)}
    </a>
  );
}

/** A labelled block of the page. */
function Section({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 rounded-lg px-4 py-3 text-[12.5px]" style={CARD_STYLE} data-testid={testId}>
      <h2 className="text-[11px] uppercase tracking-wide" style={MUTED_STYLE}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** One `label: value` line; an empty value leaves the line out. */
function Field({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  if (children === undefined || children === null || children === '') return null;
  return (
    <div className="flex flex-wrap gap-2" data-testid={testId}>
      <span style={MUTED_STYLE}>{label}</span>
      <span className="break-words">{children}</span>
    </div>
  );
}

export interface WorkspaceRunPageProps {
  /** The FULL runId of the Remote Run, from the path. */
  runId: string;
}

export function WorkspaceRunPage({ runId }: WorkspaceRunPageProps) {
  const runQuery = useQuery({
    queryKey: remoteRunKey(runId),
    queryFn: () => workspaceRunsApi.list({ runId }),
    refetchInterval: (query) => remoteRunsPollInterval(query.state.data?.data),
  });
  const hostsQuery = useQuery({
    queryKey: RUNNER_HOSTS_QUERY_KEY,
    queryFn: () => runnerHostsApi.list(),
  });

  let body;
  if (runQuery.isLoading) {
    body = (
      <div data-testid="run-loading" aria-busy="true">
        <LoadingState lines={6} height={18} />
      </div>
    );
  } else if (runQuery.isError) {
    body = (
      <div
        data-testid="run-error"
        role="alert"
        className="rounded-lg px-4 py-3 text-[13px]"
        style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair-strong)', color: 'var(--c-danger, #b42318)' }}
      >
        {errorMessage(runQuery.error)}
      </div>
    );
  } else {
    const row = runQuery.data?.data.find((r) => r.runId === runId);
    if (!row) {
      body = (
        <div className="rounded-lg px-4 py-3 text-[13px]" style={CARD_STYLE} data-testid="run-not-found">
          {runNotFoundMessage(runId)}
        </div>
      );
    } else if (row.readError) {
      const unknown = isStateUnknown(row);
      body = (
        <div
          className="flex flex-col gap-1 rounded-lg px-4 py-3 text-[13px]"
          style={CARD_STYLE}
          data-testid="run-unreadable"
          data-read-error={row.readError.code}
        >
          <span className="font-semibold" data-testid={unknown ? 'run-state-unknown' : 'run-gone'}>
            {unknown ? STATE_UNKNOWN_LABEL : GONE_LABEL}
          </span>
          <span className="font-mono text-[12px]" data-testid="run-read-error-code">
            {row.readError.code}
          </span>
          <span className="break-words" data-testid="run-read-error-message">
            {row.readError.message}
          </span>
        </div>
      );
    } else {
      body = <RunDetails row={row} hostLabel={hostLabelOf(row, hostsQuery.data)} />;
    }
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto nice-scroll flex flex-col gap-4 px-8 py-6" data-testid="workspace-run-page" data-run-id={runId}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-mono text-[16px] font-semibold break-all" style={{ color: 'var(--c-ink)' }} data-testid="run-full-id">
            {runId}
          </h1>
          <CopyRunIdButton runId={runId} testId="run-id-copy" />
        </div>
        <a href={workspaceRunsHref()} style={LINK_STYLE} className="text-[12.5px]" data-testid="run-all-runs">
          {ALL_REMOTE_RUNS_LABEL}
        </a>
      </div>
      {body}
    </div>
  );
}

/** The page of a readable Remote Run. */
function RunDetails({ row, hostLabel }: { row: RemoteRunRow; hostLabel: string }) {
  const cancellable = isCancellable(row);
  const openCancel = () => {
    void openModal('remote-run-cancel', { runId: row.runId, state: row.state ?? '', hostLabel });
  };
  // 2.1.149: the page does not know the continuations of this Remote Run, so it
  // does not hide Continue while one is in progress, as the list does.
  const answerable = isAnswerable(row);
  const continuable = isContinuable(row) || answerable;
  const openContinue = () => {
    void openModal('remote-run-continue', remoteRunContinueProps(row, hostLabel));
  };
  const handoff = row.handoff;
  const superseded = row.shadow?.status === 'superseded' ? (row.shadow.supersededBy ?? []) : [];
  // 2.1.199: a plan input links to its plan page, a patch input to its patch page —
  // M66 `9n0avtp1`: unless the artifact's project lacks the capability `pages`.
  const projects = useWorkspace().data?.projects;
  const inputHref = row.artifact
    ? remoteRunInputHref(row.artifact, { pages: projectHasPages(projects, row.artifact.projectId) })
    : undefined;

  return (
    <div className="flex flex-col gap-3" data-testid="run-details">
      <Section title="Run" testId="run-header">
        <Field label="State" testId="run-state">{row.state}</Field>
        <Field label="Outcome" testId="run-outcome">{row.outcome}</Field>
        <Field label="Reason" testId="run-reason">{row.reason}</Field>
        {row.reasonHint && (
          <div className="text-[12px]" style={MUTED_STYLE} data-testid="run-reason-hint">
            {row.reasonHint}
          </div>
        )}
        <Field label="Stop signal" testId="run-stop-signal">{stopLabelOf(row)}</Field>
        {cancellable && (
          <div>
            <button
              type="button"
              className="text-[12px] underline"
              style={{ color: 'var(--c-danger, #b42318)' }}
              onClick={openCancel}
              data-testid="run-cancel"
            >
              {CANCEL_RUN_LABEL}
            </button>
          </div>
        )}
        {continuable && (
          <div>
            <button
              type="button"
              className="text-[12px] underline"
              style={{ color: 'var(--c-ink)' }}
              onClick={openContinue}
              data-testid={answerable ? 'run-answer' : 'run-continue'}
            >
              {answerable ? ANSWER_RUN_LABEL : CONTINUE_RUN_LABEL}
            </button>
          </div>
        )}
      </Section>

      <StagesBlock row={row} />

      {handoff && isFailedReport(row) && (
        <Section title={FAILURE_CAUSE_HEADING} testId="run-failure-cause">
          {handoff.code && (
            <div className="font-mono text-[12px]" data-testid="run-failure-code">
              {handoff.code}
            </div>
          )}
          {handoff.message && (
            <div className="whitespace-pre-wrap break-words" data-testid="run-failure-message">
              {handoff.message}
            </div>
          )}
        </Section>
      )}

      {handoff && (
        <Section title="Handoff" testId="run-handoff">
          {handoff.summary && (
            <div className="whitespace-pre-wrap break-words" data-testid="run-handoff-summary">
              {handoff.summary}
            </div>
          )}
          <HandoffList label="Decisions" items={handoff.decisions} testId="run-handoff-decisions" />
          <HandoffList label="Conflicts" items={handoff.conflicts} testId="run-handoff-conflicts" />
          <HandoffList label="Commits" items={handoff.commits} testId="run-handoff-commits" mono />
          <Field label="Run state" testId="run-handoff-run-state">{handoff.runState}</Field>
          {isInterruptedHandoff(row) && (
            <div style={MUTED_STYLE} data-testid="run-interrupted-note">
              {RESUME_FROM_LAST_COMMIT_NOTE}
            </div>
          )}
        </Section>
      )}

      <Section title="Task" testId="run-task">
        <Field label="Workflow" testId="run-workflow">{row.workflow}</Field>
        {row.artifact && (
          <div className="flex flex-wrap gap-2" data-testid="run-input">
            <span style={MUTED_STYLE}>Input</span>
            {inputHref ? (
              <a
                href={inputHref}
                target="_blank"
                rel="noopener noreferrer"
                style={LINK_STYLE}
                className="break-all"
                data-testid={isPatchArtifactKind(row.artifact.kind) ? 'run-patch-link' : 'run-plan-link'}
              >
                {row.artifact.path}
              </a>
            ) : (
              <span className="break-all">
                {row.artifact.kind}: {row.artifact.path}
              </span>
            )}
          </div>
        )}
        <Field label="Project" testId="run-project">{row.projectId}</Field>
      </Section>

      <Section title="Host" testId="run-host">
        <div>{hostLabel}</div>
      </Section>

      <Section title="Times" testId="run-times">
        <Field label="Ordered" testId="run-created-at">{formatTime(row.createdAt)}</Field>
        <Field label="Started" testId="run-started-at">{formatTime(row.startedAt)}</Field>
        <Field label="Finished" testId="run-finished-at">{formatTime(row.finishedAt)}</Field>
        <Field label="Deadline" testId="run-deadline">{formatTime(row.deadline)}</Field>
      </Section>

      {(row.parentRunId || superseded.length > 0) && (
        <Section title="Chain" testId="run-chain">
          {row.parentRunId && (
            <div data-testid="run-continues">
              continues <RunLink runId={row.parentRunId} />
            </div>
          )}
          {superseded.length > 0 && (
            <div data-testid="run-superseded-by">
              {SHADOW_SUPERSEDED_LABEL}{' '}
              {superseded.map((child, i) => (
                <span key={child}>
                  {i > 0 && ', '}
                  <RunLink runId={child} />
                </span>
              ))}
            </div>
          )}
        </Section>
      )}

      {row.shadow && (
        <Section title="Shadow" testId="run-shadow">
          <div data-shadow-status={row.shadow.status}>
            <ShadowLine row={row} />
          </div>
        </Section>
      )}
    </div>
  );
}

/** The tree source of the stage rows: each row an instance under its path with its status. */
function stagesTreeSource(stages: readonly RemoteRunStage[]): WorkflowInstanceTreeSource {
  const nodes: Record<string, WorkflowRunDetailInstance> = {};
  for (const s of stages) nodes[s.path] = { status: s.status as WorkflowNodeInstanceStatus };
  return { nodes, cursor: null, threads: [], state: '', waiting: null };
}

/**
 * The stages block (ui-view `workspace-run` → „Stages”): no block without
 * `stagesStatus`; with stages „Updated {progressAt}” and the tree, with no
 * „Open thread” (no `onOpenThread`); without stages the message of its status.
 */
function StagesBlock({ row }: { row: RemoteRunRow }) {
  const stages = row.stages;
  const source = useMemo(() => stagesTreeSource(stages ?? []), [stages]);
  const rows = useMemo(() => new Map((stages ?? []).map((s) => [s.path, s])), [stages]);
  const status = row.stagesStatus;
  if (!status) return null;
  const hasStages = !!stages && stages.length > 0;
  return (
    <Section title={STAGES_HEADING} testId="run-stages">
      {hasStages ? (
        <>
          {row.progressAt && (
            <div className="text-[12px]" style={MUTED_STYLE} data-testid="run-stages-updated">
              {stagesUpdatedText(row.progressAt)}
            </div>
          )}
          <WorkflowInstanceTree detail={source} stageRows={rows} dense />
        </>
      ) : status !== 'present' ? (
        <div style={MUTED_STYLE} data-testid="run-stages-message" data-stages-status={status}>
          {STAGES_STATUS_MESSAGE[status]}
        </div>
      ) : null}
    </Section>
  );
}

function HandoffList({ label, items, testId, mono }: { label: string; items: string[] | undefined; testId: string; mono?: boolean }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5" data-testid={testId}>
      <span style={MUTED_STYLE}>{label}</span>
      <ul className={`list-disc pl-5 ${mono ? 'font-mono text-[12px]' : ''}`}>
        {items.map((item, i) => (
          <li key={i} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The shadow's status with the labels of the list; „Open shadow” for a visible one. */
function ShadowLine({ row }: { row: RemoteRunRow }) {
  const shadow = row.shadow;
  if (!shadow) return null;
  switch (shadow.status) {
    case 'visible':
      return (
        <a href={remoteRunShadowHref(row.runId)} style={LINK_STYLE} data-testid="run-open-shadow">
          {OPEN_SHADOW_LABEL}
        </a>
      );
    case 'accepted':
      return <span data-testid="run-shadow-label">{SHADOW_ACCEPTED_LABEL}</span>;
    case 'superseded':
      return <span data-testid="run-shadow-label">{SHADOW_SUPERSEDED_LABEL}</span>;
    case 'filtered':
      return <span data-testid="run-shadow-label">{SHADOW_FILTERED_LABEL}</span>;
    case 'missing':
      return <span data-testid="run-shadow-label">{SHADOW_MISSING_LABEL}</span>;
    case 'pending':
      return <span data-testid="run-shadow-label">{SHADOW_PENDING_LABEL}</span>;
    default:
      return null;
  }
}
