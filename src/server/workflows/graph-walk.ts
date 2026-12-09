/**
 * 2.1.129 — M66 (Workflow Runs) — the walk of the run's workflow description
 * graph (M66 `qkwk4tui`, `k9w6q5f0`, `rj12047l`, `977hk73a`, `vhzwphy5`).
 *
 * The core the loop (`./loop.ts`) drives: it moves the run's one active
 * instance through the description and keeps `cursor` and `nodes` of the run
 * file in step with every move. It runs the control nodes itself — `branch`,
 * `forEach`, `loop`, the edges `@break` and `@continue`, the end of a
 * container — and stops at every node that needs the loop (`context-agent`,
 * `checks`, `commit`, `wait`, `end`), at a `waiting` of a port without an edge
 * and at the end of the top-level graph:
 *
 *  - **One active instance.** There is no parallelism (M66 `qkwk4tui`): the
 *    walk is a sequence of instances, and `cursor` names the one that runs or
 *    waits.
 *  - **Instance paths** (M66 `vhzwphy5`, `rj12047l`). A node of the top level
 *    is its id; a container instance is the path of its node, an iteration of it
 *    the container's path with the index in brackets (`stages[1]`), and a node
 *    of its body that iteration's path, `/` and its id (`stages[1]/rounds[0]/builder`).
 *  - **`forEach`.** At entry the list of `items` is computed, filtered by
 *    `where` (paths relative to the element `as`) and frozen in the instance;
 *    a list frozen already (a resume) is kept. Iterations go in order over it.
 *  - **`loop`.** The body passes until `@break`; `@continue` or the end of the
 *    body starts the next pass. `round` is the pass from 0, never reset;
 *    `repeats` counts the passes after the first, since the loop's start or
 *    the last answer to `max-rounds`. A repeat over `max` (a number or a path
 *    `settings.<key>`) starts no pass: the loop leaves through `exhausted`.
 *  - **Ports without an edge** (M66 `k9w6q5f0`): `next`, `true`, `false`,
 *    `pass`, `answer`, `approve`, `reject` end the container — the iteration of
 *    a `forEach`, the pass of a `loop`, or at the top level the run, as `end`
 *    with no reason; `fail` of `checks` is `waiting: checks-failed`,
 *    `exhausted` of `loop` `waiting: max-rounds`, `empty` of `commit`
 *    `waiting: no-changes`. The effects of the answers are
 *    {@link repeatChecks}, {@link answerMaxRounds} and
 *    {@link lastContextAgentBefore}.
 *
 * No I/O of its own: the loop hands a {@link GraphWalk} with the hooks that
 * write the run file on every transition and run the checkpoint before every
 * node.
 */
import type { WorkflowInstancePath, WorkflowNodeInstanceState, WorkflowRunFile } from '../../shared/workflow-runs.js';
import {
  evaluatePredicate,
  resolvePath,
  type WorkflowDescription,
  type WorkflowDescriptionBody,
  type WorkflowDescriptionNode,
  type WorkflowPathContext,
} from './description.js';

/** The part of the description the walk reads. */
export type WalkDescription = Pick<WorkflowDescription, 'inputs' | 'entry' | 'nodes' | 'edges'>;

/** The nodes the walk stops at: the loop runs them and leaves them through a port ({@link leaveNode}). */
export type WorkflowLeafNode = Extract<WorkflowDescriptionNode, { type: 'context-agent' | 'checks' | 'commit' | 'wait' | 'end' }>;

/** The engine's reasons of a port without an edge (M66 `k9w6q5f0`). */
export type PortWaitingReason = 'checks-failed' | 'max-rounds' | 'no-changes';

/** What the walk gives the loop after a move. */
export type WalkStep =
  /** The node instance `at` is the active one (`running`): the loop runs it. */
  | { kind: 'node'; at: WorkflowInstancePath; nodeId: string; node: WorkflowLeafNode }
  /** A port without an edge stops the run: the loop writes `waiting` at `at` and commits it. */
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
    const node = body.nodes[m[1]!];
    if (!node || (node.type !== 'forEach' && node.type !== 'loop')) {
      throw new WorkflowGraphError(iteration, `${m[1]} is not a forEach or loop of the description`);
    }
    body = node.body;
  }
  return body;
}

/** The description node of a node instance path. */
export function nodeAt(desc: WalkDescription, at: WorkflowInstancePath): WorkflowDescriptionNode {
  const node = bodyAt(desc, parentIterationOf(at)).nodes[nodeIdOf(at)];
  if (!node) throw new WorkflowGraphError(at, `node ${nodeIdOf(at)} is not in its container of the description`);
  return node;
}

