/**
 * 2.1.129 (M66 L5 `k4f5501k`, `vhzwphy5`) — the instance tree of a run built
 * from the paths of `nodes`: containers by their iterations, kinds read from
 * the instance state, sub-threads placed at their instance.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowRunDetailInstance, WorkflowRunThread } from '../../../shared/workflow-runs.js';
import { workflowInstanceOutcome } from '../../../shared/workflow-node-presentation.js';
import { workflowInstanceTree, workflowInstanceTreePaths, workflowThreadsByInstance } from './WorkflowInstanceTree.js';

const nodes = (n: Record<string, WorkflowRunDetailInstance>) => n;

describe('workflowInstanceTree (2.1.129)', () => {
  it('nests instances under the iterations of their containers, in recorded order, iterations by index', () => {
    const tree = workflowInstanceTree(
      nodes({
        plan: { status: 'done' },
        stages: { status: 'running', items: ['a', 'b'] },
        'stages[1]/executor': { status: 'running' },
        'stages[0]/executor': { status: 'done' },
        'stages[0]/commit': { status: 'done', commitSha: 'c0ffee00' },
      }),
    );
    expect(tree.map((n) => [n.path, n.kind])).toEqual([
      ['plan', 'node'],
      ['stages', 'forEach'],
    ]);
    const stages = tree[1]!;
    expect(stages.iterations.map((it) => it.path)).toEqual(['stages[0]', 'stages[1]']);
    expect(stages.iterations[0]!.children.map((c) => c.path)).toEqual(['stages[0]/executor', 'stages[0]/commit']);
    expect(stages.iterations[0]!.children[1]!.state?.commitSha).toBe('c0ffee00');
  });

  it('reads a `loop` from `round` / `repeats`, and a container known only through its iterations as `container`', () => {
    const tree = workflowInstanceTree(
      nodes({
        fix: { status: 'running', round: 0, repeats: 0 },
        'fix[0]/builder': { status: 'running' },
        'outer[2]/inner': { status: 'pending' },
      }),
    );
    expect(tree.map((n) => [n.path, n.kind, n.state === null])).toEqual([
      ['fix', 'loop', false],
      ['outer', 'container', true],
    ]);
    expect(tree[1]!.iterations[0]!.index).toBe(2);
  });

  it('keeps the state recorded under an iteration\'s own path on that iteration', () => {
    const tree = workflowInstanceTree(nodes({ waves: { status: 'running', items: [1] }, 'waves[0]': { status: 'done' } }));
    expect(tree[0]!.iterations[0]!.state?.status).toBe('done');
  });

  it('M73: a `checks` instance shows its port, at `fail` the command\'s `id` and exit code of its finding', () => {
    expect(workflowInstanceOutcome({ status: 'done', findings: [] })).toBe('pass');
    expect(workflowInstanceOutcome({ status: 'done', findings: [{ from: 'check', id: 'lint', exit: 2, text: 'x' }] })).toBe('fail · lint · exit 2');
    expect(workflowInstanceOutcome({ status: 'done', findings: [{ from: 'check', id: 'lint', text: 'limit czasu' }] })).toBe('fail · lint · limit czasu');
    // Not left yet, or no `checks` instance: no outcome.
    expect(workflowInstanceOutcome({ status: 'running' })).toBeNull();
    expect(workflowInstanceOutcome({ status: 'done', commitSha: 'c0ffee00' })).toBeNull();
  });

  it('places sub-threads at their instance and lists the rest as unplaced', () => {
    const tree = workflowInstanceTree(nodes({ a: { status: 'done' }, 'l[0]/b': { status: 'running' } }));
    expect([...workflowInstanceTreePaths(tree)].sort()).toEqual(['a', 'l', 'l[0]/b']);
    const t = (threadId: string, path: string): WorkflowRunThread => ({ threadId, title: null, node: path.split('/').at(-1)!, path, createdAt: '2026-12-09T00:00:00Z' });
    const placed = workflowThreadsByInstance(tree, [t('t1', 'a'), t('t2', 'l[0]/b'), t('t3', 'x[0]/b')]);
    expect(placed.at.get('a')?.map((x) => x.threadId)).toEqual(['t1']);
    expect(placed.at.get('l[0]/b')?.map((x) => x.threadId)).toEqual(['t2']);
    expect(placed.unplaced.map((x) => x.threadId)).toEqual(['t3']);
  });
});
