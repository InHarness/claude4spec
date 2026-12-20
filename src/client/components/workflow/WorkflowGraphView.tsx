/**
 * 2.1.129 — ui-view `workflow-graph` (M70 `eeoxak8k`, L5 `7406yrvs`): the
 * graph of the project's workflow description in the middle column — a plain
 * project route (`/workflow`, registered directly) with the sidebar, not
 * fullscreen, and the view a project with the capability `workflow` opens on
 * `/` (`home-redirect-empty-state`).
 *
 * Read-only: no control edits the description, nodes and edges cannot be
 * moved or connected, the layout is computed on every read
 * (`workflow-graph-layout.ts`). 2.1.142: a node whose type has the kind
 * container in the registry of node types (M66 `t75ndpiz`) holds its body as
 * a nested subgraph, and a node's label comes from the presentation its type
 * declares there; edges carry their port name. When the description breaks
 * the workflow registry's rules, the list of errors (path and message) stands
 * above the graph and every node an error concerns is highlighted; the graph is
 * drawn with what can be drawn.
 *
 * 2.1.149 (M70 `mmago6es`): a click on a node — also one inside a
 * container's body — selects it and highlights it on the graph; a click on the
 * graph's background clears the selection. The selection is the panel's
 * state, not a place in the app: it is held in the store
 * `workflowNodeExplorer` (by node id — unique across the description, bodies
 * included), never in the URL or local storage, and it vanishes when the
 * refreshed description no longer holds the node. The node explorer in the
 * sidebar's `Panel trasy` (M70 `51rpkzym`) reads the same store.
 *
 * States: `loading`; `empty` — no description file: the view leaves room for
 * the contribution of the Workflow project type's module (`emptyContent`) and
 * brings no action of its own; the mounts of the view hand it M69's template
 * choice (`WorkflowTemplatePicker`: the catalog's templates and „Empty
 * workflow”); `invalid-json` — the parser's message instead of the graph.
 *
 * Query `['workflow-description']` (`GET /api/workflow-description`),
 * invalidated by a `file:changed` in the root of kind `workflow`
 * (`workflowDescriptionInvalidationFor` in `useFileWatcher`) — a change of the
 * file outside C4S redraws the graph without a page reload.
 */
import { useId, useMemo, type MouseEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../../lib/api-core.js';
import {
  WORKFLOW_DESCRIPTION_QUERY_KEY,
  workflowDescriptionApi,
  type WorkflowDescriptionError,
  type WorkflowDescriptionResponse,
} from '../../lib/workflow-description-api.js';
import { EmptyState } from '../../host-ui-kit/list/EmptyState.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { useWorkflowNodeExplorerStore } from '../../state/workflowNodeExplorer.js';
import {
  GRAPH_LAYOUT,
  layoutWorkflowDescription,
  nodesWithErrors,
  type GraphContainerLayout,
  type GraphNodeLayout,
} from './workflow-graph-layout.js';

export type WorkflowGraphState = 'loading' | 'error' | 'empty' | 'invalid-json' | 'graph';

export function useWorkflowDescription() {
  return useQuery<WorkflowDescriptionResponse>({
    queryKey: WORKFLOW_DESCRIPTION_QUERY_KEY,
    queryFn: () => workflowDescriptionApi.get(),
  });
}

export interface WorkflowGraphViewProps {
  /**
   * What stands in the `empty` state — the slot of the Workflow project type's
   * contribution (M69: the template choice or „Start without a template”). The view
   * itself brings no action there.
   */
  emptyContent?: ReactNode;
}

export function WorkflowGraphView({ emptyContent }: WorkflowGraphViewProps = {}) {
  const query = useWorkflowDescription();

  let state: WorkflowGraphState;
  let body: ReactNode;
  if (query.isPending) {
    state = 'loading';
    body = <LoadingState lines={4} height={14} />;
  } else if (query.isError) {
    state = 'error';
    body = (
      <EmptyState
        title="Could not read the workflow description."
        hint={query.error instanceof ApiError ? `${query.error.code}: ${query.error.message}` : String(query.error)}
      />
    );
  } else if (query.data.content === null) {
    state = 'empty';
    body = emptyContent ?? <EmptyState title="No workflow yet." />;
  } else if (query.data.jsonError !== null) {
    state = 'invalid-json';
    body = <InvalidJson message={query.data.jsonError} />;
  } else {
    state = 'graph';
    body = <DescriptionGraph content={query.data.content} errors={query.data.errors} planPinnedContextTypes={query.data.planPinnedContextTypes} />;
  }

  return (
    <main
      className="flex-1 flex flex-col min-w-0 h-full overflow-auto"
      style={{ background: 'var(--c-bg)' }}
      data-testid="workflow-graph"
      data-workflow-graph-state={state}
      aria-label="Workflow graph"
    >
      <div className="px-8 py-6 flex flex-col gap-4 min-w-0">
        <h1 className="text-[18px] font-semibold" style={{ color: 'var(--c-ink)' }}>
          Workflow
        </h1>
        {body}
      </div>
    </main>
  );
}

function InvalidJson({ message }: { message: string }) {
  return (
    <div
      data-testid="workflow-graph-invalid-json"
      className="rounded-lg px-4 py-3"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair-strong)', color: 'var(--c-ink)' }}
    >
      <div className="text-[13px] font-medium mb-2">The workflow description is not valid JSON.</div>
      <pre className="text-[12px] whitespace-pre-wrap" style={{ color: 'var(--c-subtle)' }}>
        {message}
      </pre>
    </div>
  );
}

