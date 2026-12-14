import { useMemo } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiFetch, handle } from '../lib/api-core.js';
import { encodeArtifactPath } from '../lib/artifact-path.js';
import { bodyOf } from '../lib/artifact-frontmatter.js';
import { beginOwnWrite } from '../lib/own-writes.js';
import type { ArtifactWriteResponse, Plan, PlanFrontmatter } from '../../shared/entities.js';
import {
  artifactVersionsKey,
  useArtifactVersions,
  type FileVersionListItem,
} from './useArtifactVersions.js';
import { artifactThreadsKey } from './useArtifactThreads.js';

type Envelope<T> = { data: T };

interface ArtifactListItem {
  path: string;
  frontmatter: Record<string, unknown>;
  hash: string;
  updatedAt: string | null;
}

interface PlanArtifactResponse {
  path: string;
  frontmatter: PlanFrontmatter;
  body: string;
  content: string;
  hash: string;
}

export type { FileVersionListItem };

/** The filters of the `/plans` list (ui-view `plans-list`); `applied` absent means "all". */
export interface PlanListOptions {
  search?: string;
  applied?: boolean;
}

/** Rows per window of the `/plans` list (M10 `m10ui000` „Stan”). */
export const PLANS_PAGE_SIZE = 50;

/**
 * The prefix of every plans list query. `plan:updated`, the plans root's file
 * events and the plan mutations invalidate this prefix: every loaded window of
 * every list refetches (M10 `m10ui000`).
 */
export const PLANS_LIST_PREFIX = ['plans'] as const;

const keys = {
  /**
   * 2.1.167 (M10 `m10ui000`): `['plans', { search, applied, order: "updated" }]`.
   * `limit` / `offset` are the window's parameter, not part of the key.
   */
  list: (opts: PlanListOptions | undefined) =>
    ['plans', { search: opts?.search, applied: opts?.applied, order: 'updated' as const }] as const,
  byThread: (threadId: string) => ['plan', 'by-thread', threadId] as const,
  threads: (planPath: string) => artifactThreadsKey('plan', planPath),
  lastThread: (planPath: string) => ['plan', 'last-thread', planPath] as const,
  detail: (planPath: string) => ['plan', 'detail', planPath] as const,
  versions: (planPath: string) => artifactVersionsKey('plan', planPath),
};

export type PlanDetailResponse = PlanArtifactResponse;

export interface PlanListEntry {
  path: string;
  title: string | null;
  updatedAt: string | null;
  /** 0.2.14: "applied to the specification". Missing frontmatter key = `false`. */
  applied: boolean;
}

/** Throws `ApiError` (status + code) so callers can tell a 409 conflict or a
 *  404 dangling plan from any other failure. */
async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  return handle<T>(await apiFetch(url, init));
}

/** One offset window of the plans list. */
export interface PlanListPage {
  offset: number;
  data: PlanListEntry[];
  /** Rows after the filters, over every window; absent when the route did not send it. */
  total?: number;
}

/**
 * 2.1.167 (M10 `m10ui000` „Stan”, ui-view `plans-list`) — the `/plans` list:
 * an infinite query of offset windows of {@link PLANS_PAGE_SIZE} rows, in the
 * route's `order=updated` (the last change first — the server orders, the
 * page does not re-sort). A further window is needed while
 * `offset + data.length < total`. A change of `search` or `applied` is another
 * key, so the list loads again from the first window.
 *
 * After a refetch of the loaded windows a plan changed meanwhile may stand in
 * two of them (it moved to the top); {@link plansOfPages} keeps it once, by `path`.
 */
export function usePlans(opts: PlanListOptions = {}, options: { enabled?: boolean } = {}) {
  const query = useInfiniteQuery({
    queryKey: keys.list(opts),
    initialPageParam: 0,
    enabled: options.enabled ?? true,
    queryFn: ({ pageParam }) => fetchPlanListPage(opts, pageParam),
    getNextPageParam: nextPlansOffset,
  });
  const plans = useMemo(() => plansOfPages(query.data?.pages), [query.data]);
  const total = query.data?.pages[0]?.total;
  return { ...query, plans, total };
}

/** The offset of the next window, or `undefined` when the last one is loaded. */
export function nextPlansOffset(lastPage: PlanListPage): number | undefined {
  const loaded = lastPage.offset + lastPage.data.length;
  if (lastPage.total === undefined) {
    return lastPage.data.length < PLANS_PAGE_SIZE ? undefined : loaded;
  }
  return loaded < lastPage.total ? loaded : undefined;
}

