// @vitest-environment happy-dom
/**
 * 2.1.124 (M55 L5 `odxso9ah`, ui-view `workspace-runs`) — the workspace screen
 * `/workspace/runs`: the Remote Runs of this workspace read from
 * `GET /api/workspace/runs` in cursor windows (`before`), the host labels from
 * `GET /api/workspace/runner-hosts`; the states `runs-loading`, `runs-empty`,
 * `runs-error`, `runs-filter-empty`; the `Active / Finished / All` filter over
 * the loaded windows and „Load older” (2.1.127); the runId column (short label
 * linking to the run page, full runId in the tooltip and the copy button), the
 * report `code` of a failed row, the „continues” and „Superseded by” links to
 * run pages; the shadow labels and actions, the waiting handoff, „Gone” /
 * „State unknown”, rows without a task; the poll interval 5 s / 30 s / off and
 * the host label.
 *
 * The screen and its hooks are rendered; only the network (`fetch`) and the
 * clipboard are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  LOAD_OLDER_LABEL,
  RUNS_EMPTY_MESSAGE,
  RUNS_FILTER_EMPTY_MESSAGE,
  WorkspaceRunsPage,
} from './workspace-runs/WorkspaceRunsPage.js';
import {
  CANCEL_RUN_LABEL,
  GONE_LABEL,
  OPEN_SHADOW_LABEL,
  REMOTE_RUNS_ACTIVE_POLL_MS,
  REMOTE_RUNS_UNKNOWN_POLL_MS,
  SHADOW_ACCEPTED_LABEL,
  SHADOW_FILTERED_LABEL,
  SHADOW_MISSING_LABEL,
  SHADOW_PENDING_LABEL,
  SHADOW_SUPERSEDED_LABEL,
  STATE_UNKNOWN_LABEL,
  hostLabelOf,
  matchesRunsShow,
  remoteRunsPollInterval,
} from './workspace-runs/remote-runs-shared.js';
import type { RemoteRunRow } from '../lib/workspace-runs-api.js';
import type { RunnerHostResponse } from '../lib/runner-hosts.js';
import { type WorkspaceRunsShow, shortRunId, workspaceRunHref, workspaceShadowsHref } from '../lib/workspace-shadows.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RUNS = '/api/workspace/runs';

function run(runId: string, over: Partial<RemoteRunRow> = {}): RemoteRunRow {
  return {
    runId,
    createdAt: '2026-12-01T10:00:00.000Z',
    projectId: 'app',
    workflow: 'brief-implementation',
    artifact: { kind: 'brief', projectId: 'app', path: `briefs/${runId}.md` },
    host: { hostId: 'h-1', label: 'Runner A' },
    state: 'finished',
    outcome: 'completed',
    ...over,
  };
}

function host(over: Partial<RunnerHostResponse> = {}): RunnerHostResponse {
  return {
    id: 'rec-1',
    url: 'https://runner.example',
    label: null,
    token: { isSet: true, last4: 'abcd' },
    binding: { hostId: 'h-1', hostName: 'runner-box' } as RunnerHostResponse['binding'],
    status: 'connected',
    statusSince: '2026-12-01T10:00:00.000Z',
    lastEventAt: null,
    lastError: null,
    restartedAt: null,
    ...over,
  };
}

/** The answer of `GET /api/workspace/runs` by its query string (`''`, `before=…`, `runId=…`). */
let windows: Record<string, { status: number; body: unknown } | 'pending'>;
let fetchMock: ReturnType<typeof vi.fn>;
let container: HTMLDivElement;
let root: Root;
let qc: QueryClient;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const runsRequests = () =>
  fetchMock.mock.calls.map(([url]) => String(url)).filter((u) => u === RUNS || u.startsWith(`${RUNS}?`));

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(show?: WorkspaceRunsShow, onShowChange?: (show: WorkspaceRunsShow | undefined) => void) {
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client: qc }, createElement(WorkspaceRunsPage, { show, onShowChange })),
    );
  });
  await flush();
}

const shownIds = () =>
  Array.from(container.querySelectorAll<HTMLElement>('[data-testid="remote-run-row"]')).map((r) => r.getAttribute('data-run-id'));

