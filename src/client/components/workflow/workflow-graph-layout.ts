/**
 * 2.1.129 — M70 `eeoxak8k` (Graf): the pure model and layout of the workflow
 * graph view (`ui-view` `workflow-graph`).
 *
 * The description is drawn as a directed graph: nodes from `nodes`, edges from
 * `edges` with their port name, the entry from `entry`. The body of a node
 * whose type has the kind container in the registry of node types (M66
 * `t75ndpiz`) is a subgraph drawn INSIDE that node, recursively. The layout
 * is computed on every read — the description keeps no node positions, so
 * the graph is read-only and nothing is saved.
 *
 * A description breaking the registry's rules is drawn with what can be drawn:
 * an edge to a node that does not exist is skipped (its error stands on the
 * list), a node that is not an object is drawn with type `?`.
 *
 * No I/O, no React: the view (`WorkflowGraphView.tsx`) renders the result.
 * Which node is a container, where its body is and its detail line come
 * from the presentation of its type (`shared/workflow-node-presentation.ts`).
 */
import {
  workflowNodeBody,
  workflowNodePresentation,
  type WorkflowContextTypePlanPinnedLookup,
} from '../../../shared/workflow-node-presentation.js';

/** Sizes of the layout, in CSS pixels. */
export const GRAPH_LAYOUT = {
  nodeWidth: 188,
  nodeHeight: 58,
  /** Gap between two nodes of one layer. */
  gapX: 36,
  /** Gap between two layers — room for an edge and its port label. */
  gapY: 56,
  /** Padding of a container's body inside its node. */
  bodyPad: 16,
  /** Height of a container node's header above its body. */
  headerHeight: 46,
  /** Padding around the top-level graph. */
  margin: 24,
} as const;

export interface GraphNodeLayout {
  id: string;
  /** The node's path in the description: `nodes.<a>.body.nodes.<b>` — what rule errors are bound to. */
  path: string;
  /** The node's `type`; `?` when the node carries none. */
  type: string;
  /**
   * 2.1.142 (ui-view `workflow-graph`): the node's label from the presentation
   * its type declares in the registry of node types (M66 `t75ndpiz`); the bare
   * `type` for a type the registry does not hold.
   */
  label: string;
  /** One short line of the node's own fields (context type, kind, …), or `null`. */
  detail: string | null;
  isEntry: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The body of a node whose type has the kind container, laid out inside it; `null` for any other node. */
  body: GraphContainerLayout | null;
}

export interface GraphEdgeLayout {
  from: string;
  to: string;
  port: string;
  /** SVG path in the container's coordinates. */
  d: string;
  labelX: number;
  labelY: number;
}

export interface GraphContainerLayout {
  width: number;
  height: number;
  nodes: GraphNodeLayout[];
  edges: GraphEdgeLayout[];
}

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The path of a node: `nodes.<a>.body.nodes.<b>` for `b` in the body of `a` (as the server's rules name it). */
export function graphNodePath(containers: readonly string[], id: string): string {
  return [...containers, id].map((c) => `nodes.${c}`).join('.body.');
}

/** M66 `t7abl151`: the detail line is the presentation of the node's type (card field „Prezentacja”); no type is named here. */
function nodeDetail(node: Json, planPinned?: WorkflowContextTypePlanPinnedLookup): string | null {
  return workflowNodePresentation(node.type)?.detail(node, planPinned) ?? null;
}

/** 2.1.142 (ui-view `workflow-graph`): the label of a node from the presentation of its type; `type` when the registry does not hold it. */
function nodeLabel(node: Json, type: string): string {
  return workflowNodePresentation(node.type)?.label(node) ?? type;
}

function readEdges(raw: unknown, ids: ReadonlySet<string>): Array<{ from: string; to: string; port: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ from: string; to: string; port: string }> = [];
  for (const e of raw) {
    if (!isObject(e)) continue;
    const { from, to, port } = e;
    // An edge to (or from) a node that does not exist is skipped; its error is on the list.
    if (typeof from !== 'string' || typeof to !== 'string' || !ids.has(from) || !ids.has(to)) continue;
    out.push({ from, to, port: typeof port === 'string' ? port : '' });
  }
  return out;
}

