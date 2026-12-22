// @vitest-environment happy-dom
/**
 * 2.1.77 (M50 `0p15a2js`, `76e8kkze`, `8h2a734u`) — the project shell by type,
 * read through capabilities:
 *
 *  - the ELEMENTS section (the sidebar's "Entities" card) exists only with the
 *    capability `entities`; without it the sidebar goes from the page-tree slot
 *    straight to the OTHERS link;
 *  - the OTHERS items Tags (`entities`) and Briefs (`briefs`) drop out of the
 *    list without the capability, the rest keep their order;
 *  - 2.1.86: the Branding strip carries no type — the shell reads neither the
 *    `projectType` key nor `GET /api/workspace/project-types`; the capability
 *    set is its only dependency on the type registry.
 *
 * The capability set and the type list are the host registry's own entries
 * (`HOST_PROJECT_TYPE_ENTRIES`), as `GET /api/config` (`capabilities`, derived
 * from the type by the context factory) and the type-list route serve them.
 *
 * 2.2.8 (M50 `0p15a2js`, brief §14): sidebar items drop out by subject, never
 * by project type. The subject cases below (`projectWithSubjects`) pair a
 * subject set with a project type whose own subjects differ, so a gate read
 * from the type would fail them. The type-based case "spec OTHERS has no
 * Plans / Releases" is retired.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectTypeCard } from '../../shared/project-types.js';

const h = vi.hoisted(() => ({
  config: undefined as undefined | { projectType: string; capabilities?: string[] },
  typeCards: [] as Array<{ slug: string; name: string; description: string }>,
  typeListCalls: 0,
  /** 2.1.127: the runner host records of the workspace (`['runner-hosts']`). */
  runnerHosts: [] as Array<{ id: string; name: string; status: string }>,
  /** 2.1.193: the release list (`['releases']`), newest first; `'error'` = a failed read. */
  releases: [] as Array<{ id: number; name: string }> | 'error',
  pathname: '/',
  /** `GET /api/sidebar-accordions`; `[]` = no page-tree slot (M02 `66se825m`). */
  accordions: [] as Array<{ rootId: string; key: string; label: string; path: string }>,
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

// The config read (`GET /api/config`) as the server answers it for the
// project; the capability gate is the shell's own helper.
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

vi.mock('../hooks/usePages.js', () => ({
  usePages: () => ({ data: [] }),
  useSidebarAccordions: () => ({ data: h.accordions, isSuccess: true }),
  usePagesSearch: () => ({ data: [], isFetching: false }),
}));
vi.mock('./ProjectSwitcher.js', () => ({
  ProjectSwitcher: () => createElement('div', { 'data-testid': 'project-switcher' }),
}));

import { Sidebar } from './Sidebar.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../server/project-types/entries.js';
import { typeItemsOf } from '../../server/project-types/registry.js';
import { workspaceNavigation } from '../lib/workspace-shadows.js';

const RUNNER_HOSTS_URL = '/api/workspace/runner-hosts?limit=200';
const HOST = { id: 'h-1', name: 'build-box', status: 'connected' };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOST_CARDS: ProjectTypeCard[] = HOST_PROJECT_TYPE_ENTRIES.map((e) => ({
  slug: e.slug,
  name: e.name,
  description: e.description,
  icon: e.icon,
  railLabel: e.railLabel,
}));

/** The project's config as the server derives it from its type. */
function projectOfType(slug: string): { projectType: string; capabilities: string[] } {
  const entry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === slug);
  if (!entry) throw new Error(`no host type ${slug}`);
  return { projectType: slug, capabilities: typeItemsOf(entry) };
}

/**
 * A project with exactly these subjects (`capabilities` of `GET /api/config`).
 * `projectType` is `spec` on purpose: the sidebar must not read it.
 */
