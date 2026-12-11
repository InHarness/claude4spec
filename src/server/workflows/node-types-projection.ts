/**
 * 2.1.149 — M66 (Workflow Runs) — the client projection of the registry of
 * node types (M66 `t7abl151`, spec-operation `list-workflow-node-types`).
 *
 *  - Scope: one row per registry entry, in the order of the index of types
 *    (M66 `zi058hlq`): the kind, the body field of a container and the
 *    fragment of the card field „Pola”. The presentation is not projected.
 *  - Constancy: the registry is a constant code map, so the projection is the
 *    same for the whole life of the process and in every project of the
 *    workspace — no capability gate, no repository lock, no refusal.
 *
 * Pure, no I/O.
 */
import type { WorkflowNodeTypeRow, WorkflowNodeTypesResponse } from '../../shared/workflow-node-types.js';
import {
  WORKFLOW_NODE_TYPE_INDEX,
  WORKFLOW_NODE_TYPES,
  workflowNodeFieldDefs,
  type WorkflowNodeTypeEntry,
  type WorkflowNodeTypeIndexRow,
} from './node-types.js';

export { LIST_WORKFLOW_NODE_TYPES_ERROR_CODES, LIST_WORKFLOW_NODE_TYPES_SUMMARY } from './node-types-projection-schema.js';

/** The row of one registry entry. */
export function workflowNodeTypeRow(entry: WorkflowNodeTypeEntry): WorkflowNodeTypeRow {
  const row: WorkflowNodeTypeRow = {
    type: entry.type,
    kind: entry.kind,
    fields: structuredClone(entry.fragment as Record<string, unknown>),
  };
  if (entry.kind === 'container' && entry.container) row.bodyField = entry.container.bodyField;
  return row;
}

/**
 * The owning core of `list_workflow_node_types`: the shared `$defs` of the
 * envelope and one row per registry entry, in index order. An index row
 * without an entry has no row (the registry check at process start rules that
 * out, M66 `1et8bjvv`).
 */
export function listWorkflowNodeTypes(
  registry: ReadonlyMap<string, WorkflowNodeTypeEntry> = WORKFLOW_NODE_TYPES,
  index: readonly WorkflowNodeTypeIndexRow[] = WORKFLOW_NODE_TYPE_INDEX,
): WorkflowNodeTypesResponse {
  const types: WorkflowNodeTypeRow[] = [];
  for (const { type } of index) {
    const entry = registry.get(type);
    if (entry) types.push(workflowNodeTypeRow(entry));
  }
  return { defs: structuredClone(workflowNodeFieldDefs()), types };
}
