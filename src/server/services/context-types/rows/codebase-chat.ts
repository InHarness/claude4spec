/**
 * 2.1.151 (M74 `t6h0l0p3`) — the `codebase_chat` row, contributed by Codebase Chat,
 * its sole owner. It replaces the retired value `brief` (M21 `m21ctxreg` now stands
 * in the second posture: a thread with a brief is a `codebase_chat` thread with
 * `chat_thread.brief_path` set). M74 exists only with the subjects `sources`
 * (M62 `61fgtw04`) and `briefs` (M21 `dcagtfpe`) — its `Moduł wymaga` (`b5gyjl4w`);
 * the row's `Wymaga możliwości` cell is empty, so it inherits both.
 *
 * - `Wejście: domyślny` (2.2.18) — the default value of a Codebase project: the
 *   human's conversation with the code. A consultation of that project runs in
 *   `code_reader` (M62 `m62ctxreg`), not here. `domyślny` assumes a project
 *   type whose set has no other default value: a type pairing `pages` with
 *   `sources` would have two (`chat`, `codebase_chat`), which the start-up check
 *   refuses (M44 `8rnqx0vu`).
 * - The row names no servers (2.2.8, M44 `7q3ny9bb`): its tools come from its
 *   cells. Without `threads:dispatch` the conversation opens no child threads
 *   (`runTransagent` is absent, M46 `exchr4q9`); its only delegation is spawning
 *   `diff-explore`. The engine tools of a workflow node come from the pin
 *   (M66 `8icfbtzp`); in such a sub-thread `ask` stays, since the row has
 *   `consultations:dispatch` toward others.
 * - `releases:write` in `self` (2.2.38, M74 `t6h0l0p3`, `aaico1m4`): the release
 *   of the own project after consent — `release_create` / `release_update` are in
 *   the turn outside plan mode. The release commit is the mode's ONLY git write;
 *   it stages the `sources` root, as in every other project type (M62 `fxwttx2v`,
 *   M17 `ue08e9a1`). The agent still writes no code and switches no branch.
 * - `Postura: niedostępna` — the agent changes no code; the brief comes as an
 *   artifact-proposal, not through plan mode.
 * - `Grupy wbudowane: delegation` — only to spawn `diff-explore`.
 * - `Subagenci pluginów: nie przyjmuje` — the turn's only delegation is spawning
 *   `diff-explore` (2.2.18, M74 `t6h0l0p3`).
 * - `Zadania w tle: dozwolone` — the `diff-explore` fan-out in window generation
 *   mode (2.2.36, M74 `z88ybqlk`); a workflow sub-thread has them off beyond the
 *   row (M44 `3f5ej79s`).
 * - `Wiążący skill: —` — a code project has no writing style; `brief-authoring` is
 *   an entry of the turn's skill catalog, loaded by a rule of the mode.
 * - `Wątek: chat_thread.brief_path` — OPTIONAL. The row's commission key is
 *   `briefPath` (2.2.36, M46 `exchr4q9`): the dispatcher derives it from
 *   `threadArtifact: 'brief_path'`, and a commissioned thread starts with that
 *   existing brief pinned; a commission without the key gives a thread with no brief.
 */
import { CODEBASE_CHAT_COMPOSITION } from '../../system-prompt/compositions/codebase-chat.js';
import { INTERACTION_RULES } from '../../interaction-rules.js';
import { MODULE_REQUIREMENTS } from '../../../project-types/module-requirements.js';
import type { ContextTypeRow } from '../row.js';

/** M74's module requirement (L19 `Moduł wymaga`, `b5gyjl4w`; 2.2.8 brief §1.5: `sources` + `briefs`). */
export const CODEBASE_CHAT_MODULE_REQUIRES: readonly string[] = MODULE_REQUIREMENTS.M74!;

export const CODEBASE_CHAT_ROW: ContextTypeRow = {
  value: 'codebase_chat',
  owner: 'M74',
  moduleRequires: CODEBASE_CHAT_MODULE_REQUIRES,
  requires: [],
  // 2.2.8 (brief §3.1): no `threads:dispatch`, so `runTransagent` is absent and
  // the only delegation is `diff-explore`. 2.2.38 (M74 `t6h0l0p3`): `releases:write`
  // for the own project's release after consent — the release commit (staging the
  // `sources` root) is the only git write of this mode.
  cells: {
    self: ['*:read', 'briefs:write', 'releases:write', 'skills:write'],
    others: ['consultations:dispatch', 'releases:read'],
    except: [
      { operation: 'list_commands', reason: 'project commands belong to a brief implementation' },
      { operation: 'mark_brief_implemented', reason: 'only a brief implementation hands a brief back as implemented' },
      { operation: 'get_dependencies', reason: 'needs the pin of a brief unit' },
    ],
  },
  // 2.2.18 (M74 `t6h0l0p3`): `Wejście: domyślny` only — a consultation of a
  // Codebase project runs in `code_reader` (M62 `m62ctxreg`).
  entry: ['default'],
  uiChrome: 'overlay',
  posture: {
    kind: 'unavailable',
    reason: 'the agent changes no code; a brief comes as an artifact-proposal, not through plan mode',
  },
  builtinGroups: ['delegation'],
  subagent: 'diff-explore',
  // `Subagenci pluginów: nie przyjmuje` (M74 `t6h0l0p3`, 2.2.18) — the turn's only
  // delegation is spawning `diff-explore`.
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
