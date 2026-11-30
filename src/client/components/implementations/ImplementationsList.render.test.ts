// @vitest-environment happy-dom
/**
 * 2.1.103 (M65 — Brief Implementation, L5 `4e4yjrq8`, ui-view
 * `implementations-list`) — the Implementations view at `/implementations`, in
 * a real TanStack router (memory history) over a fetch stub of
 * `GET /api/projects/code-app/implementations`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'code-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { ImplementationsList, IMPLEMENTATIONS_RUNNING_POLL_MS, runningPollInterval } from './ImplementationsList.js';
import type { ImplementationListRow, ImplementationsListResponse } from '../../../shared/implementations.js';
import { IMPLEMENTATIONS_ROOT_ID, implementationInvalidationFor } from '../../lib/implementations-api.js';
import { setProjectRegistry } from '../../lib/root-kind.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let listBody: ImplementationsListResponse;
let router: ReturnType<typeof makeRouter>;
let qc: QueryClient;

const UNIGNORE = '!.claude4spec/implementations/';

const row = (id: string, state: ImplementationListRow['state'], committed: number, total: number): ImplementationListRow => ({
  id,
  brief: { projectId: 'app-spec', path: `${id}.md` },
  state,
  committedUnits: committed,
  totalUnits: total,
});

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  listBody = { data: [], total: 0, dirIgnored: false, unignoreLine: UNIGNORE, runs: [] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === '/api/projects/code-app/implementations') return json(200, listBody);
      return json(200, {});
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
  vi.restoreAllMocks();
});

function makeRouter() {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const view = createRoute({ getParentRoute: () => rootRoute, path: '/implementations', component: ImplementationsList });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: '/implementations/$id',
    component: () => createElement('div', { 'data-implementation-page': true }),
  });
  const specBriefs = createRoute({
    getParentRoute: () => rootRoute,
    path: '/spec-briefs',
    component: () => createElement('div', { 'data-spec-briefs': true }),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([view, page, specBriefs]),
    history: createMemoryHistory({ initialEntries: ['/implementations'] }),
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function renderView(): Promise<void> {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = makeRouter();
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router } as never)));
  });
  await flush();
}

const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;
const states = () => [...host.querySelectorAll('[data-implementations-state]')].map((e) => e.getAttribute('data-implementations-state'));

describe('Implementations view (M65 implementations-list, 2.1.103)', () => {
  it('[entity:implementations-list] a row per implementation: the brief and its spec project, the state and the progress committed/all units; a click opens its page', async () => {
    listBody = {
      data: [row('2-1-101-to-2-1-102', 'done', 3, 3), row('2-1-102-to-2-1-103', 'waiting', 1, 4), row('x', 'interrupted', 0, 0), row('y', 'running', 2, 5)],
      total: 4,
      dirIgnored: false,
      unignoreLine: UNIGNORE,
      runs: [],
    };
    await renderView();
    const rows = [...host.querySelectorAll('[data-implementation-row]')];
    expect(rows.map((r) => [r.getAttribute('data-implementation-row'), r.getAttribute('data-state')])).toEqual([
      ['2-1-101-to-2-1-102', 'done'],
      ['2-1-102-to-2-1-103', 'waiting'],
      ['x', 'interrupted'],
      ['y', 'running'],
    ]);
    const second = rows[1]!;
    expect(second.querySelector('[data-implementation-brief]')!.textContent).toBe('2-1-102-to-2-1-103.md · app-spec');
    expect(second.querySelector('[data-implementation-state-badge]')!.textContent).toBe('waiting');
    expect(second.querySelector('[data-implementation-progress]')!.textContent).toBe('1/4 units');
    expect(states()).toEqual([]);

    await act(async () => {
      (second.closest('button') as HTMLButtonElement).click();
    });
    await flush();
    expect(router.state.location.pathname).toBe('/implementations/2-1-102-to-2-1-103');
    expect(q('[data-implementation-page]')).not.toBeNull();
  });

  it('[entity:implementations-list] state `empty`: the code project has no implementation file yet', async () => {
    await renderView();
    expect(states()).toEqual(['empty']);
    expect(q('[data-implementations-state="empty"]')!.textContent).toContain('No implementations yet.');
    expect(host.querySelectorAll('[data-implementation-row]')).toHaveLength(0);
  });

  it('[entity:implementations-list] state `dir-ignored`: the view gives the exception line to add to .gitignore and says no implementation can start', async () => {
    listBody = { data: [], total: 0, dirIgnored: true, unignoreLine: UNIGNORE, runs: [] };
    await renderView();
    expect(states()).toContain('dir-ignored');
    const notice = q('[data-implementations-state="dir-ignored"]')!;
    expect(notice.textContent).toContain('.gitignore');
    expect(notice.textContent).toContain('no implementation can start');
    expect(q('[data-implementations-unignore-line]')!.textContent).toBe(UNIGNORE);
  });

  it('[section:4e4yjrq8] the list is keyed by the implementations root; a file:changed in a root of that kind refetches it, one in another root does not', async () => {
    setProjectRegistry([], ['code-root', 'code-write']);
    try {
      await renderView();
      expect(qc.getQueryCache().getAll().map((x) => x.queryKey)).toEqual([['implementations', IMPLEMENTATIONS_ROOT_ID]]);
      const reads = () => (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(([u]) => String(u).includes('/implementations')).length;
      const before = reads();

      const refetchOn = async (event: { kind: string; rootId: string; path: string }) => {
        await act(async () => {
          for (const key of implementationInvalidationFor(event)) await qc.invalidateQueries({ queryKey: [...key] });
        });
        await flush();
      };
      await refetchOn({ kind: 'file:changed', rootId: 'sources', path: '.claude4spec/implementations/a.json' });
      expect(reads()).toBe(before);
      await refetchOn({ kind: 'file:changed', rootId: IMPLEMENTATIONS_ROOT_ID, path: 'a.json' });
      expect(reads()).toBe(before + 1);
    } finally {
      setProjectRegistry(undefined, undefined);
    }
  });

  it('[entity:implementations-list] the list re-reads at an interval only while some implementation is running', () => {
    expect(runningPollInterval({ data: [row('a', 'running', 0, 1)] })).toBe(IMPLEMENTATIONS_RUNNING_POLL_MS);
    expect(runningPollInterval({ data: [row('a', 'waiting', 0, 1), row('b', 'done', 1, 1)] })).toBe(false);
    expect(runningPollInterval(undefined)).toBe(false);
  });
});
