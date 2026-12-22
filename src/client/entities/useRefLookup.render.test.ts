// @vitest-environment happy-dom
/**
 * M13 `ehqobnjy` / `y32c4i58` / `5yr06jez` — the `refLookup` entry follows the
 * ACTIVITY of the target type's plugin, read from the client host: a value
 * pointing at a type of a plugin inactive in the project is kept as is and
 * resolves to `broken: 'inactive'` without a request; a type nobody registers is
 * `broken: 'unknown'`; an active type answered without the slug is
 * `broken: 'deleted'` — which is how an old value left by a rename while the
 * holder's plugin was inactive draws once that plugin is active again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const state = vi.hoisted(() => ({
  available: new Set<string>(),
  active: new Set<string>(),
  rows: new Map<string, Array<{ slug: string; entity: Record<string, unknown> | null }>>(),
  calls: [] as string[],
  widgetSchema: {
    title: { type: 'string', required: true },
    dtoSlug: { type: 'string', ref: 'dto', onMissing: 'warn', onDelete: 'leave-dangling' },
  },
}));

vi.mock('../core/plugin-host/host.js', () => {
  const moduleOf = (type: string) => ({
    type,
    data: type === 'widget' ? { schema: state.widgetSchema } : { schema: {} },
  });
  return {
    clientPluginHost: {
      getAvailable: (t: string) => (state.available.has(t) ? moduleOf(t) : null),
      getEntity: (t: string) => (state.available.has(t) && state.active.has(t) ? moduleOf(t) : null),
      onRegistryChanged: () => () => {},
      registryVersion: () => 0,
    },
  };
});
vi.mock('../lib/api.js', () => ({
  entitiesApi: {
    getBySlugs: async (type: string, slugs: readonly string[]) => {
      state.calls.push(type);
      return slugs.map((slug) => state.rows.get(type)?.find((r) => r.slug === slug) ?? { slug, entity: null });
    },
  },
}));
vi.mock('../host-ui-kit/actions/EntityRefValue.js', () => ({ ENTITY_REF_FALLBACK_ICON: () => null }));

import { useRefLookup } from './useRefLookup.js';
import type { RefLookupEntry } from '../host-ui-kit/actions/EntityRefValue.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let lookup: ReadonlyMap<string, RefLookupEntry> = new Map();

function Probe({ entities }: { entities: readonly unknown[] }) {
  lookup = useRefLookup('widget', entities);
  return null;
}

async function render(entities: readonly unknown[]) {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe, { entities })));
  });
  // Let the per-type queries settle and the map rebuild.
  for (let i = 0; i < 20 && qc.isFetching() > 0; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  await act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
}

beforeEach(() => {
  state.available = new Set(['widget', 'dto']);
  state.active = new Set(['widget', 'dto']);
  state.rows = new Map();
  state.calls = [];
  lookup = new Map();
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('useRefLookup — broken entries follow plugin activity', () => {
  it('[ac:ac-wartosc-pola-ref-wskazujaca-typ-nieak] a value pointing at a type of an inactive plugin keeps its slug and resolves to broken "inactive" without a request', async () => {
    state.active.delete('dto');
    await render([{ title: 'W', dtoSlug: 'user-dto' }]);

    expect(lookup.get('dto:user-dto')).toMatchObject({ title: 'user-dto', broken: 'inactive' });
    expect(state.calls).toEqual([]);
  });

  it('a value pointing at a type no plugin registers resolves to broken "unknown"', async () => {
    state.available.delete('dto');
    state.active.delete('dto');
    await render([{ title: 'W', dtoSlug: 'user-dto' }]);

    expect(lookup.get('dto:user-dto')).toMatchObject({ title: 'user-dto', broken: 'unknown' });
    expect(state.calls).toEqual([]);
  });

  it('a value of an active target type resolves to the record title', async () => {
    state.rows.set('dto', [{ slug: 'user-dto', entity: { slug: 'user-dto', title: 'UserDto' } }]);
    await render([{ title: 'W', dtoSlug: 'user-dto' }]);

    const entry = lookup.get('dto:user-dto');
    expect(entry).toMatchObject({ title: 'UserDto' });
    expect(entry?.broken).toBeUndefined();
  });

  it('[ac:ac-rename-encji-docelowej-gdy-typ-ze-wsk] after reactivation, the old value a rename left behind renders as broken', async () => {
    // The rename happened while `widget`'s plugin was inactive: its field still
    // holds `user-dto`, while the target now answers only to `account-dto`.
    state.rows.set('dto', [{ slug: 'account-dto', entity: { slug: 'account-dto', title: 'AccountDto' } }]);
    await render([{ title: 'W', dtoSlug: 'user-dto' }]);

    expect(lookup.get('dto:user-dto')).toMatchObject({ title: 'user-dto', broken: 'deleted' });
    expect(lookup.has('dto:account-dto')).toBe(false);
  });
});
