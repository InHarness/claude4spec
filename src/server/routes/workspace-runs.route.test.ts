import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import net, { type AddressInfo } from 'node:net';
import { NO_REPOSITORY_RUN_GIT, workspaceRunsRouter } from './workspace-runs.js';
import { RUN_UNKNOWN_MESSAGE } from '../runs/run-read.js';
import type { RunListDeps, RunListHostRecord } from '../runs/run-list.js';
import { host, makeRunRemoteFixture, RunsApiStub, type RunRemoteFixture } from '../../../tests/helpers/run-remote-fixture.js';

/**
 * 2.1.124 — M55 `eqw9gsqt`, `92k7635u`: `/api/workspace/runs` (endpoints
 * `get-api-workspace-runs` and `post-api-workspace-runs-run-id-cancel`) over the
 * real `list_runs` / `cancel_run`, a real repository with its upstream, the real
 * workspace DB and a stub of the runner's Runs API. Mounted as the process
 * mounts it: without a project prefix.
 */

const OLD = '01jb3k9x7q2m4n5p6r8s0t1v2a';
const MID = '01jb3k9x7q2m4n5p6r8s0t1v2b';
const NEW = '01jb3k9x7q2m4n5p6r8s0t1v2c';
const BASE = '/api/workspace/runs';

const TASK = { version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'app', path: 'p1.md' } };

const runIdOf = (url: string): string => url.split('/').filter((s) => s !== '' && s !== 'cancel').pop() ?? '';

