import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import type { DispatchDeliveryResult, Dispatcher } from '../services/dispatch-delivery.js';
import type { DispatchMessageContent } from '../services/dispatch-message.js';
import type { WorkflowRunState } from '../../shared/workflow-runs.js';
import { QUEUE_EXIT_PROJECT_NOT_IN_WORKSPACE, WorkflowRunDispatch, readRunUpdateWithResumeEntry, type WorkflowRunUpdateRead } from './run-dispatch.js';
import { WORKFLOW_RUN_QUEUE_TRACE_RETENTION_MS, WorkflowRunQueue } from './run-queue.js';

/**
 * 2.2.43 — M66 "Restart" (`qwnu3zlx`) and "Przegląd po restarcie"
 * (`zy9c8p6x`), with the retention of the traces (`5mi1wft5`) and of the
 * dispatch index rows (`666gobpq`): the review at the server's start puts the
 * start queue in order first, then processes the rows of the index.
 */

const DISPATCHER: Dispatcher = { project: 'spec', threadId: 'thread-1' };
const INPUT = { kind: 'briefs', projectId: 'code', path: 'briefs/b.md' };

interface Harness {
  ws: Database.Database;
  queue: WorkflowRunQueue;
  dispatch: WorkflowRunDispatch;
  deliveries: Array<{ dispatcher: Dispatcher; eventKey: string; content: DispatchMessageContent }>;
  results: DispatchDeliveryResult[];
  inWorkspace: Set<string>;
  slotReady: Set<string>;
  /** Run files on disk: `<project>/<run id>` → the state its file gives. */
  files: Map<string, Exclude<WorkflowRunState, 'running'>>;
  advance: (ms: number) => void;
  slotOf: (id: string) => Database.Database;
  /** A new process over the same workspace DB and queue store (a server restart). */
  restart: () => WorkflowRunDispatch;
}

function harness(): Harness {
  const ws = new Database(':memory:');
  runWorkspaceMigrations(ws);
  const slots = new Map<string, Database.Database>();
  const slotReady = new Set<string>(['code']);
  const slotOf = (id: string): Database.Database => {
    let d = slots.get(id);
    if (!d) {
      d = new Database(':memory:');
      runMigrations(d);
      slots.set(id, d);
    }
    return d;
  };
  const slot = (id: string): Database.Database => {
    if (!slotReady.has(id)) throw new Error(`the project ${id} has no ready context`);
    return slotOf(id);
  };
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const now = () => new Date((clock += 1000));
  const queue = new WorkflowRunQueue({ workspaceDb: () => ws, projectDb: slot, repoRootOf: () => '/repo', now });
  const deliveries: Harness['deliveries'] = [];
  const results: DispatchDeliveryResult[] = [];
  const inWorkspace = new Set<string>(['code', 'spec', 'other']);
  const files: Harness['files'] = new Map();
  const readRunUpdate = async (runProjectId: string, runId: string): Promise<WorkflowRunUpdateRead> => {
    if (!inWorkspace.has(runProjectId)) return { kind: 'gone' };
    const state = files.get(`${runProjectId}/${runId}`);
    if (!state) return { kind: 'gone' };
    return { kind: 'state', state, content: { sourceKind: 'local-run', project: runProjectId, runId, state } };
  };
  const makeDispatch = () =>
    new WorkflowRunDispatch({
      db: () => ws,
      readRunUpdate,
      deliver: (dispatcher, eventKey, content) => {
        deliveries.push({ dispatcher, eventKey, content });
        return results.shift() ?? 'turn';
      },
      queue: () => queue,
      projectInWorkspace: (id) => inWorkspace.has(id),
      runFileExists: (runProjectId, runId) => inWorkspace.has(runProjectId) && files.has(`${runProjectId}/${runId}`),
      now,
      timers: { setInterval: () => 'h', clearInterval: () => {} },
    });
  const dispatch = makeDispatch();
  return {
    ws,
    queue,
    dispatch,
    deliveries,
    results,
    inWorkspace,
    slotReady,
    files,
    advance: (ms) => {
      clock += ms;
    },
    slotOf,
    restart: makeDispatch,
  };
}

