// @vitest-environment happy-dom
/**
 * M53 (Agent Chat Shell) — the overlay as the user sees it: header (thread list,
 * system-prompt preview), composer (send, queue, annotations, context chip,
 * cleared-queue restore), and the model-settings popover.
 *
 * The turn itself is M05's: `useChat` is replaced by a stub whose return value
 * each test sets, and whose options (`onQueueCleared`, `onThreadMissing`) the
 * test calls the way the hook would. The composer editor is a stub with the
 * same imperative handle — the `chat-input` editor has tests of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, forwardRef, useImperativeHandle } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatThreadMeta } from '../../shared/entities.js';
import type { ChatConfigResponse } from '../lib/api.js';
import type { ThreadChange } from '../../shared/types.js';

const composer = vi.hoisted(() => ({
  text: '',
  props: null as null | { onSubmit: () => void; onChange?: (has: boolean) => void; disabled?: boolean; placeholder?: string },
}));
vi.mock('./ChatInputEditor.js', () => ({
  ChatInputEditor: forwardRef(function FakeComposer(
    props: { onSubmit: () => void; onChange?: (has: boolean) => void; disabled?: boolean; placeholder?: string },
    ref,
  ) {
    // React dev may call a component once more without props (component stack).
    if (props) composer.props = props;
    useImperativeHandle(
      ref,
      () => ({
        focus: () => {},
        getMarkdown: () => composer.text,
        setMarkdown: (md: string) => {
          composer.text = md;
        },
        clear: () => {
          composer.text = '';
        },
        isEmpty: () => composer.text.trim() === '',
      }),
      [],
    );
    return createElement('div', { 'data-composer': '', 'data-disabled': String(Boolean(props?.disabled)) });
  }),
}));

const chat = vi.hoisted(() => ({
  value: {} as Record<string, unknown>,
  opts: null as null | {
    threadId: string | null;
    model: string | null;
    thinking: string | null;
    planMode: boolean;
    onQueueCleared?: (texts: string[]) => void;
    onThreadMissing?: () => void;
  },
}));
vi.mock('./useChat.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./useChat.js')>()),
  useChat: (opts: typeof chat.opts) => {
    if (opts) chat.opts = opts;
    return chat.value;
  },
}));

// Pass-through spies: which message blocks the list batches and renders.
const batched = vi.hoisted(() => ({ count: 0 }));
vi.mock('@inharness-ai/agent-chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-chat')>();
  return {
    ...actual,
    batchToolBlocks: (blocks: Parameters<typeof actual.batchToolBlocks>[0]) => {
      batched.count++;
      return actual.batchToolBlocks(blocks);
    },
  };
});
const rendered = vi.hoisted(() => ({ blocks: [] as Array<{ text?: string; planMode?: boolean }> }));
vi.mock('./BlockRenderer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./BlockRenderer.js')>();
  return {
    ...actual,
    BlockRenderer: (props: Parameters<typeof actual.BlockRenderer>[0]) => {
      // React dev may call a component once more without props (component stack).
      if (props) rendered.blocks.push({ text: (props.block as { text?: string }).text, planMode: props.planMode });
      return createElement(actual.BlockRenderer, props);
    },
  };
});

const threads = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./ThreadListContext.js', () => ({ useThreadListContext: () => threads.value }));

const cfg = vi.hoisted(() => ({ chatConfig: undefined as unknown, projectConfig: undefined as unknown }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) =>
    queryKey[0] === 'chat-config'
      ? { data: cfg.chatConfig }
      : queryKey[0] === 'config' && queryKey.length === 1
        ? { data: cfg.projectConfig }
        : { data: undefined },
}));

const route = vi.hoisted(() => ({ matches: [] as unknown[], navigated: [] as unknown[] }));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useMatches: () => route.matches,
  useNavigate: () => (to: unknown) => {
    route.navigated.push(to);
    return Promise.resolve();
  },
}));

const api = vi.hoisted(() => ({ calls: [] as Array<{ url: string; init?: RequestInit }>, systemPrompt: 'SYSTEM <prompt/>' }));
vi.mock('../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api-core.js')>()),
  // A plain object, not a `Response`: its body resolves in microtasks only.
  apiFetch: async (url: string, init?: RequestInit) => {
    api.calls.push({ url, init });
    const data = url.endsWith('/system-prompt') ? { initialSystemPrompt: api.systemPrompt } : {};
    return { ok: true, status: 200, json: async () => ({ data }) };
  },
}));

vi.mock('./ChatEditorBridge.js', () => ({
  ChatEditorBridgeProvider: ({ children }: { children: unknown }) => children,
}));
// The artifact detail reads behind the bar's label: a title per kind, asked only for the path the bar names.
// 2.2.8 (M36 `m36bind01`): a path in `missing` answers 404, as the detail route does for a moved or deleted file.
const artifacts = vi.hoisted(() => ({ asked: [] as string[], missing: new Set<string>() }));
const missingRead = async (key: string) => {
  if (!artifacts.missing.has(key)) return null;
  const { ApiError } = await import('../lib/api-core.js');
  return new ApiError('NOT_FOUND', `${key} not found`, 404);
};
const missingErrors = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../hooks/usePlan.js', () => ({
  usePlan: (p: string | null) => {
    if (p) artifacts.asked.push(`plan:${p}`);
    const error = p ? (missingErrors.get(`plan:${p}`) ?? null) : null;
    return { data: p && !error ? { frontmatter: { title: 'Cleanup auth' } } : undefined, error };
  },
}));
vi.mock('../hooks/useBriefs.js', () => ({
  useBrief: (p: string | null) => {
    if (p) artifacts.asked.push(`brief:${p}`);
    const error = p ? (missingErrors.get(`brief:${p}`) ?? null) : null;
    return { data: p && !error ? { frontmatter: { title: 'Release notes' } } : undefined, error };
  },
}));
vi.mock('../hooks/usePatches.js', () => ({
  usePatch: (p: string | null) => {
    if (p) artifacts.asked.push(`patch:${p}`);
    const error = p ? (missingErrors.get(`patch:${p}`) ?? null) : null;
    return { data: p && !error ? { title: 'Drift fix' } : undefined, error };
  },
}));
// M53 `9fg6yjcp`: the contribution rows of the `Overlay czatu` slot, keyed by thread kind —
// each test sets what the module of a kind contributes (none by default).
const kinds = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
// M53 `dw2o8n3x`: the list tabs contributed to the thread list screen (none by default).
const listTabs = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
vi.mock('./threadKindContributions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./threadKindContributions.js')>();
  return {
    ...actual,
    chatListTabContributions: () =>
      actual.chatListTabContributions(listTabs.rows as unknown as Parameters<typeof actual.chatListTabContributions>[0]),
    chatTabItemScreen: (tab: string) =>
      actual.chatTabItemScreen(tab, listTabs.rows as unknown as Parameters<typeof actual.chatTabItemScreen>[1]),
    threadKindContribution: (kind: Parameters<typeof actual.threadKindContribution>[0]) =>
      actual.threadKindContribution(kind, kinds.rows as unknown as Parameters<typeof actual.threadKindContribution>[1]),
  };
});
vi.mock('../ui/events.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ui/events.js')>()),
  confirmDestructive: () => Promise.resolve(true),
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatOverlay, HISTORY_WINDOW } from './ChatOverlay.js';
import { CHAT_ENDPOINTS } from './useChat.js';
import { THREAD_CHANGED_EVENT } from './useThreadList.js';
import { useChatStore } from '../state/chat.js';
import { NARROW_OVERLAY_Z, NARROW_WINDOW_QUERY } from '../hooks/useNarrowWindow.js';
import { CHAT_EDGE_WIDTH } from '../components/ChatEdgeAffordance.js';
import { TYPE_RAIL_WIDTH } from '../components/workspace/TypeRail.js';
import { contextTypeShellRowsFor } from '../../server/services/chat-context.js';
import { encodeBriefPath } from '../lib/briefs-api.js';
import { encodePatchPath } from '../lib/patches-api.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONFIG: ChatConfigResponse = {
  architectures: {
    'claude-code': {
      // Deliberately neither alphabetical nor by context size: the picker keeps it.
      models: [
        { alias: 'sonnet-4.6', resolvedId: 'claude-sonnet-4-6', adaptive: false, contextWindow: 200_000 },
        { alias: 'opus-5.5', resolvedId: 'claude-opus-5-5', adaptive: true, contextWindow: 1_000_000 },
        { alias: 'haiku-4.5', resolvedId: 'claude-haiku-4-5', adaptive: false, contextWindow: 200_000 },
      ],
      default: 'opus-5.5',
    },
  },
  defaultArchitecture: 'claude-code',
  defaultEffort: 'medium',
  sessionResumeConstraints: [
    { path: 'model', reason: 'Model is fixed for this session' },
    { path: 'architectureConfig.claude_thinking', reason: 'Reasoning is fixed for this session' },
    { path: 'architectureConfig.claude_thinking_budget', reason: 'Reasoning is fixed for this session' },
    { path: 'architectureConfig.claude_effort', reason: 'Reasoning is fixed for this session' },
  ],
  planModeEnforceable: true,
};

function thread(over: Partial<ChatThreadMeta> = {}): ChatThreadMeta {
  return {
    id: 't1',
    title: 'First thread',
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
    hasSystemPrompt: true,
    contextType: 'chat',
    briefPath: null,
    patchPath: null,
    parentThreadId: null,
    spawnedByToolUseId: null,
    delegatedBy: null,
    createdAt: '2026-10-27T10:00:00.000Z',
    updatedAt: '2026-10-27T10:00:00.000Z',
    listedAt: '2026-10-27T10:00:00.000Z',
    awaitingInput: false,
    hasUnread: false,
    messageCount: 2,
    ...over,
  };
}

function chatValue(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    messages: [],
    isStreaming: false,
    isResuming: false,
    sendMessage: vi.fn(async () => {}),
    abort: vi.fn(),
    usage: null,
    contextSize: null,
    pendingUserInputs: [],
    submitUserInput: vi.fn(),
    currentTodoItems: null,
    userPlanModes: [],
    userAnnotations: [],
    userOrigins: [],
    queuedMessages: [],
    queueMessage: vi.fn(async () => true),
    cancelQueued: vi.fn(),
    clearQueue: vi.fn(),
    transagents: [],
    backgroundTasks: [],
    heldBackgroundTaskCount: 0,
    holdEnding: null,
    isParked: false,
    turnStartedAt: null,
    subagentStartedAt: new Map(),
    busyIndicator: 'none',
    openTurnMessageIds: new Set(),
    activeThreadMeta: null,
    ...over,
  };
}

function threadList(list: ChatThreadMeta[]) {
  const value = {
    threads: list,
    hasMore: false,
    loadingMore: false,
    refresh: vi.fn(async () => {}),
    loadMore: vi.fn(async () => {}),
    createThread: vi.fn(async () => {
      const t = thread({ id: 't-new', title: null, hasSystemPrompt: false, messageCount: 0 });
      value.threads = [t, ...value.threads];
      return t;
    }),
    deleteThread: vi.fn(async () => {}),
    renameThread: vi.fn(async () => {}),
    // Like the real hook: the row's dot goes out in the list once the server took the read.
    markRead: vi.fn(async (id: string) => {
      value.threads = value.threads.map((t) => (t.id === id && t.hasUnread ? { ...t, hasUnread: false } : t));
      return { threadId: id, lastReadAt: '2026-12-10T10:00:00.000Z' };
    }),
  };
  return value;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  composer.text = '';
  composer.props = null;
  chat.opts = null;
  chat.value = chatValue();
  batched.count = 0;
  rendered.blocks = [];
  threads.value = threadList([thread()]);
  cfg.chatConfig = CONFIG;
  cfg.projectConfig = undefined;
  artifacts.asked = [];
  kinds.rows = [];
  listTabs.rows = [];
  route.matches = [];
  route.navigated = [];
  api.calls = [];
  useChatStore.setState({
    chatOpen: true,
    chatScreen: 'thread',
    chatListTab: 'conversations',
    chatTabItem: null,
    chatThreadId: 't1',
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
  vi.useRealTimers();
});

/** Render, then let the 50 ms draft-restore timer of a thread switch run. */
const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
const overlay = () => createElement(QueryClientProvider, { client: qc }, createElement(ChatOverlay));

function render() {
  act(() => root.render(overlay()));
  act(() => {
    vi.advanceTimersByTime(60);
  });
}
const rerender = () => act(() => root.render(overlay()));

const buttons = () => [...host.querySelectorAll('button')];
const byTitle = (title: string) => buttons().find((b) => b.getAttribute('title') === title) ?? null;
const byText = (text: string) => buttons().find((b) => b.textContent?.includes(text)) ?? null;
const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
    // Let the handler's promise chain (fetch → json → setState) settle.
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
};
/** Type into the composer stub the way the editor reports it. */
function type(text: string) {
  composer.text = text;
  act(() => composer.props!.onChange?.(text.trim() !== ''));
}
const openSettings = () => click(byTitle('Model, thinking level, plan mode, context settings'));
/** The model rows of the open popover, in render order (their sub-line names the context window). */
const modelRows = () => buttons().filter((b) => /ctx|No longer offered/.test(b.textContent ?? ''));
const settingsLabel = () => byTitle('Model, thinking level, plan mode, context settings')!.textContent ?? '';

