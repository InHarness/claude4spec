/**
 * 2.1.129 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”) — what the workflow
 * engine brings to the screen of an artifact, whichever workflow ran on it:
 *
 * - `Run workflow…` opens the `workflow-run-place` window with `{ input }`
 *   ({@link useRunWorkflow}). After a local start it invalidates only the
 *   prefixes `['workflow-runs']` and `['workspace-workflow-runs']` (2.2.8,
 *   Brief §12.5: not the thread list, which holds only agent threads) and
 *   opens the run's workflow thread in the agent panel; after an order of a Remote Run it
 *   shows the dispatch toast with „View” to the Remote Run's page.
 * - The badge of the state of the artifact's last run, local
 *   ({@link lastArtifactRun}) or as a Remote Run ({@link artifactRemoteRun}),
 *   from the list `GET /api/workflow-runs`, whichever workflow ran; a local
 *   run's badge shows its `<n> commits` (2.1.129: the row's `commitCount`).
 *   2.1.167 (M66 `nw105qb4`): one badge per artifact — the run with the latest
 *   start ({@link pickArtifactRun}): a local run's `createdAt` against the
 *   moment a Remote Run's `runId` encodes ({@link runIdOrderedAt}), a tie going
 *   to the Remote Run.
 * - `Cancel` of a Remote Run in a state that is not final
 *   ({@link useCancelRemoteRun}): `POST /api/runs/:runId/cancel`, the list of
 *   workflow runs invalidated; a refusal is a toast with the route's message.
 * - {@link ArtifactWorkflowRunBadges}: the one badge and `Cancel` as one
 *   piece, shared by the brief list, the plan page and (2.1.199) the patch
 *   page, so the rule of a badge
 *   click lives in one place.
 * - 2.2.43 (M66 L5 `k4f5501k`, `nw105qb4`, `5mi1wft5`): a local run in the
 *   start queue (`deferred`) shows „Queued”, the trace of an exit without
 *   start (`not-started`) „Not started”. A new start has no workflow thread
 *   until it leaves the queue: a click on its badge calls `openTabItem` and
 *   opens its run screen in the „Workflow runs” tab
 *   ({@link useOpenWorkflowRunScreen}). The badge goes from „Queued” to
 *   „Not started” with the list closed, as the polling of
 *   `['workflow-runs', rootId]` belongs to the query its readers share
 *   (`useWorkflowRunsList`). `Cancel` here stays the Remote Run's: a local
 *   queue entry is cancelled only from the „Workflow runs” tab or the
 *   workflow thread panel.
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
  WORKFLOW_RUNS_LIST_PREFIX,
  WORKSPACE_WORKFLOW_RUNS_PREFIX,
  invalidateWorkflowRunQueries,
} from '../../lib/workflow-runs-api.js';
import { runsApi } from '../../lib/runs-api.js';
import { PROJECT_ID } from '../../lib/api-core.js';
import { useChatStore } from '../../state/chat.js';
import { openModal, toast } from '../../ui/events.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { useOpenThreadInAgentPanel } from './WorkflowThreadPanel.js';
import { workflowStartRefusalMessage } from './WorkflowRunPage.js';
import { workflowInputRunPending } from './WorkflowRunsList.js';
import { WORKFLOW_RUN_STATE_COLOR, WORKFLOW_RUN_STATE_LABEL, workflowRunCommitsLabel } from './workflow-run-labels.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import {
  WORKFLOW_RUNS_TAB_ID,
  queuedAheadLabel,
  workflowRunQueueExitTooltip,
  workspaceWorkflowRunItemKey,
} from './WorkspaceWorkflowRunsTab.js';

/** An artifact of the current screen: the kinds its run input may carry, its project and its path. */
export interface ArtifactRef {
  /** The artifact kind key (`briefs`, `plans`, `patches`) and, for older run files, the declaration's kind (`brief`, `plan`, `patch`). */
  kinds: readonly string[];
  projectId: string;
  path: string;
}

/** Whether a run input is this artifact. */
export function isArtifactInput(input: WorkflowRunInput | undefined, artifact: ArtifactRef): boolean {
  return !!input && artifact.kinds.includes(input.kind) && input.projectId === artifact.projectId && input.path === artifact.path;
}