const unknownRow = (runId: string) =>
  run(runId, { state: undefined, outcome: undefined, readError: { code: 'RUN_HOST_UNREACHABLE', message: 'Host unreachable.' } });
const goneRow = (runId: string) =>
  run(runId, { state: undefined, outcome: undefined, readError: { code: 'RUN_UNKNOWN', message: 'Gone.' } });
const waitingRow = (runId: string) =>
  run(runId, { handoff: { summary: 'Q?', decisions: [], conflicts: [], commits: [], runState: 'waiting' } });

const rowOf = (runId: string, scope: ParentNode = container) =>
  scope.querySelector<HTMLElement>(`[data-testid="remote-run-row"][data-run-id="${runId}"]`);

beforeEach(() => {
  windows = { '': { status: 200, body: { data: [], total: 0 } } };
  fetchMock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.startsWith('/api/workspace/runner-hosts')) return json({ data: [host()], total: 1 });
    if (u === RUNS || u.startsWith(`${RUNS}?`)) {
      const qs = u.slice(RUNS.length).replace(/^\?/, '');
      const answer = windows[decodeURIComponent(qs)] ?? { status: 200, body: { data: [], total: 0 } };
      if (answer === 'pending') return new Promise<Response>(() => {});
      return json(answer.body, answer.status);
    }
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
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

describe('/workspace/runs — screen states (ui-view workspace-runs, 2.1.124)', () => {
  it('[entity:workspace-runs] `runs-loading` while the first window is read', async () => {
    windows[''] = 'pending';
    await mount();
    expect(container.querySelector('[data-testid="runs-loading"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="runs-empty"]')).toBeNull();
  });

  it('[entity:workspace-runs] `runs-empty`: no Remote Run in the workspace', async () => {
    await mount();
    expect(container.querySelector('[data-testid="runs-empty"]')?.textContent).toContain(RUNS_EMPTY_MESSAGE);
    expect(runsRequests()).toEqual([RUNS]);
  });

  it('[entity:workspace-runs] `runs-error`: the route\'s message', async () => {
    windows[''] = { status: 500, body: { error: { code: 'INTERNAL', message: 'registry unreadable' } } };
    await mount();
    expect(container.querySelector('[data-testid="runs-error"]')?.textContent).toContain('registry unreadable');
  });
});

describe('/workspace/runs — windows and „Load older” (2.1.127)', () => {
  it('[entity:workspace-runs] „Load older” reads the next window with `before` = the runId of the last row', async () => {
    windows[''] = { status: 200, body: { data: [run('r-1'), run('r-2')], total: 3 } };
    windows['before=r-2'] = { status: 200, body: { data: [run('r-3')], total: 3 } };
    await mount();
    const older = container.querySelector<HTMLButtonElement>('[data-testid="runs-load-older"]')!;
    expect(older?.textContent).toBe(LOAD_OLDER_LABEL);
    await act(async () => {
      older.click();
    });
    await flush();
    expect(runsRequests()).toContain(`${RUNS}?before=r-2`);
    expect(rowOf('r-3')).not.toBeNull();
    // All loaded, no filter: the action is gone.
    expect(container.querySelector('[data-testid="runs-load-older"]')).toBeNull();
  });

  it('[entity:workspace-runs] the list reads no `runId` filter and highlights no row', async () => {
    windows[''] = { status: 200, body: { data: [run('r-1')], total: 1 } };
    await mount();
    expect(runsRequests()).toEqual([RUNS]);
    expect(container.querySelector('[data-testid="linked-run"]')).toBeNull();
    expect(container.querySelector('[data-highlighted]')).toBeNull();
  });
});

describe('/workspace/runs — Active / Finished / All filter (2.1.127)', () => {
  const mixed = () => ({
    status: 200,
    body: {
      data: [
        run('r-q', { state: 'queued', outcome: undefined }),
        run('r-p', { state: 'preparing', outcome: undefined }),
        run('r-r', { state: 'running', outcome: undefined }),
        unknownRow('r-u'),
        run('r-f'),
        goneRow('r-g'),
        waitingRow('r-w'),
      ],
      total: 7,
    },
  });

  it('[ac:ac-filtr-active-listy-remote-runow-pokaz] `Active` shows the rows in a non-terminal state', async () => {
    windows[''] = mixed();
    await mount('active');
    for (const id of ['r-q', 'r-p', 'r-r']) expect(rowOf(id)).not.toBeNull();
  });

  it('[ac:ac-filtr-active-listy-remote-runow-pokaz-2] `Active` shows a „State unknown” row', async () => {
    windows[''] = mixed();
    await mount('active');
    expect(rowOf('r-u')).not.toBeNull();
  });

  it('[ac:ac-filtr-active-listy-remote-runow-ukryw] `Active` hides the rows in a terminal state', async () => {
    windows[''] = mixed();
    await mount('active');
    expect(shownIds()).toEqual(['r-q', 'r-p', 'r-r', 'r-u']);
    for (const id of ['r-f', 'r-g', 'r-w']) expect(rowOf(id)).toBeNull();
  });

  it('[ac:ac-filtr-finished-listy-remote-runow-pok] `Finished` shows the rows in a terminal state, „Gone” included', async () => {
    windows[''] = mixed();
    await mount('finished');
    expect(rowOf('r-f')).not.toBeNull();
    expect(rowOf('r-g')).not.toBeNull();
    for (const id of ['r-q', 'r-p', 'r-r', 'r-u']) expect(rowOf(id)).toBeNull();
  });

  it('[ac:ac-filtr-finished-listy-remote-runow-pok-2] `Finished` shows a `finished` row whose `runState` is `waiting`', async () => {
    windows[''] = mixed();
    await mount('finished');
    expect(rowOf('r-w')).not.toBeNull();
    expect(matchesRunsShow(waitingRow('x'), 'finished')).toBe(true);
    expect(matchesRunsShow(waitingRow('x'), 'active')).toBe(false);
  });

  it('[entity:workspace-runs] All (no `show`) shows every loaded row; the filter adds no query', async () => {
    windows[''] = mixed();
    await mount();
    expect(shownIds()).toEqual(['r-q', 'r-p', 'r-r', 'r-u', 'r-f', 'r-g', 'r-w']);
    expect(container.querySelector('[data-testid="runs-filter"]')?.getAttribute('data-show')).toBe('all');
    expect(runsRequests()).toEqual([RUNS]);
  });

  it('[entity:workspace-runs] the toggle filters the loaded rows and reports the choice for `?show`', async () => {
    windows[''] = mixed();
    const picks: Array<WorkspaceRunsShow | undefined> = [];
    await mount(undefined, (s) => picks.push(s));
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="runs-filter-active"]')!.click();
    });
    expect(shownIds()).toEqual(['r-q', 'r-p', 'r-r', 'r-u']);
    expect(container.querySelector('[data-testid="runs-filter-active"]')?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="runs-filter-all"]')!.click();
    });
    expect(shownIds()).toHaveLength(7);
    expect(picks).toEqual(['active', undefined]);
    expect(runsRequests()).toEqual([RUNS]);
  });

  it('[ac:ac-filtr-listy-remote-runow-ktory-nie-zo] a filter that leaves no loaded row shows `runs-filter-empty` with „Load older”', async () => {
    windows[''] = { status: 200, body: { data: [run('r-f1'), run('r-f2')], total: 3 } };
    windows['before=r-f2'] = { status: 200, body: { data: [run('r-a', { state: 'running', outcome: undefined })], total: 3 } };
    await mount('active');
    const empty = container.querySelector<HTMLElement>('[data-testid="runs-filter-empty"]')!;
    expect(empty.textContent).toContain(RUNS_FILTER_EMPTY_MESSAGE);
    expect(container.querySelector('[data-testid="runs-empty"]')).toBeNull();
    const older = empty.querySelector<HTMLButtonElement>('[data-testid="runs-load-older"]')!;
    expect(older.textContent).toBe(LOAD_OLDER_LABEL);
    await act(async () => {
      older.click();
    });
    await flush();
    expect(runsRequests()).toContain(`${RUNS}?before=r-f2`);
    expect(shownIds()).toEqual(['r-a']);
  });

  it('[ac:ac-przefiltrowany-widok-listy-remote-run] a filtered view shows „Load older” under its rows', async () => {
    windows[''] = { status: 200, body: { data: [run('r-a', { state: 'running', outcome: undefined }), run('r-f')], total: 9 } };
    await mount('active');
    const list = container.querySelector<HTMLElement>('[data-testid="remote-runs-list"]')!;
    const older = list.querySelector<HTMLButtonElement>('[data-testid="runs-load-older"]')!;
    expect(older.textContent).toBe(LOAD_OLDER_LABEL);
    expect(older.disabled).toBe(false);
  });
});

