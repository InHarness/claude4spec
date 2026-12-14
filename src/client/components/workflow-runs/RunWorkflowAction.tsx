/**
 * 2.1.129 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”) — what the workflow
 * engine brings to the screen of an artifact, whichever workflow ran on it:
 *
 * - `Run workflow…` opens the `workflow-run-place` window with `{ input }`
 *   ({@link useRunWorkflow}). After a local start it invalidates the agent
 *   panel's thread list and the prefixes `['workflow-runs']` and
 *   `['workspace-workflow-runs']` (2.1.161) and opens the run's
 *   workflow thread in the agent panel; after an order of a Remote Run it
 *   shows the dispatch toast with „View” to the Remote Run's page.
 * - The badge of the state of the artifact's last run, local
 *   ({@link lastArtifactRun}) or as a Remote Run ({@link artifactRemoteRun}),
 *   from the list `GET /api/workflow-runs`, whichever workflow ran; a local
 *   run's badge shows its `<n> commits` (2.1.129: the row's `commitCount`).
 * - `Cancel` of a Remote Run in a state that is not final
 *   ({@link useCancelRemoteRun}): `POST /api/runs/:runId/cancel`, the list of
 *   workflow runs invalidated; a refusal is a toast with the route's message.
 * - {@link ArtifactWorkflowRunBadges}: the two badges and `Cancel` as one
 *   piece, shared by the brief list and the plan page, so the rule of a badge
 *   click lives in one place.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  WORKFLOW_INPUT_RUN_STATE_UNKNOWN,
  type WorkflowInputRunRow,
  type WorkflowRunInput,
  type WorkflowRunListRow,
} from '../../../shared/workflow-runs.js';
import type { RunStartedResponse } from '../../../shared/runs.js';
import {
  WORKFLOW_RUN_DETAIL_PREFIX,
  WORKFLOW_RUNS_LIST_PREFIX,
  WORKSPACE_WORKFLOW_RUNS_PREFIX,
} from '../../lib/workflow-runs-api.js';
import { runsApi } from '../../lib/runs-api.js';
import { openModal, toast } from '../../ui/events.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { useOpenThreadInAgentPanel } from './WorkflowThreadPanel.js';
import { workflowStartRefusalMessage } from './WorkflowRunPage.js';
import { workflowInputRunPending } from './WorkflowRunsList.js';
import { WORKFLOW_RUN_STATE_COLOR, WORKFLOW_RUN_STATE_LABEL, workflowRunCommitsLabel } from './workflow-run-labels.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';

/** An artifact of the current screen: the kinds its run input may carry, its project and its path. */
export interface ArtifactRef {
  /** The artifact kind key (`briefs`, `plans`) and, for older run files, the declaration's kind (`brief`, `plan`). */
  kinds: readonly string[];
  projectId: string;
  path: string;
}

/** Whether a run input is this artifact. */
export function isArtifactInput(input: WorkflowRunInput | undefined, artifact: ArtifactRef): boolean {
  return !!input && artifact.kinds.includes(input.kind) && input.projectId === artifact.projectId && input.path === artifact.path;
}

/**
 * The artifact's last run among the list's rows, of any workflow, or `null`. A
 * new run of an input whose run exists takes the next suffix of the same base
 * id, so the last one is the longest id, then the greatest among ids of that
 * length.
 */