function pathContext(walk: GraphWalk, at: WorkflowInstancePath): WorkflowPathContext {
  return { description: walk.description, file: walk.file, at };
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
 * The loop left the node instance `at` through `port`, with the instance's
 * data `out` — its `result`, and `findings` of a `checks` instance (a field
 * absent — the instance keeps what it has). The instance is
 * `done` and the walk follows the port's edge; a port without an edge acts
 * per M66 `k9w6q5f0` — the instance then stays `running` while the run
 * waits on it.
 */
export function leaveNode(
  walk: GraphWalk,
  at: WorkflowInstancePath,
  port: string,
  out: Pick<WorkflowNodeInstanceState, 'result' | 'findings'> = {},
): WalkStep {
  const prev = walk.file.nodes[at];
  const iteration = parentIterationOf(at);
  const id = nodeIdOf(at);
  const edge = (bodyAt(walk.description, iteration).edges ?? []).find((e) => e.from === id && e.port === port);
  const reason = edge ? null : portWaitingReason(port);
  const data = {
    ...(prev ?? {}),
    ...(out.result !== undefined ? { result: out.result } : {}),
    ...(out.findings !== undefined ? { findings: out.findings } : {}),
  };
  if (reason) {
    setInstance(walk, at, { ...data, status: 'running' });
    setCursor(walk, at);
    return { kind: 'waiting', at, reason, question: portWaitingQuestion(walk, at, reason) };
  }
  setInstance(walk, at, { ...data, status: 'done' });
  if (!edge) return iteration === null ? { kind: 'end' } : endIteration(walk, iteration, 'end');
  if (edge.to === '@break') return endIteration(walk, requireIteration(iteration, at, edge.to), 'break');
  if (edge.to === '@continue') return endIteration(walk, requireIteration(iteration, at, edge.to), 'continue');
  return enterNode(walk, iteration, edge.to);
}

/** M66 `k9w6q5f0`: the answer to `checks-failed` — the `checks` instance runs again. */
export function repeatChecks(walk: GraphWalk, at: WorkflowInstancePath): WalkStep {
  return enterAt(walk, at);
}

/**
 * M66 `977hk73a`, `k9w6q5f0`: the answer to `max-rounds` of the `loop`
 * instance `at` — its count of repeats is reset (its `round` is not) and the
 * loop starts its next pass, the first repeat counted since the answer.
 */
export function answerMaxRounds(walk: GraphWalk, at: WorkflowInstancePath): WalkStep {
  const state = walk.file.nodes[at];
  if (!state || nodeAt(walk.description, at).type !== 'loop') throw new WorkflowGraphError(at, 'is no loop instance in progress');
  setInstance(walk, at, { ...state, status: 'running', repeats: 0 });
  return nextPass(walk, at, true);
}

/**
 * M66 `k9w6q5f0`, `2cfcivj6`: the answer to `no-changes` of the `commit`
 * instance `at` repeats the last `context-agent` instance before it in the
 * current iteration (in execution order); `null` when that iteration ran none.
 */
export function lastContextAgentBefore(walk: Pick<GraphWalk, 'description' | 'file'>, at: WorkflowInstancePath): WorkflowInstancePath | null {
  const iteration = parentIterationOf(at);
  const body = bodyAt(walk.description, iteration);
  let last: WorkflowInstancePath | null = null;
  for (const p of Object.keys(walk.file.nodes)) {
    if (p === at) break;
    if (parentIterationOf(p) !== iteration) continue;
    if (body.nodes[nodeIdOf(p)]?.type === 'context-agent') last = p;
  }
  return last;
}

function requireIteration(iteration: WorkflowInstancePath | null, at: WorkflowInstancePath, to: string): WorkflowInstancePath {
  if (iteration === null) throw new WorkflowGraphError(at, `${to} stands only in the body of a loop`);
  return iteration;
}

function portWaitingReason(port: string): PortWaitingReason | null {
  if (port === 'fail') return 'checks-failed';
  if (port === 'exhausted') return 'max-rounds';
  if (port === 'empty') return 'no-changes';
  return null;
}

function portWaitingQuestion(walk: GraphWalk, at: WorkflowInstancePath, reason: PortWaitingReason): string {
  const state = walk.file.nodes[at];
  switch (reason) {
    case 'checks-failed': {
      const findings = state?.findings ?? [];
      const lines = findings.map((f) => `- ${f.id ? `${f.id}: ` : ''}${f.text}`).join('\n');
      return `The checks of ${at} failed${lines ? `:\n${lines}` : '.'}\nAnswer to run the checks again.`;
    }
    case 'max-rounds':
      return `The loop ${at} used its limit of ${loopMax(walk, at)} repeats after pass ${state?.round ?? 0}. Answer to start its next pass.`;
    case 'no-changes':
      return `The commit ${at} found no file a context agent changed since the run's previous commit. Answer to repeat the last context agent before it in a fresh sub-thread.`;
  }
}

function enterNode(walk: GraphWalk, iteration: WorkflowInstancePath | null, id: string): WalkStep {
  const at = instancePathOf(iteration, id);
  const node = bodyAt(walk.description, iteration).nodes[id];
  if (!node) throw new WorkflowGraphError(at, `node ${id} is not in its container of the description`);
  // M66 `4933sord`: the cursor stands on the instance before its checkpoint, so a stop there resumes into it.
  setCursor(walk, at);
  const before = walk.file.nodes[at];
  if (before?.status === 'done' && node.type !== 'forEach' && node.type !== 'loop') {
    // An instance entered anew (the answer to `no-changes`) no longer reads as where a closing waited.
    setInstance(walk, at, { status: 'running', ...(before.attempt !== undefined ? { attempt: before.attempt } : {}) });
  }
  walk.beforeNode?.(at);
  switch (node.type) {
    case 'branch': {
      const holds = evaluatePredicate(node.predicate, pathContext(walk, at));
      setInstance(walk, at, { status: 'running' });
      return leaveNode(walk, at, holds ? 'true' : 'false');
    }
    case 'forEach': {
      // M66 `rj12047l`: a list frozen already (a resume) is kept; a later change of its source never counts.
      const frozen = walk.file.nodes[at]?.items;
      const items = frozen ?? forEachItems(walk, at, node);
      setInstance(walk, at, { status: 'running', items });
      if (items.length === 0) return leaveNode(walk, at, 'next');
      return enterIteration(walk, at, 0);
    }
    case 'loop':
      setInstance(walk, at, { status: 'running', round: 0, repeats: 0 });
      return enterIteration(walk, at, 0);
    default: {
      const prev = walk.file.nodes[at];
      setInstance(walk, at, { status: 'running', ...(prev?.attempt !== undefined ? { attempt: prev.attempt } : {}) });
      return { kind: 'node', at, nodeId: id, node };
    }
  }
}

/** The list of a `forEach` at entry: the value of `items`, filtered by `where` read at each element's iteration. */
function forEachItems(walk: GraphWalk, at: WorkflowInstancePath, node: Extract<WorkflowDescriptionNode, { type: 'forEach' }>): unknown[] {
  const raw = resolvePath(node.items, pathContext(walk, at));
  const list = Array.isArray(raw) ? [...raw] : raw === null || raw === undefined ? [] : [raw];
  const where = node.where;
  if (!where) return list;
  // The `as` of the predicate reads the element through the instance's list: a probe file holds the unfiltered one.
  const probe: WorkflowRunFile = { ...walk.file, nodes: { ...walk.file.nodes, [at]: { status: 'running', items: list } } };
  return list.filter((_, i) => evaluatePredicate(where, { description: walk.description, file: probe, at: iterationPathOf(at, i) }));
}

function enterIteration(walk: GraphWalk, container: WorkflowInstancePath, index: number): WalkStep {
  const iteration = iterationPathOf(container, index);
  const node = nodeAt(walk.description, container);
  const state = walk.file.nodes[container];
  if (node.type === 'loop' && state && state.round !== index) setInstance(walk, container, { ...state, round: index });
  setCursor(walk, iteration);
  return enterNode(walk, iteration, bodyAt(walk.description, iteration).entry);
}

/** The iteration `iteration` ended: by the end of its body, `@continue` or `@break`. */
function endIteration(walk: GraphWalk, iteration: WorkflowInstancePath, how: 'end' | 'continue' | 'break'): WalkStep {
  const { container, index } = splitIteration(iteration);
  const node = nodeAt(walk.description, container);
  if (node.type === 'forEach') {
    const items = walk.file.nodes[container]?.items ?? [];
    if (index + 1 < items.length) return enterIteration(walk, container, index + 1);
    setCursor(walk, container);
    return leaveNode(walk, container, 'next');
  }
  setCursor(walk, container);
  if (how === 'break') return leaveNode(walk, container, 'next');
  return nextPass(walk, container, false);
}

/** The next pass of the loop `at`; a repeat over `max` leaves through `exhausted` instead (unless `forced` by an answer). */
function nextPass(walk: GraphWalk, at: WorkflowInstancePath, forced: boolean): WalkStep {
  const state: WorkflowNodeInstanceState = walk.file.nodes[at] ?? { status: 'running' };
  const repeats = state.repeats ?? 0;
  if (!forced && repeats >= loopMax(walk, at)) return leaveNode(walk, at, 'exhausted');
  const round = (state.round ?? 0) + 1;
  setInstance(walk, at, { ...state, status: 'running', round, repeats: repeats + 1 });
  return enterIteration(walk, at, round);
}

/** The `max` of the loop `at`: a number, or the value of its path (`settings.<key>`); not a number — `0`. */
export function loopMax(walk: Pick<GraphWalk, 'description' | 'file'>, at: WorkflowInstancePath): number {
  const node = nodeAt(walk.description, at);
  if (node.type !== 'loop') throw new WorkflowGraphError(at, 'is no loop');
  const raw = typeof node.max === 'number' ? node.max : resolvePath(node.max, { description: walk.description, file: walk.file, at });
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}
