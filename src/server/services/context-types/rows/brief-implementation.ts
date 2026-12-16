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
 *   mounts its whole set in every thread of this value, whatever the node
 *   (2.1.122, M65 `1zgve19j`); a `code_reader` thread never has it. The reading
 *   nodes (planner, verifier, reviewer, auditor) run in `code_reader`; the
 *   writing nodes — `builder`, `fixer` and `finalize`, which marks the brief —
 *   are threads of this value. No rule names a node that alone writes code
 *   (2.1.122, M65 `zz8f1kjj`): the write belongs to the thread type.
 * - `Postura: niedostępna` — the workflow engine decides the step, so a role
 *   sub-thread has nothing to plan.
 * - `Grupy wbudowane: —` — for every node (2.1.106, 2.1.122, 2.1.128): the core only; code is read with
 *   the code-root reads and changed with the code-write tools of
 *   `implementation-tools`; built-in tools would depend on the project setting
 *   and bring a shell the implementation never runs.
 * - `Klasy operacji: read, write, brief` (2.1.134) — `write` admits the code-write
 *   tools, whose operation records have that class (M65 `g6kq8zug`); `brief`
 *   admits `create_patch` and `mark_brief_implemented`, which have operation
 *   records. No class cuts the command tools: they have no operation record
 *   (M44 `3f5ej79s`).
 * - `Subagent: —`; `Zadania w tle: wyłączone` — the engine waits for the end of
 *   the turn, and a background task would outlive the step.
 * - `Reguły domenowe` — M65 `mn0svltc`, the snippet
 *   `szablon-interaction-context-brief-implementation`: the rules of the type,
 *   one variant for every node, nothing filled from the pin (2.1.122).
 * - `Kompozycja: własna` — M65 `8042q158` (`compositions/brief-implementation.ts`).
 * - `Wątek: —` (2.1.115) — the pin belongs to the engine, not to an artifact; 2.1.122
 *   (M36 `m36bind01`): the pin of a node's instance (its path in the run), no artifact column.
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
  builtinGroups: 'none',
  operationClasses: ['read', 'write', 'brief'],
  subagent: null,
  pluginSubagents: 'rejects',
  backgroundTasks: 'disabled',
  interactionRules: INTERACTION_RULES.brief_implementation,
  promptComposition: { own: BRIEF_IMPLEMENTATION_COMPOSITION },
  // `Wiążący skill: —` (2.1.122, M65 `pj3hrslu`) — a node's instructions are its prompt
  // in the description (M65 `zz8f1kjj`); a skill would repeat them in a second place.
  bindingSkill: { kind: 'none', reason: "the node's prompt in the description carries its instructions; a skill would repeat them in a second place" },
  threadArtifact: null,
  threadAnchoring: null,
};
