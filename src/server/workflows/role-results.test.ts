/**
 * 2.1.129 — M66 (Workflow Runs), `4wjznbrz`: a node's result is validated only
 * by the node's JSON Schema composed with the base `status` ∈
 * `finished` | `stopped-early`; the pending results are keyed by the pin
 * `{ runPath, node, path }`.
 */
import { describe, expect, it } from 'vitest';
import {
  BASE_RESULT_STATUSES,
  PendingWorkflowResults,
  RESULT_ALREADY_SUBMITTED,
  submitWorkflowResult,
  validateWorkflowResult,
  validateWorkflowResultDraft,
  workflowPinKey,
  type WorkflowAgentThread,
} from './role-results.js';
import { composeWithBaseStatus, nodeResultSchema, schemaProblems } from './result-schema.js';
import type { WorkflowStepPin } from '../../shared/workflow-runs.js';

const verdictSchema = {
  type: 'object',
  required: ['verdict', 'findings'],
  properties: {
    verdict: { enum: ['approve', 'changes'] },
    findings: { type: 'array', items: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } } },
  },
};

const pin = (over: Partial<WorkflowStepPin> = {}): WorkflowStepPin => ({ runPath: 'r1.json', node: 'reviewer', path: 'units[0]/reviewer', ...over });

function thread(over: Partial<WorkflowAgentThread> = {}): WorkflowAgentThread {
  return { pin: pin(), projectDir: '/tmp/p', resultSchema: verdictSchema, ...over };
}

describe('node result validation (M66 4wjznbrz)', () => {
  it('the base statuses are finished | stopped-early', () => {
    expect(BASE_RESULT_STATUSES).toEqual(['finished', 'stopped-early']);
  });

  it('accepts a result valid against the node schema with a base status', () => {
    const v = validateWorkflowResult(verdictSchema, { status: 'finished', verdict: 'approve', findings: [] });
    expect(v).toEqual({ ok: true, status: 'finished', result: { status: 'finished', verdict: 'approve', findings: [] } });
    expect(validateWorkflowResult({}, { status: 'stopped-early' })).toMatchObject({ ok: true, status: 'stopped-early' });
  });

  it('requires the base status even when the node schema does not name it', () => {
    expect(validateWorkflowResult({}, {})).toEqual({ ok: false, problems: [{ path: 'result.status', message: 'required' }] });
    expect(validateWorkflowResult({}, { status: 'done' })).toMatchObject({
      ok: false,
      problems: [{ path: 'result.status', message: 'expected one of finished | stopped-early, got "done"' }],
    });
  });

  it('reports every problem at once, base and node schema together', () => {
    const v = validateWorkflowResult(verdictSchema, { verdict: 'maybe', findings: [{}] });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.problems).toEqual(
        expect.arrayContaining([
          { path: 'result.status', message: 'required' },
          { path: 'result.verdict', message: 'expected one of approve | changes, got "maybe"' },
          { path: 'result.findings[0].text', message: 'required' },
        ]),
      );
      expect(v.problems).toHaveLength(3);
    }
  });

  it('has no per-kind branch: a verdict result needs a status, a status result needs no verdict', () => {
    expect(validateWorkflowResult(verdictSchema, { verdict: 'approve', findings: [] }).ok).toBe(false);
    expect(validateWorkflowResult({ type: 'object' }, { status: 'finished', steps: 'not a plan' }).ok).toBe(true);
  });

  it('refuses a non-object result', () => {
    expect(validateWorkflowResult({}, [])).toEqual({ ok: false, problems: [{ path: 'result', message: 'expected an object' }] });
    expect(validateWorkflowResult({}, null)).toMatchObject({ ok: false });
  });

  it('a node schema that declares status too is checked by both, each problem once', () => {
    const own = { type: 'object', required: ['status'], properties: { status: { enum: ['finished', 'stopped-early'] } } };
    expect(schemaProblems(composeWithBaseStatus(own), {})).toEqual([{ path: 'result.status', message: 'required' }]);
  });

  it("nodeResultSchema reads a context-agent node's result in any container", () => {
    const desc = {
      nodes: {
        units: {
          type: 'forEach',
          body: { entry: 'builder', nodes: { builder: { type: 'context-agent', result: { type: 'object', required: ['deviations'] } } }, edges: [] },
        },
      },
    } as unknown as Parameters<typeof nodeResultSchema>[0];
    expect(nodeResultSchema(desc, 'builder')).toEqual({ type: 'object', required: ['deviations'] });
    expect(() => nodeResultSchema(desc, 'units')).toThrow();
  });
});

