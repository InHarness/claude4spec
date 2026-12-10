// @vitest-environment happy-dom
/**
 * 2.1.98 (M56 L5 mom65nly; 2.1.121: ui-view `workspace-shadows`) — the
 * conflict preview of the shadow screen: in `shadow-only` mode each entry of the conflict
 * list expands into a preview from `GET /api/shadow-conflict`, loaded on the
 * first expansion — the hunks as three sides master / base / shadow with the
 * first line number of each side and the context lines; an entry without
 * hunks shows its kind's label; an entity file's header shows `<type>/<slug>`;
 * a spinner while loading, the error message after a failure. The cache key
 * `['shadow-conflict', <repoRoot>, <ref>, <path>, <tipSha>, <headSha>]` takes its SHAs from
 * the current comparison; `git:status-changed` refreshes only the list (new
 * SHAs → a new key, a path that left the conflicts leaves the list); accepting
 * or rejecting the shadow removes `['shadow-conflict']` from the cache.
 *
 * The screen, its hooks and the real entry component are rendered; only the
 * network (`fetch`), the router's `Link`, the config, the entity registry and
 * the briefs list are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../hooks/useConfig.js', () => ({
  useConfig: () => ({ data: {} }),
}));
vi.mock('@tanstack/react-router', async () => {
  const React = await import('react');
  return {
    Link: ({ children, to }: { children?: unknown; to?: string }) =>
      React.createElement('a', { 'data-to': to }, children as never),
    useNavigate: () => () => {},
  };
});
vi.mock('../hooks/useBriefs.js', () => ({ useBriefs: () => ({ data: [] }) }));
vi.mock('./BriefsList.js', () => ({ ImplementedBadge: () => null }));
vi.mock('../core/plugin-host/host.js', () => ({
  clientPluginHost: {
    listAvailable: () => [{ type: 'endpoint', label: 'Endpoint', labelPlural: 'Endpoints' }],
    getEntity: (type: string) => (type === 'endpoint' ? { pathPrefix: '/endpoints' } : undefined),
    getAvailable: () => undefined,
    listEntities: () => [],
  },
}));
vi.mock('../entities/HostCard.js', async () => {
  const React = await import('react');
  return {
    HostCard: ({ slug }: { slug: string }) => React.createElement('div', { 'data-host-card': slug }),
  };
});
const endpointDef = vi.hoisted(() => ({
  label: 'Endpoint',
  renderCard: () => null,
  useGetBySlug: (slug: string) => ({ data: { slug, title: `master ${slug}` }, isLoading: false }),
}));
vi.mock('../entities/registry.js', () => ({
  getEntityDef: (type: string) => (type === 'endpoint' ? endpointDef : null),
}));
vi.mock('../entities/index.js', () => ({
  getEntityDef: (type: string) => (type === 'endpoint' ? endpointDef : null),
}));
vi.mock('../lib/project-reload.js', () => ({ reloadProjectRoute: () => {} }));

import { WorkspaceShadowsPage } from './shadows/WorkspaceShadowsPage.js';
import { handleGitStatusChanged } from '../lib/git-ws.js';
import { SHADOW_CONFLICT_KEY, shadowConflictKey, shadowDiffInvalidationFor } from '../lib/release-diff-invalidation.js';
import { useAcceptShadow, useRejectShadow } from '../hooks/useReleases.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHADOW = 'run-1/spec';
const TIP = 'bbbbbbb2222222222222222222222222222222';
const HEAD = 'ccccccc3333333333333333333333333333333';
const HEAD2 = 'eeeeeee5555555555555555555555555555555';
const PAGE = 'pages/a.md';
const ENTITY_FILE = 'entities/endpoint/get-x.json';
const REPO = '/repo';

function shadowDiff(over: Record<string, unknown> = {}) {
  return {
    mode: 'shadow-only',
    shadow: { id: SHADOW, tipSha: TIP },
    head: { sha: HEAD },
    base: { sha: 'aaaaaaa1111111111111111111111111111111' },
    masterAhead: 1,
    conflicts: [PAGE, ENTITY_FILE],
    mergePreview: true,
    outsideProjectFiles: [],
    releaseProjects: [{ projectId: 'app-spec', projectName: 'App spec' }],
    planFiles: [],
    touchesReleases: false,
    commits: [{ sha: TIP, subject: 'Spec run', body: '' }],
    projects: [{ projectId: 'app-spec', projectName: 'App spec', kind: 'spec', conflicts: [], entities: [], pages: [], before: {} }],
    ...over,
  };
}

function contentConflict(path: string, over: Record<string, unknown> = {}) {
  return {
    path,
    kind: 'content',
    hunks: [
      {
        start: { ours: 4, base: 3, theirs: 5 },
        contextBefore: ['# Title', '', 'intro'],
        ours: ['master line'],
        base: ['base line'],
        theirs: ['shadow line', 'shadow line 2'],
        contextAfter: ['outro'],
      },
    ],
    shadow: { id: SHADOW, tipSha: TIP },
    head: { sha: HEAD },
    ...over,
  };
}

type Answer = { status: number; body: unknown } | 'pending';

let diff: Record<string, unknown>;
let conflicts: Record<string, Answer>;
let fetchMock: ReturnType<typeof vi.fn>;
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

/** The request path, without the project prefix and (2.1.121) without the trailing `repoRoot` of the shadow routes. */
const normalize = (url: unknown) =>
  String(url)
    .replace(/^\/api\/projects\/[^/]+/, '/api')
    .replace(/^(\/api\/git\/shadows)\?repoRoot=.*$/, '$1')
    .replace(/&repoRoot=[^&]*$/, '');
