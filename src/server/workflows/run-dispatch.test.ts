import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import type { DispatchDeliveryResult, Dispatcher } from '../services/dispatch-delivery.js';
import type { DispatchMessageContent } from '../services/dispatch-message.js';
import {
  assertDispatchedFrom,
  DISPATCH_RETRY_INTERVAL_MS,
  WORKFLOW_RUN_NOT_DISPATCHED,
  workflowRunAnswerHint,
  workflowRunEventKey,
  WorkflowRunDispatch,
  type WorkflowRunUpdateRead,
} from './run-dispatch.js';

/**
 * 2.1.193 — M66 "Zleceniodawca przebiegu" (`1o5r047d`, `0inanmbo`, `zy9c8p6x`,
 * `drq85i8v`; L10 `stke4n4t`): the dispatch index `workflow_run_dispatch` and
 * the delivery of Run update to the dispatcher, over an in-memory workspace DB.
 */

const DISPATCHER: Dispatcher = { project: 'spec', threadId: 'thread-1' };

function memoryDb(): Database.Database {
  const db = new Database(':memory:');
  runWorkspaceMigrations(db);
  return db;
}

function content(state: 'waiting' | 'done' | 'interrupted', runId = 'r1'): DispatchMessageContent {
  return {
    sourceKind: 'local-run',
    project: 'code',
    runId,
    workflow: 'wf',
    artifact: 'briefs/b.md',
    state,
    ...(state === 'waiting' ? { reason: 'question', question: 'Which one?' } : {}),
    reportSummary: 'summary',
    answerHint: workflowRunAnswerHint('code', runId, state),
  };
}

const stateRead = (state: 'waiting' | 'done' | 'interrupted', runId = 'r1'): WorkflowRunUpdateRead => ({
  kind: 'state',
  state,
  content: content(state, runId),
});

interface Harness {
  dispatch: WorkflowRunDispatch;
  db: Database.Database;
  deliveries: Array<{ dispatcher: Dispatcher; eventKey: string; content: DispatchMessageContent }>;
  reads: Map<string, WorkflowRunUpdateRead | null>;
  results: DispatchDeliveryResult[];
  timers: { set: number; cleared: number; fire: () => void; interval: number | null };
}

function harness(): Harness {
  const db = memoryDb();
  const deliveries: Harness['deliveries'] = [];
  const reads = new Map<string, WorkflowRunUpdateRead | null>();
  const results: DispatchDeliveryResult[] = [];
  let tick: (() => void) | null = null;
  const timers: Harness['timers'] = {
    set: 0,
    cleared: 0,
    interval: null,
    fire: () => tick?.(),
  };
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const dispatch = new WorkflowRunDispatch({
    db: () => db,
    readRunUpdate: async (p, id) => (reads.has(`${p}/${id}`) ? reads.get(`${p}/${id}`)! : { kind: 'gone' }),
    deliver: (dispatcher, eventKey, c) => {
      deliveries.push({ dispatcher, eventKey, content: c });
      return results.shift() ?? 'turn';
    },
    now: () => new Date((clock += 1000)),
    timers: {
      setInterval: (fn, ms) => {
        timers.set += 1;
        timers.interval = ms;
        tick = fn;
        return 'handle';
      },
      clearInterval: () => {
        timers.cleared += 1;
        tick = null;
      },
    },
  });
  return { dispatch, db, deliveries, reads, results, timers };
}

