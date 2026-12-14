// @vitest-environment happy-dom
/**
 * 2.1.124 (M55, ui-view `workspace-runs`) — the `remote-run-cancel` window: a
 * body for `queued` / `preparing` and one for `running` (which warns that
 * cancelling again discards the work in progress); „Cancel run” sends
 * `POST /api/workspace/runs/:runId/cancel`, invalidates `['remote-runs']`,
 * `['workflow-runs']` and (2.1.161) `['workspace-workflow-runs']` and toasts; a refusal toasts the route's message.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  REMOTE_RUN_CANCEL_CONFIRM,
  REMOTE_RUN_CANCEL_PENDING_BODY,
  REMOTE_RUN_CANCEL_RUNNING_BODY,
  REMOTE_RUN_CANCEL_RUNNING_WARNING,
  REMOTE_RUN_CANCELLED,
  REMOTE_RUN_STOP_REQUESTED,
  RemoteRunCancel,
} from './RemoteRunCancel.js';
import type { ModalRequest, ToastRequest } from '../events.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let closed: unknown[];
let toasts: ToastRequest[];
let qc: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;
const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function render(state: string) {
  const request = {
    kind: 'remote-run-cancel',
    props: { runId: 'r-1', state, hostLabel: 'Runner A' },
    onSubmit: () => {},
    onCancel: () => {},
  } as ModalRequest<'remote-run-cancel'>;
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(RemoteRunCancel, { request, onClose: (r: unknown) => closed.push(r) }),
      ),
    );
  });
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel);

async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

beforeEach(() => {
  closed = [];
  toasts = [];
  window.addEventListener('c4s:toast', onToast);
  fetchMock = vi.fn(async () => json({ data: { runId: 'r-1', state: 'running' } }));
  vi.stubGlobal('fetch', fetchMock);
  qc = new QueryClient();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener('c4s:toast', onToast);
  qc.clear();
  vi.unstubAllGlobals();
});

describe('remote-run-cancel window (2.1.124)', () => {
  it('[entity:workspace-runs] `queued` / `preparing`: the body of a run that has not started, no warning', async () => {
    for (const state of ['queued', 'preparing']) {
      await render(state);
      expect(q('[data-remote-run-cancel-body="pending"]')!.textContent).toBe(REMOTE_RUN_CANCEL_PENDING_BODY);
      expect(q('[data-remote-run-cancel-warning]')).toBeNull();
      expect(q('[data-remote-run-cancel-host]')!.textContent).toBe('Runner A');
      expect(q('[data-remote-run-cancel-state]')!.textContent).toBe(state);
    }
  });

  it('[entity:workspace-runs] the bodies are the brief\'s texts verbatim', () => {
    expect(REMOTE_RUN_CANCEL_PENDING_BODY).toBe('The run will be cancelled immediately.');
    expect(`${REMOTE_RUN_CANCEL_RUNNING_BODY} ${REMOTE_RUN_CANCEL_RUNNING_WARNING}`).toBe(
      'The run will stop within its grace period and keep the work of closed steps. Cancelling it again before it stops discards the work in progress.',
    );
  });

  it('[ac:ac-okno-anulowania-remote-runu-w-running] `running`: the window warns that cancelling again discards the work in progress', async () => {
    await render('running');
    const body = q('[data-remote-run-cancel-body="running"]')!;
    expect(body).not.toBeNull();
    expect(body.textContent).toContain('The run will stop within its grace period and keep the work of closed steps.');
    expect(q('[data-remote-run-cancel-warning]')!.textContent).toBe(
      'Cancelling it again before it stops discards the work in progress.',
    );
    expect(q('[data-remote-run-cancel-body="pending"]')).toBeNull();
  });

  it('[entity:workspace-runs] [section:odxso9ah] „Cancel run” posts the cancel, invalidates remote-runs, workflow-runs and workspace-workflow-runs, toasts the stop request while running', async () => {
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await render('running');
    const submit = q<HTMLButtonElement>('[data-remote-run-cancel-submit]')!;
    expect(submit.textContent).toBe(REMOTE_RUN_CANCEL_CONFIRM);
    await click(submit);
    expect(fetchMock).toHaveBeenCalledWith('/api/workspace/runs/r-1/cancel', { method: 'POST' });
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([['remote-runs'], ['workflow-runs'], ['workspace-workflow-runs']]));
    expect(toasts).toEqual([expect.objectContaining({ variant: 'success', message: REMOTE_RUN_STOP_REQUESTED })]);
    expect(closed).toEqual([{ runId: 'r-1', state: 'running' }]);
  });

  it('[entity:workspace-runs] a cancel that ends the run at once toasts that it is cancelled', async () => {
    fetchMock.mockImplementation(async () => json({ data: { runId: 'r-1', state: 'cancelled' } }));
    await render('queued');
    await click(q('[data-remote-run-cancel-submit]'));
    expect(toasts).toEqual([expect.objectContaining({ variant: 'success', message: REMOTE_RUN_CANCELLED })]);
    expect(closed).toEqual([{ runId: 'r-1', state: 'cancelled' }]);
  });

  it('[entity:workspace-runs] a refusal is an error toast with the route\'s message and closes the window unanswered', async () => {
    fetchMock.mockImplementation(async () =>
      json({ error: { code: 'RUN_HOST_UNREACHABLE', message: 'The runner host is unreachable.' } }, 502),
    );
    await render('running');
    await click(q('[data-remote-run-cancel-submit]'));
    expect(toasts).toEqual([expect.objectContaining({ variant: 'error', message: 'The runner host is unreachable.' })]);
    expect(closed).toEqual([null]);
  });

  it('[entity:workspace-runs] „Keep running” closes the window without a request', async () => {
    await render('running');
    await click(q('[data-remote-run-cancel-dismiss]'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(closed).toEqual([null]);
  });
});
