import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dispatchedAtOf,
  listRuns,
  RUN_RECORD_PENDING_MESSAGE,
  RunListError,
  shadowStatusOf,
  ulidTimeMs,
  type RunListDeps,
  type RunListGit,
  type RunListHostRecord,
} from './run-list.js';
import { GitService, type GitRepoRoot } from '../services/git.js';
import net, { type AddressInfo } from 'node:net';
import { getRun, RUN_UNTRACEABLE_MESSAGE } from './run-read.js';
import { RUN_CALL_TIMEOUT_MS } from './runner-runs-client.js';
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
    // A fetch that ended `fetched` after the dispatch settles the row without a record (2.1.193).
    expect((await fx.git.fetch()).status).toBe('fetched');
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
    // 2.1.193: the list reads the record from the local refs; an earlier fetch brought it.
    expect((await fx.git.fetch()).status).toBe('fetched');
    stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
    const fetch = vi.spyOn(fx.git, 'fetch');
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(fetch).not.toHaveBeenCalled();
    expect(row).toMatchObject({
      state: 'finished',
      outcome: 'done',
      startedAt: '2026-12-07T10:00:05Z',
      finishedAt: '2026-12-07T10:40:00Z',
      handoff: { summary: 'Done.', runState: 'finished' },
      shadow: { status: 'visible' },
    });
  });

  it('[entity:remote-run-row] createdAt is the dispatch moment decoded from the runId — also for a row restored from the record, whose registry created_at is the moment of the restoration (M55 j8svkkoq)', async () => {
    // No registry row: get_run restores it from the record, so its `created_at` is now, not the dispatch.
    await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
    expect((await getRun(deps, { runId: NEW })).source).toBe('record');
    const restored = fx.registry.get(NEW)!;
    expect(restored).not.toBeNull();
    const dispatched = new Date(ulidTimeMs(NEW)!).toISOString();
    expect(restored.createdAt).not.toBe(dispatched);
    // The Remote Runs list gives the moment the runId carries.
    stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(row).toMatchObject({ runId: NEW, createdAt: dispatched, state: 'finished' });
  });

  it('[entity:remote-run-row] createdAt of a row registered at dispatch is the moment decoded from the runId too', async () => {
    register(NEW);
    stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url)) });
    const [row] = (await listRuns(deps, { limit: 10 })).runs;
    expect(row!.createdAt).toBe(new Date(ulidTimeMs(NEW)!).toISOString());
  });

  it('[entity:remote-run-row] dispatchedAtOf falls back to the registry created_at only for a runId that does not decode', () => {
    expect(dispatchedAtOf({ runId: NEW, createdAt: '2026-12-07 10:00:00' })).toBe(new Date(ulidTimeMs(NEW)!).toISOString());
    expect(dispatchedAtOf({ runId: 'not-a-ulid!', createdAt: '2026-12-07 10:00:00' })).toBe('2026-12-07 10:00:00');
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
    expect((await fx.git.fetch()).status).toBe('fetched');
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
    expect((await fx.git.fetch()).status).toBe('fetched');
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

    it('[ac:ac-wiersz-remote-runu-bez-rekordu-w-loka] [ac:ac-wiersz-remote-runu-ktorego-host-nie-z] a row without a record in the local refs is RUN_RECORD_PENDING until a decisive fetch, then gets the final refusal (2.1.193)', async () => {
      register(NEW);
      stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
      const fetch = vi.spyOn(fx.git, 'fetch');
      // No fetch yet: the call's non-blocking fetch starts one in the background, so the row is not settled.
      const [row] = (await listRuns(deps, { limit: 10 })).runs;
      expect(fetch).not.toHaveBeenCalled();
      expect(row!.readError).toEqual({ code: 'RUN_RECORD_PENDING', message: RUN_RECORD_PENDING_MESSAGE });
      expect(row).not.toHaveProperty('state');
      await fetchedAfter(null);
      const [after] = (await listRuns(deps, { limit: 10 })).runs;
      expect(after!.readError).toEqual({ code: 'RUN_UNTRACEABLE', message: RUN_UNTRACEABLE_MESSAGE });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('[entity:list-runs] a record pushed but not fetched yet: RUN_RECORD_PENDING, then the row from the record after the background fetch (2.1.193)', async () => {
      register(NEW);
      await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/run.md': '# run\n' });
      stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
      const [row] = (await listRuns(deps, { limit: 10 })).runs;
      expect(row!.readError?.code).toBe('RUN_RECORD_PENDING');
      await fetchedAfter(null);
      const [after] = (await listRuns(deps, { limit: 10 })).runs;
      expect(after).toMatchObject({ state: 'finished', outcome: 'done' });
      expect(after).not.toHaveProperty('readError');
    });

    it('[ac:ac-jeden-odczyt-listy-remote-runow-z-kil] pending rows and rows without a record in one read force one fetch together (2.1.193)', async () => {
      register(OLD);
      register(NEW);
      stub.reply = (req) =>
        runIdOf(req.url) === OLD
          ? { status: 404, body: { code: 'run_not_found', message: 'gone' } }
          : { status: 200, body: runBody(NEW, { state: 'finished', outcome: 'done', resultSha: UNKNOWN_SHA, finishedAt: '2026-12-07T10:40:00Z' }) };
      // Nothing ever fetched and the call's own fetch starts nothing: both rows want a forced fetch.
      const nonBlocking = vi.spyOn(fx.git, 'fetchNonBlocking').mockResolvedValue({ status: 'fresh' });
      vi.spyOn(fx.git, 'fetchMarkers').mockResolvedValue({ lastStartedAt: null, lastFetchedAt: null });
      const result = await listRuns(deps, { limit: 10 });
      const byId = Object.fromEntries(result.runs.map((r) => [r.runId, r]));
      expect(byId[NEW]!.shadow).toEqual({ status: 'pending' });
      expect(byId[OLD]!.readError?.code).toBe('RUN_RECORD_PENDING');
      expect(nonBlocking.mock.calls.filter(([opts]) => opts?.force === true)).toHaveLength(1);
    });

    it('[ac:ac-wiersz-remote-runu-bez-rekordu-w-loka] a fetch that ended `fetched` after the dispatch but whose start is unknown (a later start ended otherwise) is not decisive: the row stays RUN_RECORD_PENDING (2.1.193)', async () => {
      register(NEW);
      stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
      const dispatched = ulidTimeMs(NEW)!;
      // The `fetched` fetch began before the dispatch and ended after it; a later fetch began after the dispatch
      // and ended `error` — so `lastStartedAt > lastFetchedAt`, both after the dispatch.
      vi.spyOn(fx.git, 'fetchNonBlocking').mockResolvedValue({ status: 'fresh' });
      vi.spyOn(fx.git, 'fetchMarkers').mockResolvedValue({
        lastStartedAt: new Date(dispatched + 3_000).toISOString(),
        lastFetchedAt: new Date(dispatched + 2_000).toISOString(),
      });
      const [row] = (await listRuns(deps, { limit: 10 })).runs;
      expect(row!.readError).toEqual({ code: 'RUN_RECORD_PENDING', message: RUN_RECORD_PENDING_MESSAGE });
    });

    it('[ac:ac-odczyt-okna-get-api-workspace-workflo] without shadows (the workspace workflow-runs window): no shadow list, no blocking fetch, no fetch forced for pending rows (2.1.193)', async () => {
      register(NEW);
      stub.reply = (req) => ({
        status: 200,
        body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', resultSha: UNKNOWN_SHA, finishedAt: '2026-12-07T10:40:00Z' }),
      });
      const fetch = vi.spyOn(fx.git, 'fetch');
      const nonBlocking = vi.spyOn(fx.git, 'fetchNonBlocking');
      const list = vi.spyOn(fx.git, 'listShadows');
      const [row] = (await listRuns(deps, { limit: 10 }, { shadows: false })).runs;
      expect(row).toMatchObject({ state: 'finished', resultSha: UNKNOWN_SHA });
      expect(row).not.toHaveProperty('shadow');
      expect(fetch).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
      expect(nonBlocking.mock.calls.filter(([opts]) => opts?.force === true)).toHaveLength(0);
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

  describe('the repository once per call, shared by every row (brief 2026-12-15, criterion 1)', () => {
    const REPO: GitRepoRoot = { detected: true, rootPath: '/repo' };
    /** A runId the runner would accept, distinct per `i`, newest for the largest `i`. */
    const runIdAt = (i: number): string => `01jb3k9x7q2m4n5p6r8s0t1${String(i).padStart(3, '0')}`;
    const shaAt = (i: number): string => String(i).padStart(40, 'a');

    /** A counting fake of `RunListGit`: every primitive records its calls and whether it got the call's repository. */
    function countingGit(accepted: ReadonlySet<string>) {
      const calls = {
        probeRepo: 0,
        workspaceHomePath: 0,
        listShadows: 0,
        fetch: 0,
        fetchNonBlocking: 0,
        fetchMarkers: 0,
        withoutRepo: 0,
        isAncestorOfHead: new Map<string, number>(),
        showFile: new Map<string, number>(),
      };
      const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);
      const git: RunListGit = {
        probeRepo: async () => {
          calls.probeRepo += 1;
          return REPO;
        },
        fetch: async () => {
          calls.fetch += 1;
          return { status: 'fetched' };
        },
        fetchNonBlocking: async () => {
          calls.fetchNonBlocking += 1;
          return { status: 'fresh' };
        },
        fetchMarkers: async () => {
          calls.fetchMarkers += 1;
          return { lastStartedAt: new Date().toISOString(), lastFetchedAt: new Date().toISOString() };
        },
        workspaceHomePath: async (_home, pre) => {
          calls.workspaceHomePath += 1;
          if (pre !== REPO) calls.withoutRepo += 1;
          return 'ws';
        },
        isAncestorOfHead: async (sha, pre) => {
          bump(calls.isAncestorOfHead, sha);
          if (pre !== REPO) calls.withoutRepo += 1;
          return accepted.has(sha);
        },
        showFile: async (sha, _abs, pre) => {
          bump(calls.showFile, sha);
          if (pre !== REPO) calls.withoutRepo += 1;
          return '{}';
        },
        listShadows: async () => {
          calls.listShadows += 1;
          return [];
        },
        resolveShadow: async () => ({}),
      };
      return { git, calls };
    }

    /**
     * `n` rows with `resultSha`, in four variants by `i % 4`: a stored final state; the host's
     * `finished` with an accepted shadow; the host's `finished` with a shadow not accepted; the
     * host's `running` with a shadow not accepted.
     */
    function seed(n: number): Set<string> {
      const accepted = new Set<string>();
      const states: Record<string, Record<string, unknown>> = {};
      for (let i = 0; i < n; i++) {
        const runId = runIdAt(i);
        const sha = shaAt(i);
        register(runId);
        const variant = i % 4;
        if (variant === 0) {
          fx.registry.insertOutcome({ runId, state: 'finished', outcome: 'done', resultSha: sha, finishedAt: '2026-12-07T10:40:00Z', source: 'host' });
        } else {
          if (variant === 1) accepted.add(sha);
          states[runId] =
            variant === 3
              ? { state: 'running', resultSha: sha }
              : { state: 'finished', outcome: 'done', resultSha: sha, finishedAt: '2026-12-07T10:40:00Z' };
        }
      }
      stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url), states[runIdOf(req.url)] ?? {}) });
      return accepted;
    }

    it.each([1, 50])('[entity:list-runs] %i row(s) with resultSha: one probe, one homeRel, one shadow list; per row at most one isAncestorOfHead and one showFile, both with the repository', async (n) => {
      const { git, calls } = countingGit(seed(n));
      const result = await listRuns({ ...deps, git }, { limit: 200 });
      expect(result.runs).toHaveLength(n);
      for (const row of result.runs) {
        expect(row).not.toHaveProperty('readError');
        expect(row.shadow?.status).toMatch(/^(accepted|filtered)$/);
      }
      expect(calls.probeRepo).toBeLessThanOrEqual(1);
      expect(calls.workspaceHomePath).toBeLessThanOrEqual(1);
      expect(calls.listShadows).toBeLessThanOrEqual(1);
      expect(calls.fetchNonBlocking).toBeLessThanOrEqual(2);
      expect(calls.fetch).toBe(0);
      expect(calls.withoutRepo).toBe(0);
      for (let i = 0; i < n; i++) {
        expect(calls.isAncestorOfHead.get(shaAt(i)) ?? 0).toBeLessThanOrEqual(1);
        expect(calls.showFile.get(shaAt(i)) ?? 0).toBeLessThanOrEqual(1);
      }
    });

    it.each([1, 50])('[entity:list-runs] %i row(s) on the record path (host 404 run_not_found): one probe, one homeRel, no blocking fetch; every read with the repository', async (n) => {
      const { git, calls } = countingGit(new Set());
      for (let i = 0; i < n; i++) register(runIdAt(i));
      stub.reply = () => ({ status: 404, body: { code: 'run_not_found', message: 'gone' } });
      const result = await listRuns({ ...deps, git }, { limit: 200 });
      expect(result.runs).toHaveLength(n);
      expect(calls.probeRepo).toBeLessThanOrEqual(1);
      expect(calls.workspaceHomePath).toBeLessThanOrEqual(1);
      expect(calls.fetch).toBe(0);
      expect(calls.fetchNonBlocking).toBeLessThanOrEqual(2);
      expect(calls.withoutRepo).toBe(0);
    });

    it('[entity:list-runs] over the real GitService, a list with resultSha rows runs no detect()', async () => {
      register(OLD);
      register(MID);
      register(NEW);
      const shaOld = await fx.pushRunRecord(OLD, record(OLD), { 'ws/app/pages/old.md': '# old\n' });
      const shaMid = await fx.pushRunRecord(MID, record(MID), { 'ws/app/pages/mid.md': '# mid\n' });
      await fx.acceptShadow(MID);
      const shaNew = await fx.pushRunRecord(NEW, record(NEW), { 'ws/app/pages/new.md': '# new\n' });
      // The refs are local and the last fetch is fresh: the call's own non-blocking fetch starts nothing.
      expect((await fx.git.fetch()).status).toBe('fetched');
      fx.registry.insertOutcome({ runId: OLD, state: 'finished', outcome: 'done', resultSha: shaOld, finishedAt: '2026-12-07T10:40:00Z', source: 'host' });
      const shas: Record<string, string> = { [MID]: shaMid, [NEW]: shaNew };
      stub.reply = (req) => ({
        status: 200,
        body: runBody(runIdOf(req.url), { state: 'finished', outcome: 'done', resultSha: shas[runIdOf(req.url)], finishedAt: '2026-12-07T10:40:00Z' }),
      });
      const detect = vi.spyOn(GitService.prototype, 'detect');
      try {
        const result = await listRuns(deps, { limit: 10 });
        expect(detect).not.toHaveBeenCalled();
        const byId = Object.fromEntries(result.runs.map((r) => [r.runId, r]));
        for (const row of result.runs) expect(row).not.toHaveProperty('readError');
        expect(byId[OLD]!.shadow).toBeDefined();
        expect(byId[MID]!.shadow).toEqual({ status: 'accepted' });
        expect(byId[NEW]!.shadow).toBeDefined();
      } finally {
        detect.mockRestore();
      }
    });
  });

  describe('hosts asked with the supervisor timeouts (brief 2026-12-15, criterion 2; M54 tc3bz2eq)', () => {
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

    const healthy = () => {
      stub.reply = (req) => ({ status: 200, body: runBody(runIdOf(req.url)) });
    };

    it('[ac:ac-wolny-host-zatrzymuje-odpowiedz-listy] a host that accepts TCP but sends no headers: its row RUN_HOST_UNREACHABLE within ~3.5 s, the other rows complete; get_run on it keeps the 15 s budget', async () => {
      const silent = await silentHost();
      try {
        fx.hosts.push(host('b', silent.url));
        register(OLD, 'h_b');
        register(NEW);
        healthy();
        // `get_run` over the same host starts together with the list: it must outlive the list's 3 s bound.
        let getRunSettled = false;
        const single = getRun(deps, { runId: OLD }).then(
          (r) => {
            getRunSettled = true;
            return r;
          },
          (err: unknown) => {
            getRunSettled = true;
            throw err;
          },
        );
        const t0 = Date.now();
        const result = await listRuns(deps, { limit: 10 });
        const elapsed = Date.now() - t0;
        expect(elapsed).toBeLessThanOrEqual(3_500);
        const byId = Object.fromEntries(result.runs.map((r) => [r.runId, r]));
        expect(result.runs.map((r) => r.runId)).toEqual([NEW, OLD]);
        expect(byId[NEW]).toMatchObject({ runId: NEW, state: 'running', startedAt: '2026-12-07T10:00:05Z' });
        expect(byId[NEW]).not.toHaveProperty('readError');
        expect(byId[OLD]!.readError).toEqual({
          code: 'RUN_HOST_UNREACHABLE',
          message: "runner host 'b' is unreachable: no response status and headers within 3 s",
        });
        expect(byId[OLD]).not.toHaveProperty('state');
        // get_run / cancel_run keep their own budget.
        expect(RUN_CALL_TIMEOUT_MS).toBe(15_000);
        expect(getRunSettled).toBe(false);
        await silent.close();
        await single.catch(() => undefined);
      } finally {
        await silent.close().catch(() => undefined);
      }
    }, 20_000);

    it('[entity:list-runs] a host that never answers the SYN: its row RUN_HOST_UNREACHABLE within ~2.5 s, the other rows complete', async () => {
      // RFC 5737 TEST-NET-1: never routed, so no SYN-ACK comes back (or the network refuses at once).
      fx.hosts.push(host('c', 'http://192.0.2.1:9'));
      register(OLD, 'h_c');
      register(NEW);
      healthy();
      const t0 = Date.now();
      const result = await listRuns(deps, { limit: 10 });
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThanOrEqual(2_500);
      const byId = Object.fromEntries(result.runs.map((r) => [r.runId, r]));
      expect(byId[NEW]).toMatchObject({ runId: NEW, state: 'running' });
      expect(byId[NEW]).not.toHaveProperty('readError');
      expect(byId[OLD]!.readError?.code).toBe('RUN_HOST_UNREACHABLE');
      expect(byId[OLD]!.readError?.message).toMatch(/^runner host 'c' is unreachable: /);
      expect(byId[OLD]).not.toHaveProperty('state');
    }, 20_000);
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
