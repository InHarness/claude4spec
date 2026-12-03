/**
 * 2.1.113 — M66 (Workflow Runs), API (L4 `zr4pu38c`): the router
 * `/api/workflow-runs` (endpoints `post-api-workflow-runs`,
 * `get-api-workflow-runs`, `get-api-workflow-runs-id`) over run files in a
 * temporary runs root. The start is a stub: the router maps the engine's
 * refusals onto their statuses and decides nothing itself.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workflowRunsRouter } from './workflow-runs.js';
import { newWorkflowRunFile, writeWorkflowRunFile, type WorkflowRunsRoot } from '../workflows/run-file.js';
import { WorkflowStartRefusalError, type WorkflowStartRequest } from '../workflows/start.js';
import type { StartedWorkflowRun } from '../workflows/loop.js';
import type { WorkflowDeclaration } from '../workflows/declaration.js';
import { loopRunOf, resetLoopLocksForTests, tryTakeLoopLock } from '../workflows/run-state.js';
import { WORKFLOW_REFUSALS, type WorkflowRunFile } from '../../shared/workflow-runs.js';

let dir: string;
let runsRoot: WorkflowRunsRoot;
let requests: WorkflowStartRequest[];
let refusal: WorkflowStartRefusalError | null;

function app() {
  const a = express();
  a.use(express.json());
  a.use(
    '/api/workflow-runs',
    workflowRunsRouter({
      runsRoot,
      project: { capabilities: { has: () => true }, repoRootFor: () => null },
      registry: new Map(),
      start: async (req) => {
        requests.push(req);
        if (refusal) throw refusal;
        const id = req.kind === 'resume' ? req.id : 'r-new';
        const never = new Promise<never>(() => {});
        return {
          id,
          path: `${id}.json`,
          rootId: runsRoot.rootId,
          threadId: `thread-of-${id}`,
          run: never,
          report: never,
        } as StartedWorkflowRun;
      },
    }),
  );
  return a;
}

/**
 * 2.1.114: a router over a thread store stub — `r1` has a workflow thread on
 * this machine and two workflow sub-threads; every other run has neither.
 */
function appWithThreads() {
  return express().use(
    '/api/workflow-runs',
    workflowRunsRouter({
      runsRoot,
      project: { capabilities: { has: () => true }, repoRootFor: () => null },
      registry: new Map(),
      start: async () => {
        throw new Error('not used');
      },
      workflowThreadOf: (runPath) => (runPath === 'r1.json' ? 'wf-thread-r1' : null),
      threadsOfRun: (runPath) =>
        runPath === 'r1.json'
          ? [
              { id: 'sub-1', title: 'planner — r1', createdAt: '2026-12-01T00:00:00.000Z', pin: { runPath, role: 'planner' } },
              {
                id: 'sub-2',
                title: 'executor — r1 / s1',
                createdAt: '2026-12-01T00:01:00.000Z',
                pin: { runPath, role: 'executor', stepId: 's1', partId: 'p1' },
              },
            ]
          : [],
    }),
  );
}

