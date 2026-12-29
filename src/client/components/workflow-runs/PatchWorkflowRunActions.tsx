/**
 * 2.1.199 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”, ui-view `patch-page`) —
 * the workflow engine's fragment on the patch page. The page only keeps the
 * places; what stands there is described here and does not depend on which
 * workflow runs.
 *
 * - {@link PatchRunWorkflowAction} (always, beside „Change spec according to
 *   patch”) opens the `workflow-run-place` window with `{ input }`, `input` =
 *   `{ kind: "patches", projectId: <this project>, path: <patch> }`
 *   ({@link patchWorkflowInput} with `useRunWorkflow`); after a local start the
 *   agent panel opens the run's workflow thread. It is not a variant of
 *   „Change spec according to patch”: that one opens a `patch` thread, this
 *   one starts a workflow run whose input is the patch.
 * - {@link PatchWorkflowRunBadges} (the header): the one badge of the patch's
 *   last run — local or a Remote Run whose artifact from `task` is this patch,
 *   the one with the latest start (M66 `nw105qb4`, `pickArtifactRun`) — and
 *   `Cancel` beside a Remote Run in a state that is not final
 *   (`POST /api/runs/:runId/cancel`, the list invalidated, a refusal a toast).
 *   Nothing when the patch has no run.
 *
 * M66 `9n0avtp1` (2.2.8): in a project without the subject `patches` all of
 * it is gone ({@link useHasPatchWorkflowRuns}) — here and at the patch rows
 * of the releases screen, which render {@link PatchWorkflowRunBadges}.
 *
 * 2.2.43 (M66 L5 `k4f5501k`): the shared `ArtifactWorkflowRunBadges` shows
 * „Queued” for `deferred`, „Not started” for `not-started`, and a new start
 * without a workflow thread opens its run screen in the „Workflow runs” tab;
 * `Cancel` stays the Remote Run's.
 */
import type { WorkflowRunInput } from '../../../shared/workflow-runs.js';
import { PROJECT_ID } from '../../lib/api-core.js';
import { hasPatchesCapability } from '../../lib/capabilities.js';
import { useConfig } from '../../hooks/useConfig.js';
import { useWorkflowRunsList } from '../../lib/workflow-runs-api.js';
import {
  ArtifactWorkflowRunBadges,
  artifactRemoteRun,
  lastArtifactRun,
  useRunWorkflow,
  type ArtifactRef,
} from './RunWorkflowAction.js';

/** The artifact kind key of a patch — the `patches` root kind (M23 `yp20j51v`). */
export const PATCH_INPUT_ROOT_KIND = 'patches';
/** The declaration's kind a run file may keep for a patch input. */
export const PATCH_INPUT_KIND = 'patch';

/** The input of a workflow run on a patch of the project `projectId` (the current one by default). */
export function patchWorkflowInput(patchPath: string, projectId: string = PROJECT_ID): WorkflowRunInput {
  return { kind: PATCH_INPUT_ROOT_KIND, projectId, path: patchPath };
}

/** The patch as an artifact a run input or a Remote Run's artifact may name. */
export function patchArtifact(patchPath: string, projectId: string = PROJECT_ID): ArtifactRef {
  return { kinds: [PATCH_INPUT_ROOT_KIND, PATCH_INPUT_KIND], projectId, path: patchPath };
}

/**
 * Whether the patch page shows the fragment: M66 `9n0avtp1` — without the
 * subject `patches` the action, the badge and `Cancel` go with their provider.
 */
export function useHasPatchWorkflowRuns(): boolean {
  return hasPatchesCapability(useConfig().data?.capabilities);
}

/** `Run workflow…` on the patch page, in the footer beside „Change spec according to patch”. */
export function PatchRunWorkflowAction({ patchPath, projectId = PROJECT_ID }: { patchPath: string; projectId?: string }) {
  const { runWorkflow, opening } = useRunWorkflow();
  if (!useHasPatchWorkflowRuns()) return null;

  return (
    <button
      type="button"
      data-patch-run-workflow-action
      onClick={() => void runWorkflow(patchWorkflowInput(patchPath, projectId))}
      disabled={opening}
      className="text-[12.5px] px-3 py-1.5 rounded btn-ghost"
      style={{
        color: 'var(--c-ink)',
        border: '1px solid var(--c-hair-strong)',
        opacity: opening ? 0.6 : 1,
      }}
      title="Choose a workflow to run on this patch, and where"
    >
      Run workflow…
    </button>
  );
}

/**
 * The header's part of the fragment: the badge of the patch's last run (local
 * or Remote Run, any workflow) and `Cancel`. Nothing when the patch has no run
 * or the project has no subject `patches`.
 */
export function PatchWorkflowRunBadges({ patchPath, projectId = PROJECT_ID }: { patchPath: string; projectId?: string }) {
  const visible = useHasPatchWorkflowRuns();
  const list = useWorkflowRunsList(visible);
  if (!visible) return null;

  const artifact = patchArtifact(patchPath, projectId);
  const lastRun = lastArtifactRun(list.data?.data, artifact);
  const run = artifactRemoteRun(list.data?.runs, artifact);
  if (!lastRun && !run) return null;

  return (
    <span data-patch-workflow-runs={patchPath} className="inline-flex items-center gap-2 shrink-0">
      <ArtifactWorkflowRunBadges lastRun={lastRun} run={run} dataPrefix="patch" projectId={projectId} />
    </span>
  );
}
