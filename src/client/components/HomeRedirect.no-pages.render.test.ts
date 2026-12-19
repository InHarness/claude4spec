// @vitest-environment happy-dom
/**
 * 2.1.89 — ui-view `home-redirect-empty-state` in a project without the
 * capability `pages` (a Codebase project, the host registry's own entry): the
 * landing chain has two steps — the last opened file of a root with a facade
 * (the code root), else the `no-pages` state without a page-creation action.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PageNode } from '../../shared/types.js';

const h = vi.hoisted(() => ({
  configLoading: false,
  capabilities: [] as string[],
  // 2.1.169 (M02 `l13model0`): the code root is a `config.roots[]` entry with `kind: sources`.
  roots: [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' as const }],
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
  useRoots: () => (h.configLoading ? [] : h.roots),
  useConfig: () =>
    h.configLoading ? { data: undefined, isLoading: true } : { data: { capabilities: h.capabilities, roots: h.roots }, isLoading: false },
}));
vi.mock('../hooks/useLastPage.js', () => ({ useLastPage: () => [h.lastPage, () => {}] }));
vi.mock('../hooks/usePages.js', () => ({
  usePages: (rootId: string | null) => ({ data: rootId ? (h.trees[rootId] ?? []) : [], isLoading: false }),
}));

import { HomeRedirect } from './HomeRedirect.js';
import { HOME_EMPTY_CTA, HOME_NO_PAGES_MESSAGE } from './HomeEmptyState.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../server/project-types/entries.js';
import { typeItemsOf } from '../../server/project-types/registry.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE_TREE: PageNode[] = [
  { type: 'folder', name: 'src', path: 'src', children: [{ type: 'file', name: 'main.ts', path: 'src/main.ts', fileType: 'code' }] },
];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  const codebase = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'codebase')!;
  h.capabilities = typeItemsOf(codebase);
  h.configLoading = false;
  h.lastPage = null;
  h.trees = { code: CODE_TREE };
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

describe('landing in a project without `pages` (2.1.89)', () => {
  it('[ac:ac-landing-w-projekcie-bez-mozliwosci-pa] the landing of a project without `pages` opens the last opened file of a root with a facade — the code root\'s file on the page route, replacing the history entry', () => {
    expect(h.capabilities).not.toContain('pages');
    h.lastPage = { rootId: 'code', path: 'src/main.ts' };
    render();
    expect(h.navigations).toEqual([{ to: '/space/$rootId/$', params: { rootId: 'code', _splat: 'src/main.ts' }, replace: true }]);
  });

  it('[entity:home-redirect-empty-state] state `no-pages`: without `pages` and without a (valid) last opened file the view says `Select a file in the sidebar.` and offers no page creation', () => {
    for (const last of [null, { rootId: 'code', path: 'src/gone.ts' }, { rootId: 'sources', path: 'src/main.ts' }, { rootId: 'pages', path: 'index.md' }]) {
      h.lastPage = last;
      h.navigations = [];
      render();
      expect(h.navigations, JSON.stringify(last)).toEqual([]);
      expect(host.querySelector('[data-testid="home-no-pages-state"]')).not.toBeNull();
      expect(host.textContent).toContain(HOME_NO_PAGES_MESSAGE);
      expect(host.textContent).not.toContain(HOME_EMPTY_CTA);
      expect(host.querySelector('button')).toBeNull();
    }
  });

  it('while the config is loading the landing renders nothing — no pages-flavoured empty state before the capabilities are known (codebase-ui rev-0003)', () => {
    h.configLoading = true;
    render();
    expect(host.textContent).toBe('');
    expect(h.navigations).toEqual([]);
    h.configLoading = false;
    render();
    expect(host.textContent).toContain(HOME_NO_PAGES_MESSAGE);
    expect(host.textContent).not.toContain(HOME_EMPTY_CTA);
  });

  it('[entity:home-redirect-empty-state] with `pages` an empty tree still renders the "Create your first page" state (step 5)', () => {
    const spec = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'spec')!;
    h.capabilities = typeItemsOf(spec);
    render();
    expect(host.textContent).toContain(HOME_EMPTY_CTA);
    expect(host.querySelector('[data-testid="home-no-pages-state"]')).toBeNull();
  });
});
