// @vitest-environment happy-dom
/**
 * 2.1.97 (M56 L5 mom65nly; 2.1.121: ui-view `workspace-shadows`) — rejecting
 * a shadow from `/workspace/shadows`: Reject next to Accept (inactive only for a shadow
 * with `supersededBy`), the `shadow-reject` window with the preview's payload
 * listing the whole `rejectSet`, the request with those values, the
 * `shadow-rejecting` state (spinner, picker locked), the
 * outcome and refusal toasts, the invalidation of `['git-shadows']` and
 * `['shadow-diff']` on every 200 answer, and the selection / `ref` let go
 * after `deleted` and `local-only`.
 *
 * The screen, its hooks and `DeltaSection` are rendered; only the network
 * (`fetch`), the router's `Link`, the config, the entity registry and the
 * briefs list are stubbed. The shell's modal host is not mounted: the test
 * answers the `shadow-reject` window through its modal request, as the host
 * would, and renders the window itself separately.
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

const reload = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../lib/project-reload.js', () => ({
  reloadProjectRoute: () => {
    reload.calls += 1;
  },
}));

import { WorkspaceShadowsPage } from './shadows/WorkspaceShadowsPage.js';
import { UI_EVENTS, type ModalRequest } from '../ui/events.js';
import { ShadowReject } from '../ui/modals/ShadowReject.js';
import { useGitOpsStore } from '../state/gitOps.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHADOW = 'run-1/spec';
const TIP = 'bbbbbbb2222222222222222222222222222222';
const HEAD = 'ccccccc3333333333333333333333333333333';
const REPO = '/repo';
const COMMITS = [
  { sha: TIP, subject: 'Add the orders endpoint', body: 'Covers create and list.' },
  { sha: 'eeeeeee5555555555555555555555555555555', subject: 'Rename the order DTO', body: '' },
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
    outsideProjectFiles: [],
    releaseProjects: [{ projectId: 'app-spec', projectName: 'App spec' }],
    planFiles: [],
    touchesReleases: false,
    commits: COMMITS,
    projects: [
      {
        projectId: 'app-spec',
        projectName: 'App spec',
        kind: 'spec',
        conflicts: [],
        entities: [{ type: 'endpoint', slug: 'get-orders', op: 'created', changes: [] }],
        pages: [],
        before: {},
      },
    ],
    ...over,
  };
}


let diffBody: unknown;
/** The entries of `GET /api/git/shadows`. */
let shadowList: unknown[];
/** The answer of `POST /api/shadow-reject`; `onReject` runs first (the server's side effect on the list). */
let rejectAnswer: { status: number; body: unknown; onReject?: () => void };
/** When set, `POST /api/shadow-reject` answers only once it resolves (a rejection in flight). */
let rejectGate: Promise<void> | null;
/** When set, `GET /api/git/shadows` answers only once it resolves (a list refetch in flight). */
let shadowsGate: Promise<void> | null;
/** Shadow ids whose `GET /api/shadow-diff` answers `404 SHADOW_NOT_FOUND` (gone on the server). */
let goneIds: Set<string>;
let rejectBodies: unknown[];
let clearedRef: number;
let fetchMock: ReturnType<typeof vi.fn>;
let toasts: Array<{ variant: string; message: string }>;
let modals: ModalRequest[];
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);
const onModal = (e: Event) => modals.push((e as CustomEvent).detail);
/** The request path, without the project prefix and (2.1.121) without the trailing `repoRoot` of the shadow routes. */
const normalize = (url: unknown) =>
  String(url)
    .replace(/^\/api\/projects\/[^/]+/, '/api')
    .replace(/^(\/api\/git\/shadows)\?repoRoot=.*$/, '$1')
    .replace(/&repoRoot=[^&]*$/, '');
const paths = () => fetchMock.mock.calls.map(([url]) => normalize(url));
const count = (path: string) => paths().filter((p) => p === path).length;
const diffCount = () => paths().filter((p) => p.startsWith('/api/shadow-diff')).length;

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

async function mount(props: { shadowRef?: string } = { shadowRef: SHADOW }, opts: { routeClearsRef?: boolean } = {}) {
  // `routeClearsRef`: as the route does (`router.tsx`), the cleared ref re-renders
  // the screen without `ref` (a replaced entry).
  const onClearShadowRef = (): void => {
    clearedRef += 1;
    if (opts.routeClearsRef) render({});
  };
  const render = (p: typeof props) =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(WorkspaceShadowsPage, { requestedRef: p.shadowRef, requestedRepoRoot: REPO, onClearShadowRef }),
      ),
    );
  await act(async () => {
    render(props);
  });
  await flush();
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel);

