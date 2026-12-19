/**
 * 2.1.129 — M66 (Workflow Runs): the loop over the description graph — `wait`
 * and `end` nodes, the engine's reasons of `waiting` and the effects of their
 * answers, `decisions[]`, an answer on a tree without the working layer, and
 * the closing (`qkwk4tui`, `k9w6q5f0`, `2cfcivj6`, `st109le9`, `1pt9rpzs`).
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowDescriptionEdge, WorkflowDescriptionNode } from './description.js';
import { answerInstance, decisionContextAt, leaveNode, startWalk, type GraphWalk, type WalkDescription, type WalkStep } from './graph-walk.js';
import { answerWaiting, checkCommandsOf, engineAnswerBlock, GATE_ANSWER_HINT, gateAnswerPort, markRunDone, type LoopStep } from './loop.js';
import { nodeTypeEntry, type WorkflowNodeServices } from './node-types.js';
import { durableLayer, newWorkflowRunFile, parseWorkflowRunFile, serializeWorkflowRunFile } from './run-file.js';

const agent = (prompt = 'work'): WorkflowDescriptionNode => ({ type: 'context-agent', contextType: 'chat', prompt, result: { type: 'object' } });
const NOW = new Date('2026-12-09T12:00:00.000Z');

function desc(entry: string, nodes: Record<string, WorkflowDescriptionNode>, edges: WorkflowDescriptionEdge[] = []): WalkDescription {
  return { inputs: { brief: { type: 'artifact', kind: 'briefs' } }, entry, nodes, edges };
}

function walkOf(description: WalkDescription, settings: Record<string, unknown> = {}): GraphWalk {
  const file = newWorkflowRunFile({
    id: 'r1',
    workflowProject: 'wf',
    source: { release: '1.0.0', releaseSha: 'abc' },
    input: { kind: 'briefs', projectId: 'p', path: 'b.md' },
    createdBy: 'me',
    baseSha: 'base',
    settings,
  });
  return { description, file };
}

function node(step: LoopStep): Extract<WalkStep, { kind: 'node' }> {
  if (step.kind !== 'node') throw new Error(`expected a node, got ${JSON.stringify(step)}`);
  return step;
}

/** The outcome of the executor of the instance `at` at its entry (the `wait` type's needs no service). */
async function executeAt(w: GraphWalk, at: string, n: WorkflowDescriptionNode) {
  return nodeTypeEntry(n.type)!.executor.execute({
    ...decisionContextAt(w, at, n, { kind: 'enter' }),
    services: {} as WorkflowNodeServices,
    signal: new AbortController().signal,
  });
}

function wait(w: GraphWalk, at: string, reason: string, question: string): void {
  w.file.waiting = { at, since: 'then', reason, question };
  w.file.cursor = at;
}

