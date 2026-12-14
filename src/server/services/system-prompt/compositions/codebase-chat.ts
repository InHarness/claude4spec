import type { CompositionEntry } from '../types.js';

/**
 * 2.1.151 — M48 `dkw9n1cn` × M74 `w0mos7e2`: the `codebase_chat` context type's
 * OWN composition (`promptComposition: { own: CODEBASE_CHAT_COMPOSITION }`). A
 * separate sequence of eleven positions, not the default with cuts. The turn runs
 * in a code project, so the sequence opens like the `code_reader` recipe
 * (M48 `y6n9tgta`) and extends it with the positions of the conversation and the
 * brief. It replaces the recipe of the retired value `brief`.
 *
 * What it deliberately does not carry, and why (M74 `w0mos7e2`):
 *
 *   - `<claude4spec_identity>` — the role stands in the body of
 *     `<interaction_context type="codebase_chat">`;
 *   - `<discovery_and_impact>` — it describes the specification graph, which the
 *     project does not have;
 *   - `<agent_path_scope>` and `<agent_filesystem_access>` — the turn has no
 *     built-in file, shell or web tools (M74 `t6h0l0p3`);
 *   - `<claude4spec_plan_mode>` — the posture is `niedostępna`;
 *   - `<binding_skill>` — the row names no binding skill; `brief-authoring` is an
 *     entry of `<available_skills>`, loaded by a rule of the mode.
 *
 * Blocks absent by their own emission conditions are not this recipe's decision.
 */
export const CODEBASE_CHAT_COMPOSITION: readonly CompositionEntry[] = [
  // 1. First, the same rule as in the default composition. It also carries the
  //    agent's role, because this frame has no identity block.
  { block: 'interaction_context' },
  // 2. With `codeRoots` (the code roots the code reads address), without the
  //    `roots` attribute: the page spaces come in a scope block of their own
  //    (position nine), so the attribute would be their second source.
  { block: 'project', options: { roots: false } },
  // 3. The same block as in the `code_reader` recipe, right behind the identity.
  { block: 'project_type' },
  // 4. The base set and the servers of the row, derived from the turn's mount
  //    after the profile gate.
  { block: 'tooling' },
  // 5. Right behind the inventory, the same rule as in the default composition
  //    (M48 `4lu5119g`): emitted iff the consultation server is mounted and there
  //    is at least one peer. A peer turn loses it by its own condition, because the
  //    profile gate cuts the consultation.
  { block: 'workspace_projects' },
  // 6. The only contract block of the frame (M21 `syy0wxra`).
  { block: 'brief_tools_usage' },
  // 7. When set — no artifact language: the artifact here is a brief, or a plan in
  //    another project, not a page of this specification.
  { block: 'conversational_language' },
  // 8. With the host's brief methodology among the listing entries. No binding
  //    skill block follows: the row names none.
  { block: 'available_skills' },
  // 9–10. Conditional positions of M21: only in a thread with a pinned brief.
  { block: 'brief_scope' },
  { block: 'current_brief' },
  // 11. No `<current_page>` here, so no annotation can borrow its root.
  { block: 'annotations', options: { pageRoot: false } },
];
