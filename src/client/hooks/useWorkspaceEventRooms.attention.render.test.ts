// @vitest-environment happy-dom
/**
 * M50 (`n06k1lnp` „Powiadomienia systemowe”, `1bd92aq2` „Rama trasy
 * workspace'u”): the workspace route frame — one socket per room of a project
 * with a ready context — turns `thread:attention` into a browser Notification
 * with the same notifications module as the project route, outside the
 * invalidation batcher. Driven through the real `useWorkspaceEventRooms`
 * socket handler over a stand-in WebSocket, with a stand-in global
 * `Notification`; no project route is mounted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { useWorkspaceEventRooms } from './useWorkspaceEventRooms.js';
import { resetHandledThreadAttention } from '../lib/thread-notifications.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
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

const defaultListing = {
  projects: [
    { id: 'proj-a', name: 'Project A', cwd: '/w/a', live: true, projectType: 'spec', projectTypeName: 'Spec' },
    { id: 'proj-b', name: 'Project B', cwd: '/w/b', live: false, projectType: 'spec', projectTypeName: 'Spec' },
  ],
};
let listing: typeof defaultListing = defaultListing;

let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

function Probe() {
  useWorkspaceEventRooms();
  return null;
}

async function mount() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  });
  // Let the workspace listing resolve and the rooms' effect open the sockets.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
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
  FakeSocket.all = [];
  listing = defaultListing;
  resetHandledThreadAttention();
  FakeNotification.permission = 'granted';
  window.localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      String(url) === '/api/workspace'
        ? new Response(JSON.stringify(listing), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('{}', { status: 200 }),
    ),
  );
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('Notification', FakeNotification);
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  window.localStorage.clear();
  FakeSocket.all = [];
});

describe('workspace route frame: thread:attention → system notification', () => {
  it('[ac:ac-karta-otwarta-tylko-na-trasie-workspa] on the workspace route, with the preference on and permission granted, a thread:attention from a room socket constructs one Notification at once, outside the batcher', async () => {
    window.localStorage.setItem('c4s:settings:notifications', JSON.stringify({ v: 1, data: true }));
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    await mount();

    // One socket per room of a ready project — only `proj-a` is live.
    expect(FakeSocket.all).toHaveLength(1);
    expect(FakeSocket.all[0]?.url).toContain('project=proj-a');

    act(() => FakeSocket.all[0]!.emit(event));

    // No timer advanced: the event bypasses the 500 ms batching window.
    expect(constructed).toHaveLength(1);
    const [shown] = constructed;
    expect(shown?.title).toBe('Fix the login flow');
    expect(shown?.options?.body).toBe('Project A\nPlan: login.md\nNeeds your answer');
    expect(shown?.options?.tag).toBe('proj-a:t-1:2026-12-20T10:00:00.000Z');

    // Not a cache invalidation: nothing is queued for the batcher.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(invalidate).not.toHaveBeenCalled();
    invalidate.mockRestore();
  });

  it('[ac:ac-kilka-kopii-tego-samego-zdarzenia-thr] three copies of the same thread:attention (one per room of three ready projects) give one Notification tagged with its identity; another settledAt gives a second one', async () => {
    window.localStorage.setItem('c4s:settings:notifications', JSON.stringify({ v: 1, data: true }));
    listing = {
      projects: [
        { id: 'proj-a', name: 'Project A', cwd: '/w/a', live: true, projectType: 'spec', projectTypeName: 'Spec' },
        { id: 'proj-b', name: 'Project B', cwd: '/w/b', live: true, projectType: 'spec', projectTypeName: 'Spec' },
        { id: 'proj-c', name: 'Project C', cwd: '/w/c', live: true, projectType: 'spec', projectTypeName: 'Spec' },
      ],
    };
    await mount();

    // One socket per room: the `every-room` event arrives once on each.
    expect(FakeSocket.all).toHaveLength(3);
    act(() => {
      for (const socket of FakeSocket.all) socket.emit(event);
    });

    expect(constructed).toHaveLength(1);
    expect(constructed[0]?.options?.tag).toBe(`${event.projectId}:${event.threadId}:${event.settledAt}`);

    // A later settle of the same thread is a new identity: a second notification.
    const later = { ...event, settledAt: '2026-12-20T10:05:00.000Z' };
    act(() => {
      for (const socket of FakeSocket.all) socket.emit(later);
    });
    expect(constructed).toHaveLength(2);
    expect(constructed[1]?.options?.tag).toBe(`${later.projectId}:${later.threadId}:${later.settledAt}`);
  });

  it('with the preference off, a thread:attention on the workspace route gives no Notification', async () => {
    await mount();
    act(() => FakeSocket.all[0]!.emit(event));
    expect(constructed).toHaveLength(0);
  });
});
