// @vitest-environment happy-dom
/**
 * M31 workspace switcher — a large workspace must not push projects (or the
 * "Add project to workspace" action) past the bottom of the viewport. The popover is
 * height-bounded; only the project list scrolls, the header and "Add project to workspace"
 * stay pinned outside it, and the current project is scrolled into view.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../lib/api-core.js', () => ({ PROJECT_ID: 'p-25', PROJECT_TYPE: 'spec' }));
vi.mock('../ui/events.js', () => ({ openModal: vi.fn(), toast: { error: vi.fn() } }));
const nav = vi.hoisted(() => ({ hrefs: [] as string[] }));
vi.mock('../lib/document-nav.js', () => ({
  navigateDocument: (href: string) => {
    nav.hrefs.push(href);
  },
}));

import { ProjectSwitcher } from './ProjectSwitcher.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const projects = Array.from({ length: 30 }, (_, i) => ({
  id: `p-${i}`,
  name: `Project ${i}`,
  cwd: `/work/project-${i}`,
  live: true,
  projectType: 'spec',
  projectTypeName: 'Specification' as string | null,
}));
let workspaceProjects: typeof projects;

let host: HTMLDivElement;
let root: Root;
let scrolled: Element[];
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  nav.hrefs = [];
  scrolled = [];
  workspaceProjects = projects;
  fetchMock = vi.fn(
    async () => new Response(JSON.stringify({ name: 'default', projects: workspaceProjects }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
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
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function renderSwitcher() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(ProjectSwitcher, { projectName: 'Project 25', cwdPath: '/work/project-25' }),
      ),
    );
  });
}

async function clickToggle() {
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Switch project"]')!.click();
  });
  // Let the shared /api/workspace query resolve and the list render.
  await flush();
}

async function openSwitcher() {
  await renderSwitcher();
  await clickToggle();
}

describe('ProjectSwitcher — large workspace', () => {
  it('bounds the popover height and scrolls only the project list', async () => {
    await openSwitcher();

    const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(listbox.style.maxHeight).not.toBe('');

    const list = host.querySelector<HTMLElement>('[data-testid="project-switcher-list"]')!;
    expect(list.className).toContain('overflow-y-auto');
    expect(list.querySelectorAll('[role="option"]')).toHaveLength(30);
  });

  it('keeps "Add project to workspace" outside the scrolling list', async () => {
    await openSwitcher();

    const list = host.querySelector<HTMLElement>('[data-testid="project-switcher-list"]')!;
    const add = Array.from(host.querySelectorAll('a')).find((b) => b.textContent?.includes('Add project'))!;
    expect(add).toBeTruthy();
    expect(list.contains(add)).toBe(false);
  });

  it('scrolls the current project into view on open', async () => {
    await openSwitcher();

    const current = host.querySelector('[role="option"][aria-selected="true"]')!;
    expect(current.textContent).toContain('Project 25');
    expect(scrolled).toContain(current);
  });

  it('reads the list through the shared workspace query only when opened, and refreshes it on every open', async () => {
    await renderSwitcher();
    await flush();
    // Closed: no workspace read on mount.
    expect(fetchMock).not.toHaveBeenCalled();

    const workspaceReads = () => fetchMock.mock.calls.filter(([url]) => url === '/api/workspace').length;
    await clickToggle();
    expect(workspaceReads()).toBe(1);
    // 2.1.150: no type list is read — the switcher has no type groups.
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/workspace']);

    await clickToggle(); // close
    await clickToggle(); // reopen → the stale shared entry is refetched
    expect(workspaceReads()).toBe(2);
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(30);
  });
});

describe('ProjectSwitcher — Add project to workspace (M31 `m31l5001` Sloty)', () => {
  it('[ac:m31-switcher-add-project-navigates-to-create-project] the switcher action "Add project to workspace" navigates from the project route to /create-project?type=<slug> of the current project type with a document reload', async () => {
    const events = await import('../ui/events.js');
    await openSwitcher();
    const add = Array.from(host.querySelectorAll('a')).find(
      (b) => b.textContent?.trim() === 'Add project to workspace',
    );
    expect(add).toBeDefined();
    await act(async () => {
      add!.click();
    });
    // A document load of the workspace route (outside /p/<id>/), not a window.
    expect(nav.hrefs).toEqual(['/create-project?type=spec']);
    expect(events.openModal).not.toHaveBeenCalled();
    // The popover closes behind the navigation.
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });
});

describe('ProjectSwitcher — options and "Add project to workspace" are real links (L5 `tehej2wz`, M31 `m31l5001` Sloty, 2.2.18)', () => {
  /**
   * Dispatches `type` on `el` and reports whether a handler of the component
   * took the event over. A document-level listener (after React's root
   * listener) reads `defaultPrevented`, then cancels the default action so the
   * test DOM does not follow the link.
   */
  async function fire(el: Element, type: string, init: MouseEventInit): Promise<{ defaultPrevented: boolean }> {
    const seen = { defaultPrevented: true };
    const after = (e: Event) => {
      seen.defaultPrevented = e.defaultPrevented;
      e.preventDefault();
    };
    document.addEventListener(type, after);
    try {
      await act(async () => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
      });
    } finally {
      document.removeEventListener(type, after);
    }
    return seen;
  }

  const option = (name: string) =>
    Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).find((o) => o.textContent === name)!;
  const addAction = () =>
    Array.from(host.querySelectorAll<HTMLElement>('a')).find((a) => a.textContent?.trim() === 'Add project to workspace')!;

  it('[ac:ac-cmd-ctrl-klik-pozycji-listy-przelaczn] Cmd/Ctrl+click on an option is left to the browser (new tab) and links /p/<id>/', async () => {
    await openSwitcher();
    const other = option('Project 3');
    expect(other.getAttribute('href')).toBe('/p/p-3/');
    for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
      const res = await fire(other, 'click', { button: 0, ...mod });
      expect(res.defaultPrevented).toBe(false);
    }
    expect(nav.hrefs).toEqual([]);
    // The popover stays open; a plain click still reloads the document on the project route.
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();
    const plain = await fire(option('Project 3'), 'click', { button: 0 });
    expect(plain.defaultPrevented).toBe(true);
    expect(nav.hrefs).toEqual(['/p/p-3/']);
  });

  it('[ac:ac-klik-srodkowym-przyciskiem-w-pozycje] a middle-button click on an option is not taken over', async () => {
    await openSwitcher();
    const other = option('Project 7');
    expect(other.getAttribute('href')).toBe('/p/p-7/');
    const aux = await fire(other, 'auxclick', { button: 1 });
    expect(aux.defaultPrevented).toBe(false);
    const click = await fire(other, 'click', { button: 1 });
    expect(click.defaultPrevented).toBe(false);
    expect(nav.hrefs).toEqual([]);
  });

  it('[ac:ac-menu-kontekstowe-przegladarki-na-pozy] an option is an <a href> to the project route and its context menu is not taken over', async () => {
    await openSwitcher();
    const options = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options).toHaveLength(30);
    for (const o of options) {
      expect(o.tagName).toBe('A');
      expect(o.getAttribute('href')).toMatch(/^\/p\/p-\d+\/$/);
    }
    const menu = await fire(option('Project 12'), 'contextmenu', { button: 2 });
    expect(menu.defaultPrevented).toBe(false);
    expect(nav.hrefs).toEqual([]);
  });

  it('[ac:ac-cmd-ctrl-klik-akcji-add-project-to-wo] "Add project to workspace" links /create-project?type=<slug> and Cmd/Ctrl+click is not taken over', async () => {
    await openSwitcher();
    const add = addAction();
    expect(add.tagName).toBe('A');
    expect(add.getAttribute('href')).toBe('/create-project?type=spec');
    for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
      const res = await fire(addAction(), 'click', { button: 0, ...mod });
      expect(res.defaultPrevented).toBe(false);
    }
    const aux = await fire(addAction(), 'auxclick', { button: 1 });
    expect(aux.defaultPrevented).toBe(false);
    expect(nav.hrefs).toEqual([]);
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();
  });
});

