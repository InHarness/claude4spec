// @vitest-environment happy-dom
/**
 * 2.1.129 (M70 `7406yrvs`, ui-view `workflow-graph`) — the route `/workflow`
 * exists only in a project with the capability `workflow`. Elsewhere
 * (Specification, Codebase) it is the ordinary not-found and the workflow
 * description is never requested.
 *
 * The router is the REAL one: `router.tsx`'s base routes under its root route,
 * driven by a memory history. Only the shell (`RootLayout` → a bare `<Outlet/>`)
 * and the capability hooks are stubbed; `fetch` records every request.
 *
 * 2.2.18 (ui-view `home-redirect-empty-state`): in a project with `workflow`
 * the entry `/` navigates to `/workflow`, replacing the history entry.
 *
 * 2.2.18 (M69 `3f8ryy7d`, `pqt09yfa`): the first screen of a Workflow project
 * — after the onboarding (whose end navigates to `/`) and after `Add existing
 * directory` over a directory without the description file — is the template
 * choice in the `empty` state of the graph.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';

const state = vi.hoisted(() => ({
  workflow: false,
  requests: [] as string[],
}));

vi.mock('../../App.js', async () => {
  const { Outlet } = await import('@tanstack/react-router');
  const React = await import('react');
  return { RootLayout: () => React.createElement(Outlet) };
});
vi.mock('../../hooks/useConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useConfig.js')>();
  return {
    ...actual,
    useConfig: () => ({
      data: { name: 'p', capabilities: state.workflow ? ['workflow'] : ['pages'], roots: [] },
      isLoading: false,
    }),
    useRoots: () => [],
    useHasWorkflow: () => ({ hasWorkflow: state.workflow, loading: false }),
  };
});

import { BASE_ROUTE_CHILDREN, rootRoute } from '../../router.js';
import { skipOnboarding, submitOnboarding } from '../onboarding/onboardingFlow.js';

const TEMPLATES = [
  { template: 'plan-execution', name: 'Plan execution', description: 'Execute an approved plan stage by stage.', inputKind: 'plans' },
  { template: 'brief-implementation', name: 'Brief implementation — thorough', description: 'Implement a brief unit by unit.', inputKind: 'briefs' },
];

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function open(path: string) {
  const router = createRouter({
    routeTree: rootRoute.addChildren([...BASE_ROUTE_CHILDREN]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient: new QueryClient() },
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    await router.load();
  });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router } as never)));
  });
  await flush();
  return router;
}

beforeEach(() => {
  state.workflow = false;
  state.requests = [];
  vi.stubGlobal('fetch', async (url: string) => {
    state.requests.push(String(url));
    if (String(url).endsWith('/workflow-templates')) {
      return new Response(JSON.stringify({ data: TEMPLATES }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    // No description file: `content: null` is the `empty` state of the graph.
    const body = { content: null, hash: null, jsonError: null, errors: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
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

describe('workflow graph route — gated by `workflow` (M70 7406yrvs, workflow-graph)', () => {
  it('[entity:workflow-graph] opens the graph view in a project with `workflow`', async () => {
    state.workflow = true;
    await open('/workflow');

    expect(host.querySelector('[data-testid="workflow-graph"]')).not.toBeNull();
    expect(state.requests.some((r) => r.endsWith('/workflow-description'))).toBe(true);
    expect(host.textContent).not.toContain('Page not found');
  });

  it('[entity:workflow-graph] is the ordinary not-found in a project without `workflow`, and requests no description', async () => {
    state.workflow = false;
    await open('/workflow');

    expect(host.querySelector('[data-testid="workflow-graph"]')).toBeNull();
    expect(state.requests.some((r) => r.includes('/workflow-description'))).toBe(false);
    expect(host.textContent).toContain('Page not found');
  });
});

describe('entry `/` in a project with `workflow` (2.2.18, home-redirect-empty-state)', () => {
  it('[ac:ac-w-projekcie-typu-workflow-wejscie-w-o] [entity:home-redirect-empty-state] the entry `/` goes to the route `/workflow` and replaces the history entry instead of adding one', async () => {
    state.workflow = true;
    const router = await open('/');

    expect(router.state.location.pathname).toBe('/workflow');
    expect(router.history.location.pathname).toBe('/workflow');
    // Replaced, not pushed: the history still holds the single entry it started with.
    expect(router.history.length).toBe(1);
    expect(host.querySelector('[data-testid="workflow-graph"]')).not.toBeNull();
  });

  it('[entity:home-redirect-empty-state] without `workflow` the entry `/` stays on the landing — no navigation to `/workflow`', async () => {
    state.workflow = false;
    const router = await open('/');

    expect(router.state.location.pathname).not.toBe('/workflow');
    expect(host.querySelector('[data-testid="workflow-graph"]')).toBeNull();
    expect(state.requests.some((r) => r.includes('/workflow-description'))).toBe(false);
  });
});

/** The first screen is the template choice: the `empty` state of the graph with the M69 picker. */
function expectTemplateChoice(router: { state: { location: { pathname: string } } }) {
  expect(router.state.location.pathname).toBe('/workflow');
  const view = host.querySelector<HTMLElement>('[data-testid="workflow-graph"]');
  expect(view).not.toBeNull();
  expect(view!.dataset.workflowGraphState).toBe('empty');
  expect(host.textContent).toContain('Start your workflow');
  const cards = [...host.querySelectorAll<HTMLButtonElement>('button[data-template]')].map((c) => c.dataset.template);
  expect(cards).toEqual(TEMPLATES.map((t) => t.template));
  expect(host.querySelector('[data-testid="workflow-start-without-template"]')).not.toBeNull();
}

