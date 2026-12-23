import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { runsRouter, RUN_CANCEL_REST_STATUS, RUN_REMOTE_REST_STATUS } from './runs.js';
import {
  PROGRESS_FILE_MARKER,
  RESULT_FILE_MARKER,
  RUN_PROGRESS_CAPABILITY,
  RUN_REMOTE_ERROR_CODES,
  TRUST_WARNING_PLUGINS,
} from '../runs/run-remote.js';
import { RUN_READ_ERROR_CODES, RUN_UNKNOWN_MESSAGE } from '../runs/run-read.js';
import { RUN_REQUEST_KEYS } from '../runs/run-request.js';
import { RUN_ID_PATTERN } from '../runs/run-id.js';
import { pluginTrustExportOf } from '../workspace/trust-transfer.js';
import { parseArgs } from '../../bin/c4s/args.js';
import { runRemoteBody } from '../../bin/c4s/commands/run-remote.js';
import { deadUrl, git, host, makeRunRemoteFixture, RunsApiStub, write, type RunRemoteFixture } from '../../../tests/helpers/run-remote-fixture.js';

/**
 * 2.1.109 — M55 `7afo6tc0`: `POST /api/runs` (endpoint `post-api-runs`), the
 * REST channel of `run_remote`, over the real operation, a real git repository
 * with its upstream and a stub of the runner's Runs API. The route is mounted
 * as the project context mounts it — behind the prefix of the project `app` —
 * so the Remote Run's project is the project of the route. 2.1.116 (dto
 * `remote-run-request`): one shape of the order for every workflow. 2.1.121
 * (M55 `ffb3rhrs`, `7afo6tc0`): the artifact lies in the project of the route —
 * the body names no artifact's project (`inputProjectId` is refused).
 */
