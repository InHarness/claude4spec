// @vitest-environment happy-dom
/**
 * 2.1.127 (M55 L5 `odxso9ah`, ui-view `workspace-run`) — the page of one Remote
 * Run `/workspace/runs/:runId`: the row read from `GET /api/workspace/runs`
 * with the filter `runId` (`['remote-runs', { runId }]`), the host label from
 * `GET /api/workspace/runner-hosts`; the full runId with its copy, the state,
 * outcome, reason, hint and stop signal; the cause of a `failed` report; the
 * handoff, task, host, times, chain and shadow; Cancel through
 * `remote-run-cancel`; the link „All remote runs”; the states `run-loading`,
 * `run-error`, `run-unreadable`, `run-not-found`; the poll that stops once the
 * Remote Run is terminal.
 *
 * The page and its hooks are rendered; only the network (`fetch`) and the
 * clipboard are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import {
  ALL_REMOTE_RUNS_LABEL,
  STAGES_STATUS_MESSAGE,
  WorkspaceRunPage,
  runNotFoundMessage,
  stagesUpdatedText,
} from './workspace-runs/WorkspaceRunPage.js';
import { STAGE_DETAILS_OMITTED_LABEL, WorkflowInstanceTree } from './workflow-runs/WorkflowInstanceTree.js';
import type { RemoteRunStage } from '../../shared/runs.js';
import type { WorkflowRunDetail } from '../../shared/workflow-runs.js';
import {
  CANCEL_RUN_LABEL,
  GONE_LABEL,
  OPEN_SHADOW_LABEL,
  REMOTE_RUNS_ACTIVE_POLL_MS,
  REMOTE_RUNS_UNKNOWN_POLL_MS,
  SHADOW_PENDING_LABEL,
  STATE_UNKNOWN_LABEL,
  remoteRunKey,
} from './workspace-runs/remote-runs-shared.js';
import type { RemoteRunRow } from '../lib/workspace-runs-api.js';
import { workspaceRunHref, workspaceRunsHref, workspaceShadowsHref } from '../lib/workspace-shadows.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RUNS = '/api/workspace/runs';
const FULL = '01jrun00000000000000abcdefgh';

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

/** The answer of `GET /api/workspace/runs?runId=…`. */
let answer: { status: number; body: unknown } | 'pending';
let fetchMock: ReturnType<typeof vi.fn>;
let container: HTMLDivElement;
let root: Root;
let qc: QueryClient;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const one = (row: RemoteRunRow) => ({ status: 200, body: { data: [row], total: 1 } });

const runsRequests = () =>
  fetchMock.mock.calls.map(([url]) => String(url)).filter((u) => u === RUNS || u.startsWith(`${RUNS}?`));

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(runId = FULL) {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(WorkspaceRunPage, { runId })));
  });
  await flush();
}

const q = <T extends Element = HTMLElement>(testId: string, scope: ParentNode = container) =>
  scope.querySelector<T>(`[data-testid="${testId}"]`);

/** The poll interval the page's query would use now (its `refetchInterval` applied to the cached query). */
function pollIntervalOf(runId: string): number | false | undefined {
  const query = qc.getQueryCache().find({ queryKey: remoteRunKey(runId) })!;
  const interval = query.observers[0]!.options.refetchInterval;
  return typeof interval === 'function' ? (interval as (q: unknown) => number | false | undefined)(query) : interval;
}

