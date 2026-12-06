// @vitest-environment happy-dom
/**
 * 2.1.120 — the Plugin pool card of the workspace settings page (M33
 * `jz4lgiy7`): every base package of the typed process-level response
 * (`GET /api/_meta/plugins`, DTO `plugins-meta-response`, `mb89ks1x`) shows its
 * status and its code from the dictionary of package statuses (`854vqiup`); a
 * package listed by the workspace but missing from its `node_modules` has its
 * own `skipped` row with `PLUGIN_NOT_INSTALLED`; no project overlay is shown.
 *
 * The element renders for real on a fresh query cache; only `fetch` is stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { PluginPoolElement } from './PluginPoolElement.js';
import { PLUGIN_PACKAGE_STATUS_CODES, type BasePluginsMeta } from '../../lib/api.js';
import { HOST_API_VERSION } from '../../../shared/plugin-host/manifest.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let requests: string[];
let answer: unknown;

/** A base of one package per status, the missing one included. */
const BASE: BasePluginsMeta = {
  hostApiVersion: HOST_API_VERSION,
  packages: [
    { package: '@acme/adr', status: 'loaded', layer: 'base', contributedTypes: ['adr'] },
    {
      package: '@acme/missing',
      status: 'skipped',
      code: 'PLUGIN_NOT_INSTALLED',
      reason: 'not installed in /home/u/ws/node_modules',
      layer: 'base',
    },
    {
      package: '@acme/newer-minor',
      status: 'skipped',
      code: 'PLUGIN_HOST_API_MISMATCH',
      reason: 'hostApiVersion range not satisfied',
      layer: 'base',
    },
    {
      package: '@acme/old-major',
      status: 'incompatible',
      code: 'PLUGIN_HOST_API_MISMATCH',
      reason: 'hostApiVersion major differs',
      layer: 'base',
      migration: { targetHostApiVersion: HOST_API_VERSION, migrations: [], shimAvailable: false },
    } as BasePluginsMeta['packages'][number],
    {
      package: '@acme/broken',
      status: 'failed',
      code: 'PLUGIN_IMPORT_FAILED',
      reason: 'import() threw',
      layer: 'base',
    },
  ],
  types: [{ type: 'adr', state: 'active', origin: { base: '@acme/adr' } }],
};

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function renderCard() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(PluginPoolElement)));
  });
  await flush();
}

const rows = () => [...host.querySelectorAll<HTMLElement>('[data-testid="plugin-pool-package"]')];
const rowOf = (pkg: string) => rows().find((r) => r.getAttribute('data-package') === pkg)!;
const statusOf = (row: HTMLElement) => row.querySelector('[data-testid="plugin-pool-status"]')?.textContent ?? null;
const codeOf = (row: HTMLElement) => row.querySelector('[data-testid="plugin-pool-code"]')?.textContent ?? null;

beforeEach(() => {
  requests = [];
  answer = BASE;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requests.push(String(url));
      if (String(url) === '/api/_meta/plugins') return new Response(JSON.stringify(answer), { status: 200 });
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: String(url) } }), { status: 404 });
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

describe('Plugin pool card — status and code of every base package', () => {
  it('[section:jz4lgiy7] reads the process-level GET /api/_meta/plugins, never a project route', async () => {
    await renderCard();
    expect(requests).toEqual(['/api/_meta/plugins']);
    expect(host.textContent).toContain(`Host API ${HOST_API_VERSION}`);
  });

  it('[section:jz4lgiy7] [section:854vqiup] every base package shows its status and code from the dictionary of package statuses', async () => {
    await renderCard();
    expect(rows().map((r) => r.getAttribute('data-package'))).toEqual(BASE.packages.map((p) => p.package));

    for (const record of BASE.packages) {
      const row = rowOf(record.package);
      expect(statusOf(row), record.package).toBe(record.status);
      expect(row.getAttribute('data-status'), record.package).toBe(record.status);
      if (record.status === 'loaded') {
        // `loaded` carries no code.
        expect(codeOf(row), record.package).toBeNull();
        expect(row.hasAttribute('data-code'), record.package).toBe(false);
      } else {
        expect(codeOf(row), record.package).toBe(record.code);
        expect(row.getAttribute('data-code'), record.package).toBe(record.code);
        // The code belongs to its status in the dictionary.
        expect(PLUGIN_PACKAGE_STATUS_CODES[record.status], record.package).toContain(record.code);
      }
    }
  });

  it('[section:jz4lgiy7] a package listed by the workspace but missing from node_modules has its own skipped row with PLUGIN_NOT_INSTALLED', async () => {
    await renderCard();
    const row = rowOf('@acme/missing');
    expect(row).toBeDefined();
    expect(statusOf(row)).toBe('skipped');
    expect(codeOf(row)).toBe('PLUGIN_NOT_INSTALLED');
    expect(row.textContent).toContain('not installed in /home/u/ws/node_modules');
  });

  it('[section:854vqiup] skipped and incompatible with the same code are told apart; only incompatible points at the migration', async () => {
    await renderCard();
    const skipped = rowOf('@acme/newer-minor');
    const incompatible = rowOf('@acme/old-major');
    expect(statusOf(skipped)).toBe('skipped');
    expect(statusOf(incompatible)).toBe('incompatible');
    expect(codeOf(skipped)).toBe('PLUGIN_HOST_API_MISMATCH');
    expect(codeOf(incompatible)).toBe('PLUGIN_HOST_API_MISMATCH');
    expect(skipped.querySelector('[data-testid="plugin-pool-migration"]')).toBeNull();
    // The migration hint also when its descriptor list is empty; the path is `c4s plugins doctor`.
    const hint = incompatible.querySelector('[data-testid="plugin-pool-migration"]');
    expect(hint).not.toBeNull();
    expect(hint!.textContent).toContain('c4s plugins doctor');
  });

  it('[section:jz4lgiy7] the project overlay never shows on the card', async () => {
    // Even a record of the overlay layer slipped into the answer is not rendered.
    answer = {
      ...BASE,
      packages: [
        ...BASE.packages,
        {
          package: 'local-plugin',
          status: 'skipped',
          code: 'PLUGIN_PROJECT_UNTRUSTED',
          layer: 'overlay',
          trust: 'untrusted',
          origin: '.claude4spec/plugins/local-plugin',
        },
      ],
    };
    await renderCard();
    expect(rows().map((r) => r.getAttribute('data-package'))).not.toContain('local-plugin');
    expect(host.textContent).not.toContain('PLUGIN_PROJECT_UNTRUSTED');
    expect(host.textContent).not.toMatch(/overlay|untrusted|shadow/i);
  });
});
