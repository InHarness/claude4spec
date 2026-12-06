/**
 * 2.1.103, 2.1.106, 2.1.115 (M65 `pj3hrslu`) — the `brief_implementation` row, contributed by the
 * brief implementation module, its sole owner (first posture of L15). M65
 * requires the capability `code-write` (`MODULE_REQUIREMENTS.M65`); the row's
 * `Wymaga możliwości` cell is empty, so it inherits that requirement and the
 * value exists only in a project that has the capability (M44 `tug9fzdn`).
 *
 * - `Wejście: —` — a thread of this value is founded only as a role sub-thread
 *   of a run of the workflow `brief-implementation` (by the M66 engine, through
 *   the server-side turn function, M05 `nue74ncb`), never by `POST /api/threads`.
 * - `Serwery: + implementation-tools + code-tools + workflow-tools` — row
 *   positions, not the pool, as at the owner of `code-tools`.
 *   `workflow-tools` is a row position because the engine's server is mounted
 *   only in a turn of a value whose row names it (M66 `8icfbtzp`); it carries
 *   the loop's tools (the step, the result, the run diff). `implementation-tools`
 *   is mounted per the `role` of the step pin (`IMPLEMENTATION_TOOLS_BY_ROLE`) —
 *   the declaration's `Narzędzia roli` column takes only the engine's tools,
 *   so it cannot express that.
 * - `Postura: niedostępna` — the workflow engine decides the step, so a role
 *   sub-thread has nothing to plan.
 * - `Grupy wbudowane: wszystkie` — for every role (2.1.106): code is read with
 *   the code-root reads and changed with the builder's code-write tools of
 *   `implementation-tools`; built-in tools would depend on the project setting
 *   and bring a shell the implementation never runs.
 * - `Klasy operacji: read, brief` (2.1.121) — `brief` admits `create_patch` and
 *   `mark_brief_implemented`, which have operation records and which
 *   `implementation-tools` mounts only for the builder and the auditor (M65
 *   `1zgve19j`); neither class cuts the builder's code-write tools, which have
 *   no operation record (M44 `3f5ej79s`, M65 `g6kq8zug`).
 * - `Subagent: —`; `Zadania w tle: wyłączone` — the engine waits for the end of
 *   the turn, and a background task would outlive the step.
 * - `Reguły domenowe` — M65 `mn0svltc`, rendered as the template
 *   `szablon-interaction-context-brief-implementation` filled from the step pin.
 * - `Kompozycja: własna` — M65 `8042q158` (`compositions/brief-implementation.ts`).
 * - `Wątek: —` (2.1.115) — the step pin belongs to the engine, not to an artifact.
 */
import { BRIEF_IMPLEMENTATION_COMPOSITION } from '../../system-prompt/compositions/brief-implementation.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { BRIEF_IMPLEMENTATION_CONTEXT_TYPE } from '../../../../shared/implementations.js';
import type { ContextTypeRow } from '../row.js';

/** M65's module requirement (L19 `Moduł wymaga`, `MODULE_REQUIREMENTS.M65`). */
export const BRIEF_IMPLEMENTATION_MODULE_REQUIRES = ['code-write'] as const;

export const BRIEF_IMPLEMENTATION_ROW: ContextTypeRow = {
  value: BRIEF_IMPLEMENTATION_CONTEXT_TYPE,
  owner: 'M65',
  moduleRequires: BRIEF_IMPLEMENTATION_MODULE_REQUIRES,
  requiresCapabilities: [],
  entry: [],
  // Names, not imports of the servers' modules: a row must not pull a server's runtime into the registry.
  servers: ['implementation-tools', 'code-tools', 'workflow-tools'],
  uiChrome: 'overlay',
  posture: { kind: 'unavailable', reason: 'the workflow engine decides the step, so a role sub-thread has nothing to plan' },
  builtinGroups: 'all',
  operationClasses: ['read', 'brief'],
  subagent: null,
  backgroundTasks: 'disabled',
  interactionRules: INTERACTION_RULES.brief_implementation,
  promptComposition: { own: BRIEF_IMPLEMENTATION_COMPOSITION },
  // `Wiążący skill: —` (2.1.121, M65 `pj3hrslu`) — the role's skill and mode file
  // are pointed at by the step pin, not by the value (M65 `1zgve19j`).
  bindingSkill: { kind: 'none', reason: 'the step pin, not the value, points the role at its skill and mode file' },
  threadArtifact: null,
};
