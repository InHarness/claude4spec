// @vitest-environment happy-dom
/**
 * 2.1.121 (M23 `iifnvhtu`) — the patch module requires `pages`, not `briefs`:
 * the route `/patches/$path` (ui-view `patch-page`) opens the patch in a
 * project with `pages` and without `briefs` (a Specification project), and is
 * the ordinary not-found without `pages`.
 *
 * The router is the REAL one: `router.tsx`'s base routes under its root route,
 * driven by a memory history. Only the shell (`RootLayout` → a bare `<Outlet/>`),
 * the capability hooks and the patch screen are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';

const state = vi.hoisted(() => ({
  caps: { pages: true, briefs: false },
  /** Every patch path the stubbed patch screen was rendered with. */
  opened: [] as string[],
}));

vi.mock('../App.js', async () => {
  const { Outlet } = await import('@tanstack/react-router');
  const React = await import('react');
  return { RootLayout: () => React.createElement(Outlet) };
});
vi.mock('../hooks/useConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useConfig.js')>();
  return {
    ...actual,
    useConfig: () => ({ data: { name: 'p' } }),
    useHasPages: () => state.caps.pages,
    useHasBriefs: () => state.caps.briefs,
  };
});
vi.mock('./PatchDetail.js', async () => {
  const React = await import('react');
  return {
    PatchDetail: ({ patchPath }: { patchPath: string }) => {
      state.opened.push(patchPath);
      return React.createElement('div', { 'data-testid': 'patch-detail' }, patchPath);
    },
  };
});

import { BASE_ROUTE_CHILDREN, rootRoute } from '../router.js';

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
  const qc = new QueryClient();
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
  state.caps = { pages: true, briefs: false };
  state.opened.length = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('patch detail route — gated by `pages` (M23 iifnvhtu, patch-page)', () => {
  it('opens the patch in a project with `pages` and without `briefs`', async () => {
    state.caps = { pages: true, briefs: false };
    await open('/patches/2.1.121-drift-in-x-20261206t100000z-ab12.md');

    expect(host.querySelector('[data-testid="patch-detail"]')).not.toBeNull();
    expect(state.opened).toContain('2.1.121-drift-in-x-20261206t100000z-ab12.md');
    expect(host.textContent).not.toContain('Page not found');
  });

  it('is the ordinary not-found in a project without `pages`', async () => {
    state.caps = { pages: false, briefs: true };
    await open('/patches/2.1.121-drift-in-x-20261206t100000z-ab12.md');

    expect(host.querySelector('[data-testid="patch-detail"]')).toBeNull();
    expect(state.opened).toEqual([]);
    expect(host.textContent).toContain('Page not found');
  });
});
