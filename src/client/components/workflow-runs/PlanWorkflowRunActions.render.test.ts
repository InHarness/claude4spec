// @vitest-environment happy-dom
/**
 * 2.1.129 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”, ui-view `plan-page`) —
 * the workflow engine's fragment on the plan page: `Run workflow…` (the
 * `workflow-run-place` window with `{ input }`, `input.kind` = `plans`), the
 * badge of the plan's last run of any workflow (local or Remote Run) and
 * `Cancel` beside a Remote Run that is not final. 2.2.8 (M66 `9n0avtp1`):
 * without the subject `plans` all three are gone.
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
import { PlanWorkflowRunBadges, planWorkflowInput, useHasPlanWorkflowRuns } from './PlanWorkflowRunActions.js';
import { pickArtifactRun, runIdOrderedAt, useRunWorkflow } from './RunWorkflowAction.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN_INPUT = (path: string) => ({ kind: 'plans', projectId: 'app', path });

let host: HTMLDivElement;
let root: Root;
let list: WorkflowRunsListResponse;
let listReads: number;
/** The project's capabilities the config route answers; `undefined` = not given (present). */
let capabilities: string[] | undefined;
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
  createdAt: '2026-11-30T10:00:00.000Z',
  state,
  commitCount: 1,
  ...(threadId ? { threadId } : {}),
});

const runRow = (runId: string, state: string, outcome?: string, path = 'rollout.md'): WorkflowInputRunRow => ({
  runId,
  input: PLAN_INPUT(path),
  host: { hostId: 'h_a', id: 'a', name: 'name-a' },
  state,
  ...(outcome ? { outcome } : {}),
});