describe('pending results keyed by the pin { runPath, node, path } (M66 4wjznbrz, L10)', () => {
  it('the key carries the repository, the run, the node and the instance path', () => {
    expect(workflowPinKey('/repo', pin())).toBe(['/repo', 'r1.json', 'reviewer', 'units[0]/reviewer'].join('\0'));
    expect(workflowPinKey('/repo', pin({ path: 'units[1]/reviewer' }))).not.toBe(workflowPinKey('/repo', pin()));
  });

  it('findByPin matches runPath, node and path in the same project only', () => {
    const store = new PendingWorkflowResults();
    store.register('k', thread());
    expect(store.findByPin(pin(), '/tmp/p')?.key).toBe('k');
    expect(store.findByPin(pin({ path: 'units[1]/reviewer' }), '/tmp/p')).toBeUndefined();
    expect(store.findByPin(pin({ node: 'builder' }), '/tmp/p')).toBeUndefined();
    expect(store.findByPin(pin({ runPath: 'r2.json' }), '/tmp/p')).toBeUndefined();
    expect(store.findByPin(pin(), '/other')).toBeUndefined();
    store.unregister('k');
    expect(store.findByPin(pin(), '/tmp/p')).toBeUndefined();
  });

  it('a second valid result in the same turn is RESULT_ALREADY_SUBMITTED; validate_result never hands over', () => {
    const store = new PendingWorkflowResults();
    const key = workflowPinKey('/tmp/p', pin());
    store.register(key, thread());
    const ok = { status: 'finished', verdict: 'approve', findings: [] };
    expect(validateWorkflowResultDraft(key, ok, store)).toEqual([]);
    expect(store.has('t1')).toBe(false);
    expect(submitWorkflowResult('t1', key, ok, store)).toEqual({ accepted: true });
    expect(() => submitWorkflowResult('t1', key, ok, store)).toThrow(expect.objectContaining({ code: RESULT_ALREADY_SUBMITTED }));
    // 2.2.10 (spec-operation `submit-result`): another valid result is refused too, and the accepted one stays.
    const other = { status: 'stopped-early', verdict: 'changes', findings: [] };
    expect(() => submitWorkflowResult('t1', key, other, store)).toThrow(expect.objectContaining({ code: RESULT_ALREADY_SUBMITTED }));
    // A result against the schema is no refusal, also after one was accepted.
    expect(submitWorkflowResult('t1', key, { verdict: 'approve', findings: [] }, store)).toEqual({
      accepted: false,
      problems: [{ path: 'result.status', message: 'required' }],
    });
    expect(store.take('t1')).toEqual({ node: 'reviewer', path: 'units[0]/reviewer', status: 'finished', result: ok });
    expect(store.take('t1')).toBeUndefined();
  });

  it('an invalid result comes back as problems[] and is not handed over', () => {
    const store = new PendingWorkflowResults();
    const key = workflowPinKey('/tmp/p', pin());
    store.register(key, thread());
    const answer = submitWorkflowResult('t1', key, { verdict: 'approve', findings: [] }, store);
    expect(answer).toEqual({ accepted: false, problems: [{ path: 'result.status', message: 'required' }] });
    expect(validateWorkflowResultDraft(key, { verdict: 'approve', findings: [] }, store)).toEqual([{ path: 'result.status', message: 'required' }]);
    expect(store.has('t1')).toBe(false);
  });

  it('a `finished` result needs no change in the tree: there is no NO_CHANGES refusal', () => {
    const store = new PendingWorkflowResults();
    const key = workflowPinKey('/tmp/p', pin({ node: 'builder', path: 'units[0]/builder' }));
    store.register(key, thread({ pin: pin({ node: 'builder', path: 'units[0]/builder' }), resultSchema: { type: 'object' } }));
    expect(submitWorkflowResult('t2', key, { status: 'finished' }, store)).toEqual({ accepted: true });
    expect(store.take('t2')).toMatchObject({ node: 'builder', status: 'finished' });
  });

  it('outside a loop instance submit_result and validate_result refuse NOT_FOUND', () => {
    const store = new PendingWorkflowResults();
    expect(() => submitWorkflowResult('t', 'missing', { status: 'finished' }, store)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => validateWorkflowResultDraft('missing', { status: 'finished' }, store)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});
