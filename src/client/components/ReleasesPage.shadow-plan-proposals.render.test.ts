// @vitest-environment happy-dom
/**
 * 2.1.106 (M56 L5 mom65nly, `bp1ykq66`) — the Run's plan proposals on the
 * Shadows tab of `/releases`: the read-only „Proposed plans” section under the
 * banners (no buttons before the acceptance), the `plan-proposals-apply`
 * window a successful acceptance opens — after `git-sync-recover` closes when
 * the same success opened that one — and the window's own requests and toasts:
 * „Create plan” → `create_plan` of the proposal's project, „Update plan” →
 * `update_plan` with `expectedHash` = `baseHash`, inactive for a `stale`
 * proposal, and the two refusals that change nothing.
 *
 * The screen, its hooks and the window are rendered; only the network
 * (`fetch`), the router's `Link`, the config, the entity registry and the
 * briefs list are stubbed. The shell's modal host is not mounted: the test
 * answers the windows through their modal requests, as the host would, and
 * renders the `plan-proposals-apply` window itself from the request's props.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../hooks/useConfig.js', () => ({
  useConfig: () => ({ data: { git: { enabled: true } } }),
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

import { ReleasesPage } from './ReleasesPage.js';
import { UI_EVENTS, type ModalRequest } from '../ui/events.js';
import { useGitOpsStore } from '../state/gitOps.js';
import { takeGitFlashToast } from '../lib/git-flash.js';
import { PlanProposalsApply } from '../ui/modals/PlanProposalsApply.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHADOW = 'run-1/spec';
const TIP = 'bbbbbbb2222222222222222222222222222222';
const HEAD = 'ccccccc3333333333333333333333333333333';
const BASE_HASH = 'a'.repeat(64);

const CREATE_PROPOSAL = {
  projectId: 'other-proj',
  kind: 'create' as const,
  title: 'Billing rollout',
  content: '# Billing rollout\n\nShip invoices first.\n',
  reason: 'The Run found no plan for billing',
};
const UPDATE_PROPOSAL = {
  projectId: 'app-spec',
  kind: 'update' as const,
  path: 'orders.md',
  title: 'Orders',
  content: '# Orders\n\nKeep the list endpoint.\nAdd paging.\n',
  reason: 'Paging is missing from the plan',
  baseContent: '# Orders\n\nKeep the list endpoint.\n',
  baseHash: BASE_HASH,
  stale: false,
};
const STALE_PROPOSAL = { ...UPDATE_PROPOSAL, path: 'stale.md', title: 'Stale', stale: true };

function shadowDiff(over: Record<string, unknown> = {}) {
  return {
    mode: 'merge',
    shadow: { id: SHADOW, tipSha: TIP },
    head: { sha: HEAD },
    base: { sha: 'aaaaaaa1111111111111111111111111111111' },
    masterAhead: 0,
    conflicts: [],
    mergePreview: true,
    outsideSpecFiles: [],
    touchesReleases: false,
    commits: [{ sha: TIP, subject: 'Spec run', body: '' }],
    entities: [{ type: 'endpoint', slug: 'get-orders', op: 'created', changes: [] }],
    pages: [],
    before: {},
    ...over,
  };
}

const RECOVERY = { operation: 'push', message: 'rejected', prompt: 'fix it' };
const release = (over: Record<string, unknown> = {}) => ({
  id: 7,
  name: 'v2',
  description: 'Accepted run 1',
  createdBy: 'user',
  createdAt: '2026-10-24 10:00:00.000',
  acceptedShadow: { id: SHADOW, tipSha: TIP },
  countBreakdown: { entities: {}, pages: 0, total: 0 },
  gitSync: { status: 'committed', sha: 'f'.repeat(40) },
  gitPush: { status: 'pushed' },
  ...over,
});

let diffBody: unknown;
let acceptAnswer: { status: number; body: unknown };
/** The answer of the plan writes (`POST …/plans`, `PUT …/artifacts/plan/…/content`). */
let planAnswer: { status: number; body: unknown };
let fetchMock: ReturnType<typeof vi.fn>;
let toasts: Array<{ variant: string; message: string }>;
let modals: ModalRequest[];
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);
const onModal = (e: Event) => modals.push((e as CustomEvent).detail);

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
      createElement(QueryClientProvider, { client: qc }, createElement(ReleasesPage, { tab: 'shadow', shadowRef: SHADOW })),
    );
  });
  await flush();
}

