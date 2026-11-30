import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ClipboardList, History, MessageSquarePlus, Search } from 'lucide-react';
import { useChatStore } from '../state/chat.js';
import { useCreateThreadFromPlan, usePlanLastThread, usePlans } from '../hooks/usePlan.js';
import { SegmentedControl } from './SegmentedControl.js';
import { AppliedBadge } from './AppliedBadge.js';

/** 0.2.14: three states, `all` by default. `all` is the ABSENCE of the wire
 *  parameter, not a value of it — see `usePlans`. */
type AppliedFilter = 'all' | 'applied' | 'pending';

/**
 * `/plans` (ui-view `plans-list`) — read-only from the point of view of
 * creation: there is no "Create plan" button, because a plan is founded by one
 * of three routes, none of which starts on this list (2.1.110, M10 `353mb55m`):
 * a chat thread (the first plan write in a new thread creates it), the
 * `create_plan` operation called from outside, or the acceptance of a Run's
 * shadow. A plan of the third route has no thread, so its "Last thread" action
 * stays disabled until someone opens one with "New thread".
 */
export function PlansListPage() {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AppliedFilter>('all');
  const { data: plans = [], isLoading } = usePlans({
    search: search.trim() || undefined,
    applied: filter === 'all' ? undefined : filter === 'applied',
  });
  const setChatThreadId = useChatStore((s) => s.setChatThreadId);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const createThread = useCreateThreadFromPlan();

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
        <span className="font-mono text-[11.5px]" style={{ color: 'var(--c-subtle)' }}>
          {plans.length} {plans.length === 1 ? 'plan' : 'plans'}
        </span>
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

      <div className="flex-1 overflow-auto nice-scroll">
        <div className="mx-auto" style={{ maxWidth: 900, padding: '24px 32px 48px' }}>
          {isLoading && (
            <div className="text-center text-[13px] py-10" style={{ color: 'var(--c-subtle)' }}>
              Loading…
            </div>
          )}
          {!isLoading && plans.length === 0 && (
            <div
              className="text-center py-20 rounded-lg"
              style={{
                background: 'var(--c-card)',
                border: '1px dashed var(--c-hair-strong)',
                color: 'var(--c-subtle)',
              }}
            >
              <div className="text-[14px]">
                {filter === 'applied'
                  ? 'No applied plans yet.'
                  : filter === 'pending'
                  ? 'No pending plans — everything is applied.'
                  : 'No plans yet.'}
              </div>
              {filter !== 'applied' && (
                <div className="text-[12px] mt-1">
                  Plans are created automatically when an agent calls{' '}
                  <code style={{ color: 'var(--c-accent)' }}>update_plan</code> in a thread, by{' '}
                  <code style={{ color: 'var(--c-accent)' }}>create_plan</code> called from outside, or when a
                  Run's shadow is accepted.
                </div>
              )}
            </div>
          )}
          <div className="space-y-2">
            {plans.map((p) => {
              const title = p.title ?? p.path;
              return (
                <div
                  key={p.path}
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
                          updated {formatRelative(p.updatedAt)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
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
        </div>
      </div>
    </div>
  );
}

function formatRelative(iso: string): string {
  try {
    const ts = new Date(iso.replace(' ', 'T') + 'Z').getTime();
    const diff = Date.now() - ts;
    const sec = Math.round(diff / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.round(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.round(hr / 24);
    if (day < 30) return `${day}d ago`;
    return new Date(ts).toLocaleDateString();
  } catch {
    return iso;
  }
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
