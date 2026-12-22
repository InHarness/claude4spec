import { PluginPoolElement } from './PluginPoolElement.js';
import { PLUGINS_KEY, PluginsElement } from './PluginsElement.js';
import { ELEMENTS_MENU_KEY, SIDEBAR_MENU_HELP, SidebarMenuElement } from './SidebarMenuElement.js';
import { EFFECT, type SettingsContribution } from '../../components/settings/registry.js';

/**
 * 0.2.113 — what the plugin host declares on the settings pages. Two separate
 * things, kept apart on purpose:
 *
 *  - axis A — which plugins are disabled in this project (the plugin host's
 *    blacklist key, `DISABLED_PLUGINS_KEY`); 2.2.26 (M13 `4ckqwi8t`): the
 *    `#plugins` card edits it as the inverse of a multiselect over the
 *    project's effective pool, and writes nothing else;
 *  - axis B — what the pool CONTAINS; 2.1.58: the Plugin pool card shows the
 *    workspace's base, read-only, on the workspace settings page (M33 `df0ri1ao`).
 *
 * 2.1.21 (M26 `7f76eszm`): there are no generated per-plugin settings cards —
 * plugins contribute no settings fields or elements to the page.
 */
export const PLUGIN_HOST_SETTINGS: SettingsContribution = {
  cards: [
    {
      // 2.2.26 (M13 `4ckqwi8t`, `m26esec`): axis A — the plugins of the project's
      // effective pool `base ∪ overlay` and their activation. No requirement:
      // every project type has plugins.
      anchor: 'plugins',
      title: 'Plugins',
      description:
        "The plugins of this project's pool. Untick a plugin to disable it in this project; the pool itself is the workspace's plugin list and the project's own plugins directory.",
      group: 'Plugins',
      weight: 5,
      owner: 'entity-framework',
      scope: 'project',
    },
    {
      // 2.2.26 (M13 `4ckqwi8t`, `lbqrd6xh`): the ELEMENTS layout editor has its
      // own card; the former `#entities` card is gone. Requires the subject
      // `entities` (M13 `j03nl2kr`): without it the card and `elementsMenu`
      // disappear, while `#plugins` and the plugin blacklist key stay.
      anchor: 'sidebar-menu',
      title: 'Sidebar menu',
      group: 'Project',
      weight: 50,
      owner: 'entity-framework',
      scope: 'project',
      requires: ['entities'],
    },
    {
      anchor: 'plugin-pool',
      title: 'Plugin pool',
      description:
        // M13 `m26esec` / M33 `jz4lgiy7` (2.1.58): the card shows the BASE — the
        // workspace's plugin pool — from the process-level diagnostics; it is
        // on the workspace settings page, so no project overlay is shown here.
        "The base of every project in this workspace: each package of the workspace's plugin list with its load state. Read-only — packages are installed in the workspace's node_modules; a project's overlay lives in its repository.",
      group: 'Plugins',
      weight: 10,
      owner: 'plugin-loader',
      scope: 'workspace',
    },
  ],
  elements: [
    {
      // 2.2.26 (M13 `4ckqwi8t`): the multiselect whose stored value is the
      // inverse of the selection; saved by the card's [Save], the blacklist key only.
      id: 'plugins',
      card: 'plugins',
      weight: 10,
      kind: 'custom',
      owner: 'entity-framework',
      keys: [PLUGINS_KEY],
      label: 'Plugins',
      effectMessage: EFFECT.rebuild,
      component: PluginsElement,
      // The client host follows the new activation in this tab, without a reload.
      afterSave: async () => {
        const { refreshPluginActivation } = await import('../../runtime/boot-plugins.js');
        await refreshPluginActivation();
      },
    },
    {
      // 2.2.26 (M13 `4ckqwi8t`, `lbqrd6xh`): the ELEMENTS layout editor, saved
      // with the `#sidebar-menu` card's shared [Save]. The sidebar follows the
      // save at once — `usePatchConfig` replaces the page's layout seed.
      id: 'sidebar-menu',
      card: 'sidebar-menu',
      weight: 20,
      kind: 'custom',
      owner: 'entity-framework',
      requires: ['entities'],
      keys: [ELEMENTS_MENU_KEY],
      label: 'Sidebar menu',
      help: SIDEBAR_MENU_HELP,
      effectMessage: EFFECT.immediate,
      component: SidebarMenuElement,
    },
    {
      id: 'plugin-pool',
      card: 'plugin-pool',
      weight: 10,
      kind: 'custom',
      owner: 'plugin-loader',
      component: PluginPoolElement,
    },
  ],
};
