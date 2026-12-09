/**
 * 2.1.113 — M66 (Workflow Runs): the step commit's subject (`g7e2ozoz`) and
 * the report (`6eai970x`). 2.1.129: a node's result (`4wjznbrz`) is tested in
 * `./role-results.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { commitSubject } from './loop.js';
import { failedWorkflowReport, reportOutcome, stepResultsReport, workflowRunReport } from './report.js';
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

function file() {
  return newWorkflowRunFile({ id: 'r1', workflow: 'demo-flow', input: { kind: 'plan', projectId: 'p', path: 'a.md' }, createdBy: 'user', baseSha: 'abc', settings: {} });
}

function step(over: Partial<WorkflowStep> = {}): WorkflowStep {
  return { id: 's1', fields: {}, status: 'committed', round: 1, baseSha: 'abc', result: null, findings: [], ...over };
}

describe('commit node subject (M66 g7e2ozoz)', () => {
  it('is one line and never starts with `run <runId>: `', () => {
    expect(commitSubject('run r1: Do the thing\nmore', 'fallback')).toBe('Do the thing');
    expect(commitSubject('run r1: run r1:   ', 'fallback')).toBe('fallback');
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
