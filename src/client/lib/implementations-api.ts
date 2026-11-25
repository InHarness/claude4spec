import { apiFetch, handle, unwrap } from './api-core.js';
import {
  IMPLEMENTATIONS_DIR,
  type ImplementationDetail,
  type ImplementationListRow,
  type ImplementationStartRequest,
  type ImplementationStartResponse,
  type ImplementationsListResponse,
} from '../../shared/implementations.js';
import { CODE_WRITE_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import { encodeArtifactPath } from './artifact-path.js';
import { specProjectUrl } from './code-spec-projects-api.js';

/**
 * 2.1.103 — M65 (Brief Implementation), UI (L5 `4e4yjrq8`): the client of the
 * module's own router `/api/implementations` (project-scoped, through the
 * current project's prefix) and its query keys.
 *
 * `Stan > Zapytania`: `['implementations']` — the list; `['implementation', id]`
 * — the detail. Event map: a `file:changed` under `.claude4spec/implementations/`
 * invalidates `['implementation']` and `['implementations']` (broad prefixes).
 */
export const IMPLEMENTATIONS_QUERY_KEY = ['implementations'] as const;
export const IMPLEMENTATION_DETAIL_PREFIX = ['implementation'] as const;
export function implementationQueryKey(id: string) {
  return ['implementation', id] as const;
}

export const implementationsApi = {
  /** `GET /api/implementations` (`get-api-implementations`): one page — the layer's max window. */
  async list(): Promise<ImplementationsListResponse> {
    return handle<ImplementationsListResponse>(await apiFetch('/api/implementations?limit=200'));
  },
  /** `GET /api/implementations/:id` (`get-api-implementations-id`). */
  async get(id: string): Promise<ImplementationDetail> {
    return unwrap<ImplementationDetail>(await apiFetch(`/api/implementations/${encodeURIComponent(id)}`));
  },
  /**
   * `POST /api/implementations` (`post-api-implementations`): a start, a resume
   * or a resume with an answer. `202` before the loop's first step; a refusal is
   * an `ApiError` carrying the route's code and English message.
   */
  async start(body: ImplementationStartRequest): Promise<ImplementationStartResponse> {
    return unwrap<ImplementationStartResponse>(
      await apiFetch('/api/implementations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  },
};

/**
 * M65 L5 `Stan` — the event map's one entry: a `file:changed` whose path lies
 * under `.claude4spec/implementations/` (the code root's tree, any root id) →
 * the two broad prefixes. Anything else → nothing.
 */
export function implementationInvalidationFor(event: { kind: string; path?: unknown }): ReadonlyArray<readonly string[]> {
  if (event.kind !== 'file:changed' || typeof event.path !== 'string') return [];
  const p = event.path.replace(/\\/g, '/').replace(/^\.\//, '');
  const dir = `${IMPLEMENTATIONS_DIR}/`;
  if (!(p.startsWith(dir) || p.includes(`/${dir}`))) return [];
  return [IMPLEMENTATION_DETAIL_PREFIX, IMPLEMENTATIONS_QUERY_KEY];
}

/**
 * Whether the project has M65's capability `code-write`. Unlike the older
 * capabilities, an absent list is NOT taken as present: without `code-write`
 * the server mounts no `/api/implementations`, so the views and the `Implement`
 * action must not appear on a guess.
 */
export function hasCodeWriteCapability(capabilities: readonly string[] | null | undefined): boolean {
  return !!capabilities && capabilities.includes(CODE_WRITE_CAPABILITY_NAME);
}

/**
 * The implementation of a brief whose state the brief row's badge shows: the
 * rows of that brief (spec project + path); one still in progress wins over a
 * done one, and among equals the last listed.
 */
export function implementationOfBrief(
  rows: readonly ImplementationListRow[] | undefined,
  brief: { projectId: string; path: string },
): ImplementationListRow | null {
  const mine = (rows ?? []).filter((r) => r.brief.projectId === brief.projectId && r.brief.path === brief.path);
  const open = mine.filter((r) => r.state !== 'done');
  return open[open.length - 1] ?? mine[mine.length - 1] ?? null;
}

/**
 * A deviation's patch in its spec project (`patch-page`, url `/patches/$path`):
 * `/p/<id>/` joined with `patches/<path>`, in the form `specBriefUrl` uses for
 * a brief. The implementation page links each deviation there.
 */
export function specPatchUrl(projectId: string, patchPath: string): string {
  return `${specProjectUrl(projectId)}patches/${encodeURIComponent(encodeArtifactPath(patchPath))}`;
}