function DescriptionGraph({
  content,
  errors,
  planPinnedContextTypes,
}: {
  content: string;
  errors: readonly WorkflowDescriptionError[];
  /** M72 `0n2vkgtm`: the values whose posture is pinned to plan mode — their nodes carry the plan-mode marker. */
  planPinnedContextTypes?: readonly string[];
}) {
  const layout = useMemo(() => {
    try {
      return layoutWorkflowDescription(JSON.parse(content), planPinnedContextTypes ?? []);
    } catch {
      return null;
    }
  }, [content, planPinnedContextTypes]);
  const flagged = useMemo(() => (layout ? nodesWithErrors(layout, errors) : new Set<string>()), [layout, errors]);
  // M70 `mmago6es`: the selected node, by its id (unique across bodies), from
  // the store the node explorer reads. A selection whose node the refreshed
  // description no longer holds is gone.
  const selectedId = useWorkflowNodeExplorerStore((s) => s.selectedNodeId);
  const select = useWorkflowNodeExplorerStore((s) => s.select);
  const presentIds = useMemo(() => new Set(layout ? graphNodeIds(layout) : []), [layout]);
  const selected = selectedId !== null && presentIds.has(selectedId) ? selectedId : null;
  // One arrow marker for the whole graph: `Container` renders recursively for
  // every container's body, so a marker defined there would repeat its id.
  const arrowId = `wf-arrow-${useId().replace(/:/g, '')}`;

  return (
    <>
      {errors.length > 0 && <ErrorList errors={errors} />}
      {layout && layout.nodes.length > 0 ? (
        <div
          className="overflow-auto"
          data-testid="workflow-graph-canvas"
          data-selected-node-id={selected ?? undefined}
          // A click that no node took (see `GraphNode`) lands on the background: it clears the selection.
          onClick={() => select(null)}
        >
          <svg width={0} height={0} style={{ position: 'absolute' }} aria-hidden="true" data-testid="workflow-graph-defs">
            <defs>
              <marker
                id={arrowId}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--c-muted)" />
              </marker>
            </defs>
          </svg>
          <div style={{ padding: GRAPH_LAYOUT.margin, width: 'max-content' }}>
            <Container layout={layout} flagged={flagged} arrowId={arrowId} selected={selected} onSelect={select} />
          </div>
        </div>
      ) : (
        <EmptyState title="The description has no nodes to draw." />
      )}
    </>
  );
}

/** Every node id of a laid-out graph, bodies included. */
function graphNodeIds(layout: GraphContainerLayout): string[] {
  const out: string[] = [];
  const walk = (c: GraphContainerLayout) => {
    for (const n of c.nodes) {
      out.push(n.id);
      if (n.body) walk(n.body);
    }
  };
  walk(layout);
  return out;
}

