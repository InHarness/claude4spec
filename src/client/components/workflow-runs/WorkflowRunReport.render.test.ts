// @vitest-environment happy-dom
/**
 * 2.1.114 (M66 L5 `k4f5501k`, ui-views `workflow-run-page` and
 * `workflow-runs-list`) — the run page and the runs list are a report: the page
 * has no answer field, no sub-thread list and no live progress; „Open thread”
 * stands when the run has a workflow thread on this machine (`threadId`) and
 * opens it in the agent panel; „Resume” stands at `interrupted`. The separate
 * `workflow-run-answer` window is gone.
 *
 * The real views run in a TanStack router (memory history); the fetch stub
 * answers the runs list, the run detail and `POST /workflow-runs`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { UI_EVENTS, type ModalRequest, type ToastRequest } from '../../ui/events.js';
import type { WorkflowRunDetail, WorkflowRunListRow, WorkflowRunState, WorkflowRunsListResponse } from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { MODAL_RENDERERS } from '../../ui/modals/registry.js';
import { WorkflowRunPage } from './WorkflowRunPage.js';
import { WorkflowRunsList } from './WorkflowRunsList.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let list: WorkflowRunsListResponse;
let detail: WorkflowRunDetail;
let posts: unknown[];
let postAnswer: { status: number; body: unknown };
let toasts: ToastRequest[];
let modals: ModalRequest[];
let router: ReturnType<typeof makeRouter>;
let qc: QueryClient;

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);
const onModal = (e: Event) => {
  const req = (e as CustomEvent<ModalRequest>).detail;
  modals.push(req);
  req.onCancel();
};

const row = (id: string, state: WorkflowRunState, over: Partial<WorkflowRunListRow> = {}): WorkflowRunListRow => ({
  id,
  workflowProject: 'plan-execution',
  input: { kind: 'plan', projectId: 'app', path: `${id}.md` },
  createdAt: '2026-12-03T10:00:00Z',
  state,
  commitCount: 2,
  ...over,
});

function makeDetail(state: WorkflowRunState, over: Partial<WorkflowRunDetail> = {}): WorkflowRunDetail {
  return {
    $schemaVersion: 3,
    id: 'rollout',
    workflowProject: 'plan-execution',
    release: 'v1',
    releaseSha: 'b'.repeat(40),
    input: { kind: 'plan', projectId: 'app', path: 'rollout.md' },
    createdAt: '2026-12-03T10:00:00Z',
    createdBy: 'me',
    baseSha: 'aaaaaaaaaaaa',
    cursor: null,
    done: state === 'done',
    nodes: {
      plan: { status: 'done', result: { units: ['u1'] } },
      units: { status: 'running', items: [{ id: 'u1' }] },
      'units[0]/fix': { status: 'running', round: 1, repeats: 1 },
      'units[0]/fix[0]/builder': { status: 'done', attempt: 1 },
      'units[0]/fix[1]/builder': { status: 'running', attempt: 1 },
      'units[0]/commit': { status: 'done', commitSha: 'bbbbbbbbbbbbbbbb' },
    },
    waiting: null,
    decisions: [],
    state,
    threadId: 'wf-1',
    threads: [{ threadId: 'c-u1', title: 'Build u1', node: 'builder', path: 'units[0]/fix[1]/builder', createdAt: '2026-12-03T10:01:00Z' }],
    ...over,
  } as WorkflowRunDetail;
}

beforeEach(() => {
  list = { data: [], total: 0, runs: [], dirIgnored: false, unignoreLine: '!.claude4spec/workflow-runs/' };
  detail = makeDetail('interrupted');
  posts = [];
  postAnswer = { status: 202, body: { data: { id: 'rollout', threadId: 'wf-1', state: 'running' } } };
  toasts = [];
  modals = [];
  useChatStore.setState({ chatThreadId: null, chatOpen: false });
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  window.addEventListener(UI_EVENTS.MODAL, onModal);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === '/api/projects/app/workflow-runs') {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return json(postAnswer.status, postAnswer.body);
        }
        return json(200, list);
      }
      if (u.pathname === '/api/projects/app/workflow-runs/rollout') return json(200, { data: detail });
      return json(404, { error: { code: 'NOT_FOUND', message: 'nope' } });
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

function makeRouter(initial: string) {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/workflow-runs',
    component: () => createElement(WorkflowRunsList),
  });
  const pageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/workflow-runs/$id',
    component: () => createElement(WorkflowRunPage, { id: 'rollout' }),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([listRoute, pageRoute]),
    history: createMemoryHistory({ initialEntries: [initial] }),
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(initial: string): Promise<void> {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = makeRouter(initial);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router } as never)));
  });
  await flush();
}

const buttonIn = (scope: ParentNode | null | undefined, label: string) =>
  [...(scope?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

async function click(el: HTMLElement | undefined | null): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    el!.click();
  });
  await flush();
}

describe('the separate answer window is gone (M66 k4f5501k, 2.1.114)', () => {
  it('the modal registry has no `workflow-run-answer`', () => {
    expect(Object.keys(MODAL_RENDERERS)).not.toContain('workflow-run-answer');
  });
});

describe('the workflow run page is a report (ui-view workflow-run-page, 2.1.114)', () => {
  it('shows the tree, the decisions and „Open thread” for a run with a workflow thread; no sub-thread list', async () => {
    await render('/workflow-runs/rollout');
    expect(host.querySelector('[data-workflow-run-page-state]')?.getAttribute('data-workflow-run-page-state')).toBe('interrupted');
    expect(host.querySelector('[data-workflow-run-tree] [data-workflow-instance="units[0]/commit"] [data-instance-commit]')?.textContent).toBe('bbbbbbb');
    expect(host.querySelector('[data-workflow-run-decisions]')).not.toBeNull();
    expect(host.querySelector('[data-workflow-run-threads]')).toBeNull();
    expect(host.querySelector('[data-workflow-run-thread]')).toBeNull();
    // 2.1.129: no sub-thread at its instance on the page — those are in the workflow thread.
    expect(host.querySelector('[data-workflow-thread-subthread]')).toBeNull();
    await click(buttonIn(host.querySelector('[data-workflow-run-open-thread="wf-1"]'), 'Open thread'));
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
    expect(useChatStore.getState().chatOpen).toBe(true);
  });

  it('2.1.129: the instance tree by paths — `forEach` and `loop` as expandable groups, iterations and passes inside, the pass number at the `loop`', async () => {
    await render('/workflow-runs/rollout');
    const tree = host.querySelector('[data-workflow-run-tree]')!;
    const units = tree.querySelector('[data-workflow-instance="units"]')!;
    expect(units.getAttribute('data-kind')).toBe('forEach');
    expect(units.getAttribute('data-workflow-instance-group')).toBe('units');
    expect(units.querySelector('[data-workflow-iteration="units[0]"]')?.textContent).toContain('u1');
    const fix = units.querySelector('[data-workflow-iteration="units[0]"] [data-workflow-instance="units[0]/fix"]')!;
    expect(fix.getAttribute('data-kind')).toBe('loop');
    expect(fix.querySelector('[data-instance-pass]')?.textContent).toBe('pass 1');
    expect(fix.querySelectorAll('[data-workflow-iteration]')).toHaveLength(2);
    expect(fix.querySelector('[data-workflow-instance="units[0]/fix[1]/builder"]')?.getAttribute('data-status')).toBe('running');
    expect(tree.querySelector('[data-workflow-instance="plan"]')?.getAttribute('data-kind')).toBe('node');
    await click(tree.querySelector<HTMLElement>('[data-workflow-instance-toggle="units"]'));
    expect(units.getAttribute('data-expanded')).toBe('false');
    expect(units.querySelector('[data-workflow-iteration]')).toBeNull();
  });

  it('`done`: the commit range up to the last commit instance and the reason the run ended with', async () => {
    detail = makeDetail('done', { endReason: 'stopped-at-gate' });
    await render('/workflow-runs/rollout');
    expect(host.querySelector('[data-workflow-run-commit-range]')?.textContent).toBe('aaaaaaa..bbbbbbb');
    expect(host.querySelector('[data-workflow-run-end-reason]')?.getAttribute('data-workflow-run-end-reason')).toBe('stopped-at-gate');
  });

  it('no „Open thread” when the detail carries no `threadId`', async () => {
    detail = makeDetail('interrupted', { threadId: undefined });
    await render('/workflow-runs/rollout');
    expect(host.querySelector('[data-workflow-run-open-thread]')).toBeNull();
    expect(buttonIn(host, 'Open thread')).toBeUndefined();
  });

  it('`interrupted`: „Resume” starts the run with `{ id }`', async () => {
    await render('/workflow-runs/rollout');
    await click(buttonIn(host.querySelector('[data-workflow-run-resume]'), 'Resume'));
    expect(posts).toEqual([{ id: 'rollout' }]);
    expect(toasts).toEqual([]);
  });

  it('[section:k4f5501k] „Resume” invalidates [workflow-run], [workflow-runs] and [workspace-workflow-runs] right after the route answers', async () => {
    await render('/workflow-runs/rollout');
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await click(buttonIn(host.querySelector('[data-workflow-run-resume]'), 'Resume'));
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([['workflow-run'], ['workflow-runs'], ['workspace-workflow-runs']]));
  });

  it('a refused resume is a toast with the route\'s English message', async () => {
    postAnswer = { status: 409, body: { error: { code: 'WORKFLOW_RUN_LOCKED', message: 'Another workflow run holds the lock.' } } };
    await render('/workflow-runs/rollout');
    await click(buttonIn(host.querySelector('[data-workflow-run-resume]'), 'Resume'));
    expect(toasts.map((t) => [t.variant, t.message])).toEqual([['error', 'Another workflow run holds the lock.']]);
  });

  it('`running`: „Resume” is inactive', async () => {
    detail = makeDetail('running');
    await render('/workflow-runs/rollout');
    expect(buttonIn(host.querySelector('[data-workflow-run-running]'), 'Resume')?.disabled).toBe(true);
  });

  it('`waiting`: the reason and the question, without an answer field or an answer window', async () => {
    detail = makeDetail('waiting', {
      waiting: { at: 'units[0]/fix[1]/builder', since: '2026-12-03T10:05:00Z', reason: 'role-question', question: 'Which table?' },
    });
    await render('/workflow-runs/rollout');
    expect(host.querySelector('[data-workflow-run-waiting]')?.getAttribute('data-workflow-run-waiting')).toBe('role-question');
    expect(host.querySelector('[data-workflow-run-waiting-at]')?.textContent).toBe('at units[0]/fix[1]/builder');
    expect(host.querySelector('[data-workflow-run-waiting-question]')?.textContent).toBe('Which table?');
    expect(host.querySelector('[data-workflow-run-answer]')).toBeNull();
    expect(host.querySelector('textarea')).toBeNull();
    expect(buttonIn(host, 'Answer…')).toBeUndefined();
    expect(modals).toEqual([]);
  });
});

describe('the workflow runs list is a history (ui-view workflow-runs-list, 2.1.114)', () => {
  beforeEach(() => {
    list = {
      ...list,
      data: [row('rollout', 'interrupted', { threadId: 'wf-1' }), row('other', 'done'), row('busy', 'running', { threadId: 'wf-2' })],
      total: 3,
    };
  });

  it('2.1.129: each row shows its progress as `<n> commits` and the `Draft` marker of a draft run', async () => {
    list = { ...list, data: [row('rollout', 'interrupted', { commitCount: 3, draft: true }), row('other', 'done', { commitCount: 1 })], total: 2 };
    await render('/workflow-runs');
    expect(host.querySelector('[data-workflow-run-row="rollout"] [data-workflow-run-progress]')?.textContent).toBe('3 commits');
    expect(host.querySelector('[data-workflow-run-row="other"] [data-workflow-run-progress]')?.textContent).toBe('1 commit');
    expect(host.querySelector('[data-workflow-run-row="rollout"] [data-workflow-run-draft]')).not.toBeNull();
    expect(host.querySelector('[data-workflow-run-row="other"] [data-workflow-run-draft]')).toBeNull();
  });

  it('„Open thread” stands only at a row with `threadId` and opens it in the agent panel', async () => {
    await render('/workflow-runs');
    expect(host.querySelector('[data-workflow-run-row-open-thread="wf-1"]')).not.toBeNull();
    expect(host.querySelector('[data-workflow-run-row-open-thread="wf-2"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-workflow-run-row-open-thread]')).toHaveLength(2);
    await click(buttonIn(host.querySelector('[data-workflow-run-row-open-thread="wf-2"]'), 'Open thread'));
    expect(useChatStore.getState().chatThreadId).toBe('wf-2');
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(router.state.location.pathname).toBe('/workflow-runs');
  });

  it('„Resume” stands only at an `interrupted` row and resumes it with `{ id }`', async () => {
    await render('/workflow-runs');
    expect(host.querySelectorAll('[data-workflow-run-row-resume]')).toHaveLength(1);
    await click(buttonIn(host.querySelector('[data-workflow-run-row-resume="rollout"]'), 'Resume'));
    expect(posts).toEqual([{ id: 'rollout' }]);
    expect(router.state.location.pathname).toBe('/workflow-runs');
  });

  it('a click on the row opens the run\'s report', async () => {
    await render('/workflow-runs');
    await click(host.querySelector<HTMLElement>('[data-workflow-run-open-report="rollout"]'));
    expect(router.state.location.pathname).toBe('/workflow-runs/rollout');
  });
});
