/**
 * 2.1.113 (M63 L5 `sfwtdmhw` „Wkład w cudze ekrany”) — M63's fragment on the
 * plan page (`plan-page`): the `Apply plan` action and the badge of the state
 * of the plan's last `plan-execution` run.
 *
 * `Apply plan` (visible while the plan has `applied: false`) starts the
 * workflow `plan-execution` on the plan through the engine's place window
 * (`workflow-run-place`, M66 `k4f5501k`): it reads the workspace's runner hosts
 * (`['runner-hosts']`); with at least one host whose status is `connected` it
 * opens the window (`Locally` first; a host orders a Run with the plan as its
 * input), without one — or when the hosts cannot be read — it starts locally
 * with no window. A local start sends `{ workflowProject, input }` to `POST
 * /api/workflow-runs` and (2.1.114, M66 `k4f5501k`) opens the run's workflow
 * thread (`threadId` of the answer) in the agent panel, re-reading the panel's
 * thread list first; a refusal is a toast with the
 * route's own (English) message. When the plan's last run is `done`, the start
 * asks for a new run (`new: true`); otherwise the engine resumes the existing
 * one or refuses with its own words.
 *
 * The badge (visible when a run of the plan exists) shows the derived state of
 * the plan's last run and (M63 `sfwtdmhw`) opens the run's workflow thread in
 * the agent panel — the row's `threadId`. A run with no workflow thread on
 * this machine (a run from another machine, a Run after its result was
 * accepted, a deleted thread) has no thread to open; its badge opens the
 * run's report page instead.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  WORKFLOW_RUNS_DIR,
  type WorkflowRunInput,
  type WorkflowRunListRow,
} from '../../../shared/workflow-runs.js';
import { PROJECT_ID } from '../../lib/api-core.js';
import { WORKFLOW_RUN_DETAIL_PREFIX, WORKFLOW_RUNS_LIST_PREFIX, workflowRunsApi } from '../../lib/workflow-runs-api.js';
import { RUNNER_HOSTS_QUERY_KEY, connectedRunnerHosts, runnerHostsApi } from '../../lib/runner-hosts.js';
import { openModal, toast } from '../../ui/events.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { useWorkflowRunsList } from './WorkflowRunsList.js';
import { useOpenThreadInAgentPanel } from './WorkflowThreadPanel.js';
import { workflowStartRefusalMessage } from './WorkflowRunPage.js';
import { WORKFLOW_RUN_STATE_COLOR, WORKFLOW_RUN_STATE_LABEL } from './workflow-run-labels.js';

/** The workflow M63 registers in the engine (M63 `bvz0j1vx`). */
export const PLAN_EXECUTION_WORKFLOW_NAME = 'plan-execution';
/** The input kind of that workflow: a plan of the current project. */
export const PLAN_INPUT_KIND = 'plan';
/** 2.1.129 (M66 `vhzwphy5`): the artifact kind key a v3 run file keeps for that input — the `plans` root kind. */
export const PLAN_INPUT_ROOT_KIND = 'plans';

/** A run input of a plan: the v3 artifact kind key or the declaration's kind of an older run file. */
export function isPlanInputKind(kind: string): boolean {
  return kind === PLAN_INPUT_KIND || kind === PLAN_INPUT_ROOT_KIND;
}

/** The input of a run on this plan of the current project. */
export function planWorkflowInput(planPath: string, projectId: string = PROJECT_ID): WorkflowRunInput {
  return { kind: PLAN_INPUT_KIND, projectId, path: planPath };
}

/**
 * The plan's last `plan-execution` run among the list's rows, or `null`. A new
 * run of an input whose run exists takes the next suffix of the same base id
 * (`<base>`, `<base>-2`, …, `<base>-10`), so the last one is the longest id,
 * then the greatest among ids of that length.
 */
