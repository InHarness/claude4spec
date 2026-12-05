import { useEffect } from 'react';
import { useConfig } from '../../hooks/useConfig.js';
import { SettingsCardFrame } from './SettingsCardFrame.js';
import { assembleSettings, type AssembledCard, type SettingsContribution, type SettingsScope } from './registry.js';
import { SETTINGS_MODULE_CARDS } from './cards/settingsModuleCards.js';
import { REMOTE_ACCOUNT_SETTINGS } from '../account/UserCardElement.js';
import { APPEARANCE_SETTINGS } from '../shell/AppearanceElement.js';
import { PROJECT_SETTINGS } from '../project/projectSettings.js';
import { WRITING_STYLE_SETTINGS } from '../writing-styles/writingStyleSettings.js';
import { GIT_SETTINGS } from '../git/gitSettings.js';
import { EXTERNAL_MCP_SETTINGS, EXTERNAL_SKILLS_SETTINGS } from '../external-integrations/ExternalIntegrationsElements.js';
import { WORKSPACE_SETTINGS } from '../workspace/DangerZoneElement.js';
import { AGENT_SETTINGS } from '../../chat/settings/agentSettings.js';
import { SPEC_SKILLS_SETTINGS } from '../spec-skills/specSkillsSettings.js';
import { PLUGIN_HOST_SETTINGS } from '../../core/plugin-host/pluginSettings.js';
import { RUNNER_HOSTS_SETTINGS } from '../runner-hosts/runnerHostsSettings.js';
import { CODE_SPEC_PROJECTS_SETTINGS } from '../code-spec-projects/codeSpecProjectsSettings.js';
import { IMPLEMENTATION_SETTINGS } from '../implementations/implementationSettings.js';
import { PLAN_EXECUTION_SETTINGS } from '../plan-execution/planExecutionSettings.js';
import { PROJECT_COMMANDS_SETTINGS } from '../project-commands/projectCommandsSettings.js';

/**
 * 0.2.113 — every module that declares something on a settings page. The order
 * here is irrelevant: a page orders by group → card weight → element weight.
 *
 * 2.1.21 (M26 `7f76eszm`): this list IS the card and element registry — the
 * layer's `Karty`/`Elementy` tables plus the implementor's own cards (About,
 * Index status). No cards are generated for plugins. 2.1.58: one registry, two
 * pages — each card's scope picks the project or the workspace settings page.
 *
 * 2.1.50: a function, not a module-level array. `pluginSettings.ts` reaches
 * this module back through `runtime/boot-plugins.ts` → `tiptap/mountFrontend.ts`
 * → `router.tsx`, so when the graph is entered from that side (a test importing
 * `pluginSettings.ts` first) an array literal built at load would capture
 * `PLUGIN_HOST_SETTINGS` as `undefined`. Read at call time, every binding is live.
 */
export function staticSettingsContributions(): SettingsContribution[] {
  return [
    REMOTE_ACCOUNT_SETTINGS,
    APPEARANCE_SETTINGS,
    PROJECT_SETTINGS,
    WRITING_STYLE_SETTINGS,
    GIT_SETTINGS,
    PLUGIN_HOST_SETTINGS,
    // 2.1.99: the old External Integrations card split — M12 `#external-mcp`, M22 `#external-skills`.
    EXTERNAL_MCP_SETTINGS,
    EXTERNAL_SKILLS_SETTINGS,
    AGENT_SETTINGS,
    SPEC_SKILLS_SETTINGS,
    SETTINGS_MODULE_CARDS,
    WORKSPACE_SETTINGS,
    RUNNER_HOSTS_SETTINGS,
    // 2.1.93 (M64 L17 `sgayj9tv`): `#spec-projects`, only with `code-root`.
    CODE_SPEC_PROJECTS_SETTINGS,
    // 2.1.103 (M65 L17 `9zd3z8sa`): `#implementation`, only with `code-write`.
    IMPLEMENTATION_SETTINGS,
    // 2.1.113 (M63 L17 `njdhxwdm`): `#plan-execution`, only with `pages`.
    PLAN_EXECUTION_SETTINGS,
    // 2.1.117 (M68 L17 `ftz4ykjs`): `#commands`, read-only, in every project type.
    PROJECT_COMMANDS_SETTINGS,
  ];
}

// Each page assembled once per (scope, capability set), on its first render (not
// at module load — see `staticSettingsContributions`). 2.1.77 (M26 `7f76eszm`):
// the capability set is part of the key — two projects of different types get
// different active cards, so a scope-only key would serve a stale card set. A
// collision among the declarants is still a registration error that fails
// loudly; `catalog.test.ts` assembles the same list.
const assembled = new Map<string, AssembledCard[]>();
export function settingsCardsCacheKey(scope: SettingsScope, capabilities?: ReadonlySet<string>): string {
  return `${scope}|${capabilities ? [...capabilities].sort().join(',') : '*'}`;
}
export function settingsCards(scope: SettingsScope, capabilities?: ReadonlySet<string>): AssembledCard[] {
  const key = settingsCardsCacheKey(scope, capabilities);
  let cards = assembled.get(key);
  if (!cards) {
    cards = assembleSettings(staticSettingsContributions(), scope, capabilities);
    assembled.set(key, cards);
  }
  return cards;
}

/**
 * The page's one hash parameter, `#<card anchor>`: smooth-scroll to that card,
 * on landing and on every hash change. `ready` re-runs it once the cards exist
 * (a hard load of the project page lands before the config does).
 */
export function useScrollToCardHash(ready: unknown): void {
  useEffect(() => {
    const scrollToHash = () => {
      const hash = window.location.hash.replace(/^#/, '');
      if (!hash) return;
      const el = document.getElementById(hash);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    scrollToHash();
    window.addEventListener('hashchange', scrollToHash);
    return () => window.removeEventListener('hashchange', scrollToHash);
  }, [ready]);
}

/**
 * M26 → 0.2.113 — the PROJECT settings page at `/settings`, ASSEMBLED from the
 * declared cards and elements of scope `project` (2.1.58: a `workspace` card
 * never renders here — it stands on `/workspace/settings`). One generic hash
 * parameter, `#<card anchor>`, smooth-scrolls to that card.
 */
export function SettingsPage() {
  const { data: config } = useConfig();

  // 2.1.77 (M26 `7f76eszm`): the ACTIVE registry — assembled for this project's
  // capability set (the cache keys on it, so projects of different types never
  // share a card set).
  const capabilities = config?.capabilities ? new Set(config.capabilities) : undefined;
  const visibleCards = config
    ? settingsCards('project', capabilities).filter((c) => !c.decl.visible || c.decl.visible(config))
    : [];

  useScrollToCardHash(visibleCards.length);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto" style={{ background: 'var(--c-bg)' }}>
      <div className="mx-auto py-10 px-6" style={{ maxWidth: 720 }}>
        <h1 className="text-[22px] font-semibold mb-6" style={{ color: 'var(--c-ink)' }}>
          Settings
        </h1>
        <div className="flex flex-col gap-6">
          {config
            ? visibleCards.map((card) => <SettingsCardFrame key={card.decl.anchor} card={card} config={config} />)
            : null}
        </div>
      </div>
    </div>
  );
}
