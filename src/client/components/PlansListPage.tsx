import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ClipboardList, History, MessageSquarePlus, Search } from 'lucide-react';
import { useChatStore } from '../state/chat.js';
import { useCreateThreadFromPlan, usePlanLastThread, usePlans } from '../hooks/usePlan.js';
import { SegmentedControl } from './SegmentedControl.js';
import { AppliedBadge } from './AppliedBadge.js';
import { formatRelative } from '../lib/server-time.js';
import { useWorkflowRunsList } from '../lib/workflow-runs-api.js';
import { ArtifactWorkflowRunBadges, artifactRemoteRun, lastArtifactRun } from './workflow-runs/RunWorkflowAction.js';
import { planArtifact, useHasPlanWorkflowRuns } from './workflow-runs/PlanWorkflowRunActions.js';

/** 0.2.14: three states, `all` by default. `all` is the ABSENCE of the wire
 *  parameter, not a value of it — see `usePlans`. */
type AppliedFilter = 'all' | 'applied' | 'pending';

/** How close to the end of the list (px) the next window starts loading. */
const LOAD_MORE_THRESHOLD_PX = 200;

/**
 * `/plans` (ui-view `plans-list`) — read-only from the point of view of
 * creation: there is no "Create plan" button, because a plan is founded by one
 * of three routes, none of which starts on this list (2.1.110, M10 `353mb55m`):
 * a chat thread (the first plan write in a new thread creates it), the
 * `create_plan` operation called from outside, or the acceptance of a Run's
 * shadow. A plan of the third route has no thread, so its "Last thread" action
 * stays disabled until someone opens one with "New thread".
 *
 * 2.1.167 (M10 `m10ui000`): the list is infinite — the first window loads,
 * the next one comes when the user scrolls to the end of the list, with an
 * indicator under the list (not a state of the screen). The rows stand in the
 * route's `order=updated`; a plan changed meanwhile shows once (`usePlans`
 * dedupes by `path`). States: `loading`, `empty`, `no-results`, `plans-error`.
 *
 * M66 (`k4f5501k` „Wkład w cudze ekrany”): each row carries the badge of the
 * plan's last run — local or Remote Run, the one the shared choice picks — and
 * `Cancel` beside a Remote Run in a state that is not final (a refusal is a
 * toast). The rows render without waiting for the workflow runs list.
 * 2.2.43: the badge shows „Queued” / „Not started” for a queued start, whose
 * click opens its run screen in the „Workflow runs” tab (`ArtifactWorkflowRunBadges`).
 */