export function lastPlanExecutionRun(
  rows: readonly WorkflowRunListRow[] | undefined,
  planPath: string,
  projectId: string = PROJECT_ID,
): WorkflowRunListRow | null {
  const mine = (rows ?? []).filter(
    (r) =>
      r.workflow === PLAN_EXECUTION_WORKFLOW_NAME &&
      isPlanInputKind(r.input.kind) &&
      r.input.path === planPath &&
      (!projectId || r.input.projectId === projectId),
  );
  if (mine.length === 0) return null;
  return [...mine].sort((a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[mine.length - 1]!;
}

export function PlanApplyAction({ planPath, applied }: { planPath: string; applied: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const list = useWorkflowRunsList();
  const [starting, setStarting] = useState(false);
  const openThread = useOpenThreadInAgentPanel();

  const last = lastPlanExecutionRun(list.data?.data, planPath);
  const dirIgnored = list.data?.dirIgnored === true;
  const input = planWorkflowInput(planPath);

  function invalidate() {
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUN_DETAIL_PREFIX] });
  }

  /** `newRun` — the window's `New run` option; a `done` last run asks for a new run anyway. */
  async function startLocally(newRun = false) {
    try {
      const started = await workflowRunsApi.start({
        // 2.1.129 (M66): a workflow is addressed by its Workflow project; until
        // the start window lists them (u11) its id is the workflow's name.
        workflowProject: PLAN_EXECUTION_WORKFLOW_NAME,
        input,
        ...(newRun || last?.state === 'done' ? { new: true } : {}),
      });
      invalidate();
      openThread(started.threadId, { refreshList: true });
    } catch (err) {
      toast.error(workflowStartRefusalMessage(err));
    }
  }

  /** The hosts as they are now; a list that cannot be read means no host — the start stays local. */
  async function hasConnectedHost(): Promise<boolean> {
    try {
      const hosts = await qc.fetchQuery({ queryKey: RUNNER_HOSTS_QUERY_KEY, queryFn: () => runnerHostsApi.list(), staleTime: 0 });
      return connectedRunnerHosts(hosts).length > 0;
    } catch {
      return false;
    }
  }

  async function apply() {
    if (starting) return;
    setStarting(true);
    try {
      if (!(await hasConnectedHost())) {
        await startLocally();
        return;
      }
      const result = await openModal('workflow-run-place', { workflow: PLAN_EXECUTION_WORKFLOW_NAME, input });
      if (!result) return;
      if (result.place === 'local') {
        await startLocally(result.new);
        return;
      }
      // The window ordered the Run; the list's `runs` carry its state.
      invalidate();
      // M66 `k4f5501k` (2.1.127): both toasts name the Run by its short runId and lead to its page.
      const on = result.run.host.name ?? result.run.host.id;
      const runId = result.run.runId;
      const short = shortRunId(runId);
      toast.success(
        result.run.unconfirmed
          ? `Remote run ${short} sent to ${on}, but the host did not confirm it`
          : `Remote run ${short} started on ${on}`,
        { label: 'View', onClick: () => workspaceNavigation.assign(workspaceRunHref(runId)) },
      );
    } finally {
      setStarting(false);
    }
  }

  if (!last && applied) return null;

  return (
    <span data-plan-apply={planPath} className="inline-flex items-center gap-2 shrink-0">
      {last && (
        <button
          type="button"
          data-plan-workflow-run-badge={last.state}
          data-plan-workflow-run-id={last.id}
          data-plan-workflow-run-thread={last.threadId ?? undefined}
          title={
            last.threadId
              ? `Workflow run ${last.id}: ${last.committedSteps}/${last.totalSteps} steps — open its workflow thread`
              : `Workflow run ${last.id}: ${last.committedSteps}/${last.totalSteps} steps`
          }
          onClick={() => {
            if (last.threadId) openThread(last.threadId, { refreshList: true });
            else void navigate({ to: '/workflow-runs/$id', params: { id: last.id } } as never);
          }}
          className="inline-flex items-center rounded-full font-mono font-semibold tracking-wide"
          style={{
            padding: '1px 7px',
            fontSize: 10.5,
            background: 'var(--c-panel)',
            color: WORKFLOW_RUN_STATE_COLOR[last.state],
            border: '1px solid var(--c-hair)',
          }}
        >
          {WORKFLOW_RUN_STATE_LABEL[last.state]} {last.committedSteps}/{last.totalSteps}
        </button>
      )}
      {!applied && (
        <span data-plan-apply-action>
          <ActionButton
            label={starting ? 'Starting…' : 'Apply plan'}
            disabled={starting || dirIgnored}
            title={
              dirIgnored
                ? `Git ignores ${WORKFLOW_RUNS_DIR}/ — add ${list.data?.unignoreLine ?? ''} to .gitignore`
                : 'Start the plan-execution workflow on this plan'
            }
            onClick={() => void apply()}
          />
        </span>
      )}
    </span>
  );
}
