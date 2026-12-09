/**
 * 2.1.129 — M66 (Workflow Runs) — the internal operation "validation of the
 * description" (M66 `vk0kul02`): it gets the content of a description and
 * returns the list of errors counted by the rules of the workflow registry
 * (M66 `j50xaclv`), each with the path of a node or a field and a message.
 *
 *  - the schema `c4s-workflow/1` (code-snippet `schemat-opisu-workflow`),
 *    checked structurally here — required and additional properties, types,
 *    enums, patterns, the closed node catalogue;
 *  - the static rules: `description` non-empty, every `settings` default
 *    matching its type and limits, every `settings.<key>` path naming a
 *    declaration or `commands`, every input `kind` a key of the artifact-kind
 *    registry (M36), edges within one container and on a port of the node's
 *    type, `@break` / `@continue` only in a `loop` body, every container
 *    acyclic with its `entry` among its nodes, node ids unique in the whole
 *    description, the `nodes.` / `all.nodes.` / `previous.` / `loop.` / `as`
 *    path rules (`./description.ts`), `model` among the server's aliases, and
 *    every path through a writing `context-agent` or `checks` reaching a
 *    `commit` before `end` (in a `forEach` body: before the end of the
 *    iteration of that body or of an ancestor's).
 *
 * The project-dependent rules — `contextType`, the `args` keys and `planMode`
 * against the run project's context-type registry — are not here: the list
 * and the start check them in the run project (`./workflow-list.ts`).
 *
 * No channel renders this operation: it is called in the server process by the
 * workflow registry and by the description read of M70. No agent tool exposes it.
 * Pure functions: no I/O.
 */
import { SELECTABLE_MODELS } from '../../core/agent/models.js';
import { ARTIFACT_KIND_OF_ROOT_KIND } from '../services/artifact-registry.js';
import {
  descriptionAllNodesPathProblems,
  descriptionNodeIdProblems,
  descriptionPathRuleProblems,
  describedNodes,
  nodePaths,
  type WorkflowDescription,
  type WorkflowDescriptionBody,
  type WorkflowDescriptionNode,
} from './description.js';

/** One error of the description: `path` names a node or a field (`''` — the whole description). */
export interface WorkflowDescriptionRuleError {
  path: string;
  message: string;
}

type Errors = WorkflowDescriptionRuleError[];

