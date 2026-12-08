/**
 * 2.1.124 (M55 L5 `odxso9ah`, ui-view `workspace-runs`) — the workspace screen
 * `/workspace/runs`: the Remote Runs ordered from this workspace on this
 * machine. A WORKSPACE route, outside the project prefix; it reads only
 * `GET /api/workspace/runs` (spec-operation `list-runs`) and
 * `GET /api/workspace/runner-hosts`.
 *
 * Queries (M55 L5 „Stan”):
 * - `['remote-runs', { before }]` — the windows of the list; the next window is
 *   read with the cursor `before` = the runId of the last loaded row;
 * - `['remote-runs', { runId }]` — „Linked run”, a `?runId` outside the loaded
 *   windows, read through the same route with the filter `runId`;
 * - `['runner-hosts']` — the host labels of the rows.
 *
 * Polling: a window (and the Linked run) is read again every 5 s while one of
 * its rows is in a non-terminal state, every 30 s while one has a `readError`
 * „State unknown”, and not at all otherwise.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { RUNNER_HOSTS_QUERY_KEY, runnerHostName, runnerHostsApi, type RunnerHostResponse } from '../../lib/runner-hosts.js';
import { workspaceRunsApi, type RemoteRunRow, type WorkspaceRunsPage as RunsWindow } from '../../lib/workspace-runs-api.js';
import { type WorkspaceRunsShow, workspaceRunHref, workspaceShadowsHref } from '../../lib/workspace-shadows.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { openModal } from '../../ui/events.js';

/** The prefix of every query of this screen (invalidated after a cancel). */
export const REMOTE_RUNS_QUERY_KEY = ['remote-runs'] as const;

/** The key of one window of the list; the first window has no cursor. */
export function remoteRunsWindowKey(before: string | undefined) {
  return ['remote-runs', { before }] as const;
}

/** The key of „Linked run”. */
export function remoteRunsLinkedKey(runId: string) {
  return ['remote-runs', { runId }] as const;
}

/** Poll intervals of M55 L5 „Stan”. */
export const REMOTE_RUNS_ACTIVE_POLL_MS = 5_000;
export const REMOTE_RUNS_UNKNOWN_POLL_MS = 30_000;

/** The screen states (ui-view `workspace-runs` → `states`). */
export const RUNS_EMPTY_MESSAGE = 'No remote runs in this workspace.';
export const LINKED_RUN_HEADING = 'Linked run';

/** The known non-terminal states — Cancel stands on them and they keep the 5 s poll. */
export const NON_TERMINAL_STATES: ReadonlySet<string> = new Set(['queued', 'preparing', 'running']);

/**
 * The `readError` codes of a Remote Run that is gone: the row is labelled
 * „Gone” with the `message` and is terminal. Every other code is
 * „State unknown”.
 */
export const GONE_READ_ERROR_CODES: ReadonlySet<string> = new Set([
  'RUN_UNTRACEABLE',
  'RUN_HOST_WITHOUT_RUNS',
  'RUN_UNKNOWN',
  'RUN_HOST_NOT_FOUND',
  'RUN_RECORD_UNREADABLE',
]);

/** Whether a row's state could not be read for a reason that may pass („State unknown”). */
export function isStateUnknown(row: RemoteRunRow): boolean {
  return !!row.readError && !GONE_READ_ERROR_CODES.has(row.readError.code);
}

/** Whether a row is in a known non-terminal state. */
export function isNonTerminal(row: RemoteRunRow): boolean {
  return !row.readError && !!row.state && NON_TERMINAL_STATES.has(row.state);
}

/**
 * The poll interval of one window: 5 s while a row is non-terminal, else 30 s
 * while a row is „State unknown”, else no polling (`false`).
 */
export function remoteRunsPollInterval(rows: readonly RemoteRunRow[] | undefined): number | false {
  if (!rows || rows.length === 0) return false;
  if (rows.some(isNonTerminal)) return REMOTE_RUNS_ACTIVE_POLL_MS;
  if (rows.some(isStateUnknown)) return REMOTE_RUNS_UNKNOWN_POLL_MS;
  return false;
}

/**
 * The host label of a row: the row's `label`, else its `hostName`, else the
 * label of the host record bound to `hostId` (`['runner-hosts']`), else `hostId`.
 */
