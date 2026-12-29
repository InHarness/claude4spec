import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import type { DispatchDeliveryResult, Dispatcher } from '../services/dispatch-delivery.js';
import { renderDispatchMessage, type DispatchMessageContent } from '../services/dispatch-message.js';
import {
  DISPATCH_RETRY_INTERVAL_MS,
  QUEUE_EXIT_PROJECT_NOT_IN_WORKSPACE,
  WorkflowRunDispatch,
  workflowQueueExitContent,
  workflowQueueExitEventKey,
} from './run-dispatch.js';
import { WorkflowRunQueue } from './run-queue.js';

/**
 * 2.2.43 — M66 "Wyjście bez startu i jego ślad" (`5mi1wft5`, `0inanmbo`,
 * `1o5r047d`, `ave6h23p`) and M05 (`7eom6hnt`, `gniy0q4i`): the `not-started`
 * dispatch message of a start-queue entry that left without starting, its
 * event key `q<entry id>`, the retry queue every 60 s and the closing of the
 * delivery (`delivered_at`) and of the index row of a new start.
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
  timers: { set: number; interval: number | null; fire: () => void };
  /** A new process over the same workspace DB and queue store (a server restart). */
  restart: () => WorkflowRunDispatch;
}

function harness(): Harness {
  const ws = new Database(':memory:');
  runWorkspaceMigrations(ws);
  const slots = new Map<string, Database.Database>();
  const slotReady = new Set<string>(['code']);
  const slot = (id: string): Database.Database => {
    if (!slotReady.has(id)) throw new Error(`the project ${id} has no ready context`);
    let d = slots.get(id);
    if (!d) {
      d = new Database(':memory:');
      runMigrations(d);
      slots.set(id, d);
    }
    return d;
  };
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const now = () => new Date((clock += 1000));
  const queue = new WorkflowRunQueue({ workspaceDb: () => ws, projectDb: slot, repoRootOf: () => '/repo', now });
  const deliveries: Harness['deliveries'] = [];
  const results: DispatchDeliveryResult[] = [];
  const inWorkspace = new Set<string>(['code', 'spec']);
  let tick: (() => void) | null = null;
  const timers: Harness['timers'] = { set: 0, interval: null, fire: () => tick?.() };
  const makeDispatch = () => new WorkflowRunDispatch({
    db: () => ws,
    readRunUpdate: async () => ({ kind: 'gone' }),
    deliver: (dispatcher, eventKey, content) => {
      deliveries.push({ dispatcher, eventKey, content });
      return results.shift() ?? 'turn';
    },
    queue: () => queue,
    projectInWorkspace: (id) => inWorkspace.has(id),
    now,
    timers: {
      setInterval: (fn, ms) => {
        timers.set += 1;
        timers.interval = ms;
        tick = fn;
        return 'h';
      },
      clearInterval: () => {
        tick = null;
      },
    },
  });
  const dispatch = makeDispatch();
  return { ws, queue, dispatch, deliveries, results, inWorkspace, slotReady, timers, restart: makeDispatch };
}

/** A new start through the agent's channel, admitted to the queue, then left without start. */
function queuedStart(h: Harness, runId = 'r1') {
  const entry = h.queue.admit({ runProjectId: 'code', runId, kind: 'start', workflowProjectId: 'wf', payload: { input: INPUT, createdBy: 'agent' } });
  h.dispatch.onQueued('code', { id: runId, start: 'new' }, DISPATCHER);
  return entry;
}

describe('M05 dispatch message — the `not-started` state (7eom6hnt)', () => {
  it('[ac:ac-wiadomosc-zlecenia-o-stanie-not-start] [section:7eom6hnt] the message has the line `Not started because:` with the reason, in place of the waiting lines', () => {
    const lines = renderDispatchMessage({
      sourceKind: 'local-run',
      project: 'code',
      runId: 'r1',
      workflow: 'wf',
      artifact: 'briefs/b.md',
      state: 'not-started',
      reason: 'WORKFLOW_NOT_RELEASED: no release',
      question: 'ignored',
      answerHint: { tool: 'run_workflow', parameters: { project: 'code', runId: 'r1' } },
    }).split('\n');
    expect(lines).toEqual([
      'Run update: local workflow run r1 in project code',
      'Workflow: wf · Artifact: briefs/b.md',
      'State: not-started',
      'Not started because: WORKFLOW_NOT_RELEASED: no release',
      'To answer or continue: run_workflow with {"project":"code","runId":"r1"}',
      'Answer it yourself, act on it, or ask the user in this thread when the decision is theirs.',
    ]);
  });

  it('[section:7eom6hnt] `Not started because:` never appears outside `not-started`', () => {
    const text = renderDispatchMessage({ sourceKind: 'local-run', project: 'code', runId: 'r1', state: 'waiting', reason: 'question' });
    expect(text).not.toContain('Not started because:');
    expect(text).toContain('Waiting on: question');
  });
});

