import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { RUN_CONTINUE_REST_STATUS, workspaceRunsRouter } from './workspace-runs.js';
import { RESULT_FILE_MARKER } from '../runs/run-remote.js';
import type { RunListDeps } from '../runs/run-list.js';
import { host, makeRunRemoteFixture, RunsApiStub, type RunRemoteFixture } from '../../../tests/helpers/run-remote-fixture.js';

/**
 * 2.1.149 — M55 `7afo6tc0`, `1ebjftvg`, `92k7635u`: `POST
 * /api/workspace/runs/:runId/continue` (endpoint
 * `post-api-workspace-runs-run-id-continue`, dto `remote-run-continue-request`)
 * over the real `run_remote`, a real repository with its upstream, the real
 * workspace DB and a stub of the runner's Runs API. Mounted as the process
 * mounts it: without a project prefix.
 */

const PARENT = '01jb3k9x7q2m4n5p6r8s0t1v2w';
const CHILD = '01jchild000000000000000000';
const RESUME = 'wr-01jb3k9x7q2m4n5p6r8s0t1v2w';
const BASE = '/api/workspace/runs';
const CONTINUE = `${BASE}/${PARENT}/continue`;

describe('POST /api/workspace/runs/:runId/continue (endpoint post-api-workspace-runs-run-id-continue)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen(), { capabilities: ['runs', 'run-continuation'] }));
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  const listDeps = (): RunListDeps => ({ ...fx.readDeps(), git: fx.git, hostRecords: () => [] });
  const app = () =>
    express().use(
      BASE,
      workspaceRunsRouter(listDeps(), () => fx.deps({ newRunId: () => CHILD })),
    );

  /** A parent ordered from this workspace on `h_a` that left its result ref, its handoff in `runState`. */
  const parentInState = async (runState: string) => {
    fx.registry.insert({ runId: PARENT, hostId: 'h_a' });
    await fx.pushRunRecord(
      PARENT,
      {
        runId: PARENT,
        hostId: 'h_a',
        runnerVersion: '0.6.0',
        contractVersion: 2,
        repo: 'github.com/acme/workspace',
        baseSha: '3f2a9c1e7b4d6f8a0c2e4b6d8f1a3c5e7b9d0f2a',
        resultRef: `refs/runs/${PARENT}/work`,
        task: { version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'app', path: 'p1.md' } },
        startedAt: '2026-11-03T10:00:02Z',
        finishedAt: '2026-11-03T10:41:05Z',
        outcome: 'partial',
        stopSignal: 'deadline',
        handoff: { id: RESUME, runState, summary: 'Did 4 of 6.', decisions: [], conflicts: [], commits: [] },
      },
      { [`ws/app/pages/${PARENT}.md`]: `# by Run ${PARENT}\n` },
    );
  };

  it('[ac:ac-post-api-workspace-runs-runid-continu] [endpoint:post-api-workspace-runs-run-id-continue] [dto:remote-run-continue-request] an `interrupted` parent gives 201 with the child\'s runId, on the parent\'s host, as a continuation of the parent', async () => {
    await parentInState('interrupted');
    const res = await request(app()).post(CONTINUE).send({ timeoutMinutes: 180 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ runId: CHILD, host: { id: 'a' } });
    expect(stub.requests).toHaveLength(1);
    const { body } = stub.requests[0]!;
    expect(body.continuation).toEqual({ parentRunId: PARENT });
    expect(body.timeoutMinutes).toBe(180);
    expect(fx.registry.get(CHILD)?.parentRunId).toBe(PARENT);
  });

  it('[ac:ac-kontynuacja-z-trasy-workspace-u-ma-w] [section:1ebjftvg] the continuation from the workspace route carries `--resume` without `--answer` in `command`; no body leaves the host\'s default deadline', async () => {
    await parentInState('interrupted');
    const res = await request(app()).post(CONTINUE);
    expect(res.status).toBe(201);
    const { body } = stub.requests[0]!;
    expect(body.command).toEqual(['c4s', 'run-workflow', '--resume', RESUME, '--wait', '--project', 'app', '--handoff', RESULT_FILE_MARKER]);
    expect(body.command).not.toContain('--answer');
    expect(body).not.toHaveProperty('timeoutMinutes');
  });

  it('[ac:ac-post-api-workspace-runs-runid-continu-3] a `waiting` parent ends with 409 ANSWER_REQUIRED — no row of a child, no PUT', async () => {
    await parentInState('waiting');
    const res = await request(app()).post(CONTINUE).send({});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ANSWER_REQUIRED');
    expect(fx.registry.get(CHILD)).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-post-api-workspace-runs-runid-continu-2] [dto:remote-run-continue-request] a body with `instruction` (or `host`, `fromRunId`, another field) ends with 400 INVALID_ARGS — no row, no PUT', async () => {
    await parentInState('waiting');
    for (const body of [{ instruction: 'Take B.' }, { host: 'a' }, { fromRunId: PARENT }, { timeoutMinutes: 'long' }, [1]]) {
      const res = await request(app()).post(CONTINUE).send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code, JSON.stringify(body)).toBe('INVALID_ARGS');
    }
    const malformed = await request(app()).post(CONTINUE).set('Content-Type', 'application/json').send('{"timeoutMinutes":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('INVALID_ARGS');
    expect(fx.registry.get(CHILD)).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[endpoint:post-api-workspace-runs-run-id-continue] the refusals take the endpoint\'s statuses: a `done` parent 409 WORKFLOW_DONE, an unknown parent 404 RUN_PARENT_NOT_FOUND, no repository 400 GIT_UNAVAILABLE', async () => {
    await parentInState('done');
    const done = await request(app()).post(CONTINUE);
    expect(done.status).toBe(409);
    expect(done.body.error.code).toBe('WORKFLOW_DONE');
    const unknown = await request(app()).post(`${BASE}/01jzzzzzzzzzzzzzzzzzzzzzzz/continue`);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('RUN_PARENT_NOT_FOUND');
    const bare = express().use(BASE, workspaceRunsRouter(listDeps(), () => null));
    const none = await request(bare).post(CONTINUE);
    expect(none.status).toBe(400);
    expect(none.body.error.code).toBe('GIT_UNAVAILABLE');
    expect(RUN_CONTINUE_REST_STATUS).toMatchObject({
      RUN_PARENT_WITHOUT_RESULT: 409,
      RUN_PARENT_SUPERSEDED: 409,
      RUN_HOST_NOT_CONNECTED: 409,
      RUN_HOST_WITHOUT_CONTINUATION: 409,
      RUN_C4S_VERSION_INCOMPATIBLE: 409,
      RUN_RECORD_UNREADABLE: 500,
      RUN_HOST_WITHOUT_RUNS: 500,
    });
  });
});