describe('wait node (M66 qkwk4tui, 2cfcivj6)', () => {
  const d = desc(
    'ask',
    {
      ask: { type: 'wait', reason: 'confirm', question: 'Go on with {{input.brief}}?' },
      after: agent(),
    },
    [{ from: 'ask', port: 'answer', to: 'after' }],
  );

  it('writes its reason and its question rendered at the instance', async () => {
    const w = walkOf(d);
    const s = node(startWalk(w));
    expect(s.node.type).toBe('wait');
    expect(await executeAt(w, s.at, s.node)).toEqual({ kind: 'waiting', reason: 'confirm', question: 'Go on with b.md?' });
  });

  it('the answer is its data `{ answer }` and leaves through `answer`; the decision is recorded', () => {
    const w = walkOf(d);
    startWalk(w);
    wait(w, 'ask', 'confirm', 'Go on with b.md?');
    const answered = answerWaiting(w, 'yes, go', { freshTree: false, now: NOW });
    expect(answered.promptBlock).toBeNull();
    expect(w.file.waiting).toBeNull();
    expect(w.file.decisions).toEqual([{ at: 'ask', reason: 'confirm', question: 'Go on with b.md?', answer: 'yes, go', answeredAt: NOW.toISOString(), answeredBy: 'user' }]);
    expect(node(answered.move()).at).toBe('after');
    expect(w.file.nodes.ask).toEqual({ status: 'done', result: { answer: 'yes, go' } });
  });

  it('a gate picks `approve` or `reject` from the answer, and asks again when it is neither', async () => {
    const g = desc(
      'gate',
      {
        gate: { type: 'wait', reason: 'review-plan', question: 'Plan ready.', gate: true },
        go: agent(),
        stop: { type: 'end', reason: 'rejected' },
      },
      [
        { from: 'gate', port: 'approve', to: 'go' },
        { from: 'gate', port: 'reject', to: 'stop' },
      ],
    );
    const w = walkOf(g);
    const s = node(startWalk(w));
    const out = await executeAt(w, 'gate', s.node);
    if (out.kind !== 'waiting') throw new Error('waiting expected');
    const q = out.question;
    expect(q).toBe(`Plan ready. ${GATE_ANSWER_HINT}`);

    const again = answerInstance(w, 'gate', { answer: 'maybe later', question: q, reason: 'review-plan' });
    expect(again).toMatchObject({ kind: 'waiting', at: 'gate', reason: 'review-plan' });
    if (again.kind === 'waiting') expect(again.question).toContain('neither approves nor rejects');

    const rejected = node(answerInstance(w, 'gate', { answer: 'Nie, zatrzymaj', question: q, reason: 'review-plan' }));
    expect(rejected.at).toBe('stop');
    expect(w.file.nodes.gate!.result).toEqual({ answer: 'Nie, zatrzymaj' });

    const w2 = walkOf(g);
    startWalk(w2);
    expect(node(answerInstance(w2, 'gate', { answer: 'approve', question: q, reason: 'review-plan' })).at).toBe('go');
    expect(gateAnswerPort('Tak, dalej')).toBe('approve');
  });

  it('a port without an edge after the answer ends the top-level graph as `end` without a reason', () => {
    const w = walkOf(desc('ask', { ask: { type: 'wait', reason: 'confirm', question: 'Done?' } }));
    startWalk(w);
    wait(w, 'ask', 'confirm', 'Done?');
    expect(answerWaiting(w, 'ok', { freshTree: false, now: NOW }).move()).toEqual({ kind: 'end' });
  });
});

describe('end node and the closing (M66 st109le9)', () => {
  it('the walk stops at `end`; the closing writes done, endReason and no cursor', () => {
    const w = walkOf(desc('a', { a: agent(), stop: { type: 'end', reason: 'nothing-to-do' } }, [{ from: 'a', port: 'next', to: 'stop' }]));
    startWalk(w);
    const end = node(leaveNode(w, 'a', 'next', { result: { status: 'finished' } }));
    expect(end).toMatchObject({ at: 'stop', node: { type: 'end', reason: 'nothing-to-do' } });
    markRunDone(w.file, end.at, 'nothing-to-do', NOW);
    expect(w.file).toMatchObject({ done: true, endReason: 'nothing-to-do', finishedAt: NOW.toISOString(), cursor: null, treeSnapshot: null });
    expect(w.file.nodes.stop).toEqual({ status: 'done' });
  });

  it('the end of the top-level graph closes without a reason', () => {
    const w = walkOf(desc('a', { a: agent() }));
    startWalk(w);
    expect(leaveNode(w, 'a', 'next', { result: { status: 'finished' } })).toEqual({ kind: 'end' });
    markRunDone(w.file, null, null, NOW);
    expect(w.file).toMatchObject({ done: true, endReason: null, finishedAt: NOW.toISOString(), cursor: null });
  });

  it('`finishedAt` is written beside `done: true`, after `endReason`, and survives the file round trip (M66 vhzwphy5)', () => {
    const w = walkOf(desc('a', { a: agent() }));
    startWalk(w);
    expect(w.file.finishedAt).toBeUndefined();
    markRunDone(w.file, null, 'finished', NOW);
    const text = serializeWorkflowRunFile(w.file);
    const keys = Object.keys(JSON.parse(text) as Record<string, unknown>);
    expect(keys.slice(-3)).toEqual(['endReason', 'done', 'finishedAt']);
    expect(parseWorkflowRunFile(text)).toMatchObject({ done: true, endReason: 'finished', finishedAt: NOW.toISOString(), $schemaVersion: 3 });
  });

  it('a file without `finishedAt` reads fine — an unknown end, not a read error (M66 vhzwphy5)', () => {
    const w = walkOf(desc('a', { a: agent() }));
    const open = serializeWorkflowRunFile(w.file);
    expect(open).not.toContain('finishedAt');
    expect(parseWorkflowRunFile(open).finishedAt).toBeUndefined();
    // A done file from before the field: `done: true` without `finishedAt`.
    const old = JSON.parse(open) as Record<string, unknown>;
    old.done = true;
    old.endReason = 'finished';
    const read = parseWorkflowRunFile(JSON.stringify(old));
    expect(read).toMatchObject({ done: true, endReason: 'finished', $schemaVersion: 3 });
    expect(read.finishedAt).toBeUndefined();
  });
});

