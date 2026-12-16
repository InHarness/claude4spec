/**
 * 2.1.124 (M55 L5 `odxso9ah`, ui-view `workspace-runs`) — the workspace screen
 * `/workspace/runs`: the Remote Runs ordered from this workspace on this
 * machine. A WORKSPACE route, outside the project prefix; it reads only
 * `GET /api/workspace/runs` (spec-operation `list-runs`) and
 * `GET /api/workspace/runner-hosts`.
 *
 * Queries (M55 L5 „Stan”):
 * - `['remote-runs', { before }]` — the windows of the list; the next window
 *   („Load older”) is read with the cursor `before` = the runId of the last
 *   loaded row;
 * - `['runner-hosts']` — the host labels of the rows.
 *
 * 2.1.127: one Remote Run has its own page (ui-view `workspace-run`), so the
 * list no longer takes a `runId`; the `Active / Finished / All` filter (`?show`)
 * works over the loaded windows only and adds no query. The helpers shared
 * with the page of one Remote Run live in `remote-runs-shared.ts`.
 *
 * Polling: a window is read again every 5 s while one of its rows is in a
 * non-terminal state, every 30 s while one has a `readError` „State unknown”
 * or (2.1.158) a shadow `pending`, and not at all otherwise.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { RUNNER_HOSTS_QUERY_KEY, runnerHostsApi } from '../../lib/runner-hosts.js';
import { formatServerDate } from '../../lib/server-time.js';
import { workspaceRunsApi, type RemoteRunRow, type WorkspaceRunsPage as RunsWindow } from '../../lib/workspace-runs-api.js';
import { type WorkspaceRunsShow, shortRunId, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { openModal } from '../../ui/events.js';
import { CopyRunIdButton } from './CopyRunIdButton.js';
import { useWorkspace } from '../../hooks/useWorkspace.js';
import {
  ANSWER_RUN_LABEL,
  CANCEL_RUN_LABEL,
  CONTINUE_RUN_LABEL,
  GONE_LABEL,
  OPEN_SHADOW_LABEL,
  SHADOW_ACCEPTED_LABEL,
  SHADOW_FILTERED_LABEL,
  SHADOW_MISSING_LABEL,
  SHADOW_PENDING_LABEL,
  SHADOW_SUPERSEDED_LABEL,
  STATE_UNKNOWN_LABEL,
  formatDuration,
  hostLabelOf,
  isAnswerable,
  isCancellable,
  isContinuable,
  isNonTerminal,
  isStateUnknown,
  isWaitingHandoff,
  matchesRunsShow,
  parentsWithContinuationInProgress,
  projectHasPages,
  remoteRunContinueProps,
  remoteRunInputHref,
  remoteRunShadowHref,
  remoteRunsPollInterval,
  remoteRunsWindowKey,
  stopLabelOf,
} from './remote-runs-shared.js';

/** The screen states (ui-view `workspace-runs` → `states`). */
export const RUNS_EMPTY_MESSAGE = 'No remote runs in this workspace.';
export const RUNS_FILTER_EMPTY_MESSAGE = 'No matching runs in the loaded runs.';

/** The action that reads the next (older) window of the list. */
export const LOAD_OLDER_LABEL = 'Load older';

/** The options of the list filter, in the order of the toggle; `undefined` = All. */
export const RUNS_FILTER_OPTIONS: ReadonlyArray<{ value: WorkspaceRunsShow | undefined; label: string; id: string }> = [
  { value: 'active', label: 'Active', id: 'active' },
  { value: 'finished', label: 'Finished', id: 'finished' },
  { value: undefined, label: 'All', id: 'all' },
];

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface WorkspaceRunsPageProps {
  /** 2.1.127 `?show` — the list filter (`active` / `finished`); absent = All. */
  show?: WorkspaceRunsShow;
  /** Called when the user picks a filter; the route writes it to `?show`. */
  onShowChange?: (show: WorkspaceRunsShow | undefined) => void;
}

