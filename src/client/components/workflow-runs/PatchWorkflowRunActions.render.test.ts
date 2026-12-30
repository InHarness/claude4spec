// @vitest-environment happy-dom
/**
 * 2.1.199 (M66 L5 `k4f5501k` „Wkład w cudze ekrany”, ui-views `patch-page` and
 * `releases-list`) — the workflow engine's fragment on the patch screens:
 *
 * - the patch page: `Run workflow…` (the `workflow-run-place` window with
 *   `{ input }`, `input.kind` = `patches`), the badge of the patch's last run
 *   (local or Remote Run, M66 `nw105qb4`) and `Cancel` beside a Remote Run
 *   that is not final;
 * - the releases screen: the same badge and `Cancel` on a patch row of the
 *   „Patches” block and of the „Release unknown” group; the row renders
 *   before the run list answers;
 * - M66 `9n0avtp1` (2.2.8): without the subject `patches` all of it is gone,
 *   also in a project that has `pages`.
 *
 * The real components run; the window is answered through the modal event;
 * the fetch stub answers the project config, the workflow runs list and the
 * Run cancel route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'app' };
});

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const real = await importOriginal<typeof import('@tanstack/react-router')>();
  const { createElement: h } = await import('react');
  return {
    ...real,
    Link: ({ children, to, params }: { children?: unknown; to: string; params?: Record<string, string> }) =>
      h('a', { href: params?.path ? String(to).replace('$path', params.path) : to }, children as never),
  };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UI_EVENTS, type ModalRequest, type ModalResult, type ToastRequest } from '../../ui/events.js';
import type { WorkflowInputRunRow, WorkflowRunListRow, WorkflowRunsListResponse } from '../../../shared/workflow-runs.js';
import type { PatchListItemView } from '../../lib/patches-api.js';
import { useChatStore } from '../../state/chat.js';
import { PatchRunWorkflowAction, PatchWorkflowRunBadges, patchWorkflowInput } from './PatchWorkflowRunActions.js';
import { ReleasePatchesBlock, ReleaseUnknownPatches } from '../release/ReleasePatches.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PATCH = 'fix-login.md';
const PATCH_INPUT = (path: string) => ({ kind: 'patches', projectId: 'app', path });

let host: HTMLDivElement;
let root: Root;
let list: WorkflowRunsListResponse;
let listReads: number;
/** When set, the workflow runs list answers only once this promise resolves. */
let listGate: Promise<void> | null;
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

const wfRow = (id: string, state: WorkflowRunListRow['state'], threadId?: string, path = PATCH): WorkflowRunListRow => ({
  id,
  workflowProject: 'patch-application',
  input: PATCH_INPUT(path),
  createdAt: '2026-11-30T10:00:00.000Z',
  state,
  commitCount: 1,
  ...(threadId ? { threadId } : {}),
});

const runRow = (runId: string, state: string, outcome?: string, path = PATCH): WorkflowInputRunRow => ({
  runId,
  input: PATCH_INPUT(path),
  host: { hostId: 'h_a', id: 'a', name: 'name-a' },
  state,
  ...(outcome ? { outcome } : {}),
});

const patchItem = (path: string, releaseRef?: string): PatchListItemView => ({
  path,
  title: `Patch ${path}`,
  releaseRef,
  patchKind: 'drift',
  state: 'pending',
  createdAt: '2026-11-30T10:00:00.000Z',
  createdBy: 'tester',
  lastModified: '2026-11-30T10:00:00.000Z',
});

beforeEach(() => {
  list = { data: [], total: 0, runs: [], dirIgnored: false, unignoreLine: '!.claude4spec/workflow-runs/' };
  listReads = 0;
  listGate = null;
  capabilities = ['pages', 'entities', 'briefs', 'patches'];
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
        return json(200, { capabilities, roots: [] });
      }
      if (/^\/api\/projects\/app\/runs\/[^/]+\/cancel$/.test(u.pathname)) {
        cancels.push({ url: u.pathname, method: init?.method });
        return json(cancelAnswer.status, cancelAnswer.body);
      }
      if (u.pathname === '/api/projects/app/workflow-runs' && init?.method !== 'POST') {
        listReads += 1;
        if (listGate) await listGate;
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

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(...children: ReturnType<typeof createElement>[]): Promise<void> {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, ...children));
  });
  await flush();
}

