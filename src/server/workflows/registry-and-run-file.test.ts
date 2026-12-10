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
  releaseLoopLock,
  resetLoopLocksForTests,
  resumeTransition,
  tryTakeLoopLock,
  workflowRunState,
} from './run-state.js';
import { nextWorkflowRunId } from './start.js';
import { WORKFLOW_NODE_TYPES, workflowRunFileFields } from './node-types.js';

describe('run file (M66 vhzwphy5)', () => {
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
  });
});
