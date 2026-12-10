/**
 * 2.1.129 — M66 (Workflow Runs), `4wjznbrz`: the result of a `context-agent`
 * node is validated only by the node's JSON Schema (`result` of the node in the
 * description `c4s-workflow/1`) composed with the base field `status` ∈
 * `finished` | `stopped-early`. There are no other validators: what the schema
 * does not express, the agent checks itself, by its prompt.
 *
 * (Moved here from `implementations/node-results.ts`, where 2.1.122 checked
 * the results of `brief-implementation` alone; every workflow's node result is
 * checked here now.)
 *
 * The check covers the subset of JSON Schema the descriptions use: `type`,
 * `required`, `properties`, `items`, `enum`, `minItems` and `allOf` (the
 * composition with the base status). Fields the schema does not name are
 * admitted. Every problem is reported at once, with a path from `result`.
 */
import { describedNodes, type WorkflowDescription } from './description.js';
import type { WorkflowResultProblem } from './declaration.js';
import { nodeTypeEntry } from './node-types.js';

/** A node's result schema — a JSON Schema object. */
export type WorkflowResultSchema = Readonly<Record<string, unknown>>;

/** The base statuses every node result carries (`status: finished|stopped-early`). */
export const BASE_RESULT_STATUSES = ['finished', 'stopped-early'] as const;
export type WorkflowResultStatus = (typeof BASE_RESULT_STATUSES)[number];

/** The base schema: an object with `status` ∈ {@link BASE_RESULT_STATUSES}. */
export const BASE_RESULT_SCHEMA: WorkflowResultSchema = Object.freeze({
  type: 'object',
  required: ['status'],
  properties: { status: { enum: [...BASE_RESULT_STATUSES] } },
});

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The result schema of the node `nodeId` of the description, in any container
 * (M66 `t7abl151`, L23 `k2ed75wr`): the node's type must have the trait
 * `opensSubthread`, and the schema is the node's field that trait names
 * (`traits.opensSubthread.resultSchemaField` of the type's entry).
 */
export function nodeResultSchema(desc: Pick<WorkflowDescription, 'nodes'>, nodeId: string): WorkflowResultSchema {
  const found = describedNodes(desc).find((n) => n.id === nodeId)?.node as unknown as Readonly<Record<string, unknown>> | undefined;
  if (!found) throw new Error(`the description has no node ${nodeId}`);
  const subthread = nodeTypeEntry(found.type)?.traits.opensSubthread ?? null;
  if (subthread === null) throw new Error(`the node ${nodeId} is of a type that opens no node sub-thread`);
  const schema = found[subthread.resultSchemaField];
  if (!isObject(schema)) throw new Error(`the node ${nodeId} has no result schema in its field ${subthread.resultSchemaField}`);
  return schema;
}

/** The node's schema composed with the base field `status` — what `submit_result` validates against. */
export function composeWithBaseStatus(schema: WorkflowResultSchema): WorkflowResultSchema {
  return { allOf: [BASE_RESULT_SCHEMA, schema] };
}

function typeProblem(type: unknown, value: unknown): string | null {
  switch (type) {
    case 'object':
      return isObject(value) ? null : 'expected an object';
    case 'array':
      return Array.isArray(value) ? null : 'expected an array';
    case 'string':
      return typeof value === 'string' ? null : 'expected a string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'expected a number';
    case 'integer':
      return Number.isInteger(value) ? null : 'expected an integer';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'expected a boolean';
    default:
      return null;
  }
}

/** Every problem of `value` against `schema`, the paths starting at `path`, each problem once. */
export function schemaProblems(schema: WorkflowResultSchema, value: unknown, path = 'result'): WorkflowResultProblem[] {
  const problems: WorkflowResultProblem[] = [];
  const walk = (s: WorkflowResultSchema, v: unknown, p: string) => {
    if (Array.isArray(s.allOf)) {
      for (const sub of s.allOf) if (isObject(sub)) walk(sub, v, p);
    }
    if (Array.isArray(s.enum) && !s.enum.some((e) => e === v)) {
      problems.push({ path: p, message: `expected one of ${s.enum.join(' | ')}, got ${JSON.stringify(v)}` });
      return;
    }
    const t = typeProblem(s.type, v);
    if (t !== null) {
      problems.push({ path: p, message: t });
      return;
    }
    if (isObject(v)) {
      const props = isObject(s.properties) ? s.properties : {};
      if (Array.isArray(s.required)) {
        for (const key of s.required) {
          if (typeof key === 'string' && v[key] === undefined) problems.push({ path: `${p}.${key}`, message: 'required' });
        }
      }
      for (const [key, sub] of Object.entries(props)) {
        if (v[key] !== undefined && isObject(sub)) walk(sub, v[key], `${p}.${key}`);
      }
    }
    if (Array.isArray(v)) {
      if (typeof s.minItems === 'number' && v.length < s.minItems) {
        problems.push({ path: p, message: `expected at least ${s.minItems} item${s.minItems === 1 ? '' : 's'}` });
      }
      if (isObject(s.items)) v.forEach((item, i) => walk(s.items as WorkflowResultSchema, item, `${p}[${i}]`));
    }
  };
  walk(schema, value, path);
  const seen = new Set<string>();
  return problems.filter((q) => {
    const k = `${q.path}\0${q.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