describe('/workspace/runs — runId column and run-page links (2.1.127)', () => {
  const FULL = '01jrun00000000000000abcdefgh';

  it('[ac:ac-wiersz-listy-remote-runow-pokazuje-sk] the row shows the short runId linking to the run page, the full runId in the tooltip', async () => {
    windows[''] = { status: 200, body: { data: [run(FULL)], total: 1 } };
    await mount();
    const link = rowOf(FULL)!.querySelector<HTMLAnchorElement>('[data-testid="run-page-link"]')!;
    expect(link.textContent).toBe(shortRunId(FULL));
    expect(link.textContent).toBe('abcdefgh');
    expect(link.getAttribute('title')).toBe(FULL);
    expect(link.getAttribute('href')).toBe(workspaceRunHref(FULL));
  });

  it('[ac:ac-kopiowanie-runid-z-wiersza-listy-remo] copying the runId of a row gives the full runId', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    windows[''] = { status: 200, body: { data: [run(FULL)], total: 1 } };
    await mount();
    const copy = rowOf(FULL)!.querySelector<HTMLButtonElement>('[data-testid="run-id-copy"]')!;
    await act(async () => {
      copy.click();
    });
    await flush();
    expect(writeText).toHaveBeenCalledWith(FULL);
  });

  it('[ac:ac-wiersz-listy-remote-runow-z-raportem] a row with a `failed` report shows the report\'s code', async () => {
    windows[''] = {
      status: 200,
      body: {
        data: [
          run('r-x', {
            outcome: 'completed',
            handoff: {
              summary: 'Failed.',
              decisions: [],
              conflicts: [],
              commits: [],
              runState: 'failed',
              code: 'UNIT_CHECK_FAILED',
              message: 'The check failed twice.',
            },
          }),
        ],
        total: 1,
      },
    };
    await mount();
    const result = rowOf('r-x')!.querySelector<HTMLElement>('[data-testid="run-result"]')!;
    expect(result.querySelector('[data-testid="run-handoff-code"]')?.textContent).toBe('UNIT_CHECK_FAILED');
    // The message is on the page of the Remote Run, not in the row.
    expect(result.textContent).not.toContain('The check failed twice.');
  });

  it('[ac:ac-link-continues-w-wierszu-listy-remote] „continues” links to the page of the parent Remote Run', async () => {
    windows[''] = { status: 200, body: { data: [run('r-child', { parentRunId: FULL })], total: 1 } };
    await mount();
    const cont = rowOf('r-child')!.querySelector<HTMLElement>('[data-testid="run-continues"]')!;
    expect(cont.textContent).toContain('continues');
    const link = cont.querySelector<HTMLAnchorElement>('[data-testid="run-link"]')!;
    expect(link.getAttribute('href')).toBe(workspaceRunHref(FULL));
    expect(link.textContent).toBe(shortRunId(FULL));
    expect(link.getAttribute('title')).toBe(FULL);
  });

  it('[ac:ac-link-superseded-by-w-wierszu-listy-re] „Superseded by” links to the page of each successor', async () => {
    windows[''] = {
      status: 200,
      body: { data: [run('r-s', { shadow: { status: 'superseded', supersededBy: [FULL] } })], total: 1 },
    };
    await mount();
    const line = rowOf('r-s')!.querySelector<HTMLElement>('[data-testid="run-shadow"]')!;
    const link = line.querySelector<HTMLAnchorElement>('[data-testid="run-link"]')!;
    expect(link.getAttribute('href')).toBe(workspaceRunHref(FULL));
    expect(link.textContent).toBe('abcdefgh');
  });
});

