import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import type { Dispatcher } from '../services/dispatch-delivery.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import { createWorkflowRunsAgentChannel, runUpdateFromFile, WORKFLOW_RUN_NOT_FOUND, type WorkflowRunsAgentChannel } from './run-agent-channel.js';
import { WORKFLOW_RUN_NOT_DISPATCHED, WorkflowRunDispatchIndex } from './run-dispatch.js';
import { newWorkflowRunFile, writeWorkflowRunFile, type WorkflowRunsRoot } from './run-file.js';
import type { StartedWorkflowRun } from './loop.js';
import { WorkflowRunQueue } from './run-queue.js';
import { resetLoopLocksForTests } from './run-state.js';
import { WorkflowStartQueued, WorkflowStartRefusalError, type WorkflowStartRequest } from './start.js';

/**
 * 2.1.193 — M66, the agent's channel of one project's workflow runs
 * (`drq85i8v`, `0inanmbo`, `2cfcivj6`): the refusals WORKFLOW_RUN_NOT_FOUND and
 * WORKFLOW_RUN_NOT_DISPATCHED, the answer with `answeredBy: agent`, and the
 * Run update read for the dispatcher.
 */

const DISPATCHER: Dispatcher = { project: 'spec', threadId: 'thread-1' };

let tmp: string;
let runsRoot: WorkflowRunsRoot;
let index: WorkflowRunDispatchIndex;
let starts: Array<{ request: WorkflowStartRequest; dispatcher: Dispatcher }>;
let channel: WorkflowRunsAgentChannel;

