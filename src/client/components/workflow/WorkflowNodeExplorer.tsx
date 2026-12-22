/**
 * 2.1.149 — M70 `51rpkzym` (Eksplorator węzła): the settings of the node
 * selected on the description graph, in the sidebar's `Panel trasy`
 * (L5 `7406yrvs`: only on ui-view `workflow-graph`).
 *
 *  - Header (`4jzy6227`): the node's id and type.
 *  - Values: the node is found by its id in the whole description of the
 *    current `content` (`['workflow-description']`), also in the body fields
 *    of containers — a `forEach` or `loop` body node included.
 *  - Fields: in the order of `properties` of its type's fragment from the
 *    projection of the registry (`['workflow-node-types']`, `staleTime`
 *    infinite, `m70-requires-m66`); label — the key, hint — its `description`;
 *    each a `FieldRow` with `layout: stacked` in a `FieldGrid`
 *    (`m70-requires-m13`, 2.2.26): the label (the property's key) stands
 *    above its value. A container's body field is left out; a type outside
 *    the registry shows the node's raw JSON; a field outside the type's
 *    schema stands in a separate `unknown fields` group below, in the same
 *    stacked row: label above value.
 *  - Values (`q214yq82`): boolean → `yes`/`no`; enum and string → text;
 *    template → multi-line monospace with `{{…}}` insertions highlighted;
 *    object → nested key–value list; a schema-valued field → formatted JSON;
 *    no value → `not set`.
 *  - Boundary (`vp7g2pi6`): no edit control — no input, no toggle, no save
 *    action; value text can be selected and copied.
 *
 * Errors and hint (`elgzzldu`): the rule errors the graph's assignment
 * (`nodesWithErrors`, `kwpewdkx`) ties to the selected node stand in the
 * panel. Without a selection, in the graph's `empty` and `invalid-json`
 * states, and when the refreshed description no longer holds the selected
 * node, the panel shows the hint `Select a node on the graph`.
 */
import { useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FieldGrid } from '../../host-ui-kit/core/FieldGrid.js';
import { FieldRow } from '../../host-ui-kit/core/FieldRow.js';
import { LoadingState } from '../../host-ui-kit/actions/LoadingState.js';
import { WORKFLOW_NODE_TYPES_QUERY_KEY, workflowNodeTypesApi } from '../../lib/workflow-node-types-api.js';
import { useWorkflowNodeExplorerStore } from '../../state/workflowNodeExplorer.js';
import type { WorkflowNodeTypesResponse } from '../../../shared/workflow-node-types.js';
import { useWorkflowDescription } from './WorkflowGraphView.js';
import type { WorkflowDescriptionError } from '../../lib/workflow-description-api.js';
import { errorsOfNode, graphNodePathOf, layoutWorkflowDescription } from './workflow-graph-layout.js';
import {
  explorerContent,
  findWorkflowNode,
  templateParts,
  type ExplorerField,
  type ExplorerValue,
} from './workflow-node-explorer-model.js';

export const SELECT_NODE_HINT = 'Select a node on the graph';

export function useWorkflowNodeTypes() {
  return useQuery<WorkflowNodeTypesResponse>({
    queryKey: WORKFLOW_NODE_TYPES_QUERY_KEY,
    queryFn: () => workflowNodeTypesApi.list(),
    staleTime: Infinity,
  });
}

const subtle = { color: 'var(--c-subtle)' } as const;

