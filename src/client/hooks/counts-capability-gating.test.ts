// @vitest-environment happy-dom
/**
 * 2.1.89 — a project without `pages` / `entities` (e.g. `codebase`) does not
 * mount M08 (`/todos`), M14 (`/page-links`) nor `/entities`; the counts hooks
 * must not query those routes there (they would answer 404).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const fx = vi.hoisted(() => ({ capabilities: undefined as string[] | undefined, requests: [] as string[] }));

vi.mock('./useConfig.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./useConfig.js')>();
  const { hasPagesCapability, hasEntitiesCapability } = await import('../lib/capabilities.js');
  return {
    ...real,
    useHasPages: () => hasPagesCapability(fx.capabilities),
    useHasEntities: () => hasEntitiesCapability(fx.capabilities),
  };
});
vi.mock('../lib/api-core.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/api-core.js')>();
  return {
    ...real,
    apiFetch: async (url: string) => {
      fx.requests.push(url);
      return new Response(JSON.stringify({ counts: {}, byPage: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  };
});

import { useEntityCounts } from './useEntityCounts.js';
import { useTodosCounts } from './useTodos.js';
import { usePageLinksCounts } from './usePageLinks.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Counts() {
  useEntityCounts();
  useTodosCounts();
  usePageLinksCounts();
  return null;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  fx.requests = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Counts)));
  });
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

const countsRoutes = () => fx.requests.filter((u) => u.endsWith('/counts')).sort();

describe('counts hooks — capability gating', () => {
  it('a codebase project (the subject `sources` only) queries none of the counts routes', async () => {
    fx.capabilities = ['sources'];
    await render();
    expect(countsRoutes()).toEqual([]);
  });

  it('a spec project queries all three', async () => {
    fx.capabilities = ['pages', 'entities'];
    await render();
    expect(countsRoutes()).toEqual(['/api/entities/counts', '/api/page-links/counts', '/api/todos/counts']);
  });
});
