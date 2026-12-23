import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitService } from '../services/git.js';
import {
  cancelRun,
  FILTER_NO_RELEASE_CHANGE,
  getRun,
  mirrorSource,
  PLAN_HINT,
  readStoredOutcome,
  RUN_HOST_WITHOUT_RUNS_MESSAGE,
  RUN_REASON_HINTS,
  RUN_RECORD_UNREADABLE_MESSAGE,
  RUN_UNKNOWN_MESSAGE,
  RUN_UNTRACEABLE_MESSAGE,
  RunReadError,
  type RunReadDeps,
} from './run-read.js';
import { readRemoteRunTask } from './remote-run-registry.js';
import {
  deadUrl,
  host,
  makeRunRemoteFixture,
  RunsApiStub,
  write,
  type RunnerReply,
  type RunRemoteFixture,
} from '../../../tests/helpers/run-remote-fixture.js';

/**
 * M55 `get_run` / `cancel_run` (spec-operations `get-run`, `cancel-run`) over a
 * real repository with a bare upstream, the real workspace DB and a local stub
 * of a runner's Runs API.
 */

const RUN = '01jb3k9x7q2m4n5p6r8s0t1v2w';
const HOST_ID = 'h_a';

/** 2.1.116 (dto `remote-run-task`): the task of the order, echoed by `run` and carried by the record. */
const TASK = { version: 1, projectId: 'app', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'app', path: 'p1.md' } };

/** `c4s-runner` dto `run`, finished. */
function runBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: RUN,
    hostId: HOST_ID,
    state: 'finished',
    outcome: 'done',
    createdAt: '2026-10-30T10:00:00Z',
    startedAt: '2026-10-30T10:00:02Z',
    finishedAt: '2026-10-30T10:41:05Z',
    deadline: '2026-10-30T11:30:02Z',
    repo: 'github.com/acme/workspace',
    home: 'ws',
    baseSha: '3f2a9c1e7b4d6f8a0c2e4b6d8f1a3c5e7b9d0f2a',
    task: TASK,
    resultRef: `refs/runs/${RUN}/work`,
    agent: { name: 'shadow', version: '1' },
    model: 'opus',
    timeoutMinutes: 90,
    handoff: { summary: 'Done.', decisions: ['d1'], conflicts: [], commits: ['abc'] },
    ...over,
  };
}

/** `c4s-runner` dto `run-record`. */
function record(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: RUN,
    hostId: 'h_from_record',
    runnerVersion: '0.3.0',
    contractVersion: 1,
    repo: 'github.com/acme/workspace',
    baseSha: '3f2a9c1e7b4d6f8a0c2e4b6d8f1a3c5e7b9d0f2a',
    resultRef: `refs/runs/${RUN}/work`,
    agent: { name: 'shadow', version: '1' },
    task: TASK,
    model: 'opus',
    startedAt: '2026-10-30T10:00:02Z',
    finishedAt: '2026-10-30T10:41:05Z',
    outcome: 'partial',
    handoff: { summary: 'Did 4 of 6.', decisions: [], conflicts: ['c1'], commits: [] },
    ...over,
  };
}

const apiError = (status: number, code: string, message = `runner: ${code}`): RunnerReply => ({ status, body: { code, message } });

async function refusal(p: Promise<unknown>): Promise<RunReadError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RunReadError);
  return err as RunReadError;
}

