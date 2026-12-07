import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listRuns, RunListError, shadowStatusOf, type RunListDeps, type RunListHostRecord } from './run-list.js';
import { RUN_UNTRACEABLE_MESSAGE } from './run-read.js';
import { deadUrl, host, makeRunRemoteFixture, RunsApiStub, type RunRemoteFixture } from '../../../tests/helpers/run-remote-fixture.js';

/**
 * M55 `list_runs` (spec-operation `list-runs`, dto `remote-run-row`, 2.1.124)
 * over a real repository with a bare upstream, the real workspace DB and a
 * local stub of a runner's Runs API.
 */

const OLD = '01jb3k9x7q2m4n5p6r8s0t1v2a';
const MID = '01jb3k9x7q2m4n5p6r8s0t1v2b';
const NEW = '01jb3k9x7q2m4n5p6r8s0t1v2c';

const TASK = { version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'app', path: 'p1.md' } };

function runBody(runId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId,
    hostId: 'h_a',
    state: 'running',
    createdAt: '2026-12-07T10:00:00Z',
    startedAt: '2026-12-07T10:00:05Z',
    deadline: '2026-12-07T12:00:05Z',
    task: TASK,
    ...over,
  };
}

function record(runId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId,
    hostId: 'h_a',
    task: TASK,
    startedAt: '2026-12-07T10:00:05Z',
    finishedAt: '2026-12-07T10:40:00Z',
    outcome: 'done',
    handoff: { summary: 'Done.', decisions: [], conflicts: [], commits: [], runState: 'finished' },
    ...over,
  };
}

const runIdOf = (url: string): string => url.split('/').pop() ?? '';

