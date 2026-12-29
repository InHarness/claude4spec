/**
 * 2.1.129 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”, ui-view `plan-page`) —
 * the workflow engine's fragment on the plan page. M63 brings nothing to the
 * screen any more (M63 `sfwtdmhw`): its `Apply plan` gave way to
 * `Run workflow…`, which does not depend on which workflow runs.
 *
 * - `Run workflow…` (always, in the page's action bar) opens the
 *   `workflow-run-place` window with `{ input }`, `input` = `{ kind: "plans",
 *   projectId: <this project>, path: <plan> }` ({@link planWorkflowInput} with
 *   `useRunWorkflow`); after a local start the agent panel opens the run's
 *   workflow thread.
 * - {@link PlanWorkflowRunBadges} (the header): the badge of the plan's last
 *   run, local — its state (a `done` run keeps its badge) and progress; a click
 *   opens its workflow thread when this machine has one — and the badge of the
 *   plan's newest Remote Run (a Remote Run whose artifact from `task` is this
 *   plan): a click opens the workflow thread when this machine has one,
 *   otherwise the page of this Remote Run (ui-view `workspace-run`).
 * - `Cancel` beside a Remote Run in a state that is not final; a refusal is a
 *   toast with the route's message. The unknown state (a host that does not
 *   answer) is not a runner state and has no `Cancel`.
 *
 * 2.1.167 (M66 `nw105qb4`): the header shows one of the two badges — the run
 * with the latest start, a tie going to the Remote Run. The badge and `Cancel`
 * are the shared `ArtifactWorkflowRunBadges`.
 *
 * 2.2.8 (M66 `9n0avtp1`): in a project without the subject `plans` the
 * action, the badge and `Cancel` are gone with their provider — on the plan
 * page and on the plans list ({@link useHasPlanWorkflowRuns}).
 *
 * 2.2.43 (M66 L5 `k4f5501k`, `nw105qb4`, `5mi1wft5`): the shared
 * `ArtifactWorkflowRunBadges` shows „Queued” for `deferred` and „Not started”
 * for `not-started`; a click on the badge of a new start without a workflow
 * thread opens its run screen in the „Workflow runs” tab. The badge goes from
 * „Queued” to „Not started” with the list closed, through the polling of
 * `['workflow-runs', rootId]` in `useWorkflowRunsList`, the query it reads.
 * `Cancel` stays the Remote Run's.
 */
import type { WorkflowRunInput } from '../../../shared/workflow-runs.js';
import { PROJECT_ID } from '../../lib/api-core.js';
import { hasPlansCapability } from '../../lib/capabilities.js';
import { useConfig } from '../../hooks/useConfig.js';
import { useWorkflowRunsList } from '../../lib/workflow-runs-api.js';
import { ArtifactWorkflowRunBadges, artifactRemoteRun, lastArtifactRun, type ArtifactRef } from './RunWorkflowAction.js';

/** The artifact kind key of a plan — the `plans` root kind (M66 `vhzwphy5`). */
export const PLAN_INPUT_ROOT_KIND = 'plans';
/** The declaration's kind an older run file keeps for a plan input. */
export const PLAN_INPUT_KIND = 'plan';

/** The input of a workflow run on a plan of the project `projectId` (the current one by default). */
export function planWorkflowInput(planPath: string, projectId: string = PROJECT_ID): WorkflowRunInput {
  return { kind: PLAN_INPUT_ROOT_KIND, projectId, path: planPath };
}

/** The plan as an artifact a run input or a Remote Run's artifact may name. */
export function planArtifact(planPath: string, projectId: string = PROJECT_ID): ArtifactRef {
  return { kinds: [PLAN_INPUT_ROOT_KIND, PLAN_INPUT_KIND], projectId, path: planPath };
}

/**
 * Whether the plan screens show the fragment: M66 `9n0avtp1` — without the
 * subject `plans` the action, the badge and `Cancel` go with their provider.
 */
export function useHasPlanWorkflowRuns(): boolean {
  return hasPlansCapability(useConfig().data?.capabilities);
}

/**
 * The header's part of the fragment: the badge of the plan's last run (local
 * or Remote Run, any workflow) and `Cancel`. Nothing when the plan has no run
 * or the project has no subject `plans`.
 */
export function PlanWorkflowRunBadges({ planPath, projectId = PROJECT_ID }: { planPath: string; projectId?: string }) {
  const visible = useHasPlanWorkflowRuns();
  const list = useWorkflowRunsList(visible);
  if (!visible) return null;

  const artifact = planArtifact(planPath, projectId);
  const lastRun = lastArtifactRun(list.data?.data, artifact);
  const run = artifactRemoteRun(list.data?.runs, artifact);
  if (!lastRun && !run) return null;

  return (
    <span data-plan-workflow-runs={planPath} className="inline-flex items-center gap-2 shrink-0">
      <ArtifactWorkflowRunBadges lastRun={lastRun} run={run} dataPrefix="plan" projectId={projectId} />
    </span>
  );
}
