/**
 * 2.1.89 (M62 `m62ctxreg`) — the `code_reader` row, contributed by the code root
 * module, its sole owner. M62 exists only with the subject `sources`; the row's
 * `Wymaga możliwości` cell is empty, so it inherits that requirement and the
 * value exists only in a project whose model has the subject (M44 `tug9fzdn`).
 *
 * 2.1.151 (M62 `m62ctxreg`, M74 `t6h0l0p3`) — the LIGHT value of workflow nodes.
 * The code chat, the consultation of a code project, briefs and project skills
 * moved to M74 (`codebase_chat`); this row keeps only the reads.
 *
 * 2.2.18 (M62 `m62ctxreg`, M44 `8rnqx0vu`) — also the consultation value of a code
 * project: a consultation is a read-only question, so it runs here, with no
 * `runTransagent`, no `update_skill_file` and no `plans:write` tool.
 *
 * - `Wejście: konsultacja` — a thread of this value is opened by a consultation of
 *   this project by another one (M05 `e16mpnq3`), and otherwise by a workflow
 *   node or `c4s agent --ct code_reader` (M11). It is the only consultation value
 *   of a code project and meets the registry's conditions (M44 `8rnqx0vu`):
 *   posture `niedostępna`, `Subagenci pluginów: nie przyjmuje`, `Zadania w tle:
 *   wyłączone`. It has no `domyślny`, so it takes no part in the one-default rule.
 *   In a consultation turn the consultation-turn modifier keeps only `*:read`
 *   (M44 `sf7rtxwi`) — what the row has anyway.
 * - The row names no servers (2.2.8, M44 `7q3ny9bb`): `code-tools` mounts
 *   because `sources:read` / `releases:read` toward others keep its tools (M62
 *   `hi30kf0r`); the engine tools come from the pin (M66 `8icfbtzp`). No write
 *   cell and no `consultations:dispatch`, so no `ask`, no `update_skill_file`,
 *   no `runTransagent` and no brief writes.
 * - `Postura: niedostępna` — the node only reads, so there is nothing to plan;
 *   `planMode: true` is refused on input (M05 `yazwev1g`).
 * - `Grupy wbudowane: —` — code is read through the code-root read operations;
 *   built-ins would bypass the exclusions and the ban on code writes. The row
 *   brings no subagent, so it does not keep `delegation` either. A row without
 *   built-in groups is exempt from the hard-sandbox requirement (M05), so a
 *   workflow sub-thread of this value runs on a host without bubblewrap or
 *   seatbelt.
 * - `Zadania w tle: wyłączone` — the turn keeps no built-in group, so nothing
 *   starts background work.
 */
import { CODE_READER_COMPOSITION } from '../../system-prompt/compositions/code-reader.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ContextTypeRow } from '../row.js';

/** M62's module requirement (L19 `Moduł wymaga`). */
export const CODE_READER_MODULE_REQUIRES = ['sources'] as const;

export const CODE_READER_ROW: ContextTypeRow = {
  value: 'code_reader',
  owner: 'M62',
  moduleRequires: CODE_READER_MODULE_REQUIRES,
  requires: [],
  // 2.2.8 (brief §3.1): no write cell and no consultation.
  cells: {
    self: ['sources:read'],
    others: ['releases:read'],
    except: [{ operation: 'get_dependencies', reason: 'needs the pin of a brief unit' }],
  },
  // `Wejście: konsultacja` (2.2.18, M62 `m62ctxreg`): a consultation of this
  // project; otherwise opened by a workflow node or `c4s agent --ct code_reader`.
  entry: ['consultation'],
  uiChrome: 'overlay',
  posture: { kind: 'unavailable', reason: 'the node only reads, so there is nothing to plan' },
  builtinGroups: 'none',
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