describe('M66 not-started content (5mi1wft5)', () => {
  const startEntry = { runProjectId: 'code', runId: 'r1', workflowProjectId: 'wf', kind: 'start' as const, exit: 'refused' as const };

  it('[ac:ac-wiadomosc-not-started-nowego-startu-w] [section:5mi1wft5] a new start hints run_workflow with workflowProject and input', () => {
    const c = workflowQueueExitContent(startEntry, { input: INPUT, refusalCode: 'ACCESS_DENIED', refusalMessage: 'no access' }, { projectInWorkspace: true });
    expect(c).toMatchObject({ project: 'code', runId: 'r1', workflow: 'wf', artifact: 'briefs/b.md', state: 'not-started', queueKind: 'start', reason: 'ACCESS_DENIED: no access' });
    expect(c.answerHint).toEqual({ tool: 'run_workflow', parameters: { workflowProject: 'wf', input: INPUT } });
  });

  it('[ac:ac-wiadomosc-not-started-wznowienia-wska] [section:5mi1wft5] a resume hints run_workflow with project and runId', () => {
    const c = workflowQueueExitContent(
      { ...startEntry, kind: 'resume', workflowProjectId: null, exit: 'cancelled' },
      { input: null, refusalCode: null, refusalMessage: null },
      { projectInWorkspace: true },
    );
    expect(c).toMatchObject({ queueKind: 'resume', reason: 'cancelled' });
    expect(c.answerHint).toEqual({ tool: 'run_workflow', parameters: { project: 'code', runId: 'r1' } });
  });

  it('[section:5mi1wft5] a run whose project left the workspace carries only the identifiers and PROJECT_NOT_IN_WORKSPACE', () => {
    const c = workflowQueueExitContent(startEntry, null, { projectInWorkspace: false });
    expect(c).toEqual({ sourceKind: 'local-run', project: 'code', runId: 'r1', workflow: 'wf', state: 'not-started', queueKind: 'start', reason: QUEUE_EXIT_PROJECT_NOT_IN_WORKSPACE });
  });
});

