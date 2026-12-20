/**
 * 2.1.142 — M66 (Workflow Runs) — the presentation of the workflow node types
 * (layer L23, M66 `t7abl151`, card field „Prezentacja”).
 *
 * The part of each entry of the registry of node types
 * (`src/server/workflows/node-types.ts`) the interface reads too: the kind of
 * the type, the field holding a container's body, the label and the one short
 * line of the node's own fields the description graph draws, and the
 * instance data shown in the instance tree. The registry takes its entries'
 * `presentation` from here and checks at process start that the kind and the
 * body field agree with the entry (M66 `1et8bjvv`), so the description graph
 * and the instance tree never name a type: they read this map.
 *
 * Pure, no I/O; shared by the server and the client.
 */

/** The kind of a type (card field „Rodzaj”). */
export type WorkflowNodePresentationKind = 'container' | 'leaf' | 'end';

type NodeRecord = Readonly<Record<string, unknown>>;

/**
 * Whether the row of the context-type registry with the value `value` pins its
 * posture to plan mode (M72 `0n2vkgtm`, `bm70ap42`) — the source the tree
 * effect of a `context-agent` reads too. Read from the row's posture, never
 * from the value's name; absent — no row known, nothing pinned.
 */
export type WorkflowContextTypePlanPinnedLookup = (value: string) => boolean;

