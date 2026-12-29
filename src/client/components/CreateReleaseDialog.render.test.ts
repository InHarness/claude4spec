// @vitest-environment happy-dom
/**
 * 2.1.14 (M28 bramki gita) — the client half of the release commit's outcome.
 * The create-release dialog reads `gitSync` from `POST /api/releases`:
 * - `status: 'error'` opens the `git-sync-recover` window — the release itself
 *   stays created (the dialog still navigates to it);
 * - `status: 'nothing-to-commit'` is a success with no signal in the UI at all:
 *   no toast and no recovery window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 2.1.139: the current project, so a run of a sibling project is told apart.
vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'app-spec' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CreateReleaseRequest, CreateReleaseResponse } from '../../shared/entities.js';
import type { WorkflowRunLockRow } from '../../shared/workflow-runs.js';
import type { GitErrorRecovery } from '../../shared/git.js';
import type { ModalRequest } from '../ui/events.js';

const nav = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => (opts: unknown) => {
    nav.calls.push(opts);
  },
}));
vi.mock('../hooks/useConfig.js', () => ({
  useConfig: () => ({ data: { agent: { disableDirectFilesystemAccess: false } } }),
}));
vi.mock('../chat/startSeededThread.js', () => ({ startSeededThread: () => {} }));
// 2.1.139: the agent panel the prompt's "Open workflow thread" opens.
const chat = vi.hoisted(() => ({ threadId: null as string | null, open: false }));
vi.mock('../state/chat.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../state/chat.js')>();
  return {
    ...actual,
    useChatStore: (sel: (s: unknown) => unknown) =>
      sel({
        setChatThreadId: (id: string) => {
          chat.threadId = id;
        },
        setChatOpen: (open: boolean) => {
          chat.open = open;
        },
      }),
  };
});

import { CreateReleaseDialog } from './CreateReleaseDialog.js';
import { GitSyncRecover } from '../ui/modals/GitSyncRecover.js';
import { UI_EVENTS } from '../ui/events.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let createResponse: CreateReleaseResponse;
let requests: Array<{ path: string; method: string }>;
/** 2.1.139: the bodies of `POST /api/releases`, in order. */
let createBodies: CreateReleaseRequest[];
/** 2.1.139: the answers of `GET /api/workflow-run-locks`, one per read (the last repeats). */
let lockAnswers: Array<WorkflowRunLockRow[] | 'error'>;
/** 2.1.139: the answers of `POST /api/releases` before `createResponse` (e.g. a 409). */
let createRefusals: Array<{ status: number; body: unknown }>;
let toasts: unknown[];
let modals: Array<ModalRequest<'git-sync-recover'>>;
let closed: number;
const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);
const onModal = (e: Event) => modals.push((e as CustomEvent).detail);

function releaseWith(
  gitSync: CreateReleaseResponse['gitSync'],
  gitPush: CreateReleaseResponse['gitPush'] = null,
): CreateReleaseResponse {
  return {
    id: 7,
    name: 'v2.1.14',
    description: 'Git gates',
    createdBy: 'user',
    createdAt: '2026-10-12T10:00:00.000Z',
    countBreakdown: { entities: {}, pages: 1, total: 1 },
    gitSync,
    gitPush,
  };
}

/** Renders the window a captured `git-sync-recover` request asks for, in place of the dialog. */
async function renderRecoverWindow(request: ModalRequest<'git-sync-recover'>) {
  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(GitSyncRecover, { request, onClose: () => {} }),
      ),
    );
  });
  await flush();
}

async function flush() {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function newQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

/** Mounts the dialog (in `qc`, a fresh client by default) and lets its reads settle. */
async function mountDialog(qc: QueryClient = newQueryClient()) {
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(CreateReleaseDialog, {
          onClose: () => {
            closed += 1;
          },
        }),
      ),
    );
  });
  await flush();
}

/** Fills name + description and submits the mounted dialog. */
async function fillAndSubmit() {
  typeInto(host.querySelector('input')!, 'v2.1.14');
  typeInto(host.querySelector('textarea')!, 'Git gates');
  await submitForm();
}

