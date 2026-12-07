import type { CompositionEntry } from '../types.js';
import { DEFAULT_COMPOSITION } from './default.js';

/**
 * The slug the role rows of the workflow declaration still name as their
 * instruction source. 2.1.122 (M65 `8042q158`, `pj3hrslu`; M37 `fgehgc8h`):
 * the composition lists no skill and the host package `brief-implementation`
 * is removed from the skill registry — a node's instructions are its prompt in
 * the workflow description; the constant goes with the roles that still read it
 * (the workflow's own unit).
 */
export const BRIEF_IMPLEMENTATION_SKILL_SLUG = 'brief-implementation';

/**
 * 2.1.103, 2.1.106, 2.1.122 — M48 × M65 `8042q158`: the `brief_implementation` context type's OWN
 * composition (`promptComposition: { own: BRIEF_IMPLEMENTATION_COMPOSITION }`).
 *
 * It is stated as its differences from the default composition, so the order of
 * the bands stays the default's (the composer's recipe). Deliberately absent:
 *
 *   - `<claude4spec_identity>` and `<discovery_and_impact>` — the node's task
 *     stands in its prompt, and the project has no specification graph;
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`;
 *   - `<available_skills>` — 2.1.122: the value has no skill, and the external,
 *     CLI-based skills do not belong to this value;
 *   - `<agent_path_scope>` and `<agent_filesystem_access>` — a turn of this
 *     value holds no built-in tools, so there is nothing to scope; as in the code
 *     reader's composition (M62 `w0mos7e2`).
 *
 * Every other block stays on its own emission condition.
 */
const OMITTED: ReadonlySet<string> = new Set([
  'claude4spec_identity',
  'discovery_and_impact',
  'claude4spec_plan_mode',
  'available_skills',
  'agent_path_scope',
  'agent_filesystem_access',
]);

export const BRIEF_IMPLEMENTATION_COMPOSITION: readonly CompositionEntry[] = DEFAULT_COMPOSITION.filter(
  (entry) => !OMITTED.has(entry.block),
);