describe('answers to the engine reasons (M66 2cfcivj6, k9w6q5f0)', () => {
  it('`checks-failed` (port `fail` without an edge) repeats the checks; the answer goes to the next agent prompt', () => {
    const w = walkOf(desc('build', { build: agent(), verify: { type: 'checks', kind: 'check' } }, [{ from: 'build', port: 'next', to: 'verify' }]));
    startWalk(w);
    leaveNode(w, 'build', 'next', { result: { status: 'finished' } });
    const failed = leaveNode(w, 'verify', 'fail', { findings: [{ from: 'check', id: 'tsc', exit: 2, text: 'red' }] });
    expect(failed).toMatchObject({ kind: 'waiting', at: 'verify', reason: 'checks-failed' });
    if (failed.kind !== 'waiting') return;
    wait(w, failed.at, failed.reason, failed.question);
    const answered = answerWaiting(w, 'fixed the env', { freshTree: false, now: NOW });
    expect(answered.promptBlock).toBe(engineAnswerBlock(failed.question, 'fixed the env'));
    expect(node(answered.move()).at).toBe('verify');
  });

  it('`max-rounds` (port `exhausted` without an edge) resets the repeats and starts the next pass', () => {
    const w = walkOf(desc('rounds', { rounds: { type: 'loop', max: 'settings.maxRounds', body: { entry: 'fix', nodes: { fix: agent() } } } }), { maxRounds: 0 });
    node(startWalk(w));
    const exhausted = leaveNode(w, 'rounds[0]/fix', 'next', { result: { status: 'finished' } });
    expect(exhausted).toMatchObject({ kind: 'waiting', at: 'rounds', reason: 'max-rounds' });
    if (exhausted.kind !== 'waiting') return;
    wait(w, 'rounds', 'max-rounds', exhausted.question);
    const next = node(answerWaiting(w, 'one more', { freshTree: false, now: NOW }).move());
    expect(next.at).toBe('rounds[1]/fix');
    expect(w.file.nodes.rounds).toMatchObject({ round: 1, repeats: 1 });
  });

  it('`no-changes` (port `empty` without an edge) repeats the last agent before the commit, then the commit', () => {
    const w = walkOf(
      desc('a', { a: agent(), b: agent(), save: { type: 'commit', subject: 's' } }, [
        { from: 'a', port: 'next', to: 'b' },
        { from: 'b', port: 'next', to: 'save' },
      ]),
    );
    startWalk(w);
    leaveNode(w, 'a', 'next', { result: { status: 'finished' } });
    leaveNode(w, 'b', 'next', { result: { status: 'finished' } });
    const empty = leaveNode(w, 'save', 'empty');
    expect(empty).toMatchObject({ kind: 'waiting', at: 'save', reason: 'no-changes' });
    if (empty.kind !== 'waiting') return;
    wait(w, 'save', 'no-changes', empty.question);
    const again = node(answerWaiting(w, 'mark the brief', { freshTree: false, now: NOW }).move());
    expect(again.at).toBe('b');
    expect(node(leaveNode(w, 'b', 'next', { result: { status: 'finished' } })).at).toBe('save');
  });

  it('`unclear-state` takes the tree as expected and repeats the instance; `no-valid-result` and `role-question` start it anew', () => {
    for (const reason of ['unclear-state', 'no-valid-result', 'role-question']) {
      const w = walkOf(desc('a', { a: agent() }));
      startWalk(w);
      wait(w, 'a', reason, 'What now?');
      const answered = answerWaiting(w, 'go', { freshTree: false, now: NOW });
      expect(answered.acceptState).toBe(reason === 'unclear-state');
      expect(answered.promptBlock).toBe(engineAnswerBlock('What now?', 'go'));
      expect(node(answered.move()).at).toBe('a');
      expect(w.file.decisions.at(-1)).toMatchObject({ at: 'a', reason, answer: 'go' });
    }
  });

  it('an `unclear-state` of the closing at a finished instance closes again', () => {
    const w = walkOf(desc('a', { a: agent() }));
    startWalk(w);
    leaveNode(w, 'a', 'next', { result: { status: 'finished' } });
    wait(w, 'a', 'unclear-state', 'Uncommitted changes at the end.');
    expect(answerWaiting(w, 'fine', { freshTree: false, now: NOW }).move()).toEqual({ kind: 'end' });
  });
});

