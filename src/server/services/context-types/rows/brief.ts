/**
 * M21 `m21ctxreg` — the `brief` row, contributed by Briefs. M21 exists only in a
 * project with the capability `briefs`, so the row inherits that requirement;
 * its own `Wymaga możliwości` cell adds `code-root` (2.1.121): the brief is
 * written in the code project, which reads its code with the code reads.
 *
 * - `Serwery: code-tools + brief-tools` (2.1.121) — the code reads and the delta
 *   of the attached specification's released releases come from `code-tools`;
 *   `release-tools` is gone from the row.
 * - `Grupy wbudowane: shell, file-read, file-write, web` (2.1.95) — code is read
 *   with the code reads (which keep the code root's exclusions), the brief's
 *   content through the brief read and the methodology through the skill read,
 *   so those built-ins are not needed; denied whatever the project's
 *   file-access setting. `delegation` is kept: the row's `Subagent` is
 *   `diff-explore`, and a row with a subagent must keep that group (M44
 *   `8rnqx0vu`, checked at start-up by `validateContextTypeRegistry`).
 * - `Klasy operacji: read, brief` (2.1.121) — the thread writes nothing but its
 *   brief and dispatches no turns.
 * - `Wiążący skill: skill hosta brief-authoring` (2.1.121, M21 `r3fozhs4`) — the
 *   brief methodology is one and does not depend on the writing style of the
 *   specification whose delta the brief reads.
 */
import { BRIEF_COMPOSITION } from '../../system-prompt/compositions/brief.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { BRIEF_AUTHORING_SKILL_SLUG } from '../../brief-authoring-skill.js';
import type { ContextTypeRow } from '../row.js';

export const BRIEF_ROW: ContextTypeRow = {
  value: 'brief',
  owner: 'M21',
  moduleRequires: ['briefs'],
  requiresCapabilities: ['code-root'],
  entry: [],
  servers: ['code-tools', 'brief-tools'],
  uiChrome: 'brief-detail',
  posture: { kind: 'follow-thread' },
  builtinGroups: ['shell', 'file-read', 'file-write', 'web'],
  operationClasses: ['read', 'brief'],
  subagent: 'diff-explore',
  backgroundTasks: 'allowed',
  interactionRules: INTERACTION_RULES.brief,
  promptComposition: { own: BRIEF_COMPOSITION },
  bindingSkill: { kind: 'host-skill', slug: BRIEF_AUTHORING_SKILL_SLUG },
  threadArtifact: 'brief_path',
};
