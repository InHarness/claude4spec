/**
 * 2.1.122 — M66 (Workflow Runs): the description `c4s-workflow/1` — node ids
 * unique across containers and `all.nodes.<id>` from any container at
 * registration (`j50xaclv`), and the value of `all.nodes.<id>.<field>`
 * (`metjxutm`).
 */
import { describe, expect, it } from 'vitest';
import {
  containerDominators,
  descriptionAllNodesPathProblems,
  descriptionNodeIdProblems,
  descriptionPathRuleProblems,
  evaluateAllNodes,
  renderAllNodesPlaceholders,
  runFileNodeInstances,
  workflowDescriptionProblems,
  type WorkflowDescription,
  type WorkflowDescriptionNode,
  type WorkflowNodeInstance,
} from './description.js';
import { workflowDeclarationProblems } from './registry.js';
import { BRIEF_IMPLEMENTATION_WORKFLOW } from '../implementations/workflow.js';

const agent = (prompt: string, fields: string[] = ['deviations']): WorkflowDescriptionNode => ({
  type: 'context-agent',
  contextType: 'chat',
  prompt,
  result: { type: 'object', properties: Object.fromEntries(fields.map((f) => [f, { type: 'array' }])) },
});

function description(over: Partial<WorkflowDescription> = {}): WorkflowDescription {
  return {
    $schema: 'c4s-workflow/1',
    name: 'demo-flow',
    inputs: { brief: { type: 'artifact', kind: 'brief' } },
    commitRepository: 'code',
    entry: 'planner',
    nodes: {
      planner: agent('Plan {{input.brief}}', ['stages']),
      // The reviewer reads the builders of a descendant body, before (and also without) any run of it.
      reviewer: agent('Deviations so far: {{all.nodes.builder.deviations}}', ['verdict']),
      stages: {
        type: 'forEach',
        items: 'nodes.planner.stages',
        as: 'stage',
        body: {
          entry: 'rounds',
          nodes: {
            rounds: {
              type: 'loop',
              max: 'settings.demo.maxRounds',
              body: { entry: 'builder', nodes: { builder: agent('Build {{stage.id}}'), commitUnit: { type: 'commit', subject: 'unit {{stage.id}}' } } },
            },
          },
        },
      },
      done: { type: 'end' },
    },
    outputs: { decisions: 'all.nodes.builder.deviations' },
    ...over,
  };
}

describe('description registration (M66 j50xaclv)', () => {
  it('admits all.nodes.<id> naming a node of a descendant container, with no precedence, in a prompt and in outputs', () => {
    expect(workflowDescriptionProblems(description())).toEqual([]);
  });

  it('admits all.nodes.<id> read from inside a body that names a node of the top level or an ancestor', () => {
    const d = description();
    const stages = d.nodes.stages as Extract<WorkflowDescriptionNode, { type: 'forEach' }>;
    const inner = {
      ...stages,
      body: { ...stages.body, nodes: { ...stages.body.nodes, note: agent('{{#all.nodes.reviewer.verdict}}seen{{/all.nodes.reviewer.verdict}}') } },
    };
    expect(descriptionAllNodesPathProblems({ ...d, nodes: { ...d.nodes, stages: inner } })).toEqual([]);
  });

  it('refuses a node id repeated in different containers (builder at the top level and in a forEach body)', () => {
    const d = description();
    const problems = descriptionNodeIdProblems({ ...d, nodes: { ...d.nodes, builder: agent('top') } });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/node id builder is declared 2 times/);
    expect(problems[0]).toMatch(/the top level/);
    expect(problems[0]).toMatch(/stages\/rounds/);
  });

  it('refuses all.nodes naming an unknown node, a field outside its result, a node without result and a deeper field', () => {
    const d = description({
      nodes: {
        ...description().nodes,
        reviewer: agent('{{all.nodes.ghost.x}} {{all.nodes.builder.nope}} {{all.nodes.done.x}} {{all.nodes.builder.deviations.kind}}', ['verdict']),
      },
    });
    const problems = descriptionAllNodesPathProblems(d).join('\n');
    expect(problems).toMatch(/node ghost, which no container/);
    expect(problems).toMatch(/field nope, which is not a field of the result of node builder/);
    expect(problems).toMatch(/node done of type end, which has no result/);
    expect(problems).toMatch(/deeper than one field/);
  });

  it('keeps a declaration whose description repeats a node id out of the registry', () => {
    // The description is the entry's source: its name is the workflow's.
    const d = description({ name: 'brief-implementation' });
    const bad = { ...BRIEF_IMPLEMENTATION_WORKFLOW, description: { ...d, nodes: { ...d.nodes, builder: agent('top') } } };
    expect(workflowDeclarationProblems(bad).join('\n')).toMatch(/Opis: node id builder is declared 2 times/);
    const good = { ...BRIEF_IMPLEMENTATION_WORKFLOW, description: d };
    expect(workflowDeclarationProblems(good).filter((p) => p.startsWith('Opis:'))).toEqual([]);
  });
});