export function lastArtifactRun(
  rows: readonly WorkflowRunListRow[] | undefined,
  artifact: ArtifactRef,
): WorkflowRunListRow | null {
  const mine = (rows ?? []).filter((r) => isArtifactInput(r.input, artifact));
  if (mine.length === 0) return null;
  return [...mine].sort((a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[mine.length - 1]!;
}

/**
 * The artifact's newest Remote Run among the list's `runs` (a Remote Run whose
 * artifact from `task` is this artifact), or `null`. The list gives them newest
 * first; `createdAt` decides should it not.
 */
export function artifactRemoteRun(
  runs: readonly WorkflowInputRunRow[] | undefined,
  artifact: ArtifactRef,
): WorkflowInputRunRow | null {
  const mine = (runs ?? []).filter((r) => isArtifactInput(r.input, artifact));
  if (mine.length === 0) return null;
  return mine.reduce((newest, r) => (r.createdAt > newest.createdAt ? r : newest), mine[0]!);
}

/** The colour of a Remote Run badge: a Run still moving, a finished one, or one whose host did not answer. */
export function remoteRunBadgeColor(run: WorkflowInputRunRow): string {
  if (run.state === WORKFLOW_INPUT_RUN_STATE_UNKNOWN) return 'var(--c-muted)';
  if (workflowInputRunPending(run)) return 'var(--c-accent)';
  if (run.outcome === 'failed') return 'var(--c-red, #c45a3b)';
  if (run.outcome === 'partial') return 'var(--c-yellow-ink)';
  return 'var(--c-green)';
}

/** The Remote Run badge's words: `Run <state>`, and the outcome of a finished Run. */
export function remoteRunBadgeLabel(run: Pick<WorkflowInputRunRow, 'state' | 'outcome'>): string {
  return run.outcome ? `Run ${run.state} · ${run.outcome}` : `Run ${run.state}`;
}

/** The dispatch toast of a Remote Run ordered in the window (M66 `k4f5501k`, M55 `cfkuz5ub`). */
export function toastRemoteRunOrdered(run: RunStartedResponse): void {
  const on = run.host.name ?? run.host.id;
  const short = shortRunId(run.runId);
  toast.success(
    run.unconfirmed
      ? `Remote run ${short} sent to ${on}, but the host did not confirm it`
      : `Remote run ${short} started on ${on}`,
    { label: 'View', onClick: () => workspaceNavigation.assign(workspaceRunHref(run.runId)) },
  );
}

/**
 * The prefixes a start, an order or a `Cancel` invalidates right after the
 * route answers; 2.1.161 (M66 `k4f5501k` „Stan”): and
 * `['workspace-workflow-runs']`, the windows of the chat list's „Workflow runs” tab.
 */
function useInvalidateWorkflowRuns(): () => void {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUNS_LIST_PREFIX] });
    void qc.invalidateQueries({ queryKey: [...WORKFLOW_RUN_DETAIL_PREFIX] });
    void qc.invalidateQueries({ queryKey: [...WORKSPACE_WORKFLOW_RUNS_PREFIX] });
  };
}

/**
 * `Run workflow…`: opens the `workflow-run-place` window with `{ input }` and
 * acts on its result — the window itself starts the run or orders it.
 */
export function useRunWorkflow(): { runWorkflow: (input: WorkflowRunInput) => Promise<void>; opening: boolean } {
  const invalidate = useInvalidateWorkflowRuns();
  const openThread = useOpenThreadInAgentPanel();
  const [opening, setOpening] = useState(false);

  async function runWorkflow(input: WorkflowRunInput) {
    if (opening) return;
    setOpening(true);
    try {
      const result = await openModal('workflow-run-place', { input });
      if (!result) return;
      invalidate();
      if (result.place === 'local') {
        // M66 `Stan`: the thread list of the agent panel is re-read before the thread opens.
        openThread(result.started.threadId, { refreshList: true });
        return;
      }
      toastRemoteRunOrdered(result.run);
    } finally {
      setOpening(false);
    }
  }

  return { runWorkflow, opening };
}

/** `Cancel` of a Remote Run: a refusal is a toast with the route's own (English) message. */
export function useCancelRemoteRun(): { cancel: (runId: string) => Promise<void>; cancelling: string | null } {
  const invalidate = useInvalidateWorkflowRuns();
  const [cancelling, setCancelling] = useState<string | null>(null);

  async function cancel(runId: string) {
    if (cancelling) return;
    setCancelling(runId);
    try {
      await runsApi.cancel(runId);
      invalidate();
    } catch (err) {
      toast.error(workflowStartRefusalMessage(err));
    } finally {
      setCancelling(null);
    }
  }

  return { cancel, cancelling };
}

