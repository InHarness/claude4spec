// @vitest-environment happy-dom
/**
 * 2.1.93 (M64 — Code Spec Projects, L5 `t7xz36fk`, ui-view `spec-briefs-list`)
 * — the Spec briefs view of a code project, rendered in a real TanStack router
 * (memory history) with the `/spec-briefs` screen and a `/settings` target.
 *
 * The current project is `code-app` (`window.__C4S_PROJECT__`, set before the
 * API base is computed). The fetch stub answers the current project's
 * `GET /api/projects/code-app/code-spec-projects` and every spec project's
 * `GET /api/projects/<id>/artifacts/brief` (filtering by `implemented`, paging
 * by `limit`/`offset` as the route does), and records every request.
 * `window.open` is a spy: a new window is an asserted `window.open` call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'code-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import type { CodeSpecProjectRow, CodeSpecProjectsResponse } from '../../../shared/code-spec-projects.js';
import { SpecBriefsList, buildingPollInterval, SPEC_BRIEFS_BUILDING_POLL_MS } from './SpecBriefsList.js';
import { specBriefUrl } from '../../lib/code-spec-projects-api.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface BriefFixture {
  path: string;
  implemented: boolean;
}

interface Call {
  url: string;
  path: string;
  params: URLSearchParams;
}

let host: HTMLDivElement;
let root: Root;
let calls: Call[];
let listResponse: CodeSpecProjectsResponse | 'error' | 'pending';
/** Per spec project id: its briefs, or an error envelope for its briefs route. */
let briefsByProject: Record<string, BriefFixture[] | { status: number; code: string }>;
let openSpy: { mock: { calls: unknown[][] } };
let router: ReturnType<typeof makeRouter>;

const row = (id: string, status: CodeSpecProjectRow['status'], name: string | null = `Name ${id}`): CodeSpecProjectRow => ({
  id,
  name,
  projectType: status === 'not-in-workspace' ? null : 'spec',
  status,
  confirmed: false,
});

const briefs = (n: number, implemented: (i: number) => boolean = () => false): BriefFixture[] =>
  Array.from({ length: n }, (_, i) => ({ path: `b-${String(i).padStart(2, '0')}.md`, implemented: implemented(i) }));

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  listResponse = { projects: [], candidates: [] };
  briefsByProject = {};
  openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      calls.push({ url: String(input), path: u.pathname, params: u.searchParams });
      if (u.pathname === '/api/projects/code-app/code-spec-projects') {
        if (listResponse === 'pending') return new Promise<Response>(() => {});
        return listResponse === 'error'
          ? json(500, { error: { code: 'INTERNAL', message: 'boom' } })
          : json(200, { data: listResponse });
      }
      const m = /^\/api\/projects\/([^/]+)\/artifacts\/brief$/.exec(u.pathname);
      if (m) {
        const entry = briefsByProject[decodeURIComponent(m[1]!)];
        if (!entry) return json(404, { error: { code: 'PROJECT_NOT_IN_WORKSPACE', message: 'gone' } });
        if (!Array.isArray(entry)) return json(entry.status, { error: { code: entry.code, message: 'failed' } });
        const imp = u.searchParams.get('implemented');
        const filtered = imp === null ? entry : entry.filter((b) => b.implemented === (imp === 'true'));
        const offset = Number(u.searchParams.get('offset') ?? 0);
        const limit = Number(u.searchParams.get('limit') ?? filtered.length);
        const page = filtered.slice(offset, offset + limit).map((b) => ({
          path: b.path,
          kind: 'brief',
          frontmatter: { type: 'brief', from_release: '2.1.92', to_release: '2.1.93', implemented: b.implemented },
          updatedAt: null,
        }));
        return json(200, { data: page });
      }
      return json(200, {});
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
  vi.restoreAllMocks();
});