/** Compares run ids: a new run of an input takes the next suffix of the same base id, so a longer id is later. */
function compareRunIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** The moment a local run started (its run file's `createdAt`) in ms, or `null` when it does not parse. */
function localRunStartedAt(row: WorkflowRunListRow): number | null {
  const t = row.createdAt ? Date.parse(row.createdAt) : NaN;
  return Number.isFinite(t) ? t : null;
}

/**
 * The artifact's last run among the list's rows, of any workflow, or `null`:
 * 2.1.167 (M66 `nw105qb4`) the one with the latest start (`createdAt`); a tie,
 * or a row without a readable `createdAt`, goes by the id — a new run of an
 * input whose run exists takes the next suffix of the same base id, so the
 * later one is the longer id, then the greater among ids of that length.
 */
export function lastArtifactRun(
  rows: readonly WorkflowRunListRow[] | undefined,
  artifact: ArtifactRef,
): WorkflowRunListRow | null {
  const mine = (rows ?? []).filter((r) => isArtifactInput(r.input, artifact));
  if (mine.length === 0) return null;
  return [...mine].sort((a, b) => {
    const ta = localRunStartedAt(a);
    const tb = localRunStartedAt(b);
    if (ta != null && tb != null && ta !== tb) return ta - tb;
    return compareRunIds(a.id, b.id);
  })[mine.length - 1]!;
}

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';

/**
 * The moment a Remote Run was ordered, in ms, as its `runId` encodes it (M55
 * `cfkuz5ub`, `d8r8kkrd`: a lower-case ULID, its first 10 Crockford base32
 * characters the millisecond timestamp), or `null` for an id that is not one.
 * The registry's `created_at` is not this moment: a row rebuilt from its record
 * carries the moment it was rebuilt.
 */
export function runIdOrderedAt(runId: string): number | null {
  const head = runId.slice(0, 10).toLowerCase();
  if (head.length < 10) return null;
  let t = 0;
  for (const ch of head) {
    const v = CROCKFORD.indexOf(ch);
    if (v < 0) return null;
    t = t * 32 + v;
  }
  return t;
}

/** The one run a badge shows for an artifact: its local run or its Remote Run. */
export type ArtifactRunChoice =
  | { kind: 'local'; run: WorkflowRunListRow }
  | { kind: 'remote'; run: WorkflowInputRunRow };

/**
 * 2.1.167 (M66 `nw105qb4`): of the artifact's last local run and its newest
 * Remote Run, the one with the latest start — the local run's `createdAt`
 * against the moment its `runId` encodes; a tie goes to the Remote Run, and so
 * does a pair whose moments cannot both be read. The local run a Remote Run's
 * accepted result brought started after the order, so its own state shows.
 */
export function pickArtifactRun(
  lastRun: WorkflowRunListRow | null,
  run: WorkflowInputRunRow | null,
): ArtifactRunChoice | null {
  if (!lastRun) return run ? { kind: 'remote', run } : null;
  if (!run) return { kind: 'local', run: lastRun };
  const local = localRunStartedAt(lastRun);
  const remote = runIdOrderedAt(run.runId);
  if (local != null && remote != null && local > remote) return { kind: 'local', run: lastRun };
  return { kind: 'remote', run };
}

/**
 * The artifact's newest Remote Run among the list's `runs` (a Remote Run whose
 * artifact from `task` is this artifact), or `null`. The list gives them newest
 * first, so the first match is the newest (2.1.167: a Run row carries no time
 * field of its own).
 */
export function artifactRemoteRun(
  runs: readonly WorkflowInputRunRow[] | undefined,
  artifact: ArtifactRef,
): WorkflowInputRunRow | null {
  const mine = (runs ?? []).filter((r) => isArtifactInput(r.input, artifact));
  return mine[0] ?? null;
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
  return () => invalidateWorkflowRunQueries(qc);
}

/**
 * 2.2.8 (M66 `k4f5501k` „Stan”, Brief §12.5): the prefixes a local start from
 * the `workflow-run-place` window invalidates right after the route answers
 * with `threadId` — only `['workflow-runs']` and `['workspace-workflow-runs']`;
 * the agent panel's thread list is not re-read, as it holds only agent threads.
 */
export const LOCAL_START_INVALIDATED_PREFIXES = [WORKFLOW_RUNS_LIST_PREFIX, WORKSPACE_WORKFLOW_RUNS_PREFIX] as const;

function useInvalidateAfterLocalStart(): () => void {
  const qc = useQueryClient();
  return () => {
    for (const prefix of LOCAL_START_INVALIDATED_PREFIXES) void qc.invalidateQueries({ queryKey: [...prefix] });
  };
}

/**
 * `Run workflow…`: opens the `workflow-run-place` window with `{ input }` and
 * acts on its result — the window itself starts the run or orders it.
 */
export function useRunWorkflow(): { runWorkflow: (input: WorkflowRunInput) => Promise<void>; opening: boolean } {
  const invalidate = useInvalidateWorkflowRuns();
  const invalidateAfterLocalStart = useInvalidateAfterLocalStart();
  const openThread = useOpenThreadInAgentPanel();
  const [opening, setOpening] = useState(false);

  async function runWorkflow(input: WorkflowRunInput) {
    if (opening) return;
    setOpening(true);
    try {
      const result = await openModal('workflow-run-place', { input });
      if (!result) return;
      if (result.place === 'local') {
        invalidateAfterLocalStart();
        // 2.2.43: a queued new start has no thread yet; the queue's toast comes with the start queue UI.
        if (result.started.threadId) openThread(result.started.threadId);
        return;
      }
      invalidate();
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

/** The screen a badge stands on, as its data attributes name it (2.1.199: and the patch page). */
export type ArtifactDataPrefix = 'brief' | 'plan' | 'patch';

const BADGE_CLASS = 'inline-flex items-center rounded-full font-mono font-semibold tracking-wide';

/**
 * 2.2.43 (M66 L5 „Wkład w cudze ekrany”): whether a local run is a start
 * without a workflow thread on this machine in the start queue (`deferred`) or
 * after an exit without start (`not-started`) — a new start has no thread
 * until it leaves the queue.
 */
export function isQueuedRunWithoutThread(row: Pick<WorkflowRunListRow, 'state' | 'threadId'>): boolean {
  return !row.threadId && (row.state === 'deferred' || row.state === 'not-started');
}

/**
 * 2.2.43: opens the run screen of a local run of the project `projectId` in
 * the „Workflow runs” tab — `openTabItem` with the tab's item key — and shows
 * the chat overlay that holds it.
 */
export function useOpenWorkflowRunScreen(): (id: string, projectId?: string) => void {
  const openTabItem = useChatStore((s) => s.openTabItem);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  return (id, projectId = PROJECT_ID) => {
    openTabItem(WORKFLOW_RUNS_TAB_ID, workspaceWorkflowRunItemKey({ where: { kind: 'local' }, projectId, id }));
    setChatOpen(true);
  };
}

/** The tooltip of a queued start's badge: its position or its trace, and where a click leads. */
function queuedRunBadgeTitle(row: WorkflowRunListRow): string {
  const where =
    row.state === 'deferred' && row.queuePosition
      ? queuedAheadLabel(row.queuePosition.ahead)
      : (workflowRunQueueExitTooltip(row.state, row.queueExit) ?? WORKFLOW_RUN_STATE_LABEL[row.state]);
  return `Workflow run ${row.id} (${row.workflowProject}): ${where} — open its run screen`;
}

/**
 * One badge per artifact (2.1.167, M66 `nw105qb4`): of its last local run and
 * its newest Remote Run, the one {@link pickArtifactRun} chooses. A local run's
 * badge shows its state (a `done` run keeps its badge) and progress; a click
 * opens its workflow thread when this machine has one and otherwise opens
 * nothing (e.g. the run an accepted Remote Run's result brought). A Remote
 * Run's badge: a click opens the workflow thread when this machine has one,
 * otherwise the Remote Run's page, ui-view `workspace-run`. `Cancel` stands
 * beside a Remote Run in a state that is not final. The unknown state is not a
 * runner state and has no `Cancel`.
 *
 * Rendered without a wrapper; `dataPrefix` names the screen in the data
 * attributes (`data-<prefix>-workflow-run-badge`, `data-<prefix>-run-badge`,
 * `data-<prefix>-run-cancel`, …).
 */
export function ArtifactWorkflowRunBadges({
  lastRun,
  run,
  dataPrefix,
  projectId = PROJECT_ID,
}: {
  lastRun: WorkflowRunListRow | null;
  run: WorkflowInputRunRow | null;
  dataPrefix: ArtifactDataPrefix;
  /** 2.2.43: the project of the runs list the rows come from — the current one. */
  projectId?: string;
}) {
  const openThread = useOpenThreadInAgentPanel();
  const openRunScreen = useOpenWorkflowRunScreen();
  const { cancel, cancelling } = useCancelRemoteRun();
  const p = dataPrefix;
  const choice = pickArtifactRun(lastRun, run);
  const shownLocal = choice?.kind === 'local' ? choice.run : null;
  const shownRemote = choice?.kind === 'remote' ? choice.run : null;

  return (
    <>
      {shownLocal && (
        <LocalRunBadge
          lastRun={shownLocal}
          p={p}
          onOpen={(threadId) => openThread(threadId, { refreshList: true })}
          onOpenRunScreen={() => openRunScreen(shownLocal.id, projectId)}
        />
      )}
      {shownRemote && (
        <RemoteRunBadge
          run={shownRemote}
          threadId={lastRun?.threadId}
          p={p}
          onOpenThread={(threadId) => openThread(threadId, { refreshList: true })}
        />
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

/**
 * The badge of a local run: a click opens its workflow thread when this machine
 * has one, otherwise nothing. 2.2.43: a queued start without a thread
 * ({@link isQueuedRunWithoutThread}) shows „Queued” / „Not started” alone and
 * a click opens its run screen in the „Workflow runs” tab.
 */
function LocalRunBadge({
  lastRun,
  p,
  onOpen,
  onOpenRunScreen,
}: {
  lastRun: WorkflowRunListRow;
  p: ArtifactDataPrefix;
  onOpen: (threadId: string) => void;
  onOpenRunScreen: () => void;
}) {
  if (isQueuedRunWithoutThread(lastRun)) {
    return (
      <button
        type="button"
        {...{
          [`data-${p}-workflow-run-badge`]: lastRun.state,
          [`data-${p}-workflow-run-id`]: lastRun.id,
        }}
        title={queuedRunBadgeTitle(lastRun)}
        onClick={onOpenRunScreen}
        className={BADGE_CLASS}
        style={{
          padding: '1px 7px',
          fontSize: 10.5,
          background: 'var(--c-panel)',
          color: WORKFLOW_RUN_STATE_COLOR[lastRun.state],
          border: '1px solid var(--c-hair)',
          cursor: 'pointer',
        }}
      >
        {WORKFLOW_RUN_STATE_LABEL[lastRun.state]}
      </button>
    );
  }
  return (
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
            if (lastRun.threadId) onOpen(lastRun.threadId);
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
  );
}

/**
 * The badge of a Remote Run: a click opens the workflow thread when this
 * machine has one, otherwise the Remote Run's page.
 */
function RemoteRunBadge({
  run,
  threadId,
  p,
  onOpenThread,
}: {
  run: WorkflowInputRunRow;
  threadId: string | undefined;
  p: ArtifactDataPrefix;
  onOpenThread: (threadId: string) => void;
}) {
  return (
        <button
          type="button"
          {...{
            [`data-${p}-run-badge`]: run.state,
            [`data-${p}-run-id`]: run.runId,
          }}
          title={`Run ${run.runId} on ${run.host.name ?? run.host.id ?? run.host.hostId}: ${run.state}${run.outcome ? ` (${run.outcome})` : ''}${
            threadId ? ' — open its workflow thread' : ' — open its Remote Run page'
          }`}
          onClick={() => {
            if (threadId) onOpenThread(threadId);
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
  );
}
