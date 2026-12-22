// @vitest-environment happy-dom
/**
 * 2.2.26 (M02 `66se825m`, `rmykknrt`; M50 `8h2a734u`, `0p15a2js`) — the
 * page-tree slot of the sidebar:
 *
 *  - with an empty `GET /api/sidebar-accordions` array the slot is absent
 *    entirely: no PAGES header, no `+`, no search, no message;
 *  - the `+` (New page) by the group header exists only with the subject
 *    `pages`; without it the group with accordions of other kinds stays;
 *  - without ELEMENTS the `Panel trasy` region sits directly under the last
 *    present slot above it — the page trees, or `Skróty` when the tree slot is
 *    absent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SidebarAccordion } from '../../shared/types.js';

const h = vi.hoisted(() => ({
  pathname: '/',
  capabilities: ['pages'] as string[],
  accordions: [] as SidebarAccordion[],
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
    useConfig: () => ({ data: { projectType: 'spec', capabilities: h.capabilities } }),
    useHasEntities: () => hasEntitiesCapability(h.capabilities),
  };
});

vi.mock('../hooks/usePages.js', () => ({
  usePages: () => ({ data: [] }),
  useSidebarAccordions: () => ({ data: h.accordions, isSuccess: true }),
  usePagesSearch: () => ({ data: [], isFetching: false }),
}));
vi.mock('./ProjectSwitcher.js', () => ({ ProjectSwitcher: () => null }));

import { Sidebar } from './Sidebar.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE_ACCORDION: SidebarAccordion = { rootId: 'code', key: 'code', label: 'Code', path: '' };
const PAGES_ACCORDION: SidebarAccordion = { rootId: 'pages', key: 'pages', label: 'Docs', path: '' };

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.pathname = '/';
  h.capabilities = ['pages'];
  h.accordions = [];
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

function rerender() {
  act(() => root.unmount());
  root = createRoot(host);
}

const sectionHeaders = () =>
  Array.from(host.querySelectorAll('aside span.uppercase.tracking-wider')).map((s) => s.textContent);

describe('M02 page-tree slot — an empty accordion array', () => {
  it('[ac:ac-pasek-boczny-projektu-ktorego-tablica] [section:66se825m] with an empty accordion array the sidebar has no page-tree group: no PAGES header, no `+`, no search, no message', async () => {
    for (const capabilities of [['pages'], ['pages', 'entities'], ['workflow'], ['sources', 'briefs']]) {
      h.capabilities = capabilities;
      h.accordions = [];
      await renderSidebar();
      expect(host.querySelector('[data-page-tree-slot]')).toBeNull();
      expect(sectionHeaders()).not.toContain('Pages');
      expect(host.querySelector('button[title="New page"]')).toBeNull();
      expect(host.querySelector('input[placeholder="Search pages…"]')).toBeNull();
      expect(host.textContent).not.toContain('No page roots configured.');
      rerender();
    }
  });

  it('[section:66se825m] with a non-empty array the group stands: the PAGES header and one accordion per element', async () => {
    h.capabilities = ['pages'];
    h.accordions = [PAGES_ACCORDION, CODE_ACCORDION];
    await renderSidebar();
    expect(host.querySelector('[data-page-tree-slot]')).not.toBeNull();
    expect(sectionHeaders()).toContain('Pages');
    const titles = Array.from(host.querySelectorAll('[data-page-tree-slot] button[title]')).map((b) =>
      b.getAttribute('title'),
    );
    expect(titles).toEqual(['Docs', 'Code']);
  });
});

describe('M02 page-tree slot — the `+` by the group header', () => {
  it('[ac:ac-projekt-bez-przedmiotu-pages-nie-ma-p] [section:rmykknrt] a project without the subject `pages` has no `+` by the page-tree header; the group with other kinds\' accordions stays', async () => {
    h.capabilities = ['sources', 'briefs'];
    h.accordions = [CODE_ACCORDION];
    await renderSidebar();
    expect(host.querySelector('[data-page-tree-slot]')).not.toBeNull();
    expect(sectionHeaders()).toContain('Pages');
    expect(host.querySelector('button[title="New page"]')).toBeNull();
    expect(host.querySelector('button[aria-label="New page"]')).toBeNull();
  });

  it('[section:rmykknrt] with the subject `pages` the header carries the `+` (New page)', async () => {
    h.capabilities = ['pages'];
    h.accordions = [PAGES_ACCORDION];
    await renderSidebar();
    const plus = host.querySelector<HTMLButtonElement>('button[title="New page"]');
    expect(plus).not.toBeNull();
    expect(plus!.getAttribute('aria-label')).toBe('New page');
  });
});

describe('M50 `Panel trasy` placement without ELEMENTS', () => {
  it('[section:0p15a2js] [section:8h2a734u] without ELEMENTS and without a page-tree slot the route panel sits directly under `Skróty`', async () => {
    h.capabilities = ['workflow'];
    h.accordions = [];
    h.pathname = '/workflow';
    await renderSidebar();
    const panel = host.querySelector('[data-route-panel]')!;
    expect(panel).not.toBeNull();
    // Nothing between `Skróty` and the panel: it is the first region of the column below the slot.
    expect(panel.previousElementSibling).toBeNull();
    expect(panel.parentElement!.previousElementSibling).toBe(host.querySelector('[data-shortcuts-slot]'));
    expect(host.querySelector('[data-elements-list]')).toBeNull();
  });

  it('[section:0p15a2js] [section:8h2a734u] without ELEMENTS the route panel sits directly under the page-tree slot', async () => {
    h.capabilities = ['workflow'];
    h.accordions = [CODE_ACCORDION];
    h.pathname = '/workflow';
    await renderSidebar();
    const panel = host.querySelector('[data-route-panel]')!;
    expect(panel).not.toBeNull();
    expect(panel.previousElementSibling).toBe(host.querySelector('[data-page-tree-slot]'));
  });
});
