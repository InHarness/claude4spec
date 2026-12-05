/**
 * 2.1.118 — `ac-ac-koperta-wnosi-pelen-vertical-slice-14`: the `ac` envelope
 * brings an editor extension with the `/ac` slash command.
 *
 * A host-composition test: it drives the host's own lowering of manifest
 * commands into editor slash extensions (`registerPluginCommands` →
 * `getRegisteredSlashCommandsForContext`), so it lives in the host test tree:
 * as an envelope test it would leave its package to reach those host modules.
 * The envelope-only half (the command is declared once, on the manifest) stays
 * in `plugins/c4s-plugin-ac/test/slash-command.test.ts`.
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
const AC_MANIFEST = '../../../plugins/c4s-plugin-ac/src/manifest.js';
const AC_IDENTITY = '../../../plugins/c4s-plugin-ac/src/identity.js';

type PluginCommand = Parameters<typeof registerPluginCommands>[0][number];
let commands: PluginCommand[];
let AC_POPOVER_KIND: string;

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ AC_MANIFEST)) as { manifest: { contributes?: { commands?: PluginCommand[] } } };
  const identity = (await import(/* @vite-ignore */ AC_IDENTITY)) as { AC_POPOVER_KIND: string };
  commands = mod.manifest.contributes?.commands ?? [];
  AC_POPOVER_KIND = identity.AC_POPOVER_KIND;
});

describe('ac envelope — the editor extension with /ac (2.1.118)', () => {
  it('[ac:ac-ac-koperta-wnosi-pelen-vertical-slice-14] the envelope brings an editor slash command /ac that the host routes into the page editor, opening the ac create popover', () => {
    // ASSUMPTION:dev-0007 — the extension is contributed as a manifest command
    // (`contributes.commands`), which the host lowers into an editor extension.
    const ac = commands.find((c) => c.trigger === 'ac');
    expect(ac).toMatchObject({ trigger: 'ac', label: '/ac', popoverKind: AC_POPOVER_KIND });

    // The host's lowering: the manifest commands become editor slash extensions.
    registerPluginCommands(commands);
    const offered = getRegisteredSlashCommandsForContext('page').find((c: { id: string }) => c.id === ac?.name);
    expect(offered).toBeDefined();
    expect(offered?.hint).toBe('observable behavior…');
    expect(offered?.label).toBe('/ac');
    expect(offered?.pluginPopoverKind).toBe(AC_POPOVER_KIND);
  });
});