describe('an answer without the working layer (M66 1pt9rpzs, 2cfcivj6)', () => {
  const d = desc('units', {
    units: {
      type: 'forEach',
      items: 'settings.units',
      as: 'unit',
      body: {
        entry: 'build',
        nodes: { build: agent(), ok: { type: 'wait', reason: 'confirm', question: 'Unit {{unit}} fine?' } },
        edges: [{ from: 'build', port: 'next', to: 'ok' }],
      },
    },
  });

  function waitingFromCommit(): { w: GraphWalk; durable: WorkflowRunFile } {
    const w = walkOf(d, { units: ['u1', 'u2'] });
    startWalk(w);
    leaveNode(w, 'units[0]/build', 'next', { result: { status: 'finished' } });
    wait(w, 'units[0]/ok', 'confirm', 'Unit u1 fine?');
    return { w, durable: durableLayer(w.file) };
  }

  it('repeats the iteration of the waiting instance from its start; the wait node takes its answer when the walk comes back', () => {
    const { durable } = waitingFromCommit();
    const w: GraphWalk = { description: d, file: durable };
    const answered = answerWaiting(w, 'yes', { freshTree: true, now: NOW });
    expect(w.file.cursor).toBe('units[0]');
    expect(w.file.nodes['units[0]/build']).toBeUndefined();
    expect(w.file.nodes.units!.items).toEqual(['u1', 'u2']);
    expect(w.file.decisions).toHaveLength(1);
    expect(answered.waitAnswer).toEqual({ at: 'units[0]/ok', answer: 'yes', question: 'Unit u1 fine?', reason: 'confirm' });
    expect(node(answered.move()).at).toBe('units[0]/build');
  });

  it('an engine reason repeats the iteration with the answer in the first agent prompt', () => {
    const { durable } = waitingFromCommit();
    durable.waiting = { at: 'units[0]/build', since: 'then', reason: 'role-question', question: 'Which file?' };
    durable.cursor = 'units[0]/build';
    const w: GraphWalk = { description: d, file: durable };
    const answered = answerWaiting(w, 'a.ts', { freshTree: true, now: NOW });
    expect(answered.promptBlock).toBe(engineAnswerBlock('Which file?', 'a.ts'));
    expect(answered.waitAnswer).toBeNull();
    expect(node(answered.move()).at).toBe('units[0]/build');
  });
});

describe('checks of a kind (M66 rj12047l)', () => {
  it('are the commands of the kind from the run command set, in the registry order', () => {
    const settings = {
      commands: [
        { id: 'lint', kind: 'check', run: 'npm run lint', timeoutSeconds: 60 },
        { id: 'deps', kind: 'setup', run: 'npm ci', timeoutSeconds: 600 },
        { id: 'types', kind: 'check', run: 'tsc', timeoutSeconds: 120 },
      ],
    };
    expect(checkCommandsOf(settings, 'check')).toEqual([
      { name: 'lint', run: 'npm run lint', timeoutSeconds: 60 },
      { name: 'types', run: 'tsc', timeoutSeconds: 120 },
    ]);
    expect(checkCommandsOf({}, 'check')).toEqual([]);
  });
});