/** The rows of the loaded windows in order, each `path` once (its first occurrence). */
export function plansOfPages(pages: readonly PlanListPage[] | undefined): PlanListEntry[] {
  if (!pages) return [];
  const seen = new Set<string>();
  const rows: PlanListEntry[] = [];
  for (const page of pages) {
    for (const row of page.data) {
      if (seen.has(row.path)) continue;
      seen.add(row.path);
      rows.push(row);
    }
  }
  return rows;
}

/**
 * One window of the `/plans` list: the generic artifact-family list
 * `GET /api/artifacts/plan` (M10 `m10api00`) with `order=updated`, the filters
 * and the window as query parameters.
 */
export async function fetchPlanListPage(opts: PlanListOptions = {}, offset = 0): Promise<PlanListPage> {
  const params = new URLSearchParams();
  if (opts.search) params.set('search', opts.search);
  // Omitting the parameter means "all" — there is no `any`/`all` literal.
  if (opts.applied !== undefined) params.set('applied', String(opts.applied));
  params.set('order', 'updated');
  params.set('limit', String(PLANS_PAGE_SIZE));
  params.set('offset', String(offset));
  const body = await fetchJson<{ data: ArtifactListItem[]; total?: number }>(
    `/api/artifacts/plan?${params.toString()}`,
  );
  return {
    offset,
    data: body.data.map((item) => ({
      path: item.path,
      title: typeof item.frontmatter.title === 'string' ? item.frontmatter.title : null,
      updatedAt: item.updatedAt,
      applied: item.frontmatter.applied === true,
    })),
    ...(typeof body.total === 'number' ? { total: body.total } : {}),
  };
}

/** 0.1.127: identity is now the file path (slug), not a numeric id — mirrors briefs/patches. */
export function usePlan(planPath: string | null) {
  return useQuery({
    queryKey: planPath === null ? ['plan', 'detail', 'none'] : keys.detail(planPath),
    queryFn: async () => {
      const body = await fetchJson<Envelope<PlanDetailResponse>>(
        `/api/artifacts/plan/${encodeArtifactPath(planPath!)}`,
      );
      return body.data;
    },
    enabled: planPath !== null,
    // 2.1.100: a missing plan (404) is a state of the page, not a flake — no retry.
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });
}

/**
 * 0.1.139: `usePlanThreads` (bespoke `GET /api/plans/:slug/threads`) is GONE —
 * use `useArtifactThreads('plan', planPath)`. What survives is this single-row
 * shortcut, which the threads panel's "Open last thread" button needs and the
 * generic listing does not cover (it answers "the freshest one" without
 * fetching a page of rows).
 */
export function usePlanLastThread(planPath: string | null) {
  return useQuery({
    queryKey: planPath === null ? ['plan', 'last-thread', 'none'] : keys.lastThread(planPath),
    queryFn: async () => {
      const body = await fetchJson<Envelope<{ threadId: string | null }>>(
        `/api/plans/${encodeArtifactPath(planPath!)}/last-thread`,
      );
      return body.data.threadId;
    },
    enabled: planPath !== null,
  });
}

export function usePlanByThread(threadId: string | null) {
  return useQuery({
    queryKey:
      threadId === null ? ['plan', 'by-thread', 'none'] : keys.byThread(threadId),
    queryFn: async () => {
      const body = await fetchJson<Envelope<Plan | null>>(
        `/api/plans/by-thread/${threadId}`,
      );
      return body.data;
    },
    enabled: threadId !== null,
  });
}

/**
 * 0.1.127: version history moved to the generic M36 family + `file_version` — no
 * more per-action metadata (see brief 0-1-126-to-0-1-127 drift notes).
 * 0.1.139: the fetch itself is `useArtifactVersions`, shared with
 * `<FileVersionHistory />`; this wrapper only keeps the `{ versions, total }`
 * shape `PlanPage` reads.
 */
export function usePlanVersions(planPath: string | null) {
  const q = useArtifactVersions('plan', planPath);
  // Memoized on the query's own data identity: returning a fresh object each
  // render would re-fire PlanPage's `versionsData` effect on every unrelated
  // re-render, and that effect can clear an in-progress edit.
  const data = useMemo(
    () => (q.data ? { versions: q.data, total: q.data.length } : undefined),
    [q.data],
  );
  return { ...q, data };
}