describe('POST /api/runs (endpoint post-api-runs)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  const BRIEF = { workflow: 'brief-implementation', artifact: 'b1.md', host: 'a' } as const;
  const PLAN = { workflow: 'plan-execution', artifact: 'p1.md', host: 'a' } as const;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
    // 2.1.121: the brief b1.md lies in the briefs of the route's project `app` (next to its plans).
    write(fx.project, 'briefs/b1.md', '---\ntype: brief\nfrom_release: "1.0.0"\nto_release: "1.0.1"\n---\n# Brief b1\n');
    await fx.pushAll('add brief b1.md to project app');
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  const app = () => express().use('/api/runs', runsRouter(fx.deps()));
  const post = (body: unknown) => request(app()).post('/api/runs').send(body as object);

  it('[ac:ac-post-api-runs-z-briefem-zleca-run-z-a] [entity:post-api-runs] [entity:remote-run-request] [entity:run-started-response] a brief orders a Remote Run of brief-implementation whose project is the project of the route — 201 { data: { runId, host } }, the order in the closed shape', async () => {
    const res = await post(BRIEF);
    expect(res.status).toBe(201);
    const data = (res.body as { data: Record<string, unknown> }).data;
    expect(data.runId).toMatch(RUN_ID_PATTERN);
    expect(data.host).toEqual({ id: 'a', name: 'name-a' });
    expect(Object.keys(data).sort()).toEqual(['host', 'runId']);
    expect(stub.requests).toHaveLength(1);
    const { body } = stub.requests[0]!;
    // `e9ce6072`: only the keys of the closed shape — no `agent`, `input`, `c4sTrust`, `notes`, `model`.
    for (const key of Object.keys(body)) expect(RUN_REQUEST_KEYS as readonly string[]).toContain(key);
    expect(body.command).toEqual([
      'c4s',
      'run-workflow',
      'brief-implementation',
      'b1.md',
      '--release-sha',
      fx.markerSha,
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
    ]);
    expect(body.task).toEqual({ version: 1, projectId: 'app', workflow: 'brief-implementation', artifact: { kind: 'briefs', projectId: 'app', path: 'b1.md' } });
    expect(body.private).toEqual({ version: 1, projects: [] });
    // `arzrwkiq` (2.1.116): without `timeoutMinutes` no field — the host's default.
    expect(body).not.toHaveProperty('timeoutMinutes');
    // The window has no thread: the registry row carries the task, no thread.
    expect(fx.fullRow(data.runId as string)).toMatchObject({ thread_id: null, thread_project_id: null, project_id: 'app', workflow: 'brief-implementation' });
    expect(fx.registry.get(data.runId as string)).toMatchObject({ artifactKind: 'briefs', artifactProjectId: 'app', artifactPath: 'b1.md', taskVersion: 1 });
  });

  it('[ac:ac-post-api-runs-z-polem-inputprojectid] [entity:remote-run-request] a body with `inputProjectId` ends with 400 INVALID_ARGS — no push, no row, no PUT', async () => {
    const before = await fx.upstreamTip();
    for (const inputProjectId of ['app', 'spec', '']) {
      const res = await post({ ...BRIEF, inputProjectId });
      expect(res.status, inputProjectId).toBe(400);
      expect(res.body.error.code, inputProjectId).toBe('INVALID_ARGS');
      expect(res.body.error.message).toContain('`inputProjectId`');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
    expect(await fx.upstreamTip()).toBe(before);
  });

  it('[entity:remote-run-request] a given `timeoutMinutes` passes unchanged; `new` goes to the command as `--new`', async () => {
    const res = await post({ ...BRIEF, timeoutMinutes: 30, new: true });
    expect(res.status).toBe(201);
    expect(stub.requests[0]!.body.timeoutMinutes).toBe(30);
    expect(stub.requests[0]!.body.command).toContain('--new');
  });

  it('[ac:ac-post-api-runs-z-polem-wejscia-innym-n] [entity:remote-run-request] a field outside the DTO (planPath, briefPath, specProjectId, prompt), `agent` or `projectId` ends with 400 INVALID_ARGS — no push, no row, no PUT', async () => {
    const before = await fx.upstreamTip();
    for (const extra of [
      { planPath: 'p1.md' },
      { briefPath: 'b1.md' },
      { specProjectId: 'spec' },
      { prompt: 'x' },
      { agent: 'brief-implementation' },
      { projectId: 'app' },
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

  it('[ac:ac-post-api-runs-z-planem-zleca-run-z-ag] [entity:remote-run-request] a plan orders a Remote Run of plan-execution whose project is the project of the route — the same shape as a brief', async () => {
    const res = await post(PLAN);
    expect(res.status).toBe(201);
    const data = (res.body as { data: Record<string, unknown> }).data;
    expect(data.runId).toMatch(RUN_ID_PATTERN);
    expect(stub.requests).toHaveLength(1);
    const { body } = stub.requests[0]!;
    expect(body.command).toEqual([
      'c4s',
      'run-workflow',
      'plan-execution',
      'p1.md',
      '--release-sha',
      fx.markerSha,
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
    ]);
    expect(body.task).toEqual({ version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plans', projectId: 'app', path: 'p1.md' } });
    expect(body).not.toHaveProperty('timeoutMinutes');
    expect(fx.fullRow(data.runId as string)).toMatchObject({
      thread_id: null,
      project_id: 'app',
      workflow: 'plan-execution',
      artifact_kind: 'plans',
      artifact_project_id: 'app',
      artifact_path: 'p1.md',
    });
  });

  it('[ac:ac-post-api-runs-z-briefpath-i-planpath] [entity:remote-run-request] the old shapes (briefPath with planPath, a RunPlanRequest, a RunBriefRequest) end with 400 INVALID_ARGS', async () => {
    for (const body of [
      { specProjectId: 'spec', briefPath: 'b1.md', planPath: 'p1.md', host: 'a' },
      { planPath: 'p1.md', host: 'a' },
      { specProjectId: 'spec', briefPath: 'b1.md', host: 'a' },
    ]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs] an artifact carrying `{{resultFile}}` or (2.2.30) `{{progressFile}}` ends with 400 INVALID_ARGS before the registry row', async () => {
    for (const marker of [RESULT_FILE_MARKER, PROGRESS_FILE_MARKER]) {
      const res = await post({ ...PLAN, artifact: `p${marker}.md` });
      expect(res.status, marker).toBe(400);
      expect(res.body.error.code, marker).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-argv-pierwszego-zlecenia-do-hosta-z-r] [ac:ac-argv-pierwszego-zlecenia-do-hosta-bez] [entity:post-api-runs] 2.2.30: the first order carries `--progress-file {{progressFile}}` only to a host with `run-progress`; progress_requested 1 or 0', async () => {
    const without = await post(PLAN);
    expect(without.status).toBe(201);
    expect(stub.requests[0]!.body.command).not.toContain('--progress-file');
    expect(fx.registry.get((without.body as { data: { runId: string } }).data.runId)!.progressRequested).toBe(0);

    fx.hosts[0] = host('a', fx.hosts[0]!.url, { capabilities: ['runs', RUN_PROGRESS_CAPABILITY] });
    const withProgress = await post(PLAN);
    expect(withProgress.status).toBe(201);
    expect(stub.requests[1]!.body.command).toEqual([
      'c4s',
      'run-workflow',
      'plan-execution',
      'p1.md',
      '--release-sha',
      fx.markerSha,
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
      '--progress-file',
      PROGRESS_FILE_MARKER,
    ]);
    expect(fx.registry.get((withProgress.body as { data: { runId: string } }).data.runId)!.progressRequested).toBe(1);
  });

  it('[entity:post-api-runs] [entity:remote-run-request] 2.1.193: `fromRunId` together with a field of a first order (`workflow`, `artifact`, `settings`, `new`) and `instruction` without `fromRunId` end with 400 INVALID_ARGS — no new row, no new PUT', async () => {
    const first = await post(BRIEF);
    expect(first.status).toBe(201);
    const parent = (first.body as { data: { runId: string } }).data.runId;
    for (const extra of [
      { workflow: 'brief-implementation' },
      { artifact: 'b1.md' },
      { settings: { maxRounds: '3' } },
      { new: true },
      { workflow: 'brief-implementation', artifact: 'b1.md' },
    ]) {
      const res = await post({ fromRunId: parent, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(res.body.error.code, JSON.stringify(extra)).toBe('INVALID_ARGS');
      expect(res.body.error.message).toContain('`fromRunId`');
    }
    for (const body of [{ ...BRIEF, instruction: 'x' }, { instruction: 'x' }]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code, JSON.stringify(body)).toBe('INVALID_ARGS');
      expect(res.body.error.message).toContain('`instruction`');
    }
    for (const fromRunId of ['', 7]) {
      const res = await post({ fromRunId });
      expect(res.status, JSON.stringify(fromRunId)).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGS');
    }
    // Only the first order reached the host and the registry.
    expect(stub.requests).toHaveLength(1);
    expect(fx.rows()).toHaveLength(1);
  });

  it('[ac:ac-pierwsze-zlecenie-z-kanalu-rest-bez-h] [entity:post-api-runs] a first order without `host`, with one connected host with `runs`, orders the Remote Run on that host', async () => {
    const res = await post({ workflow: 'brief-implementation', artifact: 'b1.md' });
    expect(res.status).toBe(201);
    expect(res.body.data.host).toEqual({ id: 'a', name: 'name-a' });
    expect(stub.requests).toHaveLength(1);
    expect(fx.rows()).toEqual([{ run_id: res.body.data.runId, host_id: 'h_a' }]);
  });

  it('[entity:post-api-runs] a first order without `host` and with several hosts to choose from ends with 400 RUN_HOST_REQUIRED; with none, 409 RUN_NO_HOST', async () => {
    const other = new RunsApiStub();
    try {
      fx.hosts.push(host('b', await other.listen()));
      const several = await post({ workflow: 'brief-implementation', artifact: 'b1.md' });
      expect(several.status).toBe(400);
      expect(several.body.error.code).toBe('RUN_HOST_REQUIRED');
      fx.hosts.length = 0;
      const none = await post({ workflow: 'brief-implementation', artifact: 'b1.md' });
      expect(none.status).toBe(409);
      expect(none.body.error.code).toBe('RUN_NO_HOST');
      expect(fx.rows()).toEqual([]);
      expect(stub.requests).toHaveLength(0);
      expect(other.requests).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  it('[entity:remote-run-request] a missing or empty required field, a non-number timeout, a non-boolean `new`, a non-object or malformed body end with 400 INVALID_ARGS', async () => {
    const bodies: unknown[] = [
      { artifact: 'b1.md', host: 'a' },
      { workflow: 'brief-implementation', host: 'a' },
      { ...BRIEF, host: '' },
      { ...BRIEF, workflow: '' },
      { ...BRIEF, timeoutMinutes: '30' },
      { ...BRIEF, new: 'yes' },
      [BRIEF],
    ];
    for (const body of bodies) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGS');
    }
    const malformed = await request(app()).post('/api/runs').set('content-type', 'application/json').send('{"workflow":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('INVALID_ARGS');
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs] the refusals carry the operation\'s code: 404 for *_NOT_FOUND, 400 WORKFLOW_INPUT_INVALID for an input the engine does not resolve', async () => {
    const noHost = await post({ ...BRIEF, host: 'zzz' });
    expect(noHost.status).toBe(404);
    expect(noHost.body.error.code).toBe('RUN_HOST_NOT_FOUND');

    for (const body of [{ ...BRIEF, artifact: 'nope.md' }, { ...BRIEF, workflow: 'no-such-workflow' }, { ...PLAN, artifact: 'nope.md' }]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code, JSON.stringify(body)).toBe('WORKFLOW_INPUT_INVALID');
    }

    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:run-started-response] the answer carries the trust warnings (2.1.116) — worded as on the agent\'s channel', async () => {
    const deps = fx.deps({ trustExport: () => pluginTrustExportOf({}), consentNeeds: (id) => ({ plugins: id === 'app' }) });
    const res = await request(express().use('/api/runs', runsRouter(deps))).post('/api/runs').send(PLAN);
    expect(res.status).toBe(201);
    expect(res.body.data.warnings).toEqual([`${TRUST_WARNING_PLUGINS}: app`]);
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

  it('[ac:ac-zlecenie-remote-runu-z-polem-draft-ko] [entity:remote-run-request] a body with `draft` or `releaseSha` ends with 400 INVALID_ARGS — no push, no row, no PUT', async () => {
    const before = await fx.upstreamTip();
    for (const extra of [{ draft: true }, { releaseSha: fx.markerSha }]) {
      const res = await post({ ...PLAN, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(res.body.error.code, JSON.stringify(extra)).toBe('INVALID_ARGS');
      expect(res.body.error.message).toContain(`\`${Object.keys(extra)[0]}\``);
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
    expect(await fx.upstreamTip()).toBe(before);
  });

  it('[entity:remote-run-request] [ac:ac-command-pierwszego-zlecenia-remote-ru-2] `settings` go to the command as `--set <key>=<value>`; a non-string value or the result-file marker in one is 400 INVALID_ARGS', async () => {
    const res = await post({ ...PLAN, settings: { maxRounds: '3' } });
    expect(res.status).toBe(201);
    const command = stub.requests[0]!.body.command as string[];
    expect(command.slice(4, 8)).toEqual(['--release-sha', fx.markerSha, '--set', 'maxRounds=3']);
    for (const settings of [{ maxRounds: 3 }, ['x'], { note: RESULT_FILE_MARKER }]) {
      const bad = await post({ ...PLAN, settings });
      expect(bad.status, JSON.stringify(settings)).toBe(400);
      expect(bad.body.error.code, JSON.stringify(settings)).toBe('INVALID_ARGS');
    }
    expect(stub.requests).toHaveLength(1);
  });

  it('[ac:ac-wartosc-ustawienia-zawierajaca-progre] [entity:post-api-runs] 2.2.30: a setting value (or key) containing `{{progressFile}}` ends with 400 INVALID_ARGS — no registry row, no PUT', async () => {
    for (const settings of [{ note: PROGRESS_FILE_MARKER }, { note: `a ${PROGRESS_FILE_MARKER} b` }, { [PROGRESS_FILE_MARKER]: 'x' }]) {
      const bad = await post({ ...PLAN, settings });
      expect(bad.status, JSON.stringify(settings)).toBe(400);
      expect(bad.body.error.code, JSON.stringify(settings)).toBe('INVALID_ARGS');
    }
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs] [ac:ac-zlecenie-runu-briefu-dla-projektu-cod] a project of the route outside the repository of the workspace home ends with 400 RUN_PROJECT_OUTSIDE_HOME', async () => {
    const outside = fx.deps({
      projects: () => fx.projects.map((p) => (p.id === 'app' ? { ...p, plansRoot: `${fx.tmp}/elsewhere/app/.claude4spec/plans` } : p)),
    });
    const res = await request(express().use('/api/runs', runsRouter(outside))).post('/api/runs').send(PLAN);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('RUN_PROJECT_OUTSIDE_HOME');
    expect(fx.rows()).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('[entity:post-api-runs] every code of the operation has the endpoint\'s status (2.1.193, first order and continuation): 400, 404 (*_NOT_FOUND), 409, 422 or 500', () => {
    const CONFLICT = [
      'RELEASE_CONTENT_UNAVAILABLE',
      'RUN_WORKFLOW_RELEASE_NOT_PUSHED',
      'RUN_GIT_BUSY',
      'RUN_PUBLISH_FAILED',
      'RUN_NO_HOST',
      'RUN_PARENT_WITHOUT_RESULT',
      'RUN_PARENT_SUPERSEDED',
      'RUN_PARENT_RECIPE_MODIFIED',
      'RUN_PARENT_ARTIFACT_MISSING',
      'ANSWER_REQUIRED',
      'ANSWER_NOT_EXPECTED',
      'WORKFLOW_DONE',
      'RUN_HOST_NOT_CONNECTED',
      'RUN_HOST_WITHOUT_CONTINUATION',
      'RUN_C4S_VERSION_INCOMPATIBLE',
    ];
    const SERVER = ['RUN_RECORD_UNREADABLE', 'RUN_INTERNAL', 'RUN_HOST_ERROR', 'RUN_HOST_UNREACHABLE', 'RUN_HOST_UNAUTHENTICATED', 'RUN_HOST_WITHOUT_RUNS'];
    for (const code of RUN_REMOTE_ERROR_CODES) {
      const status = RUN_REMOTE_REST_STATUS[code];
      // The agent's channel only (`a7zq1uuk`): the REST route never refuses with it, so the endpoint names no status.
      if (code === 'RUN_NOT_DISPATCHED') expect(status, code).toBeDefined();
      else if (code.endsWith('_NOT_FOUND')) expect(status, code).toBe(404);
      else if (['WORKFLOW_NOT_RELEASED', 'WORKFLOW_DESCRIPTION_INVALID'].includes(code)) expect(status, code).toBe(422);
      else if (CONFLICT.includes(code)) expect(status, code).toBe(409);
      else if (SERVER.includes(code)) expect(status, code).toBe(500);
      else expect(status, code).toBe(400);
    }
    expect(RUN_REMOTE_REST_STATUS.RUN_HOST_REQUIRED).toBe(400);
  });
});

/**
 * 2.1.193 — M55 `7afo6tc0`, `a7zq1uuk`, `1ebjftvg`, `yckf19t3`: the continuation through `POST
 * /api/runs` with `fromRunId` (endpoint `post-api-runs`, dto `remote-run-request`), over the real
 * `run_remote`, a real repository with its upstream, the real workspace DB and stubs of the runners'
 * Runs API. Mounted behind the prefix of the project `app`. It replaces the workspace route
 * `POST /api/workspace/runs/:runId/continue`, gone in 2.1.193.
 */
describe('POST /api/runs with fromRunId — the continuation (endpoint post-api-runs, 2.1.193)', () => {
  const PARENT = '01jb3k9x7q2m4n5p6r8s0t1v2w';
  const CHILD = '01jchild000000000000000000';
  const RESUME = 'wr-01jb3k9x7q2m4n5p6r8s0t1v2w';
  const CONTINUATION = ['runs', 'run-continuation'];
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  let other: RunsApiStub;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    other = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen(), { capabilities: CONTINUATION }));
    fx.hosts.push(host('b', await other.listen(), { capabilities: CONTINUATION }));
  });

  afterEach(async () => {
    await stub.close();
    await other.close();
    fx.dispose();
  });

  const app = () => express().use('/api/runs', runsRouter(fx.deps({ newRunId: () => CHILD })));
  const post = (body: unknown) => request(app()).post('/api/runs').send(body as object);

  /** A parent run on `h_a` that left its result ref, its handoff in `runState`; its registry row as given. */
  const parentInState = async (
    runState: string,
    row: { threadId?: string; threadProjectId?: string; projectId?: string } = {},
    taskProject = 'app',
  ) => {
    fx.registry.insert({ runId: PARENT, hostId: 'h_a', ...row });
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
        task: { version: 1, projectId: taskProject, workflow: 'plan-execution', artifact: { kind: 'plan', projectId: taskProject, path: 'p1.md' } },
        startedAt: '2026-11-03T10:00:02Z',
        finishedAt: '2026-11-03T10:41:05Z',
        outcome: 'partial',
        stopSignal: 'deadline',
        handoff: { id: RESUME, runState, summary: 'Which option?', decisions: [], conflicts: [], commits: [] },
      },
      { [`ws/app/pages/${PARENT}.md`]: `# by Run ${PARENT}\n` },
    );
  };

  it('[ac:ac-post-api-workspace-runs-runid-continu] [ac:ac-kontynuacja-z-kanalu-rest-bez-host-bi] [ac:ac-kontynuacja-z-trasy-workspace-u-ma-w] [entity:post-api-runs] an `interrupted` parent without `host` gives 201 with the child\'s runId, on the parent\'s host, `--resume` without `--answer`', async () => {
    await parentInState('interrupted');
    const res = await post({ fromRunId: PARENT, timeoutMinutes: 180 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ runId: CHILD, host: { id: 'a', name: 'name-a' } });
    expect(other.requests).toHaveLength(0);
    expect(stub.requests).toHaveLength(1);
    const { body } = stub.requests[0]!;
    expect(body.continuation).toEqual({ parentRunId: PARENT });
    expect(body.timeoutMinutes).toBe(180);
    expect(body.command).toEqual(['c4s', 'run-workflow', '--resume', RESUME, '--wait', '--project', 'app', '--handoff', RESULT_FILE_MARKER]);
    expect(body.command).not.toContain('--answer');
    expect(fx.registry.get(CHILD)?.parentRunId).toBe(PARENT);
  });

  it('[ac:ac-kontynuacja-z-kanalu-rest-z-jawnym-ho] [entity:post-api-runs] a continuation with an explicit `host` runs on that host', async () => {
    await parentInState('interrupted');
    const res = await post({ fromRunId: PARENT, host: 'b' });
    expect(res.status).toBe(201);
    expect(res.body.data.host).toEqual({ id: 'b', name: 'name-b' });
    expect(stub.requests).toHaveLength(0);
    expect(other.requests).toHaveLength(1);
    expect(other.requests[0]!.body.continuation).toEqual({ parentRunId: PARENT });
    expect(fx.rowsWithParent().find((r) => r.run_id === CHILD)).toEqual({ run_id: CHILD, host_id: 'h_b', parent_run_id: PARENT });
  });

  it('[ac:ac-post-api-workspace-runs-runid-continu-3] [ac:ac-kontynuacja-bez-instruction-przy-rodz] a `waiting` parent without `instruction` ends with 409 ANSWER_REQUIRED — no row of a child, no PUT', async () => {
    await parentInState('waiting');
    for (const body of [{ fromRunId: PARENT }, { fromRunId: PARENT, instruction: '  ' }]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body.error.code).toBe('ANSWER_REQUIRED');
    }
    expect(fx.registry.get(CHILD)).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-kontynuacja-z-trasy-workspace-u-z-ins] [ac:ac-kontynuacja-z-trasy-workspace-u-z-odp] [section:1ebjftvg] a `waiting` parent with `instruction` carries `--answer` with `--answered-by user` in the argv', async () => {
    await parentInState('waiting');
    const res = await post({ fromRunId: PARENT, instruction: 'Take B.' });
    expect(res.status).toBe(201);
    expect(stub.requests[0]!.body.command).toEqual([
      'c4s',
      'run-workflow',
      '--resume',
      RESUME,
      '--answer',
      'Take B.',
      '--answered-by',
      'user',
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
    ]);
    expect(fx.registry.get(CHILD)!.progressRequested).toBe(0);
  });

  it('[ac:ac-argv-kontynuacji-do-hosta-z-run-progr] [section:1ebjftvg] 2.2.30: the continuation to a host with `run-progress` carries `--progress-file {{progressFile}}` after `--handoff {{resultFile}}`; progress_requested 1', async () => {
    fx.hosts[0] = host('a', fx.hosts[0]!.url, { capabilities: [...CONTINUATION, RUN_PROGRESS_CAPABILITY] });
    await parentInState('waiting');
    const res = await post({ fromRunId: PARENT, instruction: 'Take B.' });
    expect(res.status).toBe(201);
    expect(stub.requests[0]!.body.command).toEqual([
      'c4s',
      'run-workflow',
      '--resume',
      RESUME,
      '--answer',
      'Take B.',
      '--answered-by',
      'user',
      '--wait',
      '--project',
      'app',
      '--handoff',
      RESULT_FILE_MARKER,
      '--progress-file',
      PROGRESS_FILE_MARKER,
    ]);
    expect(fx.registry.get(CHILD)!.progressRequested).toBe(1);
  });

  it('[entity:post-api-runs] an `instruction` at a parent not `waiting` is 409 ANSWER_NOT_EXPECTED — no row of a child, no PUT', async () => {
    await parentInState('interrupted');
    const unexpected = await post({ fromRunId: PARENT, instruction: 'yes' });
    expect(unexpected.status).toBe(409);
    expect(unexpected.body.error.code).toBe('ANSWER_NOT_EXPECTED');
    expect(fx.registry.get(CHILD)).toBeNull();
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-c4s-run-remote-from-run-runid-instruc] [entity:run-remote] the body of `c4s run-remote --from-run <runId> --instruction <text>` gives `--answered-by user` in the child\'s argv', async () => {
    await parentInState('waiting');
    const body = runRemoteBody(parseArgs(['run-remote', '--from-run', PARENT, '--instruction', 'Take B.']));
    const res = await post(body);
    expect(res.status).toBe(201);
    const command = stub.requests[0]!.body.command as string[];
    expect(command.slice(4, 8)).toEqual(['--answer', 'Take B.', '--answered-by', 'user']);
  });

  it('[entity:post-api-runs] a `done` parent ends with 409 WORKFLOW_DONE', async () => {
    await parentInState('done');
    const res = await post({ fromRunId: PARENT });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('WORKFLOW_DONE');
    expect(stub.requests).toHaveLength(0);
  });

  it('[ac:ac-kontynuacja-z-kanalu-rest-z-rodzicem] [section:yckf19t3] a parent outside the project of the route ends with 404 RUN_PARENT_NOT_FOUND, as an unknown one — no registry row, no PUT', async () => {
    await parentInState('interrupted', { projectId: 'docs' }, 'docs');
    const foreign = await post({ fromRunId: PARENT });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe('RUN_PARENT_NOT_FOUND');
    const unknown = await post({ fromRunId: '01jzzzzzzzzzzzzzzzzzzzzzzz' });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('RUN_PARENT_NOT_FOUND');
    expect(fx.rows()).toEqual([{ run_id: PARENT, host_id: 'h_a' }]);
    expect(stub.requests).toHaveLength(0);
    expect(other.requests).toHaveLength(0);
  });

  it('[ac:ac-kontynuacja-z-okna-dziedziczy-watek-z] [section:a7zq1uuk] [entity:remote-run] a continuation from a window inherits the thread pair of the parent\'s row', async () => {
    await parentInState('interrupted', { threadId: 't-orderer', threadProjectId: 'app' });
    const res = await post({ fromRunId: PARENT });
    expect(res.status).toBe(201);
    expect(fx.fullRow(CHILD)).toMatchObject({ parent_run_id: PARENT, thread_id: 't-orderer', thread_project_id: 'app' });
  });

  it('[section:a7zq1uuk] a continuation of a parent ordered from a window (no thread) carries no thread', async () => {
    await parentInState('interrupted');
    const res = await post({ fromRunId: PARENT });
    expect(res.status).toBe(201);
    expect(fx.fullRow(CHILD)).toMatchObject({ parent_run_id: PARENT, thread_id: null, thread_project_id: null });
  });
});

/**
 * 2.1.111 — M55: `POST /api/runs/:runId/cancel` (endpoint
 * `post-api-runs-run-id-cancel`), the REST channel of `cancel_run`, over the
 * real operation, the real Runs registry and a stub of the runner's Runs API.
 * Mounted as the project context mounts it — behind the prefix of the project
 * `app`. 2.1.116 (M55 `92k7635u`): any Remote Run of the route's project; the
 * cancel is two-phase on the runner's side and the route maps it verbatim.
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

  it('[ac:ac-post-api-runs-runid-cancel-na-runie-b] [entity:post-api-runs-run-id-cancel] [entity:run-cancel-response] [entity:cancel-run] a Remote Run of the route\'s project in `queued` or `preparing` ends at once with `cancelled` — 200 { data: RunCancelResponse }, the runner\'s fields verbatim', async () => {
    registerBriefRun();
    stub.reply = () => ({ status: 200, body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'cancelled', logs: ['x'] } });
    const res = await cancel(RUN);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { runId: RUN, state: 'finished', outcome: 'cancelled' } });
    expect(stub.requests.map((r) => `${r.method} ${r.url}`)).toEqual([`POST /runs/${RUN}/cancel`]);
    expect(stub.requests[0]!.authorization).toBe('Bearer c4sr_token_a');
  });

  it('[ac:ac-pierwsze-post-api-runs-runid-cancel-n] [entity:post-api-runs-run-id-cancel] the first call on a Remote Run in `running` returns it still `running` (the grace period, no "cancelling" field); the second stops it hard with `cancelled`', async () => {
    registerBriefRun();
    let calls = 0;
    stub.reply = () =>
      ++calls === 1
        ? { status: 202, body: { runId: RUN, hostId: 'h_a', state: 'running' } }
        : { status: 200, body: { runId: RUN, hostId: 'h_a', state: 'finished', outcome: 'cancelled' } };
    const first = await cancel(RUN);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ data: { runId: RUN, state: 'running' } });
    const second = await cancel(RUN);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ data: { runId: RUN, state: 'finished', outcome: 'cancelled' } });
    expect(stub.requests.map((r) => `${r.method} ${r.url}`)).toEqual([`POST /runs/${RUN}/cancel`, `POST /runs/${RUN}/cancel`]);
  });

  it('[entity:post-api-runs-run-id-cancel] any Remote Run of the route\'s project is cancelled, whatever its workflow and artifact — a plan Run too', async () => {
    fx.registry.insert({ runId: RUN, hostId: 'h_a', projectId: 'app', workflow: 'plan-execution', artifactKind: 'plan', artifactProjectId: 'app', artifactPath: 'p1.md' });
    stub.reply = () => ({ status: 202, body: { runId: RUN, hostId: 'h_a', state: 'running' } });
    const res = await cancel(RUN);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { runId: RUN, state: 'running' } });
    expect(stub.requests).toHaveLength(1);
  });

  it('[entity:post-api-runs-run-id-cancel] a Remote Run on a host of status `protocol-mismatch` is 409 RUN_HOST_PROTOCOL_MISMATCH, the host never asked', async () => {
    registerBriefRun();
    fx.hosts[0] = { ...fx.hosts[0]!, status: 'protocol-mismatch' };
    const res = await cancel(RUN);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RUN_HOST_PROTOCOL_MISMATCH');
    expect(stub.requests).toHaveLength(0);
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

  it('[entity:post-api-runs-run-id-cancel] a Remote Run of another project and a Remote Run without a row are 404 RUN_UNKNOWN, the host never asked', async () => {
    // No row at all.
    const none = await cancel(RUN);
    expect(none.status).toBe(404);
    expect(none.body.error).toMatchObject({ code: 'RUN_UNKNOWN', message: RUN_UNKNOWN_MESSAGE });

    // A Remote Run of another project.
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

  it('[entity:post-api-runs-run-id-cancel] without a workspace home there is no Remote Run to cancel: 404 RUN_UNKNOWN', async () => {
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

  it('[entity:post-api-runs-run-id-cancel] every code of cancel_run has the endpoint\'s status: 400 GIT_UNAVAILABLE, 404 RUN_UNKNOWN / RUN_UNTRACEABLE / RUN_HOST_NOT_FOUND, 409 RUN_HOST_PROTOCOL_MISMATCH, 500 the host\'s errors', () => {
    for (const code of RUN_READ_ERROR_CODES) {
      const status = RUN_CANCEL_REST_STATUS[code];
      if (code === 'GIT_UNAVAILABLE') expect(status, code).toBe(400);
      else if (['RUN_UNKNOWN', 'RUN_UNTRACEABLE', 'RUN_HOST_NOT_FOUND'].includes(code)) expect(status, code).toBe(404);
      else if (code === 'RUN_HOST_PROTOCOL_MISMATCH') expect(status, code).toBe(409);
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
