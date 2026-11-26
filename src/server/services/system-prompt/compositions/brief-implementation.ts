import type { CompositionEntry } from '../types.js';
import { DEFAULT_COMPOSITION } from './default.js';

/** The one skill a role thread's `<available_skills>` lists (M65 `8042q158`, `1zgve19j`). */
export const BRIEF_IMPLEMENTATION_SKILL_SLUG = 'brief-implementation';

/**
 * 2.1.103, 2.1.106 — M48 × M65 `8042q158`: the `brief_implementation` context type's OWN
 * composition (`promptComposition: { own: BRIEF_IMPLEMENTATION_COMPOSITION }`).
 *
 * It is stated as its differences from the default composition, so the order of
 * the bands stays the default's (the composer's recipe). Deliberately absent:
 *
 *   - `<claude4spec_identity>` and `<discovery_and_impact>` — the role stands in
 *     the body of `<interaction_context type="brief_implementation">`, and the
 *     project has no specification graph;
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`;
 *   - `<agent_path_scope>` and `<agent_filesystem_access>` — 2.1.106: the turn of
 *     no role holds built-in tools, so there is nothing to scope; as in the code
 *     reader's composition (M62 `w0mos7e2`).
 *
 * Narrowed:
 *
 *   - `<available_skills>` lists the `brief-implementation` skill alone — the
 *     external, CLI-based skills do not belong to this value.
 *
 * Every other block stays on its own emission condition.
 */
const OMITTED: ReadonlySet<string> = new Set([
  'claude4spec_identity',
  'discovery_and_impact',
  'claude4spec_plan_mode',
  'agent_path_scope',
  'agent_filesystem_access',
]);

export const BRIEF_IMPLEMENTATION_COMPOSITION: readonly CompositionEntry[] = DEFAULT_COMPOSITION.filter(
  (entry) => !OMITTED.has(entry.block),
).map((entry) => {
  if (entry.block === 'available_skills') return { ...entry, options: { onlySlugs: [BRIEF_IMPLEMENTATION_SKILL_SLUG] } };
  return entry;
});
