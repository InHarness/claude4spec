/**
 * 2.1.129 — M66 (Workflow Runs) — the walk of the run's workflow description
 * graph (M66 `qkwk4tui`, `k9w6q5f0`, `rj12047l`, `977hk73a`, `vhzwphy5`).
 *
 * The core the loop (`./loop.ts`) drives: it moves the run's one active
 * instance through the description and keeps `cursor` and `nodes` of the run
 * file in step with every move.
 *
 * 2.1.142 (M66 `t7abl151`, `1juyomaa`): the walk names no node type. Every
 * node is resolved through its entry of the registry of node types
 * (`./node-types.ts`): a type whose executor decides without I/O
 * (`executor.decide` — a control node, a container) is decided here at once;
 * any other stops the walk, and the loop runs it through its executor. The
 * outcome of an executor — the next position in a body, a port with output
 * data, a `waiting` — is applied by {@link applyNodeOutcome}:
 *
 *  - **One active instance.** There is no parallelism (M66 `qkwk4tui`): the
 *    walk is a sequence of instances, and `cursor` names the one that runs or
 *    waits.
 *  - **Instance paths** (M66 `vhzwphy5`, `rj12047l`). A node of the top level
 *    is its id; a container instance is the path of its node, an iteration of it
 *    the container's path with the index in brackets (`stages[1]`), and a node
 *    of its body that iteration's path, `/` and its id (`stages[1]/rounds[0]/builder`).
 *  - **Containers.** The body of a container sits in its entry's body field;
 *    the container's executor decides the first iteration at entry and the
 *    next position when an iteration ends — by the end of its body or by an
 *    edge marker of its entry (`@continue`, `@break`).
 *  - **Ports without an edge** (M66 `k9w6q5f0`): what the port of the entry
 *    says — the container's pass ends (at the top level the run, as `end`
 *    with no reason), or the run waits with the port's reason and question.
 *
 * No I/O of its own: the loop hands a {@link GraphWalk} with the hooks that
 * write the run file on every transition and run the checkpoint before every
 * node.
 */
import type { WorkflowInstancePath, WorkflowNodeInstanceState, WorkflowRunFile } from '../../shared/workflow-runs.js';
import {
  evaluatePredicate,
  renderTemplate,
  resolvePath,
  type WorkflowDescription,
  type WorkflowDescriptionBody,
  type WorkflowDescriptionNode,
  type WorkflowDescriptionPredicate,
  type WorkflowPathContext,
} from './description.js';
import {
  nodeBody,
  nodeContainer,
  nodeTypeEntry,
  nodeTypePorts,
  repeatLimit,
  type WorkflowNodeDecisionContext,
  type WorkflowNodeInstanceData,
  type WorkflowNodeOutcome,
  type WorkflowNodePosition,
  type WorkflowNodeRunRead,
  type WorkflowNodeTypeEntry,
} from './node-types.js';

/** The part of the description the walk reads. */
export type WalkDescription = Pick<WorkflowDescription, 'inputs' | 'entry' | 'nodes' | 'edges'>;

/** A node the walk stops at: the loop runs it through its executor and leaves it through a port ({@link leaveNode}). */
export type WorkflowLeafNode = WorkflowDescriptionNode;

/** The reason of a port without an edge — a reason its type contributes (M66 `k9w6q5f0`). */
export type PortWaitingReason = string;

/** What the walk gives the loop after a move. */
export type WalkStep =
  /** The node instance `at` is the active one (`running`): the loop runs it. */
  | { kind: 'node'; at: WorkflowInstancePath; nodeId: string; node: WorkflowLeafNode }
  /** The run waits at `at`: the loop writes `waiting` there and commits it. */
  | { kind: 'waiting'; at: WorkflowInstancePath; reason: PortWaitingReason; question: string }
  /** The top-level graph ended through a port without an edge — as `end` without a reason. */
  | { kind: 'end' };

