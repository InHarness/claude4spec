/**
 * 2.1.89 (M62 `m62ctxreg`) — the `code_reader` row, contributed by the code root
 * module, its sole owner. M62 exists only with the capability `code-root`; the
 * row's `Wymaga możliwości` cell is empty, so it inherits that requirement and the
 * value exists only in a project that has the capability (M44 `tug9fzdn`). No
 * project type pairs `pages` with `code-root` today — such a set would have two
 * `domyślny` values (`chat` and `code_reader`), which the start-up check refuses.
 *
 * - `Serwery: + code-tools + spec-skill-tools` — row positions, not the pool (M44
 *   `7q3ny9bb`): the row does not take `pula`, so the turn gets the base set plus
 *   `code-tools` and, 2.1.96 (M62 `m62ctxreg`, M52 `hdkx97wq`), `spec-skill-tools`
 *   for the project's own skill packages (`update_skill_file`).
 * - `Postura: niedostępna` — the agent changes no code, so there is nothing to
 *   plan, and a skill package write does not go through a plan; `planMode: true`
 *   is refused on input (M05 `yazwev1g`).
 * - `Grupy wbudowane: —` (2.1.128) — code is read through the code-root read
 *   operations; built-ins would bypass the exclusions and the ban on code writes.
 *   The row brings no subagent, so it does not keep `delegation` either — that is
 *   what keeps a native subagent from writing: none can be spawned. The project
 *   directory (the `sources` root, `agentDirectFs: nie`) also sits on the
 *   deny-list, so the turn requires the hard sandbox (M05 `lr7b5blv`); that
 *   sandbox's filesystem lists are not a write gate of their own (see
 *   `AgentExecutionScope.claudeSandbox`).
 * - `Klasy operacji: read, write, turn` (2.1.96, 2.1.121) — `write` admits
 *   `update_skill_file`; the only write the row's servers carry is that one, so the
 *   agent still writes no code and no git. `turn` admits `runTransagent`.
 * - `+ transagent-tools` (2.1.121, M62 `m62ctxreg`, M46 `exchr4q9`) — a request for
 *   a change in the code only ends in a brief: the turn founds a `brief` banka
 *   with `runTransagent` (M62 `z88ybqlk`). The server's owner mounts it only in a
 *   top-level thread; in a peer turn the profile gate narrows the classes to
 *   {`read`, `plan`}, so `runTransagent` (class `turn`) is cut and a consultation
 *   founds no banka. The posture stays `unavailable` (the banka writes a brief,
 *   not a plan) and background tasks stay off (`runTransagent` blocks until the
 *   child's turn ends).
 * - `Zadania w tle: wyłączone` — the turn keeps no built-in group, so nothing
 *   starts background work.
 * - The consultation conditions of M44 `8rnqx0vu` hold: no consultation server,
 *   posture `niedostępna`. 2.1.96: the row does not take the write away from a
 *   peer turn — the profile gate does (`turnOperationClasses`, M44 `3f5ej79s`):
 *   in a consultation of the project `update_skill_file` is cut and
 *   `spec-skill-tools`, left with no tool, is not mounted. `ask` (M11) requires `pages`,
 *   so in a project with `code-root` and without `pages` (Codebase) `code_reader`
 *   is the one consultation value: a consultation of that project runs here and,
 *   having no `plan` class, answers without a plan line (`routes/threads.ts`).
 * - `+ workflow-tools` (2.1.122, M65 `1zgve19j`) — the nodes of `brief-implementation`
 *   that only read (planner, verifier, reviewer) run in `code_reader`, without
 *   `implementation-tools`; their step tools come from `workflow-tools`, mounted
 *   by its owner only in a workflow sub-thread (`workflow_step_pin`).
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
  entry: ['default', 'consultation'],
  // 2.1.122 (M65 `1zgve19j`, M62): `+ workflow-tools` — the reading nodes of a workflow run in this
  // value; the server's owner (M66 `8icfbtzp`) mounts it only in a thread with `workflow_step_pin`, so
  // an ordinary code_reader conversation never has it.
  servers: ['code-tools', 'spec-skill-tools', 'transagent-tools', 'workflow-tools'],
  uiChrome: 'overlay',
  posture: { kind: 'unavailable', reason: 'the agent changes no code, so there is nothing to plan; a skill package write does not go through a plan' },
  builtinGroups: 'none',
  operationClasses: ['read', 'write', 'turn'],
  subagent: null,
  backgroundTasks: 'disabled',
  // `Reguły domenowe` — M62 `z88ybqlk`, the body of `<interaction_context
  // type="code_reader">` (`szablon-interaction-context-code-reader`).
  interactionRules: INTERACTION_RULES.code_reader,
  // `Kompozycja: własna` — the M48 `y6n9tgta` recipe; what it leaves out and why
  // is M62 `w0mos7e2` (see `compositions/code-reader.ts`).
  promptComposition: { own: CODE_READER_COMPOSITION },
  // `Wiążący skill: —` (2.1.121, M62 `m62ctxreg`).
  bindingSkill: { kind: 'none', reason: 'a code project has no writing style, and reading code has no genre methodology' },
  threadArtifact: null,
};
