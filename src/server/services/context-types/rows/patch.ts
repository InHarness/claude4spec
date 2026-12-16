/**
 * M23 `jbcb06l2` — the `patch` row, contributed by Patches. 2.1.121: the patch
 * lives in the specification (M36 `ff7ootuy` gates the `patches` entry by
 * `pages`), while `briefs` moved to the Codebase type — so the row requires
 * `pages`, and a Specification project keeps `chat`, `patch` and `pages_reader`
 * (2.1.176; the row also requires `entities`, see below). The row names neither
 * `transagent-tools` nor `run-tools`, so a patch thread neither orchestrates,
 * lists artifact sets nor orders Runs.
 *
 * `Grupy wbudowane: shell, file-read, file-write, delegation` (2.1.128, M23
 * `jbcb06l2`) — the row does not narrow file access beyond the project's setting:
 * the agent edits the specification with the same tools as in the default value;
 * `delegation` because the row brings `spec-explore`. `web` is not kept: the
 * change is carried by the patch artifact and placed by the specification, so
 * applying a patch reaches for no source outside them.
 */
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { POOL, type ContextTypeRow } from '../row.js';

export const PATCH_ROW: ContextTypeRow = {
  value: 'patch',
  owner: 'M23',
  moduleRequires: ['pages'],
  // 2.1.176 — deliberate deviation from the M23 row (`Wymaga możliwości` empty,
  // `Moduł wymaga: pages`): read literally it puts `patch` into the Skill and
  // Writing Style registries (both have `pages`), which contradicts
  // `ac-w-projekcie-typu-skill-rejestr-typow` (skill: WYŁĄCZNIE `chat` and
  // `pages_reader`). Skill and Writing Style carry the same capability set, so
  // only a capability of the Specification type tells them apart: `entities`
  // (M58). A patch is raised by a codebase against a declared specification, so
  // its thread lives only there. Reported to the specification as a patch.
  requiresCapabilities: ['entities'],
  // `Wejście: zlecenie` (2.1.193, L15 `6jkqb2h4`, M46 `exchr4q9`): a patch thread is
  // founded by an artifact or by a delegation (`runTransagent` with `payload.patchPath`).
  entry: ['dispatch'],
  servers: [POOL, 'plan-tools', 'c4s-tools', 'spec-skill-tools', 'patch-tools'],
  uiChrome: 'overlay',
  posture: { kind: 'follow-thread' },
  builtinGroups: ['shell', 'file-read', 'file-write', 'delegation'],
  operationClasses: 'all',
  subagent: 'spec-explore',
  pluginSubagents: 'accepts',
  backgroundTasks: 'allowed',
  interactionRules: INTERACTION_RULES.patch,
  promptComposition: 'default',
  // `Wiążący skill: styl pisania projektu` (2.1.121, M23 `jbcb06l2`) — the patch
  // methodology is carried by the style's subfile (M15 `0iigej8b`).
  bindingSkill: { kind: 'writing-style' },
  threadArtifact: 'patch_path',
  // L15 `6jkqb2h4` (2.1.176): obligatory — context_type='patch' ⇒ patch_path IS NOT NULL (`chat-thread`).
  threadAnchoring: 'required',
};
