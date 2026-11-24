// @vitest-environment happy-dom
/**
 * M21, ui-view `briefs-list` — the `/briefs` list's per-brief implementation
 * badge. `c4s mark-brief-implemented` flips a brief's flag with a single
 * `PATCH /api/artifacts/brief/:path/frontmatter` carrying
 * `{ frontmatter: { implemented: true } }` (`core/agent/mark-brief-implemented.ts`);
 * the server's frontmatter projection then broadcasts `briefs:changed`, on
 * which the file watcher refetches `['briefs', 'list']`
 * (`hooks/useFileWatcher.ts`). The list's next read carries `implemented: true`
 * and the row's badge goes from `pending` to `implemented`.
 *
 * The real `BriefsList`, `ImplementedBadge`, `useBriefs`/`usePatches` hooks and
 * `briefsApi` run; only `fetch` (the server) and the router's `Link` are fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@tanstack/react-router', () => ({
  Link: (props: { children?: unknown }) => createElement('a', null, props?.children as never),
}));
vi.mock('../state/chat.js', () => ({
  useChatStore: (sel: (s: unknown) => unknown) => sel({ setChatThreadId: () => {}, setChatOpen: () => {} }),
}));

import { BriefsList } from './BriefsList.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BRIEF = 'v1-to-v2.md';

/** The server: one brief whose frontmatter the frontmatter route writes and the list route reads. */
const server = {
  frontmatter: {} as Record<string, unknown>,
  calls: [] as Array<{ method: string; url: string; body?: string }>,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function fakeFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const method = init?.method ?? 'GET';
  server.calls.push({ method, url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
  if (method === 'GET' && /\/artifacts\/brief(\?.*)?$/.test(url)) {
    const q = /[?&]implemented=(true|false)/.exec(url)?.[1];
    const implemented = server.frontmatter.implemented === true;
    const rows =
      q === undefined || (q === 'true') === implemented
        ? [{ path: BRIEF, frontmatter: server.frontmatter, updatedAt: '2026-10-01T10:00:00.000Z' }]
        : [];
    return json(200, { data: rows });
  }
  if (method === 'GET' && /\/artifacts\/patch(\?.*)?$/.test(url)) {
    return json(200, { data: [] });
  }
  if (method === 'PATCH' && /\/artifacts\/brief\/v1-to-v2\.md\/frontmatter$/.test(url)) {
    const { frontmatter } = JSON.parse(String(init!.body)) as { frontmatter: Record<string, unknown> };
    server.frontmatter = { ...server.frontmatter, ...frontmatter };
    return json(200, { data: { path: BRIEF, hash: 'h2', frontmatter: server.frontmatter } });
  }
  return json(404, { error: { code: 'NOT_FOUND', message: url } });
}

let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

async function flush(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}
async function render() {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(BriefsList)));
  });
  for (let i = 0; i < 5; i++) await flush();
}
/** The badge of the brief's row: the `ImplementedBadge` wrapper carries the state in its tooltip. */
const badge = () =>
  host.querySelector<HTMLElement>('[title^="Brief implemented"], [title^="Brief pending"]');

beforeEach(() => {
  window.localStorage.clear();
  server.frontmatter = {
    type: 'brief',
    from_release: '1.0.0',
    to_release: '2.0.0',
    generated_at: '2026-10-01T10:00:00.000Z',
    implemented: false,
  };
  server.calls = [];
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  qc.clear();
  vi.unstubAllGlobals();
});

describe('BriefsList (/briefs)', () => {
  it('[ac:ac-c4s-mark-brief-implemented-przestawia] c4s mark-brief-implemented flips the brief row badge on /briefs from pending to implemented', async () => {
    await render();

    // Before: the brief is listed, and its badge reads pending.
    expect(host.textContent).toContain(BRIEF);
    expect(badge()).not.toBeNull();
    expect(badge()!.getAttribute('title')).toMatch(/^Brief pending/);
    expect(badge()!.textContent).toContain('pending');
    expect(badge()!.textContent).not.toContain('implemented');

    // `c4s mark-brief-implemented v1-to-v2.md`: the one PATCH the command sends
    // (`core/agent/mark-brief-implemented.ts`), then the `briefs:changed`
    // broadcast, on which the watcher refetches the briefs list.
    await act(async () => {
      await fetch('/api/artifacts/brief/v1-to-v2.md/frontmatter', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ frontmatter: { implemented: true } }),
      });
    });
    expect(server.frontmatter.implemented).toBe(true);
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['briefs', 'list'] });
    });
    for (let i = 0; i < 5; i++) await flush();

    // After: the same row, the badge now reads implemented (✅), no longer pending.
    const listReads = server.calls.filter((c) => c.method === 'GET' && /\/artifacts\/brief(\?.*)?$/.test(c.url));
    expect(listReads.length).toBeGreaterThanOrEqual(2);
    expect(host.textContent).toContain(BRIEF);
    expect(badge()).not.toBeNull();
    expect(badge()!.getAttribute('title')).toMatch(/^Brief implemented/);
    expect(badge()!.textContent).toContain('implemented');
    expect(badge()!.textContent).not.toContain('pending');
  });
});
