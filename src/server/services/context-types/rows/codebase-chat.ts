/**
 * 2.1.151 (M74 `t6h0l0p3`) — the `codebase_chat` row, contributed by Codebase Chat,
 * its sole owner. It replaces the retired value `brief` (M21 `m21ctxreg` now stands
 * in the second posture: a thread with a brief is a `codebase_chat` thread with
 * `chat_thread.brief_path` set). M74 exists only with the capabilities `code-root`
 * (M62 `61fgtw04`) and `briefs` (M21 `dcagtfpe`) — its `Moduł wymaga` (`b5gyjl4w`);
 * the row's `Wymaga możliwości` cell is empty, so it inherits both.
 *
 * - `Wejście: domyślny + konsultacja` — the default value of a Codebase project and
 *   the value a consultation of that project runs in. `domyślny` assumes a project
 *   type whose set has no other default value: a type pairing `pages` with
 *   `code-root` would have two (`chat`, `codebase_chat`), which the start-up check
 *   refuses (M44 `8rnqx0vu`).
 * - `Serwery: + code-tools + brief-tools + spec-skill-tools + c4s-tools +
 *   workflow-tools` — row positions, not the pool (M44 `7q3ny9bb`).
 *   `transagent-tools` is not in the row (`qok1sl39`): the conversation opens no
 *   child threads. 2.1.169: `workflow-tools` is, for the workflow nodes working in
 *   this value; its mount condition (a thread with `workflow_step_pin`) is its
 *   owner's (M66 `8icfbtzp`). In such a sub-thread the profile gate takes away
 *   `transagent` and `runs` only (M44 `3f5ej79s`, 2.1.193), so `c4s-tools` keeps `ask` there — the
 *   row has the class `peer` and the server `c4s-tools` — and background tasks
 *   are off as in every child thread.
 * - `Postura: niedostępna` — the agent changes no code; the brief and the plan
 *   come as artifact-proposals, not through plan mode.
 * - `Grupy wbudowane: delegation` — only to spawn `diff-explore`.
 * - `Klasy operacji: read, write, brief, peer`. A peer turn narrows them to the
 *   intersection with {`read`, `plan`, `brief`} (M44 `3f5ej79s`).
 * - `Subagenci pluginów: nie przyjmuje` — the value runs a consultation, and a
 *   value with `Wejście: konsultacja` rejects plugin subagents (M44 `8rnqx0vu`).
 * - `Zadania w tle: dozwolone` — the `diff-explore` fan-out of a brief with
 *   `origin`; a peer turn has them off beyond the row (M44).
 * - `Wiążący skill: —` — a code project has no writing style; `brief-authoring` is
 *   an entry of the turn's skill catalog, loaded by a rule of the mode.
 * - `Wątek: chat_thread.brief_path` — OPTIONAL.
 */
import { CODEBASE_CHAT_COMPOSITION } from '../../system-prompt/compositions/codebase-chat.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ContextTypeRow } from '../row.js';

/** M74's module requirement (L19 `Moduł wymaga`, `b5gyjl4w`). */
export const CODEBASE_CHAT_MODULE_REQUIRES = ['code-root', 'briefs'] as const;

export const CODEBASE_CHAT_ROW: ContextTypeRow = {
  value: 'codebase_chat',
  owner: 'M74',
  moduleRequires: CODEBASE_CHAT_MODULE_REQUIRES,
  requiresCapabilities: [],
  entry: ['default', 'consultation'],
  servers: ['code-tools', 'brief-tools', 'spec-skill-tools', 'c4s-tools', 'workflow-tools'],
  uiChrome: 'overlay',
  posture: {
    kind: 'unavailable',
    reason: 'the agent changes no code; a brief and a plan come as artifact-proposals, not through plan mode',
  },
  builtinGroups: ['delegation'],
  operationClasses: ['read', 'write', 'brief', 'peer'],
  subagent: 'diff-explore',
  // `Subagenci pluginów: nie przyjmuje` (M74 `t6h0l0p3`, 2.1.193) — a value with
  // `Wejście: konsultacja` rejects them (M44 `8rnqx0vu`).
  pluginSubagents: 'rejects',
  backgroundTasks: 'allowed',
  // `Reguły domenowe` — M74 `z88ybqlk`.
  interactionRules: INTERACTION_RULES.codebase_chat,
  // `Kompozycja: własna` — M74 `w0mos7e2`.
  promptComposition: { own: CODEBASE_CHAT_COMPOSITION },
  bindingSkill: {
    kind: 'none',
    reason: 'a code project has no writing style; brief-authoring is an entry of the turn skill catalog, loaded by a rule of the mode',
  },
  threadArtifact: 'brief_path',
  // L15 `6jkqb2h4` (2.1.176): optional — a `codebase_chat` thread may have no brief (`chat-thread`).
  threadAnchoring: 'optional',
};