function ErrorList({ errors }: { errors: readonly WorkflowDescriptionError[] }) {
  return (
    <section
      data-testid="workflow-graph-errors"
      aria-label="Description errors"
      className="rounded-lg px-4 py-3"
      style={{ background: 'var(--c-card)', border: '1px solid var(--c-danger, #d14343)' }}
    >
      <div className="text-[13px] font-medium mb-2" style={{ color: 'var(--c-danger, #d14343)' }}>
        {errors.length === 1 ? '1 error in the description' : `${errors.length} errors in the description`}
      </div>
      <ul className="flex flex-col gap-1">
        {errors.map((e, i) => (
          <li key={`${e.path}-${i}`} className="text-[12px]" data-error-path={e.path} style={{ color: 'var(--c-ink)' }}>
            <code className="font-mono" style={{ color: 'var(--c-subtle)' }}>
              {e.path === '' ? '(description)' : e.path}
            </code>{' '}
            — {e.message}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface GraphRenderProps {
  flagged: ReadonlySet<string>;
  /** Id of the single arrow marker defined by `DescriptionGraph`. */
  arrowId: string;
  /** Id of the selected node, or `null`. */
  selected: string | null;
  /** Selects the node with this id. */
  onSelect: (id: string) => void;
}

function Container({ layout, ...render }: { layout: GraphContainerLayout } & GraphRenderProps) {
  const { arrowId } = render;
  return (
    <div className="relative" style={{ width: layout.width, height: layout.height }}>
      <svg
        className="absolute inset-0 pointer-events-none"
        width={layout.width}
        height={layout.height}
        style={{ overflow: 'visible' }}
        aria-hidden="true"
      >
        {layout.edges.map((e, i) => (
          <g key={`${e.from}-${e.port}-${e.to}-${i}`} data-edge={`${e.from}:${e.port}->${e.to}`}>
            <path d={e.d} fill="none" stroke="var(--c-muted)" strokeWidth={1.3} markerEnd={`url(#${arrowId})`} />
            {e.port !== '' && (
              <text
                x={e.labelX}
                y={e.labelY}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={10.5}
                fill="var(--c-subtle)"
                stroke="var(--c-bg)"
                strokeWidth={3}
                paintOrder="stroke"
              >
                {e.port}
              </text>
            )}
          </g>
        ))}
      </svg>
      {layout.nodes.map((n) => (
        <GraphNode key={n.id} node={n} {...render} />
      ))}
    </div>
  );
}

function GraphNode({ node, ...render }: { node: GraphNodeLayout } & GraphRenderProps) {
  const { flagged, selected, onSelect } = render;
  const hasError = flagged.has(node.path);
  const isSelected = selected === node.id;
  const onClick = (e: MouseEvent) => {
    // The innermost node takes the click: neither its container nor the background does.
    e.stopPropagation();
    onSelect(node.id);
  };
  return (
    <div
      className="absolute rounded-md cursor-pointer"
      onClick={onClick}
      data-node-selected={isSelected ? 'true' : undefined}
      data-node-id={node.id}
      data-node-path={node.path}
      data-node-type={node.type}
      data-node-error={hasError ? 'true' : undefined}
      data-node-entry={node.isEntry ? 'true' : undefined}
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
        background: node.body ? 'var(--c-panel)' : 'var(--c-card)',
        border: hasError
          ? '2px solid var(--c-danger, #d14343)'
          : `1px ${node.body ? 'dashed' : 'solid'} ${node.isEntry ? 'var(--c-accent)' : 'var(--c-hair-strong)'}`,
        boxShadow: hasError ? '0 0 0 3px rgba(209, 67, 67, 0.18)' : undefined,
        outline: isSelected ? '2px solid var(--c-accent)' : undefined,
        outlineOffset: isSelected ? 2 : undefined,
      }}
    >
      <div className="px-3 pt-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[12.5px] font-medium truncate" style={{ color: 'var(--c-ink)' }}>
            {node.id}
          </span>
          <span data-node-label className="text-[10.5px] truncate" style={{ color: 'var(--c-subtle)' }} title={node.label}>
            {node.label}
          </span>
        </div>
        {node.detail && (
          <div className="text-[11px] truncate" style={{ color: 'var(--c-muted)' }} title={node.detail}>
            {node.detail}
          </div>
        )}
      </div>
      {node.body && (
        <div
          className="absolute"
          data-node-body={node.id}
          style={{ left: (node.width - node.body.width) / 2, top: GRAPH_LAYOUT.headerHeight }}
        >
          <Container layout={node.body} {...render} />
        </div>
      )}
    </div>
  );
}