/** M53 `2xghiewo` — the thread list screen of the overlay. */
describe('thread list screen', () => {
  const isoDaysAgo = (days: number, hour = 12) => {
    const d = new Date();
    d.setDate(d.getDate() - days);
    d.setHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  const rowsOrder = () => [...host.querySelectorAll('[data-thread-row]')].map((r) => r.getAttribute('data-thread-row'));
  const groupRows = (key: string) =>
    [...host.querySelectorAll(`[data-thread-artifact-group="${key}"] [data-thread-row]`)].map((r) => r.getAttribute('data-thread-row'));
  const groupHeader = (key: string) => host.querySelector(`[data-thread-artifact-group="${key}"] [data-thread-artifact-header]`);

  it('[ac:ac-overlay-czatu-pokazuje-ekran-listy-wa] the list screen fills the overlay, with "New conversation" in its header, and no thread composition under it', async () => {
    useChatStore.setState({ chatScreen: 'list' });
    const list = threads.value as ReturnType<typeof threadList>;
    render();
    const screen = host.querySelector('[data-thread-list-screen]');
    expect(screen).not.toBeNull();
    expect(screen!.parentElement!.tagName).toBe('ASIDE');
    expect(host.querySelector('[data-composer]')).toBeNull();
    expect(host.querySelector('[data-chat-message-list]')).toBeNull();
    expect(byTitle('Switch thread')).toBeNull();
    expect(host.textContent).toContain('First thread');
    await click(byTitle('New conversation'));
    expect(list.createThread).toHaveBeenCalledTimes(1);
    // The new thread opens on the thread screen.
    expect(useChatStore.getState().chatThreadId).toBe('t-new');
    expect(useChatStore.getState().chatScreen).toBe('thread');
    expect(host.querySelector('[data-thread-list-screen]')).toBeNull();
    expect(host.querySelector('[data-composer]')).not.toBeNull();
  });

  it('[ac:ac-ekran-listy-z-wniesiona-zakladka-ma-w] with a contributed list tab the list header has a switcher with Conversations and the tab; New conversation stands only in Conversations', async () => {
    listTabs.rows = [
      { id: 'workflow-runs', label: 'Workflow runs', Body: () => createElement('div', { 'data-fake-tab-body': '' }, 'runs body') },
    ];
    useChatStore.setState({ chatScreen: 'list' });
    render();
    const tabs = [...host.querySelectorAll('[data-chat-list-tabs] [data-chat-list-tab]')];
    expect(tabs.map((t) => t.textContent)).toEqual(['Conversations', 'Workflow runs']);
    expect(host.querySelector('[data-chat-list-tab="conversations"]')!.getAttribute('aria-selected')).toBe('true');
    expect(byTitle('New conversation')).not.toBeNull();
    expect(host.textContent).toContain('First thread');

    await click(host.querySelector('[data-chat-list-tab="workflow-runs"]'));
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');
    expect(host.querySelector('[data-chat-list-tab="workflow-runs"]')!.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[data-fake-tab-body]')).not.toBeNull();
    expect(host.querySelector('[data-thread-list]')).toBeNull();
    expect(byTitle('New conversation')).toBeNull();

    await click(host.querySelector('[data-chat-list-tab="conversations"]'));
    expect(useChatStore.getState().chatListTab).toBe('conversations');
    expect(host.querySelector('[data-thread-list]')).not.toBeNull();
    expect(byTitle('New conversation')).not.toBeNull();
  });

  /** A contributed tab with an item screen: its body opens items by `openTabItem`. */
  const contributeTabWithItems = (over: Record<string, unknown> = {}) => {
    listTabs.rows = [
      {
        id: 'workflow-runs',
        label: 'Workflow runs',
        Body: () =>
          createElement(
            'button',
            { 'data-fake-open-item': '', onClick: () => useChatStore.getState().openTabItem('workflow-runs', 'run-7') },
            'open run-7',
          ),
        ItemScreen: {
          Body: ({ itemKey, onMissing }: { itemKey: string; onMissing(): void }) =>
            itemKey === 'gone'
              ? createElement('button', { 'data-fake-item-missing': '', onClick: onMissing }, 'missing')
              : createElement('div', { 'data-fake-item-body': itemKey }, `Run ${itemKey}`),
          title: (key: string) => `Run ${key}`,
        },
        ...over,
      },
    ];
  };

  it('[section:oder1nd8] a contributed tab opens its item screen: a shell header with a back arrow and the title, the module\'s body under it; the arrow returns to the same tab', async () => {
    contributeTabWithItems();
    useChatStore.setState({ chatScreen: 'list', chatListTab: 'workflow-runs' });
    render();
    await click(host.querySelector('[data-fake-open-item]'));
    expect(useChatStore.getState().chatScreen).toBe('tab-item');
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: 'run-7' });
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');
    const screen = host.querySelector('[data-chat-tab-item-screen="workflow-runs"]');
    expect(screen).not.toBeNull();
    expect(host.querySelector('[data-thread-list-screen]')).toBeNull();
    expect(host.querySelector('[data-composer]')).toBeNull();
    expect(host.querySelector('[data-chat-tab-item-title]')?.textContent).toBe('Run run-7');
    expect(host.querySelector('[data-chat-tab-item-body] [data-fake-item-body="run-7"]')).not.toBeNull();
    expect(byTitle('Close chat')).not.toBeNull();

    await click(byTitle('Back to Workflow runs'));
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(useChatStore.getState().chatTabItem).toBeNull();
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');
    expect(host.querySelector('[data-chat-list-tab="workflow-runs"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('[section:dw2o8n3x] a thread opened from a contributed tab keeps the tab; its back arrow opens the list on that tab', async () => {
    contributeTabWithItems();
    useChatStore.setState({ chatScreen: 'list', chatListTab: 'workflow-runs' });
    render();
    act(() => useChatStore.getState().setChatThreadId('t1'));
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');
    await click(byTitle('Back to thread list'));
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(host.querySelector('[data-chat-list-tab="workflow-runs"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('[section:m7finw6e] a tab-item screen whose tab contributes no item screen (e.g. after F5) falls back to the list', () => {
    useChatStore.setState({ chatScreen: 'tab-item', chatListTab: 'workflow-runs', chatTabItem: { tab: 'gone-tab', key: 'x' } });
    render();
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(useChatStore.getState().chatTabItem).toBeNull();
    expect(host.querySelector('[data-thread-list-screen]')).not.toBeNull();

    // A contributed tab without an item screen falls back too.
    contributeTabWithItems({ ItemScreen: undefined });
    useChatStore.setState({ chatScreen: 'tab-item', chatTabItem: { tab: 'workflow-runs', key: 'run-7' } });
    rerender();
    expect(useChatStore.getState().chatScreen).toBe('list');
  });

  it('[section:m7finw6e] an item the tab\'s body reports unknown falls back to the list on the same tab', async () => {
    contributeTabWithItems();
    useChatStore.setState({ chatScreen: 'tab-item', chatListTab: 'workflow-runs', chatTabItem: { tab: 'workflow-runs', key: 'gone' } });
    render();
    await click(host.querySelector('[data-fake-item-missing]'));
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');
  });

  it('[section:dw2o8n3x] without a contributed list tab the list header has no switcher', () => {
    useChatStore.setState({ chatScreen: 'list' });
    render();
    expect(host.querySelector('[data-chat-list-tabs]')).toBeNull();
    expect(host.textContent).toContain('Conversations');
    expect(byTitle('New conversation')).not.toBeNull();
  });

  it('[section:dw2o8n3x] a stored tab no module contributes any more shows Conversations', () => {
    useChatStore.setState({ chatScreen: 'list', chatListTab: 'gone-tab' });
    render();
    expect(host.querySelector('[data-thread-list]')).not.toBeNull();
    expect(byTitle('New conversation')).not.toBeNull();
  });

  it('[section:2xghiewo] picking a row opens that thread on the thread screen', async () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([thread(), thread({ id: 't2', title: 'Second thread' })]);
    render();
    await click(host.querySelector('[data-thread-row="t2"] button'));
    expect(useChatStore.getState().chatThreadId).toBe('t2');
    expect(useChatStore.getState().chatScreen).toBe('thread');
    expect(chat.opts?.threadId).toBe('t2');
  });

  it('[ac:ac-akcja-new-conversation-tworzy-nowy-wa] "New conversation" founds a new thread through createThread and the previous one stays on the list', async () => {
    const list = threads.value as ReturnType<typeof threadList>;
    render();
    await click(byTitle('New conversation'));
    expect(list.createThread).toHaveBeenCalledTimes(1);
    expect(list.deleteThread).not.toHaveBeenCalled();
    expect(useChatStore.getState().chatThreadId).toBe('t-new');
    // The old thread is still on the list screen.
    act(() => useChatStore.getState().openThreadList());
    expect(host.textContent).toContain('First thread');
  });

  it('[section:oyurq3w7] rows stand by listedAt descending, not updatedAt, with no date headers', () => {
    useChatStore.setState({ chatScreen: 'list' });
    const old = new Date(new Date().getFullYear() - 1, 2, 15, 12).toISOString();
    // `updatedAt` points elsewhere on purpose: the order follows `listedAt` only.
    const touched = isoDaysAgo(0);
    threads.value = threadList([
      thread({ id: 'c', title: 'this week', listedAt: isoDaysAgo(4), updatedAt: touched }),
      thread({ id: 'a', title: 'today', listedAt: isoDaysAgo(0), updatedAt: old }),
      thread({ id: 'e', title: 'last year', listedAt: old, updatedAt: touched }),
      thread({ id: 'b', title: 'yesterday', listedAt: isoDaysAgo(1), updatedAt: touched }),
    ]);
    render();
    expect(rowsOrder()).toEqual(['a', 'b', 'c', 'e']);
    for (const label of ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'March']) {
      expect(host.querySelector('[data-thread-list]')!.textContent).not.toContain(label);
    }
    expect(host.querySelector('[data-thread-group]')).toBeNull();
  });

  it('[section:oyurq3w7] a working thread keeps its place while the agent writes messages', () => {
    useChatStore.setState({ chatScreen: 'list' });
    const a = thread({ id: 'a', title: 'newer', listedAt: isoDaysAgo(0, 14) });
    const live = thread({ id: 'live', title: 'working', isLive: true, listedAt: isoDaysAgo(1, 10), updatedAt: isoDaysAgo(1, 10) });
    threads.value = threadList([a, live]);
    render();
    expect(rowsOrder()).toEqual(['a', 'live']);
    // The agent writes: `updatedAt` and the message count move, `listedAt` does not.
    threads.value = threadList([a, { ...live, updatedAt: new Date().toISOString(), messageCount: 9 }]);
    rerender();
    expect(rowsOrder()).toEqual(['a', 'live']);
  });

  it('[section:pqxmtss0] threads of one plan stand on a muted rail under a sub-header with the kind, the file name and the count', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 'p1', title: 'plan one', listedAt: isoDaysAgo(0, 14), planPath: 'dir/my-plan.md' }),
      thread({ id: 'x', title: 'other', listedAt: isoDaysAgo(0, 13) }),
      thread({ id: 'p2', title: 'plan two', listedAt: isoDaysAgo(0, 12), planPath: 'dir/my-plan.md' }),
    ]);
    render();
    const header = groupHeader('plan:dir/my-plan.md')!;
    expect(header.textContent).toContain('Plan');
    expect(header.textContent).toContain('my-plan.md');
    expect(header.querySelector('[data-thread-group-count]')!.textContent).toBe('2');
    expect(groupRows('plan:dir/my-plan.md')).toEqual(['p1', 'p2']);
    const rail = host.querySelector('[data-thread-artifact-group="plan:dir/my-plan.md"] [data-thread-group-rail]') as HTMLElement;
    expect(rail).not.toBeNull();
    expect(rail.style.borderLeft).toContain('var(--c-hair)');
    expect(rail.querySelector('[data-thread-row="p1"]')).not.toBeNull();
    // A row in its own artifact's group does not repeat the file name.
    expect(host.querySelector('[data-thread-row="p1"] [data-thread-row-plan-path]')).toBeNull();
  });

  it('[section:afokek5k] a single thread of an artifact has its group too; rows without an artifact stand in "No plan" with the label and the count only', async () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 'p1', title: 'solo plan', listedAt: isoDaysAgo(0, 14), planPath: 'dir/solo.md' }),
      thread({ id: 'x', title: 'loose one', listedAt: isoDaysAgo(0, 13) }),
      thread({ id: 'y', title: 'loose two', listedAt: isoDaysAgo(0, 12) }),
    ]);
    render();
    expect(groupRows('plan:dir/solo.md')).toEqual(['p1']);
    expect(groupHeader('plan:dir/solo.md')!.querySelector('[data-thread-group-count]')!.textContent).toBe('1');
    const none = groupHeader('none')!;
    expect(none.textContent).toBe('No plan2');
    expect(none.tagName).not.toBe('BUTTON');
    expect(host.querySelector('[data-thread-artifact-group="none"] [data-thread-group-rail]')).toBeNull();
    expect(groupRows('none')).toEqual(['x', 'y']);
    await click(none);
    expect(route.navigated).toEqual([]);
  });

  it('[section:q0yssmvc] a group stands at the place of its newest thread, and a group never collapses', async () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 'x', title: 'first', listedAt: isoDaysAgo(0, 15) }),
      thread({ id: 'b1', title: 'brief one', listedAt: isoDaysAgo(0, 14), briefPath: 'b/brief.md' }),
      thread({ id: 'y', title: 'middle', listedAt: isoDaysAgo(0, 13) }),
      thread({ id: 'b2', title: 'brief two', listedAt: isoDaysAgo(0, 12), briefPath: 'b/brief.md' }),
    ]);
    render();
    const order = [...host.querySelectorAll('[data-thread-row], [data-thread-artifact-group]')].map(
      (el) => el.getAttribute('data-thread-row') ?? el.getAttribute('data-thread-artifact-group'),
    );
    expect(order).toEqual(['none', 'x', 'y', 'brief:b/brief.md', 'b1', 'b2']);
    await click(groupHeader('brief:b/brief.md'));
    expect(groupRows('brief:b/brief.md')).toEqual(['b1', 'b2']);
  });

  it('[section:pqxmtss0] a click on a sub-header opens the plan, brief or patch screen and keeps the overlay open', async () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 'p', listedAt: isoDaysAgo(0, 14), planPath: 'dir/gone-plan.md' }),
      thread({ id: 'b', listedAt: isoDaysAgo(0, 13), briefPath: 'briefs/b.md' }),
      thread({ id: 'd', listedAt: isoDaysAgo(0, 12), patchPath: 'patches/x.md' }),
    ]);
    render();
    await click(groupHeader('plan:dir/gone-plan.md'));
    await click(groupHeader('brief:briefs/b.md'));
    await click(groupHeader('patch:patches/x.md'));
    // A plan deleted from disk still opens the plan screen, which shows `plan-not-found`.
    expect(route.navigated).toEqual([
      { to: '/plans/$planPath', params: { planPath: 'dir/gone-plan.md' } },
      { to: '/briefs/$path', params: { path: encodeBriefPath('briefs/b.md') } },
      { to: '/patches/$path', params: { path: encodePatchPath('patches/x.md') } },
    ]);
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(host.querySelector('[data-thread-list-screen]')).not.toBeNull();
  });

  it('[section:afokek5k] a thread with a brief and an attached plan joins the brief group', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 'a', listedAt: isoDaysAgo(0, 14), briefPath: 'b.md', planPath: 'p.md' }),
      thread({ id: 'b', listedAt: isoDaysAgo(0, 13), briefPath: 'b.md' }),
      thread({ id: 'c', listedAt: isoDaysAgo(0, 12), planPath: 'p.md' }),
    ]);
    render();
    expect(groupRows('brief:b.md')).toEqual(['a', 'b']);
    expect(groupRows('plan:p.md')).toEqual(['c']);
  });

  it('[section:5i204gx8] a delegated row stands under its caller, one level deeper with a connector, in the caller group, and the count includes it', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 'del', title: 'Delegated', listedAt: isoDaysAgo(0, 15), delegatedBy: 'ws/proj/caller', patchPath: 'patches/other.md' }),
      thread({ id: 'x', title: 'plan sibling', listedAt: isoDaysAgo(0, 14), planPath: 'p.md' }),
      thread({ id: 'caller', title: 'Caller', listedAt: isoDaysAgo(0, 10), planPath: 'p.md' }),
    ]);
    render();
    // The family stands at the place of its newest member, the delegated row.
    expect(groupRows('plan:p.md')).toEqual(['caller', 'del', 'x']);
    expect(host.querySelector('[data-thread-artifact-group="patch:patches/other.md"]')).toBeNull();
    expect(groupHeader('plan:p.md')!.querySelector('[data-thread-group-count]')!.textContent).toBe('3');
    const family = host.querySelector('[data-thread-family="caller"]')!;
    const nested = family.querySelector('[data-thread-family-nested] [data-thread-row="del"]')!;
    expect(nested).not.toBeNull();
    expect(nested.hasAttribute('data-thread-row-nested')).toBe(true);
    expect(family.querySelector('[data-thread-connector]')).not.toBeNull();
    expect(host.querySelector('[data-thread-row="caller"]')!.hasAttribute('data-thread-row-nested')).toBe(false);
    // Under its caller the row does not name the delegator; its foreign artifact shows muted.
    expect(nested.querySelector('[data-delegated-by]')).toBeNull();
    const path = nested.querySelector('[data-thread-row-patch-path]') as HTMLElement;
    expect(path.textContent).toBe('other.md');
    expect(path.style.color).toBe('var(--c-muted)');
  });

  it('[section:5i204gx8] a delegated row whose caller is not on the list is top-level in its own group, with the delegator label; a caller from a loaded page takes it under it', () => {
    useChatStore.setState({ chatScreen: 'list' });
    const page1 = [
      thread({ id: 'a', listedAt: isoDaysAgo(0, 15) }),
      thread({ id: 'del', listedAt: isoDaysAgo(0, 14), delegatedBy: 'ws/proj/caller', patchPath: 'patches/x.md' }),
    ];
    threads.value = threadList(page1);
    render();
    expect(groupRows('patch:patches/x.md')).toEqual(['del']);
    const top = host.querySelector('[data-thread-row="del"]')!;
    expect(top.hasAttribute('data-thread-row-nested')).toBe(false);
    expect(top.querySelector('[data-delegated-by="ws/proj/caller"]')).not.toBeNull();
    expect(top.querySelector('[data-thread-row-patch-path]')).toBeNull();

    threads.value = threadList([...page1, thread({ id: 'caller', listedAt: isoDaysAgo(0, 2) })]);
    rerender();
    expect(host.querySelector('[data-thread-artifact-group="patch:patches/x.md"]')).toBeNull();
    expect(groupRows('none')).toEqual(['a', 'caller', 'del']);
    expect(host.querySelector('[data-thread-family="caller"] [data-thread-row="del"]')!.hasAttribute('data-thread-row-nested')).toBe(true);
  });

  it('[section:xic0vonb] a row of a loaded page joins the artifact group of an earlier page, under one sub-header', () => {
    useChatStore.setState({ chatScreen: 'list' });
    const page1 = [
      thread({ id: 'a', listedAt: isoDaysAgo(0, 15), patchPath: 'patches/fix.md' }),
      thread({ id: 'b', listedAt: isoDaysAgo(0, 14), patchPath: 'patches/fix.md' }),
    ];
    const page2 = [thread({ id: 'c', listedAt: isoDaysAgo(0, 2), patchPath: 'patches/fix.md' })];
    threads.value = threadList(page1);
    render();
    threads.value = threadList([...page1, ...page2]);
    rerender();
    expect(host.querySelectorAll('[data-thread-artifact-header]')).toHaveLength(1);
    expect(groupRows('patch:patches/fix.md')).toEqual(['a', 'b', 'c']);
    expect(groupHeader('patch:patches/fix.md')!.querySelector('[data-thread-group-count]')!.textContent).toBe('3');
  });

  it('[section:rnubecji] a row shows the time of its listedAt, read as UTC: a fresh thread is "just now" in TZ=Europe/Warsaw', () => {
    const previousTz = process.env.TZ;
    process.env.TZ = 'Europe/Warsaw';
    try {
      // 2026-12-11 10:00:00 UTC; the thread was listed 30 s earlier.
      vi.setSystemTime(Date.UTC(2026, 11, 11, 10, 0, 0));
      useChatStore.setState({ chatScreen: 'list' });
      threads.value = threadList([
        thread({ id: 'sql', title: 'sqlite stamp', listedAt: '2026-12-11 09:59:30', updatedAt: '2026-12-11T08:00:00.000Z' }),
        thread({ id: 'iso', title: 'iso stamp', listedAt: '2026-12-11T09:55:00.000Z', updatedAt: '2026-12-11T08:00:00.000Z' }),
      ]);
      render();
      // Read as local time the SQLite stamp would sit an hour back ("1h ago").
      const sqlRow = host.querySelector('[data-thread-row="sql"]')!.textContent ?? '';
      expect(sqlRow).toContain('just now');
      expect(sqlRow).not.toContain('h ago');
      expect(host.querySelector('[data-thread-row="iso"]')!.textContent).toContain('5m ago');
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });

  it('[section:q0yssmvc] the "No plan" group stretched over two loaded pages has one sub-header', () => {
    useChatStore.setState({ chatScreen: 'list' });
    const page1 = Array.from({ length: 20 }, (_, i) => thread({ id: `p1-${i}`, title: `p1 ${i}`, listedAt: isoDaysAgo(0, 20) }));
    const page2 = Array.from({ length: 3 }, (_, i) => thread({ id: `p2-${i}`, title: `p2 ${i}`, listedAt: isoDaysAgo(0, 1) }));
    threads.value = threadList(page1);
    render();
    expect(host.querySelectorAll('[data-thread-artifact-header]')).toHaveLength(1);
    threads.value = threadList([...page1, ...page2]);
    rerender();
    expect(host.querySelectorAll('[data-thread-artifact-header]')).toHaveLength(1);
    expect(groupRows('none')).toHaveLength(23);
    expect(groupHeader('none')!.querySelector('[data-thread-group-count]')!.textContent).toBe('23');
  });

  it('[section:2xghiewo] scrolling to the bottom of the list pulls the next page', () => {
    useChatStore.setState({ chatScreen: 'list' });
    const list = threadList([thread()]);
    list.hasMore = true;
    threads.value = list;
    render();
    list.loadMore.mockClear();
    const scroller = host.querySelector('[data-thread-list]')!;
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(list.loadMore).toHaveBeenCalled();
  });

  it('[section:2xghiewo] an empty thread list says "No previous conversations" and offers "Start new"', async () => {
    const list = threadList([]);
    threads.value = list;
    useChatStore.setState({ chatThreadId: null, chatScreen: 'list' });
    render();
    expect(host.textContent).toContain('No previous conversations');
    await click(byText('Start new'));
    expect(list.createThread).toHaveBeenCalledTimes(1);
  });

  it('[section:2xghiewo] deleting the active thread from the list leaves the list screen', async () => {
    useChatStore.setState({ chatScreen: 'list' });
    const list = threads.value as ReturnType<typeof threadList>;
    render();
    await click(host.querySelector('[data-thread-row="t1"] button[title="Delete thread"]'));
    expect(list.deleteThread).toHaveBeenCalledWith('t1');
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(useChatStore.getState().chatScreen).toBe('list');
  });

  const row = (id: string) => host.querySelector(`[data-thread-row="${id}"]`)!;

  it('[ac:ac-wiersz-watku-w-trybie-planu-pokazuje] a row of a thread in plan mode shows the "Plan" marker', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([thread(), thread({ id: 'p', title: 'Planning', planMode: true })]);
    render();
    expect(row('p').querySelector('[data-thread-row-plan]')?.textContent).toBe('Plan');
    expect(row('t1').querySelector('[data-thread-row-plan]')).toBeNull();
  });

  it('[section:d9gykwf8] a row with an attached plan shows the plan file name only outside the plan group', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 't1', listedAt: isoDaysAgo(0, 10) }),
      thread({ id: 'p', title: 'With plan', listedAt: isoDaysAgo(0, 12), planPath: 'feature/new-list.md' }),
      thread({ id: 'dp', title: 'Delegated with plan', listedAt: isoDaysAgo(0, 11), planPath: 'feature/new-list.md', delegatedBy: 'ws/proj/t1' }),
    ]);
    render();
    expect(row('p').querySelector('[data-thread-row-plan-path]')).toBeNull();
    expect(row('dp').querySelector('[data-thread-row-plan-path]')?.textContent).toBe('new-list.md');
    expect(row('t1').querySelector('[data-thread-row-plan-path]')).toBeNull();
  });

  it('[section:d9gykwf8] a row with a pinned brief shows the brief file name, muted, only outside the brief group', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 't1', listedAt: isoDaysAgo(0, 10) }),
      thread({ id: 'b', title: 'With brief', listedAt: isoDaysAgo(0, 12), contextType: 'codebase_chat', briefPath: 'v1-to-v2.md' }),
      thread({ id: 'db', listedAt: isoDaysAgo(0, 11), contextType: 'codebase_chat', briefPath: 'v1-to-v2.md', delegatedBy: 'ws/proj/t1' }),
    ]);
    render();
    expect(row('b').querySelector('[data-thread-row-brief-path]')).toBeNull();
    const name = row('db').querySelector('[data-thread-row-brief-path]') as HTMLElement;
    expect(name.textContent).toBe('v1-to-v2.md');
    expect(name.style.color).toBe('var(--c-muted)');
  });

  /** The status icons of a row — exactly one, standing first, before the title. */
  const statusIcons = (id: string) => Array.from(row(id).querySelectorAll('[data-thread-row-status]'));
  const statusOf = (id: string) => {
    const icons = statusIcons(id);
    expect(icons).toHaveLength(1);
    expect(row(id).firstElementChild).toBe(icons[0]);
    return icons[0]!;
  };

  it('[section:d9gykwf8] a row of a patch thread shows the patch file name only outside the patch group', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([
      thread({ id: 't1', listedAt: isoDaysAgo(0, 10) }),
      thread({ id: 'd', title: 'Drift', listedAt: isoDaysAgo(0, 12), contextType: 'patch', patchPath: 'patches/drift-in-list.md' }),
      thread({ id: 'dd', listedAt: isoDaysAgo(0, 11), contextType: 'patch', patchPath: 'patches/drift-in-list.md', delegatedBy: 'ws/proj/t1' }),
    ]);
    render();
    expect(row('d').querySelector('[data-thread-row-patch-path]')).toBeNull();
    expect(row('dd').querySelector('[data-thread-row-patch-path]')?.textContent).toBe('drift-in-list.md');
    expect(row('t1').querySelector('[data-thread-row-patch-path]')).toBeNull();
  });

  it('[section:d9gykwf8] the trash icon of a row asks in the thread-delete window and deletes the thread', async () => {
    useChatStore.setState({ chatScreen: 'list' });
    const list = threadList([thread({ id: 't1' }), thread({ id: 'x', title: 'Other' })]);
    threads.value = list;
    render();
    await click(row('x').querySelector('button[title="Delete thread"]'));
    expect(list.deleteThread).toHaveBeenCalledWith('x');
    expect(useChatStore.getState().chatScreen).toBe('list');
  });

  it('[ac:ac-wiersz-watku-w-ktorym-trwa-tura-pokaz] a row of an agent thread with a live turn starts with a spinner as its status icon', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([thread(), thread({ id: 'l', title: 'Working', isLive: true, hasUnread: true })]);
    render();
    const icon = statusOf('l');
    expect(icon.getAttribute('data-thread-row-status')).toBe('working');
    expect(icon.getAttribute('title')).toBe('Working');
    expect(icon.querySelector('.animate-spin')).not.toBeNull();
    expect(statusOf('t1').getAttribute('data-thread-row-status')).toBe('idle');
  });

  it('[ac:ac-wiersz-watku-w-ktorym-agent-czeka-na] a row of a thread whose agent waits for an answer starts with a cloud with a question mark instead of the spinner', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([thread(), thread({ id: 'q', title: 'Asking', isLive: true, awaitingInput: true, hasUnread: true })]);
    render();
    const icon = statusOf('q');
    expect(icon.getAttribute('data-thread-row-status')).toBe('needs-input');
    expect(icon.getAttribute('title')).toBe('Needs input');
    expect(icon.querySelector('[data-thread-row-status-question]')?.textContent).toBe('?');
    expect(icon.querySelector('.animate-spin')).toBeNull();
    expect(row('q').textContent).not.toContain('needs input');
  });

  it('[ac:ac-wiersz-watku-ktorego-tura-spoczela-gd] a row of an agent thread whose turn settled unseen starts with a cloud with a dot', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([thread(), thread({ id: 'u', title: 'Settled', hasUnread: true })]);
    render();
    const icon = statusOf('u');
    expect(icon.getAttribute('data-thread-row-status')).toBe('unread');
    expect(icon.getAttribute('title')).toBe('Unread');
    expect(icon.querySelector('[data-thread-row-status-dot]')).not.toBeNull();
    expect(row('t1').querySelector('[data-thread-row-status-dot]')).toBeNull();
  });

  it('[ac:ac-wiersz-watku-przeczytanego-w-ktorym-n] a row of a read agent thread without a live turn starts with the plain cloud, without a hint', () => {
    useChatStore.setState({ chatScreen: 'list' });
    threads.value = threadList([thread()]);
    render();
    const icon = statusOf('t1');
    expect(icon.getAttribute('data-thread-row-status')).toBe('idle');
    expect(icon.getAttribute('title')).toBeNull();
    expect(icon.querySelector('svg')).not.toBeNull();
    expect(icon.querySelector('[data-thread-row-status-dot]')).toBeNull();
    expect(icon.querySelector('[data-thread-row-status-question]')).toBeNull();
    expect(icon.querySelector('.animate-spin')).toBeNull();
  });

  it('[section:2xghiewo] the row of the thread remembered in the store is highlighted', () => {
    useChatStore.setState({ chatScreen: 'list', chatThreadId: 't2' });
    threads.value = threadList([thread(), thread({ id: 't2', title: 'Second thread' })]);
    render();
    expect(row('t2').getAttribute('data-active')).toBe('true');
    expect(row('t1').getAttribute('data-active')).toBeNull();
  });
});

