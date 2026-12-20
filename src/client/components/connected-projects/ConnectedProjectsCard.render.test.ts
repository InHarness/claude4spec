// @vitest-environment happy-dom
/**
 * 2.2.18 (M76 — Project Type: Agent, L17 `4z1phtu4`, L5 `84ym0bfl`) — the
 * `#connected-projects` card of an agent project, rendered through the real
 * `SettingsCardFrame`, assembled the way `/settings` assembles it.
 *
 * The card writes the `access` package `pages:read` + `entities:read` +
 * `threads:dispatch` + `workflow-runs:dispatch`: a save sends PATCH
 * /api/config with the `access` entries of only the targets whose selection
 * changed — the full `allow`, or `null` to delete — then invalidates the
 * project's configuration.
 *
 * The current project is `agent-app` (`window.__C4S_PROJECT__`, set before the
 * API base is computed). The fetch stub answers `GET /api/workspace/projects`
 * and `PATCH /api/config`, and records every request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'agent-app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import type { ListProjectsResponse } from '../../../shared/list-projects-response.js';
import type { AppConfigAccess } from '../../../shared/app-config.js';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ invalidate: () => Promise.resolve() }),
}));

import { settingsCards } from '../settings/SettingsPage.js';
import { SettingsCardFrame } from '../settings/SettingsCardFrame.js';
import {
  CONNECTED_PROJECTS_EMPTY,
  NOT_IN_WORKSPACE,
  connectedProjectChoices,
  connectedTargets,
  toggleConnectedProject,
} from './connectedProjectsSettings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AGENT = ['pages', 'entities', 'plans'];
const PKG = ['pages:read', 'entities:read', 'threads:dispatch', 'workflow-runs:dispatch'];
const OTHERS = {
  'pages:read': 'pick',
  'entities:read': 'pick',
  'threads:dispatch': 'pick',
  'workflow-runs:dispatch': 'pick',
  'skills:read': 'pick',
  'consultations:dispatch': 'open',
  'workflow:dispatch': 'open',
};
const pkg = () => ({ allow: [...PKG] });

function configWith(access: AppConfigAccess): ConfigResponse {
  return {
    name: 'agent-app',
    projectType: 'agent',
    capabilities: AGENT,
    others: OTHERS,
    roots: [],
    writingStyle: null,
    writingStyleUnavailable: null,
    access,
    $schemaVersion: 6,
    configHash: 'h',
  } as unknown as ConfigResponse;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The server's JSON Merge Patch of `access` (M26 `hozcm4w5`): `null` deletes, a new key is appended. */
function mergeDeep(stored: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...stored };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete out[key];
    else if (isPlainObject(value)) out[key] = mergeDeep(isPlainObject(out[key]) ? out[key] : {}, value);
    else out[key] = value;
  }
  return out;
}

interface Call {
  method: string;
  url: string;
  body: unknown;
}

let host: HTMLDivElement;
let root: Root;
let calls: Call[];
let listResponse: ListProjectsResponse | 'error';
let stored: AppConfigAccess;
let qc: QueryClient;

beforeEach(() => {
  calls = [];
  stored = {};
  listResponse = { workspace: 'ws', projects: [] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      const json = (status: number, payload: unknown) =>
        new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
      if (url.endsWith('/api/workspace/projects')) {
        return listResponse === 'error'
          ? json(500, { error: { code: 'INTERNAL', message: 'boom' } })
          : json(200, { data: listResponse });
      }
      if (url.endsWith('/config') && method === 'PATCH') {
        stored = mergeDeep(stored as Record<string, unknown>, (body as { access?: Record<string, unknown> }).access ?? {}) as AppConfigAccess;
        return json(200, configWith(stored));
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

/** Renders the `#connected-projects` card of an agent project whose file holds `access`. */
async function renderCard(access: AppConfigAccess): Promise<void> {
  stored = access;
  const config = configWith(access);
  const card = settingsCards('project', new Set(AGENT)).find((c) => c.decl.anchor === 'connected-projects');
  expect(card, 'the #connected-projects card is registered').toBeDefined();
  expect(card!.decl.visible!(config)).toBe(true);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['config'], config);
  function Page() {
    const { data } = useQuery({
      queryKey: ['config'],
      queryFn: () => configWith(stored),
      initialData: config,
      staleTime: Infinity,
    });
    return createElement(SettingsCardFrame, { card: card!, config: data });
  }
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Page)));
  });
  await flush();
}

const rowIds = () =>
  [...host.querySelectorAll('[data-connected-project]')].map((el) => el.getAttribute('data-connected-project'));
const checkbox = (id: string) =>
  host.querySelector(`[data-connected-project="${id}"] input[type="checkbox"]`) as HTMLInputElement | null;
