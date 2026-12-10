// @vitest-environment happy-dom
/**
 * 2.1.49 (M28 rhj0h9rl / fxcropku) — the `#git` settings card reads the
 * repository status from `GET /api/git/status` (query `["git-status"]`): with
 * `detected: false` it shows the muted empty state and hides every
 * sub-control. 2.1.111 (M28 fxcropku): the card has no master switch, no
 * „Git off” state and no B1 banner. 2.1.131 (M28 fxcropku): the push on
 * release is the card's only setting — no commit-target selector, no branch
 * lists (no `GET /api/git/branches`), no switch after release.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useMemo, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { GitStatusResponse } from '../../../shared/git.js';
import type { ConfigResponse } from '../../lib/api.js';
import { assembleSettings, type CardDraft, type ConfigKeyPath } from '../settings/registry.js';

vi.mock('../../lib/project-reload.js', () => ({ reloadProjectRoute: () => {} }));

import { GIT_SETTINGS } from './gitSettings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const DETECTED: GitStatusResponse = {
  detected: true,
  rootPath: '/repo',
  remoteUrl: 'git@example.com:spec.git',
  branch: 'main',
  isDirty: false,
  ahead: 0,
  behind: 0,
  lastFetchedAt: null,
};

let host: HTMLDivElement;
let root: Root;
let status: GitStatusResponse;
let requested: string[];

const key = (k: ConfigKeyPath) => k.join('.');

/** The card's draft as the settings page keeps it: edits and live errors re-render the element. */
function Harness({ initial }: { initial: Record<string, unknown> }) {
  const decl = GIT_SETTINGS.elements!.find((e) => e.id === 'git-integration')!;
  const Element = decl.component!;
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const draft = useMemo<CardDraft>(
    () => ({
      get: (k) => values[key(k)],
      set: (k, v) => setValues((prev) => ({ ...prev, [key(k)]: v })),
      error: (k) => errors[key(k)] ?? null,
      setLiveError: (k, message) =>
        setErrors((prev) => {
          if ((prev[key(k)] ?? null) === message) return prev;
          const next = { ...prev };
          if (message === null) delete next[key(k)];
          else next[key(k)] = message;
          return next;
        }),
      isDirty: () => false,
      saving: false,
      setBusy: () => {},
    }),
    [values, errors],
  );
  const config = { git: {} } as unknown as ConfigResponse;
  return createElement(Element, { config, draft, decl });
}

async function mount(
  values: Record<string, unknown>,
  settled: RegExp = /No git repository detected|Push to git remote on release/,
): Promise<void> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Harness, { initial: values })));
  });
  // Settled: by default the status answer rendered one of the two repository states.
  await vi.waitFor(() => expect(host.textContent).toMatch(settled));
}