export function PlansListPage() {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AppliedFilter>('all');
  const trimmed = search.trim();
  const filtered = trimmed !== '' || filter !== 'all';
  const list = usePlans({
    search: trimmed || undefined,
    applied: filter === 'all' ? undefined : filter === 'applied',
  });
  const { plans, total, isLoading, isError, error, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } =
    list;
  const firstWindowFailed = isError && !list.data;
  // `no-results` needs to know the project HAS plans: asked only when a
  // filtered list comes back empty (the unfiltered first window, shared cache).
  const unfiltered = usePlans({}, { enabled: filtered && !isLoading && !firstWindowFailed && plans.length === 0 });
  const projectHasNoPlans = !filtered || (unfiltered.data !== undefined && unfiltered.plans.length === 0);

  // 2.2.8 (M66 `9n0avtp1`): no badge and no `Cancel` without the subject `plans`.
  const hasPlanWorkflowRuns = useHasPlanWorkflowRuns();
  const workflowRuns = useWorkflowRunsList(hasPlanWorkflowRuns);
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const createThread = useCreateThreadFromPlan();

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const loadMoreIfAtEnd = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - LOAD_MORE_THRESHOLD_PX) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  // A window that does not fill the viewport gives no scroll event: check
  // again whenever the loaded rows change.
  useEffect(() => {
    loadMoreIfAtEnd();
  }, [loadMoreIfAtEnd, plans.length]);
  // A new search or filter starts at the top of the list.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [trimmed, filter]);

  const handleCreateThread = (planPath: string) => {
    createThread.mutate(
      { planPath },
      {
        onSuccess: ({ threadId }) => {
          setChatThreadId(threadId);
          setChatOpen(true);
        },
      },
    );
  };

  const count = total ?? plans.length;
  const showRows = !isLoading && !firstWindowFailed && plans.length > 0;

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div
        className="flex items-center gap-3 px-8 py-4"
        style={{ borderBottom: '1px solid var(--c-hair)' }}
      >
        <ClipboardList size={18} style={{ color: 'var(--c-accent)' }} />
        <h2
          className="text-[18px] font-semibold tracking-tight"
          style={{ color: 'var(--c-ink)' }}
        >
          Plans
        </h2>
        {!isLoading && !firstWindowFailed && (
          <span className="font-mono text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
            {count} {count === 1 ? 'plan' : 'plans'}
          </span>
        )}
        <span className="flex-1" />
        <SegmentedControl
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'applied', label: 'Applied' },
            { value: 'pending', label: 'Pending' },
          ]}
        />
        <div
          className="flex items-center gap-1.5 px-2 py-1 rounded-md"
          style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
        >
          <Search size={12} style={{ color: 'var(--c-subtle)' }} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search plans..."
            className="bg-transparent outline-none text-[12.5px] w-48"
            style={{ color: 'var(--c-ink)' }}
          />
        </div>
      </div>

      <div ref={scrollRef} onScroll={loadMoreIfAtEnd} className="flex-1 overflow-auto nice-scroll">
        <div className="mx-auto" style={{ maxWidth: 900, padding: '24px 32px 48px' }}>
          {isLoading && (
            <div
              data-plans-list-state="loading"
              className="text-center text-[13px] py-10"
              style={{ color: 'var(--c-subtle)' }}
            >
              Loading…
            </div>
          )}
          {firstWindowFailed && (
            <div
              data-plans-list-state="plans-error"
              className="text-center py-10 rounded-lg"
              style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair-strong)', color: 'var(--c-subtle)' }}
            >
              <div className="text-[14px]" style={{ color: 'var(--c-ink)' }}>
                Plans failed to load
              </div>
              {error instanceof Error && error.message && <div className="text-[12px] mt-1">{error.message}</div>}
              <button
                type="button"
                onClick={() => void list.refetch()}
                className="mt-3 rounded-md px-2 py-1 text-[11.5px] btn-ghost"
                style={{ color: 'var(--c-muted)', border: '1px solid var(--c-hair-strong)' }}
              >
                Retry
              </button>
            </div>
          )}
          {!isLoading && !firstWindowFailed && plans.length === 0 && (
            projectHasNoPlans ? (
              <div
                data-plans-list-state="empty"
                className="text-center py-20 rounded-lg"
                style={{
                  background: 'var(--c-card)',
                  border: '1px dashed var(--c-hair-strong)',
                  color: 'var(--c-subtle)',
                }}
              >
                <div className="text-[14px]">No plans yet.</div>
                <div className="text-[12px] mt-1">
                  Plans are created automatically when an agent calls{' '}
                  <code style={{ color: 'var(--c-accent)' }}>update_plan</code> in a thread, by{' '}
                  <code style={{ color: 'var(--c-accent)' }}>create_plan</code> called from outside, or when a
                  Run's shadow is accepted.
                </div>
              </div>
            ) : (
              <div
                data-plans-list-state="no-results"
                className="text-center py-20 rounded-lg"
                style={{
                  background: 'var(--c-card)',
                  border: '1px dashed var(--c-hair-strong)',
                  color: 'var(--c-subtle)',
                }}
              >
                <div className="text-[14px]">No matching plans.</div>
                <div className="text-[12px] mt-1">
                  {filter === 'applied'
                    ? 'No applied plan matches.'
                    : filter === 'pending'
                      ? 'No pending plan matches.'
                      : 'No plan matches the search.'}
                </div>
              </div>
            )
          )}
          {showRows && (
            <div className="space-y-2" data-plans-list-rows>
              {plans.map((p) => {
                const title = p.title ?? p.path;
                const artifact = planArtifact(p.path);
                const lastRun = lastArtifactRun(workflowRuns.data?.data, artifact);
                const run = artifactRemoteRun(workflowRuns.data?.runs, artifact);
                return (
                  <div
                    key={p.path}
                    data-plan-row={p.path}
                    className="flex items-start gap-3 px-4 py-3 rounded-md"
                    style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
                  >
                    <ClipboardList
                      size={14}
                      style={{ color: 'var(--c-accent)', marginTop: 3 }}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline gap-2 flex-wrap">
                        <Link
                          to="/plans/$planPath"
                          params={{ planPath: p.path }}
                          className="text-[14px] font-semibold"
                          style={{ color: 'var(--c-ink)' }}
                        >
                          {title}
                        </Link>
                        <AppliedBadge applied={p.applied} />
                        {p.updatedAt ? (
                          <span
                            className="text-[11px]"
                            style={{ color: 'var(--c-subtle)' }}
                          >
                            updated {formatRelative(p.updatedAt, Date.now(), { seconds: true, fallback: 'unknown' })}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {hasPlanWorkflowRuns && (lastRun || run) && (
                        <span data-plan-workflow-runs={p.path} className="inline-flex items-center gap-2 shrink-0">
                          <ArtifactWorkflowRunBadges lastRun={lastRun} run={run} dataPrefix="plan" />
                        </span>
                      )}
                      <LastThreadButton
                        planPath={p.path}
                        onOpen={(threadId) => {
                          setChatThreadId(threadId);
                          setChatOpen(true);
                        }}
                      />
                      <button
                        onClick={() => handleCreateThread(p.path)}
                        disabled={createThread.isPending}
                        className="rounded-md flex items-center gap-1 px-2 py-1 text-[11.5px]"
                        style={{
                          background: 'var(--c-accent)',
                          color: '#fff',
                          opacity: createThread.isPending ? 0.5 : 1,
                        }}
                        title="Create new thread referencing this plan"
                      >
                        <MessageSquarePlus size={11} />
                        New thread
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {showRows && isFetchingNextPage && (
            <div
              data-plans-list-loading-more
              className="text-center text-[12px] py-4"
              style={{ color: 'var(--c-subtle)' }}
            >
              Loading more plans…
            </div>
          )}
          {showRows && isFetchNextPageError && !isFetchingNextPage && (
            <div
              data-plans-list-more-error
              className="text-center text-[12px] py-4"
              style={{ color: 'var(--c-subtle)' }}
            >
              More plans failed to load.{' '}
              <button
                type="button"
                onClick={() => void fetchNextPage()}
                className="underline"
                style={{ color: 'var(--c-accent)' }}
              >
                Retry
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * 0.2.104 — the third row action: back to the plan's most recently active
 * thread. Same shortcut as the plan page's threads panel ("Open last thread"),
 * resolved per row through `GET /api/plans/:slug/last-thread`.
 */
function LastThreadButton({
  planPath,
  onOpen,
}: {
  planPath: string;
  onOpen: (threadId: string) => void;
}) {
  const { data: lastThreadId = null, isLoading } = usePlanLastThread(planPath);
  return (
    <button
      onClick={() => lastThreadId && onOpen(lastThreadId)}
      disabled={!lastThreadId || isLoading}
      className="rounded-md flex items-center gap-1 px-2 py-1 text-[11.5px] btn-ghost"
      style={{
        color: 'var(--c-muted)',
        border: '1px solid var(--c-hair-strong)',
        opacity: lastThreadId ? 1 : 0.4,
        cursor: lastThreadId ? undefined : 'not-allowed',
      }}
      title={
        isLoading
          ? 'Loading threads…'
          : lastThreadId
            ? 'Open the most recently active thread'
            : 'No thread references this plan yet'
      }
    >
      <History size={11} />
      Last thread
    </button>
  );
}
