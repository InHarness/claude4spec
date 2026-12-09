/**
 * 2.1.103 (M65 L5 `4e4yjrq8` „Wkład w cudze ekrany”) — M65's fragment in
 * `spec-briefs-list`: at a brief, the `Implement` action and the badge of the
 * state of its implementation. Visible only where the project has M65's
 * capability (`code-write`); the host screen decides nothing about it.
 *
 * 2.1.115 (M65 `4e4yjrq8`): the implementation of a brief is a run of the
 * workflow `brief-implementation` in the workflow engine (M66). `Implement`
 * starts it through the engine's place window (`workflow-run-place`, M66
 * `k4f5501k`) with `{ workflow: "brief-implementation", input }`, the input
 * being `{ kind: "brief", projectId: <spec project>, path: <brief> }`: with at
 * least one runner host whose status is `connected` it opens the window
 * (`Locally` selected first; a host orders a Remote Run with the brief as its
 * artifact through `POST /api/runs`, in the one order shape of every workflow;
 * the window's `New run` goes to the local start as `new`), without one — or when the hosts cannot be read —
 * it starts locally with no window. A local start sends `{ workflowProject, input }`
 * to `POST /api/workflow-runs` and opens the run's workflow thread (`threadId`
 * of the answer) in the agent panel; a refusal is a toast with the route's own
 * (English) message. When the brief's last run is `done`, the start asks for a
 * new run (`new: true`). While git ignores the runs directory the action is
 * blocked and names the line to add.
 *
 * The badges read only the workflow runs list (`GET /api/workflow-runs`): the
 * first shows the state of the brief's last `brief-implementation` run (a
 * `done` run keeps its badge) and, on a click, opens the run's workflow thread
 * in the agent panel when the row carries `threadId` — a run with no workflow
 * thread on this machine opens nothing. The second shows the state of the
 * brief's newest Run among the list's `runs` (a Run whose input is this brief),
 * before its result comes back; beside a Run in a state that is not final, a
 * `Cancel` action cancels it through `POST /api/runs/:runId/cancel`, a refusal
 * being a toast with the route's own message. The unknown state (a host that
 * does not answer) is not a runner state and has no `Cancel`.
 *
 * 2.1.124 (M65 `4e4yjrq8`): a click on the Run badge opens the run's workflow
 * thread when this machine has one (`threadId` of the brief's last run), and
 * otherwise the workspace Remote runs list with `?runId=<runId>`.
 *
 * 2.1.127 (M65 `4e4yjrq8`, M66 `k4f5501k`): the Run badge with no workflow
 * thread on this machine opens the page of this Remote Run
 * (`workspaceRunHref`); the dispatch toasts name the Run by its short runId and
 * their „View” opens that page too.
 *
 * 2.1.121 (M65 `4e4yjrq8`): the host screen is `briefs-list` (`/briefs`) of
 * the codebase project — the briefs live in its own `briefs` root, so the
 * input is `{ projectId: <the current project>, path: <the brief> }`. The
 * `spec-briefs-list` view is gone.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  WORKFLOW_INPUT_RUN_STATE_UNKNOWN,
  WORKFLOW_RUNS_DIR,
  type WorkflowInputRunRow,
  type WorkflowRunInput,
  type WorkflowRunListRow,
} from '../../../shared/workflow-runs.js';
import { WORKFLOW_RUN_DETAIL_PREFIX, WORKFLOW_RUNS_LIST_PREFIX, workflowRunsApi } from '../../lib/workflow-runs-api.js';
import { RUNNER_HOSTS_QUERY_KEY, connectedRunnerHosts, runnerHostsApi } from '../../lib/runner-hosts.js';
import { runsApi } from '../../lib/runs-api.js';
import { openModal, toast } from '../../ui/events.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { useOpenThreadInAgentPanel } from '../workflow-runs/WorkflowThreadPanel.js';
import { workflowStartRefusalMessage } from '../workflow-runs/WorkflowRunPage.js';
import { workflowInputRunPending } from '../workflow-runs/WorkflowRunsList.js';
import { WORKFLOW_RUN_STATE_COLOR, WORKFLOW_RUN_STATE_LABEL } from '../workflow-runs/workflow-run-labels.js';

/** The workflow M65 declares in the engine (M65 `zz8f1kjj`). */
export const BRIEF_IMPLEMENTATION_WORKFLOW_NAME = 'brief-implementation';
/** The input kind of that workflow: a brief of the current codebase project. */
export const BRIEF_INPUT_KIND = 'brief';
/** 2.1.129 (M66 `vhzwphy5`): the artifact kind key a v3 run file keeps for that input — the `briefs` root kind. */
export const BRIEF_INPUT_ROOT_KIND = 'briefs';

