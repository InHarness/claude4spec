// @vitest-environment happy-dom
/**
 * 2.1.158 (M28 8i5qf0xx „Sloty”, `Stopka szyny`; M28 rhj0h9rl) — the GIT button
 * of the rail footer: absent without a detected repository; the dirty marker,
 * the `↓N` badge at `behind > 0`, the spinner while fetch, sync or push runs,
 * the branch name under the icon or „detached HEAD”, the tooltip with the full
 * branch name, `↑N ↓N` and „Last fetched …”, and a link to `/workspace/git`.
 *
 * The button, its hooks and the rail are rendered; only the network is stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GitRailButton, WORKSPACE_GIT_PATH, gitRailTooltip } from './GitRailButton.js';
import { useGitFetch, useGitPush, useGitSync } from '../../hooks/useGitRemoteOps.js';
import { TypeRail } from '../workspace/TypeRail.js';
import type { GitStatusResponse } from '../../../shared/git.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let status: GitStatusResponse;
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
/** Resolves the pending remote operation (`POST /api/git/{fetch,sync,push}`). */
let release: (() => void) | null;

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function mount(active = false) {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(GitRailButton, { active })));
  });
  await flush();
}

const button = () => host.querySelector<HTMLAnchorElement>('[data-testid="type-rail-git"]');

beforeEach(() => {
  status = {
    detected: true,
    rootPath: '/work',
    remoteUrl: 'git@example.com:team/work.git',
    branch: 'main',
    isDirty: false,
    ahead: 0,
    behind: 0,
    lastFetchedAt: null,
  };
  release = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = String(url);
      if (u === '/api/git/status') return json(status);
      if (u === '/api/git/fetch' || u === '/api/git/sync' || u === '/api/git/push') {
        return new Promise<Response>((resolve) => {
          release = () => resolve(json({ status: 'skipped', message: null }));
        });
      }
      if (u === '/api/workspace/project-types') return json({ types: [] });
      return json({ name: 'ws', kind: 'registry', lastOpenedProject: null, projects: [] });
    }),
  );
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

