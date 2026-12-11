// @vitest-environment happy-dom
/**
 * Release detail (ui-view `release-detail`) — the header's "by … · {date}". A
 * release's `createdAt` may arrive in SQLite's `datetime('now')` shape (UTC, no
 * zone) or as an ISO string that already carries its zone (`…Z`); the shared
 * `formatServerDate` (`lib/server-time.ts`) reads both as the same instant,
 * where the old local helper appended a second `Z` to the ISO form and
 * rendered `Invalid Date`. The data hooks are stubbed; the page is real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReleaseDetail as ReleaseDetailData } from '../../shared/entities.js';

const state = vi.hoisted(() => ({
  release: null as unknown,
  list: [] as unknown[],
}));

vi.mock('@tanstack/react-router', async () => {
  const React = await import('react');
  return {
    Link: ({ children }: { children?: unknown }) => React.createElement('a', null, children as never),
    useNavigate: () => async () => {},
  };
});
vi.mock('../hooks/useReleases.js', () => ({
  useRelease: () => ({ data: state.release, isLoading: false }),
  useReleaseList: () => ({ data: state.list }),
  useReleaseDiff: () => ({ data: undefined }),
  useReleaseSnapshot: () => ({ data: undefined }),
  useRestoreSpec: () => ({ mutateAsync: async () => {} }),
  forgetReleaseName: () => {},
  useUpdateRelease: () => ({ isPending: false, mutateAsync: async () => state.release }),
}));
vi.mock('./release/DeltaSection.js', () => ({ DeltaSection: () => null }));
vi.mock('./release/ReleaseSelect.js', () => ({ ReleaseSelect: () => null }));
vi.mock('./CreateBriefDialog.js', () => ({ CreateBriefDialog: () => null }));

import { ReleaseDetail } from './ReleaseDetail.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const INSTANT = '2026-10-12T10:00:00.000Z';
const expected = new Date(Date.parse(INSTANT)).toLocaleString();

const release = (createdAt: string): ReleaseDetailData => ({
  id: 7,
  name: 'v2.1.48',
  description: 'A release',
  createdBy: 'user',
  createdAt,
  acceptedShadow: null,
  countBreakdown: { entities: { endpoint: 2 }, pages: 1, total: 3 },
});

let host: HTMLDivElement;
let root: Root;

async function mount(r: ReleaseDetailData) {
  state.release = r;
  state.list = [r];
  const qc = new QueryClient();
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(ReleaseDetail, { name: r.name })));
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
});

describe('ReleaseDetail — the header date', () => {
  it('renders an ISO `…Z` createdAt as the local date and time — no Invalid Date', async () => {
    await mount(release(INSTANT));
    expect(host.textContent).toContain(`by user · ${expected}`);
    expect(host.textContent).not.toContain('Invalid Date');
  });

  it('renders the SQLite `datetime(\'now\')` shape (UTC, no zone) as the same local date and time', async () => {
    await mount(release('2026-10-12 10:00:00'));
    expect(host.textContent).toContain(`by user · ${expected}`);
    expect(host.textContent).not.toContain('Invalid Date');
  });
});