async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

const rejectButton = () => q<HTMLButtonElement>('[data-shadow-reject]');
const pickerIds = () => Array.from(host.querySelectorAll<HTMLOptionElement>('[data-shadow-picker] option')).map((o) => o.value);

/** Reject → the `shadow-reject` window, answered as „Reject shadow” (true) or Cancel (null) does. */
async function rejectWith(confirm: boolean) {
  await click(rejectButton());
  const request = modals.filter((m) => m.kind === 'shadow-reject').at(-1) as ModalRequest<'shadow-reject'> | undefined;
  expect(request).toBeDefined();
  await act(async () => {
    if (confirm) request!.onSubmit(true);
    else request!.onCancel();
  });
  await flush();
  return request!;
}

beforeEach(() => {
  reload.calls = 0;
  useGitOpsStore.setState({ ops: [] });
  diffBody = shadowDiff();
  shadowList = [{ id: SHADOW, tipSha: TIP, tipCommittedAt: '2026-10-23T10:00:00.000Z', tipSubject: 'Spec run' }];
  rejectAnswer = { status: 200, body: { rejected: [SHADOW], outcome: 'deleted' } };
  rejectGate = null;
  shadowsGate = null;
  goneIds = new Set();
  rejectBodies = [];
  clearedRef = 0;
  toasts = [];
  modals = [];
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const path = normalize(url);
    if (path === '/api/shadow-reject' && init?.method === 'POST') {
      rejectBodies.push(JSON.parse(String(init.body)));
      if (rejectGate) await rejectGate;
      rejectAnswer.onReject?.();
      return json(rejectAnswer.body, rejectAnswer.status);
    }
    if (path === '/api/releases') return json({ releases: [] });
    if (path === '/api/git/status') {
      return json({ detected: true, rootPath: '/repo', remoteUrl: null, branch: 'main', isDirty: false, ahead: null, behind: null, lastFetchedAt: null });
    }
    if (path === '/api/git/shadows') {
      if (shadowsGate) await shadowsGate;
      return json({ shadows: shadowList });
    }
    if (path.startsWith('/api/shadow-diff')) {
      const ref = new URL(path, 'http://x').searchParams.get('ref') ?? '';
      if (goneIds.has(ref)) return json({ error: { code: 'SHADOW_NOT_FOUND', message: `Shadow ${ref} not found` } }, 404);
      return json(diffBody);
    }
    return json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  window.addEventListener('c4s:toast', onToast);
  window.addEventListener(UI_EVENTS.MODAL, onModal);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  qc.clear();
  window.removeEventListener('c4s:toast', onToast);
  window.removeEventListener(UI_EVENTS.MODAL, onModal);
  vi.unstubAllGlobals();
});


const ANCESTOR = 'run-0/spec';
const ANCESTOR_TIP = 'ddddddd4444444444444444444444444444444';
const OTHER = 'run-9/spec';
const OTHER_TIP = '9999999999999999999999999999999999999999';
const listed = (id: string, tipSha: string, over: Record<string, unknown> = {}) => ({
  id,
  tipSha,
  tipCommittedAt: '2026-10-23T10:00:00.000Z',
  tipSubject: 'Spec run',
  ...over,
});

