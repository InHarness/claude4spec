/**
 * 2.1.113 — M66 (Workflow Runs): a role's result (`4wjznbrz`, `rj12047l`),
 * the step commit's subject (`g7e2ozoz`) and the report (`6eai970x`).
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowDeclaration, WorkflowRole, WorkflowStartContext } from './declaration.js';
import { stepSubject } from './loop.js';
import { failedWorkflowReport, reportOutcome, stepResultsReport, workflowRunReport } from './report.js';
import {
  NO_CHANGES,
  PendingWorkflowResults,
  RESULT_ALREADY_SUBMITTED,
  submitWorkflowResult,
  validateWorkflowResult,
  validateWorkflowResultDraft,
  workflowPinKey,
} from './role-results.js';
import { newWorkflowRunFile } from './run-file.js';
import type { WorkflowStep } from '../../shared/workflow-runs.js';

const role = (name: string, kind: WorkflowRole['kind']): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: '…' },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: kind === 'step-assessing' || kind === 'whole-assessing' ? { approve: 'next', changes: 'round' } : null,
});

const planner = role('planner', 'planning');
const executor = role('executor', 'writing');
const reviewer = role('reviewer', 'whole-assessing');

function declaration(over: Partial<WorkflowDeclaration> = {}): WorkflowDeclaration {
  return {
    workflow: { name: 'demo-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: (i) => i.path },
    startRefusals: [],
    roles: [planner, executor, reviewer],
    stepModel: {
      levels: ['step'],
      stepFields: [],
      planRules: ['at most two steps'],
      validatePlan: (steps) => (steps.length > 2 ? [{ path: 'steps', message: 'at most two steps' }] : []),
    },
    stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: { role: 'reviewer' }, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
    commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'run r1: Do the thing', beforeStepCommit: null },
    posture: [],
    waitingReasons: [],
    closing: { done: () => true, actions: [] },
    report: stepResultsReport,
    settingsFields: [],
    ...over,
  };
}

const ctx = { projectId: 'p', projectDir: '/tmp/p', roots: { byKind: () => [], list: () => [] }, repoRoot: '/tmp/p', input: { kind: 'plan', projectId: 'p', path: 'a.md' } } as unknown as WorkflowStartContext;

function file() {
  return newWorkflowRunFile({ id: 'r1', workflow: 'demo-flow', input: { kind: 'plan', projectId: 'p', path: 'a.md' }, createdBy: 'user', baseSha: 'abc', settings: {} });
}

function step(over: Partial<WorkflowStep> = {}): WorkflowStep {
  return { id: 's1', fields: {}, status: 'committed', round: 1, baseSha: 'abc', result: null, findings: [], ...over };
}

describe('role results (M66 4wjznbrz, rj12047l)', () => {
  it('the planning result carries the skeleton with the engine envelope, checked by the plan validator', async () => {
    const ok = await validateWorkflowResult(declaration(), planner, { steps: [{ id: 'a', goal: 'x' }] }, ctx);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.accepted.steps?.[0]).toMatchObject({ id: 'a', status: 'pending', round: 0, baseSha: null, findings: [] });
    const bad = await validateWorkflowResult(declaration(), planner, { steps: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, ctx);
    expect(bad).toMatchObject({ ok: false, problems: [{ message: 'at most two steps' }] });
  });

  it('a writing result needs a status, an assessing result a declared verdict', async () => {
    expect((await validateWorkflowResult(declaration(), executor, {}, ctx)).ok).toBe(false);
    expect((await validateWorkflowResult(declaration(), reviewer, { verdict: 'maybe' }, ctx)).ok).toBe(false);
    const v = await validateWorkflowResult(declaration(), reviewer, { verdict: 'changes', findings: ['fix it'] }, ctx);
    expect(v).toMatchObject({ ok: true, accepted: { verdict: 'changes', findings: ['fix it'] } });
  });

  it('a second valid result in the same turn is RESULT_ALREADY_SUBMITTED; validate_result never hands over', async () => {
    const store = new PendingWorkflowResults();
    const pin = { runPath: 'r1.json', role: 'reviewer' };
    const key = workflowPinKey('/tmp/p', pin);
    store.register(key, { decl: declaration(), role: reviewer, ctx, pin, snapshot: null, takeSnapshot: null });
    expect(await validateWorkflowResultDraft(key, { verdict: 'approve' }, store)).toEqual([]);
    expect(store.has('t1')).toBe(false);
    await expect(submitWorkflowResult('t1', key, { verdict: 'approve' }, {}, store)).resolves.toEqual({ accepted: true });
    await expect(submitWorkflowResult('t1', key, { verdict: 'approve' }, {}, store)).rejects.toMatchObject({ code: RESULT_ALREADY_SUBMITTED });
    expect(store.take('t1')).toMatchObject({ role: 'reviewer', verdict: 'approve' });
  });

  it('a writing `finished` with no change is NO_CHANGES unless confirmNoChanges', async () => {
    const store = new PendingWorkflowResults();
    const pin = { runPath: 'r1.json', role: 'executor', stepId: 's1' };
    const key = workflowPinKey('/tmp/p', pin);
    const snap = { head: 'abc', files: {} };
    store.register(key, { decl: declaration(), role: executor, ctx, pin, snapshot: snap, takeSnapshot: async () => snap });
    await expect(submitWorkflowResult('t2', key, { status: 'finished' }, {}, store)).rejects.toMatchObject({ code: NO_CHANGES });
    await expect(submitWorkflowResult('t2', key, { status: 'finished' }, { confirmNoChanges: true }, store)).resolves.toEqual({ accepted: true });
  });
});

describe('step commit subject (M66 g7e2ozoz)', () => {
  it('never starts with `run <runId>: `', () => {
    expect(stepSubject({ decl: declaration(), id: 'r1' }, file(), step())).toBe('Do the thing');
  });
});

describe('report (M66 6eai970x)', () => {
  it('done with conflicts is partial; done without is done; waiting and interrupted are partial; an error is failed', () => {
    expect(reportOutcome({ state: 'done' }, { done: true }, ['c'])).toBe('partial');
    expect(reportOutcome({ state: 'done' }, { done: true }, [])).toBe('done');
    expect(reportOutcome({ state: 'waiting' }, { done: false }, [])).toBe('partial');
    expect(reportOutcome({ state: 'interrupted' }, { done: false }, [])).toBe('partial');
    expect(reportOutcome({ state: 'failed', error: 'x' }, null, [])).toBe('failed');
  });

  it("a person's answers go to neither decisions nor conflicts", () => {
    const f = file();
    f.done = true;
    f.steps = [step({ result: { status: 'finished', decisions: ['chose A'], conflicts: [] } })];
    f.decisions.push({ at: { step: 's1' }, reason: 'gate', question: 'Go on?', answer: 'yes', answeredAt: 'now', answeredBy: 'user' });
    const report = workflowRunReport(declaration(), f, { state: 'done' }, ['c1', 'c2']);
    expect(report).toMatchObject({ outcome: 'done', commits: ['c1', 'c2'], decisions: ['chose A'], conflicts: [] });
    expect(report.decisions).not.toContain('yes');
  });

  it('[ac:ac-raport-przebiegu-zatrzymanego-na-pyta] the report of a run stopped on a question carries `runState: waiting`', () => {
    const f = file();
    f.steps = [step({ status: 'writing' })];
    f.waiting = { at: { step: 's1' }, since: 'now', reason: 'question', question: 'Which way?' };
    const report = workflowRunReport(declaration(), f, { state: 'waiting' }, []);
    expect(report).toMatchObject({ outcome: 'partial', runState: 'waiting' });
    expect(report.summary).toContain('Which way?');
  });

  it('[section:6eai970x] `runState` is the state at the loop\'s exit; a `failed` report has none', () => {
    const f = file();
    f.done = true;
    expect(workflowRunReport(declaration(), f, { state: 'done' }, []).runState).toBe('done');
    expect(workflowRunReport(declaration(), f, { state: 'interrupted' }, []).runState).toBe('interrupted');
    expect(workflowRunReport(declaration(), f, { state: 'failed', error: 'x' }, [])).not.toHaveProperty('runState');
    expect(failedWorkflowReport('refused')).not.toHaveProperty('runState');
  });
});