describe('M55 workspace Remote Runs routes — /api/workspace/runs', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  let records: RunListHostRecord[];

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
    records = [{ label: 'Build box', binding: { hostId: 'h_a', hostName: 'box-a' } }];
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  const deps = (over: { homeless?: boolean } = {}): RunListDeps => ({ ...fx.readDeps(over), git: fx.git, hostRecords: () => records });
  const app = (d: RunListDeps = deps()) => express().use(BASE, workspaceRunsRouter(d));
  const register = (runId: string, projectId = 'app') =>
    fx.registry.insert({ runId, hostId: 'h_a', projectId, workflow: 'plan-execution', artifactKind: 'plan', artifactProjectId: projectId, artifactPath: 'p1.md' });

  it('[endpoint:get-api-workspace-runs] [dto:remote-run-row] GET lists the Remote Runs of every project newest first as `{data, total}`', async () => {
    register(OLD, 'app');
    register(NEW, 'code');
    stub.reply = (req) => ({ status: 200, body: { runId: runIdOf(req.url), hostId: 'h_a', state: 'running', task: TASK } });
    const res = await request(app()).get(BASE);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.data.map((r: { runId: string }) => r.runId)).toEqual([NEW, OLD]);
    expect(res.body.data[0]).toMatchObject({ runId: NEW, projectId: 'code', state: 'running', host: { hostId: 'h_a', label: 'Build box', hostName: 'box-a' } });
  });

  it('[ac:ac-get-api-workspace-runs-z-runid-zwraca] [endpoint:get-api-workspace-runs] GET with `runId` gives the one row of that Remote Run; `before` starts at the older Run', async () => {
    register(OLD);
    register(MID);
    register(NEW);
    stub.reply = (req) => ({ status: 200, body: { runId: runIdOf(req.url), hostId: 'h_a', state: 'running', task: TASK } });
    const one = await request(app()).get(BASE).query({ runId: MID });
    expect(one.status).toBe(200);
    expect(one.body.data.map((r: { runId: string }) => r.runId)).toEqual([MID]);
    expect(one.body.total).toBe(3);
    const page = await request(app()).get(BASE).query({ before: NEW, limit: '1' });
    expect(page.status).toBe(200);
    expect(page.body.data.map((r: { runId: string }) => r.runId)).toEqual([MID]);
  });

  it('[ac:ac-get-api-workspace-runs-runid-przy-rap] [ac:ac-get-api-workspace-runs-runid-przy-rap-2] [endpoint:get-api-workspace-runs] [dto:remote-run-row] GET with `runId` of a Remote Run with a `failed` report gives the report\'s `code` and `message` in `handoff`, not as `readError`', async () => {
    register(NEW);
    const failedReport = {
      outcome: 'failed',
      id: 'wr_01',
      code: 'WORKFLOW_INPUT_INVALID',
      message: 'the plan p1.md is not in the plans root',
      summary: 'Workflow run failed.',
      decisions: [],
      conflicts: [],
      commits: [],
      runState: 'failed',
    };
    stub.reply = (req) => ({
      status: 200,
      body: { runId: runIdOf(req.url), hostId: 'h_a', state: 'finished', outcome: 'failed', reason: 'handoff-failed', task: TASK, handoff: failedReport },
    });
    const res = await request(app()).get(BASE).query({ runId: NEW });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    const row = res.body.data[0];
    expect(row).toMatchObject({ runId: NEW, state: 'finished', outcome: 'failed', reason: 'handoff-failed' });
    expect(row.handoff).toEqual({
      summary: 'Workflow run failed.',
      decisions: [],
      conflicts: [],
      commits: [],
      runState: 'failed',
      code: 'WORKFLOW_INPUT_INVALID',
      message: 'the plan p1.md is not in the plans root',
    });
    expect(row).not.toHaveProperty('readError');
  });

  it('[ac:ac-lista-remote-runow-bez-filtra-runid-n] [ac:ac-remote-run-zlecony-do-hosta-bez-run-p] [ac:ac-remote-run-na-hoscie-bez-progress-w-o] [endpoint:get-api-workspace-runs] (2.2.30) the stage fields come only with `runId`: not-requested for a host without run-progress, pending for one that gives no progress', async () => {
    fx.registry.insert({ runId: OLD, hostId: 'h_a', projectId: 'app', progressRequested: 0 });
    fx.registry.insert({ runId: NEW, hostId: 'h_a', projectId: 'app', progressRequested: 1 });
    stub.reply = (req) => ({ status: 200, body: { runId: runIdOf(req.url), hostId: 'h_a', state: 'running', task: TASK } });
    const all = await request(app()).get(BASE);
    expect(all.status).toBe(200);
    for (const row of all.body.data) {
      expect(row).not.toHaveProperty('stages');
      expect(row).not.toHaveProperty('progressAt');
      expect(row).not.toHaveProperty('stagesStatus');
    }
    const old = await request(app()).get(BASE).query({ runId: OLD });
    expect(old.status).toBe(200);
    expect(old.body.data[0]).toMatchObject({ runId: OLD, state: 'running', stagesStatus: 'not-requested' });
    const pending = await request(app()).get(BASE).query({ runId: NEW });
    expect(pending.body.data[0]).toMatchObject({ runId: NEW, state: 'running', stagesStatus: 'pending' });
    expect(pending.body.data[0]).not.toHaveProperty('stages');
  });

  it('[ac:ac-remote-run-na-hoscie-bez-progress-w-o-2] [endpoint:get-api-workspace-runs] (2.2.30) GET with `runId` of a finished Remote Run whose host gave no progress has stagesStatus missing', async () => {
    fx.registry.insert({ runId: NEW, hostId: 'h_a', projectId: 'app', progressRequested: 1 });
    stub.reply = (req) => ({ status: 200, body: { runId: runIdOf(req.url), hostId: 'h_a', state: 'finished', outcome: 'done', task: TASK } });
    const res = await request(app()).get(BASE).query({ runId: NEW });
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ runId: NEW, state: 'finished', stagesStatus: 'missing' });
  });

  it('[endpoint:get-api-workspace-runs] a refused read of one row is the row\'s `readError`, not a refusal of the route', async () => {
    register(NEW);
    fx.hosts.length = 0;
    const res = await request(app()).get(BASE);
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ runId: NEW, readError: { code: 'RUN_HOST_NOT_FOUND' } });
    expect(res.body.data[0]).not.toHaveProperty('state');
  });

  it('[endpoint:get-api-workspace-runs] a bad `limit`, `before` or `runId` is 400 INVALID_ARGS', async () => {
    for (const query of [
      { limit: '0' },
      { limit: '201' },
      { limit: 'abc' },
      { limit: '1.5' },
      { before: 'NOT A RUN' },
      { runId: 'x' },
      { runId: [NEW, OLD] },
    ]) {
      const res = await request(app()).get(BASE).query(query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.body.error.code, JSON.stringify(query)).toBe('INVALID_ARGS');
    }
    const max = await request(app()).get(BASE).query({ limit: '200' });
    expect(max.status).toBe(200);
  });

  it('[endpoint:get-api-workspace-runs] without a workspace home the list is empty', async () => {
    register(NEW);
    const res = await request(app(deps({ homeless: true }))).get(BASE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], total: 0 });
    expect(stub.requests).toHaveLength(0);
  });

  it('[endpoint:get-api-workspace-runs] without a repository the rows carry no shadow', async () => {
    register(NEW);
    stub.reply = (req) => ({ status: 200, body: { runId: runIdOf(req.url), hostId: 'h_a', state: 'finished', outcome: 'done', resultSha: 'a'.repeat(40), task: TASK } });
    const res = await request(app({ ...deps(), git: NO_REPOSITORY_RUN_GIT })).get(BASE);
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ runId: NEW, state: 'finished', outcome: 'done' });
    expect(res.body.data[0]).not.toHaveProperty('shadow');
  });

  it('[ac:ac-post-api-workspace-runs-runid-cancel] [endpoint:post-api-workspace-runs-run-id-cancel] [dto:run-cancel-response] POST cancels a Remote Run of a project other than the open one — 200 { data: RunCancelResponse }', async () => {
    register(NEW, 'code');
    stub.reply = () => ({ status: 202, body: { runId: NEW, hostId: 'h_a', state: 'running' } });
    const res = await request(app()).post(`${BASE}/${NEW}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { runId: NEW, state: 'running' } });
    expect(stub.requests.map((r) => `${r.method} ${r.url}`)).toEqual([`POST /runs/${NEW}/cancel`]);
  });

  it('[endpoint:post-api-workspace-runs-run-id-cancel] RUN_UNKNOWN only with neither a row nor a record: 404, the host never asked', async () => {
    const none = await request(app()).post(`${BASE}/${NEW}/cancel`);
    expect(none.status).toBe(404);
    expect(none.body.error).toMatchObject({ code: 'RUN_UNKNOWN', message: RUN_UNKNOWN_MESSAGE });
    const bad = await request(app()).post(`${BASE}/not-a-run!/cancel`);
    expect(bad.status).toBe(404);
    expect(bad.body.error.code).toBe('RUN_UNKNOWN');
    const homeless = await request(app(deps({ homeless: true }))).post(`${BASE}/${NEW}/cancel`);
    expect(homeless.status).toBe(404);
    expect(homeless.body.error.code).toBe('RUN_UNKNOWN');
    expect(stub.requests).toHaveLength(0);
  });

  describe('a slow runner host over the route (brief 2026-12-15, criterion 2; M54 tc3bz2eq)', () => {
    /** A TCP server that accepts the connection and never answers: no status, no headers. */
    async function silentHost(): Promise<{ url: string; close(): Promise<void> }> {
      const sockets = new Set<net.Socket>();
      const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => {});
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return {
        url,
        close: async () => {
          for (const s of sockets) s.destroy();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        },
      };
    }

    const registerOn = (runId: string, hostId: string) =>
      fx.registry.insert({ runId, hostId, projectId: 'app', workflow: 'plan-execution', artifactKind: 'plan', artifactProjectId: 'app', artifactPath: 'p1.md' });

    const healthy = () => {
      stub.reply = (req) => ({ status: 200, body: { runId: runIdOf(req.url), hostId: 'h_a', state: 'running', task: TASK } });
    };

    it('[endpoint:get-api-workspace-runs] [entity:list-runs] GET answers within ~3.5 s when a host accepts TCP but sends no headers: its row RUN_HOST_UNREACHABLE, the other rows complete', async () => {
      const silent = await silentHost();
      try {
        fx.hosts.push(host('b', silent.url));
        registerOn(OLD, 'h_b');
        register(NEW);
        healthy();
        const t0 = Date.now();
        const res = await request(app()).get(BASE);
        const elapsed = Date.now() - t0;
        expect(res.status).toBe(200);
        expect(elapsed).toBeLessThanOrEqual(3_500);
        expect(res.body.data.map((r: { runId: string }) => r.runId)).toEqual([NEW, OLD]);
        const [fresh, slow] = res.body.data;
        expect(fresh).toMatchObject({ runId: NEW, state: 'running' });
        expect(fresh).not.toHaveProperty('readError');
        expect(slow.readError.code).toBe('RUN_HOST_UNREACHABLE');
        expect(slow.readError.message).toMatch(/^runner host 'b' is unreachable: /);
        expect(slow).not.toHaveProperty('state');
      } finally {
        await silent.close();
      }
    }, 20_000);

    it('[endpoint:get-api-workspace-runs] [entity:list-runs] GET answers within ~2.5 s when a host never answers the SYN: its row RUN_HOST_UNREACHABLE, the other rows complete', async () => {
      // RFC 5737 TEST-NET-1: never routed, so no SYN-ACK comes back (or the network refuses at once).
      fx.hosts.push(host('c', 'http://192.0.2.1:9'));
      registerOn(OLD, 'h_c');
      register(NEW);
      healthy();
      const t0 = Date.now();
      const res = await request(app()).get(BASE);
      const elapsed = Date.now() - t0;
      expect(res.status).toBe(200);
      expect(elapsed).toBeLessThanOrEqual(2_500);
      const byId = Object.fromEntries(res.body.data.map((r: { runId: string }) => [r.runId, r])) as Record<string, Record<string, unknown>>;
      expect(byId[NEW]).toMatchObject({ runId: NEW, state: 'running' });
      expect(byId[NEW]).not.toHaveProperty('readError');
      expect(byId[OLD]).toMatchObject({ readError: { code: 'RUN_HOST_UNREACHABLE' } });
      expect(byId[OLD]).not.toHaveProperty('state');
    }, 20_000);
  });

  it('[endpoint:post-api-workspace-runs-run-id-cancel] the refusals take the statuses of post-api-runs-run-id-cancel', async () => {
    register(NEW, 'code');
    fx.hosts[0] = { ...fx.hosts[0]!, status: 'protocol-mismatch' };
    const mismatch = await request(app()).post(`${BASE}/${NEW}/cancel`);
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('RUN_HOST_PROTOCOL_MISMATCH');

    fx.hosts[0] = { ...fx.hosts[0]!, status: 'connected' };
    stub.reply = () => ({ status: 401, body: { code: 'unauthenticated', message: 'bad token' } });
    const unauth = await request(app()).post(`${BASE}/${NEW}/cancel`);
    expect(unauth.status).toBe(500);
    expect(unauth.body.error.code).toBe('RUN_HOST_UNAUTHENTICATED');

    fx.hosts.length = 0;
    const noHost = await request(app()).post(`${BASE}/${NEW}/cancel`);
    expect(noHost.status).toBe(404);
    expect(noHost.body.error.code).toBe('RUN_HOST_NOT_FOUND');
  });
});