describe('M66 workflow_run_dispatch — the dispatch index', () => {
  it('[ac:ac-zlecenie-przebiegu-kanalem-agenta-zap] [section:1o5r047d] a new run dispatched through the agent channel writes an open row with start_seq 1', () => {
    const { dispatch } = harness();
    dispatch.checkAdmitted('code', 'r1', 'new', DISPATCHER);
    dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    const row = dispatch.index.get('code', 'r1');
    expect(row).toMatchObject({ runProjectId: 'code', runId: 'r1', dispatcherProjectId: 'spec', dispatcherThreadId: 'thread-1', startSeq: 1, closedAt: null });
    expect(dispatch.dispatcherOf('code', 'r1')).toEqual(DISPATCHER);
    expect(dispatch.index.openRows().map((r) => r.runId)).toEqual(['r1']);
  });

  it('[section:ave6h23p] a run started without a dispatcher (window, CLI, REST) writes no row and wakes nobody', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new');
    expect(h.dispatch.index.get('code', 'r1')).toBeNull();
    h.reads.set('code/r1', stateRead('done'));
    expect(await h.dispatch.onLeftRunning('code', 'r1')).toBe('no-row');
    expect(h.deliveries).toEqual([]);
  });

  it('[ac:ac-przejscie-przebiegu-zleconego-kanalem] [section:1o5r047d] a resume from any channel increments start_seq and opens the row; the dispatcher never changes; no row is created at a resume', () => {
    const { dispatch } = harness();
    dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    dispatch.index.close('code', 'r1', 1);
    expect(dispatch.index.get('code', 'r1')!.closedAt).not.toBeNull();
    // A resume from the window: no dispatcher of its own.
    dispatch.onAdmitted('code', 'r1', 'resume');
    expect(dispatch.index.get('code', 'r1')).toMatchObject({ startSeq: 2, closedAt: null, dispatcherProjectId: 'spec', dispatcherThreadId: 'thread-1' });
    // An answer through the agent channel from another thread of the same project keeps the dispatcher.
    dispatch.onAdmitted('code', 'r1', 'answer', { project: 'spec', threadId: 'thread-2' });
    expect(dispatch.index.get('code', 'r1')).toMatchObject({ startSeq: 3, dispatcherThreadId: 'thread-1' });
    // A run without a row stays without one.
    dispatch.onAdmitted('code', 'r2', 'resume');
    expect(dispatch.index.get('code', 'r2')).toBeNull();
  });

  it('[ac:ac-wznowienie-narzedziem-run-workflow-se] [section:drq85i8v] checkAdmitted refuses a resume through the agent channel of a run not dispatched from the turn project, and writes nothing', () => {
    const { dispatch } = harness();
    expect(() => dispatch.checkAdmitted('code', 'r1', 'resume', DISPATCHER)).toThrow(expect.objectContaining({ code: WORKFLOW_RUN_NOT_DISPATCHED }));
    dispatch.onAdmitted('code', 'r1', 'new', { project: 'other', threadId: 't' });
    expect(() => dispatch.checkAdmitted('code', 'r1', 'answer', DISPATCHER)).toThrow(expect.objectContaining({ code: WORKFLOW_RUN_NOT_DISPATCHED }));
    expect(dispatch.index.get('code', 'r1')!.startSeq).toBe(1);
    // A resume from a channel without a dispatcher is never refused here.
    expect(() => dispatch.checkAdmitted('code', 'r1', 'resume')).not.toThrow();
    // The dispatcher's own project passes.
    expect(() => dispatch.checkAdmitted('code', 'r1', 'resume', { project: 'other', threadId: 'x' })).not.toThrow();
  });

  it('[section:1o5r047d] close only closes the start it was delivered for — a row resumed meanwhile stays open', () => {
    const { dispatch } = harness();
    dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    dispatch.onAdmitted('code', 'r1', 'resume');
    dispatch.index.close('code', 'r1', 1);
    expect(dispatch.index.get('code', 'r1')).toMatchObject({ startSeq: 2, closedAt: null });
    dispatch.index.close('code', 'r1', 2);
    expect(dispatch.index.openRows()).toEqual([]);
  });
});