describe('header — system prompt preview', () => {

  it('[ac:ac-ikona-filetext-w-headerze-chatoverlay] the FileText icon swaps the message list for the system prompt, fetched lazily once per thread', async () => {
    chat.value = chatValue({ messages: [{ id: 'm1', role: 'user', blocks: [{ type: 'text', text: 'hello there', isStreaming: false }], timestamp: '', isStreaming: false }] });
    render();
    expect(api.calls.filter((c) => c.url.endsWith('/system-prompt'))).toHaveLength(0);
    expect(host.textContent).toContain('hello there');

    const toggle = host.querySelector('button[aria-label="Show system prompt"]');
    await click(toggle);
    expect(api.calls.filter((c) => c.url === '/api/threads/t1/system-prompt')).toHaveLength(1);
    expect(toggle!.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[aria-label="System prompt"]')).not.toBeNull();
    expect(host.textContent).not.toContain('hello there');

    // Back to the list, then open again: served from the per-thread cache.
    await click(toggle);
    expect(host.textContent).toContain('hello there');
    await click(toggle);
    expect(api.calls.filter((c) => c.url.endsWith('/system-prompt'))).toHaveLength(1);
  });

  it('[ac:ac-toggle-podgladu-system-promptu-jest-d] the preview toggle is disabled with a tooltip before the first turn, and sending from the composer in preview mode returns to the stream', async () => {
    threads.value = threadList([thread({ hasSystemPrompt: false })]);
    render();
    let toggle = host.querySelector('button[aria-label="Show system prompt"]') as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.parentElement!.getAttribute('title')).toBe('System prompt will be rendered after the first message');

    threads.value = threadList([thread({ hasSystemPrompt: true })]);
    rerender();
    toggle = host.querySelector('button[aria-label="Show system prompt"]') as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    await click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    // The composer stays under the preview; sending closes the preview.
    type('next question');
    await click(byTitle('Send (↵)'));
    expect(chat.value.sendMessage).toHaveBeenCalledWith('next question', [], null, null);
    expect(host.querySelector('button[aria-label="Show system prompt"]')!.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('[aria-label="System prompt"]')).toBeNull();
  });
});