describe('M66 delivery of an exit without start (5mi1wft5, 0inanmbo)', () => {
  it('[ac:ac-odmowa-przy-wyjeciu-z-kolejki-dorecza] [section:5mi1wft5] a refusal at dequeue delivers `not-started` with the key q<entry id>; the delivery and the row close, the row stays', async () => {
    const h = harness();
    const entry = queuedStart(h);
    h.queue.markExit(entry.id, 'refused', { code: 'WORKFLOW_NOT_RELEASED', message: 'not released' });
    expect(await h.dispatch.onQueueExit(entry)).toBe('turn');
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0]!.dispatcher).toEqual(DISPATCHER);
    expect(h.deliveries[0]!.eventKey).toBe(workflowQueueExitEventKey('code', 'r1', entry.id));
    expect(h.deliveries[0]!.eventKey).toBe(`local:code:r1:q${entry.id}:not-started`);
    expect(renderDispatchMessage(h.deliveries[0]!.content)).toContain('Not started because: WORKFLOW_NOT_RELEASED: not released');
    expect(h.queue.entry(entry.id)!.deliveredAt).not.toBeNull();
    // The row of a new start is closed, not deleted: it lives as long as the trace.
    const row = h.dispatch.index.get('code', 'r1');
    expect(row).not.toBeNull();
    expect(row!.closedAt).not.toBeNull();
    // A delivered exit is not delivered again.
    expect(await h.dispatch.onQueueExit(entry)).toBe('delivered');
    expect(h.deliveries).toHaveLength(1);
  });

  it('[section:5mi1wft5] a new entry of the same run has a new key, so it never gives `duplicate`', async () => {
    const h = harness();
    const first = queuedStart(h);
    h.queue.markExit(first.id, 'cancelled');
    await h.dispatch.onQueueExit(first);
    const second = queuedStart(h);
    h.queue.markExit(second.id, 'cancelled');
    await h.dispatch.onQueueExit(second);
    expect(h.deliveries.map((d) => d.eventKey)).toEqual([`local:code:r1:q${first.id}:not-started`, `local:code:r1:q${second.id}:not-started`]);
    expect(h.deliveries[1]!.content.reason).toBe('cancelled');
  });

  it('[section:5mi1wft5] [section:gniy0q4i] `not-ready` leaves the delivery open and the entry id in the retry queue, retried every 60 s', async () => {
    const h = harness();
    const entry = queuedStart(h);
    h.queue.markExit(entry.id, 'refused', { code: 'ACCESS_DENIED', message: 'no' });
    h.results.push('not-ready');
    expect(await h.dispatch.onQueueExit(entry)).toBe('not-ready');
    expect(h.queue.entry(entry.id)!.deliveredAt).toBeNull();
    expect(h.dispatch.index.get('code', 'r1')!.closedAt).toBeNull();
    expect(h.dispatch.pendingCount()).toBe(1);
    expect(h.timers.interval).toBe(DISPATCH_RETRY_INTERVAL_MS);
    await h.dispatch.retryPending();
    expect(h.deliveries.map((d) => d.eventKey)).toEqual([`local:code:r1:q${entry.id}:not-started`, `local:code:r1:q${entry.id}:not-started`]);
    expect(h.dispatch.pendingCount()).toBe(0);
    expect(h.queue.entry(entry.id)!.deliveredAt).not.toBeNull();
  });

  it.each(['queued', 'held', 'duplicate', 'thread-gone'] as const)('[section:5mi1wft5] `%s` closes the delivery', async (result) => {
    const h = harness();
    const entry = queuedStart(h);
    h.queue.markExit(entry.id, 'cancelled');
    h.results.push(result);
    expect(await h.dispatch.onQueueExit(entry)).toBe(result);
    expect(h.queue.entry(entry.id)!.deliveredAt).not.toBeNull();
    expect(h.dispatch.pendingCount()).toBe(0);
  });

  it('[section:5mi1wft5] an entry whose run has no dispatch index row delivers nothing', async () => {
    const h = harness();
    const entry = h.queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'start', workflowProjectId: 'wf', payload: { input: INPUT, createdBy: 'user' } });
    h.queue.markExit(entry.id, 'refused', { code: 'X', message: 'y' });
    expect(await h.dispatch.onQueueExit(entry)).toBe('no-row');
    expect(h.deliveries).toHaveLength(0);
  });

  it('[ac:ac-wiadomosc-not-started-wznowienia-wska] [section:5mi1wft5] a resume of a dispatched run hints project and runId and leaves its row as it is', async () => {
    const h = harness();
    h.dispatch.onAdmitted('code', 'r1', 'new', DISPATCHER);
    h.dispatch.index.close('code', 'r1', 1);
    const entry = h.queue.admit({ runProjectId: 'code', runId: 'r1', kind: 'resume', payload: { createdBy: 'agent' } });
    h.queue.markExit(entry.id, 'refused', { code: 'WORKFLOW_DONE', message: 'done' });
    expect(await h.dispatch.onQueueExit(entry)).toBe('turn');
    expect(h.deliveries[0]!.content.answerHint).toEqual({ tool: 'run_workflow', parameters: { project: 'code', runId: 'r1' } });
    expect(h.dispatch.index.get('code', 'r1')!.startSeq).toBe(1);
  });

  it('[section:5mi1wft5] a project gone from the workspace: identifiers and PROJECT_NOT_IN_WORKSPACE, the payload not read', async () => {
    const h = harness();
    const entry = queuedStart(h);
    h.queue.markExit(entry.id, 'refused');
    h.inWorkspace.delete('code');
    h.slotReady.delete('code');
    expect(await h.dispatch.onQueueExit(entry)).toBe('turn');
    const text = renderDispatchMessage(h.deliveries[0]!.content);
    expect(text).toContain(`Not started because: ${QUEUE_EXIT_PROJECT_NOT_IN_WORKSPACE}`);
    expect(text).not.toContain('Artifact:');
    expect(text).not.toContain('To answer or continue');
  });

  it('[section:5mi1wft5] a payload not readable now (no ready context) is retried; the dequeue refusal is kept for it', async () => {
    const h = harness();
    const entry = queuedStart(h);
    h.slotReady.delete('code');
    h.queue.markExit(entry.id, 'refused');
    expect(await h.dispatch.onQueueExit(entry, { code: 'PROJECT_NOT_READY', message: 'needs activation' })).toBe('not-ready');
    expect(h.deliveries).toHaveLength(0);
    h.slotReady.add('code');
    await h.dispatch.retryPending();
    expect(renderDispatchMessage(h.deliveries[0]!.content)).toContain('Not started because: PROJECT_NOT_READY: needs activation');
  });
});

