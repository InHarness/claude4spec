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
 *  - evaluation (2.1.129, M66 `metjxutm`): {@link runNodeInstances} reads the
 *    node instances of the run file (`nodes`) in execution order;
 *    {@link resolvePath} gives the value of a path of every root from the
 *    place of the reading instance, {@link renderTemplate} fills `{{path}}`
 *    and `{{#path}}…{{/path}}` of `prompt`, `subject`, `question` and `args`,
 *    and {@link evaluatePredicate} decides `branch` and `where`.
 */
import type { WorkflowInstancePath, WorkflowNodeInstanceState, WorkflowRunFile } from '../../shared/workflow-runs.js';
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
  /** Only `done` instances are read; anything else has not finished before the read. */
  status: WorkflowNodeInstanceState['status'] | string;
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
    if (inst.nodeId !== nodeId || inst.status !== 'done') continue;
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

/** One segment of an instance path: a node id and, for the iteration of a container, its index. */
export interface InstancePathSegment {
  id: string;
  index: number | null;
}

/**
 * The segments of an instance path (M66 `vhzwphy5`): node ids joined by `/`,
 * an iteration of a container with its index in brackets —
 * `stages[1]/executor` → `[{ id: 'stages', index: 1 }, { id: 'executor', index: null }]`.
 */
export function parseInstancePath(path: WorkflowInstancePath): InstancePathSegment[] {
  if (!path) return [];
  return path.split('/').map((seg) => {
    const m = /^(.*)\[(\d+)\]$/.exec(seg);
    return m ? { id: m[1]!, index: Number(m[2]) } : { id: seg, index: null };
  });
}

/**
 * The output of one instance: its `result`, plus the data the engine keeps on
 * the instance itself — `findings` of a `checks` instance, `round` of a
 * `loop` instance (M66 `qkwk4tui`); a field of `result` wins.
 */
function instanceOutput(state: WorkflowNodeInstanceState): Readonly<Record<string, unknown>> | null {
  const own: Record<string, unknown> = {};
  if (state.findings !== undefined) own.findings = state.findings;
  if (state.round !== undefined) own.round = state.round;
  if (state.result && typeof state.result === 'object') return { ...own, ...state.result };
  return Object.keys(own).length > 0 ? own : null;
}

/**
 * 2.1.129 (M66 `metjxutm`, `vhzwphy5`): the node instances of the run file,
 * in execution order — the order `nodes` recorded them in (a key written again
 * keeps its place, so a repeated instance counts once, with its last result).
 * The node of an instance is the id of its path's last segment.
 */
export function runNodeInstances(file: Pick<WorkflowRunFile, 'nodes'>): WorkflowNodeInstance[] {
  const out: WorkflowNodeInstance[] = [];
  for (const [path, state] of Object.entries(file.nodes ?? {})) {
    if (!state || typeof state !== 'object') continue;
    const last = parseInstancePath(path).at(-1);
    if (!last || !last.id) continue;
    out.push({ nodeId: last.id, path, status: state.status, result: instanceOutput(state) });
  }
  return out;
}

/**
 * Where a path is read from: the description, the run file, and the path of
 * the reading instance (`at`). The containers of `at` give the scope: every
 * bracketed segment is the current iteration of a `forEach` or a pass of a
 * `loop`. A `forEach`'s `where` reads its own `as` with `at` set to the
 * iteration it decides (`stages[1]`).
 */
export interface WorkflowPathContext {
  description: Pick<WorkflowDescription, 'inputs' | 'nodes'>;
  file: Pick<WorkflowRunFile, 'id' | 'input' | 'settings' | 'nodes'>;
  at: WorkflowInstancePath;
}

/** One container iteration of the reading place, outermost first. */
interface ContainerFrame {
  id: string;
  index: number;
  node: WorkflowDescriptionNode | undefined;
  /** The path of the container instance itself (it holds `items` of a `forEach`). */
  containerPath: WorkflowInstancePath;
  /** The path of the current iteration, e.g. `waves[0]/units[2]`. */
  iterationPath: WorkflowInstancePath;
}