function makeRouter() {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const view = createRoute({ getParentRoute: () => rootRoute, path: '/spec-briefs', component: SpecBriefsList });
  const settings = createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    component: () => createElement('div', { 'data-settings-page': true }),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([view, settings]),
    history: createMemoryHistory({ initialEntries: ['/spec-briefs'] }),
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function renderView(): Promise<void> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = makeRouter();
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router } as never)));
  });
  await flush();
}

const sectionIds = () =>
  [...host.querySelectorAll('[data-spec-section]')].map((el) => el.getAttribute('data-spec-section'));
const section = (id: string) => host.querySelector(`[data-spec-section="${id}"]`) as HTMLElement | null;
const header = (id: string) => host.querySelector(`[data-spec-section-header="${id}"]`)?.textContent;
const briefRows = (id: string) =>
  [...(section(id)?.querySelectorAll('[data-spec-brief]') ?? [])].map((el) => el.getAttribute('data-spec-brief'));
const viewState = () => host.querySelector('[data-spec-briefs-state]')?.getAttribute('data-spec-briefs-state');
const buttonIn = (scope: ParentNode | null, label: string) =>
  [...(scope?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;
const briefReads = (id: string) => calls.filter((c) => c.path === `/api/projects/${id}/artifacts/brief`);
const listReads = () => calls.filter((c) => c.path === '/api/projects/code-app/code-spec-projects');

async function click(el: HTMLElement | undefined | null): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    el!.click();
  });
  await flush();
}

async function pickFilter(label: 'All' | 'Done' | 'Pending'): Promise<void> {
  const tab = [...host.querySelectorAll('[role="tab"]')].find((t) => t.textContent === label) as HTMLElement;
  await click(tab);
}

