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
  evaluatePredicate,
  parseInstancePath,
  renderTemplate,
  resolvePath,
  runNodeInstances,
  workflowDescriptionProblems,
  type WorkflowPathContext,
  type WorkflowDescription,
  type WorkflowDescriptionNode,
  type WorkflowNodeInstance,
} from './description.js';
import { BRIEF_IMPLEMENTATION_DESCRIPTION } from '../implementations/workflow.js';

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

  it('refuses a description that repeats a node id through its registration rules', () => {
    const d = description();
    expect(workflowDescriptionProblems({ ...d, nodes: { ...d.nodes, builder: agent('top') } }).join('\n')).toMatch(/node id builder is declared 2 times/);
    expect(workflowDescriptionProblems(d)).toEqual([]);
  });
});

describe('the path rules of a description (M66 j50xaclv)', () => {
  const flow = (nodes: Record<string, WorkflowDescriptionNode>, edges: { from: string; port: string; to: string }[]): WorkflowDescription =>
    description({ entry: 'planner', nodes, edges, outputs: undefined });

  it('admits the description of brief-implementation the host package carries', () => {
    expect(workflowDescriptionProblems(BRIEF_IMPLEMENTATION_DESCRIPTION)).toEqual([]);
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

  it('refuses a $ root that is neither a root of the engine nor a body name of an entry', () => {
    const d = flow(
      {
        planner: agent('Plan', ['stages']),
        stages: {
          type: 'forEach',
          items: 'nodes.planner.stages',
          as: 'stage',
          body: { entry: 'builder', nodes: { builder: agent('{{$indx}} {{$isFirst}} {{$index}}') } },
        },
      },
      [{ from: 'planner', port: 'next', to: 'stages' }],
    );
    const problems = descriptionPathRuleProblems(d);
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toMatch(/builder\.prompt: \$indx names an unknown root \$indx/);
    expect(problems.join('\n')).toMatch(/names an unknown root \$isFirst/);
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
  });

  it('concatenates list fields of every finished instance in execution order, from any container', () => {
    const list = [
      inst('stages[0]/rounds[0]/builder', 'done', { deviations: ['a'] }),
      inst('planner', 'done', { stages: [1] }, 'planner'),
      inst('stages[1]/rounds[0]/builder', 'done', { deviations: ['b', 'c'] }),
      inst('stages[2]/rounds[0]/builder', 'running', null),
    ];
    expect(evaluateAllNodes(list, 'builder', 'deviations')).toEqual(['a', 'b', 'c']);
  });

  it('gives scalar fields as a list of values', () => {
    const list = [inst('a/reviewer', 'done', { verdict: 'ok' }, 'reviewer'), inst('b/reviewer', 'done', { verdict: 'changes' }, 'reviewer')];
    expect(evaluateAllNodes(list, 'reviewer', 'verdict')).toEqual(['ok', 'changes']);
  });

  it('counts a repeated instance once, with its last accepted result', () => {
    const list = [
      inst('stages[0]/rounds[0]/builder', 'done', { deviations: ['old'] }),
      inst('stages[1]/rounds[0]/builder', 'done', { deviations: ['b'] }),
      inst('stages[0]/rounds[0]/builder', 'done', { deviations: ['new'] }),
    ];
    expect(evaluateAllNodes(list, 'builder', 'deviations')).toEqual(['new', 'b']);
  });

  it('ignores instances that are not done', () => {
    const list = [inst('a/builder', 'pending', { deviations: ['p'] }), inst('b/builder', 'running', { deviations: ['r'] }), inst('c/builder', 'done', { deviations: ['d'] })];
    expect(evaluateAllNodes(list, 'builder', 'deviations')).toEqual(['d']);
  });
});

describe('paths over node instances (M66 metjxutm)', () => {
  const desc: WorkflowPathContext['description'] = {
    inputs: { brief: { type: 'artifact', kind: 'brief' } },
    nodes: {
      planner: agent('Plan {{input.brief}}', ['stages']),
      stages: {
        type: 'forEach',
        items: 'nodes.planner.stages',
        as: 'stage',
        body: {
          entry: 'rounds',
          nodes: {
            rounds: {
              type: 'loop',
              max: 3,
              body: {
                entry: 'builder',
                nodes: { builder: agent('Build', ['deviations']), reviewer: agent('Review', ['verdict']) },
                edges: [{ from: 'builder', port: 'next', to: 'reviewer' }],
              },
            },
          },
        },
      },
      checks: { type: 'checks', kind: 'check' },
    },
  };
  const stagesList = [
    { name: 'A', goal: 'g1' },
    { name: 'B', goal: 'g2' },
  ];
  const file: WorkflowPathContext['file'] = {
    id: 'run-1',
    input: { kind: 'brief', projectId: 'p', path: 'briefs/x.md' },
    settings: { mode: 'fast', empty: '', commands: ['check'] },
    nodes: {
      planner: { status: 'done', result: { status: 'finished', stages: stagesList } },
      stages: { status: 'running', items: stagesList },
      'stages[0]/rounds': { status: 'done', round: 1 },
      'stages[0]/rounds[0]/builder': { status: 'done', result: { status: 'finished', deviations: ['a'] } },
      'stages[0]/rounds[0]/reviewer': { status: 'done', result: { verdict: 'changes' } },
      'stages[0]/rounds[1]/builder': { status: 'done', result: { status: 'finished', deviations: ['b'] } },
      'stages[0]/rounds[1]/reviewer': { status: 'done', result: { verdict: 'ok' } },
      'stages[1]/rounds': { status: 'running', round: 1 },
      'stages[1]/rounds[0]/builder': { status: 'done', result: { status: 'finished', deviations: [] } },
      'stages[1]/rounds[0]/reviewer': { status: 'done', result: { verdict: 'changes' } },
      'stages[1]/rounds[1]/builder': { status: 'running' },
    },
  };
  const at = (path: string): WorkflowPathContext => ({ description: desc, file, at: path });
  const here = at('stages[1]/rounds[1]/builder');

  it('parses an instance path into node ids and iteration indexes', () => {
    expect(parseInstancePath('stages[1]/executor')).toEqual([
      { id: 'stages', index: 1 },
      { id: 'executor', index: null },
    ]);
    expect(parseInstancePath('')).toEqual([]);
  });

  it('reads the instances of file.nodes in execution order, the node from the last segment, done status only', () => {
    const list = runNodeInstances(file);
    expect(list.map((i) => [i.nodeId, i.path, i.status])[0]).toEqual(['planner', 'planner', 'done']);
    expect(list.map((i) => i.path)).toEqual(Object.keys(file.nodes));
    expect(list.find((i) => i.path === 'stages[0]/rounds')).toMatchObject({ nodeId: 'rounds', result: { round: 1 } });
    expect(evaluateAllNodes(list, 'builder', 'deviations')).toEqual(['a', 'b']);
    expect(runNodeInstances({ nodes: {} })).toEqual([]);
  });

  it('input. gives the path of a declared input, null for another name', () => {
    expect(resolvePath('input.brief', here)).toBe('briefs/x.md');
    expect(resolvePath('input.other', here)).toBeNull();
  });

  it('run.id and settings. read the run file', () => {
    expect(resolvePath('run.id', here)).toBe('run-1');
    expect(resolvePath('settings.mode', here)).toBe('fast');
    expect(resolvePath('settings.commands', here)).toEqual(['check']);
    expect(resolvePath('settings.missing', here)).toBeNull();
  });

  it('<as>. reads the current element of its forEach; outside it the path does not resolve', () => {
    expect(resolvePath('stage.name', here)).toBe('B');
    expect(resolvePath('stage', here)).toEqual({ name: 'B', goal: 'g2' });
    expect(resolvePath('stage.name', at('stages[0]/rounds[0]/builder'))).toBe('A');
    expect(resolvePath('stage.missing', here)).toBeNull();
    expect(resolvePath('stage.name', at('planner'))).toBeUndefined();
    // A forEach's own `where` reads its `as` at the iteration it decides.
    expect(resolvePath('stage.goal', at('stages[0]'))).toBe('g1');
  });

  it('$index, $isLast and $path of the nearest forEach', () => {
    expect(resolvePath('$index', here)).toBe(1);
    expect(resolvePath('$isLast', here)).toBe(true);
    expect(resolvePath('$path', here)).toBe('stages[1]');
    expect(resolvePath('$isLast', at('stages[0]/rounds[0]/builder'))).toBe(false);
    expect(resolvePath('$index', at('planner'))).toBeUndefined();
  });

  it('loop.round is the pass of the nearest loop, from 0', () => {
    expect(resolvePath('loop.round', here)).toBe(1);
    expect(resolvePath('loop.round', at('stages[0]/rounds[0]/reviewer'))).toBe(0);
    expect(resolvePath('loop.round', at('planner'))).toBeUndefined();
  });

  it('nodes. reads the instance of the current iteration; null before it finished', () => {
    expect(resolvePath('nodes.planner.stages', here)).toEqual(stagesList);
    expect(resolvePath('nodes.builder.deviations', at('stages[1]/rounds[0]/reviewer'))).toEqual([]);
    expect(resolvePath('nodes.builder.deviations', at('stages[0]/rounds[1]/reviewer'))).toEqual(['b']);
    expect(resolvePath('nodes.builder.deviations', at('stages[1]/rounds[1]/reviewer'))).toBeNull();
    expect(resolvePath('nodes.reviewer.verdict', here)).toBeNull();
    // A container's own output (the loop's round) once it is done.
    expect(resolvePath('nodes.rounds.round', at('stages[0]/after'))).toBe(1);
    expect(resolvePath('nodes.rounds.round', at('stages[1]/after'))).toBeNull();
  });

  it('previous.nodes. reads the previous pass of the nearest loop; null in pass 0', () => {
    expect(resolvePath('previous.nodes.reviewer.verdict', here)).toBe('changes');
    expect(resolvePath('previous.nodes.reviewer.verdict', at('stages[0]/rounds[1]/builder'))).toBe('changes');
    expect(resolvePath('previous.nodes.reviewer.verdict', at('stages[1]/rounds[0]/builder'))).toBeNull();
    expect(resolvePath('previous.nodes.reviewer.verdict', at('planner'))).toBeUndefined();
  });

  it('all.nodes. aggregates every done instance of the run, in execution order', () => {
    expect(resolvePath('all.nodes.builder.deviations', at('planner'))).toEqual(['a', 'b']);
    expect(resolvePath('all.nodes.reviewer.verdict', here)).toEqual(['changes', 'ok', 'changes']);
    expect(resolvePath('all.nodes.checks.findings', here)).toEqual([]);
    const withChecks = { ...file, nodes: { ...file.nodes, checks: { status: 'done' as const, findings: [{ from: 'check', text: 'lint', id: 'lint', exit: 1 }] } } };
    expect(resolvePath('all.nodes.checks.findings', { description: desc, file: withChecks, at: 'end' })).toEqual([{ from: 'check', text: 'lint', id: 'lint', exit: 1 }]);
  });

  it('does not resolve a path of no root or of a wrong shape', () => {
    expect(resolvePath('unknown.x', here)).toBeUndefined();
    expect(resolvePath('run.other', here)).toBeUndefined();
    expect(resolvePath('nodes.builder', here)).toBeUndefined();
    expect(resolvePath('all.nodes.builder', here)).toBeUndefined();
  });

  it('renders placeholders and blocks, nested blocks included; unresolved paths stay as written', () => {
    const t =
      'Stage {{stage.name}} ({{$index}}), round {{loop.round}}\n' +
      '{{#previous.nodes.reviewer.verdict}}Last verdict: {{previous.nodes.reviewer.verdict}}{{/previous.nodes.reviewer.verdict}}' +
      '{{#all.nodes.builder.deviations}}\nKnown:\n{{all.nodes.builder.deviations}}{{/all.nodes.builder.deviations}} {{unknown.x}}';
    expect(renderTemplate(t, here)).toBe('Stage B (1), round 1\nLast verdict: changes\nKnown:\n- a\n- b {{unknown.x}}');
    const first = at('stages[1]/rounds[0]/builder');
    expect(renderTemplate('{{#stage.name}}A{{#previous.nodes.reviewer.verdict}}B{{/previous.nodes.reviewer.verdict}}C{{/stage.name}}', first)).toBe('AC');
    expect(renderTemplate('[{{nodes.reviewer.verdict}}]', here)).toBe('[]');
    expect(renderTemplate('{{stage}}', here)).toBe('```json\n' + JSON.stringify({ name: 'B', goal: 'g2' }, null, 2) + '\n```');
  });

  it('evaluates predicates: is empty / nonEmpty and equals', () => {
    expect(evaluatePredicate({ path: 'nodes.builder.deviations', is: 'empty' }, at('stages[1]/rounds[0]/reviewer'))).toBe(true);
    expect(evaluatePredicate({ path: 'nodes.builder.deviations', is: 'nonEmpty' }, at('stages[0]/rounds[0]/reviewer'))).toBe(true);
    expect(evaluatePredicate({ path: 'settings.empty', is: 'empty' }, here)).toBe(true);
    expect(evaluatePredicate({ path: 'nodes.reviewer.verdict', is: 'empty' }, here)).toBe(true);
    expect(evaluatePredicate({ path: 'all.nodes.builder.deviations', is: 'nonEmpty' }, here)).toBe(true);
    expect(evaluatePredicate({ path: 'previous.nodes.reviewer.verdict', equals: 'changes' }, here)).toBe(true);
    expect(evaluatePredicate({ path: 'previous.nodes.reviewer.verdict', equals: 'ok' }, here)).toBe(false);
    expect(evaluatePredicate({ path: 'previous.nodes.reviewer.verdict', equals: null }, at('stages[1]/rounds[0]/builder'))).toBe(true);
    expect(evaluatePredicate({ path: '$isLast', equals: true }, here)).toBe(true);
  });
});
