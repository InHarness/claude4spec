// @vitest-environment happy-dom
/**
 * 2.1.110 (M56 L5 mom65nly, `zafy2bde`; 2.1.121: ui-view `workspace-shadows`) —
 * the plan groups of the shadow screen: one group „Plans · {project name} (N)”
 * per root of kind `plans` touched by `planFiles`, standing by the group of
 * its project (the screen has no own project). A
 * card carries the plan's title, its path and `added` / `modified`; the entry
 * plan (2.1.113 `entryPlan`, also changed in its body or `title`) is a
 * `modified` card with „entry plan”, completed with „applied: false → true”
 * at `entryPlanFlag`. Every card
 * expands into the file preview from `GET /api/shadow-file-diff`, loaded on
 * the first expansion, with a spinner and an error message. The groups stand
 * also in the `shadow-no-changes` state.
 *
 * The screen, its hooks and the real components are rendered; only the
 * network (`fetch`), the router's `Link`, the config, the entity registry and
 * the briefs list are stubbed. The screen is a workspace route: no project.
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

import { WorkspaceShadowsPage, SHADOW_NO_CHANGES_MESSAGE } from './shadows/WorkspaceShadowsPage.js';
import { entryPlanNote, groupPlanFiles } from './release/ShadowPlanFileGroups.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHADOW = 'run-1/work';
const TIP = 'bbbbbbb2222222222222222222222222222222';
const HEAD = 'ccccccc3333333333333333333333333333333';
const OWN_NEW = '.claude4spec/plans/new-plan.md';
const ENTRY = '.claude4spec/plans/entry.md';
const OTHER_PLAN = 'other/.claude4spec/plans/foreign.md';
const REPO = '/repo';

const PLAN_FILES = [
  { projectId: 'app', rootId: 'plans', path: ENTRY, title: 'Entry plan', status: 'modified', entryPlan: true, entryPlanFlag: true },
  { projectId: 'app', rootId: 'plans', path: OWN_NEW, title: 'New plan', status: 'added' },
  { projectId: 'other', rootId: 'plans', path: OTHER_PLAN, title: 'Foreign plan', status: 'modified' },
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
    planFiles: PLAN_FILES,
    outsideProjectFiles: [],
    releaseProjects: [{ projectId: 'app', projectName: 'App', noContentChanges: true }],
    touchesReleases: false,
    commits: [{ sha: TIP, subject: 'Run', body: '' }],
    // Projects changed only in their plans: spec groups with empty lists.
    projects: [
      { projectId: 'app', projectName: 'App', kind: 'spec', conflicts: [], entities: [], pages: [], before: {} },
      { projectId: 'other', projectName: 'Other project', kind: 'spec', conflicts: [], entities: [], pages: [], before: {} },
    ],
    ...over,
  };
}

function fileDiff(path: string, over: Record<string, unknown> = {}) {
  return {
    path,
    status: 'modified',
    binary: false,
    hunks: [
      {
        start: { base: 2, theirs: 2 },
        contextBefore: ['title: Entry plan'],
        base: ['applied: false'],
        theirs: ['applied: true'],
        contextAfter: ['---'],
      },
    ],
    shadow: { id: SHADOW, tipSha: TIP },
    head: { sha: HEAD },
    ...over,
  };
}

type Answer = { status: number; body: unknown } | 'pending';

let diff: Record<string, unknown>;
let files: Record<string, Answer>;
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
const fileRequests = () => paths().filter((p) => p.startsWith('/api/shadow-file-diff'));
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

const groups = () => Array.from(host.querySelectorAll<HTMLElement>('[data-shadow-plan-group]'));
const heading = (g: HTMLElement) => g.querySelector('[data-shadow-plan-group-heading]')!.textContent;
const card = (path: string) => host.querySelector<HTMLElement>(`[data-shadow-plan-file="${path}"]`);

async function expand(path: string) {
  await act(async () => {
    card(path)!.querySelector<HTMLButtonElement>('[data-shadow-plan-file-toggle]')!.click();
  });
  await flush();
}

beforeEach(() => {
  diff = shadowDiff();
  files = {
    [ENTRY]: { status: 200, body: fileDiff(ENTRY) },
    [OWN_NEW]: { status: 200, body: fileDiff(OWN_NEW, { status: 'added' }) },
    [OTHER_PLAN]: { status: 200, body: fileDiff(OTHER_PLAN, { projectId: 'other', projectName: 'Other project' }) },
  };
  fetchMock = vi.fn(async (url: string) => {
    const path = normalize(url);
    if (path === '/api/workspace') {
      return json({
        projects: [
          { id: 'app', name: 'App', cwd: '/repo', live: true, projectType: 'spec', projectTypeName: 'Spec' },
          { id: 'other', name: 'Other project', cwd: '/repo/other', live: true, projectType: 'spec', projectTypeName: 'Spec' },
        ],
      });
    }
    if (path === '/api/releases') return json({ releases: [] });
    if (path === '/api/git/status') {
      return json({ detected: true, rootPath: '/repo', remoteUrl: null, branch: 'main', isDirty: false, ahead: null, behind: null, lastFetchedAt: null });
    }
    if (path === '/api/git/shadows') {
      return json({ shadows: [{ id: SHADOW, tipSha: TIP, tipCommittedAt: '2026-11-20T10:00:00.000Z', tipSubject: 'Run' }] });
    }
    if (path.startsWith('/api/shadow-diff?')) return json(diff);
    const m = path.match(/^\/api\/shadow-file-diff\?ref=([^&]*)&path=(.*)$/);
    if (m) {
      const answer = files[decodeURIComponent(m[2]!)] ?? {
        status: 404,
        body: { error: { code: 'SHADOW_FILE_NOT_FOUND', message: 'The file is not a plan file' } },
      };
      if (answer === 'pending') return new Promise<Response>(() => {});
      return json(answer.body, answer.status);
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

describe('/workspace/shadows — the plan groups of `planFiles` (M56 mom65nly, 2.1.110)', () => {
  it('[ac:ac-zakladka-shadows-pokazuje-plan-innego] [entity:workspace-shadows] the screen shows a plan of another project in the group „Plans · {project name}”, by that project\'s group', async () => {
    await mount();
    const gs = groups();
    expect(gs.map(heading)).toEqual(['Plans · App (2)', 'Plans · Other project (1)']);
    // Each plan group stands in the group of its project.
    expect(gs[0]!.closest('[data-shadow-project]')!.getAttribute('data-shadow-project')).toBe('app');
    expect(gs[1]!.closest('[data-shadow-project]')!.getAttribute('data-shadow-project')).toBe('other');
    const other = gs[1]!;
    expect(other.getAttribute('data-shadow-plan-group')).toBe('other/plans');
    const c = other.querySelector<HTMLElement>(`[data-shadow-plan-file="${OTHER_PLAN}"]`)!;
    expect(c).not.toBeNull();
    expect(c.querySelector('[data-shadow-plan-title]')!.textContent).toBe('Foreign plan');
    expect(c.querySelector('[data-shadow-plan-path]')!.textContent).toBe(OTHER_PLAN);
    expect(c.querySelector('[data-shadow-plan-status]')!.textContent).toBe('modified');
    // The own group does not carry the plan of the other project.
    expect(gs[0]!.querySelector(`[data-shadow-plan-file="${OTHER_PLAN}"]`)).toBeNull();
  });

  it('[ac:ac-zakladka-shadows-pokazuje-zmiane-flag] [entity:workspace-shadows] the screen shows the change of the entry plan\'s flag as an item of the group „Plans · {project name}”', async () => {
    await mount();
    const own = groups()[0]!;
    expect(heading(own)).toBe('Plans · App (2)');
    const flag = own.querySelector<HTMLElement>(`[data-shadow-plan-file="${ENTRY}"]`)!;
    expect(flag).not.toBeNull();
    expect(flag.hasAttribute('data-shadow-plan-entry-flag')).toBe(true);
    expect(flag.querySelector('[data-shadow-plan-status]')!.textContent).toBe('modified');
    expect(flag.hasAttribute('data-shadow-plan-entry')).toBe(true);
    expect(flag.querySelector('[data-shadow-plan-entry-note]')!.textContent).toBe('entry plan · applied: false → true');
    // A separate item: the other plan of the same group carries no entry plan note.
    const added = own.querySelector<HTMLElement>(`[data-shadow-plan-file="${OWN_NEW}"]`)!;
    expect(added.hasAttribute('data-shadow-plan-entry-flag')).toBe(false);
    expect(added.hasAttribute('data-shadow-plan-entry')).toBe(false);
    expect(added.querySelector('[data-shadow-plan-entry-note]')).toBeNull();
    expect(added.querySelector('[data-shadow-plan-status]')!.textContent).toBe('added');
  });

  it('[section:mom65nly] [section:zafy2bde] 2.1.113: the entry plan changed in its body or `title` (`entryPlan` without `entryPlanFlag`) is a `modified` card with „entry plan” and no „applied: false → true”', async () => {
    diff = shadowDiff({
      planFiles: [{ projectId: 'app', rootId: 'plans', path: ENTRY, title: 'Entry plan renamed', status: 'modified', entryPlan: true }],
    });
    await mount();
    const own = groups()[0]!;
    expect(heading(own)).toBe('Plans · App (1)');
    const entry = own.querySelector<HTMLElement>(`[data-shadow-plan-file="${ENTRY}"]`)!;
    expect(entry.hasAttribute('data-shadow-plan-entry')).toBe(true);
    expect(entry.hasAttribute('data-shadow-plan-entry-flag')).toBe(false);
    expect(entry.querySelector('[data-shadow-plan-title]')!.textContent).toBe('Entry plan renamed');
    expect(entry.querySelector('[data-shadow-plan-status]')!.textContent).toBe('modified');
    expect(entry.querySelector('[data-shadow-plan-entry-note]')!.textContent).toBe('entry plan');
    // No outside-projects banner and Accept stays active.
    expect(host.querySelector('[data-shadow-banner="outside-projects"]')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('[data-shadow-accept]')!.disabled).toBe(false);
  });

  it('[section:mom65nly] [entity:workspace-shadows] the plan groups stand also in the `shadow-no-changes` state, after its message; Accept stays active', async () => {
    await mount();
    const noChanges = host.querySelector('[data-shadow-state="no-changes"]')!;
    expect(noChanges.textContent).toBe(SHADOW_NO_CHANGES_MESSAGE);
    expect(SHADOW_NO_CHANGES_MESSAGE).toBe('Accepting this shadow would change nothing in the release content of any project.');
    const groupsEl = host.querySelector('[data-shadow-plan-groups]')!;
    expect(groupsEl).not.toBeNull();
    expect(noChanges.compareDocumentPosition(groupsEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No outside-projects banner: plan files lie in a project's root; Accept stays active.
    expect(host.querySelector('[data-shadow-banner="outside-projects"]')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('[data-shadow-accept]')!.disabled).toBe(false);
  });

  it('[section:mom65nly] without `planFiles` (an empty list) the tab shows no plan group', async () => {
    diff = shadowDiff({ planFiles: [] });
    await mount();
    expect(host.querySelector('[data-shadow-plan-groups]')).toBeNull();
    expect(groups()).toEqual([]);
  });

  it('[section:pxj5amp1] a card expands into its file preview, loaded on the first expansion only', async () => {
    await mount();
    expect(fileRequests()).toEqual([]);
    await expand(OTHER_PLAN);
    expect(fileRequests()).toEqual([fileUrl(OTHER_PLAN)]);
    const preview = card(OTHER_PLAN)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    expect(preview.querySelector('[data-shadow-file-project]')!.textContent).toBe('in Other project');
    const hunk = preview.querySelector<HTMLElement>('[data-shadow-file-hunk]')!;
    const text = (kind: string) =>
      Array.from(hunk.querySelectorAll(`[data-hunk-line="${kind}"] [data-hunk-text]`)).map((l) => l.textContent);
    expect(text('base')).toEqual(['applied: false']);
    expect(text('theirs')).toEqual(['applied: true']);

    // Collapsing and expanding again reads nothing a second time.
    await expand(OTHER_PLAN);
    await expand(OTHER_PLAN);
    expect(fileRequests()).toEqual([fileUrl(OTHER_PLAN)]);

    // The entry plan's flag card has its own preview.
    await expand(ENTRY);
    expect(fileRequests()).toEqual([fileUrl(OTHER_PLAN), fileUrl(ENTRY)]);
    expect(card(ENTRY)!.querySelector('[data-shadow-file-hunk]')).not.toBeNull();
  });

  it('[section:mom65nly] an expanded card shows a spinner until the preview arrives, and the error message after a failure', async () => {
    files[OWN_NEW] = 'pending';
    files[ENTRY] = { status: 500, body: { error: { code: 'INTERNAL', message: 'git diff failed' } } };
    await mount();
    await expand(OWN_NEW);
    const loading = card(OWN_NEW)!.querySelector<HTMLElement>('[data-shadow-file-preview] [data-shadow-file-state="loading"]');
    expect(loading).not.toBeNull();
    expect(loading!.querySelector('.animate-spin')).not.toBeNull();

    await expand(ENTRY);
    const failure = card(ENTRY)!.querySelector<HTMLElement>('[data-shadow-file-preview] [data-shadow-file-state="error"]');
    expect(failure).not.toBeNull();
    expect(failure!.textContent).toContain('git diff failed');
    expect(card(ENTRY)!.querySelector('[data-shadow-file-hunk]')).toBeNull();
    // The tab is not in its error state.
    expect(host.querySelector('[data-shadow-state="error"]')).toBeNull();
  });
});

describe('entryPlanNote', () => {
  it('[section:mom65nly] „entry plan” for `entryPlan`, completed at `entryPlanFlag`; none for another plan', () => {
    expect(entryPlanNote({ entryPlan: true })).toBe('entry plan');
    expect(entryPlanNote({ entryPlan: true, entryPlanFlag: true })).toBe('entry plan · applied: false → true');
    expect(entryPlanNote({})).toBeNull();
  });
});

describe('groupPlanFiles', () => {
  it('[section:zafy2bde] groups by (projectId, rootId) in the order of `planFiles`, items in the order of `planFiles`', () => {
    const items = [
      { projectId: 'b', rootId: 'plans', path: 'b/p/1.md', title: '1', status: 'added' as const },
      { projectId: 'app', rootId: 'plans', path: 'p/2.md', title: '2', status: 'modified' as const },
      { projectId: 'b', rootId: 'plans', path: 'b/p/3.md', title: '3', status: 'added' as const },
      { projectId: 'c', rootId: 'plans', path: 'c/p/4.md', title: '4', status: 'added' as const },
    ];
    const gs = groupPlanFiles(items);
    expect(gs.map((g) => [g.projectId, g.items.map((i) => i.title)])).toEqual([
      ['b', ['1', '3']],
      ['app', ['2']],
      ['c', ['4']],
    ]);
  });
});
