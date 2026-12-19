// @vitest-environment happy-dom
/**
 * 2.1.77 (M52 L17 `1osy2o5r`, L19 `0ay8qh6u`) — the `#skills` card of the
 * settings page by the project type's capability set. The three exposure
 * elements (`Skill name`, `Skill description`, `Entry page`) require
 * `skill-exposure`; `Used skill projects` (and the fork element) exist in every
 * type. The removed exposure toggle and scope choice are on no type's card.
 *
 * 2.2.8 (M52 `qtq9iusb`, M77 `m5rt1n64`): no `Context types` element; "Used
 * skill projects" writes the `access` package `skills:read`, with an `Attach in`
 * map per ticked row — a save sends PATCH /api/config with the `access` entries
 * of only the changed targets.
 *
 * The card is rendered through the real `SettingsCardFrame`, assembled the way
 * `/settings` assembles it (`settingsCards('project', capabilities)`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (window as Window & { __C4S_PROJECT__?: { id: string } }).__C4S_PROJECT__ = { id: 'app' };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import type { AppConfigAccess } from '../../../shared/app-config.js';
import type { ExposedProjectRow } from '../../../shared/spec-skills.js';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ invalidate: () => Promise.resolve() }),
}));

import { settingsCards } from '../settings/SettingsPage.js';
import { SettingsCardFrame } from '../settings/SettingsCardFrame.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The capability sets of the host's types (M58 / M59). */
const SPEC = ['briefs', 'entities', 'multi-root'];
const SKILL = ['skill-exposure'];
/** The Codebase type's set (M61): the subject `sources` only — no `pages`, no `skill-exposure`. */
const CODEBASE = ['sources'];

const REGISTRY = ['chat', 'pages_reader'];

