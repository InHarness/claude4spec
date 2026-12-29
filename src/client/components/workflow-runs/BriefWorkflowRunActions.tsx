/**
 * 2.1.129 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”, ui-view `briefs-list`) —
 * the workflow engine's fragment at a brief of the `/briefs` list. It does not
 * depend on which workflow ran (M65 `4e4yjrq8` brings nothing here any more —
 * its `Implement` action gave way to `Run workflow…`) and stands in every
 * project with briefs, whether or not it admits brief implementation
 * (the subjects `sources` + `commands` + `briefs`).
 *
 * - `Run workflow…` (always) opens the `workflow-run-place` window with
 *   `{ input }`, `input` = `{ kind: "briefs", projectId: <this project>, path:
 *   <brief> }`; after a local start the agent panel opens the run's workflow
 *   thread.
 * - The badge of the brief's last run, local: its state (a `done` run keeps
 *   its badge) and progress; a click opens its workflow thread when this
 *   machine has one.
 * - The badge of the brief's newest Remote Run (a Remote Run whose artifact
 *   from `task` is this brief): a click opens the workflow thread when this
 *   machine has one, otherwise the page of this Remote Run (ui-view
 *   `workspace-run`).
 * - `Cancel` beside a Remote Run in a state that is not final; a refusal is a
 *   toast with the route's message. The unknown state (a host that does not
 *   answer) is not a runner state and has no `Cancel`.
 *
 * 2.1.167 (M66 `nw105qb4`): the row shows one of the two badges — the run with
 * the latest start, a tie going to the Remote Run. The badge and `Cancel` are
 * the shared `ArtifactWorkflowRunBadges`.
 *
 * 2.2.43 (M66 L5 `k4f5501k`): the shared `ArtifactWorkflowRunBadges` shows
 * „Queued” for `deferred`, „Not started” for `not-started`, and a new start
 * without a workflow thread opens its run screen in the „Workflow runs” tab;
 * `Cancel` stays the Remote Run's.
 */
import type { WorkflowInputRunRow, WorkflowRunInput, WorkflowRunListRow } from '../../../shared/workflow-runs.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { ArtifactWorkflowRunBadges, useRunWorkflow, type ArtifactRef } from './RunWorkflowAction.js';

/** The artifact kind key of a brief — the `briefs` root kind (M66 `vhzwphy5`). */
export const BRIEF_INPUT_ROOT_KIND = 'briefs';
/** The declaration's kind an older run file keeps for a brief input. */
export const BRIEF_INPUT_KIND = 'brief';

/** The input of a workflow run on a brief of the project `projectId` (the current one). */
export function briefWorkflowInput(projectId: string, briefPath: string): WorkflowRunInput {
  return { kind: BRIEF_INPUT_ROOT_KIND, projectId, path: briefPath };
}

/** The brief as an artifact a run input or a Remote Run's artifact may name. */
export function briefArtifact(projectId: string, briefPath: string): ArtifactRef {
  return { kinds: [BRIEF_INPUT_ROOT_KIND, BRIEF_INPUT_KIND], projectId, path: briefPath };
}

export function BriefWorkflowRunActions({
  projectId,
  briefPath,
  lastRun = null,
  run = null,
}: {
  projectId: string;
  briefPath: string;
  /** The brief's last run of the workflow runs list (`lastArtifactRun`), any workflow, or `null`. */
  lastRun?: WorkflowRunListRow | null;
  /** The brief's newest Remote Run of the list's `runs` (`artifactRemoteRun`), or `null`. */
  run?: WorkflowInputRunRow | null;
}) {
  const { runWorkflow, opening } = useRunWorkflow();

  return (
    <span data-brief-workflow-runs={briefPath} className="flex items-center gap-2 shrink-0">
      <ArtifactWorkflowRunBadges lastRun={lastRun} run={run} dataPrefix="brief" />
      <span data-brief-run-workflow-action>
        <ActionButton
          label="Run workflow…"
          disabled={opening}
          title="Choose a workflow to run on this brief, and where"
          onClick={() => void runWorkflow(briefWorkflowInput(projectId, briefPath))}
        />
      </span>
    </span>
  );
}
