// @vitest-environment happy-dom
/**
 * 2.1.149 (M50 `8h2a734u`, L5 `tehej2wz`, `m70-requires-m50`) — the sidebar's
 * `Panel trasy` region: the shell renders the slot entry whose ui-view `url`
 * equals the route path; only the workflow description graph (`/workflow`)
 * fills it, and on any other route the region does not exist.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({
  pathname: '/',
  capabilities: ['workflow'] as string[],
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    Link: ({ to, role, children }: { to: string; role?: string; children?: ReactNode }) =>
      createElement('a', { href: to, role }, children),
    useNavigate: () => () => {},
    useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
      select({ location: { pathname: h.pathname } }),
  };
});

vi.mock('../hooks/useConfig.js', async () => {
  const { hasEntitiesCapability } = await import('../lib/capabilities.js');
  return {
    useRoots: () => [],
    useBaseRootId: () => null,
    useElementsMenuLayout: () => ({ ready: true, layout: undefined }),
    useConfig: () => ({ data: { projectType: 'workflow', capabilities: h.capabilities } }),
    useHasEntities: () => hasEntitiesCapability(h.capabilities),
  };
});

vi.mock('../hooks/usePages.js', () => ({
  usePages: () => ({ data: [] }),
  useSidebarAccordions: () => ({ data: [], isSuccess: true }),
  usePagesSearch: () => ({ data: [], isFetching: false }),
}));
vi.mock('./GitStatusBadge.js', () => ({ GitStatusBadge: () => null }));
vi.mock('./ProjectSwitcher.js', () => ({ ProjectSwitcher: () => null }));

import { Sidebar } from './Sidebar.js';
import { routePanelEntryFor } from './shell/RoutePanel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.pathname = '/';
  h.capabilities = ['workflow'];
  vi.stubGlobal('fetch', async () =>
    new Response(JSON.stringify({ data: [], total: 0 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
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

async function renderSidebar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(Sidebar, {
          width: 300,
          cwdPath: '/work/p',
          projectName: 'P',
          headerLoading: false,
          entityCounts: {},
          todoCount: 0,
          todoCountByPath: {},
          brokenLinkCount: 0,
          unresolvedMentionCount: 0,
        }),
      ),
    );
  });
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

describe('M50 sidebar `Panel trasy` region', () => {
  it('[entity:m70-requires-m50] on the workflow description graph route the sidebar has the route panel region with M70 content', async () => {
    h.pathname = '/workflow';
    await renderSidebar();
    const panel = host.querySelector('[data-route-panel]');
    expect(panel).not.toBeNull();
    expect(panel!.querySelector('[data-workflow-route-panel]')).not.toBeNull();
  });

  it('[ac:ac-na-trasie-innej-niz-graf-opisu-workfl] on a route other than the workflow description graph the sidebar has no route panel region', async () => {
    for (const pathname of ['/', '/workflow-runs', '/workflow-runs/r-1', '/settings', '/space/workflow/a.md']) {
      h.pathname = pathname;
      await renderSidebar();
      expect(host.querySelector('[data-route-panel]')).toBeNull();
    }
  });

  it('matches the ui-view url exactly, not by prefix', () => {
    expect(routePanelEntryFor('/workflow')?.url).toBe('/workflow');
    expect(routePanelEntryFor('/workflow/x')).toBeNull();
    expect(routePanelEntryFor('/workflow-runs')).toBeNull();
  });
});
