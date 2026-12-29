// @vitest-environment happy-dom
/**
 * 2.1.129 (M66 L5 `k4f5501k` „Okna”) — the `workflow-run-place` window, payload
 * `{ input }`: the workflows of `GET /api/workflows?kind=<input.kind>` (an
 * unavailable one greyed with its reason, `Open releases` at
 * `WORKFLOW_NOT_RELEASED`, an empty state with `Create Workflow project`), the
 * settings form of the chosen workflow, `Locally` first and selected (the
 * window starts the run through `POST /api/workflow-runs`), a connected host
 * ordering a Remote Run through `POST /api/runs`, `Draft` only with `Locally`,
 * `Timeout (minutes)` only with a host, `New run`; a refused start or order
 * shows the route's message in the window, which stays open.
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
import type { WorkflowListRowView } from '../../lib/workflows-api.js';
import { toast } from '../../ui/events.js';
import {
  CREATE_WORKFLOW_PROJECT_HREF,
  WorkflowRunPlace,
  parseTimeoutMinutes,
  projectReleasesHref,
  workflowRunPlaceNavigation,
} from './WorkflowRunPlace.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let closed: unknown[];
let orders: Array<Record<string, unknown>>;
let starts: Array<Record<string, unknown>>;
let orderAnswer: { status: number; body: unknown };
let startAnswer: { status: number; body: unknown };
/** 2.2.43: the answers of the starts in order; the first one taken, then `startAnswer`. */
let startAnswers: Array<{ status: number; body: unknown }>;
let runRead: { status: number; body: unknown };
let workflows: WorkflowListRowView[];
let workflowKinds: string[];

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

const BRIEF: WorkflowRunInput = { kind: 'briefs', projectId: 'app', path: '2-1-115-to-2-1-116.md' };

const wf = (over: Partial<WorkflowListRowView> = {}): WorkflowListRowView => ({
  workflowProject: 'wf-impl',
  name: 'Brief implementation',
  description: 'Implements a brief step by step.',
  inputKind: 'briefs',
  release: '1.0.0',
  available: true,
  reason: null,
  settings: [],
  ...over,
});