describe('M66 review at the server start and exits without start (5mi1wft5, zy9c8p6x)', () => {
  it('[section:5mi1wft5] the closed row of a new start that left the queue without starting survives the review (no run file)', async () => {
    const h = harness();
    const entry = queuedStart(h);
    h.queue.markExit(entry.id, 'cancelled');
    expect(await h.dispatch.onQueueExit(entry)).toBe('turn');
    const after = h.restart();
    await after.review();
    const row = after.index.get('code', 'r1');
    expect(row).not.toBeNull();
    expect(row!.closedAt).not.toBeNull();
    expect(h.deliveries).toHaveLength(1);
  });

  it('[section:5mi1wft5] the open row of a queued new start is neither deleted nor delivered as a transition', async () => {
    const h = harness();
    queuedStart(h);
    const after = h.restart();
    await after.review();
    expect(after.index.get('code', 'r1')).toMatchObject({ closedAt: null });
    expect(h.deliveries).toHaveLength(0);
  });

  it('[ac:ac-odmowa-przy-wyjeciu-z-kolejki-dorecza] [section:5mi1wft5] the review delivers a trace whose delivery stayed open before the restart', async () => {
    const h = harness();
    const entry = queuedStart(h);
    h.queue.markExit(entry.id, 'refused', { code: 'WORKFLOW_NOT_RELEASED', message: 'not released' });
    h.results.push('not-ready');
    expect(await h.dispatch.onQueueExit(entry)).toBe('not-ready');
    h.dispatch.close();
    const after = h.restart();
    await after.review();
    expect(h.deliveries.map((d) => d.eventKey)).toEqual([`local:code:r1:q${entry.id}:not-started`, `local:code:r1:q${entry.id}:not-started`]);
    expect(renderDispatchMessage(h.deliveries[1]!.content)).toContain('Not started because: WORKFLOW_NOT_RELEASED: not released');
    expect(h.queue.entry(entry.id)!.deliveredAt).not.toBeNull();
    expect(after.index.get('code', 'r1')!.closedAt).not.toBeNull();
    expect(after.pendingCount()).toBe(0);
  });

  it('[section:5mi1wft5] [section:gniy0q4i] the review puts a still not-ready open trace back on the 60 s queue; a lost refusal falls back to `refused`', async () => {
    const h = harness();
    const entry = queuedStart(h);
    h.slotReady.delete('code');
    h.queue.markExit(entry.id, 'refused');
    expect(await h.dispatch.onQueueExit(entry, { code: 'PROJECT_NOT_READY', message: 'needs activation' })).toBe('not-ready');
    h.dispatch.close();
    const after = h.restart();
    await after.review();
    expect(h.deliveries).toHaveLength(0);
    expect(after.pendingCount()).toBe(1);
    expect(h.timers.interval).toBe(DISPATCH_RETRY_INTERVAL_MS);
    h.slotReady.add('code');
    await after.retryPending();
    expect(h.deliveries).toHaveLength(1);
    expect(renderDispatchMessage(h.deliveries[0]!.content)).toContain('Not started because: refused');
    expect(h.queue.entry(entry.id)!.deliveredAt).not.toBeNull();
    expect(after.pendingCount()).toBe(0);
  });
});
