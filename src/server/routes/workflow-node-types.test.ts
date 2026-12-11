/**
 * 2.1.149 — M66 (Workflow Runs): `GET /api/workflow-node-types` (endpoint
 * `get-api-workflow-node-types`, spec-operation `list-workflow-node-types`,
 * dto `workflow-node-types-response`, dto `workflow-node-type-row`).
 */
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { workflowNodeTypesRouter } from './workflow-node-types.js';
import { listWorkflowNodeTypes } from '../workflows/node-types-projection.js';
import { WORKFLOW_NODE_TYPE_INDEX, WORKFLOW_NODE_TYPES, WORKFLOW_NODE_FIELD_DEF_NAMES } from '../workflows/node-types.js';

/** The workspace mount: no project prefix, no project, no capability gate. */
const app = () => express().use('/api/workflow-node-types', workflowNodeTypesRouter());

describe('GET /api/workflow-node-types', () => {
  it('answers 200 with no project at all — no project prefix and no workflow capability gate', async () => {
    const res = await request(app()).get('/api/workflow-node-types');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['defs', 'types']);
  });

  it('has one row per type of the index of types, in index order', async () => {
    const res = await request(app()).get('/api/workflow-node-types');
    const types = (res.body.types as Array<{ type: string }>).map((r) => r.type);
    expect(types).toEqual(WORKFLOW_NODE_TYPE_INDEX.map((r) => r.type));
    expect(new Set(types).size).toBe(types.length);
  });

  it('carries the kind and the fragment of the card field „Pola” of every type, without the presentation', async () => {
    const res = await request(app()).get('/api/workflow-node-types');
    for (const row of res.body.types as Array<Record<string, unknown>>) {
      const entry = WORKFLOW_NODE_TYPES.get(row.type as string)!;
      expect(row.kind).toBe(entry.kind);
      expect(row.fields).toEqual(entry.fragment);
      expect(Object.keys(row).every((k) => ['type', 'kind', 'bodyField', 'fields'].includes(k))).toBe(true);
    }
  });

  it('carries the body field only on a container row', async () => {
    const res = await request(app()).get('/api/workflow-node-types');
    for (const row of res.body.types as Array<Record<string, unknown>>) {
      const entry = WORKFLOW_NODE_TYPES.get(row.type as string)!;
      if (entry.kind === 'container') expect(row.bodyField).toBe(entry.container!.bodyField);
      else expect('bodyField' in row).toBe(false);
    }
  });

  it('[ac:ac-wiersz-typu-o-rodzaju-container-w-odp] a row of kind container carries the name of its body field', async () => {
    const res = await request(app()).get('/api/workflow-node-types');
    const rows = res.body.types as Array<{ type: string; kind: string; bodyField?: string; fields: { properties: Record<string, unknown> } }>;
    const containers = rows.filter((r) => r.kind === 'container');
    expect(containers.map((r) => [r.type, r.bodyField])).toEqual([
      ['forEach', 'body'],
      ['loop', 'body'],
    ]);
    for (const row of containers) expect(row.fields.properties).toHaveProperty(row.bodyField!);
  });

  it('carries the description of every field of the steering, agent and commit types (M71, M72, M73 2.1.149)', async () => {
    const res = await request(app()).get('/api/workflow-node-types');
    const rows = res.body.types as Array<{ type: string; fields: { properties: Record<string, { description?: unknown }> } }>;
    for (const type of ['branch', 'forEach', 'loop', 'wait', 'end', 'context-agent', 'commit']) {
      const row = rows.find((r) => r.type === type)!;
      for (const [name, field] of Object.entries(row.fields.properties)) {
        expect(typeof field.description, `${type}.${name}`).toBe('string');
      }
    }
  });

  it('carries the shared $defs of the envelope every $ref of a fragment points at', async () => {
    const res = await request(app()).get('/api/workflow-node-types');
    expect(Object.keys(res.body.defs).sort()).toEqual([...WORKFLOW_NODE_FIELD_DEF_NAMES].sort());
    const refs = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          if (k === '$ref' && typeof x === 'string') refs.add(x);
          else walk(x);
        }
      }
    };
    for (const row of res.body.types as Array<{ fields: unknown }>) walk(row.fields);
    for (const ref of refs) expect(Object.keys(res.body.defs)).toContain(ref.replace('#/$defs/', ''));
  });

  it('is constant for the process: two reads give the same answer, and a read does not leak the registry', () => {
    const first = listWorkflowNodeTypes();
    (first.types[0]!.fields as Record<string, unknown>).mutated = true;
    const second = listWorkflowNodeTypes();
    expect('mutated' in second.types[0]!.fields).toBe(false);
    expect(listWorkflowNodeTypes()).toEqual(second);
  });
});