describe('/workspace/runs — row labels and actions (2.1.124)', () => {
  const shadowOf = (runId: string) => rowOf(runId)?.querySelector<HTMLElement>('[data-testid="run-shadow"]') ?? null;

  it('[ac:ac-akcja-open-shadow-prowadzi-na-ekran-c] a visible shadow: „Open shadow” to workspaceShadowsHref(`<runId>/work`)', async () => {
    windows[''] = { status: 200, body: { data: [run('r-v', { shadow: { status: 'visible' } })], total: 1 } };
    await mount();
    const link = shadowOf('r-v')!.querySelector<HTMLAnchorElement>('[data-testid="run-open-shadow"]')!;
    expect(link.textContent).toBe(OPEN_SHADOW_LABEL);
    expect(link.getAttribute('href')).toBe(workspaceShadowsHref('r-v/work'));
  });

  it('[ac:ac-wiersz-z-cieniem-przyjetym-ma-etykiet] an accepted shadow: „Accepted”, no „Open shadow”', async () => {
    windows[''] = { status: 200, body: { data: [run('r-a', { shadow: { status: 'accepted' } })], total: 1 } };
    await mount();
    expect(shadowOf('r-a')!.textContent).toBe(SHADOW_ACCEPTED_LABEL);
    expect(shadowOf('r-a')!.querySelector('[data-testid="run-open-shadow"]')).toBeNull();
  });

  it('[entity:workspace-runs] a superseded shadow: „Superseded by” with links to the page of each continuation', async () => {
    windows[''] = {
      status: 200,
      body: { data: [run('r-s', { shadow: { status: 'superseded', supersededBy: ['r-c1', 'r-c2'] } })], total: 1 },
    };
    await mount();
    const line = shadowOf('r-s')!;
    expect(line.textContent).toContain(SHADOW_SUPERSEDED_LABEL);
    const hrefs = Array.from(line.querySelectorAll<HTMLAnchorElement>('[data-testid="run-link"]')).map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([workspaceRunHref('r-c1'), workspaceRunHref('r-c2')]);
    expect(line.querySelector('[data-testid="run-open-shadow"]')).toBeNull();
  });

  it('[ac:ac-wiersz-z-cieniem-odfiltrowanym-z-list] a filtered shadow: „Shadow not listed”, no „Open shadow”', async () => {
    windows[''] = { status: 200, body: { data: [run('r-f', { shadow: { status: 'filtered' } })], total: 1 } };
    await mount();
    expect(shadowOf('r-f')!.textContent).toBe(SHADOW_FILTERED_LABEL);
    expect(shadowOf('r-f')!.querySelector('[data-testid="run-open-shadow"]')).toBeNull();
  });

  it('[ac:ac-wiersz-z-cieniem-odrzuconym-ma-etykie] a missing shadow: „No shadow (rejected or removed)”', async () => {
    windows[''] = { status: 200, body: { data: [run('r-m', { shadow: { status: 'missing' } })], total: 1 } };
    await mount();
    expect(shadowOf('r-m')!.textContent).toBe(SHADOW_MISSING_LABEL);
    expect(shadowOf('r-m')!.querySelector('[data-testid="run-open-shadow"]')).toBeNull();
  });

  it('[ac:ac-wiersz-ze-statusem-cienia-pending-ma] a pending shadow: „Checking shadow…”, no „Open shadow”', async () => {
    windows[''] = { status: 200, body: { data: [run('r-pe', { shadow: { status: 'pending' } })], total: 1 } };
    await mount();
    expect(SHADOW_PENDING_LABEL).toBe('Checking shadow…');
    expect(shadowOf('r-pe')!.textContent).toBe(SHADOW_PENDING_LABEL);
    expect(shadowOf('r-pe')!.querySelector('[data-testid="run-open-shadow"]')).toBeNull();
  });

  it('[ac:ac-wiersz-ze-statusem-cienia-pending-nie] [ac:ac-wiersz-remote-runu-z-runstate-interru] an interrupted run with a result: Continue with a settled shadow, none with a pending one', async () => {
    const interrupted = (runId: string, status: 'visible' | 'pending') =>
      run(runId, {
        resultSha: 'abc123',
        shadow: { status },
        handoff: { summary: 'Stopped.', decisions: [], conflicts: [], commits: [], runState: 'interrupted' },
      });
    windows[''] = { status: 200, body: { data: [interrupted('r-ok', 'visible'), interrupted('r-pend', 'pending')], total: 2 } };
    await mount();
    expect(rowOf('r-ok')!.querySelector('[data-testid="run-continue"]')).not.toBeNull();
    expect(rowOf('r-pend')!.querySelector('[data-testid="run-continue"]')).toBeNull();
    expect(rowOf('r-pend')!.querySelector('[data-testid="run-open-shadow"]')).toBeNull();
  });

  it('[ac:ac-wiersz-remote-runu-zatrzymanego-na-py] [ac:ac-wiersz-remote-runu-zatrzymanego-na-py-2] a finished run whose workflow run waits: the summary and Answer…, no hint (2.1.193)', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    windows[''] = {
      status: 200,
      body: {
        data: [
          run('r-w', {
            resultSha: 'abc123',
            shadow: { status: 'visible' } as RemoteRunRow['shadow'],
            handoff: { summary: 'Stopped on a question.', decisions: [], conflicts: [], commits: [], runState: 'waiting' },
          }),
          run('r-done', {
            handoff: { summary: 'All done.', decisions: [], conflicts: [], commits: [], runState: 'finished' },
          }),
        ],
        total: 2,
      },
    };
    await mount();
    const row = rowOf('r-w')!;
    expect(row.querySelector('[data-testid="run-handoff-summary"]')?.textContent).toBe('Stopped on a question.');
    expect(row.querySelector('[data-testid="run-waiting-hint"]')).toBeNull();
    expect(row.querySelector('[data-testid="run-answer"]')).not.toBeNull();
    expect(row.querySelector('[data-testid="run-continue"]')).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    // A handoff whose run is not waiting carries no Answer….
    expect(rowOf('r-done')!.querySelector('[data-testid="run-answer"]')).toBeNull();
  });

  it('[ac:ac-wiersz-remote-runu-ktorego-runner-juz] `readError` RUN_UNKNOWN: „Gone” with the message', async () => {
    windows[''] = {
      status: 200,
      body: { data: [run('r-g', { state: undefined, readError: { code: 'RUN_UNKNOWN', message: 'The runner no longer knows this run.' } })], total: 1 },
    };
    await mount();
    const state = rowOf('r-g')!.querySelector<HTMLElement>('[data-testid="run-state"]')!;
    expect(state.querySelector('[data-testid="run-gone"]')?.textContent).toBe(GONE_LABEL);
    expect(state.textContent).toContain('The runner no longer knows this run.');
  });

  it('[ac:ac-wiersz-remote-runu-na-hoscie-nieosiag] `readError` RUN_HOST_UNREACHABLE: „State unknown” with the code', async () => {
    windows[''] = {
      status: 200,
      body: { data: [run('r-u', { state: undefined, readError: { code: 'RUN_HOST_UNREACHABLE', message: 'Host unreachable.' } })], total: 1 },
    };
    await mount();
    const state = rowOf('r-u')!.querySelector<HTMLElement>('[data-testid="run-state"]')!;
    expect(state.querySelector('[data-testid="run-state-unknown"]')?.textContent).toBe(STATE_UNKNOWN_LABEL);
    expect(state.textContent).toContain('RUN_HOST_UNREACHABLE');
  });

  it('[ac:ac-wiersz-remote-runu-z-kodem-run-record] `readError` RUN_RECORD_PENDING: „State unknown” with the code', async () => {
    windows[''] = {
      status: 200,
      body: {
        data: [run('r-p', { state: undefined, readError: { code: 'RUN_RECORD_PENDING', message: "Rekord tego Remote Runu nie został jeszcze pobrany z remote'u." } })],
        total: 1,
      },
    };
    await mount();
    const state = rowOf('r-p')!.querySelector<HTMLElement>('[data-testid="run-state"]')!;
    expect(state.querySelector('[data-testid="run-state-unknown"]')?.textContent).toBe(STATE_UNKNOWN_LABEL);
    expect(state.textContent).toContain('RUN_RECORD_PENDING');
  });

  it('[ac:ac-wiersz-remote-runu-odtworzonego-z-rek] a row without a task: empty workflow and input', async () => {
    windows[''] = {
      status: 200,
      body: { data: [run('r-n', { projectId: undefined, workflow: undefined, artifact: undefined })], total: 1 },
    };
    await mount();
    const row = rowOf('r-n')!;
    expect(row.querySelector('[data-testid="run-workflow"]')?.textContent).toBe('');
    expect(row.querySelector('[data-testid="run-input"]')?.textContent).toBe('');
  });

  it('[entity:workspace-runs] a patch input links to its patch page in a new tab (2.1.199)', async () => {
    windows[''] = {
      status: 200,
      body: { data: [run('r-pa', { artifact: { kind: 'patches', projectId: 'docs', path: 'sub/2.1.199-x.md' } })], total: 1 },
    };
    await mount();
    const link = rowOf('r-pa')!.querySelector<HTMLAnchorElement>('[data-testid="run-input"] a')!;
    expect(link.getAttribute('href')).toBe('/p/docs/patches/sub/2.1.199-x.md');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.textContent).toBe('sub/2.1.199-x.md');
  });

  it('[entity:workspace-runs] [section:9n0avtp1] in a project without the capability `pages` a patch input is its path without a link; the row stays (2.1.199)', async () => {
    const base = fetchMock.getMockImplementation() as (url: string) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string) =>
      String(url) === '/api/workspace'
        ? json({
            name: 'w',
            kind: 'home',
            lastOpenedProject: null,
            projects: [
              { id: 'docs', name: 'Docs', cwd: '/w/docs', live: true, projectType: 'codebase', projectTypeName: 'Codebase', capabilities: ['code-root'] },
            ],
          })
        : base(url),
    );
    windows[''] = {
      status: 200,
      body: { data: [run('r-pa', { artifact: { kind: 'patches', projectId: 'docs', path: 'sub/2.1.199-x.md' } })], total: 1 },
    };
    await mount();
    const row = rowOf('r-pa');
    expect(row).not.toBeNull();
    const cell = row!.querySelector<HTMLElement>('[data-testid="run-input"]')!;
    expect(cell.querySelector('a')).toBeNull();
    expect(cell.textContent).toBe('sub/2.1.199-x.md');
  });

  it('[entity:workspace-runs] a `plans` input links to its plan page in a new tab', async () => {
    windows[''] = {
      status: 200,
      body: { data: [run('r-pl', { artifact: { kind: 'plans', projectId: 'docs', path: 'p1.md' } })], total: 1 },
    };
    await mount();
    const link = rowOf('r-pl')!.querySelector<HTMLAnchorElement>('[data-testid="run-input"] a')!;
    expect(link.getAttribute('href')).toBe('/p/docs/plans/p1');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('[entity:workspace-runs] an input of another kind is its path as plain text, without a link', async () => {
    windows[''] = {
      status: 200,
      body: { data: [run('r-br', { artifact: { kind: 'briefs', projectId: 'app', path: 'b1.md' } })], total: 1 },
    };
    await mount();
    const cell = rowOf('r-br')!.querySelector<HTMLElement>('[data-testid="run-input"]')!;
    expect(cell.querySelector('a')).toBeNull();
    expect(cell.textContent).toBe('b1.md');
  });
});

