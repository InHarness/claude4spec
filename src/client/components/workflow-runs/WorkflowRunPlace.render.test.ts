// @vitest-environment happy-dom
/**
 * 2.1.116 (M66 L5 `k4f5501k` „Okna”) — the `workflow-run-place` window:
 * confirming a host orders a Remote Run through `POST /api/runs` in one order
 * shape, the same for every workflow (the workflow and the input from the
 * payload, the host named explicitly, the time limit and `new`);
 * `Timeout (minutes)` is active only while a host is selected and, empty,
 * leaves the host's default; `New run`, unchecked by default, goes as `new`
 * both to the local start and to the order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ModalRequest } from '../../ui/events.js';
import type { RunnerHostResponse } from '../../../shared/runner-hosts.js';
import type { WorkflowRunInput } from '../../../shared/workflow-runs.js';
import { WorkflowRunPlace, parseTimeoutMinutes } from './WorkflowRunPlace.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let closed: unknown[];
let orders: Array<Record<string, unknown>>;
let orderAnswer: { status: number; body: unknown };

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

const connectedHost: RunnerHostResponse = {
  id: 'a',
  url: 'http://a.example:7420',
  label: 'Box A',
  token: { isSet: true, last4: 'abcd' },
  binding: { hostId: 'h_a', hostName: 'name-a', runnerVersion: '1.0.0', startedAt: '2026-11-30T10:00:00Z' },
  status: 'connected',
  statusSince: '2026-11-30T10:00:00Z',
  lastEventAt: null,
  lastError: null,
  restartedAt: null,
};

const PLAN: WorkflowRunInput = { kind: 'plan', projectId: 'app', path: 'rollout.md' };
const BRIEF: WorkflowRunInput = { kind: 'brief', projectId: 'app-spec', path: '2-1-115-to-2-1-116.md' };

beforeEach(() => {
  closed = [];
  orders = [];
  orderAnswer = { status: 201, body: { data: { runId: '01jrun', host: { id: 'a', name: 'Box A' } } } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === '/api/workspace/runner-hosts') return json(200, { data: [connectedHost], total: 1 });
      if (u.pathname.endsWith('/runs') && init?.method === 'POST') {
        orders.push(JSON.parse(String(init.body)));
        return json(orderAnswer.status, orderAnswer.body);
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

async function render(workflow: string, input: WorkflowRunInput): Promise<void> {
  const request = {
    kind: 'workflow-run-place',
    props: { workflow, input },
    onSubmit: () => {},
    onCancel: () => {},
  } as ModalRequest<'workflow-run-place'>;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client: qc }, createElement(WorkflowRunPlace, { key: workflow, request, onClose: (r: unknown) => closed.push(r) })),
    );
  });
  await flush();
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);

async function click(el: HTMLElement | null): Promise<void> {
  expect(el, 'the clicked element exists').not.toBeNull();
  await act(async () => {
    el!.click();
  });
  await flush();
}

/** Sets a controlled field the way React listens for it (native setter + `input` event). */
async function type(el: HTMLInputElement | null, value: string): Promise<void> {
  expect(el).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const timeoutField = () => q<HTMLInputElement>('[data-workflow-run-place-timeout]');
const newRunBox = () => q<HTMLInputElement>('[data-workflow-run-place-new]');
const hostOption = () => q<HTMLInputElement>('[data-workflow-run-place-option="a"] input');

describe('workflow-run-place window (M66 k4f5501k, 2.1.116)', () => {
  it('[section:k4f5501k] `Timeout (minutes)` is inactive with `Locally` and active once a host is selected; `New run` is unchecked by default', async () => {
    await render('plan-execution', PLAN);
    expect(timeoutField()!.disabled).toBe(true);
    expect(newRunBox()!.checked).toBe(false);
    await click(hostOption());
    expect(timeoutField()!.disabled).toBe(false);
  });

  it('[section:k4f5501k] `Locally` closes the window with `new` from `New run`', async () => {
    await render('plan-execution', PLAN);
    await click(q('[data-workflow-run-place-submit]'));
    expect(closed).toEqual([{ place: 'local', new: false }]);
    closed = [];
    await click(newRunBox());
    await click(q('[data-workflow-run-place-submit]'));
    expect(closed).toEqual([{ place: 'local', new: true }]);
    expect(orders).toEqual([]);
  });

  it('[entity:remote-run-request] a host orders a Remote Run in one shape for every workflow; an empty timeout leaves the host default', async () => {
    for (const [workflow, input] of [
      ['plan-execution', PLAN],
      ['brief-implementation', BRIEF],
    ] as const) {
      orders = [];
      closed = [];
      await render(workflow, input);
      await click(hostOption());
      await click(q('[data-workflow-run-place-submit]'));
      // 2.1.121: no `inputProjectId` — the artifact lies in the project of the route.
      expect(orders).toEqual([{ workflow, artifact: input.path, host: 'a' }]);
      expect(closed).toEqual([{ place: 'run', run: { runId: '01jrun', host: { id: 'a', name: 'Box A' } } }]);
    }
  });

  it('[section:k4f5501k] a host order carries the time limit and `new` when given', async () => {
    await render('brief-implementation', BRIEF);
    await click(hostOption());
    await type(timeoutField(), '45');
    await click(newRunBox());
    await click(q('[data-workflow-run-place-submit]'));
    expect(orders).toEqual([
      { workflow: 'brief-implementation', artifact: BRIEF.path, host: 'a', timeoutMinutes: 45, new: true },
    ]);
  });

  it('[section:k4f5501k] a timeout that is not a positive number is refused in the window; nothing is ordered', async () => {
    await render('plan-execution', PLAN);
    await click(hostOption());
    await type(timeoutField(), '0');
    await click(q('[data-workflow-run-place-submit]'));
    expect(orders).toEqual([]);
    expect(closed).toEqual([]);
    expect(q('[data-workflow-run-place-error]')?.textContent).toContain('Timeout (minutes)');
  });

  it('[section:k4f5501k] a refused order shows the route\'s message in the window, which stays open', async () => {
    orderAnswer = { status: 422, body: { error: { code: 'WORKFLOW_INPUT_INVALID', message: 'The artifact does not match the workflow input.' } } };
    await render('plan-execution', PLAN);
    await click(hostOption());
    await click(q('[data-workflow-run-place-submit]'));
    expect(closed).toEqual([]);
    expect(q('[data-workflow-run-place-error]')?.textContent).toBe('The artifact does not match the workflow input.');
  });
});

describe('parseTimeoutMinutes', () => {
  it('empty is the host default, a positive number passes, anything else is refused', () => {
    expect(parseTimeoutMinutes('')).toBeUndefined();
    expect(parseTimeoutMinutes('  ')).toBeUndefined();
    expect(parseTimeoutMinutes('30')).toBe(30);
    expect(parseTimeoutMinutes('0')).toBeNull();
    expect(parseTimeoutMinutes('-5')).toBeNull();
    expect(parseTimeoutMinutes('abc')).toBeNull();
  });
});
