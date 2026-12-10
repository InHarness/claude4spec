// @vitest-environment happy-dom
/**
 * 2.1.10 (M28 846dmtbu, 8i5qf0xx) — the header branch entry: Fetch action
 * and `Sync ↓N` with their visibility rules, spinner and lock while an
 * operation runs, results as toasts and hints, the route reload after a sync
 * that moved HEAD (its toast carried across the reload), and "Last fetched …"
 * in the entry tooltip.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { GitShadow, GitStatusResponse } from '../../shared/git.js';

const reload = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../lib/project-reload.js', () => ({
  reloadProjectRoute: () => {
    reload.calls += 1;
  },
}));
vi.mock('../hooks/useConfig.js', () => ({ useConfig: () => ({ data: { git: { syncPushOnRelease: false } } }) }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => {} }));

import { GitStatusBadge } from './GitStatusBadge.js';
import { setGitFlashToast, takeGitFlashToast } from '../lib/git-flash.js';
import { useGitOpsStore } from '../state/gitOps.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse('2026-10-09T12:00:00.000Z');

const baseStatus: GitStatusResponse = {
  detected: true,
  rootPath: '/repo',
  remoteUrl: 'git@example.com:spec.git',
  branch: 'main',
  isDirty: false,
  ahead: 1,
  behind: 3,
  lastFetchedAt: '2026-10-09T11:55:00.000Z',
};

let host: HTMLDivElement;
let root: Root;
let status: GitStatusResponse;
let routes: Record<string, () => Promise<unknown>>;
let toasts: Array<{ variant: string; message: string }>;
const onToast = (e: Event) => toasts.push((e as CustomEvent).detail);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(GitStatusBadge)));
  });
  await settle();
}

const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.click();
  });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  reload.calls = 0;
  toasts = [];
  status = { ...baseStatus };
  useGitOpsStore.setState({ ops: [] });
  window.sessionStorage.clear();
  routes = {
    '/api/git/status': async () => status,
    // 2.1.46: the open dropdown also reads the shadow list (its own tests: GitStatusBadge.shadows.render.test.ts).
    '/api/git/shadows': async () => ({ shadows: [] }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url).replace(/^\/api\/projects\/[^/]+/, '/api').replace(/^(\/api\/git\/shadows)\?repoRoot=.*$/, '$1');
      const route = routes[path];
      if (!route) throw new Error(`unexpected request ${path}`);
      return json(await route());
    }),
  );
  window.addEventListener('c4s:toast', onToast);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener('c4s:toast', onToast);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('header branch entry — Fetch and Sync', () => {
  it('shows the Fetch action with an upstream and `Sync ↓N` only when behind > 0', async () => {
    await mount();
    expect(q('[data-git-fetch]')).not.toBeNull();
    expect(q('[data-git-sync]')?.textContent).toContain('Sync ↓3');
    await act(async () => root.unmount());

    root = createRoot(host);
    status = { ...baseStatus, behind: 0 };
    await mount();
    expect(q('[data-git-fetch]')).not.toBeNull();
    expect(q('[data-git-sync]')).toBeNull();
    await act(async () => root.unmount());

    root = createRoot(host);
    status = { ...baseStatus, ahead: null, behind: null };
    await mount();
    expect(q('[data-git-fetch]')).toBeNull();
    expect(q('[data-git-sync]')).toBeNull();
  });

  it('the entry tooltip carries the full counts and "Last fetched …"; no such line when lastFetchedAt is null', async () => {
    await mount();
    const title = q('[data-git-entry-toggle]')?.getAttribute('title') ?? '';
    expect(title).toContain('1 commit ahead / 3 commits behind upstream');
    expect(title).toContain('Last fetched 5 minutes ago');
    await act(async () => root.unmount());

    root = createRoot(host);
    status = { ...baseStatus, lastFetchedAt: null };
    await mount();
    expect(q('[data-git-entry-toggle]')?.getAttribute('title') ?? '').not.toContain('Last fetched');
  });

  it('while a fetch runs the entry spins and both actions are locked; the result is a toast', async () => {
    const pending = deferred<unknown>();
    routes['/api/git/fetch'] = () => pending.promise;
    await mount();

    await click(q('[data-git-fetch]'));
    expect(q('[data-git-spinner]')).not.toBeNull();
    expect((q('[data-git-fetch]') as HTMLButtonElement).disabled).toBe(true);
    expect((q('[data-git-sync]') as HTMLButtonElement).disabled).toBe(true);

    pending.resolve({ status: 'fetched', ahead: 1, behind: 3, message: null });
    await settle();
    expect(q('[data-git-spinner]')).toBeNull();
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: '3 new commits on the remote' }));
  });

  it('[section:846dmtbu] while a sync runs Fetch, Sync and the shadow list are locked; the list unlocks after it', async () => {
    const shadow: GitShadow = {
      id: 'run-1/spec',
      tipSha: 'bbbbbbb2222222222222222222222222222222',
      tipCommittedAt: '2026-10-09T11:55:00.000Z',
      tipSubject: 'Spec run 1',
    };
    routes['/api/git/shadows'] = async () => ({ shadows: [shadow] });
    const pending = deferred<unknown>();
    routes['/api/git/sync'] = () => pending.promise;
    await mount();
    await click(q('[data-git-entry-toggle]'));
    await settle();
    const item = () => document.body.querySelector<HTMLButtonElement>(`[data-git-shadow="${shadow.id}"]`);
    expect(item()?.disabled).toBe(false);

    await click(q('[data-git-sync]'));
    expect((q('[data-git-fetch]') as HTMLButtonElement).disabled).toBe(true);
    expect((q('[data-git-sync]') as HTMLButtonElement).disabled).toBe(true);
    expect(item()).not.toBeNull();
    expect(item()?.disabled).toBe(true);
    pending.resolve({ status: 'up-to-date', paths: null, reason: null, message: null });
    await settle();
    expect(toasts).toContainEqual(expect.objectContaining({ variant: 'success', message: 'Already up to date' }));
    expect(item()?.disabled).toBe(false);
  });

  it('[section:846dmtbu] while a fetch runs the shadow list is locked too', async () => {
    const shadow: GitShadow = {
      id: 'run-1/spec',
      tipSha: 'bbbbbbb2222222222222222222222222222222',
      tipCommittedAt: '2026-10-09T11:55:00.000Z',
      tipSubject: 'Spec run 1',
    };
    routes['/api/git/shadows'] = async () => ({ shadows: [shadow] });
    const pending = deferred<unknown>();
    routes['/api/git/fetch'] = () => pending.promise;
    await mount();
    await click(q('[data-git-entry-toggle]'));
    await settle();
    const item = () => document.body.querySelector<HTMLButtonElement>(`[data-git-shadow="${shadow.id}"]`);
    expect(item()?.disabled).toBe(false);

    await click(q('[data-git-fetch]'));
    expect(item()).not.toBeNull();
    expect(item()?.disabled).toBe(true);
    pending.resolve({ status: 'fetched', ahead: 1, behind: 3, message: null });
    await settle();
    expect(item()?.disabled).toBe(false);
  });

  it('a sync that fast-forwarded reloads the project route and carries "Updated from the remote" across it', async () => {
    routes['/api/git/sync'] = async () => ({ status: 'fast-forwarded', paths: null, reason: null, message: null });
    await mount();
    await click(q('[data-git-sync]'));
    await settle();

    expect(reload.calls).toBe(1);
    expect(toasts).toEqual([]);
    expect(takeGitFlashToast()).toEqual({ variant: 'success', message: 'Updated from the remote' });
  });

  it('after the reload the parked toast is shown once', async () => {
    setGitFlashToast({ variant: 'success', message: 'Updated from the remote' });
    await mount();
    await settle(1);
    expect(toasts).toEqual([{ variant: 'success', message: 'Updated from the remote' }]);
    expect(takeGitFlashToast()).toBeNull();
  });

  it('sync dirty-blocked is a warning toast with the file count; busy is a hint at the entry', async () => {
    routes['/api/git/sync'] = async () => ({
      status: 'dirty-blocked',
      paths: ['pages/a.md', 'pages/b.md'],
      reason: null,
      message: null,
    });
    await mount();
    await click(q('[data-git-sync]'));
    await settle();
    expect(toasts).toContainEqual(
      expect.objectContaining({ variant: 'warning', message: 'Commit your local changes to 2 files before syncing' }),
    );
    expect(reload.calls).toBe(0);

    routes['/api/git/fetch'] = async () => ({ status: 'busy', ahead: null, behind: null, message: null });
    await click(q('[data-git-fetch]'));
    await settle();
    expect(q('[data-git-entry-hint]')?.textContent).toBe('A background task is running — try again in a moment');
  });
});

/**
 * 2.1.131 (M28 846dmtbu, 8i5qf0xx) — the branch name is read-only: the entry
 * shows the current branch (or „detached HEAD”) and never switches branches.
 * A click opens only the Shadows section and the `Git settings` link; no
 * branch list is read and no checkout is sent.
 */
