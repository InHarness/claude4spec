// @vitest-environment happy-dom
/**
 * 2.1.129 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”, ui-view `briefs-list`) —
 * the workflow engine's fragment on the `/briefs` list: `Run workflow…` at a
 * brief (the `workflow-run-place` window with `{ input }`, `input.kind` =
 * `briefs`), the badge of the brief's last run of any workflow (local or
 * Remote Run) and `Cancel` beside a Remote Run that is not final — in every
 * project with briefs, whichever workflow ran.
 *
 * The real `BriefsList` runs in a TanStack router (memory history); the window
 * is answered through the modal event; the fetch stub answers the briefs list,
 * the declared specs, the workflow runs list and the Run cancel route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'code-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { BriefsList } from './BriefsList.js';
import { UI_EVENTS, type ModalRequest, type ModalResult, type ToastRequest } from '../ui/events.js';
import type { WorkflowInputRunRow, WorkflowRunListRow, WorkflowRunsListResponse } from '../../shared/workflow-runs.js';
import { useChatStore } from '../state/chat.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../lib/workspace-shadows.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WF_UNIGNORE = '!.claude4spec/workflow-runs/';
const BRIEF_INPUT = (path: string) => ({ kind: 'briefs', projectId: 'code-app', path });

let host: HTMLDivElement;
let root: Root;
let capabilities: string[];
let workflowRuns: WorkflowRunsListResponse;
let workflowRunsReads: number;
let toasts: ToastRequest[];
let router: ReturnType<typeof makeRouter>;
let modals: ModalRequest[];
let modalAnswer: ModalResult<'workflow-run-place'> | null;
let cancels: { url: string; method: string | undefined; body: unknown }[];
let cancelAnswer: { status: number; body: unknown };

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);
const onModal = (e: Event) => {
  const req = (e as CustomEvent<ModalRequest>).detail;
  modals.push(req);
  if (modalAnswer) req.onSubmit(modalAnswer as never);
  else req.onCancel();
};

const runRow = (runId: string, path: string, state: string, createdAt: string, outcome?: string): WorkflowInputRunRow => ({
  runId,
  input: BRIEF_INPUT(path),
  host: { hostId: 'h_a', id: 'a', name: 'name-a' },
  state,
  ...(outcome ? { outcome } : {}),
  createdAt,
});

const wfRow = (id: string, path: string, state: WorkflowRunListRow['state'], threadId?: string): WorkflowRunListRow => ({
  id,
  workflowProject: 'wf-briefs',
  workflow: 'brief-implementation',
  input: BRIEF_INPUT(path),
  state,
  committedSteps: 1,
  totalSteps: 3,
  ...(threadId ? { threadId } : {}),
});

const withRuns = (runs: WorkflowInputRunRow[]) => {
  workflowRuns = { ...workflowRuns, runs };
};

beforeEach(() => {
  capabilities = ['code-root', 'briefs', 'code-write'];
  workflowRuns = { data: [], total: 0, runs: [], dirIgnored: false, unignoreLine: WF_UNIGNORE };
  workflowRunsReads = 0;
  useChatStore.setState({ chatThreadId: null, chatOpen: false });
  toasts = [];
  modals = [];
  modalAnswer = null;
  cancels = [];
  cancelAnswer = { status: 200, body: { data: { runId: '01jrunnew', state: 'cancelled' } } };
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  window.addEventListener(UI_EVENTS.MODAL, onModal);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === '/api/projects/code-app/config') {
        return json(200, { name: 'code', projectType: 'codebase', capabilities, roots: [] });
      }
      if (u.pathname === '/api/projects/code-app/artifacts/brief') {
        return json(200, {
          data: ['b-00.md', 'b-01.md'].map((p) => ({
            path: p,
            kind: 'brief',
            frontmatter: {
              type: 'brief',
              origin: { spec: 'spec-a', from: '2.1.102', to: '2.1.103' },
              generated_at: '2026-11-30T10:00:00.000Z',
              implemented: false,
            },
            updatedAt: null,
          })),
        });
      }
      if (u.pathname === '/api/projects/code-app/code-spec-projects') {
        return json(200, {
          data: { projects: [{ id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready' }], candidates: [] },
        });
      }
      if (u.pathname === '/api/projects/code-app/code-spec-projects/spec-a/scope') {
        return json(200, {
          data: {
            releases: ['2.1.103', '2.1.102'].map((name) => ({ name, description: null, createdAt: '2026-11-30T10:00:00.000Z' })),
            total: 2,
            hasMore: false,
            roots: [{ rootId: 'pages' }],
          },
        });
      }
      if (/^\/api\/projects\/code-app\/runs\/[^/]+\/cancel$/.test(u.pathname)) {
        cancels.push({ url: u.pathname, method: init?.method, body: init?.body });
        return json(cancelAnswer.status, cancelAnswer.body);
      }
      if (u.pathname === '/api/projects/code-app/workflow-runs' && init?.method !== 'POST') {
        workflowRunsReads += 1;
        return json(200, workflowRuns);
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

function makeRouter() {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const view = createRoute({ getParentRoute: () => rootRoute, path: '/briefs', component: BriefsList });
  return createRouter({
    routeTree: rootRoute.addChildren([view]),
    history: createMemoryHistory({ initialEntries: ['/briefs'] }),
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

async function rerenderView(): Promise<void> {
  act(() => root.unmount());
  root = createRoot(host);
  await renderView();
}

const fragment = (path: string) => host.querySelector(`[data-brief-workflow-runs="${path}"]`) as HTMLElement | null;
const cancelButton = (path: string) =>
  fragment(path)?.querySelector('[data-brief-run-cancel] button') as HTMLButtonElement | null | undefined;
const runWorkflowButton = (path: string) =>
  fragment(path)?.querySelector('[data-brief-run-workflow-action] button') as HTMLButtonElement | null | undefined;
const localBadge = (path: string) => fragment(path)?.querySelector('[data-brief-workflow-run-badge]') as HTMLButtonElement | null;

async function click(el: HTMLElement | undefined | null): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    el!.click();
  });
  await flush();
}

describe('/briefs — `Run workflow…` (M66 k4f5501k)', () => {
  it('[ac:ac-lista-briefow-ma-przy-briefie-akcje-r] each brief has `Run workflow…`, which opens `workflow-run-place` with `{ input }` of kind `briefs`', async () => {
    await renderView();
    expect(runWorkflowButton('b-00.md')?.textContent?.trim()).toBe('Run workflow…');
    expect(runWorkflowButton('b-01.md')).toBeTruthy();
    await click(runWorkflowButton('b-01.md'));
    expect(modals.map((m) => [m.kind, m.props])).toEqual([['workflow-run-place', { input: BRIEF_INPUT('b-01.md') }]]);
    expect(router.state.location.pathname).toBe('/briefs');
  });

  it('[section:k4f5501k] `Run workflow…` stands without `code-write` too — it does not depend on which workflow runs', async () => {
    capabilities = ['code-root', 'briefs'];
    await renderView();
    expect(runWorkflowButton('b-00.md')).toBeTruthy();
  });

  it('[section:k4f5501k] after a local start in the window the agent panel opens the run\'s workflow thread and the list re-reads', async () => {
    modalAnswer = { place: 'local', started: { id: 'b-00', threadId: 'wf-1', state: 'running' } };
    await renderView();
    const readsBefore = workflowRunsReads;
    await click(runWorkflowButton('b-00.md'));
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(workflowRunsReads).toBeGreaterThan(readsBefore);
    expect(toasts).toEqual([]);
  });

  it('[ac:ac-toast-po-zleceniu-remote-runu-pokazuj] [ac:ac-akcja-view-toastu-po-zleceniu-remote] a Remote Run ordered in the window: a toast with its short runId and `View` to its page; no thread opens', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    modalAnswer = { place: 'run', run: { runId: '01jrun0000000000000000000a', host: { id: 'a', name: 'name-a' } } };
    await renderView();
    await click(runWorkflowButton('b-00.md'));
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(toasts.map((t) => [t.variant, t.message, t.action?.label])).toEqual([
      ['success', `Remote run ${shortRunId('01jrun0000000000000000000a')} started on name-a`, 'View'],
    ]);
    toasts[0]!.action!.onClick();
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrun0000000000000000000a'));
  });

  it('[ac:ac-toast-po-zleceniu-niepotwierdzonym-mo] an unconfirmed order says the host did not confirm it; its `View` still leads to the Run page', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    modalAnswer = {
      place: 'run',
      run: { runId: '01jrun0000000000000000000a', host: { id: 'a', name: 'name-a' }, unconfirmed: true },
    };
    await renderView();
    await click(runWorkflowButton('b-00.md'));
    expect(toasts.map((t) => t.message)).toEqual(['Remote run 0000000a sent to name-a, but the host did not confirm it']);
    expect(toasts[0]!.action?.label).toBe('View');
    toasts[0]!.action!.onClick();
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrun0000000000000000000a'));
  });

  it('[section:k4f5501k] a window closed without a start changes nothing', async () => {
    await renderView();
    await click(runWorkflowButton('b-00.md'));
    expect(modals).toHaveLength(1);
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(toasts).toEqual([]);
  });
});

describe('/briefs — the badge of the brief\'s last run and `Cancel` (M66 k4f5501k)', () => {
  it('[ac:ac-lista-briefow-pokazuje-przy-briefie-b] the badge shows the state of the brief\'s last run of any workflow, of this project', async () => {
    workflowRuns = {
      ...workflowRuns,
      data: [
        wfRow('b-01', 'b-01.md', 'done', 'wf-old'),
        { ...wfRow('b-01-2', 'b-01.md', 'waiting', 'wf-new'), workflowProject: 'other-wf', workflow: 'other' },
        // the same path in another project is not this brief
        { ...wfRow('b-00-x', 'b-00.md', 'running'), input: { kind: 'briefs', projectId: 'other', path: 'b-00.md' } },
      ],
      total: 3,
    };
    await renderView();
    expect(localBadge('b-00.md')).toBeNull();
    const badge = localBadge('b-01.md')!;
    expect(badge.getAttribute('data-brief-workflow-run-badge')).toBe('waiting');
    expect(badge.getAttribute('data-brief-workflow-run-id')).toBe('b-01-2');
    expect(badge.textContent).toContain('1/3');
  });

  it('[section:k4f5501k] a run file of an older shape (input kind `brief`) is still this brief\'s run; a `done` run keeps its badge', async () => {
    workflowRuns = { ...workflowRuns, data: [{ ...wfRow('b-01', 'b-01.md', 'done'), input: { kind: 'brief', projectId: 'code-app', path: 'b-01.md' } }], total: 1 };
    await renderView();
    expect(localBadge('b-01.md')!.getAttribute('data-brief-workflow-run-badge')).toBe('done');
  });

  it('[section:k4f5501k] a click on the badge opens the run\'s workflow thread when this machine has one', async () => {
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'running', 'wf-7')], total: 1 };
    await renderView();
    await click(localBadge('b-01.md'));
    expect(useChatStore.getState().chatThreadId).toBe('wf-7');
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(router.state.location.pathname).toBe('/briefs');
  });

  it('[ac:ac-lista-briefow-pokazuje-przy-briefie-b] the Remote Run badge shows the state of the brief\'s newest Remote Run', async () => {
    withRuns([
      runRow('01jrunold', 'b-01.md', 'finished', '2026-11-30T09:00:00Z', 'failed'),
      runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z'),
      runRow('01jrunother', 'b-99.md', 'queued', '2026-11-30T11:00:00Z'),
    ]);
    await renderView();
    expect(fragment('b-00.md')!.querySelector('[data-brief-run-badge]')).toBeNull();
    const badge = fragment('b-01.md')!.querySelector('[data-brief-run-badge]') as HTMLElement;
    expect(badge.getAttribute('data-brief-run-badge')).toBe('running');
    expect(badge.getAttribute('data-brief-run-id')).toBe('01jrunnew');
    expect(badge.textContent).toBe('Run running');
  });

  it('[ac:ac-klikniecie-badge-remote-runu-bez-watk-2] a click on the Remote Run badge with no workflow thread on this machine opens the page of this Remote Run', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    withRuns([runRow('01jrunnew', 'b-01.md', 'finished', '2026-11-30T10:00:00Z', 'done')]);
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'done')], total: 1 };
    await renderView();
    await click(fragment('b-01.md')!.querySelector('[data-brief-run-badge]') as HTMLElement);
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrunnew'));
    expect(useChatStore.getState().chatThreadId).toBeNull();
  });

  it('[section:k4f5501k] a click on the Remote Run badge with a workflow thread on this machine opens the thread', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    withRuns([runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z')]);
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'running', 'wf-9')], total: 1 };
    await renderView();
    await click(fragment('b-01.md')!.querySelector('[data-brief-run-badge]') as HTMLElement);
    expect(assign).not.toHaveBeenCalled();
    expect(useChatStore.getState().chatThreadId).toBe('wf-9');
  });

  it('[ac:ac-lista-briefow-ma-przy-briefie-akcje-c] a Remote Run in a state that is not final shows `Cancel`; a finished one and one in the unknown state do not', async () => {
    withRuns([
      runRow('01jrunb0', 'b-00.md', 'finished', '2026-11-30T10:00:00Z', 'done'),
      runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z'),
    ]);
    await renderView();
    expect(cancelButton('b-00.md')).toBeFalsy();
    expect(cancelButton('b-01.md')?.textContent?.trim()).toBe('Cancel');

    withRuns([runRow('01jrunb1', 'b-01.md', 'unknown', '2026-11-30T10:00:00Z')]);
    await rerenderView();
    expect(cancelButton('b-01.md')).toBeFalsy();
  });

  it('[ac:ac-lista-briefow-ma-przy-briefie-akcje-c] `Cancel` posts to `POST /api/runs/:runId/cancel` and re-reads the workflow runs list', async () => {
    withRuns([runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z')]);
    await renderView();
    const readsBefore = workflowRunsReads;
    await click(cancelButton('b-01.md'));
    expect(cancels).toEqual([{ url: '/api/projects/code-app/runs/01jrunnew/cancel', method: 'POST', body: undefined }]);
    expect(workflowRunsReads).toBeGreaterThan(readsBefore);
    expect(toasts).toEqual([]);
  });

  it('[section:k4f5501k] a refused `Cancel` is a toast with the route\'s English message', async () => {
    withRuns([runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z')]);
    cancelAnswer = { status: 500, body: { error: { code: 'RUN_HOST_UNREACHABLE', message: 'the runner host does not answer' } } };
    await renderView();
    await click(cancelButton('b-01.md'));
    expect(cancels).toHaveLength(1);
    expect(toasts).toEqual([expect.objectContaining({ variant: 'error', message: 'the runner host does not answer' })]);
  });
});
