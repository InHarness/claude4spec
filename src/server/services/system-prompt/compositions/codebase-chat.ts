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
  // 1. First, the same rule as in the default composition (M48 `qmgir386`):
  //    `<project>` — name, cwd and type around the type's role description — so
  //    the agent knows who it is in this code project before the inventory names
  //    the operations that read it.
  { block: 'project' },
  // 2. Second, the same rule as in the default composition: the mode narrows the
  //    turn and declares no role.
  { block: 'interaction_context' },
  // 3. 2.2.26 (M02 `gkdiydfw`): the code roots the code reads address, narrowed
  //    to kind `sources` — the page spaces come in the brief-scope block
  //    (position 9), so a `pages` root would be their second source.
  { block: 'project_roots', options: { kind: 'sources' } },
  // 4. The base set and the servers of the row (2.2.18, M48 `jul8h83f`): the code
  //    reads and the release scope, delta and state of the declared specification
  //    projects, the brief operations, the peer consultation (`ask`) and the write
  //    of the project's own skill packages (`update_skill_file`) — with no peer-turn
  //    condition, since a consultation of a Codebase project runs in `code_reader`.
  //    In a workflow sub-thread the run tools join (M66 `bzdobaoj`). Every line is
  //    derived from the turn's mount after the cell filter (M44 `3f5ej79s`), so a
  //    tool whose cell failed the presence check never stands here.
  { block: 'tooling' },
  // 5. Right behind the inventory, the same rule as in the default composition
  //    (M48 `4lu5119g`): emitted iff `ask` is in the turn (its server mounted) and
  //    there is more than zero peers. A turn in which the consultation-turn
  //    modifier cuts `consultations:dispatch` loses it by its own condition.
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