function configWith(extra: Record<string, unknown>, access: AppConfigAccess): ConfigResponse {
  return {
    name: 'demo',
    roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
    writingStyle: null,
    writingStyleUnavailable: null,
    access,
    $schemaVersion: 6,
    configHash: 'h',
    ...extra,
  } as unknown as ConfigResponse;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The server's merge of `access` (M26 `hozcm4w5`): objects deeply, arrays whole, `null` deletes, a new key last. */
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
let rows: ExposedProjectRow[];
let stored: AppConfigAccess;
let extra: Record<string, unknown>;

beforeEach(() => {
  calls = [];
  rows = [];
  stored = {};
  extra = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      const json = (payload: unknown) =>
        new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (url.includes('/spec-skills/exposed-projects')) return json({ data: rows });
      if (url.includes('/api/workspace/project-types')) {
        return json({ types: [{ slug: 'skill', name: 'Skill', description: 'd', icon: 'Sparkles', railLabel: 'Skills' }] });
      }
      if (url.includes('/writing-styles')) return json({ active: null, available: [] });
      if (url.endsWith('/config') && method === 'PATCH') {
        stored = mergeDeep(stored as Record<string, unknown>, (body as { access?: Record<string, unknown> }).access ?? {}) as AppConfigAccess;
        return json(configWith(extra, stored));
      }
      return json({});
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

/** Renders the `#skills` card of a project with that capability set; returns the card's text. */
async function renderSkillsCard(
  capabilities: string[],
  projectType: string,
  contextTypes?: string[],
  access: AppConfigAccess = {},
): Promise<string> {
  const card = settingsCards('project', new Set(capabilities)).find((c) => c.decl.anchor === 'skills');
  expect(card, 'the #skills card exists in every type').toBeDefined();
  extra = { projectType, capabilities, ...(contextTypes ? { contextTypes } : {}) };
  stored = access;
  const config = configWith(extra, access);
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
  return host.textContent ?? '';
}

const useBox = (id: string) => host.querySelector(`input[data-use-project="${id}"]`) as HTMLInputElement | null;
const attachBox = (id: string, value: string) =>
  host.querySelector(`[data-attach-in="${id}"] input[data-attach-value="${value}"]`) as HTMLInputElement | null;
const saveButton = () => host.querySelector('[data-testid="settings-save-skills"]') as HTMLButtonElement;
const patches = () => calls.filter((c) => c.method === 'PATCH' && c.url.endsWith('/config'));

async function click(el: HTMLInputElement | null): Promise<void> {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.click();
  });
}

async function save(): Promise<void> {
  expect(saveButton().disabled).toBe(false);
  await act(async () => {
    saveButton().click();
  });
  await flush();
}

describe('#skills card by the project type (M52, 2.1.77, 2.2.8)', () => {
  it('[ac:ac-karta-skills-projektu-typu-specyfikac] the #skills card of a Specification project has no `Skill name` element', async () => {
    const text = await renderSkillsCard(SPEC, 'spec');
    expect(text).not.toContain('Skill name');
    expect(text).not.toContain('Skill description');
    expect(text).not.toContain('Entry page');
    expect(text).not.toContain('Context types');
    act(() => root.unmount());
    root = createRoot(host);
    expect(await renderSkillsCard(SKILL, 'skill')).toContain('Skill name');
  });

  it('[ac:ac-karta-skills-projektu-typu-specyfikac-2] the #skills card of a Specification project has the `Used skill projects` element', async () => {
    const text = await renderSkillsCard(SPEC, 'spec');
    expect(text).toContain('Used skill projects');
    expect(text).toContain('No project of this workspace is exposed as a skill.');
  });

  it('[section:1osy2o5r] a Skill project\'s card has no `Context types` multiselect (2.2.8)', async () => {
    const text = await renderSkillsCard(SKILL, 'skill', REGISTRY);
    expect(text).toContain('Skill name');
    expect(text).not.toContain('Context types');
    const card = settingsCards('project', new Set(SKILL)).find((c) => c.decl.anchor === 'skills')!;
    expect(card.elements.map((e) => e.id)).not.toContain('skill-context-types');
  });

  it('the removed exposure toggle and scope choice are on no type\'s card; the card carries no note, the Entry page its helper', async () => {
    for (const [caps, type] of [
      [SPEC, 'spec'],
      [SKILL, 'skill'],
      [SKILL, 'writing-style'],
    ] as const) {
      act(() => root.unmount());
      root = createRoot(host);
      const text = await renderSkillsCard([...caps], type);
      expect(text, type).not.toContain('Expose this project as a skill');
      expect(text, type).not.toMatch(/\bScope\b/);
    }
    const card = settingsCards('project', new Set(SKILL)).find((c) => c.decl.anchor === 'skills')!;
    expect(card.decl.description).toBeUndefined();
    expect(card.elements.find((e) => e.id === 'skill-entry')!.help).toBe('Projects that use this one read it live and read-only.');
    expect(card.elements.map((e) => e.id)).not.toContain('skill-exposed');
    expect(card.elements.map((e) => e.id)).not.toContain('skill-scope');
  });
});

describe('#skills — Used skill projects writes the access package skills:read (M52 qtq9iusb, 2.2.8)', () => {
  const BILLING: ExposedProjectRow = { name: 'billing-rules', description: 'b', projectId: 'billing', projectType: 'skill', uses: true, status: 'ok' };
  const LEGAL: ExposedProjectRow = { name: 'legal-terms', description: 'l', projectId: 'legal', projectType: 'skill', uses: false, status: 'ok' };
  const GHOST: ExposedProjectRow = { name: 'ghost', projectId: 'ghost', uses: true, status: 'unavailable' };

  it('[criterion:8.4-06] unchecking a row removes skills:read and keeps the other cells; the save sends only the changed target', async () => {
    rows = [BILLING, LEGAL, GHOST];
    await renderSkillsCard(SPEC, 'spec', REGISTRY, {
      billing: { allow: ['releases:read', 'skills:read'], deny: ['workflow:dispatch'] },
      ghost: { allow: ['skills:read'] },
    });
    expect(useBox('billing')!.checked).toBe(true);
    expect(useBox('legal')!.checked).toBe(false);
    expect(host.querySelector('[data-project-id="ghost"] [data-marker]')?.textContent).toBe('Unavailable');
    expect(host.textContent).not.toContain('Ambiguous');
    await click(useBox('billing'));
    expect(useBox('billing')!.checked).toBe(false);
    expect(host.querySelector('[data-attach-in="billing"]')).toBeNull();
    await save();
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.body).toEqual({ access: { billing: { allow: ['releases:read'] } } });
    expect(stored).toEqual({
      billing: { allow: ['releases:read'], deny: ['workflow:dispatch'] },
      ghost: { allow: ['skills:read'] },
    });
  });

  it('[section:qtq9iusb] unchecking an entry left with no cell deletes it (null); checking a new target appends it with skills:read and no map', async () => {
    rows = [BILLING, LEGAL];
    await renderSkillsCard(SPEC, 'spec', REGISTRY, { billing: { allow: ['skills:read'] }, other: { allow: ['releases:read'] } });
    await click(useBox('billing'));
    await click(useBox('legal'));
    // A newly ticked row: Attach in with every value of the registry.
    expect(REGISTRY.every((v) => attachBox('legal', v)!.checked)).toBe(true);
    await save();
    expect(patches()[0]!.body).toEqual({ access: { billing: null, legal: { allow: ['skills:read'] } } });
    expect(Object.keys(stored)).toEqual(['other', 'legal']);
  });

  it('[section:qtq9iusb] Attach in: a subset writes the map skills:read → values; an empty selection keeps the access without attachment', async () => {
    rows = [BILLING, LEGAL];
    await renderSkillsCard(SPEC, 'spec', REGISTRY, { billing: { allow: ['skills:read'] }, legal: { allow: { 'skills:read': ['chat'] } } });
    expect(attachBox('billing', 'chat')!.checked).toBe(true);
    expect(attachBox('billing', 'pages_reader')!.checked).toBe(true);
    expect(attachBox('legal', 'chat')!.checked).toBe(true);
    expect(attachBox('legal', 'pages_reader')!.checked).toBe(false);
    await click(attachBox('billing', 'pages_reader'));
    await click(attachBox('legal', 'chat'));
    expect(useBox('legal')!.checked).toBe(true);
    await save();
    expect(patches()[0]!.body).toEqual({
      access: {
        billing: { allow: { 'skills:read': ['chat'] } },
        legal: { allow: { 'skills:read': [] } },
      },
    });
    expect(stored).toEqual({
      billing: { allow: { 'skills:read': ['chat'] } },
      legal: { allow: { 'skills:read': [] } },
    });
  });

  it('[section:qtq9iusb] a change undone leaves nothing to save', async () => {
    rows = [BILLING];
    await renderSkillsCard(SPEC, 'spec', REGISTRY, { billing: { allow: ['skills:read'] } });
    expect(saveButton().disabled).toBe(true);
    await click(attachBox('billing', 'chat'));
    expect(saveButton().disabled).toBe(false);
    await click(attachBox('billing', 'chat'));
    expect(saveButton().disabled).toBe(true);
  });
});