function projectWithSubjects(subjects: string[]): { projectType: string; capabilities: string[] } {
  return { projectType: 'spec', capabilities: subjects };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.config = undefined;
  h.typeCards = HOST_CARDS;
  h.typeListCalls = 0;
  h.runnerHosts = [];
  h.releases = [];
  h.pathname = '/';
  h.accordions = [];
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).endsWith('/api/releases')) {
      if (h.releases === 'error') {
        return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'boom' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ releases: h.releases }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (String(url) === RUNNER_HOSTS_URL) {
      return new Response(JSON.stringify({ data: h.runnerHosts, total: h.runnerHosts.length }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (String(url) !== '/api/workspace/project-types') throw new Error(`unexpected fetch ${String(url)}`);
    h.typeListCalls += 1;
    return new Response(JSON.stringify({ types: h.typeCards }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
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
  return qc;
}

/** The ELEMENTS section: its heading and its list. */
function elementsSection() {
  const aside = host.querySelector('aside')!;
  const heading = Array.from(aside.querySelectorAll('span')).find((s) => s.textContent === 'Elements') ?? null;
  return { heading, list: aside.querySelector('[data-elements-list]') };
}

/** Opens the OTHERS side menu and returns its items: label + route. */
async function othersItems(): Promise<Array<{ label: string; href: string }>> {
  const trigger = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')).find((b) =>
    b.textContent?.includes('OTHERS'),
  );
  expect(trigger).toBeDefined();
  await act(async () => {
    trigger!.click();
  });
  const menu = document.querySelector('[role="menu"][aria-label="Others"]');
  expect(menu).not.toBeNull();
  return Array.from(menu!.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]')).map((a) => ({
    label: a.textContent ?? '',
    href: a.getAttribute('href') ?? '',
  }));
}

describe('M50 shell by project type — sidebar composition from capabilities', () => {
  it('[ac:m50-no-elements-without-entities] in a project without the subject `entities` the sidebar has no section headed `ELEMENTS` — no heading, no list, no "no types configured" message', async () => {
    for (const subjects of [['pages', 'plans', 'briefs'], ['pages', 'plans'], ['sources', 'briefs']]) {
      h.config = projectWithSubjects(subjects);
      await renderSidebar();
      const { heading, list } = elementsSection();
      expect(heading).toBeNull();
      expect(list).toBeNull();
      expect(host.textContent).not.toContain('No entity types configured.');
      act(() => root.unmount());
      root = createRoot(host);
    }
    // The sidebar goes from the page-tree slot straight to the OTHERS link.
    h.config = projectWithSubjects(['pages', 'plans', 'briefs']);
    await renderSidebar();
    expect(host.textContent).toContain('OTHERS');
  });

  it('[section:0p15a2js] with the subject `entities` the ELEMENTS section stands, whatever the project type', async () => {
    h.config = { projectType: 'skill', capabilities: ['pages', 'entities'] };
    await renderSidebar();
    expect(elementsSection().heading).not.toBeNull();
    expect(elementsSection().list).not.toBeNull();
  });

  it('[ac:m50-no-tags-in-others-without-entities] in a `skill` project the OTHERS section has no "Tags" item (neither in the menu nor a /tags route)', async () => {
    h.config = projectOfType('skill');
    await renderSidebar();
    const items = await othersItems();
    expect(items.map((i) => i.label)).not.toContain('Tags');
    expect(items.map((i) => i.href)).not.toContain('/tags');
  });

  it('[ac:ac-w-projekcie-typu-skill-slot-skroty-si] in a `skill` project neither OTHERS nor the `Skróty` slot has "Briefs" — no link to the briefs list (/briefs)', async () => {
    h.config = projectOfType('skill');
    await renderSidebar();
    expect(shortcutLinks().map((l) => l.label)).not.toContain('Briefs');
    const items = await othersItems();
    expect(items.map((i) => i.label)).not.toContain('Briefs');
    expect(host.querySelector('a[href="/briefs"]')).toBeNull();
  });

  it('[ac:ac-w-projekcie-typu-skill-w-workspace-be-2] in a project with `pages` and without `entities`, in a workspace without a runner host record, the OTHERS menu shows TODOs, Links in that order', async () => {
    h.config = projectWithSubjects(['pages', 'plans', 'briefs']);
    h.runnerHosts = [];
    await renderSidebar();
    const items = await othersItems();
    expect(items).toEqual([
      { label: 'TODOs', href: '/todos' },
      { label: 'Links', href: '/links' },
    ]);
  });

  it('[ac:ac-projekt-typu-skill-nie-ma-karty-entit] a Skill project has neither the Entities card (ELEMENTS) nor Briefs in the side panel', async () => {
    h.config = projectOfType('skill');
    await renderSidebar();
    expect(elementsSection().heading).toBeNull();
    expect(elementsSection().list).toBeNull();
    const items = await othersItems();
    expect(items.map((i) => i.label)).not.toContain('Briefs');
  });

  it('[ac:ac-projekt-typu-writing-style-nie-ma-kar] a Writing Style project has neither the Entities card (ELEMENTS) nor Briefs in the side panel', async () => {
    h.config = projectOfType('writing-style');
    await renderSidebar();
    expect(elementsSection().heading).toBeNull();
    expect(elementsSection().list).toBeNull();
    const items = await othersItems();
    expect(items.map((i) => i.label)).not.toContain('Briefs');
    expect(items.map((i) => i.href)).not.toContain('/briefs');
  });

  it('[ac:ac-projekt-zarejestrowany-jako-specyfika] a project registered as Specification has, once activated, the Entities card (ELEMENTS) and Briefs in the side panel', async () => {
    h.config = projectOfType('spec');
    await renderSidebar();
    const { heading, list } = elementsSection();
    expect(heading).not.toBeNull();
    expect(list).not.toBeNull();
    const items = await othersItems();
    expect(items.map((i) => i.label)).toEqual(['TODOs', 'Tags', 'Links']);
  });

  it('[section:0p15a2js] Tags needs `entities`, TODOs and Links need `pages`: a project with `entities` and without `pages` has only Tags in OTHERS', async () => {
    h.config = projectWithSubjects(['entities', 'plans']);
    await renderSidebar();
    const items = await othersItems();
    expect(items).toEqual([{ label: 'Tags', href: '/tags' }]);
  });

  it('[section:0p15a2js] a project without `pages` and `entities`, in a workspace without a runner host record, has no OTHERS link', async () => {
    h.config = projectWithSubjects(['sources', 'briefs']);
    h.runnerHosts = [];
    await renderSidebar();
    expect(host.textContent).not.toContain('OTHERS');
  });

  it('[ac:ac-w-projekcie-typu-workflow-sidebar-nie] in a project without the subject `plans` the sidebar has no "Plans" link', async () => {
    h.config = projectWithSubjects(['pages', 'entities', 'briefs']);
    await renderSidebar();
    expect(host.querySelector('a[href="/plans"]')).toBeNull();
    expect(shortcutLinks().map((l) => l.label)).toEqual(['Briefs', 'Releases']);
    act(() => root.unmount());
    root = createRoot(host);
    h.config = projectOfType('workflow');
    await renderSidebar();
    expect(host.querySelector('a[href="/plans"]')).toBeNull();
    // 2.2.18 (M70 `7406yrvs`): the subject `workflow` brings the Workflow link first.
    expect(shortcutLinks().map((l) => l.label)).toEqual(['Workflow', 'Releases']);
  });
});

/** The links of the `Skróty` slot: label, route, active flag and the Releases caption. */
function shortcutLinks() {
  const slot = host.querySelector('[data-shortcuts-slot]');
  if (!slot) return [];
  return Array.from(slot.querySelectorAll<HTMLAnchorElement>('a')).map((a) => ({
    label: a.querySelector('span')?.textContent ?? '',
    href: a.getAttribute('href') ?? '',
    active: a.hasAttribute('data-active'),
    caption: a.querySelector<HTMLElement>('[data-release-caption]'),
  }));
}

describe('M50 `Skróty` slot (2.1.193)', () => {
  it('[ac:ac-slot-skroty-sidebara-nie-ma-naglowka] [ac:ac-slot-skroty-sidebara-stoi-bezposredni] the slot has no section heading and stands right under the header, above the page-tree slot', async () => {
    h.config = projectOfType('spec');
    h.accordions = [{ rootId: 'pages', key: 'pages', label: 'Docs', path: '' }];
    await renderSidebar();
    const aside = host.querySelector('aside')!;
    const slot = aside.querySelector('[data-shortcuts-slot]')!;
    expect(slot).not.toBeNull();
    expect(slot.querySelector('.uppercase')).toBeNull();
    expect(slot.previousElementSibling).toBe(aside.firstElementChild);
    const pagesHeading = Array.from(aside.querySelectorAll('span')).find((s) => s.textContent === 'Pages')!;
    expect(slot.compareDocumentPosition(pagesHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slot.nextElementSibling!.contains(pagesHeading)).toBe(true);
  });

  it('[ac:ac-w-projekcie-z-mozliwoscia-plans-slot] [ac:ac-link-releases-w-slocie-skroty-prowadz] a spec project shows Plans → /plans and Releases → /releases', async () => {
    h.config = projectOfType('spec');
    await renderSidebar();
    expect(shortcutLinks().map((l) => [l.label, l.href])).toEqual([
      ['Plans', '/plans'],
      ['Releases', '/releases'],
    ]);
  });

  it('[ac:ac-w-projekcie-typu-codebase-slot-skroty] [ac:ac-w-projekcie-z-mozliwoscia-briefs-slot] a project with `briefs` and without `plans` shows Briefs → /briefs, Releases — the only /briefs link', async () => {
    h.config = projectWithSubjects(['pages', 'briefs']);
    await renderSidebar();
    expect(shortcutLinks().map((l) => [l.label, l.href])).toEqual([
      ['Briefs', '/briefs'],
      ['Releases', '/releases'],
    ]);
    expect(host.querySelectorAll('a[href="/briefs"]').length).toBe(1);
  });

  it('[ac:ac-w-projekcie-typu-skill-slot-skroty-po] a project with `plans` and without `briefs` shows Plans, Releases', async () => {
    h.config = projectWithSubjects(['pages', 'entities', 'plans']);
    await renderSidebar();
    expect(shortcutLinks().map((l) => l.label)).toEqual(['Plans', 'Releases']);
  });

  it('[ac:ac-link-plans-slotu-skroty-jest-aktywny] Plans is active on a plan page', async () => {
    h.config = projectOfType('spec');
    h.pathname = '/plans/my-plan';
    await renderSidebar();
    expect(shortcutLinks().map((l) => [l.label, l.active])).toEqual([
      ['Plans', true],
      ['Releases', false],
    ]);
  });

  it('[ac:ac-link-briefs-slotu-skroty-jest-aktywny] Briefs is active on a brief page', async () => {
    h.config = projectOfType('codebase');
    h.pathname = '/briefs/2026/some-brief.md';
    await renderSidebar();
    expect(shortcutLinks().find((l) => l.label === 'Briefs')!.active).toBe(true);
    expect(shortcutLinks().find((l) => l.label === 'Releases')!.active).toBe(false);
  });

  it('[ac:ac-link-releases-slotu-skroty-jest-aktyw] Releases is active on a release page', async () => {
    h.config = projectOfType('spec');
    h.pathname = '/releases/2.1.0';
    await renderSidebar();
    expect(shortcutLinks().find((l) => l.label === 'Releases')!.active).toBe(true);
    expect(shortcutLinks().find((l) => l.label === 'Plans')!.active).toBe(false);
  });

  it('[ac:ac-obok-linku-releases-stoi-nazwa-najnow] [ac:ac-podpis-linku-releases-ma-kolor-color] [ac:ac-tooltip-ucietego-podpisu-linku-releas] next to "Releases" stands the newest release name, muted, ellipsised, the full name as its tooltip', async () => {
    h.config = projectOfType('spec');
    h.releases = [
      { id: 2, name: '2.1.193-a-rather-long-release-name' },
      { id: 1, name: '2.1.0' },
    ];
    await renderSidebar();
    const caption = shortcutLinks().find((l) => l.label === 'Releases')!.caption!;
    expect(caption).not.toBeNull();
    expect(caption.textContent).toBe('2.1.193-a-rather-long-release-name');
    expect(caption.style.color).toBe('var(--c-muted)');
    expect(caption.classList.contains('truncate')).toBe(true);
    expect(caption.getAttribute('title')).toBe('2.1.193-a-rather-long-release-name');
    expect(shortcutLinks().find((l) => l.label === 'Plans')!.caption).toBeNull();
  });

  it('[ac:ac-w-projekcie-bez-wydan-link-releases-n] without any release the "Releases" link has no caption', async () => {
    h.config = projectOfType('spec');
    h.releases = [];
    await renderSidebar();
    expect(shortcutLinks().find((l) => l.label === 'Releases')!.caption).toBeNull();
  });

  it('[ac:ac-przy-nieudanym-odczycie-listy-wydan-l] a failed read of the release list leaves the "Releases" link without a caption', async () => {
    h.config = projectOfType('spec');
    h.releases = 'error';
    await renderSidebar();
    const link = shortcutLinks().find((l) => l.label === 'Releases')!;
    expect(link.href).toBe('/releases');
    expect(link.caption).toBeNull();
  });

  it('[ac:ac-po-utworzeniu-wydania-podpis-linku-re] after a release is created the "Releases" caption shows its name, without a reload', async () => {
    h.config = projectOfType('spec');
    h.releases = [{ id: 1, name: '2.1.0' }];
    const qc = await renderSidebar();
    expect(shortcutLinks().find((l) => l.label === 'Releases')!.caption!.textContent).toBe('2.1.0');
    // The create mutation invalidates the shared `['releases']` query.
    h.releases = [
      { id: 2, name: '2.2.0' },
      { id: 1, name: '2.1.0' },
    ];
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['releases'] });
    });
    await flush();
    const caption = shortcutLinks().find((l) => l.label === 'Releases')!.caption!;
    expect(caption.textContent).toBe('2.2.0');
    expect(caption.getAttribute('title')).toBe('2.2.0');
  });

  it('[ac:ac-po-zmianie-nazwy-najnowszego-wydania] after the newest release is renamed the "Releases" caption shows the new name, without a reload', async () => {
    h.config = projectOfType('spec');
    h.releases = [
      { id: 2, name: '2.2.0' },
      { id: 1, name: '2.1.0' },
    ];
    const qc = await renderSidebar();
    expect(shortcutLinks().find((l) => l.label === 'Releases')!.caption!.textContent).toBe('2.2.0');
    // The rename mutation invalidates the shared `['releases']` query.
    h.releases = [
      { id: 2, name: '2.2.0-final' },
      { id: 1, name: '2.1.0' },
    ];
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['releases'] });
    });
    await flush();
    const caption = shortcutLinks().find((l) => l.label === 'Releases')!.caption!;
    expect(caption.textContent).toBe('2.2.0-final');
    expect(caption.getAttribute('title')).toBe('2.2.0-final');
  });
});