/** One walk of a run: its description, its file (changed in place) and the loop's hooks. */
export interface GraphWalk {
  description: WalkDescription;
  file: WorkflowRunFile;
  /** Called after every change of `cursor` or `nodes`; the loop writes the run file here. */
  onTransition?: (file: WorkflowRunFile) => void;
  /** Called before every node instance is entered; the loop runs its checkpoint here (it may throw). */
  beforeNode?: (at: WorkflowInstancePath) => void;
}

/** A path of the run file that does not lead through the description. */
export class WorkflowGraphError extends Error {
  constructor(
    readonly at: string,
    message: string,
  ) {
    super(`${at}: ${message}`);
    this.name = 'WorkflowGraphError';
  }
}

// ── instance paths ────────────────────────────────────────────────────────────

const ITERATION_RE = /^(.*)\[(\d+)\]$/;

/** The path of node `id` in the iteration `iteration` (`null` — the top level). */
export function instancePathOf(iteration: WorkflowInstancePath | null, id: string): WorkflowInstancePath {
  return iteration === null ? id : `${iteration}/${id}`;
}

/** The path of the iteration `index` of the container instance `container`. */
export function iterationPathOf(container: WorkflowInstancePath, index: number): WorkflowInstancePath {
  return `${container}[${index}]`;
}

/** `true` when `p` is the path of a container's iteration (`stages[1]`), not of a node instance. */
export function isIterationPath(p: WorkflowInstancePath): boolean {
  return ITERATION_RE.test(p);
}

/** The iteration a node instance stands in (`stages[1]` of `stages[1]/builder`); `null` at the top level. */
export function parentIterationOf(p: WorkflowInstancePath): WorkflowInstancePath | null {
  const i = p.lastIndexOf('/');
  return i < 0 ? null : p.slice(0, i);
}

/** The node id of a node instance path — its last segment. */
export function nodeIdOf(p: WorkflowInstancePath): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

function splitIteration(iteration: WorkflowInstancePath): { container: WorkflowInstancePath; index: number } {
  const m = ITERATION_RE.exec(iteration);
  if (!m) throw new WorkflowGraphError(iteration, 'is not the path of a container iteration');
  return { container: m[1]!, index: Number(m[2]) };
}

// ── the description at a path ─────────────────────────────────────────────────

/** The body of the container whose iteration is `iteration`; the top level for `null`. */
export function bodyAt(desc: WalkDescription, iteration: WorkflowInstancePath | null): WorkflowDescriptionBody {
  let body: WorkflowDescriptionBody = { entry: desc.entry, nodes: desc.nodes, edges: desc.edges ?? [] };
  if (iteration === null) return body;
  for (const seg of iteration.split('/')) {
    const m = ITERATION_RE.exec(seg);
    if (!m) throw new WorkflowGraphError(iteration, `segment ${seg} is no iteration of a container`);
    const inner = nodeBody<WorkflowDescriptionBody>(body.nodes[m[1]!]);
    if (!inner) throw new WorkflowGraphError(iteration, `${m[1]} is not a container of the description`);
    body = inner;
  }
  return body;
}

/** The description node of a node instance path. */
export function nodeAt(desc: WalkDescription, at: WorkflowInstancePath): WorkflowDescriptionNode {
  const node = bodyAt(desc, parentIterationOf(at)).nodes[nodeIdOf(at)];
  if (!node) throw new WorkflowGraphError(at, `node ${nodeIdOf(at)} is not in its container of the description`);
  return node;
}

function entryOf(at: WorkflowInstancePath, node: WorkflowDescriptionNode): WorkflowNodeTypeEntry {
  const entry = nodeTypeEntry(node.type);
  if (!entry) throw new WorkflowGraphError(at, `the type ${String(node.type)} is not in the registry of node types`);
  return entry;
}

function pathContext(walk: Pick<GraphWalk, 'description' | 'file'>, at: WorkflowInstancePath): WorkflowPathContext {
  return { description: walk.description, file: walk.file, at };
}

// ── the executor's view of an instance (M66 `1juyomaa`) ───────────────────────

const isPredicate = (v: unknown): v is WorkflowDescriptionPredicate => v !== null && typeof v === 'object' && !Array.isArray(v) && typeof (v as { path?: unknown }).path === 'string';

