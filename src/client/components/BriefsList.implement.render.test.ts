// @vitest-environment happy-dom
/**
 * 2.1.121 (M65 L5 `4e4yjrq8` „Wkład w cudze ekrany”, ui-view `briefs-list`) —
 * M65's fragment on the `/briefs` list of a codebase project: the `Implement`
 * action at a brief, the badges of its implementation (the brief's last
 * `brief-implementation` run and its newest Remote Run) and `Cancel` beside a
 * Run that is not final — only where the project has `code-write`.
 *
 * `Implement` starts the workflow `brief-implementation` with the input
 * `{ kind: 'brief', projectId: <this project>, path: <brief> }` through the
 * engine's place window (`workflow-run-place`); a local start goes to `POST
 * /api/workflow-runs` and opens the run's workflow thread in the agent panel.
 *
 * The real `BriefsList` runs in a TanStack router (memory history); the fetch
 * stub answers the project config, the briefs list, the declared specs, the
 * runner hosts, the workflow runs list, `POST /workflow-runs` and the Run
 * cancel route.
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
import type { RunnerHostResponse, RunnerHostStatus } from '../../shared/runner-hosts.js';
import type { WorkflowInputRunRow, WorkflowRunListRow, WorkflowRunsListResponse } from '../../shared/workflow-runs.js';
import { useChatStore } from '../state/chat.js';
import { shortRunId, workspaceNavigation, workspaceRunHref } from '../lib/workspace-shadows.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WF_UNIGNORE = '!.claude4spec/workflow-runs/';
const BRIEF_INPUT = (path: string) => ({ kind: 'brief', projectId: 'code-app', path });
const startBody = (path: string, extra: Record<string, unknown> = {}) => ({
  workflowProject: 'brief-implementation',
  input: BRIEF_INPUT(path),
  ...extra,
});

let host: HTMLDivElement;
let root: Root;
let capabilities: string[];
let posts: unknown[];
let postAnswer: { status: number; body: unknown };
let workflowRuns: WorkflowRunsListResponse;
let workflowRunsReads: number;
let toasts: ToastRequest[];
let router: ReturnType<typeof makeRouter>;
let runnerHosts: RunnerHostResponse[] | null;
let hostReads: number;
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

const runnerHost = (id: string, status: RunnerHostStatus): RunnerHostResponse => ({
  id,
  url: `http://${id}.example:7420`,
  label: null,
  token: { isSet: true, last4: 'abcd' },
  binding: { hostId: `h_${id}`, hostName: `name-${id}`, runnerVersion: '1.0.0', startedAt: '2026-11-30T10:00:00Z' },
  status,
  statusSince: '2026-11-30T10:00:00Z',
  lastEventAt: null,
  lastError: null,
  restartedAt: null,
});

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
  workflowProject: 'brief-implementation',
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
  posts = [];
  postAnswer = { status: 202, body: { data: { id: 'b-00', threadId: 'wf-1', state: 'running' } } };
  workflowRuns = { data: [], total: 0, runs: [], dirIgnored: false, unignoreLine: WF_UNIGNORE };
  workflowRunsReads = 0;
  useChatStore.setState({ chatThreadId: null, chatOpen: false });
  toasts = [];
  runnerHosts = null;
  hostReads = 0;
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
      if (u.pathname === '/api/workspace/runner-hosts') {
        hostReads += 1;
        if (runnerHosts === null) return json(500, { error: { code: 'INTERNAL', message: 'no hosts' } });
        return json(200, { data: runnerHosts, total: runnerHosts.length });
      }
      if (/^\/api\/projects\/code-app\/runs\/[^/]+\/cancel$/.test(u.pathname)) {
        cancels.push({ url: u.pathname, method: init?.method, body: init?.body });
        return json(cancelAnswer.status, cancelAnswer.body);
      }
      if (u.pathname === '/api/projects/code-app/workflow-runs') {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return json(postAnswer.status, postAnswer.body);
        }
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

const fragment = (path: string) => host.querySelector(`[data-brief-implement="${path}"]`) as HTMLElement | null;
const cancelButton = (path: string) =>
  fragment(path)?.querySelector('[data-brief-run-cancel] button') as HTMLButtonElement | null | undefined;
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

describe('/briefs — M65 `Implement` and the implementation badge (4e4yjrq8)', () => {
  it('[ac:ac-akcja-implement-w-zakladce-briefs-sta] [ac:ac-lista-briefow-projektu-z-mozliwoscia] with code-write each brief of /briefs has `Implement`; it starts `brief-implementation` with `{ projectId: <this project>, path }`', async () => {
    await renderView();
    expect(host.textContent).toContain('b-00.md');
    expect(implementButton('b-00.md')).toBeTruthy();
    expect(implementButton('b-01.md')).toBeTruthy();

    await click(implementButton('b-00.md'));
    expect(posts).toEqual([startBody('b-00.md')]);
    expect(router.state.location.pathname).toBe('/briefs');
    expect(toasts).toEqual([]);
  });

  it('[ac:ac-po-starcie-lokalnym-z-akcji-implement] after a local start the agent panel opens the run\'s workflow thread', async () => {
    await renderView();
    await click(implementButton('b-00.md'));
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
    expect(useChatStore.getState().chatOpen).toBe(true);
  });

  it('[section:4e4yjrq8] when the brief\'s last run is `done`, `Implement` asks for a new run', async () => {
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'done')], total: 1 };
    await renderView();
    await click(implementButton('b-01.md'));
    expect(posts).toEqual([startBody('b-01.md', { new: true })]);
  });

  it('[ac:ac-badge-briefu-pokazuje-stan-przebiegu] the badge shows the state of the brief\'s last `brief-implementation` run of this project', async () => {
    workflowRuns = {
      ...workflowRuns,
      data: [
        wfRow('b-01', 'b-01.md', 'done', 'wf-old'),
        wfRow('b-01-2', 'b-01.md', 'waiting', 'wf-new'),
        { ...wfRow('b-00', 'b-00.md', 'running'), workflow: 'plan-execution' },
        // the same path in another project is not this brief
        { ...wfRow('b-00-x', 'b-00.md', 'running'), input: { kind: 'brief', projectId: 'other', path: 'b-00.md' } },
      ],
      total: 4,
    };
    await renderView();
    expect(fragment('b-00.md')!.querySelector('[data-brief-implementation-badge]')).toBeNull();
    const badge = fragment('b-01.md')!.querySelector('[data-brief-implementation-badge]') as HTMLButtonElement;
    expect(badge.getAttribute('data-brief-implementation-badge')).toBe('waiting');
    expect(badge.getAttribute('data-brief-workflow-run-id')).toBe('b-01-2');
    expect(badge.textContent).toContain('1/3');
  });

  it('[ac:ac-badge-briefu-ktorego-przebieg-impleme] the badge of a brief whose run is `done` stays with the state `done`', async () => {
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'done', 'wf-1')], total: 1 };
    await renderView();
    const badge = fragment('b-01.md')!.querySelector('[data-brief-implementation-badge]') as HTMLButtonElement;
    expect(badge.getAttribute('data-brief-implementation-badge')).toBe('done');
  });

  it('[ac:ac-klikniecie-badge-a-briefu-otwiera-wat] a click on the badge opens the run\'s workflow thread in the agent panel', async () => {
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'running', 'wf-7')], total: 1 };
    await renderView();
    await click(fragment('b-01.md')!.querySelector('[data-brief-implementation-badge]') as HTMLButtonElement);
    expect(useChatStore.getState().chatThreadId).toBe('wf-7');
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(router.state.location.pathname).toBe('/briefs');
    expect(posts).toEqual([]);
  });

  it('[ac:ac-klikniecie-badge-a-briefu-ktorego-prz] a click on the badge of a run with no workflow thread on this machine opens no thread', async () => {
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'done')], total: 1 };
    await renderView();
    await click(fragment('b-01.md')!.querySelector('[data-brief-implementation-badge]') as HTMLButtonElement);
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(useChatStore.getState().chatOpen).toBe(false);
    expect(router.state.location.pathname).toBe('/briefs');
    expect(posts).toEqual([]);
  });

  it('[section:4e4yjrq8] a refused start is a toast with the route\'s English message, and the list stays', async () => {
    postAnswer = {
      status: 409,
      body: { error: { code: 'WORKFLOW_RUNNING', message: 'a workflow loop is already running on this working tree' } },
    };
    await renderView();
    await click(implementButton('b-00.md'));
    expect(posts).toHaveLength(1);
    expect(toasts).toEqual([
      expect.objectContaining({ variant: 'error', message: 'a workflow loop is already running on this working tree' }),
    ]);
    expect(router.state.location.pathname).toBe('/briefs');
    expect(useChatStore.getState().chatThreadId).toBeNull();
  });

  it('[section:4e4yjrq8] while git ignores the workflow runs directory `Implement` is blocked and names the line to add', async () => {
    workflowRuns = { ...workflowRuns, dirIgnored: true };
    await renderView();
    const button = implementButton('b-00.md')!;
    expect(button.disabled).toBe(true);
    expect(button.title).toContain(WF_UNIGNORE);
    await click(button);
    expect(posts).toEqual([]);
  });

  it('[ac:ac-lista-briefow-projektu-bez-mozliwosci] without code-write there is no `Implement`, no badge and no read of the workflow runs list', async () => {
    capabilities = ['code-root', 'briefs'];
    await renderView();
    expect(host.textContent).toContain('b-00.md');
    expect(fragment('b-00.md')).toBeNull();
    expect(workflowRunsReads).toBe(0);
  });
});

describe('/briefs — M65 place of the implementation, the Run badge and `Cancel` (4e4yjrq8)', () => {
  it('[ac:ac-bez-hosta-runnera-o-statusie-connecte] without a runner host whose status is `connected`, `Implement` starts locally with no `workflow-run-place` window', async () => {
    runnerHosts = [runnerHost('a', 'unreachable'), runnerHost('b', 'token-rejected')];
    await renderView();
    await click(implementButton('b-00.md'));
    expect(hostReads).toBeGreaterThan(0);
    expect(modals).toEqual([]);
    expect(posts).toEqual([startBody('b-00.md')]);
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
  });

  it('[ac:ac-przy-co-najmniej-jednym-hoscie-runner] with at least one connected host, `Implement` opens `workflow-run-place` with `{ workflow, input }` and starts nothing by itself', async () => {
    runnerHosts = [runnerHost('a', 'connected'), runnerHost('b', 'unreachable')];
    await renderView();
    await click(implementButton('b-01.md'));
    expect(modals.map((m) => [m.kind, m.props])).toEqual([
      ['workflow-run-place', { workflow: 'brief-implementation', input: BRIEF_INPUT('b-01.md') }],
    ]);
    expect(posts).toEqual([]);
    expect(router.state.location.pathname).toBe('/briefs');
  });

  it('[ac:ac-po-starcie-lokalnym-z-akcji-implement] `Locally` chosen in the window starts the run and opens its workflow thread', async () => {
    runnerHosts = [runnerHost('a', 'connected')];
    modalAnswer = { place: 'local', new: false };
    await renderView();
    await click(implementButton('b-00.md'));
    expect(modals).toHaveLength(1);
    expect(posts).toEqual([startBody('b-00.md')]);
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
  });

  it('[section:4e4yjrq8] a Run ordered by the window starts no local run; the list stays and re-reads the workflow runs', async () => {
    runnerHosts = [runnerHost('a', 'connected')];
    modalAnswer = { place: 'run', run: { runId: '01jrun0000000000000000000a', host: { id: 'a', name: 'name-a' } } };
    await renderView();
    const readsBefore = workflowRunsReads;
    await click(implementButton('b-00.md'));
    expect(posts).toEqual([]);
    expect(router.state.location.pathname).toBe('/briefs');
    expect(workflowRunsReads).toBeGreaterThan(readsBefore);
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(toasts).toEqual([expect.objectContaining({ variant: 'success', message: 'Remote run 0000000a started on name-a' })]);
  });

  it('[ac:ac-toast-po-zleceniu-remote-runu-pokazuj] the toast of a Run ordered in the window names the Run by its short runId', async () => {
    runnerHosts = [runnerHost('a', 'connected')];
    modalAnswer = { place: 'run', run: { runId: '01jrun0000000000000000000a', host: { id: 'a', name: 'name-a' } } };
    await renderView();
    await click(implementButton('b-00.md'));
    expect(toasts.map((t) => t.message)).toEqual([`Remote run ${shortRunId('01jrun0000000000000000000a')} started on name-a`]);
  });

  it('[ac:ac-akcja-view-toastu-po-zleceniu-remote] the toast of a Run ordered in the window leads with `View` to the page of this Remote Run', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    runnerHosts = [runnerHost('a', 'connected')];
    modalAnswer = { place: 'run', run: { runId: '01jrun0000000000000000000a', host: { id: 'a', name: 'name-a' } } };
    await renderView();
    await click(implementButton('b-00.md'));
    expect(toasts.map((t) => t.action?.label)).toEqual(['View']);
    toasts[0]!.action!.onClick();
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrun0000000000000000000a'));
  });

  it('[ac:ac-toast-po-zleceniu-niepotwierdzonym-mo] the toast of an unconfirmed order says the host did not confirm it and also leads to the Run\'s page', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    runnerHosts = [runnerHost('a', 'connected')];
    modalAnswer = {
      place: 'run',
      run: { runId: '01jrun0000000000000000000a', host: { id: 'a', name: 'name-a' }, unconfirmed: true },
    };
    await renderView();
    await click(implementButton('b-00.md'));
    expect(toasts.map((t) => [t.message, t.action?.label])).toEqual([
      ['Remote run 0000000a sent to name-a, but the host did not confirm it', 'View'],
    ]);
    toasts[0]!.action!.onClick();
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrun0000000000000000000a'));
  });

  it('[ac:ac-badge-briefu-pokazuje-stan-przebiegu] the Run badge shows the state of the brief\'s newest Run, from the workflow runs list\'s `runs`', async () => {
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

  it('[ac:ac-klikniecie-badge-remote-runu-bez-watk-2] a click on the Run badge with no workflow thread on this machine opens the page of this Remote Run', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    withRuns([runRow('01jrunnew', 'b-01.md', 'finished', '2026-11-30T10:00:00Z', 'done')]);
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'done')], total: 1 };
    await renderView();
    const badge = fragment('b-01.md')!.querySelector('[data-brief-run-badge]') as HTMLElement;
    expect(badge.getAttribute('title')).toMatch(/ — open its Remote Run page$/);
    await click(badge);
    expect(assign).toHaveBeenCalledWith(workspaceRunHref('01jrunnew'));
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(posts).toEqual([]);
    expect(cancels).toEqual([]);
  });

  it('[section:4e4yjrq8] a click on the Run badge with a workflow thread on this machine opens the thread, not the Remote Run page', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    withRuns([runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z')]);
    workflowRuns = { ...workflowRuns, data: [wfRow('b-01', 'b-01.md', 'running', 'wf-9')], total: 1 };
    await renderView();
    await click(fragment('b-01.md')!.querySelector('[data-brief-run-badge]') as HTMLElement);
    expect(assign).not.toHaveBeenCalled();
    expect(useChatStore.getState().chatThreadId).toBe('wf-9');
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(cancels).toEqual([]);
  });

  it('[ac:ac-badge-runu-briefu-w-stanie-niekoncowy] [ac:ac-badge-runu-briefu-w-stanie-koncowym-n] a Run in a state that is not final shows `Cancel`; a finished Run and a Run in the unknown state do not', async () => {
    withRuns([
      runRow('01jrunb0', 'b-00.md', 'finished', '2026-11-30T10:00:00Z', 'done'),
      runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z'),
    ]);
    await renderView();
    expect(cancelButton('b-00.md')).toBeFalsy();
    const button = cancelButton('b-01.md')!;
    expect(button).toBeTruthy();
    expect(button.textContent?.trim()).toBe('Cancel');

    withRuns([runRow('01jrunb1', 'b-01.md', 'unknown', '2026-11-30T10:00:00Z')]);
    await rerenderView();
    expect(cancelButton('b-01.md')).toBeFalsy();
  });

  it('[ac:ac-akcja-cancel-przy-runie-briefu-w-stan] `Cancel` posts to `POST /api/runs/:runId/cancel` with no body and re-reads the workflow runs list', async () => {
    withRuns([runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z')]);
    await renderView();
    const readsBefore = workflowRunsReads;
    await click(cancelButton('b-01.md'));
    expect(cancels).toEqual([{ url: '/api/projects/code-app/runs/01jrunnew/cancel', method: 'POST', body: undefined }]);
    expect(workflowRunsReads).toBeGreaterThan(readsBefore);
    expect(toasts).toEqual([]);
    expect(router.state.location.pathname).toBe('/briefs');
  });

  it('[ac:ac-odmowa-anulowania-runu-z-listy-briefo] a refused `Cancel` is a toast with the route\'s English message', async () => {
    withRuns([runRow('01jrunnew', 'b-01.md', 'running', '2026-11-30T10:00:00Z')]);
    cancelAnswer = { status: 500, body: { error: { code: 'RUN_HOST_UNREACHABLE', message: 'the runner host does not answer' } } };
    await renderView();
    await click(cancelButton('b-01.md'));
    expect(cancels).toHaveLength(1);
    expect(toasts).toEqual([expect.objectContaining({ variant: 'error', message: 'the runner host does not answer' })]);
  });
});