/** The patch page's fragment as `PatchDetail` wires it: the header badges and the footer action. */
const renderPatchPage = () =>
  mount(createElement(PatchWorkflowRunBadges, { patchPath: PATCH }), createElement(PatchRunWorkflowAction, { patchPath: PATCH }));

/** The releases screen's patch rows: one in a release's „Patches” block, one in „Release unknown”. */
const renderReleasePatches = () =>
  mount(
    createElement(ReleasePatchesBlock, { patches: [patchItem(PATCH, '2.1.0')] }),
    createElement(ReleaseUnknownPatches, { patches: [patchItem('orphan.md')] }),
  );

async function click(el: Element | null | undefined): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

const runWorkflowButton = () => host.querySelector('[data-patch-run-workflow-action]') as HTMLButtonElement | null;
const localBadge = (scope: ParentNode = host) =>
  scope.querySelector('[data-patch-workflow-run-badge]') as HTMLButtonElement | null;
const remoteBadge = (scope: ParentNode = host) => scope.querySelector('[data-patch-run-badge]') as HTMLButtonElement | null;
const cancelButton = (scope: ParentNode = host) =>
  scope.querySelector('[data-patch-run-cancel] button') as HTMLButtonElement | null;
const patchRow = (path: string) => host.querySelector(`[data-patch-row="${path}"]`) as HTMLElement | null;

describe('patch page — `Run workflow…` (M66 k4f5501k)', () => {
  it('[ac:ac-ekran-patcha-ma-akcje-run-workflow-kt] `Run workflow…` opens `workflow-run-place` with `{ input }` of kind `patches`; a local start opens the run\'s workflow thread', async () => {
    modalAnswer = { place: 'local', started: { id: 'fix-login', threadId: 'wf-1', state: 'running' } };
    await renderPatchPage();
    expect(runWorkflowButton()!.textContent).toBe('Run workflow…');
    await click(runWorkflowButton());
    expect(modals.map((m) => [m.kind, m.props])).toEqual([['workflow-run-place', { input: PATCH_INPUT(PATCH) }]]);
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
    expect(useChatStore.getState().chatOpen).toBe(true);
  });

  it('[section:k4f5501k] the input names the patch of the given project', () => {
    expect(patchWorkflowInput('a/b.md')).toEqual({ kind: 'patches', projectId: 'app', path: 'a/b.md' });
    expect(patchWorkflowInput('a/b.md', 'other')).toEqual({ kind: 'patches', projectId: 'other', path: 'a/b.md' });
  });

  it('[section:k4f5501k] a cancelled window starts nothing and opens no thread', async () => {
    await renderPatchPage();
    await click(runWorkflowButton());
    expect(modals).toHaveLength(1);
    expect(useChatStore.getState().chatThreadId).toBeNull();
  });
});

