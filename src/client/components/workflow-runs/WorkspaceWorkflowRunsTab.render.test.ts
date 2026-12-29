// @vitest-environment happy-dom
/**
 * 2.1.161 (M66 L5 `k4f5501k` „Sloty” and „Stan”, M53 `dw2o8n3x`) — the
 * „Workflow runs” tab of the chat list screen: the rows of
 * `GET /api/workspace/workflow-runs` in one set of columns for a local run and
 * a Remote Run, „Gone” / „State unknown”, the poll thresholds 5 s / 30 s,
 * „Load older” with the cursors `beforeLocal` and `beforeRun`, the footer
 * links, and where a click on a row leads. Only the network and the router's
 * `navigate` are stubbed.
 *
 * 2.2.8 (Brief §12.3): the shell's status icon at the start of a row, the time
 * column (relative start, full date in the tooltip, live counter, duration),
 * and the click of any row without a thread here through `openTabItem`.
 *
 * 2.2.43 (M66 L5 „Sloty”, `hh5isgym`, `5mi1wft5`, `ewp8o2w6`): the `deferred`
 * and `not-started` rows of this tab and of the project's list
 * (`WorkflowRunsList`, ui-view `workflow-runs-list`), with „Cancel”.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkflowRunRow } from '../../../shared/entities.js';
import type { WorkflowRunListRow, WorkflowRunsListResponse } from '../../../shared/workflow-runs.js';

const nav = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('../../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api-core.js')>()),
  PROJECT_ID: 'app',
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => nav.navigate,
}));

import {
  ALL_REMOTE_RUNS_LABEL,
  ALL_WORKFLOW_RUNS_LABEL,
  WORKSPACE_WORKFLOW_RUNS_EMPTY,
  WORKSPACE_WORKFLOW_RUNS_LOAD_OLDER,
  WorkspaceWorkflowRunsTab,
  workflowRunDuration,
  workflowRunRowStatus,
  workspaceWorkflowRunItemKey,
  workspaceWorkflowRunsPollInterval,
} from './WorkspaceWorkflowRunsTab.js';
import { WorkflowRunsList } from './WorkflowRunsList.js';
import {
  WORKSPACE_WORKFLOW_RUNS_WINDOW,
  nextWorkspaceWorkflowRunsCursor,
  workspaceWorkflowRunsKey,
  workspaceWorkflowRunsUrl,
} from '../../lib/workflow-runs-api.js';
import { CHAT_LIST_TAB_CONTRIBUTIONS, chatListTabContributions } from '../../chat/threadKindContributions.js';
import { useChatStore } from '../../state/chat.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE = '/api/workspace/workflow-runs';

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

/** A row whose state could not be read: no `state`, the given `readError`. */
function unreadable(id: string, code: string): WorkflowRunRow {
  const row: WorkflowRunRow = { ...remote(id), readError: { code, message: `${code} message` } };
  delete row.state;
  return row;
}

let answers: Record<string, WorkflowRunRow[]>;
/** The answer of the project's list `GET /api/workflow-runs?limit=200`. */
let listRows: WorkflowRunListRow[];
let fetchMock: ReturnType<typeof vi.fn>;
let container: HTMLDivElement;
let root: Root;
let qc: QueryClient;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const listRequests = () =>
  fetchMock.mock.calls.map(([url]) => String(url)).filter((u) => u === BASE || u.startsWith(`${BASE}?`));

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount() {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(WorkspaceWorkflowRunsTab)));
  });
  await flush();
}

const rowEl = (id: string) => container.querySelector<HTMLButtonElement>(`[data-workspace-workflow-run="${id}"]`)!;
const cell = (id: string, column: string) => rowEl(id).querySelector(`[data-column="${column}"]`)!.textContent;

