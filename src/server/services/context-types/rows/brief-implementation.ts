/**
 * 2.1.103 (M65 `pj3hrslu`) — the `brief_implementation` row, contributed by the
 * brief implementation module, its sole owner (first posture of L15). M65
 * requires the capability `code-write` (`MODULE_REQUIREMENTS.M65`); the row's
 * `Wymaga możliwości` cell is empty, so it inherits that requirement and the
 * value exists only in a project that has the capability (M44 `tug9fzdn`).
 *
 * - `Wejście: —` — a thread of this value is founded only by the
 *   implementation loop (through the server-side turn function, M05
 *   `nue74ncb`), never by `POST /api/threads`.
 * - `Serwery: + implementation-tools + code-tools` — row positions, not the
 *   pool, as at the owner of `code-tools`. `implementation-tools` is mounted
 *   per the pin's role (`IMPLEMENTATION_TOOLS_BY_ROLE`).
 * - `Postura: niedostępna` — the loop decides the step, so a role thread has
 *   nothing to plan.
 * - `Grupy wbudowane` — the one value with two postures, chosen by the pin's
 *   `role` (M44 `k3gkrn09`): `wszystkie` for planner, verifier and reviewer
 *   (they read code through the code-root reads, M65 `iwlvtnj7`), `—` for the
 *   builder, the only role that writes code. The row only tightens: a group the
 *   project setting denies stays denied for the builder too.
 * - `Klasy operacji: read`; `Subagent: —`; `Zadania w tle: wyłączone` — the
 *   loop waits for the end of the turn, and a background task would outlive
 *   the step.
 * - `Reguły domenowe` — M65 `mn0svltc`, rendered as the template
 *   `szablon-interaction-context-brief-implementation` filled from the pin.
 * - `Kompozycja: własna` — M65 `8042q158` (`compositions/brief-implementation.ts`).
 * - `Wątek: implementation_pin`.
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
  servers: ['implementation-tools', 'code-tools'],
  uiChrome: 'overlay',
  posture: { kind: 'unavailable', reason: 'the implementation loop decides the step, so a role thread has nothing to plan' },
  builtinGroups: { byPinRole: { planner: 'all', builder: 'none', verifier: 'all', reviewer: 'all' } },
  operationClasses: ['read'],
  subagent: null,
  backgroundTasks: 'disabled',
  interactionRules: INTERACTION_RULES.brief_implementation,
  promptComposition: { own: BRIEF_IMPLEMENTATION_COMPOSITION },
  threadArtifact: 'implementation_pin',
};
