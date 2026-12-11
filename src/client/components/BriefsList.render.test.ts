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
  useNavigate: () => () => {},
}));
vi.mock('../state/chat.js', () => ({
  useChatStore: (sel: (s: unknown) => unknown) =>
    sel({ setChatThreadId: () => {}, setChatOpen: () => {}, setSeedPrompt: () => {} }),
}));

import { BriefsList } from './BriefsList.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BRIEF = 'v1-to-v2.md';

/** The server: one brief whose frontmatter the frontmatter route writes and the list route reads. */
const server = {
  frontmatter: {} as Record<string, unknown>,
  /** Extra briefs listed after the first one (2.1.121 Origin column cases). */
  more: [] as Array<{ path: string; frontmatter: Record<string, unknown> }>,
  /** The declared spec projects (`GET /api/code-spec-projects`). */
  specs: [] as Array<{ id: string; name: string | null; projectType: string | null; status: string }>,
  /** The released releases of each spec project (`GET /api/code-spec-projects/:id/scope`). */
  releases: {} as Record<string, string[]>,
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
    if (q === undefined) {
      for (const m of server.more) rows.push({ ...m, updatedAt: '2026-10-01T10:00:00.000Z' });
    }
    return json(200, { data: rows });
  }
  if (method === 'GET' && /\/code-spec-projects$/.test(url)) {
    return json(200, { data: { projects: server.specs, candidates: [] } });
  }
  const scope = /\/code-spec-projects\/([^/?]+)\/scope/.exec(url);
  if (method === 'GET' && scope) {
    const names = server.releases[decodeURIComponent(scope[1]!)] ?? [];
    return json(200, {
      data: {
        releases: names.map((name) => ({ name, description: null, createdAt: '2026-10-01T10:00:00.000Z' })),
        total: names.length,
        hasMore: false,
        roots: [{ rootId: 'pages' }],
      },
    });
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
    origin: { spec: 'app-spec', from: '1.0.0', to: '2.0.0' },
    generated_at: '2026-10-01T10:00:00.000Z',
    implemented: false,
  };
  server.more = [];
  server.specs = [{ id: 'app-spec', name: 'App spec', projectType: 'spec', status: 'ready' }];
  server.releases = { 'app-spec': ['2.0.0', '1.0.0'] };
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

  it('[entity:briefs-list] the Origin column: spec and window, `from the beginning` at `from: null`, "from conversation" without `origin`, and a warning for an undeclared spec or a release that is gone', async () => {
    server.more = [
      {
        path: 'initial-to-1-0-0.md',
        frontmatter: { type: 'brief', origin: { spec: 'app-spec', from: null, to: '1.0.0' }, generated_at: '2026-09-01T00:00:00.000Z' },
      },
      { path: 'brief-2026-10-02.md', frontmatter: { type: 'brief', generated_at: '2026-10-02T00:00:00.000Z' } },
      {
        path: 'gone-spec.md',
        frontmatter: { type: 'brief', origin: { spec: 'old-spec', from: '1.0.0', to: '2.0.0' }, generated_at: '2026-08-01T00:00:00.000Z' },
      },
      {
        path: 'gone-release.md',
        frontmatter: { type: 'brief', origin: { spec: 'app-spec', from: '0.9.0', to: '1.0.0' }, generated_at: '2026-07-01T00:00:00.000Z' },
      },
    ];
    await render();

    const originOf = (path: string) => {
      const row = Array.from(host.querySelectorAll('a')).find((a) => a.textContent === path)!.closest('div.flex-1')!;
      return Array.from(row.querySelectorAll<HTMLElement>('[title]')).find((el) => !/^Brief (implemented|pending)/.test(el.title))!;
    };
    expect(originOf(BRIEF).textContent).toContain('app-spec · 1.0.0 → 2.0.0');
    expect(originOf('initial-to-1-0-0.md').textContent).toContain('app-spec · from the beginning → 1.0.0');
    expect(originOf('brief-2026-10-02.md').textContent).toContain('from conversation');
    for (const ok of [BRIEF, 'initial-to-1-0-0.md', 'brief-2026-10-02.md']) {
      expect(originOf(ok).textContent).not.toContain('⚠');
    }
    expect(originOf('gone-spec.md').textContent).toContain('⚠');
    expect(originOf('gone-spec.md').title).toMatch(/old-spec is no longer declared.*can still be implemented/);
    expect(originOf('gone-release.md').textContent).toContain('⚠');
    expect(originOf('gone-release.md').title).toMatch(/Release 0\.9\.0 no longer exists in app-spec/);

    // The list renders the server's order as it came — no client-side sort.
    const paths = Array.from(host.querySelectorAll('a')).map((a) => a.textContent).filter((t) => t?.endsWith('.md'));
    expect(paths).toEqual([BRIEF, 'initial-to-1-0-0.md', 'brief-2026-10-02.md', 'gone-spec.md', 'gone-release.md']);
  });

  it('[entity:briefs-list] the "Generate brief" action in the header opens the brief-generate window; no release-detail action is pointed at', async () => {
    await render();
    expect(host.textContent).not.toContain('Generate brief from this release');
    const action = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Generate brief');
    expect(action).toBeDefined();
    await act(async () => {
      action!.click();
    });
    for (let i = 0; i < 5; i++) await flush();
    expect(host.querySelector('form h3')?.textContent).toBe('Generate brief');
    const spec = host.querySelector<HTMLSelectElement>('form select')!;
    expect(Array.from(spec.options).map((o) => o.textContent)).toEqual(['— pick a specification —', 'App spec']);
  });

  it('[entity:briefs-list] state `no-declared-specs`: a pointer to the settings, and the briefs from a conversation stay listed', async () => {
    server.specs = [];
    server.frontmatter = { type: 'brief', generated_at: '2026-10-01T10:00:00.000Z', implemented: false };
    await render();
    const pointer = host.querySelector('[data-testid="briefs-no-declared-specs"]');
    expect(pointer).not.toBeNull();
    expect(pointer!.textContent).toContain('Settings → Spec projects');
    expect(host.textContent).toContain(BRIEF);
    expect(host.textContent).toContain('from conversation');
  });

  it('[entity:briefs-list] 2.1.121 (M23 `m23ui01`): no patches on /briefs — no nested patch rows, no "Orphaned patches" group, and no patch list is read', async () => {
    await render();
    expect(host.textContent).toContain(BRIEF);
    expect(host.textContent).not.toContain('Orphaned patches');
    expect(server.calls.some((c) => /\/artifacts\/patch/.test(c.url))).toBe(false);
  });

  it('the row reads "last modified" relative to now for an ISO `…Z` updatedAt — no NaN, no Invalid Date', async () => {
    // The list route hands `updatedAt: 2026-10-01T10:00:00.000Z`; three hours later.
    const now = Date.parse('2026-10-01T13:00:00.000Z');
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      await render();
      expect(host.textContent).toContain(BRIEF);
      expect(host.textContent).toContain('last modified 3h ago');
      expect(host.textContent).not.toContain('NaN');
      expect(host.textContent).not.toContain('Invalid Date');
    } finally {
      spy.mockRestore();
    }
  });

  it('[entity:briefs-list] state `empty`: no briefs yet, with the "Generate brief" action', async () => {
    // The list route answers no brief at all.
    const realFetch = fakeFetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) =>
        /\/artifacts\/brief(\?.*)?$/.test(String(input)) && (init?.method ?? 'GET') === 'GET'
          ? json(200, { data: [] })
          : realFetch(input, init),
      ),
    );
    await render();
    expect(host.textContent).toContain('No briefs yet.');
    const actions = Array.from(host.querySelectorAll('button')).filter((b) => b.textContent?.trim() === 'Generate brief');
    // One in the header, one in the empty state.
    expect(actions).toHaveLength(2);
  });
});
