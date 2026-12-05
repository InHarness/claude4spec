import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { runsRouter, RUN_CANCEL_REST_STATUS, RUN_REMOTE_REST_STATUS } from './runs.js';
import { RUN_REMOTE_ERROR_CODES } from '../runs/run-remote.js';
import { RUN_READ_ERROR_CODES, RUN_UNKNOWN_MESSAGE } from '../runs/run-read.js';
import { BRIEF_IMPLEMENTATION_AGENT } from '../runs/brief-implementation-agent.js';
import { PLAN_EXECUTION_AGENT } from '../runs/plan-execution-agent.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { deadUrl, git, host, makeRunRemoteFixture, RunsApiStub, write, type RunRemoteFixture } from '../../../tests/helpers/run-remote-fixture.js';

/**
 * 2.1.109 — M55 `7afo6tc0`: `POST /api/runs` (endpoint `post-api-runs`), the
 * REST channel of `run_remote`, over the real operation, a real git repository
 * with its upstream and a stub of the runner's Runs API. The route is mounted
 * as the project context mounts it — behind the prefix of the Codebase project
 * `app` — so the Run's project is the project of the route.
 */
describe('POST /api/runs (endpoint post-api-runs)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  const BRIEF = { specProjectId: 'spec', briefPath: 'b1.md', host: 'a' } as const;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
    fx.addSpecProject('spec');
    await fx.pushAll('add specification project spec with brief b1.md');
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  const app = () => express().use('/api/runs', runsRouter(fx.deps()));
  const post = (body: unknown) => request(app()).post('/api/runs').send(body as object);

  it('[ac:ac-post-api-runs-z-briefem-zleca-run-z-a] [entity:post-api-runs] [entity:run-brief-request] [entity:run-started-response] a brief orders a Run with agent brief-implementation whose project is the Codebase project of the route — 201 { data: { runId, host } }', async () => {
    const res = await post(BRIEF);
    expect(res.status).toBe(201);
    const data = (res.body as { data: Record<string, unknown> }).data;
    expect(data.runId).toMatch(RUN_ID_PATTERN);
    expect(data.host).toEqual({ id: 'a', name: 'name-a' });
    expect(Object.keys(data).sort()).toEqual(['host', 'runId']);
    expect(stub.requests).toHaveLength(1);
    const { body } = stub.requests[0]!;
    expect(body.agent).toEqual({ name: 'brief-implementation', version: BRIEF_IMPLEMENTATION_AGENT.version });
    expect(body.input).toEqual({ kind: 'brief', projectId: 'app', specProjectId: 'spec', path: 'b1.md' });
    // Without `timeoutMinutes` the definition's limit.
    expect(body.timeoutMinutes).toBe(480);
    // The window has no thread: the registry row carries the brief pair, no thread and no plan.
    expect(fx.fullRow(data.runId as string)).toMatchObject({ thread_id: null, thread_project_id: null, project_id: 'app', workflow: 'brief-implementation' });
    expect(fx.registry.get(data.runId as string)).toMatchObject({ artifactKind: 'brief', artifactProjectId: 'spec', artifactPath: 'b1.md' });
  });

  it('[entity:run-brief-request] a given `timeoutMinutes` passes unchanged', async () => {
    const res = await post({ ...BRIEF, timeoutMinutes: 30 });
    expect(res.status).toBe(201);
    expect(stub.requests[0]!.body.timeoutMinutes).toBe(30);
  });

  it('[ac:ac-post-api-runs-z-polem-wejscia-innym-n] [entity:run-brief-request] a field of another input (planPath, prompt, fromRunId), `agent` or `projectId` ends with 400 INVALID_ARGS — no push, no row, no PUT', async () => {
    const before = await fx.upstreamTip();
    for (const extra of [
      { planPath: 'p1.md' },
      { prompt: 'x' },
      { fromRunId: '01jb3k9x7q2m4n5p6r8s0t1v2w' },
      { agent: 'brief-implementation' },
      { projectId: 'app' },
      { instruction: 'x' },
    ]) {
      const res = await post({ ...BRIEF, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(res.body.error.code, JSON.stringify(extra)).toBe('INVALID_ARGS');
      expect(res.body.error.message).toContain(`\`${Object.keys(extra)[0]}\``);
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
    expect(await fx.upstreamTip()).toBe(before);
  });

  it('[ac:ac-post-api-runs-z-planem-zleca-run-z-ag] [entity:run-plan-request] a plan orders a Run with agent plan-execution whose project is the project of the route', async () => {
    const res = await post({ planPath: 'p1.md', host: 'a' });
    expect(res.status).toBe(201);
    const data = (res.body as { data: Record<string, unknown> }).data;
    expect(data.runId).toMatch(RUN_ID_PATTERN);
    expect(stub.requests).toHaveLength(1);
    const { body } = stub.requests[0]!;
    expect(body.agent).toEqual({ name: 'plan-execution', version: PLAN_EXECUTION_AGENT.version });
    expect(body.input).toEqual({ kind: 'plan', projectId: 'app', path: 'p1.md' });
    expect(body.timeoutMinutes).toBe(PLAN_EXECUTION_AGENT.timeoutMinutes);
    expect(fx.fullRow(data.runId as string)).toMatchObject({
      thread_id: null,
      project_id: 'app',
      workflow: 'plan-execution',
      artifact_kind: 'plan',
      artifact_project_id: 'app',
      artifact_path: 'p1.md',
    });
  });

  it('[ac:ac-post-api-runs-z-briefpath-i-planpath] [entity:run-plan-request] briefPath and planPath together, and a field outside RunPlanRequest, end with 400 INVALID_ARGS', async () => {
    const both = await post({ ...BRIEF, planPath: 'p1.md' });
    expect(both.status).toBe(400);
    expect(both.body.error.code).toBe('INVALID_ARGS');
    for (const extra of [{ prompt: 'x' }, { fromRunId: '01jb3k9x7q2m4n5p6r8s0t1v2w' }, { agent: 'plan-execution' }, { projectId: 'app' }]) {
      const res = await post({ planPath: 'p1.md', host: 'a', ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs] a mount without the plan input refuses a plan with 400 INVALID_ARGS', async () => {
    const briefOnly = express().use('/api/runs', runsRouter(fx.deps(), undefined, { brief: true, plan: false }));
    const res = await request(briefOnly).post('/api/runs').send({ planPath: 'p1.md', host: 'a' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGS');
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-post-api-runs-z-polem-fromrunid-koncz] [entity:post-api-runs] a body with `fromRunId` (a continuation of a brief Run) ends with 400 INVALID_ARGS — the route takes only a first order', async () => {
    const first = await post(BRIEF);
    expect(first.status).toBe(201);
    const parent = (first.body as { data: { runId: string } }).data.runId;
    const res = await post({ ...BRIEF, fromRunId: parent });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGS');
    expect(res.body.error.message).toContain('`fromRunId`');
    // Only the first order reached the host and the registry.
    expect(stub.requests).toHaveLength(1);
    expect(fx.rows()).toHaveLength(1);
  });

  it('[entity:run-brief-request] a missing or empty required field, a non-number timeout, a non-object or malformed body end with 400 INVALID_ARGS', async () => {
    const bodies: unknown[] = [
      { briefPath: 'b1.md', host: 'a' },
      { specProjectId: 'spec', host: 'a' },
      { specProjectId: 'spec', briefPath: 'b1.md' },
      { ...BRIEF, specProjectId: '' },
      { ...BRIEF, timeoutMinutes: '30' },
      [BRIEF],
    ];
    for (const body of bodies) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGS');
    }
    const malformed = await request(app()).post('/api/runs').set('content-type', 'application/json').send('{"specProjectId":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('INVALID_ARGS');
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs] the refusals carry the operation\'s code: 404 for *_NOT_FOUND, 400 for a brief outside the specification project', async () => {
    const ghost = await post({ ...BRIEF, specProjectId: 'ghost' });
    expect(ghost.status).toBe(404);
    expect(ghost.body.error.code).toBe('RUN_PROJECT_NOT_FOUND');

    const noHost = await post({ ...BRIEF, host: 'zzz' });
    expect(noHost.status).toBe(404);
    expect(noHost.body.error.code).toBe('RUN_HOST_NOT_FOUND');

    const missing = await post({ ...BRIEF, briefPath: 'nope.md' });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('INVALID_ARGS');

    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs] a rejected push of the current branch is 409 RUN_PUBLISH_FAILED before the registry row', async () => {
    await fx.pushFromOtherClone('ws/app/pages/other.md', '# other\n');
    write(fx.repo, 'ws/app/pages/local.md', '# local\n');
    await git(['add', '--', 'ws/app/pages/local.md'], fx.repo);
    await git(['commit', '-m', 'local'], fx.repo);
    const res = await post(BRIEF);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RUN_PUBLISH_FAILED');
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs] the runner\'s rejection is 400 RUN_REJECTED with its field; a host error is 500', async () => {
    stub.reply = () => ({ status: 400, body: { code: 'invalid_request', message: 'too long', field: 'timeoutMinutes' } });
    const rejected = await post({ ...BRIEF, timeoutMinutes: 100000 });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error.code).toBe('RUN_REJECTED');
    expect(rejected.body.error.field).toBe('timeoutMinutes');

    stub.reply = () => ({ status: 401, body: { code: 'unauthenticated', message: 'bad token' } });
    const unauth = await post(BRIEF);
    expect(unauth.status).toBe(500);
    expect(unauth.body.error.code).toBe('RUN_HOST_UNAUTHENTICATED');
  });

  it('[entity:run-started-response] a network error at the PUT answers 201 with `unconfirmed: true` and keeps the registry row', async () => {
    fx.hosts.length = 0;
    fx.hosts.push(host('a', await deadUrl()));
    const res = await post(BRIEF);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ host: { id: 'a', name: 'name-a' }, unconfirmed: true });
    expect(fx.rows()).toHaveLength(1);
  });

  it('[entity:post-api-runs] every code of the operation has the endpoint\'s status: 400, 404 (*_NOT_FOUND), 409 or 500', () => {
    for (const code of RUN_REMOTE_ERROR_CODES) {
      const status = RUN_REMOTE_REST_STATUS[code];
      if (code.endsWith('_NOT_FOUND')) expect(status, code).toBe(404);
      else if (code === 'RUN_GIT_BUSY' || code === 'RUN_PUBLISH_FAILED') expect(status, code).toBe(409);
      else if (['RUN_INTERNAL', 'RUN_HOST_ERROR', 'RUN_HOST_UNREACHABLE', 'RUN_HOST_UNAUTHENTICATED'].includes(code)) expect(status, code).toBe(500);
      else expect(status, code).toBe(400);
    }
  });
});

/**
 * 2.1.111 — M55: `POST /api/runs/:runId/cancel` (endpoint
 * `post-api-runs-run-id-cancel`), the REST channel of `cancel_run`, over the
 * real operation, the real Runs registry and a stub of the runner's Runs API.
 * Mounted as the project context mounts it — behind the prefix of the Codebase
 * project `app`.
 */
describe('POST /api/runs/:runId/cancel (endpoint post-api-runs-run-id-cancel)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  const RUN = '01jb3k9x7q2m4n5p6r8s0t1v2w';

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  const app = () => express().use('/api/runs', runsRouter(fx.deps(), fx.readDeps()));
  const cancel = (runId: string) => request(app()).post(`/api/runs/${runId}/cancel`);
  const registerBriefRun = (projectId = 'app') =>
    fx.registry.insert({ runId: RUN, hostId: 'h_a', projectId, artifactKind: 'brief', artifactProjectId: 'spec', artifactPath: 'b1.md' });

  it('[ac:ac-post-api-runs-runid-cancel-na-runie-b] [entity:post-api-runs-run-id-cancel] [entity:run-cancel-response] [entity:cancel-run] a brief Run of the route\'s project in a non-terminal state comes back cancelled — 200 { data: RunCancelResponse }, the runner\'s fields verbatim', async () => {
    registerBriefRun();
    stub.reply = () => ({ status: 202, body: { runId: RUN, hostId: 'h_a', state: 'cancelled', logs: ['x'] } });
    const res = await cancel(RUN);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { runId: RUN, state: 'cancelled' } });
    expect(stub.requests.map((r) => `${r.method} ${r.url}`)).toEqual([`POST /runs/${RUN}/cancel`]);
    expect(stub.requests[0]!.authorization).toBe('Bearer c4sr_token_a');
  });

  it('[entity:post-api-runs-run-id-cancel] a repeated call and a call on a finished Run answer 200 with the Run unchanged, its outcome and reason included', async () => {
    registerBriefRun();
    stub.reply = () => ({ status: 200, body: { runId: RUN, state: 'finished', outcome: 'failed', reason: 'agent-failed' } });
    const first = await cancel(RUN);
    const again = await cancel(RUN);
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({ runId: RUN, state: 'finished', outcome: 'failed', reason: 'agent-failed' });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
  });

  it('[ac:ac-post-api-runs-runid-cancel-na-runie-k] [entity:post-api-runs-run-id-cancel] a Run that is not a brief Run of the route\'s project — a plan Run, a brief Run of another project, a Run without a row — is 404 RUN_UNKNOWN, the host never asked', async () => {
    // No row at all.
    const none = await cancel(RUN);
    expect(none.status).toBe(404);
    expect(none.body.error).toMatchObject({ code: 'RUN_UNKNOWN', message: RUN_UNKNOWN_MESSAGE });

    // A plan Run of the same project.
    fx.registry.insert({ runId: RUN, hostId: 'h_a', projectId: 'app', artifactKind: 'plan', artifactProjectId: 'app', artifactPath: 'p1.md' });
    const plan = await cancel(RUN);
    expect(plan.status).toBe(404);
    expect(plan.body.error.code).toBe('RUN_UNKNOWN');

    // A brief Run of another project.
    const OTHER = '01jb3k9x7q2m4n5p6r8s0t1v2x';
    fx.registry.insert({ runId: OTHER, hostId: 'h_a', projectId: 'code', artifactKind: 'brief', artifactProjectId: 'spec', artifactPath: 'b1.md' });
    const foreign = await cancel(OTHER);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe('RUN_UNKNOWN');

    // A runId the runner would never accept.
    const bad = await cancel('not-a-run');
    expect(bad.status).toBe(404);
    expect(bad.body.error.code).toBe('RUN_UNKNOWN');

    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs-run-id-cancel] without a workspace home there is no brief Run to cancel: 404 RUN_UNKNOWN', async () => {
    const homeless = express().use('/api/runs', runsRouter(fx.deps({ homeless: true }), fx.readDeps({ homeless: true })));
    const res = await request(homeless).post(`/api/runs/${RUN}/cancel`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RUN_UNKNOWN');
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs-run-id-cancel] the refusals of cancel_run carry its code: 404 RUN_HOST_NOT_FOUND, 500 for the host\'s errors', async () => {
    registerBriefRun();
    stub.reply = () => ({ status: 401, body: { code: 'unauthenticated', message: 'bad token' } });
    const unauth = await cancel(RUN);
    expect(unauth.status).toBe(500);
    expect(unauth.body.error.code).toBe('RUN_HOST_UNAUTHENTICATED');

    stub.reply = () => ({ status: 418, body: { code: 'brand_new_code', message: 'teapot' } });
    const hostError = await cancel(RUN);
    expect(hostError.status).toBe(500);
    expect(hostError.body.error.code).toBe('RUN_HOST_ERROR');

    fx.hosts.length = 0;
    const noHost = await cancel(RUN);
    expect(noHost.status).toBe(404);
    expect(noHost.body.error.code).toBe('RUN_HOST_NOT_FOUND');
  });

  it('[entity:post-api-runs-run-id-cancel] every code of cancel_run has the endpoint\'s status: 400 GIT_UNAVAILABLE, 404 RUN_UNKNOWN / RUN_UNTRACEABLE / RUN_HOST_NOT_FOUND, 500 the host\'s errors', () => {
    for (const code of RUN_READ_ERROR_CODES) {
      const status = RUN_CANCEL_REST_STATUS[code];
      if (code === 'GIT_UNAVAILABLE') expect(status, code).toBe(400);
      else if (['RUN_UNKNOWN', 'RUN_UNTRACEABLE', 'RUN_HOST_NOT_FOUND'].includes(code)) expect(status, code).toBe(404);
      else expect(status, code).toBe(500);
    }
  });

  it('[entity:post-api-runs-run-id-cancel] without the read dependencies the route is not mounted', async () => {
    const bare = express().use('/api/runs', runsRouter(fx.deps()));
    const res = await request(bare).post(`/api/runs/${RUN}/cancel`);
    expect(res.status).toBe(404);
    expect(res.body?.error?.code).not.toBe('RUN_UNKNOWN');
  });
});