describe('/workspace/shadows — rejecting a shadow (M56 mom65nly, 2.1.97)', () => {
  it('[ac:ac-przycisk-reject-w-zakladce-shadows-je] [entity:workspace-shadows] Reject on the shadow screen is inactive for a shadow whose preview carries supersededBy, with the hint "Superseded by {id} — reject the end of the chain", and opens nothing; the same shadow without supersededBy has it active', async () => {
    diffBody = shadowDiff({ supersededBy: ['run-2/work'] });
    await mount();
    expect(rejectButton()).not.toBeNull();
    expect(rejectButton()!.disabled).toBe(true);
    expect(q('[data-shadow-reject-reason]')!.getAttribute('title')).toBe('Superseded by run-2/work — reject the end of the chain');
    await click(rejectButton());
    expect(modals.filter((m) => m.kind === 'shadow-reject')).toEqual([]);
    expect(rejectBodies).toEqual([]);

    act(() => root.unmount());
    root = createRoot(host);
    qc.clear();
    diffBody = shadowDiff({ rejectSet: [{ id: SHADOW, tipSha: TIP }] });
    await mount();
    expect(rejectButton()!.disabled).toBe(false);
    expect(q('[data-shadow-reject-reason]')).toBeNull();
  });

  it('[entity:workspace-shadows] Reject stays active where Accept is blocked by conflicts, files outside the workspace projects or a change in the releases root', async () => {
    diffBody = shadowDiff({
      mode: 'shadow-only',
      conflicts: ['pages/a.md'],
      outsideProjectFiles: ['src/app.ts'],
      touchesReleases: true,
      rejectSet: [{ id: SHADOW, tipSha: TIP }],
    });
    await mount();
    expect(q<HTMLButtonElement>('[data-shadow-accept]')!.disabled).toBe(true);
    expect(rejectButton()!.disabled).toBe(false);
  });

  it('[ac:ac-okno-shadow-reject-wymienia-id-wszyst] the shadow-reject window gets the preview\'s rejectSet and names the id of every shadow in it; "Reject shadow" sends the shadow id, tip SHA and that rejectSet', async () => {
    const rejectSet = [
      { id: SHADOW, tipSha: TIP },
      { id: ANCESTOR, tipSha: ANCESTOR_TIP },
      { id: 'run-00/spec', tipSha: 'e'.repeat(40) },
    ];
    diffBody = shadowDiff({ rejectSet });
    await mount();
    const request = await rejectWith(true);
    expect(request.props).toEqual({ repoRoot: REPO, shadowId: SHADOW, tipSha: TIP, rejectSet });
    expect(rejectBodies).toEqual([{ repoRoot: REPO, ref: SHADOW, expectedTipSha: TIP, expectedRejectSet: rejectSet }]);
    // 2.1.121: outside the project prefix.
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/shadow-reject')).toBe(true);

    // The window itself, rendered from that request: every id of the set, the irreversibility, the repository.
    const modalHost = document.createElement('div');
    document.body.appendChild(modalHost);
    const modalRoot = createRoot(modalHost);
    const closed: unknown[] = [];
    await act(async () => {
      modalRoot.render(createElement(ShadowReject, { request, onClose: (r: unknown) => closed.push(r) }));
    });
    const ids = Array.from(modalHost.querySelectorAll('[data-shadow-reject-id]')).map((li) => li.textContent);
    expect(ids).toEqual([SHADOW, ANCESTOR, 'run-00/spec']);
    expect(modalHost.textContent).toContain('cannot be undone');
    expect(modalHost.textContent).toContain('disappears from the repository');
    const submit = modalHost.querySelector<HTMLButtonElement>('[data-shadow-reject-submit]')!;
    expect(submit.textContent).toBe('Reject shadow');
    await act(async () => {
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(closed).toEqual([true]);
    act(() => modalRoot.unmount());
    modalHost.remove();
  });

  it('[entity:workspace-shadows] cancelling the shadow-reject window sends nothing', async () => {
    diffBody = shadowDiff({ rejectSet: [{ id: SHADOW, tipSha: TIP }] });
    await mount();
    await rejectWith(false);
    expect(rejectBodies).toEqual([]);
    expect(q('[data-shadow-state="rejecting"]')).toBeNull();
  });

  it('[ac:ac-po-odrzuceniu-z-outcome-deleted-odrzu] after a rejection with outcome "deleted" the rejected shadow (and its rejected ancestor) disappears from the Shadows picker without a Fetch: git-shadows and shadow-diff are refetched right after the answer, the selection and the ref are let go, and the success toast counts the ancestor', async () => {
    shadowList = [listed(ANCESTOR, ANCESTOR_TIP, { supersededBy: [SHADOW] }), listed(SHADOW, TIP), listed(OTHER, OTHER_TIP)];
    const rejectSet = [
      { id: SHADOW, tipSha: TIP },
      { id: ANCESTOR, tipSha: ANCESTOR_TIP },
    ];
    diffBody = shadowDiff({ rejectSet });
    rejectAnswer = {
      status: 200,
      body: { rejected: [SHADOW, ANCESTOR], outcome: 'deleted' },
      onReject: () => {
        shadowList = [listed(OTHER, OTHER_TIP)];
        diffBody = shadowDiff({ shadow: { id: OTHER, tipSha: OTHER_TIP }, rejectSet: [{ id: OTHER, tipSha: OTHER_TIP }] });
      },
    };
    await mount();
    expect(pickerIds()).toEqual([ANCESTOR, SHADOW, OTHER]);
    const shadowsBefore = count('/api/git/shadows');
    const diffsBefore = diffCount();

    await rejectWith(true);

    expect(count('/api/git/shadows')).toBeGreaterThan(shadowsBefore);
    expect(diffCount()).toBeGreaterThan(diffsBefore);
    // No Fetch was involved.
    expect(paths().some((p) => p.startsWith('/api/git/fetch'))).toBe(false);
    expect(pickerIds()).not.toContain(SHADOW);
    expect(pickerIds()).not.toContain(ANCESTOR);
    expect(pickerIds()).toEqual([OTHER]);
    expect(q<HTMLSelectElement>('[data-shadow-picker]')!.value).toBe(OTHER);
    expect(q('[data-shadow-state="gone"]')).toBeNull();
    expect(clearedRef).toBe(1);
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: 'Shadow rejected, along with 1 ancestor' }));
  });

  it('[ac:ac-po-odrzuceniu-z-outcome-deleted-odrzu] the route re-rendering the screen without shadowRef (a replaced entry) before the git-shadows refetch resolves keeps the rejected shadows let go: no preview request for the rejected ancestor listed first, no "no longer exists" state, the remaining shadow selected', async () => {
    shadowList = [listed(ANCESTOR, ANCESTOR_TIP, { supersededBy: [SHADOW] }), listed(SHADOW, TIP), listed(OTHER, OTHER_TIP)];
    const rejectSet = [
      { id: SHADOW, tipSha: TIP },
      { id: ANCESTOR, tipSha: ANCESTOR_TIP },
    ];
    diffBody = shadowDiff({ rejectSet });
    let openList!: () => void;
    rejectAnswer = {
      status: 200,
      body: { rejected: [SHADOW, ANCESTOR], outcome: 'deleted' },
      onReject: () => {
        // The server has deleted both refs; the list refetch hangs, so the cached list is stale.
        goneIds = new Set([SHADOW, ANCESTOR]);
        shadowList = [listed(OTHER, OTHER_TIP)];
        diffBody = shadowDiff({ shadow: { id: OTHER, tipSha: OTHER_TIP }, rejectSet: [{ id: OTHER, tipSha: OTHER_TIP }] });
        shadowsGate = new Promise<void>((r) => {
          openList = r;
        });
      },
    };
    await mount({ shadowRef: SHADOW }, { routeClearsRef: true });
    const diffRefs = () =>
      paths()
        .filter((p) => p.startsWith('/api/shadow-diff'))
        .map((p) => new URL(p, 'http://x').searchParams.get('ref'));
    const diffsBefore = diffRefs().length;

    await rejectWith(true);

    expect(clearedRef).toBe(1);
    // The list refetch is still in flight: the picker still holds the stale list.
    expect(pickerIds()).toEqual([ANCESTOR, SHADOW, OTHER]);
    expect(q<HTMLSelectElement>('[data-shadow-picker]')!.value).toBe(OTHER);
    expect(diffRefs().slice(diffsBefore)).not.toContain(ANCESTOR);
    expect(q('[data-shadow-state="gone"]')).toBeNull();
    expect(host.textContent).not.toContain('no longer exists');

    await act(async () => openList());
    await flush();
    expect(pickerIds()).toEqual([OTHER]);
    expect(q<HTMLSelectElement>('[data-shadow-picker]')!.value).toBe(OTHER);
    expect(diffRefs()).not.toContain(ANCESTOR);
    expect(q('[data-shadow-state="gone"]')).toBeNull();
  });

  it('[entity:workspace-shadows] outcome "deleted" of a lone shadow toasts plain "Shadow rejected"; with no other shadow left the screen shows "No shadows to compare."', async () => {
    diffBody = shadowDiff({ rejectSet: [{ id: SHADOW, tipSha: TIP }] });
    rejectAnswer = {
      status: 200,
      body: { rejected: [SHADOW], outcome: 'deleted' },
      onReject: () => {
        shadowList = [];
      },
    };
    await mount();
    await rejectWith(true);
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: 'Shadow rejected' }));
    expect(host.textContent).toContain('No shadows to compare.');
  });

  it('[ac:ac-odrzucenie-z-outcome-local-only-pokaz] a rejection with outcome "local-only" shows a toast of variant "warning" — "Shadow removed locally only …" — and lets go of the shadow like "deleted"', async () => {
    shadowList = [listed(SHADOW, TIP), listed(OTHER, OTHER_TIP)];
    diffBody = shadowDiff({ rejectSet: [{ id: SHADOW, tipSha: TIP }] });
    rejectAnswer = {
      status: 200,
      body: { rejected: [SHADOW], outcome: 'local-only' },
      onReject: () => {
        shadowList = [listed(OTHER, OTHER_TIP)];
      },
    };
    await mount();
    await rejectWith(true);
    const toast = toasts.find((t) => t.message.startsWith('Shadow removed locally only'));
    expect(toast).toBeDefined();
    expect(toast!.variant).toBe('warning');
    expect(toast!.message).toBe(
      'Shadow removed locally only — this branch has no upstream, so it may come back after Fetch on a branch that has one',
    );
    expect(toasts.filter((t) => t.variant === 'success')).toEqual([]);
    expect(pickerIds()).toEqual([OTHER]);
    expect(clearedRef).toBe(1);
  });

  it('[entity:workspace-shadows] outcome "remote-only" warns that the local copy goes on the next Fetch, refetches git-shadows and shadow-diff, and keeps the shadow in the picker and the ref', async () => {
    diffBody = shadowDiff({ rejectSet: [{ id: SHADOW, tipSha: TIP }] });
    rejectAnswer = { status: 200, body: { rejected: [SHADOW], outcome: 'remote-only', message: 'cannot lock ref' } };
    await mount();
    const shadowsBefore = count('/api/git/shadows');
    const diffsBefore = diffCount();
    await rejectWith(true);
    expect(toasts.at(-1)).toEqual(
      expect.objectContaining({ variant: 'warning', message: 'Shadow removed from the remote; the local copy will be cleaned up on the next Fetch' }),
    );
    expect(count('/api/git/shadows')).toBeGreaterThan(shadowsBefore);
    expect(diffCount()).toBeGreaterThan(diffsBefore);
    expect(pickerIds()).toContain(SHADOW);
    expect(clearedRef).toBe(0);
  });

  it('[entity:workspace-shadows] while the rejection runs the screen is shadow-rejecting: spinner and picker locked until the answer', async () => {
    let open!: () => void;
    rejectGate = new Promise<void>((r) => {
      open = r;
    });
    diffBody = shadowDiff({ rejectSet: [{ id: SHADOW, tipSha: TIP }] });
    rejectAnswer = { status: 200, body: { rejected: [SHADOW], outcome: 'remote-only' } };
    await mount();
    await rejectWith(true);

    expect(q('[data-shadow-state="rejecting"]')?.textContent).toContain('Rejecting the shadow…');
    expect(q<HTMLSelectElement>('[data-shadow-picker]')!.disabled).toBe(true);

    await act(async () => open());
    await flush();
    expect(q('[data-shadow-state="rejecting"]')).toBeNull();
    expect(q<HTMLSelectElement>('[data-shadow-picker]')!.disabled).toBe(false);
  });

  it('[entity:workspace-shadows] refusals: REJECT_STALE → its warning and a refetched preview; REJECT_BUSY / REJECT_NO_BRANCH / REJECT_SUPERSEDED / SHADOW_NOT_FOUND / GIT_UNAVAILABLE / validation → a warning with the reason; REJECT_FAILED → an error with the answer\'s message', async () => {
    diffBody = shadowDiff({ rejectSet: [{ id: SHADOW, tipSha: TIP }] });
    await mount();

    rejectAnswer = { status: 409, body: { error: { code: 'REJECT_STALE', message: 'stale' } } };
    const before = diffCount();
    await rejectWith(true);
    expect(toasts.at(-1)).toEqual(
      expect.objectContaining({ variant: 'warning', message: 'The shadow changed since you reviewed it — run Fetch and review it again' }),
    );
    expect(diffCount()).toBeGreaterThan(before);

    for (const [code, status] of [
      ['REJECT_BUSY', 409],
      ['REJECT_NO_BRANCH', 409],
      ['REJECT_SUPERSEDED', 409],
      ['SHADOW_NOT_FOUND', 404],
      ['GIT_UNAVAILABLE', 400],
      ['VALIDATION', 400],
    ] as const) {
      rejectAnswer = { status, body: { error: { code, message: `refused: ${code}` } } };
      await rejectWith(true);
      expect(toasts.at(-1)).toEqual(expect.objectContaining({ variant: 'warning', message: `refused: ${code}` }));
    }

    rejectAnswer = { status: 500, body: { error: { code: 'REJECT_FAILED', message: 'push failed' } } };
    await rejectWith(true);
    expect(toasts.at(-1)!.variant).toBe('error');
    expect(toasts.at(-1)!.message).toContain('Shadow was not rejected. Local shadows were not changed.');
    expect(toasts.at(-1)!.message).toContain('push failed');
    // A refusal lets go of nothing.
    expect(clearedRef).toBe(0);
    expect(pickerIds()).toContain(SHADOW);
  });
});
