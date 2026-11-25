// @vitest-environment happy-dom
/**
 * 2.1.103 (M65 L5 `4e4yjrq8` „Wkład w cudze ekrany”) — M65's fragment in the
 * Spec briefs view (`spec-briefs-list`): the `Implement` action at a brief and
 * the badge of its implementation's state, only where the project has
 * `code-write`. A refused start is a toast with the route's English message.
 *
 * The real `SpecBriefsList` runs in a TanStack router (memory history); the
 * fetch stub answers the project config, the spec projects, one spec project's
 * briefs, the implementations list and `POST /implementations`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'code-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { SpecBriefsList } from '../code-spec-projects/SpecBriefsList.js';
import { UI_EVENTS, type ToastRequest } from '../../ui/events.js';
import type { ImplementationListRow, ImplementationsListResponse } from '../../../shared/implementations.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UNIGNORE = '!.claude4spec/implementations/';

let host: HTMLDivElement;
let root: Root;
let capabilities: string[];
let implementations: ImplementationsListResponse;
let posts: unknown[];
let postAnswer: { status: number; body: unknown };
let implementationReads: number;
let toasts: ToastRequest[];
let router: ReturnType<typeof makeRouter>;

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);

const implRow = (id: string, path: string, state: ImplementationListRow['state']): ImplementationListRow => ({
  id,
  brief: { projectId: 'spec-a', path },
  state,
  committedUnits: 1,
  totalUnits: 3,
});

beforeEach(() => {
  capabilities = ['code-root', 'code-write'];
  implementations = { data: [], total: 0, dirIgnored: false, unignoreLine: UNIGNORE };
  posts = [];
  postAnswer = { status: 202, body: { data: { id: 'b-00', state: 'running' } } };
  implementationReads = 0;
  toasts = [];
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  vi.spyOn(window, 'open').mockImplementation(() => null);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === '/api/projects/code-app/config') return json(200, { name: 'code', projectType: 'codebase', capabilities, roots: [] });
      if (u.pathname === '/api/projects/code-app/code-spec-projects') {
        return json(200, {
          data: { projects: [{ id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready', confirmed: true }], candidates: [] },
        });
      }
      if (u.pathname === '/api/projects/spec-a/artifacts/brief') {
        return json(200, {
          data: ['b-00.md', 'b-01.md'].map((p) => ({
            path: p,
            kind: 'brief',
            frontmatter: { type: 'brief', from_release: '2.1.102', to_release: '2.1.103', implemented: false },
            updatedAt: null,
          })),
        });
      }
      if (u.pathname === '/api/projects/code-app/implementations') {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return json(postAnswer.status, postAnswer.body);
        }
        implementationReads += 1;
        return json(200, implementations);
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
  window.removeEventListener(UI_EVENTS.TOAST, onToast);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeRouter() {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const view = createRoute({ getParentRoute: () => rootRoute, path: '/spec-briefs', component: SpecBriefsList });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: '/implementations/$id',
    component: () => createElement('div', { 'data-implementation-page': true }),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([view, page]),
    history: createMemoryHistory({ initialEntries: ['/spec-briefs'] }),
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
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

const fragment = (path: string) => host.querySelector(`[data-brief-implement="${path}"]`) as HTMLElement | null;
const implementButton = (path: string) =>
  [...(fragment(path)?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === 'Implement') as
    | HTMLButtonElement
    | undefined;

async function click(el: HTMLElement | undefined | null): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    el!.click();
  });
  await flush();
}

describe('Spec briefs view — M65 `Implement` and the implementation badge (4e4yjrq8)', () => {
  it('[section:4e4yjrq8] with code-write each brief has `Implement`; it sends `{ brief: { projectId, path } }` and the 202 opens the implementation page', async () => {
    await renderView();
    expect(implementButton('b-00.md')).toBeTruthy();
    expect(implementButton('b-01.md')).toBeTruthy();
    // the action sits beside the row's button, not inside it
    expect(implementButton('b-00.md')!.parentElement!.closest('[data-spec-brief]')).toBeNull();

    await click(implementButton('b-00.md'));
    expect(posts).toEqual([{ brief: { projectId: 'spec-a', path: 'b-00.md' } }]);
    expect(router.state.location.pathname).toBe('/implementations/b-00');
    expect(toasts).toEqual([]);
  });

  it('[section:4e4yjrq8] the badge shows the state of the brief\'s implementation and opens its page', async () => {
    implementations = {
      data: [implRow('b-01', 'b-01.md', 'done'), implRow('b-01-2', 'b-01.md', 'waiting')],
      total: 2,
      dirIgnored: false,
      unignoreLine: UNIGNORE,
    };
    await renderView();
    expect(fragment('b-00.md')!.querySelector('[data-brief-implementation-badge]')).toBeNull();
    const badge = fragment('b-01.md')!.querySelector('[data-brief-implementation-badge]') as HTMLButtonElement;
    // the one still in progress wins over the done one
    expect(badge.getAttribute('data-brief-implementation-badge')).toBe('waiting');
    expect(badge.textContent).toBe('waiting 1/3');
    await click(badge);
    expect(router.state.location.pathname).toBe('/implementations/b-01-2');
    expect(posts).toEqual([]);
  });

  it('[section:4e4yjrq8] a refused start is a toast with the route\'s English message, and the view stays', async () => {
    postAnswer = {
      status: 409,
      body: { error: { code: 'IMPLEMENTATION_RUNNING', message: 'an implementation loop is already running on this working tree' } },
    };
    await renderView();
    await click(implementButton('b-00.md'));
    expect(posts).toHaveLength(1);
    expect(toasts).toEqual([
      expect.objectContaining({ variant: 'error', message: 'an implementation loop is already running on this working tree' }),
    ]);
    expect(router.state.location.pathname).toBe('/spec-briefs');
  });

  it('[section:4e4yjrq8] while git ignores the implementations directory `Implement` is blocked and names the line to add', async () => {
    implementations = { data: [], total: 0, dirIgnored: true, unignoreLine: UNIGNORE };
    await renderView();
    const button = implementButton('b-00.md')!;
    expect(button.disabled).toBe(true);
    expect(button.title).toContain(UNIGNORE);
    await click(button);
    expect(posts).toEqual([]);
  });

  it('[section:4e4yjrq8] without code-write there is no `Implement`, no badge and no read of the implementations', async () => {
    capabilities = ['code-root'];
    await renderView();
    expect(host.querySelector('[data-spec-brief="b-00.md"]')).not.toBeNull();
    expect(fragment('b-00.md')).toBeNull();
    expect(implementationReads).toBe(0);
  });
});