async function click(el: Element | null) {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

beforeEach(() => {
  answers = { '': [] };
  fetchMock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u === BASE || u.startsWith(`${BASE}?`)) {
      const qs = decodeURIComponent(u.slice(BASE.length).replace(/^\?/, ''));
      return json({ data: answers[qs] ?? [] });
    }
    if (u.startsWith('/api/workflow-runs?')) {
      const body: WorkflowRunsListResponse = { data: listRows, total: listRows.length, runs: [], dirIgnored: false, unignoreLine: '' };
      return json(body);
    }
    if (u.endsWith('/stop')) return json({ data: { state: 'not-started', cancelled: true } });
    return json({});
  });
  listRows = [];
  vi.stubGlobal('fetch', fetchMock);
  nav.navigate.mockReset();
  useChatStore.setState({ chatOpen: true, chatScreen: 'list', chatListTab: 'workflow-runs', chatThreadId: null, chatTabItem: null });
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

describe('Workflow runs tab — contribution (M66 k4f5501k, M53 dw2o8n3x)', () => {
  it('[entity:m66-requires-m53] M66 contributes the always-visible „Workflow runs” list tab', () => {
    expect(CHAT_LIST_TAB_CONTRIBUTIONS.map((t) => [t.id, t.label])).toEqual([['workflow-runs', 'Workflow runs']]);
    expect(chatListTabContributions().map((t) => t.id)).toEqual(['workflow-runs']);
    expect(CHAT_LIST_TAB_CONTRIBUTIONS[0]!.Body).toBe(WorkspaceWorkflowRunsTab);
  });
});

describe('Workflow runs tab — rows (M66 k4f5501k)', () => {
  it('[ac:ac-zakladka-workflow-runs-pokazuje-przeb] a local run and a Remote Run show in the same columns, newest first', async () => {
    answers[''] = [
      local('l-1', { draft: true, state: 'running', projectName: 'App' }),
      remote('r-1', { state: 'queued', where: { kind: 'remote', hostId: 'h-9', hostName: 'box-9' }, projectId: 'other', projectName: 'Other' }),
    ];
    await mount();
    expect(listRequests()).toEqual([BASE]);
    const ids = [...container.querySelectorAll('[data-workspace-workflow-run]')].map((r) => r.getAttribute('data-workspace-workflow-run'));
    expect(ids).toEqual(['l-1', 'r-1']);
    const columns = (id: string) => [...rowEl(id).querySelectorAll('[data-column]')].map((c) => c.getAttribute('data-column')).sort();
    expect(columns('l-1')).toEqual(columns('r-1'));
    expect(columns('l-1')).toEqual(['draft', 'input', 'project', 'started', 'state', 'where', 'workflow']);

    expect(cell('l-1', 'workflow')).toBe('brief-implementation');
    expect(cell('l-1', 'input')).toBe('l-1.md');
    expect(cell('l-1', 'project')).toBe('App');
    expect(cell('l-1', 'where')).toBe('Local');
    expect(cell('l-1', 'state')).toBe('running');
    expect(cell('l-1', 'draft')).toBe('Draft');
    expect(rowEl('l-1').querySelector('[data-started-relative]')!.textContent).not.toBe('');

    expect(cell('r-1', 'workflow')).toBe('plan-execution');
    expect(cell('r-1', 'project')).toBe('Other');
    expect(cell('r-1', 'where')).toBe('box-9');
    expect(cell('r-1', 'state')).toBe('queued');
    expect(cell('r-1', 'draft')).toBe('');
  });

  it('[section:k4f5501k] „Where” of a Remote Run: `label`, then `hostName`, then `hostId`', async () => {
    answers[''] = [
      remote('r-a', { where: { kind: 'remote', hostId: 'h-1', label: 'Runner A', hostName: 'box-1' } }),
      remote('r-b', { where: { kind: 'remote', hostId: 'h-2', hostName: 'box-2' } }),
      remote('r-c', { where: { kind: 'remote', hostId: 'h-3' } }),
    ];
    await mount();
    expect(cell('r-a', 'where')).toBe('Runner A');
    expect(cell('r-b', 'where')).toBe('box-2');
    expect(cell('r-c', 'where')).toBe('h-3');
  });

  it('[section:k4f5501k] a row with `readError` shows „Gone” or „State unknown” by the codes of workspace-runs', async () => {
    answers[''] = [unreadable('r-gone', 'RUN_UNKNOWN'), unreadable('r-unknown', 'RUN_HOST_UNREACHABLE')];
    await mount();
    expect(cell('r-gone', 'state')).toBe('Gone');
    expect(cell('r-unknown', 'state')).toBe('State unknown');
  });

  it('[section:k4f5501k] an empty workspace shows the empty state', async () => {
    await mount();
    expect(container.querySelector('[data-workspace-workflow-runs-state="empty"]')!.textContent).toBe(WORKSPACE_WORKFLOW_RUNS_EMPTY);
  });

  it('[section:k4f5501k] the footer links „All workflow runs” and „All remote runs”', async () => {
    await mount();
    const all = container.querySelector<HTMLAnchorElement>('[data-workspace-workflow-runs-all-local]')!;
    const remoteAll = container.querySelector<HTMLAnchorElement>('[data-workspace-workflow-runs-all-remote]')!;
    expect(all.textContent).toBe(ALL_WORKFLOW_RUNS_LABEL);
    expect(all.getAttribute('href')).toBe('/p/app/workflow-runs');
    expect(remoteAll.textContent).toBe(ALL_REMOTE_RUNS_LABEL);
    expect(remoteAll.getAttribute('href')).toBe('/workspace/runs');
    await click(all);
    expect(nav.navigate).toHaveBeenCalledWith({ to: '/workflow-runs' });
  });
});

