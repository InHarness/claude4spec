/**
 * M23 `jbcb06l2` — the `patch` row, contributed by Patches. 2.1.121: the patch
 * lives in the specification (M36 `ff7ootuy` gates the `patches` entry by
 * `pages`), while `briefs` moved to the Codebase type — so the row requires
 * `pages`, and a Specification project keeps `chat`, `patch` and `pages_reader`
 * (2.1.176). The row has neither `threads:dispatch` nor `remote-runs:dispatch`,
 * so a patch thread neither orchestrates, lists artifact sets nor orders Runs.
 *
 * `Grupy wbudowane: file-read, file-write, delegation` (2.1.128, 2.2.41, M23
 * `jbcb06l2`) — the row does not narrow file access beyond the project's setting:
 * the agent changes the specification with operation tools and file tools;
 * `delegation` because the row brings `spec-explore`. `shell` is not kept
 * (2.2.41): a patch turn has no shell — shell is for repository work, and
 * applying a patch is not. `web` is not kept: the
 * change is carried by the patch artifact and placed by the specification, so
 * applying a patch reaches for no source outside them.
 */
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ContextTypeRow } from '../row.js';

export const PATCH_ROW: ContextTypeRow = {
  value: 'patch',
  owner: 'M23',
  moduleRequires: ['pages'],
  // 2.2.8 (brief §3.1): `Wymaga: patches` — the value exists only in a project
  // whose type has the subject `patches` (on top of M23's `pages`).
  requires: ['patches'],
  cells: {
    self: ['*:read', '*:write'],
    others: ['consultations:dispatch'],
    except: [],
  },
  // `Wejście: zlecenie` (2.1.193, L15 `6jkqb2h4`, M46 `exchr4q9`): a patch thread is
  // founded by an artifact or by a delegation (`runTransagent` with `payload.patchPath`).
  entry: ['dispatch'],
  uiChrome: 'overlay',
  posture: { kind: 'follow-thread' },
  builtinGroups: ['file-read', 'file-write', 'delegation'],
  subagent: 'spec-explore',
  pluginSubagents: 'accepts',
  backgroundTasks: 'allowed',
  interactionRules: INTERACTION_RULES.patch,
  promptComposition: 'default',
  // `Wiążący skill: styl pisania projektu` (2.1.121, M23 `jbcb06l2`) — the patch
  // methodology is carried by the style's subfile (M15 `0iigej8b`).
  bindingSkill: { kind: 'writing-style' },
  threadArtifact: 'patch_path',
  // L15 `6jkqb2h4` (2.1.176): obligatory — context_type='patch' ⇒ patch_path IS NOT NULL (`chat-thread`).
  threadAnchoring: 'required',
};
