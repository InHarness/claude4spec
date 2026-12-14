// @vitest-environment happy-dom
/**
 * 2.1.149 (M55 L5 `odxso9ah`, ui-views `workspace-runs` and `workspace-run`) —
 * the `remote-run-continue` window: the parent's time limit prefilled in
 * „Timeout (minutes)”, the body by `stopSignal`, „Continue run” sending
 * `POST /api/workspace/runs/:runId/continue`, the continuation toast with
 * „View” (or the unconfirmed one), and a refusal that keeps the window open
 * with the route's message. Also the row rules of Continue and the stop label.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { REMOTE_RUN_CONTINUE_CONFIRM, RemoteRunContinue } from './RemoteRunContinue.js';
import type { ModalProps, ModalRequest, ToastRequest } from '../events.js';
import { workspaceNavigation } from '../../lib/workspace-shadows.js';
import type { RemoteRunRow } from '../../../shared/runs.js';
import {
  isContinuable,
  parentTimeoutMinutes,
  parentsWithContinuationInProgress,
  stopLabelOf,
} from '../../components/workspace-runs/remote-runs-shared.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PARENT = '01jb3k9x7q2m4n5p6r8s0t1v2w';
const CHILD = '01jchild0000000000000abcdefgh';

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

async function render(props: Partial<ModalProps<'remote-run-continue'>> = {}) {
  const request = {
    kind: 'remote-run-continue',
    props: { runId: PARENT, hostLabel: 'Runner A', stopSignal: 'deadline', timeoutMinutes: 45, ...props },
    onSubmit: () => {},
    onCancel: () => {},
  } as ModalRequest<'remote-run-continue'>;
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        // A fresh window per render: the key changes with the payload.
        createElement(RemoteRunContinue, { key: JSON.stringify(request.props), request, onClose: (r: unknown) => closed.push(r) }),
      ),
    );
  });
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel);

async function settle() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

async function type(el: HTMLInputElement | null, value: string) {
  expect(el).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  closed = [];
  toasts = [];
  window.addEventListener('c4s:toast', onToast);
  fetchMock = vi.fn(async () => json({ data: { runId: CHILD, host: { id: 'a', name: 'name-a' } } }, 201));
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
  vi.restoreAllMocks();
});

function sentBody(): unknown {
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(url).toBe(`/api/workspace/runs/${PARENT}/continue`);
  expect((init as RequestInit).method).toBe('POST');
  return JSON.parse(String((init as RequestInit).body));
}

describe('remote-run-continue window (2.1.149)', () => {
  it('[ac:ac-okno-remote-run-continue-podaje-wstep] the window prefills „Timeout (minutes)” with the parent\'s limit', async () => {
    await render();
    expect(q<HTMLInputElement>('[data-remote-run-continue-timeout]')!.value).toBe('45');
    await render({ timeoutMinutes: undefined });
    expect(q<HTMLInputElement>('[data-remote-run-continue-timeout]')!.value).toBe('');
  });

  it('[entity:workspace-runs] the body by `stopSignal`, verbatim', async () => {
    await render();
    expect(q('[data-remote-run-continue-body]')!.textContent).toBe(
      'The run stopped at its time limit. Continuing resumes it on Runner A from its last commit; work after that commit is redone.',
    );
    await render({ stopSignal: 'cancel' });
    expect(q('[data-remote-run-continue-body]')!.textContent).toBe(
      'Continuing resumes it on Runner A from its last commit; work after that commit is redone.',
    );
  });

  it('[ac:ac-kontynuacja-z-timeoutminutes-z-okna-z] „Continue run” sends the field\'s `timeoutMinutes`; an empty field sends none', async () => {
    await render();
    await type(q<HTMLInputElement>('[data-remote-run-continue-timeout]'), '90');
    const submit = q<HTMLButtonElement>('[data-remote-run-continue-submit]')!;
    expect(submit.textContent).toBe(REMOTE_RUN_CONTINUE_CONFIRM);
    await click(submit);
    expect(sentBody()).toEqual({ timeoutMinutes: 90 });

    fetchMock.mockClear();
    closed = [];
    await render({ timeoutMinutes: undefined });
    await click(q('[data-remote-run-continue-submit]'));
    expect(sentBody()).toEqual({});
  });

  it('[ac:ac-kontynuacja-z-okna-pokazuje-toast-z-a] [ac:ac-continue-na-stronie-remote-runu-otwie] [section:odxso9ah] success: invalidates remote-runs, workflow-runs and workspace-workflow-runs, toasts with „View” to the child\'s page, closes', async () => {
    const assign = vi.spyOn(workspaceNavigation, 'assign').mockImplementation(() => {});
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await render();
    await click(q('[data-remote-run-continue-submit]'));
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([['remote-runs'], ['workflow-runs'], ['workspace-workflow-runs']]));
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.message).toBe('Remote run abcdefgh continued on Runner A');
    expect(toasts[0]!.action?.label).toBe('View');
    toasts[0]!.action!.onClick();
    expect(assign).toHaveBeenCalledWith(`/workspace/runs/${CHILD}`);
    expect(closed).toEqual([{ runId: CHILD, host: { id: 'a', name: 'name-a' } }]);
  });

  it('[ac:ac-niepotwierdzona-kontynuacja-z-okna-po] an unconfirmed continuation toasts „sent to {host}, but the host did not confirm it”', async () => {
    fetchMock.mockImplementation(async () => json({ data: { runId: CHILD, host: { id: 'a', name: null }, unconfirmed: true } }, 201));
    await render();
    await click(q('[data-remote-run-continue-submit]'));
    expect(toasts[0]!.message).toBe('Remote run abcdefgh sent to Runner A, but the host did not confirm it');
    expect(toasts[0]!.action?.label).toBe('View');
  });

  it('[ac:ac-odmowa-kontynuacji-zostawia-okno-remo] a refusal keeps the window open with the route\'s message', async () => {
    fetchMock.mockImplementation(async () =>
      json({ error: { code: 'RUN_HOST_NOT_CONNECTED', message: 'The runner host is not connected.' } }, 409),
    );
    await render();
    await click(q('[data-remote-run-continue-submit]'));
    expect(q('[data-remote-run-continue-error]')!.textContent).toBe('The runner host is not connected.');
    expect(closed).toEqual([]);
    expect(toasts).toEqual([]);
    expect(q<HTMLButtonElement>('[data-remote-run-continue-submit]')!.disabled).toBe(false);
  });
});

function row(over: Partial<RemoteRunRow> = {}): RemoteRunRow {
  return {
    runId: PARENT,
    createdAt: '2026-11-03T10:00:00Z',
    host: { hostId: 'h_a' },
    state: 'finished',
    outcome: 'partial',
    stopSignal: 'deadline',
    handoff: { summary: '', decisions: [], conflicts: [], commits: [], runState: 'interrupted' },
    resultSha: 'abc',
    startedAt: '2026-11-03T10:00:02Z',
    deadline: '2026-11-03T11:00:02Z',
    shadow: { status: 'visible' },
    ...over,
  };
}

describe('Continue on a row and the stop label (2.1.149)', () => {
  it('[ac:ac-wiersz-remote-runu-z-runstate-interru] an interrupted row with a result carries Continue', () => {
    for (const status of ['visible', 'filtered', 'accepted'] as const) expect(isContinuable(row({ shadow: { status } }))).toBe(true);
    expect(isContinuable(row({ resultSha: undefined }))).toBe(false);
    expect(isContinuable(row({ readError: { code: 'RUN_HOST_UNREACHABLE', message: 'x' } }))).toBe(false);
  });

  it('[ac:ac-wiersz-remote-runu-zatrzymanego-na-py-3] a row stopped on a question has no Continue', () => {
    expect(isContinuable(row({ handoff: { summary: '', decisions: [], conflicts: [], commits: [], runState: 'waiting' } }))).toBe(false);
  });

  it('[ac:ac-wiersz-remote-runu-ktorego-cien-jest] a row whose shadow is superseded has no Continue', () => {
    expect(isContinuable(row({ shadow: { status: 'superseded', supersededBy: [CHILD] } }))).toBe(false);
  });

  it('[ac:ac-wiersz-remote-runu-ktorego-kontynuacj] a continuation in progress among the rows hides Continue of its parent', () => {
    const rows = [row({ runId: CHILD, parentRunId: PARENT, state: 'running', handoff: undefined }), row()];
    expect(parentsWithContinuationInProgress(rows).has(PARENT)).toBe(true);
    const done = [row({ runId: CHILD, parentRunId: PARENT, state: 'finished' }), row()];
    expect(parentsWithContinuationInProgress(done).has(PARENT)).toBe(false);
    const unknown = [row({ runId: CHILD, parentRunId: PARENT, state: undefined, readError: { code: 'RUN_HOST_UNREACHABLE', message: 'x' } })];
    expect(parentsWithContinuationInProgress(unknown).has(PARENT)).toBe(true);
  });

  it('[ac:ac-wiersz-remote-runu-zatrzymanego-na-li] a row stopped at its time limit shows „Stopped at time limit”', () => {
    expect(stopLabelOf(row())).toBe('Stopped at time limit');
    expect(stopLabelOf(row({ stopSignal: 'cancel' }))).toBe('Stopped on cancel');
    expect(stopLabelOf(row({ stopSignal: undefined }))).toBe('Interrupted');
    expect(stopLabelOf(row({ handoff: undefined }))).toBe('deadline');
  });

  it('[ac:ac-okno-remote-run-continue-podaje-wstep] the parent\'s limit is `deadline − startedAt` in minutes, absent without either', () => {
    expect(parentTimeoutMinutes(row())).toBe(60);
    expect(parentTimeoutMinutes(row({ deadline: undefined }))).toBeUndefined();
    expect(parentTimeoutMinutes(row({ startedAt: undefined }))).toBeUndefined();
  });
});