/**
 * The node's field values resolved at the instance `at` by its entry: a
 * template field rendered (a map of templates — each value), a path field
 * resolved (a predicate — evaluated); a field the type reads in the scope of
 * its own body (`ownScopeFields`) and any other field as written.
 */
export function nodeFieldsAt(walk: Pick<GraphWalk, 'description' | 'file'>, at: WorkflowInstancePath, node: WorkflowDescriptionNode): Record<string, unknown> {
  const entry = nodeTypeEntry(node.type);
  const raw = node as unknown as Record<string, unknown>;
  const fields: Record<string, unknown> = { ...raw };
  if (!entry) return fields;
  const ctx = pathContext(walk, at);
  const render = (t: string) => renderTemplate(t, ctx).trim();
  for (const f of entry.templateFields) {
    const v = raw[f];
    if (typeof v === 'string') fields[f] = render(v);
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      fields[f] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, typeof x === 'string' ? render(x) : x]));
    }
  }
  const own = entry.container?.ownScopeFields ?? [];
  for (const f of entry.pathFields) {
    if (own.includes(f)) continue;
    const v = raw[f];
    if (typeof v === 'string') fields[f] = resolvePath(v, ctx);
    else if (isPredicate(v)) fields[f] = evaluatePredicate(v, ctx);
  }
  return fields;
}

/** The read of the run an executor of the instance `at` gets. */
export function runReadAt(walk: Pick<GraphWalk, 'description' | 'file'>, at: WorkflowInstancePath): WorkflowNodeRunRead {
  return {
    result: (p) => walk.file.nodes[p]?.result ?? null,
    settings: walk.file.settings ?? {},
    input: (walk.file.input ?? {}) as unknown as Readonly<Record<string, unknown>>,
    holdsInIteration: (predicate, iteration, data) => {
      if (!isPredicate(predicate)) return false;
      // The body names of the predicate read the iteration through the instance's data: a probe file holds it.
      const probe: WorkflowRunFile = { ...walk.file, nodes: { ...walk.file.nodes, [at]: { ...(walk.file.nodes[at] ?? {}), ...data, status: 'running' } as WorkflowNodeInstanceState } };
      return evaluatePredicate(predicate, { description: walk.description, file: probe, at: iterationPathOf(at, iteration) });
    },
  };
}

/** What the executor of the instance `at` decides from. */
export function decisionContextAt(
  walk: Pick<GraphWalk, 'description' | 'file'>,
  at: WorkflowInstancePath,
  node: WorkflowDescriptionNode,
  position: WorkflowNodePosition,
): WorkflowNodeDecisionContext {
  const instance = walk.file.nodes[at];
  return {
    instancePath: at,
    fields: nodeFieldsAt(walk, at, node),
    instance: instance ? (instance as unknown as WorkflowNodeInstanceData) : null,
    position,
    read: runReadAt(walk, at),
  };
}

// ── writes ────────────────────────────────────────────────────────────────────

function setCursor(walk: GraphWalk, at: WorkflowInstancePath): void {
  walk.file.cursor = at;
  walk.onTransition?.(walk.file);
}

/** Writes one instance; a key written again keeps its place in `nodes` (the execution order). */
function setInstance(walk: GraphWalk, at: WorkflowInstancePath, state: WorkflowNodeInstanceState): void {
  walk.file.nodes[at] = state;
  walk.onTransition?.(walk.file);
}

function defined(data: WorkflowNodeInstanceData | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data ?? {})) if (v !== undefined && k !== 'status') out[k] = v;
  return out;
}

// ── moves ─────────────────────────────────────────────────────────────────────

/**
 * Starts the walk where the file stands: a file with no cursor enters the
 * top-level `entry`; otherwise the walk enters the cursor's instance again —
 * a node instance anew, an iteration path from its body's `entry`.
 */
export function startWalk(walk: GraphWalk): WalkStep {
  const cursor = walk.file.cursor;
  return cursor === null ? enterNode(walk, null, walk.description.entry) : enterAt(walk, cursor);
}

