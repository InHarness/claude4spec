import { apiFetch, handle, unwrap } from './api-core.js';
import { encodeArtifactPath } from './artifact-path.js';
import { toBriefListItemView, type BriefListItemView } from './briefs-api.js';
import type {
  CodeSpecProjectsConfirmationRequest,
  CodeSpecProjectsConfirmationResponse,
  CodeSpecProjectsResponse,
} from '../../shared/code-spec-projects.js';
import type { ArtifactListItem } from '../../shared/entities.js';

/**
 * 2.1.93 (M64 — Code Spec Projects, L5 `t7xz36fk`) — client for
 * `GET /api/code-spec-projects` (endpoint `get-api-code-spec-projects`, operation
 * `list_code_spec_projects`): the entries of `code.specProjects` with their
 * statuses, and the candidates, in `{ data }`. Project-scoped (the current
 * project's prefix).
 */
export const codeSpecProjectsApi = {
  async list(): Promise<CodeSpecProjectsResponse> {
    return unwrap<CodeSpecProjectsResponse>(await apiFetch('/api/code-spec-projects'));
  },
  /**
   * 2.1.95 — `PUT /api/code-spec-projects/confirmation` (endpoint
   * `put-api-code-spec-projects-confirmation`): the machine-local confirmations
   * of the current code project's spec projects. `keep` — confirmed ids that
   * stay; `confirm` — ids confirmed now. Confirmed ids outside both lose their
   * consent.
   */
  async confirm(body: CodeSpecProjectsConfirmationRequest): Promise<CodeSpecProjectsConfirmationResponse> {
    return unwrap<CodeSpecProjectsConfirmationResponse>(
      await apiFetch('/api/code-spec-projects/confirmation', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  },
};

/**
 * M64 L5 `Stan > Zapytania`: `['code-spec-projects']` — the list of spec
 * projects. A save of the `#spec-projects` card invalidates it, and so does a
 * write of the confirmations (2.1.95).
 */
export const CODE_SPEC_PROJECTS_QUERY_KEY = ['code-spec-projects'] as const;

/**
 * M64 L5 `t7xz36fk`: the briefs query goes with the spec project's EXPLICIT API
 * prefix (M31 `l4txpfx0`: `/api/projects/<id>/…`), never with the current
 * project's — the host's only client read of another project's route. So it
 * uses plain `fetch`, not `apiFetch` (which would rewrite `/api/` to the
 * current project's prefix).
 */
export function specProjectApiBase(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}`;
}

/** `/p/<id>/` — the spec project's own app (the "Open project" target). */
export function specProjectUrl(projectId: string): string {
  return `/p/${encodeURIComponent(projectId)}/`;
}

/**
 * The spec project's brief page (`brief-page`, url `/briefs/$`): `/p/<id>/`
 * joined with `briefs/<path>`, the path in the form that route takes — the
 * splat-safe `encodeArtifactPath` form (what `BriefsList`'s `Link` passes as
 * the `$path` param), percent-encoded once more as ONE segment, the way the
 * router interpolates that param. `BriefDetailRoute` decodes it back.
 */
export function specBriefUrl(projectId: string, briefPath: string): string {
  return `${specProjectUrl(projectId)}briefs/${encodeURIComponent(encodeArtifactPath(briefPath))}`;
}

/** One page of the Spec briefs view's sections: the route's default page size. */
export const SPEC_BRIEFS_PAGE_SIZE = 20;

/**
 * M64 L5 `Stan > Zapytania`: `['spec-project-briefs', projectId, implemented]`
 * — the briefs of one spec project. `implemented` is the view's filter: `null`
 * = all, `true` = done, `false` = pending.
 */
export function specProjectBriefsQueryKey(projectId: string, implemented: boolean | null) {
  return ['spec-project-briefs', projectId, implemented] as const;
}

/**
 * `GET /api/projects/<id>/artifacts/brief` (endpoint `get-api-artifacts-kind`,
 * kind `brief`) of a SPEC project — one page (`limit`/`offset`), in the order
 * the spec project answers (M21's release axis; never re-sorted here).
 */
export const specProjectBriefsApi = {
  async list(
    projectId: string,
    opts: { implemented: boolean | null; limit: number; offset: number },
  ): Promise<BriefListItemView[]> {
    const params = new URLSearchParams();
    if (opts.implemented !== null) params.set('implemented', opts.implemented ? 'true' : 'false');
    params.set('limit', String(opts.limit));
    params.set('offset', String(opts.offset));
    const res = await fetch(`${specProjectApiBase(projectId)}/artifacts/brief?${params.toString()}`);
    const env = await handle<{ data: ArtifactListItem[] }>(res);
    return env.data.map(toBriefListItemView);
  },
};