function runFile(id: string, patch: Partial<WorkflowRunFile> = {}): WorkflowRunFile {
  const file = newWorkflowRunFile({
    id,
    workflowProject: 'wf',
    input: { kind: 'briefs', projectId: 'code', path: 'briefs/b.md' },
    createdBy: 'agent',
    baseSha: 'base',
    settings: {},
  });
  Object.assign(file, patch);
  writeWorkflowRunFile(runsRoot, file);
  return file;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-agent-channel-'));
  runsRoot = { rootId: 'workflow-runs', dir: path.join(tmp, 'runs') };
  fs.mkdirSync(runsRoot.dir, { recursive: true });
  const db = new Database(':memory:');
  runWorkspaceMigrations(db);
  index = new WorkflowRunDispatchIndex(() => db);
  starts = [];
  channel = createWorkflowRunsAgentChannel({
    projectId: 'code',
    runsRoot,
    // No description source and no commit repository: the state is read from the file.
    project: { repoRootFor: () => null },
    start: async (request, dispatcher) => {
      starts.push({ request, dispatcher });
      const id = request.kind === 'resume' ? request.id : 'b';
      return { id, threadId: 'wf-thread', path: `${id}.json`, rootId: 'workflow-runs' } as StartedWorkflowRun;
    },
    dispatch: { index } as never,
  });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M66 the agent channel — start', () => {
  it('[ac:ac-zlecenie-przebiegu-kanalem-agenta-zap] a new run is started with createdBy agent and the turn thread as dispatcher', async () => {
    const res = await channel.start({ kind: 'new', workflowProject: 'wf', input: { projectId: 'code', path: 'briefs/b.md' } }, DISPATCHER);
    expect(res).toEqual({ id: 'b', threadId: 'wf-thread' });
    expect(starts[0]!.request).toMatchObject({ kind: 'new', workflowProject: 'wf', createdBy: 'agent', input: { kind: '', projectId: 'code', path: 'briefs/b.md' } });
    expect(starts[0]!.dispatcher).toEqual(DISPATCHER);
  });

  it('[section:drq85i8v] a resume of an unknown run is WORKFLOW_RUN_NOT_FOUND', async () => {
    await expect(channel.start({ kind: 'resume', id: 'nope' }, DISPATCHER)).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_FOUND });
    expect(starts).toEqual([]);
  });

  it('[ac:ac-wznowienie-narzedziem-run-workflow-se] a resume of a run not dispatched from the turn project is WORKFLOW_RUN_NOT_DISPATCHED and starts nothing', async () => {
    runFile('r1', { waiting: { at: 'a', since: 'now', reason: 'question', question: 'Go?' } });
    await expect(channel.start({ kind: 'resume', id: 'r1', answer: 'yes' }, DISPATCHER)).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_DISPATCHED });
    index.recordDispatch('code', 'r1', { project: 'other', threadId: 't' });
    await expect(channel.start({ kind: 'resume', id: 'r1' }, DISPATCHER)).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_DISPATCHED });
    expect(starts).toEqual([]);
  });

  it('[ac:ac-odpowiedz-na-waiting-dana-narzedziem] an answer through the agent channel goes to the engine with answeredBy agent', async () => {
    runFile('r1', { waiting: { at: 'a', since: 'now', reason: 'question', question: 'Go?' } });
    index.recordDispatch('code', 'r1', DISPATCHER);
    await channel.start({ kind: 'resume', id: 'r1', answer: 'yes' }, DISPATCHER);
    expect(starts[0]!.request).toEqual({ kind: 'resume', id: 'r1', answer: 'yes', answeredBy: 'agent', queue: true });
    // A resume without an answer carries no answeredBy.
    await channel.start({ kind: 'resume', id: 'r1' }, DISPATCHER);
    expect(starts[1]!.request).toEqual({ kind: 'resume', id: 'r1', queue: true });
  });

  it('[ac:ac-drugi-start-z-run-workflow-przy-wziet] [section:yevhwzus] [section:drq85i8v] the channel always sets `queue`; a start admitted to the queue returns `deferred: { ahead }` without threadId', async () => {
    const queued = createWorkflowRunsAgentChannel({
      projectId: 'code',
      runsRoot,
      project: { repoRootFor: () => null },
      start: async (request, dispatcher) => {
        starts.push({ request, dispatcher });
        throw new WorkflowStartQueued({ id: 'b-2', entryId: 3, kind: 'start', start: 'new', deferred: { ahead: 1 } });
      },
      dispatch: { index } as never,
    });
    const res = await queued.start({ kind: 'new', workflowProject: 'wf', input: { projectId: 'code', path: 'briefs/b.md' } }, DISPATCHER);
    expect(res).toEqual({ id: 'b-2', deferred: { ahead: 1 } });
    expect(starts[0]!.request).toMatchObject({ kind: 'new', queue: true });
  });

  it('[section:yevhwzus] a refusal other than the queue passes through (WORKFLOW_RUNNING of the lock holder)', async () => {
    const refused = createWorkflowRunsAgentChannel({
      projectId: 'code',
      runsRoot,
      project: { repoRootFor: () => null },
      start: async () => {
        throw new WorkflowStartRefusalError('WORKFLOW_RUNNING', 409, 'running');
      },
      dispatch: { index } as never,
    });
    await expect(
      refused.start({ kind: 'new', workflowProject: 'wf', input: { projectId: 'code', path: 'briefs/b.md' } }, DISPATCHER),
    ).rejects.toMatchObject({ code: 'WORKFLOW_RUNNING' });
  });
});

describe('M66 the agent channel — stop and overview', () => {
  it('[entity:dispatch-tools-stop-workflow] stop of an unknown run is WORKFLOW_RUN_NOT_FOUND; of a run not dispatched from the turn project WORKFLOW_RUN_NOT_DISPATCHED', async () => {
    await expect(channel.stop('nope', 'spec')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_FOUND });
    runFile('r1');
    await expect(channel.stop('r1', 'spec')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_DISPATCHED });
    index.recordDispatch('code', 'r1', DISPATCHER);
    await expect(channel.stop('r1', 'spec')).resolves.toEqual({ id: 'r1', state: 'interrupted' });
  });

  it('[ac:ac-get-run-overview-z-dispatch-tools-dla] a read of a run of another project needs a dispatch from the turn project', async () => {
    runFile('r1');
    await expect(channel.overview('r1', { stat: true }, 'spec')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_DISPATCHED });
    await expect(channel.overview('nope', { stat: true }, 'spec')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_FOUND });
  });
});

