import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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

const keys = {
  list: (opts: { search?: string; applied?: boolean } | undefined) => ['plans-list', opts ?? {}] as const,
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

/** 0.1.127: plan listing moved to the generic M36 family (`GET /api/plans` is gone). */
export function usePlans(opts: { search?: string; applied?: boolean } = {}) {
  return useQuery({
    queryKey: keys.list(opts),
    queryFn: () => fetchPlanList(opts),
  });
}

/**
 * The `/plans` page's list: the generic artifact-family list
 * `GET /api/artifacts/plan` (M10 `m10api00`), arranged for the page by
 * {@link orderPlansForPage}.
 */
export async function fetchPlanList(opts: { search?: string; applied?: boolean } = {}): Promise<PlanListEntry[]> {
  const params = new URLSearchParams();
  if (opts.search) params.set('search', opts.search);
  // Omitting the parameter means "all" — there is no `any`/`all` literal.
  if (opts.applied !== undefined) params.set('applied', String(opts.applied));
  const qs = params.toString();
  const url = qs ? `/api/artifacts/plan?${qs}` : `/api/artifacts/plan`;
  const body = await fetchJson<Envelope<ArtifactListItem[]>>(url);
  return orderPlansForPage(
    body.data.map((item) => ({
      path: item.path,
      title: typeof item.frontmatter.title === 'string' ? item.frontmatter.title : null,
      updatedAt: item.updatedAt,
      applied: item.frontmatter.applied === true,
    })),
  );
}

/**
 * 2.1.27 (M10 `m10api00`) — the list behind `/plans` comes from the generic
 * `GET /api/artifacts/plan`, which answers in the `list_plans` order
 * (`created_at` ascending, ties by `path`). The page opens with the most
 * recently changed plan first (`ac-planservice-listplans-search-limit`), so the
 * page arranges the rows itself: `updatedAt` descending, a row with no date
 * last, the server's order kept between equal dates (stable sort).
 * ASSUMPTION:dev-2701 — the page order is a UI concern over the list_plans order.
 */
export function orderPlansForPage(rows: PlanListEntry[]): PlanListEntry[] {
  return [...rows].sort((a, b) => {
    if (a.updatedAt === b.updatedAt) return 0;
    if (a.updatedAt === null) return 1;
    if (b.updatedAt === null) return -1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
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
        qc.invalidateQueries({ queryKey: ['plans-list'] });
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
      qc.invalidateQueries({ queryKey: ['plans-list'] });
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
      qc.invalidateQueries({ queryKey: ['plans-list'] });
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
      qc.invalidateQueries({ queryKey: ['plans-list'] });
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
