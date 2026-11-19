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
 *
 * 2.1.95: the stub also answers `PUT /api/code-spec-projects/confirmation`.
 * With `server` set it models the code project's side — the file's list, the
 * workspace (id → path, status) and the machine-local consents `{ id, path }` —
 * and derives `confirmed` the way `list_code_spec_projects` does (on the list,
 * in the workspace, consent path equal to the current one).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'code-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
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

interface ServerModel {
  file: string[];
  workspace: Record<string, { path: string; status: CodeSpecProjectsResponse['projects'][number]['status'] }>;
  consents: Map<string, string>;
  failConfirm: boolean;
}
let server: ServerModel | null;

function modelResponse(m: ServerModel): CodeSpecProjectsResponse {
  const ids = [...new Set(m.file)].filter((id) => id !== 'code-app');
  return {
    projects: ids.map((id) => {
      const w = m.workspace[id];
      return {
        id,
        name: w ? `Name ${id}` : null,
        projectType: w ? 'spec' : null,
        status: w ? w.status : 'not-in-workspace',
        confirmed: !!w && m.consents.get(id) === w.path,
      };
    }),
    candidates: Object.keys(m.workspace)
      .filter((id) => !ids.includes(id) && id !== 'code-app')
      .map((id) => ({ id, name: `Name ${id}`, projectType: 'spec' })),
  };
}

beforeEach(() => {
  calls = [];
  listResponse = { projects: [], candidates: [] };
  server = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      const json = (status: number, payload: unknown) =>
        new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
      if (url.endsWith('/code-spec-projects/confirmation') && method === 'PUT') {
        if (!server) return json(200, { data: { confirmedSpecProjects: [], ignored: [] } });
        if (server.failConfirm) return json(500, { error: { code: 'INTERNAL', message: 'registry write failed' } });
        const m = server;
        const { keep, confirm } = body as { keep: string[]; confirm: string[] };
        const next = new Map<string, string>();
        for (const id of keep) if (m.file.includes(id) && m.consents.has(id)) next.set(id, m.consents.get(id)!);
        for (const id of confirm) if (m.file.includes(id) && m.workspace[id]) next.set(id, m.workspace[id]!.path);
        m.consents = next;
        return json(200, { data: { confirmedSpecProjects: [...next.keys()], ignored: [] } });
      }
      if (url.endsWith('/code-spec-projects')) {
        if (server) return json(200, { data: modelResponse(server) });
        return listResponse === 'error'
          ? json(500, { error: { code: 'INTERNAL', message: 'boom' } })
          : json(200, { data: listResponse });
      }
      if (url.endsWith('/config') && method === 'PATCH') {
        const sent = (body as { code?: { specProjects?: string[] } }).code?.specProjects ?? [];
        if (server) server.file = sent;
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
  // As on `/settings`: the frame gets the config from `['config']`, which a save replaces.
  function Page() {
    const { data } = useQuery({ queryKey: ['config'], queryFn: () => config, initialData: config, staleTime: Infinity });
    return createElement(SettingsCardFrame, { card: card!, config: data });
  }
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Page)));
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
        { id: 'r', name: 'Ready one', projectType: 'spec', status: 'ready', confirmed: true },
        { id: 'b', name: null, projectType: 'spec', status: 'building', confirmed: true },
        { id: 'n', name: null, projectType: 'spec', status: 'needs-activation', confirmed: true },
        { id: 'f', name: null, projectType: 'spec', status: 'failed', confirmed: true },
        { id: 'x', name: null, projectType: 'codebase', status: 'no-briefs', confirmed: true },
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

const puts = () => calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/code-spec-projects/confirmation'));
const unconfirmed = (id: string) =>
  host.querySelector(`[data-spec-project="${id}"] [data-unconfirmed]`)?.textContent ?? null;
const confirmButton = (id: string) =>
  host.querySelector(`[data-spec-project="${id}"] [data-confirm]`) as HTMLButtonElement | null;
const confirmError = () => host.querySelector('[data-testid="spec-projects-confirm-error"]')?.textContent ?? null;

async function clickConfirm(id: string): Promise<void> {
  const b = confirmButton(id);
  expect(b, `the Confirm action of ${id}`).not.toBeNull();
  await act(async () => {
    b!.click();
  });
  await flush();
}