const paths = () => fetchMock.mock.calls.map(([url]) => normalize(url));
const conflictRequests = () => paths().filter((p) => p.startsWith('/api/shadow-conflict'));
const diffRequests = () => paths().filter((p) => p.startsWith('/api/shadow-diff'));
const conflictUrl = (path: string) =>
  `/api/shadow-conflict?ref=${encodeURIComponent(SHADOW)}&path=${encodeURIComponent(path)}`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount() {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(WorkspaceShadowsPage, { requestedRef: SHADOW, requestedRepoRoot: REPO }),
      ),
    );
  });
  await flush();
}

const entry = (path: string) => host.querySelector<HTMLElement>(`[data-shadow-conflict="${path}"]`);

async function expand(path: string) {
  await act(async () => {
    entry(path)!.querySelector<HTMLButtonElement>('[data-shadow-conflict-toggle]')!.click();
  });
  await flush();
}

/** A `git:status-changed` through the real WS maps (M28's and M56's `['shadow-diff']` prefix). */
async function gitStatusChanged() {
  await act(async () => {
    const keys: unknown[][] = [];
    handleGitStatusChanged({ headChanged: false }, { queue: (k) => keys.push([...k]) });
    const diffPrefix = shadowDiffInvalidationFor('git:status-changed');
    if (diffPrefix) keys.push([...diffPrefix]);
    await Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));
  });
  await flush();
}