describe('composer', () => {
  it('[ac:ac-context-indicator-w-overlayu-czatu-po] the context chip shows the page currently open', () => {
    route.matches = [{ routeId: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'modules/m53.md' } }];
    render();
    const chip = host.querySelector('[title="modules/m53.md"]');
    expect(chip).not.toBeNull();
    expect(chip!.textContent).toContain('modules/m53.md');
  });

  it('[section:impolq96] X on the context chip detaches that path only — another page brings the chip back, returning to the detached one does not', async () => {
    route.matches = [{ routeId: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'a.md' } }];
    render();
    await click(host.querySelector('button[aria-label="Detach current page"]'));
    expect(host.querySelector('[title="a.md"]')).toBeNull();
    route.matches = [{ routeId: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'b.md' } }];
    rerender();
    expect(host.querySelector('[title="b.md"]')).not.toBeNull();
    route.matches = [{ routeId: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'a.md' } }];
    rerender();
    expect(host.querySelector('[title="a.md"]')).toBeNull();
  });

  it('[ac:ac-przycisk-abort-w-inputarea-przerywa-t] the Stop button of the input area aborts the running turn (the hook posts to /api/chat/abort)', async () => {
    chat.value = chatValue({ isStreaming: true });
    render();
    await click(byTitle('Stop'));
    expect(chat.value.abort).toHaveBeenCalledTimes(1);
    expect(CHAT_ENDPOINTS.abort.endsWith('/chat/abort')).toBe(true);
  });

  it('[ac:ac-composer-pozostaje-odblokowany-podczas-s] the composer stays unlocked during a stream, and Send queues the message (POST /api/chat/queue/:threadId) instead of starting a stream', async () => {
    chat.value = chatValue({ isStreaming: true });
    render();
    expect(host.querySelector('[data-composer]')!.getAttribute('data-disabled')).toBe('false');
    expect(composer.props!.placeholder).toBe('Queue a message…');
    type('one more thing');
    await click(byTitle('Queue (↵)'));
    expect(chat.value.queueMessage).toHaveBeenCalledWith('one more thing');
    expect(chat.value.sendMessage).not.toHaveBeenCalled();
    expect(composer.text).toBe('');
    expect(CHAT_ENDPOINTS.queue('t1').endsWith('/chat/queue/t1')).toBe(true);
  });

  it('[ac:ac-composer-pozwala-wyslac-wiadomosc-z-p] an empty composer can send when at least one annotation is attached', async () => {
    const ann = { id: 'a1', text: 'the quoted part', comment: '', page: 'a.md', range: { from: 1, to: 5 } };
    render();
    const send = () => byTitle('Send (↵)') as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    act(() => useChatStore.setState({ annotations: [ann] }));
    expect(send().disabled).toBe(false);
    await click(send());
    expect(chat.value.sendMessage).toHaveBeenCalledWith('', [ann], null, null);
  });

  it('[ac:ac-adnotacje-sa-czyszczone-po-pomyslnym] sending a message takes the annotations along and clears them from the panel', async () => {
    const ann = { id: 'a1', text: 'quoted', comment: 'why?', page: 'a.md', range: { from: 1, to: 5 } };
    useChatStore.setState({ annotations: [ann] });
    render();
    expect(host.textContent).toContain('Annotations (1)');
    type('see the annotation');
    await click(byTitle('Send (↵)'));
    expect(chat.value.sendMessage).toHaveBeenCalledWith('see the annotation', [ann], null, null);
    expect(useChatStore.getState().annotations).toEqual([]);
    expect(host.textContent).not.toContain('Annotations (');
  });

  it('[ac:ac-nawigacja-miedzy-stronami-zachowuje-a] navigating to another page keeps the annotations collected on other pages', () => {
    const ann = { id: 'a1', text: 'quoted', comment: '', page: 'a.md', range: { from: 1, to: 5 } };
    useChatStore.setState({ annotations: [ann] });
    route.matches = [{ routeId: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'a.md' } }];
    render();
    route.matches = [{ routeId: '/space/$rootId/$', params: { rootId: 'pages', _splat: 'b.md' } }];
    rerender();
    expect(useChatStore.getState().annotations).toEqual([ann]);
    expect(host.textContent).toContain('Annotations (1)');
  });

  it('[ac:ac-po-przerwaniu-tury-teksty-skasowanej] after the turn is aborted the cleared queue texts return to the composer, merged', () => {
    chat.value = chatValue({ isStreaming: true });
    render();
    type('draft in progress');
    // What the hook calls with the abort response body's `clearedTexts`.
    act(() => chat.opts!.onQueueCleared!(['first queued', 'second queued']));
    expect(composer.text).toBe('first queued\n\nsecond queued\n\ndraft in progress');
  });

  it('[section:impolq96] another client of the thread gets the cleared texts back from the `queue_cleared` event the same way', () => {
    render();
    act(() => chat.opts!.onQueueCleared!(['queued elsewhere']));
    expect(composer.text).toBe('queued elsewhere');
    expect((byTitle('Send (↵)') as HTMLButtonElement).disabled).toBe(false);
  });

  it('[ac:ac-ten-sam-cwd-przy-zresetowanej-bazie-ten] a stale chatThreadId (the thread read answers 404) is self-healed: the store drops it and the overlay opens the thread list', () => {
    useChatStore.setState({ chatThreadId: 'gone' });
    threads.value = threadList([]);
    render();
    act(() => chat.opts!.onThreadMissing!());
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(chat.opts!.threadId).toBeNull();
    expect(host.querySelector('[data-thread-list-screen]')).not.toBeNull();
    expect(host.querySelector('[data-composer]')).toBeNull();
    expect(host.textContent).toContain('No previous conversations');
  });
});

