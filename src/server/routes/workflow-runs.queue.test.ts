/**
 * 2.2.43 — M66 "Kolejka startów", Odczyt pozycji (`hh5isgym`), Wyjście bez
 * startu i jego ślad (`5mi1wft5`), API (L4 `zr4pu38c`), Project Scoping (L10
 * `stke4n4t`): the reads of runs over the start queue — `GET
 * /api/workflow-runs`, `GET /api/workflow-runs/:id` (default view) and `GET
 * /api/workspace/workflow-runs` — over temporary runs roots and a real
 * start-queue store on in-memory databases.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import type { WorkflowRunRow } from '../../shared/entities.js';
import type { RemoteRunRow } from '../../shared/runs.js';
import type { WorkflowRunFile, WorkflowRunListRow } from '../../shared/workflow-runs.js';
import { newWorkflowRunFile, writeWorkflowRunFile, type WorkflowRunsRoot } from '../workflows/run-file.js';
import { WorkflowRunQueue } from '../workflows/run-queue.js';
import { resetLoopLocksForTests } from '../workflows/run-state.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { workflowRunsRouter, type WorkflowRunsRouterDeps } from './workflow-runs.js';
import { readRunsInContext, readRunsWithoutContext, workspaceWorkflowRunsRouter } from './workspace-workflow-runs.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const NO_WORKFLOWS = { read: async () => ({ kind: 'not-found' as const }) } as unknown as WorkflowStartProject['workflowSource'];

let dir: string;
let appRoot: WorkflowRunsRoot;
let apiRoot: WorkflowRunsRoot;
let ws: Database.Database;
let slots: Map<string, Database.Database>;
let queue: WorkflowRunQueue;
let clock: number;

function slot(projectId: string): Database.Database {
  let d = slots.get(projectId);
  if (!d) {
    d = new Database(':memory:');
    runMigrations(d);
    slots.set(projectId, d);
  }
  return d;
}

function run(root: WorkflowRunsRoot, id: string, minute: number, over: Partial<WorkflowRunFile> = {}): WorkflowRunFile {
  const file = newWorkflowRunFile({
    now: new Date(Date.UTC(2026, 11, 1, 0, minute)),
    id,
    workflowProject: 'demo-flow',
    source: { release: 'v1', releaseSha: 'f'.repeat(40) },
    input: { kind: 'plans', projectId: 'app', path: `${id}.md` },
    createdBy: 'user',
    baseSha: 'a'.repeat(40),
    settings: {},
  });
  const full = { ...file, ...over };
  writeWorkflowRunFile(root, full);
  return full;
}

/** A queued new start of `runId` in `projectId`. */
function queueStart(projectId: string, runId: string) {
  return queue.admit({
    runProjectId: projectId,
    runId,
    kind: 'start',
    workflowProjectId: 'demo-flow',
    payload: { input: { kind: 'plans', projectId: 'app', path: `${runId}.md` }, createdBy: 'user' },
  });
}

function queueResume(projectId: string, runId: string) {
  return queue.admit({ runProjectId: projectId, runId, kind: 'resume', payload: { createdBy: 'user' } });
}

