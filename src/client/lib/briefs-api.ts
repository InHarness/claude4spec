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
  BriefOrigin,
  BriefResponse,
} from '../../shared/entities.js';
import { handle, apiFetch } from './api-core.js';
import { encodeArtifactPath } from './artifact-path.js';

type Envelope<T> = { data: T };

/** Splat-safe path encoding — preserves `/` separators, escapes special chars per segment. */
const encodeBriefPath = encodeArtifactPath;

/**
 * Reconstructed list-item view of a brief, read off the generic
 * `ArtifactListItem`. 2.1.121 (M21 `evyvs198`): the window is the optional
 * `origin` — `null` = a brief from a conversation; `from_release` /
 * `to_release` are no longer read.
 */
export interface BriefListItemView {
  path: string;
  /** `null` = a brief from a conversation (no `origin` in the frontmatter). */
  origin: BriefOrigin | null;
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
 * 2.1.121 (M21 `m21fmtct`): `type`, optional `origin`, `generated_at` are
 * immutable; `implemented` is the only mutable field.
 */
export interface BriefFrontmatterView {
  type: 'brief';
  origin?: BriefOrigin;
  generated_at: string;
  implemented?: boolean;
  [key: string]: unknown;
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/**
 * The `origin` of a brief's frontmatter (M21 `evyvs198`, the client twin of
 * `core/briefs/origin.ts`): `{ spec, from, to, roots? }`, `from: null` = from
 * the beginning of the specification. `null` for a brief from a conversation —
 * no `origin` key — and for a malformed one, which the server keeps off the list.
 */
export function briefOriginOf(frontmatter: Record<string, unknown> | null | undefined): BriefOrigin | null {
  const raw = frontmatter?.origin;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!nonEmpty(o.spec) || !nonEmpty(o.to)) return null;
  const roots = Array.isArray(o.roots) ? o.roots.filter((r): r is string => typeof r === 'string') : [];
  return {
    spec: o.spec,
    from: nonEmpty(o.from) ? o.from : null,
    to: o.to,
    ...(roots.length > 0 ? { roots } : {}),
  };
}

export function toBriefListItemView(item: ArtifactListItem): BriefListItemView {
  const fm = item.frontmatter as { implemented?: boolean; generated_at?: string } & Record<string, unknown>;
  return {
    path: item.path,
    origin: briefOriginOf(fm),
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