describe('thread seeded with a prompt', () => {
  it('[ac:ac-klik-fix-it-with-agent-w-giterrorrecov] [section:m05seedthr] the seeded-thread action opens a closed chat on no current thread and sends the prompt as a visible user message', () => {
    useChatStore.setState({ chatOpen: false, chatThreadId: 't1' });
    render();
    expect(host.querySelector('aside')).toBeNull();
    act(() => useChatStore.getState().startSeededThread('Please fix the push safely.', { autoSubmit: true }));
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(useChatStore.getState().chatOpen).toBe(true);
    // No thread founded on the client: the server creates a plain `chat` thread on the first message.
    expect(useChatStore.getState().chatThreadId).toBeNull();
    expect(chat.opts!.threadId).toBeNull();
    expect(chat.value.sendMessage).toHaveBeenCalledWith('Please fix the push safely.', [], null, null);
    expect(composer.text).toBe('');
  });
});

describe('model settings popover', () => {
  it('[ac:ac-picker-modelu-w-composerze-pokazuje-m] the picker lists the models in the order GET /api/chat/config served them', async () => {
    render();
    await openSettings();
    expect(modelRows().map((b) => b.querySelector('div')!.textContent)).toEqual(['Sonnet 4.6', 'Opus 5.5', 'Haiku 4.5']);
  });

  it('[ac:ac-popover-ustawien-modelu-pokazuje-togg] the Plan Mode toggle is unavailable until the probe confirms both preset groups are enforceable', async () => {
    const toggle = () => byText('Plan mode OFF') as HTMLButtonElement;
    cfg.chatConfig = { ...CONFIG, planModeEnforceable: undefined };
    render();
    await openSettings();
    expect(toggle().disabled).toBe(true);
    expect(toggle().getAttribute('title')).toBe('Checking whether plan mode can be enforced…');

    cfg.chatConfig = { ...CONFIG, planModeEnforceable: false };
    rerender();
    expect(toggle().disabled).toBe(true);

    cfg.chatConfig = CONFIG;
    rerender();
    expect(toggle().disabled).toBe(false);
    // A strong signal, not a promise of a read-only turn.
    expect(toggle().textContent).toContain('not a read-only guarantee');
    await click(toggle());
    expect(byText('Plan mode ON')).not.toBeNull();
  });

  it('[ac:ac-popover-ustawien-modelu-pokazuje-togg] in a thread whose value knows plan mode (posture tracks or pinned) the toggle waits for the probe', async () => {
    for (const planPosture of ['tracks', 'pinned'] as const) {
      useChatStore.setState({ chatThreadId: 't1' });
      threads.value = threadList([thread({ id: 't1', planPosture })]);
      cfg.chatConfig = { ...CONFIG, planModeEnforceable: undefined };
      render();
      await openSettings();
      const toggle = byText('Plan mode OFF') as HTMLButtonElement;
      expect(toggle, planPosture).not.toBeNull();
      expect(toggle.disabled, planPosture).toBe(true);
      cfg.chatConfig = CONFIG;
      rerender();
      expect((byText('Plan mode OFF') as HTMLButtonElement).disabled, planPosture).toBe(false);
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it('[ac:ac-w-watku-wartosci-code-reader-popover] in a codebase_chat thread (planPosture unavailable) the popover has no plan-mode toggle — absent, not greyed out', async () => {
    useChatStore.setState({ chatThreadId: 't1' });
    threads.value = threadList([thread({ id: 't1', contextType: 'codebase_chat', planPosture: 'unavailable' })]);
    render();
    await openSettings();
    expect(host.textContent).toContain('Model');
    expect(host.textContent).toContain('Thinking level');
    expect(host.textContent).not.toContain('Plan mode');
    expect(byText('Plan mode OFF')).toBeNull();
    expect(byText('Plan mode ON')).toBeNull();
    const sections = [...host.querySelectorAll('div.uppercase')]
      .map((d) => d.childNodes[0]?.textContent?.trim() ?? '')
      .filter(Boolean);
    expect(sections).toEqual(['Model', 'Thinking level']);
    // The posture is read from the field, not the slug: the same value with posture `tracks` shows it.
    threads.value = threadList([thread({ id: 't1', contextType: 'codebase_chat', planPosture: 'tracks' })]);
    rerender();
    expect(byText('Plan mode OFF')).not.toBeNull();
  });

  it('before the first thread the popover reads the posture of the project default value: no toggle when it is unavailable (code-reader-context rev-0001)', async () => {
    useChatStore.setState({ chatThreadId: null });
    threads.value = threadList([]);
    cfg.chatConfig = { ...CONFIG, defaultPlanPosture: 'unavailable' };
    render();
    await openSettings();
    expect(host.textContent).toContain('Model');
    expect(byText('Plan mode OFF')).toBeNull();
    cfg.chatConfig = { ...CONFIG, defaultPlanPosture: 'tracks' };
    rerender();
    expect(byText('Plan mode OFF')).not.toBeNull();
  });

  it('[ac:ac-ui-czatu-nie-ma-zadnej-kontrolki-agen] neither the composer nor the popover offers a control for agent.disableDirectFilesystemAccess', async () => {
    render();
    await openSettings();
    expect(host.textContent).not.toMatch(/direct file access|disableDirectFilesystemAccess|file access|filesystem/i);
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    // The popover's sections are the turn's controls only.
    expect(host.textContent).toContain('Model');
    expect(host.textContent).toContain('Thinking level');
    expect(host.textContent).toContain('Plan mode');
  });

  it('[ac:ac-gdy-activethread-lastsessionid-null-k] on a thread with a session model and thinking are disabled with the library reason as tooltip, thinking covers effort, Plan Mode stays active', async () => {
    threads.value = threadList([
      thread({
        lastSessionId: 'sess-1',
        initialArchitectureConfig: { model: 'opus-5.5', architectureConfig: { claude_thinking: 'adaptive', claude_effort: 'high' } },
      }),
    ]);
    render();
    await openSettings();
    for (const row of modelRows()) {
      expect(row.disabled).toBe(true);
      expect(row.getAttribute('title')).toBe('Model is fixed for this session');
    }
    // opus-5.5 is adaptive-only: no 'Off' level is offered at all.
    expect(buttons().find((b) => b.textContent === 'Off')).toBeUndefined();
    const levels = ['Low', 'Medium', 'High', 'Max'].map((l) => buttons().find((b) => b.textContent === l)!);
    for (const b of levels) {
      expect(b.disabled).toBe(true);
      expect(b.getAttribute('title')).toBe('Reasoning is fixed for this session');
    }
    // One reasoning control: the popover's sections are model, thinking and plan mode — no effort control.
    const sections = [...host.querySelectorAll('div.uppercase')]
      .map((d) => d.childNodes[0]?.textContent?.trim() ?? '')
      .filter(Boolean);
    expect(sections).toEqual(['Model', 'Thinking level', 'Plan mode']);
    expect((byText('Plan mode OFF') as HTMLButtonElement).disabled).toBe(false);
  });

  it('[ac:ac-po-createthread-lastsessionid-null-ko] after createThread (lastSessionId === null) model and thinking are editable again', async () => {
    threads.value = threadList([
      thread({
        lastSessionId: 'sess-1',
        initialArchitectureConfig: { model: 'opus-5.5', architectureConfig: { claude_thinking: 'adaptive', claude_effort: 'high' } },
      }),
    ]);
    render();
    await click(byTitle('New conversation'));
    rerender();
    await openSettings();
    for (const row of modelRows()) expect(row.disabled).toBe(false);
    expect((buttons().find((b) => b.textContent === 'Low') as HTMLButtonElement).disabled).toBe(false);
  });

  it('[ac:ac-swiezy-watek-initialarchitectureconfi] a fresh thread (no turn-1 snapshot) inherits the current global model and thinking', async () => {
    useChatStore.setState({ model: 'sonnet-4.6', thinking: 'high' });
    threads.value = threadList([thread({ initialArchitectureConfig: null })]);
    render();
    expect(useChatStore.getState().model).toBe('sonnet-4.6');
    expect(settingsLabel()).toContain('Sonnet 4.6');
    expect(settingsLabel()).toContain('thinking: high');
  });

  it('[ac:ac-nowy-watek-bez-zapamietanego-wyboru-p] a new thread without a remembered choice shows the defaultEffort of the chat config route in the thinking control', async () => {
    useChatStore.setState({ chatThreadId: null, thinking: null });
    threads.value = threadList([]);
    // Deliberately not `medium`: the level comes from the payload, not from a client copy.
    cfg.chatConfig = { ...CONFIG, defaultEffort: 'high' };
    render();
    expect(settingsLabel()).toContain('thinking: high');
    expect(chat.opts?.thinking).toBe('high');
    await openSettings();
    // The active level is the one painted with the accent.
    const styleOf = (label: string) => buttons().find((b) => b.textContent === label)!.getAttribute('style') ?? '';
    expect(styleOf('High')).toContain('var(--c-accent)');
    expect(styleOf('Medium')).not.toContain('var(--c-accent)');
    // Nothing is remembered until the user picks a level.
    expect(useChatStore.getState().thinking).toBeNull();
  });

  it('[ac:ac-nowy-watek-bez-zapamietanego-wyboru-p] while the config is loading no level is shown or sent', () => {
    useChatStore.setState({ chatThreadId: null, thinking: null });
    threads.value = threadList([]);
    cfg.chatConfig = undefined;
    render();
    expect(chat.opts?.thinking).toBeNull();
  });

  it('[ac:ac-dla-modelu-z-adaptive-true-kontrolka] for a model with adaptive: true the thinking control does not offer off; for one with adaptive: false it does', async () => {
    useChatStore.setState({ chatThreadId: null, model: 'opus-5.5', thinking: null });
    threads.value = threadList([]);
    render();
    await openSettings();
    expect(buttons().find((b) => b.textContent === 'Off')).toBeUndefined();
    expect(buttons().find((b) => b.textContent === 'Low')).toBeDefined();
    // Switch to a model whose class is not adaptive: off is offered again.
    await click(modelRows().find((b) => b.textContent?.includes('Haiku 4.5'))!);
    expect(buttons().find((b) => b.textContent === 'Off')).toBeDefined();
  });

  it('[ac:ac-dla-modelu-z-adaptive-true-kontrolka] a remembered off is dropped back to the server default when the selected model is adaptive-only', async () => {
    useChatStore.setState({ chatThreadId: null, model: 'haiku-4.5', thinking: 'off' });
    threads.value = threadList([]);
    render();
    expect(settingsLabel()).toContain('thinking: off');
    await openSettings();
    await click(modelRows().find((b) => b.textContent?.includes('Opus 5.5'))!);
    expect(useChatStore.getState().thinking).toBeNull();
    expect(settingsLabel()).toContain('thinking: medium');
    expect(chat.opts?.thinking).toBe('medium');
  });

  it('[ac:ac-wybor-off-w-kontrolce-thinking-wysyla] choosing Off in the control hands the turn hook the explicit level off', async () => {
    useChatStore.setState({ chatThreadId: null, model: 'haiku-4.5', thinking: null });
    threads.value = threadList([]);
    render();
    await openSettings();
    await click(buttons().find((b) => b.textContent === 'Off')!);
    expect(useChatStore.getState().thinking).toBe('off');
    expect(chat.opts?.thinking).toBe('off');
    expect(settingsLabel()).toContain('thinking: off');
  });

  it('[ac:ac-po-przelaczeniu-na-zablokowany-watek] switching to a locked thread shows its turn-1 snapshot from the thread LIST projection, not the global value nor the detail', () => {
    useChatStore.setState({ chatThreadId: 't2', model: 'opus-5.5', thinking: 'high' });
    threads.value = threadList([
      thread({
        id: 't2',
        lastSessionId: 'sess-2',
        initialArchitectureConfig: {
          model: 'haiku-4.5',
          architectureConfig: { claude_thinking: 'enabled', claude_thinking_budget: 2048 },
        },
      }),
    ]);
    // The detail fetched for the same thread carries something else — the list wins.
    chat.value = chatValue({
      activeThreadMeta: thread({
        id: 't2',
        lastSessionId: 'sess-2',
        initialArchitectureConfig: { model: 'sonnet-4.6', architectureConfig: {} },
      }),
    });
    render();
    expect(useChatStore.getState().model).toBe('haiku-4.5');
    expect(useChatStore.getState().thinking).toBe('low');
    expect(settingsLabel()).toContain('Haiku 4.5');
    expect(settingsLabel()).toContain('thinking: low');
  });

  it('[ac:ac-watek-wznawiajacy-ktorego-tura-1-usta] a resumed thread whose turn 1 used an alias no longer listed shows that snapshot value in the hard-disabled control, not a substitute', async () => {
    useChatStore.setState({ model: 'opus-5.5' });
    threads.value = threadList([
      thread({
        lastSessionId: 'sess-1',
        initialArchitectureConfig: { model: 'opus-4.1', architectureConfig: {} },
      }),
    ]);
    render();
    expect(useChatStore.getState().model).toBe('opus-4.1');
    expect(settingsLabel()).toContain('Opus 4.1');
    await openSettings();
    const retired = modelRows().find((b) => b.textContent?.includes('Opus 4.1'))!;
    expect(retired.textContent).toContain('No longer offered');
    expect(retired.disabled).toBe(true);
    expect(chat.opts!.model).toBe('opus-4.1');
  });
});

describe('message list — turn state (M53 Stan tury w UI)', () => {
  const history = (prefix: string, length: number) =>
    Array.from({ length }, (_, i) => ({
      id: `${prefix}${i}`,
      role: i % 2 ? 'assistant' : 'user',
      blocks: [{ type: 'text', text: `${prefix}-${String(i).padStart(4, '0')}`, isStreaming: false }],
      timestamp: '',
      isStreaming: false,
    }));
  const shownOf = (prefix: string) => () => host.textContent?.match(new RegExp(`${prefix}-\\d{4}`, 'g')) ?? [];
  const scrollListToTop = () => {
    const list = host.querySelector('[data-chat-message-list]') as HTMLDivElement;
    list.scrollTop = 0;
    act(() => {
      list.dispatchEvent(new Event('scroll'));
    });
  };

  it('[ac:ac-starsze-wiadomosci-watku-z-bardzo-dlu] older messages of a thread with a very long history load into the overlay as the list is scrolled up', () => {
    const messages = history('msg', 130);
    const userPlanModes: boolean[] = [];
    userPlanModes[40] = true; // user message #40 of the thread = msg-0080
    chat.value = chatValue({ messages, userPlanModes });
    render();
    const shown = shownOf('msg');

    // The newest window only — and only it is batched and rendered.
    expect(shown()).toHaveLength(HISTORY_WINDOW);
    expect(shown()[0]).toBe('msg-0070');
    expect(shown()[shown().length - 1]).toBe('msg-0129');
    expect(host.querySelector('[data-older-messages]')?.getAttribute('data-older-messages')).toBe('70');
    expect(rendered.blocks.some((b) => b.text === 'msg-0069')).toBe(false);
    // Per-user metadata stays indexed over the whole thread, hidden prefix included.
    expect(rendered.blocks.find((b) => b.text === 'msg-0080')?.planMode).toBe(true);
    expect(rendered.blocks.find((b) => b.text === 'msg-0082')?.planMode).toBe(false);

    // A streamed delta batches the visible slice, not the hidden history.
    batched.count = 0;
    chat.value = chatValue({ messages: [...messages], userPlanModes });
    rerender();
    expect(batched.count).toBe(HISTORY_WINDOW);

    // Scrolled to the top: the next older window is added above.
    scrollListToTop();
    expect(shown()).toHaveLength(2 * HISTORY_WINDOW);
    expect(shown()[0]).toBe('msg-0010');

    // A message arriving in a live turn does not re-hide what was revealed.
    const withNew = [...messages, ...history('msg', 131).slice(130)];
    chat.value = chatValue({ messages: withNew, userPlanModes });
    rerender();
    expect(shown()).toHaveLength(2 * HISTORY_WINDOW + 1);
    expect(shown()[0]).toBe('msg-0010');
    expect(shown()[shown().length - 1]).toBe('msg-0130');
    expect(host.querySelector('[data-older-messages]')?.getAttribute('data-older-messages')).toBe('10');

    scrollListToTop();
    expect(shown()).toHaveLength(131);
    expect(shown()[0]).toBe('msg-0000');
    expect(host.querySelector('[data-older-messages]')).toBeNull();
  });

  it('[ac:ac-starsze-wiadomosci-watku-z-bardzo-dlu] a thread switch starts from the newest window, even on its first render', () => {
    chat.value = chatValue({ messages: history('msg', 130) });
    render();
    scrollListToTop();
    scrollListToTop();
    expect(shownOf('msg')()).toHaveLength(130);

    // Switch to another long thread: its older history never mounts, not even for one frame.
    rendered.blocks = [];
    act(() => {
      chat.value = chatValue({ messages: history('oth', 130) });
      useChatStore.setState({ chatThreadId: 't2' });
    });
    expect(shownOf('oth')()).toHaveLength(HISTORY_WINDOW);
    expect(shownOf('oth')()[0]).toBe('oth-0070');
    expect(rendered.blocks.some((b) => b.text === 'oth-0069')).toBe(false);

    // Back to the first thread: newest window again, not the window revealed before.
    act(() => {
      chat.value = chatValue({ messages: history('msg', 130) });
      useChatStore.setState({ chatThreadId: 't1' });
    });
    expect(shownOf('msg')()).toHaveLength(HISTORY_WINDOW);
    expect(shownOf('msg')()[0]).toBe('msg-0070');
  });

  it('[ac:ac-wskaznik-holdu-pokazuje-wygasniecie-s] the hold-cap ending is drawn as its own line, worded by the server counters, apart from a user abort', () => {
    const detail = 'background hold expired after 300000ms with 1 subagent delegation(s) still running';
    chat.value = chatValue({ holdEnding: { kind: 'hold-expired', abandoned: 0, detail } });
    render();
    let line = host.querySelector('[data-hold-ending]');
    expect(line?.getAttribute('data-hold-ending')).toBe('hold-expired');
    expect(line?.textContent).toBe(detail);

    chat.value = chatValue({ holdEnding: { kind: 'user-abort', abandoned: 1 } });
    rerender();
    line = host.querySelector('[data-hold-ending]');
    expect(line?.getAttribute('data-hold-ending')).toBe('user-abort');
    expect(line?.textContent).toBe('stopped by you — 1 background task abandoned');
  });
});

/**
 * 2.1.88 (M53 `64xb1u7b`) — the bar above the composer follows the thread
 * value's row of the project registry, as `GET /api/config` → `contextTypeRows`
 * hands it (here: the rows the server derives from the real registry).
 */
describe('ChatOverlay — the artifact bar above the composer, by registry row (2.1.88)', () => {
  const ROWS = contextTypeShellRowsFor({ has: () => true });
  const bars = () => Array.from(host.querySelectorAll('[data-testid="context-link-bar"]')).map((b) => b.textContent?.trim());
  const show = (over: Partial<ChatThreadMeta>, rows: unknown = ROWS) => {
    cfg.projectConfig = { contextTypeRows: rows };
    threads.value = threadList([thread(over)]);
    render();
  };

  it('[ac:ac-belka-context-link-nad-composerem-pok] the bar links the artifact the row\'s `Wątek` column names, labelled by its kind', () => {
    show({ contextType: 'chat', planPath: 'cleanup.md' });
    expect(bars()).toEqual(['Plan: Cleanup auth']);
    act(() => root.unmount());
    root = createRoot(host);

    show({ contextType: 'codebase_chat', briefPath: 'v1-to-v2.md' });
    expect(bars()).toEqual(['Brief: Release notes']);
    act(() => root.unmount());
    root = createRoot(host);

    // A patch thread that also carries a plan: one bar, the patch its row names.
    artifacts.asked = [];
    show({ contextType: 'patch', patchPath: 'drift.md', planPath: 'cleanup.md' });
    expect(bars()).toEqual(['Patch: Drift fix']);
    expect(artifacts.asked).toContain('patch:drift.md');
    expect(artifacts.asked).not.toContain('plan:cleanup.md');
    act(() => root.unmount());
    root = createRoot(host);

    // A value no code names: the bar comes from its row and the label from the column's kind.
    show({ contextType: 'review' as ChatThreadMeta['contextType'], briefPath: 'v1-to-v2.md' }, [
      ...ROWS,
      { value: 'review', thread: { column: 'brief_path', artifactKind: 'brief' }, shell: 'overlay' },
    ]);
    expect(bars()).toEqual(['Brief: Release notes']);
    expect(host.querySelector('aside')?.getAttribute('data-shell')).toBe('overlay');
  });

  it('[ac:ac-belka-context-link-nie-renderuje-sie] no bar in a thread whose value has `Wątek: —` (pages_reader), even when the thread carries a plan; none for a value with no row', () => {
    expect(ROWS.find((r) => r.value === 'pages_reader')?.thread).toBeNull();
    show({ contextType: 'pages_reader', planPath: 'cleanup.md' });
    expect(bars()).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);

    show({ contextType: 'unknown' as ChatThreadMeta['contextType'], planPath: 'cleanup.md', briefPath: 'v1-to-v2.md' });
    expect(bars()).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);

    show({ contextType: 'chat', planPath: null });
    expect(bars()).toEqual([]);
  });

  /**
   * 2.2.8 (M36 `m36bind01`, criterion 6-01) — the one vanish rule: a thread
   * whose plan, brief or patch was moved or deleted opens with the
   * missing-artifact banner; the reference stays on the thread.
   */
  it('a thread pointing at a deleted or moved plan, brief or patch opens with the missing-artifact banner', async () => {
    const banner = () => host.querySelector('[data-testid="context-link-bar"][data-missing-artifact]');
    const markMissing = async (...keys: string[]) => {
      missingErrors.clear();
      artifacts.missing = new Set(keys);
      for (const k of keys) missingErrors.set(k, await missingRead(k));
    };
    try {
      await markMissing('plan:gone.md');
      show({ contextType: 'chat', planPath: 'gone.md' });
      expect(bars()).toEqual(['Plan not found (moved or deleted)']);
      expect(banner()?.getAttribute('role')).toBe('alert');
      expect(banner()?.getAttribute('data-missing-artifact')).toBe('turns');
      act(() => root.unmount());
      root = createRoot(host);

      await markMissing('brief:gone.md');
      show({ contextType: 'codebase_chat', briefPath: 'gone.md' });
      expect(bars()).toEqual(['Brief not found (moved or deleted)']);
      expect(banner()?.getAttribute('data-missing-artifact')).toBe('turns');
      act(() => root.unmount());
      root = createRoot(host);

      // Required anchoring (the `patch` row): the banner says no new turn until the file is back.
      await markMissing('patch:gone.md');
      show({ contextType: 'patch', patchPath: 'gone.md' });
      expect(bars()).toEqual(['Patch not found (moved or deleted) — no new turn until the file is back']);
      expect(banner()?.getAttribute('data-missing-artifact')).toBe('blocks-turns');
      act(() => root.unmount());
      root = createRoot(host);

      // The file is back: the plain bar, no banner.
      await markMissing();
      show({ contextType: 'patch', patchPath: 'gone.md' });
      expect(bars()).toEqual(['Patch: Drift fix']);
      expect(banner()).toBeNull();
    } finally {
      missingErrors.clear();
      artifacts.missing = new Set();
    }
  });
});

describe('composer — no hard-sandbox message (2.1.167)', () => {
  it('the composer never shows a hard-sandbox message: SANDBOX_REQUIRED is gone (M53 `ie5g78h8`)', () => {
    render();
    expect(host.querySelector('[data-composer-notice]')).toBeNull();
    expect(host.textContent ?? '').not.toContain('needs a hard file sandbox');
  });
});

/**
 * M53 `9fg6yjcp` / `wraq0g4h` / `64xb1u7b` — the shell branches on the thread's
 * kind before the context-type registry: `agent` keeps the conversation, any
 * other kind gets the header and the two contribution points of its module.
 */
describe('ChatOverlay — branching on the thread kind', () => {
  const ROWS = contextTypeShellRowsFor({ has: () => true });
  const workflowThread = (over: Partial<ChatThreadMeta> = {}) =>
    thread({
      id: 'w1',
      title: 'Run brief-implementation',
      kind: 'workflow',
      planPosture: null,
      hasSystemPrompt: false,
      messageCount: 0,
      ...over,
    });
  const contributeWorkflow = () => {
    kinds.rows = [
      {
        kind: 'workflow',
        PanelBody: ({ thread: t }: { thread: ChatThreadMeta }) => createElement('div', { 'data-workflow-panel': t.id }, `Run panel of ${t.id}`),
      },
    ];
  };
  const openWorkflow = (over: Partial<ChatThreadMeta> = {}) => {
    cfg.projectConfig = { contextTypeRows: ROWS };
    useChatStore.setState({ chatThreadId: 'w1' });
    threads.value = threadList([workflowThread(over), thread({ id: 't1' })]);
    render();
  };

  it('[ac:ac-otwarty-w-overlayu-watek-rodzaju-work] a workflow thread shows no composer of the shell — the header and the panel body its module contributes', () => {
    contributeWorkflow();
    openWorkflow();
    expect(host.querySelector('aside')?.getAttribute('data-thread-kind')).toBe('workflow');
    expect(host.querySelector('[data-composer]')).toBeNull();
    expect(byTitle('Send (↵)')).toBeNull();
    expect(byTitle('Queue (↵)')).toBeNull();
    expect(byTitle('Stop')).toBeNull();
    expect(host.querySelector('[data-chat-message-list]')).toBeNull();
    // The header stays.
    expect(host.querySelector('[data-thread-title]')?.textContent).toContain('Run brief-implementation');
    expect(byTitle('New conversation')).not.toBeNull();
    expect(byTitle('Close chat')).not.toBeNull();
    // Under it: the module's panel body, given the thread.
    const body = host.querySelector('[data-thread-kind-body="workflow"]');
    expect(body).not.toBeNull();
    expect(body!.querySelector('[data-workflow-panel="w1"]')?.textContent).toBe('Run panel of w1');
  });

  it('[ac:ac-otwarty-w-overlayu-watek-rodzaju-work] a workflow thread of a kind no module fills gets an empty body, still without the composer, even while a turn reads as busy', () => {
    chat.value = chatValue({ isStreaming: true });
    openWorkflow();
    expect(host.querySelector('[data-thread-kind-body="workflow"]')?.childElementCount).toBe(0);
    expect(host.querySelector('[data-composer]')).toBeNull();
    expect(byTitle('Stop')).toBeNull();
  });

  it('[ac:ac-otwarty-w-overlayu-watek-rodzaju-work-2] a workflow thread has no bar of a linked artifact, whatever paths and registry rows say', () => {
    contributeWorkflow();
    openWorkflow({ contextType: 'chat', planPath: 'cleanup.md', briefPath: 'v1-to-v2.md' });
    expect(host.querySelector('[data-testid="context-link-bar"]')).toBeNull();
    expect(artifacts.asked).toEqual([]);
    // The same paths in an agent thread do give the bar — the branch, not the row, removed it.
    act(() => root.unmount());
    root = createRoot(host);
    useChatStore.setState({ chatThreadId: 't1' });
    threads.value = threadList([thread({ id: 't1', contextType: 'chat', planPath: 'cleanup.md' })]);
    render();
    expect(host.querySelector('[data-testid="context-link-bar"]')).not.toBeNull();
  });

  it('[ac:ac-w-otwartym-w-overlayu-watku-rodzaju-w] a workflow thread has no plan-mode toggle — no model-settings popover to hold it', () => {
    contributeWorkflow();
    openWorkflow();
    expect(byTitle('Model, thinking level, plan mode, context settings')).toBeNull();
    expect(byText('Plan mode OFF')).toBeNull();
    expect(byText('Plan mode ON')).toBeNull();
    expect(host.textContent).not.toContain('Plan mode');
  });

  it('an agent thread keeps the conversation composition', () => {
    contributeWorkflow();
    render();
    expect(host.querySelector('aside')?.getAttribute('data-thread-kind')).toBe('agent');
    expect(host.querySelector('[data-composer]')).not.toBeNull();
    expect(host.querySelector('[data-chat-message-list]')).not.toBeNull();
    expect(host.querySelector('[data-thread-kind-body]')).toBeNull();
    expect(host.querySelector('[data-workflow-panel]')).toBeNull();
  });

  it('[section:oder1nd8] no list-row decoration by kind: a row keeps the shell\'s status icon and nothing a kind\'s module would add, even if a row of the slot carried such components', () => {
    kinds.rows = [
      {
        kind: 'workflow',
        RowDecoration: () => createElement('span', { 'data-workflow-badge': '' }, 'running'),
        RowStatusIcon: () => createElement('span', { 'data-workflow-status-icon': '' }),
      },
    ];
    threads.value = threadList([workflowThread(), thread({ id: 't1', title: 'First thread' })]);
    useChatStore.setState({ chatScreen: 'list' });
    render();
    const first = (id: string) => host.querySelector(`[data-thread-row="${id}"]`)!.firstElementChild!;
    expect(host.querySelector('[data-workflow-badge]')).toBeNull();
    expect(host.querySelector('[data-workflow-status-icon]')).toBeNull();
    expect(first('w1').getAttribute('data-thread-row-status')).toBe('idle');
    expect(first('t1').getAttribute('data-thread-row-status')).toBe('idle');
  });

  it('[ac:ac-strzalka-w-naglowku-otwartego-watku-w] the arrow in the header of an open workflow thread switches the overlay to the thread list', async () => {
    contributeWorkflow();
    openWorkflow();
    expect(byTitle('Back to parent')).toBeNull();
    await click(byTitle('Back to thread list'));
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(useChatStore.getState().chatThreadId).toBe('w1');
    expect(host.querySelector('[data-thread-list-screen]')).not.toBeNull();
    expect(host.querySelector('[data-thread-kind-body]')).toBeNull();
    expect(host.querySelector('[data-thread-row="w1"]')?.getAttribute('data-active')).toBe('true');
  });

  it('a non-agent row looks like a conversation row; child threads are not listed', async () => {
    threads.value = threadList([
      workflowThread(),
      thread({ id: 't1', title: 'First thread' }),
      thread({ id: 'c1', title: 'Builder sub-thread', parentThreadId: 'w1' }),
    ]);
    useChatStore.setState({ chatScreen: 'list' });
    render();
    const rows = [...host.querySelectorAll('[data-thread-kind]')].filter((el) => el.tagName !== 'ASIDE');
    expect(rows.map((r) => r.getAttribute('data-thread-kind'))).toEqual(['workflow', 'agent']);
    expect(rows[0]!.textContent).toContain('Run brief-implementation');
    expect(host.textContent).not.toContain('Builder sub-thread');
  });
});

/**
 * M53 `9fg6yjcp` — a child thread (non-empty `parentThreadId`) opened as a
 * conversation is read-only: the message list renders its history and live turn,
 * there is no composer and no bar above it, and the header leads back to the parent.
 */
describe('ChatOverlay — a child thread opened as a conversation', () => {
  const childThread = (over: Partial<ChatThreadMeta> = {}) =>
    thread({
      id: 'c1',
      title: 'Builder sub-thread',
      parentThreadId: 't1',
      spawnedByToolUseId: 'toolu_1',
      ...over,
    });
  /** A child is never on the list: the overlay resolves it from the thread detail. */
  const openChild = (over: Partial<ChatThreadMeta> = {}, chatOver: Record<string, unknown> = {}) => {
    useChatStore.setState({ chatThreadId: 'c1' });
    threads.value = threadList([thread({ id: 't1', title: 'Parent conversation' })]);
    chat.value = chatValue({
      activeThreadMeta: childThread(over),
      messages: [
        { id: 'm1', role: 'user', blocks: [{ type: 'text', text: 'build unit u6', isStreaming: false }], timestamp: '', isStreaming: false },
      ],
      ...chatOver,
    });
    render();
  };

  it('[ac:ac-watek-dziecko-otwarty-w-overlayu-jako] a child thread has no input field, but its history renders in the message list', () => {
    openChild();
    expect(host.querySelector('[data-chat-message-list]')).not.toBeNull();
    expect(rendered.blocks.some((b) => b.text === 'build unit u6')).toBe(true);
    expect(host.querySelector('[data-composer]')).toBeNull();
    expect(byTitle('Send (↵)')).toBeNull();
    expect(byTitle('Queue (↵)')).toBeNull();
    expect(byTitle('Model, thinking level, plan mode, context settings')).toBeNull();
  });

  it('[ac:ac-watek-dziecko-otwarty-w-overlayu-jako-2] a child thread with a live turn has no Stop button', () => {
    openChild({ isLive: true }, { isStreaming: true });
    expect(host.querySelector('[data-chat-message-list]')).not.toBeNull();
    expect(byTitle('Stop')).toBeNull();
    expect(host.querySelector('[data-composer]')).toBeNull();
  });

  it('[ac:ac-watek-dziecko-otwarty-w-overlayu-jako] a child thread has no bar of a linked artifact either', () => {
    cfg.projectConfig = { contextTypeRows: contextTypeShellRowsFor({ has: () => true }) };
    openChild({ contextType: 'chat', planPath: 'cleanup.md' });
    expect(host.querySelector('[data-testid="context-link-bar"]')).toBeNull();
  });

  it('[ac:ac-akcja-back-to-parent-w-naglowku-watku] "Back to parent" in the header opens the thread named by parentThreadId', async () => {
    openChild();
    expect(host.querySelector('[data-thread-title]')?.textContent).toContain('Builder sub-thread');
    expect(byTitle('Back to thread list')).toBeNull();
    await click(byTitle('Back to parent'));
    expect(useChatStore.getState().chatThreadId).toBe('t1');
  });

  it('a top-level thread has no "Back to parent" and keeps its composer', () => {
    render();
    expect(byTitle('Back to parent')).toBeNull();
    expect(host.querySelector('[data-composer]')).not.toBeNull();
  });

  it('[ac:ac-strzalka-w-naglowku-otwartego-watku-t] the arrow in the header of an open top-level thread switches the overlay to the thread list', async () => {
    render();
    expect(host.querySelector('[data-thread-list-screen]')).toBeNull();
    await click(byTitle('Back to thread list'));
    expect(useChatStore.getState().chatScreen).toBe('list');
    // The thread id stays — the list marks the active row by it.
    expect(useChatStore.getState().chatThreadId).toBe('t1');
    expect(host.querySelector('[data-thread-list-screen]')).not.toBeNull();
    expect(host.querySelector('[data-composer]')).toBeNull();
    expect(host.querySelector('[data-thread-row="t1"]')?.getAttribute('data-active')).toBe('true');
  });
});

/** M53 `2xghiewo` „Przeczytanie”, M05 `7jn1p21d` — the client marks the visible thread read. */
describe('marking the visible thread read', () => {
  let visibility: DocumentVisibilityState = 'visible';
  beforeEach(() => {
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  });
  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  const list = () => threads.value as ReturnType<typeof threadList>;
  const setVisibility = (v: DocumentVisibilityState) =>
    act(() => {
      visibility = v;
      document.dispatchEvent(new Event('visibilitychange'));
    });
  const threadChanged = (threadId: string, change: ThreadChange) =>
    act(() => {
      window.dispatchEvent(new CustomEvent(THREAD_CHANGED_EVENT, { detail: { threadId, change } }));
    });

  it('[ac:ac-wejscie-z-listy-w-watek-z-kropka-niep] entering a thread with an unread dot from the list puts its dot out once back on the list', async () => {
    useChatStore.setState({ chatScreen: 'list', chatThreadId: null });
    threads.value = threadList([thread(), thread({ id: 'u', title: 'Settled', hasUnread: true })]);
    render();
    expect(host.querySelector('[data-thread-row="u"] [data-thread-row-status]')?.getAttribute('data-thread-row-status')).toBe('unread');
    // The list screen marks nothing read.
    expect(list().markRead).not.toHaveBeenCalled();
    await click(host.querySelector('[data-thread-row="u"] button'));
    expect(list().markRead).toHaveBeenCalledWith('u');
    await click(byTitle('Back to thread list'));
    expect(useChatStore.getState().chatScreen).toBe('list');
    // Back on the list the row has the cloud without the dot.
    expect(host.querySelector('[data-thread-row="u"] [data-thread-row-status]')?.getAttribute('data-thread-row-status')).toBe('idle');
    expect(host.querySelector('[data-thread-row="u"] [data-thread-row-status-dot]')).toBeNull();
  });

  it('[ac:ac-tura-ktora-spoczywa-w-watku-ogladanym] a turn settling in the thread watched in a visible tab marks it read again', () => {
    render();
    expect(list().markRead).toHaveBeenCalledTimes(1);
    threadChanged('t1', 'turn-settled');
    expect(list().markRead).toHaveBeenCalledTimes(2);
    expect(list().markRead).toHaveBeenLastCalledWith('t1');
  });

  it('[section:2xghiewo] another change of the thread, or a settle of another thread, marks nothing', () => {
    render();
    expect(list().markRead).toHaveBeenCalledTimes(1);
    threadChanged('t1', 'turn-started');
    threadChanged('t1', 'read');
    threadChanged('t2', 'turn-settled');
    expect(list().markRead).toHaveBeenCalledTimes(1);
  });

  it('[section:2xghiewo] a hidden tab marks nothing — not on entering, not on a settle — and marks the thread when it comes back', () => {
    visibility = 'hidden';
    render();
    threadChanged('t1', 'turn-settled');
    expect(list().markRead).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(list().markRead).toHaveBeenCalledTimes(1);
    expect(list().markRead).toHaveBeenCalledWith('t1');
  });

  it('[section:2xghiewo] a closed overlay or the list screen marks nothing, whatever the tab or the turn does', () => {
    useChatStore.setState({ chatOpen: false });
    render();
    setVisibility('hidden');
    setVisibility('visible');
    threadChanged('t1', 'turn-settled');
    act(() => useChatStore.setState({ chatOpen: true, chatScreen: 'list' }));
    setVisibility('hidden');
    setVisibility('visible');
    threadChanged('t1', 'turn-settled');
    expect(list().markRead).not.toHaveBeenCalled();
  });

  it('[section:2xghiewo] opening the overlay on the thread screen marks the shown thread read', () => {
    useChatStore.setState({ chatOpen: false });
    render();
    expect(list().markRead).not.toHaveBeenCalled();
    act(() => useChatStore.setState({ chatOpen: true }));
    expect(list().markRead).toHaveBeenCalledWith('t1');
  });

  it('[section:2xghiewo] a child thread opened in the overlay is not marked read', () => {
    threads.value = threadList([thread(), thread({ id: 'c1', title: 'Builder sub-thread', parentThreadId: 't1' })]);
    useChatStore.setState({ chatThreadId: 'c1' });
    render();
    threadChanged('c1', 'turn-settled');
    expect(list().markRead).not.toHaveBeenCalled();
  });

  it('[section:2xghiewo] a child thread known only from its async meta is not marked read, before or after the meta arrives', () => {
    // A child has no list row: it resolves only through GET /api/threads/:id (useChat's meta).
    useChatStore.setState({ chatThreadId: 'c1' });
    render();
    expect(list().markRead).not.toHaveBeenCalled();
    chat.value = chatValue({
      activeThreadMeta: thread({ id: 'c1', title: 'Builder sub-thread', parentThreadId: 't1' }),
    });
    rerender();
    threadChanged('c1', 'turn-settled');
    setVisibility('hidden');
    setVisibility('visible');
    expect(list().markRead).not.toHaveBeenCalled();
  });

  it('[section:2xghiewo] a thread beyond the loaded list page is marked once its meta resolves', () => {
    useChatStore.setState({ chatThreadId: 'far' });
    render();
    expect(list().markRead).not.toHaveBeenCalled();
    chat.value = chatValue({ activeThreadMeta: thread({ id: 'far', title: 'Old thread' }) });
    rerender();
    expect(list().markRead).toHaveBeenCalledTimes(1);
    expect(list().markRead).toHaveBeenCalledWith('far');
  });

  it('[section:2xghiewo] a failed mark is swallowed and the next trigger tries again', async () => {
    list().markRead.mockRejectedValueOnce(new Error('offline'));
    render();
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(list().markRead).toHaveBeenCalledTimes(1);
    threadChanged('t1', 'turn-settled');
    expect(list().markRead).toHaveBeenCalledTimes(2);
  });
});

/** M53 `z6vql548` — where the message list stands when a thread is entered. */
describe('entering a thread — scroll position', () => {
  const SCROLL_HEIGHT = 5000;
  /** Layout stand-in: each message/block sits 100 px below the previous one in the list's content. */
  const PLACED = '[data-chat-message-id], [data-chat-block]';
  const contentTop = (el: Element) => 100 * (1 + [...host.querySelectorAll(PLACED)].indexOf(el));
  const messageList = () => host.querySelector('[data-chat-message-list]') as HTMLDivElement;

  let rectSpy: { mockRestore: () => void } | null = null;
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute('data-chat-message-list') ? SCROLL_HEIGHT : 0;
      },
    });
    rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const list = host.querySelector('[data-chat-message-list]') as HTMLElement | null;
      const top = this === list || !this.matches(PLACED) ? 0 : contentTop(this) - (list?.scrollTop ?? 0);
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => {
    delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
    rectSpy?.mockRestore();
    rectSpy = null;
  });

  const text = (t: string) => ({ type: 'text', text: t, isStreaming: false });
  const message = (id: string, role: 'user' | 'assistant', blocks: unknown[]) => ({ id, role, blocks, timestamp: '', isStreaming: false });
  const history = (lastTurn: ReturnType<typeof message>[]) => [
    message('q0', 'user', [text('older question')]),
    message('a0', 'assistant', [text('older answer')]),
    ...lastTurn,
  ];
  const blockEl = (messageId: string, index: number) =>
    host.querySelector(`[data-chat-message-id="${messageId}"] > [data-chat-block="${index}"]`)!;

  /** Open the list, pick row `id`, then let the thread's history arrive. */
  const enterFromList = async (row: Partial<ChatThreadMeta>, messages: unknown[]) => {
    useChatStore.setState({ chatScreen: 'list', chatThreadId: null });
    threads.value = threadList([thread(), thread({ id: 'u', title: 'Settled', ...row })]);
    render();
    await click(host.querySelector('[data-thread-row="u"] button'));
    expect(useChatStore.getState().chatScreen).toBe('thread');
    // The detail read restores the history together with the thread meta.
    chat.value = chatValue({ messages, activeThreadMeta: thread({ id: 'u', title: 'Settled', ...row }) });
    rerender();
  };

  it('[ac:ac-wejscie-z-listy-w-nieprzeczytany-wate] entering an unread thread without a live turn from the list puts the start of the last agent text block at the top of the message list', async () => {
    await enterFromList(
      { hasUnread: true },
      history([
        message('q1', 'user', [text('latest question')]),
        message('a1', 'assistant', [text('first look'), { type: 'thinking', text: 'hmm', isStreaming: false, collapsed: true }]),
        message('a2', 'assistant', [text('the beginning of the answer'), text('the end of the answer')]),
      ]),
    );
    expect(messageList().scrollTop).toBe(contentTop(blockEl('a2', 1)));
    expect(messageList().scrollTop).not.toBe(SCROLL_HEIGHT);
    // The view stays where reading starts — a re-render does not snap it to the bottom.
    chat.value = chatValue({ ...chat.value, messages: [...(chat.value.messages as unknown[])] });
    rerender();
    expect(messageList().scrollTop).toBe(contentTop(blockEl('a2', 1)));
  });

  it('[ac:ac-wejscie-w-nieprzeczytany-watek-ktoreg] entering an unread thread whose last turn has no text block puts the start of that turn at the top', async () => {
    await enterFromList(
      { hasUnread: true },
      history([
        message('q1', 'user', [text('latest question')]),
        message('a1', 'assistant', [{ type: 'thinking', text: 'still thinking', isStreaming: false, collapsed: true }]),
      ]),
    );
    const turnStart = host.querySelector('[data-chat-message-id="q1"]')!;
    expect(messageList().scrollTop).toBe(contentTop(turnStart));
  });

  it('[ac:ac-wejscie-w-przeczytany-watek-przewija] entering a read thread scrolls the message list to the newest messages', async () => {
    await enterFromList(
      { hasUnread: false },
      history([message('q1', 'user', [text('latest question')]), message('a1', 'assistant', [text('the answer')])]),
    );
    expect(messageList().scrollTop).toBe(SCROLL_HEIGHT);
  });

  it('[section:z6vql548] entering an unread thread with a live turn scrolls to the newest messages', async () => {
    await enterFromList(
      { hasUnread: true, isLive: true },
      history([message('q1', 'user', [text('latest question')]), message('a1', 'assistant', [text('the answer so far')])]),
    );
    expect(messageList().scrollTop).toBe(SCROLL_HEIGHT);
  });

  it('[section:z6vql548] restoring the open thread (F5) scrolls to the newest messages, even when it is unread', () => {
    threads.value = threadList([thread({ hasUnread: true })]);
    chat.value = chatValue({
      messages: history([message('q1', 'user', [text('latest question')]), message('a1', 'assistant', [text('the answer')])]),
      activeThreadMeta: thread({ hasUnread: true }),
    });
    render();
    expect(messageList().scrollTop).toBe(SCROLL_HEIGHT);
  });
});

