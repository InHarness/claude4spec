// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * 2.1.193 (M53 `wraq0g4h`, `d9gykwf8`; M46 `l9e7uepe`) — "Delegated from: <thread>" (2.2.8, English):
 * the delegator of a delegated thread, read through the detail route of the
 * project it lies in. The caller is one link (`href` = `/p/<project>/?thread=<id>`)
 * whose click goes through the rule „Wejście do wątku” (M53 `wpls9upl`): the
 * tab's own chat panel when it shows the caller's project with one, a new tab
 * otherwise; a caller that is gone (`404`) reads "deleted thread", without a link.
 */
const h = vi.hoisted(() => ({
  local: [] as string[],
  foreign: [] as string[],
  /** Status of the caller's detail per thread id; absent = 200 with a title. */
  status: {} as Record<string, number>,
  answer(url: string): Response {
    const id = decodeURIComponent(url.split('/').at(-1)!);
    const status = this.status[id] ?? 200;
    return new Response(
      JSON.stringify(status === 200 ? { data: { title: `Title of ${id}` } } : { error: { code: 'NOT_FOUND' } }),
      { status, headers: { 'content-type': 'application/json' } },
    );
  },
}));

vi.mock('../lib/api-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api-core.js')>()),
  PROJECT_ID: 'here',
  API_BASE: '/api/projects/here',
  apiFetch: async (url: string) => {
    h.local.push(url);
    return h.answer(url);
  },
}));

import { DelegatedByLabel, parseDelegationMarker } from './DelegatedBy.js';
import { registerChatPanel } from './threadEntry.js';
import { useChatStore } from '../state/chat.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let unregisterPanel: (() => void) | null = null;

beforeEach(() => {
  h.local = [];
  h.foreign = [];
  h.status = {};
  vi.stubGlobal('fetch', async (url: string) => {
    h.foreign.push(url);
    return h.answer(url);
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  unregisterPanel?.();
  unregisterPanel = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function renderLabel(marker: string, linked = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(DelegatedByLabel, { marker, linked }))),
  );
  await flush();
  return host.querySelector(`[data-delegated-by="${marker}"]`) as HTMLElement | null;
}

describe('parseDelegationMarker', () => {
  it('reads <workspace>/<project>/<threadId>; anything else is no marker', () => {
    expect(parseDelegationMarker('ws/proj/t1')).toEqual({ workspace: 'ws', project: 'proj', threadId: 't1' });
    expect(parseDelegationMarker(null)).toBeNull();
    expect(parseDelegationMarker(undefined)).toBeNull();
    expect(parseDelegationMarker('')).toBeNull();
    expect(parseDelegationMarker('proj/t1')).toBeNull();
    expect(parseDelegationMarker('ws//t1')).toBeNull();
    expect(parseDelegationMarker('ws/proj/t1/extra')).toBeNull();
  });
});

describe('DelegatedByLabel', () => {
  it('[ac:ac-naglowek-watku-zleconego-ktorego-wola] a caller in this project, in a tab with the chat panel: the link opens it in the panel, in place', async () => {
    unregisterPanel = registerChatPanel();
    useChatStore.setState({ chatOpen: false, chatThreadId: 'delegated-1', chatScreen: 'thread' });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const label = await renderLabel('ws/here/caller-1', true);
    expect(h.local).toEqual(['/api/threads/caller-1']);
    expect(label?.textContent).toBe('Delegated from: Title of caller-1');
    expect(label?.getAttribute('title')).toBe('Delegated from: Title of caller-1');
    expect(label!.querySelector('button')).toBeNull();
    const link = label!.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/p/here/?thread=caller-1');
    await act(async () => {
      link.click();
    });
    expect(useChatStore.getState().chatThreadId).toBe('caller-1');
    expect(useChatStore.getState().chatOpen).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });

  it('[ac:ac-wejscie-do-watku-innego-projektu-niz] a caller in another project: read through that project\'s route; the link (href kept for a middle click) opens /p/<project>/?thread=<id> in a new tab', async () => {
    unregisterPanel = registerChatPanel();
    useChatStore.setState({ chatOpen: true, chatThreadId: 'delegated-2', chatScreen: 'thread' });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const label = await renderLabel('ws/other/caller-2', true);
    expect(h.foreign).toEqual(['/api/projects/other/threads/caller-2']);
    const link = label!.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/p/other/?thread=caller-2');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.textContent).toBe('other / Title of caller-2');
    expect(label!.querySelector('button')).toBeNull();
    await act(async () => {
      link.click();
    });
    expect(open).toHaveBeenCalledWith('/p/other/?thread=caller-2', '_blank', 'noopener,noreferrer');
    expect(useChatStore.getState().chatThreadId).toBe('delegated-2');
  });

  it('[ac:ac-naglowek-watku-zleconego-ktorego-wola] a caller that is gone (404) reads "deleted thread" without a link', async () => {
    h.status['gone-1'] = 404;
    const label = await renderLabel('ws/other/gone-1', true);
    expect(label?.textContent).toBe('Delegated from: deleted thread');
    expect(label?.getAttribute('title')).toBe('Delegated from: deleted thread');
    expect(label!.querySelector('a, button')).toBeNull();
    expect(label!.querySelector('[data-delegated-by-deleted]')).not.toBeNull();
  });

  it('[ac:ac-wiersz-listy-watku-z-niepustym-delega] without linked (the list row) the delegator is plain text, not a link', async () => {
    const label = await renderLabel('ws/other/caller-3');
    expect(label?.textContent).toBe('Delegated from: other / Title of caller-3');
    expect(label!.querySelector('a, button')).toBeNull();
  });

  it('a malformed marker renders nothing and reads nothing', async () => {
    const label = await renderLabel('not-a-marker', true);
    expect(label).toBeNull();
    expect(h.local).toEqual([]);
    expect(h.foreign).toEqual([]);
  });
});