async function submitForm() {
  await act(async () => {
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await flush();
}

const submitLabel = () => host.querySelector('button[type="submit"]')?.textContent;
const lockReads = () => requests.filter((r) => r.path === '/api/workflow-run-locks' && r.method === 'GET').length;

/** Mounts the dialog, fills name + description and submits it. */
async function createRelease() {
  const qc = newQueryClient();
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(CreateReleaseDialog, {
          onClose: () => {
            closed += 1;
          },
        }),
      ),
    );
  });
  typeInto(host.querySelector('input')!, 'v2.1.14');
  typeInto(host.querySelector('textarea')!, 'Git gates');
  await act(async () => {
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await flush();
}

beforeEach(() => {
  nav.calls = [];
  requests = [];
  toasts = [];
  modals = [];
  closed = 0;
  chat.threadId = null;
  chat.open = false;
  createBodies = [];
  lockAnswers = [[]];
  createRefusals = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).replace(/^\/api\/projects\/[^/]+/, '/api');
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({ path, method });
      if (path === '/api/releases' && method === 'POST') {
        createBodies.push(JSON.parse(String(init?.body)) as CreateReleaseRequest);
        const refusal = createRefusals.shift();
        if (refusal) return new Response(JSON.stringify(refusal.body), { status: refusal.status });
        return new Response(JSON.stringify(createResponse), { status: 201 });
      }
      // 2.1.139: the run holding the repository's loop lock.
      if (path === '/api/workflow-run-locks' && method === 'GET') {
        const answer = lockAnswers.length > 1 ? lockAnswers.shift()! : lockAnswers[0]!;
        if (answer === 'error') {
          return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'lock read failed' } }), { status: 500 });
        }
        return new Response(JSON.stringify({ data: answer }), { status: 200 });
      }
      // 2.1.45: the dialog reads the shared unreleased counter, which first lists releases.
      if (path === '/api/releases' && method === 'GET') {
        return new Response(JSON.stringify({ releases: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }),
  );
  window.addEventListener(UI_EVENTS.TOAST, onToast);
  window.addEventListener(UI_EVENTS.MODAL, onModal);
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
});

describe('create-release dialog — gitSync outcome of commitOnRelease (M28 2.1.14)', () => {
  it('[ac:ac-gdy-git-add-niczego-nie-wniosl-commi] a nothing-to-commit outcome is a plain success with no UI signal — no toast and no recovery window', async () => {
    createResponse = releaseWith({ status: 'nothing-to-commit' });
    await createRelease();

    expect(requests).toContainEqual({ path: '/api/releases', method: 'POST' });
    // Success: the dialog closes and navigates to the new release, no error shown.
    expect(closed).toBe(1);
    expect(nav.calls).toEqual([{ to: '/releases/$name', params: { name: 'v2.1.14' } }]);
    // No signal of any kind.
    expect(toasts).toEqual([]);
    expect(modals).toEqual([]);
  });

  const nonError: Array<[string, CreateReleaseResponse['gitSync']]> = [
    ['committed', { status: 'committed', sha: 'abc1234', branch: 'main' }],
    ['nothing-to-commit', { status: 'nothing-to-commit' }],
    ['skipped', { status: 'skipped', message: 'pages are outside the repository' }],
    ['null', null],
  ];

  it.each(nonError)(
    '[ac:ac-wynik-gitsync-inny-niz-status-error-c] release page: a gitSync of %s on createRelease gives no toast and no window',
    async (_label, gitSync) => {
      createResponse = releaseWith(gitSync);
      await createRelease();

      expect(requests).toContainEqual({ path: '/api/releases', method: 'POST' });
      expect(closed).toBe(1);
      expect(nav.calls).toEqual([{ to: '/releases/$name', params: { name: 'v2.1.14' } }]);
      expect(toasts).toEqual([]);
      expect(modals).toEqual([]);
    },
  );

  it('[ac:ac-wynik-gitsync-inny-niz-status-error-c] release page: only status "error" reacts — it opens git-sync-recover, never a toast', async () => {
    createResponse = releaseWith({
      status: 'error',
      message: 'git commit failed',
      recovery: {
        operation: 'commit-on-release',
        reason: 'index.lock exists',
        gitStderr: 'fatal: Unable to create index.lock',
        intentPrompt: 'Resolve the git error.',
      },
    });
    await createRelease();

    expect(toasts).toEqual([]);
    expect(modals).toHaveLength(1);
    expect(modals[0]!.kind).toBe('git-sync-recover');
  });
});

