/**
 * 2.1.113 — M66 (Workflow Runs): the run file (`vhzwphy5`, code-snippet
 * `plik-przebiegu-workflow`) and the derived run state (`wkck84tf`, diagram
 * `maszyna-stanow-przebiegu-workflow`). 2.1.129 (M66 `j50xaclv`): the code
 * registry of declarations is gone — the registry is the Workflow projects of
 * the workspace (`./workflow-list.test.ts`).
 */
import { describe, expect, it, beforeEach } from 'vitest';
import {
  WorkflowRunFileError,
  WorkflowRunUnsupportedError,
  containerIterationOf,
  durableLayer,
  newWorkflowRunFile,
  parseWorkflowRunFile,
  restartCursorIteration,
  serializeWorkflowRunFile,
  workflowRunIdOfPath,
  workflowRunRelPath,
} from './run-file.js';
import {
  clearHeadInDequeue,
  handOverLoopLock,
  headInDequeueOf,
  isRepositoryBusy,
  loopLockHolder,
  markHeadInDequeue,
  releaseLoopLock,
  resetLoopLocksForTests,
  resumeTransition,
  tryTakeLoopLock,
  tryTakeLoopLockForHead,
  workflowRunState,
  type RunQueueReader,
} from './run-state.js';
import type { WorkflowRunQueueEntry } from './run-queue.js';
import { nextWorkflowRunId } from './start.js';
import { WORKFLOW_NODE_TYPES, workflowRunFileFields } from './node-types.js';

