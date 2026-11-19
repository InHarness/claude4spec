// @vitest-environment happy-dom
/**
 * 2.1.93 (M64 — Code Spec Projects, L17 `sgayj9tv` / `5ckbmtvt`, L5 `t7xz36fk`)
 * — the `#spec-projects` card of a code project, rendered through the real
 * `SettingsCardFrame`, assembled the way `/settings` assembles it
 * (`settingsCards('project', capabilities)`).
 *
 * The current project is `code-app` (`window.__C4S_PROJECT__`, set before the
 * API base is computed). The fetch stub answers `GET /api/code-spec-projects`
 * and `PATCH /api/config`, and records every request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'code-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import type { CodeSpecProjectsResponse } from '../../../shared/code-spec-projects.js';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ invalidate: () => Promise.resolve() }),
}));

import { settingsCards } from '../settings/SettingsPage.js';
import { SettingsCardFrame } from '../settings/SettingsCardFrame.js';
import { specProjectsForSave, statusMarker, toggleSpecProject } from './codeSpecProjectsSettings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = ['code-root'];

function configWith(specProjects: string[]): ConfigResponse {
  return {
    name: 'code-app',
    projectType: 'codebase',
    capabilities: CODE,
    roots: [],
    writingStyle: null,
    writingStyleUnavailable: null,
    code: { specProjects },
    $schemaVersion: 4,
    configHash: 'h',
  } as unknown as ConfigResponse;
}

interface Call {
  method: string;
  url: string;
  body: unknown;
}

let host: HTMLDivElement;
let root: Root;
let calls: Call[];
let listResponse: CodeSpecProjectsResponse | 'error';

beforeEach(() => {
  calls = [];
  listResponse = { projects: [], candidates: [] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      const json = (status: number, payload: unknown) =>
        new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
      if (url.endsWith('/code-spec-projects')) {
        return listResponse === 'error'
          ? json(500, { error: { code: 'INTERNAL', message: 'boom' } })
          : json(200, { data: listResponse });
      }
      if (url.endsWith('/config') && method === 'PATCH') {
        const sent = (body as { code?: { specProjects?: string[] } }).code?.specProjects ?? [];
        return json(200, configWith(sent));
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
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

/** Renders the `#spec-projects` card of a `code-root` project whose file holds `specProjects`. */
async function renderCard(specProjects: string[]): Promise<void> {
  const card = settingsCards('project', new Set(CODE)).find((c) => c.decl.anchor === 'spec-projects');
  expect(card, 'the #spec-projects card exists with code-root').toBeDefined();
  const config = configWith(specProjects);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['config'], config);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(SettingsCardFrame, { card: card!, config })));
  });
  await flush();
}

const rowIds = () => [...host.querySelectorAll('[data-spec-project]')].map((el) => el.getAttribute('data-spec-project'));
const checkbox = (id: string) =>
  host.querySelector(`[data-spec-project="${id}"] input[type="checkbox"]`) as HTMLInputElement | null;

async function tick(id: string): Promise<void> {
  await act(async () => {
    checkbox(id)!.click();
  });
}

async function save(): Promise<void> {
  const button = host.querySelector('[data-testid="settings-save-spec-projects"]') as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  await act(async () => {
    button.click();
  });
  await flush();
}

const patches = () => calls.filter((c) => c.method === 'PATCH' && c.url.endsWith('/config'));
const listReads = () => calls.filter((c) => c.method === 'GET' && c.url.endsWith('/code-spec-projects'));

