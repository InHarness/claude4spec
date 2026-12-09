import { apiFetch, handle } from './api-core.js';

/**
 * 2.1.129 — M66 (Workflow Runs), UI (L5 `k4f5501k`, `Stan > Zapytania`): the
 * client of the workflow registry, `GET /api/workflows?kind=<artifact kind key>`
 * (endpoint `get-api-workflows`, dto `workflow-list-row`), and its query key
 * `['workflows', projectId, kind]` — read at every opening of the
 * `workflow-run-place` window, never kept between openings.
 */

/** The reason of an unavailable workflow; `node` and `value` only with `WORKFLOW_UNAVAILABLE`. */
export interface WorkflowUnavailableReasonView {
  code: string;
  node?: string;
  value?: string;
}

/** One `settings` declaration of a workflow, from which the start window builds its form. */
export interface WorkflowSettingView {
  key: string;
  type: 'boolean' | 'integer' | 'string';
  default: unknown;
  description?: string;
  minimum?: number;
  maximum?: number;
  enum?: string[];
}

/** DTO `workflow-list-row` as the client reads it. */
export interface WorkflowListRowView {
  /** The Workflow project's id — the workflow's address. */
  workflowProject: string;
  /** The Workflow project's name. */
  name: string;
  /** The description's `description` sentence. */
  description: string | null;
  inputKind: string;
  /** The latest release's name; `null` without a release. */
  release: string | null;
  available: boolean;
  reason: WorkflowUnavailableReasonView | null;
  settings: WorkflowSettingView[];
}

export function workflowsQueryKey(projectId: string, kind: string) {
  return ['workflows', projectId, kind] as const;
}

export const workflowsApi = {
  /** `GET /api/workflows?kind=` — the workflows whose input is of the artifact kind `kind`. */
  async list(kind: string): Promise<WorkflowListRowView[]> {
    const body = await handle<{ workflows: WorkflowListRowView[] }>(
      await apiFetch(`/api/workflows?kind=${encodeURIComponent(kind)}`),
    );
    return body.workflows ?? [];
  },
};

/** The English reason of an unavailable workflow, as the window shows it under the greyed row. */
export function workflowUnavailableReasonText(reason: WorkflowUnavailableReasonView | null): string {
  if (!reason) return 'This workflow is not available.';
  switch (reason.code) {
    case 'WORKFLOW_NOT_RELEASED':
      return 'The Workflow project has no release yet.';
    case 'RELEASE_CONTENT_UNAVAILABLE':
      return 'The latest release of the Workflow project is not in the history of this repository.';
    case 'WORKFLOW_DESCRIPTION_INVALID':
      return 'The description in the latest release is missing or invalid.';
    case 'WORKFLOW_UNAVAILABLE':
      return `Node ${reason.node ?? '?'} needs ${reason.value ?? 'a value'} that this project does not have.`;
    default:
      return `Not available: ${reason.code}.`;
  }
}

/**
 * The settings sent to a start: only the values that differ from the
 * declaration's `default` (M66 `k4f5501k`: „do startu trafiają tylko wartości
 * różne od `default`”).
 */
export function changedSettings(
  settings: readonly WorkflowSettingView[],
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of settings) {
    if (!(s.key in values)) continue;
    const v = values[s.key];
    if (v !== s.default) out[s.key] = v;
  }
  return out;
}