describe('the path rules of a description (M66 j50xaclv)', () => {
  const flow = (nodes: Record<string, WorkflowDescriptionNode>, edges: { from: string; port: string; to: string }[]): WorkflowDescription =>
    description({ entry: 'planner', nodes, edges, outputs: undefined });

  it('admits the description of brief-implementation the host package carries', () => {
    expect(workflowDescriptionProblems(BRIEF_IMPLEMENTATION_WORKFLOW.description!)).toEqual([]);
  });

  it('computes the dominators of a container: a node reached on two paths keeps only what both share', () => {
    const dom = containerDominators({
      entry: 'a',
      nodes: { a: { type: 'end' }, b: { type: 'end' }, c: { type: 'end' }, d: { type: 'end' }, lone: { type: 'end' } },
      edges: [
        { from: 'a', port: 'true', to: 'b' },
        { from: 'a', port: 'false', to: 'c' },
        { from: 'b', port: 'next', to: 'd' },
        { from: 'c', port: 'next', to: 'd' },
        { from: 'd', port: 'next', to: '@break' },
      ],
    });
    expect([...dom.get('d')!].sort()).toEqual(['a', 'd']);
    expect([...dom.get('b')!].sort()).toEqual(['a', 'b']);
    expect(dom.get('lone')!.size).toBe(5);
  });

  it('admits nodes.<id> of a node that precedes the reader on every path, here or in an ancestor container', () => {
    const d = flow(
      {
        planner: agent('Plan', ['stages']),
        stages: {
          type: 'forEach',
          items: 'nodes.planner.stages',
          as: 'stage',
          body: { entry: 'builder', nodes: { builder: agent('Build {{stage.id}} after {{nodes.planner.status}} ({{$index}}, {{$path}})') } },
        },
      },
      [{ from: 'planner', port: 'next', to: 'stages' }],
    );
    expect(descriptionPathRuleProblems(d)).toEqual([]);
  });

  it('refuses nodes.<id> of a node that runs on one branch only, after the reader, or in another container', () => {
    const d = flow(
      {
        planner: agent('Plan', ['stages']),
        pick: { type: 'branch', predicate: { path: 'nodes.planner.stages', is: 'empty' } },
        side: agent('Side', ['note']),
        join: agent('{{nodes.side.note}} {{nodes.later.note}} {{nodes.inner.deviations}} {{nodes.join.note}}', ['note']),
        later: agent('Later', ['note']),
        stages: { type: 'forEach', items: 'nodes.planner.stages', as: 'stage', body: { entry: 'inner', nodes: { inner: agent('In') } } },
      },
      [
        { from: 'planner', port: 'next', to: 'pick' },
        { from: 'pick', port: 'true', to: 'side' },
        { from: 'pick', port: 'false', to: 'join' },
        { from: 'side', port: 'next', to: 'join' },
        { from: 'join', port: 'next', to: 'later' },
        { from: 'later', port: 'next', to: 'stages' },
      ],
    );
    const problems = descriptionPathRuleProblems(d).join('\n');
    expect(problems).toMatch(/nodes\.side\.note names node side, which does not precede join/);
    expect(problems).toMatch(/nodes\.later\.note names node later, which does not precede join/);
    expect(problems).toMatch(/nodes\.inner\.deviations names node inner, which lies in neither/);
    expect(problems).toMatch(/nodes\.join\.note names node join, which does not precede join/);
  });

  it('refuses a field outside the result of the node a path names, and a deeper field', () => {
    const d = flow(
      { planner: agent('Plan', ['stages']), next: agent('{{nodes.planner.nope}} {{nodes.planner.stages.id}}') },
      [{ from: 'planner', port: 'next', to: 'next' }],
    );
    const problems = descriptionPathRuleProblems(d).join('\n');
    expect(problems).toMatch(/field nope, which is not a field of the result of node planner/);
    expect(problems).toMatch(/deeper than one field/);
  });

  it('refuses previous. and loop.round outside a loop, and previous. naming a node outside the nearest loop', () => {
    const d = flow(
      {
        planner: agent('{{loop.round}} {{previous.nodes.fixer.deviations}}', ['stages']),
        rounds: {
          type: 'loop',
          max: 3,
          body: { entry: 'fixer', nodes: { fixer: agent('{{loop.round}} {{previous.nodes.fixer.deviations}} {{previous.nodes.planner.stages}}') } },
        },
      },
      [{ from: 'planner', port: 'next', to: 'rounds' }],
    );
    const problems = descriptionPathRuleProblems(d);
    expect(problems.filter((p) => p.startsWith('planner.'))).toHaveLength(2);
    expect(problems.join('\n')).toMatch(/planner\.prompt: loop\.round stands outside the body of a loop/);
    expect(problems.join('\n')).toMatch(/fixer\.prompt: previous\.nodes\.planner\.stages names node planner, which is not in the body of loop rounds/);
    expect(problems.filter((p) => p.startsWith('fixer.'))).toHaveLength(1);
  });

  it('refuses the name as, $index, $isLast and $path outside the body of their forEach; where reads its own as', () => {
    const d = flow(
      {
        planner: agent('{{stage.id}} {{$index}} {{$isLast}} {{$path}}', ['stages']),
        stages: {
          type: 'forEach',
          items: 'nodes.planner.stages',
          as: 'stage',
          where: { path: 'stage.id', is: 'nonEmpty' },
          body: { entry: 'builder', nodes: { builder: agent('{{stage.id}}') } },
        },
      },
      [{ from: 'planner', port: 'next', to: 'stages' }],
    );
    const problems = descriptionPathRuleProblems(d);
    expect(problems).toHaveLength(4);
    expect(problems.every((p) => p.startsWith('planner.prompt'))).toBe(true);
    expect(problems.join('\n')).toMatch(/reads stage, which stands only in the body of its forEach/);
  });

  it('admits the outputs of checks, loop and wait and refuses another field of theirs', () => {
    const d = flow(
      {
        planner: agent('Plan', ['stages']),
        checks: { type: 'checks', kind: 'check' },
        ask: { type: 'wait', reason: 'r', question: '{{nodes.checks.findings}} {{nodes.checks.exitCode}}' },
        tail: agent('{{nodes.ask.answer}}'),
      },
      [
        { from: 'planner', port: 'next', to: 'checks' },
        { from: 'checks', port: 'pass', to: 'ask' },
        { from: 'ask', port: 'answer', to: 'tail' },
      ],
    );
    const problems = descriptionPathRuleProblems(d);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/field exitCode, which is not a field of the result of node checks/);
  });
});