beforeEach(() => {
  closed = [];
  orders = [];
  starts = [];
  workflowKinds = [];
  workflows = [wf()];
  orderAnswer = { status: 201, body: { data: { runId: '01jrun', host: { id: 'a', name: 'Box A' } } } };
  startAnswer = { status: 202, body: { data: { id: 'r-1', threadId: 'wf-1', state: 'running' } } };
  startAnswers = [];
  runRead = { status: 404, body: { error: { code: 'WORKFLOW_RUN_NOT_FOUND', message: 'no run' } } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === '/api/workspace/runner-hosts') return json(200, { data: [connectedHost], total: 1 });
      if (u.pathname === '/api/projects/app/workflows') {
        workflowKinds.push(u.searchParams.get('kind') ?? '');
        return json(200, { workflows });
      }
      if (u.pathname === '/api/projects/app/workflow-runs' && init?.method === 'POST') {
        starts.push(JSON.parse(String(init.body)));
        const answer = startAnswers.shift() ?? startAnswer;
        return json(answer.status, answer.body);
      }
      if (u.pathname.startsWith('/api/projects/app/workflow-runs/') && !init?.method) {
        return json(runRead.status, runRead.body);
      }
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

async function render(input: WorkflowRunInput = BRIEF): Promise<void> {
  const request = {
    kind: 'workflow-run-place',
    props: { input },
    onSubmit: () => {},
    onCancel: () => {},
  } as ModalRequest<'workflow-run-place'>;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client: qc }, createElement(WorkflowRunPlace, { request, onClose: (r: unknown) => closed.push(r) })),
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
const draftBox = () => q<HTMLInputElement>('[data-workflow-run-place-draft]');
const hostOption = () => q<HTMLInputElement>('[data-workflow-run-place-option="a"] input');
const localOption = () => q<HTMLInputElement>('[data-workflow-run-place-option="local"] input');
const workflowOption = (id: string) => q<HTMLInputElement>(`[data-workflow-run-place-workflow="${id}"] input`);
const submit = () => q<HTMLButtonElement>('[data-workflow-run-place-submit]');

describe('workflow-run-place window (M66 k4f5501k, 2.1.129)', () => {
  it('[ac:ac-lista-briefow-ma-przy-briefie-akcje-r] lists the workflows for `input.kind`, each with its name and description; nothing starts before a choice', async () => {
    workflows = [wf(), wf({ workflowProject: 'wf-review', name: 'Review', description: 'Reviews a brief.' })];
    await render();
    expect(workflowKinds).toEqual(['briefs']);
    expect(q('[data-workflow-run-place-workflow="wf-impl"]')?.textContent).toContain('Implements a brief step by step.');
    expect(q('[data-workflow-run-place-workflow="wf-review"]')?.textContent).toContain('Review');
    expect(submit()!.disabled).toBe(true);
  });

  it('[section:k4f5501k] an unavailable workflow is greyed with its reason; `WORKFLOW_NOT_RELEASED` carries `Open releases`', async () => {
    const assign = vi.spyOn(workflowRunPlaceNavigation, 'assign').mockImplementation(() => {});
    workflows = [
      wf({ workflowProject: 'wf-new', available: false, release: null, reason: { code: 'WORKFLOW_NOT_RELEASED' } }),
      wf({ workflowProject: 'wf-node', available: false, reason: { code: 'WORKFLOW_DESCRIPTION_INVALID' } }),
    ];
    await render();
    expect(workflowOption('wf-new')!.disabled).toBe(true);
    expect(q('[data-workflow-run-place-workflow="wf-node"]')?.textContent).toContain('missing or invalid');
    expect(q('[data-workflow-run-place-open-releases="wf-node"]')).toBeNull();
    await click(q('[data-workflow-run-place-open-releases="wf-new"]'));
    expect(assign).toHaveBeenCalledWith(projectReleasesHref('wf-new'));
  });

  it('[section:k4f5501k] an empty list is an empty state with `Create Workflow project`', async () => {
    const assign = vi.spyOn(workflowRunPlaceNavigation, 'assign').mockImplementation(() => {});
    workflows = [];
    await render();
    await click(q('[data-workflow-run-place-create-workflow]'));
    expect(assign).toHaveBeenCalledWith(CREATE_WORKFLOW_PROJECT_HREF);
  });

  it('[section:k4f5501k] `Locally` is selected first and starts the run with `{ workflowProject, input }`; the window closes with the start\'s answer', async () => {
    await render();
    expect(localOption()!.checked).toBe(true);
    expect(timeoutField()!.disabled).toBe(true);
    expect(newRunBox()!.checked).toBe(false);
    expect(draftBox()!.checked).toBe(false);
    await click(workflowOption('wf-impl'));
    await click(submit());
    expect(starts).toEqual([{ workflowProject: 'wf-impl', input: BRIEF }]);
    expect(closed).toEqual([{ place: 'local', started: { id: 'r-1', threadId: 'wf-1', state: 'running' } }]);
    expect(orders).toEqual([]);
  });

  it('[section:k4f5501k] the settings form starts from `default`; only values that differ go to the start, with `draft` and `new`', async () => {
    workflows = [
      wf({
        settings: [
          { key: 'review', type: 'boolean', default: true },
          { key: 'rounds', type: 'integer', default: 2, minimum: 1, maximum: 5 },
          { key: 'mode', type: 'string', default: 'fast', enum: ['fast', 'slow'] },
        ],
      }),
    ];
    await render();
    await click(workflowOption('wf-impl'));
    const roundsField = q<HTMLInputElement>('[data-workflow-run-place-setting="rounds"] input');
    expect(roundsField!.value).toBe('2');
    await type(roundsField, '3');
    await click(q('[data-workflow-run-place-setting="review"] input'));
    await click(draftBox());
    await click(newRunBox());
    await click(submit());
    expect(starts).toEqual([{ workflowProject: 'wf-impl', input: BRIEF, settings: { review: false, rounds: 3 }, draft: true, new: true }]);
  });

  it('[section:k4f5501k] a refused local start shows the route\'s message in the window, which stays open', async () => {
    startAnswer = { status: 409, body: { error: { code: 'WORKFLOW_RUNNING', message: 'a workflow loop is already running' } } };
    await render();
    await click(workflowOption('wf-impl'));
    await click(submit());
    expect(closed).toEqual([]);
    expect(q('[data-workflow-run-place-error]')?.textContent).toBe('a workflow loop is already running');
  });

  it('[entity:remote-run-request] a host orders a Remote Run with the Workflow project, the artifact and the host; `Draft` is inactive with a host', async () => {
    workflows = [wf({ settings: [{ key: 'rounds', type: 'integer', default: 2 }] })];
    await render();
    await click(workflowOption('wf-impl'));
    await click(hostOption());
    expect(draftBox()!.disabled).toBe(true);
    expect(timeoutField()!.disabled).toBe(false);
    await click(submit());
    expect(orders).toEqual([{ workflow: 'wf-impl', artifact: BRIEF.path, host: 'a' }]);
    expect(starts).toEqual([]);
    expect(closed).toEqual([{ place: 'run', run: { runId: '01jrun', host: { id: 'a', name: 'Box A' } } }]);
  });

  it('[section:k4f5501k] a host order carries the settings as strings, the time limit and `new` when given', async () => {
    workflows = [wf({ settings: [{ key: 'rounds', type: 'integer', default: 2 }] })];
    await render();
    await click(workflowOption('wf-impl'));
    await type(q<HTMLInputElement>('[data-workflow-run-place-setting="rounds"] input'), '4');
    await click(hostOption());
    await type(timeoutField(), '45');
    await click(newRunBox());
    await click(submit());
    expect(orders).toEqual([
      { workflow: 'wf-impl', artifact: BRIEF.path, settings: { rounds: '4' }, host: 'a', timeoutMinutes: 45, new: true },
    ]);
  });

  it('[section:k4f5501k] a timeout that is not a positive number is refused in the window; nothing is ordered', async () => {
    await render();
    await click(workflowOption('wf-impl'));
    await click(hostOption());
    await type(timeoutField(), '0');
    await click(submit());
    expect(orders).toEqual([]);
    expect(closed).toEqual([]);
    expect(q('[data-workflow-run-place-error]')?.textContent).toContain('Timeout (minutes)');
  });

  it('[section:k4f5501k] a refused order shows the route\'s message in the window, which stays open', async () => {
    orderAnswer = { status: 422, body: { error: { code: 'RUN_HOST_NO_RUNS', message: 'This host does not take Remote Runs.' } } };
    await render();
    await click(workflowOption('wf-impl'));
    await click(hostOption());
    await click(submit());
    expect(closed).toEqual([]);
    expect(q('[data-workflow-run-place-error]')?.textContent).toBe('This host does not take Remote Runs.');
  });
});

describe('workflow-run-place window — „Queue run” (M66 k4f5501k, 2.2.43)', () => {
  const RUNNING = { status: 409, body: { error: { code: 'WORKFLOW_RUNNING', message: 'a workflow loop is already running' } } };
  const queueRun = () => q<HTMLButtonElement>('[data-workflow-run-place-queue-run]');

  it('[ac:ac-okno-workflow-run-place-przy-odmowie] a `WORKFLOW_RUNNING` refusal of a local start, also with `Draft`, carries „Queue run”, which repeats the same start with `queue: true`; admitted, the window closes with „Run queued ({ahead} ahead)” and no thread', async () => {
    const success = vi.spyOn(toast, 'success').mockImplementation(() => {});
    startAnswers = [RUNNING, { status: 202, body: { data: { id: 'r-2', state: 'deferred', deferred: { ahead: 2 } } } }];
    await render();
    await click(workflowOption('wf-impl'));
    await click(draftBox());
    await click(submit());
    expect(closed).toEqual([]);
    expect(q('[data-workflow-run-place-error]')?.textContent).toBe('a workflow loop is already running');
    expect(queueRun()?.textContent).toBe('Queue run');
    await click(queueRun());
    expect(starts).toEqual([
      { workflowProject: 'wf-impl', input: BRIEF, draft: true },
      { workflowProject: 'wf-impl', input: BRIEF, draft: true, queue: true },
    ]);
    expect(success).toHaveBeenCalledWith('Run queued (2 ahead)');
    expect(closed).toEqual([{ place: 'local', started: { id: 'r-2', state: 'deferred', deferred: { ahead: 2 } } }]);
    expect((closed[0] as { started: { threadId?: string } }).started.threadId).toBeUndefined();
  });

  it('[ac:ac-okno-workflow-run-place-przy-odmowie] an admission without a count takes `ahead` from the run\'s read (`queuePosition.ahead`)', async () => {
    const success = vi.spyOn(toast, 'success').mockImplementation(() => {});
    startAnswers = [RUNNING, { status: 202, body: { data: { id: 'r-3', state: 'deferred' } } }];
    runRead = { status: 200, body: { data: { id: 'r-3', state: 'deferred', queuePosition: { ahead: 4, kind: 'new' } } } };
    await render();
    await click(workflowOption('wf-impl'));
    await click(submit());
    await click(queueRun());
    expect(success).toHaveBeenCalledWith('Run queued (4 ahead)');
    expect(closed).toEqual([{ place: 'local', started: { id: 'r-3', state: 'deferred' } }]);
  });

  it('[ac:ac-okno-workflow-run-place-przy-odmowie] a queued start that ran at once (`threadId`) closes as before, without the queue toast', async () => {
    const success = vi.spyOn(toast, 'success').mockImplementation(() => {});
    startAnswers = [RUNNING, { status: 202, body: { data: { id: 'r-1', threadId: 'wf-1', state: 'running' } } }];
    await render();
    await click(workflowOption('wf-impl'));
    await click(submit());
    await click(queueRun());
    expect(success).not.toHaveBeenCalled();
    expect(closed).toEqual([{ place: 'local', started: { id: 'r-1', threadId: 'wf-1', state: 'running' } }]);
  });

  it('[ac:ac-okno-workflow-run-place-przy-odmowie] another refusal carries no „Queue run”: the route\'s message, the window stays open', async () => {
    startAnswer = { status: 404, body: { error: { code: 'WORKFLOW_INPUT_NOT_FOUND', message: 'The input does not exist.' } } };
    await render();
    await click(workflowOption('wf-impl'));
    await click(submit());
    expect(closed).toEqual([]);
    expect(q('[data-workflow-run-place-error]')?.textContent).toBe('The input does not exist.');
    expect(queueRun()).toBeNull();
  });

  it('[ac:ac-okno-workflow-run-place-przy-odmowie] a refused „Queue run” shows the route\'s message in the window, which stays open', async () => {
    startAnswers = [RUNNING, { status: 409, body: { error: { code: 'WORKFLOW_RUN_DEFERRED', message: 'The run is already queued.' } } }];
    await render();
    await click(workflowOption('wf-impl'));
    await click(submit());
    await click(queueRun());
    expect(closed).toEqual([]);
    expect(q('[data-workflow-run-place-error]')?.textContent).toBe('The run is already queued.');
    expect(queueRun()).toBeNull();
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
