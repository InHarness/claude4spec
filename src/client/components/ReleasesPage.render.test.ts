// @vitest-environment happy-dom
/**
 * 2.1.45 (M17 `releases-list`) — the `/releases` screen: two tabs, List and
 * Compare, switched in the header next to "+ Create release". The Compare tab's
 * label is „Changes (N)”, N being the unreleased counter — the ONE shared query
 * `useUnreleasedCount` (light delta newest release → current); „Changes” at
 * N = 0 and without any release. A click on the label only switches the tab
 * (no navigation; the screen's `tab` param, 2.1.46, only says where a visit
 * lands). The create-release window warns „No changes
 * since last release” at N = 0 and does not block creation.
 *
 * The screen, its hooks and the shared counter query are real; only the
 * network (`fetch`), the router's `Link`/`useNavigate` and the page/entity diff
 * cards are stubbed (the file card of the Files section is real).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('@tanstack/react-router', async () => {
  const React = await import('react');
  return {
    Link: ({ children, to, search }: { children?: unknown; to?: string; search?: unknown }) =>
      React.createElement(
        'a',
        { 'data-to': to, 'data-search': search === undefined ? undefined : JSON.stringify(search) },
        children as never,
      ),
    useNavigate: () => (opts: unknown) => {
      nav.calls.push(opts);
    },
  };
});
vi.mock('../core/plugin-host/host.js', () => ({
  clientPluginHost: {
    listAvailable: () => [{ type: 'endpoint', label: 'Endpoint', labelPlural: 'Endpoints' }],
    getAvailable: () => undefined,
    listEntities: () => [],
  },
}));
vi.mock('./release/EntityDiffCard.js', async () => {
  const React = await import('react');
  return {
    EntityDiffCard: ({ change }: { change: { slug: string } }) =>
      React.createElement('div', { 'data-entity-card': change.slug }),
  };
});
vi.mock('./release/PageDiffCard.js', async () => {
  const React = await import('react');
  return {
    PageDiffCard: ({ change }: { change: { path: string } }) =>
      React.createElement('div', { 'data-page-card': change.path }),
  };
});

import { ReleasesPage } from './ReleasesPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const release = (id: number, name: string) => ({
  id,
  name,
  slug: name,
  description: `Release ${name}`,
  createdBy: 'user',
  createdAt: `2026-10-0${id}T10:00:00.000Z`,
});

const pageChange = (path: string, op: 'created' | 'modified') => ({
  rootId: 'pages',
  path,
  op,
  added_sections: [],
  removed_sections: [],
  modified_sections: [],
  moved_sections: [],
  frontmatter_diff: null,
  xml_refs_diff: null,
});

/** Newest first, as `GET /api/releases` answers. */
let releaseList: Array<ReturnType<typeof release>>;
/** `total` of the light map newest → current — what the counter sums. */
let summaryTotal: { entities: number; pages: number; files?: number };
/** The raw delta the Compare tab renders, per `from` release name. */
let rawDiffs: Record<string, unknown>;
/** 2.1.121 — the patches `GET /api/artifacts/patch` lists (generic `ArtifactListItem` rows). */
let patchRows: Array<{ path: string; frontmatter: Record<string, unknown>; hash: string; updatedAt: string }>;
let fetchMock: ReturnType<typeof vi.fn>;
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

const paths = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    path: String(url).replace(/^\/api\/projects\/[^/]+/, '/api'),
    method: ((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase(),
  }));
const counterRequests = () => paths().filter((r) => r.path.includes('?view=operation&summaryOnly=true'));
const rawDiffRequests = () => paths().filter((r) => /\/diff\/current$/.test(r.path));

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
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(ReleasesPage)));
  });
  await flush();
}

