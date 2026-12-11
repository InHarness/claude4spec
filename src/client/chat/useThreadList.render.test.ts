// @vitest-environment happy-dom
/**
 * M53 (`2xghiewo`) — the thread list as a TanStack infinite query under
 * `['threads']`: pages of 20 by offset, each thread once, `markRead` over
 * `POST /api/threads/:id/read`, and a re-read on every `thread:changed`
 * (M49 `7xmafzkd`) through the WS watcher's 500 ms batcher.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInvalidationBatcher } from '../lib/wsBatcher.js';
import type { ChatThreadMeta } from '../../shared/entities.js';
import type { WsEvent } from '../../shared/types.js';
import {
  THREAD_CHANGED_EVENT,
  THREAD_LIST_KEY,
  THREAD_LIST_PAGE_SIZE,
  announceThreadChanged,
  flattenThreadPages,
  nextThreadPageOffset,
  threadListInvalidationFor,
  useThreadList,
} from './useThreadList.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string, over: Partial<ChatThreadMeta> = {}) =>
  ({ id, title: id, kind: 'agent', parentThreadId: null, hasUnread: false, awaitingInput: false, isLive: false, ...over }) as ChatThreadMeta;
const rows = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`));

type Call = { url: string; init?: RequestInit };
let calls: Call[];
let routes: Record<string, (init?: RequestInit) => unknown>;
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let list: ReturnType<typeof useThreadList>;

function Harness() {
  list = useThreadList();
  return null;
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};
async function mount() {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc, children: createElement(Harness) }));
    await flush();
  });
}

beforeEach(() => {
  calls = [];
  routes = {};
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const handler = routes[url];
    if (!handler) return json({ error: 'not found' }, 404);
    return handler(init);
  });
  host = document.createElement('div');
  root = createRoot(host);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  vi.unstubAllGlobals();
});

describe('thread list paging', () => {
  it('[ac:ac-przewiniecie-listy-watkow-do-konca-do] loads the first 20 rows, then the next page by offset on loadMore', async () => {
    const first = rows('a', THREAD_LIST_PAGE_SIZE);
    const second = rows('b', 5);
    routes['/api/threads?limit=20&offset=0'] = () => json({ data: first });
    routes['/api/threads?limit=20&offset=20'] = () => json({ data: second });
    await mount();
    expect(list.threads).toHaveLength(20);
    expect(list.hasMore).toBe(true);
    expect(calls.some((c) => c.url.endsWith('offset=20'))).toBe(false);

    await act(async () => {
      await list.loadMore();
      await flush();
    });
    expect(list.threads.map((t) => t.id)).toEqual([...first, ...second].map((t) => t.id));
    expect(list.hasMore).toBe(false);
  });

  it('a thread repeated across pages (shifted by a newer one) shows once', async () => {
    const first = rows('a', THREAD_LIST_PAGE_SIZE);
    routes['/api/threads?limit=20&offset=0'] = () => json({ data: first });
    routes['/api/threads?limit=20&offset=20'] = () => json({ data: [first[19]!, row('b0')] });
    await mount();
    await act(async () => {
      await list.loadMore();
      await flush();
    });
    expect(list.threads.map((t) => t.id)).toEqual([...first.map((t) => t.id), 'b0']);
  });

  it('pure helpers: dedupe keeps the first occurrence; a short page ends the list', () => {
    expect(flattenThreadPages([[row('x'), row('y')], [row('y'), row('z')]]).map((t) => t.id)).toEqual(['x', 'y', 'z']);
    expect(nextThreadPageOffset(rows('a', 3), [rows('a', 3)])).toBeUndefined();
    const full = rows('a', THREAD_LIST_PAGE_SIZE);
    expect(nextThreadPageOffset(full, [full, full])).toBe(40);
  });
});

describe('markRead', () => {
  it('posts to /api/threads/:id/read and drops the row\'s unread dot', async () => {
    routes['/api/threads?limit=20&offset=0'] = () => json({ data: [row('t1', { hasUnread: true })] });
    routes['/api/threads/t1/read'] = () => json({ data: { threadId: 't1', lastReadAt: '2026-12-10T10:00:00.000Z' } });
    await mount();
    expect(list.threads[0]!.hasUnread).toBe(true);
    let answer: unknown;
    await act(async () => {
      answer = await list.markRead('t1');
      await flush();
    });
    const post = calls.find((c) => c.url === '/api/threads/t1/read');
    expect(post?.init?.method).toBe('POST');
    expect(answer).toEqual({ threadId: 't1', lastReadAt: '2026-12-10T10:00:00.000Z' });
    expect(list.threads[0]!.hasUnread).toBe(false);
  });
});

describe('live refresh on thread:changed', () => {
  it('maps thread:changed — any change — to [\'threads\'] and nothing else to it', () => {
    for (const change of ['created', 'updated', 'turn-started', 'turn-settled', 'read', 'deleted'] as const) {
      expect(threadListInvalidationFor({ kind: 'thread:changed', threadId: 't1', change } as WsEvent)).toEqual([THREAD_LIST_KEY]);
    }
    expect(threadListInvalidationFor({ kind: 'todos:changed' } as WsEvent)).toEqual([]);
  });

  it('[section:2xghiewo] re-dispatches thread:changed as a window event for the overlay, nothing else', () => {
    const heard: unknown[] = [];
    const onEvent = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener(THREAD_CHANGED_EVENT, onEvent);
    try {
      announceThreadChanged({ kind: 'thread:changed', threadId: 't1', change: 'turn-settled' } as WsEvent);
      announceThreadChanged({ kind: 'todos:changed' } as WsEvent);
    } finally {
      window.removeEventListener(THREAD_CHANGED_EVENT, onEvent);
    }
    expect(heard).toEqual([{ threadId: 't1', change: 'turn-settled' }]);
  });

  it('[ac:ac-zmiana-watku-zgloszona-zdarzeniem-thr] a thread:changed refetches the open list without a page reload', async () => {
    let served = [row('t1')];
    routes['/api/threads?limit=20&offset=0'] = () => json({ data: served });
    await mount();
    expect(list.threads.map((t) => t.id)).toEqual(['t1']);

    served = [row('t2'), row('t1')];
    // The watcher's path: the event's keys into the batcher, then its window closes.
    const batcher = createInvalidationBatcher(qc, 500);
    await act(async () => {
      for (const key of threadListInvalidationFor({ kind: 'thread:changed', threadId: 't2', change: 'created' } as WsEvent)) {
        batcher.queue([...key]);
      }
      batcher.flushNow();
      await flush();
    });
    batcher.dispose();
    expect(list.threads.map((t) => t.id)).toEqual(['t2', 't1']);
  });
});
