/**
 * 2.1.89 (M62 `m62ctxreg`) — the `code_reader` row, contributed by the code root
 * module, its sole owner. M62 exists only with the capability `code-root`; the
 * row's `Wymaga możliwości` cell is empty, so it inherits that requirement and the
 * value exists only in a project that has the capability (M44 `tug9fzdn`). No
 * project type pairs `pages` with `code-root` today — such a set would have two
 * `domyślny` values (`chat` and `code_reader`), which the start-up check refuses.
 *
 * - `Serwery: + code-tools` — a row position, not the pool (M44 `7q3ny9bb`): the
 *   row does not take `pula`, so the turn gets the base set plus `code-tools`.
 * - `Postura: niedostępna` — the agent changes nothing, so there is nothing to
 *   plan; `planMode: true` is refused on input (M05 `yazwev1g`).
 * - `Grupy wbudowane: wszystkie` — code is read through the code-root read
 *   operations; built-ins would bypass the exclusions and the read-only rule.
 *   With every group denied the turn has no `delegation` either, and the project
 *   directory (the `sources` root, `agentDirectFs: nie`) sits on the deny-list,
 *   so the turn runs under the hard sandbox (M05 `lr7b5blv`).
 * - `Zadania w tle: wyłączone` — no built-ins, so nothing starts background work.
 * - The consultation conditions of M44 `8rnqx0vu` hold: classes ⊆ {read, plan},
 *   no consultation server, posture `niedostępna`. ASSUMPTION:dev-0900 — `ask`
 *   (M11) carries no capability requirement, so a type with `code-root` and without
 *   `pages` would have two consultation values; no host type has `code-root` yet.
 */
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ContextTypeRow } from '../row.js';

/** M62's module requirement (L19 `Moduł wymaga`). */
export const CODE_READER_MODULE_REQUIRES = ['code-root'] as const;

export const CODE_READER_ROW: ContextTypeRow = {
  value: 'code_reader',
  owner: 'M62',
  moduleRequires: CODE_READER_MODULE_REQUIRES,
  requiresCapabilities: [],
  entry: ['default', 'consultation'],
  servers: ['code-tools'],
  uiChrome: 'overlay',
  posture: { kind: 'unavailable', reason: 'the agent changes nothing, so there is nothing to plan' },
  builtinGroups: 'all',
  operationClasses: ['read'],
  subagent: null,
  backgroundTasks: 'disabled',
  // STUB (stubs.json `code-reader-rules-composition`): the domain rules (M62
  // `z88ybqlk`) and the own composition (M62 `w0mos7e2`) belong to unit
  // `code-reader-prompt`; until it lands the row renders an empty rules body and
  // the default frame.
  interactionRules: INTERACTION_RULES.code_reader,
  promptComposition: 'default',
  threadArtifact: null,
};
