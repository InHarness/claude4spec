/**
 * 2.1.142 — M66 (Workflow Runs): the registry of workflow node types (L23) —
 * completeness at process start, the source gate and the composition of the
 * description schema `c4s-workflow/1` from the entries.
 */
import { describe, expect, it } from 'vitest';
import {
  HOST_WORKFLOW_NODE_TYPE_ENTRIES,
  WORKFLOW_NODE_TYPE_INDEX,
  WORKFLOW_NODE_TYPES,
  buildWorkflowNodeTypeRegistry,
  composeWorkflowDescriptionSchema,
  nodeRunConditionErrors,
  nodeTreeEffect,
  nodeTypePorts,
  validateWorkflowNodeTypeRegistry,
  workflowNodeTypeRegistryProblems,
  type WorkflowNodeTypeEntry,
} from './node-types.js';
import { validateWorkflowDescription } from './description-validation.js';
import { contextTypeRowOf } from '../services/context-types/registry.js';

const entry = (type: string): WorkflowNodeTypeEntry => WORKFLOW_NODE_TYPES.get(type)!;

describe('M66 — registry of workflow node types (L23)', () => {
  it('[section:1et8bjvv] the host registry is complete: the start check passes', () => {
    expect(workflowNodeTypeRegistryProblems()).toEqual([]);
    expect(() => validateWorkflowNodeTypeRegistry()).not.toThrow();
  });

  it('[section:zi058hlq] every index row has an entry and every entry an index row', () => {
    expect([...WORKFLOW_NODE_TYPES.keys()].sort()).toEqual(WORKFLOW_NODE_TYPE_INDEX.map((r) => r.type).sort());
    const missing = new Map(WORKFLOW_NODE_TYPES);
    missing.delete('wait');
    expect(workflowNodeTypeRegistryProblems(missing)).toContain('the index row wait has no registry entry');
  });

  it('[section:1et8bjvv] a broken entry fails the check', () => {
    const broken = new Map(WORKFLOW_NODE_TYPES);
    broken.set('end', { ...entry('end'), ports: entry('branch').ports });
    broken.set('checks', { ...entry('checks'), waitingReasons: ['unclear-state'] });
    broken.set('branch', { ...entry('branch'), fragment: { type: 'object', properties: { type: {} } } });
    const problems = workflowNodeTypeRegistryProblems(broken);
    expect(problems).toContain('end: a type of kind end has no ports');
    expect(problems).toContain('checks: the waiting reason unclear-state is the engine\'s');
    const unrunnable = workflowNodeTypeRegistryProblems(new Map([...WORKFLOW_NODE_TYPES, ['checks', { ...entry('checks'), waitingReasons: ['node-unrunnable'] }]]));
    expect(unrunnable).toContain('checks: the waiting reason node-unrunnable is the engine\'s');
    expect(problems).toContain('branch: the schema fragment must have additionalProperties: false');
    expect(problems).toContain('branch: the schema fragment must not declare type or id');
  });

  it('[section:1et8bjvv] body names collide with the engine roots or another container', () => {
    const broken = new Map(WORKFLOW_NODE_TYPES);
    const loop = entry('loop');
    broken.set('loop', { ...loop, container: { ...loop.container!, bodyRoots: ['nodes', '$index'] } });
    const problems = workflowNodeTypeRegistryProblems(broken);
    expect(problems).toContain('loop: the body name nodes is a root of the engine');
    expect(problems.some((p) => p.includes('the body name $index is already'))).toBe(true);
  });

  it('[section:mbe1zy5j] the source gate admits only the host package', () => {
    const foreign: WorkflowNodeTypeEntry = { ...entry('branch'), type: 'foreign', source: { package: 'some-plugin' } };
    const registry = buildWorkflowNodeTypeRegistry([...HOST_WORKFLOW_NODE_TYPE_ENTRIES, foreign]);
    expect(registry.has('foreign')).toBe(false);
    expect(registry.size).toBe(HOST_WORKFLOW_NODE_TYPE_ENTRIES.length);
  });

  it('[section:ys98qkcz] $defs/node is a oneOf of one branch per entry, with type added', () => {
    const schema = composeWorkflowDescriptionSchema() as { $defs: Record<string, Record<string, unknown>> };
    const node = schema.$defs.node as { oneOf: { $ref: string }[] };
    expect(node.oneOf.map((b) => b.$ref)).toEqual([...WORKFLOW_NODE_TYPES.keys()].map((t) => `#/$defs/${t}`));
    const commit = schema.$defs.commit as { required: string[]; properties: Record<string, unknown>; additionalProperties: boolean };
    expect(commit.required).toEqual(['type', 'subject']);
    expect(commit.properties.type).toEqual({ const: 'commit' });
    expect(commit.additionalProperties).toBe(false);
    const edges = schema.$defs.edges as { items: { properties: { port: Record<string, unknown> } } };
    expect(edges.items.properties.port.enum).toBeUndefined();
  });

  it('[section:t7abl151] ports, tree effect and kind come from the entry', () => {
    expect(nodeTypePorts({ type: 'wait', reason: 'r', question: 'q', gate: true }).map((p) => p.name)).toEqual(['approve', 'reject']);
    expect(nodeTypePorts({ type: 'wait', reason: 'r', question: 'q' }).map((p) => p.name)).toEqual(['answer']);
    expect(nodeTreeEffect({ type: 'context-agent', planMode: true })).toBe('untouched');
    expect(nodeTreeEffect({ type: 'context-agent' })).toBe('changes');
    expect(nodeTreeEffect({ type: 'commit', subject: 's' })).toBe('commits');
  });

  it('[section:0n2vkgtm] context-agent: a value whose posture is pinned to plan mode leaves the tree untouched', () => {
    expect(nodeTreeEffect({ type: 'context-agent', contextType: 'pages_reader' }, contextTypeRowOf)).toBe('untouched');
    expect(nodeTreeEffect({ type: 'context-agent', contextType: 'chat' }, contextTypeRowOf)).toBe('changes');
    expect(nodeTreeEffect({ type: 'context-agent', contextType: 'chat', planMode: true }, contextTypeRowOf)).toBe('untouched');
    expect(nodeTreeEffect({ type: 'context-agent', contextType: 'code_reader' }, contextTypeRowOf)).toBe('changes');
  });

  it('[ac:ac-instancja-wezla-context-agent-w-warto-2] a context-agent instance of a value with a mandatory anchoring needs its args key', () => {
    const project = { projectId: 'p1', contextTypeRow: (v: string) => contextTypeRowOf(v) };
    const node = { type: 'context-agent', contextType: 'patch', prompt: 'p', result: { type: 'object' } };
    expect(nodeRunConditionErrors(node, project)).toEqual([expect.objectContaining({ path: 'args', value: 'patchPath' })]);
    expect(nodeRunConditionErrors({ ...node, args: { patchPath: '{{input.patch}}' } }, project)).toEqual([]);
    // An optional anchoring may leave the key out.
    expect(nodeRunConditionErrors({ ...node, contextType: 'chat' }, project)).toEqual([]);
  });

  it('[ac:ac-opis-z-wezlem-context-agent-w-wartosc] a description with such a node, without the args key, passes the validation of the description', () => {
    const desc = {
      $schema: 'c4s-workflow/1',
      description: 'A patch run.',
      inputs: { plan: { type: 'artifact', kind: 'plans' } },
      commitRepository: 'spec',
      entry: 'fix',
      nodes: {
        fix: { type: 'context-agent', contextType: 'patch', prompt: 'p', result: { type: 'object', properties: {} } },
        save: { type: 'commit', subject: 'fix' },
        done: { type: 'end' },
      },
      edges: [
        { from: 'fix', port: 'next', to: 'save' },
        { from: 'save', port: 'next', to: 'done' },
      ],
    };
    expect(validateWorkflowDescription(desc)).toEqual([]);
  });

  it('[ac:ac-instancja-wezla-context-agent-z-conte] a contextType outside the registry of the project of execution is unmet, naming the value', () => {
    const project = { projectId: 'p1', contextTypeRow: (v: string) => (v === 'chat' ? contextTypeRowOf(v) : undefined) };
    const node = { type: 'context-agent', contextType: 'code_reader', prompt: 'p', result: { type: 'object' } };
    expect(nodeRunConditionErrors(node, project)).toEqual([expect.objectContaining({ path: 'contextType', value: 'code_reader' })]);
    expect(nodeRunConditionErrors({ type: 'commit', subject: 's' }, project)).toEqual([]);
  });

  it('[ac:ac-instancja-wezla-context-agent-z-planm] planMode stands only at a value whose posture follows the thread flag', () => {
    const project = { projectId: 'p1', contextTypeRow: (v: string) => contextTypeRowOf(v) };
    const node = { type: 'context-agent', prompt: 'p', result: { type: 'object' } };
    expect(nodeRunConditionErrors({ ...node, contextType: 'chat', planMode: true }, project)).toEqual([]);
    expect(nodeRunConditionErrors({ ...node, contextType: 'pages_reader', planMode: true }, project)).toEqual([expect.objectContaining({ path: 'planMode' })]);
    expect(nodeRunConditionErrors({ ...node, contextType: 'code_reader', planMode: false }, project)).toEqual([expect.objectContaining({ path: 'planMode' })]);
    expect(nodeRunConditionErrors({ ...node, contextType: 'pages_reader' }, project)).toEqual([]);
  });

  it('[section:0n2vkgtm] context-agent: the answer to its own reasons leaves through `next`; the graph marks plan mode', () => {
    const agent = entry('context-agent');
    expect(agent.waitingReasons).toEqual(['no-valid-result', 'role-question']);
    expect(agent.ports.map((p) => [p.name, p.answerEffect])).toEqual([['next', 'next']]);
    expect(agent.traits).toEqual({ opensSubthread: { resultSchemaField: 'result' }, acceptsAnswer: true, repeatableOnNoChanges: true });
    expect(agent.presentation.detail({ type: 'context-agent', contextType: 'plan', planMode: true })).toBe('plan · plan mode');
    expect(agent.presentation.detail({ type: 'context-agent', contextType: 'chat' })).toBe('chat');
    // The marker also stands at a value whose row pins its posture to plan mode — read from the row, as the tree effect.
    const planPinned = (v: string) => {
      const row = contextTypeRowOf(v);
      return !!row && row.posture.kind === 'pinned' && row.posture.planMode;
    };
    expect(agent.presentation.detail({ type: 'context-agent', contextType: 'pages_reader' }, planPinned)).toBe('pages_reader · plan mode');
    expect(agent.presentation.detail({ type: 'context-agent', contextType: 'chat' }, planPinned)).toBe('chat');
    expect(agent.presentation.detail({ type: 'context-agent', contextType: 'pages_reader' })).toBe('pages_reader');
  });

  it('[section:t7abl151] the validation refuses a type the registry does not hold', () => {
    const errs = validateWorkflowDescription({
      $schema: 'c4s-workflow/1',
      description: 'd',
      inputs: { plan: { type: 'artifact', kind: 'plans' } },
      commitRepository: 'spec',
      entry: 'a',
      nodes: { a: { type: 'teleport' } },
    });
    expect(errs.some((e) => e.path === 'nodes.a.type')).toBe(true);
  });
});