/**
 * Layers of a container: the shortest distance from `entry` along the edges
 * (cycles — a `loop` back to an earlier node — do not push nodes down); nodes
 * the entry does not reach go to one layer after the last.
 */
function assignLayers(ids: readonly string[], entry: string | null, edges: ReadonlyArray<{ from: string; to: string }>): string[][] {
  const layer = new Map<string, number>();
  const start = entry !== null && ids.includes(entry) ? entry : null;
  if (start !== null) {
    layer.set(start, 0);
    const queue = [start];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const e of edges) {
        if (e.from === cur && !layer.has(e.to)) {
          layer.set(e.to, layer.get(cur)! + 1);
          queue.push(e.to);
        }
      }
    }
  }
  const reached = layer.size === 0 ? 0 : Math.max(...layer.values()) + 1;
  const layers: string[][] = [];
  for (const id of ids) {
    const l = layer.get(id) ?? reached;
    (layers[l] ??= []).push(id);
  }
  return layers.filter((l) => l && l.length > 0);
}

/**
 * Lays out one container (the top level or a body) with its own origin at (0, 0).
 * `planPinned` — which context-type values pin their posture to plan mode
 * (from the description's response), read by the detail line.
 */
export function layoutContainer(
  rawNodes: unknown,
  rawEdges: unknown,
  entry: unknown,
  containers: readonly string[] = [],
  planPinned?: WorkflowContextTypePlanPinnedLookup,
): GraphContainerLayout {
  const L = GRAPH_LAYOUT;
  const nodesObj = isObject(rawNodes) ? rawNodes : {};
  const ids = Object.keys(nodesObj);
  const idSet = new Set(ids);
  const entryId = typeof entry === 'string' ? entry : null;
  const edges = readEdges(rawEdges, idSet);

  // Size every node first: a container node is as big as its body.
  const sized = new Map<string, Omit<GraphNodeLayout, 'x' | 'y'>>();
  for (const id of ids) {
    const raw = nodesObj[id];
    const node = isObject(raw) ? raw : {};
    const type = typeof node.type === 'string' ? node.type : '?';
    let body: GraphContainerLayout | null = null;
    let width: number = L.nodeWidth;
    let height: number = L.nodeHeight;
    const ownBody = workflowNodeBody(node);
    if (ownBody) {
      body = layoutContainer(ownBody.nodes, ownBody.edges, ownBody.entry, [...containers, id], planPinned);
      width = Math.max(L.nodeWidth, body.width + 2 * L.bodyPad);
      height = L.headerHeight + body.height + L.bodyPad;
    }
    sized.set(id, {
      id,
      path: graphNodePath(containers, id),
      type,
      label: nodeLabel(node, type),
      detail: nodeDetail(node, planPinned),
      isEntry: id === entryId,
      width,
      height,
      body,
    });
  }

  const layers = assignLayers(ids, entryId, edges);
  const rowWidths = layers.map((row) => row.reduce((w, id) => w + sized.get(id)!.width, 0) + L.gapX * (row.length - 1));
  const width = Math.max(0, ...rowWidths);

  const placed = new Map<string, GraphNodeLayout>();
  const layerOf = new Map<string, number>();
  let y = 0;
  layers.forEach((row, li) => {
    const rowHeight = Math.max(...row.map((id) => sized.get(id)!.height));
    let x = (width - rowWidths[li]!) / 2;
    for (const id of row) {
      const s = sized.get(id)!;
      placed.set(id, { ...s, x, y });
      layerOf.set(id, li);
      x += s.width + L.gapX;
    }
    y += rowHeight + L.gapY;
  });
  const height = layers.length === 0 ? 0 : y - L.gapY;

  const edgeLayouts: GraphEdgeLayout[] = edges.map((e) => {
    const a = placed.get(e.from)!;
    const b = placed.get(e.to)!;
    const forward = layerOf.get(e.to)! > layerOf.get(e.from)!;
    if (forward) {
      const x1 = a.x + a.width / 2;
      const y1 = a.y + a.height;
      const x2 = b.x + b.width / 2;
      const y2 = b.y;
      const my = (y1 + y2) / 2;
      return {
        ...e,
        d: `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`,
        labelX: (x1 + x2) / 2,
        labelY: my,
      };
    }
    // A back edge (or one within a layer): around the right side of both nodes.
    const x1 = a.x + a.width;
    const y1 = a.y + a.height / 2;
    const x2 = b.x + b.width;
    const y2 = b.y + b.height / 2;
    const bulge = Math.max(x1, x2) + L.gapX;
    return {
      ...e,
      d: `M ${x1} ${y1} C ${bulge} ${y1}, ${bulge} ${y2}, ${x2} ${y2}`,
      labelX: bulge - L.gapX / 4,
      labelY: (y1 + y2) / 2,
    };
  });

  // Back edges bulge to the right: leave room for them.
  const extra = edgeLayouts.some((e) => e.labelX > width) ? L.gapX : 0;
  return { width: width + extra, height, nodes: [...placed.values()], edges: edgeLayouts };
}