describe('Spec briefs view (M64 spec-briefs-list, 2.1.93)', () => {
  it('[ac:m64-view-section-per-project] one separate section per spec project, in the order of the list read', async () => {
    listResponse = {
      projects: [row('spec-b', 'ready'), row('spec-a', 'ready'), row('spec-gone', 'not-in-workspace', null)],
      candidates: [],
    };
    briefsByProject = { 'spec-a': briefs(1), 'spec-b': briefs(2) };
    await renderView();
    expect(sectionIds()).toEqual(['spec-b', 'spec-a', 'spec-gone']);
    expect(header('spec-b')).toBe('Name spec-b');
    expect(header('spec-a')).toBe('Name spec-a');
    // each section holds its own project's briefs only
    expect(briefRows('spec-b')).toEqual(['b-00.md', 'b-01.md']);
    expect(briefRows('spec-a')).toEqual(['b-00.md']);
    expect(briefRows('spec-gone')).toEqual([]);
  });

  it('[ac:m64-edge-header-without-name] a section header of a project without a name shows its id', async () => {
    listResponse = { projects: [row('spec-x', 'needs-activation', null), row('spec-y', 'ready', 'Payments')], candidates: [] };
    briefsByProject = { 'spec-y': [] };
    await renderView();
    expect(header('spec-x')).toBe('spec-x');
    expect(header('spec-y')).toBe('Payments');
  });

  it('[ac:m64-view-filter-done] the done filter shows only briefs with implemented: true', async () => {
    listResponse = { projects: [row('spec-a', 'ready')], candidates: [] };
    briefsByProject = { 'spec-a': briefs(4, (i) => i % 2 === 0) };
    await renderView();
    expect(briefRows('spec-a')).toEqual(['b-00.md', 'b-01.md', 'b-02.md', 'b-03.md']);
    await pickFilter('Done');
    expect(briefReads('spec-a').at(-1)!.params.get('implemented')).toBe('true');
    expect(briefRows('spec-a')).toEqual(['b-00.md', 'b-02.md']);
    const markers = [...section('spec-a')!.querySelectorAll('[data-spec-brief]')].map((el) => el.textContent);
    expect(markers.every((t) => t!.includes('implemented') && !t!.includes('pending'))).toBe(true);
  });

  it('[ac:m64-view-filter-pending] the pending filter shows only briefs with implemented: false', async () => {
    listResponse = { projects: [row('spec-a', 'ready')], candidates: [] };
    briefsByProject = { 'spec-a': briefs(4, (i) => i % 2 === 0) };
    await renderView();
    await pickFilter('Pending');
    expect(briefReads('spec-a').at(-1)!.params.get('implemented')).toBe('false');
    expect(briefRows('spec-a')).toEqual(['b-01.md', 'b-03.md']);
    const markers = [...section('spec-a')!.querySelectorAll('[data-spec-brief]')].map((el) => el.textContent);
    expect(markers.every((t) => t!.includes('pending') && !t!.includes('implemented'))).toBe(true);
    // "All" sends no parameter
    await pickFilter('All');
    expect(briefReads('spec-a').at(-1)!.params.has('implemented')).toBe(false);
  });

  it('[ac:m64-view-show-more] "Show more" appends the next page of briefs to the project section', async () => {
    listResponse = { projects: [row('spec-a', 'ready'), row('spec-b', 'ready')], candidates: [] };
    briefsByProject = { 'spec-a': briefs(25), 'spec-b': briefs(3) };
    await renderView();
    // not everything at once: the first page only
    expect(briefRows('spec-a')).toHaveLength(20);
    expect(briefReads('spec-a')[0]!.params.get('limit')).toBe('20');
    expect(briefReads('spec-a')[0]!.params.get('offset')).toBe('0');
    expect(buttonIn(section('spec-b'), 'Show more')).toBeUndefined();
    await click(buttonIn(section('spec-a'), 'Show more'));
    const next = briefReads('spec-a').at(-1)!;
    expect(next.params.get('offset')).toBe('20');
    expect(briefRows('spec-a')).toEqual(briefs(25).map((b) => b.path));
    expect(buttonIn(section('spec-a'), 'Show more')).toBeUndefined();
    // the other section is untouched
    expect(briefRows('spec-b')).toHaveLength(3);
  });

  it('[ac:m64-view-click-new-window] a click on a brief opens a new window', async () => {
    listResponse = { projects: [row('spec-a', 'ready')], candidates: [] };
    briefsByProject = { 'spec-a': briefs(2) };
    await renderView();
    await click(section('spec-a')!.querySelector('[data-spec-brief="b-01.md"]')!.closest('button'));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]![1]).toBe('_blank');
    // the current view stays where it is
    expect(router.state.location.pathname).toBe('/spec-briefs');
  });

  it('[ac:m64-view-window-brief-page] the new window shows the brief page in the spec project', async () => {
    const path = 'team/2-1-92 to 2-1-93.md';
    listResponse = { projects: [row('spec-a', 'ready')], candidates: [] };
    briefsByProject = { 'spec-a': [{ path, implemented: false }] };
    await renderView();
    await click(section('spec-a')!.querySelector(`[data-spec-brief="${path}"]`)!.closest('button'));
    const url = openSpy.mock.calls[0]![0] as string;
    expect(url).toBe(specBriefUrl('spec-a', path));
    expect(url.startsWith('/p/spec-a/briefs/')).toBe(true);
    // The URL resolves to the spec project's brief route (`/briefs/$path` under
    // `/p/spec-a`), and that route's decode (BriefDetailRoute) gives the brief path back.
    const rootRoute = createRootRoute();
    const briefRoute = createRoute({ getParentRoute: () => rootRoute, path: '/briefs/$path' });
    const specRouter = createRouter({
      routeTree: rootRoute.addChildren([briefRoute]),
      basepath: '/p/spec-a',
      history: createMemoryHistory({ initialEntries: [url] }),
    });
    await specRouter.load();
    const match = specRouter.state.matches.find((m) => m.routeId === '/briefs/$path');
    expect(match, 'the URL matches the brief page route').toBeDefined();
    const param = (match!.params as { path: string }).path;
    expect(param.split('/').map(decodeURIComponent).join('/')).toBe(path);
  });

  it('[ac:m64-view-empty-state] no spec projects → the empty state', async () => {
    listResponse = { projects: [], candidates: [{ id: 'spec-a', name: 'A', projectType: 'spec' }] };
    await renderView();
    expect(viewState()).toBe('empty');
    expect(sectionIds()).toEqual([]);
    expect(host.textContent).toContain('No spec projects.');
  });

  it('[ac:m64-view-empty-links-card] the empty state links to the #spec-projects card', async () => {
    listResponse = { projects: [], candidates: [] };
    await renderView();
    const empty = host.querySelector('[data-spec-briefs-state="empty"]');
    await click(buttonIn(empty, 'Open Spec projects settings'));
    expect(router.state.location.pathname).toBe('/settings');
    expect(router.state.location.hash).toBe('spec-projects');
    expect(host.querySelector('[data-settings-page]')).not.toBeNull();
  });

  it('[ac:m64-view-error-state] a failed read of the spec project list → the error state, with Retry', async () => {
    listResponse = 'error';
    await renderView();
    expect(viewState()).toBe('error');
    expect(host.textContent).toContain('Could not read the spec projects.');
    const before = listReads().length;
    listResponse = { projects: [row('spec-a', 'ready')], candidates: [] };
    briefsByProject = { 'spec-a': briefs(1) };
    await click(buttonIn(host.querySelector('[data-spec-briefs-state="error"]'), 'Retry'));
    expect(listReads().length).toBeGreaterThan(before);
    expect(sectionIds()).toEqual(['spec-a']);
  });

  it('[view:spec-briefs-list] loading state while the list read is in flight', async () => {
    listResponse = 'pending';
    await renderView();
    expect(viewState()).toBe('loading');
    expect(host.querySelector('[data-spec-briefs-state="loading"] .skeleton')).not.toBeNull();
  });

  it('[ac:m64-edge-briefs-route-error] a briefs route error gives a message with "Retry" in the project section', async () => {
    listResponse = { projects: [row('spec-a', 'ready')], candidates: [] };
    briefsByProject = { 'spec-a': { status: 404, code: 'PROJECT_NOT_IN_WORKSPACE' } };
    await renderView();
    const s = section('spec-a')!;
    expect(s.querySelector('[data-section-error]')).not.toBeNull();
    expect(s.textContent).toContain('PROJECT_NOT_IN_WORKSPACE');
    const before = briefReads('spec-a').length;
    briefsByProject = { 'spec-a': briefs(1) };
    await click(buttonIn(s, 'Retry'));
    expect(briefReads('spec-a').length).toBe(before + 1);
    expect(briefRows('spec-a')).toEqual(['b-00.md']);
  });

  it('[ac:m64-edge-building-loading] a section of a building project is in the loading state', async () => {
    listResponse = { projects: [row('spec-a', 'building', null), row('spec-b', 'ready')], candidates: [] };
    briefsByProject = { 'spec-b': briefs(1) };
    await renderView();
    const s = section('spec-a')!;
    expect(s.getAttribute('data-section-state')).toBe('loading');
    expect(s.querySelector('.skeleton')).not.toBeNull();
    // no briefs read for a project that is not ready; the other section works
    expect(briefReads('spec-a')).toHaveLength(0);
    expect(briefRows('spec-b')).toEqual(['b-00.md']);
    // while a project is building the list is re-read at an interval
    expect(buildingPollInterval(listResponse)).toBe(SPEC_BRIEFS_BUILDING_POLL_MS);
    expect(buildingPollInterval({ projects: [row('spec-b', 'ready')], candidates: [] })).toBe(false);
  });

  it('[ac:m64-edge-needs-activation-open] a needs-activation section has a link that opens the project in a new window', async () => {
    listResponse = { projects: [row('spec-x', 'needs-activation', null)], candidates: [] };
    await renderView();
    const s = section('spec-x')!;
    expect(s.textContent).toContain('This project has not been opened yet.');
    expect(briefReads('spec-x')).toHaveLength(0);
    await click(buttonIn(s, 'Open project'));
    expect(openSpy).toHaveBeenCalledWith('/p/spec-x/', '_blank', 'noopener');
    expect(router.state.location.pathname).toBe('/spec-briefs');
  });

  it('[ac:m64-edge-section-isolation] an error of one section does not block the other sections', async () => {
    listResponse = {
      projects: [row('spec-a', 'ready'), row('spec-b', 'ready'), row('spec-c', 'failed', null)],
      candidates: [],
    };
    briefsByProject = { 'spec-a': { status: 404, code: 'UNKNOWN_ARTIFACT_KIND' }, 'spec-b': briefs(2) };
    await renderView();
    expect(section('spec-a')!.querySelector('[data-section-error]')).not.toBeNull();
    expect(briefRows('spec-b')).toEqual(['b-00.md', 'b-01.md']);
    expect(section('spec-c')!.textContent).toContain('This project failed to build.');
    // the working section still acts
    await click(section('spec-b')!.querySelector('[data-spec-brief="b-00.md"]')!.closest('button'));
    expect(openSpy).toHaveBeenCalledWith(specBriefUrl('spec-b', 'b-00.md'), '_blank', 'noopener');
  });

  it('[view:spec-briefs-list] section content by status, briefs read with the spec project prefix, ready only', async () => {
    listResponse = {
      projects: [
        row('spec-ready', 'ready'),
        row('spec-failed', 'failed', null),
        row('spec-gone', 'not-in-workspace', null),
        row('spec-nob', 'no-briefs', null),
        row('spec-empty', 'ready'),
      ],
      candidates: [],
    };
    briefsByProject = { 'spec-ready': briefs(1), 'spec-empty': [] };
    await renderView();
    expect(buttonIn(section('spec-failed'), 'Open project')).toBeDefined();
    expect(section('spec-gone')!.textContent).toContain('This project is not in the workspace.');
    expect(section('spec-nob')!.textContent).toContain('This project type has no briefs.');
    expect(section('spec-empty')!.textContent).toContain('No briefs match this filter.');
    const read = briefReads('spec-ready')[0]!;
    expect(read.url.startsWith('/api/projects/spec-ready/artifacts/brief')).toBe(true);
    const briefProjects = new Set(
      calls.filter((c) => c.path.endsWith('/artifacts/brief')).map((c) => c.path.split('/')[3]),
    );
    expect([...briefProjects].sort()).toEqual(['spec-empty', 'spec-ready']);
    // the row carries the window from → to and the implemented marker
    expect(section('spec-ready')!.querySelector('[data-spec-brief]')!.textContent).toMatch(/2\.1\.92.*→.*2\.1\.93.*pending/);
  });
});

describe('Spec briefs view — unconfirmed spec projects (M64 2okosg8t, 2.1.95)', () => {
  it('[ac:m64-view-shows-unconfirmed-briefs] the view shows the briefs of a spec project not confirmed on this machine — the human view is not gated by the consent', async () => {
    listResponse = {
      projects: [
        { ...row('spec-u', 'ready'), confirmed: false },
        { ...row('spec-c', 'ready'), confirmed: true },
      ],
      candidates: [],
    };
    briefsByProject = { 'spec-u': briefs(2), 'spec-c': briefs(1) };
    await renderView();
    expect(sectionIds()).toEqual(['spec-u', 'spec-c']);
    // The unconfirmed project's briefs are read with its prefix and listed, like a confirmed one's.
    expect(briefReads('spec-u').length).toBeGreaterThan(0);
    expect(briefRows('spec-u')).toEqual(['b-00.md', 'b-01.md']);
    expect(briefRows('spec-c')).toEqual(['b-00.md']);
  });
});