/** Renders the `plan-proposals-apply` window from its props, as `<ModalHost/>` would. */
async function renderApply(proposals: unknown[]) {
  const request = {
    kind: 'plan-proposals-apply',
    props: { proposals },
    onSubmit: () => {},
    onCancel: () => {},
  } as unknown as ModalRequest<'plan-proposals-apply'>;
  await act(async () => {
    root.render(createElement(PlanProposalsApply, { request, onClose: () => {} }));
  });
  await flush();
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const kinds = () => modals.map((m) => m.kind);
/** The plan writes the window sent: method, URL as sent (with its project prefix) and body. */
const planWrites = () =>
  fetchMock.mock.calls
    .filter(([url]) => /\/plans$|\/artifacts\/plan\//.test(String(url)))
    .map(([url, init]) => ({ method: (init as RequestInit).method, url: String(url), body: JSON.parse(String((init as RequestInit).body)) }));

async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flush();
}

/** Accept → the `shadow-accept` window answered with „Accept & release”. */
async function accept() {
  await click(q<HTMLButtonElement>('[data-shadow-accept]'));
  const request = modals.find((m) => m.kind === 'shadow-accept') as ModalRequest<'shadow-accept'>;
  expect(request).toBeDefined();
  await act(async () => {
    request.onSubmit({ name: 'v2', description: 'Accepted run 1' });
  });
  await flush();
}

beforeEach(() => {
  useGitOpsStore.setState({ ops: [] });
  takeGitFlashToast();
  diffBody = shadowDiff();
  acceptAnswer = { status: 201, body: release() };
  planAnswer = { status: 201, body: { data: { planPath: 'billing-rollout.md', hash: 'h', threads: ['t1'] } } };
  toasts = [];
  modals = [];
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const raw = String(url);
    if (/\/plans$|\/artifacts\/plan\//.test(raw)) return json(planAnswer.body, planAnswer.status);
    const path = raw.replace(/^\/api\/projects\/[^/]+/, '/api');
    if (path === '/api/shadow-accept' && init?.method === 'POST') return json(acceptAnswer.body, acceptAnswer.status);
    if (path === '/api/releases') return json({ releases: [] });
    if (path === '/api/git/status') {
      return json({ detected: true, rootPath: '/repo', remoteUrl: null, branch: 'main', isDirty: false, ahead: null, behind: null, lastFetchedAt: null });
    }
    if (path === '/api/git/shadows') {
      return json({ shadows: [{ id: SHADOW, tipSha: TIP, tipCommittedAt: '2026-10-23T10:00:00.000Z', tipSubject: 'Spec run' }] });
    }
    if (path.startsWith('/api/shadow-diff')) return json(diffBody);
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

describe('/releases Shadows tab — the Run\'s plan proposals before the acceptance (M56 mom65nly, 2.1.106)', () => {
  it('[ac:ac-sekcja-proposed-plans-przed-przyjecie] the "Proposed plans" section before the acceptance has no buttons: it lists each proposal (project, title, reason, "New plan" / "Updates {path}", the stale note) under the banners and expands into the content or the diff against baseContent', async () => {
    diffBody = shadowDiff({ outsideSpecFiles: ['src/a.ts'], planProposals: [CREATE_PROPOSAL, UPDATE_PROPOSAL, STALE_PROPOSAL] });
    await mount();

    const section = q('[data-shadow-plan-proposals]');
    expect(section).not.toBeNull();
    expect(section!.textContent).toContain('Proposed plans');
    // No button of any kind inside the section — no „Create plan” / „Update plan” before the acceptance.
    expect(section!.querySelectorAll('button')).toHaveLength(0);
    expect(section!.querySelectorAll('[role="button"]')).toHaveLength(0);
    expect(section!.textContent).not.toContain('Create plan');
    expect(section!.textContent).not.toContain('Update plan');

    // Under the banners.
    const banner = q('[data-shadow-banner="outside-spec"]')!;
    expect(banner.compareDocumentPosition(section!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const entries = Array.from(section!.querySelectorAll<HTMLElement>('[data-shadow-plan-proposal]'));
    expect(entries).toHaveLength(3);
    const [create, update, stale] = entries as [HTMLElement, HTMLElement, HTMLElement];
    expect(create.querySelector('[data-plan-proposal-project]')!.textContent).toBe('other-proj');
    expect(create.querySelector('[data-plan-proposal-title]')!.textContent).toBe('Billing rollout');
    expect(create.querySelector('[data-plan-proposal-reason]')!.textContent).toBe('The Run found no plan for billing');
    expect(create.querySelector('[data-plan-proposal-label]')!.textContent).toBe('New plan');
    expect(create.querySelector('[data-plan-proposal-stale]')).toBeNull();
    expect(update.querySelector('[data-plan-proposal-label]')!.textContent).toBe('Updates orders.md');
    expect(update.querySelector('[data-plan-proposal-stale]')).toBeNull();
    expect(stale.querySelector('[data-plan-proposal-stale]')!.textContent).toBe('Changed on master since the Run started');

    // Expanding: the plan's content for `create`, the line diff of content against baseContent for `update`.
    expect(create.querySelector('details')!.open).toBe(false);
    expect(create.querySelector('[data-plan-proposal-content]')!.textContent).toBe(CREATE_PROPOSAL.content);
    const diffText = update.querySelector('[data-plan-proposal-diff]')!.textContent!;
    expect(diffText).toContain('+Add paging.');
    expect(diffText).toContain('Keep the list endpoint.');
    expect(diffText).not.toContain('+Keep the list endpoint.');

    // Nothing was written by showing them.
    expect(planWrites()).toEqual([]);
  });

  it('[section:mom65nly] without planProposals there is no "Proposed plans" section', async () => {
    await mount();
    expect(q('[data-shadow-delta]')).not.toBeNull();
    expect(q('[data-shadow-plan-proposals]')).toBeNull();
  });
});

describe('/releases Shadows tab — the plan-proposals-apply window after the acceptance (M56 mom65nly, 2.1.106)', () => {
  it('[section:mom65nly] a successful acceptance with planProposals in the preview answer from before it opens plan-proposals-apply with those proposals, beside the success toast; a success without proposals opens none', async () => {
    diffBody = shadowDiff({ planProposals: [CREATE_PROPOSAL, UPDATE_PROPOSAL] });
    await mount();
    await accept();
    expect(toasts.some((t) => t.message === 'Shadow accepted as release v2')).toBe(true);
    const apply = modals.find((m) => m.kind === 'plan-proposals-apply') as ModalRequest<'plan-proposals-apply'> | undefined;
    expect(apply).toBeDefined();
    expect(apply!.props.proposals).toEqual([CREATE_PROPOSAL, UPDATE_PROPOSAL]);
    expect(kinds()).not.toContain('git-sync-recover');

    act(() => root.unmount());
    root = createRoot(host);
    qc.clear();
    modals = [];
    diffBody = shadowDiff();
    await mount();
    await accept();
    expect(kinds()).toEqual(['shadow-accept']);
  });

  it('[ac:ac-przy-sukcesie-przyjecia-z-bledem-push] a successful acceptance whose push failed opens git-sync-recover first; plan-proposals-apply opens only after it is closed', async () => {
    diffBody = shadowDiff({ planProposals: [CREATE_PROPOSAL] });
    acceptAnswer = { status: 201, body: release({ gitPush: { status: 'error', recovery: RECOVERY } }) };
    await mount();
    await accept();

    expect(kinds()).toEqual(['shadow-accept', 'git-sync-recover']);
    const recover = modals[1] as ModalRequest<'git-sync-recover'>;
    expect(recover.props.recovery).toEqual(RECOVERY);
    // While the repair window is open, the apply window is not.
    await flush();
    expect(kinds()).not.toContain('plan-proposals-apply');

    // The repair window closes (a void window settles as a cancel).
    await act(async () => {
      recover.onCancel();
    });
    await flush();
    expect(kinds()).toEqual(['shadow-accept', 'git-sync-recover', 'plan-proposals-apply']);
    expect((modals[2] as ModalRequest<'plan-proposals-apply'>).props.proposals).toEqual([CREATE_PROPOSAL]);
  });

  it('[section:mom65nly] a refused acceptance opens no plan-proposals-apply window', async () => {
    diffBody = shadowDiff({ planProposals: [CREATE_PROPOSAL] });
    acceptAnswer = { status: 409, body: { error: { code: 'ACCEPT_STALE', message: 'The shadow moved' } } };
    await mount();
    await accept();
    expect(kinds()).not.toContain('plan-proposals-apply');
  });
});

describe('the plan-proposals-apply window — bringing one proposal in (M56 bp1ykq66, 2.1.106)', () => {
  it('[ac:ac-przycisk-create-plan-wysyla-title-i-c] "Create plan" sends the proposal\'s title and content to create_plan of the proposal\'s project (POST /api/projects/{projectId}/plans) and toasts "Plan {title} created in {project}"', async () => {
    await renderApply([CREATE_PROPOSAL, UPDATE_PROPOSAL]);
    const row = q('[data-plan-proposal-apply="0"]')!;
    expect(row.querySelector('[data-plan-proposal-project]')!.textContent).toBe('other-proj');
    expect(row.querySelector('[data-plan-proposal-title]')!.textContent).toBe('Billing rollout');
    expect(row.querySelector('[data-plan-proposal-reason]')!.textContent).toBe('The Run found no plan for billing');
    const button = row.querySelector<HTMLButtonElement>('[data-plan-proposal-action="create"]')!;
    expect(button.textContent).toBe('Create plan');

    await click(button);
    expect(planWrites()).toEqual([
      {
        method: 'POST',
        url: '/api/projects/other-proj/plans',
        body: { title: 'Billing rollout', content: CREATE_PROPOSAL.content },
      },
    ]);
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: 'Plan Billing rollout created in other-proj' }));
    // One proposal at a time: the other one was not sent.
    expect(planWrites()).toHaveLength(1);
    // Brought in once — its button no longer sends.
    await click(row.querySelector<HTMLButtonElement>('[data-plan-proposal-action="create"]'));
    expect(planWrites()).toHaveLength(1);
  });

  it('[ac:ac-przycisk-update-plan-wysyla-expectedh] "Update plan" sends the proposal\'s content with expectedHash equal to its baseHash to update_plan of the proposal\'s project (PUT /api/projects/{projectId}/artifacts/plan/{path}/content) and toasts "Plan {path} updated in {project}"', async () => {
    planAnswer = { status: 200, body: { data: { path: 'orders.md', frontmatter: {}, hash: 'b'.repeat(64) } } };
    await renderApply([UPDATE_PROPOSAL]);
    const button = q<HTMLButtonElement>('[data-plan-proposal-action="update"]')!;
    expect(button.textContent).toBe('Update plan');
    expect(button.disabled).toBe(false);

    await click(button);
    expect(planWrites()).toEqual([
      {
        method: 'PUT',
        url: '/api/projects/app-spec/artifacts/plan/orders.md/content',
        body: { content: UPDATE_PROPOSAL.content, expectedHash: BASE_HASH },
      },
    ]);
    expect(planWrites()[0]!.body.expectedHash).toBe(UPDATE_PROPOSAL.baseHash);
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: 'Plan orders.md updated in app-spec' }));
  });

  it('[ac:ac-przycisk-update-plan-przy-propozycji] "Update plan" of a stale proposal is inactive, with the hint "Changed on master since the Run started", and sends nothing', async () => {
    await renderApply([STALE_PROPOSAL, UPDATE_PROPOSAL]);
    const staleRow = q('[data-plan-proposal-apply="0"]')!;
    const staleButton = staleRow.querySelector<HTMLButtonElement>('[data-plan-proposal-action="update"]')!;
    expect(staleButton.disabled).toBe(true);
    expect(staleRow.querySelector('[data-plan-proposal-hint]')!.getAttribute('title')).toBe('Changed on master since the Run started');
    await click(staleButton);
    expect(planWrites()).toEqual([]);

    // A proposal that is not stale keeps its „Update plan” active and without the hint.
    const freshRow = q('[data-plan-proposal-apply="1"]')!;
    expect(freshRow.querySelector<HTMLButtonElement>('[data-plan-proposal-action="update"]')!.disabled).toBe(false);
    expect(freshRow.querySelector('[data-plan-proposal-hint]')).toBeNull();
  });

  it('[ac:ac-odmowa-plan-already-exists-przy-creat] the refusal PLAN_ALREADY_EXISTS on "Create plan" shows the warning "A plan with this title already exists in {project} — nothing was created"', async () => {
    planAnswer = { status: 409, body: { error: { code: 'PLAN_ALREADY_EXISTS', message: 'Plan billing-rollout.md already exists' } } };
    await renderApply([CREATE_PROPOSAL]);
    await click(q<HTMLButtonElement>('[data-plan-proposal-action="create"]'));
    expect(planWrites()).toHaveLength(1);
    expect(toasts).toEqual([
      { variant: 'warning', message: 'A plan with this title already exists in other-proj — nothing was created' },
    ]);
    // Nothing changed: the proposal is not marked as brought in.
    expect(q('[data-plan-proposal-apply="0"]')!.getAttribute('data-plan-proposal-state')).toBe('idle');
  });

  it('[ac:ac-odmowa-plan-conflict-przy-update-plan] the refusal PLAN_CONFLICT on "Update plan" shows the warning "The plan changed since the Run started — nothing was updated"', async () => {
    planAnswer = {
      status: 409,
      body: { error: { code: 'PLAN_CONFLICT', message: 'hash mismatch' }, currentHash: 'c'.repeat(64), currentContent: '# Orders\n' },
    };
    await renderApply([UPDATE_PROPOSAL]);
    await click(q<HTMLButtonElement>('[data-plan-proposal-action="update"]'));
    expect(planWrites()).toHaveLength(1);
    expect(toasts).toEqual([{ variant: 'warning', message: 'The plan changed since the Run started — nothing was updated' }]);
    expect(q('[data-plan-proposal-apply="0"]')!.getAttribute('data-plan-proposal-state')).toBe('idle');
  });
});