/**
 * 2.2.43 — M66 "Odczyt pozycji" (`hh5isgym`), "Wyjście bez startu i jego ślad"
 * (`5mi1wft5`), "Kanał agenta" (`drq85i8v`), dto `workflow-run-overview-response`:
 * the overview of a run of the start queue in the agent's channel, over a real
 * start-queue store (`view=operation` of the route: `../routes/workflow-runs.test.ts`).
 */
describe('M66 the overview of a run of the start queue (hh5isgym)', () => {
  let queue: WorkflowRunQueue;
  let queued: WorkflowRunsAgentChannel;
  let clock: number;

  beforeEach(() => {
    resetLoopLocksForTests();
    const ws = new Database(':memory:');
    runWorkspaceMigrations(ws);
    index = new WorkflowRunDispatchIndex(() => ws);
    const slots = new Map<string, Database.Database>();
    const slot = (projectId: string) => {
      let d = slots.get(projectId);
      if (!d) {
        d = new Database(':memory:');
        runMigrations(d);
        slots.set(projectId, d);
      }
      return d;
    };
    clock = Date.parse('2026-12-01T01:00:00.000Z');
    // `code` and `neighbour` are two projects of one repository: they share one start queue.
    queue = new WorkflowRunQueue({
      workspaceDb: () => ws,
      projectDb: slot,
      repoRootOf: (id) => (id === 'code' || id === 'neighbour' ? tmp : null),
      now: () => new Date((clock += 60_000)),
    });
    queued = createWorkflowRunsAgentChannel({
      projectId: 'code',
      runsRoot,
      project: { repoRootFor: () => null },
      start: async () => {
        throw new Error('not used');
      },
      dispatch: { index } as never,
      queue: { store: queue },
    });
  });

  afterEach(() => {
    resetLoopLocksForTests();
  });

  const INPUT = { kind: 'briefs', projectId: 'code', path: 'briefs/b.md' };
  const queueStart = (projectId: string, runId: string) =>
    queue.admit({ runProjectId: projectId, runId, kind: 'start', workflowProjectId: 'wf', payload: { input: INPUT, createdBy: 'agent' } });

  it('[ac:ac-get-run-overview-zakolejkowanego-prze] [ac:ac-get-run-overview-zakolejkowanego-prze-2] [ac:ac-get-run-overview-zakolejkowanego-prze-3] a queued new start without a file answers the header alone: `deferred`, `ahead` counting the neighbour project, no ids of the entries ahead', async () => {
    queueStart('neighbour', 'neighbour-secret-run');
    queueStart('code', 'q1');
    const res = await queued.overview('q1', { stat: false }, 'code');
    expect(res).toEqual({ id: 'q1', state: 'deferred', queuePosition: { ahead: 1, kind: 'start' }, nodes: [], truncated: false });
    expect('cursor' in res).toBe(false);
    expect('report' in res).toBe(false);
    expect(JSON.stringify(res)).not.toContain('neighbour');
  });

  it('[section:5mi1wft5] the trace of a new start reads `not-started` with `queueExit`; the code and message only for `refused`', async () => {
    const refused = queueStart('code', 'q-refused');
    queue.markExit(refused.id, 'refused', { code: 'WORKFLOW_SETTING_INVALID', message: 'bad setting' });
    const cancelled = queueStart('code', 'q-cancelled');
    queue.markExit(cancelled.id, 'cancelled');
    expect(await queued.overview('q-refused', { stat: true }, 'code')).toEqual({
      id: 'q-refused',
      state: 'not-started',
      queueExit: { exit: 'refused', code: 'WORKFLOW_SETTING_INVALID', message: 'bad setting' },
      nodes: [],
      truncated: false,
    });
    expect(await queued.overview('q-cancelled', { stat: false }, 'code')).toEqual({
      id: 'q-cancelled',
      state: 'not-started',
      queueExit: { exit: 'cancelled' },
      nodes: [],
      truncated: false,
    });
    await expect(queued.overview('nope', { stat: false }, 'code')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_FOUND });
  });

  it('[ac:ac-get-run-overview-w-kanale-agenta-z-in] [section:drq85i8v] from another project the trace of a new start dispatched from the turn project is read; without that dispatch WORKFLOW_RUN_NOT_DISPATCHED', async () => {
    const entry = queueStart('code', 'q2');
    await expect(queued.overview('q2', { stat: false }, 'spec')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_DISPATCHED });
    index.recordDispatch('code', 'q2', DISPATCHER);
    queue.markExit(entry.id, 'cancelled');
    expect(await queued.overview('q2', { stat: false }, 'spec')).toEqual({
      id: 'q2',
      state: 'not-started',
      queueExit: { exit: 'cancelled' },
      nodes: [],
      truncated: false,
    });
    // A dispatcher of another project still reads nothing.
    await expect(queued.overview('q2', { stat: false }, 'other')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_DISPATCHED });
  });

  it('[section:hh5isgym] a run with a file and a queued resume reads `deferred`, its queue field right after `state` and `cursor`', async () => {
    runFile('r1');
    queueStart('neighbour', 'n1');
    const entry = queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'resume', payload: { createdBy: 'agent' } });
    const res = await queued.overview('r1', { stat: true }, 'code');
    expect(res).toMatchObject({ id: 'r1', state: 'deferred', queuePosition: { ahead: 1, kind: 'resume' } });
    const keys = Object.keys(res);
    expect(keys.indexOf('queuePosition')).toBe(Math.max(keys.indexOf('state'), keys.indexOf('cursor')) + 1);
    expect(keys.indexOf('queuePosition')).toBeLessThan(keys.indexOf('nodes'));
    queue.markExit(entry.id, 'cancelled');
    const traced = await queued.overview('r1', { stat: false }, 'code');
    expect(traced).toMatchObject({ state: 'interrupted', queueExit: { exit: 'cancelled' } });
    expect(traced.queuePosition).toBeUndefined();
  });
});

