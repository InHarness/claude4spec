// @vitest-environment happy-dom
/**
 * 2.1.106 (M56 L5 mom65nly; 2.1.121: ui-view `workspace-shadows`) — the
 * outside-projects banner of the shadow screen: „This shadow also changes {N}
 * file(s) outside the workspace projects.” with the list of the paths of
 * `outsideProjectFiles`; each entry expands into the preview of the file from `GET /api/shadow-file-diff`, loaded on the first
 * expansion — „in {project name}” when the preview returned a project, the
 * source path of a `renamed` file, the hunks in the style of the Compare tab's
 * line diff, the label „binary file” for a binary file; a spinner while
 * loading, the error message after a failure. The inactive Accept's hint
 * lists the paths. The cache key `['shadow-file-diff', <repoRoot>, <ref>, <path>,
 * <tipSha>, <headSha>]` takes its SHAs from the current comparison; accepting
 * or rejecting the shadow removes `['shadow-file-diff']` from the cache.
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
import { SHADOW_FILE_DIFF_KEY, shadowFileDiffKey } from '../lib/release-diff-invalidation.js';
import { useAcceptShadow, useRejectShadow } from '../hooks/useReleases.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHADOW = 'run-1/work';
const TIP = 'bbbbbbb2222222222222222222222222222222';
const HEAD = 'ccccccc3333333333333333333333333333333';
const APP = 'src/app.ts';
const OTHER = 'apps/other/x.ts';
const LOGO = 'assets/logo.bin';
const REPO = '/repo';

function shadowDiff(over: Record<string, unknown> = {}) {
  return {
    mode: 'merge',
    shadow: { id: SHADOW, tipSha: TIP },
    head: { sha: HEAD },
    base: { sha: 'aaaaaaa1111111111111111111111111111111' },
    masterAhead: 0,
    conflicts: [],
    mergePreview: true,
    outsideProjectFiles: [OTHER, APP],
    releaseProjects: [{ projectId: 'app-spec', projectName: 'App spec' }],
    planFiles: [],
    touchesReleases: false,
    commits: [{ sha: TIP, subject: 'Run', body: '' }],
    projects: [{ projectId: 'app-spec', projectName: 'App spec', kind: 'spec', conflicts: [], entities: [], pages: [], before: {} }],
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
        start: { base: 5, theirs: 5 },
        contextBefore: ['l2', 'l3', 'l4'],
        base: ['l5'],
        theirs: ['l5 shadow'],
        contextAfter: ['l6'],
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

const banner = () => host.querySelector<HTMLElement>('[data-shadow-banner="outside-projects"]');
const entry = (path: string) => host.querySelector<HTMLElement>(`[data-shadow-outside-file="${path}"]`);

async function expand(path: string) {
  await act(async () => {
    entry(path)!.querySelector<HTMLButtonElement>('[data-shadow-outside-file-toggle]')!.click();
  });
  await flush();
}

beforeEach(() => {
  diff = shadowDiff();
  files = {
    [APP]: { status: 200, body: fileDiff(APP) },
    [OTHER]: { status: 200, body: fileDiff(OTHER, { projectId: 'other', projectName: 'Other project' }) },
  };
  fetchMock = vi.fn(async (url: string) => {
    const path = normalize(url);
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
        body: { error: { code: 'SHADOW_FILE_NOT_FOUND', message: 'The file is not outside the specification' } },
      };
      if (answer === 'pending') return new Promise<Response>(() => {});
      return json(answer.body, answer.status);
    }
    if (path === '/api/shadow-reject') return json({ outcome: 'deleted', rejected: [SHADOW], remote: null });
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

describe('/workspace/shadows — the outside-projects banner and the file preview (M56 mom65nly, 2.1.106)', () => {
  it('[ac:ac-baner-outsidespecfiles-zakladki-shado] [entity:workspace-shadows] the `outsideProjectFiles` banner lists every path of `outsideProjectFiles`', async () => {
    await mount();
    const b = banner()!;
    expect(b).not.toBeNull();
    expect(b.querySelector('[data-shadow-banner-message]')!.textContent).toBe(
      'This shadow also changes 2 files outside the workspace projects.',
    );
    // Every path, in the order of outsideProjectFiles, each an entry of the banner's list.
    const listed = Array.from(b.querySelectorAll<HTMLElement>('[data-shadow-outside-files] [data-shadow-outside-file]'));
    expect(listed.map((li) => li.getAttribute('data-shadow-outside-file'))).toEqual([OTHER, APP]);
    expect(listed.map((li) => li.textContent)).toEqual([OTHER, APP]);
    // Before the expansion the list knows no project and asks nothing.
    expect(fileRequests()).toEqual([]);
    expect(b.textContent).not.toContain('Other project');

    // One path: the singular.
    act(() => root.unmount());
    root = createRoot(host);
    qc.clear();
    diff = shadowDiff({ outsideProjectFiles: [APP] });
    await mount();
    expect(banner()!.querySelector('[data-shadow-banner-message]')!.textContent).toBe(
      'This shadow also changes 1 file outside the workspace projects.',
    );
    expect(Array.from(banner()!.querySelectorAll('[data-shadow-outside-file]')).map((li) => li.getAttribute('data-shadow-outside-file'))).toEqual([APP]);
  });

  it('[ac:ac-podpowiedz-nieaktywnego-accept-przy-n] the hint of the inactive Accept with a non-empty `outsideProjectFiles` lists those paths', async () => {
    await mount();
    const accept = host.querySelector<HTMLButtonElement>('[data-shadow-accept]')!;
    expect(accept.disabled).toBe(true);
    const hint = host.querySelector<HTMLElement>('[data-shadow-accept-reason]')!.getAttribute('title')!;
    expect(hint).toBe(`The shadow changes files outside the workspace projects:\n${OTHER}\n${APP}`);
    for (const p of [OTHER, APP]) expect(hint.split('\n')).toContain(p);
  });

  it('[ac:ac-rozwinieta-pozycja-banera-outsidespec] an expanded entry of the `outsideProjectFiles` banner shows a spinner until the preview arrives', async () => {
    files[APP] = 'pending';
    await mount();
    await expand(APP);

    expect(fileRequests()).toEqual([fileUrl(APP)]);
    const loading = entry(APP)!.querySelector<HTMLElement>('[data-shadow-file-preview] [data-shadow-file-state="loading"]');
    expect(loading).not.toBeNull();
    expect(loading!.getAttribute('role')).toBe('status');
    expect(loading!.querySelector('.animate-spin')).not.toBeNull();
    expect(entry(APP)!.querySelector('[data-shadow-file-hunk]')).toBeNull();
    // Only the expanded entry loads.
    expect(entry(OTHER)!.querySelector('[data-shadow-file-state]')).toBeNull();
  });

  it('[ac:ac-rozwinieta-pozycja-banera-outsidespec-2] an expanded entry of the `outsideProjectFiles` banner shows the error message where the hunks would be after a failed preview', async () => {
    files[APP] = { status: 500, body: { error: { code: 'INTERNAL', message: 'git diff failed' } } };
    await mount();
    await expand(APP);

    const preview = entry(APP)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    const failure = preview.querySelector<HTMLElement>('[data-shadow-file-state="error"]');
    expect(failure).not.toBeNull();
    expect(failure!.getAttribute('role')).toBe('alert');
    expect(failure!.textContent).toContain('git diff failed');
    expect(preview.querySelector('[data-shadow-file-hunk]')).toBeNull();
    expect(preview.querySelector('[data-shadow-file-state="loading"]')).toBeNull();
    // The tab is not in its error state: the banner and its other entries stay.
    expect(host.querySelector('[data-shadow-state="error"]')).toBeNull();
    expect(entry(OTHER)).not.toBeNull();
  });

  it('[entity:workspace-shadows] a loaded preview shows „in {project name}” when the preview returned a project, then the hunks as a line diff (merge-base lines removed, tip lines added, context around); loaded on the first expansion only', async () => {
    await mount();
    await expand(OTHER);
    expect(fileRequests()).toEqual([fileUrl(OTHER)]);

    const preview = entry(OTHER)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    expect(preview.querySelector('[data-shadow-file-project]')!.textContent).toBe('in Other project');
    const hunks = preview.querySelectorAll<HTMLElement>('[data-shadow-file-hunk]');
    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.querySelector('[data-hunk-header]')!.textContent).toBe('base @ line 5 → shadow @ line 5');
    const text = (kind: string) =>
      Array.from(hunks[0]!.querySelectorAll(`[data-hunk-line="${kind}"] [data-hunk-text]`)).map((l) => l.textContent);
    expect(text('base')).toEqual(['l5']);
    expect(text('theirs')).toEqual(['l5 shadow']);
    expect(text('context')).toEqual(['l2', 'l3', 'l4', 'l6']);
    // The project label sits above the hunks.
    const order = Array.from(preview.querySelectorAll('[data-shadow-file-project], [data-shadow-file-hunk]')).map((el) =>
      el.hasAttribute('data-shadow-file-project') ? 'project' : 'hunk',
    );
    expect(order).toEqual(['project', 'hunk']);

    // A path without a project: no label.
    await expand(APP);
    expect(entry(APP)!.querySelector('[data-shadow-file-project]')).toBeNull();

    // Collapsing and expanding again reads nothing a second time.
    await expand(OTHER);
    await expand(OTHER);
    expect(fileRequests()).toEqual([fileUrl(OTHER), fileUrl(APP)]);
  });

  it('[entity:workspace-shadows] a renamed file shows its source path above the hunks; a binary file shows the label „binary file” instead of hunks', async () => {
    diff = shadowDiff({ outsideProjectFiles: [APP, LOGO] });
    files[APP] = { status: 200, body: fileDiff(APP, { status: 'renamed', oldPath: 'src/old-app.ts' }) };
    files[LOGO] = { status: 200, body: fileDiff(LOGO, { binary: true, hunks: [] }) };
    await mount();
    await expand(APP);
    await expand(LOGO);

    expect(entry(APP)!.querySelector('[data-shadow-file-old-path]')!.textContent).toBe('renamed from src/old-app.ts');
    expect(entry(APP)!.querySelector('[data-shadow-file-hunk]')).not.toBeNull();
    const logo = entry(LOGO)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    expect(logo.querySelector('[data-shadow-file-binary]')!.textContent).toBe('binary file');
    expect(logo.querySelector('[data-shadow-file-hunk]')).toBeNull();
    expect(logo.querySelector('[data-shadow-file-old-path]')).toBeNull();
  });

  it('[entity:workspace-shadows] the cache key carries the repository and the comparison\'s SHAs: `[\'shadow-file-diff\', <repoRoot>, <ref>, <path>, <tipSha>, <headSha>]`', async () => {
    await mount();
    await expand(APP);
    expect(qc.getQueryData(shadowFileDiffKey(REPO, SHADOW, APP, TIP, HEAD))).toBeDefined();
  });
});

/**
 * 2.1.139 (M56 L5 mom65nly, `pxj5amp1`; ui-view `workspace-shadows`) — a file
 * entry of a code group (a project with a root of kind `sources`) expands into
 * the same preview, without the „in {project name}” line; the query is enabled
 * for a path of `projects[].files` of a code group; in `merge` mode the hunks
 * compare HEAD with the trial-merge result.
 */