beforeEach(() => {
  diff = shadowDiff();
  conflicts = {
    [PAGE]: { status: 200, body: contentConflict(PAGE) },
    [ENTITY_FILE]: {
      status: 200,
      body: contentConflict(ENTITY_FILE, { entity: { type: 'endpoint', slug: 'get-x' } }),
    },
  };
  fetchMock = vi.fn(async (url: string) => {
    const path = normalize(url);
    if (path === '/api/releases') return json({ releases: [] });
    if (path === '/api/git/status') {
      return json({ detected: true, rootPath: '/repo', remoteUrl: null, branch: 'main', isDirty: false, ahead: null, behind: null, lastFetchedAt: null });
    }
    if (path === '/api/git/shadows') {
      return json({ shadows: [{ id: SHADOW, tipSha: TIP, tipCommittedAt: '2026-11-20T10:00:00.000Z', tipSubject: 'Spec run' }] });
    }
    if (path.startsWith('/api/shadow-diff?')) return json(diff);
    const m = path.match(/^\/api\/shadow-conflict\?ref=([^&]*)&path=(.*)$/);
    if (m) {
      const answer = conflicts[decodeURIComponent(m[2]!)] ?? {
        status: 404,
        body: { error: { code: 'SHADOW_CONFLICT_NOT_FOUND', message: 'The file is not in conflict' } },
      };
      if (answer === 'pending') return new Promise<Response>(() => {});
      return json(answer.body, answer.status);
    }
    if (path === '/api/shadow-reject') {
      return json({ outcome: 'deleted', rejected: [SHADOW], remote: null });
    }
    if (path === '/api/shadow-accept') {
      return json({ releases: [{ projectId: 'p', projectName: 'P', release: { name: '2.0.0' } }], gitSync: null, gitPush: null });
    }
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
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

describe('/workspace/shadows — conflict preview (M56 mom65nly, 2.1.98)', () => {
  it('[ac:ac-rozwiniecie-pozycji-listy-konfliktow] expanding an entry of the conflict list shows the conflict hunks — three sides master / base / shadow, each with its first line number and the context lines, loaded on the first expansion', async () => {
    await mount();

    // Lazy: nothing is asked before an expansion, and the entry is the path alone.
    expect(conflictRequests()).toEqual([]);
    expect(entry(PAGE)!.textContent).toBe(PAGE);
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-preview]')).toBeNull();

    await expand(PAGE);
    // Only the expanded entry is read; ref, path and (2.1.121) repoRoot travel percent-encoded in the query.
    expect(conflictRequests()).toEqual([conflictUrl(PAGE)]);
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toContain(`${conflictUrl(PAGE)}&repoRoot=${encodeURIComponent(REPO)}`);

    const hunks = entry(PAGE)!.querySelectorAll<HTMLElement>('[data-shadow-conflict-hunk]');
    expect(hunks).toHaveLength(1);
    const sides = Array.from(hunks[0]!.querySelectorAll<HTMLElement>('[data-hunk-side]'));
    expect(sides.map((s) => s.getAttribute('data-hunk-side'))).toEqual(['ours', 'base', 'theirs']);
    expect(sides.map((s) => s.querySelector('[data-hunk-side-header]')!.textContent)).toEqual([
      'master @ line 4',
      'base @ line 3',
      'shadow @ line 5',
    ]);
    const lines = (side: HTMLElement, kind: 'context' | 'hunk') =>
      Array.from(side.querySelectorAll(`[data-hunk-line="${kind}"]`)).map((l) => l.textContent);
    expect(lines(sides[0]!, 'hunk')).toEqual(['master line']);
    expect(lines(sides[1]!, 'hunk')).toEqual(['base line']);
    expect(lines(sides[2]!, 'hunk')).toEqual(['shadow line', 'shadow line 2']);
    // Context lines, before and after, on every side ('' renders as a blank cell).
    for (const side of sides) expect(lines(side, 'context')).toEqual(['# Title', ' ', 'intro', 'outro']);

    // Collapsing and expanding again reads nothing a second time.
    await expand(PAGE);
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-preview]')).toBeNull();
    await expand(PAGE);
    expect(conflictRequests()).toEqual([conflictUrl(PAGE)]);
    expect(entry(PAGE)!.querySelectorAll('[data-shadow-conflict-hunk]')).toHaveLength(1);
  });

  it('[ac:ac-rozwiniecie-pozycji-listy-konfliktow] an add/add hunk has no base: the base side shows no line number and no own lines', async () => {
    conflicts[PAGE] = {
      status: 200,
      body: contentConflict(PAGE, {
        hunks: [{ start: { ours: 1, base: null, theirs: 1 }, contextBefore: [], ours: ['a'], base: [], theirs: ['b'], contextAfter: [] }],
      }),
    };
    await mount();
    await expand(PAGE);
    const base = entry(PAGE)!.querySelector<HTMLElement>('[data-hunk-side="base"]')!;
    expect(base.querySelector('[data-hunk-side-header]')!.textContent).toBe('base');
    expect(base.querySelector('[data-hunk-start]')).toBeNull();
    expect(base.querySelectorAll('[data-hunk-line]')).toHaveLength(0);
    expect(entry(PAGE)!.querySelector('[data-hunk-side="ours"] [data-hunk-side-header]')!.textContent).toBe('master @ line 1');
  });

  it('[ac:ac-pozycja-konfliktu-bez-hunkow-w-zaklad] an entry of a conflict without hunks shows the label of its kind — "modify/delete", "rename", "binary file", "other"', async () => {
    const kinds = { 'modify-delete': 'modify/delete', rename: 'rename', binary: 'binary file', other: 'other' } as const;
    const files = Object.keys(kinds).map((k) => `pages/${k}.md`);
    diff = shadowDiff({ conflicts: files });
    for (const kind of Object.keys(kinds)) {
      conflicts[`pages/${kind}.md`] = { status: 200, body: contentConflict(`pages/${kind}.md`, { kind, hunks: [] }) };
    }
    await mount();

    for (const [kind, label] of Object.entries(kinds)) {
      const path = `pages/${kind}.md`;
      await expand(path);
      const preview = entry(path)!.querySelector<HTMLElement>('[data-shadow-conflict-preview]')!;
      expect(preview.querySelector(`[data-shadow-conflict-kind="${kind}"]`)!.textContent).toBe(label);
      expect(preview.querySelector('[data-shadow-conflict-hunk]')).toBeNull();
    }
    // A content conflict with hunks carries no kind label.
    diff = shadowDiff({ conflicts: [...files, PAGE] });
    await gitStatusChanged();
    await expand(PAGE);
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-kind]')).toBeNull();
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-hunk]')).not.toBeNull();
  });

  it('[ac:ac-naglowek-pozycji-pliku-encji-na-lisci] the header of an entity file\'s entry on the conflict list shows the label `<type>/<slug>`; a file that is no entity\'s shows none', async () => {
    await mount();
    await expand(ENTITY_FILE);
    await expand(PAGE);

    const header = entry(ENTITY_FILE)!.querySelector<HTMLElement>('[data-shadow-conflict-toggle]')!;
    expect(header.querySelector('[data-shadow-conflict-entity]')!.textContent).toBe('endpoint/get-x');
    expect(header.textContent).toContain(ENTITY_FILE);
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-entity]')).toBeNull();
  });

  it('[ac:ac-pozycja-listy-konfliktow-w-trakcie-la] an entry of the conflict list shows a spinner while its preview loads', async () => {
    conflicts[PAGE] = 'pending';
    await mount();
    await expand(PAGE);

    const loading = entry(PAGE)!.querySelector<HTMLElement>('[data-shadow-conflict-state="loading"]');
    expect(loading).not.toBeNull();
    expect(loading!.getAttribute('role')).toBe('status');
    expect(loading!.querySelector('.animate-spin')).not.toBeNull();
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-hunk]')).toBeNull();
    // Only the expanded entry loads.
    expect(entry(ENTITY_FILE)!.querySelector('[data-shadow-conflict-state]')).toBeNull();
  });

  it('[ac:ac-pozycja-listy-konfliktow-po-bledzie-p] after a failed preview the entry shows the error message where the hunks would be', async () => {
    conflicts[PAGE] = { status: 500, body: { error: { code: 'INTERNAL', message: 'git merge-tree failed' } } };
    await mount();
    await expand(PAGE);

    const preview = entry(PAGE)!.querySelector<HTMLElement>('[data-shadow-conflict-preview]')!;
    const failure = preview.querySelector<HTMLElement>('[data-shadow-conflict-state="error"]');
    expect(failure).not.toBeNull();
    expect(failure!.getAttribute('role')).toBe('alert');
    expect(failure!.textContent).toContain('git merge-tree failed');
    expect(preview.querySelector('[data-shadow-conflict-hunk]')).toBeNull();
    expect(preview.querySelector('[data-shadow-conflict-state="loading"]')).toBeNull();
    // The tab itself is not in its error state: the list and the rest stay.
    expect(host.querySelector('[data-shadow-state="error"]')).toBeNull();
    expect(entry(ENTITY_FILE)).not.toBeNull();
  });

  it('a failed preview is read again when the entry is expanded again (no automatic retry)', async () => {
    conflicts[PAGE] = { status: 500, body: { error: { code: 'INTERNAL', message: 'git merge-tree failed' } } };
    await mount();
    await expand(PAGE);
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-state="error"]')).not.toBeNull();
    expect(conflictRequests()).toEqual([conflictUrl(PAGE)]);

    conflicts[PAGE] = { status: 200, body: contentConflict(PAGE) };
    await expand(PAGE); // collapse
    await expand(PAGE); // expand again → retried
    expect(conflictRequests()).toEqual([conflictUrl(PAGE), conflictUrl(PAGE)]);
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-state="error"]')).toBeNull();
    expect(entry(PAGE)!.querySelectorAll('[data-shadow-conflict-hunk]')).toHaveLength(1);
  });

  it('[entity:workspace-shadows] master moved between the list and the expansion: the cache key carries the comparison\'s SHAs; `git:status-changed` refreshes the list only, new SHAs give a new key, a path that left the conflicts leaves the list', async () => {
    await mount();
    await expand(PAGE);
    expect(conflictRequests()).toEqual([conflictUrl(PAGE)]);
    expect(qc.getQueryData(shadowConflictKey(REPO, SHADOW, PAGE, TIP, HEAD))).toBeDefined();

    // The same SHAs: the event refreshes the comparison, not the expanded preview.
    const diffsBefore = diffRequests().length;
    await gitStatusChanged();
    expect(diffRequests().length).toBe(diffsBefore + 1);
    expect(conflictRequests()).toEqual([conflictUrl(PAGE)]);

    // Master moved: the refreshed comparison carries a new HEAD and no longer lists ENTITY_FILE.
    diff = shadowDiff({ head: { sha: HEAD2 }, conflicts: [PAGE] });
    conflicts[PAGE] = { status: 200, body: contentConflict(PAGE, { head: { sha: HEAD2 } }) };
    await gitStatusChanged();
    expect(conflictRequests()).toEqual([conflictUrl(PAGE), conflictUrl(PAGE)]);
    expect(qc.getQueryData(shadowConflictKey(REPO, SHADOW, PAGE, TIP, HEAD2))).toBeDefined();
    expect(entry(PAGE)!.querySelector('[data-shadow-conflict-hunk]')).not.toBeNull();
    expect(entry(ENTITY_FILE)).toBeNull();
  });
});