const ID_RE = /^[a-z][A-Za-z0-9]*$/;
const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PATH_RE = /^(input|run|settings|loop|nodes|previous\.nodes|all\.nodes|[a-z][A-Za-z0-9]*)(\.[A-Za-z0-9_-]+)+$|^\$(index|isLast|path)$/;
const EFFORT_LEVELS = ['off', 'low', 'medium', 'high', 'max'];
const EFFORT_SETTING_RE = /^\{\{settings\.[^}]+\}\}$/;
const INPUT_KINDS = ['plans', 'briefs', 'patches'];
const PORTS = ['next', 'pass', 'fail', 'true', 'false', 'exhausted', 'empty', 'answer', 'approve', 'reject'];
const NODE_TYPES = ['context-agent', 'checks', 'branch', 'forEach', 'loop', 'commit', 'wait', 'end'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const at = (base: string, key: string) => (base === '' ? key : `${base}.${key}`);
const show = (v: unknown) => JSON.stringify(v);

// ─── Schema `c4s-workflow/1` ──────────────────────────────────────────────

/** An object with its required and allowed keys; `false` (and an error) when `v` is not an object. */
function objectShape(errs: Errors, path: string, v: unknown, required: readonly string[], allowed: readonly string[] | null): v is Record<string, unknown> {
  if (!isObj(v)) {
    errs.push({ path, message: 'must be an object' });
    return false;
  }
  for (const key of required) if (!(key in v)) errs.push({ path: at(path, key), message: 'is required' });
  if (allowed) for (const key of Object.keys(v)) if (!allowed.includes(key)) errs.push({ path: at(path, key), message: 'is not a property of the schema' });
  return true;
}

function idValue(errs: Errors, path: string, v: unknown): void {
  if (typeof v !== 'string' || !ID_RE.test(v)) errs.push({ path, message: `must be an identifier ^[a-z][A-Za-z0-9]*$, got ${show(v)}` });
}

function kebabValue(errs: Errors, path: string, v: unknown): void {
  if (typeof v !== 'string' || !KEBAB_RE.test(v)) errs.push({ path, message: `must be kebab-case, got ${show(v)}` });
}

function pathValue(errs: Errors, path: string, v: unknown): void {
  if (typeof v !== 'string' || !PATH_RE.test(v)) errs.push({ path, message: `must be a path (input.<name>, run.id, settings.<key>, nodes.<id>.<field>, …), got ${show(v)}` });
}

function templateValue(errs: Errors, path: string, v: unknown): void {
  if (typeof v !== 'string' || v.length === 0) errs.push({ path, message: 'must be a non-empty string' });
}

function enumValue(errs: Errors, path: string, v: unknown, values: readonly unknown[]): void {
  if (!values.includes(v)) errs.push({ path, message: `must be one of ${values.map(show).join(', ')}, got ${show(v)}` });
}

function predicateValue(errs: Errors, path: string, v: unknown): void {
  if (!isObj(v)) {
    errs.push({ path, message: 'must be an object { path, is } or { path, equals }' });
    return;
  }
  const keys = Object.keys(v);
  if ('is' in v && !('equals' in v)) {
    objectShape(errs, path, v, ['path', 'is'], ['path', 'is']);
    enumValue(errs, at(path, 'is'), v.is, ['empty', 'nonEmpty']);
  } else if ('equals' in v && !('is' in v)) {
    objectShape(errs, path, v, ['path', 'equals'], ['path', 'equals']);
    const e = v.equals;
    if (!(e === null || ['string', 'number', 'boolean'].includes(typeof e))) {
      errs.push({ path: at(path, 'equals'), message: 'must be a string, a number, a boolean or null' });
    }
  } else {
    errs.push({ path, message: `must be exactly one of { path, is } or { path, equals }, got keys ${keys.join(', ') || 'none'}` });
    return;
  }
  if ('path' in v) pathValue(errs, at(path, 'path'), v.path);
}

function pathsValue(errs: Errors, path: string, v: unknown): void {
  if (Array.isArray(v)) {
    if (v.length === 0) errs.push({ path, message: 'must list at least one path' });
    v.forEach((p, i) => pathValue(errs, `${path}[${i}]`, p));
  } else pathValue(errs, path, v);
}

function settingDeclValue(errs: Errors, path: string, v: unknown): void {
  if (!isObj(v)) {
    errs.push({ path, message: 'must be an object { type, default }' });
    return;
  }
  switch (v.type) {
    case 'boolean':
      objectShape(errs, path, v, ['type', 'default'], ['type', 'default', 'description']);
      if ('default' in v && typeof v.default !== 'boolean') errs.push({ path: at(path, 'default'), message: 'must be a boolean' });
      break;
    case 'integer':
      objectShape(errs, path, v, ['type', 'default'], ['type', 'default', 'minimum', 'maximum', 'description']);
      if ('default' in v && !Number.isInteger(v.default)) errs.push({ path: at(path, 'default'), message: 'must be an integer' });
      for (const k of ['minimum', 'maximum']) {
        if (k in v && !Number.isInteger(v[k])) errs.push({ path: at(path, k), message: 'must be an integer' });
      }
      break;
    case 'string':
      objectShape(errs, path, v, ['type', 'default'], ['type', 'default', 'enum', 'description']);
      if ('default' in v && typeof v.default !== 'string') errs.push({ path: at(path, 'default'), message: 'must be a string' });
      if ('enum' in v && (!Array.isArray(v.enum) || v.enum.length === 0 || v.enum.some((e) => typeof e !== 'string'))) {
        errs.push({ path: at(path, 'enum'), message: 'must be a non-empty list of strings' });
      }
      break;
    default:
      errs.push({ path: at(path, 'type'), message: `must be one of "boolean", "integer", "string", got ${show(v.type)}` });
      return;
  }
  if ('description' in v && typeof v.description !== 'string') errs.push({ path: at(path, 'description'), message: 'must be a string' });
}

function edgesValue(errs: Errors, path: string, v: unknown): void {
  if (!Array.isArray(v)) {
    errs.push({ path, message: 'must be a list of edges' });
    return;
  }
  v.forEach((e, i) => {
    const p = `${path}[${i}]`;
    if (!objectShape(errs, p, e, ['from', 'port', 'to'], ['from', 'port', 'to'])) return;
    if ('from' in e) idValue(errs, at(p, 'from'), e.from);
    if ('port' in e) enumValue(errs, at(p, 'port'), e.port, PORTS);
    if ('to' in e && e.to !== '@break' && e.to !== '@continue') idValue(errs, at(p, 'to'), e.to);
  });
}

function bodyValue(errs: Errors, path: string, v: unknown): void {
  if (!objectShape(errs, path, v, ['entry', 'nodes'], ['entry', 'nodes', 'edges'])) return;
  if ('entry' in v) idValue(errs, at(path, 'entry'), v.entry);
  if ('nodes' in v) nodesValue(errs, at(path, 'nodes'), v.nodes);
  if ('edges' in v) edgesValue(errs, at(path, 'edges'), v.edges);
}

function nodeValue(errs: Errors, path: string, v: unknown): void {
  if (!isObj(v)) {
    errs.push({ path, message: 'must be an object with a type' });
    return;
  }
  const type = v.type;
  if (!(NODE_TYPES as readonly unknown[]).includes(type)) {
    errs.push({ path: at(path, 'type'), message: `must be one of ${NODE_TYPES.map(show).join(', ')}, got ${show(type)}` });
    return;
  }
  switch (type) {
    case 'context-agent': {
      objectShape(errs, path, v, ['type', 'contextType', 'prompt', 'result'], ['type', 'contextType', 'args', 'planMode', 'model', 'effort', 'prompt', 'result']);
      if ('contextType' in v && typeof v.contextType !== 'string') errs.push({ path: at(path, 'contextType'), message: 'must be a string' });
      if ('args' in v) {
        if (!isObj(v.args)) errs.push({ path: at(path, 'args'), message: 'must be an object' });
        else {
          for (const [k, a] of Object.entries(v.args)) {
            if (!ID_RE.test(k)) errs.push({ path: at(path, `args.${k}`), message: 'is not a key ^[a-z][A-Za-z0-9]*$' });
            templateValue(errs, at(path, `args.${k}`), a);
          }
        }
      }
      if ('planMode' in v && typeof v.planMode !== 'boolean') errs.push({ path: at(path, 'planMode'), message: 'must be a boolean' });
      if ('model' in v && typeof v.model !== 'string') errs.push({ path: at(path, 'model'), message: 'must be a string' });
      if ('effort' in v && !(EFFORT_LEVELS.includes(v.effort as string) || (typeof v.effort === 'string' && EFFORT_SETTING_RE.test(v.effort)))) {
        errs.push({ path: at(path, 'effort'), message: `must be one of ${EFFORT_LEVELS.join(', ')} or {{settings.<key>}}, got ${show(v.effort)}` });
      }
      if ('prompt' in v) templateValue(errs, at(path, 'prompt'), v.prompt);
      if ('result' in v && !isObj(v.result)) errs.push({ path: at(path, 'result'), message: 'must be an object (the JSON Schema of the result)' });
      break;
    }
    case 'checks':
      objectShape(errs, path, v, ['type', 'kind'], ['type', 'kind']);
      if ('kind' in v) kebabValue(errs, at(path, 'kind'), v.kind);
      break;
    case 'branch':
      objectShape(errs, path, v, ['type', 'predicate'], ['type', 'predicate']);
      if ('predicate' in v) predicateValue(errs, at(path, 'predicate'), v.predicate);
      break;
    case 'forEach':
      objectShape(errs, path, v, ['type', 'items', 'as', 'body'], ['type', 'items', 'as', 'where', 'body']);
      if ('items' in v) pathValue(errs, at(path, 'items'), v.items);
      if ('as' in v) idValue(errs, at(path, 'as'), v.as);
      if ('where' in v) predicateValue(errs, at(path, 'where'), v.where);
      if ('body' in v) bodyValue(errs, at(path, 'body'), v.body);
      break;
    case 'loop':
      objectShape(errs, path, v, ['type', 'max', 'body'], ['type', 'max', 'body']);
      if ('max' in v) {
        const max = v.max;
        const ok = (Number.isInteger(max) && (max as number) >= 0) || (typeof max === 'string' && max.startsWith('settings.'));
        if (!ok) errs.push({ path: at(path, 'max'), message: `must be an integer ≥ 0 or a path settings.<key>, got ${show(max)}` });
      }
      if ('body' in v) bodyValue(errs, at(path, 'body'), v.body);
      break;
    case 'commit':
      objectShape(errs, path, v, ['type', 'subject'], ['type', 'subject', 'exceptKinds']);
      if ('subject' in v) templateValue(errs, at(path, 'subject'), v.subject);
      if ('exceptKinds' in v) {
        if (!Array.isArray(v.exceptKinds)) errs.push({ path: at(path, 'exceptKinds'), message: 'must be a list' });
        else v.exceptKinds.forEach((k, i) => kebabValue(errs, `${at(path, 'exceptKinds')}[${i}]`, k));
      }
      break;
    case 'wait':
      objectShape(errs, path, v, ['type', 'reason', 'question'], ['type', 'reason', 'question', 'gate']);
      if ('reason' in v) kebabValue(errs, at(path, 'reason'), v.reason);
      if ('question' in v) templateValue(errs, at(path, 'question'), v.question);
      if ('gate' in v && typeof v.gate !== 'boolean') errs.push({ path: at(path, 'gate'), message: 'must be a boolean' });
      break;
    case 'end':
      objectShape(errs, path, v, ['type'], ['type', 'reason']);
      if ('reason' in v) kebabValue(errs, at(path, 'reason'), v.reason);
      break;
  }
}

function nodesValue(errs: Errors, path: string, v: unknown): void {
  if (!isObj(v)) {
    errs.push({ path, message: 'must be an object of nodes' });
    return;
  }
  if (Object.keys(v).length === 0) errs.push({ path, message: 'must hold at least one node' });
  for (const [id, node] of Object.entries(v)) {
    if (!ID_RE.test(id)) errs.push({ path: at(path, id), message: 'is not a node identifier ^[a-z][A-Za-z0-9]*$' });
    nodeValue(errs, at(path, id), node);
  }
}

/** The errors of `raw` against the schema `c4s-workflow/1`; `[]` when it conforms. */
export function workflowDescriptionSchemaErrors(raw: unknown): WorkflowDescriptionRuleError[] {
  const errs: Errors = [];
  const top = ['$schema', 'description', 'settings', 'inputs', 'commitRepository', 'entry', 'nodes', 'edges', 'outputs'];
  if (!objectShape(errs, '', raw, ['$schema', 'description', 'inputs', 'commitRepository', 'entry', 'nodes'], top)) {
    return [{ path: '', message: 'the description must be a JSON object' }];
  }
  const d = raw;
  if ('$schema' in d && d.$schema !== 'c4s-workflow/1') errs.push({ path: '$schema', message: `must be "c4s-workflow/1", got ${show(d.$schema)}` });
  if ('description' in d && (typeof d.description !== 'string' || d.description.length === 0)) {
    errs.push({ path: 'description', message: 'must be a non-empty sentence' });
  }
  if ('settings' in d) {
    if (!isObj(d.settings)) errs.push({ path: 'settings', message: 'must be an object of declarations' });
    else {
      for (const [key, decl] of Object.entries(d.settings)) {
        if (!ID_RE.test(key) || key === 'commands') errs.push({ path: `settings.${key}`, message: 'is not a settings key (an identifier other than "commands")' });
        settingDeclValue(errs, `settings.${key}`, decl);
      }
    }
  }
  if ('inputs' in d) {
    if (!isObj(d.inputs)) errs.push({ path: 'inputs', message: 'must be an object' });
    else {
      const names = Object.keys(d.inputs);
      if (names.length !== 1) errs.push({ path: 'inputs', message: `must declare exactly one input artifact, got ${names.length}` });
      for (const [name, input] of Object.entries(d.inputs)) {
        const p = `inputs.${name}`;
        if (!ID_RE.test(name)) errs.push({ path: p, message: 'is not an input name ^[a-z][A-Za-z0-9]*$' });
        if (!objectShape(errs, p, input, ['type', 'kind'], ['type', 'kind', 'project'])) continue;
        if ('type' in input && input.type !== 'artifact') errs.push({ path: at(p, 'type'), message: `must be "artifact", got ${show(input.type)}` });
        if ('kind' in input) enumValue(errs, at(p, 'kind'), input.kind, INPUT_KINDS);
        if ('project' in input) enumValue(errs, at(p, 'project'), input.project, ['run', 'param']);
      }
    }
  }
  if ('commitRepository' in d) enumValue(errs, 'commitRepository', d.commitRepository, ['spec', 'code']);
  if ('entry' in d) idValue(errs, 'entry', d.entry);
  if ('nodes' in d) nodesValue(errs, 'nodes', d.nodes);
  if ('edges' in d) edgesValue(errs, 'edges', d.edges);
  if ('outputs' in d && objectShape(errs, 'outputs', d.outputs, [], ['decisions', 'conflicts'])) {
    const outputs = d.outputs as Record<string, unknown>;
    for (const key of ['decisions', 'conflicts']) if (key in outputs) pathsValue(errs, `outputs.${key}`, outputs[key]);
  }
  return errs;
}

// ─── Static rules ─────────────────────────────────────────────────────────

/** The path of a node in the description: `nodes.<a>.body.nodes.<b>` for a node in the body of `a`. */
export function descriptionNodePath(containers: readonly string[], id: string): string {
  return [...containers, id].map((c) => `nodes.${c}`).join('.body.');
}

/** The path of a container: `''` for the top level, `nodes.<a>.body` for the body of `a`. */
function containerPath(containers: readonly string[]): string {
  return containers.length === 0 ? '' : `${descriptionNodePath(containers.slice(0, -1), containers[containers.length - 1]!)}.body`;
}

/** The ports of a node's type (M66 `qkwk4tui`). */
export function nodePorts(node: WorkflowDescriptionNode): readonly string[] {
  switch (node.type) {
    case 'context-agent':
    case 'forEach':
      return ['next'];
    case 'checks':
      return ['pass', 'fail'];
    case 'branch':
      return ['true', 'false'];
    case 'loop':
      return ['next', 'exhausted'];
    case 'commit':
      return ['next', 'empty'];
    case 'wait':
      return node.gate === true ? ['approve', 'reject'] : ['answer'];
    case 'end':
      return [];
  }
}

interface Container {
  containers: readonly string[];
  /** The kind of the container: the top level, or the body of a `forEach` / `loop`. */
  kind: 'top' | 'forEach' | 'loop';
  body: Pick<WorkflowDescriptionBody, 'entry' | 'nodes' | 'edges'>;
}

function containersOf(desc: WorkflowDescription): Container[] {
  const out: Container[] = [{ containers: [], kind: 'top', body: { entry: desc.entry, nodes: desc.nodes, edges: desc.edges ?? [] } }];
  for (const { id, node, containers } of describedNodes(desc)) {
    if (node.type === 'forEach' || node.type === 'loop') {
      out.push({ containers: [...containers, id], kind: node.type, body: { entry: node.body.entry, nodes: node.body.nodes, edges: node.body.edges ?? [] } });
    }
  }
  return out;
}

/** Edges, ports, `@break` / `@continue`, `entry` and acyclicity of every container. */
function graphErrors(desc: WorkflowDescription): Errors {
  const errs: Errors = [];
  for (const { containers, kind, body } of containersOf(desc)) {
    const cp = containerPath(containers);
    const ids = new Set(Object.keys(body.nodes));
    if (!ids.has(body.entry)) errs.push({ path: at(cp, 'entry'), message: `names ${show(body.entry)}, which is not a node of this container` });
    const next = new Map<string, string[]>([...ids].map((id) => [id, []]));
    (body.edges ?? []).forEach((e, i) => {
      const ep = `${at(cp, 'edges')}[${i}]`;
      const from = body.nodes[e.from];
      if (!from) errs.push({ path: at(ep, 'from'), message: `names ${show(e.from)}, which is not a node of this container` });
      else if (!nodePorts(from).includes(e.port)) {
        errs.push({ path: at(ep, 'port'), message: `${show(e.port)} is not a port of node ${e.from} of type ${from.type} (ports: ${nodePorts(from).join(', ') || 'none'})` });
      }
      if (e.to === '@break' || e.to === '@continue') {
        if (kind !== 'loop') errs.push({ path: at(ep, 'to'), message: `${e.to} stands only in the body of a loop` });
      } else if (!ids.has(e.to)) errs.push({ path: at(ep, 'to'), message: `names ${show(e.to)}, which is not a node of this container` });
      else if (from) next.get(e.from)!.push(e.to);
    });
    // Acyclicity: the one cycle is the next pass of a `loop` body, which is no edge.
    const state = new Map<string, 'open' | 'done'>();
    const cycleAt = new Set<string>();
    const visit = (id: string) => {
      state.set(id, 'open');
      for (const to of next.get(id) ?? []) {
        const s = state.get(to);
        if (s === 'open') cycleAt.add(to);
        else if (s === undefined) visit(to);
      }
      state.set(id, 'done');
    };
    for (const id of ids) if (!state.has(id)) visit(id);
    for (const id of cycleAt) {
      errs.push({ path: descriptionNodePath(containers, id), message: `node ${id} lies on a cycle of ${containers.length === 0 ? 'the top level' : `the body of ${containers.join('/')}`}; a container must be acyclic` });
    }
  }
  return errs;
}

/** Every `settings` default within its declaration's limits; every `settings.<key>` path naming a declaration or `commands`. */
function settingsErrors(desc: WorkflowDescription): Errors {
  const errs: Errors = [];
  const settings = desc.settings ?? {};
  for (const [key, decl] of Object.entries(settings)) {
    const p = `settings.${key}.default`;
    if (decl.type === 'integer') {
      if (decl.minimum !== undefined && decl.default < decl.minimum) errs.push({ path: p, message: `${decl.default} is below the minimum ${decl.minimum}` });
      if (decl.maximum !== undefined && decl.default > decl.maximum) errs.push({ path: p, message: `${decl.default} is above the maximum ${decl.maximum}` });
    } else if (decl.type === 'string' && decl.enum && !decl.enum.includes(decl.default)) {
      errs.push({ path: p, message: `${show(decl.default)} is not one of ${decl.enum.map(show).join(', ')}` });
    }
  }
  const declared = new Set([...Object.keys(settings), 'commands']);
  const check = (where: string, path: string) => {
    const segs = path.trim().split('.');
    if (segs[0] !== 'settings') return;
    if (segs.length < 2 || !declared.has(segs[1]!)) {
      errs.push({ path: where, message: `${path} names the settings key ${show(segs[1] ?? '')}, which the description's settings do not declare (nor is it commands)` });
    }
  };
  for (const { id, node, containers } of describedNodes(desc)) {
    for (const { where, path } of nodePaths(node)) check(`${descriptionNodePath(containers, id)}.${where}`, path);
  }
  for (const key of ['decisions', 'conflicts'] as const) {
    const v = desc.outputs?.[key];
    for (const path of v === undefined ? [] : typeof v === 'string' ? [v] : v) check(`outputs.${key}`, path);
  }
  return errs;
}

/** Every input `kind` a key of the artifact-kind registry (M36). */
function inputErrors(desc: WorkflowDescription): Errors {
  const keys = Object.keys(ARTIFACT_KIND_OF_ROOT_KIND);
  return Object.entries(desc.inputs).flatMap(([name, input]) =>
    keys.includes(input.kind) ? [] : [{ path: `inputs.${name}.kind`, message: `${show(input.kind)} is not a key of the artifact-kind registry` }],
  );
}

/** `model` of every `context-agent`: an alias of the server or `{{settings.<key>}}`. */
function modelErrors(desc: WorkflowDescription): Errors {
  const errs: Errors = [];
  for (const { id, node, containers } of describedNodes(desc)) {
    if (node.type !== 'context-agent' || node.model === undefined) continue;
    if (/^\{\{\s*settings\.[^}]+\}\}$/.test(node.model)) continue;
    if (!(SELECTABLE_MODELS as readonly string[]).includes(node.model)) {
      errs.push({ path: `${descriptionNodePath(containers, id)}.model`, message: `${show(node.model)} is not a model alias of the server (${SELECTABLE_MODELS.join(', ')})` });
    }
  }
  return errs;
}

