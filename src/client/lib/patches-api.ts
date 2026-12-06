/**
 * M23 patches REST client. M36: all endpoints now go through the generic
 * `/api/artifacts/patch/*` family (see `routes/artifacts.ts`). Creation is
 * the slice-specific `POST /api/patches` (the `rest` rendering of
 * `create_patch`, which `c4s create-patch` wraps), not part of this client.
 * All endpoints return `{ data: T }` — handle() unwraps the envelope.
 *
 * Path encoding mirrors briefs: each patch path is a splat
 * (`/api/artifacts/patch/<path>`), encodeURIComponent per segment so `/`
 * separators survive but special chars in filenames are escaped.
 */

import type {
  ArtifactContentUpdateRequest,
  ArtifactFrontmatterUpdateRequest,
  ArtifactListItem,
  ArtifactResponse,
  ArtifactThreadCreateRequest,
  ArtifactWriteResponse,
  PatchKind,
} from '../../shared/entities.js';
import { handle, apiFetch } from './api-core.js';
import { encodeArtifactPath, stem } from './artifact-path.js';

type Envelope<T> = { data: T };

/** Splat-safe path encoding — preserves `/` separators, escapes special chars per segment. */
const encodePatchPath = encodeArtifactPath;

/**
 * List-item view of a patch, built from the generic `ArtifactListItem`.
 *
 * 2.1.121 (M23 `m23rel01`, `m23ui01`): `releaseRef` is the RAW
 * `frontmatter.release` value — the NAME of the release the patch is pinned
 * to. Whether that release is known is decided by the screen that joins
 * patches to releases (`ReleasesList.tsx`, by name), against the project's
 * release list; absent or naming no release ⇒ "Release unknown". A legacy
 * `brief` field is ignored: there is no relation patch↔brief any more.
 */
export interface PatchListItemView {
  path: string;
  /** `frontmatter.title`, else the file-name stem (a list item carries no body to take an H1 from). */
  title: string;
  releaseRef: string | undefined;
  patchKind: PatchKind;
  /** 0.2.14: replaced `status: awaiting | completed`. Absent frontmatter key = `false`. */
  applied: boolean;
  createdAt: string;
  createdBy: string;
  lastModified: string;
}

export interface PatchArtifactView extends ArtifactResponse {
  /** Client-derived: body's first `# heading`, else `frontmatter.title`, else
   *  the filename stem — mirrors the server's old (removed) title derivation,
   *  now done here since the generic `ArtifactResponse` carries no `title`. */
  title: string;
}

/** Only the detail GET returns `threads` (the old detail route merged them in). */
export interface PatchDetailResponse extends PatchArtifactView {
}

const VALID_PATCH_KINDS: ReadonlySet<string> = new Set(['drift', 'missing', 'incorrect', 'clarification']);

function deriveTitle(path: string, frontmatter: Record<string, unknown>, body: string): string {
  const h1 = body.match(/^#\s+(.+)$/m);
  if (h1 && h1[1]) return h1[1].trim();
  if (typeof frontmatter.title === 'string' && frontmatter.title.length > 0) return frontmatter.title;
  return stem(path);
}

function toPatchListItemView(item: ArtifactListItem): PatchListItemView {
  const fm = item.frontmatter as {
    title?: unknown;
    release?: unknown;
    patch_kind?: unknown;
    applied?: unknown;
    created_at?: unknown;
    created_by?: unknown;
  };
  const createdAt = fm.created_at instanceof Date ? fm.created_at.toISOString() : String(fm.created_at ?? '');
  return {
    path: item.path,
    title: typeof fm.title === 'string' && fm.title.length > 0 ? fm.title : stem(item.path),
    releaseRef: typeof fm.release === 'string' && fm.release.length > 0 ? fm.release : undefined,
    patchKind: VALID_PATCH_KINDS.has(String(fm.patch_kind)) ? (fm.patch_kind as PatchKind) : 'clarification',
    applied: fm.applied === true,
    createdAt,
    createdBy: String(fm.created_by ?? ''),
    lastModified: item.updatedAt ?? createdAt,
  };
}

export function toPatchArtifactView(data: ArtifactResponse): PatchArtifactView {
  return { ...data, title: deriveTitle(data.path, data.frontmatter, data.body) };
}

export const patchesApi = {
  async list(opts: { release?: string; applied?: boolean } = {}): Promise<PatchListItemView[]> {
    const qs = new URLSearchParams();
    // 2.1.121 (M23 `m23akc01`): `?release=` replaces `?brief=`.
    if (opts.release !== undefined) qs.set('release', opts.release);
    if (opts.applied !== undefined) qs.set('applied', String(opts.applied));
    const url = qs.toString() ? `/api/artifacts/patch?${qs.toString()}` : '/api/artifacts/patch';
    const env = await handle<Envelope<ArtifactListItem[]>>(await apiFetch(url));
    return env.data.map(toPatchListItemView);
  },

  /**
   * 2.1.48 (M36 `r2nekhf5`) — the detail route's DEFAULT projection: the whole
   * file, never budgeted, windowed or `truncated`. The editor saves by full
   * replacement with the whole file's `expectedHash`, so a cut read would let
   * autosave overwrite the patch with its own fragment. Never `view=operation`.
   */
  async get(patchPath: string): Promise<PatchDetailResponse> {
    const env = await handle<Envelope<ArtifactResponse>>(
      await apiFetch(`/api/artifacts/patch/${encodePatchPath(patchPath)}`),
    );
    return toPatchArtifactView(env.data);
  },

  async updateContent(
    patchPath: string,
    input: { content: string; expectedHash: string },
  ): Promise<ArtifactWriteResponse> {
    const body: ArtifactContentUpdateRequest = input;
    const env = await handle<Envelope<ArtifactWriteResponse>>(
      await apiFetch(`/api/artifacts/patch/${encodePatchPath(patchPath)}/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    // Echo-free (0.2.86): a write answers `{ path, frontmatter, hash }` — no
    // body to derive a title from, and callers only refetch on success.
    return env.data;
  },

  async updateFrontmatter(
    patchPath: string,
    frontmatter: Record<string, unknown>,
  ): Promise<ArtifactWriteResponse> {
    const body: ArtifactFrontmatterUpdateRequest = { frontmatter };
    const env = await handle<Envelope<ArtifactWriteResponse>>(
      await apiFetch(`/api/artifacts/patch/${encodePatchPath(patchPath)}/frontmatter`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    // Echo-free (0.2.86): a write answers `{ path, frontmatter, hash }` — no
    // body to derive a title from, and callers only refetch on success.
    return env.data;
  },

  async createThread(patchPath: string, name?: string): Promise<{ threadId: string }> {
    const body: ArtifactThreadCreateRequest = name ? { name } : {};
    const env = await handle<Envelope<{ threadId: string }>>(
      await apiFetch(`/api/artifacts/patch/${encodePatchPath(patchPath)}/threads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return env.data;
  },
};

export { encodePatchPath };
