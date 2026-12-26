// @vitest-environment happy-dom
/**
 * M53 `wpls9upl` — entering a project route with `?thread=<id>`: the chat panel
 * opens on the screen of thread `<id>` and the parameter leaves the address. A
 * thread absent from the project's database (its detail read answers 404) ends
 * like a stale `chatThreadId`: back to the thread list, with no message.
 *
 * The overlay runs over the REAL `useChat`, so the 404 path is the hook's own
 * detail read; only the network (`apiFetch`), the thread list context, the
 * router and the composer editor are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, forwardRef, useImperativeHandle } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatThreadDetail } from '../../shared/entities.js';

vi.mock('./ChatInputEditor.js', () => ({
  ChatInputEditor: forwardRef(function FakeComposer(_props: unknown, ref) {
    useImperativeHandle(
      ref,
      () => ({
        focus: () => {},
        getMarkdown: () => '',
        setMarkdown: () => {},
        clear: () => {},
        isEmpty: () => true,
      }),
      [],
    );
    return createElement('div', { 'data-composer': '' });
  }),
}));

// One stable value for every render, like the real provider's memoized callbacks:
// `refresh` is a dependency of an effect in ChatOverlay that sets state, so a new
// function per render loops forever.
const threadList = vi.hoisted(() => ({
  threads: [],
  hasMore: false,
  loadingMore: false,
  refresh: async () => {},
  loadMore: async () => {},
  createThread: async () => null,
  deleteThread: async () => {},
  renameThread: async () => {},
  markRead: async (id: string) => ({ threadId: id, lastReadAt: '2026-12-10T10:00:00.000Z' }),
}));
vi.mock('./ThreadListContext.js', () => ({ useThreadListContext: () => threadList }));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: undefined }),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useMatches: () => [],
  useNavigate: () => () => Promise.resolve(),
}));

vi.mock('./ChatEditorBridge.js', () => ({
  ChatEditorBridgeProvider: ({ children }: { children: unknown }) => children,
}));

// The thread detail read: `t-1` exists unless `net.missing` holds it (then 404).
// `held` keeps the detail read of a thread pending until the test releases it.
const net = vi.hoisted(() => ({
  missing: new Set<string>(),
  calls: [] as string[],
  held: new Map<string, Promise<void>>(),
}));
vi.mock('../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api-core.js')>()),
  apiFetch: async (url: string) => {
    net.calls.push(url);
    const m = /\/api\/threads\/([^/?]+)$/.exec(url);
    if (m) {
      const id = decodeURIComponent(m[1]!);
      const held = net.held.get(id);
      if (held) await held;
      if (net.missing.has(id)) {
        return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({ error: { code: 'NOT_FOUND', message: 'thread not found' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: detail(id) }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  },
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatOverlay } from './ChatOverlay.js';
import { useChatStore } from '../state/chat.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function detail(id: string): ChatThreadDetail {
  return {
    id,
    title: 'Linked thread',
    kind: 'agent',
    lastSessionId: null,
    isLive: false,
    initialArchitectureConfig: null,
    currentTodoItems: null,
    planMode: false,
    planPosture: 'tracks',
    usage: null,
    contextSize: null,
    planPath: null,
    hasSystemPrompt: false,
    contextType: 'chat',
    briefPath: null,
    patchPath: null,
    parentThreadId: null,
    delegatedBy: null,
    createdAt: '2026-10-27T10:00:00.000Z',
    updatedAt: '2026-10-27T10:00:00.000Z',
    messages: [],
    subagentTasks: [],
    backgroundTasks: [],
    queuedMessages: [],
  };
}

let host: HTMLDivElement;
let root: Root;
let toasts: unknown[];
const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

async function render() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(ChatOverlay)));
    await flush();
  });
  await act(async () => {
    await flush();
  });
}

beforeEach(() => {
  net.missing = new Set();
  net.calls = [];
  net.held = new Map();
  toasts = [];
  window.addEventListener('c4s:toast', onToast);
  useChatStore.setState({
    chatOpen: false,
    chatScreen: 'list',
    chatListTab: 'conversations',
    chatTabItem: null,
    chatThreadId: null,
    annotations: [],
    model: null,
    thinking: 'medium',
    seedPrompt: null,
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener('c4s:toast', onToast);
  window.history.replaceState(null, '', '/');
});

describe('?thread=<id> entry on a project route', () => {
  it('[ac:ac-wejscie-na-trase-projektu-z-parametre] opens the closed chat panel on the screen of that thread, sets chatThreadId and drops the parameter', async () => {
    window.history.replaceState(null, '', '/p/proj/?thread=t-1');
    await render();
    const s = useChatStore.getState();
    expect(s.chatOpen).toBe(true);
    expect(s.chatScreen).toBe('thread');
    expect(s.chatThreadId).toBe('t-1');
    expect(window.location.search).toBe('');
    expect(net.calls.some((u) => u.endsWith('/api/threads/t-1'))).toBe(true);
    expect(toasts).toEqual([]);
  });

  it('[ac:ac-wejscie-na-trase-projektu-z-parametre] a thread absent from the project (detail read 404) drops chatThreadId and opens the thread list, with no toast', async () => {
    net.missing.add('t-1');
    window.history.replaceState(null, '', '/p/proj/?thread=t-1');
    await render();
    const s = useChatStore.getState();
    expect(net.calls.some((u) => u.endsWith('/api/threads/t-1'))).toBe(true);
    expect(s.chatOpen).toBe(true);
    expect(s.chatThreadId).toBeNull();
    expect(s.chatScreen).toBe('list');
    expect(window.location.search).toBe('');
    expect(toasts).toEqual([]);
  });

  it('[ac:ac-po-wejsciu-na-trase-projektu-z-parame] drops ?thread= from the address with history.replaceState, keeping the rest of the query and the hash, without a reload', async () => {
    window.history.replaceState(null, '', '/p/x/?thread=t-1&a=b#h');
    const replaceSpy = vi.spyOn(window.history, 'replaceState');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const lengthBefore = window.history.length;
    try {
      await render();
      expect(useChatStore.getState().chatThreadId).toBe('t-1');
      expect(window.location.pathname).toBe('/p/x/');
      expect(window.location.search).not.toContain('thread');
      expect(new URLSearchParams(window.location.search).get('a')).toBe('b');
      expect(window.location.search).toBe('?a=b');
      expect(window.location.hash).toBe('#h');
      // replaceState, not a navigation: one in-place rewrite, no new history entry.
      expect(replaceSpy.mock.calls.map((c) => c[2])).toContain('/p/x/?a=b#h');
      expect(pushSpy).not.toHaveBeenCalled();
      expect(window.history.length).toBe(lengthBefore);
    } finally {
      replaceSpy.mockRestore();
      pushSpy.mockRestore();
    }
  });

  it('[ac:ac-przy-otwarciu-watku-przez-parametr-th] [ac:ac-watek-ktorego-pobrana-historia-jest-p] the message list shows the skeleton, not "Start a conversation.", until the history arrives; an empty history then shows the empty state', async () => {
    let release!: () => void;
    net.held.set('t-1', new Promise<void>((r) => (release = r)));
    window.history.replaceState(null, '', '/p/proj/?thread=t-1');
    await render();
    expect(useChatStore.getState().chatThreadId).toBe('t-1');
    expect(host.querySelector('[data-chat-history-loading]')).not.toBeNull();
    expect(host.textContent).not.toContain('Start a conversation.');
    await act(async () => {
      release();
      await flush();
    });
    expect(host.querySelector('[data-chat-history-loading]')).toBeNull();
    expect(host.textContent).toContain('Start a conversation.');
  });
});
