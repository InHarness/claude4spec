/**
 * 2.1.149 — M70 `51rpkzym` (Eksplorator węzła): the pure model of the node
 * explorer in the sidebar's `Panel trasy`. It finds the selected node in the
 * description and turns the projection of the registry of node types
 * (`GET /api/workflow-node-types`, dto `workflow-node-type-row`) into the
 * panel's content — no type is named here (M70 `51rpkzym`: the panel is built
 * from the projection, not from code written per type).
 *
 * No I/O, no React: `WorkflowNodeExplorer.tsx` renders the result.
 */
import { workflowNodeBody } from '../../../shared/workflow-node-presentation.js';
import type { WorkflowNodeTypeRow, WorkflowNodeTypesResponse } from '../../../shared/workflow-node-types.js';

type Json = Record<string, unknown>;

export function isJsonObject(v: unknown): v is Json {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * M70 `4jzy6227` (wartości): the node with this id, searched in the whole
 * description — also in the body fields of containers; the id is unique across
 * the description (M70 `9lmguown`). A container's body field comes from its
 * row of the projection; without the projection (still loading) from the
 * presentation map the graph reads. `null` when the description holds no such
 * node.
 */
export function findWorkflowNode(description: unknown, id: string, types?: readonly WorkflowNodeTypeRow[]): Json | null {
  if (!isJsonObject(description)) return null;
  const rows = new Map((types ?? []).map((r) => [r.type, r]));
  const bodyOf = (node: Json): Json | null => {
    const row = typeof node.type === 'string' ? rows.get(node.type) : undefined;
    if (row) {
      if (row.kind !== 'container' || !row.bodyField) return null;
      const body = node[row.bodyField];
      return isJsonObject(body) ? body : null;
    }
    return workflowNodeBody(node);
  };
  const walk = (nodes: unknown): Json | null => {
    if (!isJsonObject(nodes)) return null;
    const own = nodes[id];
    if (Object.prototype.hasOwnProperty.call(nodes, id) && isJsonObject(own)) return own;
    for (const raw of Object.values(nodes)) {
      if (!isJsonObject(raw)) continue;
      const body = bodyOf(raw);
      const hit = body ? walk(body.nodes) : null;
      if (hit) return hit;
    }
    return null;
  };
  return walk(description.nodes);
}

/** How a value is rendered (M70 `q214yq82`). */
export type ExplorerValueKind = 'not-set' | 'boolean' | 'text' | 'template' | 'object' | 'list' | 'json';

/** One field of the panel: its key, the schema's `description` and the rendering of its value. */
export interface ExplorerField {
  key: string;
  /** The `description` of the property in the schema, the hint of the row; `null` for an unknown field. */
  hint: string | null;
  value: ExplorerValue;
}

export type ExplorerValue =
  | { kind: 'not-set' }
  | { kind: 'boolean'; text: 'yes' | 'no' }
  | { kind: 'text'; text: string }
  | { kind: 'template'; text: string }
  | { kind: 'json'; text: string }
  | { kind: 'object'; entries: Array<{ key: string; value: ExplorerValue }> }
  | { kind: 'list'; items: ExplorerValue[] };

/** A value is multi-line when its row aligns to `start` (FieldRow `align: start`). */
export function isMultiline(value: ExplorerValue): boolean {
  if (value.kind === 'json' || value.kind === 'object' || value.kind === 'list') return true;
  if (value.kind === 'template' || value.kind === 'text') return value.text.includes('\n');
  return false;
}

/** The content of the panel for one node. */
export type ExplorerContent =
  | {
      /** The node's type has a row in the projection: its schema's fields. */
      kind: 'fields';
      /** Fields of the schema, in the order of its `properties`, the container's body field left out. */
      fields: ExplorerField[];
      /** Fields of the node outside its type's schema, with their value. */
      unknown: ExplorerField[];
    }
  | {
      /** A type outside the registry: the raw JSON of the node. */
      kind: 'raw';
      json: string;
    };

const DEF_REF = /^#\/\$defs\/(.+)$/;

/** The name of the shared `$defs` entry a schema points at, or `null`. */
function refName(schema: unknown): string | null {
  if (!isJsonObject(schema) || typeof schema.$ref !== 'string') return null;
  return DEF_REF.exec(schema.$ref)?.[1] ?? null;
}

interface SchemaCtx {
  defs: Json;
}

/** Resolves a `$ref` into the shared `$defs`; any other schema stays as it is. */
function resolve(schema: unknown, ctx: SchemaCtx): Json | null {
  const name = refName(schema);
  if (name !== null) {
    const def = ctx.defs[name];
    return isJsonObject(def) ? def : null;
  }
  return isJsonObject(schema) ? schema : null;
}

/**
 * A field whose value is a schema (e.g. `result`): an object schema that
 * declares neither its properties nor the schema of its additional ones —
 * the value is free JSON, shown formatted.
 */
function isSchemaValued(schema: Json | null): boolean {
  if (!schema || schema.type !== 'object') return false;
  return !('properties' in schema) && !('additionalProperties' in schema) && !('oneOf' in schema) && !('anyOf' in schema);
}

/** The schema of one key of an object value: its property, a branch's property, or the schema of additional properties. */
function childSchema(schema: Json | null, key: string, ctx: SchemaCtx): unknown {
  if (!schema) return null;
  if (isJsonObject(schema.properties) && key in schema.properties) return schema.properties[key];
  for (const branchKey of ['oneOf', 'anyOf'] as const) {
    const branches = schema[branchKey];
    if (!Array.isArray(branches)) continue;
    for (const b of branches) {
      const r = resolve(b, ctx);
      if (r && isJsonObject(r.properties) && key in r.properties) return r.properties[key];
    }
  }
  return isJsonObject(schema.additionalProperties) ? schema.additionalProperties : null;
}

/** M70 `q214yq82`: the rendering of a value by the type its field schema gives it. */
export function explorerValue(value: unknown, schema: unknown, ctx: SchemaCtx): ExplorerValue {
  if (value === undefined || value === null) return { kind: 'not-set' };
  const resolved = resolve(schema, ctx);
  if (refName(schema) === 'template' && typeof value === 'string') return { kind: 'template', text: value };
  if (isSchemaValued(resolved)) return { kind: 'json', text: JSON.stringify(value, null, 2) };
  if (typeof value === 'boolean') return { kind: 'boolean', text: value ? 'yes' : 'no' };
  if (typeof value === 'string') return { kind: 'text', text: value };
  if (typeof value === 'number') return { kind: 'text', text: String(value) };
  if (Array.isArray(value)) {
    const itemSchema = resolved && 'items' in resolved ? resolved.items : null;
    return { kind: 'list', items: value.map((v) => explorerValue(v, itemSchema, ctx)) };
  }
  if (isJsonObject(value)) {
    return {
      kind: 'object',
      entries: Object.entries(value).map(([key, v]) => ({ key, value: explorerValue(v, childSchema(resolved, key, ctx), ctx) })),
    };
  }
  return { kind: 'text', text: String(value) };
}

/**
 * M70 `4jzy6227`: the content of the panel. A type with a row in the
 * projection — the fields of its schema in the order of `properties` (label:
 * the key, hint: its `description`), the body field of a container left out
 * (the graph draws the body), and the node's fields outside the schema as
 * `unknown fields`; a type outside the registry — the raw JSON of the node.
 */
export function explorerContent(node: Json, projection: WorkflowNodeTypesResponse): ExplorerContent {
  const row = typeof node.type === 'string' ? projection.types.find((r) => r.type === node.type) : undefined;
  if (!row) return { kind: 'raw', json: JSON.stringify(node, null, 2) };
  const ctx: SchemaCtx = { defs: isJsonObject(projection.defs) ? projection.defs : {} };
  const properties = isJsonObject(row.fields.properties) ? row.fields.properties : {};
  const bodyField = row.kind === 'container' ? row.bodyField ?? null : null;
  const fields: ExplorerField[] = [];
  for (const [key, schema] of Object.entries(properties)) {
    if (key === bodyField) continue;
    const hint = isJsonObject(schema) && typeof schema.description === 'string' ? schema.description : null;
    fields.push({ key, hint, value: explorerValue(node[key], schema, ctx) });
  }
  const unknown: ExplorerField[] = [];
  for (const [key, value] of Object.entries(node)) {
    // `type` belongs to every node (the envelope adds it), not to a type's schema.
    if (key === 'type' || key in properties) continue;
    unknown.push({ key, hint: null, value: explorerValue(value, null, ctx) });
  }
  return { kind: 'fields', fields, unknown };
}

/** Splits a template into plain text and its `{{…}}` insertions, in order. */
export function templateParts(text: string): Array<{ text: string; insertion: boolean }> {
  const out: Array<{ text: string; insertion: boolean }> = [];
  const re = /\{\{[^}]*\}\}/g;
  let last = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), insertion: false });
    out.push({ text: m[0], insertion: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), insertion: false });
  return out;
}
