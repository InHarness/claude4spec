// @vitest-environment happy-dom
/**
 * 2.1.176 — the hideable sidebar and the narrow-window shell (M50 `8h2a734u`
 * „Szyna” / „Sidebar” / „Wąskie okno”, `k4fhsrkz`, `l5pkeysm`, `l5stlocs`).
 *
 * The router and the shell are the REAL ones (as in
 * `App.workspace-frame.render.test.ts`): the project shell under the real
 * `RootLayout`, on probe routes the test declares. The sidebar is a stand-in
 * holding what the shell rules need — a link to the current route, a link to
 * another route and a real sidebar side menu. The chat overlay is a spy: only
 * its open state (the `chat` store) matters to the shell. `window.matchMedia`
 * is a double the test switches between a narrow and a wide window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRoute, createRouter } from '@tanstack/react-router';

const spies = vi.hoisted(() => ({
  sidebarWidths: [] as Array<number | string>,
  chatOverlay: vi.fn(() => null),
  staleBar: vi.fn(() => null),
  fileWatcher: vi.fn(),
}));

vi.mock('./components/Sidebar.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./components/Sidebar.js')>();
  const react = await import('react');
  const router = await import('@tanstack/react-router');
  const { SidebarSideMenu } = await import('./components/shell/SidebarSideMenu.js');
  const { FileText } = await import('lucide-react');
  return {
    ...actual,
    Sidebar: (props: { width: number | string }) => {
      if (props) spies.sidebarWidths.push(props.width);
      return react.createElement(
        'div',
        { 'data-testid': 'fake-sidebar' },
        react.createElement(router.Link, { to: '/probe', 'data-testid': 'link-current' } as never, 'Current'),
        react.createElement(router.Link, { to: '/probe2', 'data-testid': 'link-other' } as never, 'Other'),
        react.createElement(SidebarSideMenu, {
          label: 'Others',
          items: [{ to: '/probe2', icon: FileText, label: 'Other route' }],
          children: 'OTHERS',
        }),
      );
    },
  };
});
vi.mock('./chat/ChatOverlay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./chat/ChatOverlay.js')>()),
  ChatOverlay: spies.chatOverlay,
}));
vi.mock('./components/IndexStaleBanner.js', () => ({ IndexStaleBanner: spies.staleBar }));
vi.mock('./hooks/useFileWatcher.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./hooks/useFileWatcher.js')>()),
  useFileWatcher: spies.fileWatcher,
}));

import { rootRoute } from './router.js';
import { useChatStore } from './state/chat.js';
import { NARROW_WINDOW_QUERY } from './hooks/useNarrowWindow.js';
import { closeSidebarSideMenu, isSidebarSideMenuOpen } from './components/shell/SidebarSideMenu.js';
import { TYPE_RAIL_WIDTH } from './components/workspace/TypeRail.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPEN_KEY = 'c4s:shell:sidebar-open';
const WIDTH_KEY = 'c4s:shell:sidebar-width';

let host: HTMLDivElement;
let root: Root;
let narrow = false;
const mediaListeners = new Set<() => void>();
const realMatchMedia = window.matchMedia;

/** Moves the window across the 768 px threshold, as a media-query change does. */
async function setNarrow(next: boolean) {
  narrow = next;
  await act(async () => {
    for (const listener of [...mediaListeners]) listener();
  });
  await flush();
}

async function flush() {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

/** The project shell under the real `RootLayout`, at `/probe` (a second route `/probe2`). */
async function openProjectShell() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const probe = (path: string) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => createElement('div', { 'data-testid': 'probe-outlet' }, path),
      staticData: {},
    });
  const router = createRouter({
    routeTree: rootRoute.addChildren([probe('/probe'), probe('/probe2')]),
    history: createMemoryHistory({ initialEntries: ['/probe'] }),
    context: { queryClient },
  });
  await act(async () => {
    await router.load();
  });
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client: queryClient }, createElement(RouterProvider, { router } as never)),
    );
  });
  await flush();
  return router;
}

const toggle = () => host.querySelector<HTMLButtonElement>('[data-testid="rail-sidebar-toggle"]')!;
const column = () => host.querySelector<HTMLElement>('[data-testid="shell-sidebar-column"]');
const backdrop = () => host.querySelector<HTMLElement>('[data-testid="shell-sidebar-backdrop"]');
const resizeHandles = () => host.querySelectorAll('[title="Drag to resize"]');
const chatHandle = () => host.querySelector<HTMLButtonElement>('[data-testid="chat-edge-affordance"]');
const sideMenuEntry = () => host.querySelector<HTMLButtonElement>('[data-side-menu-entry]');
const stored = (key: string) => window.localStorage.getItem(key);
/** Every localStorage key starting with `prefix`. */
const keysStartingWith = (prefix: string) => {
  const out: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key?.startsWith(prefix)) out.push(key);
  }
  return out;
};

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

