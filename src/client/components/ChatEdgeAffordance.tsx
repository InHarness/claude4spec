import { Sparkles } from 'lucide-react';
import { useChatStore } from '../state/chat.js';
import { useNarrowWindow } from '../hooks/useNarrowWindow.js';
import { TYPE_RAIL_WIDTH } from './workspace/TypeRail.js';

/** The handle's visual width, the same on a wide and on a narrow window. */
export const CHAT_EDGE_WIDTH = 32;

/**
 * On a narrow window the handle's touch area is at least the size of the rail's
 * sidebar button (the rail width minus its `mx-1` margins, 40 px tall).
 */
export const CHAT_EDGE_NARROW_TOUCH_WIDTH = TYPE_RAIL_WIDTH - 8;

const HANDLE_CLASS = 'flex flex-col items-center gap-2 px-1.5 py-3 hover:bg-[var(--c-hair)]/40';

const handleLook = {
  background: 'var(--c-bg)',
  borderLeft: '1px solid var(--c-hair)',
  color: 'var(--c-muted)',
} as const;

function HandleContent() {
  return (
    <>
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
    </>
  );
}

export function ChatEdgeAffordance() {
  const chatOpen = useChatStore((s) => s.chatOpen);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const narrow = useNarrowWindow();
  // M50 `8h2a734u`: while the chat is open there is no handle — on a wide window
  // the overlay column replaces it, on a narrow window the overlay spans to the
  // right window edge and is closed by the frame's „Close chat” button.
  if (chatOpen) return null;

  if (!narrow) {
    return (
      <button
        type="button"
        onClick={() => setChatOpen(true)}
        title="Open chat"
        data-testid="chat-edge-affordance"
        className={`relative ${HANDLE_CLASS}`}
        style={{ width: CHAT_EDGE_WIDTH, flexShrink: 0, ...handleLook }}
      >
        <HandleContent />
      </button>
    );
  }

  // M50 `8h2a734u` („Wąskie okno”): the closed handle only opens the overlay and
  // looks as on a wide window. Its touch area is the button's own box, grown to
  // the sidebar button's size on itself — it takes its own place in the row, so
  // it never lies over the outlet (or over anything else next to it); the
  // visible part keeps the wide window's width at the window edge.
  return (
    <button
      type="button"
      onClick={() => setChatOpen(true)}
      title="Open chat"
      aria-label="Open chat"
      aria-expanded={false}
      data-testid="chat-edge-affordance"
      data-narrow="true"
      className="relative flex justify-end p-0"
      style={{
        width: CHAT_EDGE_NARROW_TOUCH_WIDTH,
        minHeight: 40,
        flexShrink: 0,
        background: 'transparent',
        border: 'none',
      }}
    >
      <span
        data-testid="chat-edge-visual"
        className={HANDLE_CLASS}
        style={{ width: CHAT_EDGE_WIDTH, alignSelf: 'stretch', ...handleLook }}
      >
        <HandleContent />
      </span>
    </button>
  );
}