/**
 * 2.1.55 (M17 m17ui001 „Naprawa po przyjęciu”, M28 u5vl07ch / fxcropku) — the
 * push that follows the release commit answers in `gitPush`, separate from
 * `gitSync`. The release page opens the same `git-sync-recover` window when
 * `gitPush.status === 'error'`, with the recovery of `gitPush`; every other
 * push result, `null` included, gives no signal.
 */
describe('create-release dialog — gitPush outcome of the push on release (2.1.55)', () => {
  const committed: CreateReleaseResponse['gitSync'] = { status: 'committed', sha: 'abc1234', branch: 'main' };
  const rejected: GitErrorRecovery = {
    operation: 'push',
    kind: 'non-fast-forward',
    reason: 'the remote rejected the push (non-fast-forward)',
    gitStderr: ' ! [rejected]        main -> main (fetch first)',
    intentPrompt: 'Bring the remote commits in, then push again.',
  };
  const plainFailure: GitErrorRecovery = {
    operation: 'push',
    reason: "fatal: 'origin' does not appear to be a git repository",
    gitStderr: "fatal: 'origin' does not appear to be a git repository",
    intentPrompt: 'Repair the push safely, then push again.',
  };

  it('[ac:ac-gdy-gitsync-status-error-operacje] a gitPush error after createRelease opens git-sync-recover (not a toast) with the recovery of gitPush — the release stays created; non-fast-forward offers [Sync] + [Dismiss]', async () => {
    createResponse = releaseWith(committed, {
      status: 'error',
      branch: 'main',
      message: 'push rejected',
      recovery: rejected,
    });
    await createRelease();

    // The release exists: the dialog closes and navigates to it.
    expect(closed).toBe(1);
    expect(nav.calls).toEqual([{ to: '/releases/$name', params: { name: 'v2.1.14' } }]);
    // A window, not a toast, carrying the push's own recovery.
    expect(toasts).toEqual([]);
    expect(modals).toHaveLength(1);
    expect(modals[0]!.kind).toBe('git-sync-recover');
    expect(modals[0]!.props.recovery).toEqual(rejected);

    await renderRecoverWindow(modals[0]!);
    expect(host.textContent).toContain('Release created — but git push hit a problem');
    expect(host.textContent).toContain(`Pushing to the remote failed: ${rejected.reason}`);
    expect(host.querySelector('[data-git-recover-sync]')?.textContent).toBe('Sync');
    expect(host.querySelector('[data-git-recover-dismiss]')?.textContent).toBe('Dismiss');
    expect(host.querySelector('[data-git-recover-agent]')).toBeNull();
  });

  it('[ac:ac-gdy-gitsync-status-error-operacje] a plain gitPush error (no kind) opens the window with [Fix it with Agent] + [Dismiss]', async () => {
    createResponse = releaseWith(committed, { status: 'error', branch: 'main', recovery: plainFailure });
    await createRelease();

    expect(toasts).toEqual([]);
    expect(modals).toHaveLength(1);
    expect(modals[0]!.props.recovery).toEqual(plainFailure);

    await renderRecoverWindow(modals[0]!);
    expect(host.querySelector('[data-git-recover-agent]')?.textContent).toBe('Fix it with Agent');
    expect(host.querySelector('[data-git-recover-dismiss]')?.textContent).toBe('Dismiss');
    expect(host.querySelector('[data-git-recover-sync]')).toBeNull();
  });

  const nonErrorPush: Array<[string, CreateReleaseResponse['gitPush']]> = [
    ['pushed', { status: 'pushed', branch: 'main' }],
    ['nothing-to-push', { status: 'nothing-to-push', branch: 'main' }],
    ['skipped', { status: 'skipped' }],
    ['null', null],
  ];

  it('[ac:ac-odpowiedz-createrelease-z-gitpush-sta] [ac:ac-gitpush-status-no-upstream-nie-otwier] a gitPush of no-upstream after a committed release opens no git-sync-recover window and gives no toast', async () => {
    createResponse = releaseWith(committed, { status: 'no-upstream', branch: 'main' });
    await createRelease();

    expect(closed).toBe(1);
    expect(nav.calls).toEqual([{ to: '/releases/$name', params: { name: 'v2.1.14' } }]);
    expect(toasts).toEqual([]);
    expect(modals).toEqual([]);
  });

  it.each(nonErrorPush)(
    '[section:fxcropku] a gitPush of %s after a committed release gives no toast and no window',
    async (_label, gitPush) => {
      createResponse = releaseWith(committed, gitPush);
      await createRelease();

      expect(closed).toBe(1);
      expect(nav.calls).toEqual([{ to: '/releases/$name', params: { name: 'v2.1.14' } }]);
      expect(toasts).toEqual([]);
      expect(modals).toEqual([]);
    },
  );
});