async function pressEscape() {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await flush();
}

/** Pins the sidebar's side menu with a click and leaves focus on its entry. */
async function openSideMenu() {
  const entry = sideMenuEntry()!;
  await click(entry);
  act(() => entry.focus());
  expect(isSidebarSideMenuOpen()).toBe(true);
}

beforeEach(() => {
  narrow = false;
  mediaListeners.clear();
  spies.sidebarWidths = [];
  window.localStorage.clear();
  useChatStore.setState({ chatOpen: false });
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query === NARROW_WINDOW_QUERY ? narrow : false;
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, listener: () => void) => {
      if (query === NARROW_WINDOW_QUERY) mediaListeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      mediaListeners.delete(listener);
    },
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: String(url) } }), { status: 404 }),
    ),
  );
  vi.stubGlobal(
    'WebSocket',
    class {
      onmessage = null;
      onclose = null;
      close() {}
      addEventListener() {}
      removeEventListener() {}
    },
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  act(() => closeSidebarSideMenu());
  window.matchMedia = realMatchMedia;
  vi.unstubAllGlobals();
});

describe('the application document (M50 k4fhsrkz)', () => {
  it('[ac:ac-dokument-aplikacji-na-telefonie-rende] [section:k4fhsrkz] index.html declares the device-width viewport, so a phone renders the document at its own width', () => {
    const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.html'), 'utf8');
    expect(html).toMatch(/<meta\s+name="viewport"\s+content="width=device-width, initial-scale=1(, [^"]*)?"\s*\/?>/);
  });
});

