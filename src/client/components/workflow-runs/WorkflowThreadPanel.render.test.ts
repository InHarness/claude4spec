// @vitest-environment happy-dom
/**
 * 2.1.114 (M66 L5 `k4f5501k` „Sloty”) — M66's contributions to the `Overlay
 * czatu` slot for a thread of kind `workflow`: the panel body (2.1.129: the
 * tree of node instances by their paths — `forEach` and `loop` as expandable
 * groups, state per instance, the pass of a `loop`, the commit SHA; the run's
 * sub-threads as clickable items at their instance; the `waiting` question above an input field active only
 * at `waiting`; „Resume” at `interrupted`; „Stop” at `running`). 2.2.8: no row
 * decoration and no row status icon any more (M53 `oder1nd8`).
 *
 * The real components run under a QueryClient; the fetch stub answers the runs
 * list, the run detail, `POST /workflow-runs` and `POST /workflow-runs/:id/stop`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'app' };
});

import { act, createElement, type FC } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UI_EVENTS, type ToastRequest } from '../../ui/events.js';
import type { ChatThread } from '../../../shared/entities.js';
import type { WorkflowRunDetail, WorkflowRunListRow, WorkflowRunState, WorkflowRunsListResponse } from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { threadKindContribution } from '../../chat/threadKindContributions.js';
import * as panelModule from './WorkflowThreadPanel.js';
import { WorkflowThreadPanel } from './WorkflowThreadPanel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let list: WorkflowRunsListResponse;
let detail: WorkflowRunDetail;
let posts: Array<{ path: string; body: unknown }>;
let stopAnswer: { status: number; body: unknown };
let startAnswers: Array<{ status: number; body: unknown }>;
let toasts: ToastRequest[];
let qc: QueryClient;

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);

const THREAD = {
  id: 'wf-1',
  title: 'plan-execution — rollout.md',
  kind: 'workflow',
  parentThreadId: null,
  contextType: null,
  planMode: false,
  planPosture: null,
  isLive: false,
} as unknown as ChatThread;

const row = (state: WorkflowRunState, over: Partial<WorkflowRunListRow> = {}): WorkflowRunListRow => ({
  id: 'rollout',
  workflowProject: 'plan-execution',
  input: { kind: 'plan', projectId: 'app', path: 'rollout.md' },
  createdAt: '2026-12-03T10:00:00Z',
  state,
  commitCount: 1,
  threadId: 'wf-1',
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
    cursor: 'waves[0]/fix[1]/builder',
    done: state === 'done',
    nodes: {
      planner: { status: 'done', attempt: 1 },
      waves: { status: 'running', items: ['Wave one'] },
      'waves[0]/fix': { status: 'running', round: 1, repeats: 1 },
      'waves[0]/fix[0]/builder': { status: 'done', attempt: 1 },
      'waves[0]/fix[0]/commit': { status: 'done', commitSha: 'bbbbbbbbbbbbbbbb' },
      'waves[0]/fix[1]/builder': { status: 'running', attempt: 1 },
    },
    waiting: null,
    decisions: [],
    state,
    threadId: 'wf-1',
    threads: [
      { threadId: 'c-plan', title: 'Planner', node: 'planner', path: 'planner', createdAt: '2026-12-03T10:00:00Z' },
      { threadId: 'c-b0', title: 'Build pass 0', node: 'builder', path: 'waves[0]/fix[0]/builder', createdAt: '2026-12-03T10:01:00Z' },
      { threadId: 'c-b1', title: 'Build pass 1', node: 'builder', path: 'waves[0]/fix[1]/builder', createdAt: '2026-12-03T10:02:00Z' },
      { threadId: 'c-gone', title: 'Old', node: 'reviewer', path: 'gone[3]/reviewer', createdAt: '2026-12-03T10:03:00Z' },
    ],
    ...over,
  } as WorkflowRunDetail;
}

beforeEach(() => {
  list = { data: [row('running')], total: 1, runs: [], dirIgnored: false, unignoreLine: '!.claude4spec/workflow-runs/' };
  detail = makeDetail('running');
  posts = [];
  stopAnswer = { status: 200, body: { data: { id: 'rollout', state: 'interrupted' } } };
  startAnswers = [];
  toasts = [];
  useChatStore.setState({ chatThreadId: 'wf-1', chatOpen: true });
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (init?.method === 'POST') {
        posts.push({ path: u.pathname, body: init.body ? JSON.parse(String(init.body)) : null });
        if (u.pathname.endsWith('/stop')) return json(stopAnswer.status, stopAnswer.body);
        const queued = startAnswers.shift();
        if (queued) return json(queued.status, queued.body);
        return json(202, { data: { id: 'rollout', threadId: 'wf-1', state: 'running' } });
      }
      if (u.pathname === '/api/projects/app/workflow-runs') return json(200, list);
      if (u.pathname === '/api/projects/app/workflow-runs/rollout') return json(200, { data: detail });
      return json(404, { error: { code: 'NOT_FOUND', message: 'nope' } });
    }),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  mounted = false;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener(UI_EVENTS.TOAST, onToast);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

let mounted = false;

async function render(component: FC<{ thread: ChatThread }> = WorkflowThreadPanel) {
  // A fresh mount per render: a query observer stays bound to the client it was created with,
  // so swapping the QueryClient under a mounted panel would keep showing the old client's data.
  if (mounted) {
    act(() => root.unmount());
    root = createRoot(host);
  }
  mounted = true;
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(component, { thread: THREAD })));
  });
  await flush();
}

const button = (label: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

async function click(el: Element | undefined | null): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

async function type(el: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const field = () => host.querySelector('[data-workflow-thread-answer]') as HTMLTextAreaElement;

describe('the workflow thread panel body (M66 k4f5501k, 2.1.114)', () => {
  it('[section:oder1nd8] is the panel-body contribution of the `workflow` kind — the only point keyed by thread kind; no row decoration', () => {
    const c = threadKindContribution('workflow');
    expect(c?.PanelBody).toBe(WorkflowThreadPanel);
    expect(Object.keys(c ?? {}).sort()).toEqual(['PanelBody', 'kind']);
    expect(Object.keys(panelModule)).not.toContain('WorkflowThreadRowDecoration');
    expect(Object.keys(panelModule)).not.toContain('WorkflowThreadRowStatusIcon');
  });

  it('2.1.129: shows the tree of node instances by their paths — groups, iterations, passes, state, the pass of the `loop` and the commit SHA', async () => {
    await render();
    const panel = host.querySelector('[data-workflow-thread-panel]');
    expect(panel?.getAttribute('data-workflow-thread-panel')).toBe('running');
    expect(panel?.getAttribute('data-workflow-run-id')).toBe('rollout');
    expect(host.querySelector('[data-workflow-thread-workflow]')?.textContent).toBe('plan-execution');
    const tree = host.querySelector('[data-workflow-thread-tree]')!;
    // Top level in the order the file recorded the instances.
    const top = [...tree.querySelectorAll('[data-workflow-instance-tree] > ul > li[data-workflow-instance]')].map((li) => li.getAttribute('data-workflow-instance'));
    expect(top).toEqual(['planner', 'waves']);
    const waves = tree.querySelector('[data-workflow-instance="waves"]')!;
    expect(waves.getAttribute('data-kind')).toBe('forEach');
    expect(waves.getAttribute('data-status')).toBe('running');
    expect(waves.querySelector('[data-workflow-iteration="waves[0]"]')?.textContent).toContain('Wave one');
    const fix = waves.querySelector('[data-workflow-instance="waves[0]/fix"]')!;
    expect(fix.getAttribute('data-kind')).toBe('loop');
    expect(fix.querySelector('[data-instance-pass]')?.textContent).toBe('pass 1');
    const passes = [...fix.querySelectorAll('[data-workflow-iteration]')].map((it) => it.getAttribute('data-workflow-iteration'));
    expect(passes).toEqual(['waves[0]/fix[0]', 'waves[0]/fix[1]']);
    const commit = fix.querySelector('[data-workflow-instance="waves[0]/fix[0]/commit"]')!;
    expect(commit.getAttribute('data-status')).toBe('done');
    expect(commit.querySelector('[data-instance-commit]')?.textContent).toBe('bbbbbbb');
    const current = fix.querySelector('[data-workflow-instance="waves[0]/fix[1]/builder"]')!;
    expect(current.getAttribute('data-status')).toBe('running');
    expect(current.hasAttribute('data-current')).toBe(true);
    expect(current.querySelector('[data-instance-commit]')).toBeNull();
  });

  it('a `forEach` or `loop` group collapses and expands', async () => {
    await render();
    const fix = () => host.querySelector('[data-workflow-instance="waves[0]/fix"]')!;
    expect(fix().getAttribute('data-expanded')).toBe('true');
    await click(host.querySelector('[data-workflow-instance-toggle="waves[0]/fix"]'));
    expect(fix().getAttribute('data-expanded')).toBe('false');
    expect(fix().querySelector('[data-workflow-iteration]')).toBeNull();
    await click(host.querySelector('[data-workflow-instance-toggle="waves[0]/fix"]'));
    expect(fix().querySelectorAll('[data-workflow-iteration]')).toHaveLength(2);
  });

  it('lists the sub-threads at their instance; one whose instance is not in the tree below it; a click opens one in the overlay', async () => {
    await render();
    const pass0 = host.querySelector('[data-workflow-instance="waves[0]/fix[0]/builder"]')!;
    expect(pass0.querySelector('[data-workflow-thread-subthread]')?.getAttribute('data-workflow-thread-subthread')).toBe('c-b0');
    const pass1 = host.querySelector('[data-workflow-instance="waves[0]/fix[1]/builder"]')!;
    const atPass1 = pass1.querySelector('[data-workflow-thread-subthread]');
    expect(atPass1?.getAttribute('data-workflow-thread-subthread')).toBe('c-b1');
    expect(host.querySelector('[data-workflow-instance="planner"] [data-workflow-thread-subthread="c-plan"]')).not.toBeNull();
    expect(host.querySelector('[data-workflow-instance-other-threads] [data-workflow-thread-subthread="c-gone"]')).not.toBeNull();
    await click(atPass1?.querySelector('button'));
    expect(useChatStore.getState().chatThreadId).toBe('c-b1');
    expect(useChatStore.getState().chatOpen).toBe(true);
  });

  it('a run with no instance yet shows the empty tree', async () => {
    detail = makeDetail('running', { nodes: {}, cursor: null, threads: [] });
    await render();
    expect(host.querySelector('[data-workflow-instance-tree-empty]')).not.toBeNull();
  });

  it('`running`: „Stop” calls the stop route; no „Resume”; the input field is inactive', async () => {
    await render();
    expect(button('Resume')).toBeUndefined();
    expect(field().disabled).toBe(true);
    expect(button('Send')?.disabled).toBe(true);
    await click(button('Stop'));
    expect(posts).toEqual([{ path: '/api/projects/app/workflow-runs/rollout/stop', body: null }]);
    expect(toasts).toEqual([]);
  });

  it('a refused stop is a toast with the route\'s English message', async () => {
    stopAnswer = { status: 404, body: { error: { code: 'WORKFLOW_RUN_NOT_FOUND', message: 'No workflow run rollout.' } } };
    await render();
    await click(button('Stop'));
    expect(toasts.map((t) => [t.variant, t.message])).toEqual([['error', 'No workflow run rollout.']]);
  });

  it('`interrupted`: „Resume” starts the run with `{ id }`; no „Stop”', async () => {
    list = { ...list, data: [row('interrupted')] };
    detail = makeDetail('interrupted');
    await render();
    expect(button('Stop')).toBeUndefined();
    expect(field().disabled).toBe(true);
    await click(button('Resume'));
    expect(posts).toEqual([{ path: '/api/projects/app/workflow-runs', body: { id: 'rollout' } }]);
  });

  it('`waiting`: the reason and the question above the field, which is active; the answer starts the run with `{ id, answer }`', async () => {
    list = { ...list, data: [row('waiting')] };
    detail = makeDetail('waiting', {
      waiting: { at: 'waves[0]/fix[1]/builder', since: '2026-12-03T10:05:00Z', reason: 'role-question', question: 'Which table?' },
    });
    await render();
    expect(host.querySelector('[data-workflow-instance="waves[0]/fix[1]/builder"] [data-instance-waiting]')).not.toBeNull();
    // The question stands above the input field.
    const question = host.querySelector('[data-workflow-thread-waiting]')!;
    expect(question.compareDocumentPosition(field()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelector('[data-workflow-thread-waiting]')?.getAttribute('data-workflow-thread-waiting')).toBe('role-question');
    expect(host.querySelector('[data-workflow-thread-waiting-reason]')?.textContent).toContain('A role asked a question');
    expect(host.querySelector('[data-workflow-thread-waiting-question]')?.textContent).toBe('Which table?');
    expect(button('Stop')).toBeUndefined();
    expect(button('Resume')).toBeUndefined();
    expect(field().disabled).toBe(false);
    await type(field(), 'chat_thread');
    await click(button('Send'));
    expect(posts).toEqual([{ path: '/api/projects/app/workflow-runs', body: { id: 'rollout', answer: 'chat_thread' } }]);
    expect(field().value).toBe('');
  });

  it('[section:k4f5501k] „Stop”, „Resume” and the answer invalidate [workflow-run], [workflow-runs] and [workspace-workflow-runs] right after the route answers', async () => {
    const keysOf = (spy: { mock: { calls: unknown[][] } }) =>
      spy.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    const expected = [['workflow-run'], ['workflow-runs'], ['workspace-workflow-runs']];

    await render();
    let invalidate = vi.spyOn(qc, 'invalidateQueries');
    await click(button('Stop'));
    expect(keysOf(invalidate)).toEqual(expect.arrayContaining(expected));

    list = { ...list, data: [row('interrupted')] };
    detail = makeDetail('interrupted');
    await render();
    invalidate = vi.spyOn(qc, 'invalidateQueries');
    await click(button('Resume'));
    expect(keysOf(invalidate)).toEqual(expect.arrayContaining(expected));

    list = { ...list, data: [row('waiting')] };
    detail = makeDetail('waiting', {
      waiting: { at: 'waves[0]/fix[1]/builder', since: '2026-12-03T10:05:00Z', reason: 'role-question', question: 'Which table?' },
    });
    await render();
    invalidate = vi.spyOn(qc, 'invalidateQueries');
    await type(field(), 'chat_thread');
    await click(button('Send'));
    expect(keysOf(invalidate)).toEqual(expect.arrayContaining(expected));
  });

  describe('2.2.43 start queue (M66 k4f5501k „Sloty”, ewp8o2w6)', () => {
    const RUNNING_REFUSAL = {
      status: 409,
      body: { error: { code: 'WORKFLOW_RUNNING', message: 'Another workflow run is running in this repository.' } },
    };
    const keysOf = (spy: { mock: { calls: unknown[][] } }) =>
      spy.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    const expected = [['workflow-run'], ['workflow-runs'], ['workspace-workflow-runs']];

    async function clickToastAction(t: ToastRequest | undefined): Promise<void> {
      expect(t?.action?.label).toBe('Queue');
      await act(async () => {
        t!.action!.onClick();
      });
      await flush();
    }

    it('[section:k4f5501k] a `WORKFLOW_RUNNING` refusal of „Resume” is a toast with „Queue”, which repeats the request with `queue: true`', async () => {
      list = { ...list, data: [row('interrupted')] };
      detail = makeDetail('interrupted');
      startAnswers = [RUNNING_REFUSAL];
      await render();
      await click(button('Resume'));
      expect(toasts.map((t) => [t.variant, t.message, t.action?.label])).toEqual([
        ['error', 'Another workflow run is running in this repository.', 'Queue'],
      ]);
      const invalidate = vi.spyOn(qc, 'invalidateQueries');
      startAnswers = [{ status: 202, body: { data: { id: 'rollout', threadId: 'wf-1', state: 'deferred', deferred: { ahead: 1 } } } }];
      await clickToastAction(toasts[0]);
      expect(posts).toEqual([
        { path: '/api/projects/app/workflow-runs', body: { id: 'rollout' } },
        { path: '/api/projects/app/workflow-runs', body: { id: 'rollout', queue: true } },
      ]);
      expect(keysOf(invalidate)).toEqual(expect.arrayContaining(expected));
      expect(toasts).toHaveLength(1);
    });

    it('[section:k4f5501k] a `WORKFLOW_RUNNING` refusal of the answer offers „Queue” with the same answer and `queue: true`; the field clears once queued', async () => {
      list = { ...list, data: [row('waiting')] };
      detail = makeDetail('waiting', {
        waiting: { at: 'waves[0]/fix[1]/builder', since: '2026-12-03T10:05:00Z', reason: 'role-question', question: 'Which table?' },
      });
      startAnswers = [RUNNING_REFUSAL];
      await render();
      await type(field(), 'chat_thread');
      await click(button('Send'));
      expect(field().value).toBe('chat_thread');
      expect(toasts[0]?.action?.label).toBe('Queue');
      await clickToastAction(toasts[0]);
      expect(posts.map((p) => p.body)).toEqual([
        { id: 'rollout', answer: 'chat_thread' },
        { id: 'rollout', answer: 'chat_thread', queue: true },
      ]);
      expect(field().value).toBe('');
    });

    it('another refusal is a plain toast, without „Queue”', async () => {
      list = { ...list, data: [row('interrupted')] };
      detail = makeDetail('interrupted');
      startAnswers = [{ status: 409, body: { error: { code: 'WORKFLOW_RUN_DEFERRED', message: 'The run is already queued.' } } }];
      await render();
      await click(button('Resume'));
      expect(toasts.map((t) => [t.message, t.action])).toEqual([['The run is already queued.', undefined]]);
    });

    it('[section:k4f5501k] `deferred`: the panel shows „Queued” and „Cancel” in place of „Stop”, calling the stop route and invalidating the three prefixes', async () => {
      list = { ...list, data: [row('deferred', { queuePosition: { ahead: 2, kind: 'resume' } })] };
      detail = makeDetail('deferred', { queuePosition: { ahead: 2, kind: 'resume' } });
      stopAnswer = { status: 200, body: { data: { id: 'rollout', state: 'interrupted', cancelled: true } } };
      await render();
      expect(host.querySelector('[data-workflow-thread-panel]')?.getAttribute('data-workflow-thread-panel')).toBe('deferred');
      expect(host.querySelector('[data-workflow-run-state-badge]')?.textContent).toBe('Queued');
      expect(host.querySelector('[data-workflow-thread-queue]')?.textContent).toBe('Queued · 2 ahead');
      expect(button('Stop')).toBeUndefined();
      expect(button('Resume')).toBeUndefined();
      expect(field().disabled).toBe(true);
      const invalidate = vi.spyOn(qc, 'invalidateQueries');
      await click(button('Cancel'));
      expect(posts).toEqual([{ path: '/api/projects/app/workflow-runs/rollout/stop', body: null }]);
      expect(keysOf(invalidate)).toEqual(expect.arrayContaining(expected));
      expect(toasts).toEqual([]);
    });

    it('[section:5mi1wft5] a resume whose queue entry was refused shows the refusal\'s code and message', async () => {
      list = { ...list, data: [row('interrupted')] };
      detail = makeDetail('interrupted', { queueExit: { exit: 'refused', code: 'WORKFLOW_NOT_RELEASED', message: 'No release.' } });
      await render();
      expect(host.querySelector('[data-workflow-thread-queue]')?.textContent).toBe('WORKFLOW_NOT_RELEASED: No release.');
      expect(button('Resume')).toBeDefined();
    });
  });

  it('a thread no run row carries shows that there is no run on this machine', async () => {
    list = { ...list, data: [row('running', { threadId: 'other' })] };
    await render();
    expect(host.querySelector('[data-workflow-thread-panel]')?.getAttribute('data-workflow-thread-panel')).toBe('no-run');
  });
});

