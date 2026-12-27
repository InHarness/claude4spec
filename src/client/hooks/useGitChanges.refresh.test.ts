// @vitest-environment happy-dom
/**
 * 2.2.40 (M28 8i5qf0xx "Stan", endpoint `get-api-git-changes`) — the GIT page's
 * list of uncommitted files stays fresh: the WS map `git:status-changed` →
 * `["git-changes"]` (through the real `useFileWatcher` socket handler and
 * through the workspace route's map), and a refetch when the window regains
 * focus. No polling.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../lib/project-reload.js', () => ({ reloadProjectRoute: () => {} }));
// The watcher's plugin branches are not exercised here; keep their runtimes out.
vi.mock('../runtime/boot-plugins.js', () => ({ reloadFrontendPlugins: () => Promise.resolve() }));
vi.mock('../core/plugin-host/host.js', () => ({
  clientPluginHost: { getAvailable: () => undefined, listEntities: () => [] },
}));

import { useFileWatcher } from './useFileWatcher.js';
import { useGitChanges } from './useGitChanges.js';
import { workspaceRouteInvalidationsFor } from './useWorkspaceEventRooms.js';
import { useGitOpsStore } from '../state/gitOps.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Minimal WebSocket double: the test plays server events through `emit`. */
class FakeSocket {
  static last: FakeSocket | null = null;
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

const CHANGES = {
  detected: true,
  error: null,
  groups: [],
  outsideProjects: [{ path: 'workspace.json', index: 'unmodified', worktree: 'modified' }],
  total: 1,
  truncated: false,
};

let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;
const changesCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url) === '/api/git/changes').length;

function Probe(props: { watch: boolean; enabled: boolean }) {
  if (props.watch) useFileWatcher();
  useGitChanges({ enabled: props.enabled });
  return null;
}

async function mount(watch: boolean, enabled = true) {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe, { watch, enabled })));
  });
  await settle();
}

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  useGitOpsStore.setState({ ops: [] });
  window.sessionStorage.clear();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  fetchMock = vi.fn(async () => new Response(JSON.stringify(CHANGES), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('WebSocket', FakeSocket);
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
  FakeSocket.last = null;
});

describe('git changes refresh — WS event', () => {
  it('[ac:ac-klient-po-odebraniu-git-status-change-2] git:status-changed makes the client fetch GET /api/git/changes again', async () => {
    await mount(true);
    expect(changesCalls()).toBe(1);
    expect(FakeSocket.last).not.toBeNull();

    act(() => FakeSocket.last!.emit({ kind: 'git:status-changed', headChanged: false }));
    // The watcher batches invalidations in a 500 ms window.
    await settle(500);
    await settle();

    expect(changesCalls()).toBe(2);
  });

  it('[ac:ac-klient-po-odebraniu-git-status-change-2] the workspace route\'s map invalidates ["git-changes"] on git:status-changed, so the GIT page fetches GET /api/git/changes again', async () => {
    await mount(false);
    expect(changesCalls()).toBe(1);

    await act(async () => {
      const keys = workspaceRouteInvalidationsFor('git:status-changed');
      await Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));
    });
    await settle();

    expect(changesCalls()).toBe(2);
  });

  it('other events do not refetch the list (no refresh on background writes)', async () => {
    await mount(true);
    expect(changesCalls()).toBe(1);

    act(() => FakeSocket.last!.emit({ kind: 'file:changed', rootId: 'pages', path: 'a.md', origin: 'agent' }));
    await settle(500);
    await settle();

    expect(changesCalls()).toBe(1);
  });
});

describe('git changes refresh — window focus', () => {
  it('the window regaining focus makes the client fetch GET /api/git/changes again', async () => {
    await mount(false);
    expect(changesCalls()).toBe(1);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();
    expect(changesCalls()).toBe(2);

    // The page becoming visible again (tab switch) is a focus return too.
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    expect(changesCalls()).toBe(3);
  });

  it('a disabled query (status not detected) never requests the list, not even on focus', async () => {
    await mount(false, false);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();
    expect(changesCalls()).toBe(0);
  });
});
