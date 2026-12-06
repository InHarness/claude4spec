/**
 * 2.1.113 — M66 (Workflow Runs): the workflow registry (`j50xaclv`), the run
 * file (`vhzwphy5`, code-snippet `plik-przebiegu-workflow`) and the derived run
 * state (`wkck84tf`, diagram `maszyna-stanow-przebiegu-workflow`).
 */
import { describe, expect, it, beforeEach } from 'vitest';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { stepResultsReport } from './report.js';
import { buildWorkflowRegistry, findWorkflow, workflowDeclarationProblems } from './registry.js';
import {
  durableLayer,
  newWorkflowRunFile,
  parseWorkflowRunFile,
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

const role = (name: string, kind: WorkflowRole['kind'], extra: Partial<WorkflowRole> = {}): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: '…' },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: kind === 'step-assessing' || kind === 'whole-assessing' ? { approve: 'next', changes: 'round' } : null,
  ...extra,
});

function declaration(over: Partial<WorkflowDeclaration> = {}): WorkflowDeclaration {
  return {
    workflow: { name: 'demo-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: (i) => i.path },
    startRefusals: [],
    roles: [role('planner', 'planning'), role('executor', 'writing'), role('reviewer', 'whole-assessing')],
    stepModel: { levels: ['group', 'step'], stepFields: ['sections'], planRules: [], validatePlan: () => [] },
    stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: { role: 'reviewer' }, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
    commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
    posture: [],
    waitingReasons: [],
    closing: { done: () => true, actions: [] },
    report: stepResultsReport,
    settingsFields: [{ key: 'demo.maxRounds' } as WorkflowDeclaration['settingsFields'][number]],
    ...over,
  };
}

describe('workflow registry (M66 j50xaclv)', () => {
  it('admits a declaration that fits the L22 schema', () => {
    expect(workflowDeclarationProblems(declaration())).toEqual([]);
  });

  it('refuses a wrong count of roles per kind, a missing `krok`, an undeclared settings key and an unknown context type', () => {
    const bad = declaration({
      roles: [role('executor', 'writing', { contextType: 'no-such-value' })],
      stepModel: { levels: ['group', 'part'], stepFields: [], planRules: [], validatePlan: () => [] },
      stepRun: { checksKey: 'demo.checks', stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
    });
    const problems = workflowDeclarationProblems(bad).join('\n');
    expect(problems).toMatch(/exactly one role planująca/);
    expect(problems).toMatch(/Poziomy must contain krok/);
    expect(problems).toMatch(/demo\.checks/);
    expect(problems).toMatch(/no-such-value/);
  });

  it('leaves an invalid declaration out of the registry, and an unknown name is not found', () => {
    const warnings: string[] = [];
    const registry = buildWorkflowRegistry([declaration(), declaration({ roles: [] })], undefined, (m) => warnings.push(m));
    expect([...registry.keys()]).toEqual(['demo-flow']);
    expect(warnings).toHaveLength(1);
    const all = { has: () => true };
    expect(findWorkflow('demo-flow', all, registry)).not.toBeNull();
    expect(findWorkflow('missing', all, registry)).toBeNull();
  });
});

describe('run file (M66 vhzwphy5)', () => {
  const base = () =>
    newWorkflowRunFile({
      id: 'plan-a',
      workflow: 'demo-flow',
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

  it('round-trips in the snippet key order and keeps the workflow’s own step fields', () => {
    const file = base();
    file.steps = [
      {
        id: 'g1',
        title: 'Group',
        fields: {},
        steps: [
          { id: 's1', title: 'Step', fields: { sections: ['a'] }, status: 'committed', round: 1, baseSha: 'abc', result: { status: 'finished' }, findings: [] },
          { id: 's2', fields: {}, status: 'writing', round: 2, baseSha: 'def', result: null, findings: [{ from: 'reviewer', text: 'fix' }] },
        ],
      },
    ];
    const text = serializeWorkflowRunFile(file);
    expect(Object.keys(JSON.parse(text))).toEqual([
      '$schemaVersion', 'id', 'workflow', 'input', 'createdAt', 'createdBy', 'baseSha', 'settings', 'done', 'reviewRound', 'steps', 'waiting', 'decisions',
    ]);
    expect(serializeWorkflowRunFile(parseWorkflowRunFile(text))).toBe(text);
  });

  it('[section:1wchm3xq] 2.1.121: the whole assessment\'s result that led on round-trips as `wholeResult` and stays in the durable layer', () => {
    const file = base();
    file.wholeResult = { verdict: 'complete', findings: [] };
    const text = serializeWorkflowRunFile(file);
    expect(JSON.parse(text).wholeResult).toEqual({ verdict: 'complete', findings: [] });
    expect(parseWorkflowRunFile(text).wholeResult).toEqual({ verdict: 'complete', findings: [] });
    expect(durableLayer(file).wholeResult).toEqual({ verdict: 'complete', findings: [] });
    // A file without one carries no key.
    expect(JSON.parse(serializeWorkflowRunFile(base()))).not.toHaveProperty('wholeResult');
  });

  it('[ac-plik-przebiegu-nie-zawiera-identyfika] never carries a thread id', () => {
    const raw = JSON.parse(serializeWorkflowRunFile(base()));
    raw.steps = [{ id: 's1', status: 'pending', round: 0, baseSha: null, result: null, findings: [], threadId: 't-1' }];
    expect(serializeWorkflowRunFile(parseWorkflowRunFile(JSON.stringify(raw)))).not.toMatch(/threadId|t-1/);
  });

  it('[section:1pt9rpzs] reduces to the durable layer: uncommitted steps from scratch, a `waiting` of every reason kept', () => {
    const file = base();
    file.steps = [{ id: 's1', fields: {}, status: 'assessing', round: 2, baseSha: 'x', result: { a: 1 }, findings: [{ from: 'user', text: 'y' }] }];
    file.waiting = { at: { step: 's1' }, since: 'now', reason: 'max-rounds', question: '?' };
    const durable = durableLayer(file);
    expect(durable.steps[0]).toMatchObject({ status: 'pending', round: 0, baseSha: null, result: null, findings: [] });
    expect(durable.waiting).toEqual(file.waiting);
  });

  it('[section:1pt9rpzs] a step `committed` in the file but without its commit is back to `pending` in the durable layer', () => {
    const file = base();
    file.steps = [
      { id: 's1', fields: {}, status: 'committed', round: 1, baseSha: 'a', result: null, findings: [] },
      { id: 's2', fields: {}, status: 'committed', round: 1, baseSha: 'b', result: null, findings: [] },
    ];
    const durable = durableLayer(file, new Set(['s1']));
    expect(durable.steps.map((s) => (s as { status: string }).status)).toEqual(['committed', 'pending']);
  });

  it('a forced new run of the same input gets the first free suffix', () => {
    expect(nextWorkflowRunId('plan-a', ['plan-a', 'plan-a-2'], true)).toBe('plan-a-3');
    expect(nextWorkflowRunId('plan-a', ['plan-a'], false)).toBe('plan-a');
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
    expect(workflowRunState({ ...run, waiting: { at: { step: 's' }, since: '', reason: 'gate', question: '' } }, repo)).toBe('waiting');
    expect(workflowRunState({ ...run, done: true }, repo)).toBe('done');
  });

  it('[ac-przebieg-przerwany-restartem-serwera] a running run reads interrupted after the locks are gone', () => {
    tryTakeLoopLock(repo, 'r1');
    resetLoopLocksForTests();
    expect(workflowRunState({ id: 'r1', done: false, waiting: null }, repo)).toBe('interrupted');
  });

  it('maps a resume to its transition or refusal', () => {
    expect(resumeTransition('running', { pendingRetriedAction: false })).toEqual({ ok: false, code: 'WORKFLOW_RUNNING' });
    expect(resumeTransition('waiting', { pendingRetriedAction: false })).toEqual({ ok: false, code: 'ANSWER_REQUIRED' });
    expect(resumeTransition('waiting', { answer: 'go', pendingRetriedAction: false })).toEqual({ ok: true, kind: 'answer' });
    expect(resumeTransition('interrupted', { answer: 'go', pendingRetriedAction: false })).toEqual({ ok: false, code: 'ANSWER_NOT_EXPECTED' });
    expect(resumeTransition('done', { pendingRetriedAction: false })).toEqual({ ok: false, code: 'WORKFLOW_DONE' });
    expect(resumeTransition('done', { pendingRetriedAction: true })).toEqual({ ok: true, kind: 'retry-close-actions' });
  });
});