describe('/workspace/shadows — the file preview of a code group (M56 mom65nly, pxj5amp1, 2.1.139)', () => {
  const CODE = 'code/src/server.ts';
  const MOVED = 'code/src/moved.ts';
  const IMG = 'code/assets/img.png';
  const codeEntry = (path: string) => host.querySelector<HTMLElement>(`[data-shadow-project="code"] [data-shadow-project-file="${path}"]`);
  async function expandCode(path: string) {
    await act(async () => {
      codeEntry(path)!.querySelector<HTMLButtonElement>('[data-shadow-project-file-toggle]')!.click();
    });
    await flush();
  }

  beforeEach(() => {
    diff = shadowDiff({
      outsideProjectFiles: [],
      projects: [
        {
          projectId: 'code',
          projectName: 'Code project',
          kind: 'files',
          conflicts: [],
          files: [
            { path: CODE, status: 'modified' },
            { path: MOVED, status: 'renamed', oldPath: 'code/src/old.ts' },
            { path: IMG, status: 'added' },
          ],
        },
      ],
      releaseProjects: [{ projectId: 'code', projectName: 'Code project' }],
    });
    files = {
      [CODE]: { status: 200, body: fileDiff(CODE, { left: 'head', projectId: 'code', projectName: 'Code project' }) },
      [MOVED]: {
        status: 200,
        body: fileDiff(MOVED, { left: 'head', status: 'renamed', oldPath: 'code/src/old.ts', projectId: 'code', projectName: 'Code project' }),
      },
      [IMG]: { status: 200, body: fileDiff(IMG, { left: 'head', status: 'added', binary: true, hunks: [], projectId: 'code', projectName: 'Code project' }) },
    };
  });

  it('[ac:ac-rozwiniecie-pozycji-pliku-w-grupie-pr] [section:pxj5amp1] expanding a file entry of a code group shows the hunks of the file preview, without the „in {project name}” line; loaded on the first expansion only', async () => {
    await mount();
    expect(fileRequests()).toEqual([]);
    await expandCode(CODE);
    expect(fileRequests()).toEqual([fileUrl(CODE)]);

    const preview = codeEntry(CODE)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    const hunks = preview.querySelectorAll<HTMLElement>('[data-shadow-file-hunk]');
    expect(hunks).toHaveLength(1);
    const text = (kind: string) =>
      Array.from(hunks[0]!.querySelectorAll(`[data-hunk-line="${kind}"] [data-hunk-text]`)).map((l) => l.textContent);
    expect(text('base')).toEqual(['l5']);
    expect(text('theirs')).toEqual(['l5 shadow']);
    expect(preview.querySelector('[data-shadow-file-project]')).toBeNull();
    expect(preview.textContent).not.toContain('in Code project');
    // Other entries stay collapsed and ask nothing.
    expect(codeEntry(IMG)!.querySelector('[data-shadow-file-state]')).toBeNull();

    await expandCode(CODE);
    await expandCode(CODE);
    expect(fileRequests()).toEqual([fileUrl(CODE)]);
    expect(qc.getQueryData(shadowFileDiffKey(REPO, SHADOW, CODE, TIP, HEAD))).toBeDefined();
  });

  it('[entity:workspace-shadows] in `merge` mode the preview of a code group\'s file compares HEAD with the trial-merge result', async () => {
    await mount();
    await expandCode(CODE);
    const preview = codeEntry(CODE)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    expect(preview.querySelector('[data-shadow-file-state="loaded"]')!.getAttribute('data-shadow-file-left')).toBe('head');
    expect(preview.querySelector('[data-hunk-header]')!.textContent).toBe('HEAD @ line 5 → merge result @ line 5');
  });

  it('[ac:ac-rozwinieta-pozycja-pliku-grupy-kodu-n] an expanded file entry of a code group shows a spinner until the preview arrives', async () => {
    files[CODE] = 'pending';
    await mount();
    await expandCode(CODE);
    const loading = codeEntry(CODE)!.querySelector<HTMLElement>('[data-shadow-file-preview] [data-shadow-file-state="loading"]');
    expect(loading).not.toBeNull();
    expect(loading!.getAttribute('role')).toBe('status');
    expect(loading!.querySelector('.animate-spin')).not.toBeNull();
    expect(codeEntry(CODE)!.querySelector('[data-shadow-file-hunk]')).toBeNull();
  });

  it('[ac:ac-rozwinieta-pozycja-pliku-grupy-kodu-n-2] an expanded file entry of a code group shows the error message where the hunks would be after a failed preview', async () => {
    files[CODE] = { status: 500, body: { error: { code: 'INTERNAL', message: 'git diff failed' } } };
    await mount();
    await expandCode(CODE);
    const preview = codeEntry(CODE)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    const failure = preview.querySelector<HTMLElement>('[data-shadow-file-state="error"]');
    expect(failure).not.toBeNull();
    expect(failure!.getAttribute('role')).toBe('alert');
    expect(failure!.textContent).toContain('git diff failed');
    expect(preview.querySelector('[data-shadow-file-hunk]')).toBeNull();
    expect(host.querySelector('[data-shadow-state="error"]')).toBeNull();
    expect(codeEntry(IMG)).not.toBeNull();
  });

  it('[ac:ac-rozwinieta-pozycja-pliku-binarnego-w] an expanded entry of a binary file of a code group shows the label „binary file”', async () => {
    await mount();
    await expandCode(IMG);
    const preview = codeEntry(IMG)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    expect(preview.querySelector('[data-shadow-file-binary]')!.textContent).toBe('binary file');
    expect(preview.querySelector('[data-shadow-file-hunk]')).toBeNull();
  });

  it('[ac:ac-rozwinieta-pozycja-pliku-renamed-w-gr] an expanded entry of a `renamed` file of a code group shows the source path', async () => {
    await mount();
    await expandCode(MOVED);
    const preview = codeEntry(MOVED)!.querySelector<HTMLElement>('[data-shadow-file-preview]')!;
    expect(preview.querySelector('[data-shadow-file-old-path]')!.textContent).toBe('renamed from code/src/old.ts');
    expect(preview.querySelector('[data-shadow-file-hunk]')).not.toBeNull();
    expect(preview.querySelector('[data-shadow-file-project]')).toBeNull();
  });
});

