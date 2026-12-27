// @vitest-environment happy-dom
/**
 * 2.1.158 (M28 8i5qf0xx, ui-view `workspace-git`) — the GIT page of the
 * workspace's repository on the WORKSPACE route `/workspace/git`: the
 * repository state, the actions Fetch / `Sync ↓N` / `Push ↑N` with their
 * toasts, the `busy` hint and the `git-sync-recover` window on a push error,
 * History (at most 50 commits), the states `git-no-repo` and
 * `git-history-empty`; every call goes to the unprefixed `/api/git/*`.
 *
 * The page and its hooks are rendered; only the network (`fetch`), the modal
 * facade and the project reload are stubbed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const reload = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../lib/project-reload.js', () => ({
  reloadProjectRoute: () => {
    reload.calls += 1;
  },
}));
const modals = vi.hoisted(() => ({ calls: [] as Array<{ kind: string; props: unknown }> }));
vi.mock('../../ui/events.js', async () => {
  const actual = await vi.importActual<typeof import('../../ui/events.js')>('../../ui/events.js');
  return {
    ...actual,
    openModal: (kind: string, props: unknown) => {
      modals.calls.push({ kind, props });
      return Promise.resolve(null);
    },
  };
});

import { GIT_HISTORY_EMPTY_MESSAGE, GIT_NO_REPO_MESSAGE, WorkspaceGitPage } from './WorkspaceGitPage.js';
import { workspaceRouteInvalidationsFor } from '../../hooks/useWorkspaceEventRooms.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REPO = '/work';

let status: Record<string, unknown>;
let commits: Array<{ sha: string; authorName: string; authoredAt: string; subject: string }>;
let answers: Record<string, unknown>;
let requests: Array<{ url: string; method: string }>;
let toasts: Array<{ variant: string; message: string }>;
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;

function json(body: unknown, statusCode = 200) {
  return new Response(JSON.stringify(body), { status: statusCode, headers: { 'Content-Type': 'application/json' } });
}

const commit = (i: number) => ({
  sha: `${String(i).padStart(4, '0')}abcdef0123456789abcdef0123456789abcd`,
  authorName: `Author ${i}`,
  authoredAt: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
  subject: `Commit subject ${i}`,
});

const onToast = (e: Event) => toasts.push((e as CustomEvent<{ variant: string; message: string }>).detail);

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount() {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(WorkspaceGitPage)));
  });
  await flush();
}

const action = (name: string) => host.querySelector<HTMLButtonElement>(`[data-git-action="${name}"]`);
const count = (url: string) => requests.filter((r) => r.url === url).length;

async function click(name: string) {
  await act(async () => {
    action(name)!.click();
  });
  await flush();
}

beforeEach(() => {
  status = {
    detected: true,
    rootPath: REPO,
    remoteUrl: 'git@example.com:team/work.git',
    branch: 'main',
    isDirty: true,
    ahead: 2,
    behind: 3,
    lastFetchedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  };
  commits = [commit(0), commit(1)];
  answers = {};
  requests = [];
  toasts = [];
  reload.calls = 0;
  modals.calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url: String(url), method: init?.method ?? 'GET' });
      if (url === '/api/git/status') return json(status);
      if (url === '/api/git/log') return json({ commits });
      if (url in answers) return json(answers[url]);
      return json({});
    }),
  );
  window.addEventListener('c4s:toast', onToast);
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
  vi.unstubAllGlobals();
});

describe('/workspace/git — the GIT page (ui-view workspace-git, 2.1.158)', () => {
  it('[ac:ac-workspace-git-otwiera-sie-poza-prefik] [entity:workspace-git] /workspace/git is a workspace route, mounted outside the project prefix', () => {
    const router = readFileSync(join(process.cwd(), 'src/client/router.tsx'), 'utf8');
    expect(router).toMatch(/path: '\/workspace\/git',\s+component: WorkspaceGitRoute,\s+staticData: \{ routeKind: 'workspace' \}/);
    expect(router).toMatch(/workspaceShadowsRoute,\s+workspaceGitRoute,/);
  });

  it('[entity:workspace-git] reads the unprefixed /api/git/status and /api/git/log and shows the repository state', async () => {
    await mount();
    expect(count('/api/git/status')).toBeGreaterThan(0);
    expect(count('/api/git/log')).toBeGreaterThan(0);
    expect(requests.every((r) => !r.url.startsWith('/api/projects/'))).toBe(true);
    expect(host.querySelector('[data-git-branch]')?.textContent).toBe('main');
    expect(host.querySelector('[data-git-dirty]')?.textContent).toBe('Uncommitted changes');
    expect(host.querySelector('[data-git-remote]')?.textContent).toBe('git@example.com:team/work.git');
    expect(host.querySelector('[data-git-root]')?.textContent).toBe(REPO);
    expect(host.querySelector('[data-git-ahead-behind]')?.textContent).toContain('↑2');
    expect(host.querySelector('[data-git-ahead-behind]')?.textContent).toContain('↓3');
    expect(host.querySelector('[data-git-last-fetched]')?.textContent).toBe('Last fetched 5m ago');
  });

  it('[entity:workspace-git] detached HEAD, Clean, no remote and no fetch yet', async () => {
    status = { ...status, branch: null, isDirty: false, remoteUrl: null, ahead: null, behind: null, lastFetchedAt: null };
    await mount();
    expect(host.querySelector('[data-git-branch]')?.textContent).toBe('detached HEAD');
    expect(host.querySelector('[data-git-dirty]')?.textContent).toBe('Clean');
    expect(host.querySelector('[data-git-remote]')?.textContent).toBe('No remote configured');
    expect(host.querySelector('[data-git-last-fetched]')).toBeNull();
  });

  it('[ac:ac-workspace-git-w-workspace-ie-bez-repo] without a repository the page shows git-no-repo — no state, actions or history', async () => {
    status = { detected: false, rootPath: null, remoteUrl: null, branch: null, isDirty: false, ahead: null, behind: null, lastFetchedAt: null };
    await mount();
    expect(host.querySelector('[data-git-state="git-no-repo"]')?.textContent).toBe(GIT_NO_REPO_MESSAGE);
    expect(host.querySelector('[data-git-repo-state]')).toBeNull();
    expect(host.querySelector('[data-git-actions]')).toBeNull();
    expect(host.querySelector('[data-git-history]')).toBeNull();
    expect(count('/api/git/log')).toBe(0);
  });

  it('[ac:ac-strona-git-pokazuje-akcje-fetch-gdy-b] [ac:ac-strona-git-pokazuje-akcje-sync-n-przy] [ac:ac-strona-git-pokazuje-akcje-push-n-przy] Fetch with an upstream, Sync ↓N at behind > 0, Push ↑N at ahead > 0', async () => {
    await mount();
    expect(action('fetch')?.textContent).toBe('Fetch');
    expect(action('sync')?.textContent).toBe('Sync ↓3');
    expect(action('push')?.textContent).toBe('Push ↑2');
  });

  it('[entity:workspace-git] no Sync at behind 0, no Push at ahead 0', async () => {
    status = { ...status, ahead: 0, behind: 0 };
    await mount();
    expect(action('fetch')).not.toBeNull();
    expect(action('sync')).toBeNull();
    expect(action('push')).toBeNull();
  });

  it('[ac:ac-strona-git-nie-pokazuje-akcji-push-n] a branch without an upstream shows neither Push ↑N nor Fetch', async () => {
    status = { ...status, ahead: null, behind: null };
    await mount();
    expect(action('push')).toBeNull();
    expect(action('fetch')).toBeNull();
  });

  it('[ac:ac-sekcja-history-strony-git-pokazuje-na] History shows at most 50 commits', async () => {
    commits = Array.from({ length: 60 }, (_, i) => commit(i));
    await mount();
    expect(host.querySelectorAll('[data-git-commit]').length).toBe(50);
  });

  it('[ac:ac-pozycja-history-pokazuje-krotki-sha-c] [ac:ac-pozycja-history-pokazuje-temat-commit] [ac:ac-pozycja-history-pokazuje-autora-commi] [ac:ac-pozycja-history-pokazuje-czas-commita] a History entry shows the short sha, the subject, the author and the relative time', async () => {
    await mount();
    const first = host.querySelector('[data-git-commit]')!;
    expect(first.querySelector('[data-git-commit-sha]')?.textContent).toBe(commits[0]!.sha.slice(0, 7));
    expect(first.querySelector('[data-git-commit-subject]')?.textContent).toBe('Commit subject 0');
    expect(first.querySelector('[data-git-commit-author]')?.textContent).toBe('Author 0');
    expect(first.querySelector('[data-git-commit-time]')?.textContent).toBe('1h ago');
  });

  it('[entity:workspace-git] an unborn branch shows git-history-empty', async () => {
    commits = [];
    await mount();
    expect(host.querySelector('[data-git-state="git-history-empty"]')?.textContent).toBe(GIT_HISTORY_EMPTY_MESSAGE);
  });

  it('[ac:ac-udany-push-n-pokazuje-toast-pushed-to] a successful Push ↑N shows the toast „Pushed to the remote” and refreshes the page', async () => {
    answers['/api/git/push'] = { status: 'published', sha: 'abc', branch: 'main', message: null };
    await mount();
    const statusBefore = count('/api/git/status');
    await click('push');
    expect(requests).toContainEqual({ url: '/api/git/push', method: 'POST' });
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: 'Pushed to the remote' }));
    expect(modals.calls).toEqual([]);
    expect(count('/api/git/status')).toBeGreaterThan(statusBefore);
  });

  it('[ac:ac-push-n-z-wynikiem-error-otwiera-okno] Push ↑N with `error` opens git-sync-recover with operation publish', async () => {
    const recovery = { operation: 'publish', reason: 'rejected', gitStderr: '! [rejected]', intentPrompt: 'fix', kind: 'non-fast-forward' };
    answers['/api/git/push'] = { status: 'error', sha: null, branch: null, message: 'rejected', recovery };
    await mount();
    await click('push');
    expect(modals.calls).toEqual([{ kind: 'git-sync-recover', props: { recovery } }]);
    expect(toasts).toEqual([]);
  });

  it('[entity:workspace-git] `busy` is a hint at the action, not a toast', async () => {
    answers['/api/git/push'] = { status: 'busy', sha: null, branch: null, message: null };
    await mount();
    await click('push');
    expect(host.querySelector('[data-git-hint="push"]')?.textContent).toBe(
      'A background task is running — try again in a moment',
    );
    expect(toasts).toEqual([]);
  });

  it('[entity:workspace-git] Fetch toasts the new commits on the remote', async () => {
    answers['/api/git/fetch'] = { status: 'fetched', ahead: 2, behind: 4, message: null };
    await mount();
    await click('fetch');
    expect(requests).toContainEqual({ url: '/api/git/fetch', method: 'POST' });
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: '4 new commits on the remote' }));
  });

  it('[ac:ac-po-sync-z-trasy-workspace-u-zmieniaja] Sync that moved HEAD shows „Updated from the remote” at once, without reloading the document', async () => {
    answers['/api/git/sync'] = { status: 'fast-forwarded', paths: null, reason: null, message: null };
    await mount();
    const logBefore = count('/api/git/log');
    await click('sync');
    expect(requests).toContainEqual({ url: '/api/git/sync', method: 'POST' });
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: 'Updated from the remote' }));
    expect(reload.calls).toBe(0);
    expect(count('/api/git/log')).toBeGreaterThan(logBefore);
  });

  it('[section:8i5qf0xx] the workspace route maps git:status-changed to git-status, git-log, git-shadows and git-changes', () => {
    const keys = workspaceRouteInvalidationsFor('git:status-changed');
    expect(keys).toEqual(expect.arrayContaining([['git-status'], ['git-log'], ['git-shadows'], ['git-changes']]));
  });
});
