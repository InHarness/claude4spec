import type { CompositionEntry } from '../types.js';

/**
 * 2.1.89 — M48 `y6n9tgta` × M62 `9wwk2bto`: the `code_reader` context type's OWN
 * composition (`promptComposition: { own: CODE_READER_COMPOSITION }`), a recipe
 * of its own beside the `codebase_chat` one. 2.1.151: the minimal recipe of the
 * light value of workflow nodes — five positions, not the default with cuts.
 *
 * What it deliberately does not carry (M62 `9wwk2bto`):
 *
 *   - `<claude4spec_identity>` — the role stands in the body of
 *     `<interaction_context type="code_reader">`;
 *   - `<workspace_projects>` — the value has no consultation server;
 *   - `<discovery_and_impact>` — it describes the specification graph, which this
 *     project does not have;
 *   - `<agent_path_scope>` and `<agent_filesystem_access>` — the turn holds no
 *     built-in tools (`Grupy wbudowane: —`);
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`;
 *   - `<conversational_language>` — not a position of this recipe (M48 `y6n9tgta`).
 *
 * Blocks absent by their own emission conditions — style, the specification
 * language, the page and entity blocks — are not this recipe's decision, and so
 * have no position here.
 */
export const CODE_READER_COMPOSITION: readonly CompositionEntry[] = [
  // First, the same rule as in the default composition. Here it also carries the
  // agent's role, because this frame has no identity block.
  { block: 'interaction_context' },
  // With `codeRoots`, without the `roots` attribute (M48 `y6n9tgta`): the code
  // operations address a file by code-root identifier and a root-relative path,
  // and the project has no page space.
  { block: 'project', options: { roots: false } },
  // Right behind the identity: what this project's content is, before the
  // inventory names the operations that read it.
  { block: 'project_type' },
  // The base set plus the servers of the row (M48 `y6n9tgta`: no server named
  // here) — derived from the turn's mount after the profile gate: the
  // `code-tools` reads (`szablon-tooling-code-tools`) and, in a workflow
  // sub-thread, `workflow-tools`.
  { block: 'tooling' },
  // Last, behind the inventory: the channel the catalogue says to open skills
  // with is an operation of the inventory.
  { block: 'available_skills' },
];
