import { handle } from './api-core.js';
import type { WorkflowNodeTypesResponse } from '../../shared/workflow-node-types.js';

/**
 * 2.1.149 — M70 (Workflow Description), UI „Stan” (`o9r2mtj1`): the client of
 * `GET /api/workflow-node-types` (endpoint `get-api-workflow-node-types`) —
 * the projection of the registry of node types (M66, `m70-requires-m66`) the
 * node explorer builds its list of fields from.
 *
 * A workspace route: no project prefix, so plain `fetch` (not `apiFetch`).
 * Query `['workflow-node-types']` with an infinite `staleTime` and no entry in
 * the event map — the registry is constant for the process.
 */
export const WORKFLOW_NODE_TYPES_QUERY_KEY = ['workflow-node-types'] as const;

export const workflowNodeTypesApi = {
  async list(): Promise<WorkflowNodeTypesResponse> {
    return handle<WorkflowNodeTypesResponse>(await fetch('/api/workflow-node-types'));
  },
};
