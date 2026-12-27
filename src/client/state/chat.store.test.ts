// @vitest-environment happy-dom
/**
 * M53 (Agent Chat Shell, `m7finw6e` → Stan) — the `chat` store: its persisted
 * fields live under `c4s:m05:chat-store::<projectId>`, a key whose `m05` is the
 * literal of existing keys, suffixed with the id of the project injected into
 * the document (never the port). Adding an annotation opens a closed chat.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_PREFILL_EVENT } from '../chat/chatPrefill.js';

/** Load the store the way a fresh page load of project `id` does. */
async function freshPage(id: string) {
  window.__C4S_PROJECT__ = { id };
  vi.resetModules();
  return import('./chat.js');
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  delete window.__C4S_PROJECT__;
  window.localStorage.clear();
});

describe('chat store', () => {
  it('[ac:ac-otwarcie-innego-projektu-innego-cwd-na] opening another project on the same host:port does not restore the previous project\'s chatThreadId — the key is suffixed with the injected project id', async () => {
    const a = await freshPage('proj-a');
    a.useChatStore.getState().setChatThreadId('thread-of-a');
    expect(window.localStorage.getItem('c4s:m05:chat-store::proj-a')).toContain('thread-of-a');

    // Same origin, another project: a new conversation.
    const b = await freshPage('proj-b');
    expect(b.useChatStore.getState().chatThreadId).toBeNull();
    // …and its chat starts from the thread list screen.
    expect(b.useChatStore.getState().chatScreen).toBe('list');
    expect(window.localStorage.getItem('c4s:m05:chat-store::proj-b') ?? '').not.toContain('thread-of-a');

    // Back on project A its own thread is still there.
    const again = await freshPage('proj-a');
    expect(again.useChatStore.getState().chatThreadId).toBe('thread-of-a');
    expect(again.useChatStore.getState().chatScreen).toBe('thread');
  });

  it('[ac:ac-po-f5-przy-otwartym-ekranie-listy-wat] after F5 with the thread list screen open, the overlay shows the list again', async () => {
    const s = await freshPage('proj-e');
    s.useChatStore.getState().setChatThreadId('t-1');
    s.useChatStore.getState().openThreadList();
    expect(s.useChatStore.getState().chatScreen).toBe('list');
    // openThreadList keeps the thread id — the list marks the active row by it.
    expect(s.useChatStore.getState().chatThreadId).toBe('t-1');

    const reloaded = await freshPage('proj-e');
    expect(reloaded.useChatStore.getState().chatScreen).toBe('list');
    expect(reloaded.useChatStore.getState().chatThreadId).toBe('t-1');
  });

  it('[section:m7finw6e] every thread-opening action sets the thread screen', async () => {
    const { useChatStore } = await freshPage('proj-f');
    useChatStore.getState().openThreadList();
    useChatStore.getState().setChatThreadId('t-2');
    expect(useChatStore.getState().chatScreen).toBe('thread');

    useChatStore.getState().openThreadList();
    useChatStore.getState().setChatThreadId(null);
    expect(useChatStore.getState().chatScreen).toBe('thread');
  });

  it('[section:m05seedthr] a seeded thread opens the overlay on the thread screen even when the list was shown last', async () => {
    const { useChatStore } = await freshPage('proj-g');
    useChatStore.getState().setChatThreadId('old');
    useChatStore.getState().openThreadList();
    useChatStore.getState().setChatOpen(false);
    useChatStore.getState().startSeededThread('fix it');
    const st = useChatStore.getState();
    expect(st.chatOpen).toBe(true);
    expect(st.chatScreen).toBe('thread');
    expect(st.chatThreadId).toBeNull();
  });

  /** The prefill details the seeded-thread action dispatches, while `run` runs. */
  function prefills(run: () => void): Array<Record<string, unknown>> {
    const seen: Array<Record<string, unknown>> = [];
    const on = (e: Event) => seen.push({ ...(e as CustomEvent<Record<string, unknown>>).detail });
    window.addEventListener(CHAT_PREFILL_EVENT, on);
    try {
      run();
    } finally {
      window.removeEventListener(CHAT_PREFILL_EVENT, on);
    }
    return seen;
  }

  it('[ac:ac-zasiew-watku-z-parametrem-trybu-planu] [section:xx8ptm4w] a seeded thread with planMode hands that state to the first turn and leaves the global choices untouched', async () => {
    const { useChatStore } = await freshPage('proj-p');
    useChatStore.getState().setModel('opus-5.5', true);
    useChatStore.getState().setThinking('high');
    const before = JSON.parse(window.localStorage.getItem('c4s:m05:chat-store::proj-p')!) as { state: Record<string, unknown> };
    for (const planMode of [true, false]) {
      const seen = prefills(() => useChatStore.getState().startSeededThread('fix it', { autoSubmit: true, planMode }));
      expect(seen).toEqual([{ prompt: 'fix it', autoSend: true, planMode }]);
    }
    // The store keeps no plan-mode choice of its own and the seed adds none.
    const st = useChatStore.getState() as unknown as Record<string, unknown>;
    expect('planMode' in st).toBe(false);
    const after = JSON.parse(window.localStorage.getItem('c4s:m05:chat-store::proj-p')!) as { state: Record<string, unknown> };
    expect(after.state.model).toBe(before.state.model);
    expect(after.state.thinking).toBe(before.state.thinking);
    expect(Object.keys(after.state)).not.toContain('planMode');
  });

  it('[ac:ac-zasiew-watku-bez-parametru-trybu-plan] [section:xx8ptm4w] a seeded thread without planMode hands no plan-mode state, so the first turn inherits the popover choice', async () => {
    const { useChatStore } = await freshPage('proj-q');
    const seen = prefills(() => {
      useChatStore.getState().startSeededThread('fix it', { autoSubmit: true });
      useChatStore.getState().startSeededThread('review it');
    });
    expect(seen).toEqual([
      { prompt: 'fix it', autoSend: true },
      { prompt: 'review it', autoSend: false },
    ]);
  });

  it('[section:m7finw6e] a version-5 value is read with chatScreen = thread when it has a chatThreadId, else list', async () => {
    const key = 'c4s:m05:chat-store::proj-h';
    window.localStorage.setItem(
      key,
      JSON.stringify({ state: { chatOpen: true, chatWidth: 420, chatThreadId: 't-9', model: null, thinking: null }, version: 5 }),
    );
    const withThread = await freshPage('proj-h');
    expect(withThread.useChatStore.getState().chatScreen).toBe('thread');
    expect(withThread.useChatStore.getState().chatThreadId).toBe('t-9');

    window.localStorage.setItem(
      key,
      JSON.stringify({ state: { chatOpen: true, chatWidth: 420, chatThreadId: null, model: null, thinking: null }, version: 5 }),
    );
    const withoutThread = await freshPage('proj-h');
    expect(withoutThread.useChatStore.getState().chatScreen).toBe('list');
  });

  it('[section:m7finw6e] the persisted fields are chatOpen, chatWidth, chatScreen, chatListTab, chatTabItem, chatThreadId, model and thinking — never the annotation buffer', async () => {
    const s = await freshPage('proj-c');
    s.useChatStore.getState().addAnnotation({ id: 'a1', text: 'x', comment: '', page: 'p.md' });
    s.useChatStore.getState().setModel('opus-5.5', true);
    const saved = JSON.parse(window.localStorage.getItem('c4s:m05:chat-store::proj-c')!) as { state: Record<string, unknown> };
    expect(Object.keys(saved.state).sort()).toEqual([
      'chatListTab',
      'chatOpen',
      'chatScreen',
      'chatTabItem',
      'chatThreadId',
      'chatWidth',
      'model',
      'thinking',
    ]);
  });

  it('[section:m7finw6e] openTabItem sets the tab-item screen and chatTabItem, keeping chatListTab; it survives F5', async () => {
    const s = await freshPage('proj-k');
    s.useChatStore.getState().setChatListTab('workflow-runs');
    s.useChatStore.getState().openTabItem('workflow-runs', 'run-1');
    let st = s.useChatStore.getState();
    expect(st.chatScreen).toBe('tab-item');
    expect(st.chatTabItem).toEqual({ tab: 'workflow-runs', key: 'run-1' });
    expect(st.chatListTab).toBe('workflow-runs');

    const reloaded = await freshPage('proj-k');
    st = reloaded.useChatStore.getState();
    expect(st.chatScreen).toBe('tab-item');
    expect(st.chatTabItem).toEqual({ tab: 'workflow-runs', key: 'run-1' });
    expect(st.chatListTab).toBe('workflow-runs');
  });

  it('[section:m7finw6e] thread-opening actions keep chatListTab and chatTabItem; openThreadList clears chatTabItem', async () => {
    const { useChatStore } = await freshPage('proj-l');
    useChatStore.getState().setChatListTab('workflow-runs');
    useChatStore.getState().openTabItem('workflow-runs', 'run-2');
    useChatStore.getState().setChatThreadId('t-5');
    expect(useChatStore.getState().chatScreen).toBe('thread');
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: 'run-2' });
    useChatStore.getState().startSeededThread('go');
    expect(useChatStore.getState().chatTabItem).toEqual({ tab: 'workflow-runs', key: 'run-2' });
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');

    useChatStore.getState().openThreadList();
    expect(useChatStore.getState().chatScreen).toBe('list');
    expect(useChatStore.getState().chatTabItem).toBeNull();
    expect(useChatStore.getState().chatListTab).toBe('workflow-runs');
  });

  it('[section:m7finw6e] a version-3 value of the key (store version 7, without chatTabItem) is read as is', async () => {
    const key = 'c4s:m05:chat-store::proj-m';
    window.localStorage.setItem(
      key,
      JSON.stringify({
        state: { chatOpen: true, chatWidth: 500, chatScreen: 'thread', chatListTab: 'workflow-runs', chatThreadId: 't-4', model: 'opus-5.5', thinking: 'high' },
        version: 7,
      }),
    );
    const st = (await freshPage('proj-m')).useChatStore.getState();
    expect(st.chatScreen).toBe('thread');
    expect(st.chatListTab).toBe('workflow-runs');
    expect(st.chatThreadId).toBe('t-4');
    expect(st.chatWidth).toBe(500);
    expect(st.model).toBe('opus-5.5');
    expect(st.thinking).toBe('high');
    expect(st.chatTabItem).toBeNull();
  });

  it('[section:m7finw6e] a stored tab-item screen without a valid item reads as the list', async () => {
    const key = 'c4s:m05:chat-store::proj-n';
    window.localStorage.setItem(
      key,
      JSON.stringify({
        state: { chatOpen: true, chatWidth: 420, chatScreen: 'tab-item', chatListTab: 'workflow-runs', chatTabItem: { tab: 42 }, chatThreadId: null, model: null, thinking: null },
        version: 7,
      }),
    );
    const st = (await freshPage('proj-n')).useChatStore.getState();
    expect(st.chatScreen).toBe('list');
    expect(st.chatTabItem).toBeNull();
  });

  it('[ac:ac-po-f5-ekran-listy-wraca-na-ostatnio-w] after F5 the list screen returns to the last chosen tab', async () => {
    const s = await freshPage('proj-i');
    // A fresh project starts on the Conversations tab.
    expect(s.useChatStore.getState().chatListTab).toBe('conversations');
    s.useChatStore.getState().openThreadList();
    s.useChatStore.getState().setChatListTab('workflow-runs');

    const reloaded = await freshPage('proj-i');
    expect(reloaded.useChatStore.getState().chatScreen).toBe('list');
    expect(reloaded.useChatStore.getState().chatListTab).toBe('workflow-runs');

    reloaded.useChatStore.getState().setChatListTab('conversations');
    const again = await freshPage('proj-i');
    expect(again.useChatStore.getState().chatListTab).toBe('conversations');
  });

  it('[section:m7finw6e] a version-6 value (without chatListTab) is read with chatListTab = conversations', async () => {
    const key = 'c4s:m05:chat-store::proj-j';
    window.localStorage.setItem(
      key,
      JSON.stringify({
        state: { chatOpen: true, chatWidth: 420, chatScreen: 'list', chatThreadId: 't-3', model: null, thinking: null },
        version: 6,
      }),
    );
    const s = await freshPage('proj-j');
    expect(s.useChatStore.getState().chatListTab).toBe('conversations');
    expect(s.useChatStore.getState().chatScreen).toBe('list');
    expect(s.useChatStore.getState().chatThreadId).toBe('t-3');
  });

  it('[ac:ac-utworzenie-adnotacji-przy-zamknietym] creating an annotation while the chat is closed opens the chat panel', async () => {
    const { useChatStore } = await freshPage('proj-d');
    useChatStore.getState().setChatOpen(false);
    useChatStore.getState().addAnnotation({ id: 'a1', text: 'selected', comment: '', page: 'p.md', range: { from: 1, to: 9 } });
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(useChatStore.getState().annotations).toHaveLength(1);
  });
});
