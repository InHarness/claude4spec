// @vitest-environment happy-dom
/**
 * M53 `wpls9upl` — the rule „Wejście do wątku”: a tab that shows project P with
 * a chat panel (a mounted `<ChatOverlay />`, open or closed) opens thread W in
 * its panel, in place — no reload, no new tab. Any other tab (another project,
 * a workspace route without a chat panel) opens `/p/<P>/?thread=<W>` in a new
 * tab.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api-core.js')>()),
  PROJECT_ID: 'here',
  API_BASE: '/api/projects/here',
}));

import { PROJECT_ID } from '../lib/api-core.js';
import { useChatStore } from '../state/chat.js';
import { enterThread, hasChatPanel, registerChatPanel, tabShowsProjectWithChat } from './threadEntry.js';

let unregister: (() => void) | null = null;

beforeEach(() => {
  useChatStore.setState({ chatOpen: false, chatThreadId: 't-1', chatScreen: 'list' });
});

afterEach(() => {
  unregister?.();
  unregister = null;
  vi.restoreAllMocks();
});

describe('enterThread', () => {
  it('[ac:ac-wejscie-do-watku-w-karcie-ktora-pokaz] a tab showing the project with a closed chat panel opens the panel on the thread screen, without a reload or a new tab', () => {
    unregister = registerChatPanel();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});

    enterThread(PROJECT_ID, 't-2');

    const s = useChatStore.getState();
    expect(s.chatOpen).toBe(true);
    expect(s.chatThreadId).toBe('t-2');
    expect(s.chatScreen).toBe('thread');
    expect(open).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('[ac:ac-wejscie-do-watku-innego-projektu-niz] a thread of another project opens in a new tab at /p/<project>/?thread=<id>', () => {
    unregister = registerChatPanel();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);

    enterThread('other', 't-9');

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('/p/other/?thread=t-9', '_blank', 'noopener,noreferrer');
    const s = useChatStore.getState();
    expect(s.chatOpen).toBe(false);
    expect(s.chatThreadId).toBe('t-1');
  });

  it('[ac:ac-wejscie-do-watku-innego-projektu-niz] a tab without a chat panel (a workspace route) opens a new tab, for another project and for its own', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);

    enterThread('other', 't-9');
    enterThread(PROJECT_ID, 't-3');

    expect(open.mock.calls).toEqual([
      ['/p/other/?thread=t-9', '_blank', 'noopener,noreferrer'],
      [`/p/${PROJECT_ID}/?thread=t-3`, '_blank', 'noopener,noreferrer'],
    ]);
    const s = useChatStore.getState();
    expect(s.chatOpen).toBe(false);
    expect(s.chatThreadId).toBe('t-1');
  });

  it('the chat panel marker follows the mounted overlay', () => {
    expect(hasChatPanel()).toBe(false);
    unregister = registerChatPanel();
    expect(hasChatPanel()).toBe(true);
    expect(tabShowsProjectWithChat(PROJECT_ID)).toBe(true);
    expect(tabShowsProjectWithChat('other')).toBe(false);
    unregister();
    unregister();
    unregister = null;
    expect(hasChatPanel()).toBe(false);
    expect(tabShowsProjectWithChat(PROJECT_ID)).toBe(false);
  });
});
