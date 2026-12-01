/**
 * 2.1.103 (M65 L5 `4e4yjrq8` „Wkład w cudze ekrany”) — M65's fragment in
 * `spec-briefs-list`: at a brief, the `Implement` action and the badge of the
 * state of its implementation. Visible only where the project has M65's
 * capability (`code-write`); the host screen decides nothing about it.
 *
 * `Implement` sends `{ brief: { projectId, path } }` to `POST
 * /api/implementations`. A `202` opens the implementation page; a refusal is a
 * toast with the route's own (English) message. While git ignores the
 * implementations directory the action is blocked and names the line to add.
 * The badge shows the state of the brief's implementation and opens its page.
 *
 * 2.1.109 (M65 `4e4yjrq8`, `m737nwsx`): the implementation is the same process
 * on this machine and in a Run — the Run is a place, not a mode. `Implement`
 * reads the workspace's runner hosts (`['runner-hosts']`): with at least one
 * host whose status is `connected` it opens the `implementation-place` window
 * (`Locally` selected first; a host orders a Run through `POST /api/runs`);
 * without one — or when the hosts cannot be read — it starts locally with no
 * window. A second badge shows the state of the brief's newest implementation
 * Run, taken from the implementations list (`runs`), before the Run's result
 * comes back to the code.
 *
 * 2.1.111 (M65 `4e4yjrq8`, endpoint `post-api-runs-run-id-cancel`): beside the
 * badge of a Run in a state that is not final, a `Cancel` action cancels the
 * Run through `POST /api/runs/:runId/cancel` and invalidates the
 * implementations list; a refusal is a toast with the route's own message. The
 * unknown state (a host that does not answer) is not a runner state and has no
 * `Cancel`.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  IMPLEMENTATIONS_DIR,
  IMPLEMENTATION_RUN_STATE_UNKNOWN,
  implementationStartBody,
  type ImplementationListRow,
  type ImplementationRunRow,
} from '../../../shared/implementations.js';
import { IMPLEMENTATIONS_LIST_PREFIX, implementationsApi } from '../../lib/implementations-api.js';
import { RUNNER_HOSTS_QUERY_KEY, connectedRunnerHosts, runnerHostsApi } from '../../lib/runner-hosts.js';
import { runsApi } from '../../lib/runs-api.js';
import { openModal, toast } from '../../ui/events.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { IMPLEMENTATION_STATE_COLOR, IMPLEMENTATION_STATE_LABEL } from './implementation-labels.js';
import { startRefusalMessage } from './ImplementationPage.js';
import { implementationRunPending } from './ImplementationsList.js';

/** The colour of a Run badge: a Run still moving, a finished one, or one whose host did not answer. */
function runBadgeColor(run: ImplementationRunRow): string {
  if (run.state === IMPLEMENTATION_RUN_STATE_UNKNOWN) return 'var(--c-muted)';
  if (implementationRunPending(run)) return 'var(--c-accent)';
  if (run.outcome === 'failed') return 'var(--c-red, #c45a3b)';
  if (run.outcome === 'partial') return 'var(--c-yellow-ink)';
  return 'var(--c-green)';
}

/** The Run badge's words: `Run <state>`, and the outcome of a finished Run. */
export function runBadgeLabel(run: Pick<ImplementationRunRow, 'state' | 'outcome'>): string {
  return run.outcome ? `Run ${run.state} · ${run.outcome}` : `Run ${run.state}`;
}

export function BriefImplementAction({
  projectId,
  briefPath,
  implementation,
  run = null,
  dirIgnored,
  unignoreLine,
}: {
  projectId: string;
  briefPath: string;
  /** The brief's implementation (`implementationOfBrief`), or `null`. */
  implementation: ImplementationListRow | null;
  /** The brief's newest implementation Run (`implementationRunOfBrief`), or `null`. */
  run?: ImplementationRunRow | null;
  dirIgnored: boolean;
  unignoreLine: string;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  async function cancelRun(runId: string) {
    setCancelling(true);
    try {
      await runsApi.cancel(runId);
      void qc.invalidateQueries({ queryKey: [...IMPLEMENTATIONS_LIST_PREFIX] });
    } catch (err) {
      toast.error(startRefusalMessage(err));
    } finally {
      setCancelling(false);
    }
  }

  async function startLocally() {
    try {
      const started = await implementationsApi.start(implementationStartBody({ projectId, path: briefPath }));
      void qc.invalidateQueries({ queryKey: [...IMPLEMENTATIONS_LIST_PREFIX] });
      void navigate({ to: '/implementations/$id', params: { id: started.id } });
    } catch (err) {
      toast.error(startRefusalMessage(err));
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
    setStarting(true);
    try {
      if (!(await hasConnectedHost())) {
        await startLocally();
        return;
      }
      const result = await openModal('implementation-place', { specProjectId: projectId, briefPath });
      if (!result) return;
      if (result.place === 'local') {
        await startLocally();
        return;
      }
      // The window ordered the Run; its badge follows from the list's `runs`.
      void qc.invalidateQueries({ queryKey: [...IMPLEMENTATIONS_LIST_PREFIX] });
      const on = result.run.host.name ?? result.run.host.id;
      toast.success(
        result.run.unconfirmed
          ? `Run ${result.run.runId} ordered on ${on} — the host has not confirmed it yet.`
          : `Run ${result.run.runId} ordered on ${on}.`,
      );
    } finally {
      setStarting(false);
    }
  }

  return (
    <span data-brief-implement={briefPath} className="flex items-center gap-2 shrink-0">
      {implementation && (
        <button
          type="button"
          data-brief-implementation-badge={implementation.state}
          title={`Implementation ${implementation.id}: ${implementation.committedUnits}/${implementation.totalUnits} units`}
          onClick={() => void navigate({ to: '/implementations/$id', params: { id: implementation.id } })}
          className="inline-flex items-center rounded-full font-mono font-semibold tracking-wide"
          style={{
            padding: '1px 7px',
            fontSize: 10.5,
            background: 'var(--c-panel)',
            color: IMPLEMENTATION_STATE_COLOR[implementation.state],
            border: '1px solid var(--c-hair)',
          }}
        >
          {IMPLEMENTATION_STATE_LABEL[implementation.state]} {implementation.committedUnits}/{implementation.totalUnits}
        </button>
      )}
      {run && (
        <span
          data-brief-run-badge={run.state}
          data-brief-run-id={run.runId}
          title={`Run ${run.runId} on ${run.host.name ?? run.host.id ?? run.host.hostId}: ${run.state}${run.outcome ? ` (${run.outcome})` : ''}`}
          className="inline-flex items-center rounded-full font-mono font-semibold tracking-wide"
          style={{
            padding: '1px 7px',
            fontSize: 10.5,
            background: 'var(--c-panel)',
            color: runBadgeColor(run),
            border: '1px solid var(--c-hair)',
          }}
        >
          {runBadgeLabel(run)}
        </span>
      )}
      {run && implementationRunPending(run) && (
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
          title={dirIgnored ? `Git ignores ${IMPLEMENTATIONS_DIR}/ — add ${unignoreLine} to .gitignore` : undefined}
          onClick={() => void implement()}
        />
      </span>
    </span>
  );
}