describe('M50 OTHERS — the „Remote runs” item (M55, 2.1.127)', () => {
  it('[ac:ac-menu-others-projektu-ma-pozycje-remot] [section:8h2a734u] with a runner host record of the workspace OTHERS ends with „Remote runs”, a document link to /workspace/runs; a click loads the workspace document there', async () => {
    h.config = projectOfType('spec');
    h.runnerHosts = [HOST];
    await renderSidebar();
    const items = await othersItems();
    expect(items.map((i) => i.label)).toEqual(['TODOs', 'Tags', 'Links', 'Remote runs']);
    expect(items.at(-1)!.href).toBe('/workspace/runs');

    const menu = document.querySelector('[role="menu"][aria-label="Others"]')!;
    const item = Array.from(menu.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]')).at(-1)!;
    // Never active: the workspace route has no sidebar.
    expect(item.style.fontWeight).toBe('400');
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    await act(async () => {
      item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(assign).toHaveBeenCalledWith('/workspace/runs');
    assign.mockRestore();
    // The click closes the menu.
    expect(document.querySelector('[role="menu"][aria-label="Others"]')).toBeNull();
  });

  it('[ac:ac-menu-others-projektu-ma-pozycje-remot] [section:0p15a2js] „Remote runs” requires no capability: a `skill` project with a runner host record has it last', async () => {
    h.config = projectOfType('skill');
    h.runnerHosts = [HOST];
    await renderSidebar();
    const items = await othersItems();
    expect(items.map((i) => i.label)).toEqual(['TODOs', 'Links', 'Remote runs']);
  });

  it('[ac:ac-menu-others-projektu-nie-ma-pozycji-r] without a runner host record of the workspace OTHERS has no „Remote runs” item', async () => {
    h.config = projectOfType('spec');
    h.runnerHosts = [];
    await renderSidebar();
    const items = await othersItems();
    expect(items.map((i) => i.label)).not.toContain('Remote runs');
    expect(items.map((i) => i.href)).not.toContain('/workspace/runs');
  });
});

describe('M50 shell by project type — the Branding strip carries no type (2.1.86)', () => {
  it('[ac:ac-naglowek-sidebara-na-trasie-projektu] the sidebar header on a project route shows no name of the current project\'s type, and the shell does not read the type list', async () => {
    for (const slug of ['spec', 'writing-style', 'skill']) {
      h.config = projectOfType(slug);
      h.typeListCalls = 0;
      await renderSidebar();
      const strip = host.querySelector('aside')!.firstElementChild as HTMLElement;
      // The Nagłówek entry and the settings cog — nothing else (2.1.158: the branding is on the rail).
      expect(strip.querySelector('a[href="https://claude4spec.inharness.ai"]')).toBeNull();
      expect(strip.querySelector('[data-testid="project-switcher"]')).not.toBeNull();
      expect(strip.querySelector('button[aria-label="Open settings"]')).not.toBeNull();
      expect(host.querySelector('[data-project-type-label]')).toBeNull();
      const name = HOST_CARDS.find((c) => c.slug === slug)!.name;
      expect(strip.textContent).not.toContain(name);
      expect(h.typeListCalls).toBe(0);
      act(() => root.unmount());
      root = createRoot(host);
    }
  });
});
