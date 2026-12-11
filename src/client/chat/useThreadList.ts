import { useCallback, useMemo } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { apiFetch } from '../lib/api-core.js';
import type { ChatThreadMeta, ThreadReadState } from '../../shared/entities.js';
import type { ThreadChange, WsEvent } from '../../shared/types.js';

interface Envelope<T> {
  data: T;
}

/** M53 (`2xghiewo`): the list loads 20 rows first and pulls further pages on scroll. */
export const THREAD_LIST_PAGE_SIZE = 20;

/**
 * M53 (`2xghiewo`) — the TanStack key of the thread list (`GET /api/threads`).
 * Every writer that changes the list invalidates this prefix; the WS watcher
 * does it on each `thread:changed` (M49 `7xmafzkd`).
 */
export const THREAD_LIST_KEY = ['threads'] as const;

/**
 * M49 (`7xmafzkd`), M53 (`2xghiewo` „Odświeżenie na żywo”): the keys a WS event
 * invalidates for the thread list — `['threads']` on every `thread:changed`,
 * whatever its `change`, nothing for any other event.
 */
export function threadListInvalidationFor(event: WsEvent): ReadonlyArray<readonly unknown[]> {
  return event.kind === 'thread:changed' ? [THREAD_LIST_KEY] : [];
}

/**
 * M53 (`2xghiewo` „Przeczytanie”): the window event the WS watcher re-dispatches
 * for every `thread:changed`, so the overlay can mark the thread it shows read
 * when that thread's turn settles. Detail: `{ threadId, change }`.
 */
export const THREAD_CHANGED_EVENT = 'c4s:thread-changed';

export interface ThreadChangedDetail {
  threadId: string;
  change: ThreadChange;
}

/** Re-dispatch a `thread:changed` WS event as {@link THREAD_CHANGED_EVENT}; any other event is ignored. */
export function announceThreadChanged(event: WsEvent): void {
  if (event.kind !== 'thread:changed') return;
  window.dispatchEvent(
    new CustomEvent<ThreadChangedDetail>(THREAD_CHANGED_EVENT, { detail: { threadId: event.threadId, change: event.change } }),
  );
}

/** Rows of every loaded page, in page order, each thread once (first occurrence wins). */
export function flattenThreadPages(pages: ReadonlyArray<ReadonlyArray<ChatThreadMeta>>): ChatThreadMeta[] {
  const seen = new Set<string>();
  const rows: ChatThreadMeta[] = [];
  for (const page of pages) {
    for (const t of page) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      rows.push(t);
    }
  }
  return rows;
}

/**
 * Offset of the next page, or `undefined` once the last page came back short.
 * The offset counts raw rows of the loaded pages (not the deduped list): a row
 * shifted onto the next page by a newer thread is skipped by the dedupe, not
 * re-fetched forever.
 */
export function nextThreadPageOffset(
  lastPage: ReadonlyArray<ChatThreadMeta>,
  allPages: ReadonlyArray<ReadonlyArray<ChatThreadMeta>>,
): number | undefined {
  if (lastPage.length < THREAD_LIST_PAGE_SIZE) return undefined;
  return allPages.reduce((n, p) => n + p.length, 0);
}

export function useThreadList(serverUrl = '') {
  const qc = useQueryClient();

  const query = useInfiniteQuery({
    queryKey: THREAD_LIST_KEY,
    initialPageParam: 0,
    queryFn: async ({ pageParam }): Promise<ChatThreadMeta[]> => {
      const res = await apiFetch(`${serverUrl}/api/threads?limit=${THREAD_LIST_PAGE_SIZE}&offset=${pageParam}`);
      if (!res.ok) return [];
      const body = (await res.json()) as Envelope<ChatThreadMeta[]>;
      return body.data ?? [];
    },
    getNextPageParam: (lastPage, allPages) => nextThreadPageOffset(lastPage, allPages),
  });

  const pages = query.data?.pages;
  const threads = useMemo(() => flattenThreadPages(pages ?? []), [pages]);

  // Re-read the list (every loaded page). Resolves once the refetch settled.
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: THREAD_LIST_KEY }), [qc]);

  const { hasNextPage, isFetching, isFetchingNextPage, fetchNextPage } = query;
  // Infinite scroll: one next page at a time, never over a running refetch.
  const loadMore = useCallback(async () => {
    if (!hasNextPage || isFetching) return;
    await fetchNextPage();
  }, [hasNextPage, isFetching, fetchNextPage]);

  const createThread = useCallback(async (): Promise<ChatThreadMeta | null> => {
    const res = await apiFetch(`${serverUrl}/api/threads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Envelope<ChatThreadMeta>;
    await refresh();
    return body.data;
  }, [serverUrl, refresh]);

  const deleteThread = useCallback(
    async (id: string) => {
      const res = await apiFetch(`${serverUrl}/api/threads/${id}`, { method: 'DELETE' });
      if (res.ok) await refresh();
    },
    [serverUrl, refresh],
  );

  const renameThread = useCallback(
    async (id: string, title: string) => {
      const res = await apiFetch(`${serverUrl}/api/threads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (res.ok) await refresh();
    },
    [serverUrl, refresh],
  );

  /**
   * M53 (`2xghiewo` „Przeczytanie”): mark the thread read on the server
   * (`POST /api/threads/:id/read`). The row's dot goes out at once in the cache;
   * the `thread:changed { change: 'read' }` the server announces refetches the list.
   */
  const markRead = useCallback(
    async (id: string): Promise<ThreadReadState | null> => {
      const res = await apiFetch(`${serverUrl}/api/threads/${encodeURIComponent(id)}/read`, { method: 'POST' });
      if (!res.ok) return null;
      const body = (await res.json()) as Envelope<ThreadReadState>;
      qc.setQueryData<InfiniteData<ChatThreadMeta[], number>>(THREAD_LIST_KEY, (prev) =>
        prev
          ? { ...prev, pages: prev.pages.map((p) => p.map((t) => (t.id === id && t.hasUnread ? { ...t, hasUnread: false } : t))) }
          : prev,
      );
      return body.data;
    },
    [serverUrl, qc],
  );

  return {
    threads,
    loading: query.isFetching && !isFetchingNextPage,
    hasMore: hasNextPage,
    loadingMore: isFetchingNextPage,
    refresh,
    loadMore,
    createThread,
    deleteThread,
    renameThread,
    markRead,
  };
}
