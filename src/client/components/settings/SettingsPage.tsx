import { useEffect } from 'react';
import { useConfig } from '../../hooks/useConfig.js';
import { SettingsCardFrame } from './SettingsCardFrame.js';
import { assembleSettings, type AssembledCard, type SettingsContribution, type SettingsScope } from './registry.js';
import { SETTINGS_MODULE_CARDS } from './cards/settingsModuleCards.js';
import { REMOTE_ACCOUNT_SETTINGS } from '../account/UserCardElement.js';
import { APPEARANCE_SETTINGS } from '../shell/AppearanceElement.js';
import { PROJECT_SETTINGS } from '../project/projectSettings.js';
import { WRITING_STYLE_SETTINGS } from '../writing-styles/writingStyleSettings.js';
import { EXTERNAL_MCP_SETTINGS, EXTERNAL_SKILLS_SETTINGS } from '../external-integrations/ExternalIntegrationsElements.js';
import { WORKSPACE_SETTINGS } from '../workspace/DangerZoneElement.js';
import { AGENT_SETTINGS } from '../../chat/settings/agentSettings.js';
import { SPEC_SKILLS_SETTINGS } from '../spec-skills/specSkillsSettings.js';
import { PLUGIN_HOST_SETTINGS } from '../../core/plugin-host/pluginSettings.js';
import { CODE_SPEC_PROJECTS_SETTINGS } from '../code-spec-projects/codeSpecProjectsSettings.js';
import { PROJECT_COMMANDS_SETTINGS } from '../project-commands/projectCommandsSettings.js';
import { CONNECTED_PROJECTS_SETTINGS } from '../connected-projects/connectedProjectsSettings.js';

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
    PLUGIN_HOST_SETTINGS,
    // 2.1.99: the old External Integrations card split — M12 `#external-mcp`, M22 `#external-skills`.
    EXTERNAL_MCP_SETTINGS,
    EXTERNAL_SKILLS_SETTINGS,
    AGENT_SETTINGS,
    SPEC_SKILLS_SETTINGS,
    SETTINGS_MODULE_CARDS,
    WORKSPACE_SETTINGS,
    // 2.1.161 (M54 `odphlx9b`): no `#runner-hosts` card — hosts live on `/workspace/hosts`.
    // 2.1.93 (M64 L17 `sgayj9tv`): `#spec-projects`, only with the subject `sources`.
    CODE_SPEC_PROJECTS_SETTINGS,
    // 2.1.129 (M63 `kxc054ww`, M65 `t7fw7nwq`): no `#implementation` nor `#plan-execution` — the
    // settings of a workflow are not the project's; their values are chosen when a run starts.
    // 2.1.117 (M68 L17 `ftz4ykjs`): `#commands`, read-only, in every project type.
    PROJECT_COMMANDS_SETTINGS,
    // 2.2.18 (M76 L17 `k2coadcb`): `#connected-projects`, only when the type has `pick`
    // for every cell of its package (the agent type) — never in a `spec` project.
    CONNECTED_PROJECTS_SETTINGS,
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

/** 2.1.142 (M26 `m26route`): the workspace settings page's address. */
export const WORKSPACE_SETTINGS_HREF = '/workspace/settings';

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
        <div className="flex items-baseline justify-between gap-3 mb-6">
          <h1 className="text-[22px] font-semibold" style={{ color: 'var(--c-ink)' }}>
            Settings
          </h1>
          {/*
            * 2.1.142 (M26 `m26route`, ui-view `settings-page`): the link to the
            * workspace settings page. A plain anchor, not a router `<Link>` — the
            * workspace route is not mounted in a project document, so the
            * browser loads it as its own document.
            */}
          <a
            href={WORKSPACE_SETTINGS_HREF}
            className="text-[12px]"
            style={{ color: 'var(--c-accent)' }}
            data-testid="workspace-settings-link"
          >
            Workspace settings
          </a>
        </div>
        <div className="flex flex-col gap-6">
          {config
            ? visibleCards.map((card) => <SettingsCardFrame key={card.decl.anchor} card={card} config={config} />)
            : null}
        </div>
      </div>
    </div>
  );
}
