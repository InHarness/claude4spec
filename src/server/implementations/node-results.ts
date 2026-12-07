/**
 * 2.1.122 — M65 (Brief Implementation), `zz8f1kjj`, L22 `nproes48`: the result
 * of a node of the workflow `brief-implementation` is checked against the
 * `result` of that node in the description `c4s-workflow/1`
 * (`./brief-implementation.json`, code-snippet `opis-workflow-brief-implementation`).
 * The separate result schemas of the roles (`wynik-roli-brief-implementation-*`)
 * and the module's plan validator are gone: the description is the one place a
 * node's result is declared, and the planner checks the conditions of its plan
 * itself (its node's prompt).
 *
 * The check covers the subset of JSON Schema the description uses: `type`,
 * `required`, `properties`, `items`, `enum` and `minItems`. Fields the schema
 * does not name are admitted (the engine's own `status` and `confirmNoChanges`
 * of a writing node among them). Every problem is reported at once, with a
 * path from `result`.
 */
import { describedNodes, type WorkflowDescription } from '../workflows/description.js';
import type { WorkflowResultProblem } from '../workflows/declaration.js';

type Schema = Readonly<Record<string, unknown>>;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The `result` schema of the context-agent node `nodeId` of the description, in any container. */
export function nodeResultSchema(desc: Pick<WorkflowDescription, 'nodes'>, nodeId: string): Schema {
  const found = describedNodes(desc).find((n) => n.id === nodeId)?.node;
  if (found?.type !== 'context-agent') throw new Error(`brief-implementation: the description has no context-agent node ${nodeId}`);
  return found.result;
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

/** Every problem of `value` against `schema`, the paths starting at `path`. */
export function schemaProblems(schema: Schema, value: unknown, path = 'result'): WorkflowResultProblem[] {
  const problems: WorkflowResultProblem[] = [];
  const walk = (s: Schema, v: unknown, p: string) => {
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
      if (isObject(s.items)) v.forEach((item, i) => walk(s.items as Schema, item, `${p}[${i}]`));
    }
  };
  walk(schema, value, path);
  return problems;
}
