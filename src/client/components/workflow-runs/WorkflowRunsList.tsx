/**
 * 2.1.113 (M66 — Workflow Runs, L5 `k4f5501k`) — the Workflow runs view
 * (`ui-view` `workflow-runs-list`, url `/workflow-runs`, a project route
 * registered directly): the workflow runs of the project.
 *
 * Each row: the workflow's name (2.1.129: its Workflow project), the input,
 * the state (`running`, `waiting`, `interrupted`, `done`), the `Draft` marker
 * of a draft run and its progress `<n> commits` (2.1.129: the row's
 * `commitCount`, the `commit` node instances that ended with a commit); next to the
 * rows, the Runs of these inputs with their state. 2.1.114: the list is the
 * history of the runs — a click on a row opens the run's report (the workflow
 * run page); "Open thread" stands at a run that has a workflow thread on this
 * machine (the row carries `threadId`) and opens it in the agent panel;
 * "Resume" stands at an `interrupted` run and resumes it (`{ id }`). A new run
 * is started by the workflow's action at the screen of its input (window
 * `workflow-run-place`), never here.
 *
 * States: `empty` — no run file yet; `dir-ignored` — git ignores the runs
 * root's directory: the view gives the exception line to add to `.gitignore`.
 *
 * Query `['workflow-runs', rootId]`, invalidated by a `file:changed` in a root
 * of the `workflow-runs` kind (`workflowRunInvalidationFor`); while the list
 * carries a Run in a state that is not final, the view re-reads it.
 */
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { MessageSquare, Workflow } from 'lucide-react';
import {
  WORKFLOW_INPUT_RUN_STATE_UNKNOWN,
  WORKFLOW_RUNS_DIR,
  type WorkflowInputRunRow,
  type WorkflowRunInput,
  type WorkflowRunListRow,
  type WorkflowRunState,
  type WorkflowRunsListResponse,
} from '../../../shared/workflow-runs.js';
import { IMPLEMENTATION_RUN_FINAL_STATES } from '../../../shared/implementations.js';
import { ApiError } from '../../lib/api-core.js';
import { WORKFLOW_RUNS_QUERY_KEY, workflowRunsApi } from '../../lib/workflow-runs-api.js';
import { EntityListRow } from '../../host-ui-kit/list/EntityListRow.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { WORKFLOW_RUN_STATE_COLOR, WORKFLOW_RUN_STATE_LABEL, workflowRunCommitsLabel } from './workflow-run-labels.js';
import { useOpenWorkflowThread, useResumeWorkflowRun } from './WorkflowRunPage.js';
import type { Tag } from '../../../shared/plugin-host/tag.js';

/** The interval at which a list or a detail in motion re-reads. */
export const WORKFLOW_RUNS_POLL_MS = 3000;

/**
 * M66 L5 `Stan`: a Run in a state that is not final moves — while the list
 * carries one, the list re-reads. The unknown state (a host that does not
 * answer) is not a runner state and does not keep polling.
 */
export function workflowInputRunPending(run: Pick<WorkflowInputRunRow, 'state'>): boolean {
  return run.state !== WORKFLOW_INPUT_RUN_STATE_UNKNOWN && !IMPLEMENTATION_RUN_FINAL_STATES.includes(run.state);
}

/**
 * The refetch interval of the list or of a detail: a Run not final in the list,
 * or a run the loop is running (its statuses move between file events).
 */
export function workflowRunsPollInterval(
  data: Pick<WorkflowRunsListResponse, 'data' | 'runs'> | { state: WorkflowRunState } | undefined,
): number | false {
  if (!data) return false;
  if ('state' in data) return data.state === 'running' ? WORKFLOW_RUNS_POLL_MS : false;
  if (data.data.some((r) => r.state === 'running')) return WORKFLOW_RUNS_POLL_MS;
  return (data.runs ?? []).some(workflowInputRunPending) ? WORKFLOW_RUNS_POLL_MS : false;
}

