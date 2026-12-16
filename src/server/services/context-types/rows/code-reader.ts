/**
 * 2.1.89 (M62 `m62ctxreg`) — the `code_reader` row, contributed by the code root
 * module, its sole owner. M62 exists only with the capability `code-root`; the
 * row's `Wymaga możliwości` cell is empty, so it inherits that requirement and the
 * value exists only in a project that has the capability (M44 `tug9fzdn`).
 *
 * 2.1.151 (M62 `m62ctxreg`, M74 `t6h0l0p3`) — the LIGHT value of workflow nodes.
 * The code chat, the consultation of a code project, briefs and project skills
 * moved to M74 (`codebase_chat`); this row keeps only the reads.
 *
 * - `Wejście: —` — a thread of this value is opened by a workflow node or by
 *   `c4s agent --ct code_reader` (M11); the interface has no entry to it. The row
 *   therefore takes part neither in the one-default rule nor in the consultation
 *   condition of the registry (M44).
 * - `Serwery: + code-tools + workflow-tools` — row positions, not the pool (M44
 *   `7q3ny9bb`, M62 `hi30kf0r`). `workflow-tools` is mounted by its owner
 *   (M66 `8icfbtzp`) only in a thread with `workflow_step_pin`. No `c4s-tools`
 *   (no consultation), no `spec-skill-tools` (no `update_skill_file`), no
 *   `transagent-tools` (no `runTransagent`), no `brief-tools`.
 * - `Postura: niedostępna` — the node only reads, so there is nothing to plan;
 *   `planMode: true` is refused on input (M05 `yazwev1g`).
 * - `Grupy wbudowane: —` — code is read through the code-root read operations;
 *   built-ins would bypass the exclusions and the ban on code writes. The row
 *   brings no subagent, so it does not keep `delegation` either. A row without
 *   built-in groups is exempt from the hard-sandbox requirement (M05), so a
 *   workflow sub-thread of this value runs on a host without bubblewrap or
 *   seatbelt.
 * - `Klasy operacji: read` — the only class; the step-pin gate (removing `transagent` and `runs`,
 *   M44 `3f5ej79s`) has nothing to take away. A workflow sub-thread of this value
 *   has no `ask`: the row has neither the class `peer` nor the server `c4s-tools`
 *   (2.1.193, M62 `m62ctxreg`).
 * - `Zadania w tle: wyłączone` — the turn keeps no built-in group, so nothing
 *   starts background work.
 */
import { CODE_READER_COMPOSITION } from '../../system-prompt/compositions/code-reader.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ContextTypeRow } from '../row.js';

/** M62's module requirement (L19 `Moduł wymaga`). */
export const CODE_READER_MODULE_REQUIRES = ['code-root'] as const;

export const CODE_READER_ROW: ContextTypeRow = {
  value: 'code_reader',
  owner: 'M62',
  moduleRequires: CODE_READER_MODULE_REQUIRES,
  requiresCapabilities: [],
  // `Wejście: —` (2.1.151, M62 `m62ctxreg`): opened by a workflow node or `c4s agent --ct code_reader`.
  entry: [],
  // `+ code-tools + workflow-tools` (2.1.151, M62 `m62ctxreg`).
  servers: ['code-tools', 'workflow-tools'],
  uiChrome: 'overlay',
  posture: { kind: 'unavailable', reason: 'the node only reads, so there is nothing to plan' },
  builtinGroups: 'none',
  operationClasses: ['read'],
  subagent: null,
  pluginSubagents: 'rejects',
  backgroundTasks: 'disabled',
  // `Reguły domenowe` — M62 `zx2g02js`, the body of `<interaction_context
  // type="code_reader">` (`szablon-interaction-context-code-reader`).
  interactionRules: INTERACTION_RULES.code_reader,
  // `Kompozycja: własna` — the M48 `y6n9tgta` recipe; what it leaves out and why
  // is M62 `9wwk2bto` (see `compositions/code-reader.ts`).
  promptComposition: { own: CODE_READER_COMPOSITION },
  // `Wiążący skill: —` (2.1.121, M62 `m62ctxreg`).
  bindingSkill: { kind: 'none', reason: 'a code project has no writing style, and reading code has no genre methodology' },
  threadArtifact: null,
  threadAnchoring: null,
};