/**
 * Every path through a `context-agent` without plan mode or through `checks`
 * reaches a `commit` before `end`; in a `forEach` body before the end of the
 * iteration of that body or of an ancestor's. A container whose body can end
 * with uncommitted work counts, in its parent, as a node that leaves work.
 */
/** The ports whose missing edge is a `waiting` of the engine, not the end of the container (M66 `k9w6q5f0`). */
const WAITING_PORTS_WITHOUT_EDGE: ReadonlySet<string> = new Set(['fail', 'exhausted', 'empty']);

function commitErrors(desc: WorkflowDescription): Errors {
  const errs: Errors = [];
  const pathOfNode = new Map<string, string>();
  for (const { id, containers } of describedNodes(desc)) if (!pathOfNode.has(id)) pathOfNode.set(id, descriptionNodePath(containers, id));
  const reported = new Set<string>();
  const report = (source: string, message: string) => {
    const path = pathOfNode.get(source) ?? `nodes.${source}`;
    if (reported.has(path)) return;
    reported.add(path);
    errs.push({ path, message });
  };

  /**
   * The node whose uncommitted work can leave the container, or `null`.
   * `underForEach` — some ancestor of the container is a `forEach`, whose
   * iteration still has to take that work; a `forEach` with no `forEach`
   * ancestor is where uncommitted work of its body is reported.
   */
  const walk = (containers: readonly string[], kind: Container['kind'], body: Container['body'], underForEach: boolean): string | null => {
    const nodes = body.nodes;
    const edgeOf = new Map<string, string>();
    for (const e of body.edges ?? []) edgeOf.set(`${e.from}\u0000${e.port}`, e.to);
    // The dirty source a container node leaves when its body ends uncommitted.
    const containerDirty = new Map<string, string | null>();
    for (const [id, node] of Object.entries(nodes)) {
      if (node.type === 'forEach' || node.type === 'loop') {
        const inner = [...containers, id];
        const leaves = walk(inner, node.type, node.body, underForEach || node.type === 'forEach');
        if (leaves !== null && node.type === 'forEach' && !underForEach) {
          report(leaves, `node ${leaves} leaves changes that no commit takes before the end of the iteration of forEach ${id}`);
          containerDirty.set(id, null);
        } else containerDirty.set(id, leaves);
      }
    }
    let exitDirty: string | null = null;
    const seen = new Set<string>();
    const stack: { id: string; dirty: string | null }[] = [{ id: body.entry, dirty: null }];
    while (stack.length > 0) {
      const { id, dirty } = stack.pop()!;
      const key = `${id}\u0000${dirty ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const node = nodes[id];
      if (!node) continue;
      let after = dirty;
      if (node.type === 'commit') after = null;
      else if ((node.type === 'context-agent' && node.planMode !== true) || node.type === 'checks') after = id;
      else if (node.type === 'forEach' || node.type === 'loop') after = containerDirty.get(id) ?? dirty;
      if (node.type === 'end') {
        if (dirty !== null) report(dirty, `node ${dirty} leaves changes on a path that reaches end ${id} without a commit`);
        continue;
      }
      for (const port of nodePorts(node)) {
        const to = edgeOf.get(`${id}\u0000${port}`);
        // M66 `k9w6q5f0`: `fail` of `checks`, `exhausted` of `loop` and `empty` of `commit` without
        // an edge make the run wait (checks-failed, max-rounds, no-changes): the path stops there
        // and never leaves the container, so it carries no work out of it.
        if (to === undefined && WAITING_PORTS_WITHOUT_EDGE.has(port)) continue;
        if (to === undefined || to === '@break' || to === '@continue') {
          if (after !== null && exitDirty === null) exitDirty = after;
          if (after !== null && kind === 'top') report(after, `node ${after} leaves changes on a path that ends the run without a commit`);
          continue;
        }
        stack.push({ id: to, dirty: after });
      }
    }
    return exitDirty;
  };
  walk([], 'top', { entry: desc.entry, nodes: desc.nodes, edges: desc.edges ?? [] }, false);
  return errs;
}

/**
 * The path a problem of the path rules of `./description.ts` concerns, read
 * from the shape of its message: `node id <id> …` and `<reader>.<field>: <path> …`
 * (the reader being a node id or `outputs`). `''` — the whole description.
 */
function problemPath(message: string, pathOfNode: ReadonlyMap<string, string>): string {
  const dup = /^node id (\S+) /.exec(message);
  if (dup) return pathOfNode.get(dup[1]!) ?? `nodes.${dup[1]}`;
  const read = /^([^.\s:]+)\.([^:]+): /.exec(message);
  if (read) {
    const [, reader, field] = read;
    if (reader === 'outputs') return `outputs.${field}`;
    const node = pathOfNode.get(reader!);
    if (node) return `${node}.${field}`;
  }
  return '';
}

/** The node-id and path rules of `./description.ts`, each bound to the path of its node or field. */
function pathRuleErrors(desc: WorkflowDescription): Errors {
  const pathOfNode = new Map<string, string>();
  for (const { id, containers } of describedNodes(desc)) if (!pathOfNode.has(id)) pathOfNode.set(id, descriptionNodePath(containers, id));
  return [...descriptionNodeIdProblems(desc), ...descriptionAllNodesPathProblems(desc), ...descriptionPathRuleProblems(desc)].map((message) => ({
    path: problemPath(message, pathOfNode),
    message,
  }));
}

/**
 * The internal operation "validation of the description": the schema first —
 * a description that does not conform gets only the schema's errors, since the
 * static rules read its structure — then every static rule of the registry.
 * `[]` when the description passes.
 */
export function validateWorkflowDescription(raw: unknown): WorkflowDescriptionRuleError[] {
  const schema = workflowDescriptionSchemaErrors(raw);
  if (schema.length > 0) return schema;
  const desc = raw as WorkflowDescription;
  return [
    ...settingsErrors(desc),
    ...inputErrors(desc),
    ...graphErrors(desc),
    ...pathRuleErrors(desc),
    ...modelErrors(desc),
    ...commitErrors(desc),
  ];
}
