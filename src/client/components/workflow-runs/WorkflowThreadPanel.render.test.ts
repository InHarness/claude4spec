// @vitest-environment happy-dom
/**
 * 2.1.114 (M66 L5 `k4f5501k` „Sloty”) — M66's contributions to the `Overlay
 * czatu` slot for a thread of kind `workflow`: the panel body (the step tree
 * with state, round and commit SHA; the run's sub-threads as clickable items at
 * their step and part; the `waiting` question above an input field active only
 * at `waiting`; „Resume” at `interrupted`; „Stop” at `running`) and the
 * decoration of the thread's row (workflow, input, state).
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
import { WorkflowThreadPanel, WorkflowThreadRowDecoration } from './WorkflowThreadPanel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let list: WorkflowRunsListResponse;
let detail: WorkflowRunDetail;
let posts: Array<{ path: string; body: unknown }>;
let stopAnswer: { status: number; body: unknown };
let toasts: ToastRequest[];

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
  workflow: 'plan-execution',
  input: { kind: 'plan', projectId: 'app', path: 'rollout.md' },
  state,
  committedSteps: 1,
  totalSteps: 2,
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
    workflow: 'plan-execution',
    input: { kind: 'plan', projectId: 'app', path: 'rollout.md' },
    createdAt: '2026-12-03T10:00:00Z',
    createdBy: 'me',
    baseSha: 'aaaaaaaaaaaa',
    settings: {},
    done: state === 'done',
    reviewRound: 0,
    steps: [
      {
        id: 'w1',
        title: 'Wave one',
        fields: {},
        steps: [
          {
            id: 'u1',
            title: 'Data',
            fields: {},
            parts: [{ id: 'p1', status: 'done', fields: {} }],
            status: 'committed',
            round: 1,
            baseSha: 'aaaaaaaaaaaa',
            result: null,
            findings: [],
            commitSha: 'bbbbbbbbbbbbbbbb',
          },
          {
            id: 'u2',
            fields: {},
            status: 'writing',
            round: 2,
            baseSha: 'bbbbbbbbbbbb',
            result: null,
            findings: [],
            commitSha: null,
          },
        ],
      },
    ],
    waiting: null,
    decisions: [],
    state,
    threadId: 'wf-1',
    threads: [
      { threadId: 'c-plan', title: 'Planner', role: 'planner', createdAt: '2026-12-03T10:00:00Z' },
      { threadId: 'c-u1', title: 'Verify u1', role: 'verifier', stepId: 'u1', createdAt: '2026-12-03T10:01:00Z' },
      { threadId: 'c-p1', title: 'Build p1', role: 'builder', stepId: 'u1', partId: 'p1', createdAt: '2026-12-03T10:02:00Z' },
    ],
    ...over,
  } as WorkflowRunDetail;
}

beforeEach(() => {
  list = { data: [row('running')], total: 1, runs: [], dirIgnored: false, unignoreLine: '!.claude4spec/workflow-runs/' };
  detail = makeDetail('running');
  posts = [];
  stopAnswer = { status: 200, body: { data: { id: 'rollout', state: 'interrupted' } } };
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

async function render(component: FC<{ thread: ChatThread }> = WorkflowThreadPanel) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
  it('is the contribution of the `workflow` kind to both points of the shell', () => {
    const c = threadKindContribution('workflow');
    expect(c?.PanelBody).toBe(WorkflowThreadPanel);
    expect(c?.RowDecoration).toBe(WorkflowThreadRowDecoration);
  });

  it('shows the tree group → step → part with status, round and the commit SHA of the run found by the thread', async () => {
    await render();
    const panel = host.querySelector('[data-workflow-thread-panel]');
    expect(panel?.getAttribute('data-workflow-thread-panel')).toBe('running');
    expect(panel?.getAttribute('data-workflow-run-id')).toBe('rollout');
    expect(host.querySelector('[data-workflow-thread-group="w1"]')?.textContent).toContain('Wave one');
    const u1 = host.querySelector('[data-workflow-thread-step="u1"]')!;
    expect(u1.getAttribute('data-status')).toBe('committed');
    expect(u1.querySelector('[data-step-round]')?.textContent).toBe('round 1');
    expect(u1.querySelector('[data-step-commit]')?.textContent).toBe('bbbbbbb');
    expect(u1.querySelector('[data-workflow-thread-part="p1"]')?.getAttribute('data-status')).toBe('done');
    const u2 = host.querySelector('[data-workflow-thread-step="u2"]')!;
    expect(u2.getAttribute('data-status')).toBe('writing');
    expect(u2.querySelector('[data-step-commit]')).toBeNull();
  });

  it('lists the sub-threads at their step and part; a click opens one in the overlay', async () => {
    await render();
    const u1 = host.querySelector('[data-workflow-thread-step="u1"]')!;
    const atPart = u1.querySelector('[data-workflow-thread-part="p1"] [data-workflow-thread-subthread]');
    expect(atPart?.getAttribute('data-workflow-thread-subthread')).toBe('c-p1');
    const atStep = u1.querySelector('[data-workflow-thread-subthread="c-u1"]');
    expect(atStep).not.toBeNull();
    expect(atStep!.closest('[data-workflow-thread-part]')).toBeNull();
    // A sub-thread without a step stands below the tree.
    expect(host.querySelector('[data-workflow-thread-other-threads] [data-workflow-thread-subthread="c-plan"]')).not.toBeNull();
    await click(atPart?.querySelector('button'));
    expect(useChatStore.getState().chatThreadId).toBe('c-p1');
    expect(useChatStore.getState().chatOpen).toBe(true);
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
      waiting: { at: { step: 'u2' }, since: '2026-12-03T10:05:00Z', reason: 'role-question', question: 'Which table?' },
    });
    await render();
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

  it('a thread no run row carries shows that there is no run on this machine', async () => {
    list = { ...list, data: [row('running', { threadId: 'other' })] };
    await render();
    expect(host.querySelector('[data-workflow-thread-panel]')?.getAttribute('data-workflow-thread-panel')).toBe('no-run');
  });
});

describe('the workflow thread row decoration (M66 k4f5501k, 2.1.114)', () => {
  it('shows the workflow, the input and the run state next to the title', async () => {
    list = { ...list, data: [row('waiting')] };
    await render(WorkflowThreadRowDecoration);
    const deco = host.querySelector('[data-workflow-thread-row]')!;
    expect(deco.getAttribute('data-state')).toBe('waiting');
    expect(deco.querySelector('[data-workflow-thread-row-workflow]')?.textContent).toBe('plan-execution');
    expect(deco.querySelector('[data-workflow-thread-row-input]')?.textContent).toBe('plan rollout.md');
    expect(deco.querySelector('[data-workflow-thread-row-state]')?.textContent).toBe('waiting');
  });

  it('renders nothing for a thread whose run is not in the list', async () => {
    list = { ...list, data: [] };
    await render(WorkflowThreadRowDecoration);
    expect(host.querySelector('[data-workflow-thread-row]')).toBeNull();
  });
});