describe('header branch entry — read-only branch name', () => {
  const requestedPaths = () =>
    vi
      .mocked(fetch)
      .mock.calls.map(([url]) => String(url).replace(/^\/api\/projects\/[^/]+/, '/api').replace(/\?.*$/, ''));

  async function openList() {
    await click(q('[data-git-entry-toggle]'));
    await settle();
  }

  it('[section:846dmtbu] the entry shows the current branch; a click opens no branch list and sends no checkout', async () => {
    await mount();
    expect(q('[data-git-entry-toggle]')?.textContent).toContain('main');
    await openList();

    expect(document.body.textContent).not.toContain('Branches');
    expect(document.body.textContent).not.toContain('feature');
    expect(document.body.textContent).toContain('Git settings');
    expect(requestedPaths()).not.toContain('/api/git/branches');
    expect(requestedPaths()).not.toContain('/api/git/checkout');
    expect(reload.calls).toBe(0);
  });

  it('[ac:ac-w-detached-head-gitstatusbadge-pokazuj] on a detached HEAD the entry shows „detached HEAD”', async () => {
    status = { ...baseStatus, branch: null, ahead: null, behind: null };
    await mount();

    expect(q('[data-git-entry-toggle]')?.textContent).toContain('detached HEAD');
    await openList();
    expect(document.body.textContent).not.toContain('Branches');
    expect(requestedPaths()).not.toContain('/api/git/branches');
    expect(requestedPaths()).not.toContain('/api/git/checkout');
  });
});
