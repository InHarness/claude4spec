// @vitest-environment happy-dom
/**
 * 2.2.8 (Brief §12.4, M66 L5 `k4f5501k` „Sloty”) — the run screen, the item
 * screen of the „Workflow runs” tab: the header (workflow, status icon, state,
 * time), the body (input, project, „Where”, `Draft`, start, `finishedAt`,
 * duration, `endReason`, `outcome`, „Gone” / „State unknown”), `startedAt` and
 * `deadline` of a Remote Run from `GET /api/workspace/runs?runId=…`, „Open
 * page”, no Cancel / Continue / „Answer…”, and the fallback of a key that
 * resolves to no run. Only the network, the router's `navigate`, the document
 * load and the new tab are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkflowRunRow } from '../../../shared/entities.js';
import type { RemoteRunRow } from '../../../shared/runs.js';

const nav = vi.hoisted(() => ({ navigate: vi.fn(), documentLoads: [] as string[] }));

vi.mock('../../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api-core.js')>()),
  PROJECT_ID: 'app',
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => nav.navigate,
}));
vi.mock('../../lib/document-nav.js', () => ({
  navigateDocument: (href: string) => {
    nav.documentLoads.push(href);
  },
}));

import {
  OPEN_RUN_PAGE_LABEL,
  WorkflowRunScreen,
  WorkflowRunScreenTitle,
  findWorkspaceWorkflowRun,
  parseWorkspaceWorkflowRunItemKey,
} from './WorkflowRunScreen.js';
import { remoteRunTab, workspaceWorkflowRunItemKey } from './WorkspaceWorkflowRunsTab.js';
import { WorkflowRunPage, workflowRunQueueLine } from './WorkflowRunPage.js';
import type { WorkflowRunDetail, WorkflowRunQueuedDetail } from '../../../shared/workflow-runs.js';
import { CHAT_LIST_TAB_CONTRIBUTIONS, chatTabItemScreen } from '../../chat/threadKindContributions.js';
import { workspaceWorkflowRunsKey, workspaceWorkflowRunsUrl } from '../../lib/workflow-runs-api.js';
import {
  REMOTE_RUNS_ACTIVE_POLL_MS,
  REMOTE_RUNS_UNKNOWN_POLL_MS,
  remoteRunKey,
} from '../workspace-runs/remote-runs-shared.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LIST = '/api/workspace/workflow-runs';
const RUNS = '/api/workspace/runs';

function local(id: string, over: Partial<WorkflowRunRow> = {}): WorkflowRunRow {
  return {
    where: { kind: 'local' },
    id,
    projectId: 'app',
    projectName: 'App',
    workflowProject: 'brief-implementation',
    input: { kind: 'briefs', projectId: 'app', path: `${id}.md` },
    state: 'done',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...over,
  };
}

function remote(id: string, over: Partial<WorkflowRunRow> = {}): WorkflowRunRow {
  return {
    where: { kind: 'remote', hostId: 'h-1', label: 'Runner A' },
    id,
    projectId: 'app',
    projectName: 'App',
    workflowProject: 'plan-execution',
    input: { kind: 'plans', projectId: 'app', path: `${id}.md` },
    state: 'done',
    createdAt: '2026-12-01T09:00:00.000Z',
    ...over,
  };
}

let rows: WorkflowRunRow[];
let remoteRows: RemoteRunRow[];
let details: Record<string, WorkflowRunDetail | WorkflowRunQueuedDetail>;
let fetchMock: ReturnType<typeof vi.fn>;
let container: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let onMissing: ReturnType<typeof vi.fn<() => void>>;
const openTab = vi.spyOn(remoteRunTab, 'open');

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const requests = () => fetchMock.mock.calls.map(([url]) => String(url));

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(itemKey: string) {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement('div', { 'data-title': '' }, createElement(WorkflowRunScreenTitle, { itemKey })),
        createElement(WorkflowRunScreen, { itemKey, onMissing }),
      ),
    );
  });
  await flush();
}

const field = (name: string) => container.querySelector(`[data-field="${name}"] [data-field-value]`)?.textContent ?? null;
const header = (name: string) => container.querySelector(`[data-title] [data-header="${name}"]`);

beforeEach(() => {
  rows = [];
  remoteRows = [];
  details = {};
  fetchMock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u === LIST || u.startsWith(`${LIST}?`)) return json({ data: rows });
    const detailId = /^\/api\/workflow-runs\/([^/?]+)$/.exec(u)?.[1];
    if (detailId) {
      const d = details[decodeURIComponent(detailId)];
      return d ? json({ data: d }) : json({ error: { code: 'WORKFLOW_RUN_NOT_FOUND', message: 'No such run.' } }, 404);
    }
    if (u.startsWith(`${RUNS}?`)) return json({ data: remoteRows, total: remoteRows.length });
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  nav.navigate.mockReset();
  nav.documentLoads = [];
  openTab.mockReset();
  openTab.mockImplementation(() => {});
  onMissing = vi.fn<() => void>();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  qc.clear();
  vi.unstubAllGlobals();
});

describe('Run screen — contribution (M66 k4f5501k, M53 oder1nd8)', () => {
  it('[section:k4f5501k] the „Workflow runs” tab contributes the run screen as its item screen', () => {
    expect(CHAT_LIST_TAB_CONTRIBUTIONS[0]!.ItemScreen?.Body).toBe(WorkflowRunScreen);
    expect(chatTabItemScreen('workflow-runs')?.screen.Body).toBe(WorkflowRunScreen);
  });

  it('[section:k4f5501k] the item key round-trips and finds its row among the windows', () => {
    const row = remote('01JREMOTE', { projectId: 'other' });
    const key = workspaceWorkflowRunItemKey(row);
    expect(parseWorkspaceWorkflowRunItemKey(key)).toEqual({ where: 'remote', projectId: 'other', id: '01JREMOTE' });
    expect(parseWorkspaceWorkflowRunItemKey('nonsense')).toBeNull();
    expect(findWorkspaceWorkflowRun([[local('a')], undefined, [row]], key)).toBe(row);
    expect(findWorkspaceWorkflowRun([[local('a')]], 'local:app:b')).toBeNull();
  });
});

describe('Run screen — header and body (M66 k4f5501k)', () => {
  it('[section:k4f5501k] a local run: header with workflow, state and time; body with input, project, Where, Draft, start, finishedAt, duration, endReason', async () => {
    rows = [
      local('l-1', {
        draft: true,
        state: 'done',
        createdAt: '2026-12-01T10:00:00.000Z',
        finishedAt: '2026-12-01T10:02:05.000Z',
        endReason: 'completed',
      }),
    ];
    await mount('local:app:l-1');
    expect(header('workflow')!.textContent).toBe('brief-implementation');
    expect(header('state')!.textContent).toBe('done');
    expect(header('time')!.querySelector('[data-column="started"]')).not.toBeNull();
    expect(field('input')).toBe('l-1.md');
    expect(field('project')).toBe('App');
    expect(field('where')).toBe('Local');
    expect(field('draft')).toBe('Draft');
    expect(field('start')).not.toBeNull();
    expect(field('finishedAt')).not.toBeNull();
    expect(field('duration')).toBe('2:05');
    expect(field('endReason')).toBe('completed');
    expect(field('outcome')).toBeNull();
    expect(container.querySelector('[data-remote-run-times]')).toBeNull();
    expect(requests().some((u) => u.startsWith(RUNS))).toBe(false);
    expect(onMissing).not.toHaveBeenCalled();
  });

  it('[section:k4f5501k] a running run shows the „Working” icon in the header', async () => {
    rows = [local('l-run', { state: 'running', createdAt: new Date(Date.now() - 5_000).toISOString() })];
    await mount('local:app:l-run');
    expect(container.querySelector('[data-title] [data-thread-row-status]')!.getAttribute('data-thread-row-status')).toBe('working');
    expect(field('duration')).toBeNull();
  });

  it('[section:k4f5501k] a Remote Run adds startedAt and deadline from GET /api/workspace/runs filtered by runId, and its outcome', async () => {
    rows = [remote('01JREMOTE', { outcome: 'success', endReason: 'done' })];
    remoteRows = [
      {
        runId: '01JREMOTE',
        createdAt: '2026-12-01T09:00:00.000Z',
        host: { hostId: 'h-1' },
        state: 'finished',
        startedAt: '2026-12-01T09:00:10.000Z',
        deadline: '2026-12-01T11:00:10.000Z',
      },
    ];
    await mount('remote:app:01JREMOTE');
    expect(requests()).toContain(`${RUNS}?runId=01JREMOTE`);
    expect(field('where')).toBe('Runner A');
    expect(field('outcome')).toBe('success');
    expect(field('endReason')).toBe('done');
    expect(field('startedAt')).not.toBeNull();
    expect(field('deadline')).not.toBeNull();
  });

  it('[section:k4f5501k] a row with readError shows „Gone” or „State unknown”', async () => {
    const gone: WorkflowRunRow = { ...remote('r-gone'), readError: { code: 'RUN_UNKNOWN', message: 'gone' } };
    delete gone.state;
    const unknown: WorkflowRunRow = { ...remote('r-unk'), readError: { code: 'RUN_HOST_UNREACHABLE', message: 'down' } };
    delete unknown.state;
    rows = [gone, unknown];
    await mount('remote:app:r-gone');
    expect(container.querySelector('[data-workflow-run-screen] [data-read-error]')!.textContent).toBe('Gone');
    expect(header('state')!.textContent).toBe('Gone');
    act(() => root.unmount());
    root = createRoot(container);
    await mount('remote:app:r-unk');
    expect(container.querySelector('[data-workflow-run-screen] [data-read-error]')!.textContent).toBe('State unknown');
  });

  it('[section:k4f5501k] the screen has no Cancel, Continue or „Answer…”', async () => {
    rows = [remote('01JREMOTE', { state: 'running' })];
    await mount('remote:app:01JREMOTE');
    const labels = [...container.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual([OPEN_RUN_PAGE_LABEL]);
  });
});

describe('Run screen — start queue (2.2.43, M66 k4f5501k, hh5isgym, 5mi1wft5)', () => {
  it('[section:hh5isgym] a local `deferred` run shows „Queued · {ahead} ahead” in the header and the body, with the „Working” icon', async () => {
    rows = [local('l-q', { state: 'deferred', queuePosition: { ahead: 3, kind: 'start' }, createdAt: new Date(Date.now() - 5_000).toISOString() })];
    await mount('local:app:l-q');
    expect(header('state')!.textContent).toBe('Queued · 3 ahead');
    expect(field('queue')).toBe('Queued · 3 ahead');
    expect(container.querySelector('[data-title] [data-thread-row-status]')!.getAttribute('data-thread-row-status')).toBe('working');
    expect(container.querySelector('[data-workflow-instance-tree]')).toBeNull();
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual([OPEN_RUN_PAGE_LABEL]);
  });

  it('[section:5mi1wft5] a `not-started` run shows the refusal\'s code and message, or „Cancelled”', async () => {
    rows = [
      local('l-ref', { state: 'not-started', queueExit: { exit: 'refused', code: 'WORKFLOW_NOT_RELEASED', message: 'No release.' } }),
      local('l-can', { state: 'not-started', queueExit: { exit: 'cancelled' } }),
    ];
    await mount('local:app:l-ref');
    expect(header('state')!.textContent).toBe('Not started');
    expect(field('queue')).toBe('WORKFLOW_NOT_RELEASED: No release.');
    act(() => root.unmount());
    root = createRoot(container);
    await mount('local:app:l-can');
    expect(field('queue')).toBe('Cancelled');
  });

  it('[section:5mi1wft5] a resume\'s refused trace keeps the file\'s state and shows the code; a run without queue data has no queue field', async () => {
    rows = [local('l-int', { state: 'interrupted', queueExit: { exit: 'refused', code: 'WORKFLOW_NOT_RELEASED' } }), local('l-d')];
    await mount('local:app:l-int');
    expect(header('state')!.textContent).toBe('interrupted');
    expect(field('queue')).toBe('WORKFLOW_NOT_RELEASED');
    act(() => root.unmount());
    root = createRoot(container);
    await mount('local:app:l-d');
    expect(field('queue')).toBeNull();
  });

  it('the queue line: position, refusal, cancelled new start; a cancelled resume shows nothing', () => {
    expect(workflowRunQueueLine({ state: 'deferred', queuePosition: { ahead: 0, kind: 'start' } })).toBe('Queued · 0 ahead');
    expect(workflowRunQueueLine({ state: 'not-started', queueExit: { exit: 'refused', code: 'X', message: 'Why.' } })).toBe('X: Why.');
    expect(workflowRunQueueLine({ state: 'not-started', queueExit: { exit: 'cancelled' } })).toBe('Cancelled');
    expect(workflowRunQueueLine({ state: 'waiting', queueExit: { exit: 'cancelled' } })).toBeNull();
    expect(workflowRunQueueLine({ state: 'done' })).toBeNull();
  });
});

describe('Workflow run page — start queue (2.2.43, M66 k4f5501k)', () => {
  async function mountPage(id: string) {
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(WorkflowRunPage, { id })));
    });
    await flush();
  }
  const resumeButton = () =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Resume') as HTMLButtonElement | undefined;

  it('[section:hh5isgym] a new start in `deferred` (detail without a file): „Queued · {ahead} ahead”, „Resume” inactive, no instance tree', async () => {
    details['q-1'] = {
      id: 'q-1',
      workflowProject: 'brief-implementation',
      input: { kind: 'briefs', projectId: 'app', path: 'q-1.md' },
      createdAt: '2026-12-01T10:00:00.000Z',
      state: 'deferred',
      queuePosition: { ahead: 2, kind: 'start' },
    };
    await mountPage('q-1');
    const page = container.querySelector('[data-workflow-run-page-state]')!;
    expect(page.getAttribute('data-workflow-run-page-state')).toBe('deferred');
    expect(page.hasAttribute('data-workflow-run-fileless')).toBe(true);
    expect(container.querySelector('[data-workflow-run-queue-line]')?.textContent).toBe('Queued · 2 ahead');
    expect(resumeButton()?.disabled).toBe(true);
    expect(container.querySelector('[data-workflow-run-tree]')).toBeNull();
    expect(container.querySelector('[data-workflow-run-decisions]')).toBeNull();
    expect(container.querySelector('[data-workflow-run-state-badge]')?.textContent).toBe('Queued');
  });

  it('[section:5mi1wft5] a new start\'s trace (`not-started`, no file): the refusal\'s code and message or „Cancelled”, no tree, no „Resume”', async () => {
    details['q-2'] = {
      id: 'q-2',
      workflowProject: 'brief-implementation',
      input: { kind: 'briefs', projectId: 'app', path: 'q-2.md' },
      createdAt: '2026-12-01T10:00:00.000Z',
      state: 'not-started',
      queueExit: { exit: 'refused', code: 'WORKFLOW_NOT_RELEASED', message: 'No release.' },
    };
    await mountPage('q-2');
    expect(container.querySelector('[data-workflow-run-queue-line]')?.textContent).toBe('WORKFLOW_NOT_RELEASED: No release.');
    expect(resumeButton()).toBeUndefined();
    expect(container.querySelector('[data-workflow-run-tree]')).toBeNull();
    expect(container.querySelector('[data-workflow-run-state-badge]')?.textContent).toBe('Not started');
    act(() => root.unmount());
    root = createRoot(container);
    details['q-2'] = { ...details['q-2']!, queueExit: { exit: 'cancelled' } };
    qc.clear();
    await mountPage('q-2');
    expect(container.querySelector('[data-workflow-run-queue-line]')?.textContent).toBe('Cancelled');
  });

  it('[section:k4f5501k] a queued resume (`deferred` with a file) keeps its instance tree; „Resume” is inactive', async () => {
    details['r-1'] = {
      $schemaVersion: 3,
      id: 'r-1',
      workflowProject: 'brief-implementation',
      release: 'v1',
      releaseSha: 'b'.repeat(40),
      input: { kind: 'briefs', projectId: 'app', path: 'r-1.md' },
      createdAt: '2026-12-01T10:00:00.000Z',
      createdBy: 'me',
      baseSha: 'aaaaaaaaaaaa',
      cursor: 'planner',
      done: false,
      nodes: { planner: { status: 'done', attempt: 1 } },
      waiting: null,
      decisions: [],
      state: 'deferred',
      threads: [],
      queuePosition: { ahead: 1, kind: 'resume' },
    } as unknown as WorkflowRunDetail;
    await mountPage('r-1');
    expect(container.querySelector('[data-workflow-run-queue-line]')?.textContent).toBe('Queued · 1 ahead');
    expect(resumeButton()?.disabled).toBe(true);
    expect(container.querySelector('[data-workflow-run-tree]')).not.toBeNull();
  });
});

describe('Run screen — Open page (M66 k4f5501k)', () => {
  it('[section:k4f5501k] a local run of this project opens its workflow run page through the router', async () => {
    rows = [local('l-1')];
    await mount('local:app:l-1');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-workflow-run-open-page]')!.click();
    });
    expect(nav.navigate).toHaveBeenCalledWith({ to: '/workflow-runs/$id', params: { id: 'l-1' } });
    expect(openTab).not.toHaveBeenCalled();
  });

  it('[section:k4f5501k] a local run of another project opens its workflow run page in that project', async () => {
    rows = [local('l-3', { projectId: 'other', projectName: 'Other' })];
    await mount('local:other:l-3');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-workflow-run-open-page]')!.click();
    });
    expect(nav.documentLoads).toEqual(['/p/other/workflow-runs/l-3']);
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('[section:k4f5501k] a Remote Run opens its page (workspace-run) in a new tab', async () => {
    rows = [remote('01JREMOTE')];
    await mount('remote:app:01JREMOTE');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-workflow-run-open-page]')!.click();
    });
    expect(openTab).toHaveBeenCalledWith('/workspace/runs/01JREMOTE');
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(nav.documentLoads).toEqual([]);
  });
});

/** The poll intervals the observers of a cached query would use now (each `refetchInterval` applied to the query). */
function pollIntervalsOf(queryKey: readonly unknown[]): unknown[] {
  const query = qc.getQueryCache().find({ queryKey, exact: true });
  if (!query) return [];
  return query.observers.map((o) => {
    const interval = o.options.refetchInterval;
    return typeof interval === 'function' ? (interval as (q: typeof query) => unknown)(query) : interval;
  });
}

