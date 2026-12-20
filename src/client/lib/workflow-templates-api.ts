import { apiFetch, handle, unwrap } from './api-core.js';

/**
 * 2.1.129 — M69 (Project Type: Workflow), UI (L5): the client of
 * `GET /api/workflow-templates` (endpoint `get-api-workflow-templates`) and
 * `POST /api/workflow-templates/import` (endpoint
 * `post-api-workflow-templates-import`), project-scoped through the current
 * project's prefix.
 *
 * `Stan > Zapytania`: `['workflow-templates']` — no event map: the template
 * catalog changes only with an update of the host.
 */

/** DTO `workflow-template-row`. */
export interface WorkflowTemplateRow {
  /** The template's slug — the value of `template` in the import request. */
  template: string;
  /** The template's display name, from its catalog entry (2.2.18, M66 `lp42hwva`). */
  name: string;
  description: string;
  /** The key of the artifact kind of the template's input (`plans`, `briefs`, `patches`). */
  inputKind: string;
}

/** DTO `import-workflow-template-response`. */
export interface ImportWorkflowTemplateResponse {
  hash: string;
}

/** The `template` value importing the empty description. */
export const EMPTY_WORKFLOW_TEMPLATE = 'empty';

export const WORKFLOW_TEMPLATES_QUERY_KEY = ['workflow-templates'] as const;

export const workflowTemplatesApi = {
  /** `GET /api/workflow-templates` → `{ data: WorkflowTemplateRow[] }`. */
  async list(): Promise<WorkflowTemplateRow[]> {
    return unwrap<WorkflowTemplateRow[]>(await apiFetch('/api/workflow-templates'));
  },
  /** `POST /api/workflow-templates/import` → `201 { hash }`. */
  async import(template: string): Promise<ImportWorkflowTemplateResponse> {
    return handle<ImportWorkflowTemplateResponse>(
      await apiFetch('/api/workflow-templates/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template }),
      }),
    );
  },
};
