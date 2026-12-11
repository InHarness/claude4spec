/**
 * 2.1.113 — M66 (Workflow Runs): the step commit's subject (`g7e2ozoz`) and
 * the report (`6eai970x`). 2.1.129: a node's result (`4wjznbrz`) is tested in
 * `./role-results.test.ts`; the report's `decisions` and `conflicts` come from
 * the description's `outputs`, and it carries `runState` and `endReason`.
 */
import { describe, expect, it } from 'vitest';
import { commitSubject } from './loop.js';
import { failedWorkflowReport, reportOutcome, reportOutputs, workflowRunReport, type WorkflowReportDescription } from './report.js';
import { newWorkflowRunFile } from './run-file.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';

const DESC: WorkflowReportDescription = {
  inputs: { brief: { type: 'artifact', kind: 'brief' } },
  nodes: {
    units: {
      type: 'forEach',
      items: 'input.brief',
      as: 'unit',
      body: {
        entry: 'builder',
        nodes: {
          builder: { type: 'context-agent', prompt: '…' },
          fixer: { type: 'context-agent', prompt: '…' },
        },
      },
    },
    auditor: { type: 'context-agent', prompt: '…' },
  } as unknown as WorkflowReportDescription['nodes'],
  outputs: {
    decisions: ['all.nodes.builder.deviations', 'all.nodes.fixer.deviations'],
    conflicts: 'all.nodes.auditor.findings',
  },
};

function file(): WorkflowRunFile {
  return newWorkflowRunFile({ id: 'r1', workflowProject: 'demo-flow', input: { kind: 'brief', projectId: 'p', path: 'a.md' }, createdBy: 'user', baseSha: 'abc', settings: {} });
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

  it('[section:6eai970x] decisions and conflicts are the values of the outputs paths through all.nodes, flattened per key in path order', () => {
    const f = file();
    f.nodes['units[0]/builder'] = { status: 'done', result: { deviations: ['b0'] } };
    f.nodes['units[0]/fixer'] = { status: 'done', result: { deviations: ['f0'] } };
    f.nodes['units[1]/builder'] = { status: 'done', result: { deviations: [{ kind: 'drift', description: 'd1' }] } };
    f.nodes['units[2]/builder'] = { status: 'running' };
    f.nodes.auditor = { status: 'done', result: { verdict: 'incomplete', findings: ['missing X', '  '] } };
    expect(reportOutputs(DESC, f)).toEqual({
      decisions: ['b0', JSON.stringify({ kind: 'drift', description: 'd1' }), 'f0'],
      conflicts: ['missing X'],
    });
  });

  it('no description or no outputs gives empty lists', () => {
    const f = file();
    f.nodes.auditor = { status: 'done', result: { findings: ['x'] } };
    expect(reportOutputs(null, f)).toEqual({ decisions: [], conflicts: [] });
    expect(reportOutputs({ ...DESC, outputs: undefined }, f)).toEqual({ decisions: [], conflicts: [] });
  });

  it('[ac:ac-raport-przebiegu-ktorego-opis-nie-dek] a report whose description does not declare `outputs.conflicts` has empty `conflicts`', () => {
    const f = file();
    f.done = true;
    f.nodes['units[0]/builder'] = { status: 'done', result: { deviations: ['b0'] } };
    f.nodes.auditor = { status: 'done', result: { findings: ['gap'] } };
    const desc: WorkflowReportDescription = { ...DESC, outputs: { decisions: 'all.nodes.builder.deviations' } };
    expect(reportOutputs(desc, f)).toEqual({ decisions: ['b0'], conflicts: [] });
    const report = workflowRunReport(desc, f, { state: 'done' }, []);
    expect(report).toMatchObject({ outcome: 'done', decisions: ['b0'], conflicts: [] });
    expect(report.conflicts).not.toContain('gap');
  });

  it("a person's answers go to neither decisions nor conflicts", () => {
    const f = file();
    f.done = true;
    f.nodes['units[0]/builder'] = { status: 'done', result: { deviations: ['chose A'] } };
    f.decisions.push({ at: 'units[0]/builder', reason: 'role-question', question: 'Go on?', answer: 'yes', answeredAt: 'now', answeredBy: 'user' });
    const report = workflowRunReport(DESC, f, { state: 'done' }, ['c1', 'c2']);
    expect(report).toMatchObject({ outcome: 'done', commits: ['c1', 'c2'], decisions: ['chose A'], conflicts: [] });
    expect(report.decisions).not.toContain('yes');
    expect(report.conflicts).not.toContain('yes');
  });

  it('conflicts make a done run partial', () => {
    const f = file();
    f.done = true;
    f.nodes.auditor = { status: 'done', result: { findings: ['gap'] } };
    expect(workflowRunReport(DESC, f, { state: 'done' }, [])).toMatchObject({ outcome: 'partial', runState: 'done', conflicts: ['gap'] });
  });

  it('[ac:ac-raport-przebiegu-zatrzymanego-na-pyta] the report of a run stopped on a question carries `runState: waiting`, its reason and question in `summary`', () => {
    const f = file();
    f.waiting = { at: 'units[0]/builder', since: 'now', reason: 'role-question', question: 'Which way?' };
    const report = workflowRunReport(DESC, f, { state: 'waiting' }, []);
    expect(report).toMatchObject({ outcome: 'partial', runState: 'waiting' });
    expect(report.summary).toContain('Which way?');
    expect(report.summary).toContain('role-question');
    expect(report).not.toHaveProperty('endReason');
  });

  it('[section:6eai970x] `runState` is the state at the loop\'s exit; a `failed` report has none', () => {
    const f = file();
    f.done = true;
    expect(workflowRunReport(DESC, f, { state: 'done' }, []).runState).toBe('done');
    expect(workflowRunReport(DESC, f, { state: 'interrupted' }, []).runState).toBe('interrupted');
    expect(workflowRunReport(DESC, f, { state: 'failed', error: 'x' }, [])).not.toHaveProperty('runState');
    expect(workflowRunReport(DESC, f, { state: 'failed', error: 'x' }, []).outcome).toBe('failed');
    expect(failedWorkflowReport('refused')).not.toHaveProperty('runState');
  });

  it('[section:6eai970x] [ac:ac-reason-wezla-end-do-ktorego-doszedl-p] `endReason` is the reason of the `end` node a done run reached; absent without one', () => {
    const f = file();
    f.done = true;
    f.endReason = 'stopped-at-gate';
    const report = workflowRunReport(DESC, f, { state: 'done' }, []);
    expect(report.endReason).toBe('stopped-at-gate');
    expect(report.summary).toContain('stopped-at-gate');
    f.endReason = null;
    expect(workflowRunReport(DESC, f, { state: 'done' }, [])).not.toHaveProperty('endReason');
  });
});