describe('Workflow runs tab — status icon and time column (M66 k4f5501k, M53 d9gykwf8, txnkh796)', () => {
  it('[section:k4f5501k] the spinner „Working” for local running and remote queued/preparing/running, the cloud „Needs input” for waiting, no icon otherwise', async () => {
    answers[''] = [
      local('l-run', { state: 'running' }),
      local('l-wait', { state: 'waiting' }),
      local('l-done', { state: 'done' }),
      local('l-int', { state: 'interrupted' }),
      remote('r-q', { state: 'queued' }),
      remote('r-p', { state: 'preparing' }),
      remote('r-run', { state: 'running' }),
      remote('r-done', { state: 'done' }),
      unreadable('r-unknown', 'RUN_HOST_UNREACHABLE'),
    ];
    await mount();
    const icon = (id: string) => rowEl(id).querySelector('[data-thread-row-status]')?.getAttribute('data-thread-row-status') ?? null;
    expect(icon('l-run')).toBe('working');
    expect(icon('r-q')).toBe('working');
    expect(icon('r-p')).toBe('working');
    expect(icon('r-run')).toBe('working');
    expect(icon('l-wait')).toBe('needs-input');
    expect(rowEl('l-wait').querySelector('[data-thread-row-status]')!.getAttribute('title')).toBe('Needs input');
    expect(rowEl('l-run').querySelector('[data-thread-row-status]')!.getAttribute('title')).toBe('Working');
    expect(icon('l-done')).toBeNull();
    expect(icon('l-int')).toBeNull();
    expect(icon('r-done')).toBeNull();
    expect(icon('r-unknown')).toBeNull();
  });

  it('[section:k4f5501k] the time column: relative start, the full date and time in the tooltip', async () => {
    const createdAt = new Date(Date.now() - 5 * 60_000 - 5_000).toISOString();
    answers[''] = [local('l-1', { state: 'interrupted', createdAt })];
    await mount();
    const started = rowEl('l-1').querySelector('[data-column="started"]')!;
    expect(started.querySelector('[data-started-relative]')!.textContent).toBe('5m ago');
    expect(started.getAttribute('title')).toBe(new Date(createdAt).toLocaleString());
    expect(started.querySelector('[data-elapsed-clock]')).toBeNull();
    expect(started.querySelector('[data-run-duration]')).toBeNull();
  });

  it('[section:txnkh796] while „Working” the time column adds a live m:ss counter from createdAt', async () => {
    const createdAt = new Date(Date.now() - 65_000).toISOString();
    answers[''] = [remote('r-1', { state: 'running', createdAt })];
    await mount();
    const clock = rowEl('r-1').querySelector('[data-column="started"] [data-elapsed-clock]')!;
    expect(clock.textContent).toMatch(/^1:0[5-9]$/);
  });

  it('[section:k4f5501k] done with finishedAt adds the duration; done without it shows the start alone', async () => {
    answers[''] = [
      local('l-1', { state: 'done', createdAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:02:05.000Z' }),
      local('l-2', { state: 'done', createdAt: '2026-12-01T09:00:00.000Z' }),
      remote('r-1', { state: 'done', createdAt: '2026-12-01T08:00:00.000Z', finishedAt: '2026-12-01T09:30:07.000Z' }),
    ];
    await mount();
    expect(rowEl('l-1').querySelector('[data-run-duration]')!.textContent).toBe('2:05');
    expect(rowEl('r-1').querySelector('[data-run-duration]')!.textContent).toBe('1:30:07');
    expect(rowEl('l-2').querySelector('[data-run-duration]')).toBeNull();
    expect(rowEl('l-2').querySelector('[data-elapsed-clock]')).toBeNull();
    expect(rowEl('l-2').querySelector('[data-started-relative]')!.textContent).not.toBe('');
  });

  it('[section:k4f5501k] the status and duration rules as functions', () => {
    expect(workflowRunRowStatus(local('l', { state: 'running' }))).toBe('working');
    expect(workflowRunRowStatus(remote('r', { state: 'waiting' }))).toBe('needs-input');
    expect(workflowRunRowStatus(remote('r', { state: 'interrupted' }))).toBeNull();
    expect(workflowRunDuration(local('l', { state: 'interrupted', finishedAt: '2026-12-01T10:05:00.000Z' }))).toBeNull();
    expect(workflowRunDuration(local('l', { state: 'done', finishedAt: '2026-12-01T10:00:42.000Z' }))).toBe('0:42');
  });
});

describe('Workflow runs tab — Load older (M66 k4f5501k „Stan”)', () => {
  it('[section:k4f5501k] „Load older” reads the next window with `beforeLocal` and `beforeRun` of the oldest loaded rows', async () => {
    const window1: WorkflowRunRow[] = [];
    for (let i = 0; i < WORKSPACE_WORKFLOW_RUNS_WINDOW; i += 1) {
      const minute = String(59 - i).padStart(2, '0');
      const createdAt = `2026-12-01T10:${minute}:00.000Z`;
      window1.push(i % 2 === 0 ? local(`l-${i}`, { createdAt }) : remote(`r-${i}`, { createdAt }));
    }
    answers[''] = window1;
    const beforeLocal = '2026-12-01T10:11:00.000Z,app,l-48';
    const beforeRun = 'r-49';
    answers[`beforeLocal=${beforeLocal}&beforeRun=${beforeRun}`] = [local('l-old', { createdAt: '2026-11-30T10:00:00.000Z' })];
    await mount();
    const more = container.querySelector('[data-workspace-workflow-runs-load-older]');
    expect(more!.textContent).toBe(WORKSPACE_WORKFLOW_RUNS_LOAD_OLDER);
    await click(more);
    expect(listRequests()).toContain(workspaceWorkflowRunsUrl({ beforeLocal, beforeRun }));
    expect(rowEl('l-old')).not.toBeNull();
    // The second window is shorter than the route's default: the end of the list.
    expect(container.querySelector('[data-workspace-workflow-runs-load-older]')).toBeNull();
  });

  it('[section:k4f5501k] after „Load older” a new run on top of the first window leaves no gap: the row pushed out of window 1 is read by window 2', async () => {
    const window1: WorkflowRunRow[] = [];
    for (let i = 0; i < WORKSPACE_WORKFLOW_RUNS_WINDOW; i += 1) {
      const minute = String(59 - i).padStart(2, '0');
      const createdAt = `2026-12-01T10:${minute}:00.000Z`;
      window1.push(i % 2 === 0 ? local(`l-${i}`, { createdAt }) : remote(`r-${i}`, { createdAt }));
    }
    answers[''] = window1;
    // Window 2 at the cursors of the first window as first read.
    answers['beforeLocal=2026-12-01T10:11:00.000Z,app,l-48&beforeRun=r-49'] = [
      local('l-old', { createdAt: '2026-11-30T10:00:00.000Z' }),
    ];
    await mount();
    await click(container.querySelector('[data-workspace-workflow-runs-load-older]'));
    expect(rowEl('l-old')).not.toBeNull();
    expect(rowEl('r-49')).not.toBeNull();

    // A new run arrives: the first window shifts and `r-49` falls out of it.
    answers[''] = [local('l-new', { createdAt: '2026-12-01T11:00:00.000Z' }), ...window1.slice(0, -1)];
    answers['beforeLocal=2026-12-01T10:11:00.000Z,app,l-48&beforeRun=r-47'] = [
      remote('r-49', { createdAt: '2026-12-01T10:10:00.000Z' }),
      local('l-old', { createdAt: '2026-11-30T10:00:00.000Z' }),
    ];
    await act(async () => {
      await qc.refetchQueries({ queryKey: workspaceWorkflowRunsKey(), exact: true });
    });
    await flush();

    expect(listRequests()).toContain(workspaceWorkflowRunsUrl({ beforeLocal: '2026-12-01T10:11:00.000Z,app,l-48', beforeRun: 'r-47' }));
    const ids = [...container.querySelectorAll('[data-workspace-workflow-run]')].map((r) => r.getAttribute('data-workspace-workflow-run'));
    expect(ids[0]).toBe('l-new');
    expect(ids.filter((id) => id === 'r-49')).toEqual(['r-49']);
    expect(ids.filter((id) => id === 'l-old')).toEqual(['l-old']);
    expect(ids).toHaveLength(WORKSPACE_WORKFLOW_RUNS_WINDOW + 2);
  });

  it('[section:k4f5501k] a window shorter than the default has no „Load older”', async () => {
    answers[''] = [local('l-1')];
    await mount();
    expect(container.querySelector('[data-workspace-workflow-runs-load-older]')).toBeNull();
  });

  it('[section:k4f5501k] the cursors and the key: a source with no loaded row keeps no cursor', () => {
    expect(nextWorkspaceWorkflowRunsCursor([remote('r-1'), remote('r-2')])).toEqual({ beforeRun: 'r-2' });
    expect(nextWorkspaceWorkflowRunsCursor([local('l-1', { createdAt: '2026-12-01T10:00:00.000Z' })])).toEqual({
      beforeLocal: '2026-12-01T10:00:00.000Z,app,l-1',
    });
    expect(workspaceWorkflowRunsKey()).toEqual(['workspace-workflow-runs', { beforeLocal: undefined, beforeRun: undefined }]);
    expect(workspaceWorkflowRunsKey({ beforeRun: 'r-2' })).toEqual(['workspace-workflow-runs', { beforeLocal: undefined, beforeRun: 'r-2' }]);
  });
});

describe('Workflow runs tab — polling (M66 k4f5501k, M55 odxso9ah)', () => {
  it('[section:odxso9ah] 5 s while a row is non-terminal, 30 s while one is „State unknown”, off otherwise', () => {
    const unknownRow = unreadable('u-1', 'RUN_HOST_UNREACHABLE');
    const goneRow = unreadable('u-2', 'RUN_UNKNOWN');
    expect(workspaceWorkflowRunsPollInterval([local('l', { state: 'running' })])).toBe(5_000);
    expect(workspaceWorkflowRunsPollInterval([remote('r', { state: 'queued' })])).toBe(5_000);
    expect(workspaceWorkflowRunsPollInterval([remote('r', { state: 'preparing' })])).toBe(5_000);
    expect(workspaceWorkflowRunsPollInterval([remote('r', { state: 'running' }), unknownRow])).toBe(5_000);
    expect(workspaceWorkflowRunsPollInterval([local('l', { state: 'waiting' }), unknownRow])).toBe(30_000);
    expect(workspaceWorkflowRunsPollInterval([goneRow, local('l', { state: 'waiting' }), remote('r', { state: 'interrupted' })])).toBe(false);
    expect(workspaceWorkflowRunsPollInterval([])).toBe(false);
  });

  it('[section:k4f5501k] 2.2.43: a local deferred row is non-terminal, a local not-started row is terminal', () => {
    expect(workspaceWorkflowRunsPollInterval([local('l', { state: 'deferred' })])).toBe(5_000);
    expect(workspaceWorkflowRunsPollInterval([local('l', { state: 'not-started' })])).toBe(false);
    expect(workspaceWorkflowRunsPollInterval([local('l', { state: 'not-started' }), remote('r', { state: 'done' })])).toBe(false);
  });
});

const stopRequests = () =>
  fetchMock.mock.calls
    .filter(([url, init]) => String(url).endsWith('/stop') && (init as RequestInit | undefined)?.method === 'POST')
    .map(([url]) => String(url));

describe('Workflow runs tab — queued and not-started rows (2.2.43, M66 k4f5501k)', () => {
  it('[ac:ac-wiersz-deferred-w-zakladce-workflow-r] a deferred row has the „Working” icon and a live counter from createdAt', async () => {
    const createdAt = new Date(Date.now() - 65_000).toISOString();
    answers[''] = [local('l-q', { state: 'deferred', queuePosition: { ahead: 2, kind: 'start' }, createdAt })];
    await mount();
    const icon = rowEl('l-q').querySelector('[data-thread-row-status]')!;
    expect(icon.getAttribute('data-thread-row-status')).toBe('working');
    expect(icon.getAttribute('title')).toBe('Working');
    expect(rowEl('l-q').querySelector('[data-column="started"] [data-elapsed-clock]')!.textContent).toMatch(/^1:0[5-9]$/);
    expect(workflowRunRowStatus(local('l', { state: 'deferred' }))).toBe('working');
  });

  it('[ac:ac-wiersz-deferred-w-zakladce-workflow-r-2] a deferred row: „Queued · {ahead} ahead” in the state column and „Local” in „Where”', async () => {
    answers[''] = [local('l-q', { state: 'deferred', queuePosition: { ahead: 3, kind: 'start' } }), remote('r-q', { state: 'queued' })];
    await mount();
    expect(cell('l-q', 'state')).toBe('Queued · 3 ahead');
    expect(cell('l-q', 'where')).toBe('Local');
    // The Remote Run's `queued` has neither the count nor „Local”.
    expect(cell('r-q', 'state')).toBe('queued');
    expect(cell('r-q', 'where')).toBe('Runner A');
    expect(rowEl('r-q').querySelector('[data-workspace-workflow-run-cancel]')).toBeNull();
  });

  it('[section:ewp8o2w6] „Cancel” of a deferred row posts stop in the run’s project and invalidates the three prefixes, without opening the row', async () => {
    answers[''] = [
      local('l-q', { state: 'deferred', queuePosition: { ahead: 0, kind: 'start' } }),
      local('l-s', { state: 'deferred', queuePosition: { ahead: 1, kind: 'start' }, projectId: 'other', projectName: 'Other' }),
    ];
    await mount();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const cancel = rowEl('l-q').querySelector('[data-workspace-workflow-run-cancel]')!;
    expect(cancel.textContent).toBe('Cancel');
    await click(cancel);
    expect(stopRequests()).toEqual(['/api/workflow-runs/l-q/stop']);
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([['workflow-run'], ['workflow-runs'], ['workspace-workflow-runs']]));
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(useChatStore.getState().chatTabItem).toBeNull();

    await click(rowEl('l-s').querySelector('[data-workspace-workflow-run-cancel]'));
    expect(stopRequests()).toEqual(['/api/workflow-runs/l-q/stop', '/api/projects/other/workflow-runs/l-s/stop']);
  });

  it('[section:5mi1wft5] a not-started row: „Not started”, no icon, the refusal’s code or „Cancelled” in the tooltip, no action', async () => {
    answers[''] = [
      local('l-ref', { state: 'not-started', queueExit: { exit: 'refused', code: 'WORKFLOW_NOT_RELEASED', message: 'No release.' } }),
      local('l-can', { state: 'not-started', queueExit: { exit: 'cancelled' } }),
    ];
    await mount();
    for (const id of ['l-ref', 'l-can']) {
      expect(cell(id, 'state')).toBe('Not started');
      expect(rowEl(id).querySelector('[data-thread-row-status]')).toBeNull();
      expect(rowEl(id).querySelector('[data-elapsed-clock]')).toBeNull();
      expect(rowEl(id).querySelector('button')).toBeNull();
    }
    expect(rowEl('l-ref').querySelector('[data-column="state"]')!.getAttribute('title')).toContain('WORKFLOW_NOT_RELEASED');
    expect(rowEl('l-can').querySelector('[data-column="state"]')!.getAttribute('title')).toBe('Cancelled');
  });

  it('[ac:ac-wiersz-zakladki-workflow-runs-pozycji] an entry refused at dequeue turns into „Not started” by polling, without a user action', async () => {
    answers[''] = [local('l-q', { state: 'deferred', queuePosition: { ahead: 0, kind: 'start' } })];
    await mount();
    expect(cell('l-q', 'state')).toBe('Queued · 0 ahead');
    // The deferred row keeps the window polling (no file, no WS event).
    expect(workspaceWorkflowRunsPollInterval(answers['']!)).toBe(5_000);
    answers[''] = [local('l-q', { state: 'not-started', queueExit: { exit: 'refused', code: 'WORKFLOW_RUNNING_ELSEWHERE' } })];
    await act(async () => {
      await qc.refetchQueries({ queryKey: workspaceWorkflowRunsKey(), exact: true });
    });
    await flush();
    expect(cell('l-q', 'state')).toBe('Not started');
    expect(rowEl('l-q').querySelector('[data-column="state"]')!.getAttribute('title')).toBe('WORKFLOW_RUNNING_ELSEWHERE');
    expect(rowEl('l-q').querySelector('[data-workspace-workflow-run-cancel]')).toBeNull();
    expect(stopRequests()).toEqual([]);
  });

  it('[section:5mi1wft5] a resume with a refused trace keeps the file’s state, with the refusal’s code in the tooltip', async () => {
    answers[''] = [local('l-r', { state: 'interrupted', threadId: 'wt-r', queueExit: { exit: 'refused', code: 'WORKFLOW_NOT_RELEASED' } })];
    await mount();
    expect(cell('l-r', 'state')).toBe('interrupted');
    expect(rowEl('l-r').querySelector('[data-column="state"]')!.getAttribute('title')).toBe('WORKFLOW_NOT_RELEASED');
  });

  it('[section:k4f5501k] a deferred row without threadId opens the run screen, not a thread', async () => {
    answers[''] = [local('l-q', { state: 'deferred', queuePosition: { ahead: 0, kind: 'start' } })];
    await mount();
    await click(rowEl('l-q'));
    expect(useChatStore.getState().chatScreen).toBe('tab-item');
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: 'local:app:l-q' });
    expect(useChatStore.getState().chatThreadId).toBeNull();
  });
});