beforeEach(() => {
  list = { data: [], total: 0, runs: [], dirIgnored: false, unignoreLine: '!.claude4spec/workflow-runs/' };
  listReads = 0;
  capabilities = undefined;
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
      if (u.pathname === '/api/projects/app/config') {
        return json(200, capabilities ? { capabilities, roots: [] } : {});
      }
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

/**
 * `Run workflow…` as the plan page wires it: `useRunWorkflow` with the plan's
 * input, present only with the subject `plans` (`useHasPlanWorkflowRuns`).
 */
function RunWorkflowHarness({ planPath }: { planPath: string }) {
  const { runWorkflow } = useRunWorkflow();
  if (!useHasPlanWorkflowRuns()) return null;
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

  it('[section:k4f5501k] a local start invalidates only [workflow-runs] and [workspace-workflow-runs] right after the route answers, not the thread list', async () => {
    modalAnswer = { place: 'local', started: { id: 'rollout', threadId: 'wf-1', state: 'running' } };
    await render();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const refetch = vi.spyOn(qc, 'refetchQueries');
    await click(host.querySelector('[data-run-workflow]'));
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual([['workflow-runs'], ['workspace-workflow-runs']]);
    expect(keys).not.toContainEqual(['threads']);
    // `invalidateQueries` re-reads its own active queries through `refetchQueries`;
    // nothing else is re-read — above all not the thread list.
    const refetched = refetch.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(refetched).not.toContainEqual(['threads']);
    expect(refetched.every((k) => keys.some((i) => JSON.stringify(i) === JSON.stringify(k)))).toBe(true);
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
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
      // The list gives the Runs newest first.
      runs: [
        runRow('01jrunother', 'queued', undefined, 'other.md'),
        runRow('01jrunnew', 'finished', 'done'),
        runRow('01jrunold', 'finished', 'failed'),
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
    list = { ...list, runs: [runRow('01jrunnew', 'running')] };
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
    list = { ...list, runs: [runRow('01jrunu', 'unknown')] };
    await render();
    expect(cancelButton()).toBeNull();

    act(() => root.unmount());
    root = createRoot(host);
    list = { ...list, runs: [runRow('01jrunnew', 'running')] };
    cancelAnswer = { status: 500, body: { error: { code: 'RUN_HOST_UNREACHABLE', message: 'the runner host does not answer' } } };
    await render();
    await click(cancelButton());
    expect(toasts).toEqual([expect.objectContaining({ variant: 'error', message: 'the runner host does not answer' })]);
  });
});

describe('plan page without the subject `plans` (M66 9n0avtp1)', () => {
  it('[section:9n0avtp1] no `Run workflow…`, no badge and no `Cancel`, even with a run and a Remote Run that is not final', async () => {
    capabilities = ['pages', 'entities', 'briefs', 'patches'];
    list = {
      ...list,
      data: [wfRow('rollout', 'waiting', 'wf-1')],
      runs: [runRow('01jrunnew', 'running')],
      total: 1,
    };
    await render();
    expect(host.querySelector('[data-run-workflow]')).toBeNull();
    expect(host.querySelector('[data-plan-workflow-runs]')).toBeNull();
    expect(localBadge()).toBeNull();
    expect(remoteBadge()).toBeNull();
    expect(cancelButton()).toBeNull();
  });

  it('[section:9n0avtp1] with the subject `plans` the same plan has its action and badge', async () => {
    capabilities = ['pages', 'plans'];
    list = { ...list, runs: [runRow('01jrunnew', 'running')] };
    await render();
    expect(host.querySelector('[data-run-workflow]')).toBeTruthy();
    expect(remoteBadge()!.getAttribute('data-plan-run-id')).toBe('01jrunnew');
    expect(cancelButton()).toBeTruthy();
  });
});

describe('plan page — a queued start\'s badge (2.2.43, M66 k4f5501k, nw105qb4)', () => {
  const queuedRow = (state: 'deferred' | 'not-started', extra: Partial<WorkflowRunListRow> = {}): WorkflowRunListRow => ({
    id: 'rollout',
    workflowProject: 'wf-plans',
    input: PLAN_INPUT('rollout.md'),
    createdAt: '2026-11-30T12:00:00.000Z',
    state,
    commitCount: 0,
    ...(state === 'deferred'
      ? { queuePosition: { ahead: 2, kind: 'start' as const } }
      : { queueExit: { exit: 'refused' as const, code: 'WORKFLOW_NOT_RELEASED', message: 'No release.' } }),
    ...extra,
  });

  beforeEach(() => {
    useChatStore.setState({ chatScreen: 'list', chatTabItem: null });
  });

  it('[section:k4f5501k] a `deferred` run shows „Queued”, a `not-started` run „Not started”; neither has a local `Cancel`', async () => {
    list = { ...list, data: [queuedRow('deferred')], total: 1 };
    await render();
    expect(localBadge()!.getAttribute('data-plan-workflow-run-badge')).toBe('deferred');
    expect(localBadge()!.textContent).toBe('Queued');
    expect(localBadge()!.getAttribute('title')).toContain('Queued · 2 ahead');
    expect(cancelButton()).toBeNull();

    act(() => root.unmount());
    root = createRoot(host);
    list = { ...list, data: [queuedRow('not-started')], total: 1 };
    await render();
    expect(localBadge()!.getAttribute('data-plan-workflow-run-badge')).toBe('not-started');
    expect(localBadge()!.textContent).toBe('Not started');
    expect(localBadge()!.getAttribute('title')).toContain('WORKFLOW_NOT_RELEASED: No release.');
    expect(cancelButton()).toBeNull();
  });

  it('[section:k4f5501k] a click on the badge of a new start without a workflow thread opens its run screen in „Workflow runs” through openTabItem', async () => {
    list = { ...list, data: [queuedRow('deferred')], total: 1 };
    await render();
    await click(localBadge());
    expect(useChatStore.getState().chatScreen).toBe('tab-item');
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: 'local:app:rollout' });
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(useChatStore.getState().chatThreadId).toBeNull();
  });

  it('[section:k4f5501k] a queued resume with a workflow thread opens its thread, not the run screen', async () => {
    list = { ...list, data: [queuedRow('deferred', { threadId: 'wf-3', queuePosition: { ahead: 0, kind: 'resume' } })], total: 1 };
    await render();
    expect(localBadge()!.textContent).toContain('Queued');
    await click(localBadge());
    expect(useChatStore.getState().chatThreadId).toBe('wf-3');
    expect(useChatStore.getState().chatTabItem).toBeNull();
  });

  it('[section:k4f5501k] `Cancel` beside a queued start stays the Remote Run\'s', async () => {
    list = {
      ...list,
      data: [queuedRow('deferred')],
      runs: [runRow(ulidAt('2026-11-30T09:00:00.000Z'), 'running')],
      total: 1,
    };
    await render();
    expect(localBadge()!.textContent).toBe('Queued');
    expect(remoteBadge()).toBeNull();
    expect(cancelButton()!.textContent?.trim()).toBe('Cancel');
    await click(cancelButton());
    expect(cancels).toEqual([{ url: `/api/projects/app/runs/${ulidAt('2026-11-30T09:00:00.000Z')}/cancel`, method: 'POST' }]);
  });

  it(
    '[ac:ac-badge-ekranu-planu-przechodzi-z-queue] the badge goes from „Queued” to „Not started” by polling alone, with the list view closed',
    async () => {
      // Only the plan page's badge reads the list query: no list view is mounted.
      list = { ...list, data: [queuedRow('deferred')], total: 1 };
      await render();
      expect(localBadge()!.textContent).toBe('Queued');
      const before = listReads;

      // Refused at dequeue: no file is written and no WS event comes — nothing invalidates the query.
      list = { ...list, data: [queuedRow('not-started')], total: 1 };
      await act(async () => {
        await new Promise((r) => setTimeout(r, 3_300));
      });
      await flush();
      expect(listReads).toBeGreaterThan(before);
      expect(localBadge()!.getAttribute('data-plan-workflow-run-badge')).toBe('not-started');
      expect(localBadge()!.textContent).toBe('Not started');

      // `not-started` is terminal: the polling stops.
      const settled = listReads;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 3_300));
      });
      expect(listReads).toBe(settled);
    },
    15_000,
  );
});