describe('/workspace/runs — Cancel (2.1.124)', () => {
  it('[entity:workspace-runs] Cancel stands on `queued`, `preparing` and `running` rows and opens `remote-run-cancel` with `{ runId, state, hostLabel }`', async () => {
    windows[''] = {
      status: 200,
      body: {
        data: [
          run('r-q', { state: 'queued' }),
          run('r-p', { state: 'preparing' }),
          run('r-r', { state: 'running' }),
          run('r-f', { state: 'finished' }),
          run('r-u', { state: undefined, readError: { code: 'RUN_HOST_UNREACHABLE', message: 'x' } }),
        ],
        total: 5,
      },
    };
    const opened: Array<{ kind: string; props: unknown }> = [];
    const onModal = (e: Event) => {
      const detail = (e as CustomEvent<{ kind: string; props: unknown; onCancel: () => void }>).detail;
      opened.push({ kind: detail.kind, props: detail.props });
      detail.onCancel();
    };
    window.addEventListener('c4s:modal-open', onModal);
    try {
      await mount();
      for (const id of ['r-q', 'r-p', 'r-r']) {
        expect(rowOf(id)!.querySelector('[data-testid="run-cancel"]')?.textContent).toBe(CANCEL_RUN_LABEL);
      }
      expect(rowOf('r-f')!.querySelector('[data-testid="run-cancel"]')).toBeNull();
      expect(rowOf('r-u')!.querySelector('[data-testid="run-cancel"]')).toBeNull();
      await act(async () => {
        rowOf('r-r')!.querySelector<HTMLButtonElement>('[data-testid="run-cancel"]')!.click();
      });
      expect(opened).toEqual([
        { kind: 'remote-run-cancel', props: { runId: 'r-r', state: 'running', hostLabel: 'Runner A' } },
      ]);
    } finally {
      window.removeEventListener('c4s:modal-open', onModal);
    }
  });
});