describe('all.nodes evaluation (M66 metjxutm)', () => {
  const inst = (path: string, status: string, result: Record<string, unknown> | null, nodeId = 'builder'): WorkflowNodeInstance => ({
    nodeId,
    path,
    status,
    result,
  });

  it('is an empty list when no instance has finished — the container never ran', () => {
    expect(evaluateAllNodes([], 'builder', 'deviations')).toEqual([]);
    expect(evaluateAllNodes([inst('stages[0]/rounds[0]/builder', 'running', null)], 'builder', 'deviations')).toEqual([]);
    expect(renderAllNodesPlaceholders('Before: [{{all.nodes.builder.deviations}}]', [])).toBe('Before: []');
  });

  it('concatenates list fields of every finished instance in execution order, from any container', () => {
    const list = [
      inst('stages[0]/rounds[0]/builder', 'finished', { deviations: ['a'] }),
      inst('planner', 'finished', { stages: [1] }, 'planner'),
      inst('stages[1]/rounds[0]/builder', 'finished', { deviations: ['b', 'c'] }),
      inst('stages[2]/rounds[0]/builder', 'running', null),
    ];
    expect(evaluateAllNodes(list, 'builder', 'deviations')).toEqual(['a', 'b', 'c']);
  });

  it('gives scalar fields as a list of values', () => {
    const list = [inst('a/reviewer', 'finished', { verdict: 'ok' }, 'reviewer'), inst('b/reviewer', 'finished', { verdict: 'changes' }, 'reviewer')];
    expect(evaluateAllNodes(list, 'reviewer', 'verdict')).toEqual(['ok', 'changes']);
  });

  it('counts a repeated instance once, with its last accepted result', () => {
    const list = [
      inst('stages[0]/rounds[0]/builder', 'finished', { deviations: ['old'] }),
      inst('stages[1]/rounds[0]/builder', 'finished', { deviations: ['b'] }),
      inst('stages[0]/rounds[0]/builder', 'finished', { deviations: ['new'] }),
    ];
    expect(evaluateAllNodes(list, 'builder', 'deviations')).toEqual(['new', 'b']);
  });

  it('reads the instances of a role declaration from the run file: finished steps of their writer, then the whole assessment', () => {
    const roles = [
      { name: 'planner', kind: 'planning' as const },
      { name: 'builder', kind: 'writing' as const },
      { name: 'fixer', kind: 'writing' as const },
      { name: 'reviewer', kind: 'whole-assessing' as const },
    ];
    const step = (id: string, result: Record<string, unknown> | null, fields: Record<string, unknown> = {}) => ({
      id,
      fields,
      status: 'pending' as const,
      round: 1,
      baseSha: null,
      result,
      findings: [],
    });
    const file = {
      steps: [
        { id: 'g1', fields: {}, steps: [step('s1', { status: 'finished', deviations: ['a'] }), step('s2', null)] },
        step('s3', { status: 'stopped-early', deviations: ['skip'] }),
        step('s4', { status: 'finished', deviations: ['b'] }, { role: 'fixer' }),
      ],
      wholeResult: { verdict: 'ok' },
    } as unknown as Parameters<typeof runFileNodeInstances>[1];
    const list = runFileNodeInstances(roles, file);
    expect(list.map((i) => [i.nodeId, i.path])).toEqual([
      ['builder', 's1'],
      ['fixer', 's4'],
      ['reviewer', 'whole/reviewer'],
    ]);
    expect(evaluateAllNodes(list, 'builder', 'deviations')).toEqual(['a']);
    expect(evaluateAllNodes(list, 'reviewer', 'verdict')).toEqual(['ok']);
    expect(runFileNodeInstances(roles, { steps: [] })).toEqual([]);
  });

  it('renders the list as markdown, keeps a block only for a non-empty list and leaves other roots alone', () => {
    const list = [inst('s[0]/builder', 'finished', { deviations: ['x', 'y'] })];
    const t = '{{input.brief}}\n{{#all.nodes.builder.deviations}}Known:\n{{all.nodes.builder.deviations}}{{/all.nodes.builder.deviations}}';
    expect(renderAllNodesPlaceholders(t, list)).toBe('{{input.brief}}\nKnown:\n- x\n- y');
    expect(renderAllNodesPlaceholders(t, [])).toBe('{{input.brief}}\n');
  });
});
