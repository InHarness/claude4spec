// @vitest-environment happy-dom
/**
 * 2.2.8 (M64 — Code Spec Projects, L17 `sgayj9tv` / `5ckbmtvt`, L5 `t7xz36fk`)
 * — the `#spec-projects` card of a code project, rendered through the real
 * `SettingsCardFrame`, assembled the way `/settings` assembles it
 * (`settingsCards('project', capabilities)`).
 *
 * The card writes the `access` package `releases:read` + `patches:write`
 * (file v6): a save sends PATCH /api/config with the `access` entries of only
 * the targets whose selection changed — the full `allow`, or `null` to delete.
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
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import type { CodeSpecProjectsResponse } from '../../../shared/code-spec-projects.js';
import type { AppConfigAccess } from '../../../shared/app-config.js';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ invalidate: () => Promise.resolve() }),
}));

import { settingsCards } from '../settings/SettingsPage.js';
import { SettingsCardFrame } from '../settings/SettingsCardFrame.js';
import {
  connectedSpecProjects,
  specProjectEntryPatch,
  statusMarker,
  toggleSpecProject,
} from './codeSpecProjectsSettings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = ['sources'];
const PKG = ['releases:read', 'patches:write'];
const pkg = () => ({ allow: [...PKG] });

function configWith(access: AppConfigAccess): ConfigResponse {
  return {
    name: 'code-app',
    projectType: 'codebase',
    capabilities: CODE,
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

/**
 * The server's merge of `access` (M26 `hozcm4w5`, `mergeConfigPatch`): JSON
 * Merge Patch — plain objects merge deeply at every depth, arrays and scalars
 * replace whole, `null` deletes the key (a target, or a cell of a map), a new
 * key is appended.
 */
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

