// @vitest-environment happy-dom
/**
 * 2.1.58 — the workspace route frame (M50 `1bd92aq2`, M31 `eb95ery1`, M50
 * `k4fhsrkz` / `l5stlocs` / `6z6uzzhv`, ui-view `welcome-page`).
 *
 * The router and the shell are the REAL ones: `router.tsx`'s base routes, as a
 * document without an injected project mounts them, under the real
 * `RootLayout`, driven by a memory history. The project-shell regions are
 * replaced by spies only so the test can see they never render; `fetch` and
 * `WebSocket` are stubbed to watch what the frame asks the server for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRoute, createRouter } from '@tanstack/react-router';

const spies = vi.hoisted(() => ({
  sidebar: vi.fn(() => null),
  chatOverlay: vi.fn(() => null),
  chatHandle: vi.fn(() => null),
  staleBar: vi.fn(() => null),
  fileWatcher: vi.fn(),
}));

vi.mock('./components/Sidebar.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./components/Sidebar.js')>()),
  Sidebar: spies.sidebar,
}));
vi.mock('./chat/ChatOverlay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./chat/ChatOverlay.js')>()),
  ChatOverlay: spies.chatOverlay,
}));
vi.mock('./components/ChatEdgeAffordance.js', () => ({ ChatEdgeAffordance: spies.chatHandle }));
vi.mock('./components/IndexStaleBanner.js', () => ({ IndexStaleBanner: spies.staleBar }));
vi.mock('./hooks/useFileWatcher.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./hooks/useFileWatcher.js')>()),
  useFileWatcher: spies.fileWatcher,
}));

import { BASE_ROUTE_CHILDREN, rootRoute, routesForDocument } from './router.js';
import { PROJECT_ID } from './lib/api-core.js';
import { PROJECT_SCOPE } from './state/persisted.js';

/** 2.1.124: the read of the runner host records behind the „Remote runs” entry. */
const RUNNER_HOSTS_URL = '/api/workspace/runner-hosts?limit=200';
const HOST = { id: 'h-1', name: 'build-box', status: 'connected' };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let requests: string[];
let sockets: number;
/** 2.1.121: the sockets the frame opened, by URL, to push events into them. */
let socketList: Array<{ url: string; onmessage: ((e: { data: string }) => void) | null; onclose: (() => void) | null }>;
/** 2.1.121: answers of the routes the frame reads besides `/api/workspace` (path → body). */
let answers: Record<string, unknown>;

const workspace = {
  name: 'team-ws',
  kind: 'home',
  lastOpenedProject: 'alpha',
  mode: 'prod',
  defaultPort: 4500,
  projects: [
    { id: 'alpha', name: 'Alpha', cwd: '/work/alpha', live: true },
    { id: 'beta', name: 'Beta', cwd: '/work/beta', live: false },
  ],
};

const pathOf = (route: unknown): string | undefined => (route as { options?: { path?: string } }).options?.path;

async function flush() {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

/**
 * 2.1.150: the project shell under the real `RootLayout`, on a probe route the
 * test declares (`/probe`, full-screen or not), so the shell's branch is the
 * only variable. The document has no injected project, so the config read is
 * disabled and the main shell renders with its regions spied.
 */
async function openProjectShell(fullscreen: boolean) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const probe = createRoute({
    getParentRoute: () => rootRoute,
    path: '/probe',
    component: () => createElement('div', { 'data-testid': 'probe-outlet' }, 'probe'),
    staticData: fullscreen ? { fullscreen: true } : {},
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([probe]),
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

/** A document without `window.__C4S_PROJECT__`, opened at `path`. */
async function openWorkspaceDocument(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: rootRoute.addChildren(routesForDocument(BASE_ROUTE_CHILDREN, PROJECT_ID)),
    history: createMemoryHistory({ initialEntries: [path] }),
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

beforeEach(() => {
  requests = [];
  sockets = 0;
  socketList = [];
  answers = {};
  for (const spy of Object.values(spies)) spy.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requests.push(String(url));
      if (String(url) === '/api/workspace') return new Response(JSON.stringify(workspace), { status: 200 });
      if (String(url) in answers) return new Response(JSON.stringify(answers[String(url)]), { status: 200 });
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: String(url) } }), { status: 404 });
    }),
  );
  vi.stubGlobal(
    'WebSocket',
    class {
      url: string;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(url: string) {
        sockets += 1;
        this.url = url;
        socketList.push(this);
      }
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
  vi.unstubAllGlobals();
});

