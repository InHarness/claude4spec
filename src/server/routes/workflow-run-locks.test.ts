/**
 * 2.1.139 — M66 (Workflow Runs), API (L4 `zr4pu38c`), `wkck84tf`: the router
 * `/api/workflow-run-locks` (endpoint `get-api-workflow-run-locks`, dto
 * `workflow-run-lock-row`) over two projects of one repository, each with its
 * own runs root. The loop lock is taken directly, keyed by the repository root.
 * 2.2.43 (M66 `wkck84tf`): the read rests on holding the loop lock, not on the
 * state `running`; the head of the start queue in dequeue without a run file
 * is the row from its live `workflow_run_queue_entry`, without `threadId`
 * (`wp4y2d40`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workflowRunLocksRouter, type WorkflowRunLockProject } from './workflow-run-locks.js';
import { newWorkflowRunFile, writeWorkflowRunFile, type WorkflowRunsRoot } from '../workflows/run-file.js';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import { WorkflowRunQueue } from '../workflows/run-queue.js';
import {
  releaseLoopLock,
  resetLoopLocksForTests,
  tryTakeLoopLock,
  tryTakeLoopLockForHead,
} from '../workflows/run-state.js';
import type { WorkflowRunLockRow } from '../../shared/workflow-runs.js';

const RUNS_DIR = '.claude4spec/workflow-runs';

/** The repository root; the projects `app` (current) and `auth` (sibling) lie in it. */
let repo: string;
let appRuns: WorkflowRunsRoot;
let authRuns: WorkflowRunsRoot;

function runsRootOf(projectDir: string): WorkflowRunsRoot {
  const root = { rootId: 'workflow-runs', dir: path.join(projectDir, RUNS_DIR) };
  fs.mkdirSync(root.dir, { recursive: true });
  return root;
}

function writeRun(root: WorkflowRunsRoot, id: string, workflowProject: string): void {
  writeWorkflowRunFile(
    root,
    newWorkflowRunFile({
      id,
      workflowProject,
      source: { release: 'v1', releaseSha: 'f'.repeat(40) },
      input: { kind: 'plans', projectId: 'app', path: `${id}.md` },
      createdBy: 'user',
      baseSha: 'a'.repeat(40),
      settings: {},
    }),
  );
}

/**
 * The start-queue store over an in-memory workspace DB; the projects `app` and
 * `auth` lie in `repo`. Once `slotsClosed` is set, any read of a project's slot
 * DB throws — the read of the lock must never reach it.
 */
let queue: WorkflowRunQueue;
let ws: Database.Database;
let slots: Map<string, Database.Database>;
let slotsClosed: boolean;
let slotReads: number;

function newQueue(): WorkflowRunQueue {
  return new WorkflowRunQueue({
    workspaceDb: () => ws,
    projectDb: (id) => {
      slotReads += 1;
      if (slotsClosed) throw new Error(`the slot DB of ${id} must not be read`);
      let d = slots.get(id);
      if (!d) {
        d = new Database(':memory:');
        runMigrations(d);
        slots.set(id, d);
      }
      return d;
    },
    repoRootOf: (id) => (id === 'app' || id === 'auth' ? repo : null),
  });
}

function admitStart(runProjectId: string, runId: string, workflowProjectId: string) {
  return queue.admit({
    runProjectId,
    runId,
    kind: 'start',
    workflowProjectId,
    payload: { input: { kind: 'plans', projectId: runProjectId, path: `${runId}.md` }, createdBy: 'user' },
  });
}