/** The presentation of one type. */
export interface WorkflowNodePresentationEntry {
  kind: WorkflowNodePresentationKind;
  /** The field of the node holding its body; `null` for a type that is not a container. */
  bodyField: string | null;
  /**
   * The label of a node in the description graph (ui-view `workflow-graph`).
   * The instance tree does not show it until the run detail carries the
   * node's type (open patch on the instance tree of leaf nodes).
   */
  label: (node: NodeRecord) => string;
  /**
   * One short line of the node's own fields for the description graph, or
   * `null`. `planPinned` tells which context-type values pin their posture to
   * plan mode; omitted — none known.
   */
  detail: (node: NodeRecord, planPinned?: WorkflowContextTypePlanPinnedLookup) => string | null;
  /** Instance data shown with the label (e.g. `sha`). */
  instanceData: readonly string[];
  /**
   * How the instance tree shows the iterations of a container type, `null` for
   * any other type: `noun` names one iteration (`item 2`, `pass 1`);
   * `markers` — the instance data whose presence tells the tree, which has no
   * description, that an instance is of this type; `itemsField` — the
   * instance's list whose element labels an iteration; `passField` — the
   * instance's number of its current pass, shown at the group.
   */
  iteration: { noun: string; markers: readonly string[]; itemsField: string | null; passField: string | null } | null;
  /**
   * The outcome of an instance of this type read from its data alone, shown in
   * the instance tree (e.g. the port it left through), or `null` when its data
   * does not tell it. Absent — the type shows no outcome.
   */
  instanceOutcome?: (data: NodeRecord) => string | null;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const isObject = (v: unknown): v is NodeRecord => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The outcome of a `checks` instance from its `findings`: none — `pass`; a
 * finding `from: check` — `fail` with the command's `id` and its exit code, or
 * „limit czasu” for a check past its time limit (no exit code). Without
 * `findings` the instance has not left yet — `null`.
 */
function checksOutcome(data: NodeRecord): string | null {
  if (!Array.isArray(data.findings)) return null;
  const finding = data.findings.find((f): f is NodeRecord => isObject(f) && f.from === 'check');
  if (!finding) return data.findings.length === 0 ? 'pass' : null;
  const id = typeof finding.id === 'string' ? finding.id : '?';
  return typeof finding.exit === 'number' ? `fail · ${id} · exit ${finding.exit}` : `fail · ${id} · limit czasu`;
}

/**
 * M72 `0n2vkgtm` (2.2.18): the marker the description graph draws at a
 * `context-agent` node with `enableTransagent: false` — its sub-thread
 * dispatches no turns.
 */
export const NO_TURN_DISPATCH_MARKER = 'no turn dispatch';

/** The presentation of every type of the index (M66 `zi058hlq`). */
export const WORKFLOW_NODE_PRESENTATION: Readonly<Record<string, WorkflowNodePresentationEntry>> = {
  'context-agent': {
    kind: 'leaf',
    bodyField: null,
    label: (node) => `context-agent · ${str(node.contextType)}`,
    // M72 `0n2vkgtm`: the node's `contextType`, with the plan-mode marker at `planMode: true`
    // or at a value whose row pins its posture to plan mode — the same source as the tree effect;
    // 2.2.18: next to it the no-turn-dispatch marker at `enableTransagent: false` (absent or `true` — none).
    detail: (node, planPinned) => {
      const contextType = strOrNull(node.contextType);
      const pinned = contextType !== null && planPinned !== undefined && planPinned(contextType);
      const parts: string[] = [];
      if (contextType !== null) parts.push(contextType);
      if (node.planMode === true || pinned) parts.push('plan mode');
      if (node.enableTransagent === false) parts.push(NO_TURN_DISPATCH_MARKER);
      return parts.length === 0 ? null : parts.join(' · ');
    },
    instanceData: ['status'],
    iteration: null,
  },
  checks: {
    kind: 'leaf',
    bodyField: null,
    label: (node) => `checks · ${str(node.kind)}`,
    detail: (node) => (typeof node.kind === 'string' ? `kind: ${node.kind}` : null),
    instanceData: ['findings'],
    iteration: null,
    // M73 `kd2voqf2`: the port the instance left through; at `fail` the command's `id` and the exit code of its finding.
    instanceOutcome: checksOutcome,
  },
  commit: {
    kind: 'leaf',
    bodyField: null,
    label: () => 'commit',
    detail: (node) => strOrNull(node.subject),
    instanceData: ['sha'],
    iteration: null,
  },
  branch: {
    kind: 'leaf',
    bodyField: null,
    label: () => 'branch',
    // M71 `1j1tx9gl`: `<path> is empty`, `<path> is nonEmpty` or `<path> = <literal>`.
    detail: (node) => {
      const p = isObject(node.predicate) ? node.predicate : null;
      if (!p || typeof p.path !== 'string') return null;
      if (p.is === 'empty' || p.is === 'nonEmpty') return `${p.path} is ${p.is}`;
      if ('equals' in p) return `${p.path} = ${JSON.stringify(p.equals)}`;
      return p.path;
    },
    instanceData: [],
    iteration: null,
  },
  wait: {
    kind: 'leaf',
    bodyField: null,
    label: (node) => `wait · ${str(node.reason)}`,
    detail: (node) => strOrNull(node.reason),
    instanceData: ['answer'],
    iteration: null,
  },
  forEach: {
    kind: 'container',
    bodyField: 'body',
    label: (node) => `forEach · ${str(node.as)}`,
    detail: (node) => (typeof node.items === 'string' ? `${typeof node.as === 'string' ? node.as : 'item'} in ${node.items}` : null),
    instanceData: ['items'],
    iteration: { noun: 'item', markers: ['items'], itemsField: 'items', passField: null },
  },
  loop: {
    kind: 'container',
    bodyField: 'body',
    label: () => 'loop',
    detail: (node) => (node.max !== undefined ? `max ${String(node.max)}` : null),
    instanceData: ['round'],
    iteration: { noun: 'pass', markers: ['round', 'repeats'], itemsField: null, passField: 'round' },
  },
  end: {
    kind: 'end',
    bodyField: null,
    label: (node) => (typeof node.reason === 'string' ? `end · ${node.reason}` : 'end'),
    detail: (node) => strOrNull(node.reason),
    instanceData: [],
    iteration: null,
  },
};

/**
 * The container type of an instance read from its data alone (the instance
 * tree has no description): the first container type one of whose iteration
 * markers the data carries, or `null`.
 */
export function workflowContainerTypeOfInstance(data: NodeRecord | null | undefined): string | null {
  if (!data) return null;
  for (const [type, pres] of Object.entries(WORKFLOW_NODE_PRESENTATION)) {
    if (pres.kind === 'container' && pres.iteration?.markers.some((k) => data[k] !== undefined)) return type;
  }
  return null;
}

/**
 * The outcome of an instance read from its data alone (the instance tree has
 * no description): the first type's `instanceOutcome` that tells it, or `null`.
 */
export function workflowInstanceOutcome(data: NodeRecord | null | undefined): string | null {
  if (!data) return null;
  for (const pres of Object.values(WORKFLOW_NODE_PRESENTATION)) {
    const outcome = pres.instanceOutcome?.(data) ?? null;
    if (outcome !== null) return outcome;
  }
  return null;
}

/** The presentation of `type`, or `undefined` for a type the map does not hold. */
export function workflowNodePresentation(type: unknown): WorkflowNodePresentationEntry | undefined {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(WORKFLOW_NODE_PRESENTATION, type) ? WORKFLOW_NODE_PRESENTATION[type] : undefined;
}

/** The body of a node whose type is a container, or `null`. */
export function workflowNodeBody(node: NodeRecord): NodeRecord | null {
  const pres = workflowNodePresentation(node.type);
  if (!pres || pres.kind !== 'container' || pres.bodyField === null) return null;
  const body = node[pres.bodyField];
  return isObject(body) ? body : null;
}
