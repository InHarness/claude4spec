/**
 * 2.1.129 (M66 L5 `k4f5501k`, ui-view `workflow-run-page`) — the tree of the
 * node instances of a run, laid out by their paths through the containers
 * (M66 `vhzwphy5`: node ids joined by `/`, an iteration of a container with
 * its index in brackets — `stages[1]/executor`).
 *
 * 2.1.142: a node whose type has the kind container in the registry of node
 * types (M66 `t75ndpiz`) is an expandable group, the passes of its body the
 * group's elements. The container's type is read from the markers in its
 * instance's data (`workflowContainerTypeOfInstance`); from that type's
 * presentation the tree takes the name of an iteration (`iteration.noun`)
 * and the number of the current pass (`iteration.passField` — `round` of a
 * `loop`, the same number as the pass's path `fix[<round>]`). At each
 * instance it shows its status, the outcome the presentation reads from the
 * instance (`instanceOutcome` — M73: the port of a `checks` instance, at
 * `fail` the command's `id` and exit code of its finding) and the short SHA
 * of a commit (`commitSha` of the detail).
 *
 * A leaf instance shows its node id, not the `label` of its type's
 * presentation: the run detail does not carry the node's type, so the tree
 * cannot tell a leaf's type — an open gap, reported by the patch
 * `2-1-142-drzewo-instancji-nie-zna-typu-wez-a-liscia…` (.claude4spec/patches).
 *
 * The run's workflow sub-threads (`threads[]` of
 * the detail, pinned to `{ node, path }`) stand as clickable items at their
 * instance when the caller passes `onOpenThread`; a sub-thread whose instance
 * is not in the tree is listed below it, never lost.
 *
 * Shared by the panel body of the workflow thread and the run page; the tree
 * is built from the detail alone — the client has no description, so a
 * container's type is read from its instance through the presentation of the
 * container types (M66 `t7abl151`, card field „Prezentacja”): the iteration
 * markers of a type (`items` of a `forEach`, `round` / `repeats` of a `loop`)
 * tell its type, and its `iteration` tells how an iteration is named, which
 * list labels it and which number is the current pass. No type is named here.
 */
import { useState } from 'react';
import { ChevronDown, ChevronRight, MessageSquare } from 'lucide-react';
import type {
  WorkflowInstancePath,
  WorkflowRunDetail,
  WorkflowRunDetailInstance,
  WorkflowRunThread,
  WorkflowStageRow,
} from '../../../shared/workflow-runs.js';
import { Badge } from '../../host-ui-kit/actions/Badge.js';
import { workflowContainerTypeOfInstance, workflowInstanceOutcome, workflowNodePresentation } from '../../../shared/workflow-node-presentation.js';
import { WORKFLOW_NODE_INSTANCE_STATUS_COLOR } from './workflow-run-labels.js';

/**
 * What an instance of the tree is: a container of a type its state tells (the
 * type's name, e.g. `forEach`), a container whose type its state does not tell
 * (`container`), or a node (`node`).
 */
export type WorkflowInstanceKind = string;

/** One node instance of the tree; `state` is `null` for a container the file names only through its iterations. */
export interface WorkflowInstanceTreeNode {
  path: WorkflowInstancePath;
  /** The node id: the id of the path's last segment. */
  id: string;
  state: WorkflowRunDetailInstance | null;
  kind: WorkflowInstanceKind;
  /** The iterations (`forEach`) or passes (`loop`) of a container, by index. */
  iterations: WorkflowInstanceTreeIteration[];
}

/** One iteration of a container: its path (`stages[1]`), its index and the instances inside it. */
export interface WorkflowInstanceTreeIteration {
  path: WorkflowInstancePath;
  index: number;
  /** The state the file records under the iteration's own path, if any. */
  state: WorkflowRunDetailInstance | null;
  children: WorkflowInstanceTreeNode[];
}

const ITERATION_RE = /^(.*)\[(\d+)\]$/;

/**
 * The instance tree of a run's `nodes`, in the order the file recorded the
 * instances (a container takes the place of its first recorded instance).
 */
