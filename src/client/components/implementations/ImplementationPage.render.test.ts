// @vitest-environment happy-dom
/**
 * 2.1.103 (M65 — Brief Implementation, L5 `4e4yjrq8`, ui-view
 * `implementation-page`) — the implementation page at `/implementations/:id`,
 * rendered in a real TanStack router (memory history) over a fetch stub of the
 * module's router: `GET /api/projects/code-app/implementations/:id` answers the
 * fixture detail, and `POST /api/projects/code-app/implementations` records the
 * body and answers `202` (or the refusal the test sets).
 *
 * The shell's windows and toasts are the facade's window events: a test answers
 * the `implementation-answer` window through its `onSubmit`, and reads a toast
 * from `c4s:toast`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'code-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { ImplementationPage, implementationCommitRange } from './ImplementationPage.js';
import { ImplementationAnswer } from './ImplementationAnswer.js';
import { UI_EVENTS, type ModalRequest, type ToastRequest } from '../../ui/events.js';
import type { ImplementationDetail, ImplementationDetailUnit } from '../../../shared/implementations.js';
import { IMPLEMENTATIONS_ROOT_ID } from '../../lib/implementations-api.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = '2-1-102-to-2-1-103';
const BASE = 'a'.repeat(40);
const SHA_U1 = 'b1'.repeat(20);
const SHA_U2 = 'c2'.repeat(20);

function unit(id: string, over: Partial<ImplementationDetailUnit> = {}): ImplementationDetailUnit {
  return {
    id,
    title: `Unit ${id}`,
    goal: `Goal of ${id}`,
    dependsOn: [],
    read: [],
    portions: [],
    status: 'pending',
    round: 0,
    baseSha: null,
    findings: [],
    deviations: [],
    commitSha: null,
    ...over,
  };
}

function detail(over: Partial<ImplementationDetail> = {}): ImplementationDetail {
  return {
    $schemaVersion: 1,
    id: ID,
    brief: { projectId: 'app-spec', path: `${ID}.md`, fromRelease: '2.1.102', toRelease: '2.1.103' },
    createdAt: '2026-11-25T10:00:00Z',
    createdBy: 'user',
    baseSha: BASE,
    settings: { gates: 'unit', review: true, maxRounds: 3 },
    done: false,
    waves: [
      {
        id: 'w1',
        title: 'Data',
        units: [
          unit('u1', {
            status: 'committed',
            round: 1,
            commitSha: SHA_U1,
            portions: [{ id: 'p1', scope: 'L1 tables', status: 'done' }],
            deviations: [{ projectId: 'app-spec', kind: 'missing', patchPath: 'dev-u1.md' }],
          }),
        ],
      },
      {
        id: 'w2',
        title: 'UI',
        units: [
          unit('u2', {
            status: 'verifying',
            round: 2,
            findings: [{ from: 'verifier', file: 'src/a.ts', line: 12, text: 'The empty state is missing.' }],
          }),
        ],
      },
    ],
    waiting: null,
    decisions: [],
    state: 'interrupted',
    ...over,
  };
}

let host: HTMLDivElement;
let root: Root;
let current: ImplementationDetail;
let posts: unknown[];
let postAnswer: { status: number; body: unknown };
let toasts: ToastRequest[];
let modals: ModalRequest[];
let modalAnswer: { answer: string } | null;
let qc: QueryClient;

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

const onToast = (e: Event) => toasts.push((e as CustomEvent<ToastRequest>).detail);
const onModal = (e: Event) => {
  const req = (e as CustomEvent<ModalRequest>).detail;
  modals.push(req);
  if (modalAnswer) req.onSubmit(modalAnswer as never);
  else req.onCancel();
};

beforeEach(() => {
  current = detail();
  posts = [];
  postAnswer = { status: 202, body: { data: { id: ID, state: 'running' } } };
  toasts = [];
  modals = [];
  modalAnswer = null;
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  window.addEventListener(UI_EVENTS.MODAL, onModal);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname === `/api/projects/code-app/implementations/${ID}`) return json(200, { data: current });
      if (u.pathname === '/api/projects/code-app/implementations' && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return json(postAnswer.status, postAnswer.body);
      }
      if (u.pathname.startsWith('/api/projects/code-app/implementations/')) {
        return json(404, { error: { code: 'IMPLEMENTATION_NOT_FOUND', message: 'not found' } });
      }
      return json(200, {});
    }),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener(UI_EVENTS.TOAST, onToast);
  window.removeEventListener(UI_EVENTS.MODAL, onModal);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function renderPage(id = ID): Promise<void> {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: '/implementations/$id',
    component: () => createElement(ImplementationPage, { id }),
  });
  const list = createRoute({
    getParentRoute: () => rootRoute,
    path: '/implementations',
    component: () => createElement('div', { 'data-list-page': true }),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, list]),
    history: createMemoryHistory({ initialEntries: [`/implementations/${id}`] }),
  });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router } as never)));
  });
  await flush();
}

const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;
const pageState = () => q('[data-implementation-page-state]')?.getAttribute('data-implementation-page-state');
const button = (scope: ParentNode | null, label: string) =>
  [...(scope?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

async function click(el: HTMLElement | undefined | null): Promise<void> {
  expect(el, 'the clicked element exists').toBeTruthy();
  await act(async () => {
    el!.click();
  });
  await flush();
}

describe('Implementation page (M65 implementation-page, 2.1.103)', () => {
  it('[entity:implementation-page] the fixed layout waves → units → statuses; at a unit its round, portions, open findings, deviations linking the patch, and the commit SHA', async () => {
    await renderPage();
    expect(q('[data-implementation-title]')!.textContent).toBe(ID);
    expect(q('[data-implementation-brief]')!.textContent).toContain(`${ID}.md`);
    expect(q('[data-implementation-brief]')!.textContent).toContain('app-spec');

    const waves = [...host.querySelectorAll('[data-implementation-wave]')].map((w) => w.getAttribute('data-implementation-wave'));
    expect(waves).toEqual(['w1', 'w2']);
    const u1 = q('[data-implementation-unit="u1"]')!;
    expect(q('[data-implementation-wave="w1"]')!.contains(u1)).toBe(true);
    expect(u1.querySelector('[data-unit-status]')!.getAttribute('data-unit-status')).toBe('committed');
    expect(u1.querySelector('[data-unit-round]')!.textContent).toBe('round 1');
    expect(u1.querySelector('[data-unit-portion="p1"]')!.textContent).toContain('L1 tables');
    expect(u1.querySelector('[data-unit-commit]')!.getAttribute('data-unit-commit')).toBe(SHA_U1);
    expect(u1.querySelector('[data-unit-commit]')!.textContent).toBe(SHA_U1.slice(0, 7));
    const patch = u1.querySelector('[data-unit-deviation-patch="dev-u1.md"]') as HTMLAnchorElement;
    expect(patch.getAttribute('href')).toBe('/p/app-spec/patches/dev-u1.md');
    expect(u1.querySelector('[data-unit-deviation]')!.getAttribute('data-unit-deviation')).toBe('missing');

    const u2 = q('[data-implementation-unit="u2"]')!;
    expect(u2.querySelector('[data-unit-status]')!.getAttribute('data-unit-status')).toBe('verifying');
    expect(u2.querySelector('[data-unit-round]')!.textContent).toBe('round 2');
    expect(u2.querySelector('[data-unit-finding="verifier"]')!.textContent).toContain('src/a.ts:12');
    expect(u2.querySelector('[data-unit-finding="verifier"]')!.textContent).toContain('The empty state is missing.');
    expect(u2.querySelector('[data-unit-commit]')).toBeNull();

    // the decision log stands above the tree
    expect(q('[data-implementation-decisions]')).not.toBeNull();
  });

  it('[section:4e4yjrq8] the detail is keyed by the implementations root and the file\'s path in it, not by the bare id', async () => {
    await renderPage();
    expect(qc.getQueryCache().getAll().map((x) => x.queryKey)).toEqual([['implementation', IMPLEMENTATIONS_ROOT_ID, `${ID}.json`]]);
  });

  it('[entity:implementation-page] state `interrupted`: "Resume" sends `{ id }` and the decision log lists the answers', async () => {
    current = detail({
      state: 'interrupted',
      decisions: [
        {
          at: { wave: 'w1', unit: 'u1' },
          reason: 'gate',
          question: 'Unit u1 is committed. Go on?',
          answer: 'Go on',
          answeredAt: '2026-11-25T10:05:00Z',
          answeredBy: 'user',
        },
      ],
    });
    await renderPage();
    expect(pageState()).toBe('interrupted');
    const decision = q('[data-implementation-decision="gate"]')!;
    expect(decision.textContent).toContain('Unit u1 is committed. Go on?');
    expect(decision.textContent).toContain('Go on');
    expect(decision.textContent).toContain('user');

    const resume = button(q('[data-implementation-resume]'), 'Resume')!;
    expect(resume.disabled).toBe(false);
    await click(resume);
    expect(posts).toEqual([{ id: ID }]);
    expect(toasts).toEqual([]);
  });

  it('[entity:implementation-page] state `running`: the statuses refresh while it runs and the start buttons are inactive', async () => {
    current = detail({ state: 'running' });
    await renderPage();
    expect(pageState()).toBe('running');
    const resume = button(q('[data-implementation-running]'), 'Resume')!;
    expect(resume.disabled).toBe(true);
    await click(resume);
    expect(posts).toEqual([]);
    expect(q('[data-implementation-answer]')).toBeNull();
  });

  it('[entity:implementation-page] state `waiting`: the reason, the question and the answer field (window `implementation-answer` with `{ id, reason, question }`); sending it resumes with `{ id, answer }`', async () => {
    current = detail({
      state: 'waiting',
      waiting: { at: { wave: 'w1', unit: 'u1' }, since: '2026-11-25T10:04:00Z', reason: 'gate', question: 'Unit u1 is committed. Go on?' },
    });
    await renderPage();
    expect(pageState()).toBe('waiting');
    expect(q('[data-implementation-waiting]')!.getAttribute('data-implementation-waiting')).toBe('gate');
    expect(q('[data-implementation-waiting-reason]')!.textContent).toContain('Gate');
    expect(q('[data-implementation-waiting-question]')!.textContent).toBe('Unit u1 is committed. Go on?');

    // cancelled window: nothing is sent
    await click(button(q('[data-implementation-answer]'), 'Answer…'));
    expect(modals.map((m) => [m.kind, m.props])).toEqual([
      ['implementation-answer', { id: ID, reason: 'gate', question: 'Unit u1 is committed. Go on?' }],
    ]);
    expect(posts).toEqual([]);

    modalAnswer = { answer: 'Go on with u2' };
    await click(button(q('[data-implementation-answer]'), 'Answer…'));
    expect(posts).toEqual([{ id: ID, answer: 'Go on with u2' }]);
  });

  it('[entity:implementation-page] state `done`: the commit range of the implementation', async () => {
    current = detail({
      state: 'done',
      done: true,
      waves: [
        { id: 'w1', title: 'Data', units: [unit('u1', { status: 'committed', commitSha: SHA_U1 })] },
        { id: 'w2', title: 'UI', units: [unit('u2', { status: 'committed', commitSha: SHA_U2 })] },
      ],
    });
    await renderPage();
    expect(pageState()).toBe('done');
    expect(q('[data-implementation-commit-range]')!.textContent).toBe(`${BASE.slice(0, 7)}..${SHA_U2.slice(0, 7)}`);
    expect(implementationCommitRange(current)).toEqual({ from: BASE, to: SHA_U2 });
    expect(button(host, 'Resume')).toBeUndefined();
  });

  it('[section:4e4yjrq8] a refused start is a toast with the route\'s English message', async () => {
    current = detail({ state: 'interrupted' });
    postAnswer = {
      status: 409,
      body: { error: { code: 'WORKTREE_NOT_CLEAN', message: 'the working tree of the code repository is not clean' } },
    };
    await renderPage();
    await click(button(q('[data-implementation-resume]'), 'Resume'));
    expect(posts).toEqual([{ id: ID }]);
    expect(toasts).toEqual([
      expect.objectContaining({ variant: 'error', message: 'the working tree of the code repository is not clean' }),
    ]);
  });
});

describe('implementation-answer window (M65 4e4yjrq8 „Okna”)', () => {
  it('[section:4e4yjrq8] shows the reason and the question; "Send answer" is inactive until an answer is typed, then closes with it', async () => {
    const closed: unknown[] = [];
    const request = {
      kind: 'implementation-answer',
      props: { id: ID, reason: 'max-rounds', question: 'u2 reached 3 rounds. What now?' },
      onSubmit: () => {},
      onCancel: () => {},
    } as ModalRequest<'implementation-answer'>;
    await act(async () => {
      root.render(createElement(ImplementationAnswer, { request, onClose: (r: unknown) => closed.push(r) }));
    });
    expect(host.textContent).toContain(ID);
    expect(q('[data-implementation-answer-reason]')!.getAttribute('data-implementation-answer-reason')).toBe('max-rounds');
    expect(q('[data-implementation-answer-question]')!.textContent).toBe('u2 reached 3 rounds. What now?');
    const submit = q('[data-implementation-answer-submit]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    const field = q('[data-implementation-answer-field]') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '  Raise the limit  ');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(submit.disabled).toBe(false);
    await act(async () => {
      submit.click();
    });
    expect(closed).toEqual([{ answer: 'Raise the limit' }]);
  });
});
