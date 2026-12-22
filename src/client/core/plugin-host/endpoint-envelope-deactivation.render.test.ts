// @vitest-environment happy-dom
/**
 * 2.1.118 — `ac-endpoint-koperta-wnosi-pelen-vertical-16`, the FRONTEND half:
 * deactivating `endpoint` through `config.entities` withdraws the frontend
 * contributions of its envelope too (the backend half is asserted on a real
 * server host in `plugins/c4s-plugin-api-contracts/test/endpoint-envelope-vertical-slice.test.ts`).
 *
 * ASSUMPTION:dev-0008 — "all contributions" are the TYPE's contributions; the
 * frontend module is one of them, with its routes, its ELEMENTS (sidebar)
 * entry, its chip / card / row renderers and its edit popover.
 *
 * Everything here goes through the host's real composition path: the real
 * `clientPluginHost` singleton, fed the activation state the server reports
 * for `config.entities` (`applyActivation`, as `boot-plugins.ts` does), then
 *  - routes: `mountFrontend(router, clientPluginHost.listEntities())`, the
 *    exact call `main.tsx` / `boot-plugins.ts` make;
 *  - ELEMENTS: `composeElementsSlot(clientPluginHost.listEntities(), …)`, the
 *    exact call `Sidebar.tsx` makes;
 *  - chip / card / row: the host's own entity tags (`single_element` inline and
 *    block, `element_list` block), which resolve a type's slots through
 *    `getEntityDef` → `clientPluginHost.getEntity`;
 *  - edit popover: Alt+click on the chip the host draws in place of `endpoint`'s.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// In the browser a plugin's bare `@c4s/plugin-runtime` resolves through the
// import map to the host's browser leg; the runner's alias would send it to the
// Node barrel, so these two mocks play the import map (as
// `src/client/runtime/window-facades.render.test.ts` does).
vi.mock('@c4s/plugin-runtime', async () => await import('../../runtime/plugin-runtime.js'));
vi.mock('@c4s/plugin-runtime/ui', async () => await import('../../runtime/plugin-runtime-ui.js'));

import { clientPluginHost, categoriseBrokenChip } from './host.js';
import { composeElementsSlot } from './elements-menu.js';
import { mountFrontend } from '../../tiptap/mountFrontend.js';
import { rootRoute } from '../../router.js';
import { getEntityDef, listPickerEntityTypes } from '../../entities/registry.js';
import { SingleElementRender } from '../../xml-markup/tags/references/SingleElement.js';
import { ElementListRender } from '../../xml-markup/tags/references/ElementList.js';
import type { PluginPartition } from '../../../shared/plugin-host/types.js';
import type { FrontendModule } from './types.js';

/**
 * The envelope's modules are named through variables and loaded in `beforeAll`:
 * the client's own compile does not resolve `@c4s/plugin-runtime` (the
 * envelope's tsconfig does), so none of them is part of this file's static
 * import graph (as in `src/client/runtime/window-facades.render.test.ts`).
 */
const ENDPOINT_MODULE = '../../../../plugins/c4s-plugin-api-contracts/src/entity/endpoint/frontend/module.js';
const ENDPOINT_EDIT_POPOVER = '../../../../plugins/c4s-plugin-api-contracts/src/entity/endpoint/frontend/edit-popover.js';
const ENDPOINT_IDENTITY = '../../../../plugins/c4s-plugin-api-contracts/src/identity.js';

/**
 * The envelope's module as the host holds it: the plugin compiles against the
 * published `FrontendModule` contract, the host registry against its own copy.
 */
let endpointModule: FrontendModule;
let ENDPOINT_EDIT_POPOVER_KIND: string;
let ENDPOINT_PATH_PREFIX: string;
let ENDPOINT_TYPE: string;
/** What the server reports when `config.entities` does not list `endpoint`. */
let ENDPOINT_OFF: PluginPartition;
let ENDPOINT_PATHS: string[];

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ ENDPOINT_MODULE)) as { endpointFrontendModule: unknown };
  const popover = (await import(/* @vite-ignore */ ENDPOINT_EDIT_POPOVER)) as { ENDPOINT_EDIT_POPOVER_KIND: string };
  const identity = (await import(/* @vite-ignore */ ENDPOINT_IDENTITY)) as { ENDPOINT_PATH_PREFIX: string; ENDPOINT_TYPE: string };
  endpointModule = mod.endpointFrontendModule as FrontendModule;
  ENDPOINT_EDIT_POPOVER_KIND = popover.ENDPOINT_EDIT_POPOVER_KIND;
  ENDPOINT_PATH_PREFIX = identity.ENDPOINT_PATH_PREFIX;
  ENDPOINT_TYPE = identity.ENDPOINT_TYPE;
  ENDPOINT_OFF = {
    plugins: { active: [], disabled: [], filtered: [], unknown: [] },
    types: { active: ['dto', 'ac'], inactive: [ENDPOINT_TYPE] },
  };
  ENDPOINT_PATHS = [ENDPOINT_PATH_PREFIX, `${ENDPOINT_PATH_PREFIX}/$slug`, `${ENDPOINT_PATH_PREFIX}/$slug/history`];
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * A router stand-in (as in `src/client/tiptap/mountFrontend.test.ts`):
 * `rebuildRouteTree` attaches the combined tree to the real host `rootRoute`,
 * so what got mounted is read off `rootRoute.children`.
 */
