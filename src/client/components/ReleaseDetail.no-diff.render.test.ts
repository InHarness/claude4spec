// @vitest-environment happy-dom
/**
 * 2.1.111 (M17 `s7554pgt`, ui-view `release-detail` «Wydanie bez diffu») — when
 * the diff of a release cannot be computed because the release has no
 * commit-marker in git (`RELEASE_CONTENT_UNAVAILABLE`, 409), the card shows a
 * message in place of the counter and the sections; the header and the action
 * area stay. Any other failure is not this state.
 *
 * The data hooks are stubbed; the page is real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReleaseDetail as ReleaseDetailData } from '../../shared/entities.js';
import { ApiError } from '../lib/api-core.js';

const state = vi.hoisted(() => ({
  release: null as unknown,
  list: [] as unknown[],
  diffError: null as unknown,
  sections: 0,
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
  useReleaseDiff: () =>
    state.diffError
      ? { data: undefined, error: state.diffError }
      : { data: { from: { id: 7, name: 'v1' }, to: { id: 8, name: 'v2' }, entities: [], pages: [] }, error: null },
  useReleaseSnapshot: () => ({ data: undefined }),
  useRestoreSpec: () => ({ mutateAsync: async () => {} }),
  forgetReleaseName: () => {},
  useUpdateRelease: () => ({ isPending: false, mutateAsync: async () => state.release }),
}));
vi.mock('./release/DeltaSection.js', async () => {
  const React = await import('react');
  return {
    DeltaSection: () => {
      state.sections += 1;
      return React.createElement('div', { 'data-testid': 'delta-section' }, '7 changes');
    },
  };
});
vi.mock('./release/ReleaseSelect.js', () => ({ ReleaseSelect: () => null }));
vi.mock('./CreateBriefDialog.js', () => ({ CreateBriefDialog: () => null }));

import { ReleaseDetail } from './ReleaseDetail.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NEWEST: ReleaseDetailData = {
  id: 8,
  name: 'v2',
  description: 'Newest release',
  createdBy: 'user',
  createdAt: '2026-11-30T10:00:00.000Z',
  acceptedShadow: null,
  countBreakdown: { entities: { endpoint: 2 }, pages: 1, total: 3 },
};
const OLDER: ReleaseDetailData = { ...NEWEST, id: 7, name: 'v1', description: 'Older release' };

let host: HTMLDivElement;
let root: Root;

async function mount(release: ReleaseDetailData, list: ReleaseDetailData[]) {
  state.release = release;
  state.list = list;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(ReleaseDetail, { name: release.name })));
  });
}

beforeEach(() => {
  state.diffError = null;
  state.sections = 0;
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

describe('release detail — a release without a diff (M17 s7554pgt, 2.1.111)', () => {
  it('[entity:release-detail] RELEASE_CONTENT_UNAVAILABLE: a message in place of the counter and sections; header and action area stay', async () => {
    state.diffError = new ApiError(
      'RELEASE_CONTENT_UNAVAILABLE',
      "the content of release 'v1' cannot be read: its release file is not in the history of any ref outside the shadow namespace",
      409,
    );
    await mount(NEWEST, [NEWEST, OLDER]);

    const message = host.querySelector('[data-testid="release-diff-unavailable"]');
    expect(message).not.toBeNull();
    expect(message!.textContent).toContain('There is no diff for this release.');
    expect(message!.textContent).toContain("release 'v1'");
    expect(host.querySelector('[data-testid="delta-section"]')).toBeNull();
    expect(state.sections).toBe(0);

    // The header and the action area are still there.
    expect((host.querySelector('input') as HTMLInputElement | null)?.value).toBe('v2');
    expect(host.textContent).toContain('3 total captures');
    expect(host.querySelector('button[title="Release actions"]')).not.toBeNull();
  });

  it('[entity:release-detail] a diff that answers renders the sections, without the message', async () => {
    await mount(NEWEST, [NEWEST, OLDER]);

    expect(host.querySelector('[data-testid="release-diff-unavailable"]')).toBeNull();
    expect(host.querySelector('[data-testid="delta-section"]')).not.toBeNull();
  });

  it('[entity:release-detail] another failure is not the «release without a diff» state', async () => {
    state.diffError = new ApiError('INTERNAL', 'boom', 500);
    await mount(NEWEST, [NEWEST, OLDER]);

    expect(host.querySelector('[data-testid="release-diff-unavailable"]')).toBeNull();
  });
});