describe('#spec-projects card (M64, 2.1.93)', () => {
  it('[ac:m64-card-omits-current-project] the card offers no row for the current project — neither when the file lists its id nor when a read would carry it', async () => {
    listResponse = {
      projects: [{ id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready', confirmed: false }],
      // The route never sends the current project; the card does not offer it either way.
      candidates: [
        { id: 'code-app', name: 'Code app', projectType: 'spec' },
        { id: 'spec-b', name: null, projectType: 'spec' },
      ],
    };
    await renderCard(['code-app', 'spec-a']);
    expect(rowIds()).toEqual(['spec-a', 'spec-b']);
    expect(checkbox('code-app')).toBeNull();
    expect(host.textContent).not.toContain('Code app');
  });

  it('[ac:m64-card-save-writes-key] the card save sends `code.specProjects` in PATCH /api/config — the entries ticked, a ticked candidate appended at the end — and then re-reads the list', async () => {
    listResponse = {
      projects: [{ id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready', confirmed: false }],
      candidates: [{ id: 'spec-b', name: 'Spec B', projectType: 'spec' }],
    };
    await renderCard(['spec-a']);
    expect(checkbox('spec-a')!.checked).toBe(true);
    expect(checkbox('spec-b')!.checked).toBe(false);
    const readsBefore = listReads().length;
    await tick('spec-b');
    await save();
    expect(patches()).toHaveLength(1);
    // The PATCH goes to the current project's config file (its API prefix).
    expect(patches()[0]!.url).toBe('/api/projects/code-app/config');
    expect(patches()[0]!.body).toEqual({ code: { specProjects: ['spec-a', 'spec-b'] } });
    // L5 `Stan`: the save invalidates `['code-spec-projects']` — the list is read again.
    expect(listReads().length).toBeGreaterThan(readsBefore);
  });

  it('[ac:m64-card-save-keeps-unavailable] the card save keeps the entry of an unavailable project in the list it writes, while dropping the duplicate and the current project id', async () => {
    listResponse = {
      projects: [
        { id: 'ghost', name: null, projectType: null, status: 'not-in-workspace', confirmed: false },
        { id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready', confirmed: false },
      ],
      candidates: [{ id: 'spec-b', name: 'Spec B', projectType: 'spec' }],
    };
    await renderCard(['ghost', 'spec-a', 'spec-a', 'code-app']);
    // The unavailable entry is a ticked row with its marker; the marker blocks nothing.
    expect(checkbox('ghost')!.checked).toBe(true);
    expect(host.querySelector('[data-spec-project="ghost"] [data-marker]')!.textContent).toBe('Not in workspace');
    await tick('spec-b');
    await save();
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.body).toEqual({ code: { specProjects: ['ghost', 'spec-a', 'spec-b'] } });
  });

  it('[section:5ckbmtvt] the label is the name, else the id; every status but `ready` has its marker; unticking removes the entry', async () => {
    listResponse = {
      projects: [
        { id: 'r', name: 'Ready one', projectType: 'spec', status: 'ready', confirmed: false },
        { id: 'b', name: null, projectType: 'spec', status: 'building', confirmed: false },
        { id: 'n', name: null, projectType: 'spec', status: 'needs-activation', confirmed: false },
        { id: 'f', name: null, projectType: 'spec', status: 'failed', confirmed: false },
        { id: 'x', name: null, projectType: 'codebase', status: 'no-briefs', confirmed: false },
      ],
      candidates: [],
    };
    await renderCard(['r', 'b', 'n', 'f', 'x']);
    const marker = (id: string) => host.querySelector(`[data-spec-project="${id}"] [data-marker]`)?.textContent ?? null;
    expect(host.querySelector('[data-spec-project="r"]')!.textContent).toContain('Ready one');
    // `name: null` → the label is the id (beside its marker).
    expect(host.querySelector('[data-spec-project="b"]')!.textContent).toBe('bBuilding');
    expect([marker('r'), marker('b'), marker('n'), marker('f'), marker('x')]).toEqual([
      null,
      'Building',
      'Not opened yet',
      'Build failed',
      'No briefs',
    ]);
    expect(statusMarker('not-in-workspace')).toBe('Not in workspace');
    await tick('n');
    await save();
    expect(patches()[0]!.body).toEqual({ code: { specProjects: ['r', 'b', 'f', 'x'] } });
  });

  it('[section:5ckbmtvt] with no entry and no candidate the element shows its empty state; a read error shows a message with Retry, which reads again', async () => {
    await renderCard([]);
    expect(host.textContent).toContain('No spec projects in this workspace.');
    act(() => root.unmount());
    root = createRoot(host);
    listResponse = 'error';
    await renderCard([]);
    const error = host.querySelector('[data-testid="spec-projects-error"]')!;
    expect(error.textContent).toContain('Could not read the spec projects.');
    const retry = [...error.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!;
    const before = listReads().length;
    await act(async () => {
      retry.click();
    });
    await flush();
    expect(listReads().length).toBe(before + 1);
  });

  it('[section:5ckbmtvt] the list a save writes: order kept, each id once, without the current id; ticking appends, unticking removes', () => {
    expect(specProjectsForSave(['a', 'cur', 'b', 'a'], 'cur')).toEqual(['a', 'b']);
    expect(toggleSpecProject(['a', 'b'], 'c', true, 'cur')).toEqual(['a', 'b', 'c']);
    expect(toggleSpecProject(['a', 'b', 'a'], 'a', false, 'cur')).toEqual(['b']);
  });
});