/** A new start through the agent's channel, admitted to the queue. */
function queuedStart(h: Harness, runId = 'r1', runProjectId = 'code') {
  const entry = h.queue.admit({ runProjectId, runId, kind: 'start', workflowProjectId: 'wf', payload: { input: INPUT, createdBy: 'agent' } });
  h.dispatch.onQueued(runProjectId, { id: runId, start: 'new' }, DISPATCHER);
  return entry;
}

const payloadRow = (h: Harness, project: string, runId: string) =>
  h.slotOf(project).prepare('SELECT run_id FROM workflow_run_queue_payload WHERE run_id = ?').get(runId);

describe('M66 restart — the start queue put in order before listen (qwnu3zlx)', () => {
  it('[ac:ac-zywa-pozycja-start-ktorej-plik-przebi] [section:qwnu3zlx] a live `start` entry whose run file exists stops being live and does not start again; then the row delivers the run as `interrupted`', async () => {
    const h = harness();
    queuedStart(h);
    // The start happened before the restart: its file is on disk, the entry was still live.
    h.files.set('code/r1', 'interrupted');
    const after = h.restart();
    await after.review();
    expect(h.queue.liveEntries()).toEqual([]);
    expect(h.queue.lastEntryOf('code', 'r1')).toBeNull();
    expect(payloadRow(h, 'code', 'r1')).toBeUndefined();
    // The queue first, then the index: the row of the started run delivers its state.
    expect(h.deliveries.map((d) => d.eventKey)).toEqual(['local:code:r1:1:interrupted']);
  });

  it('[section:qwnu3zlx] [section:666gobpq] a payload not reachable before listen stays as an orphan, swept by the next admission in its project', async () => {
    const h = harness();
    queuedStart(h);
    h.files.set('code/r1', 'interrupted');
    h.slotReady.delete('code');
    await h.restart().review();
    expect(h.queue.liveEntries()).toEqual([]);
    expect(payloadRow(h, 'code', 'r1')).toBeDefined();
    h.slotReady.add('code');
    expect(h.queue.sweepOrphans('code')).toEqual(['r1']);
  });

  it('[section:qwnu3zlx] a live `start` entry without a run file stays live, and its row is skipped', async () => {
    const h = harness();
    const entry = queuedStart(h);
    await h.restart().review();
    expect(h.queue.liveEntries().map((e) => e.id)).toEqual([entry.id]);
    expect(h.deliveries).toEqual([]);
    expect(h.dispatch.index.get('code', 'r1')).toMatchObject({ closedAt: null });
  });

  it('[section:qwnu3zlx] [section:5mi1wft5] the live entries of a project outside the workspace leave `refused` and their exit is delivered with PROJECT_NOT_IN_WORKSPACE', async () => {
    const h = harness();
    h.slotReady.add('other');
    const entry = queuedStart(h, 'r2', 'other');
    h.inWorkspace.delete('other');
    h.slotReady.delete('other');
    await h.restart().review();
    expect(h.queue.entry(entry.id)).toMatchObject({ exit: 'refused' });
    expect(h.queue.entry(entry.id)!.deliveredAt).not.toBeNull();
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0]!.eventKey).toBe(`local:other:r2:q${entry.id}:not-started`);
    expect(h.deliveries[0]!.content.reason).toBe(QUEUE_EXIT_PROJECT_NOT_IN_WORKSPACE);
  });

  it('[ac:ac-przeglad-przy-starcie-serwera-kasuje] [section:5mi1wft5] [section:qwnu3zlx] a trace older than 7 days is deleted with its payload and the index row of its new start, also with its delivery open', async () => {
    const h = harness();
    const old = queuedStart(h, 'r1');
    h.queue.markExit(old.id, 'refused', { code: 'WORKFLOW_NOT_RELEASED', message: 'not released' });
    h.results.push('not-ready');
    expect(await h.dispatch.onQueueExit(old)).toBe('not-ready');
    h.dispatch.close();
    h.advance(WORKFLOW_RUN_QUEUE_TRACE_RETENTION_MS + 60_000);
    // A trace younger than 7 days stays.
    const young = queuedStart(h, 'r3');
    h.queue.markExit(young.id, 'cancelled');
    // The delivery of the old trace is still not possible at the review.
    h.results.push('not-ready', 'turn');
    const after = h.restart();
    await after.review();
    expect(h.queue.entry(old.id)).toBeNull();
    expect(payloadRow(h, 'code', 'r1')).toBeUndefined();
    expect(after.index.get('code', 'r1')).toBeNull();
    expect(after.pendingCount()).toBe(0);
    expect(h.queue.entry(young.id)).toMatchObject({ exit: 'cancelled' });
    expect(after.index.get('code', 'r3')).not.toBeNull();
  });

  it('[section:5mi1wft5] a resume trace older than 7 days is deleted, while the index row of its run with a file stays', async () => {
    const h = harness();
    h.files.set('code/r1', 'waiting');
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r1', 1);
    const entry = h.queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'resume', payload: { createdBy: 'agent' } });
    h.queue.markExit(entry.id, 'cancelled');
    await h.dispatch.onQueueExit(entry);
    h.advance(WORKFLOW_RUN_QUEUE_TRACE_RETENTION_MS + 60_000);
    const after = h.restart();
    await after.review();
    expect(h.queue.entry(entry.id)).toBeNull();
    expect(after.index.get('code', 'r1')).toMatchObject({ startSeq: 1 });
  });
});

