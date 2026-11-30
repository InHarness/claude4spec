/**
 * 2.1.103 (M65 — Brief Implementation, L5 `4e4yjrq8`) — the Implementations
 * view (`ui-view` `implementations-list`, url `/implementations`, a project
 * route registered directly): the brief implementations of the code project.
 *
 * Each row: the brief and its spec project, the state (`running`, `waiting`,
 * `interrupted`, `done`) and the progress `committed/all` units. A click opens
 * the implementation page. A new implementation is started by the `Implement`
 * action at a brief of `spec-briefs-list`, not here.
 *
 * States: `empty` — no implementation file yet; `dir-ignored` — git ignores
 * the implementations directory: the view gives the exception line to add to
 * `.gitignore`, and the start is blocked (the `Implement` action reads the same
 * signal).
 *
 * Query `['implementations', rootId]` (2.1.107: keyed by the root of the
 * `implementations` kind), invalidated by a `file:changed` in a root of that
 * kind (`implementationInvalidationFor`).
 */
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Hammer } from 'lucide-react';
import {
  IMPLEMENTATIONS_DIR,
  IMPLEMENTATION_RUN_FINAL_STATES,
  IMPLEMENTATION_RUN_STATE_UNKNOWN,
  type ImplementationListRow,
  type ImplementationRunRow,
  type ImplementationsListResponse,
} from '../../../shared/implementations.js';
import { ApiError } from '../../lib/api-core.js';
import { IMPLEMENTATIONS_QUERY_KEY, implementationsApi } from '../../lib/implementations-api.js';
import { EntityListRow } from '../../host-ui-kit/list/EntityListRow.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { ActionButton } from '../../host-ui-kit/actions/ActionButton.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { IMPLEMENTATION_STATE_COLOR, IMPLEMENTATION_STATE_LABEL } from './implementation-labels.js';
import type { Tag } from '../../../shared/plugin-host/tag.js';

/** While some implementation runs, its statuses move: the list re-reads at this interval. */
export const IMPLEMENTATIONS_RUNNING_POLL_MS = 3000;

/**
 * 2.1.109 (M65 L5 `4e4yjrq8` `Stan`): a Run in a state that is not final moves
 * as well — while the list carries one, the list re-reads. The unknown state (a
 * host that does not answer) is not a runner state and does not keep polling.
 */
export function implementationRunPending(run: Pick<ImplementationRunRow, 'state'>): boolean {
  return run.state !== IMPLEMENTATION_RUN_STATE_UNKNOWN && !IMPLEMENTATION_RUN_FINAL_STATES.includes(run.state);
}

export function runningPollInterval(
  data: { data: ImplementationListRow[]; runs?: ImplementationRunRow[] } | { state: string } | undefined,
): number | false {
  if (!data) return false;
  if ('state' in data) return data.state === 'running' ? IMPLEMENTATIONS_RUNNING_POLL_MS : false;
  if (data.data.some((r) => r.state === 'running')) return IMPLEMENTATIONS_RUNNING_POLL_MS;
  return (data.runs ?? []).some(implementationRunPending) ? IMPLEMENTATIONS_RUNNING_POLL_MS : false;
}

/** The query of the list, shared by the view and the `Implement` action of `spec-briefs-list`. */
export function useImplementationsList(enabled = true) {
  return useQuery<ImplementationsListResponse>({
    queryKey: IMPLEMENTATIONS_QUERY_KEY,
    queryFn: () => implementationsApi.list(),
    enabled,
    refetchInterval: (query) => runningPollInterval(query.state.data),
  });
}

const NO_TAGS: ReadonlyMap<string, Tag> = new Map();

export function ImplementationsList() {
  const list = useImplementationsList();
  const navigate = useNavigate();

  let body;
  if (list.isPending) {
    body = (
      <div data-implementations-state="loading">
        <LoadingState lines={4} height={14} />
      </div>
    );
  } else if (list.isError) {
    body = (
      <div data-implementations-state="error">
        <EmptyState
          title="Could not read the implementations."
          hint={list.error instanceof ApiError ? `${list.error.code}: ${list.error.message}` : String(list.error)}
          action={<ActionButton label="Retry" onClick={() => void list.refetch()} />}
        />
      </div>
    );
  } else {
    const { data: rows, dirIgnored, unignoreLine } = list.data;
    body = (
      <>
        {dirIgnored && <DirIgnoredNotice line={unignoreLine} />}
        {rows.length === 0 ? (
          <div data-implementations-state="empty">
            <EmptyState
              title="No implementations yet."
              hint="Start one with Implement at a brief in Spec briefs."
              action={<ActionButton label="Open Spec briefs" onClick={() => void navigate({ to: '/spec-briefs' })} />}
            />
          </div>
        ) : (
          <div data-implementations-rows>
            {rows.map((r) => (
              <EntityListRow
                key={r.id}
                icon={Hammer}
                tagLookup={NO_TAGS}
                onClick={() => void navigate({ to: '/implementations/$id', params: { id: r.id } })}
              >
                <ImplementationRowBody row={r} />
              </EntityListRow>
            ))}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div className="flex items-center gap-3 px-8 py-4" style={{ borderBottom: '1px solid var(--c-hair)' }}>
        <Hammer size={18} style={{ color: 'var(--c-accent)' }} />
        <h2 className="text-[18px] font-semibold tracking-tight" style={{ color: 'var(--c-ink)' }}>
          Implementations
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

function ImplementationRowBody({ row }: { row: ImplementationListRow }) {
  return (
    <span data-implementation-row={row.id} data-state={row.state} className="flex items-baseline gap-2 flex-wrap">
      <span className="text-[13px] font-mono font-semibold truncate" style={{ color: 'var(--c-ink)' }}>
        {row.id}
      </span>
      <span data-implementation-brief className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
        {row.brief.path} · {row.brief.projectId}
      </span>
      <ImplementationStateBadge state={row.state} />
      <span data-implementation-progress className="text-[11.5px] font-mono" style={{ color: 'var(--c-subtle)' }}>
        {row.committedUnits}/{row.totalUnits} units
      </span>
    </span>
  );
}

export function ImplementationStateBadge({ state }: { state: ImplementationListRow['state'] }) {
  return (
    <span data-implementation-state-badge={state}>
      <Badge label={IMPLEMENTATION_STATE_LABEL[state]} mono small foreground={IMPLEMENTATION_STATE_COLOR[state]} />
    </span>
  );
}

/** State `dir-ignored`: the line to add to `.gitignore`; a start is refused until it is there. */
export function DirIgnoredNotice({ line }: { line: string }) {
  return (
    <div
      data-implementations-state="dir-ignored"
      className="rounded-md px-4 py-3 mb-4 text-[13px]"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-red, #c45a3b)', color: 'var(--c-ink)' }}
    >
      <div>Git ignores {IMPLEMENTATIONS_DIR}/ in this repository, so no implementation can start.</div>
      <div className="mt-1" style={{ color: 'var(--c-muted)' }}>
        Add this line to <span className="font-mono">.gitignore</span>:{' '}
        <code data-implementations-unignore-line className="font-mono" style={{ color: 'var(--c-ink)' }}>
          {line}
        </code>
      </div>
    </div>
  );
}