export function hostLabelOf(row: RemoteRunRow, hosts: readonly RunnerHostResponse[] | undefined): string {
  if (row.host.label) return row.host.label;
  if (row.host.hostName) return row.host.hostName;
  const record = hosts?.find((h) => h.binding?.hostId === row.host.hostId);
  return record ? runnerHostName(record) : row.host.hostId;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface WorkspaceRunsPageProps {
  /** `?runId` — the Remote Run the screen highlights, or shows as „Linked run”. */
  runId?: string;
  /** 2.1.127 `?show` — the list filter (`active` / `finished`); absent = All. */
  show?: WorkspaceRunsShow;
}

export function WorkspaceRunsPage({ runId }: WorkspaceRunsPageProps) {
  // The cursors of the loaded windows: the first window has none, each next
  // one the runId of the last row of the window before it.
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);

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
  const total = first?.data?.total ?? 0;
  const lastWindow = windows[windows.length - 1];
  const loadingMore = cursors.length > 1 && !!lastWindow?.isLoading;
  const lastRow = rows[rows.length - 1];
  const hasMore = !!first?.data && rows.length < total && !!lastRow && !loadingMore && !lastWindow?.isError;

  const inWindows = !!runId && rows.some((r) => r.runId === runId);
  const linkedEnabled = !!runId && !!first?.data && !inWindows;
  const linkedQuery = useQuery({
    queryKey: remoteRunsLinkedKey(runId ?? ''),
    queryFn: () => workspaceRunsApi.list({ runId }),
    enabled: linkedEnabled,
    refetchInterval: (query) => remoteRunsPollInterval(query.state.data?.data),
  });
  const linkedRow = linkedEnabled ? linkedQuery.data?.data.find((r) => r.runId === runId) : undefined;

  // A `?runId` row in the loaded windows is scrolled into view (once per runId).
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!runId || !inWindows || scrolledFor.current === runId) return;
    scrolledFor.current = runId;
    highlightRef.current?.scrollIntoView?.({ block: 'center' });
  }, [runId, inWindows]);

  const loadMore = () => {
    if (!lastRow) return;
    setCursors((c) => (c.includes(lastRow.runId) ? c : [...c, lastRow.runId]));
  };

  const hosts = hostsQuery.data;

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
  } else {
    body = (
      <div className="flex flex-col gap-2" data-testid="remote-runs-list">
        <RunsTableHeader />
        {rows.map((row) => {
          const highlighted = row.runId === runId;
          return (
            <div key={row.runId} ref={highlighted ? highlightRef : undefined}>
              <RemoteRunRowView row={row} hostLabel={hostLabelOf(row, hosts)} highlighted={highlighted} />
            </div>
          );
        })}
        {lastWindow?.isError && cursors.length > 1 && (
          <div role="alert" className="text-[12px]" style={{ color: 'var(--c-danger, #b42318)' }} data-testid="runs-more-error">
            {errorMessage(lastWindow.error)}
          </div>
        )}
        {loadingMore && <LoadingState lines={2} height={18} />}
        {hasMore && (
          <button
            type="button"
            className="self-start text-[12.5px] underline"
            style={{ color: 'var(--c-ink)' }}
            onClick={loadMore}
            data-testid="runs-load-more"
          >
            Load more
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 px-8 py-6" data-testid="workspace-runs">
      <h1 className="text-[18px] font-semibold" style={{ color: 'var(--c-ink)' }}>
        Remote runs
      </h1>
      {linkedRow && (
        <section className="flex flex-col gap-2" data-testid="linked-run">
          <h2 className="text-[13px] font-semibold" style={{ color: 'var(--c-subtle)' }}>
            {LINKED_RUN_HEADING}
          </h2>
          <RemoteRunRowView row={linkedRow} hostLabel={hostLabelOf(linkedRow, hosts)} highlighted />
        </section>
      )}
      {body}
    </div>
  );
}

/** The column headings, in the order of ui-view `workspace-runs` → „Kolumny wiersza”. */
export const RUN_COLUMNS = ['Ordered', 'Workflow', 'Input', 'Host', 'State', 'Time', 'Result', 'Stop signal'] as const;

const ROW_GRID = 'grid grid-cols-[minmax(130px,1fr)_minmax(90px,1fr)_minmax(120px,1.4fr)_minmax(90px,1fr)_minmax(80px,0.8fr)_minmax(110px,1fr)_minmax(140px,1.6fr)_minmax(70px,0.6fr)] gap-3 items-start';

function RunsTableHeader() {
  return (
    <div className={`${ROW_GRID} px-3 text-[11px] uppercase tracking-wide`} style={{ color: 'var(--c-subtle)' }}>
      {RUN_COLUMNS.map((c) => (
        <div key={c}>{c}</div>
      ))}
    </div>
  );
}

interface RemoteRunRowViewProps {
  row: RemoteRunRow;
  hostLabel: string;
  highlighted: boolean;
}

function formatTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/** A duration as `1h 02m`, `3m 05s` or `12s`; a negative one counts as zero. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

/** The labels of the shadow `<runId>/work` (ui-view `workspace-runs` → „Akcje i etykiety wiersza”). */
export const OPEN_SHADOW_LABEL = 'Open shadow';
export const SHADOW_ACCEPTED_LABEL = 'Accepted';
export const SHADOW_SUPERSEDED_LABEL = 'Superseded by';
export const SHADOW_FILTERED_LABEL = 'Shadow not listed';
export const SHADOW_MISSING_LABEL = 'No shadow (rejected or removed)';
export const GONE_LABEL = 'Gone';
export const STATE_UNKNOWN_LABEL = 'State unknown';

/** The row action that opens the `remote-run-cancel` window. */
export const CANCEL_RUN_LABEL = 'Cancel';

/** Whether a row carries Cancel: a known state `queued`, `preparing` or `running`. */
export function isCancellable(row: RemoteRunRow): boolean {
  return isNonTerminal(row);
}

/** The hint of a Remote Run stopped on a question of its workflow run. */
export function waitingHint(runId: string): string {
  return `Ask the agent in any chat of this workspace to continue run ${runId}`;
}

/** The address of the shadow `<runId>/work` on `/workspace/shadows`, the `ref` percent-encoded. */
export function remoteRunShadowHref(runId: string): string {
  return workspaceShadowsHref(`${runId}/work`);
}

/** The absolute address of a plan input, `/p/{projectId}/plans/{slug}` with `slug` = path without `.md`. */
export function remoteRunPlanHref(artifact: { projectId: string; path: string }): string {
  const slug = artifact.path.replace(/\.md$/, '');
  return `/p/${encodeURIComponent(artifact.projectId)}/plans/${encodeURIComponent(slug)}`;
}

/** Whether a row is a finished Remote Run whose workflow run waits on a question. */
export function isWaitingHandoff(row: RemoteRunRow): boolean {
  return !row.readError && row.state === 'finished' && row.handoff?.runState === 'waiting';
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

function RunLink({ runId }: { runId: string }) {
  return (
    <a href={workspaceRunHref(runId)} style={LINK_STYLE} className="break-all" data-testid="run-link">
      {runId}
    </a>
  );
}

/** The input cell: a plan is a link to its plan page in a new tab, any other artifact its path. */
function InputCell({ row }: { row: RemoteRunRow }) {
  const artifact = row.artifact;
  if (!artifact) return <div data-testid="run-input" />;
  if (artifact.kind === 'plan') {
    return (
      <div className="break-all" data-testid="run-input">
        <a href={remoteRunPlanHref(artifact)} target="_blank" rel="noopener noreferrer" style={LINK_STYLE}>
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
      {!Number.isNaN(deadline) && (
        <span style={MUTED_STYLE}>{formatDuration(deadline - now)} left</span>
      )}
    </div>
  );
}

/** The result cell: the outcome with its reason and the master's hint. */
function ResultCell({ row }: { row: RemoteRunRow }) {
  if (row.readError) return <div data-testid="run-result" />;
  const head = [row.outcome, row.reason].filter(Boolean).join(' — ');
  return (
    <div data-testid="run-result" className="break-words">
      {head}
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
    default:
      return null;
  }
}

/** A finished Remote Run waiting on a question: the handoff's summary and the hint with a copy of the runId. */
function WaitingHandoff({ row }: { row: RemoteRunRow }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(row.runId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex flex-col gap-1" data-testid="run-waiting">
      {row.handoff?.summary && (
        <div className="whitespace-pre-wrap break-words" data-testid="run-handoff-summary">
          {row.handoff.summary}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2" style={MUTED_STYLE}>
        <span data-testid="run-waiting-hint">{waitingHint(row.runId)}</span>
        <button
          type="button"
          className="text-[11.5px] underline"
          style={{ color: 'var(--c-ink)' }}
          onClick={() => void copy()}
          data-testid="run-copy-run-id"
        >
          {copied ? 'Copied' : 'Copy runId'}
        </button>
      </div>
    </div>
  );
}

/** One row of the list (and the „Linked run” block). */
function RemoteRunRowView({ row, hostLabel, highlighted }: RemoteRunRowViewProps) {
  const now = useNow(isNonTerminal(row));
  const waiting = isWaitingHandoff(row);
  const hasShadow = !!row.shadow && !row.readError;
  const cancellable = isCancellable(row);
  const openCancel = () => {
    void openModal('remote-run-cancel', { runId: row.runId, state: row.state ?? '', hostLabel });
  };
  return (
    <div
      className="flex flex-col gap-2 rounded-lg px-3 py-2 text-[12.5px]"
      style={{
        background: highlighted ? 'var(--c-accent-soft, var(--c-card))' : 'var(--c-card)',
        border: highlighted ? '1px solid var(--c-accent, var(--c-hair-strong))' : '1px solid var(--c-hair)',
        color: 'var(--c-ink)',
      }}
      data-testid="remote-run-row"
      data-run-id={row.runId}
      data-highlighted={highlighted ? 'true' : undefined}
      aria-current={highlighted ? 'true' : undefined}
    >
      <div className={ROW_GRID}>
        <div title={row.runId}>
          {formatTime(row.createdAt)}
          {row.parentRunId && (
            <div className="text-[11.5px]" style={MUTED_STYLE} data-testid="run-continues">
              continues <RunLink runId={row.parentRunId} />
            </div>
          )}
        </div>
        <div data-testid="run-workflow">{row.workflow ?? ''}</div>
        <InputCell row={row} />
        <div>{hostLabel}</div>
        <StateCell row={row} />
        <TimeCell row={row} now={now} />
        <ResultCell row={row} />
        <div data-testid="run-stop-signal">{row.readError ? '' : (row.stopSignal ?? '')}</div>
      </div>
      {(hasShadow || waiting || cancellable) && (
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