/** A run input of a brief: the v3 artifact kind key or the declaration's kind of an older run file. */
export function isBriefInputKind(kind: string): boolean {
  return kind === BRIEF_INPUT_KIND || kind === BRIEF_INPUT_ROOT_KIND;
}

/** The input of a `brief-implementation` run on a brief of the project `projectId` (the current one). */
export function briefWorkflowInput(projectId: string, briefPath: string): WorkflowRunInput {
  return { kind: BRIEF_INPUT_KIND, projectId, path: briefPath };
}

function isBriefInput(input: WorkflowRunInput | undefined, brief: { projectId: string; path: string }): boolean {
  return !!input && isBriefInputKind(input.kind) && input.projectId === brief.projectId && input.path === brief.path;
}

/**
 * The brief's last `brief-implementation` run among the workflow runs list's
 * rows, or `null`. A new run of an input whose run exists takes the next
 * suffix of the same base id, so the last one is the longest id, then the
 * greatest among ids of that length.
 */
export function lastBriefImplementationRun(
  rows: readonly WorkflowRunListRow[] | undefined,
  brief: { projectId: string; path: string },
): WorkflowRunListRow | null {
  const mine = (rows ?? []).filter((r) => r.workflow === BRIEF_IMPLEMENTATION_WORKFLOW_NAME && isBriefInput(r.input, brief));
  if (mine.length === 0) return null;
  return [...mine].sort((a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[mine.length - 1]!;
}

/**
 * The brief's newest Run among the workflow runs list's `runs` (Remote Runs
 * whose artifact from `task` is a workflow input of this project — 2.1.116, M65
 * `4e4yjrq8`: here the Remote Run whose artifact is this brief), or `null`.
 * The list gives them newest first; `createdAt` decides should it not.
 */
export function briefInputRun(
  runs: readonly WorkflowInputRunRow[] | undefined,
  brief: { projectId: string; path: string },
): WorkflowInputRunRow | null {
  const mine = (runs ?? []).filter((r) => isBriefInput(r.input, brief));
  if (mine.length === 0) return null;
  return mine.reduce((newest, r) => (r.createdAt > newest.createdAt ? r : newest), mine[0]!);
}

/** The colour of a Run badge: a Run still moving, a finished one, or one whose host did not answer. */
function runBadgeColor(run: WorkflowInputRunRow): string {
  if (run.state === WORKFLOW_INPUT_RUN_STATE_UNKNOWN) return 'var(--c-muted)';
  if (workflowInputRunPending(run)) return 'var(--c-accent)';
  if (run.outcome === 'failed') return 'var(--c-red, #c45a3b)';
  if (run.outcome === 'partial') return 'var(--c-yellow-ink)';
  return 'var(--c-green)';
}

/** The Run badge's words: `Run <state>`, and the outcome of a finished Run. */
export function runBadgeLabel(run: Pick<WorkflowInputRunRow, 'state' | 'outcome'>): string {
  return run.outcome ? `Run ${run.state} · ${run.outcome}` : `Run ${run.state}`;
}

export function BriefImplementAction({
  projectId,
  briefPath,
  lastRun = null,
  run = null,
  dirIgnored,
  unignoreLine,
}: {
  projectId: string;
  briefPath: string;
  /** The brief's last `brief-implementation` run of the workflow runs list (`lastBriefImplementationRun`), or `null`. */
  lastRun?: WorkflowRunListRow | null;
  /** The brief's newest Run of the workflow runs list's `runs` (`briefInputRun`), or `null`. */
  run?: WorkflowInputRunRow | null;
  /** Git ignores the workflow runs directory (`GET /api/workflow-runs` `dirIgnored`). */
  dirIgnored: boolean;
  unignoreLine: string;
}) {
  const qc = useQueryClient();
  const openThread = useOpenThreadInAgentPanel();
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const input = briefWorkflowInput(projectId, briefPath);

  function invalidate() {
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUN_DETAIL_PREFIX] });
  }

  async function cancelRun(runId: string) {
    setCancelling(true);
    try {
      await runsApi.cancel(runId);
      invalidate();
    } catch (err) {
      toast.error(workflowStartRefusalMessage(err));
    } finally {
      setCancelling(false);
    }
  }

  /** `newRun` — the window's `New run` option; a `done` last run asks for a new run anyway. */
  async function startLocally(newRun = false) {
    try {
      const started = await workflowRunsApi.start({
        // 2.1.129 (M66): a workflow is addressed by its Workflow project; until
        // the start window lists them (u11) its id is the workflow's name.
        workflowProject: BRIEF_IMPLEMENTATION_WORKFLOW_NAME,
        input,
        ...(newRun || lastRun?.state === 'done' ? { new: true } : {}),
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

  async function implement() {
    if (starting) return;
    setStarting(true);
    try {
      if (!(await hasConnectedHost())) {
        await startLocally();
        return;
      }
      const result = await openModal('workflow-run-place', { workflow: BRIEF_IMPLEMENTATION_WORKFLOW_NAME, input });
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

  return (
    <span data-brief-implement={briefPath} className="flex items-center gap-2 shrink-0">
      {lastRun && (
        <button
          type="button"
          data-brief-implementation-badge={lastRun.state}
          data-brief-workflow-run-id={lastRun.id}
          data-brief-workflow-run-thread={lastRun.threadId ?? undefined}
          title={
            lastRun.threadId
              ? `Workflow run ${lastRun.id}: ${lastRun.committedSteps}/${lastRun.totalSteps} steps — open its workflow thread`
              : `Workflow run ${lastRun.id}: ${lastRun.committedSteps}/${lastRun.totalSteps} steps — no workflow thread on this machine`
          }
          onClick={() => {
            // A run with no workflow thread on this machine opens nothing.
            if (lastRun.threadId) openThread(lastRun.threadId, { refreshList: true });
          }}
          className="inline-flex items-center rounded-full font-mono font-semibold tracking-wide"
          style={{
            padding: '1px 7px',
            fontSize: 10.5,
            background: 'var(--c-panel)',
            color: WORKFLOW_RUN_STATE_COLOR[lastRun.state],
            border: '1px solid var(--c-hair)',
            cursor: lastRun.threadId ? 'pointer' : 'default',
          }}
        >
          {WORKFLOW_RUN_STATE_LABEL[lastRun.state]} {lastRun.committedSteps}/{lastRun.totalSteps}
        </button>
      )}
      {run && (
        <button
          type="button"
          data-brief-run-badge={run.state}
          data-brief-run-id={run.runId}
          title={`Run ${run.runId} on ${run.host.name ?? run.host.id ?? run.host.hostId}: ${run.state}${run.outcome ? ` (${run.outcome})` : ''}${
            lastRun?.threadId ? ' — open its workflow thread' : ' — open its Remote Run page'
          }`}
          onClick={() => {
            // 2.1.124 (M65 `4e4yjrq8`): the workflow thread when this machine has one,
            // otherwise the page of this Remote Run (2.1.127, workspaceRunHref).
            if (lastRun?.threadId) openThread(lastRun.threadId, { refreshList: true });
            else workspaceNavigation.assign(workspaceRunHref(run.runId));
          }}
          className="inline-flex items-center rounded-full font-mono font-semibold tracking-wide"
          style={{
            padding: '1px 7px',
            fontSize: 10.5,
            background: 'var(--c-panel)',
            color: runBadgeColor(run),
            border: '1px solid var(--c-hair)',
            cursor: 'pointer',
          }}
        >
          {runBadgeLabel(run)}
        </button>
      )}
      {run && workflowInputRunPending(run) && (
        <span data-brief-run-cancel={run.runId}>
          <ActionButton
            label={cancelling ? 'Cancelling…' : 'Cancel'}
            disabled={cancelling}
            title={`Cancel Run ${run.runId}`}
            onClick={() => void cancelRun(run.runId)}
          />
        </span>
      )}
      <span data-brief-implement-action>
        <ActionButton
          label={starting ? 'Starting…' : 'Implement'}
          disabled={starting || dirIgnored}
          title={
            dirIgnored
              ? `Git ignores ${WORKFLOW_RUNS_DIR}/ — add ${unignoreLine} to .gitignore`
              : 'Start the brief-implementation workflow on this brief'
          }
          onClick={() => void implement()}
        />
      </span>
    </span>
  );
}
