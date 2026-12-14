// @vitest-environment happy-dom
/**
 * 2.1.129 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”, ui-view `plan-page`) —
 * the workflow engine's fragment on the plan page: `Run workflow…` (the
 * `workflow-run-place` window with `{ input }`, `input.kind` = `plans`), the
 * badge of the plan's last run of any workflow (local or Remote Run) and
 * `Cancel` beside a Remote Run that is not final.
 *
 * The real `PlanWorkflowRunBadges` and `useRunWorkflow` run; the window is
 * answered through the modal event; the fetch stub answers the workflow runs
 * list and the Run cancel route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UI_EVENTS, type ModalRequest, type ModalResult, type ToastRequest } from '../../ui/events.js';
import type { WorkflowInputRunRow, WorkflowRunListRow, WorkflowRunsListResponse } from '../../../shared/workflow-runs.js';
import { useChatStore } from '../../state/chat.js';
import { workspaceNavigation, workspaceRunHref } from '../../lib/workspace-shadows.js';
import { PlanWorkflowRunBadges, planWorkflowInput } from './PlanWorkflowRunActions.js';
import { useRunWorkflow } from './RunWorkflowAction.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN_INPUT = (path: string) => ({ kind: 'plans', projectId: 'app', path });

let host: HTMLDivElement;
let root: Root;
let list: WorkflowRunsListResponse;
let listReads: number;
let modals: ModalRequest[];
let modalAnswer: ModalResult<'workflow-run-place'> | null;
let toasts: ToastRequest[];
let cancels: { url: string; method: string | undefined }[];
let cancelAnswer: { status: number; body: unknown };
let qc: QueryClient;

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);
const onModal = (e: Event) => {
  const req = (e as CustomEvent<ModalRequest>).detail;
  modals.push(req);
  if (modalAnswer) req.onSubmit(modalAnswer as never);
  else req.onCancel();
};

const wfRow = (id: string, state: WorkflowRunListRow['state'], threadId?: string, path = 'rollout.md'): WorkflowRunListRow => ({
  id,
  workflowProject: 'wf-plans',
  input: PLAN_INPUT(path),
  state,
  commitCount: 1,
  ...(threadId ? { threadId } : {}),
});

const runRow = (runId: string, state: string, createdAt: string, outcome?: string, path = 'rollout.md'): WorkflowInputRunRow => ({
  runId,
  input: PLAN_INPUT(path),
  host: { hostId: 'h_a', id: 'a', name: 'name-a' },
  state,
  ...(outcome ? { outcome } : {}),
  createdAt,
});

beforeEach(() => {
  list = { data: [], total: 0, runs: [], dirIgnored: false, unignoreLine: '!.claude4spec/workflow-runs/' };
  listReads = 0;
  modals = [];
  modalAnswer = null;
  toasts = [];
  cancels = [];
  cancelAnswer = { status: 200, body: { data: { runId: '01jrunnew', state: 'cancelled' } } };
  useChatStore.setState({ chatThreadId: null, chatOpen: false });
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  window.addEventListener(UI_EVENTS.MODAL, onModal);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (/^\/api\/projects\/app\/runs\/[^/]+\/cancel$/.test(u.pathname)) {
        cancels.push({ url: u.pathname, method: init?.method });
        return json(cancelAnswer.status, cancelAnswer.body);
      }
      if (u.pathname === '/api/projects/app/workflow-runs' && init?.method !== 'POST') {
        listReads += 1;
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

/** `Run workflow…` as the plan page wires it: `useRunWorkflow` with the plan's input. */
function RunWorkflowHarness({ planPath }: { planPath: string }) {
  const { runWorkflow } = useRunWorkflow();
  return createElement(
    'button',
    { type: 'button', 'data-run-workflow': true, onClick: () => void runWorkflow(planWorkflowInput(planPath)) },
    'Run workflow…',
  );
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(): Promise<void> {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(PlanWorkflowRunBadges, { planPath: 'rollout.md' }),
        createElement(RunWorkflowHarness, { planPath: 'rollout.md' }),
      ),
    );
  });
  await flush();
}

async function click(el: Element | null | undefined): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

const localBadge = () => host.querySelector('[data-plan-workflow-run-badge]') as HTMLButtonElement | null;
const remoteBadge = () => host.querySelector('[data-plan-run-badge]') as HTMLButtonElement | null;
const cancelButton = () => host.querySelector('[data-plan-run-cancel] button') as HTMLButtonElement | null;