function nodesById(desc: Pick<WorkflowDescription, 'nodes'>): Map<string, DescribedNode> {
  const byId = new Map<string, DescribedNode>();
  for (const d of describedNodes(desc)) if (!byId.has(d.id)) byId.set(d.id, d);
  return byId;
}

function containerFrames(at: WorkflowInstancePath, byId: ReadonlyMap<string, DescribedNode>): ContainerFrame[] {
  const frames: ContainerFrame[] = [];
  const prefix: string[] = [];
  for (const seg of parseInstancePath(at)) {
    if (seg.index !== null) {
      const iteration = `${seg.id}[${seg.index}]`;
      frames.push({
        id: seg.id,
        index: seg.index,
        node: byId.get(seg.id)?.node,
        containerPath: [...prefix, seg.id].join('/'),
        iterationPath: [...prefix, iteration].join('/'),
      });
      prefix.push(iteration);
    } else {
      prefix.push(seg.id);
    }
  }
  return frames;
}

const nearestFrame = (frames: readonly ContainerFrame[], type: 'forEach' | 'loop') => {
  for (let i = frames.length - 1; i >= 0; i--) if (frames[i]!.node?.type === type) return { frame: frames[i]!, at: i };
  return null;
};

/**
 * The instance path of node `nodeId` in the reader's iterations: each
 * container of the node takes the reader's current iteration of it
 * (`indexAt` overrides the index of one frame). `null` when the node's
 * containers are not the reader's.
 */
function instancePathIn(nodeId: string, byId: ReadonlyMap<string, DescribedNode>, frames: readonly ContainerFrame[], indexAt?: { frame: number; index: number }): string | null {
  const target = byId.get(nodeId);
  if (!target) return null;
  const segs: string[] = [];
  for (let i = 0; i < target.containers.length; i++) {
    const frame = frames[i];
    if (!frame || frame.id !== target.containers[i]) return null;
    const index = indexAt && indexAt.frame === i ? indexAt.index : frame.index;
    segs.push(`${frame.id}[${index}]`);
  }
  segs.push(nodeId);
  return segs.join('/');
}

/** One field of a `done` instance's output; `null` when the instance has not finished or lacks it. */
function doneInstanceField(file: Pick<WorkflowRunFile, 'nodes'>, path: string | null, field: string): unknown {
  if (path === null) return null;
  const state = file.nodes?.[path];
  if (!state || state.status !== 'done') return null;
  const v = instanceOutput(state)?.[field];
  return v === undefined ? null : v;
}

/**
 * 2.1.129 (M66 `metjxutm`): the value of a path read at `ctx.at`.
 *  - `input.<name>` — the path of the input artifact when `<name>` is a declared input, else `null`;
 *  - `run.id` — the run's id;
 *  - `settings.<key>` — the run file's copy of the key (`commands` — the run's command set), `null` without it;
 *  - `<as>.<field>` — the field of the current element of the enclosing `forEach` named `as` (`<as>` alone — the element);
 *  - `$index`, `$isLast`, `$path` — of the nearest `forEach`: the element's position, whether it is the last, the iteration's path;
 *  - `loop.round` — the pass of the nearest `loop`, from 0;
 *  - `nodes.<id>.<field>` — the field of the node's instance of the current iteration; `null` before it finished;
 *  - `previous.nodes.<id>.<field>` — the same from the previous pass of the nearest `loop`; `null` in pass 0;
 *  - `all.nodes.<id>.<field>` — {@link evaluateAllNodes} over {@link runNodeInstances}.
 * `undefined` for a path of no root, of a wrong shape, or out of its scope —
 * the registration rules refuse such a path before any run.
 */