describe('Run screen — cache (M66 k4f5501k „Stan”, M55 odxso9ah)', () => {
  const FIRST = workspaceWorkflowRunsKey({});

  it('[section:k4f5501k] [section:odxso9ah] while the screen is open the tab\'s first window re-reads by the M55 thresholds: non-terminal row', async () => {
    rows = [local('l-run', { state: 'running', createdAt: new Date(Date.now() - 5_000).toISOString() })];
    await mount('local:app:l-run');
    const intervals = pollIntervalsOf(FIRST);
    expect(intervals.length).toBeGreaterThan(0);
    expect(new Set(intervals)).toEqual(new Set([REMOTE_RUNS_ACTIVE_POLL_MS]));
  });

  it('[section:k4f5501k] [section:odxso9ah] a remote queued/preparing row is non-terminal too', async () => {
    rows = [remote('01JQ', { state: 'preparing' })];
    await mount('remote:app:01JQ');
    expect(new Set(pollIntervalsOf(FIRST))).toEqual(new Set([REMOTE_RUNS_ACTIVE_POLL_MS]));
  });

  it('[section:k4f5501k] [section:odxso9ah] a „State unknown” row without a non-terminal one re-reads at the slower threshold', async () => {
    const unknown: WorkflowRunRow = { ...remote('r-unk'), readError: { code: 'RUN_HOST_UNREACHABLE', message: 'down' } };
    delete unknown.state;
    rows = [unknown, local('l-w', { state: 'waiting' })];
    await mount('remote:app:r-unk');
    expect(new Set(pollIntervalsOf(FIRST))).toEqual(new Set([REMOTE_RUNS_UNKNOWN_POLL_MS]));
  });

  it('[section:k4f5501k] only terminal or waiting rows: no polling; a closed screen leaves no observer', async () => {
    rows = [local('l-1'), local('l-2', { state: 'waiting' })];
    await mount('local:app:l-1');
    expect(new Set(pollIntervalsOf(FIRST))).toEqual(new Set([false]));
    act(() => root.unmount());
    root = createRoot(container);
    expect(pollIntervalsOf(FIRST)).toEqual([]);
  });

  it('[section:k4f5501k] [section:odxso9ah] a row only in an older window stays on the screen after the tab closes: its window is observed and polled', async () => {
    const cursor = { beforeLocal: '2026-12-01T10:00:00.000Z,app,l-1' };
    const OLDER = workspaceWorkflowRunsKey(cursor);
    const olderUrl = workspaceWorkflowRunsUrl(cursor);
    const oldRow = local('l-old', { state: 'running', createdAt: new Date(Date.now() - 5_000).toISOString() });
    rows = [local('l-1')];
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u === olderUrl) return json({ data: [oldRow] });
      if (u === LIST || u.startsWith(`${LIST}?`)) return json({ data: rows });
      return json({});
    });
    qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 20 } } });
    // The tab read the older window after „Load older” and has since unmounted: the entry has no observer.
    qc.setQueryData(OLDER, [oldRow]);
    await mount('local:app:l-old');
    expect(container.querySelector('[data-workflow-run-screen]')).not.toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    await act(async () => {
      await qc.refetchQueries({ queryKey: FIRST, exact: true });
    });
    await flush();
    expect(onMissing).not.toHaveBeenCalled();
    expect(field('input')).toBe('l-old.md');
    expect(qc.getQueryData(OLDER)).toEqual([oldRow]);
    const intervals = pollIntervalsOf(OLDER);
    expect(intervals.length).toBeGreaterThan(0);
    expect(new Set(intervals)).toEqual(new Set([REMOTE_RUNS_ACTIVE_POLL_MS]));
  });

  it('[section:odxso9ah] a Remote Run\'s page key re-reads by that key\'s thresholds', async () => {
    rows = [remote('01JREMOTE', { state: 'running' })];
    remoteRows = [
      { runId: '01JREMOTE', createdAt: '2026-12-01T09:00:00.000Z', host: { hostId: 'h-1' }, state: 'running' },
    ];
    await mount('remote:app:01JREMOTE');
    expect(pollIntervalsOf(remoteRunKey('01JREMOTE'))).toEqual([REMOTE_RUNS_ACTIVE_POLL_MS]);
  });
});

describe('Run screen — missing item (M53 oder1nd8)', () => {
  it('[section:k4f5501k] a key that resolves to no run falls back to the list', async () => {
    rows = [local('l-1')];
    await mount('local:app:gone');
    expect(onMissing).toHaveBeenCalled();
  });
});