/**
 * M28 edge case: a failing git operation never changes the outcome of the
 * release — the server half (201/200 with `gitSync.status: 'error'`, a
 * message and `recovery`) is in `src/server/routes/releases.test.ts`; this is
 * the UI half: the release is created and the window, not a toast, offers
 * "Fix it with Agent".
 */
describe('create-release dialog — a failed git operation keeps the release (M28)', () => {
  it('[ac:ac-b-d-operacji-git-brak-gita-w-path-bra] a gitSync error on createRelease leaves the release created and opens git-sync-recover with Fix it with Agent instead of a toast', async () => {
    const gitMissing: GitErrorRecovery = {
      operation: 'commit-on-release',
      reason: 'spawn git ENOENT',
      gitStderr: '',
      intentPrompt: 'Install git or put it on PATH, then commit the release.',
    };
    createResponse = releaseWith({ status: 'error', message: 'spawn git ENOENT', recovery: gitMissing });
    await createRelease();

    // The release outcome is unchanged: created, the dialog navigates to it, no error in the form.
    expect(closed).toBe(1);
    expect(nav.calls).toEqual([{ to: '/releases/$name', params: { name: 'v2.1.14' } }]);
    expect(host.textContent).not.toContain('spawn git ENOENT');
    // The window, not a toast.
    expect(toasts).toEqual([]);
    expect(modals).toHaveLength(1);
    expect(modals[0]!.kind).toBe('git-sync-recover');
    expect(modals[0]!.props.recovery).toEqual(gitMissing);

    await renderRecoverWindow(modals[0]!);
    expect(host.textContent).toContain('Done — but git sync hit a problem');
    expect(host.querySelector('[data-git-recover-agent]')?.textContent).toBe('Fix it with Agent');
    expect(host.querySelector('[data-git-recover-dismiss]')?.textContent).toBe('Dismiss');
  });
});

/**
 * 2.1.139 (M17 m17ui001 „Okna” `release-create`, `1gm93tt7`) — the prompt for
 * the run holding the loop lock (2.2.43: also the queue head without a run
 * file, which has no `threadId` and so no thread link). The window reads `['workflow-run-locks']` afresh on every open; with
 * a row it shows which run is in progress and what the release absorbs, the
 * submit reads „Create release anyway” and sends `acknowledgedRunId`. A `409
 * RELEASE_WORKFLOW_RUNNING` gives no error bar: the window re-reads and prompts.
 */