describe('M66 the Run update read (0inanmbo, zy9c8p6x)', () => {
  it('[section:0inanmbo] a waiting run reads with its reason, question, report summary and the hint with answer', async () => {
    runFile('r1', { waiting: { at: 'a', since: 'now', reason: 'question', question: 'Go?' } });
    const read = await channel.readUpdate('r1');
    expect(read.kind).toBe('state');
    if (read.kind !== 'state') return;
    expect(read.state).toBe('waiting');
    expect(read.content).toMatchObject({
      sourceKind: 'local-run',
      project: 'code',
      runId: 'r1',
      workflow: 'wf',
      artifact: 'briefs/b.md',
      state: 'waiting',
      reason: 'question',
      question: 'Go?',
      answerHint: { tool: 'run_workflow', parameters: { project: 'code', runId: 'r1', answer: '<your answer>' } },
    });
    expect(typeof read.content.reportSummary).toBe('string');
  });

  it('[section:0inanmbo] a gone run reads as gone', async () => {
    expect(await channel.readUpdate('nope')).toEqual({ kind: 'gone' });
  });

  it('[ac:ac-restart-serwera-w-trakcie-przebiegu-z] [section:zy9c8p6x] read from the file alone after a restart, a run neither waiting nor done is interrupted, with a summary of the report', () => {
    const file = newWorkflowRunFile({ id: 'r1', workflowProject: 'wf', input: { kind: 'briefs', projectId: 'code', path: 'b.md' }, createdBy: 'agent', baseSha: 'x', settings: {} });
    const read = runUpdateFromFile('code', file);
    expect(read.kind).toBe('state');
    if (read.kind !== 'state') return;
    expect(read.state).toBe('interrupted');
    expect(read.content.state).toBe('interrupted');
    expect(read.content.reportSummary).toContain('get_run_overview');
    expect(read.content.answerHint).toEqual({ tool: 'run_workflow', parameters: { project: 'code', runId: 'r1' } });
    expect(runUpdateFromFile('code', null)).toEqual({ kind: 'gone' });
  });
});
