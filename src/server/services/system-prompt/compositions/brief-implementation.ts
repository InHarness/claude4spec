import type { CompositionEntry } from '../types.js';
import { DEFAULT_COMPOSITION } from './default.js';

/**
 * 2.1.103, 2.1.106, 2.1.122 — M48 × M65 `8042q158`: the `brief_implementation` context type's OWN
 * composition (`promptComposition: { own: BRIEF_IMPLEMENTATION_COMPOSITION }`).
 *
 * It is stated as its differences from the default composition, so the order of
 * the bands stays the default's (the composer's recipe): the prompt opens with
 * `<project>` and the type's role description — the mode narrows the turn to one
 * node and declares no role — then the mode, then `<project_roots>` narrowed to
 * kind `sources`, the one place binding the `rootId` of the code tools to its
 * directory. Deliberately absent:
 *
 *   - `<discovery_and_impact>` — the node's task stands in its prompt, and the
 *     project has no specification graph;
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`;
 *   - `<available_skills>` — 2.1.122: the value has no skill, and the external,
 *     CLI-based skills do not belong to this value;
 *   - `<agent_path_scope>` and `<agent_filesystem_access>` — a turn of this
 *     value holds no built-in tools, so there is nothing to scope; as in the code
 *     reader's composition (M62 `9wwk2bto`).
 *
 * Every other block stays on its own emission condition.
 */
const OMITTED: ReadonlySet<string> = new Set([
  'discovery_and_impact',
  'claude4spec_plan_mode',
  'available_skills',
  'agent_path_scope',
  'agent_filesystem_access',
]);

export const BRIEF_IMPLEMENTATION_COMPOSITION: readonly CompositionEntry[] = DEFAULT_COMPOSITION.filter(
  (entry) => !OMITTED.has(entry.block),
).map((entry) =>
  // 2.2.26 (M02 `gkdiydfw`): `<project_roots>` narrowed to the code roots the
  // code tools address, in the default's position: third, right behind the mode.
  entry.block === 'project_roots' ? { ...entry, options: { ...entry.options, kind: 'sources' } } : entry,
);
