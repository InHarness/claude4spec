/**
 * 2.1.129 (M70 `spsrlmu3`) — the `workflow_editor` row, contributed by the
 * workflow description module, its sole owner (first posture of L15). M70
 * requires the capability `workflow` (`Moduł wymaga`, `ihwrqlz4`); the row's
 * `Wymaga możliwości` cell is empty, so it inherits that requirement and the
 * value exists only in a project that has the capability (M44 `tug9fzdn`).
 *
 * - `Wejście: domyślny` — the one default value of a Workflow project (the
 *   project has no `pages`, so no `chat`); the start-up check keeps it the only
 *   one (M44 `8rnqx0vu`).
 * - `Serwery: + workflow-description-tools` — a row position, not the pool
 *   (M70 `eaej3gkh`); its owner mounts it only with `workflow`.
 * - `Postura: niedostępna` — a project without pages has no plans, and a change
 *   of the description is one write of the whole file; `planMode: true` is
 *   refused on input (M05 `yazwev1g`).
 * - `Grupy wbudowane: —` — the root's directory is on the deny-list
 *   (`agentDirectFs: nie`), so built-in tools would not touch the description
 *   anyway; the turn keeps the core only.
 * - `Klasy operacji: read, write` — the read and the write of the description.
 * - `Subagent: —`; `Zadania w tle: wyłączone` — the turn's work is the read and
 *   the write of one file, nothing to run in the background.
 * - `Reguły domenowe` — M70 `bn30plik`, the snippet
 *   `szablon-interaction-context-workflow-editor`.
 * - `Kompozycja: własna` — M70 `un2vdhwm` (`compositions/workflow-editor.ts`).
 * - `Wiążący skill: —` — a Workflow project has no writing style (the style
 *   module requires pages).
 * - `Wątek: —`. No `konsultacja`: in v1 another project's question about a
 *   workflow has no addressee.
 */
import { WORKFLOW_EDITOR_COMPOSITION } from '../../system-prompt/compositions/workflow-editor.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { WORKFLOW_CAPABILITY_NAME } from '../../../../shared/root-kinds.js';
import type { ContextTypeRow } from '../row.js';

/** M70's module requirement (L19 `Moduł wymaga`). */
export const WORKFLOW_EDITOR_MODULE_REQUIRES = [WORKFLOW_CAPABILITY_NAME] as const;

export const WORKFLOW_EDITOR_ROW: ContextTypeRow = {
  value: 'workflow_editor',
  owner: 'M70',
  moduleRequires: WORKFLOW_EDITOR_MODULE_REQUIRES,
  requiresCapabilities: [],
  entry: ['default'],
  // A name, not an import of the server's module: a row must not pull a server's runtime into the registry.
  servers: ['workflow-description-tools'],
  uiChrome: 'overlay',
  posture: {
    kind: 'unavailable',
    reason: 'a project without pages has no plans, and a change of the description is one write of the whole file',
  },
  builtinGroups: 'none',
  operationClasses: ['read', 'write'],
  subagent: null,
  backgroundTasks: 'disabled',
  interactionRules: INTERACTION_RULES.workflow_editor,
  promptComposition: { own: WORKFLOW_EDITOR_COMPOSITION },
  bindingSkill: { kind: 'none', reason: 'a Workflow project has no writing style, because the style module requires pages' },
  threadArtifact: null,
};
