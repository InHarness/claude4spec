import { apiFetch, handle, unwrap } from './api-core.js';
import {
  IMPLEMENTATIONS_KIND,
  type ImplementationDetail,
  type ImplementationListRow,
  type ImplementationRunRow,
  type ImplementationStartRequest,
  type ImplementationStartResponse,
  type ImplementationsListResponse,
} from '../../shared/implementations.js';
import { CODE_WRITE_CAPABILITY_NAME, codeRootsFor } from '../../shared/root-kinds.js';
import { rootKindOf } from './root-kind.js';
import { encodeArtifactPath } from './artifact-path.js';
import { specProjectUrl } from './code-spec-projects-api.js';

/**
 * 2.1.103 — M65 (Brief Implementation), UI (L5 `4e4yjrq8`): the client of the
 * module's own router `/api/implementations` (project-scoped, through the
 * current project's prefix) and its query keys.
 *
 * 2.1.107 (`Stan > Zapytania`): `['implementations', rootId]` — the list;
 * `['implementation', rootId, path]` — the detail, `path` = `<id>.json`, the
 * file's path in the root of the `implementations` kind. Event map: a
 * `file:changed` in a root of kind `implementations` invalidates the prefixes
 * `['implementation']` and `['implementations']`. The module declares no file
 * reaction of its own (L7 `omy0eneq`): the event is the base `file:changed`
 * the L13 implementor mounts on every registry root.
 */

/**
 * The id of the single root of the `implementations` kind — looked up BY KIND
 * among the code roots its capability (`code-write`) registers, never spelled.
 */
export const IMPLEMENTATIONS_ROOT_ID: string = codeRootsFor(new Set([CODE_WRITE_CAPABILITY_NAME])).find(
  (r) => r.kind === IMPLEMENTATIONS_KIND,
)!.id;

/** The prefix of every list query (any root); what the event map invalidates. */
export const IMPLEMENTATIONS_LIST_PREFIX = ['implementations'] as const;
/** The prefix of every detail query (any root, any file); what the event map invalidates. */
export const IMPLEMENTATION_DETAIL_PREFIX = ['implementation'] as const;

export function implementationsListQueryKey(rootId: string = IMPLEMENTATIONS_ROOT_ID) {
  return ['implementations', rootId] as const;
}

/** The list's query key in the project's implementations root. */
export const IMPLEMENTATIONS_QUERY_KEY = implementationsListQueryKey();

/** The path of an implementation's file in its root: `<id>.json` (M65 `7hayx8ii`). */
export function implementationFilePath(id: string): string {
  return `${id}.json`;
}

/** The detail's query key: the root's id and the file's path in that root. */
export function implementationQueryKey(rootId: string, path: string) {
  return ['implementation', rootId, path] as const;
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
 * M65 L5 `Stan` — the event map's one entry: a `file:changed` whose `rootId`
 * is, in the project's registry, a root of kind `implementations` → the two
 * broad prefixes. Matched by the root's KIND, never by its id or by a path
 * prefix. Anything else → nothing.
 */
export function implementationInvalidationFor(event: { kind: string; rootId?: unknown }): ReadonlyArray<readonly string[]> {
  if (event.kind !== 'file:changed' || typeof event.rootId !== 'string') return [];
  if (rootKindOf(event.rootId) !== IMPLEMENTATIONS_KIND) return [];
  return [IMPLEMENTATION_DETAIL_PREFIX, IMPLEMENTATIONS_LIST_PREFIX];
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
 * 2.1.109 (M65 L5 `4e4yjrq8`) — the Run implementing a brief whose state the
 * brief row's Run badge shows: the newest of that brief's Runs (spec project +
 * path) in the list's `runs`, by `createdAt`; `null` when the brief has none.
 */
export function implementationRunOfBrief(
  runs: readonly ImplementationRunRow[] | undefined,
  brief: { projectId: string; path: string },
): ImplementationRunRow | null {
  let newest: ImplementationRunRow | null = null;
  for (const r of runs ?? []) {
    if (r.brief.projectId !== brief.projectId || r.brief.path !== brief.path) continue;
    if (!newest || r.createdAt > newest.createdAt) newest = r;
  }
  return newest;
}

/**
 * A deviation's patch in its spec project (`patch-page`, url `/patches/$path`):
 * `/p/<id>/` joined with `patches/<path>`, in the form `specBriefUrl` uses for
 * a brief. The implementation page links each deviation there.
 */
export function specPatchUrl(projectId: string, patchPath: string): string {
  return `${specProjectUrl(projectId)}patches/${encodeURIComponent(encodeArtifactPath(patchPath))}`;
}