export function WorkflowNodeExplorer() {
  const selectedId = useWorkflowNodeExplorerStore((s) => s.selectedNodeId);
  const description = useWorkflowDescription();
  const types = useWorkflowNodeTypes();

  let parsed: unknown = null;
  const data = description.data;
  if (data && data.content !== null && data.jsonError === null) {
    try {
      parsed = JSON.parse(data.content);
    } catch {
      parsed = null;
    }
  }
  const node = selectedId !== null && parsed !== null ? findWorkflowNode(parsed, selectedId, types.data?.types) : null;
  // M70 `mmago6es`: a selection whose node the refreshed description no longer
  // holds is gone — not merely hidden, so a node re-added later is not selected.
  const select = useWorkflowNodeExplorerStore((s) => s.select);
  const gone = selectedId !== null && data !== undefined && node === null;
  useEffect(() => {
    if (gone) select(null);
  }, [gone, select]);
  // M70 `elgzzldu`: the node's rule errors, by the graph's own assignment.
  let nodeErrors: WorkflowDescriptionError[] = [];
  if (node !== null && selectedId !== null && data) {
    const layout = layoutWorkflowDescription(parsed);
    const path = layout ? graphNodePathOf(layout, selectedId) : null;
    if (layout && path !== null) nodeErrors = errorsOfNode(layout, data.errors, path);
  }

  if (selectedId === null || node === null) {
    return (
      <div className="px-3 py-2 text-[11.5px] italic" style={subtle} data-workflow-node-explorer="hint">
        {SELECT_NODE_HINT}
      </div>
    );
  }

  const type = typeof node.type === 'string' ? node.type : '?';
  let body: ReactNode;
  if (types.isPending) {
    body = <LoadingState lines={3} height={12} />;
  } else if (types.isError) {
    body = <RawJson json={JSON.stringify(node, null, 2)} />;
  } else {
    const content = explorerContent(node, types.data);
    body =
      content.kind === 'raw' ? (
        <RawJson json={content.json} />
      ) : (
        <>
          <FieldGrid>
            {content.fields.map((f) => (
              <ExplorerRow key={f.key} field={f} />
            ))}
          </FieldGrid>
          {content.unknown.length > 0 && (
            <section data-explorer-unknown-fields="" aria-label="unknown fields">
              <div className="px-3 pt-2 text-[10px] uppercase tracking-wider font-mono font-semibold" style={subtle}>
                unknown fields
              </div>
              <FieldGrid>
                {content.unknown.map((f) => (
                  <ExplorerRow key={f.key} field={f} />
                ))}
              </FieldGrid>
            </section>
          )}
        </>
      );
  }

  return (
    <div className="py-2 select-text" data-workflow-node-explorer="node" data-explorer-node-id={selectedId}>
      <header className="px-3 pb-1 min-w-0">
        <div className="text-[12.5px] font-medium truncate" style={{ color: 'var(--c-ink)' }} data-explorer-node-header-id="">
          {selectedId}
        </div>
        <div className="text-[11px] font-mono truncate" style={subtle} data-explorer-node-header-type="">
          {type}
        </div>
      </header>
      {nodeErrors.length > 0 && <NodeErrors errors={nodeErrors} />}
      {body}
    </div>
  );
}

function NodeErrors({ errors }: { errors: readonly WorkflowDescriptionError[] }) {
  return (
    <section data-explorer-node-errors="" aria-label="Node errors" className="mx-3 my-1 rounded px-2 py-1.5" style={{ border: '1px solid var(--c-danger, #d14343)' }}>
      <ul className="flex flex-col gap-1">
        {errors.map((e, i) => (
          <li key={`${e.path}-${i}`} className="text-[11.5px] break-words" data-explorer-error-path={e.path} style={{ color: 'var(--c-ink)' }}>
            <code className="font-mono" style={{ color: 'var(--c-danger, #d14343)' }}>
              {e.path}
            </code>{' '}
            — {e.message}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ExplorerRow({ field }: { field: ExplorerField }) {
  return (
    <div data-explorer-field={field.key} style={{ gridColumn: '1 / -1' }}>
      <FieldRow layout="stacked" label={<span title={field.hint ?? undefined}>{field.key}</span>}>
        <Value value={field.value} />
      </FieldRow>
    </div>
  );
}

function RawJson({ json }: { json: string }) {
  return (
    <pre
      data-explorer-raw-json=""
      className="mx-3 mt-1 text-[11.5px] font-mono whitespace-pre-wrap break-words rounded px-2 py-1.5"
      style={{ background: 'var(--c-card)', color: 'var(--c-ink)' }}
    >
      {json}
    </pre>
  );
}

function Value({ value }: { value: ExplorerValue }): ReactNode {
  switch (value.kind) {
    case 'not-set':
      return (
        <span className="italic" style={subtle} data-explorer-value="not-set">
          not set
        </span>
      );
    case 'boolean':
      return <span data-explorer-value="boolean">{value.text}</span>;
    case 'text':
      return (
        <span className="whitespace-pre-wrap break-words" data-explorer-value="text">
          {value.text}
        </span>
      );
    case 'template':
      return (
        <pre className="text-[12px] font-mono whitespace-pre-wrap break-words" data-explorer-value="template">
          {templateParts(value.text).map((p, i) =>
            p.insertion ? (
              <mark
                key={i}
                data-template-insertion=""
                className="rounded px-0.5"
                style={{ background: 'var(--c-accent-soft, rgba(80, 120, 220, 0.16))', color: 'var(--c-accent)' }}
              >
                {p.text}
              </mark>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )}
        </pre>
      );
    case 'json':
      return (
        <pre className="text-[11.5px] font-mono whitespace-pre-wrap break-words" data-explorer-value="json">
          {value.text}
        </pre>
      );
    case 'object':
      return (
        <dl className="flex flex-col gap-1" data-explorer-value="object">
          {value.entries.map((e) => (
            <div key={e.key} className="flex gap-2 min-w-0" data-explorer-entry={e.key}>
              <dt className="font-mono text-[11px] shrink-0" style={subtle}>
                {e.key}
              </dt>
              <dd className="min-w-0 flex-1">
                <Value value={e.value} />
              </dd>
            </div>
          ))}
        </dl>
      );
    case 'list':
      return (
        <ul className="flex flex-col gap-0.5" data-explorer-value="list">
          {value.items.map((item, i) => (
            <li key={i}>
              <Value value={item} />
            </li>
          ))}
        </ul>
      );
  }
}