const fakeRouter = () =>
  ({
    setRoutes: () => {},
    buildRouteTree: () => [],
    invalidate: () => {},
  }) as never;

/** The paths currently attached under the host root, after a mount. */
function mountedPaths(): string[] {
  const children = (rootRoute as unknown as { children?: unknown[] }).children ?? [];
  return children
    .map((route: unknown) => (route as { options?: { path?: string } }).options?.path)
    .filter((p: string | undefined): p is string => typeof p === 'string');
}

let container: HTMLDivElement;
let root: Root;

async function render(node: ReactNode): Promise<void> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, node));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

beforeEach(() => {
  clientPluginHost.registerFrontendModule(endpointModule);
  clientPluginHost.applyActivation(null);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  clientPluginHost.applyActivation(null);
});

describe('endpoint envelope — deactivated through config.entities (frontend)', () => {
  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-16] deactivating endpoint withdraws the frontend contributions of its envelope: routes, ELEMENTS entry, chip/card/row, edit popover', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Contrast: with `endpoint` active the host composes every one of them.
      expect(clientPluginHost.getEntity(ENDPOINT_TYPE)).toBe(endpointModule);
      expect(getEntityDef(ENDPOINT_TYPE)).toBe(endpointModule);
      mountFrontend(fakeRouter(), clientPluginHost.listEntities());
      expect(mountedPaths()).toEqual(expect.arrayContaining(ENDPOINT_PATHS));
      const onSlot = composeElementsSlot(clientPluginHost.listEntities(), undefined);
      expect(onSlot.some((e) => e.kind === 'type' && e.module.type === ENDPOINT_TYPE)).toBe(true);

      // `config.entities` without `endpoint`: the server's activation state reaches the host.
      clientPluginHost.applyActivation(ENDPOINT_OFF);

      // The module stays registered (available) but is no longer an active type.
      expect(clientPluginHost.getAvailable(ENDPOINT_TYPE)).toBe(endpointModule);
      expect(clientPluginHost.isActive(ENDPOINT_TYPE)).toBe(false);
      expect(clientPluginHost.getEntity(ENDPOINT_TYPE)).toBeNull();
      expect(clientPluginHost.listEntities().map((m) => m.type)).not.toContain(ENDPOINT_TYPE);

      // Routes: the re-mount the host runs after an activation change drops /endpoints, /endpoints/$slug, /endpoints/$slug/history.
      mountFrontend(fakeRouter(), clientPluginHost.listEntities());
      for (const p of ENDPOINT_PATHS) expect(mountedPaths()).not.toContain(p);

      // ELEMENTS: no sidebar entry for `endpoint`, in the default order and when a layout names it.
      const offSlot = composeElementsSlot(clientPluginHost.listEntities(), undefined);
      expect(offSlot.some((e) => e.kind === 'type' && e.module.type === ENDPOINT_TYPE)).toBe(false);
      const laidOut = composeElementsSlot(clientPluginHost.listEntities(), [
        { type: ENDPOINT_TYPE },
        { group: 'API', types: [ENDPOINT_TYPE] },
      ]);
      expect(laidOut.some((e) => e.kind === 'type' && e.module.type === ENDPOINT_TYPE)).toBe(false);
      // A group whose only member is `endpoint` has no visible member, so no entry at all.
      expect(laidOut.some((e) => e.kind === 'group' && e.label === 'API')).toBe(false);

      // Chip / card / row: the host resolves no slots of `endpoint`, and draws its
      // `inactive-plugin` broken chip in place of each.
      expect(getEntityDef(ENDPOINT_TYPE)).toBeNull();
      expect(categoriseBrokenChip(ENDPOINT_TYPE)).toBe('inactive-plugin');
      await render(
        createElement(
          'div',
          null,
          createElement(
            'div',
            { 'data-slot': 'chip' },
            createElement(SingleElementRender, { name: 'single_element', attrs: { type: ENDPOINT_TYPE, slug: 'get-x' }, variant: 'inline' }),
          ),
          createElement(
            'div',
            { 'data-slot': 'card' },
            createElement(SingleElementRender, { name: 'single_element', attrs: { type: ENDPOINT_TYPE, slug: 'get-x' }, variant: 'block' }),
          ),
          createElement(
            'div',
            { 'data-slot': 'row' },
            createElement(ElementListRender, { name: 'element_list', attrs: { type: ENDPOINT_TYPE, slugs: 'get-x' }, variant: 'block' }),
          ),
        ),
      );
      for (const slot of ['chip', 'card', 'row']) {
        const el = container.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
        expect(el.querySelector('[data-broken-category="inactive-plugin"]'), slot).not.toBeNull();
        // `endpoint`'s own renderers draw a <button> (chip, card, row); none is there.
        expect(el.querySelector('button'), slot).toBeNull();
      }

      // Edit popover: Alt+click where the chip stands opens no `endpoint-edit`, and
      // the host's element picker no longer offers `endpoint`.
      const chip = container.querySelector<HTMLElement>('[data-slot="chip"] [data-broken-category]')!;
      await act(async () => {
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(document.querySelector(`[data-plugin="${ENDPOINT_EDIT_POPOVER_KIND}"]`)).toBeNull();
      expect(listPickerEntityTypes('element')).not.toContain(ENDPOINT_TYPE);
    } finally {
      warn.mockRestore();
    }
  });
});