/** M50 `8h2a734u` („Wąskie okno”) — the chat overlay's frame below 768 px. */
describe('ChatOverlay — the frame on a narrow window (M50 8h2a734u)', () => {
  const realMatchMedia = window.matchMedia;
  let narrow = false;
  const frame = () => host.querySelector<HTMLElement>('[data-testid="chat-overlay-frame"]');
  const resizeHandles = () => frame()?.querySelectorAll('[title="Drag to resize"]') ?? [];

  beforeEach(() => {
    narrow = false;
    window.localStorage.removeItem('c4s:shell:chat-overlay-width');
    window.matchMedia = ((query: string) => ({
      matches: query === NARROW_WINDOW_QUERY ? narrow : false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    window.matchMedia = realMatchMedia;
  });

  it('[section:8h2a734u] on a wide window the frame is the resizable right column', () => {
    render();
    expect(frame()).not.toBeNull();
    expect(frame()!.getAttribute('data-narrow')).toBeNull();
    expect(resizeHandles()).toHaveLength(1);
    expect(frame()!.style.position).toBe('');
  });

  it('[ac:ac-na-waskim-oknie-otwarty-overlay-czatu] [section:8h2a734u] on a narrow window the open overlay lies over the outlet, across the whole width between the rail and the chat handle, under popovers', () => {
    narrow = true;
    render();
    const el = frame()!;
    expect(el.getAttribute('data-narrow')).toBe('true');
    expect(el.style.position).toBe('absolute');
    expect(el.style.left).toBe(`${TYPE_RAIL_WIDTH}px`);
    expect(el.style.right).toBe(`${CHAT_EDGE_WIDTH}px`);
    expect(Number(el.style.zIndex)).toBe(NARROW_OVERLAY_Z);
    expect(NARROW_OVERLAY_Z).toBeLessThan(1100);
  });

  it('[ac:ac-na-waskim-oknie-overlay-czatu-nie-ma] [section:8h2a734u] on a narrow window the overlay has no resize handle and leaves the remembered chat width untouched', () => {
    const width = useChatStore.getState().chatWidth;
    narrow = true;
    render();
    expect(resizeHandles()).toHaveLength(0);
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10 }));
      window.dispatchEvent(new MouseEvent('mouseup'));
    });
    expect(useChatStore.getState().chatWidth).toBe(width);
    expect(window.localStorage.getItem('c4s:shell:chat-overlay-width')).toBeNull();
  });
});

