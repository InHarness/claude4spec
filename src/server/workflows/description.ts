/**
 * 2.1.122 — M66 (Workflow Runs) — the workflow description `c4s-workflow/1`
 * (code-snippet `schemat-opisu-workflow`, M66 `ti8qifpo`) as far as the rules
 * of this release reach it:
 *
 *  - registration (M66 `j50xaclv`): a node id is unique in the WHOLE
 *    description, across every container at once, because a path names a node
 *    by its id alone; a path `all.nodes.<id>.<field>` names a node in ANY
 *    container of the description — the same, an ancestor's or a descendant's at
 *    any depth, also the body of a `forEach` or `loop` that may never run — with
 *    no precedence required; a path `nodes.<id>` names a node that precedes the
 *    reading node on every path of its container or of an ancestor container;
 *    the field of every path to a node is a field of that node's result;
 *    `previous.` and `loop.round` stand only in the body of a `loop`, and the
 *    name `as`, `$index`, `$isLast` and `$path` only in the body of its `forEach`;
 *  - evaluation (M66 `metjxutm`): `all.nodes.<id>.<field>` is the list of the
 *    field's values from every instance of the node finished before the read, in
 *    the whole run and in every container, in execution order; an empty list
 *    when no instance has finished (e.g. the node's container never ran). List
 *    fields are concatenated, scalar fields give a list of values, and a
 *    repeated instance counts once, with its last accepted result.
 *
 * Pure functions: no I/O, no engine state.
 *
 * The engine consumes them on both ends:
 *  - registration (`./registry.ts`, `workflowDeclarationProblems`): a
 *    declaration's `description` goes through {@link workflowDescriptionProblems};
 *    the template of every role is checked by {@link roleTemplateAllNodesProblems}
 *    — in a role declaration the roles are the nodes, so `all.nodes.<id>` must
 *    name a declared role, with no precedence required;
 *  - evaluation (`./loop.ts`, the first message of every role thread): the
 *    run file gives the instances finished so far ({@link runFileNodeInstances})
 *    and {@link renderAllNodesPlaceholders} fills the role's instruction.
 */
import { workflowStepsInOrder, type WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowRole } from './declaration.js';

/** A path string of the description (`#/$defs/path`). */
export type WorkflowDescriptionPath = string;

/** A predicate of `branch` and `where` (`#/$defs/predicate`). */
export type WorkflowDescriptionPredicate =
  | { path: WorkflowDescriptionPath; is: 'empty' | 'nonEmpty' }
  | { path: WorkflowDescriptionPath; equals: string | number | boolean | null };

/** One edge of a container (`#/$defs/edges`). */
export interface WorkflowDescriptionEdge {
  from: string;
  port: string;
  to: string;
}

/** The body of a container (`#/$defs/body`). */
export interface WorkflowDescriptionBody {
  entry: string;
  nodes: Readonly<Record<string, WorkflowDescriptionNode>>;
  edges?: readonly WorkflowDescriptionEdge[];
}

/** One node of the closed catalogue (`#/$defs/node`). */
export type WorkflowDescriptionNode =
  | {
      type: 'context-agent';
      contextType: string;
      args?: Readonly<Record<string, string>>;
      planMode?: boolean;
      model?: string;
      effort?: string;
      prompt: string;
      /** JSON Schema of the `submit_result` argument, without `status`. */
      result: { properties?: Readonly<Record<string, unknown>> } & Record<string, unknown>;
    }
  | { type: 'checks'; kind: string }
  | { type: 'branch'; predicate: WorkflowDescriptionPredicate }
  | { type: 'forEach'; items: WorkflowDescriptionPath; as: string; where?: WorkflowDescriptionPredicate; body: WorkflowDescriptionBody }
  | { type: 'loop'; max: number | string; body: WorkflowDescriptionBody }
  | { type: 'commit'; subject: string; exceptKinds?: readonly string[] }
  | { type: 'wait'; reason: string; question: string; gate?: boolean }
  | { type: 'end'; reason?: string };

/** One declaration of `settings` (`#/$defs/settingDecl`). */
export type WorkflowSettingDeclaration =
  | { type: 'boolean'; default: boolean; description?: string }
  | { type: 'integer'; default: number; minimum?: number; maximum?: number; description?: string }
  | { type: 'string'; default: string; enum?: readonly string[]; description?: string };

