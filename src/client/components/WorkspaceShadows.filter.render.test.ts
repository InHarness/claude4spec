// @vitest-environment happy-dom
/**
 * 2.1.139 (M56 L5 mom65nly, ui-view `workspace-shadows` → „Filtr”) — the
 * per-project filter of the shadow screen: „All | {project name} (N) | … |
 * Outside projects (N)”. One entry per project of `projects` whose count (its
 * group's entities and pages, or files, plus its `planFiles` and — 2.1.149 —
 * `artifactFiles` items) is above zero; `Outside projects` only at a non-empty `outsideProjectFiles`; the
 * switcher only with at least two entries beside All. A project entry shows
 * only that project's group and its plan group, narrows the conflict list
 * („No conflicts in this project ({N} in other projects)” when its group has
 * none) and shortens the `outsideProjectFiles` banner to its sentence;
 * `Outside projects` shows the banner with its paths and the outside files'
 * conflicts, without groups. Picking an entry writes `scope`; the filter never
 * changes Accept.
 *
 * The screen, its hooks, `DeltaSection` and the real cards are rendered; only
 * the network (`fetch`), the router's `Link`, the entity registry and the
 * briefs list are stubbed.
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

import {
  WorkspaceShadowsPage,
  noProjectConflictsMessage,
  shadowFilterEntries,
} from './shadows/WorkspaceShadowsPage.js';
import type { ShadowDiffResponse } from '../../shared/entities.js';
import { UI_EVENTS, type ModalRequest } from '../ui/events.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHADOW = 'run-1/work';
const TIP = 'bbbbbbb2222222222222222222222222222222';
const REPO = '/repo';

const pageChange = (path: string, op: 'created' | 'modified' | 'deleted') => ({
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

/** A spec project: 2 entities + 1 page, and (below) 1 plan file → 4. */
const specGroup = (over: Record<string, unknown> = {}) => ({
  projectId: 'app-spec',
  projectName: 'App spec',
  kind: 'spec',
  conflicts: [],
  entities: [
    { type: 'endpoint', slug: 'get-new', op: 'created', changes: [] },
    { type: 'endpoint', slug: 'get-changed', op: 'updated', changes: [] },
  ],
  pages: [pageChange('new.md', 'created')],
  before: {},
  ...over,
});

/** A code project: 2 files → 2. */
const codeGroup = (over: Record<string, unknown> = {}) => ({
  projectId: 'app',
  projectName: 'App code',
  kind: 'files',
  conflicts: [],
  files: [
    { path: 'src/a.ts', status: 'modified' },
    { path: 'src/b.ts', status: 'added' },
  ],
  ...over,
});

/**
 * A project changed only in roots the screen does not show: a `spec` group with
 * empty lists and (2.1.149) no `planFiles` or `artifactFiles` item.
 */
const patchesOnlyGroup = () => ({
  projectId: 'patches-only',
  projectName: 'Patches only',
  kind: 'spec',
  conflicts: [],
  entities: [],
  pages: [],
  before: {},
});

const PLAN = {
  projectId: 'app-spec',
  rootId: 'plans',
  path: 'spec/plans/p.md',
  title: 'The plan',
  status: 'modified',
};

function shadowDiff(over: Record<string, unknown> = {}) {
  return {
    mode: 'merge',
    shadow: { id: SHADOW, tipSha: TIP },
    head: { sha: 'ccccccc3333333333333333333333333333333' },
    base: { sha: 'aaaaaaa1111111111111111111111111111111' },
    masterAhead: 0,
    conflicts: [],
    mergePreview: true,
    outsideProjectFiles: ['README.md', 'tools/x.sh'],
    releaseProjects: [
      { projectId: 'app-spec', projectName: 'App spec' },
      { projectId: 'app', projectName: 'App code' },
    ],
    planFiles: [PLAN],
    touchesReleases: false,
    commits: [{ sha: TIP, subject: 'Run', body: '' }],
    projects: [specGroup(), codeGroup(), patchesOnlyGroup()],
    ...over,
  };
}