describe('workspace routes are mounted outside the project prefix (M31 eb95ery1)', () => {
  it('[entity:welcome-page] /welcome declares itself a workspace route at its url, without params', () => {
    const welcome = BASE_ROUTE_CHILDREN.find((r) => pathOf(r) === '/welcome');
    expect(welcome).toBeDefined();
    expect(welcome!.options.staticData).toEqual({ routeKind: 'workspace' });
    // Not a full-screen project route any more: its frame is the workspace one.
    expect(welcome!.options.staticData?.fullscreen).toBeUndefined();
  });

  it('[section:eb95ery1] a document without a project mounts the workspace routes at the root and no project route; a project document mounts the project routes and no workspace route', () => {
    expect(routesForDocument(BASE_ROUTE_CHILDREN, '').map(pathOf)).toEqual([
      '/welcome',
      '/create-project',
      '/workspace/settings',
      '/workspace/shadows',
      '/workspace/git',
      '/workspace/hosts',
      '/workspace/runs',
      '/workspace/runs/$runId',
    ]);

    const projectPaths = routesForDocument(BASE_ROUTE_CHILDREN, 'alpha').map(pathOf);
    expect(projectPaths).not.toContain('/welcome');
    expect(projectPaths).not.toContain('/workspace/settings');
    expect(projectPaths).not.toContain('/workspace/shadows');
    expect(projectPaths).not.toContain('/workspace/git');
    expect(projectPaths).not.toContain('/workspace/hosts');
    expect(projectPaths).not.toContain('/workspace/runs');
    expect(projectPaths).not.toContain('/workspace/runs/$runId');
    expect(projectPaths).not.toContain('/create-project');
    expect(projectPaths).toEqual(expect.arrayContaining(['/', '/space/$rootId/$', '/settings', '/onboarding']));
    // Every base route is mounted by exactly one of the two documents.
    expect(projectPaths.length + 7).toBe(BASE_ROUTE_CHILDREN.length);
  });
});