describe('accept / reject drop the file previews from the cache (M56 mom65nly, 2.1.106)', () => {
  function seed() {
    qc.setQueryData(shadowFileDiffKey(REPO, SHADOW, APP, TIP, HEAD), fileDiff(APP));
    qc.setQueryData(shadowFileDiffKey(REPO, SHADOW, OTHER, TIP, HEAD), fileDiff(OTHER));
  }
  const cached = () => qc.getQueryCache().findAll({ queryKey: [...SHADOW_FILE_DIFF_KEY] }).length;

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

  it('[entity:workspace-shadows] a successful acceptance removes `[\'shadow-file-diff\']` from the cache', async () => {
    seed();
    expect(cached()).toBe(2);
    await run(
      () => useAcceptShadow({ onSuccess: () => {}, onError: () => {} }),
      { repoRoot: '/repo', ref: SHADOW, name: '2.0.0', description: 'd', expectedTipSha: TIP, expectedHeadSha: HEAD },
    );
    expect(cached()).toBe(0);
  });

  it('[entity:workspace-shadows] every 200 answer of the rejection removes `[\'shadow-file-diff\']` from the cache', async () => {
    seed();
    expect(cached()).toBe(2);
    await run(
      () => useRejectShadow({ onSuccess: () => {}, onError: () => {} }),
      { repoRoot: REPO, ref: SHADOW, expectedTipSha: TIP, expectedRejectSet: [{ id: SHADOW, tipSha: TIP }] },
    );
    expect(cached()).toBe(0);
  });
});