function tabs(): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
}
const tabLabels = () => tabs().map((t) => t.textContent);
const compareTab = () => tabs()[1]!;
const listTab = () => tabs()[0]!;
function panel(id: 'list' | 'compare'): HTMLElement {
  const found = host.querySelector<HTMLElement>(`[role="tabpanel"][data-tab-panel="${id}"]`);
  if (!found) throw new Error(`tab panel "${id}" not rendered`);
  return found;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

function headerCreateButton(): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll('button')).find(
    (b) => b.getAttribute('role') !== 'tab' && b.textContent?.trim() === 'Create release',
  );
  if (!found) throw new Error('"Create release" button not rendered');
  return found;
}

function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  nav.calls = [];
  patchRows = [];
  releaseList = [release(2, 'v2'), release(1, 'v1')];
  summaryTotal = { entities: 1, pages: 2 };
  rawDiffs = {
    v2: {
      from: { id: 2, name: 'v2' },
      to: { id: 0, name: 'current' },
      entities: [{ type: 'endpoint', slug: 'e1', op: 'updated', changes: [] }],
      pages: [pageChange('a.md', 'modified'), pageChange('b.md', 'created')],
    },
    v1: {
      from: { id: 1, name: 'v1' },
      to: { id: 0, name: 'current' },
      entities: [],
      pages: [],
    },
  };
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^\/api\/projects\/[^/]+/, '/api');
    const method = (init?.method ?? 'GET').toUpperCase();
    if (path === '/api/releases' && method === 'GET') return json({ releases: releaseList });
    if (path === '/api/releases' && method === 'POST') {
      return json({ ...release(3, 'v3'), countBreakdown: { entities: {}, pages: 0, total: 0 }, gitSync: null }, 201);
    }
    const summary = path.match(/^\/api\/releases\/([^/]+)\/diff\/current\?view=operation&summaryOnly=true$/);
    if (summary) {
      return json({ data: { from: { name: decodeURIComponent(summary[1]!) }, total: summaryTotal, entities: [], pages: [] } });
    }
    const raw = path.match(/^\/api\/releases\/([^/]+)\/diff\/current$/);
    if (raw) return json(rawDiffs[decodeURIComponent(raw[1]!)]);
    if (/\/snapshot$/.test(path)) return json({ entities: [], pages: [] });
    if (path === '/api/artifacts/patch' && method === 'GET') return json({ data: patchRows });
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

