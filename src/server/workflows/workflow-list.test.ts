/**
 * 2.1.129 — M66 (Workflow Runs): the workflow registry over Workflow projects
 * (`j50xaclv`) — `list_workflows` (endpoint `get-api-workflows`, dto
 * `workflow-list-row`) and the internal validation of the description.
 */
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../services/tags.js';
import type { ReleaseFileResult } from '../services/release.js';
import { listWorkflows, type WorkflowCandidate, type WorkflowRegistryDeps } from './workflow-list.js';
import { validateWorkflowDescription } from './description-validation.js';
import { workflowsRouter } from '../routes/workflows.js';

const EVERY = { has: () => true };

function describe1(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    $schema: 'c4s-workflow/1',
    description: 'Executes an approved plan stage by stage.',
    settings: { review: { type: 'boolean', default: true }, maxRounds: { type: 'integer', default: 2, minimum: 1, maximum: 10 } },
    inputs: { plan: { type: 'artifact', kind: 'plans' } },
    commitRepository: 'spec',
    entry: 'planner',
    nodes: {
      planner: { type: 'context-agent', contextType: 'chat', planMode: true, prompt: 'Plan {{input.plan}}', result: { type: 'object', properties: { stages: {} } } },
      builder: { type: 'context-agent', contextType: 'chat', prompt: 'Build {{nodes.planner.stages}}', result: { type: 'object', properties: {} } },
      save: { type: 'commit', subject: 'stage' },
      done: { type: 'end' },
    },
    edges: [
      { from: 'planner', port: 'next', to: 'builder' },
      { from: 'builder', port: 'next', to: 'save' },
      { from: 'save', port: 'next', to: 'done' },
    ],
    ...over,
  };
}

const ok = (desc: unknown): ReleaseFileResult => ({ kind: 'ok', content: JSON.stringify(desc), truncated: false });

function candidate(id: string, release: string | null, read: () => Promise<ReleaseFileResult>, name = id): WorkflowCandidate {
  return { workflowProject: id, name, release, readDescription: read };
}

const deps = (candidates: () => WorkflowCandidate[], capabilities: { has(n: string): boolean } = EVERY): WorkflowRegistryDeps => ({
  candidates: async () => candidates(),
  capabilities,
});