/** The query of the list, shared by the view and the workflow actions at an input's screen. */
export function useWorkflowRunsList(enabled = true) {
  return useQuery<WorkflowRunsListResponse>({
    queryKey: WORKFLOW_RUNS_QUERY_KEY,
    queryFn: () => workflowRunsApi.list(),
    enabled,
    refetchInterval: (query) => workflowRunsPollInterval(query.state.data),
  });
}

/** The input as one line: its kind, its path and its project. */
export function workflowInputLabel(input: WorkflowRunInput): string {
  return `${input.kind} ${input.path} · ${input.projectId}`;
}

const NO_TAGS: ReadonlyMap<string, Tag> = new Map();

export function WorkflowRunsList() {
  const list = useWorkflowRunsList();
  const navigate = useNavigate();
  const openThread = useOpenWorkflowThread();
  const { resume, resuming } = useResumeWorkflowRun();

  let body;
  if (list.isPending) {
    body = (
      <div data-workflow-runs-state="loading">
        <LoadingState lines={4} height={14} />
      </div>
    );
  } else if (list.isError) {
    body = (
      <div data-workflow-runs-state="error">
        <EmptyState
          title="Could not read the workflow runs."
          hint={list.error instanceof ApiError ? `${list.error.code}: ${list.error.message}` : String(list.error)}
          action={<ActionButton label="Retry" onClick={() => void list.refetch()} />}
        />
      </div>
    );
  } else {
    const { data: rows, runs, dirIgnored, unignoreLine } = list.data;
    body = (
      <>
        {dirIgnored && <WorkflowRunsDirIgnoredNotice line={unignoreLine} />}
        {rows.length === 0 ? (
          <div data-workflow-runs-state="empty">
            <EmptyState
              title="No workflow runs yet."
              hint="Start one with Run workflow… at the screen of its input, e.g. a brief or a plan."
            />
          </div>
        ) : (
          <div data-workflow-runs-rows>
            {rows.map((r) => (
              <EntityListRow
                key={r.id}
                icon={Workflow}
                tagLookup={NO_TAGS}
                trailing={
                  <WorkflowRunRowActions
                    row={r}
                    resuming={resuming}
                    onOpenThread={openThread}
                    onResume={(id) => void resume(id)}
                  />
                }
              >
                <button
                  type="button"
                  data-workflow-run-open-report={r.id}
                  className="w-full text-left"
                  onClick={() => void navigate({ to: '/workflow-runs/$id', params: { id: r.id } } as never)}
                >
                  <WorkflowRunRowBody row={r} />
                </button>
              </EntityListRow>
            ))}
          </div>
        )}
        {(runs ?? []).length > 0 && <InputRuns runs={runs} />}
      </>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div className="flex items-center gap-3 px-8 py-4" style={{ borderBottom: '1px solid var(--c-hair)' }}>
        <Workflow size={18} style={{ color: 'var(--c-accent)' }} />
        <h2 className="text-[18px] font-semibold tracking-tight" style={{ color: 'var(--c-ink)' }}>
          Workflow runs
        </h2>
      </div>
      <div className="flex-1 overflow-auto nice-scroll">
        <div className="mx-auto" style={{ maxWidth: 1000, padding: '24px 32px 48px' }}>
          {body}
        </div>
      </div>
    </div>
  );
}

function WorkflowRunRowBody({ row }: { row: WorkflowRunListRow }) {
  return (
    <span data-workflow-run-row={row.id} data-state={row.state} className="flex items-baseline gap-2 flex-wrap">
      <span data-workflow-run-workflow className="text-[13px] font-mono font-semibold truncate" style={{ color: 'var(--c-ink)' }}>
        {row.workflowProject}
      </span>
      {row.draft && (
        <span data-workflow-run-draft>
          <Badge label="Draft" mono small foreground="var(--c-yellow-ink)" />
        </span>
      )}
      <span data-workflow-run-input className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
        {workflowInputLabel(row.input)}
      </span>
      <WorkflowRunStateBadge state={row.state} />
      <span data-workflow-run-progress className="text-[11.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
        {workflowRunCommitsLabel(row.commitCount)}
      </span>
      <span className="text-[11.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
        {row.id}
      </span>
    </span>
  );
}

/** The row's actions: "Open thread" when the run has a workflow thread here, "Resume" at `interrupted`. */
function WorkflowRunRowActions({
  row,
  resuming,
  onOpenThread,
  onResume,
}: {
  row: WorkflowRunListRow;
  resuming: string | null;
  onOpenThread: (threadId: string) => void;
  onResume: (id: string) => void;
}) {
  const threadId = row.threadId;
  if (!threadId && row.state !== 'interrupted') return null;
  return (
    <span className="flex items-center gap-2 shrink-0">
      {threadId && (
        <span data-workflow-run-row-open-thread={threadId}>
          <ActionButton label="Open thread" icon={<MessageSquare size={14} />} onClick={() => onOpenThread(threadId)} />
        </span>
      )}
      {row.state === 'interrupted' && (
        <span data-workflow-run-row-resume={row.id}>
          <ActionButton
            label={resuming === row.id ? 'Resuming…' : 'Resume'}
            variant="primary"
            disabled={resuming != null}
            onClick={() => onResume(row.id)}
          />
        </span>
      )}
    </span>
  );
}

/** The Runs ordered with a workflow input of this project, with their runner state. */
function InputRuns({ runs }: { runs: WorkflowInputRunRow[] }) {
  return (
    <section data-workflow-input-runs className="mt-6">
      <h3 className="text-[13px] font-semibold mb-2" style={{ color: 'var(--c-ink)' }}>
        Runs
      </h3>
      <ul className="flex flex-col gap-1">
        {runs.map((r) => (
          <li
            key={r.runId}
            data-workflow-input-run={r.runId}
            data-state={r.state}
            className="flex items-baseline gap-2 flex-wrap text-[12.5px]"
            style={{ color: 'var(--c-ink)' }}
          >
            <span className="font-mono">{r.runId}</span>
            <span style={{ color: 'var(--c-muted)' }}>{workflowInputLabel(r.input)}</span>
            <span style={{ color: 'var(--c-muted)' }}>on {r.host.name ?? r.host.id ?? r.host.hostId}</span>
            <span data-workflow-input-run-state={r.state}>
              <Badge
                label={r.outcome ? `${r.state} · ${r.outcome}` : r.state}
                mono
                small
                foreground={workflowInputRunPending(r) ? 'var(--c-accent)' : 'var(--c-muted)'}
              />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WorkflowRunStateBadge({ state }: { state: WorkflowRunState }) {
  return (
    <span data-workflow-run-state-badge={state}>
      <Badge label={WORKFLOW_RUN_STATE_LABEL[state]} mono small foreground={WORKFLOW_RUN_STATE_COLOR[state]} />
    </span>
  );
}

/** State `dir-ignored`: the line to add to `.gitignore`; a start is refused until it is there. */
export function WorkflowRunsDirIgnoredNotice({ line }: { line: string }) {
  return (
    <div
      data-workflow-runs-state="dir-ignored"
      className="rounded-md px-4 py-3 mb-4 text-[13px]"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-red, #c45a3b)', color: 'var(--c-ink)' }}
    >
      <div>Git ignores {WORKFLOW_RUNS_DIR}/ in this repository, so no workflow run can start.</div>
      <div className="mt-1" style={{ color: 'var(--c-muted)' }}>
        Add this line to <span className="font-mono">.gitignore</span>:{' '}
        <code data-workflow-runs-unignore-line className="font-mono" style={{ color: 'var(--c-ink)' }}>
          {line}
        </code>
      </div>
    </div>
  );
}
