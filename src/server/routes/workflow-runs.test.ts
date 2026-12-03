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
        return { id, path: `${id}.json`, rootId: runsRoot.rootId, run: never, report: never } as StartedWorkflowRun;
      },
    }),
  );
  return a;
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
  it('answers 202 with the id of a new run, before the loop', async () => {
    const res = await request(app())
      .post('/api/workflow-runs')
      .send({ workflow: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' }, new: true });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ id: 'r-new', state: 'running' });
    expect(requests).toEqual([
      { kind: 'new', workflow: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' }, forceNew: true },
    ]);
  });

  it('passes a resume and a resume with an answer', async () => {
    await request(app()).post('/api/workflow-runs').send({ id: 'r1' });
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