/** Enters the instance `at` anew: a node instance path, or an iteration path from its body's `entry`. */
export function enterAt(walk: GraphWalk, at: WorkflowInstancePath): WalkStep {
  if (isIterationPath(at)) {
    const { container, index } = splitIteration(at);
    return enterIteration(walk, container, index);
  }
  return enterNode(walk, parentIterationOf(at), nodeIdOf(at));
}

/**
 * The instance `at` left through `port`, with its output data `out` (a field
 * absent — the instance keeps what it has). The instance is `done` and the
 * walk follows the port's edge; a port without an edge acts as its entry says
 * (M66 `k9w6q5f0`) — with a `waiting`, the instance stays `running` while the
 * run waits on it.
 */
export function leaveNode(walk: GraphWalk, at: WorkflowInstancePath, port: string, out: WorkflowNodeInstanceData = {}): WalkStep {
  const prev = walk.file.nodes[at];
  const iteration = parentIterationOf(at);
  const id = nodeIdOf(at);
  const edge = (bodyAt(walk.description, iteration).edges ?? []).find((e) => e.from === id && e.port === port);
  const data = { ...(prev ?? {}), ...defined(out) } as WorkflowNodeInstanceState;
  if (!edge) {
    const node = nodeAt(walk.description, at);
    const without = nodeTypePorts(node).find((p) => p.name === port)?.withoutEdge;
    if (without?.kind === 'waiting') {
      setInstance(walk, at, { ...data, status: 'running' });
      setCursor(walk, at);
      const question = without.question({ at, instance: walk.file.nodes[at] as unknown as WorkflowNodeInstanceData, fields: nodeFieldsAt(walk, at, node) });
      return { kind: 'waiting', at, reason: without.waitingReason, question };
    }
  }
  setInstance(walk, at, { ...data, status: 'done' });
  if (!edge) return iteration === null ? { kind: 'end' } : endIteration(walk, iteration, 'end');
  if (edge.to.startsWith('@')) {
    if (iteration === null) throw new WorkflowGraphError(at, `${edge.to} stands only in the body of a container`);
    return endIteration(walk, iteration, edge.to.slice(1));
  }
  return enterNode(walk, iteration, edge.to);
}

/**
 * M66 `1juyomaa`: applies the outcome of the executor of the instance `at` —
 * its data written to the instance, then the next position in its body, the
 * port it leaves through, or its `waiting`. An `end` is the loop's to close.
 */
export function applyNodeOutcome(walk: GraphWalk, at: WorkflowInstancePath, outcome: WorkflowNodeOutcome): WalkStep {
  switch (outcome.kind) {
    case 'body': {
      setInstance(walk, at, { ...(walk.file.nodes[at] ?? {}), ...defined(outcome.data), status: 'running' } as WorkflowNodeInstanceState);
      return enterIteration(walk, at, outcome.iteration);
    }
    case 'port':
      return leaveNode(walk, at, outcome.port, outcome.data);
    case 'waiting':
      setInstance(walk, at, { ...(walk.file.nodes[at] ?? {}), ...defined(outcome.data), status: 'running' } as WorkflowNodeInstanceState);
      setCursor(walk, at);
      return { kind: 'waiting', at, reason: outcome.reason, question: outcome.question };
    case 'end':
      throw new WorkflowGraphError(at, 'an end is closed by the loop, not by the walk');
  }
}

/**
 * M66 `2cfcivj6`: a human answer to the `waiting` of the instance `at` that
 * its executor takes — its own `waiting`, or a port `waiting` whose answer is
 * the executor's. Its outcome is applied as any other.
 */
export function answerInstance(walk: GraphWalk, at: WorkflowInstancePath, answered: { answer: string; question: string; reason: string }): WalkStep {
  const state = walk.file.nodes[at];
  const node = nodeAt(walk.description, at);
  const answer = entryOf(at, node).executor.answer;
  if (!state || !answer) throw new WorkflowGraphError(at, 'is no instance in progress whose type takes an answer');
  return applyNodeOutcome(walk, at, answer({ ...decisionContextAt(walk, at, node, { kind: 'enter' }), ...answered }));
}