describe('the sidebar button on a wide window (M50 8h2a734u, l5stlocs)', () => {
  it('[ac:ac-klik-przycisku-sidebara-przy-rozwinie] [ac:ac-przy-schowanym-sidebarze-na-szerokim] [section:8h2a734u] a click while the sidebar is expanded removes the column and its resize handle; the outlet follows the rail directly', async () => {
    await openProjectShell();
    expect(column()).not.toBeNull();
    expect(resizeHandles()).toHaveLength(1);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');

    await click(toggle());
    expect(column()).toBeNull();
    expect(resizeHandles()).toHaveLength(0);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-label')).toBe('Show sidebar');
    const rail = host.querySelector('[data-testid="type-rail"]')!;
    expect(rail.nextElementSibling?.getAttribute('data-testid')).toBe('probe-outlet');
    expect(stored(OPEN_KEY)).toBe(JSON.stringify({ v: 1, data: false }));
  });

  it('[ac:ac-rozwiniecie-sidebara-na-szerokim-okni] [section:8h2a734u] expanding again restores the width remembered in c4s:shell:sidebar-width', async () => {
    window.localStorage.setItem(WIDTH_KEY, JSON.stringify({ v: 1, data: 360 }));
    window.localStorage.setItem(OPEN_KEY, JSON.stringify({ v: 1, data: false }));
    await openProjectShell();
    expect(column()).toBeNull();

    await click(toggle());
    expect(column()).not.toBeNull();
    expect(column()!.style.width).toBe('360px');
    expect(column()!.getAttribute('data-overlay')).toBeNull();
    expect(resizeHandles()).toHaveLength(1);
    expect(stored(OPEN_KEY)).toBe(JSON.stringify({ v: 1, data: true }));
    expect(stored(WIDTH_KEY)).toBe(JSON.stringify({ v: 1, data: 360 }));
  });

  it('[ac:ac-klucz-c4s-shell-sidebar-open-nie-jest] [section:l5stlocs] the state lives under the global key c4s:shell:sidebar-open, never suffixed with the project scope', async () => {
    await openProjectShell();
    await click(toggle());
    expect(keysStartingWith(OPEN_KEY)).toEqual([OPEN_KEY]);
    expect(keysStartingWith(`${OPEN_KEY}::`)).toEqual([]);
  });

  it('[ac:ac-schowany-sidebar-na-szerokim-oknie-po] [section:l5stlocs] a hidden sidebar stays hidden after the shell is opened again (reload)', async () => {
    await openProjectShell();
    await click(toggle());
    act(() => root.unmount());
    root = createRoot(host);

    await openProjectShell();
    expect(column()).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('[ac:ac-schowanie-sidebara-zamyka-otwarte-men] [section:8h2a734u] hiding the sidebar closes its open side menu', async () => {
    await openProjectShell();
    await openSideMenu();

    await click(toggle());
    expect(column()).toBeNull();
    expect(isSidebarSideMenuOpen()).toBe(false);
  });
});

describe('the narrow window (M50 8h2a734u „Wąskie okno”, l5pkeysm)', () => {
  it('[ac:ac-na-waskim-oknie-trasa-projektu-otwier] [ac:ac-na-waskim-oknie-trasa-projektu-otwier-2] [section:8h2a734u] a project route opens with the sidebar hidden, whatever the wide-window state; the rail stands at the left edge', async () => {
    window.localStorage.setItem(OPEN_KEY, JSON.stringify({ v: 1, data: true }));
    narrow = true;
    await openProjectShell();
    const rail = host.querySelector('[data-testid="type-rail"]')!;
    expect(rail.parentElement!.firstElementChild).toBe(rail);
    expect(column()).toBeNull();
    expect(backdrop()).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(stored(OPEN_KEY)).toBe(JSON.stringify({ v: 1, data: true }));
  });

  it('[ac:ac-na-waskim-oknie-rozwiniety-sidebar-ni] [ac:ac-na-waskim-oknie-rozwiniety-sidebar-ni-2] [ac:ac-na-waskim-oknie-rozwiniety-sidebar-ni-3] [ac:ac-na-waskim-oknie-tresc-pod-rozwinietym] [ac:ac-na-waskim-oknie-przy-rozwinietym-side] [section:8h2a734u] the expanded sidebar is an overlay next to the rail, over the outlet, without resize, at the remembered width capped by the window minus the rail, with the content under it dimmed', async () => {
    window.localStorage.setItem(WIDTH_KEY, JSON.stringify({ v: 1, data: 340 }));
    narrow = true;
    await openProjectShell();
    await click(toggle());

    const col = column()!;
    expect(col).not.toBeNull();
    expect(col.getAttribute('data-overlay')).toBe('true');
    expect(col.style.position).toBe('absolute');
    expect(col.style.left).toBe(`${TYPE_RAIL_WIDTH}px`);
    expect(col.style.width).toBe('340px');
    expect(col.style.maxWidth).toBe(`calc(100vw - ${TYPE_RAIL_WIDTH}px)`);
    // Below popovers (`--z-popover` 1100), above the outlet.
    expect(Number(col.style.zIndex)).toBeLessThan(1100);
    expect(spies.sidebarWidths[spies.sidebarWidths.length - 1]).toBe('100%');
    // No resize, and the outlet is not squeezed: it still follows the overlay in the flow untouched.
    expect(resizeHandles()).toHaveLength(0);
    expect(host.querySelector('[data-testid="probe-outlet"]')).not.toBeNull();
    // The dimmed content: a backdrop after the rail, under the overlay.
    const dim = backdrop()!;
    expect(dim).not.toBeNull();
    expect(dim.style.left).toBe(`${TYPE_RAIL_WIDTH}px`);
    expect(Number(dim.style.zIndex)).toBeLessThan(Number(col.style.zIndex));
    // The rail stays uncovered: the toggle is still there and announces the state.
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().getAttribute('aria-label')).toBe('Hide sidebar');
  });

  it('[ac:ac-na-waskim-oknie-klik-przycisku-sideba] [ac:ac-rozwiniecie-sidebara-na-waskim-oknie] [ac:ac-na-waskim-oknie-rozwiniecie-sidebara] [section:8h2a734u] one tap on the sidebar button opens the overlay and one hides it; neither touches c4s:shell:sidebar-open', async () => {
    narrow = true;
    await openProjectShell();
    const before = stored(OPEN_KEY);

    await click(toggle());
    expect(column()).not.toBeNull();
    expect(stored(OPEN_KEY)).toBe(before);

    await click(toggle());
    expect(column()).toBeNull();
    expect(backdrop()).toBeNull();
    expect(stored(OPEN_KEY)).toBe(before);
  });

  it('[ac:ac-na-waskim-oknie-tapniecie-w-przyciemn] [section:8h2a734u] a tap on the dimmed content hides the overlay', async () => {
    narrow = true;
    await openProjectShell();
    await click(toggle());
    await click(backdrop());
    expect(column()).toBeNull();
    expect(backdrop()).toBeNull();
  });

  it('[ac:ac-na-waskim-oknie-esc-chowa-rozwiniety] [ac:ac-na-waskim-oknie-po-schowaniu-sidebara] [section:l5pkeysm] Esc hides the overlay and gives focus back to the sidebar button', async () => {
    narrow = true;
    await openProjectShell();
    await click(toggle());
    act(() => (host.querySelector('[data-testid="link-other"]') as HTMLElement).focus());

    await pressEscape();
    expect(column()).toBeNull();
    expect(document.activeElement?.id).toBe('shell-sidebar-toggle');
  });

  it('[ac:ac-na-waskim-oknie-esc-przy-otwartym-men] [section:l5pkeysm] with a side menu open in the overlay the first Esc closes only the menu, the next one hides the sidebar', async () => {
    narrow = true;
    await openProjectShell();
    await click(toggle());
    await openSideMenu();

    await pressEscape();
    expect(isSidebarSideMenuOpen()).toBe(false);
    expect(column()).not.toBeNull();

    await pressEscape();
    expect(column()).toBeNull();
    expect(document.activeElement?.id).toBe('shell-sidebar-toggle');
  });

  it('[ac:ac-na-waskim-oknie-zmiana-trasy-chowa-ro] [section:8h2a734u] every route change hides the overlay — a link in the sidebar as well as a navigation from elsewhere', async () => {
    narrow = true;
    const router = await openProjectShell();
    await click(toggle());
    await click(host.querySelector('[data-testid="link-other"]'));
    expect(router.state.location.pathname).toBe('/probe2');
    expect(column()).toBeNull();

    await click(toggle());
    expect(column()).not.toBeNull();
    await act(async () => {
      await router.navigate({ to: '/probe' } as never);
    });
    await flush();
    expect(router.state.location.pathname).toBe('/probe');
    expect(column()).toBeNull();
  });

  it('[ac:ac-na-waskim-oknie-klik-we-wpis-sidebara] [section:8h2a734u] a click on an entry leading to the current route hides the overlay although no route changes', async () => {
    narrow = true;
    const router = await openProjectShell();
    await click(toggle());
    await click(host.querySelector('[data-testid="link-current"]'));
    expect(router.state.location.pathname).toBe('/probe');
    expect(column()).toBeNull();
  });

  it('[ac:ac-na-waskim-oknie-otwarcie-overlaya-cza] [ac:ac-na-waskim-oknie-przy-otwartym-overlay-2] [section:8h2a734u] opening the chat overlay hides the sidebar, and expanding the sidebar closes the chat: at most one is open', async () => {
    narrow = true;
    await openProjectShell();
    await click(toggle());
    expect(column()).not.toBeNull();

    await click(chatHandle());
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(column()).toBeNull();
    // While the chat overlay is open there is no chat handle.
    expect(chatHandle()).toBeNull();

    await click(toggle());
    expect(column()).not.toBeNull();
    expect(useChatStore.getState().chatOpen).toBe(false);
    expect(chatHandle()).not.toBeNull();
  });

  it('[ac:ac-obszar-dotyku-uchwytu-czatu-nie-zacho] [section:8h2a734u] the closed chat handle takes its own place in the row after the outlet, at the right window edge, so its touch area never lies over the outlet', async () => {
    narrow = true;
    await openProjectShell();
    const handle = chatHandle()!;
    expect(handle).not.toBeNull();
    // In the flow, right after the outlet: the outlet ends where the handle begins.
    expect(handle.previousElementSibling?.getAttribute('data-testid')).toBe('probe-outlet');
    expect(handle.style.position).toBe('');
    expect(handle.style.flexShrink).toBe('0');
    // No hit box inside it is positioned out of the flow toward the outlet.
    const sticking = Array.from(handle.querySelectorAll<HTMLElement>('*')).filter(
      (el) => ['absolute', 'fixed'].includes(el.style.position) || /(^|\s)(absolute|fixed)(\s|$)/.test(el.className),
    );
    expect(sticking).toEqual([]);
  });

  it('[ac:ac-zwezenie-okna-ponizej-progu-przy-rozw] [ac:ac-zwezenie-okna-ponizej-progu-nie-zmien] [section:8h2a734u] narrowing below the threshold with the sidebar expanded hides it and leaves c4s:shell:sidebar-open as it was', async () => {
    await openProjectShell();
    expect(column()).not.toBeNull();
    const before = stored(OPEN_KEY);

    await setNarrow(true);
    expect(column()).toBeNull();
    expect(stored(OPEN_KEY)).toBe(before);
    expect(stored(OPEN_KEY)).toBe(JSON.stringify({ v: 1, data: true }));
  });

  it('[ac:ac-poszerzenie-okna-ponad-prog-przy-otwa] [ac:ac-poszerzenie-okna-ponad-prog-przywraca] [section:8h2a734u] widening past the threshold drops the overlay and restores the wide-window state', async () => {
    // Wide state: hidden.
    window.localStorage.setItem(OPEN_KEY, JSON.stringify({ v: 1, data: false }));
    narrow = true;
    await openProjectShell();
    await click(toggle());
    expect(column()!.getAttribute('data-overlay')).toBe('true');

    await setNarrow(false);
    expect(column()).toBeNull();
    expect(backdrop()).toBeNull();
    expect(stored(OPEN_KEY)).toBe(JSON.stringify({ v: 1, data: false }));

    // Wide state: expanded — the column comes back as a column, with its resize handle.
    await click(toggle());
    await setNarrow(true);
    expect(column()).toBeNull();
    await setNarrow(false);
    expect(column()).not.toBeNull();
    expect(column()!.getAttribute('data-overlay')).toBeNull();
    expect(resizeHandles()).toHaveLength(1);
  });
});