export function resolvePath(path: WorkflowDescriptionPath, ctx: WorkflowPathContext): unknown {
  const [root, ...rest] = path.trim().split('.');
  const byId = nodesById(ctx.description);
  const frames = containerFrames(ctx.at, byId);
  switch (root) {
    case 'input':
      if (rest.length !== 1) return undefined;
      return Object.prototype.hasOwnProperty.call(ctx.description.inputs ?? {}, rest[0]!) ? (ctx.file.input?.path ?? null) : null;
    case 'run':
      return rest.length === 1 && rest[0] === 'id' ? ctx.file.id : undefined;
    case 'settings': {
      if (rest.length !== 1) return undefined;
      const v = ctx.file.settings?.[rest[0]!];
      return v === undefined ? null : v;
    }
    case '$index':
    case '$isLast':
    case '$path': {
      if (rest.length !== 0) return undefined;
      const near = nearestFrame(frames, 'forEach');
      if (!near) return undefined;
      if (root === '$index') return near.frame.index;
      if (root === '$path') return near.frame.iterationPath;
      const items = ctx.file.nodes?.[near.frame.containerPath]?.items ?? [];
      return near.frame.index === items.length - 1;
    }
    case 'loop': {
      if (rest.length !== 1 || rest[0] !== 'round') return undefined;
      const near = nearestFrame(frames, 'loop');
      return near ? near.frame.index : undefined;
    }
    case 'nodes':
      if (rest.length !== 2) return undefined;
      return doneInstanceField(ctx.file, instancePathIn(rest[0]!, byId, frames), rest[1]!);
    case 'previous': {
      if (rest.length !== 3 || rest[0] !== 'nodes') return undefined;
      const near = nearestFrame(frames, 'loop');
      if (!near) return undefined;
      if (near.frame.index === 0) return null;
      return doneInstanceField(ctx.file, instancePathIn(rest[1]!, byId, frames, { frame: near.at, index: near.frame.index - 1 }), rest[2]!);
    }
    case 'all':
      if (rest.length !== 3 || rest[0] !== 'nodes') return undefined;
      return evaluateAllNodes(runNodeInstances(ctx.file), rest[1]!, rest[2]!);
    default: {
      if (!root || rest.length > 1) return undefined;
      let frame: ContainerFrame | undefined;
      for (let i = frames.length - 1; i >= 0 && !frame; i--) {
        const n = frames[i]!.node;
        if (n?.type === 'forEach' && n.as === root) frame = frames[i];
      }
      if (!frame) return undefined;
      const item = ctx.file.nodes?.[frame.containerPath]?.items?.[frame.index];
      if (rest.length === 0) return item === undefined ? null : item;
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const v = (item as Record<string, unknown>)[rest[0]!];
      return v === undefined ? null : v;
    }
  }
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
 * 2.1.129 (M66 `metjxutm`): renders a template of `prompt`, `subject`,
 * `question` or a value of `args` at `ctx.at`. A block
 * `{{#path}}…{{/path}}` keeps its inner text only for a non-empty value
 * (blocks nest); `{{path}}` becomes {@link renderPathValue} of the value. A
 * path {@link resolvePath} does not resolve is left as written.
 */
export function renderTemplate(template: string, ctx: WorkflowPathContext): string {
  const block = /\{\{\s*#\s*([^{}\s#/]+)\s*\}\}([\s\S]*?)\{\{\s*\/\s*\1\s*\}\}/g;
  let text = template;
  for (let pass = 0; pass < 64; pass++) {
    let changed = false;
    const next = text.replace(block, (whole, path: string, inner: string) => {
      const v = resolvePath(path, ctx);
      if (v === undefined) return whole;
      changed = true;
      return isEmptyValue(v) ? '' : inner;
    });
    text = next;
    if (!changed) break;
  }
  return text.replace(/\{\{\s*([^{}\s#/]+)\s*\}\}/g, (whole, path: string) => {
    const v = resolvePath(path, ctx);
    return v === undefined ? whole : renderPathValue(v);
  });
}

/**
 * 2.1.129 (M66 `metjxutm`): a predicate of `branch` and `where` at `ctx.at`.
 * `is: empty` holds for `null`, an empty string and an empty list (and an
 * unresolved path); `nonEmpty` for anything else; `equals` compares the value
 * with the literal strictly (an unresolved path counts as `null`).
 */
export function evaluatePredicate(predicate: WorkflowDescriptionPredicate, ctx: WorkflowPathContext): boolean {
  const v = resolvePath(predicate.path, ctx);
  if ('is' in predicate) return predicate.is === 'empty' ? isEmptyValue(v) : !isEmptyValue(v);
  return (v === undefined ? null : v) === predicate.equals;
}
