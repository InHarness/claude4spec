/**
 * The per-project half of M33 → M37: which project-local plugin code may run
 * (the `trustProjectPlugins` gate), and how plugin skill contributions reach
 * this project's SkillRegistry. Extracted from `buildProjectContext` so the two
 * decisions are testable without building a whole context.
 */

import path from 'node:path';
import {
  enumerateOverlayPackages,
  loadProjectOverlay,
  type PluginImporter,
  type ProjectOverlayResult,
} from '../core/plugin-host/overlay-loader.js';
import type { PluginLoadRecord } from '../core/plugin-host/loader.js';
import type { PluginRegistry, ProjectPluginHost, UnloadedSkillSlug } from '../core/plugin-host/types.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import type { ScopedPluginSkill } from '../core/plugin-host/contribution-scope.js';

export interface OverlayLayer {
  localPluginsPresent: boolean;
  /** Set ONLY on the trusted path — untrusted/undecided ⇒ no project-local code ran. */
  overlayResult: ProjectOverlayResult | undefined;
  records: PluginLoadRecord[];
}

/**
 * M33 phase 2: project-local plugin overlay, behind the machine-local
 * `trustProjectPlugins` gate. Untrusted/undecided ⇒ no overlay is built and no
 * project-committed code runs; its packages are reported as `untrusted`.
 */
export async function loadOverlayLayer(
  cwd: string,
  trust: boolean | undefined,
  importer?: PluginImporter,
): Promise<OverlayLayer> {
  const localPackages = enumerateOverlayPackages(cwd);
  const localPluginsPresent = localPackages.length > 0;
  if (localPluginsPresent && trust === true) {
    const overlayResult = importer ? await loadProjectOverlay(cwd, importer) : await loadProjectOverlay(cwd);
    return { localPluginsPresent, overlayResult, records: overlayResult.records };
  }
  if (localPluginsPresent) {
    return {
      localPluginsPresent,
      overlayResult: undefined,
      records: localPackages.map((pkg) => ({
        package: pkg,
        status: 'skipped' as const,
        code: 'PLUGIN_PROJECT_UNTRUSTED' as const,
        reason: 'project plugins not trusted on this machine (trustProjectPlugins)',
        layer: 'overlay' as const,
        trust: 'untrusted' as const,
        origin: path.join('.claude4spec', 'plugins', pkg),
      })),
    };
  }
  return { localPluginsPresent, overlayResult: undefined, records: [] };
}

/**
 * M15 / M37: push plugin-contributed skills into this project's SkillRegistry as
 * `source: "plugin"` — base (workspace/npm) skills always, overlay skills only on
 * the trusted path (`overlay` is set only when trust === true), so an untrusted
 * plugin contributes no skill and no style.
 *
 * A slug claimed by two plugins is a WARNING plus first-wins by discovery order —
 * never an abort; the loser's package keeps loading. The warning is emitted here
 * because this is the layer that knows the discovery order.
 *
 * 2.1.9 (M33 → M37): then the slugs of envelopes that did not load (gate-skipped
 * after the manifest was read, or an entry rejected for `contextTypes`) — the
 * `plugin` source reports them "known, unresolved" with the reason "envelope not
 * loaded"; a slug some source still delivers stays resolved.
 *
 * 2.2.26 (M13 `m13plset`, `f4sm0v9h`) — WHICH entries enter is the project
 * host's answer (`host.listContributions`), never the process registry's: a
 * skill comes in only while its plugin is active in this project — the one gate
 * of a `scope: 'contextual'` skill, which needs no selection. Writing styles
 * (both the `writingStyles` sugar and `skills` entries of `scope:
 * 'writing-style'`) come from the OFFER (pool − the plugin blacklist, before the
 * type's filter): the registry holds them for the style catalogue, whose key the
 * type filter reads. Each loader-admitted entry (`base` / `overlay`) carries its
 * owner (`plugin`, `layer`) from admission, so the activity is read per owner:
 * no identity lookup and no field match that a copy of the entry could defeat.
 *
 * `host` absent (a caller with no project context — unit tests of the loader)
 * reads every plugin of the base ∪ overlay as active.
 */