beforeEach(() => {
  answer = { status: 200, body: { data: [], total: 0 } };
  fetchMock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.startsWith('/api/workspace/runner-hosts')) return json({ data: [], total: 0 });
    if (u === RUNS || u.startsWith(`${RUNS}?`)) {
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

describe('/workspace/runs/:runId — reading the row (ui-view workspace-run, 2.1.127)', () => {
  it('[entity:workspace-run] reads `GET /api/workspace/runs?runId=<full runId>` under `[\'remote-runs\', { runId }]`', async () => {
    answer = one(run(FULL));
    await mount();
    expect(runsRequests()).toEqual([`${RUNS}?runId=${FULL}`]);
    expect(qc.getQueryCache().find({ queryKey: remoteRunKey(FULL) })).toBeDefined();
  });

  it('[ac:ac-strona-remote-runu-pokazuje-pelny-run] the page shows the full runId and copies the full runId', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    answer = one(run(FULL));
    await mount();
    expect(q('run-full-id')!.textContent).toBe(FULL);
    await act(async () => {
      q<HTMLButtonElement>('run-id-copy')!.click();
    });
    await flush();
    expect(writeText).toHaveBeenCalledWith(FULL);
  });

  it('[entity:workspace-run] the header: state, outcome, reason with its hint, stop signal', async () => {
    answer = one(
      run(FULL, { state: 'finished', outcome: 'partial', reason: 'cancelled', reasonHint: 'Cancelled by a person.', stopSignal: 'cancel' }),
    );
    await mount();
    const header = q('run-header')!;
    expect(q('run-state', header)!.textContent).toContain('finished');
    expect(q('run-outcome', header)!.textContent).toContain('partial');
    expect(q('run-reason', header)!.textContent).toContain('cancelled');
    expect(q('run-reason-hint', header)!.textContent).toBe('Cancelled by a person.');
    expect(q('run-stop-signal', header)!.textContent).toContain('cancel');
  });

  it('[ac:ac-strona-remote-runu-z-raportem-failed] a `failed` report shows the report\'s code and message', async () => {
    answer = one(
      run(FULL, {
        outcome: 'failed',
        reason: 'handoff-failed',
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
    );
    await mount();
    const cause = q('run-failure-cause')!;
    expect(q('run-failure-code', cause)!.textContent).toBe('UNIT_CHECK_FAILED');
    expect(q('run-failure-message', cause)!.textContent).toBe('The check failed twice.');
  });

  it('[entity:workspace-run] a report that did not fail shows no cause block', async () => {
    answer = one(run(FULL, { handoff: { summary: 'Done.', decisions: [], conflicts: [], commits: [], runState: 'finished' } }));
    await mount();
    expect(q('run-failure-cause')).toBeNull();
  });

  it('[entity:workspace-run] the handoff: summary, decisions, conflicts, commits, runState; no waiting hint (2.1.193)', async () => {
    answer = one(
      run(FULL, {
        handoff: { summary: 'Stopped on a question.', decisions: ['d1'], conflicts: ['c1'], commits: ['abc123'], runState: 'waiting' },
      }),
    );
    await mount();
    const handoff = q('run-handoff')!;
    expect(q('run-handoff-summary', handoff)!.textContent).toBe('Stopped on a question.');
    expect(q('run-handoff-decisions', handoff)!.textContent).toContain('d1');
    expect(q('run-handoff-conflicts', handoff)!.textContent).toContain('c1');
    expect(q('run-handoff-commits', handoff)!.textContent).toContain('abc123');
    expect(q('run-handoff-run-state', handoff)!.textContent).toContain('waiting');
    expect(q('run-waiting-hint', handoff)).toBeNull();
  });

  it('[entity:workspace-run] the task: a plan input links to its plan page in a new tab; the project', async () => {
    answer = one(run(FULL, { workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'docs', path: 'p1.md' }, projectId: 'docs' }));
    await mount();
    const task = q('run-task')!;
    expect(q('run-workflow', task)!.textContent).toContain('plan-execution');
    const link = q<HTMLAnchorElement>('run-plan-link', task)!;
    expect(link.getAttribute('href')).toBe('/p/docs/plans/p1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(q('run-project', task)!.textContent).toContain('docs');
  });

  it('[entity:workspace-run] the task: a `plans` input links to its plan page in a new tab', async () => {
    answer = one(run(FULL, { workflow: 'plan-execution', artifact: { kind: 'plans', projectId: 'docs', path: 'p1.md' }, projectId: 'docs' }));
    await mount();
    const task = q('run-task')!;
    const link = q<HTMLAnchorElement>('run-plan-link', task)!;
    expect(link.getAttribute('href')).toBe('/p/docs/plans/p1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(q('run-patch-link', task)).toBeNull();
  });

  it('[entity:workspace-run] the task: a patch input links to its patch page in a new tab (2.1.199)', async () => {
    answer = one(
      run(FULL, { workflow: 'patch-application', artifact: { kind: 'patches', projectId: 'docs', path: 'sub/2.1.199-x.md' }, projectId: 'docs' }),
    );
    await mount();
    const task = q('run-task')!;
    const link = q<HTMLAnchorElement>('run-patch-link', task)!;
    expect(link.getAttribute('href')).toBe('/p/docs/patches/sub/2.1.199-x.md');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.textContent).toBe('sub/2.1.199-x.md');
    expect(q('run-plan-link', task)).toBeNull();
  });

  it('[entity:workspace-run] [section:9n0avtp1] the task: in a project without the capability `pages` a patch input stays plain text (2.1.199)', async () => {
    const base = fetchMock.getMockImplementation() as (url: string) => Promise<Response>;
    fetchMock.mockImplementation(async (url: string) =>
      String(url) === '/api/workspace'
        ? json({
            name: 'w',
            kind: 'home',
            lastOpenedProject: null,
            projects: [
              { id: 'docs', name: 'Docs', cwd: '/w/docs', live: true, projectType: 'codebase', projectTypeName: 'Codebase', capabilities: ['sources'] },
            ],
          })
        : base(url),
    );
    answer = one(
      run(FULL, { workflow: 'patch-application', artifact: { kind: 'patches', projectId: 'docs', path: 'sub/2.1.199-x.md' }, projectId: 'docs' }),
    );
    await mount();
    const task = q('run-task')!;
    expect(q('run-patch-link', task)).toBeNull();
    const input = q('run-input', task)!;
    expect(input.querySelector('a')).toBeNull();
    expect(input.textContent).toContain('sub/2.1.199-x.md');
  });

  it('[entity:workspace-run] the task: an input of another kind stays plain text, without a link', async () => {
    answer = one(run(FULL, { artifact: { kind: 'briefs', projectId: 'app', path: 'b1.md' } }));
    await mount();
    const task = q('run-task')!;
    expect(q('run-plan-link', task)).toBeNull();
    expect(q('run-patch-link', task)).toBeNull();
    const input = q('run-input', task)!;
    expect(input.querySelector('a')).toBeNull();
    expect(input.textContent).toContain('b1.md');
  });

  it('[entity:workspace-run] the host label and the times', async () => {
    answer = one(run(FULL, { startedAt: '2026-12-01T10:01:00.000Z', finishedAt: '2026-12-01T10:05:00.000Z', deadline: '2026-12-01T11:00:00.000Z' }));
    await mount();
    expect(q('run-host')!.textContent).toContain('Runner A');
    for (const id of ['run-created-at', 'run-started-at', 'run-finished-at', 'run-deadline']) expect(q(id)).not.toBeNull();
  });

  it('[criterion:10.1-06] [entity:remote-run-row] the run screen shows the deadline of the Remote Run, labelled „Deadline”', async () => {
    const deadline = '2026-12-01T11:00:00.000Z';
    const running = run(FULL, { state: 'running', startedAt: '2026-12-01T10:01:00.000Z', deadline });
    delete running.outcome;
    answer = one(running);
    await mount();
    const times = q('run-times')!;
    const field = q('run-deadline', times)!;
    expect(field).not.toBeNull();
    expect(field.textContent).toContain('Deadline');
    const value = field.querySelectorAll('span')[1]!.textContent ?? '';
    expect(value).not.toBe('');
    // The value is the row's deadline, not another time of the row.
    expect(value).not.toBe(q('run-started-at', times)!.querySelectorAll('span')[1]!.textContent);
  });

  it('[criterion:10.1-06] a row without a deadline (before `preparing`) shows no Deadline line', async () => {
    const queued = run(FULL, { state: 'queued' });
    delete queued.outcome;
    answer = one(queued);
    await mount();
    expect(q('run-deadline')).toBeNull();
  });

  it('[entity:workspace-run] the chain: „continues” and „Superseded by” link to run pages with the short label', async () => {
    answer = one(run('r-mid', { parentRunId: FULL, shadow: { status: 'superseded', supersededBy: ['01jrun00000000000000zzzzzzzz'] } }));
    await mount('r-mid');
    const chain = q('run-chain')!;
    const parent = q<HTMLAnchorElement>('run-link', q('run-continues', chain)!)!;
    expect(parent.getAttribute('href')).toBe(workspaceRunHref(FULL));
    expect(parent.textContent).toBe('abcdefgh');
    const child = q<HTMLAnchorElement>('run-link', q('run-superseded-by', chain)!)!;
    expect(child.getAttribute('href')).toBe(workspaceRunHref('01jrun00000000000000zzzzzzzz'));
    expect(child.textContent).toBe('zzzzzzzz');
  });

  it('[entity:workspace-run] a visible shadow: „Open shadow” to workspaceShadowsHref(`<runId>/work`)', async () => {
    answer = one(run(FULL, { shadow: { status: 'visible' } }));
    await mount();
    const link = q<HTMLAnchorElement>('run-open-shadow')!;
    expect(link.textContent).toBe(OPEN_SHADOW_LABEL);
    expect(link.getAttribute('href')).toBe(workspaceShadowsHref(`${FULL}/work`));
  });

  it('[ac:ac-strona-remote-runu-ze-statusem-cienia] a pending shadow: „Checking shadow…”, no „Open shadow” and no Continue', async () => {
    answer = one(
      run(FULL, {
        resultSha: 'abc123',
        shadow: { status: 'pending' },
        handoff: { summary: 'Stopped.', decisions: [], conflicts: [], commits: [], runState: 'interrupted' },
      }),
    );
    await mount();
    expect(q('run-shadow')!.textContent).toContain(SHADOW_PENDING_LABEL);
    expect(q('run-open-shadow')).toBeNull();
    expect(q('run-continue')).toBeNull();
  });

  it('[ac:ac-wiersz-remote-runu-zatrzymanego-na-py-2] [entity:workspace-run] 2.1.193: a run waiting on a question carries „Answer…”, an interrupted one Continue…; without the row\'s project neither', async () => {
    const handoff = (runState: string) => ({ summary: 'Q?', decisions: [], conflicts: [], commits: [], runState });
    answer = one(run(FULL, { resultSha: 'abc123', shadow: { status: 'visible' }, handoff: handoff('waiting') }));
    await mount();
    expect(q('run-answer')!.textContent).toBe('Answer…');
    expect(q('run-continue')).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    qc.clear();
    answer = one(run(FULL, { resultSha: 'abc123', shadow: { status: 'visible' }, handoff: handoff('interrupted') }));
    await mount();
    expect(q('run-continue')).not.toBeNull();
    expect(q('run-answer')).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    qc.clear();
    answer = one(run(FULL, { projectId: undefined, resultSha: 'abc123', shadow: { status: 'visible' }, handoff: handoff('waiting') }));
    await mount();
    expect(q('run-answer')).toBeNull();
    expect(q('run-continue')).toBeNull();
  });

  it('[entity:workspace-run] the permanent link „All remote runs”', async () => {
    answer = one(run(FULL));
    await mount();
    const link = q<HTMLAnchorElement>('run-all-runs')!;
    expect(link.textContent).toBe(ALL_REMOTE_RUNS_LABEL);
    expect(link.getAttribute('href')).toBe(workspaceRunsHref());
  });
});

describe('/workspace/runs/:runId — page states (ui-view workspace-run, 2.1.127)', () => {
  it('[entity:workspace-run] `run-loading` while the row is read', async () => {
    answer = 'pending';
    await mount();
    expect(q('run-loading')).not.toBeNull();
  });

  it('[entity:workspace-run] `run-error`: the route\'s message', async () => {
    answer = { status: 400, body: { error: { code: 'INVALID_ARGS', message: '`runId` must be a runId' } } };
    await mount('x');
    expect(q('run-error')!.textContent).toContain('`runId` must be a runId');
  });

  it('[ac:ac-strona-remote-runu-bez-wiersza-w-reje] no row in this machine\'s registry: `run-not-found`, no record read', async () => {
    await mount();
    expect(q('run-not-found')!.textContent).toBe(runNotFoundMessage(FULL));
    expect(runsRequests()).toEqual([`${RUNS}?runId=${FULL}`]);
    expect(fetchMock.mock.calls.map(([u]) => String(u)).every((u) => u.startsWith(RUNS) || u.startsWith('/api/workspace/runner-hosts'))).toBe(true);
  });

  it('[ac:ac-strona-remote-runu-dla-wiersza-z-read] a row with `readError`: `run-unreadable` with „Gone” or „State unknown”, the code and the message', async () => {
    answer = one(run(FULL, { state: undefined, outcome: undefined, readError: { code: 'RUN_UNKNOWN', message: 'The runner no longer knows this run.' } }));
    await mount();
    let box = q('run-unreadable')!;
    expect(q('run-gone', box)!.textContent).toBe(GONE_LABEL);
    expect(q('run-read-error-code', box)!.textContent).toBe('RUN_UNKNOWN');
    expect(q('run-read-error-message', box)!.textContent).toBe('The runner no longer knows this run.');
    expect(q('run-details')).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    qc.clear();
    answer = one(run(FULL, { state: undefined, outcome: undefined, readError: { code: 'RUN_HOST_UNREACHABLE', message: 'Host unreachable.' } }));
    await mount();
    box = q('run-unreadable')!;
    expect(q('run-state-unknown', box)!.textContent).toBe(STATE_UNKNOWN_LABEL);
    expect(q('run-read-error-code', box)!.textContent).toBe('RUN_HOST_UNREACHABLE');
  });
});

describe('/workspace/runs/:runId — polling (ui-view workspace-run, 2.1.127)', () => {
  it('[entity:workspace-run] polls every 5 s in a non-terminal state and every 30 s while „State unknown”', async () => {
    answer = one(run(FULL, { state: 'running', outcome: undefined }));
    await mount();
    expect(pollIntervalOf(FULL)).toBe(REMOTE_RUNS_ACTIVE_POLL_MS);

    act(() => root.unmount());
    root = createRoot(container);
    qc.clear();
    answer = one(run(FULL, { state: undefined, outcome: undefined, readError: { code: 'RUN_HOST_UNREACHABLE', message: 'x' } }));
    await mount();
    expect(pollIntervalOf(FULL)).toBe(REMOTE_RUNS_UNKNOWN_POLL_MS);
  });

  it('[ac:ac-strona-remote-runu-przestaje-ponawiac] the page stops polling once the Remote Run reaches a terminal state', async () => {
    answer = one(run(FULL, { state: 'running', outcome: undefined }));
    await mount();
    expect(pollIntervalOf(FULL)).toBe(REMOTE_RUNS_ACTIVE_POLL_MS);
    answer = one(run(FULL, { state: 'finished', outcome: 'completed' }));
    await act(async () => {
      await qc.refetchQueries({ queryKey: remoteRunKey(FULL) });
    });
    await flush();
    expect(q('run-state')!.textContent).toContain('finished');
    expect(pollIntervalOf(FULL)).toBe(false);
  });

  it('[ac:ac-strona-remote-runu-przestaje-ponawiac] a terminal Remote Run keeps polling every 30 s while its shadow is `pending`, then stops', async () => {
    answer = one(run(FULL, { shadow: { status: 'pending' } }));
    await mount();
    expect(pollIntervalOf(FULL)).toBe(REMOTE_RUNS_UNKNOWN_POLL_MS);
    answer = one(run(FULL, { shadow: { status: 'visible' } }));
    await act(async () => {
      await qc.refetchQueries({ queryKey: remoteRunKey(FULL) });
    });
    await flush();
    expect(pollIntervalOf(FULL)).toBe(false);
  });
});

describe('/workspace/runs/:runId — Stages (ui-view workspace-run, 2.2.30)', () => {
  const STAGES: RemoteRunStage[] = [
    { path: 'plan', status: 'done', label: 'Plan', data: { summary: 'ok' }, container: false, omitted: false },
    { path: 'units', status: 'running', label: 'units', container: true, omitted: false },
    { path: 'units[0]', status: 'done', label: 'units[0]', container: false, omitted: false },
    { path: 'units[0]/builder', status: 'done', label: 'Builder', container: false, omitted: false },
    { path: 'units[1]', status: 'running', label: 'units[1]', container: false, omitted: false },
    { path: 'units[1]/builder', status: 'running', label: 'Builder', container: false, omitted: false },
  ];
  const running = (over: Partial<RemoteRunRow> = {}) => {
    const r = run(FULL, { state: 'running', ...over });
    delete r.outcome;
    return r;
  };
  const instancePaths = (scope: ParentNode) =>
    [...scope.querySelectorAll('[data-workflow-instance]')].map((el) => [el.getAttribute('data-workflow-instance'), el.getAttribute('data-status')]);
  const iterationPaths = (scope: ParentNode) =>
    [...scope.querySelectorAll('[data-workflow-iteration]')].map((el) => [el.getAttribute('data-workflow-iteration'), el.getAttribute('data-status')]);

  it('[ac:ac-strona-remote-runu-w-stanie-running-p] a `running` row shows the stages of its latest mirror, between the header and the cause', async () => {
    answer = one(running({ stages: STAGES, progressAt: '2026-12-01T10:02:00.000Z', stagesStatus: 'present' }));
    await mount();
    const block = q('run-stages')!;
    expect(block).not.toBeNull();
    expect(instancePaths(block).map(([p]) => p)).toEqual(['plan', 'units', 'units[0]/builder', 'units[1]/builder']);
    expect(block.querySelector('[data-workflow-instance="units[1]/builder"]')!.getAttribute('data-status')).toBe('running');
    expect(block.querySelector('[data-workflow-instance="plan"] [data-stage-label]')!.textContent).toBe('Plan');
    expect(block.querySelector('[data-workflow-instance="plan"] [data-stage-data]')!.textContent).toContain('summary: ok');
    const sections = [...q('run-details')!.children].map((el) => el.getAttribute('data-testid'));
    expect(sections.indexOf('run-stages')).toBe(sections.indexOf('run-header') + 1);

    // The next read of the same row query shows the newer mirror.
    answer = one(
      running({ stages: STAGES.map((s) => (s.path === 'units[1]/builder' ? { ...s, status: 'done' } : s)), progressAt: '2026-12-01T10:03:00.000Z', stagesStatus: 'present' }),
    );
    await act(async () => {
      await qc.refetchQueries({ queryKey: remoteRunKey(FULL) });
    });
    await flush();
    expect(q('run-stages')!.querySelector('[data-workflow-instance="units[1]/builder"]')!.getAttribute('data-status')).toBe('done');
    expect(runsRequests().every((u) => u === `${RUNS}?runId=${FULL}`)).toBe(true);
  });

  it('[ac:ac-strona-remote-runu-w-stanie-running-z] a `running` row with an old mirror shows „Updated {progressAt}” and its state stays `running`', async () => {
    const progressAt = '2026-11-01T08:00:00.000Z';
    answer = one(running({ stages: STAGES, progressAt, stagesStatus: 'present' }));
    await mount();
    const updated = q('run-stages-updated')!;
    expect(updated.textContent).toBe(stagesUpdatedText(progressAt));
    expect(updated.textContent!.startsWith('Updated ')).toBe(true);
    expect(q('run-state')!.textContent).toContain('running');
    expect(q('run-cancel')).not.toBeNull();
    expect(pollIntervalOf(FULL)).toBe(REMOTE_RUNS_ACTIVE_POLL_MS);
  });

  it('[ac:ac-strona-zakonczonego-remote-runu-pokaz] a finished row shows the stages of the stored final state', async () => {
    const final = STAGES.map((s) => ({ ...s, status: 'done' }));
    answer = one(run(FULL, { stages: final, progressAt: '2026-12-01T10:05:00.000Z', stagesStatus: 'present' }));
    await mount();
    expect(q('run-state')!.textContent).toContain('finished');
    const block = q('run-stages')!;
    expect(instancePaths(block).every(([, status]) => status === 'done')).toBe(true);
    expect(instancePaths(block).length).toBe(4);
  });

  it('[ac:ac-zakonczony-remote-run-ktorego-host-ju] a finished row the host no longer knows shows the stages of the stored `progress`', async () => {
    // The row is read from the stored final state (no readError): its stages come from the stored progress.
    answer = one(
      run(FULL, {
        reason: 'completed',
        stages: [{ path: 'plan', status: 'interrupted', label: 'Plan', container: false, omitted: false }],
        progressAt: '2026-12-01T10:05:00.000Z',
        stagesStatus: 'present',
      }),
    );
    await mount();
    expect(q('run-unreadable')).toBeNull();
    const block = q('run-stages')!;
    expect(instancePaths(block)).toEqual([['plan', 'interrupted']]);
  });

  it('[ac:ac-etap-na-stronie-remote-runu-nie-ma-ak] a stage has no Open thread action and no thread content', async () => {
    answer = one(running({ stages: STAGES, progressAt: '2026-12-01T10:02:00.000Z', stagesStatus: 'present' }));
    await mount();
    const block = q('run-stages')!;
    expect(block.querySelector('[data-workflow-thread-subthread]')).toBeNull();
    expect(block.querySelector('[data-workflow-instance-other-threads]')).toBeNull();
    expect(block.textContent).not.toContain('Open thread');
  });

  it('[ac:ac-drzewo-etapow-zbudowane-z-projekcji-p] without omitted instances the stages show the same paths and statuses as the workflow thread panel tree', async () => {
    answer = one(running({ stages: STAGES, progressAt: '2026-12-01T10:02:00.000Z', stagesStatus: 'present' }));
    await mount();
    const block = q('run-stages')!;

    const detail = {
      id: 'r',
      workflowProject: 'wf',
      cursor: null,
      waiting: null,
      state: 'running',
      threads: [],
      nodes: Object.fromEntries(STAGES.map((s) => [s.path, { status: s.status }])),
    } as unknown as WorkflowRunDetail;
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    const panelRoot = createRoot(panel);
    await act(async () => {
      panelRoot.render(createElement(WorkflowInstanceTree, { detail, onOpenThread: () => {}, dense: true }));
    });
    try {
      expect(instancePaths(block)).toEqual(instancePaths(panel));
      expect(iterationPaths(block)).toEqual(iterationPaths(panel));
      expect(block.querySelector('[data-stage-omitted]')).toBeNull();
    } finally {
      act(() => panelRoot.unmount());
      panel.remove();
    }
  });

  it('[entity:workspace-run] an instance with `omitted` is marked „details omitted”', async () => {
    answer = one(
      running({
        stages: [
          { path: 'plan', status: 'done', label: 'Plan', container: false, omitted: true },
          { path: 'review', status: 'running', label: 'Review', data: { round: 1 }, container: false, omitted: false },
        ],
        progressAt: '2026-12-01T10:02:00.000Z',
        stagesStatus: 'present',
      }),
    );
    await mount();
    const block = q('run-stages')!;
    expect(block.querySelector('[data-workflow-instance="plan"] [data-stage-omitted]')!.textContent).toBe(STAGE_DETAILS_OMITTED_LABEL);
    expect(block.querySelector('[data-workflow-instance="review"] [data-stage-omitted]')).toBeNull();
  });

  for (const status of ['pending', 'not-requested', 'unreadable', 'missing'] as const) {
    it(`[entity:workspace-run] without stages, \`stagesStatus = ${status}\` shows „${STAGES_STATUS_MESSAGE[status]}”`, async () => {
      answer = one(status === 'pending' ? running({ stagesStatus: status }) : run(FULL, { stagesStatus: status }));
      await mount();
      const block = q('run-stages')!;
      expect(q('run-stages-message', block)!.textContent).toBe(STAGES_STATUS_MESSAGE[status]);
      expect(block.querySelector('[data-workflow-instance-tree]')).toBeNull();
      expect(q('run-stages-updated', block)).toBeNull();
    });
  }

  it('[entity:workspace-run] the four messages are the literal texts of the view', () => {
    expect(STAGES_STATUS_MESSAGE).toEqual({
      pending: 'No stage progress yet.',
      'not-requested': 'This run does not report stage progress.',
      unreadable: 'Stage progress is unreadable.',
      missing: 'Stage progress was not recorded for this run.',
    });
  });

  it('[entity:workspace-run] without `stagesStatus` there is no stages block', async () => {
    answer = one(run(FULL));
    await mount();
    expect(q('run-details')).not.toBeNull();
    expect(q('run-stages')).toBeNull();
  });
});

describe('/workspace/runs/:runId — Cancel (ui-view workspace-run, 2.1.127)', () => {
  it('[ac:ac-cancel-na-stronie-remote-runu-otwiera] Cancel opens `remote-run-cancel` with `{ runId, state, hostLabel }`', async () => {
    answer = one(run(FULL, { state: 'running', outcome: undefined }));
    const opened: Array<{ kind: string; props: unknown }> = [];
    const onModal = (e: Event) => {
      const detail = (e as CustomEvent<{ kind: string; props: unknown; onCancel: () => void }>).detail;
      opened.push({ kind: detail.kind, props: detail.props });
      detail.onCancel();
    };
    window.addEventListener('c4s:modal-open', onModal);
    try {
      await mount();
      const cancel = q<HTMLButtonElement>('run-cancel')!;
      expect(cancel.textContent).toBe(CANCEL_RUN_LABEL);
      await act(async () => {
        cancel.click();
      });
      expect(opened).toEqual([{ kind: 'remote-run-cancel', props: { runId: FULL, state: 'running', hostLabel: 'Runner A' } }]);
    } finally {
      window.removeEventListener('c4s:modal-open', onModal);
    }
  });

  it('[entity:workspace-run] no Cancel in a terminal state', async () => {
    answer = one(run(FULL));
    await mount();
    expect(q('run-cancel')).toBeNull();
  });
});
