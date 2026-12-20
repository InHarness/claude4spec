// @vitest-environment happy-dom
/**
 * M50 (`n06k1lnp` „Powiadomienia systemowe”): on the project route the shell
 * turns `thread:attention` into a browser Notification when the preference
 * `c4s:settings:notifications` (`{v:1, data}`, read at the moment of the event)
 * is on and the browser granted permission. Driven through the real
 * `useFileWatcher` socket handler over a stand-in WebSocket, with a stand-in
 * global `Notification`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../runtime/boot-plugins.js', () => ({ reloadFrontendPlugins: () => Promise.resolve() }));
vi.mock('../core/plugin-host/host.js', () => ({
  clientPluginHost: { getAvailable: () => undefined, listEntities: () => [] },
}));

import { useFileWatcher } from './useFileWatcher.js';
import { resetHandledThreadAttention } from '../lib/thread-notifications.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSocket {
  static last: FakeSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  close() {}
  emit(event: unknown) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

const constructed: Array<{ title: string; options?: NotificationOptions }> = [];
class FakeNotification {
  static permission: NotificationPermission = 'granted';
  constructor(title: string, options?: NotificationOptions) {
    constructed.push({ title, options });
  }
}

let host: HTMLDivElement;
let root: Root;

function Probe() {
  useFileWatcher();
  return null;
}

async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  });
}

const event = {
  kind: 'thread:attention',
  projectId: 'proj-a',
  projectName: 'Project A',
  threadId: 't-1',
  title: 'Fix the login flow',
  awaitingInput: true,
  settledAt: '2026-12-20T10:00:00.000Z',
  planPath: 'plans/login.md',
  briefPath: null,
  patchPath: null,
};

beforeEach(() => {
  constructed.length = 0;
  resetHandledThreadAttention();
  FakeNotification.permission = 'granted';
  window.localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('Notification', FakeNotification);
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  window.localStorage.clear();
  FakeSocket.last = null;
});

describe('thread:attention → system notification', () => {
  it('[ac:ac-przy-wlaczonej-preferencji-powiadomie] with the preference on and permission granted, a thread:attention from the socket constructs exactly one Notification, at once (outside the invalidation batcher)', async () => {
    window.localStorage.setItem('c4s:settings:notifications', JSON.stringify({ v: 1, data: true }));
    await mount();

    act(() => FakeSocket.last!.emit(event));

    // No timer advanced: the event bypasses the 500 ms batching window.
    expect(constructed).toHaveLength(1);
    const [shown] = constructed;
    expect(shown?.title).toBe('Fix the login flow');
    expect(shown?.options?.body).toBe('Project A\nPlan: login.md\nNeeds your answer');
    expect(shown?.options?.tag).toBe('proj-a:t-1:2026-12-20T10:00:00.000Z');
  });

  it('[ac:ac-przy-wylaczonej-preferencji-powiadomi] with permission granted, a missing key or {v:1,data:false} gives no Notification; switching the key to true between events makes the next event notify (read at the moment of the event)', async () => {
    FakeNotification.permission = 'granted';
    await mount();

    // Key absent: the default is off.
    expect(window.localStorage.getItem('c4s:settings:notifications')).toBeNull();
    act(() => FakeSocket.last!.emit(event));
    expect(constructed).toHaveLength(0);

    // Explicitly off.
    window.localStorage.setItem('c4s:settings:notifications', JSON.stringify({ v: 1, data: false }));
    act(() => FakeSocket.last!.emit({ ...event, settledAt: '2026-12-20T10:01:00.000Z' }));
    expect(constructed).toHaveLength(0);

    // Switched on without a reload or remount: the next event notifies.
    window.localStorage.setItem('c4s:settings:notifications', JSON.stringify({ v: 1, data: true }));
    act(() => FakeSocket.last!.emit({ ...event, settledAt: '2026-12-20T10:02:00.000Z' }));
    expect(constructed).toHaveLength(1);
    expect(constructed[0]?.title).toBe('Fix the login flow');
  });

  it('reads the preference at the moment of the event: off (default) or without permission, no Notification', async () => {
    await mount();
    act(() => FakeSocket.last!.emit(event));
    expect(constructed).toHaveLength(0);

    window.localStorage.setItem('c4s:settings:notifications', JSON.stringify({ v: 1, data: true }));
    FakeNotification.permission = 'default';
    act(() => FakeSocket.last!.emit(event));
    expect(constructed).toHaveLength(0);

    FakeNotification.permission = 'granted';
    act(() => FakeSocket.last!.emit(event));
    expect(constructed).toHaveLength(1);
  });
});