/** The description `c4s-workflow/1`. */
export interface WorkflowDescription {
  $schema: 'c4s-workflow/1';
  /**
   * The name of a code declaration of the engine. 2.1.129 (M66 `59lf33kc`): a
   * description read from a Workflow project has none — the schema refuses it
   * and the workflow is addressed by the project's id — so the registry never
   * reads this field of a released description.
   */
  name: string;
  /** 2.1.129: the sentence for a human — what the workflow does with its input artifact. */
  description?: string;
  /** 2.1.129: the settings read by `settings.<key>`, their values chosen at start. */
  settings?: Readonly<Record<string, WorkflowSettingDeclaration>>;
  inputs: Readonly<Record<string, { type: 'artifact'; kind: string; project?: 'run' | 'param' }>>;
  commitRepository: 'spec' | 'code';
  entry: string;
  nodes: Readonly<Record<string, WorkflowDescriptionNode>>;
  edges?: readonly WorkflowDescriptionEdge[];
  outputs?: {
    decisions?: WorkflowDescriptionPath | readonly WorkflowDescriptionPath[];
    conflicts?: WorkflowDescriptionPath | readonly WorkflowDescriptionPath[];
  };
}

/** One node of the description with the containers it lies in, outermost first (`[]` — the top level). */
export interface DescribedNode {
  id: string;
  node: WorkflowDescriptionNode;
  containers: readonly string[];
}

/**
 * The kind of the one `artifact` input of a description (the artifact kind key,
 * e.g. `plans`), or `null` when it has none. The one place the rule of the
 * description's input is read.
 */
export function inputKindOf(desc: Pick<WorkflowDescription, 'inputs'>): string | null {
  const input = Object.values(desc.inputs ?? {})[0];
  return input ? input.kind : null;
}

/** Every node of every container, depth first, in key order. Repeated ids appear once per occurrence. */
export function describedNodes(desc: Pick<WorkflowDescription, 'nodes'>): DescribedNode[] {
  const out: DescribedNode[] = [];
  const walk = (nodes: Readonly<Record<string, WorkflowDescriptionNode>> | undefined, containers: readonly string[]) => {
    for (const [id, node] of Object.entries(nodes ?? {})) {
      out.push({ id, node, containers });
      if (node && (node.type === 'forEach' || node.type === 'loop')) walk(node.body?.nodes, [...containers, id]);
    }
  };
  walk(desc.nodes, []);
  return out;
}

const containerLabel = (containers: readonly string[]) => (containers.length === 0 ? 'the top level' : `the body of ${containers.join('/')}`);

/**
 * M66 `j50xaclv`: a node id repeated in different containers (e.g. `builder`
 * at the top level and in the body of a `forEach`). `[]` when every id is unique.
 */
export function descriptionNodeIdProblems(desc: Pick<WorkflowDescription, 'nodes'>): string[] {
  const seen = new Map<string, readonly string[][]>();
  for (const { id, containers } of describedNodes(desc)) {
    seen.set(id, [...(seen.get(id) ?? []), [...containers]]);
  }
  const problems: string[] = [];
  for (const [id, where] of seen) {
    if (where.length > 1) {
      problems.push(`node id ${id} is declared ${where.length} times (${where.map(containerLabel).join(', ')}); a node id must be unique in the whole description`);
    }
  }
  return problems;
}