describe('M66 restart — the rows of the dispatch index (zy9c8p6x)', () => {
  it('[ac:ac-przebieg-z-plikiem-otwartym-wierszem] [section:zy9c8p6x] a run with its file, an open row and a live resume entry gets the undelivered `interrupted`, with the current start_seq', async () => {
    const h = harness();
    h.files.set('code/r1', 'interrupted');
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r1', 1);
    h.dispatch.onAdmitted('code', 'r1', 'resume');
    // The second start went `interrupted` with its delivery lost; a resume was queued meanwhile.
    h.queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'resume', payload: { createdBy: 'agent' } });
    const after = h.restart();
    await after.review();
    expect(h.deliveries.map((d) => d.eventKey)).toEqual(['local:code:r1:2:interrupted']);
    expect(h.deliveries[0]!.content.state).toBe('interrupted');
    expect(after.index.get('code', 'r1')!.closedAt).not.toBeNull();
    // The live resume entry stays for the dequeue after listen.
    expect(h.queue.liveEntryOf('code', 'r1')).not.toBeNull();
  });

  it('[section:zy9c8p6x] a run with its file and a resume trace is handled as before: its file state is delivered', async () => {
    const h = harness();
    h.files.set('code/r1', 'waiting');
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    const entry = h.queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'resume', payload: { createdBy: 'agent' } });
    h.queue.markExit(entry.id, 'cancelled');
    h.queue.markDelivered(entry.id);
    await h.restart().review();
    expect(h.deliveries.map((d) => d.eventKey)).toEqual(['local:code:r1:1:waiting']);
  });

  it('[section:zy9c8p6x] [section:666gobpq] a row is deleted when the file is gone and the run has no entry, live or trace; kept while it has one', async () => {
    const h = harness();
    // r1: no file, no entry, closed row → deleted.
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r1', 1);
    // r2: no file, no entry, open row → deleted.
    h.dispatch.onAdmitted('code', 'r2', 'new', DISPATCHER);
    // r3: no file, a resume trace, closed row → kept.
    h.dispatch.onAdmitted('code', 'r3', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r3', 1);
    const trace = h.queue.admit({ runProjectId: 'code', runId: 'r3', kind: 'resume', payload: { createdBy: 'agent' } });
    h.queue.markExit(trace.id, 'cancelled');
    h.queue.markDelivered(trace.id);
    // r4: a done run with a closed row → deleted.
    h.files.set('code/r4', 'done');
    h.dispatch.onAdmitted('code', 'r4', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r4', 1);
    const after = h.restart();
    await after.review();
    expect(after.index.get('code', 'r1')).toBeNull();
    expect(after.index.get('code', 'r2')).toBeNull();
    expect(after.index.get('code', 'r3')).not.toBeNull();
    expect(after.index.get('code', 'r4')).toBeNull();
    expect(h.deliveries).toEqual([]);
  });

  it('[section:zy9c8p6x] [section:666gobpq] a `done` run with a closed row is deleted whatever its entries: the queue first delivers the open resume trace, then the row goes', async () => {
    const h = harness();
    h.files.set('code/r1', 'done');
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r1', 1);
    const trace = h.queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'resume', payload: { createdBy: 'agent' } });
    h.queue.markExit(trace.id, 'cancelled');
    const after = h.restart();
    await after.review();
    expect(h.deliveries.map((d) => d.eventKey)).toEqual([`local:code:r1:q${trace.id}:not-started`]);
    expect(h.queue.entry(trace.id)!.deliveredAt).not.toBeNull();
    expect(after.index.get('code', 'r1')).toBeNull();
    expect(after.pendingCount()).toBe(0);
  });

  it('[section:zy9c8p6x] [section:666gobpq] a `done` run with a closed row and a resume trace still undeliverable loses its row too; the retry then finds no row and closes', async () => {
    const h = harness();
    h.files.set('code/r1', 'done');
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r1', 1);
    const trace = h.queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'resume', payload: { createdBy: 'agent' } });
    h.queue.markExit(trace.id, 'cancelled');
    // Before listen no project has a ready context.
    h.slotReady.delete('code');
    const after = h.restart();
    await after.review();
    expect(after.index.get('code', 'r1')).toBeNull();
    expect(after.pendingCount()).toBe(1);
    h.slotReady.add('code');
    await after.retryPending();
    expect(h.deliveries).toEqual([]);
    expect(after.pendingCount()).toBe(0);
  });

  it('[section:zy9c8p6x] [section:666gobpq] a run with its file, not `done`, with a closed row and a resume trace keeps its row', async () => {
    const h = harness();
    h.files.set('code/r1', 'interrupted');
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r1', 1);
    const trace = h.queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'resume', payload: { createdBy: 'agent' } });
    h.queue.markExit(trace.id, 'cancelled');
    h.queue.markDelivered(trace.id);
    const after = h.restart();
    await after.review();
    expect(after.index.get('code', 'r1')).not.toBeNull();
    expect(h.deliveries).toEqual([]);
  });
});