export function workflowInstanceTree(nodes: Readonly<Record<WorkflowInstancePath, WorkflowRunDetailInstance>>): WorkflowInstanceTreeNode[] {
  const roots: WorkflowInstanceTreeNode[] = [];
  const byPath = new Map<string, WorkflowInstanceTreeNode>();
  const iterationByPath = new Map<string, WorkflowInstanceTreeIteration>();

  const nodeIn = (list: WorkflowInstanceTreeNode[], path: string, id: string): WorkflowInstanceTreeNode => {
    let n = byPath.get(path);
    if (!n) {
      n = { path, id, state: null, kind: 'node', iterations: [] };
      byPath.set(path, n);
      list.push(n);
    }
    return n;
  };

  for (const [path, state] of Object.entries(nodes ?? {})) {
    if (!path || !state || typeof state !== 'object') continue;
    const segs = path.split('/');
    let list = roots;
    let prefix = '';
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!;
      const last = i === segs.length - 1;
      const m = ITERATION_RE.exec(seg);
      const id = m ? m[1]! : seg;
      const nodePath = prefix ? `${prefix}/${id}` : id;
      if (!m && !last) {
        // A middle segment without an iteration index is no container the engine
        // writes; the instance stays visible as one leaf under its full path.
        const rest = segs.slice(i).join('/');
        nodeIn(list, path, rest).state = state;
        break;
      }
      const node = nodeIn(list, nodePath, id);
      if (!m) {
        node.state = state;
        break;
      }
      const iterationPath = prefix ? `${prefix}/${seg}` : seg;
      let it = iterationByPath.get(iterationPath);
      if (!it) {
        it = { path: iterationPath, index: Number(m[2]), state: null, children: [] };
        iterationByPath.set(iterationPath, it);
        node.iterations.push(it);
        node.iterations.sort((a, b) => a.index - b.index);
      }
      if (last) it.state = state;
      list = it.children;
      prefix = iterationPath;
    }
  }

  const classify = (n: WorkflowInstanceTreeNode): void => {
    const containerType = workflowContainerTypeOfInstance(n.state as unknown as Record<string, unknown> | null);
    if (containerType !== null) n.kind = containerType;
    else if (n.iterations.length > 0) n.kind = 'container';
    else n.kind = 'node';
    for (const it of n.iterations) it.children.forEach(classify);
  };
  roots.forEach(classify);
  return roots;
}

/** Every instance path the tree shows. */
export function workflowInstanceTreePaths(tree: readonly WorkflowInstanceTreeNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (n: WorkflowInstanceTreeNode) => {
    out.add(n.path);
    for (const it of n.iterations) it.children.forEach(walk);
  };
  tree.forEach(walk);
  return out;
}

/** The sub-threads of a run by the instance they are pinned to, and those whose instance is not in the tree. */
export function workflowThreadsByInstance(
  tree: readonly WorkflowInstanceTreeNode[],
  threads: readonly WorkflowRunThread[],
): { at: Map<string, WorkflowRunThread[]>; unplaced: WorkflowRunThread[] } {
  const paths = workflowInstanceTreePaths(tree);
  const at = new Map<string, WorkflowRunThread[]>();
  const unplaced: WorkflowRunThread[] = [];
  for (const t of threads) {
    if (t.path && paths.has(t.path)) {
      const list = at.get(t.path) ?? [];
      list.push(t);
      at.set(t.path, list);
    } else unplaced.push(t);
  }
  return { at, unplaced };
}

const short = (sha: string) => sha.slice(0, 7);

/** The label of a `forEach` item: a string as it is, an object's `id` / `title` / `name`; otherwise none. */
function itemLabel(item: unknown): string | null {
  if (typeof item === 'string') return item;
  if (typeof item === 'number') return String(item);
  if (item && typeof item === 'object') {
    const o = item as Record<string, unknown>;
    for (const k of ['id', 'title', 'name']) if (typeof o[k] === 'string' && o[k]) return o[k] as string;
  }
  return null;
}

/**
 * What the tree reads of a run: its instances, cursor, state, `waiting` and
 * sub-threads. A run detail is one; 2.2.30 the Remote Run page builds one from
 * the stage rows of its row (M55 `1btn7zo7`).
 */
export type WorkflowInstanceTreeSource = Pick<WorkflowRunDetail, 'nodes' | 'cursor' | 'threads'> & {
  state: WorkflowRunDetail['state'] | string;
  waiting?: WorkflowRunDetail['waiting'];
};

/** The text the tree marks an instance cut by the projection's size budget with (2.2.30, ui-view `workspace-run`). */
export const STAGE_DETAILS_OMITTED_LABEL = 'details omitted';

interface TreeContext {
  detail: WorkflowInstanceTreeSource;
  threadsAt: Map<string, WorkflowRunThread[]> | null;
  onOpenThread?: (threadId: string) => void;
  dense: boolean;
  /** 2.2.30: the stage rows by path — each instance then also shows its label, its data and `details omitted`. */
  stageRows: ReadonlyMap<string, WorkflowStageRow> | null;
}