describe('M66 j50xaclv — the workflow registry over Workflow projects (2.1.129)', () => {
  it('[ac:ac-lista-workflowow-w-kazdym-projekcie-w] [ac:ac-workflow-z-wejsciem-kind-plans-jest-n] [entity:get-api-workflows] a released Workflow project with a plans input is on the list for ?kind=plans, available, with its description and settings; not on the list of another kind', async () => {
    const d = deps(() => [candidate('plan-execution', 'v1', async () => ok(describe1()), 'Plan execution')]);
    const { workflows } = await listWorkflows(d, 'plans');
    expect(workflows).toEqual([
      {
        workflowProject: 'plan-execution',
        name: 'Plan execution',
        description: 'Executes an approved plan stage by stage.',
        inputKind: 'plans',
        release: 'v1',
        available: true,
        reason: null,
        settings: [
          { key: 'review', type: 'boolean', default: true },
          { key: 'maxRounds', type: 'integer', default: 2, minimum: 1, maximum: 10 },
        ],
      },
    ]);
    expect((await listWorkflows(d, 'briefs')).workflows).toEqual([]);
  });

  it('[ac:ac-nowe-wydanie-projektu-workflow-jest-w] [entity:list-workflows] every call reads the latest release — a new release is seen by the next call, no cache', async () => {
    let latest: { release: string; desc: unknown } = { release: 'v1', desc: describe1() };
    const d = deps(() => [candidate('flow', latest.release, async () => ok(latest.desc))]);
    expect((await listWorkflows(d, 'plans')).workflows[0]).toMatchObject({ release: 'v1', description: 'Executes an approved plan stage by stage.' });
    latest = { release: 'v2', desc: describe1({ description: 'Second version.' }) };
    expect((await listWorkflows(d, 'plans')).workflows[0]).toMatchObject({ release: 'v2', description: 'Second version.' });
  });

  it('[ac:ac-zaimportowany-workflow-bez-wydania-je] [entity:workflow-list-row] a Workflow project without a release is on the list of every kind, unavailable with WORKFLOW_NOT_RELEASED', async () => {
    const d = deps(() => [candidate('my-workflow', null, () => Promise.reject(new Error('not read')), 'My workflow')]);
    for (const kind of ['plans', 'briefs']) {
      expect((await listWorkflows(d, kind)).workflows).toEqual([
        { workflowProject: 'my-workflow', name: 'My workflow', description: null, inputKind: kind, release: null, available: false, reason: { code: 'WORKFLOW_NOT_RELEASED' }, settings: [] },
      ]);
    }
  });

  it('[entity:workflow-list-row] a latest release whose marker is not in the history is unavailable with RELEASE_CONTENT_UNAVAILABLE', async () => {
    const d = deps(() => [candidate('flow', 'v1', () => Promise.reject(new DomainError('RELEASE_CONTENT_UNAVAILABLE', 'gone')))]);
    expect((await listWorkflows(d, 'plans')).workflows[0]).toMatchObject({ available: false, reason: { code: 'RELEASE_CONTENT_UNAVAILABLE' } });
  });

  it('[ac:ac-opis-workflowu-niezgodny-ze-schematem] [entity:schemat-opisu-workflow] a description failing c4s-workflow/1 (or missing, or cut) is unavailable with WORKFLOW_DESCRIPTION_INVALID', async () => {
    const bad = describe1({ name: 'old-field' });
    expect(validateWorkflowDescription(bad)).toContainEqual(expect.objectContaining({ path: 'name' }));
    const reads: Array<() => Promise<ReleaseFileResult>> = [
      async () => ok(bad),
      async () => ({ kind: 'path-not-found' }),
      async () => ({ kind: 'ok', content: '{"$schema":', truncated: true }),
      async () => ({ kind: 'ok', content: '{ nope', truncated: false }),
    ];
    for (const read of reads) {
      const { workflows } = await listWorkflows(deps(() => [candidate('flow', 'v1', read)]), 'briefs');
      expect(workflows[0]).toMatchObject({ available: false, description: null, settings: [], inputKind: 'briefs', reason: { code: 'WORKFLOW_DESCRIPTION_INVALID' } });
    }
  });

  it('[ac:ac-workflow-z-wezlem-ktorego-contexttype] [entity:workflow-list-row] a node whose contextType the run project lacks gives WORKFLOW_UNAVAILABLE with the node and the missing value', async () => {
    const desc = describe1();
    (desc.nodes as Record<string, Record<string, unknown>>).builder!.contextType = 'brief_implementation';
    const noCodeWrite = { has: (c: string) => c !== 'code-write' && c !== 'code-root' };
    const { workflows } = await listWorkflows(deps(() => [candidate('flow', 'v2', async () => ok(desc))], noCodeWrite), 'plans');
    expect(workflows[0]).toMatchObject({ available: false, reason: { code: 'WORKFLOW_UNAVAILABLE', node: 'builder', value: 'brief_implementation' } });
  });

  it('[entity:get-api-workflows] an unexpected read error of one Workflow project leaves only that project out, with a warning; the list answers 200 with the rest', async () => {
    const warnings: string[] = [];
    const d: WorkflowRegistryDeps = {
      ...deps(() => [
        candidate('broken', 'v1', () => Promise.reject(new Error('git exploded'))),
        candidate('good', 'v1', async () => ok(describe1())),
      ]),
      warn: (m) => warnings.push(m),
    };
    const app = express().use('/api/workflows', workflowsRouter(d));
    const res = await request(app).get('/api/workflows?kind=plans');
    expect(res.status).toBe(200);
    expect(res.body.workflows.map((w: { workflowProject: string }) => w.workflowProject)).toEqual(['good']);
    expect(warnings).toEqual([expect.stringContaining("'broken'")]);
    expect(warnings[0]).toContain('git exploded');
  });

  it('[entity:get-api-workflows] GET /api/workflows?kind= answers { workflows }; a missing or unknown kind is 400 INVALID_ARGS', async () => {
    const app = express().use('/api/workflows', workflowsRouter(deps(() => [candidate('b', 'v1', async () => ok(describe1()), 'B'), candidate('a', null, async () => ok({}), 'A')])));
    const res = await request(app).get('/api/workflows?kind=plans');
    expect(res.status).toBe(200);
    expect(res.body.workflows.map((w: { workflowProject: string }) => w.workflowProject)).toEqual(['a', 'b']);
    for (const q of ['', '?kind=', '?kind=pages']) {
      const refused = await request(app).get(`/api/workflows${q}`);
      expect(refused.status, q).toBe(400);
      expect(refused.body.error.code, q).toBe('INVALID_ARGS');
    }
  });
});

