/**
 * M05 `iatop5pj` — the `chat` row, contributed by the agent runtime. `Wejście:
 * domyślny`: a thread opened without naming a type gets this value (M44 `zvy49ysg`).
 * It has no mandatory artifact, which is why it can be the default.
 *
 * - `Grupy wbudowane: shell, file-read, file-write, web, delegation` (2.1.128, M05
 *   `iatop5pj`) — the row does not narrow file access beyond the project's
 *   setting: the agent works on the project's pages and files as the setting
 *   allows; `web` because a conversation about the specification reaches for
 *   sources outside it (a library's documentation, a standard it describes);
 *   `delegation` because the row brings `spec-explore`.
 */
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { POOL, type ContextTypeRow } from '../row.js';

export const CHAT_ROW: ContextTypeRow = {
  value: 'chat',
  owner: 'M05',
  moduleRequires: [],
  // 2.1.89 (M05 `iatop5pj`): the value exists in projects with pages. Without them
  // the `domyślny` value comes from another capability's module (M62 `code_reader`).
  requiresCapabilities: ['pages'],
  entry: ['default'],
  // M66 (`8icfbtzp`): `workflow-tools` — its mount condition (only a thread with
  // `workflow_step_pin`) is held by the server's owner.
  // 2.1.193 (M66 `8icfbtzp`): `dispatch-tools` — its mount condition (top-level, undelegated,
  // `workflow-dispatch`) is held by the server's owner.
  servers: [POOL, 'plan-tools', 'c4s-tools', 'spec-skill-tools', 'transagent-tools', 'run-tools', 'workflow-tools', 'dispatch-tools'],
  uiChrome: 'overlay',
  posture: { kind: 'follow-thread' },
  builtinGroups: ['shell', 'file-read', 'file-write', 'web', 'delegation'],
  operationClasses: 'all',
  subagent: 'spec-explore',
  pluginSubagents: 'accepts',
  backgroundTasks: 'allowed',
  interactionRules: INTERACTION_RULES.chat,
  promptComposition: 'default',
  // `Wiążący skill: styl pisania projektu` (2.1.121, M05 `iatop5pj`).
  bindingSkill: { kind: 'writing-style' },
  threadArtifact: 'plan_path',
  // L15 `6jkqb2h4` (2.1.176): optional — plan_path is NULL until the thread has a plan (`chat-thread`).
  threadAnchoring: 'optional',
};
