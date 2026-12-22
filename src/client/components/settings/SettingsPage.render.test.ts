// @vitest-environment happy-dom
/**
 * 2.1.21 (M26 — ui-view `settings-page`, L17 `7f76eszm`): `/settings` is ONE
 * vertical stack of cards assembled from the declared card and element tables
 * plus the implementor's own cards (About, Index status) — 2.1.58: only the
 * cards of scope `project`; the `workspace` ones stand on `/workspace/settings`. There is no plugin
 * settings channel any more: no generated `#plugin-<name>` cards, and the page
 * never asks the plugin host for settings sections.
 *
 * The card frame is stubbed — what each card renders inside is pinned by the
 * owning modules' tests (`catalog.test.ts`); this test pins the page composition.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConfigResponse } from '../../lib/api.js';
import type { AssembledCard } from './registry.js';

vi.mock('./SettingsCardFrame.js', async () => {
  const { createElement: h } = await import('react');
  return {
    SettingsCardFrame: ({ card }: { card: AssembledCard }) =>
      h('section', { id: card.decl.anchor, 'data-card': card.decl.anchor, 'data-group': card.decl.group }, card.decl.title),
  };
});

import { SettingsPage, staticSettingsContributions } from './SettingsPage.js';
import { assembleSettings } from './registry.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONFIG = {
  name: 'demo',
  description: null,
  roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }],
  writingStyle: null,
  writingStyleUnavailable: null,
  language: null,
  onboarding: { completed: true },
  agent: {
    claudeUsePreset: false,
    conversationalLanguage: null,
    allowedPaths: [],
    disallowedPaths: [],
    disableDirectFilesystemAccess: true,
  },
  $schemaVersion: 4,
  configHash: 'h',
} as unknown as ConfigResponse;

let host: HTMLDivElement;
let root: Root;
let fetched: string[];

beforeEach(() => {
  fetched = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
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

async function render(config: ConfigResponse = CONFIG): Promise<string[]> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['config'], config);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(SettingsPage)));
  });
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
  return [...host.querySelectorAll('[data-card]')].map((el) => el.getAttribute('data-card')!);
}

describe('SettingsPage — composition without a plugin settings channel (2.1.21)', () => {
  it('[entity:settings-page] renders one stack of the declared cards in group → weight order, with no group headings and no generated plugin cards', async () => {
    const anchors = await render();
    const expected = assembleSettings(staticSettingsContributions(), 'project').map((c) => c.decl.anchor);
    expect(anchors).toEqual(expected);
    // The implementor's own diagnostic cards are part of the stack.
    expect(anchors).toContain('about');
    expect(anchors).toContain('index-status');
    // One stack: the only heading on the page is its title — groups order, they do not head.
    expect([...host.querySelectorAll('h1, h2, h3')].map((h) => h.textContent)).toEqual(['Settings']);
    // No `#plugin-<name>` card — and the pool card is a workspace card now.
    expect(anchors.filter((a) => a.startsWith('plugin-'))).toEqual([]);
  });

  it('[ac:ac-strona-ustawien-projektu-settings-nie] the project settings page (/settings) renders no card of scope workspace', async () => {
    const anchors = await render();
    const workspaceCards = staticSettingsContributions()
      .flatMap((c) => c.cards ?? [])
      .filter((c) => c.scope === 'workspace')
      .map((c) => c.anchor);
    // The registry does hold workspace cards (Appearance, Plugin pool)…
    expect(workspaceCards).toEqual(expect.arrayContaining(['appearance', 'plugin-pool']));
    // …and none of them is on the page, while the project cards are.
    expect(anchors.length).toBeGreaterThan(0);
    for (const anchor of workspaceCards) expect(anchors, anchor).not.toContain(anchor);
    expect(host.querySelector('#appearance')).toBeNull();
    expect(host.querySelector('#plugin-pool')).toBeNull();
    // 2.2.26 (M13 `4ckqwi8t`): the project page's `#plugins` card reads the PROJECT's
    // `GET /api/projects/:id/_meta/plugins` (through the project prefix), never the
    // process-level base diagnostics of the workspace card: no plain `fetch` of it
    // outside a project document, and every pool read the page makes goes through `apiFetch`.
    const { API_BASE } = await import('../../lib/api-core.js');
    for (const url of fetched.filter((u) => u.includes('_meta/plugins'))) expect(url).toBe(`${API_BASE}/_meta/plugins`);
    expect(anchors).toContain('plugins');
  });

  it('[section:7f76eszm] the card registry is the declared cards plus About and Index status — nothing is generated for plugins, and the page never asks for plugin settings', async () => {
    const anchors = await render();
    const declared = staticSettingsContributions()
      .flatMap((c) => c.cards ?? [])
      .filter((c) => (c.scope ?? 'project') === 'project')
      .map((c) => c.anchor);
    expect(new Set(anchors)).toEqual(new Set(declared));
    expect(anchors).toHaveLength(declared.length);
    expect(fetched.some((url) => url.includes('plugin-settings'))).toBe(false);
  });
});

describe('SettingsPage — the remote account and the workspace settings link (2.1.142, M24/M26)', () => {
  it('[ac:ac-karta-user-section-nie-renderuje-sie] the `#user-section` card does not render on /settings', async () => {
    const anchors = await render();
    expect(anchors).not.toContain('user-section');
    expect(host.querySelector('#user-section')).toBeNull();
    expect(fetched.some((url) => url.includes('remote-account'))).toBe(false);
  });

  it('[ac:ac-strona-settings-ma-link-prowadzacy-do] [section:m26route] the /settings page has a `Workspace settings` link leading to /workspace/settings', async () => {
    await render();
    const link = host.querySelector<HTMLAnchorElement>('[data-testid="workspace-settings-link"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toBe('Workspace settings');
    expect(link!.getAttribute('href')).toBe('/workspace/settings');
  });
});

describe('SettingsPage — the active registry of the project type (2.1.77, M01 m26psec)', () => {
  it('[ac:ac-projekt-typu-skill-nie-ma-na-stronie] a `skill` project has no `#directories` card on the settings page', async () => {
    const skill = await render({ ...CONFIG, projectType: 'skill', capabilities: ['skill-exposure'] } as ConfigResponse);
    expect(skill).toContain('project');
    expect(skill).not.toContain('directories');
    expect(host.querySelector('#directories')).toBeNull();
    // A Specification project (with `multi-root`) has it — the card set follows the capability set.
    act(() => root.unmount());
    root = createRoot(host);
    const spec = await render({ ...CONFIG, projectType: 'spec', capabilities: ['briefs', 'entities', 'multi-root'] } as ConfigResponse);
    expect(spec).toContain('directories');
  });

  it('[ac:ac-strona-ustawien-projektu-nie-renderuj] the project settings page does not render a card whose required capability the project lacks — `#sidebar-menu` (requires `entities`) in a `skill` project, while `#plugins` stays', async () => {
    // The card declares the requirement (M13 `4ckqwi8t`, `j03nl2kr`), and so
    // does its element; the former `#entities` card is gone.
    const cards = staticSettingsContributions().flatMap((c) => c.cards ?? []);
    expect(cards.find((c) => c.anchor === 'entities')).toBeUndefined();
    const sidebarMenuCard = cards.find((c) => c.anchor === 'sidebar-menu');
    expect(sidebarMenuCard?.requires).toEqual(['entities']);
    const elements = staticSettingsContributions().flatMap((c) => c.elements ?? []).filter((e) => e.card === 'sidebar-menu');
    expect(elements.map((e) => e.id).sort()).toEqual(['sidebar-menu']);
    for (const e of elements) expect(e.requires, e.id).toEqual(['entities']);

    const skill = await render({ ...CONFIG, projectType: 'skill', capabilities: ['skill-exposure'] } as ConfigResponse);
    expect(skill).not.toContain('sidebar-menu');
    expect(host.querySelector('#sidebar-menu')).toBeNull();
    // Without the `entities` subject `#plugins` (the plugin blacklist key) stays.
    expect(skill).toContain('plugins');
    // A project with the capability renders it.
    act(() => root.unmount());
    root = createRoot(host);
    const spec = await render({ ...CONFIG, projectType: 'spec', capabilities: ['briefs', 'entities', 'multi-root'] } as ConfigResponse);
    expect(spec).toContain('sidebar-menu');
    expect(spec).not.toContain('entities');
  });
});
