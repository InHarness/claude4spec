// @vitest-environment happy-dom
/**
 * `/releases` list (ui-view `releases-list`) — the card's "by … · {date}". A
 * release's `createdAt` may arrive in SQLite's `datetime('now')` shape (UTC, no
 * zone) or as an ISO string that already carries its zone (`…Z`); the shared
 * `formatServerDate` (`lib/server-time.ts`) reads both as the same instant,
 * where the old local helper appended a second `Z` to the ISO form and
 * rendered `Invalid Date`. The data hooks are fakes; the real `ReleasesList`
 * and `formatServerDate` run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const state = vi.hoisted(() => ({ releases: [] as unknown[] }));

vi.mock('@tanstack/react-router', async () => {
  const React = await import('react');
  return {
    Link: ({ children }: { children?: unknown }) => React.createElement('a', null, children as never),
  };
});
vi.mock('../hooks/useReleases.js', () => ({
  useReleaseList: () => ({ data: state.releases, isLoading: false }),
}));
vi.mock('../hooks/usePatches.js', () => ({
  usePatches: () => ({ data: [] }),
}));
vi.mock('../hooks/useConfig.js', () => ({
  useConfig: () => ({ data: undefined }),
}));

import { ReleasesList } from './ReleasesList.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const INSTANT = '2026-10-12T10:00:00.000Z';
const expected = new Date(Date.parse(INSTANT)).toLocaleString();

const release = (createdAt: string) => ({
  id: 1,
  name: 'v2.1.48',
  slug: 'v2.1.48',
  description: 'A release',
  createdBy: 'user',
  createdAt,
  acceptedShadow: null,
});

let host: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(createElement(ReleasesList, { onCreateClick: () => {} }));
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

describe('ReleasesList — the card date', () => {
  it('renders an ISO `…Z` createdAt as the local date and time — no Invalid Date', async () => {
    state.releases = [release(INSTANT)];
    await render();
    expect(host.textContent).toContain(`by user · ${expected}`);
    expect(host.textContent).not.toContain('Invalid Date');
  });

  it('renders the SQLite `datetime(\'now\')` shape (UTC, no zone) as the same local date and time', async () => {
    state.releases = [release('2026-10-12 10:00:00')];
    await render();
    expect(host.textContent).toContain(`by user · ${expected}`);
    expect(host.textContent).not.toContain('Invalid Date');
  });
});