const BADGE_CLASS = 'inline-flex items-center rounded-full font-mono font-semibold tracking-wide';

/**
 * The badge of the artifact's last run, local (its state — a `done` run keeps
 * its badge — and progress; a click opens its workflow thread when this machine
 * has one), the badge of its newest Remote Run (a click opens the workflow
 * thread when this machine has one, otherwise the Remote Run's page, ui-view
 * `workspace-run`) and `Cancel` beside a Remote Run in a state that is not
 * final. The unknown state is not a runner state and has no `Cancel`.
 *
 * Rendered without a wrapper; `dataPrefix` names the screen in the data
 * attributes (`data-<prefix>-workflow-run-badge`, `data-<prefix>-run-badge`,
 * `data-<prefix>-run-cancel`, …).
 */
export function ArtifactWorkflowRunBadges({
  lastRun,
  run,
  dataPrefix,
}: {
  lastRun: WorkflowRunListRow | null;
  run: WorkflowInputRunRow | null;
  dataPrefix: 'brief' | 'plan';
}) {
  const openThread = useOpenThreadInAgentPanel();
  const { cancel, cancelling } = useCancelRemoteRun();
  const p = dataPrefix;

  return (
    <>
      {lastRun && (
        <button
          type="button"
          {...{
            [`data-${p}-workflow-run-badge`]: lastRun.state,
            [`data-${p}-workflow-run-id`]: lastRun.id,
            [`data-${p}-workflow-run-thread`]: lastRun.threadId ?? undefined,
          }}
          title={
            lastRun.threadId
              ? `Workflow run ${lastRun.id} (${lastRun.workflowProject}): ${workflowRunCommitsLabel(lastRun.commitCount)} — open its workflow thread`
              : `Workflow run ${lastRun.id} (${lastRun.workflowProject}): ${workflowRunCommitsLabel(lastRun.commitCount)} — no workflow thread on this machine`
          }
          onClick={() => {
            if (lastRun.threadId) openThread(lastRun.threadId, { refreshList: true });
          }}
          className={BADGE_CLASS}
          style={{
            padding: '1px 7px',
            fontSize: 10.5,
            background: 'var(--c-panel)',
            color: WORKFLOW_RUN_STATE_COLOR[lastRun.state],
            border: '1px solid var(--c-hair)',
            cursor: lastRun.threadId ? 'pointer' : 'default',
          }}
        >
          {WORKFLOW_RUN_STATE_LABEL[lastRun.state]} · {workflowRunCommitsLabel(lastRun.commitCount)}
        </button>
      )}
      {run && (
        <button
          type="button"
          {...{
            [`data-${p}-run-badge`]: run.state,
            [`data-${p}-run-id`]: run.runId,
          }}
          title={`Run ${run.runId} on ${run.host.name ?? run.host.id ?? run.host.hostId}: ${run.state}${run.outcome ? ` (${run.outcome})` : ''}${
            lastRun?.threadId ? ' — open its workflow thread' : ' — open its Remote Run page'
          }`}
          onClick={() => {
            if (lastRun?.threadId) openThread(lastRun.threadId, { refreshList: true });
            else workspaceNavigation.assign(workspaceRunHref(run.runId));
          }}
          className={BADGE_CLASS}
          style={{
            padding: '1px 7px',
            fontSize: 10.5,
            background: 'var(--c-panel)',
            color: remoteRunBadgeColor(run),
            border: '1px solid var(--c-hair)',
            cursor: 'pointer',
          }}
        >
          {remoteRunBadgeLabel(run)}
        </button>
      )}
      {run && workflowInputRunPending(run) && (
        <span {...{ [`data-${p}-run-cancel`]: run.runId }}>
          <ActionButton
            label={cancelling === run.runId ? 'Cancelling…' : 'Cancel'}
            disabled={cancelling != null}
            title={`Cancel Run ${run.runId}`}
            onClick={() => void cancel(run.runId)}
          />
        </span>
      )}
    </>
  );
}
