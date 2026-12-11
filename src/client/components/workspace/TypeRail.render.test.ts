// @vitest-environment happy-dom
/**
 * 2.1.150 (M31 `m31l5001` Sloty, `Szyna`) — the type rail: `Home` on top, one
 * button per registry entry in the order of `GET /api/workspace/project-types`
 * with the entry's icon and rail label, a neutral icon for an unknown icon
 * name, a muted button for a type without projects, real `<a>` links to
 * `/type/<slug>`, the highlight of the current type (project route) or of
 * `Home` (workspace route), and no navigation on a plain click in the
 * current type.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TypeRail, type TypeRailProps } from './TypeRail.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let types: unknown[];
let workspace: unknown;
/** `defaultPrevented` of every click, read after React handled it. */
let clicks: boolean[];

function stopNavigation(e: Event) {
  clicks.push(e.defaultPrevented);
  // Keep happy-dom from following the link once the assertion data is taken.
  e.preventDefault();
}

async function flush() {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(props: TypeRailProps) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(TypeRail, props)));
  });
  await flush();
}

const rail = () => host.querySelector('[data-testid="type-rail"]');
const home = () => host.querySelector<HTMLAnchorElement>('[data-testid="type-rail-home"]');
const typeButtons = () => Array.from(host.querySelectorAll<HTMLAnchorElement>('[data-testid="type-rail-type"]'));
const typeButton = (slug: string) => host.querySelector<HTMLAnchorElement>(`[data-testid="type-rail-type"][data-type="${slug}"]`);

function click(el: Element, init: MouseEventInit = {}) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
  });
  return clicks[clicks.length - 1];
}

const registry = [
  { slug: 'spec', name: 'Specification', description: 'd', icon: 'BookOpen', railLabel: 'Specs' },
  { slug: 'codebase', name: 'Codebase', description: 'd', icon: 'Code', railLabel: 'Code' },
  { slug: 'skill', name: 'Skill', description: 'd', icon: 'NoSuchLucideIcon', railLabel: 'Skills' },
  { slug: 'workflow', name: 'Workflow', description: 'd', icon: 'Workflow', railLabel: 'Flows' },
];

const projects = [
  { id: 'app-spec', name: 'App spec', cwd: '/w/app-spec', live: true, projectType: 'spec', projectTypeName: 'Specification' },
  { id: 'app', name: 'App', cwd: '/w/app', live: true, projectType: 'codebase', projectTypeName: 'Codebase' },
  { id: 'old', name: 'Old', cwd: '/w/old', live: false, projectType: 'legacy-kind', projectTypeName: null },
];

beforeEach(() => {
  types = registry;
  workspace = { name: 'ws', kind: 'registry', lastOpenedProject: null, projects };
  clicks = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = String(url) === '/api/workspace/project-types' ? { types } : workspace;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  document.addEventListener('click', stopNavigation);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.removeEventListener('click', stopNavigation);
  host.remove();
  vi.unstubAllGlobals();
});