const saveButton = () => host.querySelector('[data-testid="settings-save-connected-projects"]') as HTMLButtonElement;
const marker = (id: string) =>
  host.querySelector(`[data-connected-project="${id}"] [data-marker]`)?.textContent ?? null;

async function tick(id: string): Promise<void> {
  await act(async () => {
    checkbox(id)!.click();
  });
}

async function save(): Promise<void> {
  expect(saveButton().disabled).toBe(false);
  await act(async () => {
    saveButton().click();
  });
  await flush();
}

const patches = () => calls.filter((c) => c.method === 'PATCH' && c.url.endsWith('/config'));
const listReads = () => calls.filter((c) => c.method === 'GET' && c.url.endsWith('/api/workspace/projects'));

describe('#connected-projects card writes the access package (M76 4z1phtu4, 2.2.18)', () => {
  it('[ac:ac-zaznaczenie-projektu-na-karcie-connec] checking a project without an entry sends access.<id>.allow with the four cells of the package, appended at the end of the relation, then invalidates the config', async () => {
    listResponse = {
      workspace: 'ws',
      projects: [
        { id: 'spec-a', name: 'Spec A' },
        { id: 'code-b', name: 'Code B' },
      ],
    };
    await renderCard({ 'spec-a': pkg(), other: { allow: ['skills:read'] } });
    expect(checkbox('spec-a')!.checked).toBe(true);
    expect(checkbox('code-b')!.checked).toBe(false);
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await tick('code-b');
    expect(checkbox('code-b')!.checked).toBe(true);
    await save();
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.url).toBe('/api/projects/agent-app/config');
    expect(patches()[0]!.body).toEqual({
      access: { 'code-b': { allow: ['pages:read', 'entities:read', 'threads:dispatch', 'workflow-runs:dispatch'] } },
    });
    expect(Object.keys(stored)).toEqual(['spec-a', 'other', 'code-b']);
    // L5 `Stan`: the save invalidates the project's configuration.
    expect(invalidate.mock.calls.some(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(['config']))).toBe(true);
  });

  it('[ac:ac-zaznaczenie-projektu-na-karcie-connec] checking a target whose entry has part of the package adds the missing cells and keeps its other cells and its place', async () => {
    listResponse = { workspace: 'ws', projects: [{ id: 'spec-a', name: 'Spec A' }, { id: 'later' }] };
    await renderCard({ 'spec-a': { allow: ['skills:read', 'pages:read'] }, later: pkg() });
    expect(checkbox('spec-a')!.checked).toBe(false);
    await tick('spec-a');
    await save();
    expect(patches()[0]!.body).toEqual({ access: { 'spec-a': { allow: ['skills:read', ...PKG] } } });
    expect(Object.keys(stored)).toEqual(['spec-a', 'later']);
  });

  it('[ac:ac-zaznaczenie-projektu-na-karcie-connec] unchecking takes the package off: an entry left with nothing goes as `null`, one with other cells keeps them; untouched targets are not sent', async () => {
    listResponse = {
      workspace: 'ws',
      projects: [
        { id: 'only-pkg', name: 'Only package' },
        { id: 'with-skills', name: 'With skills' },
        { id: 'with-deny', name: 'With deny' },
        { id: 'kept', name: 'Kept' },
      ],
    };
    await renderCard({
      'only-pkg': pkg(),
      'with-skills': { allow: ['skills:read', ...PKG] },
      'with-deny': { allow: [...PKG], deny: ['consultations:dispatch'] },
      kept: pkg(),
    });
    await tick('only-pkg');
    await tick('with-skills');
    await tick('with-deny');
    await save();
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.body).toEqual({
      access: {
        'only-pkg': null,
        'with-skills': { allow: ['skills:read'] },
        'with-deny': { allow: [] },
      },
    });
    expect(stored).toEqual({
      'with-skills': { allow: ['skills:read'] },
      'with-deny': { allow: [], deny: ['consultations:dispatch'] },
      kept: pkg(),
    });
  });

  it('[section:4z1phtu4] ticking a row back to what the read says leaves nothing to save', async () => {
    listResponse = { workspace: 'ws', projects: [{ id: 'spec-a', name: 'Spec A' }] };
    await renderCard({ 'spec-a': pkg() });
    await tick('spec-a');
    await tick('spec-a');
    expect(checkbox('spec-a')!.checked).toBe(true);
    expect(saveButton().disabled).toBe(true);
  });

  it('[ac:ac-zaznaczenie-projektu-na-karcie-connec] an entry of a target outside the workspace is a row marked `Not in workspace`, which blocks nothing; an entry without any package cell is no row', async () => {
    listResponse = { workspace: 'ws', projects: [{ id: 'spec-a', name: 'Spec A' }] };
    await renderCard({
      ghost: pkg(),
      partial: { allow: ['threads:dispatch'] },
      denied: { deny: ['entities:read'] },
      unrelated: { allow: ['skills:read'] },
    });
    expect(rowIds()).toEqual(['spec-a', 'ghost', 'partial', 'denied']);
    expect(marker('spec-a')).toBeNull();
    expect(marker('ghost')).toBe(NOT_IN_WORKSPACE);
    expect(marker('ghost')).toBe('Not in workspace');
    expect(marker('partial')).toBe('Not in workspace');
    expect(checkbox('ghost')!.checked).toBe(true);
    expect(checkbox('partial')!.checked).toBe(false);
    await tick('ghost');
    await save();
    expect(patches()[0]!.body).toEqual({ access: { ghost: null } });
  });

  it('[ac:ac-zaznaczenie-projektu-na-karcie-connec] the current project and the `"*"` entry are never rows; the label is the name, else the id', async () => {
    listResponse = {
      workspace: 'ws',
      projects: [
        { id: 'agent-app', name: 'This agent' },
        { id: 'spec-a', name: 'Spec A' },
        { id: 'nameless' },
      ],
    };
    await renderCard({ '*': pkg(), 'spec-a': pkg() });
    expect(rowIds()).toEqual(['spec-a', 'nameless']);
    expect(checkbox('agent-app')).toBeNull();
    expect(checkbox('*')).toBeNull();
    expect(host.textContent).not.toContain('This agent');
    expect(host.querySelector('[data-connected-project="spec-a"]')!.textContent).toContain('Spec A');
    expect(host.querySelector('[data-connected-project="nameless"]')!.textContent).toBe('nameless');
    // The `"*"` entry does not tick a row by itself.
    expect(checkbox('nameless')!.checked).toBe(false);
  });

  it('[ac:ac-zaznaczenie-projektu-na-karcie-connec] with no other project and no entry the element shows its empty state; a read error shows a message with Retry, which reads again', async () => {
    listResponse = { workspace: 'ws', projects: [{ id: 'agent-app', name: 'This agent' }] };
    await renderCard({ '*': pkg() });
    expect(host.querySelector('[data-testid="connected-projects-empty"]')).not.toBeNull();
    expect(host.textContent).toContain(CONNECTED_PROJECTS_EMPTY);
    expect(CONNECTED_PROJECTS_EMPTY).toBe('No other projects in this workspace.');
    act(() => root.unmount());
    root = createRoot(host);
    listResponse = 'error';
    await renderCard({});
    const error = host.querySelector('[data-testid="connected-projects-error"]')!;
    expect(error).not.toBeNull();
    const retry = [...error.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!;
    expect(retry).toBeDefined();
    const before = listReads().length;
    await act(async () => {
      retry.click();
    });
    await flush();
    expect(listReads().length).toBe(before + 1);
  });

  it('[section:4z1phtu4] the card shows its note and the element its effect message', async () => {
    listResponse = { workspace: 'ws', projects: [{ id: 'spec-a', name: 'Spec A' }] };
    await renderCard({});
    expect(host.textContent).toContain(
      'Projects this agent reads and dispatches work to. Consultations and workflow descriptions need no connection.',
    );
  });
});