describe('M66 Run update — the delivery at every leaving of running', () => {
  it('[ac:ac-zlecenie-przebiegu-kanalem-agenta-zap] [section:0inanmbo] waiting is delivered with the key local:<project>:<id>:<start_seq>:<state>, and the row closes', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.reads.set('code/r1', stateRead('waiting'));
    expect(await h.dispatch.onLeftRunning('code', 'r1')).toBe('turn');
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0]!.dispatcher).toEqual(DISPATCHER);
    expect(h.deliveries[0]!.eventKey).toBe('local:code:r1:1:waiting');
    expect(h.deliveries[0]!.content.answerHint).toEqual({ tool: 'run_workflow', parameters: { project: 'code', runId: 'r1', answer: '<your answer>' } });
    expect(h.dispatch.index.get('code', 'r1')!.closedAt).not.toBeNull();
    // A second attempt for the same start finds the row closed: no duplicate delivery.
    expect(await h.dispatch.onLeftRunning('code', 'r1')).toBe('closed');
    expect(h.deliveries).toHaveLength(1);
  });

  it('[ac:ac-drugie-przerwanie-przebiegu-zleconego] [section:0inanmbo] a second interruption after a resume is delivered again, with the next start_seq in its key', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.reads.set('code/r1', stateRead('interrupted'));
    await h.dispatch.onLeftRunning('code', 'r1');
    h.dispatch.onAdmitted('code', 'r1', 'resume');
    await h.dispatch.onLeftRunning('code', 'r1');
    expect(h.deliveries.map((d) => d.eventKey)).toEqual(['local:code:r1:1:interrupted', 'local:code:r1:2:interrupted']);
    expect(workflowRunEventKey('code', 'r1', 2, 'interrupted')).toBe('local:code:r1:2:interrupted');
  });

  it('[section:0inanmbo] done carries no hint; queued, held, duplicate and thread-gone close the row', async () => {
    expect(workflowRunAnswerHint('code', 'r1', 'done')).toBeNull();
    expect(workflowRunAnswerHint('code', 'r1', 'interrupted')).toEqual({ tool: 'run_workflow', parameters: { project: 'code', runId: 'r1' } });
    for (const result of ['queued', 'held', 'duplicate', 'thread-gone'] as const) {
      const h = harness();
      h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
      h.reads.set('code/r1', stateRead('done'));
      h.results.push(result);
      expect(await h.dispatch.onLeftRunning('code', 'r1')).toBe(result);
      expect(h.dispatch.index.get('code', 'r1')!.closedAt, result).not.toBeNull();
    }
  });

  it('[section:0inanmbo] a run read as running (a resume raced the attempt) is not delivered and its row stays open', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.reads.set('code/r1', { kind: 'running' });
    expect(await h.dispatch.onLeftRunning('code', 'r1')).toBe('running');
    expect(h.deliveries).toEqual([]);
    expect(h.dispatch.index.get('code', 'r1')!.closedAt).toBeNull();
  });

  it('[section:0inanmbo] a run whose file is gone has its row deleted', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    expect(await h.dispatch.onLeftRunning('code', 'r1')).toBe('gone');
    expect(h.dispatch.index.get('code', 'r1')).toBeNull();
  });

  it('[section:stke4n4t] not-ready leaves the row open and starts the 60 s retry queue, which delivers and stops once nothing waits', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.reads.set('code/r1', stateRead('waiting'));
    h.results.push('not-ready');
    expect(await h.dispatch.onLeftRunning('code', 'r1')).toBe('not-ready');
    expect(h.dispatch.index.get('code', 'r1')!.closedAt).toBeNull();
    expect(h.dispatch.pendingCount()).toBe(1);
    expect(h.timers.set).toBe(1);
    expect(h.timers.interval).toBe(DISPATCH_RETRY_INTERVAL_MS);
    expect(DISPATCH_RETRY_INTERVAL_MS).toBe(60_000);
    // Still not ready: stays in the queue.
    h.results.push('not-ready');
    await h.dispatch.retryPending();
    expect(h.dispatch.pendingCount()).toBe(1);
    // Ready: delivered with the same key, the row closes, the queue stops.
    await h.dispatch.retryPending();
    expect(h.deliveries.map((d) => d.eventKey)).toEqual(['local:code:r1:1:waiting', 'local:code:r1:1:waiting', 'local:code:r1:1:waiting']);
    expect(h.dispatch.index.get('code', 'r1')!.closedAt).not.toBeNull();
    expect(h.dispatch.pendingCount()).toBe(0);
    expect(h.timers.cleared).toBe(1);
  });

  it('[section:stke4n4t] a run that cannot be read now (null) goes to the retry queue', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.reads.set('code/r1', null);
    expect(await h.dispatch.onLeftRunning('code', 'r1')).toBe('not-ready');
    expect(h.dispatch.pendingCount()).toBe(1);
    h.dispatch.close();
    expect(h.dispatch.pendingCount()).toBe(0);
  });
});

describe('M66 review of the dispatch index at the server start', () => {
  it('[ac:ac-restart-serwera-w-trakcie-przebiegu-z] [section:zy9c8p6x] an open row of a run that was running at the restart is delivered as interrupted, with the key of the transition', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.dispatch.onAdmitted('code', 'r1', 'resume');
    // After a restart no loop runs: the run's project reads it as interrupted.
    h.reads.set('code/r1', stateRead('interrupted'));
    await h.dispatch.review();
    expect(h.deliveries.map((d) => d.eventKey)).toEqual(['local:code:r1:2:interrupted']);
    expect(h.dispatch.index.get('code', 'r1')!.closedAt).not.toBeNull();
  });

  it('[section:zy9c8p6x] the review deletes rows whose run file is gone and closed rows of done runs; keeps closed rows of waiting runs', async () => {
    const h = harness();
    for (const id of ['gone', 'done', 'waiting']) {
      h.dispatch.onAdmitted('code', id, 'new', DISPATCHER);
      h.dispatch.index.close('code', id, 1);
    }
    h.reads.set('code/done', stateRead('done', 'done'));
    h.reads.set('code/waiting', stateRead('waiting', 'waiting'));
    await h.dispatch.review();
    expect(h.dispatch.index.get('code', 'gone')).toBeNull();
    expect(h.dispatch.index.get('code', 'done')).toBeNull();
    expect(h.dispatch.index.get('code', 'waiting')).not.toBeNull();
    expect(h.deliveries).toEqual([]);
  });

  it('[section:zy9c8p6x] an open row whose project has no ready context goes to the retry queue', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.reads.set('code/r1', null);
    await h.dispatch.review();
    expect(h.dispatch.pendingCount()).toBe(1);
    h.dispatch.close();
  });
});

describe('M66 assertDispatchedFrom', () => {
  it('[section:drq85i8v] passes only for a row whose dispatcher is of the turn project', () => {
    expect(() => assertDispatchedFrom({ dispatcherProjectId: 'spec' }, 'spec', 'code', 'r1')).not.toThrow();
    expect(() => assertDispatchedFrom({ dispatcherProjectId: 'other' }, 'spec', 'code', 'r1')).toThrow(
      expect.objectContaining({ code: WORKFLOW_RUN_NOT_DISPATCHED }),
    );
    expect(() => assertDispatchedFrom(null, 'spec', 'code', 'r1')).toThrow(expect.objectContaining({ code: WORKFLOW_RUN_NOT_DISPATCHED }));
  });
});
