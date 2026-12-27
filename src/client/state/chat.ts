import { requestChatPrefill } from '../chat/chatPrefill.js';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Annotation } from '../../shared/entities.js';
import { projectKey } from './persisted.js';

// One-shot migration: stary klucz `c4s-chat` → `c4s:m05:chat-store` (zgodnie z L5-ui clpst5l1).
if (typeof window !== 'undefined') {
  try {
    const NEW_KEY = 'c4s:m05:chat-store';
    const OLD_KEY = 'c4s-chat';
    if (window.localStorage.getItem(NEW_KEY) === null) {
      const legacy = window.localStorage.getItem(OLD_KEY);
      if (legacy !== null) {
        window.localStorage.setItem(NEW_KEY, legacy);
        window.localStorage.removeItem(OLD_KEY);
      }
    }
  } catch {
    /* localStorage unavailable */
  }
}

/**
 * A model alias as served by `GET /api/chat/config`. Deliberately a plain string: the
 * selectable list, its order, the default and each model's class are the SERVER's
 * contract (0.2.108) — the client renders what it receives and infers nothing from an
 * alias name.
 */
export type ChatModel = string;
export type ChatThinking = 'off' | 'low' | 'medium' | 'high' | 'max';

const THINKING_LEVELS: readonly ChatThinking[] = ['off', 'low', 'medium', 'high', 'max'];
export const isChatThinking = (v: unknown): v is ChatThinking =>
  typeof v === 'string' && (THINKING_LEVELS as readonly string[]).includes(v);

// 2.1.108 (M53 `fpo8oq66`, M05 `72e4sljl`): the thinking control sends the chosen LEVEL
// as `effort` of the turn request — `off` included, as an explicit value — and the
// server maps it onto the adapter fields. The client keeps no level → adapter recipe.

// M05 0.1.61: derive the UI thinking level from a stored turn-1 architectureConfig
// snapshot (written by the server's recipe), so a session-locked thread displays its
// own value. 'enabled'+24000 → 'high' unless the snapshot records `claude_effort` (2.1.118).
// 'disabled' (explicit off) and no thinking field → 'off'.
export function configToThinking(cfg: Record<string, unknown>): ChatThinking {
  const t = cfg.claude_thinking;
  if (t === 'adaptive') {
    const e = cfg.claude_effort;
    return e === 'low' || e === 'medium' || e === 'high' || e === 'max' ? e : 'medium';
  }
  if (t === 'enabled') {
    // 2.1.118: the recipe now records `claude_effort` in this branch too — the level
    // itself, except `max`, which a non-adaptive model does not declare and the server
    // sends as `high` (same budget), so it reads back as `high`. Older snapshots carry
    // only the budget.
    const e = cfg.claude_effort;
    if (e === 'low' || e === 'medium' || e === 'high' || e === 'max') return e;
    const b = cfg.claude_thinking_budget;
    if (b === 2048) return 'low';
    if (b === 8192) return 'medium';
    return 'high';
  }
  return 'off';
}

/**
 * 2.1.145 (M53 `9fg6yjcp`, `m7finw6e`): the overlay screens — the thread list and
 * an open thread; 2.2.8 adds `tab-item`, the item screen of a contributed list tab
 * (`oder1nd8`). The last one is persisted, so a reload restores it.
 */
export type ChatScreen = 'list' | 'thread' | 'tab-item';
export const isChatScreen = (v: unknown): v is ChatScreen => v === 'list' || v === 'thread' || v === 'tab-item';

/**
 * 2.2.8 (M53 `m7finw6e`): the item open on the `tab-item` screen — the contributed
 * list tab and the key of its item. Read by the shell only while `chatScreen` is
 * `tab-item`.
 */
export interface ChatTabItem {
  tab: string;
  key: string;
}
export const isChatTabItem = (v: unknown): v is ChatTabItem =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as ChatTabItem).tab === 'string' &&
  (v as ChatTabItem).tab !== '' &&
  typeof (v as ChatTabItem).key === 'string';