describe('run file (M66 vhzwphy5)', () => {
  const baseArgs = () => ({
    id: 'plan-a',
    workflowProject: 'demo-flow',
    source: { release: '1.0.0', releaseSha: 'marker' },
    input: { kind: 'plan', projectId: 'app-spec', path: 'plan-a.md' },
    createdBy: 'user',
    baseSha: 'abc',
    now: new Date('2026-12-02T10:00:00Z'),
  });
  const base = () =>
    newWorkflowRunFile({
      id: 'plan-a',
      workflowProject: 'demo-flow',
      source: { release: '1.0.0', releaseSha: 'marker' },
      input: { kind: 'plan', projectId: 'app-spec', path: 'plan-a.md' },
      createdBy: 'user',
      baseSha: 'abc',
      settings: { 'demo.maxRounds': 3 },
      now: new Date('2026-12-02T10:00:00Z'),
    });

  it('lives at `<id>.json` and refuses an id that would leave the root', () => {
    expect(workflowRunRelPath('plan-a')).toBe('plan-a.json');
    expect(workflowRunIdOfPath('plan-a.json')).toBe('plan-a');
    expect(() => workflowRunRelPath('../x')).toThrow(/WORKFLOW_RUN_ID_INVALID/);
  });

  /** The graph state of the snippet `plik-przebiegu-workflow`: stage 0 done, the cursor in stage 1. */
  const midRun = () => {
    const file = base();
    file.cursor = 'stages[1]/executor';
    file.nodes = {
      planner: { status: 'done', result: { status: 'finished', stages: [{ title: 'a' }, { title: 'b' }] } },
      stages: { status: 'running', items: [{ title: 'a' }, { title: 'b' }] },
      'stages[0]/executor': { status: 'done', result: { status: 'finished', summary: '…' } },
      'stages[0]/stageCommit': { status: 'done' },
      'stages[1]/executor': { status: 'done', result: { status: 'finished' } },
      'stages[1]/stageCommit': { status: 'running', attempt: 1 },
      review: { status: 'pending', round: 0, repeats: 0 },
      checksAfterBuild: { status: 'done', findings: [{ from: 'check', id: 'typecheck', exit: 2, text: 'out' }] },
    };
    return file;
  };

  it('[section:vhzwphy5] a new run starts with `cursor: null` and empty `nodes`', () => {
    const file = base();
    expect(file.cursor).toBeNull();
    expect(file.nodes).toEqual({});
    expect(file).not.toHaveProperty('steps');
    expect(file).not.toHaveProperty('workflow');
  });

  it('[section:vhzwphy5] round-trips in the snippet key order, with the graph state and instance paths', () => {
    const file = midRun();
    file.waiting = { at: 'stages[1]/stageCommit', since: 'now', reason: 'checks-failed', question: '?' };
    file.decisions = [{ at: 'stages[0]/executor', reason: 'role-question', question: 'q', answer: 'a', answeredAt: 't', answeredBy: 'user' }];
    const text = serializeWorkflowRunFile(file);
    expect(Object.keys(JSON.parse(text))).toEqual([
      '$schemaVersion', 'id', 'workflowProject', 'release', 'releaseSha', 'input', 'createdAt', 'createdBy', 'baseSha', 'settings',
      'cursor', 'nodes', 'waiting', 'decisions', 'endReason', 'done',
    ]);
    const parsed = parseWorkflowRunFile(text);
    expect(parsed.nodes).toEqual(file.nodes);
    expect(parsed.waiting?.at).toBe('stages[1]/stageCommit');
    expect(parsed.decisions[0]!.at).toBe('stages[0]/executor');
    expect(serializeWorkflowRunFile(parsed)).toBe(text);
  });

  it('[section:vhzwphy5] a version-3 file of the step model — with `steps` or without `nodes` — is WORKFLOW_RUN_UNSUPPORTED', () => {
    const raw = JSON.parse(serializeWorkflowRunFile(base()));
    const withSteps = { ...raw, steps: [] };
    expect(() => parseWorkflowRunFile(JSON.stringify(withSteps))).toThrow(WorkflowRunUnsupportedError);
    const { nodes: _nodes, ...withoutNodes } = raw;
    expect(() => parseWorkflowRunFile(JSON.stringify(withoutNodes))).toThrow(WorkflowRunUnsupportedError);
    expect(() => parseWorkflowRunFile(JSON.stringify({ ...raw, $schemaVersion: 2 }))).toThrow(/WORKFLOW_RUN_UNSUPPORTED/);
  });

  it('[section:vhzwphy5] [ac:ac-plik-przebiegu-ktorego-zestaw-komend] the version follows the content: 4 iff settings.commands carries params; the reader takes 3 and 4 only', () => {
    const params = [{ name: 'files', description: 'test files', required: false, multiple: true }];
    const commands = [{ id: 'test-files', kind: 'check', run: 'pnpm vitest run {{files}}', timeoutSeconds: 600, params }];
    const v4 = newWorkflowRunFile({ ...baseArgs(), settings: { commands } });
    expect(v4.$schemaVersion).toBe(4);
    const text = serializeWorkflowRunFile(v4);
    expect(JSON.parse(text)).toMatchObject({ $schemaVersion: 4, settings: { commands } });
    expect(parseWorkflowRunFile(text)).toMatchObject({ $schemaVersion: 4, settings: { commands } });
    // Every write stamps the derived version: dropping the params writes 3.
    expect(JSON.parse(serializeWorkflowRunFile({ ...v4, settings: { commands: [{ ...commands[0], params: [] }] } })).$schemaVersion).toBe(3);
    expect(base().$schemaVersion).toBe(3);
    const raw = JSON.parse(serializeWorkflowRunFile(base()));
    expect(parseWorkflowRunFile(JSON.stringify({ ...raw, $schemaVersion: 3 })).$schemaVersion).toBe(3);
    for (const version of [2, 5, '4']) {
      expect(() => parseWorkflowRunFile(JSON.stringify({ ...raw, $schemaVersion: version }))).toThrow(/WORKFLOW_RUN_UNSUPPORTED.*3, 4/);
    }
  });

  it('[section:vhzwphy5] refuses an instance of an unknown status and a key or an `at` that is not an instance path', () => {
    const raw = JSON.parse(serializeWorkflowRunFile(base()));
    expect(() => parseWorkflowRunFile(JSON.stringify({ ...raw, nodes: { planner: { status: 'writing' } } }))).toThrow(WorkflowRunFileError);
    expect(() => parseWorkflowRunFile(JSON.stringify({ ...raw, nodes: { 'a//b': { status: 'done' } } }))).toThrow(WorkflowRunFileError);
    expect(() =>
      parseWorkflowRunFile(JSON.stringify({ ...raw, waiting: { at: { step: 's1' }, since: '', reason: 'gate', question: '' } })),
    ).toThrow(WorkflowRunFileError);
  });

  it('[ac-plik-przebiegu-nie-zawiera-identyfika] never carries a thread id', () => {
    const raw = JSON.parse(serializeWorkflowRunFile(base()));
    raw.nodes = { planner: { status: 'running', threadId: 't-1' } };
    expect(serializeWorkflowRunFile(parseWorkflowRunFile(JSON.stringify(raw)))).not.toMatch(/threadId|t-1/);
  });

  it('[section:1pt9rpzs] reduces to the durable layer: done instances with results and frozen lists stay, a `waiting` of every reason kept', () => {
    const file = midRun();
    file.waiting = { at: 'stages[1]/stageCommit', since: 'now', reason: 'max-rounds', question: '?' };
    file.treeSnapshot = { 'a.ts': 'x' };
    const durable = durableLayer(file);
    expect(Object.keys(durable.nodes)).toEqual(['planner', 'stages', 'stages[0]/executor', 'stages[0]/stageCommit', 'stages[1]/executor', 'checksAfterBuild']);
    expect(durable.nodes.planner).toEqual(file.nodes.planner);
    expect(durable.nodes.stages).toEqual({ status: 'running', items: [{ title: 'a' }, { title: 'b' }] });
    expect(durable.nodes.checksAfterBuild).toEqual(file.nodes.checksAfterBuild);
    expect(durable.cursor).toBe('stages[1]/executor');
    expect(durable.waiting).toEqual(file.waiting);
    expect(durable).not.toHaveProperty('treeSnapshot');
  });

  it('[section:1pt9rpzs] a resume repeats from its start the iteration of the container the cursor stood in', () => {
    expect(containerIterationOf('stages[1]/executor')).toBe('stages[1]');
    expect(containerIterationOf('stages[1]/review[2]/auditor')).toBe('stages[1]/review[2]');
    expect(containerIterationOf('planner')).toBeNull();

    const restarted = restartCursorIteration(durableLayer(midRun()));
    expect(restarted.cursor).toBe('stages[1]');
    expect(Object.keys(restarted.nodes)).toEqual(['planner', 'stages', 'stages[0]/executor', 'stages[0]/stageCommit', 'checksAfterBuild']);

    const top = base();
    top.cursor = 'planner';
    top.nodes = { planner: { status: 'running', attempt: 1 } };
    const atTop = restartCursorIteration(top);
    expect(atTop.cursor).toBe('planner');
    expect(atTop.nodes).toEqual({});
  });

  it('[section:1pt9rpzs] a cursor in an iteration of a `loop` nested in a `forEach` restarts the outer iteration, the loop having no durable state', () => {
    const file = midRun();
    file.cursor = 'stages[1]/review[2]/auditor';
    file.nodes = {
      ...file.nodes,
      'stages[1]/review': { status: 'running', round: 2 },
      'stages[1]/review[1]/auditor': { status: 'done', result: { verdict: 'changes' } },
      'stages[1]/review[2]/auditor': { status: 'running', attempt: 1 },
    } as typeof file.nodes;
    const durable = durableLayer(file);
    expect(durable.nodes).not.toHaveProperty(['stages[1]/review']);
    const restarted = restartCursorIteration(durable);
    expect(restarted.cursor).toBe('stages[1]');
    expect(Object.keys(restarted.nodes).filter((p) => p.startsWith('stages[1]'))).toEqual([]);
    expect(restarted.nodes.stages).toEqual({ status: 'running', items: [{ title: 'a' }, { title: 'b' }] });

    // Without the durable reduction the loop keeps its state, and only its round restarts.
    const working = restartCursorIteration(file);
    expect(working.cursor).toBe('stages[1]/review[2]');
    expect(working.nodes['stages[1]/review']).toEqual({ status: 'running', round: 2 });

    // A top-level loop without state starts again from the loop itself.
    const top = base();
    top.cursor = 'review[2]/auditor';
    top.nodes = {
      planner: { status: 'done', result: {} },
      'review[1]/auditor': { status: 'done', result: {} },
    } as typeof top.nodes;
    const atTop = restartCursorIteration(top);
    expect(atTop.cursor).toBe('review');
    expect(Object.keys(atTop.nodes)).toEqual(['planner']);
  });

  it('a forced new run of the same input gets the first free suffix', () => {
    expect(nextWorkflowRunId('plan-a', ['plan-a', 'plan-a-2'], true)).toBe('plan-a-3');
    expect(nextWorkflowRunId('plan-a', ['plan-a'], false)).toBe('plan-a');
  });
});