const checkboxLabels = () =>
  [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((c) => c.closest('label')!.textContent);

beforeEach(() => {
  requested = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url).replace(/^\/api\/projects\/[^/]+/, '/api');
      requested.push(path);
      if (path === '/api/git/status') return new Response(JSON.stringify(status), { status: 200 });
      throw new Error(`unexpected request ${path}`);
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

describe('#git settings card — every project type (2.1.121, M28 4cp5vqa6)', () => {
  it('[ac:ac-w-projekcie-bez-pages-strona-ustawien] [section:4cp5vqa6] in a project without `pages` the settings page has the `#git` card with its Git integration element', () => {
    const cardOf = (capabilities: string[]) =>
      assembleSettings([GIT_SETTINGS], 'project', new Set(capabilities)).find((c) => c.decl.anchor === 'git');
    const codebase = cardOf(['code-root']);
    expect(codebase).toBeDefined();
    expect(codebase!.elements.map((e) => e.id)).toEqual(['git-integration']);
    // The same card with `pages`.
    expect(cardOf(['pages'])!.elements.map((e) => e.id)).toEqual(['git-integration']);
    // Neither the card nor its element names a required capability.
    expect(GIT_SETTINGS.cards![0]!.requires).toBeUndefined();
    expect(GIT_SETTINGS.elements![0]!.requires).toBeUndefined();
  });
});

describe('#git settings card — repository status from GET /api/git/status', () => {
  it('[ac:ac-gdy-adne-repo-git-nie-jest-wykryte-w-pa] [ac:ac-detect-przy-braku-git-w-path-lub] with no git repository detected (detected: false — no repository or no git in PATH), the #git card shows the empty state without any sub-control', async () => {
    status = NOT_DETECTED;
    await mount({ 'git.syncPushOnRelease': true });

    expect(requested).toEqual(['/api/git/status']);
    expect(host.textContent).toContain(
      'No git repository detected. Git sync options are available only when this project lives inside a git repository.',
    );
    // No control at all — no master switch, no push toggle, no info card.
    expect(host.querySelectorAll('input')).toHaveLength(0);
    expect(host.querySelectorAll('select')).toHaveLength(0);
    expect(host.textContent).not.toContain('Enable Git integration');
    expect(host.textContent).not.toContain('Push to git remote on release');
    expect(host.textContent).not.toContain('Working tree');
  });

  it('[ac:ac-gdy-adne-repo-git-nie-jest-wykryte-w-pa] the same card with a detected repository renders the info card and the push toggle (the empty state is tied to detected: false)', async () => {
    status = DETECTED;
    await mount({ 'git.syncPushOnRelease': false });

    expect(host.textContent).not.toContain('No git repository detected');
    expect(host.textContent).toContain('Working tree');
    expect(host.textContent).toContain('main');
    expect(host.textContent).toContain('/repo');
    expect(checkboxLabels()).toHaveLength(1);
  });
});

describe('#git settings card — the push on release is the only setting (2.1.131, M28 fxcropku)', () => {
  it('[section:fxcropku] with a detected repository the card has no commit-target selector, no branch or base list, no template field and no "Switch to branch after release" toggle, and reads no branch list', async () => {
    status = DETECTED;
    // Legacy commit-target keys left in an old config change nothing.
    await mount({
      'git.syncPushOnRelease': false,
      'git.commitTarget.mode': 'named',
      'git.commitTarget.branch': 'gone',
      'git.switchAfterRelease': true,
    });

    expect(requested).toEqual(['/api/git/status']);
    expect(host.textContent).not.toContain('Commit target');
    expect(host.textContent).not.toContain('Specific branch');
    expect(host.textContent).not.toContain('New branch');
    expect(host.textContent).not.toContain('Base branch');
    expect(host.textContent).not.toContain('Switch to branch after release');
    expect(host.textContent).not.toContain('This branch no longer exists');
    expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(host.querySelectorAll('input[type="text"]')).toHaveLength(0);
    expect(host.querySelectorAll('select')).toHaveLength(0);
    const labels = checkboxLabels();
    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain('Push to git remote on release');
  });

  it('[section:fxcropku] the card has no master switch and no "Git off" state: a stale git.enabled: false still renders the detected repository', async () => {
    status = DETECTED;
    await mount({ 'git.enabled': false, 'git.syncPushOnRelease': false });

    expect(host.textContent).toContain('Working tree');
    expect(host.textContent).not.toContain('Enable Git integration');
    expect(host.textContent).not.toContain('Git off');
    expect(host.textContent).not.toContain('Commit specification on release');
  });

  it('[section:fxcropku] git.syncPushOnRelease: true with a stale git.enabled: false shows no amber B1 banner — the push toggle is simply on', async () => {
    status = DETECTED;
    await mount({ 'git.enabled': false, 'git.syncPushOnRelease': true });

    expect(host.textContent).not.toContain('Git sync was previously configured');
    expect(host.textContent).not.toContain('Git off');
    const push = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((c) =>
      c.closest('label')!.textContent!.includes('Push to git remote on release'),
    )!;
    expect(push.checked).toBe(true);
  });

  it('[section:fxcropku] with a detected repository the push toggle is "Push to git remote on release" bound to git.syncPushOnRelease, described as pushing the current branch when a release is created', async () => {
    status = DETECTED;
    await mount({ 'git.syncPushOnRelease': false });

    const push = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((c) =>
      c.closest('label')!.textContent!.includes('Push to git remote on release'),
    )!;
    expect(push).toBeDefined();
    expect(push.checked).toBe(false);
    expect(push.closest('label')!.textContent).toContain('When you create a release, also git push the current branch.');
    expect(host.textContent).not.toContain('target branch');
    expect(host.textContent).not.toContain('remote server');

    await act(async () => {
      push.click();
    });
    expect(push.checked).toBe(true);
  });

  it('[section:4cp5vqa6] the Git integration element writes only git.syncPushOnRelease and its effect message is "Applies from the next release."', () => {
    const decl = GIT_SETTINGS.elements!.find((e) => e.id === 'git-integration')!;
    const keys = decl.keys!.map((k) => k.join('.'));
    expect(keys).toEqual(['git.syncPushOnRelease']);
    expect(decl.effectMessage).toBe('Applies from the next release.');
  });
});