let diff: Record<string, unknown>;
let fetchMock: ReturnType<typeof vi.fn>;
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let scopeChanges: Array<string | undefined>;
/** Calls of `onClearShadowRef` — the route drops `ref` and `scope` there. */
let cleared: number;
/** Per shadow id, the answer of `GET /api/shadow-diff`; absent → `diff`. */
let diffByRef: Map<string, Record<string, unknown>>;
let shadowList: unknown[];
let postAnswers: Record<string, { status: number; body: unknown }>;
let modals: ModalRequest[];
const onModal = (e: Event) => modals.push((e as CustomEvent).detail);

const normalize = (url: unknown) =>
  String(url)
    .replace(/^\/api\/projects\/[^/]+/, '/api')
    .replace(/^(\/api\/git\/shadows)\?repoRoot=.*$/, '$1')
    .replace(/&repoRoot=[^&]*$/, '');

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(requestedScope?: string, opts: { ref?: string | null } = {}) {
  const requestedRef = opts.ref === null ? undefined : (opts.ref ?? SHADOW);
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(WorkspaceShadowsPage, {
          requestedRef,
          requestedRepoRoot: REPO,
          requestedScope,
          onScopeChange: (scope: string | undefined) => scopeChanges.push(scope),
          onClearShadowRef: () => {
            cleared += 1;
          },
        }),
      ),
    );
  });
  await flush();
}

const filter = () => host.querySelector<HTMLElement>('[data-shadow-filter]');
const entryLabels = () =>
  Array.from(host.querySelectorAll<HTMLElement>('[data-shadow-filter-entry]')).map((e) => e.textContent);
const entry = (scope: string) => host.querySelector<HTMLButtonElement>(`[data-shadow-filter-entry="${scope}"]`);
const groupIds = () =>
  Array.from(host.querySelectorAll<HTMLElement>('[data-shadow-project]')).map((g) => g.getAttribute('data-shadow-project'));
const planGroups = () =>
  Array.from(host.querySelectorAll<HTMLElement>('[data-shadow-plan-group]')).map((g) => g.getAttribute('data-shadow-plan-group'));
const conflictPaths = () =>
  Array.from(host.querySelectorAll<HTMLElement>('[data-shadow-conflict]')).map((c) => c.getAttribute('data-shadow-conflict'));
const accept = () => host.querySelector<HTMLButtonElement>('[data-shadow-accept]')!;
const acceptHint = () => host.querySelector<HTMLElement>('[data-shadow-accept-hint]')!.getAttribute('data-shadow-accept-hint');

async function pick(scope: string) {
  await act(async () => {
    entry(scope)!.click();
  });
  await flush();
}

