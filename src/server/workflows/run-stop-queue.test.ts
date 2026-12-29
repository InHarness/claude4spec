import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import type { DispatchMessageContent } from '../services/dispatch-message.js';
import type { Dispatcher } from '../services/dispatch-delivery.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import { workflowRunsRouter, type WorkflowRunsRouterDeps } from '../routes/workflow-runs.js';
import { createWorkflowRunsAgentChannel, WORKFLOW_RUN_NOT_FOUND, type WorkflowRunsAgentChannel } from './run-agent-channel.js';
import { WORKFLOW_RUN_NOT_DISPATCHED, WorkflowRunDispatch } from './run-dispatch.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile, type WorkflowRunsRoot } from './run-file.js';
import { WorkflowRunQueue } from './run-queue.js';
import {
  headInDequeueOf,
  loopRunOf,
  markHeadInDequeue,
  requestWorkflowRunStop,
  resetLoopLocksForTests,
  tryTakeLoopLockForHead,
  workflowRunStopState,
} from './run-state.js';

/**
 * 2.2.43 — M66 "Anulowanie" (`ewp8o2w6`, `vig1wpm2`, `drq85i8v`, `5mi1wft5`;
 * brief §1.10): `stop_workflow` on a run with a live start-queue entry whose
 * dequeue has not begun leaves it as `cancelled` and answers `cancelled: true`;
 * the state is `not-started` (a new start) or the file's (a resume); on the
 * trace the stop changes nothing; the dispatcher of a run with a dispatch
 * index row hears `not-started` with the reason `cancelled`, from every channel.
 */

const DISPATCHER: Dispatcher = { project: 'spec', threadId: 'thread-1' };
const INPUT = { kind: 'briefs', projectId: 'code', path: 'briefs/b.md' };

let tmp: string;
let repo: string;
let runsRoot: WorkflowRunsRoot;
let ws: Database.Database;
let slot: Database.Database;
let queue: WorkflowRunQueue;
let dispatch: WorkflowRunDispatch;
let deliveries: Array<{ dispatcher: Dispatcher; eventKey: string; content: DispatchMessageContent }>;
let channel: WorkflowRunsAgentChannel;

function runFile(id: string, patch: Partial<WorkflowRunFile> = {}): WorkflowRunFile {
  const file = newWorkflowRunFile({ id, workflowProject: 'wf', input: INPUT, createdBy: 'agent', baseSha: 'base', settings: {} });
  Object.assign(file, patch);
  writeWorkflowRunFile(runsRoot, file);
  return file;
}

/** A new start admitted to the queue; through the agent's channel it has a dispatch index row. */
function queuedStart(runId: string, viaAgent = true) {
  const entry = queue.admit({ runProjectId: 'code', runId, kind: 'start', workflowProjectId: 'wf', payload: { input: INPUT, createdBy: viaAgent ? 'agent' : 'user' } });
  if (viaAgent) dispatch.onQueued('code', { id: runId, start: 'new' }, DISPATCHER);
  return entry;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetLoopLocksForTests();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-stop-queue-')));
  repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  runsRoot = { rootId: 'workflow-runs', dir: path.join(tmp, 'runs') };
  fs.mkdirSync(runsRoot.dir, { recursive: true });
  ws = new Database(':memory:');
  runWorkspaceMigrations(ws);
  slot = new Database(':memory:');
  runMigrations(slot);
  queue = new WorkflowRunQueue({ workspaceDb: () => ws, projectDb: () => slot, repoRootOf: () => repo });
  deliveries = [];
  dispatch = new WorkflowRunDispatch({
    db: () => ws,
    readRunUpdate: async () => ({ kind: 'gone' }),
    deliver: (dispatcher, eventKey, content) => {
      deliveries.push({ dispatcher, eventKey, content });
      return 'turn';
    },
    queue: () => queue,
  });
  channel = createWorkflowRunsAgentChannel({
    projectId: 'code',
    runsRoot,
    // No description source and no commit repository: a file's state is read from the file.
    project: { repoRootFor: () => null },
    start: async () => {
      throw new Error('not used');
    },
    dispatch,
    queue: { store: queue, onCancelled: (entry) => void dispatch.onQueueExit(entry) },
  });
});