describe('M66 readRunUpdateWithResumeEntry (zy9c8p6x)', () => {
  const fileRead: WorkflowRunUpdateRead = {
    kind: 'state',
    state: 'interrupted',
    content: { sourceKind: 'local-run', project: 'code', runId: 'r1', state: 'interrupted' },
  };

  it('[ac:ac-przebieg-z-plikiem-otwartym-wierszem] [section:zy9c8p6x] the channel reads `running` because of a deferred start, the last entry is a resume, the lock is free → the state of the file', () => {
    expect(
      readRunUpdateWithResumeEntry({
        channelRead: { kind: 'running' },
        lastEntryOf: () => ({ kind: 'resume' }),
        lockHeld: () => false,
        readFromFile: () => fileRead,
      }),
    ).toEqual(fileRead);
  });

  it('[section:zy9c8p6x] the same, but the run holds the lock → `running`, its own exit delivers', () => {
    let fileReads = 0;
    expect(
      readRunUpdateWithResumeEntry({
        channelRead: { kind: 'running' },
        lastEntryOf: () => ({ kind: 'resume' }),
        lockHeld: () => true,
        readFromFile: () => {
          fileReads++;
          return fileRead;
        },
      }),
    ).toEqual({ kind: 'running' });
    expect(fileReads).toBe(0);
  });

  it('[section:zy9c8p6x] the last entry is not a resume → the channel read is unchanged', () => {
    for (const last of [{ kind: 'start' as const }, null]) {
      expect(
        readRunUpdateWithResumeEntry({
          channelRead: { kind: 'running' },
          lastEntryOf: () => last,
          lockHeld: () => false,
          readFromFile: () => fileRead,
        }),
      ).toEqual({ kind: 'running' });
    }
  });

  it('[section:zy9c8p6x] a channel read other than `running` is never replaced; an unreadable file falls back to the channel read', () => {
    const waiting: WorkflowRunUpdateRead = { ...fileRead, state: 'waiting' } as WorkflowRunUpdateRead;
    expect(
      readRunUpdateWithResumeEntry({ channelRead: waiting, lastEntryOf: () => ({ kind: 'resume' }), lockHeld: () => false, readFromFile: () => fileRead }),
    ).toBe(waiting);
    expect(
      readRunUpdateWithResumeEntry({ channelRead: { kind: 'running' }, lastEntryOf: () => ({ kind: 'resume' }), lockHeld: () => false, readFromFile: () => null }),
    ).toEqual({ kind: 'running' });
  });
});