export function WorkspaceRunsPage({ show, onShowChange }: WorkspaceRunsPageProps) {
  // The cursors of the loaded windows: the first window has none, each next
  // one the runId of the last row of the window before it.
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  // The filter follows `?show`; without a route handler it is kept locally.
  const [filter, setFilter] = useState<WorkspaceRunsShow | undefined>(show);
  useEffect(() => {
    setFilter(show);
  }, [show]);
  const pickFilter = (next: WorkspaceRunsShow | undefined) => {
    setFilter(next);
    onShowChange?.(next);
  };

  const hostsQuery = useQuery({
    queryKey: RUNNER_HOSTS_QUERY_KEY,
    queryFn: () => runnerHostsApi.list(),
  });

  const windows = useQueries({
    queries: cursors.map((before) => ({
      queryKey: remoteRunsWindowKey(before),
      queryFn: () => workspaceRunsApi.list(before ? { before } : {}),
      refetchInterval: (query: { state: { data?: RunsWindow } }) => remoteRunsPollInterval(query.state.data?.data),
    })),
  });

  const first = windows[0];
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: RemoteRunRow[] = [];
    for (const w of windows) {
      for (const row of w.data?.data ?? []) {
        if (seen.has(row.runId)) continue;
        seen.add(row.runId);
        out.push(row);
      }
    }
    return out;
  }, [windows]);
  const shown = useMemo(() => rows.filter((row) => matchesRunsShow(row, filter)), [rows, filter]);
  // 2.1.149: a continuation is always newer than its parent, so it lies in the
  // windows loaded before the parent's; the filter does not narrow this check.
  const continuing = useMemo(() => parentsWithContinuationInProgress(rows), [rows]);
  const total = first?.data?.total ?? 0;
  const lastWindow = windows[windows.length - 1];
  const loadingMore = cursors.length > 1 && !!lastWindow?.isLoading;
  const lastRow = rows[rows.length - 1];
  const hasMore = !!first?.data && rows.length < total && !!lastRow && !loadingMore && !lastWindow?.isError;

  const loadOlder = () => {
    if (!lastRow) return;
    setCursors((c) => (c.includes(lastRow.runId) ? c : [...c, lastRow.runId]));
  };

  const hosts = hostsQuery.data;

  // A filtered view always carries „Load older”: the windows are ordered by
  // runId, not by state, so a matching row may lie in a window not read yet.
  // With nothing older to read the action stands disabled.
  const loadOlderAction =
    hasMore || (filter && !loadingMore) ? (
      <button
        type="button"
        className="self-start text-[12.5px] underline disabled:no-underline disabled:opacity-50"
        style={{ color: 'var(--c-ink)' }}
        onClick={loadOlder}
        disabled={!hasMore}
        data-testid="runs-load-older"
      >
        {LOAD_OLDER_LABEL}
      </button>
    ) : null;

  const moreError =
    lastWindow?.isError && cursors.length > 1 ? (
      <div role="alert" className="text-[12px]" style={{ color: 'var(--c-danger, #b42318)' }} data-testid="runs-more-error">
        {errorMessage(lastWindow.error)}
      </div>
    ) : null;

  let body;
  if (!first || first.isLoading) {
    body = (
      <div data-testid="runs-loading" aria-busy="true">
        <LoadingState lines={4} height={18} />
      </div>
    );
  } else if (first.isError) {
    body = (
      <div
        data-testid="runs-error"
        role="alert"
        className="rounded-lg px-4 py-3 text-[13px]"
        style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair-strong)', color: 'var(--c-danger, #b42318)' }}
      >
        {errorMessage(first.error)}
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div data-testid="runs-empty">
        <EmptyState title={RUNS_EMPTY_MESSAGE} />
      </div>
    );
  } else if (shown.length === 0) {
    body = (
      <div className="flex flex-col gap-2" data-testid="runs-filter-empty">
        <EmptyState title={RUNS_FILTER_EMPTY_MESSAGE} />
        {moreError}
        {loadingMore && <LoadingState lines={2} height={18} />}
        {loadOlderAction}
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-2" data-testid="remote-runs-list">
        <RunsTableHeader />
        {shown.map((row) => (
          <RemoteRunRowView
            key={row.runId}
            row={row}
            hostLabel={hostLabelOf(row, hosts)}
            continuable={(isContinuable(row) || isAnswerable(row)) && !continuing.has(row.runId)}
          />
        ))}
        {moreError}
        {loadingMore && <LoadingState lines={2} height={18} />}
        {loadOlderAction}
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-auto nice-scroll flex flex-col gap-4 px-8 py-6" data-testid="workspace-runs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[18px] font-semibold" style={{ color: 'var(--c-ink)' }}>
          Remote runs
        </h1>
        <RunsFilterToggle value={filter} onChange={pickFilter} />
      </div>
      {body}
    </div>
  );
}