describe('accept / reject drop the conflict previews from the cache (M56 mom65nly, 2.1.98)', () => {
  function seed() {
    qc.setQueryData(shadowConflictKey(REPO, SHADOW, PAGE, TIP, HEAD), contentConflict(PAGE));
    qc.setQueryData(shadowConflictKey(REPO, SHADOW, ENTITY_FILE, TIP, HEAD), contentConflict(ENTITY_FILE));
  }
  const cached = () => qc.getQueryCache().findAll({ queryKey: [...SHADOW_CONFLICT_KEY] }).length;

  async function run(useHook: () => { mutate: (input: never) => void }, input: unknown) {
    const hook: { mutate?: (input: never) => void } = {};
    function Harness() {
      hook.mutate = useHook().mutate;
      return null;
    }
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(Harness)));
    });
    await act(async () => {
      hook.mutate!(input as never);
    });
    await flush();
  }

  it('[entity:workspace-shadows] a successful acceptance removes `[\'shadow-conflict\']` from the cache', async () => {
    seed();
    expect(cached()).toBe(2);
    await run(
      () => useAcceptShadow({ onSuccess: () => {}, onError: () => {} }),
      { repoRoot: '/repo', ref: SHADOW, name: '2.0.0', description: 'd', expectedTipSha: TIP, expectedHeadSha: HEAD },
    );
    expect(cached()).toBe(0);
  });

  it('[entity:workspace-shadows] every 200 answer of the rejection removes `[\'shadow-conflict\']` from the cache', async () => {
    seed();
    expect(cached()).toBe(2);
    await run(
      () => useRejectShadow({ onSuccess: () => {}, onError: () => {} }),
      { repoRoot: REPO, ref: SHADOW, expectedTipSha: TIP, expectedRejectSet: [{ id: SHADOW, tipSha: TIP }] },
    );
    expect(cached()).toBe(0);
  });
});