describe('type rail (M31 m31l5001 Szyna)', () => {
  it('[ac:ac-szyna-ma-po-jednym-przycisku-na-typ-w] one button per type, in the order of GET /api/workspace/project-types', async () => {
    await render({ route: 'project', currentType: 'spec' });
    expect(typeButtons().map((a) => a.dataset.type)).toEqual(['spec', 'codebase', 'skill', 'workflow']);

    // The client never re-sorts: another response order is the rail's order.
    act(() => root.unmount());
    root = createRoot(host);
    types = [registry[3], registry[0], registry[2], registry[1]];
    await render({ route: 'project', currentType: 'spec' });
    expect(typeButtons().map((a) => a.dataset.type)).toEqual(['workflow', 'spec', 'skill', 'codebase']);
  });

  it('[ac:ac-szyna-nie-ma-przycisku-dla-typu-spoza] a project type outside the registry gets no button', async () => {
    await render({ route: 'project', currentType: 'spec' });
    expect(typeButton('legacy-kind')).toBeNull();
    expect(typeButtons()).toHaveLength(registry.length);
  });

  it('[ac:ac-przycisk-typu-na-szynie-pokazuje-ikon] a type button shows the icon named by its registry entry', async () => {
    await render({ route: 'project', currentType: 'spec' });
    expect(typeButton('spec')!.querySelector('svg')!.getAttribute('class')).toContain('lucide-book-open');
    expect(typeButton('codebase')!.querySelector('svg')!.getAttribute('class')).toContain('lucide-code');
    expect(typeButton('workflow')!.querySelector('svg')!.getAttribute('class')).toContain('lucide-workflow');
  });

  it('[ac:ac-przycisk-typu-na-szynie-pokazuje-etyk] a type button shows the rail label of its registry entry', async () => {
    await render({ route: 'project', currentType: 'spec' });
    expect(typeButtons().map((a) => a.textContent)).toEqual(['Specs', 'Code', 'Skills', 'Flows']);
  });

  it('[ac:ac-przycisk-typu-z-nieznana-nazwa-ikony] an unknown icon name shows the neutral icon', async () => {
    await render({ route: 'project', currentType: 'spec' });
    const svg = typeButton('skill')!.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute('class')).toContain('lucide-circle');
    expect(typeButton('skill')!.textContent).toBe('Skills');
  });

  it('[ac:ac-przycisk-typu-bez-projektow-w-workspa] a type without projects in the workspace is muted', async () => {
    await render({ route: 'project', currentType: 'spec' });
    expect(typeButton('spec')!.dataset.muted).toBeUndefined();
    expect(typeButton('codebase')!.dataset.muted).toBeUndefined();
    expect(typeButton('skill')!.dataset.muted).toBe('true');
    expect(typeButton('workflow')!.dataset.muted).toBe('true');
    expect(typeButton('workflow')!.style.opacity).not.toBe('1');
  });

  it('[ac:ac-klik-w-przycisk-typu-z-ostatnio-otwar] [ac:ac-klik-w-przycisk-typu-bez-zapamietaneg] [ac:ac-klik-w-przycisk-typu-bez-projektow-w] a type button is a link to /type/<slug>, which the server resolves', async () => {
    await render({ route: 'project', currentType: 'spec' });
    for (const t of registry) {
      const a = typeButton(t.slug)!;
      expect(a.tagName).toBe('A');
      expect(a.getAttribute('href')).toBe(`/type/${t.slug}`);
      expect(a.getAttribute('target')).toBeNull();
    }
    // A plain click on another type is left to the browser: a document load.
    expect(click(typeButton('codebase')!)).toBe(false);
    // A muted type navigates too — the server sends it to /create-project?type=<slug>.
    expect(click(typeButton('workflow')!)).toBe(false);
  });

  it('[ac:ac-przycisk-home-na-szynie-nawiguje-na-w] Home sits on top, with the House icon, and links to /welcome', async () => {
    await render({ route: 'project', currentType: 'spec' });
    const links = Array.from(rail()!.querySelectorAll('a'));
    expect(links[0]).toBe(home());
    expect(home()!.getAttribute('href')).toBe('/welcome');
    expect(home()!.textContent).toBe('Home');
    expect(home()!.querySelector('svg')!.getAttribute('class')).toMatch(/lucide-(house|home)/);
    expect(click(home()!)).toBe(false);
  });

  it('[ac:ac-klik-w-przycisk-szyny-typu-biezacego] a plain click on the current type does not navigate', async () => {
    await render({ route: 'project', currentType: 'codebase' });
    expect(click(typeButton('codebase')!)).toBe(true);
  });

  it('[ac:ac-cmd-ctrl-klik-w-przycisk-typu-na-szyn] Cmd/Ctrl+click goes through the real <a>, so the browser opens a new tab', async () => {
    await render({ route: 'project', currentType: 'codebase' });
    for (const a of [typeButton('spec')!, typeButton('codebase')!]) {
      expect(a.tagName).toBe('A');
      expect(click(a, { ctrlKey: true })).toBe(false);
      expect(click(a, { metaKey: true })).toBe(false);
    }
  });

  it('[ac:ac-na-trasie-projektu-wyrozniony-jest-pr] on a project route the current project type is highlighted', async () => {
    await render({ route: 'project', currentType: 'codebase' });
    expect(typeButton('codebase')!.getAttribute('aria-current')).toBe('page');
    expect(host.querySelectorAll('[aria-current]')).toHaveLength(1);
    expect(home()!.getAttribute('aria-current')).toBeNull();
  });

  it('[ac:ac-na-trasie-workspace-u-wyrozniony-jest] on a workspace route Home is highlighted', async () => {
    await render({ route: 'workspace', currentType: '' });
    expect(home()!.getAttribute('aria-current')).toBe('page');
    expect(host.querySelectorAll('[aria-current]')).toHaveLength(1);
    // No type is "current" there, so every type click navigates.
    expect(click(typeButton('spec')!)).toBe(false);
  });

  it('[ac:ac-szerokosc-szyny-nie-zmienia-sie-przec] the rail has a fixed width and no drag handle', async () => {
    await render({ route: 'project', currentType: 'spec' });
    const el = rail() as HTMLElement;
    expect(el.style.width).toBe('64px');
    expect(el.style.minWidth).toBe('64px');
    expect(el.style.maxWidth).toBe('64px');
    expect(host.querySelector('[role="separator"]')).toBeNull();
    expect(host.querySelector('[class*="resize"]')).toBeNull();
  });
});
