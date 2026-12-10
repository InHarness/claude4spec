import type {
  CreateReleaseRequest,
  CreateReleaseResponse,
  RawDelta,
  Release,
  ReleaseDetail,
  ShadowAcceptRequest,
  ShadowAcceptResponse,
  ShadowConflictResponse,
  ShadowDiffResponse,
  ShadowFileDiffResponse,
  ShadowRejectRequest,
  ShadowRejectResponse,
  SpecSnapshot,
} from '../../shared/entities.js';
import type { UnreleasedDeltaTotal } from '../../shared/unreleased-counter.js';
import { handle, apiFetch } from './api-core.js';

export interface RestoreEntityResponse {
  type: string;
  slug: string;
  op: 'created' | 'updated' | 'deleted' | 'noop';
  warnings?: string[];
}

export interface RestorePageResponse {
  path: string;
  op: 'created' | 'updated' | 'deleted' | 'noop';
  warnings?: string[];
}

export interface RestoreSpecResponse {
  releaseId: number;
  entityResults: RestoreEntityResponse[];
  pageResults: RestorePageResponse[];
}

export const releasesApi = {
  async list(): Promise<Release[]> {
    const data = await handle<{ releases: Release[] }>(await apiFetch('/api/releases'));
    return data.releases;
  },
  /**
   * 2.1.45 (M17 zbc9jdnr) — the LIGHT delta map (`view=operation&summaryOnly=true`)
   * between two releases, or a release and `current`. Only `total` is typed: it
   * is what the unreleased counter reads (`unreleasedCountOf`).
   */
  async diffSummary(from: string, to: string): Promise<{ total?: UnreleasedDeltaTotal }> {
    const data = await handle<{ data: { total?: UnreleasedDeltaTotal } }>(
      await apiFetch(
        `/api/releases/${encodeURIComponent(from)}/diff/${encodeURIComponent(to)}?view=operation&summaryOnly=true`,
      ),
    );
    return data.data;
  },
  /**
   * 2.1.139 (dto `release-create-request`): `acknowledgedRunId` — a human's
   * consent to the running run the window's prompt named; absent without the
   * prompt (`JSON.stringify` drops an `undefined` field).
   */
  async create(input: CreateReleaseRequest): Promise<CreateReleaseResponse> {
    return handle<CreateReleaseResponse>(
      await apiFetch('/api/releases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
  },
  /**
   * 2.1.11: every release route is addressed by NAME, percent-encoded in one segment.
   * 2.1.125: an update edits only the name and the description and answers with
   * the release itself — no git sync, no pull.
   */
  async update(name: string, input: { name?: string; description?: string }): Promise<ReleaseDetail> {
    return handle<ReleaseDetail>(
      await apiFetch(`/api/releases/${encodeURIComponent(name)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
  },
  async get(name: string): Promise<ReleaseDetail> {
    return handle<ReleaseDetail>(
      await apiFetch(`/api/releases/${encodeURIComponent(name)}`),
    );
  },
  async snapshot(name: string): Promise<SpecSnapshot> {
    return handle<SpecSnapshot>(
      await apiFetch(`/api/releases/${encodeURIComponent(name)}/snapshot`),
    );
  },
  async diff(from: string | null, to: string): Promise<RawDelta> {
    const fromSegment = from === null ? 'initial' : encodeURIComponent(from);
    return handle<RawDelta>(
      await apiFetch(
        `/api/releases/${fromSegment}/diff/${encodeURIComponent(to)}`,
      ),
    );
  },
  /**
   * 2.1.46 (M17, endpoint `get-api-shadow-diff`) — what accepting the shadow
   * `ref` would change in the projects of the repository. The id may contain
   * `/`, so it travels percent-encoded in the query, never in a path segment.
   * 2.1.121 (M56 `2obw0p2u`, `22u3o5bx`): the route lies outside the project
   * prefix (plain `fetch`) and names the repository by `repoRoot`, last in
   * the query.
   */
  async shadowDiff(repoRoot: string, ref: string): Promise<ShadowDiffResponse> {
    return handle<ShadowDiffResponse>(
      await fetch(`/api/shadow-diff?ref=${encodeURIComponent(ref)}&repoRoot=${encodeURIComponent(repoRoot)}`),
    );
  },
  /**
   * 2.1.98 (M56, endpoint `get-api-shadow-conflict`) — the conflict preview of
   * one file of the shadow `ref`'s conflict list. The id, the path and the
   * repository root may contain `/`, so all travel percent-encoded in the query.
   */
  async shadowConflict(repoRoot: string, ref: string, path: string): Promise<ShadowConflictResponse> {
    return handle<ShadowConflictResponse>(
      await fetch(
        `/api/shadow-conflict?ref=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}&repoRoot=${encodeURIComponent(repoRoot)}`,
      ),
    );
  },
  /**
   * 2.1.106 (M56, endpoint `get-api-shadow-file-diff`) — the preview of one
   * file of the shadow `ref`'s `outsideProjectFiles` or `planFiles` — 2.1.139:
   * or of `projects[].files` of a code group (the answer's `left` names the
   * left side: `head` in `merge` mode). The id, the path and the repository
   * root may contain `/`, so all travel percent-encoded in the query.
   */
  async shadowFileDiff(repoRoot: string, ref: string, path: string): Promise<ShadowFileDiffResponse> {
    return handle<ShadowFileDiffResponse>(
      await fetch(
        `/api/shadow-file-diff?ref=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}&repoRoot=${encodeURIComponent(repoRoot)}`,
      ),
    );
  },
  /**
   * 2.1.47 (M17, endpoint `post-api-shadow-accept`) — accept a shadow. The
   * repository root and the shadow id travel in the body (both may contain
   * `/`). 2.1.121 (M56 `aae2vgem`, dto `shadow-accept-response`): the route
   * lies outside the project prefix (plain `fetch`, as the shadow list); the
   * answer is the releases per project, the one merge commit's `gitSync` and
   * the one push's `gitPush`.
   */
  async acceptShadow(input: ShadowAcceptRequest): Promise<ShadowAcceptResponse> {
    return handle<ShadowAcceptResponse>(
      await fetch('/api/shadow-accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
  },
  /**
   * 2.1.97 (M56, endpoint `post-api-shadow-reject`) — reject a shadow together
   * with the ancestors of its chain (the preview's `rejectSet`). The shadow id
   * travels in the body (it may contain `/`); a `200` answer is the outcome of
   * the ref deletion, a refusal the API error envelope (`ApiError`).
   * 2.1.121 (M56 `2obw0p2u`): outside the project prefix (plain `fetch`); the
   * body names the repository by `repoRoot`.
   */
  async rejectShadow(input: ShadowRejectRequest): Promise<ShadowRejectResponse> {
    return handle<ShadowRejectResponse>(
      await fetch('/api/shadow-reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
  },
  async restoreEntity(
    releaseName: string,
    target: { type: string; slug: string },
  ): Promise<RestoreEntityResponse> {
    return handle<RestoreEntityResponse>(
      await apiFetch(`/api/releases/${encodeURIComponent(releaseName)}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'entity', target }),
      }),
    );
  },
  async restorePage(
    releaseName: string,
    target: { path: string },
  ): Promise<RestorePageResponse> {
    return handle<RestorePageResponse>(
      await apiFetch(`/api/releases/${encodeURIComponent(releaseName)}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'page', target }),
      }),
    );
  },
  async restoreSpec(releaseName: string): Promise<RestoreSpecResponse> {
    return handle<RestoreSpecResponse>(
      await apiFetch(`/api/releases/${encodeURIComponent(releaseName)}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'spec' }),
      }),
    );
  },
};