describe('M66 j50xaclv — the internal validation of the description (2.1.129)', () => {
  it('a valid description has no error', () => {
    expect(validateWorkflowDescription(describe1())).toEqual([]);
  });

  it('[ac:ac-opis-workflowu-ze-sciezka-do-wezla-kt] a path to a node that does not precede the reading node is an error on the reader\'s path', () => {
    const desc = describe1({
      edges: [
        { from: 'builder', port: 'next', to: 'planner' },
        { from: 'planner', port: 'next', to: 'save' },
        { from: 'save', port: 'next', to: 'done' },
      ],
      entry: 'builder',
    });
    const errors = validateWorkflowDescription(desc);
    expect(errors).toContainEqual(expect.objectContaining({ path: 'nodes.builder.prompt', message: expect.stringContaining('does not precede') }));
  });

  it('the static rules: an undeclared settings key, a default outside its limits, an edge on a foreign port, @break outside a loop, a cycle, an unknown model, a writing node without a commit', () => {
    const desc = describe1({
      settings: { maxRounds: { type: 'integer', default: 20, maximum: 10 } },
      nodes: {
        planner: { type: 'context-agent', contextType: 'chat', planMode: true, model: 'gpt-x', prompt: 'Plan {{settings.nope}}', result: { type: 'object', properties: { stages: {} } } },
        builder: { type: 'context-agent', contextType: 'chat', prompt: 'Build', result: { type: 'object', properties: {} } },
        done: { type: 'end' },
      },
      edges: [
        { from: 'planner', port: 'pass', to: 'builder' },
        { from: 'planner', port: 'next', to: 'builder' },
        { from: 'builder', port: 'next', to: 'done' },
        { from: 'done', port: 'next', to: '@break' },
      ],
    });
    const paths = validateWorkflowDescription(desc).map((e) => e.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'settings.maxRounds.default',
        'nodes.planner.prompt',
        'edges[0].port',
        'edges[3].to',
        'nodes.planner.model',
        'nodes.builder',
      ]),
    );
    const cyclic = describe1({
      edges: [
        { from: 'planner', port: 'next', to: 'builder' },
        { from: 'builder', port: 'next', to: 'planner' },
      ],
    });
    expect(validateWorkflowDescription(cyclic).some((e) => e.message.includes('cycle'))).toBe(true);
  });

  it('a forEach in a loop body whose iteration ends with uncommitted work is an error on the writing node\'s path, even with a commit after the loop', () => {
    const desc = describe1({
      entry: 'rounds',
      nodes: {
        rounds: {
          type: 'loop',
          max: 2,
          body: {
            entry: 'each',
            nodes: {
              each: {
                type: 'forEach',
                items: 'input.plan',
                as: 'item',
                body: {
                  entry: 'writer',
                  nodes: { writer: { type: 'context-agent', contextType: 'chat', prompt: 'Write {{item}}', result: { type: 'object', properties: {} } } },
                },
              },
            },
          },
        },
        save: { type: 'commit', subject: 'all' },
        done: { type: 'end' },
      },
      edges: [
        { from: 'rounds', port: 'next', to: 'save' },
        { from: 'rounds', port: 'exhausted', to: 'save' },
        { from: 'save', port: 'next', to: 'done' },
        { from: 'save', port: 'empty', to: 'done' },
      ],
    });
    const errors = validateWorkflowDescription(desc);
    expect(errors).toContainEqual(
      expect.objectContaining({ path: 'nodes.rounds.body.nodes.each.body.nodes.writer', message: expect.stringContaining('iteration of forEach each') }),
    );
  });

  it('a forEach nested in a forEach whose inner iteration leaves work committed in the outer body passes', () => {
    const desc = describe1({
      entry: 'outer',
      nodes: {
        outer: {
          type: 'forEach',
          items: 'input.plan',
          as: 'item',
          body: {
            entry: 'inner',
            nodes: {
              inner: {
                type: 'forEach',
                items: 'input.plan',
                as: 'sub',
                body: {
                  entry: 'writer',
                  nodes: { writer: { type: 'context-agent', contextType: 'chat', prompt: 'Write {{sub}}', result: { type: 'object', properties: {} } } },
                },
              },
              save: { type: 'commit', subject: 'item' },
            },
            edges: [{ from: 'inner', port: 'next', to: 'save' }],
          },
        },
        done: { type: 'end' },
      },
      edges: [{ from: 'outer', port: 'next', to: 'done' }],
    });
    expect(validateWorkflowDescription(desc).filter((e) => e.path.includes('writer'))).toEqual([]);
  });
});