describe('remoteRunsPollInterval (ac-widok-przestaje-ponawiac-odczyt-gdy-z)', () => {
  it('[ac:ac-widok-przestaje-ponawiac-odczyt-gdy-z] 5 s while a row is non-terminal, 30 s while one is „State unknown”, off otherwise', () => {
    const unknown = run('u', { state: undefined, readError: { code: 'RUN_HOST_UNREACHABLE', message: 'x' } });
    const gone = run('g', { state: undefined, readError: { code: 'RUN_UNKNOWN', message: 'x' } });
    expect(remoteRunsPollInterval([run('a', { state: 'running' }), unknown])).toBe(REMOTE_RUNS_ACTIVE_POLL_MS);
    expect(REMOTE_RUNS_ACTIVE_POLL_MS).toBe(5_000);
    expect(remoteRunsPollInterval([run('a'), unknown])).toBe(REMOTE_RUNS_UNKNOWN_POLL_MS);
    expect(REMOTE_RUNS_UNKNOWN_POLL_MS).toBe(30_000);
    expect(remoteRunsPollInterval([run('a'), gone])).toBe(false);
    expect(remoteRunsPollInterval([run('a', { shadow: { status: 'visible' } })])).toBe(false);
    expect(remoteRunsPollInterval([])).toBe(false);
    expect(remoteRunsPollInterval(undefined)).toBe(false);
  });
});