function listRow(id: string, over: Partial<WorkflowRunListRow> = {}): WorkflowRunListRow {
  return {
    id,
    workflowProject: 'brief-implementation',
    input: { kind: 'briefs', projectId: 'app', path: `${id}.md` },
    createdAt: '2026-12-01T10:00:00.000Z',
    state: 'done',
    commitCount: 0,
    ...over,
  };
}

async function mountList() {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(WorkflowRunsList)));
  });
  await flush();
}

const listRowEl = (id: string) => container.querySelector(`[data-workflow-run-row="${id}"]`)!;
const listBadge = (id: string) => listRowEl(id).querySelector('[data-workflow-run-state-badge]')!;

describe('Workflow runs list — queued and not-started rows (2.2.43, M66 k4f5501k)', () => {
  it('[ac:ac-lista-przebiegow-pokazuje-wiersz-defe] a deferred row shows the number of entries ahead of it', async () => {
    listRows = [listRow('l-q', { state: 'deferred', queuePosition: { ahead: 4, kind: 'start' } })];
    await mountList();
    expect(listBadge('l-q').textContent).toBe('Queued · 4 ahead');
    expect(listBadge('l-q').getAttribute('data-workflow-run-state-badge')).toBe('deferred');
  });

  it('[section:ewp8o2w6] „Cancel” of a deferred row posts stop and invalidates the three prefixes', async () => {
    listRows = [listRow('l-q', { state: 'deferred', queuePosition: { ahead: 0, kind: 'start' } }), listRow('l-d')];
    await mountList();
    expect(container.querySelector('[data-workflow-run-row-cancel="l-d"]')).toBeNull();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await click(container.querySelector('[data-workflow-run-row-cancel="l-q"] button'));
    expect(stopRequests()).toEqual(['/api/workflow-runs/l-q/stop']);
    const keys = invalidate.mock.calls.map(([f]) => (f as { queryKey: unknown[] }).queryKey);
    expect(keys).toEqual(expect.arrayContaining([['workflow-run'], ['workflow-runs'], ['workspace-workflow-runs']]));
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('[section:5mi1wft5] a not-started row: „Not started” with the refusal’s code or „Cancelled” in the tooltip, no action', async () => {
    listRows = [
      listRow('l-ref', { state: 'not-started', queueExit: { exit: 'refused', code: 'WORKFLOW_NOT_RELEASED' } }),
      listRow('l-can', { state: 'not-started', queueExit: { exit: 'cancelled' } }),
      listRow('l-int', { state: 'interrupted', queueExit: { exit: 'refused', code: 'WORKFLOW_NOT_RELEASED' } }),
    ];
    await mountList();
    expect(listBadge('l-ref').textContent).toBe('Not started');
    expect(listBadge('l-ref').getAttribute('title')).toBe('WORKFLOW_NOT_RELEASED');
    expect(listBadge('l-can').textContent).toBe('Not started');
    expect(listBadge('l-can').getAttribute('title')).toBe('Cancelled');
    expect(container.querySelector('[data-workflow-run-row-cancel="l-ref"]')).toBeNull();
    expect(container.querySelector('[data-workflow-run-row-open-thread]')).toBeNull();
    // A resume with a refused trace keeps the file's state.
    expect(listBadge('l-int').textContent).toBe('interrupted');
    expect(listBadge('l-int').getAttribute('title')).toBe('WORKFLOW_NOT_RELEASED');
  });

  it('[section:k4f5501k] a row without threadId has no „Open thread”; a click opens the run’s report', async () => {
    listRows = [listRow('l-q', { state: 'deferred', queuePosition: { ahead: 0, kind: 'start' } })];
    await mountList();
    expect(container.querySelector('[data-workflow-run-row-open-thread]')).toBeNull();
    await click(container.querySelector('[data-workflow-run-open-report="l-q"]'));
    expect(nav.navigate).toHaveBeenCalledWith({ to: '/workflow-runs/$id', params: { id: 'l-q' } });
    expect(useChatStore.getState().chatThreadId).toBeNull();
  });
});

describe('Workflow runs tab — click (M66 k4f5501k)', () => {
  it('[ac:ac-klik-w-przebieg-biezacego-projektu-z] a run of the current project with a thread here opens its workflow thread in the overlay', async () => {
    answers[''] = [local('l-1', { threadId: 'wt-1' })];
    await mount();
    await click(rowEl('l-1'));
    expect(useChatStore.getState().chatThreadId).toBe('wt-1');
    expect(useChatStore.getState().chatScreen).toBe('thread');
    expect(useChatStore.getState().chatTabItem).toBeNull();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('[section:k4f5501k] a run of the current project without a thread opens the run screen through openTabItem', async () => {
    answers[''] = [local('l-2')];
    await mount();
    await click(rowEl('l-2'));
    expect(useChatStore.getState().chatScreen).toBe('tab-item');
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: workspaceWorkflowRunItemKey(local('l-2')) });
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('[section:k4f5501k] a local run of another project, even with a thread there, opens the run screen through openTabItem', async () => {
    const row = local('l-3', { projectId: 'other', projectName: 'Other', threadId: 'wt-other' });
    answers[''] = [row];
    await mount();
    await click(rowEl('l-3'));
    expect(useChatStore.getState().chatScreen).toBe('tab-item');
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: 'local:other:l-3' });
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('[section:k4f5501k] a Remote Run opens the run screen through openTabItem', async () => {
    answers[''] = [remote('01JREMOTE0000000000000001')];
    await mount();
    await click(rowEl('01JREMOTE0000000000000001'));
    expect(useChatStore.getState().chatScreen).toBe('tab-item');
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: 'remote:app:01JREMOTE0000000000000001' });
    expect(nav.navigate).not.toHaveBeenCalled();
  });
});
