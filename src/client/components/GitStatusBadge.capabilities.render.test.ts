// @vitest-environment happy-dom
/**
 * 2.1.89 (M28 846dmtbu / 8i5qf0xx, L19 q0ez9vkq) — the header branch switcher
 * reads the `pages` capability. 2.1.111: the entry exists with every detected
 * repository, whatever the config says; without `pages` it carries only the
 * local branch list and the switch (no shadows, Fetch, Sync or settings link).
 * 2.1.111 (M28 846dmtbu): `git.enabled` is gone from the config; when the
 * branch list cannot be determined the entry is read-only.
 * 2.1.121 (M28 `9k88kd4v`, `4cp5vqa6`): the entry has the same content in every
 * project type — without `pages` too: Fetch, Sync, the repository's shadows and
 * the `Git settings` link.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { GitStatusResponse } from '../../shared/git.js';

const cfg = vi.hoisted(() => ({ capabilities: ['pages'] as string[] }));
vi.mock('../lib/project-reload.js', () => ({ reloadProjectRoute: () => {} }));
vi.mock('../hooks/useConfig.js', () => ({
  useConfig: () => ({ data: { git: {}, capabilities: cfg.capabilities } }),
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
let branchesFail: boolean;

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
  branchesFail = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const p = String(url).replace(/^\/api\/projects\/[^/]+/, '/api').replace(/^(\/api\/git\/shadows)\?repoRoot=.*$/, '$1');
      requested.push(p);
      if (p === '/api/git/status') return json(status);
      if (p === '/api/git/branches') {
        if (branchesFail) return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
        return json({ current: 'main', branches: ['feature', 'main'] });
      }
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
  it('[ac:ac-gitstatusbadge-w-naglowku-sidebara-widoc] in a project with `pages` there is no branch-switch entry when detect() finds no repository; a detected repository is enough', async () => {
    cfg.capabilities = ['pages'];

    // No repository → no entry.
    status = NOT_DETECTED;
    await mount();
    expect(requested).toContain('/api/git/status');
    expect(q('[data-git-entry]')).toBeNull();

    // A detected repository is enough for the entry — no config switch gates it.
    status = DETECTED;
    await remount();
    expect(q('[data-git-entry]')).not.toBeNull();
    expect(q('[data-git-fetch]')).not.toBeNull();
  });

  it('[ac:ac-w-projekcie-bez-pages-przy-git-enable] [section:9k88kd4v] 2.1.121: in a project without `pages`, with a detected repository, the entry has the same content as with `pages` — branches, Fetch, Sync, the shadows and the settings link', async () => {
    cfg.capabilities = ['code-root'];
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

    // The project type plays no part: Fetch, Sync, the repository's shadows and the settings link.
    expect(q('[data-git-fetch]')).not.toBeNull();
    expect(q('[data-git-sync]')).not.toBeNull();
    await vi.waitFor(() => expect(q('[data-git-shadows]')).not.toBeNull());
    expect(requested).toContain('/api/git/shadows');
    expect(document.body.textContent ?? '').toContain('Git settings');

    // No repository → no entry, even without pages.
    status = NOT_DETECTED;
    await remount();
    expect(q('[data-git-entry]')).toBeNull();
  });

  it('[section:846dmtbu] with a detected repository whose branch list cannot be determined, the entry is read-only: no branch to switch to, only a note', async () => {
    cfg.capabilities = ['pages'];
    status = DETECTED;
    branchesFail = true;
    await mount();
    expect(q('[data-git-entry]')).not.toBeNull();

    await act(async () => {
      q('[data-git-entry-toggle]')!.click();
    });
    await vi.waitFor(() => expect(q('[data-git-branches-unavailable]')).not.toBeNull());
    expect(requested).toContain('/api/git/branches');
    expect(q('[data-git-branches-unavailable]')!.textContent).toBe('Branch list unavailable');
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('feature');
    expect(text).not.toContain('No local branches');
  });
});
