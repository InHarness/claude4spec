// @vitest-environment happy-dom
/**
 * 2.1.121 (M17 ui-view `release-detail`, `tutwwt5x`) — releases work in every
 * project type. The card of a release in a Codebase project (no `pages`, no
 * `entities`) keeps its header and the compare selector; "Restore entire spec"
 * exists only in a project that has pages or entities — the files of the Files
 * section are never restored. 2.1.125: "Pull in unreleased changes" is gone, so
 * without "Restore entire spec" there is no "Release actions" trigger at all.
 *
 * The data hooks and the config are stubbed; the page is real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReleaseDetail as ReleaseDetailData } from '../../shared/entities.js';

const state = vi.hoisted(() => ({
  release: null as unknown,
  list: [] as unknown[],
  caps: { pages: false, entities: false },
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
vi.mock('../hooks/useConfig.js', () => ({
  useHasBriefs: () => false,
  useHasPages: () => state.caps.pages,
  useHasEntities: () => state.caps.entities,
}));
vi.mock('./release/DeltaSection.js', () => ({ DeltaSection: () => null }));
vi.mock('./release/ReleaseSelect.js', () => ({ ReleaseSelect: () => null }));
vi.mock('./CreateBriefDialog.js', () => ({ CreateBriefDialog: () => null }));

import { ReleaseDetail } from './ReleaseDetail.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NEWEST: ReleaseDetailData = {
  id: 3,
  name: '1.0.0',
  description: 'First code release',
  createdBy: 'user',
  createdAt: '2026-12-06T10:00:00.000Z',
  acceptedShadow: null,
  countBreakdown: { entities: {}, pages: 0, total: 0 },
};

let host: HTMLDivElement;
let root: Root;

async function mount() {
  state.release = NEWEST;
  state.list = [NEWEST];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(ReleaseDetail, { name: NEWEST.name })));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function openActions(): Promise<string[]> {
  const menu = host.querySelector<HTMLButtonElement>('button[title="Release actions"]');
  expect(menu).not.toBeNull();
  await act(async () => {
    menu!.click();
  });
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
    .filter((b) => b !== menu && b.closest('[class*="absolute"]') !== null)
    .map((b) => b.textContent?.trim() ?? '');
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('release detail in every project type (M17 release-detail, 2.1.121)', () => {
  it('[entity:release-detail] in a Codebase project (no pages, no entities) the card renders with no "Release actions" trigger and no "Restore entire spec"', async () => {
    state.caps = { pages: false, entities: false };
    await mount();
    expect((host.querySelector('input') as HTMLInputElement | null)?.value).toBe('1.0.0');
    expect(host.textContent).toContain('Compare to:');
    expect(host.querySelector('button[title="Release actions"]')).toBeNull();
    expect(host.textContent).not.toContain('Restore entire spec');
    expect(host.textContent).not.toContain('Pull in unreleased changes');
  });

  it('[entity:release-detail] a project with pages or with entities keeps "Restore entire spec"', async () => {
    state.caps = { pages: true, entities: false };
    await mount();
    expect(await openActions()).toEqual(['Restore entire spec']);

    act(() => root.unmount());
    root = createRoot(host);
    state.caps = { pages: false, entities: true };
    await mount();
    expect(await openActions()).toEqual(['Restore entire spec']);
  });
});