describe('ProjectSwitcher — projects of the current type, alphabetically (M31 `m31l5001` Sloty, 2.1.150)', () => {
  const project = (id: string, projectType: string, projectTypeName: string | null) => ({
    id,
    name: id.toUpperCase(),
    cwd: `/work/${id}`,
    live: true,
    projectType,
    projectTypeName,
  });
  const optionNames = () =>
    Array.from(host.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')).map((o) => o.textContent);

  it('[ac:ac-lista-rozwijana-przelacznika-projektu-2] the dropdown holds only the projects of the current project type, with no type groups or headers', async () => {
    workspaceProjects = [
      project('s1', 'skill', 'Skill'),
      project('p-25', 'spec', 'Specification'),
      project('w1', 'writing-style', 'Writing Style'),
      project('a2', 'spec', 'Specification'),
    ];
    await openSwitcher();
    expect(optionNames()).toEqual(['A2', 'P-25']);
    const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(listbox.querySelector('[role="group"]')).toBeNull();
    expect(listbox.textContent).not.toContain('Skill');
    expect(listbox.textContent).not.toContain('Writing Style');
    expect(listbox.textContent).not.toContain('Specification');
  });

  it('[ac:ac-projekt-typu-spoza-rejestru-typow-nie] a project of a type outside the type registry is not in the dropdown', async () => {
    workspaceProjects = [
      project('z1', 'zeta-kind', null),
      project('p-25', 'spec', 'Specification'),
      // Same slug as the current type, but the current version does not know it.
      project('u1', 'spec', null),
    ];
    await openSwitcher();
    expect(optionNames()).toEqual(['P-25']);
    const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(listbox.textContent).not.toContain('zeta-kind');
    expect(listbox.textContent).not.toContain('Z1');
    expect(listbox.querySelector('[disabled]')).toBeNull();
  });

  it('[ac:ac-projekty-w-liscie-przelacznika-projek] the projects stand alphabetically by name, case-insensitively', async () => {
    workspaceProjects = [
      { ...project('p-25', 'spec', 'Specification'), name: 'gamma' },
      { ...project('b1', 'spec', 'Specification'), name: 'Beta' },
      { ...project('a1', 'spec', 'Specification'), name: 'alpha' },
      { ...project('d1', 'spec', 'Specification'), name: 'Delta' },
    ];
    await openSwitcher();
    expect(optionNames()).toEqual(['alpha', 'Beta', 'Delta', 'gamma']);
    // The current project stays highlighted.
    expect(host.querySelector('[role="option"][aria-selected="true"]')!.textContent).toBe('gamma');
  });

  it('[ac:ac-pozycja-listy-przelacznika-projektu-n] an option shows only the project name, not its directory', async () => {
    workspaceProjects = [project('p-25', 'spec', 'Specification'), project('a2', 'spec', 'Specification')];
    await openSwitcher();
    const options = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options).toHaveLength(2);
    for (const o of options) {
      expect(o.textContent).not.toContain('/work/');
      expect(o.innerHTML).not.toContain('/work/');
    }
  });
});