function run(id: string, over: Partial<WorkflowRunFile> = {}): WorkflowRunFile {
  const file = newWorkflowRunFile({
    id,
    workflow: 'demo-flow',
    input: { kind: 'plan', projectId: 'spec', path: `${id}.md` },
    createdBy: 'user',
    baseSha: 'a'.repeat(40),
    settings: {},
  });
  const full = { ...file, ...over };
  writeWorkflowRunFile(runsRoot, full);
  return full;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-runs-route-'));
  runsRoot = { rootId: 'workflow-runs', dir };
  requests = [];
  refusal = null;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('POST /api/workflow-runs', () => {
  it('[entity:post-api-workflow-runs] [entity:workflow-run-started-response] answers 202 with the id of a new run and the threadId of its workflow thread, before the loop', async () => {
    const res = await request(app())
      .post('/api/workflow-runs')
      .send({ workflow: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' }, new: true });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ id: 'r-new', threadId: 'thread-of-r-new', state: 'running' });
    expect(requests).toEqual([
      { kind: 'new', workflow: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' }, forceNew: true },
    ]);
  });

  it('passes a resume and a resume with an answer; each answer carries the workflow thread the start made sure of', async () => {
    const resumed = await request(app()).post('/api/workflow-runs').send({ id: 'r1' });
    expect(resumed.status).toBe(202);
    expect(resumed.body.data.threadId).toBe('thread-of-r1');
    await request(app()).post('/api/workflow-runs').send({ id: 'r1', answer: 'go on' });
    expect(requests).toEqual([
      { kind: 'resume', id: 'r1' },
      { kind: 'resume', id: 'r1', answer: 'go on' },
    ]);
  });

  it('refuses a malformed body with 400 VALIDATION', async () => {
    for (const body of [{}, { workflow: 'x', id: 'y' }, { workflow: 'x' }, { workflow: 'x', input: { kind: 'plan' } }, { id: 'r', answer: '' }]) {
      const res = await request(app()).post('/api/workflow-runs').send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    }
    expect(requests).toEqual([]);
  });

  it.each(Object.entries(WORKFLOW_REFUSALS))('maps the engine refusal %s onto %i', async (code, status) => {
    refusal = new WorkflowStartRefusalError(code, status, `refused: ${code}`);
    const res = await request(app()).post('/api/workflow-runs').send({ id: 'r1' });
    expect(res.status).toBe(status);
    expect(res.body.error).toEqual({ code, message: `refused: ${code}` });
  });

  it("returns a workflow's own refusal with the status of its declaration", async () => {
    refusal = new WorkflowStartRefusalError('PLAN_NOT_READY', 412, 'the plan is not ready');
    const res = await request(app())
      .post('/api/workflow-runs')
      .send({ workflow: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' } });
    expect(res.status).toBe(412);
    expect(res.body.error.code).toBe('PLAN_NOT_READY');
  });

  /**
   * 2.1.114 (`c4s run-workflow`): the terminal names the workflow and the
   * artifact, not its kind — an input without `kind` takes the kind of the
   * declaration's `Wejście`; a workflow outside the registry is the engine's
   * `422 WORKFLOW_NOT_FOUND`, before any start.
   */
  it('[entity:post-api-workflow-runs] [entity:run-workflow] an input without `kind` takes the kind of the declaration\'s `Wejście`; for a workflow outside the registry it is 422 WORKFLOW_NOT_FOUND', async () => {
    const DECL = {
      workflow: { name: 'demo-flow', input: { kind: 'plan', project: 'current' }, commitRepository: 'spec' },
      roles: [],
    } as unknown as WorkflowDeclaration;
    const withRegistry = express();
    withRegistry.use(express.json());
    withRegistry.use(
      '/api/workflow-runs',
      workflowRunsRouter({
        runsRoot,
        project: { capabilities: { has: () => true }, repoRootFor: () => null },
        registry: new Map([['demo-flow', DECL]]),
        start: async (req) => {
          requests.push(req);
          const never = new Promise<never>(() => {});
          return { id: 'r-new', path: 'r-new.json', rootId: runsRoot.rootId, threadId: 't', run: never, report: never } as StartedWorkflowRun;
        },
      }),
    );
    const res = await request(withRegistry)
      .post('/api/workflow-runs')
      .send({ workflow: 'demo-flow', input: { projectId: 'spec', path: 'p.md' } });
    expect(res.status).toBe(202);
    expect(requests).toEqual([{ kind: 'new', workflow: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' } }]);

    const unknown = await request(withRegistry)
      .post('/api/workflow-runs')
      .send({ workflow: 'nope', input: { projectId: 'spec', path: 'p.md' } });
    expect(unknown.status).toBe(WORKFLOW_REFUSALS.WORKFLOW_NOT_FOUND);
    expect(unknown.body.error.code).toBe('WORKFLOW_NOT_FOUND');
    expect(requests).toHaveLength(1);
  });
});

describe('GET /api/workflow-runs', () => {
  it('lists the run files with their derived state and step counts, skipping a broken file', async () => {
    run('r1');
    run('r2', { done: true });
    run('r3', { waiting: { at: { step: 's1' }, since: '2026-01-01T00:00:00.000Z', reason: 'gate', question: 'ok?' } });
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
    const res = await request(app()).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.data.map((r: { id: string; state: string }) => [r.id, r.state])).toEqual([
      ['r1', 'interrupted'],
      ['r2', 'done'],
      ['r3', 'waiting'],
    ]);
    expect(res.body.data[0]).toMatchObject({ workflow: 'demo-flow', committedSteps: 0, totalSteps: 0 });
  });

  it('[entity:get-api-workflow-runs] carries `runs`: empty without a Runs source, else the Runs with a workflow input of the project', async () => {
    expect((await request(app()).get('/api/workflow-runs')).body.runs).toEqual([]);
    const row = {
      runId: '01jb3k9x7q2m4n5p6r8s0t1v2w',
      input: { kind: 'plan', projectId: 'spec', path: 'p.md' },
      host: { hostId: 'h_a', id: 'a', name: 'name-a' },
      state: 'unknown',
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const withRuns = express().use(
      '/api/workflow-runs',
      workflowRunsRouter({
        runsRoot,
        project: { capabilities: { has: () => true }, repoRootFor: () => null },
        registry: new Map(),
        start: async () => {
          throw new Error('not used');
        },
        runs: async () => [row],
      }),
    );
    const res = await request(withRuns).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    expect(res.body.runs).toEqual([row]);
  });

  it('[ac:ac-wiersz-get-api-workflow-runs-niesie-t] [entity:get-api-workflow-runs] a row carries threadId only for a run with a workflow thread on this machine', async () => {
    run('r1');
    run('r2');
    const res = await request(appWithThreads()).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    const [r1, r2] = res.body.data as Array<Record<string, unknown>>;
    expect(r1).toMatchObject({ id: 'r1', threadId: 'wf-thread-r1' });
    expect(r2!.id).toBe('r2');
    expect(r2).not.toHaveProperty('threadId');
    // Without a thread store no row carries it.
    const plain = await request(app()).get('/api/workflow-runs');
    expect(plain.body.data[0]).not.toHaveProperty('threadId');
  });

  it('refuses a bad window with 400', async () => {
    expect((await request(app()).get('/api/workflow-runs').query({ limit: '0' })).status).toBe(400);
  });
});

describe('GET /api/workflow-runs/:id', () => {
  it('returns the file, its state and a report when not running', async () => {
    run('r1', { done: true });
    const res = await request(app()).get('/api/workflow-runs/r1');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: 'r1', state: 'done', steps: [] });
    expect(res.body.data.report).toMatchObject({ commits: [], decisions: [], conflicts: [] });
  });

  it('[ac:ac-get-api-workflow-runs-id-niesie-threa] [entity:get-api-workflow-runs-id] carries threadId only for a run with a workflow thread on this machine', async () => {
    run('r1');
    run('r2');
    const withThread = await request(appWithThreads()).get('/api/workflow-runs/r1');
    expect(withThread.status).toBe(200);
    expect(withThread.body.data.threadId).toBe('wf-thread-r1');
    const without = await request(appWithThreads()).get('/api/workflow-runs/r2');
    expect(without.status).toBe(200);
    expect(without.body.data).not.toHaveProperty('threadId');
    expect(without.body.data.threads).toEqual([]);
  });

  it('[ac:ac-get-api-workflow-runs-id-zwraca-w-thr] [entity:get-api-workflow-runs-id] returns the workflow sub-threads of the run in threads[], from their step pins', async () => {
    run('r1');
    const res = await request(appWithThreads()).get('/api/workflow-runs/r1');
    expect(res.status).toBe(200);
    expect(res.body.data.threads).toEqual([
      { threadId: 'sub-1', title: 'planner — r1', role: 'planner', createdAt: '2026-12-01T00:00:00.000Z' },
      {
        threadId: 'sub-2',
        title: 'executor — r1 / s1',
        role: 'executor',
        stepId: 's1',
        partId: 'p1',
        createdAt: '2026-12-01T00:01:00.000Z',
      },
    ]);
  });

  it('answers 404 WORKFLOW_RUN_NOT_FOUND for an unknown or a bad id', async () => {
    for (const id of ['nope', '..%2Fx']) {
      const res = await request(app()).get(`/api/workflow-runs/${id}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('WORKFLOW_RUN_NOT_FOUND');
    }
  });

  it('answers 500 WORKFLOW_RUN_FILE_INVALID for a file without the shape', async () => {
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
    const res = await request(app()).get('/api/workflow-runs/broken');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('WORKFLOW_RUN_FILE_INVALID');
  });
});

/**
 * 2.1.114 — `POST /api/workflow-runs/:id/stop` (endpoint
 * `post-api-workflow-runs-id-stop`, dto `workflow-run-stop-response`), the
 * REST channel of `stop_workflow`. The workflow is in the registry and its
 * commit repository is a temporary directory, so a run can hold the loop lock.
 */
describe('POST /api/workflow-runs/:id/stop', () => {
  let repo: string;
  const DECL = {
    workflow: { name: 'demo-flow', commitRepository: 'spec' },
    roles: [],
  } as unknown as WorkflowDeclaration;

  function stopApp() {
    return express().use(
      '/api/workflow-runs',
      workflowRunsRouter({
        runsRoot,
        project: { capabilities: { has: () => true }, repoRootFor: () => repo },
        registry: new Map([['demo-flow', DECL]]),
        start: async () => {
          throw new Error('not used');
        },
      }),
    );
  }

  beforeEach(() => {
    resetLoopLocksForTests();
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-stop-repo-'));
  });
  afterEach(() => {
    resetLoopLocksForTests();
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('[entity:post-api-workflow-runs-id-stop] [entity:workflow-run-stop-response] a running run: sets the stop marker, aborts the turn in progress and answers 200 with the state at the moment of the answer; a repeat gives the same', async () => {
    run('r1');
    expect(tryTakeLoopLock(repo, 'r1')).toBe(true);
    const handle = loopRunOf(repo, 'r1')!;
    let aborts = 0;
    handle.abortTurn = () => {
      aborts++;
    };
    const res = await request(stopApp()).post('/api/workflow-runs/r1/stop');
    expect(res.status).toBe(200);
    // The loop leaves at its next checkpoint; at the moment of the answer it still holds the lock.
    expect(res.body.data).toEqual({ id: 'r1', state: 'running' });
    expect(handle.stopRequested).toBe(true);
    expect(aborts).toBe(1);
    const again = await request(stopApp()).post('/api/workflow-runs/r1/stop');
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual({ id: 'r1', state: 'running' });
    expect(handle.stopRequested).toBe(true);
  });

  it('[entity:post-api-workflow-runs-id-stop] a run without a loop in process (waiting, interrupted, done) comes back unchanged with its state, also on a repeat', async () => {
    const waiting = run('r-wait', { waiting: { at: { step: 's1' }, since: '2026-01-01T00:00:00.000Z', reason: 'gate', question: 'ok?' } });
    const interrupted = run('r-int');
    const done = run('r-done', { done: true });
    for (const [file, state] of [
      [waiting, 'waiting'],
      [interrupted, 'interrupted'],
      [done, 'done'],
    ] as const) {
      const before = fs.readFileSync(path.join(dir, `${file.id}.json`), 'utf8');
      for (let i = 0; i < 2; i++) {
        const res = await request(stopApp()).post(`/api/workflow-runs/${file.id}/stop`);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ id: file.id, state });
      }
      expect(fs.readFileSync(path.join(dir, `${file.id}.json`), 'utf8')).toBe(before);
    }
    // No loop of these runs holds the lock, so no stop marker was made.
    expect(loopRunOf(repo, 'r-int')).toBeNull();
  });

  it('[entity:post-api-workflow-runs-id-stop] answers 404 WORKFLOW_RUN_NOT_FOUND for an unknown or a bad id', async () => {
    for (const id of ['nope', '..%2Fx']) {
      const res = await request(stopApp()).post(`/api/workflow-runs/${id}/stop`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('WORKFLOW_RUN_NOT_FOUND');
    }
  });
});
