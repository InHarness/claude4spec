/**
 * M21 `m21ctxreg` — the `brief` row, contributed by Briefs. M21 exists only in a
 * project with the capability `briefs`, so the row inherits that requirement
 * (empty `Wymaga możliwości` cell). `Grupy wbudowane: shell, file-read, file-write,
 * web` (2.1.95) — the brief's content arrives through the brief read and the
 * style's through the skill read, so those built-ins are not needed; denied
 * whatever the project's file-access setting. `delegation` is kept: the row's
 * `Subagent` is `diff-explore`, and a row with a subagent must keep that group
 * (M44 `8rnqx0vu`, checked at start-up by `validateContextTypeRegistry`).
 */
import { BRIEF_COMPOSITION } from '../../system-prompt/compositions/brief.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ContextTypeRow } from '../row.js';

export const BRIEF_ROW: ContextTypeRow = {
  value: 'brief',
  owner: 'M21',
  moduleRequires: ['briefs'],
  requiresCapabilities: [],
  entry: [],
  servers: ['release-tools', 'brief-tools'],
  uiChrome: 'brief-detail',
  posture: { kind: 'follow-thread' },
  builtinGroups: ['shell', 'file-read', 'file-write', 'web'],
  // ASSUMPTION:dev-context-registry-brief-classes — `wszystkie` as written; admits release-tools writes.
  operationClasses: 'all',
  subagent: 'diff-explore',
  backgroundTasks: 'allowed',
  interactionRules: INTERACTION_RULES.brief,
  promptComposition: { own: BRIEF_COMPOSITION },
  // `Wiążący skill` (2.1.121): `—` for now — the brief methodology leaves the
  // writing style, and the host skill `brief-authoring` that carries it arrives
  // with the unit that moves the brief into the code project.
  bindingSkill: {
    kind: 'none',
    reason: 'the brief methodology no longer lives in the writing style; the host skill that carries it is not registered yet',
  },
  threadArtifact: 'brief_path',
};