describe('list_runs (spec-operation list-runs)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  let records: RunListHostRecord[];
  let deps: RunListDeps;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
    records = [{ label: 'Build box', binding: { hostId: 'h_a', hostName: 'box-a' } }];
    deps = { ...fx.readDeps(), hostRecords: () => records };
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  const register = (runId: string, hostId = 'h_a') =>
    fx.registry.insert({
      runId,
      hostId,
      projectId: 'app',
      workflow: 'plan-execution',
      artifactKind: 'plan',
      artifactProjectId: 'app',
      artifactPath: 'p1.md',
    });

  it('[entity:list-runs] gives the window newest first, with the registry fields, the host label and name, and the state and times from the host', async () => {
    register(OLD);
    register(NEW);
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url), { stopSignal: 'cancel', logs: ['x'] }) });
    const result = await listRuns(deps, { limit: 10 });
    expect(result.total).toBe(2);
    expect(result.runs.map((r) => r.runId)).toEqual([NEW, OLD]);
    const row = result.runs[0]!;
    expect(row).toMatchObject({
      runId: NEW,
      projectId: 'app',
      workflow: 'plan-execution',
      artifact: { kind: 'plan', projectId: 'app', path: 'p1.md' },
      host: { hostId: 'h_a', label: 'Build box', hostName: 'box-a' },
      state: 'running',
      stopSignal: 'cancel',
      startedAt: '2026-12-07T10:00:05Z',
      deadline: '2026-12-07T12:00:05Z',
    });
    expect(typeof row.createdAt).toBe('string');
    expect(row).not.toHaveProperty('shadow');
    expect(row).not.toHaveProperty('readError');
    expect(JSON.stringify(row)).not.toContain('logs');
  });

  it('[entity:list-runs] reads the window before a cursor and narrows to one runId', async () => {
    register(OLD);
    register(MID);
    register(NEW);
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url)) });
    expect((await listRuns(deps, { before: NEW, limit: 1 })).runs.map((r) => r.runId)).toEqual([MID]);
    expect((await listRuns(deps, { runId: OLD, limit: 10 })).runs.map((r) => r.runId)).toEqual([OLD]);
  });

  it('[entity:list-runs] a host without a matching record gives a row without label and hostName', async () => {
    register(NEW);
    records = [];
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url)) });
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(row!.host).toEqual({ hostId: 'h_a' });
  });

  it('[ac:ac-lista-remote-runow-nie-odmawia-gdy-ho] a host the supervisor knows as unreachable is not asked: its rows carry RUN_HOST_UNREACHABLE, the other rows their state', async () => {
    fx.hosts.push(host('b', await deadUrl(), { status: 'unreachable' }));
    register(OLD, 'h_b');
    register(NEW);
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url)) });
    const result = await listRuns(deps, { limit: 10 });
    expect(stub.requests.map((r) => runIdOf(r.url))).toEqual([NEW]);
    const [ok, down] = result.runs;
    expect(ok).toMatchObject({ runId: NEW, state: 'running' });
    expect(down!.readError?.code).toBe('RUN_HOST_UNREACHABLE');
    expect(down).not.toHaveProperty('state');
    expect(down!.host).toEqual({ hostId: 'h_b' });
  });

  it('[entity:list-runs] a refusal of one row gives that row readError with the code and wording of get_run, never a refusal of the list', async () => {
    register(OLD);
    register(NEW);
    stub.reply = (req) =>
      runIdOf(req.url) === OLD
        ? { status: 404, body: { code: 'run_not_found', message: 'no such run' } }
        : { status: 200, body: runBody(runIdOf(req.url)) };
    const result = await listRuns(deps, { limit: 10 });
    expect(result.runs[0]).toMatchObject({ runId: NEW, state: 'running' });
    expect(result.runs[1]!.readError).toEqual({ code: 'RUN_UNTRACEABLE', message: RUN_UNTRACEABLE_MESSAGE });
    expect(result.runs[1]).not.toHaveProperty('state');
  });

  it('[entity:list-runs] one fetch and one shadow list per call, shared by every row with resultSha; rows without resultSha have no shadow', async () => {
    register(OLD);
    register(MID);
    register(NEW);
    const shaOld = await fx.pushRunRecord(OLD, record(OLD), { 'ws/app/pages/old.md': '# old\n' });
    const shaMid = await fx.pushRunRecord(MID, record(MID), { 'ws/app/pages/mid.md': '# mid\n' });
    const shas: Record<string, string> = { [OLD]: shaOld, [MID]: shaMid };
    stub.reply = (req) => {
      const id = runIdOf(req.url);
      return { status: 200, body: shas[id] ? runBody(id, { state: 'finished', outcome: 'done', resultSha: shas[id] }) : runBody(id) };
    };
    const probe = vi.spyOn(fx.git, 'probeRepo');
    const fetch = vi.spyOn(fx.git, 'fetch');
    const list = vi.spyOn(fx.git, 'listShadows');
    const result = await listRuns(deps, { limit: 10 });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    const byId = Object.fromEntries(result.runs.map((r) => [r.runId, r]));
    expect(byId[OLD]!.shadow).toEqual({ status: 'visible' });
    expect(byId[MID]!.shadow).toEqual({ status: 'visible' });
    expect(byId[MID]!.resultSha).toBe(shaMid);
    expect(byId[NEW]).not.toHaveProperty('shadow');
  });

  it('[entity:list-runs] without resultSha in any row there is no fetch', async () => {
    register(NEW);
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url)) });
    const fetch = vi.spyOn(fx.git, 'fetch');
    await listRuns(deps, { limit: 10 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('[entity:list-runs] an accepted shadow has the status accepted', async () => {
    register(NEW);
    const sha = await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
    await fx.acceptShadow(NEW);
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', resultSha: sha }) });
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(row!.shadow).toEqual({ status: 'accepted' });
  });

  it('[entity:list-runs] a fetch skipped (no detected repository) gives rows without shadow, not a refusal', async () => {
    register(NEW);
    const sha = await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
    vi.spyOn(fx.git, 'fetch').mockResolvedValue({ status: 'skipped' } as never);
    const list = vi.spyOn(fx.git, 'listShadows');
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', resultSha: sha }) });
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(row).toMatchObject({ state: 'finished', resultSha: sha });
    expect(row).not.toHaveProperty('shadow');
    expect(list).not.toHaveBeenCalled();
  });

  it('[entity:list-runs] a Run the host no longer knows is read from its record, with the handoff runState and the record times', async () => {
    register(NEW);
    await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
    stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
    const fetch = vi.spyOn(fx.git, 'fetch');
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({
      state: 'finished',
      outcome: 'done',
      startedAt: '2026-12-07T10:00:05Z',
      finishedAt: '2026-12-07T10:40:00Z',
      handoff: { summary: 'Done.', runState: 'finished' },
      shadow: { status: 'visible' },
    });
  });

  it('[entity:list-runs] a workspace without a home lists no Runs', async () => {
    const homeless: RunListDeps = { ...fx.readDeps({ homeless: true }), hostRecords: () => records };
    expect(await listRuns(homeless, { limit: 10 })).toEqual({ runs: [], total: 0 });
  });

  it('[entity:list-runs] refuses INVALID_ARGS for a limit that is no positive integer', async () => {
    await expect(listRuns(deps, { limit: 0 })).rejects.toBeInstanceOf(RunListError);
    await expect(listRuns(deps, { limit: 1.5 })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
  });
});

describe('shadowStatusOf (dto remote-run-row, field shadow)', () => {
  const id = 'r/work';
  it('collapses the flags of get_run in the order accepted → superseded → visible → filtered → missing', () => {
    expect(shadowStatusOf({ id, visible: false, accepted: true, supersededBy: ['c'] })).toEqual({ status: 'accepted' });
    expect(shadowStatusOf({ id, visible: true, accepted: false, supersededBy: ['c1', 'c2'] })).toEqual({
      status: 'superseded',
      supersededBy: ['c1', 'c2'],
    });
    expect(shadowStatusOf({ id, visible: true, accepted: false })).toEqual({ status: 'visible' });
    expect(shadowStatusOf({ id, visible: false, accepted: false, filter: 'x' })).toEqual({ status: 'filtered' });
    expect(shadowStatusOf({ id, visible: false, accepted: false, refMissing: true })).toEqual({ status: 'missing' });
    expect(shadowStatusOf({ id, visible: false, accepted: false })).toBeUndefined();
  });
});