describe('the workspace route frame (M50 1bd92aq2)', () => {
  it('[ac:ac-pasek-nad-outletem-na-trasie-workspac] [section:1bd92aq2] [entity:welcome-page] /welcome renders in the workspace frame: one bar with the Nagłówek entries above the outlet and no app branding; no project sidebar, chat overlay, chat handle or staleness bar', async () => {
    const router = await openWorkspaceDocument('/welcome');
    expect(router.state.location.pathname).toBe('/welcome');

    const frame = host.querySelector('[data-testid="workspace-frame"]');
    expect(frame).not.toBeNull();
    const bar = frame!.querySelector('[data-testid="workspace-frame-bar"]');
    expect(bar).not.toBeNull();
    // The bar: the workspace route's header entry (M31); no application branding (it is on the rail).
    expect(bar!.querySelector('a[href="https://claude4spec.inharness.ai"]')).toBeNull();
    expect(frame!.querySelector('[data-testid="type-rail"] a[href="https://claude4spec.inharness.ai"] svg')).not.toBeNull();
    const entry = bar!.querySelector('[data-testid="workspace-header-entry"]');
    expect(entry?.textContent).toContain('team-ws');
    expect(entry?.querySelector('a')?.getAttribute('href')).toBe('/p/alpha/');
    // The outlet below the bar holds the Welcome screen.
    expect(bar!.nextElementSibling?.textContent).toContain('Welcome to claude4spec');
    expect(bar!.textContent).not.toContain('Welcome to claude4spec');

    // Nothing that assumes a project or its projection.
    expect(spies.sidebar).not.toHaveBeenCalled();
    expect(host.querySelector('aside')).toBeNull();
    expect(spies.chatOverlay).not.toHaveBeenCalled();
    expect(spies.chatHandle).not.toHaveBeenCalled();
    expect(spies.staleBar).not.toHaveBeenCalled();
  });

  it('[section:1bd92aq2] the bar carries the gear, a shell element leading to the workspace settings page; a click opens /workspace/settings in the same frame', async () => {
    const router = await openWorkspaceDocument('/welcome');
    const bar = host.querySelector('[data-testid="workspace-frame-bar"]')!;
    const gear = bar.querySelector<HTMLAnchorElement>('a[aria-label="Open workspace settings"]');
    expect(gear).not.toBeNull();
    expect(gear!.getAttribute('href')).toBe('/workspace/settings');
    // The gear sits after the header entries.
    const kids = Array.from(bar.children);
    expect(kids.indexOf(gear!)).toBe(kids.length - 1);

    await act(async () => {
      gear!.click();
    });
    await flush();
    expect(router.state.location.pathname).toBe('/workspace/settings');
    // Still the one workspace frame, now with the workspace settings page in its outlet.
    expect(host.querySelectorAll('[data-testid="workspace-frame"]')).toHaveLength(1);
    expect(host.querySelector('[data-testid="workspace-frame-bar"]')!.nextElementSibling?.textContent).toContain(
      'Workspace settings',
    );
    expect(spies.sidebar).not.toHaveBeenCalled();
  });

  it('[section:1bd92aq2] 2.1.121: the frame joins the rooms of the projects with a ready context (no project watcher, no workspace room) and asks the workspace-scope read once for every reader on the page', async () => {
    await openWorkspaceDocument('/welcome');

    expect(spies.fileWatcher).not.toHaveBeenCalled();
    // One socket per `live` project, in that project's room.
    expect(sockets).toBe(1);
    expect(socketList.map((s) => s.url)).toEqual([expect.stringMatching(/\/ws\?project=alpha$/)]);
    // The header entry and the Welcome screen share ONE `GET /api/workspace`;
    // next to it the type list for the Welcome groups (2.1.86), the git status
    // of the workspace's repository from the process route `/api/git/status`
    // (2.1.158 — no ready project needed), read for the repository of the
    // „Shadows (N)” entry and (2.1.124) the runner host records of the
    // „Remote runs” entry; no `/api/config` nor `/api/_meta/…`.
    expect([...requests].sort()).toEqual([
      '/api/git/status',
      '/api/workspace',
      '/api/workspace/project-types',
      RUNNER_HOSTS_URL,
    ]);
    // No repository detected → no „Shadows (N)” entry.
    expect(host.querySelector('[data-workspace-shadows-entry]')).toBeNull();
  });

  it('[ac:ac-wpis-shadows-n-w-slocie-naglowek-tras] [entity:workspace-shadows] the „Shadows (N)” entry of the workspace route counts the end shadows of the repository and leads to /workspace/shadows', async () => {
    answers['/api/git/status'] = { detected: true, rootPath: '/work' };
    answers[`/api/git/shadows?repoRoot=${encodeURIComponent('/work')}`] = {
      shadows: [
        { id: 'run-1/work', tipSha: 'a', tipCommittedAt: '2026-12-01T00:00:00Z', tipSubject: 's', supersededBy: ['run-2/work'] },
        { id: 'run-2/work', tipSha: 'b', tipCommittedAt: '2026-12-02T00:00:00Z', tipSubject: 's' },
        { id: 'run-3/work', tipSha: 'c', tipCommittedAt: '2026-12-03T00:00:00Z', tipSubject: 's' },
      ],
    };
    await openWorkspaceDocument('/welcome');
    const entry = host.querySelector<HTMLAnchorElement>('[data-testid="workspace-frame-bar"] [data-workspace-shadows-entry]');
    expect(entry).not.toBeNull();
    expect(entry!.textContent).toBe('Shadows (2)');
    expect(entry!.getAttribute('href')).toBe('/workspace/shadows');
  });

  it('[ac:ac-na-trasie-workspace-u-zdarzenie-git-s] [section:1bd92aq2] on the workspace route a `git:status-changed` of a project of the workspace invalidates the key the route declares (the shadow list), and never reloads the document', async () => {
    answers['/api/git/status'] = { detected: true, rootPath: '/work' };
    const listUrl = `/api/git/shadows?repoRoot=${encodeURIComponent('/work')}`;
    answers[listUrl] = { shadows: [{ id: 'run-1/work', tipSha: 'a', tipCommittedAt: '2026-12-01T00:00:00Z', tipSubject: 's' }] };
    const originalHref = window.location.href;
    await openWorkspaceDocument('/welcome');
    const before = requests.filter((u) => u === listUrl).length;
    expect(before).toBe(1);

    await act(async () => {
      socketList[0]!.onmessage!({ data: JSON.stringify({ kind: 'git:status-changed', headChanged: true }) });
      await new Promise((r) => setTimeout(r, 600));
    });
    await flush();
    expect(requests.filter((u) => u === listUrl).length).toBe(before + 1);
    // The frame has no HEAD reload: the document stays where it was.
    expect(window.location.href).toBe(originalHref);
  });
});