function projectApp(projectId = 'app') {
  const deps: WorkflowRunsRouterDeps = {
    runsRoot: projectId === 'app' ? appRoot : apiRoot,
    project: {
      projectDir: dir,
      roots: { byKind: () => [], list: () => [] } as unknown as WorkflowRunsRouterDeps['project']['roots'],
      capabilities: { has: () => true } as unknown as WorkflowRunsRouterDeps['project']['capabilities'],
      repoRootFor: () => null,
      workflowSource: NO_WORKFLOWS,
    },
    start: async () => {
      throw new Error('not used');
    },
    workflowThreadOf: () => null,
    queue: { store: queue, projectId },
  };
  return express().use('/api/workflow-runs', workflowRunsRouter(deps));
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-runs-queue-route-')));
  appRoot = { rootId: 'workflow-runs', dir: path.join(dir, 'app', RUNS_DIR) };
  apiRoot = { rootId: 'workflow-runs', dir: path.join(dir, 'api', RUNS_DIR) };
  fs.mkdirSync(appRoot.dir, { recursive: true });
  fs.mkdirSync(apiRoot.dir, { recursive: true });
  ws = new Database(':memory:');
  runWorkspaceMigrations(ws);
  slots = new Map();
  clock = Date.parse('2026-12-01T01:00:00.000Z');
  // `app` and `api` are two projects of one repository: they share one start queue.
  queue = new WorkflowRunQueue({
    workspaceDb: () => ws,
    projectDb: slot,
    repoRootOf: (id) => (id === 'app' || id === 'api' ? dir : null),
    now: () => new Date((clock += 60_000)),
  });
  resetLoopLocksForTests();
});
afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('GET /api/workflow-runs — rows of the start queue (hh5isgym)', () => {
  it('[section:hh5isgym] [entity:get-api-workflow-runs] a queued new start without a file is a row: deferred, createdAt the admission, input from the payload, no threadId, queuePosition counting the neighbour project without naming it', async () => {
    queueStart('api', 'api-secret-run');
    const entry = queueStart('app', 'plan-a');
    const res = await request(projectApp()).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    const rows = res.body.data as WorkflowRunListRow[];
    expect(rows).toEqual([
      {
        id: 'plan-a',
        workflowProject: 'demo-flow',
        input: { kind: 'plans', projectId: 'app', path: 'plan-a.md' },
        createdAt: entry.createdAt,
        state: 'deferred',
        commitCount: 0,
        queuePosition: { ahead: 1, kind: 'start' },
      },
    ]);
    expect(JSON.stringify(res.body)).not.toContain('api-secret-run');
  });

  it('[section:hh5isgym] a run with a file and a queued resume reads deferred and carries queuePosition { ahead, kind: resume }', async () => {
    run(appRoot, 'r1', 0);
    queueStart('api', 'other');
    queueResume('app', 'r1');
    const rows = (await request(projectApp()).get('/api/workflow-runs')).body.data as WorkflowRunListRow[];
    const r1 = rows.find((r) => r.id === 'r1')!;
    expect(r1.state).toBe('deferred');
    expect(r1.queuePosition).toEqual({ ahead: 1, kind: 'resume' });
    expect(r1.queueExit).toBeUndefined();
  });

  it('[section:5mi1wft5] a trace is a row: refused carries code and message, cancelled carries neither; a new start without a file reads not-started', async () => {
    const refused = queueStart('app', 'refused-run');
    queue.markExit(refused.id, 'refused', { code: 'WORKFLOW_SETTING_INVALID', message: 'bad setting' });
    const cancelled = queueStart('app', 'cancelled-run');
    queue.markExit(cancelled.id, 'cancelled');
    const rows = (await request(projectApp()).get('/api/workflow-runs')).body.data as WorkflowRunListRow[];
    const byId = new Map(rows.map((r) => [r.id, r] as const));
    expect(byId.get('refused-run')).toMatchObject({
      state: 'not-started',
      createdAt: refused.createdAt,
      queueExit: { exit: 'refused', code: 'WORKFLOW_SETTING_INVALID', message: 'bad setting' },
    });
    expect(byId.get('refused-run')!.queuePosition).toBeUndefined();
    expect(byId.get('cancelled-run')).toMatchObject({ state: 'not-started' });
    expect(byId.get('cancelled-run')!.queueExit).toEqual({ exit: 'cancelled' });
  });

  it('a trace of a resume leaves the state of the file and the row carries queueExit', async () => {
    run(appRoot, 'r2', 0);
    const entry = queueResume('app', 'r2');
    queue.markExit(entry.id, 'cancelled');
    const rows = (await request(projectApp()).get('/api/workflow-runs')).body.data as WorkflowRunListRow[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'r2', state: 'interrupted', queueExit: { exit: 'cancelled' } });
  });
});

describe('GET /api/workflow-runs/:id — default view (hh5isgym)', () => {
  it('[entity:get-api-workflow-runs-id] a run without a file answers only id, workflowProject, input, createdAt, state and its one queue field', async () => {
    const entry = queueStart('app', 'plan-b');
    const res = await request(projectApp()).get('/api/workflow-runs/plan-b');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      id: 'plan-b',
      workflowProject: 'demo-flow',
      input: { kind: 'plans', projectId: 'app', path: 'plan-b.md' },
      createdAt: entry.createdAt,
      state: 'deferred',
      queuePosition: { ahead: 0, kind: 'start' },
    });
    queue.markExit(entry.id, 'refused', { code: 'PROJECT_NOT_READY', message: 'not ready' });
    const trace = await request(projectApp()).get('/api/workflow-runs/plan-b');
    expect(trace.body.data).toEqual({
      id: 'plan-b',
      workflowProject: 'demo-flow',
      input: { kind: 'plans', projectId: 'app', path: 'plan-b.md' },
      createdAt: entry.createdAt,
      state: 'not-started',
      queueExit: { exit: 'refused', code: 'PROJECT_NOT_READY', message: 'not ready' },
    });
  });

  it('a run with a file carries queuePosition or queueExit; an unknown run is still 404', async () => {
    run(appRoot, 'r3', 0);
    const entry = queueResume('app', 'r3');
    const queued = await request(projectApp()).get('/api/workflow-runs/r3');
    expect(queued.body.data).toMatchObject({ id: 'r3', state: 'deferred', queuePosition: { ahead: 0, kind: 'resume' } });
    queue.markExit(entry.id, 'cancelled');
    const traced = await request(projectApp()).get('/api/workflow-runs/r3');
    expect(traced.body.data).toMatchObject({ id: 'r3', state: 'interrupted', queueExit: { exit: 'cancelled' } });
    expect(traced.body.data.queuePosition).toBeUndefined();
    const unknown = await request(projectApp()).get('/api/workflow-runs/nope');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('WORKFLOW_RUN_NOT_FOUND');
  });
});

