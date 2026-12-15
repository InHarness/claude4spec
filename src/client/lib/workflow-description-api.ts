import { apiFetch, handle } from './api-core.js';
import { rootKindOf } from './root-kind.js';

/**
 * 2.1.129 — M70 (Workflow Description), UI (L5 `7406yrvs`, „Stan” `o9r2mtj1`):
 * the client of `GET /api/workflow-description` (endpoint
 * `get-api-workflow-description`, project-scoped through the current
 * project's prefix) and its query key.
 *
 * `Stan > Zapytania`: `['workflow-description']` — the description with its
 * errors. Event map: a `file:changed` in a root of kind `workflow` invalidates
 * it — also a change of the file outside C4S and the agent's write.
 */

/** One rule error of the description: `path` names a node or a field. */
export interface WorkflowDescriptionError {
  path: string;
  message: string;
}

/** DTO `workflow-description-response`. */
export interface WorkflowDescriptionResponse {
  /** The whole text of the description file; `null` when the project has no description yet. */
  content: string | null;
  hash: string | null;
  /** The parser's message when the file is not valid JSON; `errors` is then empty. */
  jsonError: string | null;
  errors: WorkflowDescriptionError[];
  /**
   * M72 `0n2vkgtm`: the context-type values whose registry row pins its posture
   * to plan mode — a `context-agent` node of such a value carries the plan-mode
   * marker in the graph even without `planMode: true`. Optional for an older server.
   */
  planPinnedContextTypes?: string[];
}

/** The root kind whose `file:changed` moves the description. */
export const WORKFLOW_ROOT_KIND = 'workflow' as const;

export const WORKFLOW_DESCRIPTION_QUERY_KEY = ['workflow-description'] as const;

export const workflowDescriptionApi = {
  /** `GET /api/workflow-description`: `200` also without a description (`content: null`). */
  async get(): Promise<WorkflowDescriptionResponse> {
    return handle<WorkflowDescriptionResponse>(await apiFetch('/api/workflow-description'));
  },
};

/**
 * M70 L5 `Stan` — the event map's one entry: a `file:changed` whose `rootId`
 * is, in the project's registry, a root of kind `workflow` →
 * `['workflow-description']`. Matched by the root's KIND, never by its id.
 */
export function workflowDescriptionInvalidationFor(event: { kind: string; rootId?: unknown }): ReadonlyArray<readonly string[]> {
  if (event.kind !== 'file:changed' || typeof event.rootId !== 'string') return [];
  if (rootKindOf(event.rootId) !== WORKFLOW_ROOT_KIND) return [];
  return [WORKFLOW_DESCRIPTION_QUERY_KEY];
}