describe('get_run / cancel_run (spec-operations get-run, cancel-run)', () => {
  let fx: RunRemoteFixture;
  let stub: RunsApiStub;
  let deps: RunReadDeps;

  beforeEach(async () => {
    fx = await makeRunRemoteFixture();
    stub = new RunsApiStub();
    fx.hosts.push(host('a', await stub.listen()));
    deps = fx.readDeps();
  });

  afterEach(async () => {
    await stub.close();
    fx.dispose();
  });

  const register = () => fx.registry.insert({ runId: RUN, hostId: HOST_ID });
  /** 2.1.158: drop the stored final state, so the next read asks the source again (`1da8v4m7`). */
  const forget = () => fx.registry.deleteOutcome(RUN);

  describe('the host answers', () => {
    it('[ac:ac-get-run-nie-zwraca-logow] get_run carries state, outcome, reason, handoff and resultRef from the host — no logs and no other runner field', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ logs: ['line 1', 'line 2'], log: 'tail', stdout: 'x' }) });
      const result = await getRun(deps, { runId: RUN });
      expect(stub.requests[0]).toMatchObject({ method: 'GET', url: `/runs/${RUN}`, authorization: 'Bearer c4sr_token_a' });
      expect(Object.keys(result).sort()).toEqual(['handoff', 'hint', 'outcome', 'resultRef', 'runId', 'shadow', 'source', 'state']);
      expect(result).toMatchObject({ runId: RUN, source: 'host', state: 'finished', outcome: 'done', resultRef: `refs/runs/${RUN}/work` });
      expect(result.handoff).toEqual({ summary: 'Done.', decisions: ['d1'], conflicts: [], commits: ['abc'] });
      expect(JSON.stringify(result)).not.toMatch(/line 1|tail|stdout|logs/);
    });

    it('[ac:ac-get-run-odczytuje-cien-tylko-przy-obe] without resultSha get_run neither fetches nor lists shadows (shadow: null); with resultSha it fetches and reads the repository\'s one shadow list, without going over the projects', async () => {
      register();
      const fetchSpy = vi.spyOn(fx.git, 'fetch');
      const listSpy = vi.spyOn(fx.git, 'listShadows');

      stub.reply = () => ({ status: 200, body: runBody({ state: 'running', outcome: undefined, handoff: undefined }) });
      const running = await getRun(deps, { runId: RUN });
      expect(running.shadow).toBeNull();
      expect(running.state).toBe('running');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(listSpy).not.toHaveBeenCalled();

      const sha = await fx.pushRunRecord(RUN, record(), { 'ws/app/pages/run.md': '# by the Run\n' });
      stub.reply = () => ({ status: 200, body: runBody({ resultSha: sha }) });
      const withResult = await getRun(deps, { runId: RUN });
      expect(fetchSpy).toHaveBeenCalled();
      // 2.1.121 (mcp-tool `run-tools-get-run`): one list of the repository, read once — no per-project entries.
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(withResult.shadow).toEqual({ id: `${RUN}/work`, visible: true, accepted: false });
      expect(withResult.shadow).not.toHaveProperty('projects');
      expect(withResult.hint).toBeNull();
    });

    it('[entity:get-run] 2.1.121: a shadow the repository\'s list filter rejects is reported not visible, with the filter condition', async () => {
      register();
      // The Run changes no release-flag root of any project of the repository.
      const sha = await fx.pushRunRecord(RUN, record(), { 'ws/notes.txt': 'outside every root\n' });
      stub.reply = () => ({ status: 200, body: runBody({ resultSha: sha }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.shadow).toEqual({ id: `${RUN}/work`, visible: false, accepted: false, filter: FILTER_NO_RELEASE_CHANGE });
    });

    it('[ac:ac-get-run-przy-przyjetym-cieniu-podaje] get_run with the shadow\'s tip an ancestor of HEAD reports the shadow as accepted (and, at outcome done, hints at marking the plan)', async () => {
      register();
      const sha = await fx.pushRunRecord(RUN, record({ outcome: 'done' }), { 'ws/app/pages/run.md': '# by the Run\n' });
      await fx.acceptShadow(RUN);
      stub.reply = () => ({ status: 200, body: runBody({ resultSha: sha }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.shadow).toEqual({ id: `${RUN}/work`, visible: false, accepted: true });
      expect(result.hint).toBe(PLAN_HINT);
    });

    it('[entity:get-run] (2.1.110) get_run gives no plan-marking hint when the accepted shadow carried the input plan\'s flag of execution, and gives it when the shadow left the plan unmarked', async () => {
      register();
      const base = await fx.upstreamTip();
      const sha = await fx.pushRunRecord(RUN, record({ outcome: 'done', baseSha: base }), {
        'ws/app/pages/run.md': '# by the Run\n',
        'ws/app/plans/p1.md': '---\ntype: plan\ntitle: P1\napplied: true\n---\n# P1\n',
      });
      await fx.acceptShadow(RUN);
      stub.reply = () => ({ status: 200, body: runBody({ resultSha: sha, baseSha: base }) });
      const carried = await getRun(deps, { runId: RUN });
      expect(carried.shadow).toEqual({ id: `${RUN}/work`, visible: false, accepted: true });
      expect(carried.hint).toBeNull();
    });

    it('[entity:get-run] (2.1.110) get_run of a done Run whose accepted shadow did not carry the input plan\'s flag still hints at marking the plan', async () => {
      register();
      const base = await fx.upstreamTip();
      const sha = await fx.pushRunRecord(RUN, record({ outcome: 'done', baseSha: base }), { 'ws/app/pages/run.md': '# by the Run\n' });
      await fx.acceptShadow(RUN);
      stub.reply = () => ({ status: 200, body: runBody({ resultSha: sha, baseSha: base }) });
      const unmarked = await getRun(deps, { runId: RUN });
      expect(unmarked.shadow).toEqual({ id: `${RUN}/work`, visible: false, accepted: true });
      expect(unmarked.hint).toBe(PLAN_HINT);
    });

    it('[entity:get-run] (2.1.129) a task whose artifact carries the artifact-kind key `plans` gets the plan-marking hint after its shadow is accepted', async () => {
      register();
      const task = { ...TASK, artifact: { ...TASK.artifact, kind: 'plans' } };
      const sha = await fx.pushRunRecord(RUN, record({ outcome: 'done', task }), { 'ws/app/pages/run.md': '# by the Run\n' });
      await fx.acceptShadow(RUN);
      stub.reply = () => ({ status: 200, body: runBody({ resultSha: sha, task }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.shadow).toEqual({ id: `${RUN}/work`, visible: false, accepted: true });
      expect(result.hint).toBe(PLAN_HINT);
    });

    it('[ac:ac-get-run-z-nieznanym-powodem-podaje-og] get_run with a reason this master does not know reports the general outcome, without the reason', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'quantum-flux', handoff: undefined }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.outcome).toBe('failed');
      expect(result).not.toHaveProperty('reason');
      forget();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'aborted', reason: 'timeout', handoff: undefined }) });
      expect((await getRun(deps, { runId: RUN })).reason).toBe('timeout');
    });

    it('[entity:get-run] 2.1.116 (`361n2mqb`): `prepare-failed` goes verbatim with the hint pointing at the host\'s log and a new runId — from the host and from the record', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'prepare-failed', handoff: undefined }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.outcome).toBe('failed');
      expect(result.reason).toBe('prepare-failed');
      expect(result.reasonHint).toBe(RUN_REASON_HINTS['prepare-failed']);
      expect(result.reasonHint).toMatch(/log with the host's operator/);
      expect(result.reasonHint).toMatch(/new runId/);

      // The same from the Run record in git (the runner no longer knows the Run).
      forget();
      stub.reply = () => apiError(404, 'run_not_found');
      await fx.pushRunRecord(RUN, record({ outcome: 'failed', reason: 'prepare-failed', handoff: undefined }));
      const fromRecord = await getRun(deps, { runId: RUN });
      expect(fromRecord).toMatchObject({ source: 'record', reason: 'prepare-failed', reasonHint: RUN_REASON_HINTS['prepare-failed'] });
    });

    it('[entity:get-run] 2.1.116 (`361n2mqb`): the reason table lost `c4s-failed` and `trust-path-mismatch` — a reason outside it goes without a hint', async () => {
      expect(RUN_REASON_HINTS).not.toHaveProperty('c4s-failed');
      expect(RUN_REASON_HINTS).not.toHaveProperty('trust-path-mismatch');
      register();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'trust-path-mismatch', handoff: undefined }) });
      expect(await getRun(deps, { runId: RUN })).not.toHaveProperty('reasonHint');
    });

    it('[ac:ac-get-run-remote-runu-zakonczonego-rapo] get_run of a Remote Run finished with a `failed` report gives the report\'s code and message — from the host and from the record', async () => {
      register();
      const failedReport = {
        outcome: 'failed',
        id: 'wr_01',
        code: 'WORKFLOW_INPUT_INVALID',
        message: 'the plan p1.md is not in the plans root',
        summary: 'Workflow run failed.',
        decisions: [],
        conflicts: [],
        commits: [],
      };
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'handoff-failed', handoff: failedReport }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.reason).toBe('handoff-failed');
      expect(result.reasonHint).toBe(RUN_REASON_HINTS['handoff-failed']);
      expect(result.handoff).toEqual({
        summary: 'Workflow run failed.',
        decisions: [],
        conflicts: [],
        commits: [],
        code: 'WORKFLOW_INPUT_INVALID',
        message: 'the plan p1.md is not in the plans root',
      });

      forget();
      stub.reply = () => apiError(404, 'run_not_found');
      await fx.pushRunRecord(RUN, record({ outcome: 'failed', reason: 'handoff-failed', handoff: failedReport }));
      const fromRecord = await getRun(deps, { runId: RUN });
      expect(fromRecord.handoff).toMatchObject({ code: 'WORKFLOW_INPUT_INVALID', message: 'the plan p1.md is not in the plans root' });
    });

    it('[entity:get-run] a report that is not `failed` gives no code and no message, even when it carries them', async () => {
      register();
      stub.reply = () => ({
        status: 200,
        body: runBody({ handoff: { outcome: 'partial', code: 'X', message: 'y', summary: 'S.', decisions: [], conflicts: [], commits: [] } }),
      });
      expect((await getRun(deps, { runId: RUN })).handoff).toEqual({ summary: 'S.', decisions: [], conflicts: [], commits: [] });
    });

    it('[entity:run-tools-get-run] 2.1.124: the handoff carries the report\'s `runState` verbatim — from the host and from the record; absent when the report has none', async () => {
      register();
      const report = { outcome: 'partial', runState: 'waiting', summary: 'Waiting.', decisions: [], conflicts: [], commits: ['abc'] };
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'partial', handoff: report }) });
      expect((await getRun(deps, { runId: RUN })).handoff).toEqual({
        summary: 'Waiting.',
        decisions: [],
        conflicts: [],
        commits: ['abc'],
        runState: 'waiting',
      });

      forget();
      stub.reply = () => ({ status: 200, body: runBody({ handoff: { summary: 'S.', decisions: [], conflicts: [], commits: [], runState: '' } }) });
      expect((await getRun(deps, { runId: RUN })).handoff).not.toHaveProperty('runState');

      forget();
      stub.reply = () => apiError(404, 'run_not_found');
      await fx.pushRunRecord(RUN, record({ outcome: 'partial', handoff: { ...report, runState: 'interrupted' } }));
      expect((await getRun(deps, { runId: RUN })).handoff).toMatchObject({ runState: 'interrupted' });
    });

    it('[ac:ac-get-run-remote-runu-anulowanego-ktore] get_run of a Remote Run cancelled whose run ended in the grace period gives `stopSignal: "cancel"` — from the host and from the record; without a signal the field is absent', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'partial', stopSignal: 'cancel' }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result).toMatchObject({ source: 'host', outcome: 'partial', stopSignal: 'cancel' });

      forget();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'aborted', reason: 'timeout', stopSignal: 'deadline', handoff: undefined }) });
      expect((await getRun(deps, { runId: RUN })).stopSignal).toBe('deadline');

      forget();
      stub.reply = () => ({ status: 200, body: runBody() });
      expect(await getRun(deps, { runId: RUN })).not.toHaveProperty('stopSignal');

      forget();
      stub.reply = () => apiError(404, 'run_not_found');
      await fx.pushRunRecord(RUN, record({ outcome: 'partial', stopSignal: 'cancel' }));
      expect(await getRun(deps, { runId: RUN })).toMatchObject({ source: 'record', outcome: 'partial', stopSignal: 'cancel' });
    });

    it('[ac:ac-get-run-z-odpowiedzia-run-ktorej-mast] get_run with a `run` answer the master cannot read ends with RUN_RECORD_UNREADABLE; cancel_run keeps RUN_HOST_ERROR for it', async () => {
      register();
      for (const body of [{ runId: RUN }, runBody({ state: 7 }), runBody({ task: 'plan-execution p1.md' }), runBody({ task: { ...TASK, version: 99 } })]) {
        stub.reply = () => ({ status: 200, body });
        const err = await refusal(getRun(deps, { runId: RUN }));
        expect(err.code, JSON.stringify(body)).toBe('RUN_RECORD_UNREADABLE');
        expect(err.message).toBe(RUN_RECORD_UNREADABLE_MESSAGE);
        expect((await refusal(cancelRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_ERROR');
      }
    });

    it('[entity:get-run] the hint goes only with a reason of the table: `prepare-failed` gets its own, any other reason (known or not) none', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'prepare-failed', handoff: undefined }) });
      const prepare = await getRun(deps, { runId: RUN });
      expect(prepare.reason).toBe('prepare-failed');
      expect(prepare.reasonHint).toBe(RUN_REASON_HINTS['prepare-failed']);

      forget();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'agent-failed', handoff: undefined }) });
      const other = await getRun(deps, { runId: RUN });
      expect(other.reason).toBe('agent-failed');
      expect(other).not.toHaveProperty('reasonHint');

      forget();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'quantum-flux', handoff: undefined }) });
      const unknown = await getRun(deps, { runId: RUN });
      expect(unknown).not.toHaveProperty('reason');
      expect(unknown).not.toHaveProperty('reasonHint');
    });

    it('[ac:ac-get-run-ze-stanem-nieznanym-masterowi] get_run with a state this master does not know reports that state verbatim, marked as unknown to the master, and still reads the shadow by resultSha alone', async () => {
      register();
      // A known state carries no marker.
      stub.reply = () => ({ status: 200, body: runBody({ state: 'running', outcome: undefined, handoff: undefined }) });
      const known = await getRun(deps, { runId: RUN });
      expect(known.state).toBe('running');
      expect(known).not.toHaveProperty('stateUnknown');

      // Unknown state, no resultSha: verbatim, marked, the shadow is not read — the same path as any state.
      const listSpy = vi.spyOn(fx.git, 'listShadows');
      stub.reply = () => ({ status: 200, body: runBody({ state: 'suspended-by-operator', outcome: undefined, handoff: undefined }) });
      const bare = await getRun(deps, { runId: RUN });
      expect(bare).toMatchObject({ runId: RUN, source: 'host', state: 'suspended-by-operator', stateUnknown: true, shadow: null, hint: null });
      expect(listSpy).not.toHaveBeenCalled();

      // Unknown state with resultSha: still verbatim and marked, and the shadow is read as for any state.
      const sha = await fx.pushRunRecord(RUN, record(), { 'ws/app/pages/run.md': '# by the Run\n' });
      stub.reply = () => ({ status: 200, body: runBody({ state: 'archived', resultSha: sha }) });
      const withResult = await getRun(deps, { runId: RUN });
      expect(withResult.state).toBe('archived');
      expect(withResult.stateUnknown).toBe(true);
      expect(withResult.outcome).toBe('done');
      expect(withResult.shadow).toEqual({ id: `${RUN}/work`, visible: true, accepted: false });
    });

    it('[ac:ac-cancel-run-runu-zakonczonego-zwraca-g]cancel_run of a finished Run returns it unchanged — a repeat too', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'done' }) });
      const first = await cancelRun(deps, { runId: RUN });
      const again = await cancelRun(deps, { runId: RUN });
      expect(stub.requests.map((r) => `${r.method} ${r.url}`)).toEqual([`POST /runs/${RUN}/cancel`, `POST /runs/${RUN}/cancel`]);
      expect(first).toEqual({
        runId: RUN,
        source: 'host',
        state: 'finished',
        outcome: 'done',
        handoff: { summary: 'Done.', decisions: ['d1'], conflicts: [], commits: ['abc'] },
        resultRef: `refs/runs/${RUN}/work`,
      });
      expect(again).toEqual(first);
    });

    it('[entity:cancel-run] cancel_run of a running Run returns the host\'s current Run (202) — still `running`, no "cancelling" field, no failure', async () => {
      register();
      stub.reply = () => ({ status: 202, body: runBody({ state: 'running', outcome: undefined, handoff: undefined }) });
      const first = await cancelRun(deps, { runId: RUN });
      expect(first).toEqual({ runId: RUN, source: 'host', state: 'running', resultRef: `refs/runs/${RUN}/work` });
    });

    it('[ac:ac-drugie-cancel-run-w-okresie-laski-kon] a second cancel_run in the grace period ends the Remote Run with `cancelled`, without a push — no record, no resultSha', async () => {
      register();
      let calls = 0;
      stub.reply = () =>
        ++calls === 1
          ? { status: 202, body: runBody({ state: 'running', outcome: undefined, handoff: undefined, resultRef: undefined }) }
          : { status: 200, body: runBody({ state: 'finished', outcome: 'cancelled', handoff: undefined, resultRef: undefined }) };
      const first = await cancelRun(deps, { runId: RUN });
      expect(first).toMatchObject({ source: 'host', state: 'running' });
      expect(first).not.toHaveProperty('outcome');
      const second = await cancelRun(deps, { runId: RUN });
      expect(second).toEqual({ runId: RUN, source: 'host', state: 'finished', outcome: 'cancelled' });
      expect(stub.requests.map((r) => `${r.method} ${r.url}`)).toEqual([`POST /runs/${RUN}/cancel`, `POST /runs/${RUN}/cancel`]);
    });

    it('[ac:ac-remote-run-anulowany-w-running-ktoreg] a Remote Run cancelled in `running` whose run ended in the grace period leaves a shadow with the commits of the `commit` node instances made before the stop (2.1.122) — `partial`, `stopSignal: "cancel"`, the shadow listed', async () => {
      register();
      stub.reply = () => ({ status: 202, body: runBody({ state: 'running', outcome: undefined, handoff: undefined }) });
      expect((await cancelRun(deps, { runId: RUN })).state).toBe('running');
      // The run wrote a `partial` report in the grace period; the runner pushed the record and the commits the
      // run's `commit` node instances made before the stop.
      const sha = await fx.pushRunRecord(RUN, record({ outcome: 'partial', stopSignal: 'cancel' }), { 'ws/app/pages/step-1.md': '# closed step\n' });
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'partial', stopSignal: 'cancel', resultSha: sha }) });
      const read = await getRun(deps, { runId: RUN });
      expect(read).toMatchObject({ state: 'finished', outcome: 'partial', stopSignal: 'cancel' });
      expect(read.shadow).toEqual({ id: `${RUN}/work`, visible: true, accepted: false });
      // A cancel after the end returns the Remote Run unchanged.
      expect(await cancelRun(deps, { runId: RUN })).toMatchObject({ state: 'finished', outcome: 'partial', stopSignal: 'cancel' });
    });

    it('[ac:ac-get-run-remote-runu-projektu-bez-korz] get_run of a Remote Run of a project without a `pages` root that left `resultSha` reports the shadow `<runId>/work` — the project\'s type plays no part', async () => {
      register();
      // A Codebase project of the repository: no `pages` root, only its code root `sources` (flag `release`).
      const code = path.join(fx.home, 'code');
      write(code, 'src/index.ts', 'export const a = 1;\n');
      await fx.pushAll('code project');
      const codeGit = new GitService(code, [], undefined, null, null, { sourceRootDirs: [code], hasPages: false });
      const sha = await fx.pushRunRecord(
        RUN,
        record({ task: { ...TASK, projectId: 'code', workflow: 'brief-implementation', artifact: { kind: 'brief', projectId: 'code', path: 'b1.md' } } }),
        { 'ws/code/src/index.ts': 'export const a = 2;\n' },
      );
      stub.reply = () => ({
        status: 200,
        body: runBody({
          resultSha: sha,
          task: { ...TASK, projectId: 'code', workflow: 'brief-implementation', artifact: { kind: 'brief', projectId: 'code', path: 'b1.md' } },
        }),
      });
      const result = await getRun({ ...deps, git: codeGit }, { runId: RUN });
      expect(result.shadow).toEqual({ id: `${RUN}/work`, visible: true, accepted: false });
    });

    it('[ac:ac-cancel-run-remote-runu-na-hoscie-o-st] cancel_run of a Remote Run on a host of status `protocol-mismatch` ends with RUN_HOST_PROTOCOL_MISMATCH — the host is not asked', async () => {
      register();
      fx.hosts[0]!.status = 'protocol-mismatch';
      const err = await refusal(cancelRun(deps, { runId: RUN }));
      expect(err.code).toBe('RUN_HOST_PROTOCOL_MISMATCH');
      expect(err.message).toContain('protocol-mismatch');
      expect(stub.requests).toHaveLength(0);
    });
  });

  describe('the shared response mapping (veec5qxa)', () => {
    it('[ac:ac-nieznany-code-bledu-runnera-konczy-si] an unknown runner error code ends get_run and cancel_run with RUN_HOST_ERROR (and `internal` too)', async () => {
      register();
      stub.reply = () => apiError(418, 'brand_new_code');
      expect((await refusal(getRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_ERROR');
      expect((await refusal(cancelRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_ERROR');
      stub.reply = () => apiError(500, 'internal');
      expect((await refusal(getRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_ERROR');
    });

    it('[ac:ac-odpowiedz-401-runnera-konczy-sie-run] a 401 unauthenticated ends get_run and cancel_run with RUN_HOST_UNAUTHENTICATED', async () => {
      register();
      stub.reply = () => apiError(401, 'unauthenticated');
      expect((await refusal(getRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_UNAUTHENTICATED');
      expect((await refusal(cancelRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_UNAUTHENTICATED');
    });

    it('[entity:get-run] no connection is RUN_HOST_UNREACHABLE; no host record with the registered hostId is RUN_HOST_NOT_FOUND', async () => {
      register();
      fx.hosts[0]!.url = await deadUrl();
      expect((await refusal(getRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_UNREACHABLE');
      expect((await refusal(cancelRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_UNREACHABLE');
      fx.hosts[0]!.hostId = 'h_other';
      expect((await refusal(getRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_NOT_FOUND');
      expect((await refusal(cancelRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_NOT_FOUND');
    });
  });

  describe('the path to the record in git (g9939pj0)', () => {
    it('[ac:ac-get-run-przy-run-not-found-z-rekordem] get_run after run_not_found answers from the record left in git', async () => {
      register();
      await fx.pushRunRecord(RUN, record(), { 'ws/app/pages/run.md': '# by the Run\n' });
      stub.reply = () => apiError(404, 'run_not_found');
      const result = await getRun(deps, { runId: RUN });
      expect(result).toMatchObject({
        runId: RUN,
        source: 'record',
        state: 'finished',
        outcome: 'partial',
        handoff: { summary: 'Did 4 of 6.', decisions: [], conflicts: ['c1'], commits: [] },
        resultRef: `refs/runs/${RUN}/work`,
      });
      expect(result.shadow).toEqual({ id: `${RUN}/work`, visible: true, accepted: false });
    });

    it('[ac:ac-get-run-przy-run-not-found-bez-rekord] get_run after run_not_found without a record refuses RUN_UNTRACEABLE, saying a missing record does not mean the Run never was', async () => {
      register();
      stub.reply = () => apiError(404, 'run_not_found');
      const err = await refusal(getRun(deps, { runId: RUN }));
      expect(err.code).toBe('RUN_UNTRACEABLE');
      expect(err.message).toBe(RUN_UNTRACEABLE_MESSAGE);
    });

    it('[ac:ac-get-run-przy-404-not-found-z-rekordem] get_run after 404 not_found (a host without runs) answers from the record left in git', async () => {
      register();
      await fx.pushRunRecord(RUN, record({ outcome: 'done', handoff: undefined }));
      stub.reply = () => apiError(404, 'not_found');
      const result = await getRun(deps, { runId: RUN });
      expect(result).toMatchObject({ source: 'record', state: 'finished', outcome: 'done' });
    });

    it('[ac:ac-get-run-przy-404-not-found-bez-rekord] get_run after 404 not_found without a record refuses RUN_HOST_WITHOUT_RUNS', async () => {
      register();
      stub.reply = () => apiError(404, 'not_found');
      const err = await refusal(getRun(deps, { runId: RUN }));
      expect(err.code).toBe('RUN_HOST_WITHOUT_RUNS');
      expect(err.message).toBe(RUN_HOST_WITHOUT_RUNS_MESSAGE);
    });

    it('[ac:ac-get-run-bez-wpisu-rejestru-i-bez-reko] get_run without a registry row and without a record refuses RUN_UNKNOWN, asking no host', async () => {
      const err = await refusal(getRun(deps, { runId: RUN }));
      expect(err.code).toBe('RUN_UNKNOWN');
      expect(err.message).toBe(RUN_UNKNOWN_MESSAGE);
      expect(stub.requests).toHaveLength(0);
    });

    it('[entity:get-run] without a registry row but with a record, get_run answers from it and restores the row from the record\'s hostId', async () => {
      await fx.pushRunRecord(RUN, record());
      const result = await getRun(deps, { runId: RUN });
      expect(result.source).toBe('record');
      expect(stub.requests).toHaveLength(0);
      expect(fx.rows()).toEqual([{ run_id: RUN, host_id: 'h_from_record' }]);
    });

    it('[entity:get-run] after the acceptance, with the result ref gone, the record is read from HEAD and the shadow is reported accepted', async () => {
      register();
      await fx.pushRunRecord(RUN, record({ outcome: 'done', handoff: undefined }), { 'ws/app/pages/run.md': '# by the Run\n' });
      await fx.acceptShadow(RUN);
      // Retention on the host: the ref is gone from the remote, and `fetch()` prunes it locally.
      const { execFileSync } = await import('node:child_process');
      execFileSync('git', ['push', 'origin', '--delete', `refs/runs/${RUN}/work`], { cwd: fx.repo, stdio: 'ignore' });
      stub.reply = () => apiError(404, 'run_not_found');
      const result = await getRun(deps, { runId: RUN });
      expect(result).toMatchObject({ source: 'record', outcome: 'done', shadow: { id: `${RUN}/work`, visible: false, accepted: true }, hint: PLAN_HINT });
    });

    it('[ac:ac-cancel-run-przy-run-not-found-z-rekor] cancel_run after run_not_found answers from the record: the Run is finished and stays unchanged; the row is kept', async () => {
      register();
      await fx.pushRunRecord(RUN, record());
      stub.reply = () => apiError(404, 'run_not_found');
      const result = await cancelRun(deps, { runId: RUN });
      expect(result).toEqual({
        runId: RUN,
        source: 'record',
        state: 'finished',
        outcome: 'partial',
        handoff: { summary: 'Did 4 of 6.', decisions: [], conflicts: ['c1'], commits: [] },
        resultRef: `refs/runs/${RUN}/work`,
      });
      expect(fx.rows()).toEqual([{ run_id: RUN, host_id: HOST_ID }]);
    });

    it('[ac:ac-cancel-run-przy-run-not-found-bez-rek] cancel_run after run_not_found without a record refuses RUN_UNTRACEABLE', async () => {
      register();
      stub.reply = () => apiError(404, 'run_not_found');
      const err = await refusal(cancelRun(deps, { runId: RUN }));
      expect(err.code).toBe('RUN_UNTRACEABLE');
      expect(err.message).toBe(RUN_UNTRACEABLE_MESSAGE);
    });

    it('[ac:ac-cancel-run-przy-404-not-found-bez-rek] cancel_run after 404 not_found without a record refuses RUN_HOST_WITHOUT_RUNS', async () => {
      register();
      stub.reply = () => apiError(404, 'not_found');
      expect((await refusal(cancelRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_WITHOUT_RUNS');
    });

    it('[entity:cancel-run] cancel_run without a registry row: from the record (row restored), else RUN_UNKNOWN', async () => {
      expect((await refusal(cancelRun(deps, { runId: RUN }))).code).toBe('RUN_UNKNOWN');
      await fx.pushRunRecord(RUN, record());
      expect((await cancelRun(deps, { runId: RUN })).source).toBe('record');
      expect(fx.rows()).toEqual([{ run_id: RUN, host_id: 'h_from_record' }]);
      expect(stub.requests).toHaveLength(0);
    });

    it('[ac:ac-odpowiedz-z-rekordu-bez-handoffu-poda] an answer from a record without a handoff gives the record\'s outcome and reason (get_run and cancel_run)', async () => {
      register();
      await fx.pushRunRecord(RUN, record({ outcome: 'failed', reason: 'no-handoff', handoff: undefined }));
      stub.reply = () => apiError(404, 'run_not_found');
      const read = await getRun(deps, { runId: RUN });
      expect(read).toMatchObject({ source: 'record', outcome: 'failed', reason: 'no-handoff' });
      expect(read).not.toHaveProperty('handoff');
      const cancelled = await cancelRun(deps, { runId: RUN });
      // 2.1.109 (`361n2mqb`): `no-handoff` is a reason of the table, so the master's hint goes with it.
      expect(cancelled).toEqual({
        runId: RUN,
        source: 'record',
        state: 'finished',
        outcome: 'failed',
        reason: 'no-handoff',
        reasonHint: RUN_REASON_HINTS['no-handoff'],
        resultRef: `refs/runs/${RUN}/work`,
      });
    });

    it('[entity:get-run] git unavailable on the record path refuses GIT_UNAVAILABLE rather than claiming the Run is unknown', async () => {
      // M28: git is unavailable when no repository is detected (`probeRepo()` gives null);
      // the legacy `git.enabled` is no gate.
      const base = fx.readDeps();
      const noRepo: RunReadDeps = {
        ...base,
        git: {
          probeRepo: async () => null,
          fetch: () => base.git.fetch(),
          workspaceHomePath: (h) => base.git.workspaceHomePath(h),
          showFile: (s, a, r) => base.git.showFile(s, a, r),
          isAncestorOfHead: (s) => base.git.isAncestorOfHead(s),
          listShadows: () => base.git.listShadows(),
          resolveShadow: (id) => base.git.resolveShadow(id),
        },
      };
      expect((await refusal(getRun(noRepo, { runId: RUN }))).code).toBe('GIT_UNAVAILABLE');
      expect((await refusal(cancelRun(noRepo, { runId: RUN }))).code).toBe('GIT_UNAVAILABLE');
    });
  });
  describe('continuation Runs (2.1.68: resultSha, parentRunId, supersededBy, parent reasons)', () => {
    const PARENT = '01jparent0000000000000000p';
    const CHILD = '01jchild00000000000000000c';

    it('[ac:ac-get-run-runu-z-resultsha-podaje-resul] get_run of a Run with resultSha gives resultSha, verbatim; without it the field is absent', async () => {
      register();
      const sha = await fx.pushRunRecord(RUN, record(), { 'ws/app/pages/run.md': '# by the Run\n' });
      stub.reply = () => ({ status: 200, body: runBody({ resultSha: sha }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.resultSha).toBe(sha);
      expect(result.shadow?.id).toBe(`${RUN}/work`);

      forget();
      stub.reply = () => ({ status: 200, body: runBody({ state: 'running', outcome: undefined, handoff: undefined }) });
      expect(await getRun(deps, { runId: RUN })).not.toHaveProperty('resultSha');
    });

    it('[ac:ac-get-run-runu-kontynuacji-podaje-paren] get_run of a continuation Run gives parentRunId — from the host and from the record — and a row restored from the record keeps the parent', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ state: 'queued', outcome: undefined, handoff: undefined, parentRunId: PARENT }) });
      const fromHost = await getRun(deps, { runId: RUN });
      expect(fromHost.parentRunId).toBe(PARENT);
      expect(fromHost.source).toBe('host');

      // A Run without a parent has no parentRunId.
      stub.reply = () => ({ status: 200, body: runBody({ state: 'queued', outcome: undefined, handoff: undefined }) });
      expect(await getRun(deps, { runId: RUN })).not.toHaveProperty('parentRunId');

      // From the record, with no registry row: the answer and the restored row carry the parent.
      fx.registry.delete(RUN);
      await fx.pushRunRecord(RUN, record({ parentRunId: PARENT }), { 'ws/app/pages/run.md': '# by the Run\n' });
      const fromRecord = await getRun(deps, { runId: RUN });
      expect(fromRecord).toMatchObject({ source: 'record', parentRunId: PARENT });
      expect(fx.registry.get(RUN)).toMatchObject({ hostId: 'h_from_record', parentRunId: PARENT });
    });

    it('[ac:ac-get-run-runu-ktorego-cien-ma-dziecko] get_run of a Run whose shadow has a child gives supersededBy with the child\'s runId — and no plan hint', async () => {
      fx.registry.insert({ runId: PARENT, hostId: HOST_ID });
      const parentSha = await fx.pushRunRecord(
        PARENT,
        record({ runId: PARENT, outcome: 'done', resultRef: `refs/runs/${PARENT}/work` }),
        { 'ws/app/pages/parent.md': '# by the parent\n' },
      );
      const childSha = await fx.pushRunRecord(
        CHILD,
        record({ runId: CHILD, parentRunId: PARENT, resultRef: `refs/runs/${CHILD}/work` }),
        { 'ws/app/pages/child.md': '# by the child\n' },
        { base: PARENT },
      );
      stub.reply = () => ({
        status: 200,
        body: runBody({ runId: PARENT, outcome: 'done', resultSha: parentSha, resultRef: `refs/runs/${PARENT}/work` }),
      });
      const result = await getRun(deps, { runId: PARENT });
      expect(result.shadow).toEqual({
        id: `${PARENT}/work`,
        visible: true,
        accepted: false,
        supersededBy: [CHILD],
      });
      expect(result.hint).toBeNull();

      // The child — the end of the chain — is not superseded.
      fx.registry.insert({ runId: CHILD, hostId: HOST_ID, parentRunId: PARENT });
      stub.reply = () => ({ status: 200, body: runBody({ runId: CHILD, parentRunId: PARENT, resultSha: childSha, resultRef: `refs/runs/${CHILD}/work` }) });
      const child = await getRun(deps, { runId: CHILD });
      expect(child.parentRunId).toBe(PARENT);
      expect(child.shadow).toEqual({ id: `${CHILD}/work`, visible: true, accepted: false });
    });

    it('[ac:ac-odczyt-runu-zakonczonego-powodem-pare] reading a Run finished with `parent-not-found` gives the reason verbatim together with the hint', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'parent-not-found', handoff: undefined, parentRunId: PARENT }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.outcome).toBe('failed');
      // Verbatim: the runner's value, not rewritten and not dropped as unknown.
      expect(result.reason).toBe('parent-not-found');
      // And the master's hint next to it: a new Run from the upstream, or a continuation of another Run of the chain.
      expect(result.reasonHint).toBe(RUN_REASON_HINTS['parent-not-found']);
      expect(result.reasonHint).toMatch(/new Run from the upstream/);
      expect(result.reasonHint).toMatch(/another Run of the chain/);
    });

    it('[entity:get-run] the other parent reasons go verbatim with their hints: parent-mismatch (again, with a new runId) and parent-recipe-modified (a new Run from the upstream)', async () => {
      register();
      for (const reason of ['parent-mismatch', 'parent-recipe-modified']) {
        forget();
        stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason, handoff: undefined }) });
        const result = await getRun(deps, { runId: RUN });
        expect(result.reason).toBe(reason);
        expect(result.reasonHint).toBe(RUN_REASON_HINTS[reason]);
      }
      expect(RUN_REASON_HINTS['parent-mismatch']).toMatch(/new runId/);
      expect(RUN_REASON_HINTS['parent-recipe-modified']).toMatch(/new Run from the upstream/);
    });

    it('[entity:get-run] 2.1.116 (`361n2mqb`): `no-handoff`, `handoff-invalid` and `reserved-subject` go verbatim with the master\'s hint — `run-workflow` writes the result file', async () => {
      register();
      for (const reason of ['no-handoff', 'handoff-invalid', 'reserved-subject']) {
        forget();
        stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason, handoff: undefined }) });
        const result = await getRun(deps, { runId: RUN });
        expect(result.reason).toBe(reason);
        expect(result.reasonHint).toBe(RUN_REASON_HINTS[reason]);
      }
      expect(RUN_REASON_HINTS['no-handoff']).toMatch(/run-workflow/);
      expect(RUN_REASON_HINTS['no-handoff']).toMatch(/log with the host's operator/);
      expect(RUN_REASON_HINTS['no-handoff']).toMatch(/c4sVersion/);
      expect(RUN_REASON_HINTS['handoff-invalid']).toMatch(/handoff format/);
      expect(RUN_REASON_HINTS['handoff-invalid']).toMatch(/model secret/);
      expect(RUN_REASON_HINTS['handoff-invalid']).toMatch(/c4sVersion/);
      expect(RUN_REASON_HINTS['reserved-subject']).toMatch(/process that made the commit/);
    });

    it('[ac:ac-get-run-z-powodem-reserved-subject-ni] get_run with `reserved-subject` carries in `reasonHint` the hint to check the recipe\'s `c4sVersion` before ordering again', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'reserved-subject', handoff: undefined }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result.reason).toBe('reserved-subject');
      expect(result.reasonHint).toMatch(/c4sVersion/);
      expect(result.reasonHint).toMatch(/before ordering it again/);
      expect(result.reasonHint).not.toMatch(/agent definition/);
    });
  });

  describe('2.1.116 — the row restored from the Remote Run record: workflow and artifact from the `task` of its own record, no thread (M55 `j8svkkoq`)', () => {
    const PARENT = '01jparent0000000000000000p';

    /** No registry row, the record on the remote: get_run restores the row. */
    const restore = async (over: Record<string, unknown>) => {
      await fx.pushRunRecord(RUN, record(over), { 'ws/app/pages/run.md': '# by the Run\n' });
      const result = await getRun(deps, { runId: RUN });
      expect(result.source).toBe('record');
      return fx.fullRow(RUN);
    };

    /** As {@link restore}, for a record whose task get_run cannot read: the row is restored, the answer refused. */
    const restoreUnreadable = async (over: Record<string, unknown>) => {
      await fx.pushRunRecord(RUN, record(over), { 'ws/app/pages/run.md': '# by the Run\n' });
      const err = await refusal(getRun(deps, { runId: RUN }));
      expect(err.code).toBe('RUN_RECORD_UNREADABLE');
      expect(err.message).toBe(RUN_RECORD_UNREADABLE_MESSAGE);
      return fx.fullRow(RUN);
    };

    const EMPTY_TASK_COLUMNS = {
      project_id: null,
      workflow: null,
      artifact_kind: null,
      artifact_project_id: null,
      artifact_path: null,
      resume_id: null,
      task_version: null,
    };

    it('[ac:ac-wiersz-rejestru-odtworzony-z-rekordu-6] the restored row carries the workflow and the artifact from the `task` of the Remote Run\'s own record — also for a continuation, never the parent\'s', async () => {
      await fx.pushRunRecord(
        PARENT,
        record({
          runId: PARENT,
          task: { version: 1, projectId: 'parent-proj', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'parent-proj', path: 'parent.md' } },
          resultRef: `refs/runs/${PARENT}/work`,
        }),
      );
      const row = await restore({
        parentRunId: PARENT,
        task: { version: 1, projectId: 'code', workflow: 'brief-implementation', artifact: { kind: 'brief', projectId: 'spec', path: 'b1.md' }, resumeId: 'wr_01' },
      });
      expect(row).toEqual({
        run_id: RUN,
        host_id: 'h_from_record',
        parent_run_id: PARENT,
        thread_id: null,
        thread_project_id: null,
        project_id: 'code',
        workflow: 'brief-implementation',
        artifact_kind: 'brief',
        artifact_project_id: 'spec',
        artifact_path: 'b1.md',
        resume_id: 'wr_01',
        task_version: 1,
      });
    });

    it('[ac:ac-wiersz-rejestru-odtworzony-z-rekordu-2] the restored row points at no thread', async () => {
      const row = await restore({});
      expect(row).toMatchObject({ thread_id: null, thread_project_id: null });
    });

    it('[entity:remote-run] a missing or wrongly typed field of a readable task is an empty column on its own (never \'\')', async () => {
      const row = await restore({ task: { version: 1, projectId: 'app', workflow: 7, artifact: { kind: 'plan', projectId: '', path: 'p1.md' } } });
      expect(row).toMatchObject({ project_id: 'app', workflow: null, artifact_kind: 'plan', artifact_project_id: null, artifact_path: 'p1.md', resume_id: null, task_version: 1 });
    });

    it('[ac:ac-rekord-remote-runu-bez-task-odtwarza] a record without `task` restores the row with empty workflow and artifact columns, whatever get_run refuses', async () => {
      const row = await restoreUnreadable({ task: undefined });
      expect(row).toEqual({ run_id: RUN, host_id: 'h_from_record', parent_run_id: null, thread_id: null, thread_project_id: null, ...EMPTY_TASK_COLUMNS });
    });

    it('[ac:ac-get-run-remote-runu-ktorego-rekord-ni] get_run of a Remote Run whose record carries no `task` ends with RUN_RECORD_UNREADABLE — also when the record carries the old `input`', async () => {
      const row = await restoreUnreadable({ task: undefined, input: { kind: 'plan', projectId: 'app', path: 'p1.md' } });
      expect(row).toMatchObject(EMPTY_TASK_COLUMNS);
    });

    it('[entity:get-run] a `task` the master cannot read (not an object, an unknown version) is the same as no task: empty columns and RUN_RECORD_UNREADABLE', async () => {
      expect(await restoreUnreadable({ task: 'plan-execution p1.md' })).toMatchObject(EMPTY_TASK_COLUMNS);
    });

    it('[entity:cancel-run] cancel_run from a record without `task` answers from the record and restores the row with empty columns — no refusal', async () => {
      await fx.pushRunRecord(RUN, record({ task: undefined }));
      expect(await cancelRun(deps, { runId: RUN })).toMatchObject({ source: 'record', state: 'finished' });
      expect(fx.fullRow(RUN)).toMatchObject({ host_id: 'h_from_record', ...EMPTY_TASK_COLUMNS });
    });

    it('[entity:remote-run] readRemoteRunTask: the one reading rule — null for no task, a non-object or an unknown version; each field on its own otherwise', () => {
      expect(readRemoteRunTask(TASK)).toEqual({
        projectId: 'app',
        workflow: 'plan-execution',
        artifactKind: 'plan',
        artifactProjectId: 'app',
        artifactPath: 'p1.md',
        resumeId: null,
        taskVersion: 1,
      });
      for (const unreadable of [undefined, null, 'x', ['plan'], { ...TASK, version: 2 }, { ...TASK, version: '1' }]) {
        expect(readRemoteRunTask(unreadable), JSON.stringify(unreadable)).toBeNull();
      }
      expect(readRemoteRunTask({ projectId: 'app', artifact: 'p1.md' })).toEqual({
        projectId: 'app',
        workflow: null,
        artifactKind: null,
        artifactProjectId: null,
        artifactPath: null,
        resumeId: null,
        taskVersion: null,
      });
    });

    it('[entity:get-run] the plan hint goes only for an artifact of kind `plan` in the task', async () => {
      const brief = { version: 1, projectId: 'app', workflow: 'brief-implementation', artifact: { kind: 'brief', projectId: 'spec', path: 'b1.md' } };
      await fx.pushRunRecord(RUN, record({ outcome: 'done', task: brief }), { 'ws/app/pages/run.md': '# by the Run\n' });
      await fx.acceptShadow(RUN);
      const result = await getRun(deps, { runId: RUN });
      expect(result).toMatchObject({ source: 'record', outcome: 'done', shadow: { accepted: true } });
      expect(result.hint).toBeNull();
    });
  });

  describe('the stored final state (2.1.158, M55 1da8v4m7, remote_run_outcome)', () => {
    const FORGOTTEN_SHA = 'f'.repeat(40);

    it('[ac:ac-wiersz-remote-run-outcome-nie-zmienia] the first `finished` read stores the state once; a later read answers from it, asks no host and never changes the row', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody() });
      await getRun(deps, { runId: RUN });
      const first = fx.registry.getOutcome(RUN);
      expect(first).toMatchObject({
        runId: RUN,
        state: 'finished',
        outcome: 'done',
        reason: null,
        stopSignal: null,
        resultSha: null,
        startedAt: '2026-10-30T10:00:02Z',
        finishedAt: '2026-10-30T10:41:05Z',
        deadline: '2026-10-30T11:30:02Z',
        source: 'host',
      });
      expect(JSON.parse(first!.handoff!)).toEqual({ summary: 'Done.', decisions: ['d1'], conflicts: [], commits: ['abc'] });

      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed', reason: 'agent-failed' }) });
      const again = await getRun(deps, { runId: RUN });
      expect(again).toMatchObject({ source: 'host', state: 'finished', outcome: 'done' });
      expect(again).not.toHaveProperty('reason');
      expect(stub.requests).toHaveLength(1);
      expect(fx.registry.getOutcome(RUN)).toEqual(first);
      // INSERT never overwrites an existing row.
      expect(fx.registry.insertOutcome({ runId: RUN, state: 'finished', outcome: 'failed', source: 'record' })).toBe(false);
      expect(fx.registry.getOutcome(RUN)).toEqual(first);
    });

    it('[entity:remote-run-outcome] a non-final state is not stored; a row is never written without a registry row', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ state: 'running', outcome: undefined, handoff: undefined }) });
      await getRun(deps, { runId: RUN });
      expect(fx.registry.getOutcome(RUN)).toBeNull();
      const OTHER = '01jb3k9x7q2m4n5p6r8s0t1v2x';
      expect(fx.registry.insertOutcome({ runId: OTHER, state: 'finished', source: 'host' })).toBe(false);
      expect(fx.registry.getOutcome(OTHER)).toBeNull();
    });

    it('[ac:ac-get-run-zwraca-zapamietany-stan-remot] get_run gives the stored state of a Remote Run the host and git no longer know; its shadow is a missing ref', async () => {
      register();
      fx.registry.insertOutcome({ runId: RUN, state: 'finished', outcome: 'done', resultSha: FORGOTTEN_SHA, source: 'host' });
      stub.reply = () => apiError(404, 'run_not_found');
      const result = await getRun(deps, { runId: RUN });
      expect(result).toMatchObject({ runId: RUN, source: 'host', state: 'finished', outcome: 'done', resultSha: FORGOTTEN_SHA });
      expect(result.shadow).toEqual({ id: `${RUN}/work`, visible: false, accepted: false, refMissing: true });
      expect(stub.requests).toHaveLength(0);
    });

    it('[entity:get-run] get_run keeps the blocking fetch() before reading the shadow, even from the stored state', async () => {
      register();
      const sha = await fx.pushRunRecord(RUN, record(), { 'ws/app/pages/run.md': '# by the Run\n' });
      fx.registry.insertOutcome({ runId: RUN, state: 'finished', outcome: 'done', resultSha: sha, source: 'host' });
      const fetchSpy = vi.spyOn(fx.git, 'fetch');
      const result = await getRun(deps, { runId: RUN });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(result.shadow).toEqual({ id: `${RUN}/work`, visible: true, accepted: false });
      expect(stub.requests).toHaveLength(0);
    });

    it('[entity:get-run] a record found on the record path also stores the state, with source `record`', async () => {
      register();
      await fx.pushRunRecord(RUN, record(), { 'ws/app/pages/run.md': '# by the Run\n' });
      stub.reply = () => apiError(404, 'run_not_found');
      await getRun(deps, { runId: RUN });
      expect(fx.registry.getOutcome(RUN)).toMatchObject({ state: 'finished', outcome: 'partial', source: 'record', deadline: null });
      const again = await getRun(deps, { runId: RUN });
      expect(again).toMatchObject({ source: 'record', outcome: 'partial' });
      expect(again.shadow).toEqual({ id: `${RUN}/work`, visible: true, accepted: false });
      expect(stub.requests).toHaveLength(1);
    });

    it('[entity:remote-run-outcome] a refused read stores nothing (RUN_RECORD_UNREADABLE on a record without a readable task)', async () => {
      register();
      await fx.pushRunRecord(RUN, record({ task: undefined }));
      stub.reply = () => apiError(404, 'run_not_found');
      expect((await refusal(getRun(deps, { runId: RUN }))).code).toBe('RUN_RECORD_UNREADABLE');
      expect(fx.registry.getOutcome(RUN)).toBeNull();
    });

    it('[ac:ac-po-usunieciu-wiersza-remote-run-outco] an unreadable stored row is deleted and the read goes to the source as if nothing were stored', async () => {
      register();
      fx.registry.insertOutcome({ runId: RUN, state: 'finished', outcome: 'failed', handoff: '{not json', source: 'host' });
      stub.reply = () => ({ status: 200, body: runBody() });
      const result = await getRun(deps, { runId: RUN });
      expect(result).toMatchObject({ source: 'host', outcome: 'done' });
      expect(stub.requests).toHaveLength(1);
      // The read that went to the source stored its answer afresh.
      expect(fx.registry.getOutcome(RUN)).toMatchObject({ outcome: 'done', source: 'host' });
      fx.registry.deleteOutcome(RUN);
      expect(await getRun(deps, { runId: RUN })).toMatchObject({ source: 'host', state: 'finished', outcome: 'done' });
    });

    it('[ac:ac-get-run-przy-run-not-found-bez-rekord] without a stored state, run_not_found without a record refuses RUN_UNTRACEABLE with the 2.1.158 wording', async () => {
      register();
      stub.reply = () => apiError(404, 'run_not_found');
      const err = await refusal(getRun(deps, { runId: RUN }));
      expect(err.code).toBe('RUN_UNTRACEABLE');
      expect(err.message).toContain('a master nie zapamiętał jego stanu końcowego');
    });

    it('[ac:ac-get-run-przy-404-not-found-bez-rekord] without a stored state, 404 not_found without a record refuses RUN_HOST_WITHOUT_RUNS; with one it answers from it', async () => {
      register();
      stub.reply = () => apiError(404, 'not_found');
      expect((await refusal(getRun(deps, { runId: RUN }))).code).toBe('RUN_HOST_WITHOUT_RUNS');
      fx.registry.insertOutcome({ runId: RUN, state: 'finished', outcome: 'cancelled', stopSignal: 'cancel', source: 'host' });
      expect(await getRun(deps, { runId: RUN })).toMatchObject({ source: 'host', outcome: 'cancelled', stopSignal: 'cancel', shadow: null });
    });
  });

  describe('the stored stages mirror (2.2.30, M55 1da8v4m7, remote_run_outcome progress / progress_at)', () => {
    const PROGRESS = { workflowProject: 'plan-execution', id: 'r1', releaseSha: 'a'.repeat(40), overview: { nodes: [{ id: 'build' }] } };
    const PROGRESS_AT = '2026-10-30T10:40:00Z';

    it('[entity:remote-run-outcome] the host answer\'s progress and progressAt are stored verbatim with the final state; get_run carries no stage fields', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ progress: PROGRESS, progressAt: PROGRESS_AT }) });
      const result = await getRun(deps, { runId: RUN });
      const row = fx.registry.getOutcome(RUN);
      expect(row).toMatchObject({ state: 'finished', source: 'host', progress: JSON.stringify(PROGRESS), progressAt: PROGRESS_AT });
      expect(result).not.toHaveProperty('progress');
      expect(result).not.toHaveProperty('progressAt');
      expect(result).not.toHaveProperty('stages');
      expect(result).not.toHaveProperty('stagesStatus');
      const stored = readStoredOutcome(deps, RUN);
      expect(stored).toMatchObject({ state: 'finished', progress: JSON.stringify(PROGRESS), progressAt: PROGRESS_AT });
      expect(mirrorSource({ stored: stored! })).toEqual({ progress: JSON.stringify(PROGRESS), progressAt: PROGRESS_AT, state: 'finished' });
      // A later read answers from the row, without asking the host.
      await getRun(deps, { runId: RUN });
      expect(stub.requests).toHaveLength(1);
    });

    it('[entity:remote-run-outcome] a progress the host sends as a string is stored as that raw text', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ progress: '{"raw": true}', progressAt: PROGRESS_AT }) });
      await getRun(deps, { runId: RUN });
      expect(fx.registry.getOutcome(RUN)).toMatchObject({ progress: '{"raw": true}', progressAt: PROGRESS_AT });
    });

    it('[entity:remote-run-outcome] a host answer without progress stores NULL in both columns, never an empty string', async () => {
      register();
      stub.reply = () => ({ status: 200, body: runBody({ progressAt: PROGRESS_AT }) });
      await getRun(deps, { runId: RUN });
      expect(fx.registry.getOutcome(RUN)).toMatchObject({ progress: null, progressAt: null });
    });

    it('[entity:remote-run-outcome] a state taken from the git record stores NULL in progress and progress_at', async () => {
      register();
      await fx.pushRunRecord(RUN, record({ progress: PROGRESS, progressAt: PROGRESS_AT }), { 'ws/app/pages/run.md': '# by the Run\n' });
      stub.reply = () => apiError(404, 'run_not_found');
      await getRun(deps, { runId: RUN });
      expect(fx.registry.getOutcome(RUN)).toMatchObject({ source: 'record', progress: null, progressAt: null });
      expect(mirrorSource({ stored: readStoredOutcome(deps, RUN)! })).toEqual({ progress: null, progressAt: null, state: 'finished' });
    });

    it('[entity:remote-run-outcome] a stored row with garbage progress still reads: no delete, no re-fetch, the text kept', async () => {
      register();
      fx.registry.insertOutcome({ runId: RUN, state: 'finished', outcome: 'done', source: 'host', progress: '{not json', progressAt: PROGRESS_AT });
      stub.reply = () => ({ status: 200, body: runBody({ outcome: 'failed' }) });
      const result = await getRun(deps, { runId: RUN });
      expect(result).toMatchObject({ source: 'host', state: 'finished', outcome: 'done' });
      expect(stub.requests).toHaveLength(0);
      expect(fx.registry.getOutcome(RUN)).toMatchObject({ outcome: 'done', progress: '{not json', progressAt: PROGRESS_AT });
      expect(readStoredOutcome(deps, RUN)).toMatchObject({ progress: '{not json', progressAt: PROGRESS_AT });
    });

    it('[entity:remote-run-outcome] rows written before the progress columns (NULL) read fine', async () => {
      register();
      fx.registry.insertOutcome({ runId: RUN, state: 'finished', outcome: 'done', source: 'host' });
      expect(fx.registry.getOutcome(RUN)).toMatchObject({ progress: null, progressAt: null });
      expect(readStoredOutcome(deps, RUN)).toMatchObject({ state: 'finished', progress: null, progressAt: null });
      expect(await getRun(deps, { runId: RUN })).toMatchObject({ source: 'host', outcome: 'done' });
      expect(fx.registry.getOutcome(RUN)).not.toBeNull();
    });

    it('[entity:remote-run-outcome] the mirror source of a non-terminal host answer is its progress, progressAt and state', () => {
      expect(mirrorSource({ body: runBody({ state: 'running', progress: PROGRESS, progressAt: PROGRESS_AT }) })).toEqual({
        progress: PROGRESS,
        progressAt: PROGRESS_AT,
        state: 'running',
      });
      expect(mirrorSource({ body: runBody({ state: 'running' }) })).toEqual({ progress: null, progressAt: null, state: 'running' });
    });
  });
});