/**
 * 2.1.161 (M53 `dw2o8n3x`, `m7finw6e`): the chosen tab of the thread list screen —
 * `conversations` or the id of a contributed list tab (`threadKindContributions.ts`).
 * Persisted, so F5 returns to it. A tab no module contributes any more reads as
 * `conversations` where the list renders.
 */
export const CONVERSATIONS_TAB = 'conversations';
export type ChatListTab = string;

interface ChatState {
  chatOpen: boolean;
  chatWidth: number;
  /** Which overlay screen is shown; a fresh project starts on the thread list. */
  chatScreen: ChatScreen;
  /** The chosen tab of the thread list screen; `conversations` by default. */
  chatListTab: ChatListTab;
  /** The item open on the `tab-item` screen; `null` when none. */
  chatTabItem: ChatTabItem | null;
  chatThreadId: string | null;
  annotations: Annotation[];
  /** Global model choice; `null` = the server's default (from `GET /api/chat/config`). */
  model: ChatModel | null;
  /**
   * Global thinking choice; `null` = no remembered choice → the control shows the
   * server's `defaultEffort` from `GET /api/chat/config` (the client keeps no copy).
   */
  thinking: ChatThinking | null;
  // One-shot seed dla inputu chatu: ustawiany tuz przed przelaczeniem watku
  // (np. „Run new thread" na patchu), konsumowany przez draft-restore effect
  // w ChatOverlay. Transient — nie persystowany, by reload nie re-seedowal.
  seedPrompt: string | null;
  setChatOpen(open: boolean): void;
  toggleChat(): void;
  setChatWidth(px: number): void;
  /** Opens a thread (`null` = a new conversation) — always on the thread screen. */
  setChatThreadId(id: string | null): void;
  /**
   * Shows the thread list; keeps `chatThreadId`, by which the list marks the active
   * row, and `chatListTab`; clears `chatTabItem`.
   */
  openThreadList(): void;
  /**
   * Opens the item screen of a contributed list tab (`tab-item`) on item `key`;
   * `chatListTab` stays as it is.
   */
  openTabItem(tab: string, key: string): void;
  /** Picks a tab of the thread list screen (`conversations` or a contributed tab's id). */
  setChatListTab(tab: ChatListTab): void;
  /**
   * 0.2.110 M53/M50 — open the overlay on a fresh thread seeded with `prompt`
   * (auto-submitted when `autoSubmit`; the first turn's plan mode is `planMode`
   * when given, else the popover choice). See `chat/startSeededThread.ts`.
   */
  startSeededThread(prompt: string, opts?: { autoSubmit?: boolean; planMode?: boolean }): void;
  setSeedPrompt(p: string | null): void;
  /**
   * `adaptive` = the class of `m` from the config payload; `false` clamps 'max' → 'high',
   * `true` drops 'off' (refused by the server for an adaptive-only model) back to no
   * choice, i.e. the server's default level.
   */
  setModel(m: ChatModel, adaptive?: boolean): void;
  setThinking(t: ChatThinking | null): void;
  addAnnotation(a: Annotation): void;
  updateAnnotation(id: string, comment: string): void;
  removeAnnotation(id: string): void;
  clearAnnotations(): void;
}

export const CHAT_MIN_WIDTH = 300;