describe('/releases screen (M17 releases-list, 2.1.45)', () => {
  it('[entity:releases-list] two tabs in the header next to "+ Create release": List (release cards, newest first) and Compare labelled "Changes (N)"', async () => {
    await mount();

    expect(tabLabels()).toEqual(['Releases', 'Changes (3)']);
    expect(tabs()[0]!.getAttribute('aria-selected')).toBe('true');
    // The header carries the create action beside the tab switcher.
    expect(headerCreateButton()).toBeTruthy();
    // List: one card per release, newest first, linking to its detail.
    const cards = Array.from(host.querySelectorAll('a[data-to="/releases/$name"]'));
    expect(cards.map((c) => c.textContent?.match(/^v\d/)?.[0])).toEqual(['v2', 'v1']);
    expect(host.textContent).toContain('Release v2');

    // Compare: the picker "Compare current state to release", defaulting to the newest.
    await click(compareTab());
    expect(host.textContent).toContain('Compare current state to release:');
    expect(host.querySelector('select')!.value).toBe('v2');
    expect(host.textContent).toContain('v2 → current');
  });

  it('[entity:releases-list] states: "Empty" and "Compare — no releases" without any release (label "Changes", no counter request); "Compare — no changes" when the chosen release equals the current state', async () => {
    releaseList = [];
    await mount();

    // Without any release the counter does not exist: plain "Changes", nothing fetched for it.
    expect(tabLabels()).toEqual(['Releases', 'Changes']);
    expect(counterRequests()).toEqual([]);
    expect(host.textContent).toContain('No releases yet.');
    expect(host.textContent).toContain('Create one to snapshot the current spec state.');
    await click(compareTab());
    expect(host.textContent).toContain('Create a release first');
    expect(rawDiffRequests()).toEqual([]);

    // compare-empty: a release with nothing changed since.
    act(() => root.unmount());
    root = createRoot(host);
    releaseList = [release(1, 'v1')];
    summaryTotal = { entities: 0, pages: 0 };
    qc.clear();
    await mount();
    await click(compareTab());
    expect(host.textContent).toContain('No changes since v1.');
  });

  it('[entity:releases-list] the screen has two tabs; nothing on it links to `?tab=compare` — the `tab` param (2.1.46) only says where a visit lands', async () => {
    summaryTotal = { entities: 4, pages: 1 };
    await mount();

    // 2.1.121: List and Compare only — shadows live on `/workspace/shadows`.
    expect(tabLabels()).toEqual(['Releases', 'Changes (5)']);
    // 2.1.55: the M25 banner over the list is gone with the release push.
    expect(host.querySelector('[data-testid="unreleased-banner"]')).toBeNull();
    expect(host.textContent).not.toContain('unreleased change');
    const links = Array.from(host.querySelectorAll('a'));
    expect(links.filter((a) => a.getAttribute('data-to') === '/releases')).toEqual([]);
    expect(links.filter((a) => (a.getAttribute('data-search') ?? '').includes('compare'))).toEqual([]);

    // A visit with `tab=compare` lands on Compare.
    act(() => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(ReleasesPage, { tab: 'compare' })));
    });
    await flush();
    expect(compareTab().getAttribute('aria-selected')).toBe('true');
    expect(host.textContent).toContain('Compare current state to release:');
  });

  it("[ac:ac-etykieta-zakladki-compare-na-releases] the Compare tab label shows \"Changes (N)\" with N equal to the Compare header's global change counter for the newest release", async () => {
    await mount();

    // The counter is read from the light delta of the NEWEST release (head of the list).
    expect(counterRequests().map((r) => r.path)).toEqual([
      '/api/releases/v2/diff/current?view=operation&summaryOnly=true',
    ]);
    expect(compareTab().textContent).toBe('Changes (3)');

    await click(compareTab());
    // Compare defaults to the newest release; its header states the same N in one sentence.
    expect(rawDiffRequests().map((r) => r.path)).toEqual(['/api/releases/v2/diff/current']);
    expect(host.textContent).toContain('3 changes:');
    expect(host.textContent).toContain('2 pages, 1 Endpoint');
  });

  it('[ac:ac-gdy-licznik-niezreleasowanych-zmian-w] with the unreleased counter at 0 the Compare tab label is "Changes" with no number', async () => {
    summaryTotal = { entities: 0, pages: 0 };
    await mount();

    expect(counterRequests()).toHaveLength(1);
    expect(compareTab().textContent).toBe('Changes');
    expect(compareTab().textContent).not.toMatch(/\d/);
  });

  it('[ac:ac-klik-w-licznik-niezreleasowanych-zmian-n] a click on "Changes (N)" switches the screen to the Compare tab — no navigation, no URL change', async () => {
    await mount();
    const urlBefore = window.location.href;
    expect(compareTab().textContent).toBe('Changes (3)');
    expect(compareTab().getAttribute('aria-selected')).toBe('false');

    await click(compareTab());

    expect(compareTab().getAttribute('aria-selected')).toBe('true');
    expect(tabs()[0]!.getAttribute('aria-selected')).toBe('false');
    expect(host.textContent).toContain('Compare current state to release:');
    // The Compare body is shown and the List body is hidden in its place.
    expect(panel('compare').hidden).toBe(false);
    expect(panel('list').hidden).toBe(true);
    // Only the tab switched: nothing navigated, the URL is unchanged.
    expect(nav.calls).toEqual([]);
    expect(window.location.href).toBe(urlBefore);
  });

  it('[ac:ac-klik-w-licznik-niezreleasowanych-zmian-n] a tab switch only switches the tab: no refetch of the list, briefs, the counter or the Compare diff', async () => {
    await mount();
    // Mounting /releases: the release list and the counter, nothing for Compare yet.
    expect(rawDiffRequests()).toEqual([]);
    const afterMount = fetchMock.mock.calls.length;

    // First visit of Compare: only what Compare itself shows (its diff, the
    // compared release's snapshot) — the release list is read from cache.
    await click(compareTab());
    const firstVisit = paths().slice(afterMount).map((r) => r.path);
    expect(firstVisit).toEqual(['/api/releases/v2/diff/current', '/api/releases/v2/snapshot']);
    expect(host.textContent).toContain('3 changes:');

    // From then on, switching back and forth costs no request at all.
    const afterFirstVisit = fetchMock.mock.calls.length;
    await click(listTab());
    expect(panel('list').hidden).toBe(false);
    expect(panel('compare').hidden).toBe(true);
    await click(compareTab());
    await click(listTab());
    await click(compareTab());
    expect(fetchMock.mock.calls.length).toBe(afterFirstVisit);
    expect(panel('compare').hidden).toBe(false);
    expect(compareTab().textContent).toBe('Changes (3)');
  });

  it("[ac:ac-strona-releases-ma-dwa-taby-lista-ist] /releases has two tabs, List and Compare; Compare shows the changes from the chosen release to the current state, by default the latest (first of the newest-first list), rendered with the release detail's diff render", async () => {
    await mount();
    expect(tabs()).toHaveLength(2);
    // List: the existing release cards.
    expect(host.querySelectorAll('a[data-to="/releases/$name"]')).toHaveLength(2);

    await click(compareTab());
    // Default = latestReleaseId: the first element of GET /api/releases.
    const select = host.querySelector('select')!;
    expect(select.value).toBe('v2');
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['v2 (latest)', 'v1']);
    // From the chosen release TO current — the only direction.
    expect(rawDiffRequests().map((r) => r.path)).toEqual(['/api/releases/v2/diff/current']);
    // The shared DeltaSection render: global counter, page section first, then per-type sections with cards.
    expect(host.textContent).toContain('3 changes:');
    expect(host.textContent).toContain('Pages (2)');
    expect(host.textContent).toContain('Endpoints (1)');
    expect(host.querySelectorAll('[data-page-card]')).toHaveLength(2);
    expect(host.querySelector('[data-entity-card="e1"]')).not.toBeNull();

    // Choosing another release diffs IT against current.
    await act(async () => {
      select.value = 'v1';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(rawDiffRequests().map((r) => r.path)).toContain('/api/releases/v1/diff/current');
    expect(host.textContent).toContain('v1 → current');
    expect(host.textContent).toContain('No changes since v1.');
  });

  it("[ac:ac-okno-tworzenia-release-u-ostrzega-no] the create-release window warns \"No changes since last release\" when the unreleased counter is 0, and creating still goes through", async () => {
    summaryTotal = { entities: 0, pages: 0 };
    await mount();
    await click(headerCreateButton());

    const warning = host.querySelector('[data-testid="create-release-empty-warning"]');
    expect(warning?.textContent).toBe('No changes since last release');
    // The window reads the one shared counter query — no second query, no other source.
    const counterQueries = qc
      .getQueryCache()
      .findAll({ queryKey: ['release-diff'] })
      .filter((q) => JSON.stringify(q.queryKey).includes('summaryOnly'));
    expect(counterQueries.map((q) => q.queryKey)).toEqual([['release-diff', 'v2', 'current', { summaryOnly: true }]]);
    // …and opening the window costs no second request for it.
    expect(counterRequests().map((r) => r.path)).toEqual([
      '/api/releases/v2/diff/current?view=operation&summaryOnly=true',
    ]);

    // Not blocking: fill in and submit — the release is created.
    typeInto(host.querySelector('input')!, 'v3');
    typeInto(host.querySelector('textarea')!, 'Bookmark');
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(paths()).toContainEqual({ path: '/api/releases', method: 'POST' });
    expect(nav.calls).toEqual([{ to: '/releases/$name', params: { name: 'v3' } }]);
  });

  it('[ac:ac-okno-tworzenia-release-u-ostrzega-no] no warning in the create-release window while the counter is above 0, nor without any release', async () => {
    await mount();
    await click(headerCreateButton());
    expect(host.querySelector('form')).not.toBeNull();
    expect(host.querySelector('[data-testid="create-release-empty-warning"]')).toBeNull();
    expect(host.textContent).not.toContain('No changes since last release');

    act(() => root.unmount());
    root = createRoot(host);
    releaseList = [];
    qc.clear();
    await mount();
    await click(headerCreateButton());
    expect(host.querySelector('form')).not.toBeNull();
    expect(host.querySelector('[data-testid="create-release-empty-warning"]')).toBeNull();
  });

  /**
   * A git change made outside the app (a merge) emits no WS event; the list
   * shows it on its next fetch. The server half — the light delta newest →
   * current after the merge — is in `src/server/services/release-diff-git.test.ts`.
   * 2.1.125 (M17 `0v4jn7hz`): a plain terminal commit changes no file of the
   * working tree, so it leaves the counter as it was — that case has no client
   * half (server: the same file).
   */
  it("[ac:ac-po-merge-u-gita-ktory-przyniosl-plik] after a git merge bringing a release file that becomes the newest with content changes, the reopened /releases list shows the unreleased counter at 0", async () => {
    releaseList = [release(1, 'v1')];
    await mount();
    expect(compareTab().textContent).toBe('Changes (3)');
    act(() => root.unmount());

    // The merge put v2 on the axis (newest) and its delta to current is empty.
    releaseList = [release(2, 'v2'), release(1, 'v1')];
    summaryTotal = { entities: 0, pages: 0 };
    root = createRoot(host);
    await mount();

    // The reopened list measures against the NEW newest release and shows 0.
    expect(counterRequests().at(-1)?.path).toBe('/api/releases/v2/diff/current?view=operation&summaryOnly=true');
    expect(qc.getQueryData(['release-diff', 'v2', 'current', { summaryOnly: true }])).toBe(0);
    expect(compareTab().textContent).toBe('Changes');
  });
});

