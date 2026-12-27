export const CHAT_PREFILL_EVENT = 'c4s:chat-prefill';

export interface ChatPrefillDetail {
  prompt: string;
  /**
   * Gdy `true`, ChatOverlay nie tylko wstrzyknie prompt do edytora, ale od
   * razu wyśle go do agenta — pod warunkiem że bieżący thread jest pusty
   * (idempotencja na `messages.length === 0`, żeby reload strony nie
   * dublował wiadomości).
   */
  autoSend?: boolean;
  /**
   * 2.2.41 (M53 `xx8ptm4w`): the plan-mode state of the auto-sent first turn.
   * Given: that turn is sent with it instead of the popover choice, which stays
   * untouched. Absent: the turn inherits the popover choice. Read only with
   * `autoSend`.
   */
  planMode?: boolean;
}

export function requestChatPrefill(detail: ChatPrefillDetail): void {
  window.dispatchEvent(
    new CustomEvent<ChatPrefillDetail>(CHAT_PREFILL_EVENT, { detail })
  );
}