/**
 * M66 `k9w6q5f0`, `2cfcivj6`: the last instance before `at` in its iteration
 * (in execution order) whose type has the trait `repeatableOnNoChanges` — what
 * the answer to `no-changes` repeats; `null` when that iteration ran none.
 */
export function lastRepeatableBefore(walk: Pick<GraphWalk, 'description' | 'file'>, at: WorkflowInstancePath): WorkflowInstancePath | null {
  const iteration = parentIterationOf(at);
  const body = bodyAt(walk.description, iteration);
  let last: WorkflowInstancePath | null = null;
  for (const p of Object.keys(walk.file.nodes)) {
    if (p === at) break;
    if (parentIterationOf(p) !== iteration) continue;
    if (nodeTypeEntry(body.nodes[nodeIdOf(p)]?.type)?.traits.repeatableOnNoChanges) last = p;
  }
  return last;
}

function enterNode(walk: GraphWalk, iteration: WorkflowInstancePath | null, id: string): WalkStep {
  const at = instancePathOf(iteration, id);
  const node = bodyAt(walk.description, iteration).nodes[id];
  if (!node) throw new WorkflowGraphError(at, `node ${id} is not in its container of the description`);
  const entry = entryOf(at, node);
  // M66 `4933sord`: the cursor stands on the instance before its checkpoint, so a stop there resumes into it.
  setCursor(walk, at);
  const before = walk.file.nodes[at];
  if (before?.status === 'done' && entry.kind !== 'container') {
    // An instance entered anew (the answer to `no-changes`) no longer reads as where a closing waited.
    setInstance(walk, at, { status: 'running', ...(before.attempt !== undefined ? { attempt: before.attempt } : {}) });
  }
  walk.beforeNode?.(at);
  const decide = entry.executor.decide;
  if (decide) {
    const outcome = decide(decisionContextAt(walk, at, node, { kind: 'enter' }));
    // A decision at entry starts the instance afresh; a container keeps only what its executor hands back (its frozen list).
    setInstance(walk, at, { status: 'running' });
    return applyNodeOutcome(walk, at, outcome);
  }
  const prev = walk.file.nodes[at];
  setInstance(walk, at, { status: 'running', ...(prev?.attempt !== undefined ? { attempt: prev.attempt } : {}) });
  return { kind: 'node', at, nodeId: id, node };
}

function enterIteration(walk: GraphWalk, container: WorkflowInstancePath, index: number): WalkStep {
  const iteration = iterationPathOf(container, index);
  const node = nodeAt(walk.description, container);
  const field = nodeContainer(node)?.iterationField ?? null;
  const state = walk.file.nodes[container] as (WorkflowNodeInstanceState & Record<string, unknown>) | undefined;
  if (field !== null && state && state[field] !== index) setInstance(walk, container, { ...state, [field]: index } as WorkflowNodeInstanceState);
  setCursor(walk, iteration);
  return enterNode(walk, iteration, bodyAt(walk.description, iteration).entry);
}

/** The iteration `iteration` ended: by the end of its body (`end`) or by an edge marker (`continue`, `break`); its container's executor decides. */
function endIteration(walk: GraphWalk, iteration: WorkflowInstancePath, how: string): WalkStep {
  const { container, index } = splitIteration(iteration);
  const node = nodeAt(walk.description, container);
  const decide = entryOf(container, node).executor.decide;
  if (!decide) throw new WorkflowGraphError(container, 'is no container whose executor decides its body');
  const outcome = decide(decisionContextAt(walk, container, node, { kind: 'iteration-ended', index, how }));
  if (outcome.kind !== 'body') setCursor(walk, container);
  return applyNodeOutcome(walk, container, outcome);
}

/** The limit of repeats of the instance `at` from its resolved `max` (a number, or the value of its path); not a number — `0`. */
export function loopMax(walk: Pick<GraphWalk, 'description' | 'file'>, at: WorkflowInstancePath): number {
  return repeatLimit(nodeFieldsAt(walk, at, nodeAt(walk.description, at)).max);
}
