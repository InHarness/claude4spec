import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { runsRouter, RUN_REMOTE_REST_STATUS } from './runs.js';
import { RUN_REMOTE_ERROR_CODES } from '../runs/run-remote.js';
import { BRIEF_IMPLEMENTATION_AGENT } from '../runs/brief-implementation-agent.js';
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
    expect(fx.fullRow(data.runId as string)).toMatchObject({ thread_id: null, thread_project_id: null, project_id: 'app', plan_path: null });
    expect(fx.registry.get(data.runId as string)).toMatchObject({ briefProjectId: 'spec', briefPath: 'b1.md' });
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

  it('[entity:post-api-runs] the refusals carry the operation\'s code: 404 for *_NOT_FOUND, 400 for a brief not on the upstream and a brief outside the specification project', async () => {
    const ghost = await post({ ...BRIEF, specProjectId: 'ghost' });
    expect(ghost.status).toBe(404);
    expect(ghost.body.error.code).toBe('RUN_PROJECT_NOT_FOUND');

    const noHost = await post({ ...BRIEF, host: 'zzz' });
    expect(noHost.status).toBe(404);
    expect(noHost.body.error.code).toBe('RUN_HOST_NOT_FOUND');

    const missing = await post({ ...BRIEF, briefPath: 'nope.md' });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('INVALID_ARGS');

    write(fx.home, 'spec/.claude4spec/briefs/b2.md', '---\ntype: brief\n---\n# Brief b2\n');
    const notPushed = await post({ ...BRIEF, briefPath: 'b2.md' });
    expect(notPushed.status).toBe(400);
    expect(notPushed.body.error.code).toBe('RUN_PLAN_NOT_ON_UPSTREAM');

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
