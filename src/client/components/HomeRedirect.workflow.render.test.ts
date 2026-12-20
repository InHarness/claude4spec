// @vitest-environment happy-dom
/**
 * 2.2.18 — ui-view `home-redirect-empty-state` in a project with the
 * capability `workflow` (M69/M70): the entry `/` navigates to the route
 * `/workflow` (ui-view `workflow-graph`), replacing the history entry, and the
 * landing chain does not run — no navigation to a remembered page, no empty
 * state, no graph rendered in place. Without the capability (also with
 * `capabilities` absent — the `hasWorkflowCapability` contract: absent =
 * absent) the landing chain runs as before.
 *
 * The real router (history replaced, pathname `/workflow`) is proven in
 * `workflow/WorkflowGraph.route.render.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PageNode } from '../../shared/types.js';

const h = vi.hoisted(() => ({
  capabilities: undefined as string[] | undefined,
  lastPage: null as null | { rootId: string; path: string },
  trees: {} as Record<string, unknown[]>,
  navigations: [] as Array<{ to: string; params?: Record<string, string>; replace?: boolean }>,
}));

vi.mock('@tanstack/react-router', () => ({
  Navigate: (p: { to: string; params?: Record<string, string>; replace?: boolean }) => {
    h.navigations.push(p);
    return null;
  },
}));
vi.mock('../hooks/useConfig.js', () => ({
  useRoots: () => [{ id: 'pages', builtin: true }],
  useConfig: () => ({ data: { capabilities: h.capabilities, roots: [] }, isLoading: false }),
}));
vi.mock('../hooks/useLastPage.js', () => ({ useLastPage: () => [h.lastPage, () => {}] }));
vi.mock('../hooks/usePages.js', () => ({
  usePages: (rootId: string | null) => ({ data: rootId ? (h.trees[rootId] ?? []) : [], isLoading: false }),
}));

import { HomeRedirect } from './HomeRedirect.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGES_TREE: PageNode[] = [{ type: 'file', name: 'index.md', path: 'index.md' } as PageNode];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.capabilities = undefined;
  h.lastPage = { rootId: 'pages', path: 'index.md' };
  h.trees = { pages: PAGES_TREE };
  h.navigations = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render() {
  act(() => root.render(createElement(HomeRedirect)));
}

const emptyStates = () =>
  host.querySelectorAll('[data-testid="home-no-pages-state"], [data-testid="home-empty-state"]').length;

describe('landing in a project with `workflow` (2.2.18)', () => {
  it('[ac:ac-w-projekcie-typu-workflow-wejscie-w-o] [entity:home-redirect-empty-state] with the capability `workflow` the entry `/` navigates to `/workflow` replacing the history entry; the landing chain does not start even with a remembered page', () => {
    h.capabilities = ['workflow'];
    render();
    expect(h.navigations).toEqual([{ to: '/workflow', replace: true }]);
    expect(emptyStates()).toBe(0);
    expect(host.textContent).toBe('');
  });

  it('[entity:home-redirect-empty-state] with `capabilities` absent there is no navigation to `/workflow` — the landing chain runs as before', () => {
    h.capabilities = undefined;
    render();
    // The remembered page is valid, so the chain navigates to it.
    expect(h.navigations).toEqual([{ to: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'index.md' }, replace: true }]);
  });

  it('[entity:home-redirect-empty-state] a project without `workflow` keeps its landing: the remembered page', () => {
    h.capabilities = ['pages', 'entities', 'briefs'];
    render();
    expect(h.navigations).toEqual([{ to: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'index.md' }, replace: true }]);
  });

  it('[entity:home-redirect-empty-state] a project without `workflow` and without pages keeps its empty state', () => {
    h.capabilities = ['pages', 'entities', 'briefs'];
    h.lastPage = null;
    h.trees = { pages: [] };
    render();
    expect(h.navigations).toEqual([]);
    expect(emptyStates()).toBe(1);
  });
});
