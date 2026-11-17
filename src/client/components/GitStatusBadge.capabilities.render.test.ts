// @vitest-environment happy-dom
/**
 * 2.1.89 (M28 846dmtbu / 8i5qf0xx, L19 q0ez9vkq) — the header branch switcher
 * reads the `pages` capability: with `pages` the entry exists only with
 * `git.enabled` and a detected repository; without `pages` a detected
 * repository is enough, and the entry carries only the local branch list and
 * the switch (no shadows, Fetch, Sync or settings link).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { GitStatusResponse } from '../../shared/git.js';

const cfg = vi.hoisted(() => ({ gitEnabled: false, capabilities: ['pages'] as string[] }));
vi.mock('../lib/project-reload.js', () => ({ reloadProjectRoute: () => {} }));
vi.mock('../hooks/useConfig.js', () => ({
  useConfig: () => ({ data: { git: { enabled: cfg.gitEnabled }, capabilities: cfg.capabilities } }),
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => {} }));

import { GitStatusBadge } from './GitStatusBadge.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DETECTED: GitStatusResponse = {
  detected: true,
  rootPath: '/repo',
  remoteUrl: 'git@example.com:code.git',
  branch: 'main',
  isDirty: false,
  ahead: 1,
  behind: 2,
  lastFetchedAt: null,
};
const NOT_DETECTED: GitStatusResponse = {
  detected: false,
  rootPath: null,
  remoteUrl: null,
  branch: null,
  isDirty: false,
  ahead: null,
  behind: null,
  lastFetchedAt: null,
};

let host: HTMLDivElement;
let root: Root;
let status: GitStatusResponse;
let requested: string[];

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(GitStatusBadge)));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function remount() {
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount();
}

const q = (sel: string) => document.body.querySelector<HTMLElement>(sel);

beforeEach(() => {
  requested = [];
  status = DETECTED;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const p = String(url).replace(/^\/api\/projects\/[^/]+/, '/api');
      requested.push(p);
      if (p === '/api/git/status') return json(status);
      if (p === '/api/git/branches') return json({ current: 'main', branches: ['feature', 'main'] });
      if (p === '/api/git/shadows') return json({ shadows: [{ id: 'r1/work', tipSha: 'a', tipCommittedAt: '2026-01-01T00:00:00Z', tipSubject: 's' }] });
      throw new Error(`unexpected request ${p}`);
    }),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('header branch switcher — the pages capability (L19 q0ez9vkq)', () => {
  it('[ac:ac-gitstatusbadge-w-naglowku-sidebara-widoc] in a project with `pages` there is no branch-switch entry when git.enabled is false or detect() finds no repository', async () => {
    cfg.capabilities = ['pages'];

    // git.enabled false, repository detected → no entry (and no status probe at all).
    cfg.gitEnabled = false;
    status = DETECTED;
    await mount();
    expect(q('[data-git-entry]')).toBeNull();
    expect(requested).not.toContain('/api/git/status');

    // git.enabled true, no repository → no entry.
    cfg.gitEnabled = true;
    status = NOT_DETECTED;
    await remount();
    expect(requested).toContain('/api/git/status');
    expect(q('[data-git-entry]')).toBeNull();

    // Control: git.enabled true and a detected repository → the entry.
    status = DETECTED;
    await remount();
    expect(q('[data-git-entry]')).not.toBeNull();
    expect(q('[data-git-fetch]')).not.toBeNull();
  });

  it('[ac:ac-w-projekcie-bez-pages-przy-git-enable] in a project without `pages`, with git.enabled = false and a detected repository, the entry shows the local branch list', async () => {
    cfg.capabilities = ['code-root'];
    cfg.gitEnabled = false;
    status = DETECTED;
    await mount();
    expect(q('[data-git-entry]')).not.toBeNull();
    expect(q('[data-git-entry-toggle]')?.textContent).toContain('main');

    await act(async () => {
      q('[data-git-entry-toggle]')!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const text = document.body.textContent ?? '';
    expect(text).toContain('Branches');
    expect(text).toContain('feature');
    expect(requested).toContain('/api/git/branches');

    // Only the list and the switch: no Fetch, no Sync, no shadows, no settings link.
    expect(q('[data-git-fetch]')).toBeNull();
    expect(q('[data-git-sync]')).toBeNull();
    expect(q('[data-git-shadows]')).toBeNull();
    expect(requested).not.toContain('/api/git/shadows');
    expect(text).not.toContain('Git settings');

    // No repository → no entry, even without pages.
    status = NOT_DETECTED;
    await remount();
    expect(q('[data-git-entry]')).toBeNull();
  });
});