beforeEach(() => {
  diff = shadowDiff();
  scopeChanges = [];
  cleared = 0;
  diffByRef = new Map();
  shadowList = [{ id: SHADOW, tipSha: TIP, tipCommittedAt: '2026-12-10T10:00:00.000Z', tipSubject: 'Run' }];
  postAnswers = {};
  modals = [];
  window.addEventListener(UI_EVENTS.MODAL, onModal);
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const path = normalize(url);
    if (init?.method === 'POST' && postAnswers[path]) return json(postAnswers[path].body, postAnswers[path].status);
    if (path === '/api/releases') return json({ releases: [] });
    if (path === '/api/git/status') {
      return json({ detected: true, rootPath: REPO, remoteUrl: null, branch: 'main', isDirty: false, ahead: null, behind: null, lastFetchedAt: null });
    }
    if (path === '/api/git/shadows') return json({ shadows: shadowList });
    if (path.startsWith('/api/shadow-diff?')) {
      const ref = new URL(path, 'http://x').searchParams.get('ref') ?? '';
      return json(diffByRef.get(ref) ?? diff);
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
  window.removeEventListener(UI_EVENTS.MODAL, onModal);
  vi.unstubAllGlobals();
});

describe('shadowFilterEntries (M56 workspace-shadows „Filtr”, 2.1.139)', () => {
  it('[ac:ac-filtr-ekranu-cieni-ma-pozycje-na-kazd] [ac:ac-pozycja-projektu-w-filtrze-ekranu-cie-2] one entry per project with a non-zero count — its entities and pages (or files) plus its `planFiles`; noop changes do not count', () => {
    const entries = shadowFilterEntries(
      shadowDiff({
        projects: [
          specGroup({ entities: [...specGroup().entities, { type: 'endpoint', slug: 'same', op: 'noop', changes: [] }] }),
          codeGroup(),
        ],
        outsideProjectFiles: [],
      }) as unknown as ShadowDiffResponse,
    );
    expect(entries).toEqual([
      { scope: 'project:app-spec', label: 'App spec', count: 4 },
      { scope: 'project:app', label: 'App code', count: 2 },
    ]);
  });

  it('[ac:ac-pozycja-projektu-w-filtrze-ekranu-cie-2] [section:mom65nly] 2.1.149: a project\'s count adds its `artifactFiles` items (patches and briefs) to its delta and its `planFiles`', () => {
    const entries = shadowFilterEntries(
      shadowDiff({
        projects: [specGroup(), codeGroup()],
        outsideProjectFiles: [],
        artifactFiles: [
          { projectId: 'app-spec', rootId: 'patches', rootKind: 'patches', path: '.claude4spec/patches/p-1.md', status: 'added' },
          { projectId: 'app', rootId: 'briefs', rootKind: 'briefs', path: 'app/.claude4spec/briefs/b-1.md', status: 'modified' },
          { projectId: 'app', rootId: 'patches', rootKind: 'patches', path: 'app/.claude4spec/patches/p-2.md', status: 'added' },
        ],
      }) as unknown as ShadowDiffResponse,
    );
    expect(entries).toEqual([
      { scope: 'project:app-spec', label: 'App spec', count: 5 },
      { scope: 'project:app', label: 'App code', count: 4 },
    ]);
  });

  it('[ac:ac-projekt-z-grupa-spec-bez-stron-encji-2] 2.1.149: a `spec` group without pages and entities gets an entry once it has patches or briefs', () => {
    const entries = shadowFilterEntries(
      shadowDiff({
        artifactFiles: [
          { projectId: 'patches-only', rootId: 'patches', rootKind: 'patches', path: 'po/.claude4spec/patches/p.md', status: 'added' },
        ],
      }) as unknown as ShadowDiffResponse,
    );
    expect(entries.find((e) => e.scope === 'project:patches-only')).toEqual({
      scope: 'project:patches-only',
      label: 'Patches only',
      count: 1,
    });
  });

  it('[ac:ac-pozycja-outside-projects-jest-w-filtr] `Outside projects` is an entry only at a non-empty `outsideProjectFiles`, counting its paths', () => {
    expect(shadowFilterEntries(shadowDiff() as unknown as ShadowDiffResponse).at(-1)).toEqual({
      scope: 'outside',
      label: 'Outside projects',
      count: 2,
    });
    expect(
      shadowFilterEntries(shadowDiff({ outsideProjectFiles: [] }) as unknown as ShadowDiffResponse).some((e) => e.scope === 'outside'),
    ).toBe(false);
  });

  it('[ac:ac-projekt-z-grupa-spec-bez-stron-encji-2] a project whose `spec` group has no pages, entities, plans, patches and briefs has no entry', () => {
    const entries = shadowFilterEntries(shadowDiff() as unknown as ShadowDiffResponse);
    expect(entries.map((e) => e.scope)).not.toContain('project:patches-only');
  });
});

describe('/workspace/shadows — the filter (M56 workspace-shadows „Filtr”, 2.1.139)', () => {
  it('[ac:ac-filtr-ekranu-cieni-ma-pozycje-na-kazd] [ac:ac-pozycja-projektu-w-filtrze-ekranu-cie-2] [ac:ac-pozycja-outside-projects-jest-w-filtr] the switcher reads „All (N) | {project} (N) | … | Outside projects (N)”, All carrying the sum', async () => {
    await mount();
    expect(filter()).not.toBeNull();
    expect(entryLabels()).toEqual(['All (8)', 'App spec (4)', 'App code (2)', 'Outside projects (2)']);
    expect(entry('all')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('[ac:ac-projekt-z-grupa-spec-bez-stron-encji-2] the group of a project without an entry still stands at All', async () => {
    await mount();
    expect(entry('project:patches-only')).toBeNull();
    expect(groupIds()).toEqual(['app-spec', 'app', 'patches-only']);
  });

  it('[ac:ac-ekran-cieni-dla-cienia-zmieniajacego] a shadow changing one project and no file outside the projects shows no filter', async () => {
    diff = shadowDiff({ projects: [specGroup(), patchesOnlyGroup()], outsideProjectFiles: [] });
    await mount();
    expect(filter()).toBeNull();
    expect(groupIds()).toEqual(['app-spec', 'patches-only']);
  });

  it('[entity:workspace-shadows] one project and a file outside the projects are two entries: the filter shows', async () => {
    diff = shadowDiff({ projects: [specGroup()], outsideProjectFiles: ['README.md'] });
    await mount();
    expect(entryLabels()).toEqual(['All (5)', 'App spec (4)', 'Outside projects (1)']);
  });

  it('[ac:ac-wybor-projektu-w-filtrze-ekranu-cieni] picking a project hides the groups of the other projects', async () => {
    await mount();
    await pick('project:app');
    expect(groupIds()).toEqual(['app']);
    expect(entry('project:app')!.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-shadow-project-file="src/a.ts"]')).not.toBeNull();
  });

  it('[ac:ac-wybor-projektu-w-filtrze-ekranu-cieni-2] picking a project shows its plan group (and only its)', async () => {
    await mount();
    expect(planGroups()).toEqual(['app-spec/plans']);
    await pick('project:app-spec');
    expect(groupIds()).toEqual(['app-spec']);
    expect(planGroups()).toEqual(['app-spec/plans']);
    expect(host.querySelector('[data-shadow-project="app-spec"] [data-shadow-plan-group="app-spec/plans"]')).not.toBeNull();
    await pick('project:app');
    expect(planGroups()).toEqual([]);
  });

  it('[ac:ac-wybor-projektu-w-filtrze-ekranu-cieni-3] picking a project writes `scope` as `project:<projectId>`; Outside writes `outside`; All drops it', async () => {
    await mount();
    await pick('project:app-spec');
    await pick('outside');
    await pick('all');
    expect(scopeChanges).toEqual(['project:app-spec', 'outside', undefined]);
  });

  it('[entity:workspace-shadows] the `scope` param presets the filter', async () => {
    await mount('project:app');
    expect(entry('project:app')!.getAttribute('aria-pressed')).toBe('true');
    expect(groupIds()).toEqual(['app']);
    expect(scopeChanges).toEqual([]);
  });

  it('[ac:ac-wybor-projektu-w-filtrze-ekranu-cieni-4] picking a project changes neither the state nor the hint of Accept (nor Reject)', async () => {
    // An acceptable shadow: no outside files, no conflicts.
    diff = shadowDiff({ outsideProjectFiles: [] });
    await mount();
    const before = { disabled: accept().disabled, hint: acceptHint() };
    expect(before.disabled).toBe(false);
    await pick('project:app');
    expect({ disabled: accept().disabled, hint: acceptHint() }).toEqual(before);
    expect(acceptHint()).toBe('Creates a release in: App spec, App code');
    expect(host.querySelector<HTMLButtonElement>('[data-shadow-reject]')!.disabled).toBe(false);

    // A blocked shadow stays blocked, for the whole shadow, at a project entry too.
    diff = shadowDiff();
    act(() => root.unmount());
    root = createRoot(host);
    qc.clear();
    await mount();
    const blocked = { disabled: accept().disabled, hint: acceptHint() };
    expect(blocked.disabled).toBe(true);
    await pick('project:app-spec');
    expect({ disabled: accept().disabled, hint: acceptHint() }).toEqual(blocked);
  });

  it('[entity:workspace-shadows] a project entry shortens the `outsideProjectFiles` banner to its sentence; Outside shows the banner with its paths and no groups', async () => {
    await mount();
    const banner = () => host.querySelector<HTMLElement>('[data-shadow-banner="outside-projects"]');
    expect(banner()!.querySelector('[data-shadow-outside-files]')).not.toBeNull();

    await pick('project:app-spec');
    expect(banner()!.textContent).toContain('This shadow also changes 2 files outside the workspace projects.');
    expect(banner()!.querySelector('[data-shadow-outside-files]')).toBeNull();

    await pick('outside');
    expect(banner()!.querySelector('[data-shadow-outside-files]')).not.toBeNull();
    expect(groupIds()).toEqual([]);
    expect(planGroups()).toEqual([]);
  });

  it('[entity:workspace-shadows] the `touchesReleases` and `mergePreview: false` banners stand at every entry', async () => {
    diff = shadowDiff({ touchesReleases: true, mergePreview: false, mode: 'shadow-only' });
    await mount();
    for (const scope of ['project:app-spec', 'project:app', 'outside', 'all']) {
      await pick(scope);
      expect(host.querySelector('[data-shadow-banner="touches-releases"]')).not.toBeNull();
      expect(host.querySelector('[data-shadow-banner="no-merge-preview"]')).not.toBeNull();
    }
  });
});

describe('/workspace/shadows — the filter narrows the conflict list (M56 workspace-shadows „Tryby”, 2.1.139)', () => {
  const SPEC_CONFLICT = 'spec/pages/a.md';
  const OUTSIDE_CONFLICT = 'README.md';
  const NOWHERE_CONFLICT = 'weird/elsewhere.txt';

  beforeEach(() => {
    diff = shadowDiff({
      mode: 'shadow-only',
      conflicts: [OUTSIDE_CONFLICT, SPEC_CONFLICT, NOWHERE_CONFLICT],
      projects: [specGroup({ conflicts: [SPEC_CONFLICT] }), codeGroup(), patchesOnlyGroup()],
    });
  });

  it('[ac:ac-w-trybie-shadow-only-filtr-projektu-n] a project entry narrows the conflict list to its group\'s `conflicts`; the heading stays', async () => {
    await mount();
    expect(conflictPaths()).toEqual([OUTSIDE_CONFLICT, SPEC_CONFLICT, NOWHERE_CONFLICT]);
    await pick('project:app-spec');
    expect(conflictPaths()).toEqual([SPEC_CONFLICT]);
    expect(host.querySelector('[data-shadow-conflicts]')!.textContent).toContain('Conflicts with master — showing what the shadow changed');
  });

  it('[ac:ac-w-trybie-shadow-only-filtr-projektu-n] a project without conflicts says „No conflicts in this project ({N} in other projects)” under the heading', async () => {
    await mount();
    await pick('project:app');
    expect(conflictPaths()).toEqual([]);
    const list = host.querySelector<HTMLElement>('[data-shadow-conflicts]')!;
    expect(list.textContent).toContain('Conflicts with master — showing what the shadow changed');
    expect(list.querySelector('[data-shadow-conflicts-none]')!.textContent).toBe(noProjectConflictsMessage(3));
    expect(noProjectConflictsMessage(3)).toBe('No conflicts in this project (3 in other projects)');
  });

  it('[entity:workspace-shadows] Outside projects shows the conflicts of the files outside the projects; a conflict in neither shows only at All', async () => {
    await mount();
    await pick('outside');
    expect(conflictPaths()).toEqual([OUTSIDE_CONFLICT]);
    await pick('all');
    expect(conflictPaths()).toContain(NOWHERE_CONFLICT);
  });
});

describe('/workspace/shadows — the `scope` param (M56 workspace-shadows params, mom65nly, 2.1.139)', () => {
  const OTHER = 'run-2/work';

  async function pickShadow(id: string) {
    const select = host.querySelector<HTMLSelectElement>('[data-shadow-picker]')!;
    await act(async () => {
      select.value = id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
  }

  async function answerModal(kind: 'shadow-accept' | 'shadow-reject', value: unknown) {
    await act(async () => {
      host.querySelector<HTMLButtonElement>(kind === 'shadow-accept' ? '[data-shadow-accept]' : '[data-shadow-reject]')!.click();
    });
    await flush();
    const request = modals.filter((m) => m.kind === kind).at(-1) as ModalRequest | undefined;
    expect(request).toBeDefined();
    await act(async () => {
      (request!.onSubmit as (v: unknown) => void)(value);
    });
    await flush();
  }

  beforeEach(() => {
    shadowList = [
      { id: SHADOW, tipSha: TIP, tipCommittedAt: '2026-12-10T10:00:00.000Z', tipSubject: 'Run' },
      { id: OTHER, tipSha: 'ddddddd4444444444444444444444444444444', tipCommittedAt: '2026-12-10T11:00:00.000Z', tipSubject: 'Run 2' },
    ];
  });

  it('[ac:ac-zmiana-cienia-w-pickerze-ekranu-cieni] changing the shadow in the picker keeps `scope`', async () => {
    diffByRef.set(OTHER, shadowDiff({ shadow: { id: OTHER, tipSha: 'ddddddd4444444444444444444444444444444' } }));
    await mount('project:app');
    await pickShadow(OTHER);
    expect(host.querySelector<HTMLSelectElement>('[data-shadow-picker]')!.value).toBe(OTHER);
    expect(scopeChanges).toEqual([]);
    expect(cleared).toBe(0);
    expect(entry('project:app')!.getAttribute('aria-pressed')).toBe('true');
    expect(groupIds()).toEqual(['app']);
  });

  it('[ac:ac-ekran-cieni-z-scope-projektu-ktorego] [ac:ac-ekran-cieni-z-scope-projektu-ktorego-2] a `scope` naming a project the shadow does not change shows every group and is dropped once the comparison arrives', async () => {
    await mount('project:elsewhere');
    expect(groupIds()).toEqual(['app-spec', 'app', 'patches-only']);
    expect(entry('all')!.getAttribute('aria-pressed')).toBe('true');
    expect(scopeChanges).toEqual([undefined]);
  });

  it('[ac:ac-ekran-cieni-z-scope-projektu-ktorego-2] a project without an entry (changed only in roots the screen does not show) is a stale `scope` too', async () => {
    await mount('project:patches-only');
    expect(groupIds()).toEqual(['app-spec', 'app', 'patches-only']);
    expect(scopeChanges).toEqual([undefined]);
  });

  it('[ac:ac-ekran-cieni-z-scope-projektu-ktorego-2] a `scope` kept by the picker but without an entry in the new shadow is dropped once its comparison arrives', async () => {
    diffByRef.set(OTHER, shadowDiff({ shadow: { id: OTHER, tipSha: 'ddddddd4444444444444444444444444444444' }, projects: [specGroup()] }));
    await mount('project:app');
    expect(scopeChanges).toEqual([]);
    await pickShadow(OTHER);
    expect(scopeChanges).toEqual([undefined]);
    expect(groupIds()).toEqual(['app-spec']);
    expect(entry('all')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('[ac:ac-sukces-przyjecia-cienia-zdejmuje-para] an accepted shadow drops `scope` (with `ref`)', async () => {
    diff = shadowDiff({ outsideProjectFiles: [] });
    postAnswers['/api/shadow-accept'] = {
      status: 201,
      body: { releases: [], gitSync: { status: 'committed', sha: 'f'.repeat(40) } },
    };
    await mount('project:app');
    expect(accept().disabled).toBe(false);
    await answerModal('shadow-accept', { name: 'v2', description: 'Accepted' });
    expect(cleared).toBe(1);
  });

  it('[ac:ac-sukces-przyjecia-cienia-zdejmuje-para] an accepted shadow drops `scope` also when the URL names no `ref`', async () => {
    diff = shadowDiff({ outsideProjectFiles: [] });
    postAnswers['/api/shadow-accept'] = {
      status: 201,
      body: { releases: [], gitSync: { status: 'committed', sha: 'f'.repeat(40) } },
    };
    await mount('project:app', { ref: null });
    await answerModal('shadow-accept', { name: 'v2', description: 'Accepted' });
    expect(cleared).toBe(1);
  });

  it('[ac:ac-odrzucenie-cienia-z-outcome-deleted-z] a rejection with `deleted` drops `scope` (with `ref`)', async () => {
    postAnswers['/api/shadow-reject'] = { status: 200, body: { rejected: [SHADOW], outcome: 'deleted' } };
    await mount('project:app');
    await answerModal('shadow-reject', true);
    expect(cleared).toBe(1);
  });

  it('[entity:workspace-shadows] a rejection with `local-only` drops `scope`; with `remote-only` it stays', async () => {
    postAnswers['/api/shadow-reject'] = { status: 200, body: { rejected: [SHADOW], outcome: 'remote-only' } };
    await mount('project:app');
    await answerModal('shadow-reject', true);
    expect(cleared).toBe(0);
    expect(entry('project:app')!.getAttribute('aria-pressed')).toBe('true');

    postAnswers['/api/shadow-reject'] = { status: 200, body: { rejected: [SHADOW], outcome: 'local-only' } };
    await answerModal('shadow-reject', true);
    expect(cleared).toBe(1);
  });
});
