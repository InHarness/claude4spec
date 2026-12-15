import { Sparkles } from 'lucide-react';
import { useChatStore } from '../state/chat.js';
import { NARROW_CHAT_HANDLE_Z, useNarrowWindow } from '../hooks/useNarrowWindow.js';
import { TYPE_RAIL_WIDTH } from './workspace/TypeRail.js';

/** The handle's visual width — on a narrow window the chat overlay ends at it. */
export const CHAT_EDGE_WIDTH = 32;

/**
 * On a narrow window the handle's touch area is at least the size of the rail's
 * sidebar button (the rail width minus its `mx-1` margins, 40 px tall).
 */
const NARROW_TOUCH_WIDTH = TYPE_RAIL_WIDTH - 8;

export function ChatEdgeAffordance() {
  const chatOpen = useChatStore((s) => s.chatOpen);
  const toggleChat = useChatStore((s) => s.toggleChat);
  // M50 `8h2a734u` („Wąskie okno”): on a narrow window the handle stays visible
  // over an open chat overlay and keeps closing it; it looks the same.
  const narrow = useNarrowWindow();
  if (chatOpen && !narrow) return null;

  const label = chatOpen ? 'Close chat' : 'Open chat';
  return (
    <button
      type="button"
      onClick={toggleChat}
      title={label}
      aria-label={narrow ? label : undefined}
      aria-expanded={narrow ? chatOpen : undefined}
      data-testid="chat-edge-affordance"
      className="relative flex flex-col items-center gap-2 px-1.5 py-3 hover:bg-[var(--c-hair)]/40"
      style={{
        width: CHAT_EDGE_WIDTH,
        minHeight: narrow ? 40 : undefined,
        // Above the narrow-window chat overlay, so the handle stays visible and tappable.
        zIndex: narrow ? NARROW_CHAT_HANDLE_Z : undefined,
        flexShrink: 0,
        background: 'var(--c-bg)',
        borderLeft: '1px solid var(--c-hair)',
        color: 'var(--c-muted)',
      }}
    >
      {narrow ? (
        // An invisible extension of the touch area to the left: the handle
        // looks unchanged, its hit box is as wide as the sidebar button.
        <span
          aria-hidden="true"
          data-testid="chat-edge-touch-area"
          className="absolute inset-y-0"
          style={{ right: 0, width: NARROW_TOUCH_WIDTH }}
        />
      ) : null}
      <span
        className="rounded-md inline-flex items-center justify-center"
        style={{ width: 22, height: 22, color: 'var(--c-accent)' }}
      >
        <Sparkles size={14} />
      </span>
      <span
        className="text-[10.5px] font-mono uppercase tracking-wider"
        style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
      >
        Chat
      </span>
    </button>
  );
}