export function fanPluginSkills(
  skillRegistry: SkillRegistry,
  base: Pick<PluginRegistry, 'listScopedSkills' | 'listUnloadedSkills'>,
  overlay?: Pick<ProjectOverlayResult, 'scopedSkills' | 'unloadedSkills'>,
  host?: Pick<ProjectPluginHost, 'listContributions'>,
): void {
  // 2.1.88 (rev-0001): each loader-admitted entry arrives WITH the declared Host
  // API version's set it is scoped by — no lookup, so no silent fallback.
  const admitted: ScopedPluginSkill[] = [...base.listScopedSkills(), ...(overlay?.scopedSkills ?? [])];
  const scoped = host ? selectByActivity(admitted, host) : admitted.map((e) => ({ entry: e, active: true }));
  for (const { entry, active } of scoped) {
    const { skill, declaredContextTypes } = entry;
    if (skillRegistry.hasPluginSkill(skill.slug)) {
      console.warn(
        `[skill] plugin skill slug "${skill.slug}" is contributed more than once; keeping the first by discovery order and skipping this one`,
      );
      continue;
    }
    // 2.2.26 (M15 `fviol01i`): a style held from the offer only is marked
    // inactive — selectable in the catalogue, the style of no turn.
    skillRegistry.addPluginSkill(skill, declaredContextTypes, active);
  }
  const unloaded: UnloadedSkillSlug[] = [...base.listUnloadedSkills(), ...(overlay?.unloadedSkills ?? [])];
  for (const u of unloaded) skillRegistry.addUnloadedPluginSkill(u.slug, u.detail);
}

/**
 * The admitted entries whose owner the project host hands out, in the admitted
 * order (base first, then the overlay; per plugin its `skills`, then its
 * lowered `writingStyles`), so first-by-discovery still decides a slug
 * collision. A writing style (`scope: 'writing-style'`) stays while its plugin
 * is in the OFFER; any other entry while its plugin is ACTIVE. The plugin sets
 * come from the `frontend` slot — one `{ name, layer }` per plugin — so a base
 * plugin the overlay shadows by name is in neither set and its entries stay out.
 * Each kept entry carries whether its plugin is active (a style kept from the
 * offer alone is not).
 */
function selectByActivity(
  admitted: readonly ScopedPluginSkill[],
  host: Pick<ProjectPluginHost, 'listContributions'>,
): Array<{ entry: ScopedPluginSkill; active: boolean }> {
  const key = (name: string, layer: 'base' | 'overlay'): string => `${layer}\u0000${name}`;
  const active = new Set(host.listContributions('frontend').map((c) => key(c.contribution.name, c.contribution.layer)));
  const offer = new Set(
    host.listContributions('frontend', 'offer').map((c) => key(c.contribution.name, c.contribution.layer)),
  );
  return admitted
    .filter((e) => (e.skill.scope === 'writing-style' ? offer : active).has(key(e.plugin, e.layer)))
    .map((entry) => ({ entry, active: active.has(key(entry.plugin, entry.layer)) }));
}

/**
 * 2.2.26 (M13 `m13actv0`, M15 `m15edg001`) — the plugin named in the project's
 * plugin blacklist that contributes the writing style `slug`, or `null`. Read
 * off the loader-admitted entries (base, then the trusted overlay), whose owner
 * is carried from admission. Used by the start check: a selected style whose
 * carrier the project itself switched off starts with a warning and no style,
 * instead of the hard stop of an unknown slug.
 */
export function disabledStyleCarrier(
  slug: string,
  base: Pick<PluginRegistry, 'listScopedSkills'>,
  overlay: Pick<ProjectOverlayResult, 'scopedSkills'> | undefined,
  host: Pick<ProjectPluginHost, 'partition'>,
): string | null {
  const disabled = new Set(host.partition().plugins.disabled);
  if (disabled.size === 0) return null;
  const admitted: ScopedPluginSkill[] = [...base.listScopedSkills(), ...(overlay?.scopedSkills ?? [])];
  const hit = admitted.find(
    (e) => e.skill.slug === slug && e.skill.scope === 'writing-style' && disabled.has(e.plugin),
  );
  return hit ? hit.plugin : null;
}