/**
 * The layout of a whole description (already parsed); `null` when it is not a
 * JSON object. `planPinnedContextTypes` — the values whose posture is pinned to
 * plan mode (DTO `workflow-description-response`), for the plan-mode marker.
 */
export function layoutWorkflowDescription(parsed: unknown, planPinnedContextTypes: readonly string[] = []): GraphContainerLayout | null {
  if (!isObject(parsed)) return null;
  const pinned = new Set(planPinnedContextTypes);
  return layoutContainer(parsed.nodes, parsed.edges, parsed.entry, [], (value) => pinned.has(value));
}

/** Every node path of a laid-out graph, bodies included. */
export function graphNodePaths(layout: GraphContainerLayout): string[] {
  const out: string[] = [];
  const walk = (c: GraphContainerLayout) => {
    for (const n of c.nodes) {
      out.push(n.path);
      if (n.body) walk(n.body);
    }
  };
  walk(layout);
  return out;
}

/**
 * The nodes a rule error concerns: for each error the DEEPEST node whose path
 * is the error's path or a prefix of it (`nodes.a.body.nodes.b.contextType`
 * concerns `b`, not its container `a`). An error on the description as a whole
 * or on the top-level `edges` concerns no node.
 */
export function nodesWithErrors(layout: GraphContainerLayout, errors: ReadonlyArray<{ path: string }>): Set<string> {
  const paths = graphNodePaths(layout);
  const hit = new Set<string>();
  for (const { path } of errors) {
    const best = nodeOfErrorPath(paths, path);
    if (best !== null) hit.add(best);
  }
  return hit;
}

/** The deepest of these node paths that is the error's path or a prefix of it; `null` when none. */
function nodeOfErrorPath(paths: readonly string[], path: string): string | null {
  let best: string | null = null;
  for (const p of paths) {
    const matches = path === p || path.startsWith(`${p}.`) || path.startsWith(`${p}[`);
    if (matches && (best === null || p.length > best.length)) best = p;
  }
  return best;
}

/** The path of the node with this id (ids are unique across the description, bodies included), or `null`. */
export function graphNodePathOf(layout: GraphContainerLayout, id: string): string | null {
  const walk = (c: GraphContainerLayout): string | null => {
    for (const n of c.nodes) {
      if (n.id === id) return n.path;
      const inner = n.body ? walk(n.body) : null;
      if (inner !== null) return inner;
    }
    return null;
  };
  return walk(layout);
}

/**
 * M70 `elgzzldu`: the rule errors one node concerns — by the same assignment
 * the graph and the overview use (`nodesWithErrors`, M70 `kwpewdkx`), never a
 * second rule: an error whose deepest matching node is `nodePath`.
 */
export function errorsOfNode<E extends { path: string }>(layout: GraphContainerLayout, errors: readonly E[], nodePath: string): E[] {
  const paths = graphNodePaths(layout);
  return errors.filter((e) => nodeOfErrorPath(paths, e.path) === nodePath);
}