describe('GIT button of the rail footer (M28 8i5qf0xx Stopka szyny)', () => {
  it('[ac:ac-przycisku-git-w-stopce-szyny-nie-ma-g] there is no GIT button when the workspace repository is not detected', async () => {
    status = { ...status, detected: false, rootPath: null, remoteUrl: null, branch: null, ahead: null, behind: null };
    await mount();
    expect(button()).toBeNull();
    expect(host.innerHTML).toBe('');
  });

  it('[ac:ac-przycisk-git-pokazuje-pod-ikona-nazwe] the button shows the current branch name under the icon', async () => {
    status = { ...status, branch: 'feature/a-rather-long-branch-name' };
    await mount();
    const branch = button()!.querySelector('[data-git-rail-branch]')!;
    expect(branch.textContent).toBe('feature/a-rather-long-branch-name');
    // Cut to the rail's width.
    expect(branch.className).toContain('truncate');
    expect(button()!.querySelector('svg')!.getAttribute('class')).toContain('lucide-git-branch');
    expect(button()!.dataset.gitDetached).toBeUndefined();
  });

  it('[ac:ac-w-detached-head-przycisk-git-pokazuje] in detached HEAD the button shows the label „detached HEAD”', async () => {
    status = { ...status, branch: null, ahead: null, behind: null };
    await mount();
    expect(button()!.querySelector('[data-git-rail-branch]')!.textContent).toBe('detached HEAD');
    expect(button()!.dataset.gitDetached).toBe('true');
    expect(button()!.querySelector('[data-git-rail-detached-marker]')).not.toBeNull();
  });

  it('[ac:ac-przycisk-git-przy-niezacommitowanych] with uncommitted changes the button shows the dirty marker', async () => {
    await mount();
    expect(button()!.querySelector('[data-git-rail-dirty]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    qc.clear();
    status = { ...status, isDirty: true };
    await mount();
    expect(button()!.querySelector('[data-git-rail-dirty]')).not.toBeNull();
  });

  it('[ac:ac-przycisk-git-przy-behind-0-pokazuje-o] at behind > 0 the button shows the badge ↓N', async () => {
    await mount();
    expect(button()!.querySelector('[data-git-rail-behind]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    qc.clear();
    status = { ...status, behind: 4 };
    await mount();
    expect(button()!.querySelector('[data-git-rail-behind]')!.textContent).toBe('↓4');
  });

  it('[ac:ac-w-trakcie-fetch-sync-albo-push-przyci] while fetch, sync or push runs the button shows a spinner', async () => {
    const ops = { fetch: useGitFetch, sync: () => useGitSync({}, { workspaceRoute: true }), push: useGitPush };
    for (const [name, useOp] of Object.entries(ops)) {
      const trigger: { run?: () => void } = {};
      function Trigger() {
        const op = useOp();
        trigger.run = () => op.mutate();
        return null;
      }
      await act(async () => {
        root.render(
          createElement(
            QueryClientProvider,
            { client: qc },
            createElement(GitRailButton, { active: false }),
            createElement(Trigger),
          ),
        );
      });
      await flush();
      expect(button()!.querySelector('[data-git-rail-spinner]'), name).toBeNull();
      await act(async () => {
        trigger.run!();
      });
      await flush();
      expect(button()!.querySelector('[data-git-rail-spinner]'), name).not.toBeNull();
      await act(async () => {
        release!();
      });
      await flush();
      expect(button()!.querySelector('[data-git-rail-spinner]'), name).toBeNull();
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  it('[section:8i5qf0xx] the tooltip carries the full branch name, ↑N ↓N and „Last fetched …” (not without a fetch)', async () => {
    status = { ...status, ahead: 2, behind: 3, lastFetchedAt: new Date(Date.now() - 5 * 60_000).toISOString() };
    await mount();
    expect(button()!.getAttribute('title')).toBe('main\n↑2 ↓3\nLast fetched 5m ago');
    expect(gitRailTooltip({ ...status, lastFetchedAt: null })).toBe('main\n↑2 ↓3');
    expect(gitRailTooltip({ ...status, branch: null, lastFetchedAt: null })).toBe('detached HEAD\n↑2 ↓3');
  });

  it('[ac:ac-klik-w-przycisk-git-otwiera-workspace] a click on the GIT button opens /workspace/git', async () => {
    await mount();
    const a = button()!;
    expect(a.tagName).toBe('A');
    expect(a.getAttribute('href')).toBe(WORKSPACE_GIT_PATH);
    expect(WORKSPACE_GIT_PATH).toBe('/workspace/git');
    const seen: { prevented?: boolean } = {};
    const onClick = (e: Event) => {
      seen.prevented = e.defaultPrevented;
      e.preventDefault();
    };
    document.addEventListener('click', onClick);
    act(() => {
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    document.removeEventListener('click', onClick);
    // Left to the browser: a navigation to the GIT page.
    expect(seen.prevented).toBe(false);
  });

  it('[ac:ac-na-workspace-git-przycisk-git-jest-wy] the button is highlighted when active', async () => {
    await mount(true);
    expect(button()!.getAttribute('aria-current')).toBe('page');
  });

  it('[ac:ac-na-trasie-projektu-bez-pages-przycisk] on a project route of a type without `pages` the GIT button stands in the rail footer', async () => {
    await act(async () => {
      root.render(
        createElement(QueryClientProvider, { client: qc }, createElement(TypeRail, { route: 'project', currentType: 'codebase' })),
      );
    });
    await flush();
    const footer = host.querySelector('[data-testid="type-rail-footer"]')!;
    expect(footer.querySelector('[data-testid="type-rail-git"]')).not.toBeNull();
    // Not highlighted on a project route.
    expect(button()!.getAttribute('aria-current')).toBeNull();
  });
});
