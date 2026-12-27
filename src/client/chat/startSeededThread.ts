import { useChatStore } from '../state/chat.js';

export interface StartSeededThreadOptions {
  /** When true, the seed prompt is auto-submitted to the agent immediately. */
  autoSubmit?: boolean;
  /**
   * 2.2.41 (M53 `xx8ptm4w`): the plan-mode start state of the first turn — same
   * meaning as the turn field `planMode` of DTO `chat-request`. Passed: the first
   * turn is sent with it, the server saves it on the founded thread and the
   * popover then shows that saved value; the global popover choice later new
   * threads inherit is left untouched. Omitted: the first turn inherits the
   * current popover choice, like any new thread.
   */
  planMode?: boolean;
}

/**
 * M53 chat orchestration (brief 0.1.45 §3). Opens the chat overlay on a fresh
 * thread and seeds it with `prompt`. Pure client orchestration over the
 * existing `post-api-chat` endpoint — no new endpoint, no new `context_type`:
 *
 * 1. `setChatThreadId(null)` — start a new thread; the server creates it on the
 *    first message with the project registry's `Wejście: domyślny` value (2.1.88,
 *    M53 `m05seedthr`) and returns its id in the SSE `connected` event.
 * 2. `setChatOpen(true)` — open `<ChatOverlay />`.
 * 3. `requestChatPrefill({ prompt, autoSend, planMode })` — ChatOverlay fills the
 *    editor and, when `autoSubmit` is set and the thread is empty, `sendMessage`s
 *    the seed as a normal user message (persisted in `chat_message`).
 * 4. The first turn runs with the plan-mode state of `opts.planMode` when given,
 *    else with the current popover choice (M53 `xx8ptm4w`).
 *
 * Shares the prefill path (`requestChatPrefill` → `CHAT_PREFILL_EVENT`) with
 * M10's plan footer, but not the thread-creation logic: M10's Run plan /
 * Analyse plan go through `post-api-plans-slug-create-thread`, which attaches
 * the plan server-side (`plan_path`) and drafts the prompt with
 * `autoSend: false`; this helper posts to bare `post-api-chat` with no
 * `plan_path` and usually auto-sends.
 */
export function startSeededThread(prompt: string, opts: StartSeededThreadOptions = {}): void {
  // 0.2.110: the orchestration is the `chat` store's action; this stays the
  // import point for callers outside React.
  useChatStore.getState().startSeededThread(prompt, opts);
}