describe('instance fields of the run file come from the registry (M66 vhzwphy5, card field „Plik przebiegu”)', () => {
  it('[section:vhzwphy5] each type declares its instance fields; the union is what the file carries beside status and result', () => {
    const declared = Object.fromEntries([...WORKFLOW_NODE_TYPES].map(([t, e]) => [t, e.runFile.map((f) => f.name)]));
    expect(declared).toEqual({
      'context-agent': ['attempt'],
      checks: ['findings'],
      commit: [],
      branch: [],
      wait: [],
      forEach: ['items'],
      loop: ['round', 'repeats'],
      end: [],
    });
    expect(workflowRunFileFields().map((f) => f.name).sort()).toEqual(['attempt', 'findings', 'items', 'repeats', 'round']);
    expect(workflowRunFileFields().filter((f) => f.durable).map((f) => f.name)).toEqual(['items']);
  });

  it('[section:vhzwphy5] a field no type declares is dropped by the parser; the declared ones round-trip', () => {
    const file = newWorkflowRunFile({
      id: 'plan-a',
      workflowProject: 'demo-flow',
      source: { release: '1.0.0', releaseSha: 'marker' },
      input: { kind: 'plan', projectId: 'app-spec', path: 'plan-a.md' },
      createdBy: 'user',
      baseSha: 'abc',
      settings: {},
      now: new Date('2026-12-02T10:00:00Z'),
    });
    const raw = JSON.parse(serializeWorkflowRunFile(file));
    raw.nodes = {
      loopy: { status: 'running', round: 2, repeats: 1, undeclared: 'x' },
      checks: { status: 'done', findings: [{ from: 'check', id: 'tc', exit: 2, text: 'boom' }] },
    };
    const parsed = parseWorkflowRunFile(JSON.stringify(raw));
    expect(parsed.nodes.loopy).toEqual({ status: 'running', round: 2, repeats: 1 });
    expect(parseWorkflowRunFile(serializeWorkflowRunFile(parsed)).nodes).toEqual(parsed.nodes);
  });
});