describe('create-release dialog — the prompt for the run holding the loop lock (2.1.139, 2.2.43)', () => {
  const RUN_ID = 'rollout-2026-12-10';
  const ownRun: WorkflowRunLockRow = { runId: RUN_ID, workflowProject: 'brief-implementation', projectId: 'app-spec', threadId: 'wf-thread-1' };
  const siblingRun: WorkflowRunLockRow = { runId: RUN_ID, workflowProject: 'brief-implementation', projectId: 'code-app' };
  const SO_FAR = "This release will include the changes the run has made so far to this project's files, committed or not.";
  const AFTER = 'Changes the run makes after the release will go into the next release.';
  const prompt = () => host.querySelector('[data-testid="create-release-run-prompt"]');
  const title = () => host.querySelector('[data-testid="create-release-run-prompt-title"]')?.textContent;

  it('[ac:ac-okno-tworzenia-wydania-przy-przebiegu] a run holding the loop lock in the current project: the prompt names the run and its Workflow project, links its thread, says what the release absorbs; "Create release anyway" sends acknowledgedRunId', async () => {
    createResponse = releaseWith(null);
    lockAnswers = [[ownRun]];
    await mountDialog();

    expect(prompt()).not.toBeNull();
    expect(title()).toBe(`Workflow run ${RUN_ID} of brief-implementation is in progress`);
    expect(prompt()!.textContent).toContain(SO_FAR);
    expect(prompt()!.textContent).toContain(AFTER);
    expect(host.querySelector('[data-testid="create-release-run-thread"]')?.textContent).toBe('Open workflow thread');
    // No number of the run's files.
    expect(prompt()!.textContent).not.toMatch(/\d+ files?/);
    expect(submitLabel()).toBe('Create release anyway');

    await fillAndSubmit();
    expect(createBodies).toEqual([{ name: 'v2.1.14', description: 'Git gates', acknowledgedRunId: RUN_ID }]);
    expect(closed).toBe(1);
  });

  it('[ac:ac-okno-tworzenia-wydania-przy-przebiegu] "Open workflow thread" of a run of the current project closes the window and opens the run\'s thread in the agent panel', async () => {
    lockAnswers = [[ownRun]];
    await mountDialog();

    const link = host.querySelector<HTMLButtonElement>('[data-testid="create-release-run-thread"]')!;
    expect(link.tagName).toBe('BUTTON');
    await act(async () => {
      link.click();
    });
    expect(closed).toBe(1);
    expect(chat.threadId).toBe('wf-thread-1');
    expect(chat.open).toBe(true);
    expect(createBodies).toEqual([]);
  });

  it('[ac:ac-okno-tworzenia-wydania-przy-przebiegu] a run of a sibling project with a thread links its run page in that project', async () => {
    lockAnswers = [[{ ...siblingRun, threadId: 'wf-thread-2' }]];
    await mountDialog();

    const link = host.querySelector<HTMLAnchorElement>('[data-testid="create-release-run-thread"]')!;
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe(`/p/code-app/workflow-runs/${RUN_ID}`);
    expect(link.textContent).toBe('Open workflow thread');
  });

  it('[ac:ac-okno-tworzenia-wydania-przy-przebiegu] a run holding the loop lock in a sibling project of the repository: the prompt adds "in project {project}"; without threadId no thread link', async () => {
    lockAnswers = [[siblingRun]];
    await mountDialog();

    expect(title()).toBe(`Workflow run ${RUN_ID} of brief-implementation is in progress in project code-app`);
    expect(host.querySelector('[data-testid="create-release-run-thread"]')).toBeNull();
    expect(submitLabel()).toBe('Create release anyway');
  });

  it('[ac:ac-okno-tworzenia-wydania-przy-przebiegu] a run holding the loop lock that is the queue head without a run file: the prompt takes runId and Workflow project from the lock row, has no thread link; "Create release anyway" sends the head\'s acknowledgedRunId', async () => {
    const HEAD_ID = 'queued-head-2026-12-28';
    const head: WorkflowRunLockRow = { runId: HEAD_ID, workflowProject: 'release-train', projectId: 'app-spec' };
    createResponse = releaseWith(null);
    lockAnswers = [[head]];
    await mountDialog();

    expect(prompt()).not.toBeNull();
    expect(prompt()!.getAttribute('data-run-id')).toBe(HEAD_ID);
    expect(title()).toBe(`Workflow run ${HEAD_ID} of release-train is in progress`);
    expect(prompt()!.textContent).toContain(SO_FAR);
    expect(prompt()!.textContent).toContain(AFTER);
    expect(host.querySelector('[data-testid="create-release-run-thread"]')).toBeNull();
    expect(host.textContent).not.toContain('Open workflow thread');
    expect(submitLabel()).toBe('Create release anyway');

    await fillAndSubmit();
    expect(createBodies).toEqual([{ name: 'v2.1.14', description: 'Git gates', acknowledgedRunId: HEAD_ID }]);
    expect(closed).toBe(1);
  });

  it('[ac:ac-okno-tworzenia-wydania-bez-trwajacego] a free loop lock with only a waiting (deferred) queue entry: the lock read has no row, so no prompt; "Create" sends no acknowledgedRunId', async () => {
    // The queued entry waits for the project context and holds no lock: the
    // lock read answers with no row.
    createResponse = releaseWith(null);
    lockAnswers = [[]];
    await mountDialog();

    expect(lockReads()).toBe(1);
    expect(prompt()).toBeNull();
    expect(host.textContent).not.toContain('is in progress');
    expect(host.querySelector('[data-testid="create-release-run-thread"]')).toBeNull();
    expect(submitLabel()).toBe('Create');

    await fillAndSubmit();
    expect(createBodies).toEqual([{ name: 'v2.1.14', description: 'Git gates' }]);
    expect(closed).toBe(1);
  });

  it('[ac:ac-okno-tworzenia-wydania-bez-trwajacego] a free loop lock: no prompt, the submit reads "Create" and sends no acknowledgedRunId', async () => {
    createResponse = releaseWith(null);
    lockAnswers = [[]];
    await mountDialog();

    expect(lockReads()).toBe(1);
    expect(prompt()).toBeNull();
    expect(host.textContent).not.toContain('is in progress');
    expect(submitLabel()).toBe('Create');

    await fillAndSubmit();
    expect(createBodies).toEqual([{ name: 'v2.1.14', description: 'Git gates' }]);
    expect('acknowledgedRunId' in createBodies[0]!).toBe(false);
  });

  it('[ac:ac-okno-tworzenia-wydania-po-odpowiedzi] a 409 RELEASE_WORKFLOW_RUNNING gives no error bar: the window re-reads the run holding the loop lock and prompts with it; the next submit carries the consent', async () => {
    createResponse = releaseWith(null);
    // At open no run was running; by the submit one is.
    lockAnswers = [[], [ownRun]];
    createRefusals = [
      {
        status: 409,
        body: { error: { code: 'RELEASE_WORKFLOW_RUNNING', message: `Workflow run ${RUN_ID} is running` } },
      },
    ];
    await mountDialog();
    expect(prompt()).toBeNull();

    await fillAndSubmit();
    expect(createBodies).toEqual([{ name: 'v2.1.14', description: 'Git gates' }]);
    expect(lockReads()).toBe(2);
    // No error bar — the server's message is not shown; the prompt is.
    expect(host.textContent).not.toContain(`Workflow run ${RUN_ID} is running`);
    expect(closed).toBe(0);
    expect(title()).toBe(`Workflow run ${RUN_ID} of brief-implementation is in progress`);
    expect(submitLabel()).toBe('Create release anyway');

    await submitForm();
    expect(createBodies[1]).toEqual({ name: 'v2.1.14', description: 'Git gates', acknowledgedRunId: RUN_ID });
    expect(closed).toBe(1);
  });

  it('[section:m17ui001] the running run is read afresh on every open of the window, even with a cached answer', async () => {
    const qc = newQueryClient();
    lockAnswers = [[], [ownRun]];
    await mountDialog(qc);
    expect(lockReads()).toBe(1);
    expect(prompt()).toBeNull();

    act(() => root.unmount());
    root = createRoot(host);
    await mountDialog(qc);
    expect(lockReads()).toBe(2);
    expect(prompt()).not.toBeNull();
  });

  it('[section:m17ui001] a failed read of the running run does not block the window: no prompt, "Create" still creates', async () => {
    createResponse = releaseWith(null);
    lockAnswers = ['error'];
    await mountDialog();

    expect(prompt()).toBeNull();
    expect(submitLabel()).toBe('Create');
    await fillAndSubmit();
    expect(createBodies).toEqual([{ name: 'v2.1.14', description: 'Git gates' }]);
    expect(closed).toBe(1);
  });
});
