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
    deps = { ...fx.readDeps(), git: fx.git, hostRecords: () => records };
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

  it('[entity:list-runs] one non-blocking fetch and one shadow list per call, shared by every row with resultSha; rows without resultSha have no shadow', async () => {
    register(OLD);
    register(MID);
    register(NEW);
    const shaOld = await fx.pushRunRecord(OLD, record(OLD), { 'ws/app/pages/old.md': '# old\n' });
    const shaMid = await fx.pushRunRecord(MID, record(MID), { 'ws/app/pages/mid.md': '# mid\n' });
    // The refs reach the local repository by an earlier fetch; the list reads the local refs.
    expect((await fx.git.fetch()).status).toBe('fetched');
    const shas: Record<string, string> = { [OLD]: shaOld, [MID]: shaMid };
    stub.reply = (req) => {
      const id = runIdOf(req.url);
      return { status: 200, body: shas[id] ? runBody(id, { state: 'finished', outcome: 'done', resultSha: shas[id] }) : runBody(id) };
    };
    const probe = vi.spyOn(fx.git, 'probeRepo');
    const fetch = vi.spyOn(fx.git, 'fetch');
    const nonBlocking = vi.spyOn(fx.git, 'fetchNonBlocking');
    const list = vi.spyOn(fx.git, 'listShadows');
    const result = await listRuns(deps, { limit: 10 });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(nonBlocking).toHaveBeenCalledTimes(1);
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
    const nonBlocking = vi.spyOn(fx.git, 'fetchNonBlocking');
    await listRuns(deps, { limit: 10 });
    expect(fetch).not.toHaveBeenCalled();
    expect(nonBlocking).not.toHaveBeenCalled();
  });

  it('[entity:list-runs] an accepted shadow has the status accepted', async () => {
    register(NEW);
    const sha = await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
    await fx.acceptShadow(NEW);
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', resultSha: sha }) });
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(row!.shadow).toEqual({ status: 'accepted' });
  });

  it('[ac:ac-wiersz-listy-remote-runow-przy-niewyk] a non-blocking fetch skipped (no detected repository) gives rows without shadow — never pending, not a refusal', async () => {
    register(NEW);
    const sha = await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
    vi.spyOn(fx.git, 'fetchNonBlocking').mockResolvedValue({ status: 'skipped' });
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

  it('[ac:ac-remote-run-zapomniany-przez-hosta-i-b] a Remote Run the host forgot and without a record in git shows its stored final state (2.1.158)', async () => {
    register(NEW);
    fx.registry.insertOutcome({
      runId: NEW,
      state: 'finished',
      outcome: 'failed',
      reason: 'agent-failed',
      finishedAt: '2026-12-07T10:40:00Z',
      handoff: JSON.stringify({ summary: 'Stopped.', decisions: [], conflicts: [], commits: [], runState: 'interrupted' }),
      source: 'host',
    });
    stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(stub.requests).toHaveLength(0);
    expect(row).toMatchObject({
      state: 'finished',
      outcome: 'failed',
      reason: 'agent-failed',
      finishedAt: '2026-12-07T10:40:00Z',
      handoff: { summary: 'Stopped.', runState: 'interrupted' },
    });
    expect(row).not.toHaveProperty('readError');
  });

  it('[ac:ac-wiersz-remote-run-outcome-nie-zmienia] the first `finished` row read stores the state once; the next call answers from it without asking the host (2.1.158)', async () => {
    register(NEW);
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', finishedAt: '2026-12-07T10:40:00Z' }) });
    await listRuns(deps, { limit: 10 });
    const stored = fx.registry.getOutcome(NEW);
    expect(stored).toMatchObject({ state: 'finished', outcome: 'done', source: 'host', finishedAt: '2026-12-07T10:40:00Z' });
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'failed' }) });
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(row).toMatchObject({ state: 'finished', outcome: 'done' });
    expect(stub.requests).toHaveLength(1);
    expect(fx.registry.getOutcome(NEW)).toEqual(stored);
  });

  it('[ac:ac-wiersz-listy-z-readerror-nie-trafia-d] a row with readError is not stored in remote_run_outcome (2.1.158)', async () => {
    register(OLD);
    register(NEW);
    await fx.pushRunRecord(NEW, record(NEW, { task: undefined }), { 'ws/app/pages/run.md': '# run\n' });
    // NEW: a record without a readable task; OLD: neither the host nor git knows it.
    stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
    const result = await listRuns(deps, { limit: 10 });
    expect(result.runs.map((r) => r.readError?.code)).toEqual(['RUN_RECORD_UNREADABLE', 'RUN_UNTRACEABLE']);
    expect(fx.registry.getOutcome(NEW)).toBeNull();
    expect(fx.registry.getOutcome(OLD)).toBeNull();
  });

  it('[ac:ac-po-usunieciu-wiersza-remote-run-outco] after its stored row is deleted, a Run the record still knows has the same state as before (2.1.158)', async () => {
    register(NEW);
    await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
    stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
    const [before] = (await listRuns(deps, { limit: 10 })).runs;
    expect(fx.registry.getOutcome(NEW)).toMatchObject({ source: 'record', outcome: 'done' });
    fx.registry.deleteOutcome(NEW);
    const [after] = (await listRuns(deps, { limit: 10 })).runs;
    expect(after).toEqual(before);
  });

  describe('the shadow without waiting for the network (2.1.158, M28 awf7h6j1)', () => {
    const UNKNOWN_SHA = 'e'.repeat(40);
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    /** Wait until a fetch that ended `fetched` after `after` (ISO) is on the markers. */
    const fetchedAfter = (after: string | null) =>
      vi.waitFor(
        async () => {
          const { lastFetchedAt } = await fx.git.fetchMarkers();
          expect(lastFetchedAt).not.toBeNull();
          if (after !== null) expect(Date.parse(lastFetchedAt!)).toBeGreaterThan(Date.parse(after));
        },
        { timeout: 10_000, interval: 20 },
      );

    it('[ac:ac-lista-remote-runow-odpowiada-bez-czek] [ac:ac-wiersz-z-resultsha-bez-lokalnego-refa] the list answers from the local refs without a blocking fetch: a result ref not fetched yet is pending, then visible after the background fetch', async () => {
      register(NEW);
      const sha = await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
      stub.reply = (req) => ({
        status: 200,
        body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', resultSha: sha, finishedAt: '2026-12-07T10:40:00Z' }),
      });
      const fetch = vi.spyOn(fx.git, 'fetch');
      // The call's own non-blocking fetch starts nothing (as within the freshness threshold): no fetch since the
      // end of the Remote Run, so the call forces one — after the row's status is settled, in the background.
      const nonBlocking = vi.spyOn(fx.git, 'fetchNonBlocking').mockResolvedValueOnce({ status: 'fresh' });
      const [row] = (await listRuns(deps, { limit: 10 })).runs;
      expect(fetch).not.toHaveBeenCalled();
      expect(row).toMatchObject({ resultSha: sha, shadow: { status: 'pending' } });
      expect(nonBlocking).toHaveBeenLastCalledWith({ force: true });
      // Once the background fetch ended `fetched`, the next read (from the stored state) shows the shadow.
      await fetchedAfter(null);
      const [after] = (await listRuns(deps, { limit: 10 })).runs;
      expect(after!.shadow).toEqual({ status: 'visible' });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('[ac:ac-wiersz-z-resultsha-bez-lokalnego-refa-2] a row with resultSha without a local result ref, after a fetch that ended after the Remote Run, is missing', async () => {
      register(NEW);
      expect((await fx.git.fetch()).status).toBe('fetched');
      stub.reply = (req) => ({
        status: 200,
        body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', resultSha: UNKNOWN_SHA, finishedAt: '2026-12-07T10:40:00Z' }),
      });
      const nonBlocking = vi.spyOn(fx.git, 'fetchNonBlocking');
      const [row] = (await listRuns(deps, { limit: 10 })).runs;
      expect(row!.shadow).toEqual({ status: 'missing' });
      // No pending row: nothing is forced.
      expect(nonBlocking.mock.calls.filter(([opts]) => opts?.force === true)).toHaveLength(0);
    });

    it('[ac:ac-jeden-odczyt-listy-remote-runow-z-kil] one read with several pending rows forces at most one fetch; the read after it forces none', async () => {
      register(OLD);
      register(MID);
      register(NEW);
      expect((await fx.git.fetch()).status).toBe('fetched');
      const before = (await fx.git.fetchMarkers()).lastFetchedAt;
      await tick();
      // The Remote Runs ended after the last fetch started: within the freshness threshold, so only a forced fetch runs.
      const finishedAt = new Date().toISOString();
      await tick();
      stub.reply = (req) => ({
        status: 200,
        body: runBody(runIdOf(req.url), { state: 'running', resultSha: UNKNOWN_SHA, finishedAt }),
      });
      const nonBlocking = vi.spyOn(fx.git, 'fetchNonBlocking');
      const forced = () => nonBlocking.mock.calls.filter(([opts]) => opts?.force === true).length;
      const result = await listRuns(deps, { limit: 10 });
      expect(result.runs.map((r) => r.shadow?.status)).toEqual(['pending', 'pending', 'pending']);
      expect(forced()).toBe(1);
      await fetchedAfter(before);
      const again = await listRuns(deps, { limit: 10 });
      expect(again.runs.map((r) => r.shadow?.status)).toEqual(['missing', 'missing', 'missing']);
      expect(forced()).toBe(1);
    });

    it('[entity:list-runs] no-upstream gives the status from the local refs: a missing ref is missing, never pending', async () => {
      register(NEW);
      stub.reply = (req) => ({
        status: 200,
        body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', resultSha: UNKNOWN_SHA, finishedAt: '2026-12-07T10:40:00Z' }),
      });
      vi.spyOn(fx.git, 'fetchNonBlocking').mockResolvedValue({ status: 'no-upstream' });
      const [row] = (await listRuns(deps, { limit: 10 })).runs;
      expect(row!.shadow).toEqual({ status: 'missing' });
    });

    it('[ac:ac-lista-remote-runow-nie-pyta-hosta-o-r] a row with a stored final state does not ask its host', async () => {
      register(NEW);
      fx.registry.insertOutcome({ runId: NEW, state: 'finished', outcome: 'done', finishedAt: '2026-12-07T10:40:00Z', source: 'host' });
      stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url)) });
      const [row] = (await listRuns(deps, { limit: 10 })).runs;
      expect(stub.requests).toHaveLength(0);
      expect(row).toMatchObject({ state: 'finished', outcome: 'done' });
    });
  });

  it('[entity:list-runs] a workspace without a home lists no Runs', async () => {
    const homeless: RunListDeps = { ...fx.readDeps({ homeless: true }), git: fx.git, hostRecords: () => records };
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
