import type { CompositionEntry } from '../types.js';

/**
 * 2.1.89 — M48 `y6n9tgta` × M62 `w0mos7e2`: the `code_reader` context type's OWN
 * composition (`promptComposition: { own: CODE_READER_COMPOSITION }`), the second
 * recipe beside the brief's. A sequence of six positions, not the default with
 * cuts.
 *
 * What it deliberately does not carry (M62 `w0mos7e2`):
 *
 *   - `<claude4spec_identity>` — the role stands in the body of
 *     `<interaction_context type="code_reader">`, as in the brief frame;
 *   - `<discovery_and_impact>` — it describes the specification graph, which this
 *     project does not have;
 *   - `<agent_path_scope>` and `<agent_filesystem_access>` — the turn holds no
 *     built-in tools (`Grupy wbudowane: wszystkie`);
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`.
 *
 * Blocks absent by their own emission conditions — consultation, style, the
 * specification language, the page and entity blocks — are not this recipe's
 * decision, and so have no position here.
 */
export const CODE_READER_COMPOSITION: readonly CompositionEntry[] = [
  // First, the same rule as in the default composition. Here it also carries the
  // agent's role, because this frame has no identity block.
  { block: 'interaction_context' },
  // Without the `roots` attribute: the project has no page space, and the code
  // operations address a file by path, not by a root identifier.
  { block: 'project', options: { roots: false } },
  // Right behind the identity: what this project's content is, before the
  // inventory names the operations that read it.
  { block: 'project_type' },
  // The base set plus the servers of the row (2.1.96, M48 `y6n9tgta`: no server
  // named here) — derived from the turn's mount after the profile gate: the
  // `code-tools` reads (`szablon-tooling-code-tools`) and, outside a peer turn,
  // `spec-skill-tools` with `update_skill_file`.
  { block: 'tooling' },
  // Behind the inventory: the channel the catalogue says to open skills with is
  // an operation of the inventory.
  { block: 'available_skills' },
  // Last, when set — as at the end of the default composition's conventions band;
  // this frame has no plan-mode block, so nothing stands behind it.
  { block: 'conversational_language' },
];