export const useChatStore = create<ChatState>()(
  persist(
    (set) => ({
      chatOpen: false,
      chatWidth: 420,
      chatScreen: 'list',
      chatListTab: CONVERSATIONS_TAB,
      chatTabItem: null,
      chatThreadId: null,
      annotations: [],
      model: null,
      thinking: null,
      seedPrompt: null,
      setChatOpen: (open) => set({ chatOpen: open }),
      toggleChat: () => set((s) => ({ chatOpen: !s.chatOpen })),
      // M50: 300px … 50% of the window. The render also caps at `50vw`, so a
      // stored width stays valid when the window shrinks later.
      setChatWidth: (px) =>
        set({
          chatWidth: Math.max(
            CHAT_MIN_WIDTH,
            Math.min(typeof window === 'undefined' ? px : window.innerWidth * 0.5, px),
          ),
        }),
      setChatThreadId: (id) => set({ chatThreadId: id, chatScreen: 'thread' }),
      openThreadList: () => set({ chatScreen: 'list', chatTabItem: null }),
      openTabItem: (tab, key) => set({ chatScreen: 'tab-item', chatTabItem: { tab, key } }),
      setChatListTab: (tab) => set({ chatListTab: tab }),
      startSeededThread: (prompt, opts = {}) => {
        set({ chatThreadId: null, chatScreen: 'thread', chatOpen: true });
        requestChatPrefill({
          prompt,
          autoSend: opts.autoSubmit ?? false,
          // M53 `xx8ptm4w`: only a passed value rides along; omitted → the popover choice.
          ...(typeof opts.planMode === 'boolean' ? { planMode: opts.planMode } : {}),
        });
      },
      setSeedPrompt: (p) => set({ seedPrompt: p }),
      setModel: (m, adaptive) =>
        set((s) => ({
          model: m,
          // 'max' effort is adaptive-models only — clamp it when leaving that class;
          // 'off' is not offered for an adaptive-only model — fall back to the default.
          thinking:
            adaptive === false && s.thinking === 'max'
              ? 'high'
              : adaptive === true && s.thinking === 'off'
                ? null
                : s.thinking,
        })),
      setThinking: (t) => set({ thinking: t }),
      addAnnotation: (a) => set((s) => ({ annotations: [...s.annotations, a], chatOpen: true })),
      updateAnnotation: (id, comment) =>
        set((s) => ({
          annotations: s.annotations.map((x) => (x.id === id ? { ...x, comment } : x)),
        })),
      removeAnnotation: (id) =>
        set((s) => ({ annotations: s.annotations.filter((x) => x.id !== id) })),
      clearAnnotations: () => set({ annotations: [] }),
    }),
    {
      name: projectKey('c4s:m05:chat-store'),
      version: 8,
      // v2/v3: retired alias remaps. v4 (0.2.108): the client no longer holds a list
      // of models at all, so there is nothing to remap AGAINST here. A persisted alias
      // is kept as-is; `<ChatOverlay />` swaps an alias the server no longer lists for
      // the server's default once the config arrives, and clamps 'max' by the served
      // `adaptive` class — both decided by the payload, not by a table in the store.
      // v5 (2.1.108): `thinking` may be `null` (no remembered choice → the server's
      // `defaultEffort`); anything that is not a level becomes `null`.
      // v6 (2.1.145): `chatScreen` is persisted; an older value without it opens the
      // thread screen when it has a `chatThreadId`, else the thread list.
      // v7 (2.1.161): `chatListTab` is persisted; an older value without it opens
      // the `conversations` tab.
      // v8 (2.2.8; version 4 of the key in M53 `m7finw6e`, whose version 3 is v7
      // here): `chatScreen` may be `tab-item` and `chatTabItem` is persisted; a v7
      // value is read as is, without `chatTabItem`. A `tab-item` screen without an
      // item reads as `list`; one whose tab or item is unknown falls back to `list`
      // where the overlay renders (the contributions are not known here).
      migrate: (persisted) => {
        const s = (persisted ?? {}) as Partial<ChatState>;
        if (typeof s.model !== 'string') s.model = null;
        if (!isChatThinking(s.thinking)) s.thinking = null;
        if (typeof s.chatThreadId !== 'string') s.chatThreadId = null;
        if (!isChatScreen(s.chatScreen)) s.chatScreen = s.chatThreadId ? 'thread' : 'list';
        if (typeof s.chatListTab !== 'string' || s.chatListTab === '') s.chatListTab = CONVERSATIONS_TAB;
        if (!isChatTabItem(s.chatTabItem)) s.chatTabItem = null;
        if (s.chatScreen === 'tab-item' && !s.chatTabItem) s.chatScreen = 'list';
        return s as ChatState;
      },
      partialize: (s) => ({
        chatOpen: s.chatOpen,
        chatWidth: s.chatWidth,
        chatScreen: s.chatScreen,
        chatListTab: s.chatListTab,
        chatTabItem: s.chatTabItem,
        chatThreadId: s.chatThreadId,
        model: s.model,
        thinking: s.thinking,
      }),
    },
  ),
);
