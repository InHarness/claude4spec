// @vitest-environment happy-dom
/**
 * 2.2.18 (M50 `8h2a734u`, `0p15a2js`; M70 `7406yrvs`, `zusu0ov3`) — the
 * „Workflow” link of the `Skróty` slot:
 *
 *  - the slot is a closed list Workflow → Plans → Briefs → Releases; Workflow
 *    needs the subject `workflow` and leads to `/workflow` (the subject's own
 *    screen — it has no list); without the subject the others keep their order;
 *  - a link is active when the first segment of the route path is its
 *    subject's main route: `/workflow` lights on `/workflow`, not on
 *    `/workflow-runs`; Plans / Briefs / Releases still light on a single
 *    plan, brief and release page;
 *  - the entry `/` of a Workflow project hands over to `/workflow`
 *    (`HomeRedirect`), where the Workflow link is active.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({
  config: undefined as undefined | { projectType: string; capabilities?: string[] },
  pathname: '/',
  navigations: [] as Array<{ to: string; replace?: boolean }>,
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    Link: ({ to, role, children }: { to: string; role?: string; children?: ReactNode }) =>
      createElement('a', { href: to, role }, children),
    // The router's redirect: the navigation replaces the location's pathname.
    Navigate: (p: { to: string; replace?: boolean }) => {
      h.navigations.push(p);
      h.pathname = p.to;
      return null;
    },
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
    useConfig: () => ({ data: h.config, isLoading: false }),
    useHasEntities: () => hasEntitiesCapability(h.config?.capabilities),
  };
});

vi.mock('../hooks/usePages.js', () => ({
  usePages: () => ({ data: [], isLoading: false }),
  useSidebarAccordions: () => ({ data: [], isSuccess: true }),
  usePagesSearch: () => ({ data: [], isFetching: false }),
}));
vi.mock('../hooks/useLastPage.js', () => ({ useLastPage: () => [null, () => {}] }));
vi.mock('./ProjectSwitcher.js', () => ({
  ProjectSwitcher: () => createElement('div', { 'data-testid': 'project-switcher' }),
}));

import { Sidebar, isShortcutActive, shortcutItemsFor } from './Sidebar.js';
import { HomeRedirect } from './HomeRedirect.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../server/project-types/entries.js';
import { typeItemsOf } from '../../server/project-types/registry.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function projectOfType(slug: string): { projectType: string; capabilities: string[] } {
  const entry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug);
  if (!entry) throw new Error(`no host type ${slug}`);
  return { projectType: slug, capabilities: typeItemsOf(entry) };
}

/** `projectType` is `spec` on purpose: the slot reads subjects, never the type. */
function projectWithSubjects(subjects: string[]): { projectType: string; capabilities: string[] } {
  return { projectType: 'spec', capabilities: subjects };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.config = undefined;
  h.pathname = '/';
  h.navigations = [];
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).endsWith('/api/releases')) {
      return new Response(JSON.stringify({ releases: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (String(url).startsWith('/api/workspace/runner-hosts')) {
      return new Response(JSON.stringify({ data: [], total: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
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

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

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
  await flush();
}

async function rerender() {
  act(() => root.unmount());
  root = createRoot(host);
  await renderSidebar();
}

function shortcutLinks() {
  const slot = host.querySelector('[data-shortcuts-slot]');
  if (!slot) return [];
  return Array.from(slot.querySelectorAll<HTMLAnchorElement>('a')).map((a) => ({
    label: a.querySelector('span')?.textContent ?? '',
    href: a.getAttribute('href') ?? '',
    active: a.hasAttribute('data-active'),
  }));
}

const workflowLink = () => shortcutLinks().find((l) => l.label === 'Workflow');

describe('M50 `Skróty` — the Workflow link (2.2.18)', () => {
  it('[ac:ac-projekt-z-przedmiotem-workflow-ma-w-s] a project with the subject `workflow` has in the slot a „Workflow” link leading to /workflow', async () => {
    h.config = projectOfType('workflow');
    await renderSidebar();
    const link = workflowLink();
    expect(link).toBeDefined();
    expect(link!.href).toBe('/workflow');
    expect(host.querySelector('[data-shortcuts-slot] a[href="/workflow"]')).not.toBeNull();
  });

  it('[ac:ac-w-projekcie-typu-workflow-slot-skroty] in a Workflow project the slot starts with „Workflow”; the order is Workflow, Plans, Briefs, Releases by subjects', async () => {
    h.config = projectOfType('workflow');
    await renderSidebar();
    expect(shortcutLinks()[0]!.label).toBe('Workflow');
    expect(shortcutLinks().map((l) => [l.label, l.href])).toEqual([
      ['Workflow', '/workflow'],
      ['Releases', '/releases'],
    ]);

    h.config = projectWithSubjects(['workflow', 'plans', 'briefs']);
    await rerender();
    expect(shortcutLinks().map((l) => [l.label, l.href])).toEqual([
      ['Workflow', '/workflow'],
      ['Plans', '/plans'],
      ['Briefs', '/briefs'],
      ['Releases', '/releases'],
    ]);
    expect(shortcutItemsFor(['workflow', 'plans', 'briefs']).map((i) => i.label)).toEqual([
      'Workflow',
      'Plans',
      'Briefs',
      'Releases',
    ]);
  });

  it('[ac:ac-w-projekcie-bez-przedmiotu-workflow-s] in a project without the subject `workflow` the slot has no „Workflow” link; the others keep their order', async () => {
    for (const slug of ['spec', 'codebase', 'skill']) {
      h.config = projectOfType(slug);
      await rerender();
      expect(workflowLink()).toBeUndefined();
      expect(host.querySelector('[data-shortcuts-slot] a[href="/workflow"]')).toBeNull();
    }
    h.config = projectWithSubjects(['pages', 'plans', 'briefs']);
    await rerender();
    expect(shortcutLinks().map((l) => l.label)).toEqual(['Plans', 'Briefs', 'Releases']);
    // Config not read yet: no Workflow link either.
    expect(shortcutItemsFor(undefined).map((i) => i.label)).not.toContain('Workflow');
  });

  it('[ac:ac-link-workflow-slotu-skroty-jest-aktyw] the „Workflow” link is active on /workflow', async () => {
    h.config = projectOfType('workflow');
    h.pathname = '/workflow';
    await renderSidebar();
    expect(workflowLink()!.active).toBe(true);
    expect(shortcutLinks().find((l) => l.label === 'Releases')!.active).toBe(false);
  });

  it('[ac:ac-link-workflow-slotu-skroty-nie-jest-a] the „Workflow” link is not active on /workflow-runs nor on /workflow-runs/<id>', async () => {
    h.config = projectOfType('workflow');
    for (const path of ['/workflow-runs', '/workflow-runs/run-42']) {
      h.pathname = path;
      await rerender();
      expect(workflowLink()!.active).toBe(false);
    }
    expect(isShortcutActive('/workflow-runs', '/workflow')).toBe(false);
    expect(isShortcutActive('/workflow-runs/run-42', '/workflow')).toBe(false);
  });

  it('[ac:ac-po-wejsciu-w-projektu-typu-workflow-l] after entering / of a Workflow project (the redirect to /workflow) the „Workflow” link is active', async () => {
    h.config = projectOfType('workflow');
    h.pathname = '/';
    // The landing at `/` hands over to `/workflow`, replacing the entry.
    act(() => root.render(createElement(HomeRedirect)));
    expect(h.navigations).toEqual([{ to: '/workflow', replace: true }]);
    expect(h.pathname).toBe('/workflow');
    await rerender();
    expect(workflowLink()!.active).toBe(true);
  });
});

describe('M50 `Skróty` — activity by the first path segment (regression)', () => {
  it('[section:8h2a734u] Plans is active on /plans/<x>, Briefs on /briefs/<x>, Releases on /releases/<x>', async () => {
    h.config = projectWithSubjects(['workflow', 'plans', 'briefs']);
    const cases: Array<[string, string]> = [
      ['/plans', 'Plans'],
      ['/plans/my-plan', 'Plans'],
      ['/briefs/2026/some-brief.md', 'Briefs'],
      ['/releases', 'Releases'],
      ['/releases/2.1.0', 'Releases'],
      ['/workflow', 'Workflow'],
    ];
    for (const [path, label] of cases) {
      h.pathname = path;
      await rerender();
      expect(shortcutLinks().filter((l) => l.active).map((l) => l.label)).toEqual([label]);
    }
  });

  it('[section:8h2a734u] a path whose first segment merely begins a main route lights no link', () => {
    expect(isShortcutActive('/plans-archive', '/plans')).toBe(false);
    expect(isShortcutActive('/releasesx/1', '/releases')).toBe(false);
    expect(isShortcutActive('/', '/workflow')).toBe(false);
    expect(isShortcutActive('/workflow/', '/workflow')).toBe(true);
  });
});
