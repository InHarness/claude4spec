/**
 * M21 briefs REST client. M36: list/detail/content/frontmatter/threads now go
 * through the generic `/api/artifacts/brief/*` family (see `routes/artifacts.ts`)
 * — only brief CREATION stays at `POST /api/briefs` (M21's own consumer slice,
 * per the brief's carve-out). All endpoints return `{ data: T }` — handle()
 * unwraps the envelope.
 *
 * Path encoding: each brief path is a splat (`/api/artifacts/brief/<path>`),
 * encodeURIComponent per segment so `/` separators survive nested folders but
 * special chars in filenames are escaped.
 */

import type {
  ArtifactContentUpdateRequest,
  ArtifactFrontmatterUpdateRequest,
  ArtifactListItem,
  ArtifactResponse,
  ArtifactThreadCreateRequest,
  ArtifactWriteResponse,
  BriefCreateRequest,
  BriefResponse,
} from '../../shared/entities.js';
import { handle, apiFetch } from './api-core.js';
import { encodeArtifactPath } from './artifact-path.js';

type Envelope<T> = { data: T };

/** Splat-safe path encoding — preserves `/` separators, escapes special chars per segment. */
const encodeBriefPath = encodeArtifactPath;

/**
 * Reconstructed list-item view — field-compatible with the old (removed)
 * `BriefListItem` DTO, so `BriefsList.tsx`/`ReleasesList.tsx` need no further
 * changes beyond importing this type from here instead of `shared/entities.js`.
 * `threadCount` is dropped (not rendered by either consumer) — the generic
 * `ArtifactListItem` has no equivalent field.
 */
export interface BriefListItemView {
  path: string;
  /** `null` = window open at the start. */
  fromRelease: string | null;
  toRelease: string | null;
  implemented: boolean;
  generatedAt: string;
  lastModifiedAt: string | null;
}

export interface BriefDetailResponse extends ArtifactResponse {
}

/**
 * Typed view of `ArtifactResponse.frontmatter` for briefs — cast at call sites
 * that need concrete field access (was `BriefFrontmatter` before M36 narrowed
 * the generic detail DTO's `frontmatter` to `Record<string, unknown>`).
 */
export interface BriefFrontmatterView {
  type: 'brief';
  from_release: string | null;
  to_release: string | null;
  generated_at: string;
  implemented?: boolean;
  roots?: string[];
  [key: string]: unknown;
}

/** Exported (2.1.93) for the M64 Spec briefs view, which reads the same list from a spec project. */
export function toBriefListItemView(item: ArtifactListItem): BriefListItemView {
  const fm = item.frontmatter as {
    from_release?: string | null;
    to_release?: string | null;
    implemented?: boolean;
    generated_at?: string;
  };
  return {
    path: item.path,
    fromRelease: typeof fm.from_release === 'string' ? fm.from_release : null,
    toRelease: typeof fm.to_release === 'string' ? fm.to_release : null,
    implemented: fm.implemented === true,
    generatedAt: String(fm.generated_at ?? ''),
    lastModifiedAt: item.updatedAt,
  };
}

export const briefsApi = {
  async list(opts: { implemented?: boolean } = {}): Promise<BriefListItemView[]> {
    const url = opts.implemented === undefined
      ? '/api/artifacts/brief'
      : `/api/artifacts/brief?implemented=${opts.implemented ? 'true' : 'false'}`;
    const env = await handle<Envelope<ArtifactListItem[]>>(await apiFetch(url));
    return env.data.map(toBriefListItemView);
  },

  async create(input: BriefCreateRequest): Promise<BriefResponse> {
    const env = await handle<Envelope<BriefResponse>>(
      await apiFetch('/api/briefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
    return env.data;
  },

  /**
   * 2.1.48 (M36 `r2nekhf5`) — the detail route's DEFAULT projection: the whole
   * file, never budgeted, windowed or `truncated`. The editor saves by full
   * replacement with the whole file's `expectedHash`, so a cut read would let
   * autosave overwrite the brief with its own fragment. Never `view=operation`.
   */
  async get(briefPath: string): Promise<BriefDetailResponse> {
    const env = await handle<Envelope<BriefDetailResponse>>(
      await apiFetch(`/api/artifacts/brief/${encodeBriefPath(briefPath)}`),
    );
    return env.data;
  },

  async updateContent(
    briefPath: string,
    input: { content: string; expectedHash: string },
  ): Promise<ArtifactWriteResponse> {
    const body: ArtifactContentUpdateRequest = input;
    const env = await handle<Envelope<ArtifactWriteResponse>>(
      await apiFetch(`/api/artifacts/brief/${encodeBriefPath(briefPath)}/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return env.data;
  },

  async updateFrontmatter(
    briefPath: string,
    frontmatter: Record<string, unknown>,
  ): Promise<ArtifactWriteResponse> {
    const body: ArtifactFrontmatterUpdateRequest = { frontmatter };
    const env = await handle<Envelope<ArtifactWriteResponse>>(
      await apiFetch(`/api/artifacts/brief/${encodeBriefPath(briefPath)}/frontmatter`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return env.data;
  },

  async createThread(briefPath: string, name?: string): Promise<{ threadId: string }> {
    const body: ArtifactThreadCreateRequest = name ? { name } : {};
    const env = await handle<Envelope<{ threadId: string }>>(
      await apiFetch(`/api/artifacts/brief/${encodeBriefPath(briefPath)}/threads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    return env.data;
  },
};

export { encodeBriefPath };