afterEach(() => {
  dispatch.close();
  resetLoopLocksForTests();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M66 requestWorkflowRunStop with the start queue (ewp8o2w6)', () => {
  it('[section:ewp8o2w6] a live entry not in dequeue leaves `cancelled`; a repeat changes nothing and returns no `cancelled`', () => {
    const entry = queuedStart('r1', false);
    const cancelledEntries: number[] = [];
    const stopQueue = { queue, projectId: 'code', onCancelled: (e: { id: number }) => cancelledEntries.push(e.id) };
    expect(requestWorkflowRunStop(repo, 'r1', stopQueue)).toEqual({ cancelled: true });
    expect(queue.entry(entry.id)).toMatchObject({ exit: 'cancelled' });
    expect(queue.liveEntryOf('code', 'r1')).toBeNull();
    expect(cancelledEntries).toEqual([entry.id]);
    expect(requestWorkflowRunStop(repo, 'r1', stopQueue)).toEqual({});
    expect(cancelledEntries).toEqual([entry.id]);
  });

  it('[section:ewp8o2w6] the head in dequeue before its decided start gets the cancel mark; past it the stop marker of its loop (`cancelTooLate`)', () => {
    const a = queuedStart('a', false);
    expect(tryTakeLoopLockForHead(repo, { runId: 'a', entryId: a.id, projectId: 'code' })).toBe(true);
    expect(requestWorkflowRunStop(repo, 'a', { queue, projectId: 'code' })).toEqual({ cancelled: true });
    expect(headInDequeueOf(repo)).toMatchObject({ entryId: a.id, mark: 'cancel' });
    // The entry stays live: step 10 lets it leave as `cancelled`.
    expect(queue.liveEntryOf('code', 'a')).not.toBeNull();
    // A repeat on the head already cancelled returns no `cancelled` again.
    expect(requestWorkflowRunStop(repo, 'a', { queue, projectId: 'code' })).toEqual({});
    expect(requestWorkflowRunStop(repo, 'a', { queue, projectId: 'code' })).toEqual({});
    expect(headInDequeueOf(repo)).toMatchObject({ entryId: a.id, mark: 'cancel' });
    // Its state is the cancelled entry's, not `deferred`.
    expect(workflowRunStopState(null, repo, { queue, projectId: 'code', runId: 'a' })).toBe('not-started');

    resetLoopLocksForTests();
    expect(tryTakeLoopLockForHead(repo, { runId: 'a', entryId: a.id, projectId: 'code' })).toBe(true);
    expect(markHeadInDequeue(repo, a.id, 'start-committed')).toBe('start-committed');
    expect(requestWorkflowRunStop(repo, 'a', { queue, projectId: 'code' })).toEqual({ cancelTooLate: true });
    expect(loopRunOf(repo, 'a')!.stopRequested).toBe(true);
    expect(queue.liveEntryOf('code', 'a')).not.toBeNull();
    expect(workflowRunStopState(null, repo, { queue, projectId: 'code', runId: 'a' })).toBe('deferred');
  });

  it('[section:ewp8o2w6] the state of a cancelled head of a resume is the file\'s, not `deferred`', () => {
    const waiting = { at: 'a', since: 'now', reason: 'question' as const, question: 'Go?' };
    const file = runFile('r2', { waiting });
    const entry = queue.admit({ runProjectId: 'code', runId: 'r2', kind: 'resume', payload: { answer: 'yes', answeredBy: 'agent', createdBy: 'agent' } });
    expect(tryTakeLoopLockForHead(repo, { runId: 'r2', entryId: entry.id, projectId: 'code' })).toBe(true);
    expect(requestWorkflowRunStop(repo, 'r2', { queue, projectId: 'code' })).toEqual({ cancelled: true });
    expect(workflowRunStopState(file, repo, { queue, projectId: 'code', runId: 'r2' })).toBe('waiting');
    const interrupted = { ...file, waiting: null } as unknown as WorkflowRunFile;
    expect(workflowRunStopState(interrupted, repo, { queue, projectId: 'code', runId: 'r2' })).toBe('interrupted');
  });
});

