// @vitest-environment happy-dom
/**
 * 2.1.118 — `ac-odpiecie-koperty-c4s-plugin-frontend-mockups-3`, the FRONTEND
 * half: after the envelope leaves the pool, the ELEMENTS sidebar has no entry
 * for `ui-view` or `design-system`. (The server half — the rebuilt context's
 * `GET /_meta/entities` no longer reports the types active — is in
 * `tests/integration/api/frontend-mockups-pool-removal.test.ts`.)
 *
 * The client never unregisters a frontend module it imported: on
 * `plugin:reloaded` it re-reads `GET /_meta/entities` and applies it
 * (`reloadFrontendPlugins` → `reapplyActivation` → `applyActivation`), and the
 * sidebar composes ELEMENTS over `clientPluginHost.listEntities()`
 * (`composeElementsSlot`, the exact call `Sidebar.tsx` makes). So the entries go
 * through the host's real composition path, fed the partition a context rebuilt
 * without the envelope reports: neither type is in it at all.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@c4s/plugin-runtime', async () => await import('../../runtime/plugin-runtime.js'));
vi.mock('@c4s/plugin-runtime/ui', async () => await import('../../runtime/plugin-runtime-ui.js'));

import { clientPluginHost } from './host.js';
import { composeElementsSlot } from './elements-menu.js';
import type { PluginPartition } from '../../../shared/plugin-host/types.js';
import type { FrontendModule } from './types.js';

/**
 * The envelope's modules are named through variables and loaded in `beforeAll`:
 * the client's own compile does not resolve `@c4s/plugin-runtime` (the
 * envelope's tsconfig does), so none of them is part of this file's static
 * import graph (as in `src/client/runtime/window-facades.render.test.ts`).
 */
const UI_VIEW_MODULE = '../../../../plugins/c4s-plugin-frontend-mockups/src/entity/ui-view/frontend/module.js';
const DESIGN_SYSTEM_MODULE = '../../../../plugins/c4s-plugin-frontend-mockups/src/entity/design-system/frontend/module.js';
const MOCKUPS_IDENTITY = '../../../../plugins/c4s-plugin-frontend-mockups/src/identity.js';

let uiViewModule: FrontendModule;
let designSystemModule: FrontendModule;
let UI_VIEW_TYPE: string;
let DESIGN_SYSTEM_TYPE: string;
/** With the envelope in the pool: both types active. */
let IN_POOL: PluginPartition;
/**
 * After it left the pool: no plugin of the pool contributes the types, so
 * they are in neither set — never `active`.
 */
let OUT_OF_POOL: PluginPartition;

beforeAll(async () => {
  const uiView = (await import(/* @vite-ignore */ UI_VIEW_MODULE)) as { uiViewFrontendModule: unknown };
  const designSystem = (await import(/* @vite-ignore */ DESIGN_SYSTEM_MODULE)) as { designSystemFrontendModule: unknown };
  const identity = (await import(/* @vite-ignore */ MOCKUPS_IDENTITY)) as { UI_VIEW_TYPE: string; DESIGN_SYSTEM_TYPE: string };
  uiViewModule = uiView.uiViewFrontendModule as FrontendModule;
  designSystemModule = designSystem.designSystemFrontendModule as FrontendModule;
  UI_VIEW_TYPE = identity.UI_VIEW_TYPE;
  DESIGN_SYSTEM_TYPE = identity.DESIGN_SYSTEM_TYPE;
  IN_POOL = {
    plugins: { active: ['c4s-plugin-frontend-mockups'], disabled: [], filtered: [], unknown: [] },
    types: { active: [DESIGN_SYSTEM_TYPE, UI_VIEW_TYPE], inactive: [] },
  };
  OUT_OF_POOL = {
    plugins: { active: [], disabled: [], filtered: [], unknown: [] },
    types: { active: [], inactive: [] },
  };
});

const typeEntries = (): string[] =>
  composeElementsSlot(clientPluginHost.listEntities(), undefined)
    .filter((e) => e.kind === 'type')
    .map((e) => (e.kind === 'type' ? e.module.type : ''));

beforeEach(() => {
  clientPluginHost.registerFrontendModule(designSystemModule);
  clientPluginHost.registerFrontendModule(uiViewModule);
  clientPluginHost.applyActivation(null);
});

afterEach(() => {
  clientPluginHost.applyActivation(null);
});

describe('c4s-plugin-frontend-mockups removed from the pool — ELEMENTS (frontend)', () => {
  it('[ac:ac-odpiecie-koperty-c4s-plugin-frontend-mockups-3] after the envelope is removed from the pool, the ELEMENTS sidebar entries of its types disappear', () => {
    clientPluginHost.applyActivation(IN_POOL);
    expect(typeEntries()).toEqual(expect.arrayContaining([UI_VIEW_TYPE, DESIGN_SYSTEM_TYPE]));

    // The activation a context rebuilt without the envelope reports, applied on `plugin:reloaded`.
    clientPluginHost.applyActivation(OUT_OF_POOL);
    expect(typeEntries()).not.toContain(UI_VIEW_TYPE);
    expect(typeEntries()).not.toContain(DESIGN_SYSTEM_TYPE);

    // Also when the team's layout names them: no entry, and a group of only them is gone.
    const laidOut = composeElementsSlot(clientPluginHost.listEntities(), [
      { type: UI_VIEW_TYPE },
      { group: 'Mockups', types: [UI_VIEW_TYPE, DESIGN_SYSTEM_TYPE] },
    ]);
    expect(laidOut.some((e) => e.kind === 'type' && (e.module.type === UI_VIEW_TYPE || e.module.type === DESIGN_SYSTEM_TYPE))).toBe(false);
    expect(laidOut.some((e) => e.kind === 'group' && e.label === 'Mockups')).toBe(false);
  });
});