/**
 * 2.1.193 (M53 `wraq0g4h`, `d9gykwf8`; M46 `l9e7uepe`) — a delegated thread in
 * the overlay: its header names the delegator (a link to the caller), its list
 * row names it without a link, and a link from another project's tab
 * (`?thread=<id>`) opens it. The label's own variants (another project, a
 * deleted caller) are tested in `DelegatedBy.render.test.ts`.
 */
describe('delegated thread — header, list row and the ?thread= link', () => {
  it('[ac:ac-naglowek-watku-zleconego-ktorego-wola] the header of a delegated thread says "Delegated from:"; in this project the caller opens in the overlay', async () => {
    threads.value = threadList([
      thread({ id: 't1', title: 'Delegated', delegatedBy: 'ws/proj/caller-1' }),
      thread({ id: 'caller-1', title: 'Caller' }),
    ]);
    render();
    const label = host.querySelector('[data-thread-title] [data-delegated-by="ws/proj/caller-1"]');
    expect(label?.textContent).toContain('Delegated from:');
    await click(label!.querySelector('button'));
    expect(useChatStore.getState().chatThreadId).toBe('caller-1');
  });

  it('a thread without delegated_by has no delegator in its header', () => {
    render();
    expect(host.querySelector('[data-delegated-by]')).toBeNull();
  });

  it('[ac:ac-wiersz-listy-watku-z-niepustym-delega] the list row of a delegated thread names its delegator, muted and without a link of its own', () => {
    threads.value = threadList([thread({ id: 't1', title: 'Delegated', delegatedBy: 'ws/proj/caller-1' })]);
    useChatStore.setState({ chatScreen: 'list' });
    render();
    const label = host.querySelector('[data-thread-list-screen] [data-delegated-by="ws/proj/caller-1"]');
    expect(label?.textContent).toContain('Delegated from:');
    expect(label!.querySelector('a, button')).toBeNull();
  });

  it('[ac:ac-wiadomosc-zlecenia-renderuje-sie-belk] [ac:ac-belka-run-update-zostaje-po-przeladow] a user message whose origin (read with the history) is dispatch renders as the Run update bar, a person\'s message as itself', () => {
    const update = [
      'Run update: local workflow run r1 in project code',
      'Workflow: wf · Artifact: briefs/b.md',
      'State: waiting',
      'Question: Which one?',
    ].join('\n');
    // The origins come with the history (`userOrigins`), so a reload renders the same bar.
    chat.value = chatValue({
      messages: [
        { id: 'm1', role: 'user', blocks: [{ type: 'text', text: 'run it', isStreaming: false }], timestamp: '', isStreaming: false },
        { id: 'm2', role: 'user', blocks: [{ type: 'text', text: update, isStreaming: false }], timestamp: '', isStreaming: false },
      ],
      userOrigins: ['human', 'dispatch'],
    });
    render();
    const bars = host.querySelectorAll('[data-run-update-bar]');
    expect(bars).toHaveLength(1);
    expect(bars[0]!.closest('[data-chat-message-id]')?.getAttribute('data-chat-message-id')).toBe('m2');
    expect(bars[0]!.textContent).toContain('Run update');
    expect(bars[0]!.textContent).toContain('in code');
    expect(bars[0]!.textContent).toContain('waiting');
    expect(host.textContent).toContain('run it');
  });

  it('a `?thread=<id>` link opens that thread in the overlay once and drops the parameter', () => {
    useChatStore.setState({ chatOpen: false, chatThreadId: null });
    window.history.replaceState(null, '', '/?thread=t-linked&x=1');
    try {
      render();
      expect(useChatStore.getState().chatThreadId).toBe('t-linked');
      expect(useChatStore.getState().chatOpen).toBe(true);
      expect(window.location.search).toBe('?x=1');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });
});
