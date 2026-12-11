// @vitest-environment happy-dom
/**
 * `/plans` (ui-view `plans-list`) — the row's "updated …" stamp. A plan's
 * `updatedAt` may arrive as an ISO string that already carries its zone
 * (`…Z`); the shared `formatRelative` (`lib/server-time.ts`) reads it as the
 * same instant, where the old local helper appended a second `Z` and rendered
 * `NaN`. The plans hooks are fakes; the real `PlansListPage` and
 * `formatRelative` run.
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

const plans = { data: [] as Array<{ path: string; title: string | null; applied: boolean; updatedAt: string | null }> };

vi.mock('../hooks/usePlan.js', () => ({
  usePlans: () => ({ data: plans.data, isLoading: false }),
  usePlanLastThread: () => ({ data: null, isLoading: false }),
  useCreateThreadFromPlan: () => ({ mutate: () => {}, isPending: false }),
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
    plans.data = [{ path: 'plan-a.md', title: 'Plan A', applied: false, updatedAt: '2026-10-01T10:00:00.000Z' }];
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-01T10:05:00.000Z'));
    await render();
    expect(host.textContent).toContain('Plan A');
    expect(host.textContent).toContain('updated 5m ago');
    expect(host.textContent).not.toContain('NaN');
    expect(host.textContent).not.toContain('Invalid Date');
  });

  it('reads the same for the SQLite `datetime(\'now\')` shape (UTC, no zone)', async () => {
    plans.data = [{ path: 'plan-b.md', title: 'Plan B', applied: true, updatedAt: '2026-10-01 10:00:00' }];
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-01T12:00:00.000Z'));
    await render();
    expect(host.textContent).toContain('updated 2h ago');
  });
});
