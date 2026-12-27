// @vitest-environment happy-dom
/**
 * 2.1.121 (M56 L5 mom65nly, ui-view `workspace-shadows`) — the shadows of the
 * workspace's repository on one WORKSPACE screen, `/workspace/shadows`: the
 * picker „Shadow:” fed by `GET /api/git/shadows`, preset from `ref`; the
 * repository from `repoRoot` or the workspace's one; the header
 * (`base @ … → shadow @ …`, „master +N commits since base”, „Started from
 * plan”) and the flag banners; a group per project the shadow changes — „new
 * release” for a project of `releaseProjects`, the Compare render for a spec
 * project, the file list for a code project; the cards in their shadow form
 * with ABSOLUTE links into the group's project; the states `shadow-no-repo`,
 * `shadow-none`, `shadow-gone`, `shadow-no-changes`, `shadow-error`. The
 * `/releases` screen has no Shadows tab any more.
 *
 * The screen, its hooks, `DeltaSection` and the real diff cards are rendered;
 * only the network (`fetch`), the router's `Link`, the entity registry (one
 * `endpoint` type whose card prints its entity) and the briefs list are stubbed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
    HostCard: ({ slug, entity }: { slug: string; entity: unknown }) =>
      React.createElement('div', { 'data-host-card': slug }, JSON.stringify(entity)),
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

import { WorkspaceShadowsPage, SHADOW_NO_REPO_MESSAGE } from './shadows/WorkspaceShadowsPage.js';
import { RELEASES_TABS, ReleasesPage } from './ReleasesPage.js';
import { shadowDiffInvalidationFor } from '../lib/release-diff-invalidation.js';
import { workspaceRouteInvalidationsFor } from '../hooks/useWorkspaceEventRooms.js';
import { workspaceShadowsHref } from '../lib/workspace-shadows.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHADOW = 'run-1/spec';
const OTHER = 'run-2/spec';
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

const specGroup = (over: Record<string, unknown> = {}) => ({
  projectId: 'app-spec',
  projectName: 'App spec',
  kind: 'spec',
  conflicts: [],
  entities: [
    { type: 'endpoint', slug: 'get-new', op: 'created', changes: [] },
    { type: 'endpoint', slug: 'get-changed', op: 'updated', changes: [] },
    { type: 'endpoint', slug: 'get-gone', op: 'deleted', changes: [] },
  ],
  pages: [pageChange('new.md', 'created'), pageChange('changed.md', 'modified')],
  before: { endpoint: { 'get-gone': { slug: 'get-gone', title: 'Gone on the left side' } } },
  ...over,
});

function shadowDiff(over: Record<string, unknown> = {}) {
  return {
    mode: 'merge',
    shadow: { id: SHADOW, tipSha: 'bbbbbbb2222222222222222222222222222222' },
    head: { sha: 'ccccccc3333333333333333333333333333333' },
    base: { sha: 'aaaaaaa1111111111111111111111111111111' },
    masterAhead: 0,
    conflicts: [],
    mergePreview: true,
    outsideProjectFiles: [],
    releaseProjects: [{ projectId: 'app-spec', projectName: 'App spec' }],
    planFiles: [],
    touchesReleases: false,
    commits: [{ sha: 'bbbbbbb2222222222222222222222222222222', subject: 'Spec run', body: '' }],
    projects: [specGroup()],
    ...over,
  };
}

let shadows: Array<{ id: string; tipSha: string; tipCommittedAt: string; tipSubject: string; supersededBy?: string[] }>;
let diffs: Record<string, { status: number; body: unknown }>;
let detected: boolean;
let shadowsFail: boolean;
let fetchMock: ReturnType<typeof vi.fn>;
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

/** The request path, without the project prefix and without the trailing `repoRoot` of the shadow routes. */
const normalize = (url: unknown) =>
  String(url)
    .replace(/^\/api\/projects\/[^/]+/, '/api')
    .replace(/^(\/api\/git\/shadows)\?repoRoot=.*$/, '$1')
    .replace(/&repoRoot=[^&]*$/, '');