describe('remoteRunsPollInterval — pending shadow (2.1.158)', () => {
  it('[ac:ac-okno-listy-z-wierszem-o-statusie-cien] a window with a row whose shadow is `pending` is read again every 30 s', () => {
    expect(remoteRunsPollInterval([run('a'), run('b', { shadow: { status: 'pending' } })])).toBe(REMOTE_RUNS_UNKNOWN_POLL_MS);
    expect(remoteRunsPollInterval([run('a', { state: 'running' }), run('b', { shadow: { status: 'pending' } })])).toBe(
      REMOTE_RUNS_ACTIVE_POLL_MS,
    );
  });
});

describe('hostLabelOf', () => {
  it('[entity:workspace-runs] the row\'s label, else its hostName, else the bound host record\'s name, else the hostId', () => {
    const hosts = [host({ label: 'Lab box' })];
    expect(hostLabelOf(run('a', { host: { hostId: 'h-1', label: 'Row label', hostName: 'row-host' } }), hosts)).toBe('Row label');
    expect(hostLabelOf(run('a', { host: { hostId: 'h-1', hostName: 'row-host' } }), hosts)).toBe('row-host');
    expect(hostLabelOf(run('a', { host: { hostId: 'h-1' } }), hosts)).toBe('Lab box');
    expect(hostLabelOf(run('a', { host: { hostId: 'h-1' } }), [host()])).toBe('runner-box');
    expect(hostLabelOf(run('a', { host: { hostId: 'h-9' } }), hosts)).toBe('h-9');
    expect(hostLabelOf(run('a', { host: { hostId: 'h-9' } }), undefined)).toBe('h-9');
  });
});