/** A data value of a stage as text: a string as it is, anything else as JSON. */
function stageValueText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The label, data and `details omitted` mark of a stage row (2.2.30). */
function StageExtras({ id, row, small }: { id: string; row: WorkflowStageRow | undefined; small: string }) {
  if (!row) return null;
  const data = row.data ? Object.entries(row.data) : [];
  return (
    <>
      {row.label && row.label !== id && (
        <span data-stage-label={row.label} className={small} style={{ color: 'var(--c-ink)' }}>
          {row.label}
        </span>
      )}
      {row.omitted && (
        <span data-stage-omitted className={`${small} italic`} style={{ color: 'var(--c-subtle)' }}>
          {STAGE_DETAILS_OMITTED_LABEL}
        </span>
      )}
      {data.length > 0 && (
        <span data-stage-data className={`${small} font-mono break-all`} style={{ color: 'var(--c-subtle)' }}>
          {data.map(([k, v], i) => (
            <span key={k} data-stage-data-key={k}>
              {i > 0 ? ' · ' : ''}
              {k}: {stageValueText(v)}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

/**
 * The instance tree of a run. With `onOpenThread` the sub-threads stand at
 * their instance (the panel); without it the tree carries no sub-threads (the
 * run page).
 */
export function WorkflowInstanceTree({
  detail,
  onOpenThread,
  dense = false,
  stageRows,
}: {
  detail: WorkflowInstanceTreeSource;
  onOpenThread?: (threadId: string) => void;
  dense?: boolean;
  stageRows?: ReadonlyMap<string, WorkflowStageRow>;
}) {
  const tree = workflowInstanceTree(detail.nodes);
  const placed = onOpenThread ? workflowThreadsByInstance(tree, detail.threads ?? []) : null;
  const ctx: TreeContext = { detail, threadsAt: placed?.at ?? null, onOpenThread, dense, stageRows: stageRows ?? null };
  return (
    <div data-workflow-instance-tree>
      {tree.length === 0 ? (
        <div data-workflow-instance-tree-empty className="text-[12px]" style={{ color: 'var(--c-muted)' }}>
          No node instances yet — the run has not started its first node.
        </div>
      ) : (
        <ul className="flex flex-col gap-1">
          {tree.map((n) => (
            <InstanceItem key={n.path} node={n} ctx={ctx} />
          ))}
        </ul>
      )}
      {placed && placed.unplaced.length > 0 && onOpenThread && (
        <ul data-workflow-instance-other-threads className="mt-3 flex flex-col gap-0.5">
          {placed.unplaced.map((t) => (
            <SubThreadItem key={t.threadId} thread={t} onOpen={onOpenThread} />
          ))}
        </ul>
      )}
    </div>
  );
}

function InstanceItem({ node, ctx }: { node: WorkflowInstanceTreeNode; ctx: TreeContext }) {
  const [expanded, setExpanded] = useState(true);
  const group = node.kind !== 'node';
  const status = node.state?.status;
  const threads = ctx.threadsAt?.get(node.path) ?? [];
  const current = ctx.detail.cursor === node.path;
  const waiting = ctx.detail.state === 'waiting' && ctx.detail.waiting?.at === node.path;
  const text = ctx.dense ? 'text-[12px]' : 'text-[13px]';
  const small = ctx.dense ? 'text-[10.5px]' : 'text-[11.5px]';
  const passField = workflowNodePresentation(node.kind)?.iteration?.passField ?? null;
  const pass = passField !== null ? (node.state as unknown as Record<string, unknown> | null)?.[passField] : undefined;
  // The outcome its type's presentation reads from the instance (e.g. the port of a checks instance, with the red command).
  const outcome = group ? null : workflowInstanceOutcome(node.state as unknown as Record<string, unknown> | null);

  return (
    <li
      data-workflow-instance={node.path}
      data-node={node.id}
      data-kind={node.kind}
      data-status={status ?? ''}
      {...(current ? { 'data-current': '' } : {})}
      {...(group ? { 'data-workflow-instance-group': node.path, 'data-expanded': String(expanded) } : {})}
    >
      <div className="flex items-baseline gap-1.5 flex-wrap">
        {group ? (
          <button
            type="button"
            data-workflow-instance-toggle={node.path}
            aria-expanded={expanded}
            aria-label={expanded ? `Collapse ${node.id}` : `Expand ${node.id}`}
            onClick={() => setExpanded((e) => !e)}
            className="inline-flex items-center self-center"
            style={{ color: 'var(--c-muted)' }}
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : null}
        <span className={`${text} font-mono font-semibold`} style={{ color: 'var(--c-ink)' }}>
          {node.id}
        </span>
        {group && node.kind !== 'container' && (
          <span data-instance-kind className={`${small} font-mono`} style={{ color: 'var(--c-subtle)' }}>
            {node.kind}
          </span>
        )}
        {status && (
          <span data-instance-status={status}>
            <Badge label={status} mono small foreground={WORKFLOW_NODE_INSTANCE_STATUS_COLOR[status]} />
          </span>
        )}
        {pass !== undefined && pass !== null && (
          <span data-instance-pass={String(pass)} className={`${small} font-mono`} style={{ color: 'var(--c-subtle)' }}>
            pass {String(pass)}
          </span>
        )}
        {outcome && (
          <span data-instance-outcome={outcome} className={`${small} font-mono`} style={{ color: 'var(--c-subtle)' }}>
            {outcome}
          </span>
        )}
        {node.state?.commitSha && (
          <code data-instance-commit={node.state.commitSha} className={`${small} font-mono`} style={{ color: 'var(--c-ink)' }}>
            {short(node.state.commitSha)}
          </code>
        )}
        {waiting && (
          <span data-instance-waiting className={`${small} font-medium`} style={{ color: 'var(--c-yellow-ink)' }}>
            waiting
          </span>
        )}
        <StageExtras id={node.id} row={ctx.stageRows?.get(node.path)} small={small} />
      </div>
      {threads.length > 0 && ctx.onOpenThread && (
        <ul className="pl-3 flex flex-col gap-0.5">
          {threads.map((t) => (
            <SubThreadItem key={t.threadId} thread={t} onOpen={ctx.onOpenThread!} />
          ))}
        </ul>
      )}
      {group && expanded && node.iterations.length > 0 && (
        <ul className="pl-3 mt-0.5 flex flex-col gap-1">
          {node.iterations.map((it) => (
            <IterationItem key={it.path} node={node} iteration={it} ctx={ctx} />
          ))}
        </ul>
      )}
    </li>
  );
}

function IterationItem({ node, iteration, ctx }: { node: WorkflowInstanceTreeNode; iteration: WorkflowInstanceTreeIteration; ctx: TreeContext }) {
  const small = ctx.dense ? 'text-[11px]' : 'text-[12px]';
  const shown = workflowNodePresentation(node.kind)?.iteration ?? null;
  const label = shown ? `${shown.noun} ${iteration.index}` : `[${iteration.index}]`;
  const list = shown?.itemsField ? (node.state as unknown as Record<string, unknown> | null)?.[shown.itemsField] : undefined;
  const item = Array.isArray(list) ? itemLabel(list[iteration.index]) : null;
  const threads = ctx.threadsAt?.get(iteration.path) ?? [];
  return (
    <li data-workflow-iteration={iteration.path} data-index={iteration.index} data-status={iteration.state?.status ?? ''}>
      <div className={`${small} font-mono`} style={{ color: 'var(--c-muted)' }}>
        {label}
        {item ? <span style={{ color: 'var(--c-ink)' }}> · {item}</span> : null}
        {ctx.stageRows?.has(iteration.path) && (
          <span className="inline-flex items-baseline gap-1.5 flex-wrap ml-1.5">
            {iteration.state?.status && <span data-instance-status={iteration.state.status}>{iteration.state.status}</span>}
            <StageExtras id={label} row={ctx.stageRows.get(iteration.path)} small={small} />
          </span>
        )}
      </div>
      {threads.length > 0 && ctx.onOpenThread && (
        <ul className="pl-3 flex flex-col gap-0.5">
          {threads.map((t) => (
            <SubThreadItem key={t.threadId} thread={t} onOpen={ctx.onOpenThread!} />
          ))}
        </ul>
      )}
      {iteration.children.length > 0 && (
        <ul className="pl-3 mt-0.5 flex flex-col gap-1">
          {iteration.children.map((c) => (
            <InstanceItem key={c.path} node={c} ctx={ctx} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** A workflow sub-thread: a click opens it in the overlay as a conversation (read-only, M53 `9fg6yjcp`). */
function SubThreadItem({ thread, onOpen }: { thread: WorkflowRunThread; onOpen: (threadId: string) => void }) {
  return (
    <li data-workflow-thread-subthread={thread.threadId} data-node={thread.node} data-path={thread.path} className="text-[11.5px]">
      <button
        type="button"
        onClick={() => onOpen(thread.threadId)}
        className="inline-flex items-center gap-1.5 hover:underline text-left"
        style={{ color: 'var(--c-accent)' }}
      >
        <MessageSquare size={11} />
        <span className="font-mono">{thread.node}</span>
        {thread.title ? <span style={{ color: 'var(--c-ink)' }}>{thread.title}</span> : null}
      </button>
    </li>
  );
}