const raw = () => fetchMock.mock.calls.map(([url]) => String(url));
const paths = () => raw().map(normalize);
const diffRequests = () => paths().filter((p) => p.startsWith('/api/shadow-diff'));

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

async function mount(props: { requestedRef?: string; requestedRepoRoot?: string } = { requestedRef: SHADOW, requestedRepoRoot: REPO }) {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(WorkspaceShadowsPage, props)));
  });
  await flush();
}

async function remount(props?: { requestedRef?: string; requestedRepoRoot?: string }) {
  act(() => root.unmount());
  root = createRoot(host);
  qc.clear();
  await mount(props);
}

/** A `git:status-changed` arriving from a project's room, through the workspace route's map (M50 `1bd92aq2`). */
async function gitStatusChanged() {
  await act(async () => {
    const keys = workspaceRouteInvalidationsFor('git:status-changed');
    await Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));
  });
  await flush();
}

const card = (key: string) => host.querySelector<HTMLElement>(`[data-diff-card="${key}"]`);

beforeEach(() => {
  detected = true;
  shadowsFail = false;
  shadows = [
    { id: SHADOW, tipSha: 'bbbbbbb2222222222222222222222222222222', tipCommittedAt: '2026-10-23T10:00:00.000Z', tipSubject: 'Spec run' },
    { id: OTHER, tipSha: 'ddddddd4444444444444444444444444444444', tipCommittedAt: '2026-10-22T10:00:00.000Z', tipSubject: 'Other run' },
  ];
  diffs = { [SHADOW]: { status: 200, body: shadowDiff() } };
  fetchMock = vi.fn(async (url: string) => {
    const path = normalize(url);
    if (path === '/api/workspace') {
      return json({
        name: 'ws',
        kind: 'home',
        lastOpenedProject: null,
        projects: [
          { id: 'cold', name: 'Cold', cwd: '/repo/cold', live: false, projectType: 'spec', projectTypeName: 'Spec' },
          { id: 'app-spec', name: 'App spec', cwd: '/repo/spec', live: true, projectType: 'spec', projectTypeName: 'Spec' },
        ],
      });
    }
    if (path === '/api/releases') return json({ releases: [] });
    if (path === '/api/git/status') {
      return json({ detected, rootPath: detected ? REPO : null, remoteUrl: null, branch: 'main', isDirty: false, ahead: null, behind: null, lastFetchedAt: null });
    }
    if (path === '/api/git/shadows') {
      return shadowsFail ? json({ error: { code: 'INTERNAL', message: 'git for-each-ref failed' } }, 500) : json({ shadows });
    }
    const m = path.match(/^\/api\/shadow-diff\?ref=(.*)$/);
    if (m) {
      const answer = diffs[decodeURIComponent(m[1]!)] ?? {
        status: 404,
        body: { error: { code: 'SHADOW_NOT_FOUND', message: 'Shadow not found' } },
      };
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

describe('/workspace/shadows (M56 workspace-shadows, 2.1.121)', () => {
  it('[entity:workspace-shadows] `ref` presets the picker \"Shadow:\"; every call carries `repoRoot`, outside the project prefix; picking another shadow compares it', async () => {
    await mount();
    expect(host.textContent).toContain('Shadow:');
    const picker = host.querySelector<HTMLSelectElement>('[data-shadow-picker]')!;
    expect(picker.value).toBe(SHADOW);
    expect(Array.from(picker.options).map((o) => o.value)).toEqual([SHADOW, OTHER]);
    // Outside the project prefix, the id and the repository percent-encoded in the query.
    expect(raw()).toContain(`/api/git/shadows?repoRoot=${encodeURIComponent(REPO)}`);
    expect(raw()).toContain(`/api/shadow-diff?ref=run-1%2Fspec&repoRoot=${encodeURIComponent(REPO)}`);
    expect(raw().some((u) => u.startsWith('/api/projects/'))).toBe(false);

    const header = host.querySelector<HTMLElement>('[data-shadow-header]')!;
    expect(header.textContent).toContain(SHADOW);
    expect(header.textContent).toContain('base @ aaaaaaa → shadow @ bbbbbbb');

    diffs[OTHER] = { status: 200, body: shadowDiff({ shadow: { id: OTHER, tipSha: 'ddddddd4444444444444444444444444444444' } }) };
    await act(async () => {
      picker.value = OTHER;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(diffRequests()).toContain('/api/shadow-diff?ref=run-2%2Fspec');
    expect(host.querySelector('[data-shadow-header]')!.textContent).toContain(OTHER);
  });

  it('[entity:workspace-shadows] without `repoRoot` the screen takes the workspace\'s repository — the `rootPath` of `GET /api/git/status` outside the project prefix', async () => {
    await mount({ requestedRef: SHADOW });
    expect(raw()).toContain('/api/git/status');
    // No project-prefixed git status is asked.
    expect(raw().some((u) => /^\/api\/projects\/[^/]+\/git\//.test(u))).toBe(false);
    expect(raw()).toContain(`/api/shadow-diff?ref=run-1%2Fspec&repoRoot=${encodeURIComponent(REPO)}`);
    expect(host.querySelector('[data-shadow-header]')).not.toBeNull();
  });

  it('[entity:workspace-shadows] state `shadow-no-repo`: without a detected repository \"Shadows need a git repository — this workspace has none.\", no shadow read', async () => {
    detected = false;
    await mount({});
    expect(host.querySelector('[data-shadow-state="no-repo"]')?.textContent).toContain(SHADOW_NO_REPO_MESSAGE);
    expect(SHADOW_NO_REPO_MESSAGE).toBe('Shadows need a git repository — this workspace has none.');
    expect(paths()).not.toContain('/api/git/shadows');
    expect(diffRequests()).toEqual([]);
  });

  it('[entity:workspace-shadows] a group per project the shadow changes — „{project name}”, „new release” for a project of `releaseProjects`; a spec project renders as Compare, a code project lists its files with their labels', async () => {
    diffs[SHADOW] = {
      status: 200,
      body: shadowDiff({
        releaseProjects: [
          { projectId: 'app-spec', projectName: 'App spec' },
          { projectId: 'app', projectName: 'App code' },
        ],
        projects: [
          specGroup(),
          {
            projectId: 'app',
            projectName: 'App code',
            kind: 'files',
            conflicts: [],
            files: [
              { path: 'app/src/a.ts', status: 'modified' },
              { path: 'app/src/b.ts', status: 'added' },
              { path: 'app/src/c.ts', status: 'renamed', oldPath: 'app/src/old-c.ts' },
            ],
          },
          { projectId: 'notes', projectName: 'Notes', kind: 'spec', conflicts: [], entities: [], pages: [pageChange('n.md', 'modified')], before: {} },
        ],
      }),
    };
    await mount();
    const groups = Array.from(host.querySelectorAll<HTMLElement>('[data-shadow-project]'));
    expect(groups.map((g) => g.getAttribute('data-shadow-project'))).toEqual(['app-spec', 'app', 'notes']);
    const heading = (g: HTMLElement) => g.querySelector('[data-shadow-project-heading]')!;
    expect(heading(groups[0]!).textContent).toBe('App specnew release');
    expect(heading(groups[0]!).querySelector('[data-shadow-project-new-release]')!.textContent).toBe('new release');
    expect(heading(groups[1]!).querySelector('[data-shadow-project-new-release]')).not.toBeNull();
    // Not in `releaseProjects`: no dopisek.
    expect(heading(groups[2]!).textContent).toBe('Notes');
    expect(heading(groups[2]!).querySelector('[data-shadow-project-new-release]')).toBeNull();

    // The spec project: the Compare render — global counter, pages first, per-type sections.
    expect(groups[0]!.textContent).toContain('5 changes:');
    expect(groups[0]!.textContent).toContain('Pages (2)');
    expect(groups[0]!.textContent).toContain('Endpoints (3)');
    // The code project: path and label.
    const files = Array.from(groups[1]!.querySelectorAll<HTMLElement>('[data-shadow-project-file]'));
    expect(files.map((f) => [f.getAttribute('data-shadow-project-file'), f.querySelector('[data-shadow-project-file-status]')!.textContent])).toEqual([
      ['app/src/a.ts', 'modified'],
      ['app/src/b.ts', 'added'],
      ['app/src/c.ts', 'renamed'],
    ]);
    expect(files[2]!.textContent).toContain('app/src/old-c.ts → app/src/c.ts');
  });

  it('[ac:ac-ekran-cieni-pokazuje-cien-remote-runu] [entity:workspace-shadows] the screen shows the shadow of a `brief-implementation` Remote Run in a Codebase project — its code group with the changed files, Accept active', async () => {
    diffs[SHADOW] = {
      status: 200,
      body: shadowDiff({
        shadow: { id: SHADOW, tipSha: 'bbbbbbb2222222222222222222222222222222' },
        releaseProjects: [{ projectId: 'app', projectName: 'App code' }],
        projects: [{ projectId: 'app', projectName: 'App code', kind: 'files', conflicts: [], files: [{ path: 'src/server/x.ts', status: 'modified' }] }],
      }),
    };
    await mount();
    const group = host.querySelector<HTMLElement>('[data-shadow-project="app"]')!;
    expect(group.getAttribute('data-shadow-project-kind')).toBe('files');
    expect(group.querySelector('[data-shadow-project-file="src/server/x.ts"]')).not.toBeNull();
    expect(host.querySelector('[data-shadow-state="no-changes"]')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('[data-shadow-accept]')!.disabled).toBe(false);
  });

  it('[entity:workspace-shadows] states: \"No shadows to compare.\" (empty list), \"No changes\" (nothing in any project\'s release content), \"Error\"', async () => {
    shadows = [];
    await mount({ requestedRepoRoot: REPO });
    expect(host.querySelector('[data-shadow-state="none"]')?.textContent).toContain('No shadows to compare.');
    expect(diffRequests()).toEqual([]);

    shadows = [{ id: SHADOW, tipSha: 'b', tipCommittedAt: '2026-10-23T10:00:00.000Z', tipSubject: 's' }];
    diffs[SHADOW] = {
      status: 200,
      body: shadowDiff({ projects: [specGroup({ entities: [], pages: [{ ...pageChange('same.md', 'modified'), op: 'noop' }] })] }),
    };
    await remount();
    expect(host.querySelector('[data-shadow-state="no-changes"]')?.textContent).toBe(
      'Accepting this shadow would change nothing in the release content of any project.',
    );

    diffs[SHADOW] = { status: 500, body: { error: { code: 'INTERNAL', message: 'git merge-tree failed' } } };
    await remount();
    expect(host.querySelector('[data-shadow-state="error"]')?.textContent).toContain('git merge-tree failed');
    expect(host.textContent).not.toContain('This shadow no longer exists');
  });

  it('[entity:workspace-shadows] flag banners: files outside the workspace projects (with their count), a change in the releases root, \"Merge preview requires git 2.38 or newer\"', async () => {
    diffs[SHADOW] = {
      status: 200,
      body: shadowDiff({ outsideProjectFiles: ['tools/a.ts', 'README.md'], touchesReleases: true, mergePreview: false, mode: 'shadow-only' }),
    };
    await mount();
    expect(host.querySelector('[data-shadow-banner="outside-projects"]')?.textContent).toContain(
      'This shadow also changes 2 files outside the workspace projects.',
    );
    expect(host.querySelector('[data-shadow-banner="touches-releases"]')).not.toBeNull();
    expect(host.querySelector('[data-shadow-banner="no-merge-preview"]')?.textContent).toBe('Merge preview requires git 2.38 or newer');

    diffs[SHADOW] = { status: 200, body: shadowDiff() };
    await remount();
    expect(host.querySelector('[data-shadow-banner]')).toBeNull();
  });

  it('[ac:ac-przy-masterahead-0-naglowek-zakladki] with masterAhead > 0 the header shows \"master +N commits since base\"; at 0 it does not', async () => {
    diffs[SHADOW] = { status: 200, body: shadowDiff({ masterAhead: 3 }) };
    await mount();
    expect(host.querySelector('[data-shadow-header] [data-master-ahead]')?.textContent).toBe('master +3 commits since base');

    diffs[SHADOW] = { status: 200, body: shadowDiff({ masterAhead: 0 }) };
    await remount();
    expect(host.querySelector('[data-shadow-header]')).not.toBeNull();
    expect(host.querySelector('[data-master-ahead]')).toBeNull();
    expect(host.textContent).not.toContain('since base');
  });

  describe('„Started from plan” in the header', () => {
    const planLine = () => host.querySelector<HTMLElement>('[data-shadow-header] [data-shadow-plan]');
    const planLink = () => planLine()?.querySelector<HTMLAnchorElement>('a') ?? null;

    it('[ac:ac-naglowek-zakladki-shadows-cienia-runu] the header of a Run shadow ordered from a plan shows a link to the plan screen, after the \"master +N\" line', async () => {
      diffs[SHADOW] = { status: 200, body: shadowDiff({ masterAhead: 2, plan: { projectId: 'app-spec', path: 'feature-x.md' } }) };
      await mount();
      expect(planLine()?.textContent).toBe('Started from plan: feature-x.md');
      expect(planLink()?.getAttribute('href')).toBe('/p/app-spec/plans/feature-x.md');
      const ahead = host.querySelector('[data-master-ahead]')!;
      expect(ahead.compareDocumentPosition(planLine()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('[ac:ac-link-do-planu-w-naglowku-zakladki-sha] the plan link opens the plan screen in a new tab — a plain absolute href, not a router link', async () => {
      diffs[SHADOW] = { status: 200, body: shadowDiff({ plan: { projectId: 'app-spec', path: 'feature-x.md' } }) };
      await mount();
      const a = planLink()!;
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toContain('noopener');
      expect(a.getAttribute('href')!.startsWith('/p/')).toBe(true);
      expect(a.hasAttribute('data-to')).toBe(false);
    });

    it('[ac:ac-gdy-projekt-runu-rozni-sie-od-projekt] the plan link leads to the plan screen in the Run\'s project', async () => {
      diffs[SHADOW] = { status: 200, body: shadowDiff({ plan: { projectId: 'other-spec', path: 'p.md' } }) };
      await mount();
      expect(planLink()?.getAttribute('href')).toBe('/p/other-spec/plans/p.md');
    });

    it('[ac:ac-naglowek-zakladki-shadows-cienia-bez] the header of a shadow without `plan` shows no plan line', async () => {
      await mount();
      expect(host.querySelector('[data-shadow-header]')).not.toBeNull();
      expect(planLine()).toBeNull();
      expect(host.textContent).not.toContain('Started from plan');
    });
  });

  describe('the Remote Run state badge in the header (2.1.176, M56 `7mnfazxx`)', () => {
    const badge = () => host.querySelector<HTMLElement>('[data-shadow-header] [data-shadow-run-state]');
    const accept = () => host.querySelector<HTMLButtonElement>('[data-shadow-accept]')!;
    const PLAN = { projectId: 'app-spec', path: 'feature-x.md' };

    it('[ac:ac-naglowek-ekranu-cieni-dla-cienia-prze] `interrupted` with `stopSignal: deadline` shows „Stopped at time limit” beside the plan line', async () => {
      diffs[SHADOW] = { status: 200, body: shadowDiff({ plan: PLAN, runState: 'interrupted', stopSignal: 'deadline' }) };
      await mount();
      expect(badge()?.textContent).toBe('Stopped at time limit');
      const plan = host.querySelector('[data-shadow-plan]')!;
      expect(plan.compareDocumentPosition(badge()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('[section:mom65nly] `interrupted` with `cancel` shows „Stopped on cancel”, without a signal „Interrupted”', async () => {
      diffs[SHADOW] = { status: 200, body: shadowDiff({ runState: 'interrupted', stopSignal: 'cancel' }) };
      await mount();
      expect(badge()?.textContent).toBe('Stopped on cancel');
      diffs[SHADOW] = { status: 200, body: shadowDiff({ runState: 'interrupted' }) };
      await remount();
      expect(badge()?.textContent).toBe('Interrupted');
    });

    it('[ac:ac-naglowek-ekranu-cieni-dla-cienia-prze-2] `done` and no `runState` show no badge', async () => {
      diffs[SHADOW] = { status: 200, body: shadowDiff({ plan: PLAN, runState: 'done' }) };
      await mount();
      expect(host.querySelector('[data-shadow-header]')).not.toBeNull();
      expect(badge()).toBeNull();
      diffs[SHADOW] = { status: 200, body: shadowDiff() };
      await remount();
      expect(badge()).toBeNull();
    });

    it('[ac:ac-przycisk-accept-cienia-przebiegu-wait] a `waiting` shadow whose comparison forecasts no refusal shows „waiting” and an active Accept with its usual hint', async () => {
      diffs[SHADOW] = { status: 200, body: shadowDiff({ runState: 'waiting' }) };
      await mount();
      expect(badge()?.textContent).toBe('waiting');
      expect(accept().disabled).toBe(false);
      expect(host.querySelector('[data-shadow-accept-hint]')?.getAttribute('data-shadow-accept-hint')).toBe('Creates a release in: App spec');
      expect(host.querySelector<HTMLButtonElement>('[data-shadow-reject]')!.disabled).toBe(false);
    });
  });

  it('[ac:ac-pozycja-cienia-z-supersededby-w-picke] a shadow entry with `supersededBy` in the picker is marked \"superseded\"; an end shadow is not', async () => {
    shadows[1] = { ...shadows[1]!, supersededBy: [SHADOW] };
    await mount();
    const options = Array.from(host.querySelectorAll<HTMLOptionElement>('option'));
    const superseded = options.find((o) => o.value === OTHER)!;
    const end = options.find((o) => o.value === SHADOW)!;
    expect(superseded.textContent).toBe(`${OTHER} (superseded)`);
    expect(superseded.hasAttribute('data-superseded')).toBe(true);
    expect(end.textContent).toBe(SHADOW);
    expect(end.hasAttribute('data-superseded')).toBe(false);
  });

  it('[ac:ac-w-trybie-shadow-only-zakladka-shadows] in shadow-only mode the screen shows the list of conflicting files above the groups', async () => {
    diffs[SHADOW] = { status: 200, body: shadowDiff({ mode: 'shadow-only', conflicts: ['pages/a.md', 'entities/endpoint/get-x.json'] }) };
    await mount();
    const conflicts = host.querySelector<HTMLElement>('[data-shadow-conflicts]')!;
    expect(conflicts.textContent).toContain('Conflicts with master — showing what the shadow changed');
    expect(Array.from(conflicts.querySelectorAll('li')).map((li) => li.textContent)).toEqual([
      'pages/a.md',
      'entities/endpoint/get-x.json',
    ]);
    const delta = host.querySelector<HTMLElement>('[data-shadow-delta]')!;
    expect(delta.textContent).toContain('5 changes:');
    expect(conflicts.compareDocumentPosition(delta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('[ac:ac-zakladka-shadows-z-ref-cienia-ktorego] the screen with the `ref` of a shadow that no longer exists shows the \"shadow-gone\" state', async () => {
    shadows = shadows.filter((s) => s.id !== SHADOW);
    delete diffs[SHADOW];
    await mount();
    expect(diffRequests()).toEqual(['/api/shadow-diff?ref=run-1%2Fspec']);
    expect(host.querySelector('[data-shadow-state="gone"]')?.textContent).toContain(
      'This shadow no longer exists, has been accepted or rejected.',
    );
    expect(host.querySelector('[data-shadow-delta]')).toBeNull();
    expect(host.querySelector('[data-shadow-state="error"]')).toBeNull();
    expect(host.querySelector<HTMLSelectElement>('[data-shadow-picker]')!.value).toBe(SHADOW);
  });

  it('[ac:ac-karta-elementu-added-w-zakladce-shado] [section:m17ui002] the card of an `added` element has no link and the label \"shadow only\"; modified and deleted cards link ABSOLUTELY to the master version in the group\'s project', async () => {
    await mount();
    for (const key of ['endpoint:get-new', 'page:pages/new.md']) {
      const added = card(key)!;
      expect(added, key).not.toBeNull();
      expect(added.querySelectorAll('a'), key).toHaveLength(0);
      expect(added.querySelector('[data-shadow-only]')?.textContent, key).toBe('shadow only');
    }
    expect(card('endpoint:get-new')!.querySelector('[data-host-card]')).toBeNull();

    const modified = card('endpoint:get-changed')!.querySelector<HTMLAnchorElement>('a[data-master-link]')!;
    expect(modified.getAttribute('href')).toBe('/p/app-spec/endpoints/get-changed');
    expect(modified.hasAttribute('data-to')).toBe(false);
    expect(modified.getAttribute('title')).toBe('Opens the master version');
    const deleted = card('endpoint:get-gone')!.querySelector<HTMLAnchorElement>('a[data-master-link]')!;
    expect(deleted.getAttribute('href')).toBe('/p/app-spec/endpoints/get-gone');
    const page = card('page:pages/changed.md')!.querySelector<HTMLAnchorElement>('a[data-master-link]')!;
    expect(page.getAttribute('href')).toBe('/p/app-spec/space/pages/changed.md');
    expect(page.getAttribute('title')).toBe('Opens the master version');
  });

  it('[ac:ac-karta-encji-usunietej-w-zakladce-shad] [section:m17ui002] the card of a deleted entity renders its state from the left side of the delta (`before` of its project group)', async () => {
    await mount();
    const deleted = card('endpoint:get-gone')!;
    const render = deleted.querySelector<HTMLElement>('[data-host-card="get-gone"]')!;
    expect(JSON.parse(render.textContent!)).toMatchObject({ slug: 'get-gone', title: 'Gone on the left side' });
    expect(deleted.textContent).toContain('Before the shadow');

    diffs[SHADOW] = { status: 200, body: shadowDiff({ projects: [specGroup({ before: {} })] }) };
    await remount();
    expect(card('endpoint:get-gone')!.querySelector('[data-host-card]')).toBeNull();
    expect(card('endpoint:get-gone')!.textContent).toContain('The state before the change is unavailable.');
  });

  describe('states arising under an open screen (git:status-changed of a project refetches the list and the delta)', () => {
    it('[entity:workspace-shadows] the list empties under an open screen (no `ref`) → \"No shadows to compare.\", the previous delta gone', async () => {
      await mount({ requestedRepoRoot: REPO });
      expect(host.querySelector('[data-shadow-delta]')).not.toBeNull();
      shadows = [];
      await gitStatusChanged();
      expect(host.textContent).toContain('No shadows to compare.');
      expect(host.querySelector('[data-shadow-delta]')).toBeNull();
      expect(host.querySelector('[data-shadow-picker]')).toBeNull();
    });

    it('[ac:ac-zakladka-shadows-z-ref-cienia-ktorego] the shown shadow is accepted under an open screen → \"shadow-gone\" alone, the stale delta not rendered next to it', async () => {
      await mount();
      expect(card('endpoint:get-new')).not.toBeNull();
      const before = diffRequests().length;
      shadows = shadows.filter((s) => s.id !== SHADOW);
      delete diffs[SHADOW];
      await gitStatusChanged();
      expect(diffRequests().length).toBe(before + 1);
      expect(host.querySelector('[data-shadow-state="gone"]')).not.toBeNull();
      expect(host.querySelector('[data-shadow-delta]')).toBeNull();
      expect(card('endpoint:get-new')).toBeNull();
    });

    it('[entity:workspace-shadows] the shadow list fails → \"Error\", never \"none\" and never the stale picker / delta', async () => {
      shadowsFail = true;
      await mount({ requestedRepoRoot: REPO });
      expect(host.querySelector('[data-shadow-state="error"]')?.textContent).toContain('git for-each-ref failed');
      expect(host.textContent).not.toContain('No shadows to compare.');
      expect(diffRequests()).toEqual([]);
    });
  });

  it('[section:mom65nly] [ac:ac-zdarzenie-git-status-changed-odswieza] the workspace route\'s map: `git:status-changed` → `[\'shadow-diff\']` (M56), the status, the log, the shadow list and the changed files `[\'git-status\']`, `[\'git-log\']`, `[\'git-shadows\']`, `[\'git-changes\']` (M28) and (M55) `[\'remote-runs\']`; other events invalidate nothing', () => {
    expect(workspaceRouteInvalidationsFor('git:status-changed')).toEqual([
      [...shadowDiffInvalidationFor('git:status-changed')!],
      ['git-status'],
      ['git-log'],
      ['git-shadows'],
      ['git-changes'],
      ['remote-runs'],
    ]);
    expect(workspaceRouteInvalidationsFor('entity:changed')).toEqual([]);
    expect(workspaceRouteInvalidationsFor('file:changed')).toEqual([]);
  });

  it('[entity:workspace-shadows] params: the route validates `ref` and `repoRoot` and mounts the screen as a workspace route; the header\'s shadow link builds that address', () => {
    const router = readFileSync(join(process.cwd(), 'src/client/router.tsx'), 'utf8');
    expect(router).toMatch(/path: '\/workspace\/shadows',\s+validateSearch: workspaceShadowsSearch,\s+component: WorkspaceShadowsRoute,\s+staticData: \{ routeKind: 'workspace' \}/);
    expect(router).toMatch(/ref: z\.string\(\)\.min\(1\)\.optional\(\)\.catch\(undefined\)/);
    expect(router).toMatch(/repoRoot: z\.string\(\)\.min\(1\)\.optional\(\)\.catch\(undefined\)/);
    expect(workspaceShadowsHref('run-1/work', '/repo')).toBe('/workspace/shadows?ref=run-1%2Fwork&repoRoot=%2Frepo');
    expect(workspaceShadowsHref('run-1/work')).toBe('/workspace/shadows?ref=run-1%2Fwork');
  });
});

describe('/releases has no Shadows tab any more (ui-view releases-list, 2.1.121)', () => {
  it('[entity:releases-list] two tabs — List and Compare; the route validates `tab` (list | compare) and has no `ref`', async () => {
    expect(RELEASES_TABS).toEqual(['list', 'compare']);
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(ReleasesPage, {})));
    });
    await flush();
    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((t) => t.textContent)).toEqual(['Releases', 'Changes']);
    expect(host.querySelector('[data-tab-panel="shadow"]')).toBeNull();
    // No shadow read from the releases screen.
    expect(paths()).not.toContain('/api/git/shadows');
    expect(diffRequests()).toEqual([]);

    const router = readFileSync(join(process.cwd(), 'src/client/router.tsx'), 'utf8');
    const releasesSearch = router.slice(router.indexOf('const releasesSearch'), router.indexOf('const workspaceShadowsSearch'));
    expect(releasesSearch).toMatch(/tab: z\.enum\(RELEASES_TABS\)\.optional\(\)\.catch\(undefined\)/);
    expect(releasesSearch).not.toMatch(/ref:/);
    expect(router).toMatch(/<ReleasesPage tab=\{tab\} visit=\{visit\} \/>/);
  });
});
