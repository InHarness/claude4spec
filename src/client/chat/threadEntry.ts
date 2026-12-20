import { useChatStore } from '../state/chat.js';
import { foreignThreadHref, isCurrentProject } from './projectRoutes.js';

/**
 * M53 `wpls9upl` — the rule „Wejście do wątku”: one function opens thread W of
 * project P from a place outside this tab's thread list (the delegator link in
 * the header of a delegated thread, a click on a system notification). It
 * decides by what the tab shows, not by a list of routes.
 *
 * „The tab shows P with a chat panel” = P is the project this document serves
 * AND a `<ChatOverlay />` is mounted in the tab's frame. The overlay registers
 * itself here from an effect (`registerChatPanel`), so a closed panel counts as
 * well — what matters is that the frame has the panel, not that it is open.
 */
let mountedChatPanels = 0;

/** Called by `<ChatOverlay />` on mount; the returned function unregisters it. */
export function registerChatPanel(): () => void {
  mountedChatPanels += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    mountedChatPanels = Math.max(0, mountedChatPanels - 1);
  };
}

/** Whether this tab's frame has a chat panel (open or closed). */
export function hasChatPanel(): boolean {
  return mountedChatPanels > 0;
}

/** Whether this tab shows project `projectId` with a chat panel. */
export function tabShowsProjectWithChat(projectId: string | null | undefined): boolean {
  return isCurrentProject(projectId) && hasChatPanel();
}

/**
 * Enter thread `threadId` of project `projectId`. In a tab that shows the
 * project with a chat panel, the panel opens on the thread's screen in place —
 * no reload, no new tab. In any other situation the thread opens in a new tab
 * at `/p/<P>/?thread=<W>`.
 */
export function enterThread(projectId: string, threadId: string): void {
  if (tabShowsProjectWithChat(projectId)) {
    const store = useChatStore.getState();
    store.setChatThreadId(threadId);
    store.setChatOpen(true);
    return;
  }
  if (typeof window === 'undefined') return;
  window.open(foreignThreadHref(projectId, threadId), '_blank', 'noopener,noreferrer');
}
