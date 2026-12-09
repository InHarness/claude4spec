// @vitest-environment happy-dom
/**
 * 2.1.113 (M63 L5 `sfwtdmhw` „Wkład w cudze ekrany”) — M63's fragment on the
 * plan page: `Apply plan` starts the `plan-execution` workflow (locally with no
 * window when the workspace has no `connected` runner host, else through the
 * engine's `workflow-run-place` window), and the badge of the plan's last run,
 * which opens the run's workflow thread in the agent panel.
 *
 * The real `PlanApplyAction` runs in a TanStack router (memory history); the
 * fetch stub answers the workflow runs list, `POST /workflow-runs` and the
 * workspace's runner hosts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { UI_EVENTS, type ModalRequest, type ModalResult, type ToastRequest } from '../../ui/events.js';
import type { RunnerHostResponse } from '../../../shared/runner-hosts.js';
import type { WorkflowRunListRow, WorkflowRunsListResponse } from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { PlanApplyAction, lastPlanExecutionRun } from './PlanApplyAction.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let list: WorkflowRunsListResponse;
let posts: unknown[];
let postAnswer: { status: number; body: unknown };
let runnerHosts: RunnerHostResponse[] | null;
let modals: ModalRequest[];
let modalAnswer: ModalResult<'workflow-run-place'> | null;
let toasts: ToastRequest[];
let router: ReturnType<typeof makeRouter>;

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);
const onModal = (e: Event) => {
  const req = (e as CustomEvent<ModalRequest>).detail;
  modals.push(req);
  if (modalAnswer) req.onSubmit(modalAnswer as never);
  else req.onCancel();
};

const row = (id: string, state: WorkflowRunListRow['state'], path = 'rollout.md'): WorkflowRunListRow => ({
  id,
  workflowProject: 'plan-execution',
  workflow: 'plan-execution',
  input: { kind: 'plan', projectId: 'app', path },
  state,
  committedSteps: 1,
  totalSteps: 2,
});

const connectedHost: RunnerHostResponse = {
  id: 'a',
  url: 'http://a.example:7420',
  label: null,
  token: { isSet: true, last4: 'abcd' },
  binding: { hostId: 'h_a', hostName: 'name-a', runnerVersion: '1.0.0', startedAt: '2026-11-30T10:00:00Z' },
  status: 'connected',
  statusSince: '2026-11-30T10:00:00Z',
  lastEventAt: null,
  lastError: null,
  restartedAt: null,
};

beforeEach(() => {
  list = { data: [], total: 0, runs: [], dirIgnored: false, unignoreLine: '!.claude4spec/workflow-runs/' };
  posts = [];
  postAnswer = { status: 202, body: { data: { id: 'rollout', threadId: 'wf-1', state: 'running' } } };
  useChatStore.setState({ chatThreadId: null, chatOpen: false });
  runnerHosts = [];
  modals = [];
  modalAnswer = null;
  toasts = [];
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  window.addEventListener(UI_EVENTS.MODAL, onModal);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === '/api/workspace/runner-hosts') {
        if (runnerHosts === null) return json(500, { error: { code: 'INTERNAL', message: 'no hosts' } });
        return json(200, { data: runnerHosts, total: runnerHosts.length });
      }
      if (u.pathname === '/api/projects/app/workflow-runs') {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return json(postAnswer.status, postAnswer.body);
        }
        return json(200, list);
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
  window.removeEventListener(UI_EVENTS.MODAL, onModal);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeRouter(applied: boolean) {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const view = createRoute({
    getParentRoute: () => rootRoute,
    path: '/plans/rollout',
    component: () => createElement(PlanApplyAction, { planPath: 'rollout.md', applied }),
  });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: '/workflow-runs/$id',
    component: () => createElement('div', { 'data-workflow-run-page': true }),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([view, page]),
    history: createMemoryHistory({ initialEntries: ['/plans/rollout'] }),
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(applied = false): Promise<void> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = makeRouter(applied);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router } as never)));
  });
  await flush();
}

const applyButton = () =>
  [...host.querySelectorAll('[data-plan-apply-action] button')].find((b) => b.textContent?.trim() === 'Apply plan') as
    | HTMLButtonElement
    | undefined;

async function click(el: HTMLElement | undefined | null): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    el!.click();
  });
  await flush();
}

describe('Apply plan on the plan page (M63 sfwtdmhw, 2.1.113)', () => {
  it('[ac:ac-akcja-apply-plan-na-ekranie-planu-sta] without a connected runner host, `Apply plan` starts `plan-execution` on the plan locally with no window and opens the run\'s workflow thread in the agent panel', async () => {
    await render();
    await click(applyButton());
    expect(modals).toEqual([]);
    expect(posts).toEqual([{ workflowProject: 'plan-execution', input: { kind: 'plan', projectId: 'app', path: 'rollout.md' } }]);
    // M66 `k4f5501k`: the local start opens the workflow thread of `threadId`, not the run page.
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(router.state.location.pathname).toBe('/plans/rollout');
  });

  it('[ac:ac-akcja-apply-plan-na-ekranie-planu-sta] with a connected host it opens `workflow-run-place` with `{ workflow, input }`; `Locally` starts the run', async () => {
    runnerHosts = [connectedHost];
    modalAnswer = { place: 'local', new: false };
    await render();
    await click(applyButton());
    expect(modals.map((m) => [m.kind, m.props])).toEqual([
      ['workflow-run-place', { workflow: 'plan-execution', input: { kind: 'plan', projectId: 'app', path: 'rollout.md' } }],
    ]);
    expect(posts).toEqual([{ workflowProject: 'plan-execution', input: { kind: 'plan', projectId: 'app', path: 'rollout.md' } }]);
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
  });

  it('[section:k4f5501k] the window\'s `New run` goes to the local start as `new`', async () => {
    runnerHosts = [connectedHost];
    modalAnswer = { place: 'local', new: true };
    await render();
    await click(applyButton());
    expect(posts).toEqual([{ workflowProject: 'plan-execution', input: { kind: 'plan', projectId: 'app', path: 'rollout.md' }, new: true }]);
  });

  it('a Run ordered in the window starts nothing locally and is announced', async () => {
    runnerHosts = [connectedHost];
    modalAnswer = { place: 'run', run: { runId: '01jrun', host: { id: 'a', name: 'name-a' } } };
    await render();
    await click(applyButton());
    expect(posts).toEqual([]);
    expect(toasts.map((t) => [t.variant, t.message, t.action?.label])).toEqual([['success', 'Remote run 01jrun started on name-a', 'View']]);
    expect(useChatStore.getState().chatThreadId).toBeNull();
  });

  it('[ac:ac-toast-po-zleceniu-remote-runu-pokazuj] the toast of a Run ordered in the window names the Run by its short runId', async () => {
    runnerHosts = [connectedHost];
    modalAnswer = { place: 'run', run: { runId: '01jrun00000000000000abcdefgh', host: { id: 'a', name: 'name-a' } } };
    await render();
    await click(applyButton());
    expect(toasts.map((t) => t.message)).toEqual([`Remote run ${shortRunId('01jrun00000000000000abcdefgh')} started on name-a`]);
    expect(toasts[0]!.message).toBe('Remote run abcdefgh started on name-a');
  });

  it('[ac:ac-akcja-view-toastu-po-zleceniu-remote] the toast of a Run ordered in the window leads with `View` to the page of this Remote Run', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    runnerHosts = [connectedHost];
    modalAnswer = { place: 'run', run: { runId: '01jrun', host: { id: 'a', name: 'name-a' } } };
    await render();
    await click(applyButton());
    expect(toasts).toHaveLength(1);
    toasts[0]!.action!.onClick();
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrun'));
  });

  it('[ac:ac-toast-po-zleceniu-niepotwierdzonym-mo] the toast of an unconfirmed order says the host did not confirm it and also leads to the Run\'s page', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    runnerHosts = [connectedHost];
    modalAnswer = { place: 'run', run: { runId: '01jrun', host: { id: 'a', name: 'name-a' }, unconfirmed: true } };
    await render();
    await click(applyButton());
    expect(toasts.map((t) => [t.message, t.action?.label])).toEqual([['Remote run 01jrun sent to name-a, but the host did not confirm it', 'View']]);
    toasts[0]!.action!.onClick();
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrun'));
  });

  it('when the last run of the plan is done, the start asks for a new run', async () => {
    list = { ...list, data: [row('rollout', 'done')], total: 1 };
    await render();
    await click(applyButton());
    expect(posts).toEqual([{ workflowProject: 'plan-execution', input: { kind: 'plan', projectId: 'app', path: 'rollout.md' }, new: true }]);
  });

  it('a refused local start is a toast with the route\'s English message', async () => {
    postAnswer = { status: 409, body: { error: { code: 'PLAN_ALREADY_APPLIED', message: 'Plan rollout.md is already applied.' } } };
    await render();
    await click(applyButton());
    expect(toasts.map((t) => [t.variant, t.message])).toEqual([['error', 'Plan rollout.md is already applied.']]);
    expect(router.state.location.pathname).toBe('/plans/rollout');
    expect(useChatStore.getState().chatThreadId).toBeNull();
  });

  it('the badge shows the state of the plan\'s last run; an applied plan has no `Apply plan`', async () => {
    list = { ...list, data: [row('rollout', 'done'), row('rollout-2', 'waiting'), row('other', 'running', 'other.md')], total: 3 };
    await render(true);
    expect(applyButton()).toBeUndefined();
    const badge = host.querySelector('[data-plan-workflow-run-badge]');
    expect(badge?.getAttribute('data-plan-workflow-run-badge')).toBe('waiting');
    expect(badge?.getAttribute('data-plan-workflow-run-id')).toBe('rollout-2');
  });

  it('[ac:ac-akcja-apply-plan-na-ekranie-planu-sta] the badge of the last run opens the run\'s workflow thread in the agent panel', async () => {
    list = { ...list, data: [row('rollout', 'done'), { ...row('rollout-2', 'waiting'), threadId: 'wf-2' }], total: 2 };
    await render(true);
    const badge = host.querySelector<HTMLElement>('[data-plan-workflow-run-badge]');
    expect(badge?.getAttribute('data-plan-workflow-run-thread')).toBe('wf-2');
    await click(badge);
    expect(useChatStore.getState().chatThreadId).toBe('wf-2');
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(router.state.location.pathname).toBe('/plans/rollout');
  });

  it('a last run with no workflow thread on this machine: the badge opens the run\'s report page', async () => {
    list = { ...list, data: [row('rollout', 'done')], total: 1 };
    await render(true);
    const badge = host.querySelector<HTMLElement>('[data-plan-workflow-run-badge]');
    expect(badge?.hasAttribute('data-plan-workflow-run-thread')).toBe(false);
    await click(badge);
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(router.state.location.pathname).toBe('/workflow-runs/rollout');
  });

  it('no run and an applied plan: the fragment renders nothing', async () => {
    await render(true);
    expect(host.querySelector('[data-plan-apply]')).toBeNull();
  });
});

describe('lastPlanExecutionRun', () => {
  it('takes the newest suffix of the plan\'s runs (`-10` after `-2`) and ignores other plans and workflows', () => {
    const rows = [row('rollout', 'done'), row('rollout-10', 'interrupted'), row('rollout-2', 'done'), row('x', 'running', 'x.md')];
    expect(lastPlanExecutionRun(rows, 'rollout.md', 'app')?.id).toBe('rollout-10');
    expect(lastPlanExecutionRun(rows, 'none.md', 'app')).toBeNull();
    expect(lastPlanExecutionRun([{ ...row('rollout', 'done'), workflow: 'other' }], 'rollout.md', 'app')).toBeNull();
  });
});