function app(withQueue = true) {
  const projects: WorkflowRunLockProject[] = [
    { projectId: 'app', runsRoot: appRuns, repoRoots: () => [repo, null], workflowThreadOf: () => null },
    {
      projectId: 'auth',
      runsRoot: authRuns,
      repoRoots: () => [repo],
      workflowThreadOf: (runPath) => (runPath === 'plan-auth.json' ? 't_01' : null),
    },
  ];
  return express().use(
    '/api/workflow-run-locks',
    workflowRunLocksRouter({
      repoRoots: () => [repo, null],
      projects: () => projects,
      ...(withQueue ? { queue } : {}),
    }),
  );
}

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-run-locks-')));
  appRuns = runsRootOf(path.join(repo, 'app'));
  authRuns = runsRootOf(path.join(repo, 'auth'));
  ws = new Database(':memory:');
  runWorkspaceMigrations(ws);
  slots = new Map();
  slotsClosed = false;
  slotReads = 0;
  queue = newQueue();
  resetLoopLocksForTests();
});
afterEach(() => {
  resetLoopLocksForTests();
  ws.close();
  for (const d of slots.values()) d.close();
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('GET /api/workflow-run-locks', () => {
  it('[ac:ac-odczyt-trwajacego-przebiegu-zwraca-pr] [entity:get-api-workflow-run-locks] [entity:workflow-run-lock-row] returns the run of a sibling project of the same repository that holds the loop lock', async () => {
    writeRun(authRuns, 'plan-auth', 'plan-execution');
    // A run of the current project that does not hold the lock is not the row.
    writeRun(appRuns, 'other', 'plan-execution');
    expect(tryTakeLoopLock(repo, 'plan-auth')).toBe(true);

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    const expected: WorkflowRunLockRow[] = [
      { runId: 'plan-auth', workflowProject: 'plan-execution', projectId: 'auth', threadId: 't_01' },
    ];
    expect(res.body.data).toEqual(expected);
  });

  it('prefers the current project and leaves `threadId` out without a workflow thread', async () => {
    writeRun(appRuns, 'mine', 'brief-implementation');
    writeRun(authRuns, 'mine', 'plan-execution');
    tryTakeLoopLock(repo, 'mine');

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ runId: 'mine', workflowProject: 'brief-implementation', projectId: 'app' }]);
  });

  it('[ac:ac-odczyt-trwajacego-przebiegu-gdy-zaden] [entity:get-api-workflow-run-locks] returns an empty list when no run of the repository holds the loop lock', async () => {
    // A run file without the lock — `waiting`, `interrupted` or `done` — holds no lock.
    writeRun(authRuns, 'plan-auth', 'plan-execution');
    // A lock taken and released leaves the lock free again.
    expect(tryTakeLoopLock(repo, 'plan-auth')).toBe(true);
    releaseLoopLock(repo, 'plan-auth');

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it('ignores the lock of another repository', async () => {
    const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-run-locks-other-')));
    try {
      writeRun(authRuns, 'plan-auth', 'plan-execution');
      tryTakeLoopLock(elsewhere, 'plan-auth');

      const res = await request(app()).get('/api/workflow-run-locks');

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('[ac:ac-odczyt-blokady-zwraca-glowe-kolejki-n] [entity:get-api-workflow-run-locks] [section:wp4y2d40] returns the head of a new start in dequeue, without a run file, with the workflowProject of the queued start', async () => {
    admitStart('auth', 'plan-billing', 'plan-execution');
    const head = queue.headOf(repo)!;
    expect(tryTakeLoopLockForHead(repo, { runId: head.runId, entryId: head.id, projectId: head.runProjectId })).toBe(true);
    // The head's project DB is not read.
    slotsClosed = true;
    slotReads = 0;

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    const expected: WorkflowRunLockRow[] = [{ runId: 'plan-billing', workflowProject: 'plan-execution', projectId: 'auth' }];
    expect(res.body.data).toEqual(expected);
    expect(slotReads).toBe(0);
  });

  it('[ac:ac-odczyt-blokady-dla-glowy-kolejki-nowe] [entity:get-api-workflow-run-locks] [section:wp4y2d40] the head of a new start in dequeue has no threadId', async () => {
    admitStart('app', 'plan-new', 'brief-implementation');
    const head = queue.headOf(repo)!;
    expect(tryTakeLoopLockForHead(repo, { runId: head.runId, entryId: head.id, projectId: head.runProjectId })).toBe(true);
    slotsClosed = true;

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).not.toHaveProperty('threadId');
    expect(res.body.data[0]).toEqual({ runId: 'plan-new', workflowProject: 'brief-implementation', projectId: 'app' });
  });

  it('[section:wp4y2d40] a router without a queue store gives no row for a head without a run file', async () => {
    admitStart('auth', 'plan-billing', 'plan-execution');
    const head = queue.headOf(repo)!;
    tryTakeLoopLockForHead(repo, { runId: head.runId, entryId: head.id, projectId: head.runProjectId });

    const res = await request(app(false)).get('/api/workflow-run-locks');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it('[section:wp4y2d40] a head in dequeue with a run file (a resume) is read from its file and thread pin', async () => {
    writeRun(authRuns, 'plan-auth', 'plan-execution');
    const entry = queue.admit({ runProjectId: 'auth', runId: 'plan-auth', kind: 'resume', payload: { createdBy: 'user' } });
    tryTakeLoopLockForHead(repo, { runId: 'plan-auth', entryId: entry.id, projectId: 'auth' });

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.body.data).toEqual([{ runId: 'plan-auth', workflowProject: 'plan-execution', projectId: 'auth', threadId: 't_01' }]);
  });

  it('[section:wkck84tf] [section:wp4y2d40] does not return queue entries that do not hold the lock; an empty list means the lock is free', async () => {
    admitStart('auth', 'plan-billing', 'plan-execution');
    admitStart('app', 'plan-next', 'plan-execution');

    const free = await request(app()).get('/api/workflow-run-locks');
    expect(free.status).toBe(200);
    expect(free.body.data).toEqual([]);

    // Another run holds the lock: the queued entries are still not rows.
    writeRun(appRuns, 'running-one', 'brief-implementation');
    tryTakeLoopLock(repo, 'running-one', 'app');
    const held = await request(app()).get('/api/workflow-run-locks');
    expect(held.body.data).toEqual([{ runId: 'running-one', workflowProject: 'brief-implementation', projectId: 'app' }]);
  });

  it('[section:wp4y2d40] reads the file of the lock\'s project only: a same-named run of a sibling is not the head', async () => {
    // `app` has a file `plan-x`; the head is the new start `plan-x` of `auth`, without a file.
    writeRun(appRuns, 'plan-x', 'brief-implementation');
    admitStart('auth', 'plan-x', 'plan-execution');
    const head = queue.headOf(repo)!;
    tryTakeLoopLockForHead(repo, { runId: head.runId, entryId: head.id, projectId: 'auth' });

    const res = await request(app()).get('/api/workflow-run-locks');

    expect(res.body.data).toEqual([{ runId: 'plan-x', workflowProject: 'plan-execution', projectId: 'auth' }]);
  });
});