describe('GET /api/workspace/workflow-runs — the start queue as local rows (hh5isgym, stke4n4t)', () => {
  function remoteRun(): RemoteRunRow {
    return {
      runId: '01jrun0000000000000000000a',
      createdAt: '2026-12-01T00:30:00.000Z',
      projectId: 'app',
      workflow: 'demo-flow',
      artifact: { kind: 'plans', projectId: 'app', path: 'plan-a.md' },
      host: { hostId: 'h1' },
      state: 'running',
    } as RemoteRunRow;
  }

  function workspaceApp(appInContext: boolean) {
    return express().use(
      '/api/workspace/workflow-runs',
      workspaceWorkflowRunsRouter({
        projects: () => [
          {
            projectId: 'app',
            projectName: 'App',
            ...(appInContext
              ? readRunsInContext({
                  runsRoot: appRoot,
                  project: { repoRootFor: () => null, workflowSource: NO_WORKFLOWS },
                  queue: { store: queue, projectId: 'app' },
                })
              : readRunsWithoutContext(appRoot, {
                  store: { ...bindQueue(), payloadOf: () => { throw new Error('no ready context'); } },
                  projectId: 'app',
                })),
          },
          { projectId: 'api', projectName: 'API', ...readRunsWithoutContext(apiRoot, { store: queue, projectId: 'api' }) },
        ],
        listRemoteRuns: async () => [remoteRun()],
      }),
    );
  }

  /** The store's reads, bound, so one of them can be replaced. */
  function bindQueue() {
    return {
      liveEntryOf: queue.liveEntryOf.bind(queue),
      lastEntryOf: queue.lastEntryOf.bind(queue),
      aheadOf: queue.aheadOf.bind(queue),
      payloadOf: queue.payloadOf.bind(queue),
      lastEntriesOfProject: queue.lastEntriesOfProject.bind(queue),
    };
  }

  it('[ac:ac-lista-przebiegow-workspace-u-pokazuje] the list shows a queued new start that has no file yet, a local row of the entry\'s owner', async () => {
    run(appRoot, 'r-file', 0);
    const entry = queueStart('api', 'api-plan');
    const res = await request(workspaceApp(true)).get('/api/workspace/workflow-runs');
    expect(res.status).toBe(200);
    const rows = res.body.data as WorkflowRunRow[];
    const queued = rows.find((r) => r.id === 'api-plan');
    expect(queued).toEqual({
      where: { kind: 'local' },
      id: 'api-plan',
      projectId: 'api',
      projectName: 'API',
      workflowProject: 'demo-flow',
      // The payload of `api` lies in its slot; read here through the store.
      input: { kind: 'plans', projectId: 'app', path: 'api-plan.md' },
      state: 'deferred',
      createdAt: entry.createdAt,
      queuePosition: { ahead: 0, kind: 'start' },
    });
    // Newest first: the queued start was admitted after the run file and the Remote Run.
    expect(rows.map((r) => r.id)).toEqual(['api-plan', '01jrun0000000000000000000a', 'r-file']);
  });

  it('[ac:ac-wiersz-remote-runu-w-liscie-przebiego] a Remote Run row never carries queuePosition or queueExit; a local file row does', async () => {
    run(appRoot, 'r-file', 0);
    const resume = queueResume('app', 'r-file');
    const res = await request(workspaceApp(true)).get('/api/workspace/workflow-runs');
    const rows = res.body.data as WorkflowRunRow[];
    const remote = rows.find((r) => r.where.kind === 'remote')!;
    expect(remote).toBeDefined();
    expect('queuePosition' in remote).toBe(false);
    expect('queueExit' in remote).toBe(false);
    expect(rows.find((r) => r.id === 'r-file')).toMatchObject({ state: 'deferred', queuePosition: { ahead: 0, kind: 'resume' } });
    queue.markExit(resume.id, 'cancelled');
    const after = (await request(workspaceApp(true)).get('/api/workspace/workflow-runs')).body.data as WorkflowRunRow[];
    expect(after.find((r) => r.id === 'r-file')).toMatchObject({ state: 'interrupted', queueExit: { exit: 'cancelled' } });
    const remoteAfter = after.find((r) => r.where.kind === 'remote')!;
    expect(remoteAfter.queuePosition).toBeUndefined();
    expect(remoteAfter.queueExit).toBeUndefined();
  });

  it('a payload out of reach (no ready context of the owner) keeps the row without input; the window\'s cursor is unchanged', async () => {
    const entry = queueStart('app', 'app-plan');
    const rows = (await request(workspaceApp(false)).get('/api/workspace/workflow-runs')).body.data as WorkflowRunRow[];
    const queued = rows.find((r) => r.id === 'app-plan')!;
    expect(queued).toMatchObject({ where: { kind: 'local' }, projectId: 'app', state: 'deferred', createdAt: entry.createdAt });
    expect(queued.input).toBeUndefined();
    const next = (
      await request(workspaceApp(false))
        .get('/api/workspace/workflow-runs')
        .query({ beforeLocal: `${entry.createdAt},app,app-plan` })
    ).body.data as WorkflowRunRow[];
    expect(next.find((r) => r.id === 'app-plan')).toBeUndefined();
  });
});
