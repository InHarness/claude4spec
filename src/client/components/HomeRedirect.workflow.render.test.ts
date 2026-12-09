// @vitest-environment happy-dom
/**
 * 2.1.129 — ui-view `home-redirect-empty-state` in a project with the
 * capability `workflow` (M69/M70): the entry `/` opens the workflow graph view
 * and the landing chain does not run — no navigation to a remembered page, no
 * empty state. Without the capability (also with `capabilities` absent — the
 * `hasWorkflowCapability` contract: absent = absent) the graph view is not
 * rendered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PageNode } from '../../shared/types.js';

const h = vi.hoisted(() => ({
  capabilities: undefined as string[] | undefined,
  lastPage: null as null | { rootId: string; path: string },
  trees: {} as Record<string, unknown[]>,
  navigations: [] as Array<{ to: string; params: Record<string, string>; replace?: boolean }>,
}));

vi.mock('@tanstack/react-router', () => ({
  Navigate: (p: { to: string; params: Record<string, string>; replace?: boolean }) => {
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
// The graph view reads its description through React Query; its own states are
// proven in `workflow/WorkflowGraphView.render.test.ts`. Here only the mount.
vi.mock('./workflow/WorkflowGraphView.js', async () => {
  const { createElement: el } = await import('react');
  return { WorkflowGraphView: () => el('main', { 'data-testid': 'workflow-graph' }) };
});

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

const graph = () => host.querySelector('[data-testid="workflow-graph"]');
const emptyStates = () =>
  host.querySelectorAll('[data-testid="home-no-pages-state"], [data-testid="home-empty-state"]').length;

describe('landing in a project with `workflow` (2.1.129)', () => {
  it('[ac:ac-w-projekcie-typu-workflow-wejscie-w-o] [entity:home-redirect-empty-state] with the capability `workflow` the entry `/` renders the workflow graph view; the landing chain does not start even with a remembered page', () => {
    h.capabilities = ['workflow'];
    render();
    expect(graph()).not.toBeNull();
    expect(h.navigations).toEqual([]);
    expect(emptyStates()).toBe(0);
    expect(host.textContent).toBe('');
  });

  it('[entity:home-redirect-empty-state] with `capabilities` absent the graph view is not rendered — the landing chain runs as before', () => {
    h.capabilities = undefined;
    render();
    expect(graph()).toBeNull();
    // The remembered page is valid, so the chain navigates to it.
    expect(h.navigations).toEqual([{ to: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'index.md' }, replace: true }]);
  });

  it('[entity:home-redirect-empty-state] a project without `workflow` does not render the graph view', () => {
    h.capabilities = ['pages', 'entities', 'briefs'];
    render();
    expect(graph()).toBeNull();
    expect(h.navigations).toHaveLength(1);
  });
});