describe('the type rail at the window\'s left edge (M50 8h2a734u, 4dsclic8, 1bd92aq2; 2.1.150)', () => {
  it('[ac:ac-na-trasie-workspace-u-przy-lewej-kraw] [ac:ac-na-trasie-workspace-u-wyrozniony-jest] [section:1bd92aq2] on the workspace route the rail stands at the left edge, before the bar and the outlet, with Home highlighted', async () => {
    answers['/api/workspace/project-types'] = {
      types: [{ slug: 'spec', name: 'Specification', description: 'd', icon: 'BookOpen', railLabel: 'Specs' }],
    };
    await openWorkspaceDocument('/welcome');
    const frame = host.querySelector('[data-testid="workspace-frame"]')!;
    const rail = frame.querySelector('[data-testid="type-rail"]');
    expect(rail).not.toBeNull();
    // First column of the frame; the bar and the outlet sit in the column after it.
    expect(frame.firstElementChild).toBe(rail);
    const main = rail!.nextElementSibling!;
    expect(main.querySelector('[data-testid="workspace-frame-bar"]')).not.toBeNull();
    expect(main.textContent).toContain('Welcome to claude4spec');
    expect(rail!.contains(host.querySelector('[data-testid="workspace-frame-bar"]'))).toBe(false);

    const home = rail!.querySelector('[data-testid="type-rail-home"]');
    expect(home?.getAttribute('href')).toBe('/welcome');
    expect(home?.getAttribute('aria-current')).toBe('page');
    const spec = rail!.querySelector('[data-testid="type-rail-type"][data-type="spec"]');
    expect(spec?.getAttribute('href')).toBe('/type/spec');
    expect(spec?.getAttribute('aria-current')).toBeNull();
  });

  it('[ac:ac-na-trasie-projektu-przy-lewej-krawedz] [ac:ac-szerokosc-szyny-nie-zmienia-sie-przec] [section:8h2a734u] on a project route that is not full-screen the rail is the first column, before the sidebar column, fixed width and without a resize handle of its own', async () => {
    await openProjectShell(false);
    expect(host.querySelector('[data-testid="probe-outlet"]')).not.toBeNull();
    const rail = host.querySelector<HTMLElement>('[data-testid="type-rail"]');
    expect(rail).not.toBeNull();
    const row = rail!.parentElement!;
    expect(row.firstElementChild).toBe(rail);
    // Rail | Sidebar: the sidebar column follows the rail directly; its width is the sidebar width only.
    const sidebarCol = rail!.nextElementSibling as HTMLElement;
    expect(sidebarCol.getAttribute('data-testid')).toBe('shell-sidebar-column');
    expect(sidebarCol.style.width).toBe('300px');
    expect(spies.sidebar).toHaveBeenCalled();
    // Fixed width: min = max = width, no shrink, and no resize separator inside or right after it.
    expect(rail!.style.width).toBe(rail!.style.minWidth);
    expect(rail!.style.width).toBe(rail!.style.maxWidth);
    expect(rail!.style.flexShrink).toBe('0');
    expect(rail!.querySelector('[role="separator"]')).toBeNull();
    // The only resize handle before the outlet sits after the sidebar column, not after the rail.
    expect(sidebarCol.previousElementSibling).toBe(rail);
  });

  it('[ac:ac-trasa-pelnoekranowa-nie-ma-szyny] [section:4dsclic8] a full-screen route has no rail (nor sidebar)', async () => {
    await openProjectShell(true);
    expect(host.querySelector('[data-testid="probe-outlet"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="type-rail"]')).toBeNull();
    expect(spies.sidebar).not.toHaveBeenCalled();
  });
});