describe('M66 stop_workflow in the agent channel on a queue entry (ewp8o2w6, drq85i8v)', () => {
  it('[ac:ac-stop-workflow-na-pozycji-kolejki-ktor] [ac:ac-anulowana-pozycja-nowego-startu-daje] [entity:dispatch-tools-stop-workflow] a live entry of a new start is cancelled: `cancelled: true` and the state `not-started`', async () => {
    const entry = queuedStart('r1');
    await expect(channel.stop('r1', 'spec')).resolves.toEqual({ id: 'r1', state: 'not-started', cancelled: true });
    expect(queue.entry(entry.id)).toMatchObject({ exit: 'cancelled' });
    await flush();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.eventKey).toBe(`local:code:r1:q${entry.id}:not-started`);
    expect(deliveries[0]!.content).toMatchObject({ state: 'not-started', reason: 'cancelled' });
  });

  it('[ac:ac-powtorzony-stop-workflow-w-kanale-age] [section:ewp8o2w6] a repeated stop on the cancelled new start returns the same state, not WORKFLOW_RUN_NOT_DISPATCHED', async () => {
    queuedStart('r1');
    await channel.stop('r1', 'spec');
    await flush();
    // The dispatch index row lives as long as the trace (closed after the delivery, not deleted).
    expect(dispatch.index.get('code', 'r1')).not.toBeNull();
    await expect(channel.stop('r1', 'spec')).resolves.toEqual({ id: 'r1', state: 'not-started' });
    await expect(channel.stop('r1', 'spec')).resolves.toEqual({ id: 'r1', state: 'not-started' });
    // No second message: the trace was not cancelled again.
    expect(deliveries).toHaveLength(1);
  });

  it('[ac:ac-powtorzony-stop-workflow-w-kanale-age] [section:ewp8o2w6] a head in dequeue of a new start: the first stop cancels it with the state `not-started`, a repeat returns the same state without `cancelled`', async () => {
    const a = queuedStart('a');
    expect(tryTakeLoopLockForHead(repo, { runId: 'a', entryId: a.id, projectId: 'code' })).toBe(true);
    await expect(channel.stop('a', 'spec')).resolves.toEqual({ id: 'a', state: 'not-started', cancelled: true });
    await expect(channel.stop('a', 'spec')).resolves.toEqual({ id: 'a', state: 'not-started' });
    expect(headInDequeueOf(repo)).toMatchObject({ entryId: a.id, mark: 'cancel' });
  });

  it('[section:ewp8o2w6] a run without a file whose project has no queue key: the cancel happens and the answer is its state, not WORKFLOW_RUN_NOT_FOUND', async () => {
    const keyless = new Proxy(queue, {
      get(target, prop, receiver) {
        if (prop === 'queueKeyOf') return () => null;
        const value = Reflect.get(target, prop, receiver) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const keylessChannel = createWorkflowRunsAgentChannel({
      projectId: 'code',
      runsRoot,
      project: { repoRootFor: () => null },
      start: async () => {
        throw new Error('not used');
      },
      dispatch,
      queue: { store: keyless, onCancelled: (entry) => void dispatch.onQueueExit(entry) },
    });
    const entry = queuedStart('r4');
    await expect(keylessChannel.stop('r4', 'spec')).resolves.toEqual({ id: 'r4', state: 'not-started', cancelled: true });
    expect(queue.entry(entry.id)).toMatchObject({ exit: 'cancelled' });
    await expect(keylessChannel.stop('r4', 'spec')).resolves.toEqual({ id: 'r4', state: 'not-started' });
  });

  it('[section:drq85i8v] the dispatcher rule holds for a queue entry: another turn project is WORKFLOW_RUN_NOT_DISPATCHED and cancels nothing; no entry at all is WORKFLOW_RUN_NOT_FOUND', async () => {
    const entry = queuedStart('r1');
    await expect(channel.stop('r1', 'other')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_DISPATCHED });
    expect(queue.entry(entry.id)).toMatchObject({ exit: null });
    await expect(channel.stop('nope', 'spec')).rejects.toMatchObject({ code: WORKFLOW_RUN_NOT_FOUND });
  });

  it('[ac:ac-anulowanie-pozycji-wznowienia-zostawi] [section:ewp8o2w6] the cancel of a queued resume leaves the run `waiting`, its file untouched', async () => {
    const waiting = { at: 'a', since: 'now', reason: 'question' as const, question: 'Go?' };
    runFile('r2', { waiting });
    dispatch.index.recordDispatch('code', 'r2', DISPATCHER);
    const before = fs.readFileSync(path.join(runsRoot.dir, 'r2.json'), 'utf8');
    const entry = queue.admit({ runProjectId: 'code', runId: 'r2', kind: 'resume', payload: { answer: 'yes', answeredBy: 'agent', createdBy: 'agent' } });
    await expect(channel.stop('r2', 'spec')).resolves.toEqual({ id: 'r2', state: 'waiting', cancelled: true });
    expect(fs.readFileSync(path.join(runsRoot.dir, 'r2.json'), 'utf8')).toBe(before);
    expect(readWorkflowRunFile(runsRoot, 'r2')!.waiting).toMatchObject({ question: 'Go?' });
    await flush();
    expect(deliveries.map((d) => d.eventKey)).toEqual([`local:code:r2:q${entry.id}:not-started`]);
    expect(deliveries[0]!.content).toMatchObject({ queueKind: 'resume', reason: 'cancelled' });
  });
});

describe('M66 POST /api/workflow-runs/:id/stop on a queue entry (ewp8o2w6)', () => {
  function app() {
    const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: '.claude4spec/workflow-runs' };
    const project: WorkflowRunsRouterDeps['project'] = {
      projectDir: tmp,
      roots: { byKind: () => [root], list: () => [root] } as unknown as WorkflowRunsRouterDeps['project']['roots'],
      capabilities: { has: () => true },
      repoRootFor: () => null,
      workflowSource: { read: async () => ({ kind: 'not-found' }) },
    };
    return express().use(
      '/api/workflow-runs',
      workflowRunsRouter({
        runsRoot,
        project,
        start: async () => {
          throw new Error('not used');
        },
        queue: { store: queue, projectId: 'code', onCancelled: (entry) => void dispatch.onQueueExit(entry) },
      }),
    );
  }

  it('[ac:ac-anulowanie-z-okna-pozycji-zleconej-pr] [section:ewp8o2w6] the cancel from the window of an entry the agent dispatched delivers `not-started` with the reason `cancelled`', async () => {
    const entry = queuedStart('r1');
    const res = await request(app()).post('/api/workflow-runs/r1/stop');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ id: 'r1', state: 'not-started', cancelled: true });
    await flush();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.dispatcher).toEqual(DISPATCHER);
    expect(deliveries[0]!.eventKey).toBe(`local:code:r1:q${entry.id}:not-started`);
    expect(deliveries[0]!.content).toMatchObject({ state: 'not-started', reason: 'cancelled' });
  });

  it('[section:ewp8o2w6] on the trace the stop is a no-op returning `not-started`; an entry without an index row is cancelled with no message', async () => {
    queuedStart('r3', false);
    const first = await request(app()).post('/api/workflow-runs/r3/stop');
    expect(first.body.data).toEqual({ id: 'r3', state: 'not-started', cancelled: true });
    const again = await request(app()).post('/api/workflow-runs/r3/stop');
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual({ id: 'r3', state: 'not-started' });
    await flush();
    expect(deliveries).toEqual([]);
  });

  it('[section:ewp8o2w6] a run with neither a file nor a queue entry is 404 WORKFLOW_RUN_NOT_FOUND', async () => {
    const res = await request(app()).post('/api/workflow-runs/nope/stop');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('WORKFLOW_RUN_NOT_FOUND');
  });
});
