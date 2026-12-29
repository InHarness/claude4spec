// @vitest-environment happy-dom
/**
 * `/plans` (ui-view `plans-list`) — the row's "updated …" stamp. A plan's
 * `updatedAt` may arrive as an ISO string that already carries its zone
 * (`…Z`); the shared `formatRelative` (`lib/server-time.ts`) reads it as the
 * same instant, where the old local helper appended a second `Z` and rendered
 * `NaN`. The plans hooks are fakes; the real `PlansListPage` and
 * `formatRelative` run.
 *
 * 2.1.167 (M10 `m10ui000`): the screen's states and the rows rendered before
 * the workflow runs list arrives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tanstack/react-router', () => ({
  Link: (props: { children?: unknown }) => createElement('a', null, props?.children as never),
}));
vi.mock('../state/chat.js', () => ({
  useChatStore: (sel: (s: unknown) => unknown) => sel({ setChatThreadId: () => {}, setChatOpen: () => {} }),
}));

type Row = { path: string; title: string | null; applied: boolean; updatedAt: string | null };
const plans = {
  data: [] as Row[],
  unfiltered: [] as Row[],
  isLoading: false,
  error: null as Error | null,
};

function fakeList(rows: Row[]) {
  return {
    plans: rows,
    data: plans.error ? undefined : { pages: [{ offset: 0, data: rows, total: rows.length }] },
    total: rows.length,
    isLoading: plans.isLoading,
    isError: plans.error !== null,
    error: plans.error,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: () => Promise.resolve(),
    refetch: () => Promise.resolve(),
  };
}

vi.mock('../hooks/usePlan.js', () => ({
  usePlans: (opts: { search?: string; applied?: boolean }) =>
    fakeList(opts.search === undefined && opts.applied === undefined ? plans.unfiltered : plans.data),
  usePlanLastThread: () => ({ data: null, isLoading: false }),
  useCreateThreadFromPlan: () => ({ mutate: () => {}, isPending: false }),
}));

// The config has not arrived either: the subject `plans` counts as present
// (M66 `9n0avtp1`), so the row's workflow fragment is on and reads the list.
vi.mock('../hooks/useConfig.js', () => ({
  useConfig: () => ({ data: undefined }),
}));

// The workflow runs list has not arrived: rows must not wait for it. The list
// page reads it from `lib/workflow-runs-api.ts`; the module's other exports stay real.
vi.mock('../lib/workflow-runs-api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/workflow-runs-api.js')>()),
  useWorkflowRunsList: () => ({ data: undefined, isPending: true }),
}));

import { PlansListPage } from './PlansListPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(createElement(PlansListPage));
  });
}

beforeEach(() => {
  plans.data = [];
  plans.unfiltered = [];
  plans.isLoading = false;
  plans.error = null;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('PlansListPage (/plans)', () => {
  it('reads "updated" relative to now for an ISO `…Z` updatedAt — no NaN, no Invalid Date', async () => {
    plans.data = plans.unfiltered = [{ path: 'plan-a.md', title: 'Plan A', applied: false, updatedAt: '2026-10-01T10:00:00.000Z' }];
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-01T10:05:00.000Z'));
    await render();
    expect(host.textContent).toContain('Plan A');
    expect(host.textContent).toContain('updated 5m ago');
    expect(host.textContent).not.toContain('NaN');
    expect(host.textContent).not.toContain('Invalid Date');
  });

  it('reads the same for the SQLite `datetime(\'now\')` shape (UTC, no zone)', async () => {
    plans.data = plans.unfiltered = [{ path: 'plan-b.md', title: 'Plan B', applied: true, updatedAt: '2026-10-01 10:00:00' }];
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-01T12:00:00.000Z'));
    await render();
    expect(host.textContent).toContain('updated 2h ago');
  });

  it('[entity:ac-wiersze-listy-planow-sa-widoczne-zani] rows render before the workflow runs list arrives', async () => {
    plans.data = plans.unfiltered = [{ path: 'plan-c.md', title: 'Plan C', applied: false, updatedAt: null }];
    await render();
    expect(host.querySelector('[data-plan-row="plan-c.md"]')).not.toBeNull();
    expect(host.querySelector('[data-plan-workflow-runs]')).toBeNull();
  });

  it('[entity:plans-list] states: loading, empty, plans-error', async () => {
    plans.isLoading = true;
    await render();
    expect(host.querySelector('[data-plans-list-state="loading"]')).not.toBeNull();

    plans.isLoading = false;
    await render();
    expect(host.querySelector('[data-plans-list-state="empty"]')).not.toBeNull();

    plans.error = new Error('boom');
    await render();
    expect(host.querySelector('[data-plans-list-state="plans-error"]')?.textContent).toContain('Plans failed to load');
  });

  it('[entity:plans-list] a search that leaves no plan in a project with plans is `no-results`', async () => {
    plans.unfiltered = [{ path: 'plan-d.md', title: 'Plan D', applied: false, updatedAt: null }];
    plans.data = [];
    await render();
    const input = host.querySelector('input') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'zzz');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelector('[data-plans-list-state="no-results"]')).not.toBeNull();
  });
});
