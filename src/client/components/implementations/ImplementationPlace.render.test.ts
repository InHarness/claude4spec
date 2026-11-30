// @vitest-environment happy-dom
/**
 * 2.1.109 (M65 L5 `4e4yjrq8` „Okna”) — the `implementation-place` window,
 * rendered alone over a fetch stub: `GET /api/workspace/runner-hosts` answers
 * the hosts the test sets, `POST /api/projects/code-app/runs` records the body
 * and answers the `201` (or the refusal) the test sets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'code-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ImplementationPlace, IMPLEMENTATION_PLACE_LOCAL } from './ImplementationPlace.js';
import type { ModalRequest } from '../../ui/events.js';
import type { RunnerHostResponse, RunnerHostStatus } from '../../../shared/runner-hosts.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let hosts: RunnerHostResponse[];
let runPosts: unknown[];
let runAnswer: { status: number; body: unknown };
let closed: unknown[];

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

const runnerHost = (id: string, status: RunnerHostStatus, label: string | null = null): RunnerHostResponse => ({
  id,
  url: `http://${id}.example:7420`,
  label,
  token: { isSet: true, last4: 'abcd' },
  binding: { hostId: `h_${id}`, hostName: `name-${id}`, runnerVersion: '1.0.0', startedAt: '2026-11-30T10:00:00Z' },
  status,
  statusSince: '2026-11-30T10:00:00Z',
  lastEventAt: null,
  lastError: null,
  restartedAt: null,
});

beforeEach(() => {
  hosts = [];
  runPosts = [];
  runAnswer = { status: 201, body: { data: { runId: '01jrun0000000000000000000a', host: { id: 'a', name: 'name-a' } } } };
  closed = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === '/api/workspace/runner-hosts') return json(200, { data: hosts, total: hosts.length });
      if (u.pathname === '/api/projects/code-app/runs' && init?.method === 'POST') {
        runPosts.push(JSON.parse(String(init.body)));
        return json(runAnswer.status, runAnswer.body);
      }
      return json(404, { error: { code: 'NOT_FOUND', message: 'not stubbed' } });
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

async function renderWindow(): Promise<void> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const request = {
    kind: 'implementation-place',
    props: { specProjectId: 'spec-a', briefPath: 'b-00.md' },
    onSubmit: () => {},
    onCancel: () => {},
  } as ModalRequest<'implementation-place'>;
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(ImplementationPlace, { request, onClose: (r: unknown) => closed.push(r) }),
      ),
    );
  });
  await flush();
}

const q = (sel: string) => document.body.querySelector(sel) as HTMLElement | null;
const options = () =>
  [...document.body.querySelectorAll('[data-implementation-place-option]')].map((el) => [
    el.getAttribute('data-implementation-place-option'),
    (el.querySelector('input') as HTMLInputElement).checked,
    el.textContent,
  ]);
const radio = (value: string) => q(`[data-implementation-place-option="${value}"] input`) as HTMLInputElement;

async function click(el: HTMLElement | null): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    el!.click();
  });
  await flush();
}

describe('implementation-place window (M65 4e4yjrq8 „Okna”, 2.1.109)', () => {
  it('[ac:ac-przy-co-najmniej-jednym-hoscie-runner] `Locally` stands first and is selected; the other options are the connected hosts, named by label, else binding.hostName', async () => {
    hosts = [runnerHost('a', 'connected', 'Build box'), runnerHost('b', 'unreachable', 'Dead box'), runnerHost('c', 'connected')];
    await renderWindow();
    const opts = options();
    expect(opts.map(([v, checked]) => [v, checked])).toEqual([
      [IMPLEMENTATION_PLACE_LOCAL, true],
      ['a', false],
      ['c', false],
    ]);
    expect(opts[0]![2]).toContain('Locally');
    expect(opts[1]![2]).toContain('Build box');
    expect(opts[2]![2]).toContain('name-c');
    expect(q('[data-implementation-place-error]')).toBeNull();
  });

  it('[section:4e4yjrq8] confirming `Locally` closes the window with `{ place: \'local\' }` and orders no Run', async () => {
    hosts = [runnerHost('a', 'connected')];
    await renderWindow();
    await click(q('[data-implementation-place-submit]'));
    expect(closed).toEqual([{ place: 'local' }]);
    expect(runPosts).toEqual([]);
  });

  it('[ac:ac-wybor-hosta-w-oknie-implementation-pl] choosing a host orders a Run through POST /api/runs with the brief and the host named explicitly; the window closes with the Run', async () => {
    hosts = [runnerHost('a', 'connected')];
    await renderWindow();
    await click(radio('a'));
    expect(radio('a').checked).toBe(true);
    expect(radio(IMPLEMENTATION_PLACE_LOCAL).checked).toBe(false);
    await click(q('[data-implementation-place-submit]'));
    expect(runPosts).toEqual([{ specProjectId: 'spec-a', briefPath: 'b-00.md', host: 'a' }]);
    expect(closed).toEqual([{ place: 'run', run: { runId: '01jrun0000000000000000000a', host: { id: 'a', name: 'name-a' } } }]);
  });

  it('[ac:ac-wybor-w-oknie-implementation-place-ho] a host without Runs is refused: the route\'s message shows in the window and the window stays open', async () => {
    hosts = [runnerHost('a', 'connected')];
    runAnswer = {
      status: 400,
      body: { error: { code: 'RUN_HOST_WITHOUT_RUNS', message: "runner host 'name-a' does not offer Runs" } },
    };
    await renderWindow();
    await click(radio('a'));
    await click(q('[data-implementation-place-submit]'));
    expect(runPosts).toHaveLength(1);
    expect(closed).toEqual([]);
    expect(q('[data-implementation-place-error]')!.textContent).toBe("runner host 'name-a' does not offer Runs");
    expect((q('[data-implementation-place-submit]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('[section:4e4yjrq8] Cancel closes the window with no result and orders nothing', async () => {
    hosts = [runnerHost('a', 'connected')];
    await renderWindow();
    await click(q('[data-implementation-place-cancel]'));
    expect(closed).toEqual([null]);
    expect(runPosts).toEqual([]);
  });
});
