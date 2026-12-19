import { apiFetch, unwrap } from './api-core.js';
import type { CodeSpecProjectsResponse, SpecProjectScopeResponse } from '../../shared/code-spec-projects.js';

/**
 * 2.1.93 (M64 — Code Spec Projects, L5 `t7xz36fk`) — client for
 * `GET /api/code-spec-projects` (endpoint `get-api-code-spec-projects`, operation
 * `list_code_spec_projects`): the targets of the `access` entries holding the
 * whole `#spec-projects` package (`releases:read` + `patches:write`), in the
 * relation's append order, with their statuses, and the candidates, in
 * `{ data }` (2.2.8, M64 `88s95dfu`). Project-scoped (the current project's prefix).
 *
 * 2.1.121 (M64 `d6q5w2hz`): the Spec briefs view (`spec-briefs-list`) and its
 * read of a spec project's briefs are gone — the only client read left is the
 * list of spec projects for the `#spec-projects` card.
 */
export const codeSpecProjectsApi = {
  async list(): Promise<CodeSpecProjectsResponse> {
    return unwrap<CodeSpecProjectsResponse>(await apiFetch('/api/code-spec-projects'));
  },

  /**
   * 2.1.121 (M64, endpoint `get-api-code-spec-projects-scope`) — the released
   * releases (newest first) and the page roots of one declared spec project; with
   * the `from`/`to` pair each root also carries `changedPages` and the answer
   * `changedEntities`. `from: null` is the beginning of the specification
   * (`from=null` on the wire). The fields of the `brief-generate` window (M21
   * `m21m17ax`) are composed from this read.
   */
  async scope(
    specProject: string,
    opts: { window?: { from: string | null; to: string }; limit?: number } = {},
  ): Promise<SpecProjectScopeResponse> {
    const params = new URLSearchParams();
    if (opts.window) {
      params.set('from', opts.window.from === null ? 'null' : opts.window.from);
      params.set('to', opts.window.to);
    }
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return unwrap<SpecProjectScopeResponse>(
      await apiFetch(`/api/code-spec-projects/${encodeURIComponent(specProject)}/scope${qs ? `?${qs}` : ''}`),
    );
  },
};

/** The scope of one spec project, optionally for one window — the brief window's read. */
export const specProjectScopeQueryKey = (specProject: string, window?: { from: string | null; to: string }) =>
  ['code-spec-projects', specProject, 'scope', window ?? null] as const;

/**
 * M64 L5 `Stan > Zapytania`: `['code-spec-projects']` — the list of spec
 * projects. A save of the `#spec-projects` card invalidates it.
 */
export const CODE_SPEC_PROJECTS_QUERY_KEY = ['code-spec-projects'] as const;