/** The model of a workspace with three ready spec projects; `spec-a` on the list and confirmed. */
function twoSpecsModel(overrides: Partial<ServerModel> = {}): ServerModel {
  return {
    file: ['spec-a'],
    workspace: {
      'spec-a': { path: 'specs/a', status: 'ready' },
      'spec-b': { path: 'specs/b', status: 'ready' },
    },
    consents: new Map([['spec-a', 'specs/a']]),
    failConfirm: false,
    ...overrides,
  };
}

describe('#spec-projects card — confirmation on this machine (M64 5ckbmtvt, 2.1.95)', () => {
  it('[section:sgayj9tv] the card note says the agent reads only confirmed spec projects', async () => {
    server = twoSpecsModel();
    await renderCard(server.file);
    expect(host.textContent).toContain(
      'Spec projects whose briefs this code project implements. Briefs open in the spec project. The agent reads only spec projects confirmed on this machine.',
    );
  });

  it('[ac:m64-card-unconfirmed-badge] the row of an unconfirmed spec project carries the `Unconfirmed` marker; a confirmed entry and a candidate carry none', async () => {
    server = twoSpecsModel({
      file: ['spec-a', 'spec-c'],
      workspace: {
        'spec-a': { path: 'specs/a', status: 'ready' },
        'spec-b': { path: 'specs/b', status: 'ready' },
        'spec-c': { path: 'specs/c', status: 'building' },
      },
    });
    await renderCard(server.file);
    expect(unconfirmed('spec-c')).toBe('Unconfirmed');
    expect(unconfirmed('spec-a')).toBeNull();
    // spec-b is a candidate, not an entry — nothing to confirm.
    expect(unconfirmed('spec-b')).toBeNull();
    // The status marker stays beside it.
    expect(host.querySelector('[data-spec-project="spec-c"] [data-marker]')!.textContent).toBe('Building');
  });

  it('[ac:m64-card-not-in-workspace-no-confirm] an entry of a project outside the workspace has no `Confirm` action, while an unconfirmed entry in the workspace has one', async () => {
    server = twoSpecsModel({ file: ['ghost', 'spec-b'], consents: new Map() });
    await renderCard(server.file);
    expect(host.querySelector('[data-spec-project="ghost"] [data-marker]')!.textContent).toBe('Not in workspace');
    expect(confirmButton('ghost')).toBeNull();
    expect([...host.querySelectorAll('[data-spec-project="ghost"] button')].map((b) => b.textContent)).not.toContain(
      'Confirm',
    );
    expect(confirmButton('spec-b')!.textContent).toBe('Confirm');
  });

  it('[ac:m64-card-confirm-writes-consent] `Confirm` on a row writes the consent — keep the confirmed ids of the list, confirm this id — and the row reads back confirmed', async () => {
    server = twoSpecsModel({ file: ['spec-a', 'spec-b'] });
    await renderCard(server.file);
    expect(unconfirmed('spec-b')).toBe('Unconfirmed');
    const readsBefore = listReads().length;
    await clickConfirm('spec-b');
    expect(puts()).toHaveLength(1);
    expect(puts()[0]!.url).toBe('/api/projects/code-app/code-spec-projects/confirmation');
    expect(puts()[0]!.body).toEqual({ keep: ['spec-a'], confirm: ['spec-b'] });
    expect(server.consents.get('spec-b')).toBe('specs/b');
    // The write invalidates `['code-spec-projects']`: the list is re-read and the row is confirmed.
    expect(listReads().length).toBeGreaterThan(readsBefore);
    expect(unconfirmed('spec-b')).toBeNull();
    expect(confirmButton('spec-b')).toBeNull();
  });

  it('[ac:m64-card-confirm-no-card-save] `Confirm` on a row does not save the card — no PATCH /api/config, and the card has nothing to save', async () => {
    server = twoSpecsModel({ file: ['spec-a', 'spec-b'] });
    await renderCard(server.file);
    await clickConfirm('spec-b');
    expect(puts()).toHaveLength(1);
    expect(patches()).toHaveLength(0);
    const saveButton = host.querySelector('[data-testid="settings-save-spec-projects"]') as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    expect(server.file).toEqual(['spec-a', 'spec-b']);
  });

  it('[ac:m64-card-add-confirms] adding a project on the card confirms it on this machine — PATCH /api/config with the list first, then the confirmation write with the added id in `confirm`', async () => {
    server = twoSpecsModel();
    await renderCard(server.file);
    await tick('spec-b');
    await save();
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.url}`)).toEqual([
      'PATCH /api/projects/code-app/config',
      'PUT /api/projects/code-app/code-spec-projects/confirmation',
    ]);
    expect(patches()[0]!.body).toEqual({
      code: { specProjects: ['spec-a', 'spec-b'] },
    });
    expect(puts()[0]!.body).toEqual({ keep: ['spec-a'], confirm: ['spec-b'] });
    expect(server.consents.get('spec-b')).toBe('specs/b');
    // Re-read after the write: the added project is a ticked entry of the list, confirmed.
    expect(checkbox('spec-b')!.checked).toBe(true);
    expect(unconfirmed('spec-b')).toBeNull();
    expect(confirmButton('spec-b')).toBeNull();
  });

  it('[ac:m64-card-remove-drops-confirmation] removing a project from the card drops its consent — its id is not in `keep` of the write after the save', async () => {
    server = twoSpecsModel({
      file: ['spec-a', 'spec-b'],
      consents: new Map([
        ['spec-a', 'specs/a'],
        ['spec-b', 'specs/b'],
      ]),
    });
    await renderCard(server.file);
    expect(unconfirmed('spec-b')).toBeNull();
    await tick('spec-b');
    await save();
    expect(patches()[0]!.body).toEqual({ code: { specProjects: ['spec-a'] } });
    expect(puts()).toHaveLength(1);
    expect(puts()[0]!.body).toEqual({ keep: ['spec-a'], confirm: [] });
    expect(server.consents.has('spec-b')).toBe(false);
    expect(server.consents.get('spec-a')).toBe('specs/a');
  });

  it('[ac:m64-card-confirm-error-keeps-row] a failed confirmation write after the list save leaves the added row on the card, with no compensating list write', async () => {
    server = twoSpecsModel({ failConfirm: true });
    await renderCard(server.file);
    await tick('spec-b');
    await save();
    expect(puts()).toHaveLength(1);
    // Only the one PATCH: nothing rolls the list back.
    expect(patches()).toHaveLength(1);
    expect(server.file).toEqual(['spec-a', 'spec-b']);
    // The list as saved and re-read: spec-b is a ticked entry.
    expect(rowIds()).toContain('spec-b');
    expect(checkbox('spec-b')!.checked).toBe(true);
    expect(confirmError()).toBe("Couldn't confirm spec projects. Try again.");
  });

  it('[ac:m64-card-confirm-error-unconfirmed] after a failed confirmation write the added row carries the `Unconfirmed` marker', async () => {
    server = twoSpecsModel({ failConfirm: true });
    await renderCard(server.file);
    await tick('spec-b');
    await save();
    expect(confirmError()).toBe("Couldn't confirm spec projects. Try again.");
    expect(unconfirmed('spec-b')).toBe('Unconfirmed');
    expect(confirmButton('spec-b')).not.toBeNull();
    expect(unconfirmed('spec-a')).toBeNull();
  });

  it('[ac:m64-edge-card-commit-entry-unconfirmed] an entry that came in by a commit (in the file, never confirmed on this machine) is unconfirmed on the card, with `Confirm`', async () => {
    // The file already lists spec-b — no card save added it, so no consent was written.
    server = twoSpecsModel({ file: ['spec-a', 'spec-b'] });
    await renderCard(server.file);
    expect(checkbox('spec-b')!.checked).toBe(true);
    expect(unconfirmed('spec-b')).toBe('Unconfirmed');
    expect(confirmButton('spec-b')).not.toBeNull();
    // Rendering the card writes nothing.
    expect(puts()).toHaveLength(0);
  });

  it('[ac:m64-edge-card-commit-restored-confirmed] an entry removed and restored by commits under the same project path is confirmed on the card', async () => {
    // Removed by a commit: the consent stayed in the registry.
    server = twoSpecsModel({
      file: ['spec-a'],
      consents: new Map([
        ['spec-a', 'specs/a'],
        ['spec-b', 'specs/b'],
      ]),
    });
    // Restored by a commit: the file lists it again; the project still lives at specs/b.
    server.file = ['spec-a', 'spec-b'];
    await renderCard(server.file);
    expect(checkbox('spec-b')!.checked).toBe(true);
    expect(unconfirmed('spec-b')).toBeNull();
    expect(confirmButton('spec-b')).toBeNull();
  });
});
