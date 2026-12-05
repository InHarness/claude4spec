/**
 * 2.1.118 — `ac-endpoint-koperta-wnosi-pelen-vertical-10`: the `endpoint`
 * envelope brings an editor extension with the `/endpoint` slash command.
 *
 * ASSUMPTION:dev-0010 — the extension is contributed as a manifest command
 * (`contributes.commands`), which the host lowers into an editor slash
 * extension (`registerPluginCommands` → `registerEditorExtension`). The frontend
 * module deliberately declares NO `editorExtensions` slash command: a
 * module-borne duplicate would win the palette and open nothing (see the note
 * in `plugins/c4s-plugin-api-contracts/src/entity/endpoint/frontend/module.tsx`).
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { registerPluginCommands } from './pluginCommands.js';
import { getRegisteredSlashCommandsForContext } from './registry.js';

/**
 * The envelope's modules are named through variables and loaded in `beforeAll`:
 * the client's own compile does not resolve `@c4s/plugin-runtime` (the
 * envelope's tsconfig does), so none of them is part of this file's static
 * import graph (as in `src/client/runtime/window-facades.render.test.ts`).
 */
const ENDPOINT_MANIFEST = '../../../plugins/c4s-plugin-api-contracts/src/manifest.js';
const ENDPOINT_IDENTITY = '../../../plugins/c4s-plugin-api-contracts/src/identity.js';
const ENDPOINT_FRONTEND_MODULE = '../../../plugins/c4s-plugin-api-contracts/src/entity/endpoint/frontend/module.js';

type PluginCommand = Parameters<typeof registerPluginCommands>[0][number];
let manifestCommands: PluginCommand[];
let ENDPOINT_POPOVER_KIND: string;
let moduleExtensions: Array<{ slashCommand?: unknown }>;

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ ENDPOINT_MANIFEST)) as { manifest: { contributes?: { commands?: PluginCommand[] } } };
  const identity = (await import(/* @vite-ignore */ ENDPOINT_IDENTITY)) as { ENDPOINT_POPOVER_KIND: string };
  const frontend = (await import(/* @vite-ignore */ ENDPOINT_FRONTEND_MODULE)) as {
    endpointFrontendModule: { editorExtensions?: Array<{ slashCommand?: unknown }> };
  };
  manifestCommands = mod.manifest.contributes?.commands ?? [];
  ENDPOINT_POPOVER_KIND = identity.ENDPOINT_POPOVER_KIND;
  moduleExtensions = frontend.endpointFrontendModule.editorExtensions ?? [];
});

describe('endpoint envelope — the editor extension with /endpoint (2.1.118)', () => {
  it('[ac:ac-endpoint-koperta-wnosi-pelen-vertical-10] the envelope brings an editor slash command /endpoint that the host routes into the page editor, opening the endpoint create popover', () => {
    const commands = manifestCommands;
    const endpoint = commands.filter((c) => c.trigger === 'endpoint');
    expect(endpoint).toHaveLength(1);
    const cmd = endpoint[0];
    expect(cmd).toMatchObject({ trigger: 'endpoint', label: '/endpoint', popoverKind: ENDPOINT_POPOVER_KIND });
    if (!cmd) throw new Error('the manifest declares no /endpoint command');

    // Declared once: the frontend module carries no slash command of its own.
    expect(moduleExtensions.filter((e) => e.slashCommand)).toHaveLength(0);

    // The host's lowering: the manifest commands become editor slash extensions.
    registerPluginCommands(commands);
    const offered = getRegisteredSlashCommandsForContext('page').find((c: { id: string }) => c.id === cmd.name);
    expect(offered).toBeDefined();
    expect(offered?.label).toBe('/endpoint');
    expect(offered?.hint).toBe('METHOD /path');
    expect(offered?.pluginPopoverKind).toBe(ENDPOINT_POPOVER_KIND);
  });
});