describe('ProjectSwitcher — no project directory in the entry (M31 `m31l5001` Sloty, 2.1.158)', () => {
  it('[ac:ac-wpis-slotu-naglowek-z-nazwa-biezacego] the `Nagłówek` entry with the current project name does not show that project\'s directory', async () => {
    await renderSwitcher();
    expect(host.textContent).toContain('Project 25');
    expect(host.textContent).not.toContain('/work/');
    expect(host.innerHTML).not.toContain('/work/');
  });

  it('[ac:ac-naglowek-sidebara-projektu-nie-ma-akc] the project sidebar header has no action opening the project directory in the file manager', async () => {
    await renderSwitcher();
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
    // Only the name toggle and the "Switch project" chevron.
    expect(buttons).toHaveLength(2);
    for (const b of buttons) {
      expect(b.getAttribute('title') ?? '').not.toContain('file manager');
      await act(async () => {
        b.click();
      });
    }
    await flush();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('/reveal'))).toBe(false);
  });
});

describe('ProjectSwitcher — a long project name (M31 `m31l5001` Sloty, 2.1.127)', () => {
  const LONG = 'A very long project name that does not fit in the Branding bar of the sidebar header';

  async function renderLong() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        createElement(QueryClientProvider, { client: qc }, createElement(ProjectSwitcher, { projectName: LONG, cwdPath: '/work/long' })),
      );
    });
  }

  it('[ac:ac-nazwa-projektu-dluzsza-niz-pasek-nagl] a name longer than the bar truncates with an ellipsis: the entry takes the rest of the bar and may shrink, the name is one truncated line', async () => {
    await renderLong();
    const entry = host.firstElementChild as HTMLElement;
    // The entry fills the rest of the flex bar and can shrink below its content.
    expect(entry.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex-1', 'min-w-0']));
    const name = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    expect(name.textContent).toBe(LONG);
    // `truncate` = overflow hidden + text-overflow: ellipsis + nowrap.
    expect(name.className.split(/\s+/)).toContain('truncate');
    expect(name.parentElement!.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex-1', 'min-w-0']));
  });

  it('[ac:ac-tooltip-ucietej-nazwy-projektu-w-nagl] the tooltip of the truncated name shows the full project name', async () => {
    await renderLong();
    const name = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    expect(name.getAttribute('title')).toBe(LONG);
  });
});
