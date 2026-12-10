/**
 * 2.1.129 — M66 (Workflow Runs): the walk of the description graph — instance
 * paths, `cursor` and `nodes` on every transition, `branch`, `forEach`
 * (frozen items, `as` / `$index` / `$isLast` / `$path`), `loop` (round,
 * repeats, `max` incl. `settings.<key>`, `@break` / `@continue`,
 * `exhausted`) and the ports without an edge (`qkwk4tui`, `k9w6q5f0`,
 * `rj12047l`, `977hk73a`).
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import { resolvePath, type WorkflowDescriptionEdge, type WorkflowDescriptionNode } from './description.js';
import {
  answerInstance,
  enterAt,
  lastRepeatableBefore,
  leaveNode,
  loopMax,
  startWalk,
  type GraphWalk,
  type WalkDescription,
  type WalkStep,
} from './graph-walk.js';
import { newWorkflowRunFile } from './run-file.js';

const agent = (prompt = 'work'): WorkflowDescriptionNode => ({ type: 'context-agent', contextType: 'chat', prompt, result: { type: 'object' } });

function desc(entry: string, nodes: Record<string, WorkflowDescriptionNode>, edges: WorkflowDescriptionEdge[] = []): WalkDescription {
  return { inputs: { brief: { type: 'artifact', kind: 'briefs' } }, entry, nodes, edges };
}

function walkOf(description: WalkDescription, settings: Record<string, unknown> = {}): GraphWalk & { writes: WorkflowRunFile[] } {
  const file = newWorkflowRunFile({
    id: 'r1',
    workflowProject: 'wf',
    source: { release: '1.0.0', releaseSha: 'abc' },
    input: { kind: 'briefs', projectId: 'p', path: 'b.md' },
    createdBy: 'me',
    baseSha: 'base',
    settings,
  });
  const writes: WorkflowRunFile[] = [];
  return { description, file, writes, onTransition: (f) => writes.push(structuredClone(f)) };
}

function node(step: WalkStep): Extract<WalkStep, { kind: 'node' }> {
  if (step.kind !== 'node') throw new Error(`expected a node, got ${JSON.stringify(step)}`);
  return step;
}

describe('graph walk — a plain sequence', () => {
  it('enters the entry, writes cursor and nodes on every transition, and a port without an edge at the top level ends the run', () => {
    const w = walkOf(desc('a', { a: agent(), b: agent() }, [{ from: 'a', port: 'next', to: 'b' }]));
    const a = node(startWalk(w));
    expect(a).toMatchObject({ at: 'a', nodeId: 'a' });
    expect(w.file.cursor).toBe('a');
    expect(w.file.nodes.a).toEqual({ status: 'running' });
    expect(w.writes.at(-1)!.cursor).toBe('a');

    const b = node(leaveNode(w, 'a', 'next', { result: { status: 'finished', x: 1 } }));
    expect(b.at).toBe('b');
    expect(w.file.nodes.a).toEqual({ status: 'done', result: { status: 'finished', x: 1 } });
    expect(w.file.cursor).toBe('b');

    expect(leaveNode(w, 'b', 'next', { result: { status: 'finished' } })).toEqual({ kind: 'end' });
    expect(Object.keys(w.file.nodes)).toEqual(['a', 'b']);
    expect(w.file.nodes.b!.status).toBe('done');
    // Every move reached the file through the hook.
    expect(w.writes.length).toBeGreaterThanOrEqual(5);
  });

  it('runs the checkpoint hook before every node it enters', () => {
    const w = walkOf(desc('a', { a: agent() }));
    w.beforeNode = () => {
      throw new Error('stopped');
    };
    expect(() => startWalk(w)).toThrow('stopped');
    // The cursor stands on the node entered; the checkpoint wrote nothing in its instance.
    expect(w.file.cursor).toBe('a');
    expect(w.file.nodes.a).toBeUndefined();
  });

  it('a stop between two nodes leaves the cursor on the next one, and the walk enters it again from there', () => {
    const w = walkOf(desc('a', { a: agent(), b: agent() }, [{ from: 'a', port: 'next', to: 'b' }]));
    node(startWalk(w));
    w.beforeNode = () => {
      throw new Error('stopped');
    };
    expect(() => leaveNode(w, 'a', 'next', { result: { status: 'finished' } })).toThrow('stopped');
    expect(w.file.nodes.a!.status).toBe('done');
    expect(w.file.cursor).toBe('b');
    expect(w.file.nodes.b).toBeUndefined();
    w.beforeNode = undefined;
    expect(node(enterAt(w, w.file.cursor!)).at).toBe('b');
    expect(w.file.nodes.b).toEqual({ status: 'running' });
  });

  it('a stop on the way out of a forEach or a loop leaves the cursor on the node after the container', () => {
    for (const container of [
      { type: 'forEach', items: 'settings.list', as: 'item', body: { entry: 'x', nodes: { x: agent() } } },
      { type: 'loop', max: 3, body: { entry: 'x', nodes: { x: agent() }, edges: [{ from: 'x', port: 'next', to: '@break' }] } },
    ] as WorkflowDescriptionNode[]) {
      const w = walkOf(desc('c', { c: container, after: agent() }, [{ from: 'c', port: 'next', to: 'after' }]), { list: ['one'] });
      const x = node(startWalk(w));
      w.beforeNode = () => {
        throw new Error('stopped');
      };
      expect(() => leaveNode(w, x.at, 'next', { result: { status: 'finished' } })).toThrow('stopped');
      expect(w.file.nodes.c!.status).toBe('done');
      expect(w.file.cursor).toBe('after');
      w.beforeNode = undefined;
      expect(node(enterAt(w, w.file.cursor!)).at).toBe('after');
    }
  });

  it('an instance entered anew is running before its checkpoint, so a stop there never reads as a closing', () => {
    const w = walkOf(desc('a', { a: agent() }));
    node(startWalk(w));
    expect(leaveNode(w, 'a', 'next', { result: { status: 'finished' } })).toEqual({ kind: 'end' });
    w.beforeNode = () => {
      throw new Error('stopped');
    };
    expect(() => enterAt(w, 'a')).toThrow('stopped');
    expect(w.file.cursor).toBe('a');
    expect(w.file.nodes.a!.status).toBe('running');
  });

  it('stops at wait, end, checks and commit nodes for the loop to run them', () => {
    const w = walkOf(
      desc(
        'ask',
        {
          ask: { type: 'wait', reason: 'confirm', question: 'Go on?', gate: true },
          verify: { type: 'checks', kind: 'check' },
          save: { type: 'commit', subject: 's' },
          stop: { type: 'end', reason: 'rejected' },
        },
        [
          { from: 'ask', port: 'approve', to: 'verify' },
          { from: 'ask', port: 'reject', to: 'stop' },
          { from: 'verify', port: 'pass', to: 'save' },
        ],
      ),
    );
    expect(node(startWalk(w)).node.type).toBe('wait');
    expect(node(leaveNode(w, 'ask', 'approve', { result: { answer: 'approve' } })).node.type).toBe('checks');
    expect(node(leaveNode(w, 'verify', 'pass', { findings: [] })).node.type).toBe('commit');
    expect(w.file.nodes.ask).toEqual({ status: 'done', result: { answer: 'approve' } });

    const r = walkOf(w.description);
    startWalk(r);
    const end = node(leaveNode(r, 'ask', 'reject', { result: { answer: 'no' } }));
    expect(end).toMatchObject({ at: 'stop', node: { type: 'end', reason: 'rejected' } });
  });
});

describe('graph walk — branch', () => {
  const description = desc(
    'a',
    { a: agent(), ok: { type: 'branch', predicate: { path: 'nodes.a.ok', equals: true } }, yes: agent(), no: agent() },
    [
      { from: 'a', port: 'next', to: 'ok' },
      { from: 'ok', port: 'true', to: 'yes' },
      { from: 'ok', port: 'false', to: 'no' },
    ],
  );

  it('follows the port of the predicate and records the branch instance as done', () => {
    const w = walkOf(description);
    startWalk(w);
    expect(node(leaveNode(w, 'a', 'next', { result: { ok: true } })).at).toBe('yes');
    expect(w.file.nodes.ok).toEqual({ status: 'done' });

    const v = walkOf(description);
    startWalk(v);
    expect(node(leaveNode(v, 'a', 'next', { result: { ok: false } })).at).toBe('no');
    expect(Object.keys(v.file.nodes)).toEqual(['a', 'ok', 'no']);
  });

  it('a branch port without an edge ends the top-level graph', () => {
    const w = walkOf(desc('a', { a: agent(), ok: { type: 'branch', predicate: { path: 'nodes.a.ok', is: 'nonEmpty' } } }, [{ from: 'a', port: 'next', to: 'ok' }]));
    startWalk(w);
    expect(leaveNode(w, 'a', 'next', { result: {} })).toEqual({ kind: 'end' });
  });
});

describe('graph walk — forEach', () => {
  const description = desc(
    'planner',
    {
      planner: agent(),
      stages: {
        type: 'forEach',
        items: 'nodes.planner.stages',
        as: 'stage',
        where: { path: 'stage.skip', is: 'empty' },
        body: { entry: 'builder', nodes: { builder: agent('Build {{stage.id}}') } },
      },
      final: agent(),
    },
    [
      { from: 'planner', port: 'next', to: 'stages' },
      { from: 'stages', port: 'next', to: 'final' },
    ],
  );

  it('freezes the filtered list and walks one iteration per element, with as/$index/$isLast/$path', () => {
    const w = walkOf(description);
    startWalk(w);
    const first = node(leaveNode(w, 'planner', 'next', { result: { stages: [{ id: 's1' }, { id: 'x', skip: true }, { id: 's2' }] } }));
    expect(first.at).toBe('stages[0]/builder');
    expect(w.file.nodes.stages).toEqual({ status: 'running', items: [{ id: 's1' }, { id: 's2' }] });
    const ctx = (at: string) => ({ description: w.description, file: w.file, at });
    expect(resolvePath('stage.id', ctx(first.at))).toBe('s1');
    expect(resolvePath('$index', ctx(first.at))).toBe(0);
    expect(resolvePath('$isLast', ctx(first.at))).toBe(false);
    expect(resolvePath('$path', ctx(first.at))).toBe('stages[0]');

    const second = node(leaveNode(w, first.at, 'next', { result: { status: 'finished' } }));
    expect(second.at).toBe('stages[1]/builder');
    expect(resolvePath('stage.id', ctx(second.at))).toBe('s2');
    expect(resolvePath('$isLast', ctx(second.at))).toBe(true);

    // The port `next` without an edge ends the iteration; after the last one the forEach leaves through `next`.
    const final = node(leaveNode(w, second.at, 'next', { result: { status: 'finished' } }));
    expect(final.at).toBe('final');
    expect(w.file.nodes.stages!.status).toBe('done');
    expect(Object.keys(w.file.nodes)).toEqual(['planner', 'stages', 'stages[0]/builder', 'stages[1]/builder', 'final']);
  });

  it('an empty list leaves through `next` at once', () => {
    const w = walkOf(description);
    startWalk(w);
    expect(node(leaveNode(w, 'planner', 'next', { result: { stages: [] } })).at).toBe('final');
    expect(w.file.nodes.stages).toEqual({ status: 'done', items: [] });
  });

  it('keeps a frozen list when the forEach is entered again, whatever its source says now', () => {
    const w = walkOf(description);
    startWalk(w);
    leaveNode(w, 'planner', 'next', { result: { stages: [{ id: 's1' }] } });
    w.file.nodes.planner = { status: 'done', result: { stages: [{ id: 'other' }, { id: 'more' }] } };
    delete w.file.nodes['stages[0]/builder'];
    const again = node(enterAt(w, 'stages'));
    expect(again.at).toBe('stages[0]/builder');
    expect(w.file.nodes.stages!.items).toEqual([{ id: 's1' }]);
  });

  it('a resume at an iteration path enters that iteration from its body entry', () => {
    const w = walkOf(description);
    startWalk(w);
    leaveNode(w, 'planner', 'next', { result: { stages: [{ id: 's1' }, { id: 's2' }] } });
    w.file.cursor = 'stages[1]';
    expect(node(startWalk(w)).at).toBe('stages[1]/builder');
  });

  it('a wait port (approve) without an edge ends the iteration of its forEach', () => {
    const w = walkOf(
      desc('each', {
        each: { type: 'forEach', items: 'settings.list', as: 'item', body: { entry: 'gate', nodes: { gate: { type: 'wait', reason: 'ok', question: 'Fine?', gate: true } } } },
      }),
      { list: ['a', 'b'] },
    );
    expect(node(startWalk(w)).at).toBe('each[0]/gate');
    expect(node(leaveNode(w, 'each[0]/gate', 'approve', { result: { answer: 'yes' } })).at).toBe('each[1]/gate');
    expect(leaveNode(w, 'each[1]/gate', 'reject', { result: { answer: 'no' } })).toEqual({ kind: 'end' });
  });
});

describe('graph walk — loop', () => {
  const review = (max: number | string, extraEdges: WorkflowDescriptionEdge[] = []) =>
    desc(
      'rounds',
      {
        rounds: {
          type: 'loop',
          max,
          body: {
            entry: 'review',
            nodes: { review: agent(), ok: { type: 'branch', predicate: { path: 'nodes.review.ok', equals: true } } },
            edges: [{ from: 'review', port: 'next', to: 'ok' }, { from: 'ok', port: 'true', to: '@break' }, ...extraEdges],
          },
        },
        after: agent(),
      },
      [{ from: 'rounds', port: 'next', to: 'after' }],
    );

  it('passes until @break, counting round and repeats; the end of the body starts the next pass', () => {
    const w = walkOf(review(3));
    const p0 = node(startWalk(w));
    expect(p0.at).toBe('rounds[0]/review');
    expect(w.file.nodes.rounds).toEqual({ status: 'running', round: 0, repeats: 0 });
    const p1 = node(leaveNode(w, p0.at, 'next', { result: { ok: false } }));
    expect(p1.at).toBe('rounds[1]/review');
    expect(w.file.nodes.rounds).toEqual({ status: 'running', round: 1, repeats: 1 });
    const ctx = { description: w.description, file: w.file, at: p1.at };
    expect(resolvePath('loop.round', ctx)).toBe(1);
    expect(resolvePath('previous.nodes.review.ok', ctx)).toBe(false);

    expect(node(leaveNode(w, p1.at, 'next', { result: { ok: true } })).at).toBe('after');
    expect(w.file.nodes.rounds).toEqual({ status: 'done', round: 1, repeats: 1 });
  });

  it('@continue starts the next pass', () => {
    const w = walkOf(review(3, [{ from: 'ok', port: 'false', to: '@continue' }]));
    const p0 = node(startWalk(w));
    expect(node(leaveNode(w, p0.at, 'next', { result: { ok: false } })).at).toBe('rounds[1]/review');
  });

  it('a repeat over max (a settings path) leaves through `exhausted` along its edge', () => {
    const d = review('settings.maxRounds');
    (d.edges as WorkflowDescriptionEdge[]).push({ from: 'rounds', port: 'exhausted', to: 'save' });
    (d.nodes as Record<string, WorkflowDescriptionNode>).save = agent();
    const w = walkOf(d, { maxRounds: 1 });
    expect(loopMax(w, 'rounds')).toBe(1);
    const p0 = node(startWalk(w));
    const p1 = node(leaveNode(w, p0.at, 'next', { result: { ok: false } }));
    expect(node(leaveNode(w, p1.at, 'next', { result: { ok: false } })).at).toBe('save');
    expect(w.file.nodes.rounds).toEqual({ status: 'done', round: 1, repeats: 1 });
  });

  it('`exhausted` without an edge is `waiting: max-rounds`; the answer resets the repeats, not the round', () => {
    const w = walkOf(review(1));
    const p0 = node(startWalk(w));
    const p1 = node(leaveNode(w, p0.at, 'next', { result: { ok: false } }));
    const waiting = leaveNode(w, p1.at, 'next', { result: { ok: false } });
    expect(waiting).toMatchObject({ kind: 'waiting', at: 'rounds', reason: 'max-rounds' });
    expect(w.file.cursor).toBe('rounds');
    expect(w.file.nodes.rounds).toEqual({ status: 'running', round: 1, repeats: 1 });

    const p2 = node(answerInstance(w, 'rounds', { answer: 'go on', question: waiting.kind === 'waiting' ? waiting.question : '', reason: 'max-rounds' }));
    expect(p2.at).toBe('rounds[2]/review');
    expect(w.file.nodes.rounds).toEqual({ status: 'running', round: 2, repeats: 1 });
    expect(leaveNode(w, p2.at, 'next', { result: { ok: false } })).toMatchObject({ kind: 'waiting', reason: 'max-rounds' });
  });

  it('max 0 allows the first pass only', () => {
    const w = walkOf(review(0));
    const p0 = node(startWalk(w));
    expect(leaveNode(w, p0.at, 'next', { result: { ok: false } })).toMatchObject({ kind: 'waiting', reason: 'max-rounds' });
  });
});

describe('graph walk — ports without an edge', () => {
  it('`fail` of checks is `waiting: checks-failed` with the findings in the question; the answer runs the checks again', () => {
    const w = walkOf(desc('verify', { verify: { type: 'checks', kind: 'check' }, save: { type: 'commit', subject: 's' } }, [{ from: 'verify', port: 'pass', to: 'save' }]));
    startWalk(w);
    const step = leaveNode(w, 'verify', 'fail', { findings: [{ from: 'check', id: 'test', exit: 1, text: 'test failed: 2 errors' }] });
    expect(step).toMatchObject({ kind: 'waiting', at: 'verify', reason: 'checks-failed' });
    expect(step.kind === 'waiting' && step.question).toContain('test: test failed: 2 errors');
    expect(w.file.nodes.verify!.status).toBe('running');
    expect(w.file.cursor).toBe('verify');
    expect(node(enterAt(w, 'verify')).at).toBe('verify');
    expect(node(leaveNode(w, 'verify', 'pass', { findings: [] })).at).toBe('save');
  });

  it('`fail` with an edge follows it', () => {
    const w = walkOf(desc('verify', { verify: { type: 'checks', kind: 'check' }, fix: agent() }, [{ from: 'verify', port: 'fail', to: 'fix' }]));
    startWalk(w);
    expect(node(leaveNode(w, 'verify', 'fail', { findings: [{ from: 'check', text: 'red' }] })).at).toBe('fix');
    expect(w.file.nodes.verify).toEqual({ status: 'done', findings: [{ from: 'check', text: 'red' }] });
  });

  it('`empty` of commit is `waiting: no-changes`; the answer repeats the last context agent before it in the iteration', () => {
    const w = walkOf(
      desc('each', {
        each: {
          type: 'forEach',
          items: 'settings.list',
          as: 'item',
          body: {
            entry: 'plan',
            nodes: { plan: agent(), build: agent(), save: { type: 'commit', subject: 's' } },
            edges: [
              { from: 'plan', port: 'next', to: 'build' },
              { from: 'build', port: 'next', to: 'save' },
            ],
          },
        },
      }),
      { list: ['a'] },
    );
    startWalk(w);
    leaveNode(w, 'each[0]/plan', 'next', { result: {} });
    leaveNode(w, 'each[0]/build', 'next', { result: {} });
    const step = leaveNode(w, 'each[0]/save', 'empty');
    expect(step).toMatchObject({ kind: 'waiting', at: 'each[0]/save', reason: 'no-changes' });
    expect(w.file.nodes['each[0]/save']!.status).toBe('running');
    const again = lastRepeatableBefore(w, 'each[0]/save');
    expect(again).toBe('each[0]/build');
    expect(node(enterAt(w, again!)).at).toBe('each[0]/build');
    expect(node(leaveNode(w, 'each[0]/build', 'next', { result: {} })).at).toBe('each[0]/save');
  });

  it('`next`, `true`, `false`, `pass` and `answer` without an edge end their container', () => {
    const w = walkOf(
      desc(
        'rounds',
        {
          rounds: {
            type: 'loop',
            max: 1,
            body: {
              entry: 'ask',
              nodes: { ask: { type: 'wait', reason: 'note', question: 'Note?' }, verify: { type: 'checks', kind: 'check' } },
              edges: [{ from: 'ask', port: 'answer', to: 'verify' }],
            },
          },
          last: agent(),
        },
        [{ from: 'rounds', port: 'exhausted', to: 'last' }],
      ),
    );
    expect(node(startWalk(w)).at).toBe('rounds[0]/ask');
    leaveNode(w, 'rounds[0]/ask', 'answer', { result: { answer: 'x' } });
    // `pass` without an edge ends the pass; the next one starts.
    expect(node(leaveNode(w, 'rounds[0]/verify', 'pass', { findings: [] })).at).toBe('rounds[1]/ask');
    leaveNode(w, 'rounds[1]/ask', 'answer', { result: { answer: 'y' } });
    expect(node(leaveNode(w, 'rounds[1]/verify', 'pass', { findings: [] })).at).toBe('last');
  });
});
