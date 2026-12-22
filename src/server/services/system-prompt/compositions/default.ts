import type { CompositionEntry } from '../types.js';

/**
 * M48 — the DEFAULT composition: the prompt of every registry row whose
 * `Kompozycja` column is `domyślna` (`promptComposition: 'default'`). In it,
 * whether a block is present is decided by that block's own emission condition
 * alone.
 *
 * THE ORDER, as data. 0.2.50 replaced seventeen `parts.push(…)` calls, whose
 * sequence recorded when each block was added, with a list that can be read in
 * one screen, asserted in one test, and argued with. 0.2.97 moved the list here,
 * away from the blocks: a module declares WHAT it contributes, the composer
 * decides WHERE it stands — the one property no contributor could write down,
 * because it follows from the relations between blocks, not from any one of them.
 *
 * Two placements are worth defending (M48 `qmgir386`):
 *
 *   `<project>` is FIRST and `<interaction_context>` SECOND, both ahead of any
 *   turn data — one rule for every composition, since every composition opens
 *   with `<project>`. `<project>` carries the agent's role, constant for the
 *   project type: it is no turn data and does not change meaning with the mode,
 *   so it may precede the mode. The mode block must be settled before the first
 *   artifact — the project roots included — because the same artifact means
 *   different things in two modes; placed lower, the mode could be inferred from
 *   the presence of other blocks, the very thing it is meant to settle.
 *
 *   `<claude4spec_plan_mode>` is LAST despite being tool policy, which by layer
 *   would put it in C. It is a per-turn switch — state, not contract — and it is
 *   a refusal, which is the one kind of instruction that benefits from recency.
 *
 * The adjacencies that are not arbitrary are noted where they stand.
 */
export const DEFAULT_COMPOSITION: readonly CompositionEntry[] = [
  // ── A — the frame ───────────────────────────────────────────────────────
  // 2.2.26 (M48 `ctuh3exj`): name, cwd and type, around the type's role
  // description — the one place of the prompt that declares the agent's role.
  { layer: 'A', block: 'project' },
  // Second, right behind `<project>`: which interaction this turn runs in.
  { layer: 'A', block: 'interaction_context' },

  // ── B — this project ────────────────────────────────────────────────────
  // 2.2.26 (M02 `gkdiydfw`, M48 `wpgmam5d`): where the project's content lies —
  // its configured roots — first in the band, before what describes it.
  { layer: 'B', block: 'project_roots' },
  { layer: 'B', block: 'entities' },
  /**
   * `<available_skills>` IMMEDIATELY BEFORE `<binding_skill>` (2.1.121; before it,
   * `<project_writing_skill>`), and the adjacency is load-bearing rather than
   * tidy: the listing carries the CONVENTION for opening a skill, and the
   * binding block issues an INSTRUCTION to open one. Reversed, the model is told to call `load_skill_file` before
   * anything has said what that is or that it is the only channel.
   */
  { layer: 'B', block: 'available_skills' },
  { layer: 'B', block: 'binding_skill' },

  // ── C — access ──────────────────────────────────────────────────────────
  { layer: 'C', block: 'tooling' },
  // Right behind `<tooling>`: the operation's contract before the data it consumes.
  { layer: 'C', block: 'workspace_projects' },
  // 2.1.70 (M55): access to runner hosts through `run-tools` — behind whichever of
  // `<tooling>` / `<workspace_projects>` rendered last, before the path scope.
  // 2.1.121: the block is `<remote_runs>` (`szablon-remote-runs`).
  { layer: 'C', block: 'remote_runs' },
  // 2.1.193 (M66): dispatch of local workflow runs through `dispatch-tools` —
  // beside `<remote_runs>`, whose Run updates it also routes back to the thread.
  { layer: 'C', block: 'workflow_dispatch' },
  // Promoted out of layer E (it used to sit among the `<current_*>` blocks).
  { layer: 'C', block: 'agent_path_scope' },
  // Directly after the path scope: that block says WHERE, this one WHETHER.
  { layer: 'C', block: 'agent_filesystem_access' },

  // ── D — writing conventions ─────────────────────────────────────────────
  { layer: 'D', block: 'entity_embeds' },
  // Whatever the active entity types contribute, right behind the grammar they extend.
  { layer: 'D', block: 'plugin_prompt_blocks' },
  { layer: 'D', block: 'discovery_and_impact' },
  { layer: 'D', block: 'tags' },
  { layer: 'D', block: 'todo_markers' },
  { layer: 'D', block: 'sections_and_anchors' },
  { layer: 'D', block: 'spec_language' },
  { layer: 'D', block: 'conversational_language' },

  // ── E — current state ───────────────────────────────────────────────────
  { layer: 'E', block: 'current_patch' },
  { layer: 'E', block: 'current_page' },
  // Handling instructions sit BELOW the block they are about. They used to live
  // at the top of the old identity block, some seven hundred lines above the
  // thing they described.
  { layer: 'E', block: 'current_page_handling' },
  // 2.1.9 (M52): the open file of the `skills` root — the other kind of "what the
  // user is looking at", beside the page; its read rule rides in the block itself.
  { layer: 'E', block: 'current_skill' },
  { layer: 'E', block: 'annotations' },
  { layer: 'E', block: 'annotation_handling' },
  { layer: 'E', block: 'current_plan' },
  { layer: 'E', block: 'claude4spec_plan_mode' },
];