describe('derived run state (M66 wkck84tf)', () => {
  beforeEach(() => resetLoopLocksForTests());
  const repo = '/tmp/c4s-workflow-state-test-repo';

  it('is done, waiting, running (lock held for the run) or interrupted', () => {
    const run = { id: 'r1', done: false, waiting: null };
    expect(workflowRunState(run, repo)).toBe('interrupted');
    expect(tryTakeLoopLock(repo, 'r1')).toBe(true);
    expect(workflowRunState(run, repo)).toBe('running');
    expect(tryTakeLoopLock(repo, 'r2')).toBe(false);
    releaseLoopLock(repo, 'r1');
    expect(workflowRunState({ ...run, waiting: { at: 's', since: '', reason: 'max-rounds', question: '' } }, repo)).toBe('waiting');
    expect(workflowRunState({ ...run, done: true }, repo)).toBe('done');
  });

  it('[ac-przebieg-przerwany-restartem-serwera] a running run reads interrupted after the locks are gone', () => {
    tryTakeLoopLock(repo, 'r1');
    resetLoopLocksForTests();
    expect(workflowRunState({ id: 'r1', done: false, waiting: null }, repo)).toBe('interrupted');
  });

  it('maps a resume to its transition or refusal', () => {
    expect(resumeTransition('running')).toEqual({ ok: false, code: 'WORKFLOW_RUNNING' });
    expect(resumeTransition('waiting')).toEqual({ ok: false, code: 'ANSWER_REQUIRED' });
    expect(resumeTransition('waiting', { answer: 'go' })).toEqual({ ok: true, kind: 'answer' });
    expect(resumeTransition('interrupted', { answer: 'go' })).toEqual({ ok: false, code: 'ANSWER_NOT_EXPECTED' });
    expect(resumeTransition('interrupted')).toEqual({ ok: true, kind: 'resume' });
    // M66 `1rjdg8u6`: a `done` run is never resumed — there are no closing actions to retry.
    expect(resumeTransition('done')).toEqual({ ok: false, code: 'WORKFLOW_DONE' });
    expect(resumeTransition('done', { answer: 'go' })).toEqual({ ok: false, code: 'WORKFLOW_DONE' });
    // 2.2.43 (M66 `yevhwzus`): a live entry refuses every admission, an answer too.
    expect(resumeTransition('deferred')).toEqual({ ok: false, code: 'WORKFLOW_RUN_DEFERRED' });
    expect(resumeTransition('deferred', { answer: 'go' })).toEqual({ ok: false, code: 'WORKFLOW_RUN_DEFERRED' });
    // A trace without a file has nothing to resume.
    expect(resumeTransition('not-started')).toEqual({ ok: false, code: 'WORKFLOW_RUN_NOT_FOUND' });
  });

  /** A queue store over a fixed list of entries of project `app`. */
  const queueOf = (entries: Array<Pick<WorkflowRunQueueEntry, 'id' | 'runId' | 'exit'>>): RunQueueReader => {
    const full = entries.map((e) => ({ ...e, runProjectId: 'app' }) as WorkflowRunQueueEntry);
    return {
      liveEntryOf: (projectId, runId) => full.find((e) => e.runProjectId === projectId && e.runId === runId && e.exit === null) ?? null,
      lastEntryOf: (projectId, runId) =>
        full.filter((e) => e.runProjectId === projectId && e.runId === runId).sort((a, b) => b.id - a.id)[0] ?? null,
    };
  };

  it('[section:wkck84tf] orders the rules done → deferred → waiting → running → interrupted → not-started', () => {
    const run = { id: 'r1', done: false, waiting: null };
    const waiting = { at: 's', since: '', reason: 'max-rounds' as const, question: '' };
    const live = { queue: queueOf([{ id: 1, runId: 'r1', exit: null }]), projectId: 'app' };
    // `done` wins over a live entry.
    expect(workflowRunState({ ...run, done: true }, repo, live)).toBe('done');
    // A queued answer does not change the file: `deferred` before `waiting`.
    expect(workflowRunState({ ...run, waiting }, repo, live)).toBe('deferred');
    // The head in dequeue holds the lock but does not run yet: `deferred` before `running`.
    expect(tryTakeLoopLockForHead(repo, { runId: 'r1', entryId: 1 })).toBe(true);
    expect(workflowRunState(run, repo, live)).toBe('deferred');
    expect(workflowRunState(null, repo, { ...live, runId: 'r1' })).toBe('deferred');
    releaseLoopLock(repo, 'r1');

    const traced = { queue: queueOf([{ id: 2, runId: 'r1', exit: 'refused' }]), projectId: 'app' };
    // A trace does not change the state from the file.
    expect(workflowRunState({ ...run, waiting }, repo, traced)).toBe('waiting');
    expect(workflowRunState(run, repo, traced)).toBe('interrupted');
    tryTakeLoopLock(repo, 'r1');
    expect(workflowRunState(run, repo, traced)).toBe('running');
    releaseLoopLock(repo, 'r1');
    // No file, the last entry a trace: `not-started`.
    expect(workflowRunState(null, repo, { ...traced, runId: 'r1' })).toBe('not-started');
    // No file, no entry, no lock: no such run.
    expect(workflowRunState(null, repo, { queue: queueOf([]), projectId: 'app', runId: 'r1' })).toBeNull();
  });

  it('[section:yevhwzus] the repository is busy when the lock is held or its queue has a live entry', () => {
    let live = false;
    const queue = { hasLiveEntry: () => live };
    expect(isRepositoryBusy(repo, queue)).toBe(false);
    live = true;
    // A head waiting for its project context keeps the repository busy with the lock free.
    expect(isRepositoryBusy(repo, queue)).toBe(true);
    live = false;
    tryTakeLoopLock(repo, 'r1');
    expect(isRepositoryBusy(repo, queue)).toBe(true);
    expect(isRepositoryBusy(repo)).toBe(true);
  });

  it('[section:cghmo2ps] hands the lock over to the head in one step, with its marker', () => {
    tryTakeLoopLock(repo, 'r1');
    expect(handOverLoopLock(repo, 'r1', { runId: 'r2', entryId: 7 })).toBe(true);
    expect(loopLockHolder(repo)).toBe('r2');
    expect(headInDequeueOf(repo)).toEqual({ entryId: 7, mark: null });
    // The take at a free lock does nothing while the lock is held.
    expect(tryTakeLoopLockForHead(repo, { runId: 'r3', entryId: 8 })).toBe(false);
    // The mark is set once, in one step with the check.
    expect(markHeadInDequeue(repo, 7, 'cancel')).toBe('cancel');
    expect(markHeadInDequeue(repo, 7, 'start-committed')).toBe('cancel');
    expect(markHeadInDequeue(repo, 8, 'cancel')).toBeNull();
    // A head's exit without start moves the lock to the next head.
    expect(handOverLoopLock(repo, 'r2', { runId: 'r3', entryId: 8 })).toBe(true);
    expect(loopLockHolder(repo)).toBe('r3');
    expect(headInDequeueOf(repo)).toEqual({ entryId: 8, mark: null });
    // The live entry ends (start commit): the marker goes, the lock stays.
    clearHeadInDequeue(repo, 8);
    expect(headInDequeueOf(repo)).toBeNull();
    expect(loopLockHolder(repo)).toBe('r3');
    // Without a head the hand-over is a plain release.
    expect(handOverLoopLock(repo, 'r3', null)).toBe(false);
    expect(loopLockHolder(repo)).toBeNull();
  });

  it('the marker of the head goes with the release of its lock', () => {
    tryTakeLoopLockForHead(repo, { runId: 'r1', entryId: 3 });
    releaseLoopLock(repo, 'r1');
    expect(headInDequeueOf(repo)).toBeNull();
    expect(loopLockHolder(repo)).toBeNull();
  });
});