/** A runId as the master mints it: a lower-case ULID whose first 10 characters encode `iso`. */
function ulidAt(iso: string): string {
  const crockford = '0123456789abcdefghjkmnpqrstvwxyz';
  let t = Date.parse(iso);
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = crockford[t % 32] + time;
    t = Math.floor(t / 32);
  }
  return `${time}0000000000000000`;
}

describe('plan page — one badge, the run with the latest start (M66 nw105qb4)', () => {
  it('[section:nw105qb4] the runId of a Remote Run encodes the moment it was ordered', () => {
    expect(runIdOrderedAt(ulidAt('2026-11-30T10:00:00.000Z'))).toBe(Date.parse('2026-11-30T10:00:00.000Z'));
    expect(runIdOrderedAt('01jrunnew')).toBeNull();
  });

  it('[ac:ac-wiersz-artefaktu-z-przebiegiem-lokaln] [ac:ac-badge-pokazuje-przebieg-artefaktu-o-n] with a local run and a Remote Run, one badge shows — the Remote Run ordered later', async () => {
    list = {
      ...list,
      data: [wfRow('rollout', 'done', 'wf-1')],
      runs: [runRow(ulidAt('2026-11-30T11:00:00.000Z'), 'running')],
      total: 1,
    };
    await render();
    expect(remoteBadge()).toBeTruthy();
    expect(localBadge()).toBeNull();
  });

  it('[ac:ac-badge-pokazuje-przebieg-artefaktu-o-n] the local run started later shows instead of the Remote Run', async () => {
    list = {
      ...list,
      data: [wfRow('rollout', 'waiting', 'wf-1')],
      runs: [runRow(ulidAt('2026-11-30T09:00:00.000Z'), 'finished', 'done')],
      total: 1,
    };
    await render();
    expect(localBadge()!.getAttribute('data-plan-workflow-run-badge')).toBe('waiting');
    expect(remoteBadge()).toBeNull();
  });

  it('[section:nw105qb4] a tie goes to the Remote Run', () => {
    const local = wfRow('rollout', 'done');
    const remote = runRow(ulidAt(local.createdAt), 'finished', 'done');
    expect(pickArtifactRun(local, remote)).toEqual({ kind: 'remote', run: remote });
  });

  it('[ac:ac-badge-wiersza-artefaktu-ktorego-najpo] [ac:ac-klikniecie-badge-a-przebiegu-lokalneg] the local run an accepted Remote Run brought shows its own state; without a workflow thread a click opens nothing', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    list = {
      ...list,
      data: [{ ...wfRow('rollout', 'done'), createdAt: '2026-11-30T10:00:05.000Z' }],
      runs: [runRow(ulidAt('2026-11-30T10:00:00.000Z'), 'finished', 'done')],
      total: 1,
    };
    await render();
    expect(remoteBadge()).toBeNull();
    expect(localBadge()!.getAttribute('data-plan-workflow-run-badge')).toBe('done');
    await click(localBadge());
    expect(assign).not.toHaveBeenCalled();
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(useChatStore.getState().chatOpen).toBe(false);
  });
});