describe('patch page — the badge of the patch\'s last run and `Cancel` (M66 k4f5501k)', () => {
  it('[section:k4f5501k] a patch with no run has no badge and no `Cancel`', async () => {
    await renderPatchPage();
    expect(host.querySelector('[data-patch-workflow-runs]')).toBeNull();
  });

  it('[ac:ac-ekran-patcha-pokazuje-badge-stanu-ost] the badge shows the state of the patch\'s last run; runs of other patches or projects are not this patch\'s', async () => {
    list = {
      ...list,
      data: [
        wfRow('fix-login', 'waiting', 'wf-1'),
        wfRow('other', 'running', undefined, 'other.md'),
        { ...wfRow('fix-login-x', 'running'), input: { kind: 'patches', projectId: 'elsewhere', path: PATCH } },
      ],
      total: 3,
    };
    await renderPatchPage();
    expect(localBadge()!.getAttribute('data-patch-workflow-run-badge')).toBe('waiting');
    expect(localBadge()!.getAttribute('data-patch-workflow-run-id')).toBe('fix-login');
    await click(localBadge());
    expect(useChatStore.getState().chatThreadId).toBe('wf-1');
  });

  it('[ac:ac-ekran-patcha-pokazuje-badge-stanu-ost] a run file keeping the declaration\'s kind `patch` is still this patch\'s run', async () => {
    list = { ...list, data: [{ ...wfRow('fix-login', 'done'), input: { kind: 'patch', projectId: 'app', path: PATCH } }], total: 1 };
    await renderPatchPage();
    expect(localBadge()!.getAttribute('data-patch-workflow-run-badge')).toBe('done');
  });

  it('[ac:ac-ekran-patcha-pokazuje-badge-stanu-ost] the Remote Run badge shows the patch\'s newest Remote Run; a final one has no `Cancel`', async () => {
    list = {
      ...list,
      runs: [runRow('01jrunother', 'queued', undefined, 'other.md'), runRow('01jrunnew', 'finished', 'done'), runRow('01jrunold', 'running')],
    };
    await renderPatchPage();
    expect(remoteBadge()!.getAttribute('data-patch-run-id')).toBe('01jrunnew');
    expect(remoteBadge()!.textContent).toBe('Run finished · done');
    expect(cancelButton()).toBeNull();
  });

  it('[ac:ac-ekran-patcha-ma-akcje-cancel-gdy-remo] a Remote Run that is not final has `Cancel`, which posts the cancel route and re-reads the list', async () => {
    list = { ...list, runs: [runRow('01jrunnew', 'running')] };
    await renderPatchPage();
    expect(cancelButton()!.textContent?.trim()).toBe('Cancel');
    const before = listReads;
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await click(cancelButton());
    expect(cancels).toEqual([{ url: '/api/projects/app/runs/01jrunnew/cancel', method: 'POST' }]);
    expect(listReads).toBeGreaterThan(before);
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([['workflow-runs']]));
    expect(toasts).toEqual([]);
  });

  it('[ac:ac-ekran-patcha-ma-akcje-cancel-gdy-remo] a refused `Cancel` is a toast with the route\'s message', async () => {
    list = { ...list, runs: [runRow('01jrunnew', 'queued')] };
    cancelAnswer = { status: 500, body: { error: { code: 'RUN_HOST_UNREACHABLE', message: 'the runner host does not answer' } } };
    await renderPatchPage();
    await click(cancelButton());
    expect(toasts).toEqual([expect.objectContaining({ variant: 'error', message: 'the runner host does not answer' })]);
  });
});

describe('patch screens — a queued start\'s badge (2.2.43, M66 k4f5501k)', () => {
  beforeEach(() => {
    useChatStore.setState({ chatScreen: 'list', chatTabItem: null });
  });

  it('[section:k4f5501k] the patch page shows „Queued” for `deferred`; a click on a new start without a thread opens its run screen through openTabItem', async () => {
    list = {
      ...list,
      data: [{ ...wfRow('fix-login', 'deferred'), commitCount: 0, queuePosition: { ahead: 1, kind: 'start' } }],
      total: 1,
    };
    await renderPatchPage();
    expect(localBadge()!.getAttribute('data-patch-workflow-run-badge')).toBe('deferred');
    expect(localBadge()!.textContent).toBe('Queued');
    expect(cancelButton()).toBeNull();
    await click(localBadge());
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: 'local:app:fix-login' });
    expect(useChatStore.getState().chatScreen).toBe('tab-item');
    expect(useChatStore.getState().chatOpen).toBe(true);
  });

  it('[section:k4f5501k] a patch row of the releases screen shows „Not started” for `not-started`, with the trace in the tooltip and no `Cancel`', async () => {
    list = {
      ...list,
      data: [{ ...wfRow('orphan', 'not-started', undefined, 'orphan.md'), commitCount: 0, queueExit: { exit: 'cancelled' } }],
      total: 1,
    };
    await renderReleasePatches();
    const unknown = patchRow('orphan.md')!;
    expect(localBadge(unknown)!.textContent).toBe('Not started');
    expect(localBadge(unknown)!.getAttribute('title')).toContain('Cancelled');
    expect(cancelButton(unknown)).toBeNull();
  });
});

