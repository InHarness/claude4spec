// @vitest-environment happy-dom
/**
 * 2.1.89 (M50 `8h2a734u`, `0p15a2js`; M62 `uyjyjg68`, `ppy5esvs`) — the sidebar
 * of a Codebase project (capabilities `['code-root']`, the host registry's own
 * entry): a `Code` accordion with the code directory's tree, no ELEMENTS, an
 * OTHERS link with the single item "Spec briefs" (2.1.93 — the earlier rule
 * "no OTHERS link" is deprecated and no longer asserted); and after a branch switch outside C4S the tree shows the target
 * branch's files through the live-update socket, without a page reload.
 *
 * The accordion array is the registry's own (`codeRootsFor` + `accordionCase`,
 * what `GET /api/sidebar-accordions` serves for the `sources` root); the tree
 * comes over `fetch` through the real `usePages`, and `file:changed` reaches it
 * through the real `useFileWatcher` over a stand-in WebSocket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { accordionCase, codeRootsFor } from '../../shared/root-kinds.js';
import type { PageNode, SidebarAccordion } from '../../shared/types.js';

const h = vi.hoisted(() => ({
  config: undefined as undefined | { projectType: string; capabilities: string[] },
  tree: [] as unknown[],
  treeFetches: 0,
  sockets: [] as Array<{ onmessage: ((e: { data: string }) => void) | null }>,
  reloads: 0,
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    Link: ({ to, params, role, children }: { to: string; params?: { rootId?: string; _splat?: string }; role?: string; children?: ReactNode }) =>
      createElement('a', { href: params?._splat ? `/space/${params.rootId}/${params._splat}` : to, role }, children),
    useNavigate: () => () => {},
    useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
      select({ location: { pathname: '/' } }),
  };
});

vi.mock('../hooks/useConfig.js', async () => {
  const { hasEntitiesCapability } = await import('../lib/capabilities.js');
  return {
    useRoots: () => [],
    useBaseRootId: () => null,
    useElementsMenuLayout: () => ({ ready: true, layout: undefined }),
    useConfig: () => ({ data: h.config }),
    useHasEntities: () => hasEntitiesCapability(h.config?.capabilities),
  };
});

// The accordion array as the registry implementor computes it for the project.
vi.mock('../hooks/usePages.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../hooks/usePages.js')>();
  return {
    ...real,
    useSidebarAccordions: () => ({ data: accordionsOf(h.config?.capabilities ?? []), isSuccess: true }),
    usePagesSearch: () => ({ data: [], isFetching: false }),
  };
});
vi.mock('./UserSection.js', () => ({ UserSection: () => null }));
vi.mock('./GitStatusBadge.js', () => ({ GitStatusBadge: () => null }));
vi.mock('./ProjectSwitcher.js', () => ({ ProjectSwitcher: () => null }));
vi.mock('../lib/project-reload.js', () => ({ reloadProjectRoute: () => void (h.reloads += 1) }));

import { Sidebar } from './Sidebar.js';
import { useFileWatcher } from '../hooks/useFileWatcher.js';
import { setProjectRegistry } from '../lib/root-kind.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../server/project-types/entries.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function accordionsOf(capabilities: string[]): SidebarAccordion[] {
  return codeRootsFor(new Set(capabilities))
    .filter((r) => r.kind === 'sources')
    .flatMap((r) => accordionCase(r, 'accordion').map((a) => ({ rootId: r.id, ...a })));
}

function codebaseConfig() {
  const entry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'codebase')!;
  return { projectType: 'codebase', capabilities: [...entry.capabilities] };
}

const MAIN_TREE: PageNode[] = [
  { type: 'folder', name: 'src', path: 'src', children: [{ type: 'file', name: 'main.ts', path: 'src/main.ts', fileType: 'code' }] },
  { type: 'file', name: 'package.json', path: 'package.json', fileType: 'code' },
];
const FEATURE_TREE: PageNode[] = [
  {
    type: 'folder',
    name: 'src',
    path: 'src',
    children: [
      { type: 'file', name: 'feature.ts', path: 'src/feature.ts', fileType: 'code' },
      { type: 'file', name: 'main.ts', path: 'src/main.ts', fileType: 'code' },
    ],
  },
  { type: 'file', name: 'package.json', path: 'package.json', fileType: 'code' },
];

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    h.sockets.push(this);
  }
  close() {}
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.config = codebaseConfig();
  // `useConfig` is mocked: set the registry mirror its read would set.
  setProjectRegistry([], h.config.capabilities);
  h.tree = MAIN_TREE;
  h.treeFetches = 0;
  h.sockets = [];
  h.reloads = 0;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).endsWith('/pages/sources')) {
      h.treeFetches += 1;
      return new Response(JSON.stringify({ tree: h.tree }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setProjectRegistry(undefined, undefined);
});

async function flush(ms = 0) {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  }
}

function Shell() {
  useFileWatcher();
  return createElement(Sidebar, {
    width: 300,
    cwdPath: '/work/code',
    projectName: 'Code',
    headerLoading: false,
    entityCounts: {},
    todoCount: 0,
    todoCountByPath: {},
    brokenLinkCount: 0,
    unresolvedMentionCount: 0,
  });
}

async function renderShell() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Shell)));
  });
  await flush();
}

const fileLinks = () => Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href^="/space/sources/"]')).map((a) => a.getAttribute('href'));

describe('M50 — the sidebar of a Codebase project (2.1.89)', () => {
  it('[ac:ac-pasek-boczny-projektu-codebase-ma-ako] the sidebar has a `Code` accordion whose tree is the code directory, each file a link to its preview on the page route', async () => {
    await renderShell();
    const accordion = Array.from(host.querySelectorAll('button[title]')).find((b) => b.getAttribute('title') === 'Code');
    expect(accordion).toBeDefined();
    expect(accordion!.textContent).toContain('Code');
    expect(fileLinks()).toEqual(['/space/sources/src/main.ts', '/space/sources/package.json']);
    expect(host.textContent).toContain('src');
    // A code file is a read-only preview: no row menu (no rename).
    expect(host.querySelector('button[aria-label="Actions for main.ts"]')).toBeNull();
  });

  it('[ac:ac-pasek-boczny-projektu-codebase-nie-ma-2] the sidebar has no ELEMENTS section — no heading, no list, no "no types configured" message', async () => {
    await renderShell();
    const aside = host.querySelector('aside')!;
    expect(Array.from(aside.querySelectorAll('span')).some((s) => s.textContent === 'Elements')).toBe(false);
    expect(aside.querySelector('[data-elements-list]')).toBeNull();
    expect(host.textContent).not.toContain('No entity types configured.');
  });

  it('without `pages` the tree slot carries no `Pages` section header (codebase-ui rev-0004)', async () => {
    await renderShell();
    const headers = () =>
      Array.from(host.querySelectorAll('aside span.uppercase.tracking-wider')).map((s) => s.textContent);
    expect(headers()).not.toContain('Pages');
    act(() => root.unmount());
    root = createRoot(host);
    h.config = { projectType: 'spec', capabilities: [...HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'spec')!.capabilities] };
    await renderShell();
    expect(headers()).toContain('Pages');
  });

  it('[ac:m50-others-only-spec-briefs-in-codebase] in a Codebase project the OTHERS section of the sidebar shows only the "Spec briefs" item', async () => {
    await renderShell();
    const trigger = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')).find((b) =>
      b.textContent?.includes('OTHERS'),
    );
    expect(trigger).toBeDefined();
    await act(async () => {
      trigger!.click();
    });
    const menu = document.querySelector('[role="menu"][aria-label="Others"]');
    expect(menu).not.toBeNull();
    const items = Array.from(menu!.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]')).map((a) => ({
      label: a.textContent,
      href: a.getAttribute('href'),
    }));
    expect(items).toEqual([{ label: 'Spec briefs', href: '/spec-briefs' }]);
  });

  it('[ac:ac-po-przelaczeniu-galezi-poza-c4s-drzew] after a branch switch outside C4S (the watcher\'s `file:changed` of the `sources` root, no `headChanged`) the Code tree shows the target branch\'s files, without a page reload', async () => {
    await renderShell();
    expect(fileLinks()).not.toContain('/space/sources/src/feature.ts');
    const fetchesBefore = h.treeFetches;
    // `git checkout feature` in a terminal: the files change on disk, the
    // watcher announces each one; C4S itself moved no HEAD.
    h.tree = FEATURE_TREE;
    const socket = h.sockets.at(-1)!;
    act(() => {
      socket.onmessage!({ data: JSON.stringify({ kind: 'file:changed', event: 'add', path: 'src/feature.ts', rootId: 'sources', origin: 'external' }) });
      socket.onmessage!({ data: JSON.stringify({ kind: 'file:changed', event: 'change', path: 'src/main.ts', rootId: 'sources', origin: 'external' }) });
    });
    await flush(150);
    await flush(150);
    expect(h.treeFetches).toBeGreaterThan(fetchesBefore);
    expect(fileLinks()).toEqual(['/space/sources/src/feature.ts', '/space/sources/src/main.ts', '/space/sources/package.json']);
    expect(h.reloads).toBe(0);
    // No "changed externally" dialog is raised for a code file.
    const { useFileEventsStore } = await import('../state/fileEvents.js');
    expect(JSON.stringify(useFileEventsStore.getState())).not.toContain('src/main.ts');
  });
});