describe('the „Remote runs” header entry of the workspace route (M55, ui-view workspace-runs, 2.1.124)', () => {
  it('[ac:ac-naglowek-trasy-workspace-u-ma-wpis-re] [entity:workspace-runs] on the workspace route, with a runner host record, the bar carries „Remote runs” next to the shadows entry, before the gear; a click opens /workspace/runs in the same frame', async () => {
    answers[RUNNER_HOSTS_URL] = { data: [HOST], total: 1 };
    const router = await openWorkspaceDocument('/welcome');
    const bar = host.querySelector('[data-testid="workspace-frame-bar"]')!;
    const entry = bar.querySelector<HTMLAnchorElement>('[data-remote-runs-entry]');
    expect(entry).not.toBeNull();
    expect(entry!.textContent).toBe('Remote runs');
    expect(entry!.getAttribute('href')).toBe('/workspace/runs');
    const kids = Array.from(bar.children);
    expect(kids.indexOf(entry!)).toBe(kids.length - 2);

    await act(async () => {
      entry!.click();
    });
    await flush();
    expect(router.state.location.pathname).toBe('/workspace/runs');
    expect(host.querySelectorAll('[data-testid="workspace-frame"]')).toHaveLength(1);
  });

  it('[entity:workspace-runs] the workspace route shows no „Remote runs” entry while the workspace has no runner host record', async () => {
    answers[RUNNER_HOSTS_URL] = { data: [], total: 0 };
    await openWorkspaceDocument('/welcome');
    expect(requests).toContain(RUNNER_HOSTS_URL);
    expect(host.querySelector('[data-remote-runs-entry]')).toBeNull();
  });
});

describe('the document of a workspace route has no project (M50 k4fhsrkz, l5stlocs, 6z6uzzhv)', () => {
  it('[section:l5stlocs] [section:6z6uzzhv] on a workspace route the missing project global is the ordinary path: the key scope is `default`, the API has no project prefix, the router mounts at the root', async () => {
    expect((window as { __C4S_PROJECT__?: unknown }).__C4S_PROJECT__).toBeUndefined();
    expect(PROJECT_ID).toBe('');
    expect(PROJECT_SCOPE).toBe('default');

    const router = await openWorkspaceDocument('/welcome');
    // The workspace route renders normally — no error state, no redirect.
    expect(router.state.location.pathname).toBe('/welcome');
    expect(host.textContent).toContain('Welcome to claude4spec');
    expect(host.textContent).not.toContain('Could not load this project');
    // The last opened project comes from the workspace registry read, not from local storage.
    expect(host.querySelector('[data-testid="workspace-header-entry"] a')?.getAttribute('href')).toBe('/p/alpha/');
    expect([...requests].sort()).toEqual([
      '/api/git/status',
      '/api/workspace',
      '/api/workspace/project-types',
      RUNNER_HOSTS_URL,
    ]);
  });
});
