/**
 * 2.1.113 — M66 (Workflow Runs), API (L4 `zr4pu38c`): the router
 * `/api/workflow-runs` (endpoints `post-api-workflow-runs`,
 * `get-api-workflow-runs`, `get-api-workflow-runs-id`, 2.1.129
 * `get-api-workflow-runs-id-diff`) over run files in a temporary runs root.
 * The start is a stub: the router maps the engine's refusals onto their
 * statuses and decides nothing itself. 2.1.129: a run's commit repository is
 * the one its description names, read by the file's `releaseSha` from a
 * stand-in Workflow project source — no code declaration is read.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workflowRunsRouter, type WorkflowRunsRouterDeps } from './workflow-runs.js';
import { newWorkflowRunFile, writeWorkflowRunFile, type WorkflowRunsRoot } from '../workflows/run-file.js';
import { WorkflowStartQueued, WorkflowStartRefusalError, type WorkflowStartRequest } from '../workflows/start.js';
import type { StartedWorkflowRun } from '../workflows/loop.js';
import type { WorkflowDescriptionSource } from '../workflows/workflow-candidates.js';
import { loopRunOf, resetLoopLocksForTests, tryTakeLoopLock } from '../workflows/run-state.js';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import { WorkflowRunQueue } from '../workflows/run-queue.js';
import { WORKFLOW_REFUSALS, type WorkflowRunFile } from '../../shared/workflow-runs.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RELEASE_SHA = 'f'.repeat(40);

/** The description of the Workflow project `demo-flow`: an agent, a commit, the end. */
const DESCRIPTION = {
  $schema: 'c4s-workflow/1',
  description: 'Demo workflow.',
  inputs: { artifact: { type: 'artifact', kind: 'plans' } },
  commitRepository: 'spec',
  entry: 'work',
  nodes: {
    work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: { type: 'object', properties: {} } },
    save: { type: 'commit', subject: 'work' },
    done: { type: 'end', reason: 'finished' },
  },
  edges: [
    { from: 'work', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
  ],
};

/** `demo-flow` released at {@link RELEASE_SHA}; every other Workflow project is unknown. */
const SOURCE: WorkflowDescriptionSource = {
  async read(workflowProject) {
    if (workflowProject !== 'demo-flow') return { kind: 'not-found' };
    return { kind: 'read', release: 'v1', releaseSha: RELEASE_SHA, file: { kind: 'ok', content: JSON.stringify(DESCRIPTION), truncated: false } };
  },
};

/** The project directory, also the repository of `spec` in the tests that make it one. */
let dir: string;
let runsRoot: WorkflowRunsRoot;
let requests: WorkflowStartRequest[];
let refusal: WorkflowStartRefusalError | null;
/** 2.2.43: the repository is busy — the stub admits like the engine: `queue` → queued, else WORKFLOW_RUNNING. */
let busy: { ahead: number } | null;

function git(...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
}

/** The project as the router sees it; `repo` is the commit repository of `spec` (none by default). */
function project(repo: string | null = null): WorkflowRunsRouterDeps['project'] {
  const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  return {
    projectDir: dir,
    roots: { byKind: (k: string) => (k === 'workflow-runs' ? [root] : []), list: () => [root] } as unknown as WorkflowRunsRouterDeps['project']['roots'],
    capabilities: { has: () => true },
    repoRootFor: (r) => (r === 'spec' ? repo : null),
    workflowSource: SOURCE,
  };
}

