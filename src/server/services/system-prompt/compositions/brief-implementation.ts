import type { CompositionEntry } from '../types.js';
import { DEFAULT_COMPOSITION } from './default.js';

/** The one skill a role thread's `<available_skills>` lists (M65 `8042q158`, `1zgve19j`). */
export const BRIEF_IMPLEMENTATION_SKILL_SLUG = 'brief-implementation';

/**
 * 2.1.103 — M48 × M65 `8042q158`: the `brief_implementation` context type's OWN
 * composition (`promptComposition: { own: BRIEF_IMPLEMENTATION_COMPOSITION }`).
 *
 * It is stated as its differences from the default composition, so the order of
 * the bands stays the default's (the composer's recipe). Deliberately absent:
 *
 *   - `<claude4spec_identity>` and `<discovery_and_impact>` — the role stands in
 *     the body of `<interaction_context type="brief_implementation">`, and the
 *     project has no specification graph;
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`.
 *
 * Narrowed:
 *
 *   - `<available_skills>` lists the `brief-implementation` skill alone — the
 *     external, CLI-based skills do not belong to this value;
 *   - `<agent_path_scope>` is emitted only for the builder (the pin's role), with
 *     the code root as its scope and `.claude4spec/` as the ban — the path scope
 *     the turn hands it (`agent-turn.ts`, `implementationBuilderScope`).
 *
 * Every other block stays on its own emission condition.
 */
const OMITTED: ReadonlySet<string> = new Set(['claude4spec_identity', 'discovery_and_impact', 'claude4spec_plan_mode']);

export const BRIEF_IMPLEMENTATION_COMPOSITION: readonly CompositionEntry[] = DEFAULT_COMPOSITION.filter(
  (entry) => !OMITTED.has(entry.block),
).map((entry) => {
  if (entry.block === 'available_skills') return { ...entry, options: { onlySlugs: [BRIEF_IMPLEMENTATION_SKILL_SLUG] } };
  if (entry.block === 'agent_path_scope') return { ...entry, options: { onlyPinRole: 'builder' } };
  return entry;
});
