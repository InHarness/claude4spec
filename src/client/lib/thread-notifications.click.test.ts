// @vitest-environment happy-dom
/**
 * M50 (`n06k1lnp` „Powiadomienia systemowe”, Kliknięcie): a click on the
 * system notification focuses the tab that showed it, closes the notification
 * and opens the thread by the rule „Wejście do wątku” (M53 `wpls9upl`): in
 * place when the tab shows the project with a chat panel, otherwise in a new
 * tab at `/p/<P>/?thread=<W>`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api-core.js')>()),
  PROJECT_ID: 'here',
  API_BASE: '/api/projects/here',
}));

import { registerChatPanel } from '../chat/threadEntry.js';
import { useChatStore } from '../state/chat.js';
import {
  NOTIFICATIONS_PREF_KEY,
  notifyThreadAttention,
  resetHandledThreadAttention,
  type ThreadAttentionEvent,
} from './thread-notifications.js';

class FakeNotification {
  static permission: NotificationPermission = 'granted';
  onclick: ((this: FakeNotification, ev: Event) => unknown) | null = null;
  closed = 0;
  constructor(
    public title: string,
    public options?: NotificationOptions,
  ) {}
  close(): void {
    this.closed += 1;
  }
  click(): void {
    this.onclick?.call(this, new Event('click'));
  }
}

const event = (projectId: string, threadId: string, settledAt: string): ThreadAttentionEvent => ({
  kind: 'thread:attention',
  projectId,
  projectName: projectId,
  threadId,
  title: 'A thread',
  awaitingInput: false,
  settledAt,
  planPath: null,
  briefPath: null,
  patchPath: null,
});

let unregister: (() => void) | null = null;

beforeEach(() => {
  resetHandledThreadAttention();
  window.localStorage.clear();
  window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, JSON.stringify({ v: 1, data: true }));
  vi.stubGlobal('Notification', FakeNotification);
  useChatStore.setState({ chatOpen: false, chatThreadId: 't-1', chatScreen: 'list' });
});

afterEach(() => {
  unregister?.();
  unregister = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('thread:attention notification click', () => {
  it('[ac:ac-klikniecie-powiadomienia-otwiera-wate] a click in a tab showing the project with a chat panel focuses the tab and opens the thread in place', () => {
    unregister = registerChatPanel();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});

    const shown = notifyThreadAttention(event('here', 't-2', '2026-12-20T10:00:00.000Z')) as unknown as FakeNotification;
    expect(shown).not.toBeNull();
    expect(typeof shown.onclick).toBe('function');

    shown.click();

    expect(focus).toHaveBeenCalledTimes(1);
    expect(shown.closed).toBe(1);
    const s = useChatStore.getState();
    expect(s.chatThreadId).toBe('t-2');
    expect(s.chatOpen).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });

  it('[ac:ac-klikniecie-powiadomienia-otwiera-wate] a click for another project opens /p/<project>/?thread=<id> in a new tab', () => {
    unregister = registerChatPanel();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});

    const shown = notifyThreadAttention(event('other', 't-9', '2026-12-20T10:01:00.000Z')) as unknown as FakeNotification;
    shown.click();

    expect(focus).toHaveBeenCalledTimes(1);
    expect(shown.closed).toBe(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('/p/other/?thread=t-9', '_blank', 'noopener,noreferrer');
    const s = useChatStore.getState();
    expect(s.chatThreadId).toBe('t-1');
    expect(s.chatOpen).toBe(false);
  });

  it('[ac:ac-klikniecie-powiadomienia-otwiera-wate] a click in a tab without a chat panel (a workspace route) opens a new tab, also for its own project', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    vi.spyOn(window, 'focus').mockImplementation(() => {});

    const own = notifyThreadAttention(event('here', 't-3', '2026-12-20T10:02:00.000Z')) as unknown as FakeNotification;
    own.click();

    expect(own.closed).toBe(1);
    expect(open).toHaveBeenCalledWith('/p/here/?thread=t-3', '_blank', 'noopener,noreferrer');
    const s = useChatStore.getState();
    expect(s.chatThreadId).toBe('t-1');
    expect(s.chatOpen).toBe(false);
  });
});
