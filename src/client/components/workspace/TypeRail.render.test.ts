// @vitest-environment happy-dom
/**
 * 2.1.150 (M31 `m31l5001` Sloty, `Szyna`) — the type rail: `Home` on top, one
 * button per registry entry in the order of `GET /api/workspace/project-types`
 * with the entry's icon and rail label, a neutral icon for an unknown icon
 * name, a muted button for a type without projects, real `<a>` links to
 * `/type/<slug>`, the highlight of the current type (project route) or of
 * `Home` (workspace route), and no navigation on a plain click in the
 * current type.
 *
 * 2.1.161 (M50 `8h2a734u`, M54 `wzku2ck1`): the `Stopka szyny` region holds
 * two entries in the closed order GIT → Hosts; the Hosts button with its
 * aggregate-state indicator, tooltips and highlight on `/workspace/hosts`.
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
/** `GET /api/git/status` of the workspace's repository (M28 rhj0h9rl). */
let gitStatus: unknown;
/** `GET /api/workspace/runner-hosts` (M54 L4): the records, or `'fail'` for a 500. */
let runnerHosts: { status: string }[] | 'fail';
/** The query client of the last render. */
let client: QueryClient;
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
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
  gitStatus = { detected: false, rootPath: null, remoteUrl: null, branch: null, isDirty: false, ahead: null, behind: null, lastFetchedAt: null };
  runnerHosts = [];
  clicks = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/workspace/runner-hosts')) {
        if (runnerHosts === 'fail') {
          return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'boom' } }), { status: 500 });
        }
        return new Response(JSON.stringify({ data: runnerHosts, total: runnerHosts.length }), { status: 200 });
      }
      const body =
        String(url) === '/api/workspace/project-types'
          ? { types }
          : String(url) === '/api/git/status'
            ? gitStatus
            : workspace;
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
    // The first rail link after the shell's branding.
    const links = Array.from(rail()!.querySelectorAll('a')).filter((a) => !a.closest('[data-testid="type-rail-branding"]'));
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

  it('[ac:ac-branding-aplikacji-stoi-na-szynie-nad] [section:8h2a734u] the application branding stands at the top of the rail, above Home', async () => {
    for (const route of ['project', 'workspace'] as const) {
      await render({ route, currentType: route === 'project' ? 'spec' : '' });
      const branding = rail()!.querySelector<HTMLAnchorElement>('a[href="https://claude4spec.inharness.ai"]');
      expect(branding).not.toBeNull();
      expect(branding!.querySelector('svg')).not.toBeNull();
      const links = Array.from(rail()!.querySelectorAll('a'));
      expect(links[0]).toBe(branding);
      expect(links.indexOf(branding!)).toBeLessThan(links.indexOf(home()!));
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it('[ac:ac-klik-w-branding-aplikacji-na-szynie-o] a click on the rail branding opens the product page in a new tab, not a route of the app', async () => {
    await render({ route: 'project', currentType: 'spec' });
    const branding = rail()!.querySelector<HTMLAnchorElement>('a[href="https://claude4spec.inharness.ai"]')!;
    expect(branding.getAttribute('target')).toBe('_blank');
    expect(branding.getAttribute('rel')).toContain('noopener');
    expect(click(branding)).toBe(false);
  });

  it('[ac:ac-na-trasie-projektu-szyna-ma-to-samo-t] [ac:ac-na-trasie-workspace-u-szyna-ma-to-sam] the rail has the panel surface background (the sidebar\'s) on both route kinds', async () => {
    await render({ route: 'project', currentType: 'spec' });
    const projectBg = (rail() as HTMLElement).style.background;
    expect(projectBg).toBe('var(--c-panel)');
    act(() => root.unmount());
    root = createRoot(host);
    await render({ route: 'workspace', currentType: '' });
    expect((rail() as HTMLElement).style.background).toBe(projectBg);
  });

  it('[ac:ac-na-trasie-projektu-u-dolu-szyny-stoi] [ac:ac-na-trasie-workspace-u-u-dolu-szyny-st] [section:8h2a734u] the Stopka szyny region stands at the bottom of the rail on both route kinds, below the Szyna entry', async () => {
    gitStatus = { ...(gitStatus as object), detected: true, rootPath: '/w', branch: 'main', ahead: 0, behind: 0 };
    for (const route of ['project', 'workspace'] as const) {
      await render({ route, currentType: route === 'project' ? 'spec' : '', path: route === 'workspace' ? '/welcome' : undefined });
      const footer = rail()!.querySelector('[data-testid="type-rail-footer"]')!;
      expect(footer).not.toBeNull();
      expect(footer.getAttribute('data-slot')).toBe('Stopka szyny');
      // The region is the rail's last child, outside the scrolled Szyna entry.
      expect(rail()!.lastElementChild).toBe(footer);
      expect(footer.contains(home())).toBe(false);
      expect(footer.querySelector('[data-testid="type-rail-git"]')).not.toBeNull();
      // The region does not change the rail's width.
      expect((rail() as HTMLElement).style.width).toBe('64px');
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it('[ac:ac-na-workspace-git-przycisk-git-jest-wy] [ac:ac-na-workspace-git-przycisk-home-szyny] on /workspace/git the GIT button is highlighted and Home is not', async () => {
    gitStatus = { ...(gitStatus as object), detected: true, rootPath: '/w', branch: 'main', ahead: 0, behind: 0 };
    await render({ route: 'workspace', currentType: '', path: '/workspace/git' });
    const git = host.querySelector('[data-testid="type-rail-git"]')!;
    expect(git.getAttribute('aria-current')).toBe('page');
    expect(home()!.getAttribute('aria-current')).toBeNull();
    expect(host.querySelectorAll('[aria-current]')).toHaveLength(1);
  });

  it('[ac:ac-na-trasie-workspace-u-wyrozniony-jest] on a workspace route no footer entry claims, Home is highlighted and the GIT button is not', async () => {
    gitStatus = { ...(gitStatus as object), detected: true, rootPath: '/w', branch: 'main', ahead: 0, behind: 0 };
    await render({ route: 'workspace', currentType: '', path: '/workspace/shadows' });
    expect(home()!.getAttribute('aria-current')).toBe('page');
    expect(host.querySelector('[data-testid="type-rail-git"]')!.getAttribute('aria-current')).toBeNull();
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

describe('Hosts button in the Stopka szyny (M54 wzku2ck1, M50 8h2a734u)', () => {
  const footer = () => rail()!.querySelector('[data-testid="type-rail-footer"]')!;
  const hosts = () => host.querySelector<HTMLAnchorElement>('[data-testid="type-rail-hosts"]');
  const indicator = () => hosts()!.querySelector('[data-hosts-rail-indicator]');
  const dot = () => hosts()!.querySelector<HTMLElement>('[data-hosts-rail-dot]');
  const count = () => hosts()!.querySelector('[data-hosts-rail-count]')?.textContent;
  const detectedGit = () => {
    gitStatus = { ...(gitStatus as object), detected: true, rootPath: '/w', branch: 'main', ahead: 0, behind: 0 };
  };
  const refetch = async () => {
    await act(async () => {
      await client.refetchQueries({ queryKey: ['runner-hosts'] });
    });
    await flush();
  };

  it('[ac:ac-przycisk-hosts-stoi-w-stopce-szyny-po] [section:8h2a734u] the footer holds two entries, GIT then Hosts directly below it', async () => {
    detectedGit();
    for (const route of ['project', 'workspace'] as const) {
      await render({ route, currentType: route === 'project' ? 'spec' : '', path: route === 'workspace' ? '/welcome' : undefined });
      const entries = Array.from(footer().children).map((el) => el.getAttribute('data-testid'));
      expect(entries).toEqual(['type-rail-git', 'type-rail-hosts']);
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it('[ac:ac-przycisk-hosts-stoi-w-stopce-szyny-gd-2] without a detected repository the footer holds the Hosts button alone', async () => {
    await render({ route: 'workspace', currentType: '', path: '/welcome' });
    expect(Array.from(footer().children).map((el) => el.getAttribute('data-testid'))).toEqual(['type-rail-hosts']);
  });

  it('[ac:ac-przycisk-hosts-stoi-w-stopce-szyny-gd] [ac:ac-bez-rekordow-hosta-przycisk-hosts-nie] [ac:ac-bez-wskaznika-podpowiedz-przycisku-ho] without host records the button stands, with no indicator and the tooltip Runner hosts', async () => {
    runnerHosts = [];
    await render({ route: 'project', currentType: 'spec' });
    expect(footer().contains(hosts())).toBe(true);
    expect(hosts()!.textContent).toBe('Hosts');
    expect(hosts()!.querySelector('svg')!.getAttribute('class')).toContain('lucide-server');
    expect(indicator()).toBeNull();
    expect(hosts()!.getAttribute('title')).toBe('Runner hosts');
  });

  it('[ac:ac-na-trasie-projektu-bez-pages-przycisk-2] on a project route of a type without pages the Hosts button stands in the footer', async () => {
    await render({ route: 'project', currentType: 'codebase' });
    expect(footer().contains(hosts())).toBe(true);
  });

  it('[ac:ac-klik-w-przycisk-hosts-otwiera-workspa] the Hosts button is a real link to /workspace/hosts', async () => {
    await render({ route: 'project', currentType: 'spec' });
    expect(hosts()!.tagName).toBe('A');
    expect(hosts()!.getAttribute('href')).toBe('/workspace/hosts');
    expect(click(hosts()!)).toBe(false);
  });

  it('[ac:ac-na-workspace-hosts-przycisk-hosts-jes] [ac:ac-na-workspace-hosts-przycisk-home-szyn] on /workspace/hosts the Hosts button is highlighted and Home is not', async () => {
    detectedGit();
    await render({ route: 'workspace', currentType: '', path: '/workspace/hosts' });
    expect(hosts()!.getAttribute('aria-current')).toBe('page');
    expect(home()!.getAttribute('aria-current')).toBeNull();
    expect(host.querySelector('[data-testid="type-rail-git"]')!.getAttribute('aria-current')).toBeNull();
    expect(host.querySelectorAll('[aria-current]')).toHaveLength(1);
  });

  it('[ac:ac-liczba-we-wskazniku-przycisku-hosts-r] [ac:ac-przy-wskazniku-podpowiedz-przycisku-h] the indicator counts the connected hosts; the tooltip reads Hosts connected: <N> of <M>', async () => {
    runnerHosts = [{ status: 'connected' }, { status: 'unreachable' }, { status: 'connected' }];
    await render({ route: 'project', currentType: 'spec' });
    expect(indicator()).not.toBeNull();
    expect(count()).toBe('2');
    expect(dot()!.style.background).toBe('var(--c-yellow-ink)');
    expect(hosts()!.getAttribute('title')).toBe('Hosts connected: 2 of 3');
  });

  it('[ac:ac-gdy-workspace-ma-rekordy-hosta-a-zade] records without a connected host show the count 0', async () => {
    runnerHosts = [{ status: 'connecting' }];
    await render({ route: 'project', currentType: 'spec' });
    expect(count()).toBe('0');
    expect(dot()!.style.background).toBe('var(--c-subtle)');
    expect(hosts()!.getAttribute('title')).toBe('Hosts connected: 0 of 1');
  });

  it('[ac:ac-dopoki-zaden-odczyt-listy-hostow-sie] until a read of the host list succeeds there is no indicator', async () => {
    runnerHosts = 'fail';
    await render({ route: 'project', currentType: 'spec' });
    expect(hosts()).not.toBeNull();
    expect(indicator()).toBeNull();
    expect(hosts()!.getAttribute('title')).toBe('Runner hosts');
  });

  it('[ac:ac-wskaznik-przycisku-hosts-zmienia-sie] [ac:ac-po-nieudanym-odczycie-listy-hostow-pr] the indicator follows a new read without a reload, and a failed read keeps the last successful state', async () => {
    runnerHosts = [{ status: 'connected' }];
    await render({ route: 'workspace', currentType: '', path: '/welcome' });
    expect(count()).toBe('1');
    expect(dot()!.style.background).toBe('var(--c-green)');

    runnerHosts = [{ status: 'stopped' }];
    await refetch();
    expect(count()).toBe('0');
    expect(dot()!.style.background).toBe('var(--c-red)');

    runnerHosts = 'fail';
    await refetch();
    expect(count()).toBe('0');
    expect(dot()!.style.background).toBe('var(--c-red)');
    expect(hosts()!.getAttribute('title')).toBe('Hosts connected: 0 of 1');
  });

  it('[section:wzku2ck1] the Hosts button polls ["runner-hosts"] every 5 s', async () => {
    await render({ route: 'project', currentType: 'spec' });
    const query = client.getQueryCache().find({ queryKey: ['runner-hosts'], exact: true });
    expect(query).toBeDefined();
    expect(query!.observers.map((o) => o.options.refetchInterval)).toEqual([5_000]);
  });
});

describe('the sidebar button of the rail (M50 8h2a734u)', () => {
  const toggle = () => host.querySelector<HTMLButtonElement>('[data-testid="rail-sidebar-toggle"]');

  it('[ac:ac-na-trasie-projektu-pierwszym-elemente] [section:8h2a734u] on a project route the sidebar button is the rail\'s first element from the top, above the branding', async () => {
    await render({ route: 'project', currentType: 'spec', sidebar: { open: true, onToggle: () => {}, controlsId: 'shell-sidebar' } });
    const button = toggle();
    expect(button).not.toBeNull();
    expect(rail()!.contains(button)).toBe(true);
    // The first interactive element of the rail, before Home and the branding.
    expect(rail()!.querySelector('a, button')).toBe(button);
    const branding = host.querySelector('[data-testid="type-rail-branding"]')!;
    expect(button!.compareDocumentPosition(branding) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button!.id).toBe('shell-sidebar-toggle');
  });

  it('[ac:ac-na-trasie-workspace-u-szyna-nie-ma-pr] [section:8h2a734u] on a workspace route the rail has no sidebar button', async () => {
    await render({ route: 'workspace', currentType: '', path: '/welcome', sidebar: { open: true, onToggle: () => {} } });
    expect(rail()).not.toBeNull();
    expect(toggle()).toBeNull();
  });

  it('[ac:ac-przycisk-sidebara-oglasza-technologio] [section:8h2a734u] the button announces its state with aria-expanded and carries the English label and tooltip of the action', async () => {
    const onToggle = vi.fn();
    await render({ route: 'project', currentType: 'spec', sidebar: { open: true, onToggle, controlsId: 'shell-sidebar' } });
    let button = toggle()!;
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Hide sidebar');
    expect(button.getAttribute('title')).toBe('Hide sidebar');
    expect(button.getAttribute('aria-controls')).toBe('shell-sidebar');
    act(() => {
      button.click();
    });
    expect(onToggle).toHaveBeenCalledTimes(1);

    await render({ route: 'project', currentType: 'spec', sidebar: { open: false, onToggle, controlsId: 'shell-sidebar' } });
    button = toggle()!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-label')).toBe('Show sidebar');
    expect(button.getAttribute('title')).toBe('Show sidebar');
  });
});
