/**
 * M23 `jbcb06l2` — the `patch` row, contributed by Patches. 2.1.121: the patch
 * lives in the specification (M36 `ff7ootuy` gates the `patches` entry by
 * `pages`), while `briefs` moved to the Codebase type — so the row requires
 * `pages`, and a Specification project keeps `chat`, `patch` and `ask`. The row names neither
 * `transagent-tools` nor `run-tools`, so a patch thread neither orchestrates,
 * lists artifact sets nor orders Runs.
 */
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { POOL, type ContextTypeRow } from '../row.js';

export const PATCH_ROW: ContextTypeRow = {
  value: 'patch',
  owner: 'M23',
  moduleRequires: ['pages'],
  requiresCapabilities: [],
  entry: [],
  servers: [POOL, 'plan-tools', 'c4s-tools', 'spec-skill-tools', 'patch-tools'],
  uiChrome: 'overlay',
  posture: { kind: 'follow-thread' },
  builtinGroups: 'none',
  operationClasses: 'all',
  subagent: 'spec-explore',
  backgroundTasks: 'allowed',
  interactionRules: INTERACTION_RULES.patch,
  promptComposition: 'default',
  // `Wiążący skill: styl pisania projektu` (2.1.121, M23 `jbcb06l2`) — the patch
  // methodology is carried by the style's subfile (M15 `0iigej8b`).
  bindingSkill: { kind: 'writing-style' },
  threadArtifact: 'patch_path',
};