/**
 * 0.1.127: full-content save now goes through the generic
 * `PUT /api/artifacts/plan/:path/content` — optimistic concurrency via
 * `expectedHash` (409 on conflict), same contract as briefs/patches. The old
 * `PUT /api/plans/:planId` (no hash required, always won) is gone.
 *
 * 2.1.48 (M10, M36 `r2nekhf5`): the detail read is the WHOLE plan file (the
 * route's default projection), so a save does not refetch it just to learn the
 * new hash: the client holds the content it sent and the PUT answers hash +
 * frontmatter — the detail cache is written from those. `PlanService.updateContent`
 * always broadcasts `plan:updated` (`threadId: null`) for this write: its own
 * echo, absorbed by the watcher instead of re-downloading the file — also when
 * it lands after the PUT answered (`lateEcho`, see `lib/own-writes.ts`).
 * This mutation is the single owner of the keys an own Save moves (detail
 * written, versions / plans list / by-thread invalidated once): the absorbed
 * echo queues none of them, so nothing is fetched twice. A content save
 * changes no thread, so the thread listings are left alone.
 */
export function useSavePlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { planPath: string; content: string; expectedHash: string }) => {
      const body = await fetchJson<Envelope<ArtifactWriteResponse>>(
        `/api/artifacts/plan/${encodeArtifactPath(input.planPath)}/content`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: input.content, expectedHash: input.expectedHash }),
        },
      );
      return body.data;
    },
    onMutate: (input) => beginOwnWrite('plans', input.planPath, { lateEcho: true }),
    onError: (_err, input, own) => {
      // An event absorbed meanwhile may have been the foreign write that made
      // this save fail — refetch exactly what the watcher skipped for it.
      if (own?.failed()) {
        qc.invalidateQueries({ queryKey: keys.detail(input.planPath) });
        qc.invalidateQueries({ queryKey: keys.versions(input.planPath) });
        qc.invalidateQueries({ queryKey: PLANS_LIST_PREFIX });
        qc.invalidateQueries({ queryKey: ['threads'] });
      }
    },
    onSuccess: (written, input, own) => {
      own?.succeeded();
      qc.setQueryData<PlanDetailResponse>(keys.detail(input.planPath), (prev) =>
        prev
          ? {
              ...prev,
              content: input.content,
              body: bodyOf(input.content),
              hash: written.hash,
              frontmatter: written.frontmatter as PlanFrontmatter,
            }
          : prev,
      );
      qc.invalidateQueries({ queryKey: keys.versions(input.planPath) });
      qc.invalidateQueries({ queryKey: ['plan', 'by-thread'] });
      qc.invalidateQueries({ queryKey: PLANS_LIST_PREFIX });
    },
  });
}

export function useUpdatePlanTitle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { planPath: string; title: string }) => {
      const body = await fetchJson<Envelope<ArtifactWriteResponse>>(
        `/api/artifacts/plan/${encodeArtifactPath(input.planPath)}/frontmatter`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ frontmatter: { title: input.title } }),
        },
      );
      return body.data;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: keys.detail(data.path) });
      qc.invalidateQueries({ queryKey: PLANS_LIST_PREFIX });
    },
  });
}

/**
 * 0.2.14 — the plan's `applied` flag from the UI side. The agent sets it to
 * `true` through `mark_plan_applied`, and (2.1.113) so does the loop of the
 * workflow `plan-execution` on its input plan; THIS is the only path that can
 * set it back to `false`, which is why the toggle lives in the plan header.
 *
 * Deliberately does not invalidate `keys.versions`: a frontmatter-only write on
 * a plan records no `file_version` row, so history and `currentVersion` are
 * unchanged by it. (Same now goes for `useUpdatePlanTitle` above — before
 * 0.2.14 a rename did capture a version.)
 */
export function useSetPlanApplied() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { planPath: string; applied: boolean }) => {
      const body = await fetchJson<Envelope<ArtifactWriteResponse>>(
        `/api/artifacts/plan/${encodeArtifactPath(input.planPath)}/frontmatter`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ frontmatter: { applied: input.applied } }),
        },
      );
      return body.data;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: keys.detail(data.path) });
      qc.invalidateQueries({ queryKey: PLANS_LIST_PREFIX });
    },
  });
}

/**
 * 0.1.138: the single "run a plan" path. `useExecutePlan` (POST
 * /api/plans/:slug/execute, modes new-session/continue) is gone — the execution
 * prompt is now a client-side composer draft, see PlanPage's footer.
 */
export function useCreateThreadFromPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { planPath: string }) => {
      const body = await fetchJson<Envelope<{ threadId: string }>>(
        `/api/plans/${encodeArtifactPath(input.planPath)}/create-thread`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        },
      );
      return body.data;
    },
    // 2.1.48: attaching a thread writes nothing into the plan file, so the
    // whole-file detail and the plans list (path, title, date, applied) stay
    // as they are — only the thread listings move.
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: keys.threads(vars.planPath) });
      qc.invalidateQueries({ queryKey: keys.lastThread(vars.planPath) });
      qc.invalidateQueries({ queryKey: ['threads'] });
    },
  });
}
