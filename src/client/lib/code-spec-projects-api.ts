import { apiFetch, unwrap } from './api-core.js';
import type { CodeSpecProjectsResponse } from '../../shared/code-spec-projects.js';

/**
 * 2.1.93 (M64 — Code Spec Projects, L5 `t7xz36fk`) — client for
 * `GET /api/code-spec-projects` (endpoint `get-api-code-spec-projects`, operation
 * `list_code_spec_projects`): the entries of `code.specProjects` with their
 * statuses, and the candidates, in `{ data }`. Project-scoped (the current
 * project's prefix).
 *
 * 2.1.121 (M64 `d6q5w2hz`): the Spec briefs view (`spec-briefs-list`) and its
 * read of a spec project's briefs are gone — the only client read left is the
 * list of spec projects for the `#spec-projects` card.
 */
export const codeSpecProjectsApi = {
  async list(): Promise<CodeSpecProjectsResponse> {
    return unwrap<CodeSpecProjectsResponse>(await apiFetch('/api/code-spec-projects'));
  },
};

/**
 * M64 L5 `Stan > Zapytania`: `['code-spec-projects']` — the list of spec
 * projects. A save of the `#spec-projects` card invalidates it.
 */
export const CODE_SPEC_PROJECTS_QUERY_KEY = ['code-spec-projects'] as const;