function mergeAccess(stored: AppConfigAccess, patch: Record<string, unknown> | undefined): AppConfigAccess {
  return mergeDeep(stored as Record<string, unknown>, patch ?? {}) as AppConfigAccess;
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
let stored: AppConfigAccess;

beforeEach(() => {
  calls = [];
  stored = {};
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
        stored = mergeAccess(stored, (body as { access?: Record<string, unknown> }).access);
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

/** Renders the `#spec-projects` card of a project with the subject `sources` whose file holds `access`. */
async function renderCard(access: AppConfigAccess): Promise<void> {
  stored = access;
  const card = settingsCards('project', new Set(CODE)).find((c) => c.decl.anchor === 'spec-projects');
  expect(card, 'the #spec-projects card exists with the subject sources').toBeDefined();
  const config = configWith(access);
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
const saveButton = () => host.querySelector('[data-testid="settings-save-spec-projects"]') as HTMLButtonElement;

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
const listReads = () => calls.filter((c) => c.method === 'GET' && c.url.endsWith('/code-spec-projects'));

describe('#spec-projects card writes the access package (M64 5ckbmtvt, 2.2.8)', () => {
  it('[section:5ckbmtvt] 7.3-02: unchecking a project whose entry holds only the package sends `null` for it — the entry is removed — and re-reads the list', async () => {
    listResponse = {
      projects: [
        { id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready' },
        { id: 'spec-b', name: 'Spec B', projectType: 'spec', status: 'ready' },
      ],
      candidates: [],
    };
    await renderCard({ 'spec-a': pkg(), 'spec-b': pkg() });
    expect(checkbox('spec-a')!.checked).toBe(true);
    const readsBefore = listReads().length;
    await tick('spec-a');
    expect(checkbox('spec-a')!.checked).toBe(false);
    await save();
    expect(patches()).toHaveLength(1);
    // The PATCH goes to the current project's config file (its API prefix).
    expect(patches()[0]!.url).toBe('/api/projects/code-app/config');
    // Only the changed target; `spec-b` is untouched.
    expect(patches()[0]!.body).toEqual({ access: { 'spec-a': null } });
    expect(stored).toEqual({ 'spec-b': pkg() });
    // L5 `Stan`: the save invalidates `['code-spec-projects']` — the list is read again.
    expect(listReads().length).toBeGreaterThan(readsBefore);
  });

  it('[section:5ckbmtvt] 7.3-03: checking a project without an entry sends a new entry with allow [releases:read, patches:write], appended at the end', async () => {
    listResponse = {
      projects: [{ id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready' }],
      candidates: [{ id: 'spec-b', name: 'Spec B', projectType: 'spec' }],
    };
    await renderCard({ 'spec-a': pkg(), other: { allow: ['skills:read'] } });
    expect(checkbox('spec-b')!.checked).toBe(false);
    await tick('spec-b');
    expect(checkbox('spec-b')!.checked).toBe(true);
    await save();
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.body).toEqual({ access: { 'spec-b': { allow: ['releases:read', 'patches:write'] } } });
    expect(Object.keys(stored)).toEqual(['spec-a', 'other', 'spec-b']);
  });

  it('[section:5ckbmtvt] unchecking an entry with other cells keeps them (and their context types) — a list is sent full, a map loses the package keys', async () => {
    listResponse = {
      projects: [
        { id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready' },
        { id: 'spec-m', name: 'Spec M', projectType: 'spec', status: 'ready' },
      ],
      candidates: [],
    };
    await renderCard({
      'spec-a': { allow: ['skills:read', 'releases:read', 'patches:write'] },
      'spec-m': { allow: { 'releases:read': [], 'patches:write': [], 'skills:read': ['chat'] } },
    });
    await tick('spec-a');
    await tick('spec-m');
    expect(checkbox('spec-m')!.checked).toBe(false);
    await save();
    expect(patches()[0]!.body).toEqual({
      access: {
        'spec-a': { allow: ['skills:read'] },
        // A map merges deeply on the server: the package cells go as `null`, so they are deleted.
        'spec-m': { allow: { 'releases:read': null, 'patches:write': null } },
      },
    });
    // What the server stores after the deep merge: the other cells, with their context types.
    expect(stored).toEqual({
      'spec-a': { allow: ['skills:read'] },
      'spec-m': { allow: { 'skills:read': ['chat'] } },
    });
  });

  it('[section:5ckbmtvt] unchecking a map entry left with no cell but a `deny` keeps the entry with an empty map', async () => {
    listResponse = {
      projects: [{ id: 'spec-m', name: 'Spec M', projectType: 'spec', status: 'ready' }],
      candidates: [],
    };
    await renderCard({ 'spec-m': { allow: { 'releases:read': [], 'patches:write': [] }, deny: ['pages:read'] } });
    await tick('spec-m');
    await save();
    expect(patches()[0]!.body).toEqual({
      access: { 'spec-m': { allow: { 'releases:read': null, 'patches:write': null } } },
    });
    expect(stored).toEqual({ 'spec-m': { allow: {}, deny: ['pages:read'] } });
  });

  it('[section:88s95dfu] 7.3-01: an entry with only releases:read renders unchecked; checking it adds the missing cell and keeps its place', async () => {
    listResponse = {
      projects: [],
      candidates: [{ id: 'spec-r', name: 'Spec R', projectType: 'spec' }],
    };
    await renderCard({ 'spec-r': { allow: ['releases:read'] }, later: { allow: ['skills:read'] } });
    expect(checkbox('spec-r')!.checked).toBe(false);
    await tick('spec-r');
    await save();
    expect(patches()[0]!.body).toEqual({ access: { 'spec-r': { allow: ['releases:read', 'patches:write'] } } });
    expect(Object.keys(stored)).toEqual(['spec-r', 'later']);
  });

  it('[section:5ckbmtvt] an entry left with `deny` only is kept with an empty `allow`; ticking back to the read drops the edit', async () => {
    listResponse = {
      projects: [{ id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready' }],
      candidates: [],
    };
    await renderCard({ 'spec-a': { allow: [...PKG], deny: ['pages:read'] } });
    await tick('spec-a');
    await tick('spec-a');
    // Back to what the read says — nothing to save.
    expect(saveButton().disabled).toBe(true);
    await tick('spec-a');
    await save();
    expect(patches()[0]!.body).toEqual({ access: { 'spec-a': { allow: [] } } });
  });

  it('[ac:m64-card-omits-current-project] the card offers no row for the current project', async () => {
    listResponse = {
      projects: [{ id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready' }],
      // The route never sends the current project; the card does not offer it either way.
      candidates: [
        { id: 'code-app', name: 'Code app', projectType: 'spec' },
        { id: 'spec-b', name: null, projectType: 'spec' },
      ],
    };
    await renderCard({ 'spec-a': pkg() });
    expect(rowIds()).toEqual(['spec-a', 'spec-b']);
    expect(checkbox('code-app')).toBeNull();
    expect(host.textContent).not.toContain('Code app');
  });

  it('[section:5ckbmtvt] the label is the name, else the id; every status but `ready` has its marker, which blocks nothing; other targets stay untouched', async () => {
    listResponse = {
      projects: [
        { id: 'r', name: 'Ready one', projectType: 'spec', status: 'ready' },
        { id: 'b', name: null, projectType: 'spec', status: 'building' },
        { id: 'n', name: null, projectType: 'spec', status: 'needs-activation' },
        { id: 'f', name: null, projectType: 'spec', status: 'failed' },
        { id: 'x', name: null, projectType: 'codebase', status: 'no-releases' },
        { id: 'ghost', name: null, projectType: null, status: 'not-in-workspace' },
      ],
      candidates: [],
    };
    await renderCard(Object.fromEntries(['r', 'b', 'n', 'f', 'x', 'ghost'].map((id) => [id, pkg()])));
    const marker = (id: string) => host.querySelector(`[data-spec-project="${id}"] [data-marker]`)?.textContent ?? null;
    expect(host.querySelector('[data-spec-project="r"]')!.textContent).toContain('Ready one');
    // `name: null` → the label is the id (beside its marker).
    expect(host.querySelector('[data-spec-project="b"]')!.textContent).toBe('bBuilding');
    expect([marker('r'), marker('b'), marker('n'), marker('f'), marker('x'), marker('ghost')]).toEqual([
      null,
      'Building',
      'Not opened yet',
      'Build failed',
      'No releases',
      'Not in workspace',
    ]);
    expect(statusMarker('not-in-workspace')).toBe('Not in workspace');
    await tick('n');
    await save();
    expect(patches()[0]!.body).toEqual({ access: { n: null } });
    expect(Object.keys(stored)).toEqual(['r', 'b', 'f', 'x', 'ghost']);
  });

  it('[section:5ckbmtvt] with no entry and no candidate the element shows its empty state; a read error shows a message with Retry, which reads again', async () => {
    await renderCard({});
    expect(host.textContent).toContain('No spec projects in this workspace.');
    act(() => root.unmount());
    root = createRoot(host);
    listResponse = 'error';
    await renderCard({});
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

  it('[section:sgayj9tv] the card note names the spec projects whose releases the code project implements', async () => {
    listResponse = { projects: [], candidates: [{ id: 'spec-b', name: 'Spec B', projectType: 'spec' }] };
    await renderCard({});
    expect(host.textContent).toContain('Spec projects whose releases this code project implements.');
    expect(host.textContent).not.toContain('confirmed on this machine');
  });

  it('[section:5ckbmtvt] adding and removing a project is the card save alone — one PATCH /api/config, no other write', async () => {
    listResponse = {
      projects: [
        { id: 'spec-a', name: 'Spec A', projectType: 'spec', status: 'ready' },
        { id: 'spec-c', name: 'Spec C', projectType: 'spec', status: 'ready' },
      ],
      candidates: [{ id: 'spec-b', name: 'Spec B', projectType: 'spec' }],
    };
    await renderCard({ 'spec-a': pkg(), 'spec-c': pkg() });
    await tick('spec-b');
    await tick('spec-c');
    await save();
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.url}`)).toEqual(['PATCH /api/projects/code-app/config']);
    expect(patches()[0]!.body).toEqual({ access: { 'spec-b': { allow: PKG }, 'spec-c': null } });
    expect(calls.some((c) => c.url.includes('/confirmation'))).toBe(false);
  });
});

describe('the package in an access entry (M64 88s95dfu / 5ckbmtvt)', () => {
  it('connected targets hold the whole package less deny, in append order, never "*"', () => {
    expect(
      connectedSpecProjects({
        '*': pkg(),
        c: pkg(),
        r: { allow: ['releases:read'] },
        a: { allow: ['releases:*', 'patches:write'] },
        d: { allow: [...PKG], deny: ['patches:write'] },
        w: { allow: '*' },
      }),
    ).toEqual(['c', 'a', 'w']);
  });

  it('ticking adds the package, unticking removes it and keeps other cells; an empty entry is deleted', () => {
    expect(specProjectEntryPatch(undefined, true)).toEqual({ allow: PKG });
    expect(specProjectEntryPatch({ allow: ['skills:read'] }, true)).toEqual({ allow: ['skills:read', ...PKG] });
    expect(specProjectEntryPatch({ allow: [...PKG] }, false)).toBeNull();
    expect(specProjectEntryPatch({ allow: ['skills:read', ...PKG] }, false)).toEqual({ allow: ['skills:read'] });
    expect(specProjectEntryPatch({ allow: [...PKG], deny: ['pages:read'] }, false)).toEqual({ allow: [] });
    expect(specProjectEntryPatch({ allow: { 'releases:read': [], 'patches:write': [], 'skills:read': ['chat'] } }, false)).toEqual(
      { allow: { 'releases:read': null, 'patches:write': null } },
    );
    expect(specProjectEntryPatch({ allow: { 'releases:read': [], 'patches:write': [] } }, false)).toBeNull();
  });

  it('only targets whose selection changed are in the draft', () => {
    const access: AppConfigAccess = { a: pkg() };
    const once = toggleSpecProject({}, access, ['a'], 'a', false);
    expect(once).toEqual({ a: null });
    expect(toggleSpecProject(once, access, ['a'], 'a', true)).toEqual({});
  });
});
