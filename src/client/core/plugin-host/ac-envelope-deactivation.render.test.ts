// @vitest-environment happy-dom
/**
 * 2.1.118 — `ac-ac-koperta-wnosi-pelen-vertical-slice-9`, the FRONTEND half:
 * deactivating `ac` through `config.entities` withdraws the frontend
 * contributions of its envelope too (the backend half is asserted on a real
 * server host in `plugins/c4s-plugin-ac/test/envelope-vertical-slice.test.ts`).
 *
 * ASSUMPTION:dev-0004 — "all contributions" are the TYPE's contributions; the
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
 *  - edit popover: Alt+click on the chip the host draws in place of `ac`'s.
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
const AC_MODULE = '../../../../plugins/c4s-plugin-ac/src/entity/ac/frontend/module.js';
const AC_EDIT_POPOVER = '../../../../plugins/c4s-plugin-ac/src/entity/ac/frontend/edit-popover.js';
const AC_IDENTITY = '../../../../plugins/c4s-plugin-ac/src/identity.js';

/**
 * The envelope's module as the host holds it: the plugin compiles against the
 * published `FrontendModule` contract, the host registry against its own copy.
 */
let acModule: FrontendModule;
let AC_EDIT_POPOVER_KIND: string;
let AC_PATH_PREFIX: string;
let AC_TYPE: string;
/** What the server reports when `config.entities` does not list `ac`. */
let AC_OFF: PluginPartition;
let AC_PATHS: string[];

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ AC_MODULE)) as { acFrontendModule: unknown };
  const popover = (await import(/* @vite-ignore */ AC_EDIT_POPOVER)) as { AC_EDIT_POPOVER_KIND: string };
  const identity = (await import(/* @vite-ignore */ AC_IDENTITY)) as { AC_PATH_PREFIX: string; AC_TYPE: string };
  acModule = mod.acFrontendModule as FrontendModule;
  AC_EDIT_POPOVER_KIND = popover.AC_EDIT_POPOVER_KIND;
  AC_PATH_PREFIX = identity.AC_PATH_PREFIX;
  AC_TYPE = identity.AC_TYPE;
  AC_OFF = {
    plugins: { active: [], disabled: [], filtered: [], unknown: [] },
    types: { active: ['endpoint', 'dto'], inactive: [AC_TYPE] },
  };
  AC_PATHS = [AC_PATH_PREFIX, `${AC_PATH_PREFIX}/$slug`, `${AC_PATH_PREFIX}/$slug/history`];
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
  clientPluginHost.registerFrontendModule(acModule);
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

describe('ac envelope — deactivated through config.entities (frontend)', () => {
  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-9] deactivating ac withdraws the frontend contributions of its envelope: routes, ELEMENTS entry, chip/card/row, edit popover', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Contrast: with `ac` active the host composes every one of them.
      expect(clientPluginHost.getEntity(AC_TYPE)).toBe(acModule);
      expect(getEntityDef(AC_TYPE)).toBe(acModule);
      mountFrontend(fakeRouter(), clientPluginHost.listEntities());
      expect(mountedPaths()).toEqual(expect.arrayContaining(AC_PATHS));
      const onSlot = composeElementsSlot(clientPluginHost.listEntities(), undefined);
      expect(onSlot.some((e) => e.kind === 'type' && e.module.type === AC_TYPE)).toBe(true);

      // `config.entities` without `ac`: the server's activation state reaches the host.
      clientPluginHost.applyActivation(AC_OFF);

      // The module stays registered (available) but is no longer an active type.
      expect(clientPluginHost.getAvailable(AC_TYPE)).toBe(acModule);
      expect(clientPluginHost.isActive(AC_TYPE)).toBe(false);
      expect(clientPluginHost.getEntity(AC_TYPE)).toBeNull();
      expect(clientPluginHost.listEntities().map((m) => m.type)).not.toContain(AC_TYPE);

      // Routes: the re-mount the host runs after an activation change drops /acs, /acs/$slug, /acs/$slug/history.
      mountFrontend(fakeRouter(), clientPluginHost.listEntities());
      for (const p of AC_PATHS) expect(mountedPaths()).not.toContain(p);

      // ELEMENTS: no sidebar entry for `ac`, in the default order and when a layout names it.
      const offSlot = composeElementsSlot(clientPluginHost.listEntities(), undefined);
      expect(offSlot.some((e) => e.kind === 'type' && e.module.type === AC_TYPE)).toBe(false);
      const laidOut = composeElementsSlot(clientPluginHost.listEntities(), [
        { type: AC_TYPE },
        { group: 'Quality', types: [AC_TYPE] },
      ]);
      expect(laidOut.some((e) => e.kind === 'type' && e.module.type === AC_TYPE)).toBe(false);
      // A group whose only member is `ac` has no visible member, so no entry at all.
      expect(laidOut.some((e) => e.kind === 'group' && e.label === 'Quality')).toBe(false);

      // Chip / card / row: the host resolves no slots of `ac`, and draws its
      // `inactive-plugin` broken chip in place of each.
      expect(getEntityDef(AC_TYPE)).toBeNull();
      expect(categoriseBrokenChip(AC_TYPE)).toBe('inactive-plugin');
      await render(
        createElement(
          'div',
          null,
          createElement(
            'div',
            { 'data-slot': 'chip' },
            createElement(SingleElementRender, { name: 'single_element', attrs: { type: AC_TYPE, slug: 'ac-x' }, variant: 'inline' }),
          ),
          createElement(
            'div',
            { 'data-slot': 'card' },
            createElement(SingleElementRender, { name: 'single_element', attrs: { type: AC_TYPE, slug: 'ac-x' }, variant: 'block' }),
          ),
          createElement(
            'div',
            { 'data-slot': 'row' },
            createElement(ElementListRender, { name: 'element_list', attrs: { type: AC_TYPE, slugs: 'ac-x' }, variant: 'block' }),
          ),
        ),
      );
      for (const slot of ['chip', 'card', 'row']) {
        const el = container.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
        expect(el.querySelector('[data-broken-category="inactive-plugin"]'), slot).not.toBeNull();
        // `ac`'s own renderers draw a <button> (chip, row) or a clickable card; none is there.
        expect(el.querySelector('button'), slot).toBeNull();
      }

      // Edit popover: Alt+click where the chip stands opens no `ac-edit`, and
      // the host's element picker no longer offers `ac`.
      const chip = container.querySelector<HTMLElement>('[data-slot="chip"] [data-broken-category]')!;
      await act(async () => {
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(document.querySelector(`[data-plugin="${AC_EDIT_POPOVER_KIND}"]`)).toBeNull();
      expect(listPickerEntityTypes('element')).not.toContain(AC_TYPE);
    } finally {
      warn.mockRestore();
    }
  });
});