describe('/releases screen — 2.1.121: every project type, files dimension, no Briefs block', () => {
  it('[ac:ac-licznik-niezreleasowanych-zmian-w-cod] the unreleased counter adds the `files` total of the light map to entities and pages', async () => {
    summaryTotal = { entities: 0, pages: 0, files: 4 };
    await mount();
    expect(compareTab().textContent).toBe('Changes (4)');
  });

  it('[ac:ac-delta-wydania-w-codebase-niesie-zmien] Compare renders a Files section after Pages: a row per file with its label, a collapsed line diff, and sizes for a binary file; the global counter counts the files', async () => {
    rawDiffs.v2 = {
      from: { id: 2, name: 'v2' },
      to: { id: 0, name: 'current' },
      entities: [],
      pages: [pageChange('a.md', 'modified')],
      files: [
        {
          rootId: 'sources',
          path: 'src/index.ts',
          op: 'update',
          line_diff: { lines: [{ op: 'removed', content: 'old line' }, { op: 'added', content: 'new line' }] },
        },
        { rootId: 'sources', path: 'logo.png', op: 'create', binary: { fromSize: null, toSize: 2048 } },
      ],
    };
    await mount();
    await click(compareTab());

    expect(host.textContent).toContain('3 changes:');
    expect(host.textContent).toContain('1 page, 2 files');
    const text = host.textContent ?? '';
    expect(text.indexOf('Pages (1)')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Files (2)')).toBeGreaterThan(text.indexOf('Pages (1)'));

    const codeCard = host.querySelector<HTMLElement>('[data-diff-card="file:sources/src/index.ts"]')!;
    expect(codeCard.textContent).toContain('modified');
    expect(codeCard.textContent).toContain('▸');
    expect(codeCard.textContent).not.toContain('new line');
    await click(codeCard.querySelector('button')!);
    expect(codeCard.textContent).toContain('▾');
    expect(codeCard.textContent).toContain('new line');

    const binCard = host.querySelector<HTMLElement>('[data-diff-card="file:sources/logo.png"]')!;
    expect(binCard.textContent).toContain('added');
    expect(binCard.querySelector('[data-testid="file-binary-sizes"]')?.textContent).toContain('2048 B');
    expect(binCard.textContent).not.toContain('▸');
  });

  it('[entity:release-detail] the Files section groups the files by root: one group per root with changes, headed `<name> (<n>)`, in the registry order (user roots, then code roots); a root the registry does not hold is headed with its id, last', async () => {
    qc.setQueryData(['config'], {
      roots: [
        { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
        { id: 'lib', name: 'Library', dir: 'lib', kind: 'sources' },
        { id: 'app', name: 'App', dir: 'app', kind: 'sources' },
      ],
      capabilities: ['sources'],
    });
    rawDiffs.v2 = {
      from: { id: 2, name: 'v2' },
      to: { id: 0, name: 'current' },
      entities: [],
      pages: [],
      files: [
        { rootId: 'ghost', path: 'old.ts', op: 'delete', line_diff: { lines: [] } },
        { rootId: 'app', path: 'src/a.ts', op: 'update', line_diff: { lines: [] } },
        { rootId: 'lib', path: 'index.ts', op: 'create', line_diff: { lines: [] } },
        { rootId: 'app', path: 'src/b.ts', op: 'update', line_diff: { lines: [] } },
      ],
    };
    await mount();
    await click(compareTab());

    expect(host.textContent).toContain('Files (4)');
    const groups = Array.from(host.querySelectorAll<HTMLElement>('[data-file-root-group]'));
    expect(groups.map((g) => g.getAttribute('data-file-root-group'))).toEqual(['lib', 'app', 'ghost']);
    expect(groups.map((g) => g.querySelector('h4')?.textContent)).toEqual(['Library (1)', 'App (2)', 'ghost (1)']);
    expect(
      Array.from(groups[1]!.querySelectorAll('[data-diff-card]')).map((c) => c.getAttribute('data-diff-card')),
    ).toEqual(['file:app/src/a.ts', 'file:app/src/b.ts']);
  });

  it('[entity:releases-list] a release card carries no Briefs block and the screen reads no briefs', async () => {
    await mount();
    const cards = Array.from(host.querySelectorAll('a[data-to="/releases/$name"]'));
    expect(cards).toHaveLength(2);
    for (const card of cards) expect(card.textContent).not.toContain('Briefs');
    expect(paths().some((r) => r.path.includes('brief'))).toBe(false);
  });
});

/**
 * 2.1.121 (M23 `m23ui01`, `m23rel01`) — the patches' contribution to the List
 * tab: a "Patches" block on the card of the release a patch is pinned to (by
 * the NAME in its `release` field, joined on the screen), and a "Release
 * unknown" group at the bottom of the list for a patch without a known release.
 */
describe('/releases screen — 2.1.121: the Patches block and the "Release unknown" group', () => {
  const patchRow = (path: string, frontmatter: Record<string, unknown>) => ({
    path,
    frontmatter: { type: 'patch', patch_kind: 'drift', created_at: '2026-10-01T10:00:00.000Z', created_by: 'agent', ...frontmatter },
    hash: 'h',
    updatedAt: '2026-10-01T10:00:00.000Z',
  });
  const card = (name: string) => host.querySelector<HTMLElement>(`[data-release-card="${name}"]`)!;
  const rowsOf = (el: Element | null) =>
    el ? Array.from(el.querySelectorAll('[data-patch-row]')).map((r) => r.getAttribute('data-patch-row')) : [];
  const unknownGroup = () => host.querySelector('[data-testid="release-unknown-patches"]');

  it('[ac:ac-karta-release-u-na-releases-pokazuje] a release card shows, in its Patches block, the patches whose `release` equals the name of that release', async () => {
    patchRows = [
      patchRow('v2-route-drifted-20261001t100000z-ab12.md', { release: 'v2', title: 'Route drifted' }),
      patchRow('v2-missing-error-20261001t100001z-cd34.md', { release: 'v2', patch_kind: 'missing', state: 'applied', applied: true }),
      patchRow('v1-unclear-20261001t100002z-ef56.md', { release: 'v1', patch_kind: 'clarification' }),
    ];
    await mount();

    // One list read for every card, not one per card.
    expect(paths().filter((r) => r.path.startsWith('/api/artifacts/patch'))).toEqual([
      { path: '/api/artifacts/patch', method: 'GET' },
    ]);

    const v2Block = card('v2').querySelector('[data-testid="release-patches"]');
    expect(v2Block?.textContent).toContain('Patches');
    expect(rowsOf(v2Block)).toEqual([
      'v2-route-drifted-20261001t100000z-ab12.md',
      'v2-missing-error-20261001t100001z-cd34.md',
    ]);
    expect(rowsOf(card('v1').querySelector('[data-testid="release-patches"]'))).toEqual([
      'v1-unclear-20261001t100002z-ef56.md',
    ]);

    // A row: Title, the `patch_kind` badge, the state badge (from the resolved
    // `state` the server sends), and "Open" → the patch page.
    const first = card('v2').querySelector<HTMLElement>('[data-patch-row="v2-route-drifted-20261001t100000z-ab12.md"]')!;
    expect(first.textContent).toContain('Route drifted');
    expect(first.textContent).toContain('drift');
    expect(first.textContent).toContain('pending ⏳');
    const open = first.querySelector('a[data-to="/patches/$path"]');
    expect(open?.textContent).toBe('Open');
    const second = card('v2').querySelector<HTMLElement>('[data-patch-row="v2-missing-error-20261001t100001z-cd34.md"]')!;
    expect(second.textContent).toContain('missing');
    expect(second.textContent).toContain('applied ✅');

    // The patch rows are not inside the card's own link to the release detail.
    for (const link of Array.from(host.querySelectorAll('a[data-to="/releases/$name"]'))) {
      expect(link.querySelector('[data-patch-row]')).toBeNull();
    }
    // Every patch has a known release: no "Release unknown" group.
    expect(unknownGroup()).toBeNull();
  });

  it('[entity:releases-list] a release without patches shows no Patches block', async () => {
    patchRows = [patchRow('v2-a-20261001t100000z-ab12.md', { release: 'v2' })];
    await mount();
    expect(card('v2').querySelector('[data-testid="release-patches"]')).not.toBeNull();
    expect(card('v1').querySelector('[data-testid="release-patches"]')).toBeNull();
  });

  it('[ac:ac-patch-z-polem-brief-i-bez-pola-releas] a patch with a `brief` field and no `release` field stands in the "Release unknown" group', async () => {
    patchRows = [patchRow('v1-to-v2-old-drift.md', { brief: 'v1-to-v2.md' })];
    await mount();

    const group = unknownGroup();
    expect(group?.textContent).toContain('Release unknown');
    expect(group?.querySelector('[data-testid="release-unknown-banner"]')?.textContent).toBe('No matching release');
    expect(rowsOf(group)).toEqual(['v1-to-v2-old-drift.md']);
    // No fallback by file-name prefix: no card claims it.
    for (const name of ['v1', 'v2']) expect(card(name).querySelector('[data-testid="release-patches"]')).toBeNull();
  });

  it('[ac:ac-patch-ktorego-release-wskazuje-usunie] a patch whose `release` names a deleted release stands in the "Release unknown" group', async () => {
    patchRows = [
      patchRow('v0-gone-20261001t100000z-ab12.md', { release: 'v0' }),
      patchRow('v2-kept-20261001t100001z-cd34.md', { release: 'v2' }),
    ];
    await mount();

    expect(rowsOf(unknownGroup())).toEqual(['v0-gone-20261001t100000z-ab12.md']);
    expect(rowsOf(card('v2').querySelector('[data-testid="release-patches"]'))).toEqual([
      'v2-kept-20261001t100001z-cd34.md',
    ]);
    // The group sits at the bottom of the list, after the last card.
    const cards = Array.from(host.querySelectorAll('[data-release-card]'));
    expect(cards.at(-1)!.compareDocumentPosition(unknownGroup()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
