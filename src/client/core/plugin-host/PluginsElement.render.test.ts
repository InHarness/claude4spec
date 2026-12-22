// @vitest-environment happy-dom
/**
 * 2.2.26 (M13 `4ckqwi8t`, `m26esec`, `m13actv0`) — the `Plugins` element of the
 * `#plugins` card: a multiselect over the project's effective pool whose stored
 * value is the INVERSE of the selection (`DISABLED_PLUGINS_KEY`).
 *
 * Rendered for real: the `#plugins` card as the host declares it
 * (`SettingsCardFrame` over `PLUGIN_HOST_SETTINGS`). Only the network (`fetch`),
 * the router's `useRouter` and the activation refresh run after a save are
 * stubbed. The options come from the per-project `_meta/plugins` answer, the
 * state from the `_meta/entities` partition; the server half — what
 * `PATCH /config` writes to the file — is pinned in
 * `src/server/routes/config.route.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PluginPartition } from '../../../shared/plugin-host/types.js';
import type { ConfigResponse, ProjectPluginsMeta } from '../../lib/api.js';
import { DISABLED_PLUGINS_KEY } from '../../../server/core/plugin-host/disabled-plugins.js';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({}),
}));

const { refreshPluginActivation } = vi.hoisted(() => ({ refreshPluginActivation: vi.fn(async () => {}) }));
vi.mock('../../runtime/boot-plugins.js', () => ({ refreshPluginActivation }));

import { SettingsCardFrame } from '../../components/settings/SettingsCardFrame.js';
import { assembleSettings } from '../../components/settings/registry.js';
import { useConfig } from '../../hooks/useConfig.js';
import { PLUGIN_HOST_SETTINGS } from './pluginSettings.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONTRACTS = '@c4s/plugin-api-contracts';
const STYLE = '@c4s/plugin-style-guide';
const BROKEN = '@acme/broken-plugin';
const GHOST = 'ghost-plugin';

/** The per-project pool diagnostics: two loaded base plugins and a failed one. */
const POOL: ProjectPluginsMeta = {
  localPluginsPresent: false,
  trust: undefined,
  packages: [
    { package: CONTRACTS, status: 'loaded', manifestName: CONTRACTS, layer: 'base' },
    { package: STYLE, status: 'loaded', manifestName: STYLE, layer: 'base' },
    { package: BROKEN, status: 'failed', code: 'PLUGIN_IMPORT_FAILED', layer: 'base' },
  ],
};

/** The context's partition over the config below. */
const PARTITION: PluginPartition = {
  plugins: {
    active: [CONTRACTS],
    disabled: [],
    filtered: [{ name: STYLE, reason: 'Writing style not selected' }],
    unknown: [
      { name: BROKEN, status: 'failed' },
      { name: GHOST, status: 'unknown' },
    ],
  },
  types: { active: [], inactive: [] },
};

let host: HTMLDivElement;
let root: Root;
/** Every request the page made: method and URL. */
let requests: Array<[string, string]>;
/** Every PATCH body the card sent, in order. */
let patches: Array<Record<string, unknown>>;
let stored: ConfigResponse;

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

beforeEach(() => {
  requests = [];
  patches = [];
  refreshPluginActivation.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push([method, url]);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (url.endsWith('/config') && method === 'PATCH') {
        const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
        patches.push(body);
        stored = { ...stored, ...body } as ConfigResponse;
        return json(stored);
      }
      if (url.endsWith('/config')) return json(stored);
      if (url.includes('_meta/entities')) return json(PARTITION);
      if (url.includes('_meta/plugins')) return json(POOL);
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

const [PLUGINS_CARD] = assembleSettings([PLUGIN_HOST_SETTINGS], 'project').filter((c) => c.decl.anchor === 'plugins');

function Page() {
  const { data } = useConfig();
  return data ? createElement(SettingsCardFrame, { card: PLUGINS_CARD!, config: data }) : null;
}

async function render() {
  stored = {
    name: 'demo',
    configHash: 'h',
    agent: {},
    [DISABLED_PLUGINS_KEY]: [BROKEN, GHOST],
  } as unknown as ConfigResponse;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['config'], stored);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Page)));
  });
  await flush();
}