/** The paths of a template: every `{{path}}`, `{{#path}}` and `{{/path}}`. */
export function templatePaths(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(/\{\{\s*[#/]?\s*([^{}]+?)\s*\}\}/g)) out.push(m[1]!);
  return out;
}

/** Every path one node reads, with the field it stands in. */
export function nodePaths(node: WorkflowDescriptionNode): { where: string; path: string }[] {
  const out: { where: string; path: string }[] = [];
  const tpl = (where: string, t: unknown) => {
    if (typeof t === 'string') for (const path of templatePaths(t)) out.push({ where, path });
  };
  switch (node.type) {
    case 'context-agent':
      tpl('prompt', node.prompt);
      tpl('model', node.model);
      tpl('effort', node.effort);
      for (const [k, v] of Object.entries(node.args ?? {})) tpl(`args.${k}`, v);
      break;
    case 'branch':
      if (node.predicate?.path) out.push({ where: 'predicate', path: node.predicate.path });
      break;
    case 'forEach':
      if (node.items) out.push({ where: 'items', path: node.items });
      if (node.where?.path) out.push({ where: 'where', path: node.where.path });
      break;
    case 'loop':
      if (typeof node.max === 'string') out.push({ where: 'max', path: node.max });
      break;
    case 'commit':
      tpl('subject', node.subject);
      break;
    case 'wait':
      tpl('question', node.question);
      break;
    default:
      break;
  }
  return out;
}

/** A parsed `all.nodes.<id>.<field>` path; `null` for any other path. */
export function parseAllNodesPath(path: string): { nodeId: string; field: string; segments: number } | null {
  const m = /^all\.nodes\.([^.]+)\.(.+)$/.exec(path.trim());
  if (!m) return null;
  return { nodeId: m[1]!, field: m[2]!, segments: m[2]!.split('.').length };
}

/**
 * The output fields of a node's result (M66 `qkwk4tui`):
 *  - `context-agent`: `status` plus the `properties` of its result schema, or
 *    `null` (any field admitted) when that schema names no `properties`;
 *  - `checks`: `findings`;
 *  - `loop`: `round`;
 *  - `wait`: `answer`.
 * Any other node type has no result and gives `[]`.
 */
function resultFields(node: WorkflowDescriptionNode): readonly string[] | null {
  // M66 `qkwk4tui`: the output data of each node type; a `context-agent` result carries `status`.
  switch (node.type) {
    case 'context-agent': {
      const props = node.result?.properties;
      return props && typeof props === 'object' ? ['status', ...Object.keys(props)] : null;
    }
    case 'checks':
      return ['findings'];
    case 'loop':
      return ['round'];
    case 'wait':
      return ['answer'];
    default:
      return [];
  }
}

/** The problem of the field segments of a path to `target`, or `null` when they name one field of its result. */
function fieldProblem(at: string, nodeId: string, target: WorkflowDescriptionNode, fieldSegments: readonly string[]): string | null {
  if (fieldSegments.length !== 1) return `${at} reaches deeper than one field of the result`;
  const fields = resultFields(target);
  if (fields === null || fields.includes(fieldSegments[0]!)) return null;
  return fields.length === 0
    ? `${at} reads node ${nodeId} of type ${target.type}, which has no result`
    : `${at} reads field ${fieldSegments[0]}, which is not a field of the result of node ${nodeId}`;
}

/**
 * The dominators of every node of one container: `dom.get(n)` holds each node
 * that lies on every path from `entry` to `n`, `n` included. Only edges between
 * nodes of the container count (`@break` and `@continue` lead out of it). A node
 * no path reaches holds every node — no path breaks the rule.
 */
export function containerDominators(body: Pick<WorkflowDescriptionBody, 'entry' | 'nodes' | 'edges'>): Map<string, ReadonlySet<string>> {
  const ids = Object.keys(body.nodes ?? {});
  const all = new Set(ids);
  const preds = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of body.edges ?? []) if (all.has(e.from) && all.has(e.to)) preds.get(e.to)!.push(e.from);
  const dom = new Map<string, Set<string>>(ids.map((id) => [id, id === body.entry ? new Set([id]) : new Set(all)]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of ids) {
      if (id === body.entry) continue;
      const ps = preds.get(id)!;
      if (ps.length === 0) continue;
      const predDoms: Set<string>[] = ps.map((p) => dom.get(p)!);
      const first: string[] = Array.from(predDoms[0]!);
      const next = new Set<string>(first.filter((x) => predDoms.every((d) => d.has(x))));
      next.add(id);
      if (next.size !== dom.get(id)!.size) {
        dom.set(id, next);
        changed = true;
      }
    }
  }
  return dom;
}

/**
 * M66 `j50xaclv`, the rules of paths other than `all.`:
 *  - `nodes.<id>.<field>` names a node of the reader's container or of an
 *    ancestor container that precedes the reader — or, in an ancestor, the
 *    container the reader lies in — on every path of that container;
 *  - `previous.nodes.<id>.<field>` and `loop.round` stand only in the body of a
 *    `loop`, and `previous.` names a node of the nearest `loop`'s body;
 *  - the name `as` of a `forEach`, `$index`, `$isLast` and `$path` stand only in
 *    the body of their `forEach` (its `where` reads its own `as`);
 *  - the field of a path to a node is one field of that node's result.
 * `input.`, `run.`, `settings.` and `all.` are not checked here; `outputs` read
 * after the run, so `nodes.` there needs no precedence.
 */
export function descriptionPathRuleProblems(desc: Pick<WorkflowDescription, 'entry' | 'nodes' | 'edges' | 'outputs'>): string[] {
  const nodes = describedNodes(desc);
  const byId = new Map<string, DescribedNode>();
  for (const d of nodes) if (!byId.has(d.id)) byId.set(d.id, d);
  const nodeOf = (id: string) => byId.get(id)?.node;
  const asNames = new Set<string>();
  for (const { node } of nodes) if (node?.type === 'forEach' && typeof node.as === 'string') asNames.add(node.as);

  const domCache = new Map<string, Map<string, ReadonlySet<string>> | null>();
  const dominators = (chain: readonly string[]) => {
    const key = chain.join('/');
    if (!domCache.has(key)) {
      let body: Pick<WorkflowDescriptionBody, 'entry' | 'nodes' | 'edges'> | undefined;
      if (chain.length === 0) body = { entry: desc.entry, nodes: desc.nodes, edges: desc.edges };
      else {
        const n = nodeOf(chain[chain.length - 1]!);
        body = n && (n.type === 'forEach' || n.type === 'loop') ? n.body : undefined;
      }
      domCache.set(key, body ? containerDominators(body) : null);
    }
    return domCache.get(key)!;
  };

  const reads: { reader: string; chain: readonly string[]; where: string; path: string; ownScope: boolean; afterRun: boolean }[] = [];
  for (const { id, node, containers } of nodes) {
    if (!node) continue;
    for (const r of nodePaths(node)) {
      reads.push({ reader: id, chain: containers, ...r, ownScope: node.type === 'forEach' && r.where === 'where', afterRun: false });
    }
  }
  for (const key of ['decisions', 'conflicts'] as const) {
    const v = desc.outputs?.[key];
    for (const path of v === undefined ? [] : typeof v === 'string' ? [v] : v) {
      reads.push({ reader: 'outputs', chain: [], where: key, path, ownScope: false, afterRun: true });
    }
  }

  const problems: string[] = [];
  for (const { reader, chain, where, path, ownScope, afterRun } of reads) {
    const segs = path.trim().split('.');
    const root = segs[0]!;
    const at = `${reader}.${where}: ${path}`;
    const scope = ownScope ? [...chain, reader] : [...chain];
    const scopeNodes = scope.map(nodeOf);
    const loops = scope.filter((id) => nodeOf(id)?.type === 'loop');
    switch (root) {
      case 'input':
      case 'run':
      case 'settings':
      case 'all':
        break;
      case '$index':
      case '$isLast':
      case '$path':
        if (!scopeNodes.some((n) => n?.type === 'forEach')) problems.push(`${at} stands outside the body of a forEach`);
        break;
      case 'loop':
        if (loops.length === 0) problems.push(`${at} stands outside the body of a loop`);
        break;
      case 'previous': {
        if (loops.length === 0) {
          problems.push(`${at} stands outside the body of a loop`);
          break;
        }
        if (segs[1] !== 'nodes' || segs.length < 4) {
          problems.push(`${at} is not a path previous.nodes.<id>.<field>`);
          break;
        }
        const target = byId.get(segs[2]!);
        if (!target) {
          problems.push(`${at} names node ${segs[2]}, which no container of the description declares`);
          break;
        }
        const nearest = loops[loops.length - 1]!;
        if (!target.containers.includes(nearest)) {
          problems.push(`${at} names node ${target.id}, which is not in the body of loop ${nearest}`);
          break;
        }
        const fp = fieldProblem(at, target.id, target.node, segs.slice(3));
        if (fp) problems.push(fp);
        break;
      }
      case 'nodes': {
        if (segs.length < 3) {
          problems.push(`${at} is not a path nodes.<id>.<field>`);
          break;
        }
        const target = byId.get(segs[1]!);
        if (!target) {
          problems.push(`${at} names node ${segs[1]}, which no container of the description declares`);
          break;
        }
        if (!afterRun) {
          const tc = target.containers;
          const inScope = tc.length <= chain.length && tc.every((c, i) => chain[i] === c);
          if (!inScope) {
            problems.push(`${at} names node ${target.id}, which lies in neither the reader's container nor an ancestor's`);
            break;
          }
          const before = tc.length === chain.length ? reader : chain[tc.length]!;
          if (target.id === before || !dominators(tc)?.get(before)?.has(target.id)) {
            problems.push(`${at} names node ${target.id}, which does not precede ${before} on every path of ${containerLabel(tc)}`);
            break;
          }
        }
        const fp = fieldProblem(at, target.id, target.node, segs.slice(2));
        if (fp) problems.push(fp);
        break;
      }
      default:
        if (asNames.has(root) && !scopeNodes.some((n) => n?.type === 'forEach' && n.as === root)) {
          problems.push(`${at} reads ${root}, which stands only in the body of its forEach`);
        }
        break;
    }
  }
  return problems;
}

/**
 * M66 `j50xaclv`: every `all.nodes.<id>.<field>` path of the description names
 * a node in any container — no precedence is required, the node may lie in a
 * descendant container or in a body that never runs — and one field of that
 * node's result. Other path roots are not checked here.
 */
export function descriptionAllNodesPathProblems(desc: Pick<WorkflowDescription, 'nodes' | 'outputs'>): string[] {
  const nodes = describedNodes(desc);
  const byId = new Map<string, WorkflowDescriptionNode>();
  for (const { id, node } of nodes) if (!byId.has(id)) byId.set(id, node);

  const reads: { reader: string; where: string; path: string }[] = [];
  for (const { id, node } of nodes) for (const r of nodePaths(node)) reads.push({ reader: id, ...r });
  for (const key of ['decisions', 'conflicts'] as const) {
    const v = desc.outputs?.[key];
    for (const path of v === undefined ? [] : typeof v === 'string' ? [v] : v) reads.push({ reader: 'outputs', where: key, path });
  }

  const problems: string[] = [];
  for (const { reader, where, path } of reads) {
    const parsed = parseAllNodesPath(path);
    if (!parsed) continue;
    const at = `${reader}.${where}: ${path}`;
    if (parsed.segments !== 1) {
      problems.push(`${at} reaches deeper than one field of the result`);
      continue;
    }
    const target = byId.get(parsed.nodeId);
    if (!target) {
      problems.push(`${at} names node ${parsed.nodeId}, which no container of the description declares`);
      continue;
    }
    const fp = fieldProblem(at, parsed.nodeId, target, [parsed.field]);
    if (fp) problems.push(fp);
  }
  return problems;
}

/** The registration rules of this release over one description; `[]` when it may enter the registry. */
export function workflowDescriptionProblems(desc: WorkflowDescription): string[] {
  const problems: string[] = [];
  if (desc.$schema !== 'c4s-workflow/1') problems.push(`$schema must be c4s-workflow/1, got ${JSON.stringify(desc.$schema)}`);
  return [...problems, ...descriptionNodeIdProblems(desc), ...descriptionAllNodesPathProblems(desc), ...descriptionPathRuleProblems(desc)];
}

/**
 * M66 `j50xaclv` for a role declaration: its roles are its nodes, one
 * container. Every `all.nodes.<id>.<field>` path of a role's template must
 * name a declared role — any role, also one that runs later or never — and
 * reach one field of its result.
 */
export function roleTemplateAllNodesProblems(roles: readonly Pick<WorkflowRole, 'name' | 'instructions'>[]): string[] {
  const names = new Set(roles.map((r) => r.name));
  const problems: string[] = [];
  for (const role of roles) {
    const src = role.instructions;
    if (!src || src.kind !== 'template' || typeof src.template !== 'string') continue;
    for (const path of templatePaths(src.template)) {
      const parsed = parseAllNodesPath(path);
      if (!parsed) continue;
      const at = `${role.name}: ${path}`;
      if (parsed.segments !== 1) problems.push(`${at} reaches deeper than one field of the result`);
      else if (!names.has(parsed.nodeId)) problems.push(`${at} names node ${parsed.nodeId}, which is not a declared role`);
    }
  }
  return problems;
}

/** One instance of a node as the run recorded it, in the order the run executed it. */
export interface WorkflowNodeInstance {
  nodeId: string;
  /** The instance path through the containers, e.g. `waves[0]/units[2]/builder` — the instance's key. */
  path: string;
  /** Only `finished` instances are read; anything else has not finished before the read. */
  status: 'finished' | 'running' | 'waiting' | 'failed' | string;
  /** The accepted result of a finished instance. */
  result?: Readonly<Record<string, unknown>> | null;
}

/**
 * M66 `metjxutm`: the value of `all.nodes.<id>.<field>` over the instances
 * recorded so far, in execution order (`instances` holds only what happened
 * before the read). Every container counts, also a descendant of the reading
 * one. A repeated instance (same path) counts once, at its first place, with
 * its last accepted result. List fields are concatenated; scalar fields give
 * one value per instance; an instance whose result lacks the field adds
 * nothing. No finished instance — `[]`.
 */
export function evaluateAllNodes(instances: readonly WorkflowNodeInstance[], nodeId: string, field: string): unknown[] {
  const latest = new Map<string, Readonly<Record<string, unknown>> | null | undefined>();
  for (const inst of instances) {
    if (inst.nodeId !== nodeId || inst.status !== 'finished') continue;
    // Map keeps the first insertion's place; a later set replaces only the value.
    latest.set(inst.path, inst.result);
  }
  const out: unknown[] = [];
  for (const result of latest.values()) {
    if (!result || typeof result !== 'object' || !(field in result)) continue;
    const v = result[field];
    if (v === undefined) continue;
    if (Array.isArray(v)) out.push(...v);
    else out.push(v);
  }
  return out;
}

/**
 * The node instances a run file records, in execution order, for a role
 * declaration: every step whose writing role handed an accepted result is one
 * finished instance of that role (the role its own field `role` names, else
 * the first writing role), keyed by the step id — a round of fixes replaces
 * the step's result, so the instance counts once with its last result; the
 * accepted whole assessment is one finished instance of the whole-assessing
 * role. A step not run yet, or one whose writer stopped early, adds nothing.
 */
export function runFileNodeInstances(
  roles: readonly Pick<WorkflowRole, 'name' | 'kind'>[],
  file: Pick<WorkflowRunFile, 'steps'> & { wholeResult?: Record<string, unknown> | null },
): WorkflowNodeInstance[] {
  const writers = roles.filter((r) => r.kind === 'writing');
  const out: WorkflowNodeInstance[] = [];
  for (const step of workflowStepsInOrder(file.steps ?? [])) {
    const result = step.result;
    if (!result || typeof result !== 'object' || result.status === 'stopped-early') continue;
    const named = typeof step.fields?.role === 'string' ? writers.find((r) => r.name === step.fields.role) : undefined;
    const writer = named ?? writers[0];
    if (!writer) continue;
    out.push({ nodeId: writer.name, path: step.id, status: 'finished', result });
  }
  const whole = roles.find((r) => r.kind === 'whole-assessing');
  if (whole && file.wholeResult && typeof file.wholeResult === 'object') {
    out.push({ nodeId: whole.name, path: `whole/${whole.name}`, status: 'finished', result: file.wholeResult });
  }
  return out;
}

/** The value of an `all.nodes.<id>.<field>` path; `undefined` for any other path. */
export function resolveAllNodesPath(path: string, instances: readonly WorkflowNodeInstance[]): unknown[] | undefined {
  const parsed = parseAllNodesPath(path);
  if (!parsed || parsed.segments !== 1) return undefined;
  return evaluateAllNodes(instances, parsed.nodeId, parsed.field);
}

/** M66 `metjxutm` rendering: list of scalars → markdown list, objects → JSON block, empty → `''`. */
export function renderPathValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    if (value.length === 0) return '';
    if (value.every((v) => v === null || typeof v !== 'object')) return value.map((v) => `- ${v === null ? '' : String(v)}`).join('\n');
    return '```json\n' + JSON.stringify(value, null, 2) + '\n```';
  }
  if (typeof value === 'object') return '```json\n' + JSON.stringify(value, null, 2) + '\n```';
  return String(value);
}

const isEmptyValue = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * Fills every `all.nodes.<id>.<field>` placeholder of a template from the
 * instances recorded so far: `{{all.nodes.x.f}}` becomes the rendered list
 * (`''` when empty) and a block `{{#all.nodes.x.f}}…{{/all.nodes.x.f}}` stays
 * only when the list is not empty. Placeholders of other roots are left as they are.
 */
export function renderAllNodesPlaceholders(template: string, instances: readonly WorkflowNodeInstance[]): string {
  const withBlocks = template.replace(/\{\{\s*#\s*(all\.nodes\.[^{}\s]+)\s*\}\}([\s\S]*?)\{\{\s*\/\s*\1\s*\}\}/g, (whole, path: string, inner: string) => {
    const v = resolveAllNodesPath(path, instances);
    if (v === undefined) return whole;
    return isEmptyValue(v) ? '' : inner;
  });
  return withBlocks.replace(/\{\{\s*(all\.nodes\.[^{}\s#/]+)\s*\}\}/g, (whole, path: string) => {
    const v = resolveAllNodesPath(path, instances);
    return v === undefined ? whole : renderPathValue(v);
  });
}