/** The `Active / Finished / All` toggle (ui-view `workspace-runs` → „Filtr”). */
function RunsFilterToggle({
  value,
  onChange,
}: {
  value: WorkspaceRunsShow | undefined;
  onChange: (next: WorkspaceRunsShow | undefined) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Filter remote runs"
      className="inline-flex overflow-hidden rounded-md text-[12px]"
      style={{ border: '1px solid var(--c-hair-strong)' }}
      data-testid="runs-filter"
      data-show={value ?? 'all'}
    >
      {RUNS_FILTER_OPTIONS.map((opt) => {
        const pressed = opt.value === value;
        return (
          <button
            key={opt.id}
            type="button"
            className="px-3 py-1"
            style={{
              background: pressed ? 'var(--c-ink)' : 'var(--c-card)',
              color: pressed ? 'var(--c-card)' : 'var(--c-ink)',
            }}
            aria-pressed={pressed}
            onClick={() => onChange(opt.value)}
            data-testid={`runs-filter-${opt.id}`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** The column headings, in the order of ui-view `workspace-runs` → „Kolumny wiersza”. */
export const RUN_COLUMNS = ['Run', 'Ordered', 'Workflow', 'Input', 'Host', 'State', 'Time', 'Result', 'Stop signal'] as const;

const ROW_GRID =
  'grid grid-cols-[minmax(110px,0.9fr)_minmax(130px,1fr)_minmax(90px,1fr)_minmax(120px,1.4fr)_minmax(90px,1fr)_minmax(80px,0.8fr)_minmax(110px,1fr)_minmax(140px,1.6fr)_minmax(70px,0.6fr)] gap-3 items-start';

function RunsTableHeader() {
  return (
    <div className={`${ROW_GRID} px-3 text-[11px] uppercase tracking-wide`} style={{ color: 'var(--c-subtle)' }}>
      {RUN_COLUMNS.map((c) => (
        <div key={c}>{c}</div>
      ))}
    </div>
  );
}

/**
 * A row time as local date and time. `createdAt` is the registry's
 * `datetime('now')` (SQLite, UTC without a zone); the runner's times are ISO
 * with a zone — `formatServerDate` reads both as the same instant. An
 * unparseable value shows as is.
 */
function formatTime(iso: string | undefined): string {
  if (!iso) return '';
  return formatServerDate(iso, { time: true, fallback: iso });
}

/** The current time, ticking every second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

const LINK_STYLE = { color: 'var(--c-ink)', textDecoration: 'underline' } as const;
const MUTED_STYLE = { color: 'var(--c-subtle)' } as const;

/** A link to the page of a Remote Run: the short runId as its label, the full runId in the tooltip. */
function RunLink({ runId, testId = 'run-link' }: { runId: string; testId?: string }) {
  return (
    <a href={workspaceRunHref(runId)} title={runId} style={LINK_STYLE} className="font-mono" data-testid={testId}>
      {shortRunId(runId)}
    </a>
  );
}

/** The runId cell: the short label linking to the run page, the full runId in the tooltip and the copy button. */
function RunIdCell({ row }: { row: RemoteRunRow }) {
  return (
    <div className="flex flex-col gap-0.5" data-testid="run-id">
      <RunLink runId={row.runId} testId="run-page-link" />
      <CopyRunIdButton runId={row.runId} testId="run-id-copy" />
      {row.parentRunId && (
        <div className="text-[11.5px]" style={MUTED_STYLE} data-testid="run-continues">
          continues <RunLink runId={row.parentRunId} />
        </div>
      )}
    </div>
  );
}

/**
 * The input cell: a plan is a link to its plan page and (2.1.199) a patch a
 * link to its patch page, both in a new tab; any other artifact its path.
 * M66 `9n0avtp1`: in a project without the capability `pages` the patch page
 * is no target — the path stays plain text, the row stays.
 */
function InputCell({ row }: { row: RemoteRunRow }) {
  const projects = useWorkspace().data?.projects;
  const artifact = row.artifact;
  if (!artifact) return <div data-testid="run-input" />;
  const href = remoteRunInputHref(artifact, { pages: projectHasPages(projects, artifact.projectId) });
  if (href) {
    return (
      <div className="break-all" data-testid="run-input">
        <a href={href} target="_blank" rel="noopener noreferrer" style={LINK_STYLE}>
          {artifact.path}
        </a>
      </div>
    );
  }
  return (
    <div className="break-all" data-testid="run-input">
      {artifact.path}
    </div>
  );
}

/** The state cell: the state, or „Gone” with the message, or „State unknown” with the code. */
function StateCell({ row }: { row: RemoteRunRow }) {
  if (row.readError) {
    const gone = !isStateUnknown(row);
    return (
      <div data-testid="run-state" data-read-error={row.readError.code} title={row.readError.message}>
        <span className="font-semibold" data-testid={gone ? 'run-gone' : 'run-state-unknown'}>
          {gone ? GONE_LABEL : STATE_UNKNOWN_LABEL}
        </span>
        <div className="text-[11.5px] break-words" style={MUTED_STYLE}>
          {gone ? row.readError.message : row.readError.code}
        </div>
      </div>
    );
  }
  return <div data-testid="run-state">{row.state ?? ''}</div>;
}

/** The time cell: in a non-terminal state the time since `startedAt` and the time left to `deadline`. */
function TimeCell({ row, now }: { row: RemoteRunRow; now: number }) {
  if (!isNonTerminal(row)) return <div data-testid="run-time" />;
  const started = row.startedAt ? Date.parse(row.startedAt) : NaN;
  const deadline = row.deadline ? Date.parse(row.deadline) : NaN;
  return (
    <div data-testid="run-time" className="flex flex-col">
      {!Number.isNaN(started) && <span>{formatDuration(now - started)} elapsed</span>}
      {!Number.isNaN(deadline) && <span style={MUTED_STYLE}>{formatDuration(deadline - now)} left</span>}
    </div>
  );
}

/**
 * The result cell: the outcome with its reason and the master's hint; for a
 * `failed` report also the report's `code` from `handoff` (its `message` is on
 * the page of the Remote Run).
 */
function ResultCell({ row }: { row: RemoteRunRow }) {
  if (row.readError) return <div data-testid="run-result" />;
  const head = [row.outcome, row.reason].filter(Boolean).join(' — ');
  return (
    <div data-testid="run-result" className="break-words">
      {head}
      {row.handoff?.code && (
        <div className="font-mono text-[11.5px]" data-testid="run-handoff-code">
          {row.handoff.code}
        </div>
      )}
      {row.reasonHint && (
        <div className="text-[11.5px]" style={MUTED_STYLE} data-testid="run-reason-hint">
          {row.reasonHint}
        </div>
      )}
    </div>
  );
}

/** The shadow's action or label, by `shadow.status`. */
function ShadowLine({ row }: { row: RemoteRunRow }) {
  const shadow = row.shadow;
  if (!shadow) return null;
  switch (shadow.status) {
    case 'visible':
      return (
        <a href={remoteRunShadowHref(row.runId)} style={LINK_STYLE} data-testid="run-open-shadow">
          {OPEN_SHADOW_LABEL}
        </a>
      );
    case 'accepted':
      return <span data-testid="run-shadow-label">{SHADOW_ACCEPTED_LABEL}</span>;
    case 'superseded':
      return (
        <span data-testid="run-shadow-label">
          {SHADOW_SUPERSEDED_LABEL}{' '}
          {(shadow.supersededBy ?? []).map((child, i) => (
            <span key={child}>
              {i > 0 && ', '}
              <RunLink runId={child} />
            </span>
          ))}
        </span>
      );
    case 'filtered':
      return <span data-testid="run-shadow-label">{SHADOW_FILTERED_LABEL}</span>;
    case 'missing':
      return <span data-testid="run-shadow-label">{SHADOW_MISSING_LABEL}</span>;
    case 'pending':
      return <span data-testid="run-shadow-label">{SHADOW_PENDING_LABEL}</span>;
    default:
      return null;
  }
}

/** A finished Remote Run waiting on a question: the handoff's summary (the reason and the question), next to Answer… (2.1.193). */
function WaitingHandoff({ row }: { row: RemoteRunRow }) {
  return (
    <div className="flex flex-col gap-1" data-testid="run-waiting">
      {row.handoff?.summary && (
        <div className="whitespace-pre-wrap break-words" data-testid="run-handoff-summary">
          {row.handoff.summary}
        </div>
      )}
    </div>
  );
}

/** One row of the list. */
function RemoteRunRowView({ row, hostLabel, continuable }: { row: RemoteRunRow; hostLabel: string; continuable: boolean }) {
  const now = useNow(isNonTerminal(row));
  const waiting = isWaitingHandoff(row);
  const hasShadow = !!row.shadow && !row.readError;
  const cancellable = isCancellable(row);
  const openCancel = () => {
    void openModal('remote-run-cancel', { runId: row.runId, state: row.state ?? '', hostLabel });
  };
  const openContinue = () => {
    // 2.1.193: Continue (interrupted) and Answer… (waiting) open the same window.
    void openModal('remote-run-continue', remoteRunContinueProps(row, hostLabel));
  };
  return (
    <div
      className="flex flex-col gap-2 rounded-lg px-3 py-2 text-[12.5px]"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)', color: 'var(--c-ink)' }}
      data-testid="remote-run-row"
      data-run-id={row.runId}
    >
      <div className={ROW_GRID}>
        <RunIdCell row={row} />
        <div data-testid="run-ordered">{formatTime(row.createdAt)}</div>
        <div data-testid="run-workflow">{row.workflow ?? ''}</div>
        <InputCell row={row} />
        <div>{hostLabel}</div>
        <StateCell row={row} />
        <TimeCell row={row} now={now} />
        <ResultCell row={row} />
        <div data-testid="run-stop-signal">{stopLabelOf(row)}</div>
      </div>
      {(hasShadow || waiting || cancellable || continuable) && (
        <div className="flex flex-col gap-1 border-t pt-2" style={{ borderColor: 'var(--c-hair)' }}>
          {cancellable && (
            <div>
              <button
                type="button"
                className="text-[12px] underline"
                style={{ color: 'var(--c-danger, #b42318)' }}
                onClick={openCancel}
                data-testid="run-cancel"
              >
                {CANCEL_RUN_LABEL}
              </button>
            </div>
          )}
          {continuable && (
            <div>
              <button
                type="button"
                className="text-[12px] underline"
                style={{ color: 'var(--c-ink)' }}
                onClick={openContinue}
                data-testid={waiting ? 'run-answer' : 'run-continue'}
              >
                {waiting ? ANSWER_RUN_LABEL : CONTINUE_RUN_LABEL}
              </button>
            </div>
          )}
          {hasShadow && (
            <div data-testid="run-shadow" data-shadow-status={row.shadow!.status}>
              <ShadowLine row={row} />
            </div>
          )}
          {waiting && <WaitingHandoff row={row} />}
        </div>
      )}
    </div>
  );
}