const WORKFLOW_CONFIG = {
  name: 'flow',
  configHash: 'c1',
  capabilities: ['workflow'],
  roots: [],
  onboarding: { completed: false },
};

describe('the first screen of a Workflow project is the template choice (M69, 2.2.18)', () => {
  it('[ac:ac-pierwszy-ekran-po-onboardingu-to-wybor-szablonu] [entity:workflow-graph] the end of the onboarding navigates to `/`, which goes to `/workflow` in the `empty` state with the template choice', async () => {
    state.workflow = true;
    // The wizard is left on a route that is not the graph; its end hands over to `/`.
    const router = await open('/no-such-route');
    expect(host.querySelector('[data-testid="workflow-graph"]')).toBeNull();

    const patches: unknown[] = [];
    let result: unknown;
    await act(async () => {
      result = await submitOnboarding(
        { name: 'flow', writingStyle: null, language: null, conversationalLanguage: null, pagesDir: '', rootId: '', pages: false },
        {
          config: WORKFLOW_CONFIG as never,
          renameRoot: async () => {
            throw new Error('no rename in a project without pages');
          },
          refetchConfig: async () => WORKFLOW_CONFIG as never,
          patchConfig: async (body) => {
            patches.push(body);
          },
          navigate: (to) => {
            void router.navigate({ to });
          },
        },
      );
    });
    await flush();

    expect(result).toEqual({ ok: true });
    expect(patches).toHaveLength(1);
    expectTemplateChoice(router);
  });

  it('[ac:ac-pierwszy-ekran-po-onboardingu-to-wybor-szablonu] [entity:workflow-graph] skipping the onboarding lands on the template choice too', async () => {
    state.workflow = true;
    const router = await open('/no-such-route');

    await act(async () => {
      await skipOnboarding({
        confirm: async () => true,
        patchConfig: async () => undefined,
        navigate: (to) => {
          void router.navigate({ to });
        },
      });
    });
    await flush();

    expectTemplateChoice(router);
  });

  it('[ac:ac-add-existing-directory-bez-opisu-pokazuje-wybor] [entity:workflow-graph] a Workflow project registered by `Add existing directory` without the description file opens (`/p/<id>/` → `/`) on the template choice', async () => {
    state.workflow = true;
    // A successful `Add project` loads the project's `/`; the directory has no description file.
    const router = await open('/');

    expect(state.requests.some((r) => r.endsWith('/workflow-description'))).toBe(true);
    expect(state.requests.some((r) => r.endsWith('/workflow-templates'))).toBe(true);
    expectTemplateChoice(router);
    // No other first screen: neither the landing's empty states nor the not-found.
    expect(host.querySelector('[data-testid="home-empty-state"], [data-testid="home-no-pages-state"]')).toBeNull();
    expect(host.textContent).not.toContain('Page not found');
  });
});