const row = (name: string) => host.querySelector<HTMLElement>(`[data-plugin="${name}"]`);
const box = (name: string) => row(name)?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;
async function click(name: string) {
  const b = box(name);
  expect(b, `checkbox of ${name}`).not.toBeNull();
  await act(async () => {
    b!.click();
  });
}
async function save() {
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-testid="settings-save-plugins"]')!.click();
  });
  await flush();
}

describe('#plugins card — the Plugins element (M13 4ckqwi8t)', () => {
  it('[section:4ckqwi8t] lists the effective pool of the project from the per-project _meta/plugins, with the activation of the _meta/entities partition', async () => {
    await render();
    expect(requests).toContainEqual(['GET', '/api/_meta/plugins']);
    expect(requests).toContainEqual(['GET', '/api/_meta/entities']);
    // Loaded packages are options, ticked when not on the blacklist.
    expect(box(CONTRACTS)!.checked).toBe(true);
    expect(box(CONTRACTS)!.disabled).toBe(false);
    expect(box(STYLE)!.checked).toBe(true);
  });

  it('[ac:ac-odznaczenie-pluginu-na-karcie-plugins] unticking a plugin and saving appends its package name to the blacklist in the PATCH body', async () => {
    await render();
    await click(CONTRACTS);
    expect(box(CONTRACTS)!.checked).toBe(false);
    await save();
    expect(patches).toEqual([{ [DISABLED_PLUGINS_KEY]: [BROKEN, GHOST, CONTRACTS] }]);
    // The saved config holds it; the element reads it back unticked.
    expect((stored as unknown as Record<string, unknown>)[DISABLED_PLUGINS_KEY]).toEqual([BROKEN, GHOST, CONTRACTS]);
    expect(box(CONTRACTS)!.checked).toBe(false);
    // The client host follows the new activation in this tab.
    expect(refreshPluginActivation).toHaveBeenCalledTimes(1);
  });

  it('[ac:ac-plugin-odrzucony-filtrem-aktywacji-ty-2] a plugin rejected by the project type\'s activation filter is ticked, annotated with the filter\'s reason', async () => {
    await render();
    expect(box(STYLE)!.checked).toBe(true);
    expect(row(STYLE)!.getAttribute('data-filtered')).toBe('true');
    expect(row(STYLE)!.querySelector('[data-testid="plugin-filter-reason"]')!.textContent).toBe('Writing style not selected');
    // An active plugin carries no annotation.
    expect(row(CONTRACTS)!.querySelector('[data-testid="plugin-filter-reason"]')).toBeNull();
  });

  it('[section:4ckqwi8t] a blacklist name with an axis-B status or `unknown` is greyed with its status, not editable, and kept in the saved list', async () => {
    await render();
    for (const [name, status] of [
      [BROKEN, 'failed'],
      [GHOST, 'unknown'],
    ] as const) {
      expect(row(name)!.getAttribute('data-greyed'), name).toBe('true');
      expect(row(name)!.getAttribute('data-status'), name).toBe(status);
      expect(row(name)!.querySelector('[data-testid="plugin-stray-status"]')!.textContent, name).toBe(status);
      expect(box(name)!.disabled, name).toBe(true);
    }
    // Unticking STYLE saves it next to the kept names.
    await click(STYLE);
    await save();
    expect(patches).toEqual([{ [DISABLED_PLUGINS_KEY]: [BROKEN, GHOST, STYLE] }]);
  });

  it('[ac:ac-sekcja-entities-m26-edytuje-wylacznie] the save sends only the plugin blacklist and never writes the pool', async () => {
    await render();
    await click(CONTRACTS);
    await click(STYLE);
    await click(CONTRACTS);
    await save();
    expect(patches).toHaveLength(1);
    expect(Object.keys(patches[0]!)).toEqual([DISABLED_PLUGINS_KEY]);
    expect(patches[0]![DISABLED_PLUGINS_KEY]).toEqual([BROKEN, GHOST, STYLE]);
    // The one write is the config PATCH: the pool diagnostics are only read, and
    // nothing touches the workspace's plugin list or the trust decision.
    const writes = requests.filter(([method]) => method !== 'GET');
    expect(writes).toEqual([['PATCH', '/api/config']]);
    for (const [method, url] of requests) {
      if (url.includes('_meta/plugins') || url.includes('/workspace')) expect(method, url).toBe('GET');
    }
  });
});