/**
 * 2.1.96 (M52 L17 `1osy2o5r`, L19; M62 `k5oiyjgd`) — the `#skills` card of a
 * Codebase project: M52 exists in every type, so the card is there; the
 * exposure elements require `skill-exposure`, which the type does not carry.
 */
describe('#skills card of a Codebase project (M52, 2.1.96)', () => {
  it('[ac:ac-karta-skills-projektu-typu-codebase-m] the #skills card of a Codebase project has the `Used skill projects` element', async () => {
    const text = await renderSkillsCard(CODEBASE, 'codebase', ['code_reader']);
    expect(text).toContain('Skills');
    expect(text).toContain('Used skill projects');
    expect(text).toContain('No project of this workspace is exposed as a skill.');
  });

  it('[ac:ac-karta-skills-projektu-typu-codebase-n] the #skills card of a Codebase project has no `Skill name` element', async () => {
    const text = await renderSkillsCard(CODEBASE, 'codebase', ['code_reader']);
    expect(text).toContain('Used skill projects');
    expect(text).not.toContain('Skill name');
    expect(text).not.toContain('Skill description');
    expect(text).not.toContain('Entry page');
    expect(text).not.toContain('Context types');
    const card = settingsCards('project', new Set(CODEBASE)).find((c) => c.decl.anchor === 'skills')!;
    expect(card.elements.map((e) => e.id)).not.toContain('skill-name');
  });
});
