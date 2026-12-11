// @vitest-environment happy-dom
/**
 * 2.1.149 (M56 L5 mom65nly, `pd86miv4`; ui-view `workspace-shadows` → „Grupy po
 * projektach”) — the patch and brief groups of the shadow screen: „Patches ·
 * {project name} (N)” and „Briefs · {project name} (N)” stand by the project
 * whose root of kind `patches` / `briefs` holds the `artifactFiles` items. A
 * card carries the file name as its title, the full path and the status
 * label, and expands into the file preview from `GET /api/shadow-file-diff`.
 * The groups stand also in the `shadow-no-changes` state.
 *
 * The screen, its hooks and the real components are rendered; only the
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
    listAvailable: () => [],
    getEntity: () => undefined,
    getAvailable: () => undefined,
    listEntities: () => [],
  },
}));
vi.mock('../entities/registry.js', () => ({ getEntityDef: () => null }));
vi.mock('../entities/index.js', () => ({ getEntityDef: () => null }));
vi.mock('../lib/project-reload.js', () => ({ reloadProjectRoute: () => {} }));

import { WorkspaceShadowsPage } from './shadows/WorkspaceShadowsPage.js';
import { artifactFileName, artifactGroupLabel, groupArtifactFiles } from './release/ShadowArtifactFileGroups.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHADOW = 'run-1/work';
const TIP = 'bbbbbbb2222222222222222222222222222222';
const HEAD = 'ccccccc3333333333333333333333333333333';
const REPO = '/repo';
const PATCH = 'spec/.claude4spec/patches/2026-12-10-drift-in-filter.md';
const BRIEF = 'app/.claude4spec/briefs/show-patch-groups.md';

const ARTIFACT_FILES = [
  { projectId: 'spec', rootId: 'patches', rootKind: 'patches', path: PATCH, status: 'added' },
  { projectId: 'app', rootId: 'briefs', rootKind: 'briefs', path: BRIEF, status: 'modified' },
];

function shadowDiff(over: Record<string, unknown> = {}) {
  return {
    mode: 'merge',
    shadow: { id: SHADOW, tipSha: TIP },
    head: { sha: HEAD },
    base: { sha: 'aaaaaaa1111111111111111111111111111111' },
    masterAhead: 0,
    conflicts: [],
    mergePreview: true,
    planFiles: [],
    artifactFiles: ARTIFACT_FILES,
    outsideProjectFiles: [],
    releaseProjects: [{ projectId: 'app', projectName: 'App', noContentChanges: true }],
    touchesReleases: false,
    commits: [{ sha: TIP, subject: 'Run', body: '' }],
    // Projects changed only in their patch and brief roots: spec / code groups with empty lists.
    projects: [
      { projectId: 'spec', projectName: 'App spec', kind: 'spec', conflicts: [], entities: [], pages: [], before: {} },
      { projectId: 'app', projectName: 'App', kind: 'files', conflicts: [], files: [] },
    ],
    ...over,
  };
}

let diff: Record<string, unknown>;
let fetchMock: ReturnType<typeof vi.fn>;
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

const normalize = (url: unknown) =>
  String(url)
    .replace(/^\/api\/projects\/[^/]+/, '/api')
    .replace(/^(\/api\/git\/shadows)\?repoRoot=.*$/, '$1')
    .replace(/&repoRoot=[^&]*$/, '');
const fileRequests = () => fetchMock.mock.calls.map(([url]) => normalize(url)).filter((p) => p.startsWith('/api/shadow-file-diff'));
const fileUrl = (path: string) => `/api/shadow-file-diff?ref=${encodeURIComponent(SHADOW)}&path=${encodeURIComponent(path)}`;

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

const groups = () => Array.from(host.querySelectorAll<HTMLElement>('[data-shadow-artifact-group]'));
const heading = (g: HTMLElement) => g.querySelector('[data-shadow-artifact-group-heading]')!.textContent;
const card = (path: string) => host.querySelector<HTMLElement>(`[data-shadow-artifact-file="${path}"]`);

beforeEach(() => {
  diff = shadowDiff();
  fetchMock = vi.fn(async (url: string) => {
    const path = normalize(url);
    if (path === '/api/workspace') return json({ projects: [] });
    if (path === '/api/releases') return json({ releases: [] });
    if (path === '/api/git/status') {
      return json({ detected: true, rootPath: REPO, remoteUrl: null, branch: 'main', isDirty: false, ahead: null, behind: null, lastFetchedAt: null });
    }
    if (path === '/api/git/shadows') {
      return json({ shadows: [{ id: SHADOW, tipSha: TIP, tipCommittedAt: '2026-12-10T10:00:00.000Z', tipSubject: 'Run' }] });
    }
    if (path.startsWith('/api/shadow-diff?')) return json(diff);
    if (path.startsWith('/api/shadow-file-diff?')) {
      return json({
        path: PATCH,
        status: 'added',
        binary: false,
        hunks: [{ start: { base: 0, theirs: 1 }, contextBefore: [], base: [], theirs: ['# Patch'], contextAfter: [] }],
        shadow: { id: SHADOW, tipSha: TIP },
        head: { sha: HEAD },
      });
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

describe('/workspace/shadows — the patch and brief groups of `artifactFiles` (M56 mom65nly, 2.1.149)', () => {
  it('[ac:ac-ekran-cieni-pokazuje-patch-dodany-prz] [entity:workspace-shadows] the screen shows a patch the shadow adds in the group „Patches · {project name}”, by that project\'s group', async () => {
    await mount();
    const patches = groups().find((g) => g.getAttribute('data-shadow-artifact-kind') === 'patches')!;
    expect(heading(patches)).toBe('Patches · App spec (1)');
    expect(patches.closest('[data-shadow-project]')!.getAttribute('data-shadow-project')).toBe('spec');
    const c = card(PATCH)!;
    expect(patches.contains(c)).toBe(true);
    expect(c.querySelector('[data-shadow-artifact-title]')!.textContent).toBe('2026-12-10-drift-in-filter.md');
    expect(c.querySelector('[data-shadow-artifact-path]')!.textContent).toBe(PATCH);
    expect(c.querySelector('[data-shadow-artifact-status]')!.textContent).toBe('added');
  });

  it('[ac:ac-ekran-cieni-pokazuje-brief-zmieniony] [entity:workspace-shadows] the screen shows a brief the shadow changes in the group „Briefs · {project name}”', async () => {
    await mount();
    const briefs = groups().find((g) => g.getAttribute('data-shadow-artifact-kind') === 'briefs')!;
    expect(heading(briefs)).toBe('Briefs · App (1)');
    expect(briefs.closest('[data-shadow-project]')!.getAttribute('data-shadow-project')).toBe('app');
    const c = card(BRIEF)!;
    expect(briefs.contains(c)).toBe(true);
    expect(c.querySelector('[data-shadow-artifact-title]')!.textContent).toBe('show-patch-groups.md');
    expect(c.querySelector('[data-shadow-artifact-status]')!.textContent).toBe('modified');
  });

  it('[section:mom65nly] the groups stand also in the `shadow-no-changes` state; without `artifactFiles` there is none', async () => {
    await mount();
    expect(host.querySelector('[data-shadow-state="no-changes"]')).not.toBeNull();
    expect(groups()).toHaveLength(2);
    act(() => root.unmount());
    root = createRoot(host);
    qc.clear();
    diff = shadowDiff({ artifactFiles: [] });
    await mount();
    expect(host.querySelector('[data-shadow-artifact-groups]')).toBeNull();
  });

  it('[section:pxj5amp1] a card expands into its file preview, loaded on the first expansion only', async () => {
    await mount();
    expect(fileRequests()).toEqual([]);
    const toggle = () => card(PATCH)!.querySelector<HTMLButtonElement>('[data-shadow-artifact-file-toggle]')!;
    await act(async () => toggle().click());
    await flush();
    expect(fileRequests()).toEqual([fileUrl(PATCH)]);
    expect(card(PATCH)!.querySelector('[data-shadow-file-preview] [data-shadow-file-hunk]')).not.toBeNull();
    await act(async () => toggle().click());
    await act(async () => toggle().click());
    await flush();
    expect(fileRequests()).toEqual([fileUrl(PATCH)]);
  });

  it('[ac:ac-pozycja-projektu-w-filtrze-ekranu-cie-2] [ac:ac-projekt-z-grupa-spec-bez-stron-encji-2] the filter counts the patches and briefs of each project', async () => {
    await mount();
    const labels = Array.from(host.querySelectorAll<HTMLElement>('[data-shadow-filter-entry]')).map((e) => e.textContent);
    expect(labels).toEqual(['All (2)', 'App spec (1)', 'App (1)']);
  });
});

describe('ShadowArtifactFileGroups helpers', () => {
  it('[section:pd86miv4] groups by (projectId, rootId) in the order of `artifactFiles`; the heading names the kind; the title is the file name', () => {
    const gs = groupArtifactFiles([
      { projectId: 'b', rootId: 'patches', rootKind: 'patches', path: 'b/p/1.md', status: 'added' },
      { projectId: 'a', rootId: 'briefs', rootKind: 'briefs', path: 'a/b/2.md', status: 'modified' },
      { projectId: 'b', rootId: 'patches', rootKind: 'patches', path: 'b/p/3.md', status: 'deleted' },
    ]);
    expect(gs.map((g) => [g.projectId, g.rootKind, g.items.map((i) => i.path)])).toEqual([
      ['b', 'patches', ['b/p/1.md', 'b/p/3.md']],
      ['a', 'briefs', ['a/b/2.md']],
    ]);
    expect(artifactGroupLabel(gs[0]!, 'B')).toBe('Patches · B (2)');
    expect(artifactGroupLabel(gs[1]!, 'A')).toBe('Briefs · A (1)');
    expect(artifactFileName('a/b/2.md')).toBe('2.md');
    expect(artifactFileName('x.md')).toBe('x.md');
  });
});
