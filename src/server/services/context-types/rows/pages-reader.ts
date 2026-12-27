/**
 * 2.1.176 (M02 `6exnmup9`, M44 `3f5ej79s` index of values) — the `pages_reader`
 * row, contributed by M02, its only owner (posture one). It replaces the retired
 * value `ask` (until 2.1.176 M11's row) without an alias; the threads of `ask`
 * are migrated to it (M05 `xk9dznb0`, migration 075).
 *
 * `Wejście: nowy wątek + konsultacja`: in a project with pages it carries every
 * consultation another project asks of this one (M11 `m11dcore`), and it can be
 * opened directly as a new thread. Read-only towards the spec comes from two
 * columns — the posture pinned to plan mode (mechanics: M05 `yazwev1g`) and
 * the cells `*:read` only (2.2.18, M02 `6exnmup9`: the turn answers but writes
 * nothing in the project — a plan neither — nor orders further turns). The row
 * has no `consultations:dispatch`, so a consultation never chains onto another
 * peer (M02 `af4wppr1`). The `mcp` channel counts the same `self` without turn
 * modifiers, so a `pages_reader` connection lists the plan reads and neither
 * `create_plan` nor `update_plan` (M12 `ecawzsbr`).
 *
 * `Wymaga możliwości: pages` only — the registry filter (M44 `tug9fzdn`) puts the
 * value into the registry of every project type with that capability, with no
 * entry in the type's module.
 *
 * `Grupy wbudowane: file-read, file-write, delegation` (2.2.41) — the row does not
 * narrow file access beyond the project's setting and the pinned posture, which
 * already make it read-without-write; `delegation` because the row brings
 * `spec-explore`. `shell` is not kept: the file scope hides it, and the row
 * restores nothing, because its pinned plan posture removes it anyway. `web` is
 * not kept: a consultation answers with what this
 * specification and the workspace projects it read say, naming the source; a
 * source outside them is not the project's answer, and every reach to the web
 * prolongs the headless consumer's hold.
 */
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ContextTypeRow } from '../row.js';

export const PAGES_READER_ROW: ContextTypeRow = {
  value: 'pages_reader',
  owner: 'M02',
  moduleRequires: [],
  // M02 `6exnmup9`: `Wymaga możliwości: pages` — in a project without pages the
  // consultation runs in that project's `konsultacja` value (M44).
  requires: ['pages'],
  // 2.2.8 (brief §3.1); 2.2.18 (M02 `6exnmup9`): `plans:write` is gone.
  cells: {
    self: ['*:read'],
    others: ['*:read'],
    except: [{ operation: 'get_patch', reason: 'works only on the patch pinned to a `patch` thread' }],
  },
  entry: ['new-thread', 'consultation'],
  // `Powłoka: overlay` — the same variant as the default value (M53 `9fg6yjcp`).
  uiChrome: 'overlay',
  posture: {
    kind: 'pinned',
    planMode: true,
    reason: 'reading without writing reuses the existing plan-mode posture, not a new mechanism',
  },
  builtinGroups: ['file-read', 'file-write', 'delegation'],
  // `Subagent: spec-explore` — the one the default value gets; the type brings no definition of its own.
  subagent: 'spec-explore',
  // `Subagenci pluginów: nie przyjmuje` (M02 `6exnmup9`, 2.1.193) — the simplest
  // read-only mode, and it runs consultations: a value with `Wejście: konsultacja`
  // rejects them (M44 `8rnqx0vu`). Who needs them works in `chat` (M05 `iatop5pj`).
  pluginSubagents: 'rejects',
  // `Zadania w tle: wyłączone` — the consumer is headless and holds the request to the end of the turn.
  backgroundTasks: 'disabled',
  // `Reguły domenowe`: M02 `m11askrul`, rendered as `<interaction_context type="pages_reader">` (M02 `er527xn7`).
  interactionRules: INTERACTION_RULES.pages_reader,
  promptComposition: 'default',
  // `Wiążący skill: styl pisania projektu` (M02 `6exnmup9`).
  bindingSkill: { kind: 'writing-style' },
  // `Wątek: —` — the type has no artifact; resuming needs nothing but the conversation.
  threadArtifact: null,
  threadAnchoring: null,
};
