/**
 * M05 `iatop5pj` — the `chat` row, contributed by the agent runtime. `Wejście:
 * domyślny`: a thread opened without naming a type gets this value (M44 `zvy49ysg`).
 * It has no mandatory artifact, which is why it can be the default.
 *
 * - `Grupy wbudowane: shell — przywraca: Bash, file-read, file-write, web,
 *   delegation` (2.1.128, 2.2.41, M05 `iatop5pj`) — the row does not narrow file
 *   access beyond the project's setting: the agent works on the project's pages
 *   and files as the setting allows. `shell` is a group the file scope hides
 *   (`ukrycie`), so the row keeps it only with a restoration (`przywrócenie`):
 *   chat with unlocked file access is often repository work (git, "Fix it with
 *   Agent", the `c4s` CLI), and only `Bash` returns — the other `shell` members
 *   stay hidden. `web` because a conversation about the specification reaches
 *   for sources outside it (a library's documentation, a standard it
 *   describes); `delegation` because the row brings `spec-explore`.
 */
import { INTERACTION_RULES } from '../../interaction-rules.js';
import type { ContextTypeRow } from '../row.js';

export const CHAT_ROW: ContextTypeRow = {
  value: 'chat',
  owner: 'M05',
  moduleRequires: [],
  // 2.1.89 (M05 `iatop5pj`): the value exists in projects with pages. Without them
  // the `domyślny` value comes from another module (`codebase_chat`, `workflow_editor`).
  // 2.2.8 — deliberate deviation from brief §3.1 (`requires: —`): M05 requires
  // nothing (brief §1.5), so an empty `requires` would put `chat` into the
  // Codebase and Workflow registries next to their own `Wejście: domyślny` value,
  // and the start-up check (exactly one default per type, M44 `8rnqx0vu`) would
  // stop the host. Reported to the specification as a patch.
  requires: ['pages'],
  // 2.2.8 (brief §3.1): `get_patch` and `mark_patch_applied` work only on a patch
  // pinned to a `patch` thread; 2.2.47 (P-CT1): `mark_patch_rejected` likewise,
  // so a `chat` thread does not have it.
  // 2.2.18 (M05 `iatop5pj`, M77 `v11xnvt3`): `others` also carries
  // `workflow-runs:dispatch` and `workflow:dispatch`. Whether a turn gets
  // them is decided by level 1 — the project type's mode toward others: a
  // type whose mode is `none` (e.g. `spec` for `workflow-runs:dispatch`) has
  // no `run_workflow` in a `chat` turn, a type that has the mode (Agent) has
  // it with `project` and `workflowProject` declared (M77 `n9aokqj2`).
  cells: {
    self: ['*:read', '*:write', 'threads:dispatch'],
    others: ['*:read', 'threads:dispatch', 'consultations:dispatch', 'workflow-runs:dispatch', 'workflow:dispatch'],
    except: [
      { operation: 'get_patch', reason: 'works only on the patch pinned to a `patch` thread' },
      { operation: 'mark_patch_applied', reason: 'works only on the patch pinned to a `patch` thread' },
      { operation: 'mark_patch_rejected', reason: 'works only on the patch pinned to a `patch` thread' },
    ],
  },
  entry: ['default'],
  uiChrome: 'overlay',
  posture: { kind: 'follow-thread' },
  builtinGroups: [
    {
      group: 'shell',
      restores: ['Bash'],
      reason:
        'chat with unlocked file access is often repository work (git, "Fix it with Agent", the c4s CLI); only Bash returns, the other shell members stay hidden',
    },
    'file-read',
    'file-write',
    'web',
    'delegation',
  ],
  subagent: 'spec-explore',
  pluginSubagents: 'accepts',
  backgroundTasks: 'allowed',
  // 2.2.26 (M44 `hfp69zte`, snippet `szablon-interaction-context-chat`): the row has a
  // body — `<interaction_context type="chat">` is no longer self-closing.
  interactionRules: INTERACTION_RULES.chat,
  promptComposition: 'default',
  // `Wiążący skill: styl pisania projektu` (2.1.121, M05 `iatop5pj`).
  bindingSkill: { kind: 'writing-style' },
  threadArtifact: 'plan_path',
  // L15 `6jkqb2h4` (2.1.176): optional — plan_path is NULL until the thread has a plan (`chat-thread`).
  threadAnchoring: 'optional',
};