describe('the package of #connected-projects in the relation (M76 4z1phtu4)', () => {
  it('a row is ticked when allow has the whole package less deny, never for "*"', () => {
    expect(
      connectedTargets({
        '*': pkg(),
        a: pkg(),
        p: { allow: ['pages:read'] },
        w: { allow: ['pages:*', 'entities:read', 'threads:dispatch', 'workflow-runs:dispatch'] },
        d: { allow: [...PKG], deny: ['threads:dispatch'] },
      }),
    ).toEqual(['a', 'w']);
  });

  it('rows: workspace projects first, then entries outside it with a package cell; each id once', () => {
    expect(
      connectedProjectChoices(
        { workspace: 'ws', projects: [{ id: 'x', name: 'X' }, { id: 'me' }, { id: 'y' }] },
        { y: pkg(), z: { allow: ['pages:read'] }, '*': pkg(), me: pkg(), s: { allow: ['skills:read'] } },
        'me',
      ),
    ).toEqual([
      { id: 'x', label: 'X', marker: null },
      { id: 'y', label: 'y', marker: null },
      { id: 'z', label: 'z', marker: 'Not in workspace' },
    ]);
  });

  it('only targets whose selection changed are in the draft', () => {
    const access: AppConfigAccess = { a: pkg() };
    const once = toggleConnectedProject({}, access, ['a'], 'a', false);
    expect(once).toEqual({ a: null });
    expect(toggleConnectedProject(once, access, ['a'], 'a', true)).toEqual({});
    expect(toggleConnectedProject({}, access, ['a'], 'b', true)).toEqual({ b: { allow: PKG } });
  });
});
