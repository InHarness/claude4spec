// @vitest-environment happy-dom
/**
 * 2.2.26 (M13 `m13plset`, M33 `m33l8cmd`) — the plugin is the unit of
 * activation, so its slash-commands follow it. After an activation refresh
 * (`refreshPluginActivation`, the server having rebuilt the project context)
 * the client refetches `/_meta/plugin-commands` and registers exactly that set,
 * so the trigger of a plugin that became inactive leaves the open tab's editor
 * without a page reload.
 *
 * The real `boot-plugins.ts`, `lib/api.ts` and `clientPluginHost` run here;
 * `fetch` is the network seam and `registerPluginCommands` is watched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrontendManifestResponse } from '../../shared/plugin-host/frontend-manifest.js';
import type { PluginPartition } from '../../shared/plugin-host/types.js';
import { handleProjectDisposed } from '../lib/project-disposed.js';

const { registerPluginCommands } = vi.hoisted(() => ({ registerPluginCommands: vi.fn() }));

vi.mock('../tiptap/mountFrontend.js', () => ({ mountFrontend: () => {} }));
vi.mock('../tiptap/pluginCommands.js', () => ({ registerPluginCommands }));
vi.mock('./shared-runtime.js', () => ({ sharedRuntimeReady: Promise.resolve() }));

type Win = Window & { __C4S_PROJECT__?: { id: string } };

const router = {} as never;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const manifest: FrontendManifestResponse = { hostApiVersion: '2.1.0', importMap: {}, plugins: [] };
const activation: PluginPartition = {
  plugins: { active: [], disabled: [], filtered: [], unknown: [] },
  types: { active: [], inactive: [] },
};

const kept = { name: 'kept-insert', trigger: 'kept', label: 'Insert Kept', popoverKind: 'kept' };
const off = { name: 'off-insert', trigger: 'off', label: 'Insert Off', popoverKind: 'off' };

let served: Array<typeof kept>;
let fetchMock: ReturnType<typeof vi.fn>;

const commandCalls = () =>
  fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.endsWith('/_meta/plugin-commands'));

async function loadBoot() {
  vi.resetModules();
  const boot = await import('./boot-plugins.js');
  boot.__setPluginEntryImporter(async () => {});
  return boot;
}

beforeEach(() => {
  registerPluginCommands.mockReset();
  served = [kept, off];
  fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.endsWith('/_meta/entities')) return json(200, activation);
    if (url.includes('frontend-manifest')) return json(200, manifest);
    if (url.endsWith('/_meta/plugin-commands')) return json(200, { commands: served });
    return json(404, { error: { code: 'NOT_FOUND', message: url } });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  delete (window as Win).__C4S_PROJECT__;
  vi.unstubAllGlobals();
});

describe('[ac:ac-slash-commandy-pluginu-nieaktywnego-w] the activation refresh re-registers the project\'s slash commands', () => {
  it('[ac:ac-slash-commandy-pluginu-nieaktywnego-w] a plugin that became inactive loses its trigger: the last registration is the active set only', async () => {
    (window as Win).__C4S_PROJECT__ = { id: 'app-spec' };
    const boot = await loadBoot();
    await boot.seedPluginActivation();
    await boot.bootFrontendPlugins(router);
    expect(registerPluginCommands).toHaveBeenLastCalledWith([kept, off]);

    // The plugin contributing `off` was disabled; the server rebuilt the
    // context and the route now lists only the active plugin's command.
    served = [kept];
    fetchMock.mockClear();
    await boot.refreshPluginActivation(router);

    expect(commandCalls()).toEqual(['/api/projects/app-spec/_meta/plugin-commands']);
    expect(registerPluginCommands).toHaveBeenLastCalledWith([kept]);
  });

  it('[ac:ac-slash-commandy-pluginu-nieaktywnego-w] a document without a project asks for no plugin commands', async () => {
    const boot = await loadBoot();
    await boot.refreshPluginActivation(router);

    expect(commandCalls()).toEqual([]);
    expect(registerPluginCommands).not.toHaveBeenCalled();
  });
});

describe('[ac:ac-slash-commandy-pluginu-nieaktywnego-w] project:disposed { reason: \'activation-changed\' } re-registers the slash commands in an open tab', () => {
  /** The wiring `useFileWatcher` gives the event, with the real refresh. */
  function answer(boot: Awaited<ReturnType<typeof loadBoot>>, reason?: 'activation-changed') {
    const reload = vi.fn();
    const invalidateAll = vi.fn();
    let refreshed: Promise<void> = Promise.resolve();
    handleProjectDisposed(reason ? { reason } : {}, {
      reload,
      invalidateAll,
      refreshPluginCommands: () => {
        refreshed = boot.refreshProjectPluginCommands();
      },
    });
    return { reload, invalidateAll, refreshed: () => refreshed };
  }

  it('[ac:ac-slash-commandy-pluginu-nieaktywnego-w] the event refetches /_meta/plugin-commands and registers only the active plugin\'s trigger, without a page reload', async () => {
    (window as Win).__C4S_PROJECT__ = { id: 'app-spec' };
    const boot = await loadBoot();
    await boot.seedPluginActivation();
    await boot.bootFrontendPlugins(router);
    expect(registerPluginCommands).toHaveBeenLastCalledWith([kept, off]);

    // A plugin-blacklist save elsewhere rebuilt the context; the route now
    // lists only the active plugin's command.
    served = [kept];
    fetchMock.mockClear();
    const { reload, invalidateAll, refreshed } = answer(boot, 'activation-changed');
    await refreshed();

    expect(reload).not.toHaveBeenCalled();
    expect(invalidateAll).toHaveBeenCalledTimes(1);
    expect(commandCalls()).toEqual(['/api/projects/app-spec/_meta/plugin-commands']);
    expect(registerPluginCommands).toHaveBeenLastCalledWith([kept]);
  });

  it('a disposal without the activation reason reloads the page and asks for no commands', async () => {
    (window as Win).__C4S_PROJECT__ = { id: 'app-spec' };
    const boot = await loadBoot();
    const { reload, refreshed } = answer(boot);
    await refreshed();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(commandCalls()).toEqual([]);
    expect(registerPluginCommands).not.toHaveBeenCalled();
  });
});
