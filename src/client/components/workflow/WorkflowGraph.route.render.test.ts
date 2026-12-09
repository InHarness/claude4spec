// @vitest-environment happy-dom
/**
 * 2.1.129 (M70 `7406yrvs`, ui-view `workflow-graph`) — the route `/workflow`
 * exists only in a project with the capability `workflow`. Elsewhere
 * (Specification, Codebase) it is the ordinary not-found and the workflow
 * description is never requested.
 *
 * The router is the REAL one: `router.tsx`'s base routes under its root route,
 * driven by a memory history. Only the shell (`RootLayout` → a bare `<Outlet/>`)
 * and the capability hooks are stubbed; `fetch` records every request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';

const state = vi.hoisted(() => ({
  workflow: false,
  requests: [] as string[],
}));

vi.mock('../../App.js', async () => {
  const { Outlet } = await import('@tanstack/react-router');
  const React = await import('react');
  return { RootLayout: () => React.createElement(Outlet) };
});
vi.mock('../../hooks/useConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useConfig.js')>();
  return {
    ...actual,
    useConfig: () => ({ data: { name: 'p' } }),
    useHasWorkflow: () => ({ hasWorkflow: state.workflow, loading: false }),
  };
});

import { BASE_ROUTE_CHILDREN, rootRoute } from '../../router.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function open(path: string) {
  const router = createRouter({
    routeTree: rootRoute.addChildren([...BASE_ROUTE_CHILDREN]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient: new QueryClient() },
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    await router.load();
  });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router } as never)));
  });
  await flush();
  return router;
}

beforeEach(() => {
  state.workflow = false;
  state.requests = [];
  vi.stubGlobal('fetch', async (url: string) => {
    state.requests.push(String(url));
    const body = { content: null, hash: null, jsonError: null, errors: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('workflow graph route — gated by `workflow` (M70 7406yrvs, workflow-graph)', () => {
  it('[entity:workflow-graph] opens the graph view in a project with `workflow`', async () => {
    state.workflow = true;
    await open('/workflow');

    expect(host.querySelector('[data-testid="workflow-graph"]')).not.toBeNull();
    expect(state.requests.some((r) => r.endsWith('/workflow-description'))).toBe(true);
    expect(host.textContent).not.toContain('Page not found');
  });

  it('[entity:workflow-graph] is the ordinary not-found in a project without `workflow`, and requests no description', async () => {
    state.workflow = false;
    await open('/workflow');

    expect(host.querySelector('[data-testid="workflow-graph"]')).toBeNull();
    expect(state.requests.some((r) => r.includes('/workflow-description'))).toBe(false);
    expect(host.textContent).toContain('Page not found');
  });
});