function app(repo: string | null = null) {
  const a = express();
  a.use(express.json());
  a.use(
    '/api/workflow-runs',
    workflowRunsRouter({
      runsRoot,
      project: project(repo),
      start: async (req) => {
        requests.push(req);
        if (refusal) throw refusal;
        if (busy) {
          if (req.queue !== true) throw new WorkflowStartRefusalError('WORKFLOW_RUNNING', 409, 'Another workflow run holds the loop lock of this repository.');
          throw new WorkflowStartQueued({
            id: req.kind === 'resume' ? req.id : 'r-new',
            entryId: 7,
            kind: req.kind === 'resume' ? 'resume' : 'start',
            start: req.kind === 'resume' ? 'resume' : 'new',
            deferred: { ahead: busy.ahead },
          });
        }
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
function appWithThreads(repo: string | null = null) {
  return express().use(
    '/api/workflow-runs',
    workflowRunsRouter({
      runsRoot,
      project: project(repo),
      start: async () => {
        throw new Error('not used');
      },
      workflowThreadOf: (runPath) => (runPath === 'r1.json' ? 'wf-thread-r1' : null),
      threadsOfRun: (runPath) =>
        runPath === 'r1.json'
          ? [
              { id: 'sub-1', title: 'work — r1', createdAt: '2026-12-01T00:00:00.000Z', pin: { runPath, node: 'work', path: 'work' } },
              {
                id: 'sub-2',
                title: 'builder — r1 / u1',
                createdAt: '2026-12-01T00:01:00.000Z',
                pin: { runPath, node: 'builder', path: 'units[1]/builder' },
              },
            ]
          : [],
    }),
  );
}

/** Each run made by {@link run} starts a minute after the one before it. */
let clock = 0;

function run(id: string, over: Partial<WorkflowRunFile> = {}): WorkflowRunFile {
  const file = newWorkflowRunFile({
    now: new Date(Date.UTC(2026, 11, 1, 0, clock++)),
    id,
    workflowProject: 'demo-flow',
    source: { release: 'v1', releaseSha: RELEASE_SHA },
    input: { kind: 'plans', projectId: 'spec', path: `${id}.md` },
    createdBy: 'user',
    baseSha: 'a'.repeat(40),
    settings: { secret: 'x' },
  });
  const full = { ...file, ...over };
  writeWorkflowRunFile(runsRoot, full);
  return full;
}

/** Makes `dir` a repository with a start commit of run `r1`; returns its sha. */
function startRepo(files: Record<string, string>): string {
  git('init', '-q');
  write(files);
  git('add', '-A');
  git('commit', '-q', '-m', 'start', '-m', 'C4s-Workflow-Run: r1\nC4s-Step: start');
  return git('rev-parse', 'HEAD').trim();
}

function write(files: Record<string, string>): void {
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
}

/** A commit of run `r1` with `C4s-Step: <step>` (the run files left out); returns its sha. */
function stepCommit(step: string, files: Record<string, string>): string {
  write(files);
  git('add', '-A', '--', 'src');
  git('commit', '-q', '--allow-empty', '-m', `step ${step}`, '-m', `C4s-Workflow-Run: r1\nC4s-Step: ${step}`);
  return git('rev-parse', 'HEAD').trim();
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-runs-route-')));
  runsRoot = { rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) };
  fs.mkdirSync(runsRoot.dir, { recursive: true });
  requests = [];
  refusal = null;
  busy = null;
  resetLoopLocksForTests();
});
afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('POST /api/workflow-runs', () => {
  it('[entity:post-api-workflow-runs] [entity:workflow-run-started-response] answers 202 with the id of a new run and the threadId of its workflow thread, before the loop', async () => {
    const res = await request(app())
      .post('/api/workflow-runs')
      .send({ workflowProject: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' }, new: true });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ id: 'r-new', threadId: 'thread-of-r-new', state: 'running' });
    expect(requests).toEqual([
      { kind: 'new', workflowProject: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' }, forceNew: true },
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

  it('[ac:ac-post-api-workflow-runs-z-queue-true-p] [section:yevhwzus] [section:zr4pu38c] with `queue: true` at a busy repository answers 202 with `{ id, state: deferred, deferred: { ahead } }`, the engine asked to queue', async () => {
    busy = { ahead: 1 };
    const res = await request(app())
      .post('/api/workflow-runs')
      .send({ workflowProject: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' }, queue: true });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ id: 'r-new', state: 'deferred', deferred: { ahead: 1 } });
    const resumed = await request(app()).post('/api/workflow-runs').send({ id: 'r1', answer: 'go on', queue: true });
    expect(resumed.status).toBe(202);
    expect(resumed.body.data).toEqual({ id: 'r1', state: 'deferred', deferred: { ahead: 1 } });
    expect(requests).toEqual([
      { kind: 'new', workflowProject: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' }, queue: true },
      { kind: 'resume', id: 'r1', answer: 'go on', queue: true },
    ]);
  });

  it('[section:yevhwzus] without `queue` at a busy repository answers 409 WORKFLOW_RUNNING; `queue: false` is no request to queue; a non-boolean `queue` is 400 VALIDATION', async () => {
    busy = { ahead: 0 };
    for (const body of [
      { workflowProject: 'demo-flow', input: { projectId: 'spec', path: 'p.md' } },
      { workflowProject: 'demo-flow', input: { projectId: 'spec', path: 'p.md' }, queue: false },
      { id: 'r1' },
    ]) {
      const res = await request(app()).post('/api/workflow-runs').send(body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('WORKFLOW_RUNNING');
    }
    expect(requests.every((r) => r.queue === undefined)).toBe(true);
    const bad = await request(app()).post('/api/workflow-runs').send({ id: 'r1', queue: 'yes' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION');
  });

  it('refuses a malformed body with 400 VALIDATION', async () => {
    for (const body of [
      {},
      { workflow: 'x', id: 'y' },
      { workflow: 'x' },
      { workflow: 'x', input: { kind: 'plan' } },
      // 2.1.129: a workflow is addressed by its Workflow project, never by a declaration's name.
      { workflow: 'demo-flow', input: { projectId: 'spec', path: 'p.md' } },
      { workflowProject: 'x', id: 'y' },
      { workflowProject: 'x' },
      { workflowProject: 'x', input: { projectId: 'spec', path: 'p.md' }, settings: ['a'] },
      { id: 'r', settings: { review: false } },
      { id: 'r', answer: '' },
    ]) {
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
      .send({ workflowProject: 'demo-flow', input: { kind: 'plan', projectId: 'spec', path: 'p.md' } });
    expect(res.status).toBe(412);
    expect(res.body.error.code).toBe('PLAN_NOT_READY');
  });

  /**
   * 2.1.129 (`post-api-workflow-runs`): `{ workflowProject, input, settings?, draft?,
   * releaseSha?, new? }`; an input without `kind` is passed on — the engine takes the
   * kind from the description; `draft` with `releaseSha` is the engine's `400
   * INVALID_ARGS` (start-description.test.ts), which the router passes on.
   */
  it('[entity:post-api-workflow-runs] [entity:run-workflow] passes workflowProject, settings, draft and releaseSha to the engine; passes on its refusal of draft with releaseSha as 400 INVALID_ARGS', async () => {
    const res = await request(app())
      .post('/api/workflow-runs')
      .send({ workflowProject: 'my-workflow', input: { projectId: 'spec', path: 'p.md' }, settings: { review: 'false' }, draft: true });
    expect(res.status).toBe(202);
    await request(app())
      .post('/api/workflow-runs')
      .send({ workflowProject: 'my-workflow', input: { projectId: 'spec', path: 'p.md' }, releaseSha: 'abc1234' });
    expect(requests).toEqual([
      { kind: 'new', workflowProject: 'my-workflow', input: { kind: '', projectId: 'spec', path: 'p.md' }, settings: { review: 'false' }, draft: true },
      { kind: 'new', workflowProject: 'my-workflow', input: { kind: '', projectId: 'spec', path: 'p.md' }, releaseSha: 'abc1234' },
    ]);
    refusal = new WorkflowStartRefusalError('INVALID_ARGS', 400, 'give `draft` or `releaseSha`, not both');
    const both = await request(app())
      .post('/api/workflow-runs')
      .send({ workflowProject: 'my-workflow', input: { projectId: 'spec', path: 'p.md' }, draft: true, releaseSha: 'abc1234' });
    expect(both.status).toBe(400);
    expect(both.body.error.code).toBe('INVALID_ARGS');
    expect(requests[2]).toMatchObject({ kind: 'new', draft: true, releaseSha: 'abc1234' });
  });
});

describe('GET /api/workflow-runs', () => {
  it('[entity:get-api-workflow-runs] lists the run files with their derived state, without workflow name or step counts, skipping a broken file', async () => {
    run('r1');
    run('r2', { done: true, endReason: 'finished' });
    run('r3', { waiting: { at: 'work', since: '2026-01-01T00:00:00.000Z', reason: 'gate', question: 'ok?' } });
    run('r4', { draft: true, description: DESCRIPTION, release: undefined, releaseSha: undefined });
    fs.writeFileSync(path.join(runsRoot.dir, 'broken.json'), '{ not json');
    const res = await request(app()).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    // Newest first: each `run` starts after the one before it.
    expect(res.body.data.map((r: { id: string; state: string }) => [r.id, r.state])).toEqual([
      ['r4', 'interrupted'],
      ['r3', 'waiting'],
      ['r2', 'done'],
      ['r1', 'interrupted'],
    ]);
    const r1 = res.body.data[3];
    expect(r1).toEqual({
      id: 'r1',
      workflowProject: 'demo-flow',
      input: { kind: 'plans', projectId: 'spec', path: 'r1.md' },
      createdAt: expect.any(String),
      state: 'interrupted',
      commitCount: 0,
    });
    expect(Number.isNaN(Date.parse(r1.createdAt))).toBe(false);
    expect(res.body.data[2]).toMatchObject({ id: 'r2', endReason: 'finished' });
    expect(res.body.data[0]).toMatchObject({ id: 'r4', draft: true });
    for (const row of res.body.data) {
      expect(row).not.toHaveProperty('workflow');
      expect(row).not.toHaveProperty('committedSteps');
      expect(row).not.toHaveProperty('totalSteps');
    }
  });

  it('[entity:get-api-workflow-runs] counts the commit node instances that ended with a commit, by the trailers; the engine commits are not counted', async () => {
    startRepo({ 'src/a.ts': 'a1\n' });
    stepCommit('save', { 'src/a.ts': 'a2\n' });
    stepCommit('waiting', {});
    stepCommit('close', {});
    run('r1', { nodes: { work: { status: 'done' }, save: { status: 'done' }, done: { status: 'done' } }, done: true });
    const res = await request(app(dir)).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([expect.objectContaining({ id: 'r1', state: 'done', commitCount: 1 })]);
  });

  it('[ac:ac-wznowienie-przebiegu-ktorego-plik-ma] [entity:get-api-workflow-runs] a run file of $schemaVersion 2 is left out of the list and its read answers 422 WORKFLOW_RUN_UNSUPPORTED', async () => {
    run('r1');
    fs.writeFileSync(path.join(runsRoot.dir, 'old.json'), JSON.stringify({ $schemaVersion: 2, id: 'old', workflow: 'demo-flow' }));
    const list = await request(app()).get('/api/workflow-runs');
    expect(list.body.data.map((r: { id: string }) => r.id)).toEqual(['r1']);
    const read = await request(app()).get('/api/workflow-runs/old');
    expect(read.status).toBe(422);
    expect(read.body.error.code).toBe('WORKFLOW_RUN_UNSUPPORTED');
  });

  it('[entity:get-api-workflow-runs] carries `runs`: empty without a Runs source, else the Runs with a workflow input of the project', async () => {
    expect((await request(app()).get('/api/workflow-runs')).body.runs).toEqual([]);
    const row = {
      runId: '01jb3k9x7q2m4n5p6r8s0t1v2w',
      input: { kind: 'plan', projectId: 'spec', path: 'p.md' },
      host: { hostId: 'h_a', id: 'a', name: 'name-a' },
      state: 'unknown',
    };
    const withRuns = express().use(
      '/api/workflow-runs',
      workflowRunsRouter({
        runsRoot,
        project: project(),
        start: async () => {
          throw new Error('not used');
        },
        runs: async () => [row],
      }),
    );
    const res = await request(withRuns).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    expect(res.body.runs).toEqual([row]);
    // 2.1.167: a Run element carries no time field of its own — the `runId` encodes it.
    expect(res.body.runs[0]).not.toHaveProperty('createdAt');
  });

  it('[ac:ac-lista-przebiegow-workflow-zwraca-prze] [entity:get-api-workflow-runs] returns the runs newest first by createdAt, a tie broken by id, so the window holds the newest', async () => {
    run('a-old', { createdAt: '2026-12-01T08:00:00.000Z' });
    run('z-mid', { createdAt: '2026-12-01T09:00:00.000Z' });
    run('b-new', { createdAt: '2026-12-01T10:00:00.000Z' });
    run('c-new', { createdAt: '2026-12-01T10:00:00.000Z' });
    const res = await request(app()).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    expect(res.body.data.map((r: { id: string; createdAt: string }) => [r.id, r.createdAt])).toEqual([
      ['c-new', '2026-12-01T10:00:00.000Z'],
      ['b-new', '2026-12-01T10:00:00.000Z'],
      ['z-mid', '2026-12-01T09:00:00.000Z'],
      ['a-old', '2026-12-01T08:00:00.000Z'],
    ]);
    const window = await request(app()).get('/api/workflow-runs').query({ limit: '2' });
    expect(window.body.total).toBe(4);
    expect(window.body.data.map((r: { id: string }) => r.id)).toEqual(['c-new', 'b-new']);
  });

  it('[ac:ac-wiersz-get-api-workflow-runs-niesie-t] [entity:get-api-workflow-runs] a row carries threadId only for a run with a workflow thread on this machine', async () => {
    run('r1');
    run('r2');
    const res = await request(appWithThreads()).get('/api/workflow-runs');
    expect(res.status).toBe(200);
    const rows = res.body.data as Array<Record<string, unknown>>;
    const r1 = rows.find((r) => r.id === 'r1');
    const r2 = rows.find((r) => r.id === 'r2');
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
  it('[entity:get-api-workflow-runs-id] returns the file without settings, its state, the commit SHA of each commit instance and the report with endReason', async () => {
    startRepo({ 'src/a.ts': 'a1\n' });
    const saveSha = stepCommit('save', { 'src/a.ts': 'a2\n' });
    stepCommit('close', {});
    run('r1', {
      nodes: { work: { status: 'done', result: { status: 'finished' } }, save: { status: 'done' }, done: { status: 'done' } },
      done: true,
      endReason: 'finished',
    });
    const res = await request(app(dir)).get('/api/workflow-runs/r1');
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data).toMatchObject({ id: 'r1', workflowProject: 'demo-flow', releaseSha: RELEASE_SHA, state: 'done', threads: [] });
    expect(data).not.toHaveProperty('settings');
    expect(data.nodes.save).toEqual({ status: 'done', commitSha: saveSha });
    expect(data.nodes.work).toEqual({ status: 'done', result: { status: 'finished' } });
    expect(data.nodes.done).not.toHaveProperty('commitSha');
    expect(data.report).toMatchObject({ outcome: 'done', decisions: [], conflicts: [], endReason: 'finished' });
    expect(data.report).not.toHaveProperty('runState');
  });

  it('[entity:get-api-workflow-runs-id] without a readable description the run has no commit repository: the report is failed with the refusal', async () => {
    run('r1', { workflowProject: 'gone-flow', done: true });
    const res = await request(app(dir)).get('/api/workflow-runs/r1');
    expect(res.status).toBe(200);
    expect(res.body.data.state).toBe('done');
    expect(res.body.data.report).toMatchObject({ outcome: 'failed', commits: [] });
    expect(res.body.data.report.summary).toContain('WORKFLOW_NOT_FOUND');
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

  it('[ac:ac-get-api-workflow-runs-id-zwraca-w-thr] [entity:get-api-workflow-runs-id] returns the workflow sub-threads of the run in threads[], from their instance pins', async () => {
    run('r1');
    const res = await request(appWithThreads()).get('/api/workflow-runs/r1');
    expect(res.status).toBe(200);
    expect(res.body.data.threads).toEqual([
      { threadId: 'sub-1', title: 'work — r1', node: 'work', path: 'work', createdAt: '2026-12-01T00:00:00.000Z' },
      { threadId: 'sub-2', title: 'builder — r1 / u1', node: 'builder', path: 'units[1]/builder', createdAt: '2026-12-01T00:01:00.000Z' },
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
    fs.writeFileSync(path.join(runsRoot.dir, 'broken.json'), '{ not json');
    const res = await request(app()).get('/api/workflow-runs/broken');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('WORKFLOW_RUN_FILE_INVALID');
  });

  it('[ac:ac-get-api-workflow-runs-id-bez-view-zwr] [entity:get-api-workflow-runs-id] without view returns the draft description', async () => {
    run('r1', { draft: true, description: DESCRIPTION });
    const res = await request(appWithThreads()).get('/api/workflow-runs/r1');
    expect(res.status).toBe(200);
    expect(res.body.data.description).toEqual(DESCRIPTION);
    expect(res.body.data.threadId).toBe('wf-thread-r1');
  });

  /** Run `r1` with a container of two units, each with an agent result. */
  function overviewRun(): void {
    run('r1', {
      draft: true,
      description: DESCRIPTION,
      cursor: 'units[1]/work',
      nodes: {
        units: { status: 'running', items: [{ id: 'a' }, { id: 'b' }] },
        'units[0]/work': { status: 'done', result: { status: 'finished', note: 'zero' } },
        'units[1]/work': { status: 'running' },
      },
    });
  }

  it('[entity:get-api-workflow-runs-id] [entity:workflow-run-overview-response] with view=operation returns the overview: nodes as a list, no settings, description, threadId or threads', async () => {
    overviewRun();
    const res = await request(appWithThreads()).get('/api/workflow-runs/r1').query({ view: 'operation' });
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data).toMatchObject({ id: 'r1', truncated: false });
    for (const key of ['settings', 'description', 'threadId', 'threads']) expect(data).not.toHaveProperty(key);
    expect(data.nodes.map((n: { path: string }) => n.path)).toEqual(['units', 'units[0]/work', 'units[1]/work']);
    expect(data.nodes[1]).toMatchObject({ path: 'units[0]/work', status: 'done', result: { status: 'finished', note: 'zero' } });
    expect(data.nodes[1]).not.toHaveProperty('commitSha');
  });

  it('[entity:get-api-workflow-runs-id] with view=operation takes a repeated scope and stat', async () => {
    overviewRun();
    const res = await request(app()).get('/api/workflow-runs/r1?view=operation&scope=units%5B0%5D&scope=units%5B1%5D&stat=true');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: 'r1', cursor: 'units[1]/work', truncated: false });
    expect(res.body.data.nodes.map((n: { path: string }) => n.path)).toEqual(['units[0]/work', 'units[1]/work']);
    expect(res.body.data.nodes[0]).not.toHaveProperty('result');
    expect(res.body.data).not.toHaveProperty('report');
  });

  it('[ac:ac-get-api-workflow-runs-id-ze-scope-bez] [entity:get-api-workflow-runs-id] scope or stat without view=operation, and another view, answer 400 naming view=operation', async () => {
    overviewRun();
    for (const query of [{ scope: 'units[0]' }, { stat: 'true' }, { view: 'detail' }, { view: 'detail', scope: 'units[0]' }]) {
      const res = await request(app()).get('/api/workflow-runs/r1').query(query);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('view=operation');
    }
  });

  it('[entity:get-api-workflow-runs-id] with view=operation an empty scope or more than the limit of scopes answer 400 INVALID_ARGUMENT, a scope no instance lies in 404 SCOPE_NOT_FOUND', async () => {
    overviewRun();
    const empty = await request(app()).get('/api/workflow-runs/r1?view=operation&scope=');
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('INVALID_ARGUMENT');
    const many = Array.from({ length: 51 }, () => 'scope=units').join('&');
    const tooLong = await request(app()).get(`/api/workflow-runs/r1?view=operation&${many}`);
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe('INVALID_ARGUMENT');
    expect(tooLong.body.error.message).toContain('50');
    const missing = await request(app()).get('/api/workflow-runs/r1').query({ view: 'operation', scope: 'units[5]' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('SCOPE_NOT_FOUND');
    const unknown = await request(app()).get('/api/workflow-runs/nope').query({ view: 'operation' });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('WORKFLOW_RUN_NOT_FOUND');
  });
});

/**
 * 2.2.43 — M66 "Odczyt pozycji" (`hh5isgym`), "Wyjście bez startu i jego ślad"
 * (`5mi1wft5`), dto `workflow-run-overview-response`: `view=operation` of a run
 * of the start queue, over a real start-queue store in in-memory databases.
 */
describe('GET /api/workflow-runs/:id?view=operation — the start queue (hh5isgym)', () => {
  let queue: WorkflowRunQueue;
  let queueClock: number;

  beforeEach(() => {
    const ws = new Database(':memory:');
    runWorkspaceMigrations(ws);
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
    queueClock = Date.parse('2026-12-01T01:00:00.000Z');
    // `code` and `neighbour` are two projects of one repository: they share one start queue.
    queue = new WorkflowRunQueue({
      workspaceDb: () => ws,
      projectDb: slot,
      repoRootOf: (id) => (id === 'code' || id === 'neighbour' ? dir : null),
      now: () => new Date((queueClock += 60_000)),
    });
  });

  function queuedApp() {
    const deps: WorkflowRunsRouterDeps = {
      runsRoot,
      project: project(),
      start: async () => {
        throw new Error('not used');
      },
      workflowThreadOf: () => null,
      queue: { store: queue, projectId: 'code' },
    };
    return express().use('/api/workflow-runs', workflowRunsRouter(deps));
  }

  const INPUT = { kind: 'briefs', projectId: 'code', path: 'briefs/b.md' };
  const queueStart = (projectId: string, runId: string) =>
    queue.admit({ runProjectId: projectId, runId, kind: 'start', workflowProjectId: 'wf', payload: { input: INPUT, createdBy: 'agent' } });

  it('[entity:get-api-workflow-runs-id] [entity:workflow-run-overview-response] `view=operation` of a run without a file answers the header alone; of a run with a file it carries the queue field', async () => {
    const a = queuedApp();
    queueStart('neighbour', 'neighbour-secret-run');
    const entry = queueStart('code', 'q3');
    const res = await request(a).get('/api/workflow-runs/q3?view=operation');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ id: 'q3', state: 'deferred', queuePosition: { ahead: 1, kind: 'start' }, nodes: [], truncated: false });
    expect(JSON.stringify(res.body)).not.toContain('neighbour');
    queue.markExit(entry.id, 'refused', { code: 'PROJECT_NOT_READY', message: 'not ready' });
    const trace = await request(a).get('/api/workflow-runs/q3?view=operation&stat=true');
    expect(trace.body.data).toEqual({
      id: 'q3',
      state: 'not-started',
      queueExit: { exit: 'refused', code: 'PROJECT_NOT_READY', message: 'not ready' },
      nodes: [],
      truncated: false,
    });
    run('r4');
    queue.admit({ runProjectId: 'code', runId: 'r4', kind: 'resume', payload: { createdBy: 'user' } });
    const withFile = await request(a).get('/api/workflow-runs/r4?view=operation&stat=true');
    expect(withFile.body.data).toMatchObject({ id: 'r4', state: 'deferred', queuePosition: { ahead: 1, kind: 'resume' } });
    const keys = Object.keys(withFile.body.data);
    expect(keys.indexOf('queuePosition')).toBe(Math.max(keys.indexOf('state'), keys.indexOf('cursor')) + 1);
    const unknown = await request(a).get('/api/workflow-runs/nope?view=operation');
    expect(unknown.status).toBe(404);
  });
});

/**
 * 2.1.129 — `GET /api/workflow-runs/:id/diff` (endpoint
 * `get-api-workflow-runs-id-diff`, dto `workflow-run-diff-response`): the
 * `rest` channel of `get-run-diff`, the same code as the `get_run_diff` tool.
 */
describe('GET /api/workflow-runs/:id/diff', () => {
  /** Run `r1` with commits of units 0 and 1, the cursor in unit 1, and uncommitted work there. */
  function diffRun(): void {
    const baseSha = startRepo({ 'src/a.ts': 'a1\n', 'src/b.ts': 'b1\n' });
    stepCommit('units[0]/save', { 'src/a.ts': 'a2\n' });
    stepCommit('units[1]/save', { 'src/b.ts': 'b2\n' });
    write({ 'src/wip.ts': 'wip\n' });
    run('r1', {
      baseSha,
      cursor: 'units[1]/work',
      nodes: {
        'units[0]/work': { status: 'done' },
        'units[0]/save': { status: 'done' },
        'units[1]/work': { status: 'running' },
        'units[1]/save': { status: 'done' },
      },
    });
  }

  it('[entity:get-api-workflow-runs-id-diff] [entity:workflow-run-diff-response] with scope: the commits of that instance and, while the cursor lies in it, the uncommitted changes', async () => {
    diffRun();
    const u0 = await request(app(dir)).get('/api/workflow-runs/r1/diff').query({ scope: 'units[0]', stat: 'true' });
    expect(u0.status).toBe(200);
    expect(u0.body.data).toEqual({ files: [{ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 }], truncated: false });
    const u1 = await request(app(dir)).get('/api/workflow-runs/r1/diff').query({ scope: 'units[1]', stat: 'true' });
    expect(u1.body.data.files.map((f: { path: string }) => f.path)).toEqual(['src/b.ts', 'src/wip.ts']);
  });

  it('[ac:ac-get-run-diff-ze-scope-stages-1-nie-zw] [ac:ac-get-run-diff-ze-scope-nie-pokazuje-zm] [entity:get-api-workflow-runs-id-diff] scope "stages[1]" returns no commits of stages[10]/…, and "stages[10]" none of stages[1]/…', async () => {
    const baseSha = startRepo({ 'src/one.ts': 'o1\n', 'src/ten.ts': 't1\n' });
    stepCommit('stages[1]/save', { 'src/one.ts': 'o2\n' });
    stepCommit('stages[10]/save', { 'src/ten.ts': 't2\n' });
    run('r1', {
      baseSha,
      cursor: 'stages[10]/work',
      nodes: {
        'stages[1]/save': { status: 'done' },
        'stages[10]/work': { status: 'running' },
        'stages[10]/save': { status: 'done' },
      },
    });
    const one = await request(app(dir)).get('/api/workflow-runs/r1/diff').query({ scope: 'stages[1]', stat: 'true' });
    expect(one.status).toBe(200);
    expect(one.body.data.files).toEqual([{ path: 'src/one.ts', status: 'modified', additions: 1, deletions: 1 }]);
    const ten = await request(app(dir)).get('/api/workflow-runs/r1/diff').query({ scope: 'stages[10]', stat: 'true' });
    expect(ten.status).toBe(200);
    expect(ten.body.data.files).toEqual([{ path: 'src/ten.ts', status: 'modified', additions: 1, deletions: 1 }]);
  });

  it('[entity:get-api-workflow-runs-id-diff] without scope: everything since the base, the run file left out, with the diff text', async () => {
    diffRun();
    const res = await request(app(dir)).get('/api/workflow-runs/r1/diff');
    expect(res.status).toBe(200);
    expect(res.body.data.files.map((f: { path: string }) => f.path)).toEqual(['src/a.ts', 'src/b.ts', 'src/wip.ts']);
    expect(res.body.data.truncated).toBe(false);
    expect(res.body.data).not.toHaveProperty('nextPath');
    expect(res.body.data.diff).toContain('+a2');
    expect(res.body.data.diff).not.toContain('r1.json');
  });

  it('[entity:get-api-workflow-runs-id-diff] answers 404 SCOPE_NOT_FOUND for a scope no instance lies in, 404 WORKFLOW_RUN_NOT_FOUND for an unknown run', async () => {
    diffRun();
    const scope = await request(app(dir)).get('/api/workflow-runs/r1/diff').query({ scope: 'units[5]' });
    expect(scope.status).toBe(404);
    expect(scope.body.error.code).toBe('SCOPE_NOT_FOUND');
    for (const id of ['nope', '..%2Fx']) {
      const res = await request(app(dir)).get(`/api/workflow-runs/${id}/diff`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('WORKFLOW_RUN_NOT_FOUND');
    }
  });
});

/**
 * 2.1.114 — `POST /api/workflow-runs/:id/stop` (endpoint
 * `post-api-workflow-runs-id-stop`, dto `workflow-run-stop-response`), the
 * REST channel of `stop_workflow`. The run's description names `spec`, whose
 * repository is the temporary directory, so a run can hold the loop lock.
 */
describe('POST /api/workflow-runs/:id/stop', () => {
  const stopApp = () => app(dir);

  it('[entity:post-api-workflow-runs-id-stop] [entity:workflow-run-stop-response] a running run: sets the stop marker, aborts the turn in progress and answers 200 with the state at the moment of the answer; a repeat gives the same', async () => {
    run('r1');
    expect(tryTakeLoopLock(dir, 'r1')).toBe(true);
    const handle = loopRunOf(dir, 'r1')!;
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
    const waiting = run('r-wait', { waiting: { at: 'work', since: '2026-01-01T00:00:00.000Z', reason: 'gate', question: 'ok?' } });
    const interrupted = run('r-int');
    const done = run('r-done', { done: true });
    for (const [file, state] of [
      [waiting, 'waiting'],
      [interrupted, 'interrupted'],
      [done, 'done'],
    ] as const) {
      const before = fs.readFileSync(path.join(runsRoot.dir, `${file.id}.json`), 'utf8');
      for (let i = 0; i < 2; i++) {
        const res = await request(stopApp()).post(`/api/workflow-runs/${file.id}/stop`);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ id: file.id, state });
      }
      expect(fs.readFileSync(path.join(runsRoot.dir, `${file.id}.json`), 'utf8')).toBe(before);
    }
    // No loop of these runs holds the lock, so no stop marker was made.
    expect(loopRunOf(dir, 'r-int')).toBeNull();
  });

  it('[entity:post-api-workflow-runs-id-stop] answers 404 WORKFLOW_RUN_NOT_FOUND for an unknown or a bad id', async () => {
    for (const id of ['nope', '..%2Fx']) {
      const res = await request(stopApp()).post(`/api/workflow-runs/${id}/stop`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('WORKFLOW_RUN_NOT_FOUND');
    }
  });
});