describe('plan page — `Run workflow…` (M66 k4f5501k)', () => {
  it('[ac:ac-ekran-planu-ma-akcje-run-workflow-kto] `Run workflow…` opens `workflow-run-place` with `{ input }` of kind `plans`; a local start opens the run\'s workflow thread', async () => {
    modalAnswer = { place: 'local', started: { id: 'rollout', threadId: 'wf-1', state: 'running' } };
    await render();
    await click(host.querySelector('[data-run-workflow]'));
    expect(modals.map((m) => [m.kind, m.props])).toEqual([['workflow-run-place', { input: PLAN_INPUT('rollout.md') }]]);
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
    expect(useChatStore.getState().chatOpen).toBe(true);
  });

  it('[section:k4f5501k] a local start invalidates [workflow-runs] and [workspace-workflow-runs] right after the route answers', async () => {
    modalAnswer = { place: 'local', started: { id: 'rollout', threadId: 'wf-1', state: 'running' } };
    await render();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await click(host.querySelector('[data-run-workflow]'));
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([['workflow-runs'], ['workspace-workflow-runs']]));
  });
});

describe('plan page — the badge of the plan\'s last run and `Cancel` (M66 k4f5501k)', () => {
  it('[section:k4f5501k] a plan with no run has no badge and no `Cancel`', async () => {
    await render();
    expect(host.querySelector('[data-plan-workflow-runs]')).toBeNull();
  });

  it('[ac:ac-ekran-planu-pokazuje-badge-stanu-osta] the badge shows the state of the plan\'s last run of any workflow; a `done` run keeps its badge', async () => {
    list = {
      ...list,
      data: [
        wfRow('rollout', 'done', 'wf-old'),
        { ...wfRow('rollout-2', 'done', 'wf-new'), workflowProject: 'other-wf' },
        wfRow('other', 'running', undefined, 'other.md'),
        // the same path in another project is not this plan
        { ...wfRow('rollout-x', 'waiting'), input: { kind: 'plans', projectId: 'elsewhere', path: 'rollout.md' } },
      ],
      total: 4,
    };
    await render();
    expect(localBadge()!.getAttribute('data-plan-workflow-run-badge')).toBe('done');
    expect(localBadge()!.getAttribute('data-plan-workflow-run-id')).toBe('rollout-2');
    expect(localBadge()!.textContent).toContain('1 commit');
    expect(localBadge()!.getAttribute('title')).toContain('(other-wf): 1 commit');
  });

  it('[section:k4f5501k] a run file of an older shape (input kind `plan`) is still this plan\'s run; a click opens its workflow thread', async () => {
    list = { ...list, data: [{ ...wfRow('rollout', 'running', 'wf-7'), input: { kind: 'plan', projectId: 'app', path: 'rollout.md' } }], total: 1 };
    await render();
    await click(localBadge());
    expect(useChatStore.getState().chatThreadId).toBe('wf-7');
  });

  it('[ac:ac-ekran-planu-pokazuje-badge-stanu-osta] [ac:ac-klikniecie-badge-remote-runu-bez-watk-2] the Remote Run badge shows the plan\'s newest Remote Run; without a workflow thread a click opens its page', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    list = {
      ...list,
      runs: [
        runRow('01jrunold', 'finished', '2026-11-30T09:00:00Z', 'failed'),
        runRow('01jrunnew', 'finished', '2026-11-30T10:00:00Z', 'done'),
        runRow('01jrunother', 'queued', '2026-11-30T11:00:00Z', undefined, 'other.md'),
      ],
    };
    await render();
    expect(remoteBadge()!.getAttribute('data-plan-run-id')).toBe('01jrunnew');
    expect(remoteBadge()!.textContent).toBe('Run finished · done');
    expect(cancelButton()).toBeNull();
    await click(remoteBadge());
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrunnew'));
  });

  it('[ac:ac-ekran-planu-ma-akcje-cancel-gdy-remot] a Remote Run that is not final has `Cancel`, which posts the cancel route and re-reads the list', async () => {
    list = { ...list, runs: [runRow('01jrunnew', 'running', '2026-11-30T10:00:00Z')] };
    await render();
    expect(cancelButton()!.textContent?.trim()).toBe('Cancel');
    const before = listReads;
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await click(cancelButton());
    expect(cancels).toEqual([{ url: '/api/projects/app/runs/01jrunnew/cancel', method: 'POST' }]);
    expect(listReads).toBeGreaterThan(before);
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([['workflow-runs'], ['workspace-workflow-runs']]));
    expect(toasts).toEqual([]);
  });

  it('[section:k4f5501k] a Remote Run in the unknown state has no `Cancel`; a refused `Cancel` is a toast with the route\'s message', async () => {
    list = { ...list, runs: [runRow('01jrunu', 'unknown', '2026-11-30T10:00:00Z')] };
    await render();
    expect(cancelButton()).toBeNull();

    act(() => root.unmount());
    root = createRoot(host);
    list = { ...list, runs: [runRow('01jrunnew', 'running', '2026-11-30T10:00:00Z')] };
    cancelAnswer = { status: 500, body: { error: { code: 'RUN_HOST_UNREACHABLE', message: 'the runner host does not answer' } } };
    await render();
    await click(cancelButton());
    expect(toasts).toEqual([expect.objectContaining({ variant: 'error', message: 'the runner host does not answer' })]);
  });
});