describe('releases screen — the patch row\'s badge and `Cancel` (M66 k4f5501k, releases-list)', () => {
  it('[section:k4f5501k] a patch row of the „Patches” block and of „Release unknown” shows its own patch\'s badge and `Cancel`', async () => {
    list = {
      ...list,
      data: [wfRow('orphan', 'done', 'wf-9', 'orphan.md')],
      runs: [runRow('01jrunnew', 'running')],
      total: 1,
    };
    await renderReleasePatches();
    const known = patchRow(PATCH)!;
    const unknown = patchRow('orphan.md')!;
    expect(host.querySelector('[data-testid="release-patches"]')!.contains(known)).toBe(true);
    expect(host.querySelector('[data-testid="release-unknown-patches"]')!.contains(unknown)).toBe(true);

    expect(remoteBadge(known)!.getAttribute('data-patch-run-id')).toBe('01jrunnew');
    expect(localBadge(known)).toBeNull();
    expect(localBadge(unknown)!.getAttribute('data-patch-workflow-run-badge')).toBe('done');
    expect(remoteBadge(unknown)).toBeNull();
    expect(cancelButton(unknown)).toBeNull();

    await click(cancelButton(known));
    expect(cancels).toEqual([{ url: '/api/projects/app/runs/01jrunnew/cancel', method: 'POST' }]);
  });

  it('[section:k4f5501k] a patch row renders before the run list answers; the badge appears when it does', async () => {
    let release!: () => void;
    listGate = new Promise<void>((r) => {
      release = r;
    });
    list = { ...list, runs: [runRow('01jrunnew', 'running')] };
    await renderReleasePatches();
    expect(patchRow(PATCH)).toBeTruthy();
    expect(patchRow(PATCH)!.textContent).toContain(`Patch ${PATCH}`);
    expect(patchRow('orphan.md')).toBeTruthy();
    expect(remoteBadge()).toBeNull();

    await act(async () => {
      release();
    });
    await flush();
    expect(remoteBadge(patchRow(PATCH)!)!.getAttribute('data-patch-run-id')).toBe('01jrunnew');
  });
});

describe('patch screens without the subject `patches` (M66 9n0avtp1)', () => {
  beforeEach(() => {
    // `pages` stays: the gate is the subject `patches`, not `pages`.
    capabilities = ['pages', 'entities', 'briefs'];
    list = {
      ...list,
      data: [wfRow('orphan', 'done', 'wf-9', 'orphan.md')],
      runs: [runRow('01jrunnew', 'running')],
      total: 1,
    };
  });

  it('[section:9n0avtp1] the patch page has no `Run workflow…`, no badge and no `Cancel`', async () => {
    await renderPatchPage();
    expect(runWorkflowButton()).toBeNull();
    expect(host.querySelector('[data-patch-workflow-runs]')).toBeNull();
    expect(remoteBadge()).toBeNull();
    expect(cancelButton()).toBeNull();
  });

  it('[section:9n0avtp1] the releases screen\'s patch rows stay, without the badge and `Cancel`', async () => {
    await renderReleasePatches();
    expect(patchRow(PATCH)).toBeTruthy();
    expect(patchRow('orphan.md')).toBeTruthy();
    expect(host.querySelector('[data-patch-workflow-runs]')).toBeNull();
    expect(localBadge()).toBeNull();
    expect(remoteBadge()).toBeNull();
    expect(cancelButton()).toBeNull();
  });
});
