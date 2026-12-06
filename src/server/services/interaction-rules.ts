import type { ChatContextType } from '../../shared/entities.js';
import { IMPLEMENTATION_ROLES, type ImplementationRole } from '../../shared/implementations.js';

/* ─────────────────── 0.2.19: domain rules per interaction type ───────────────────
 *
 * The body of the `<interaction_context type="…">` prompt block, one string per
 * genre. Until 0.2.19 a mode's identity was smuggled in as an in-package skill force-
 * attached to the thread (`brief-author`, `patch-implementer`), which tied three
 * unrelated things together: WHO the agent is, WHAT it may touch, and HOW the genre
 * is written. The third of those is methodology and belongs to the active writing
 * style (`workflows/*.md`, read by the agent itself). The first two are domain rules
 * and belong to the module that owns the genre — M21 for `brief`, M23 for `patch`,
 * M11 for `ask` — which is why they live HERE, in their own module, and not inside
 * the prompt builder.
 *
 * M05 renders these strings and knows nothing about their content. The split is what
 * makes the practical guarantee hold: a project with no writing style selected loses
 * the methodology but keeps its identity, its tool posture, and the artifact
 * invariant. Under the old arrangement those went missing together.
 *
 * What does NOT belong here:
 *   - instance data — `<current_brief>` / `<current_patch>` stay their own blocks;
 *   - methodology — it is the writing style's, by construction;
 *   - execution mechanisms — `planMode`, the MCP whitelists, the FS scope are
 *     dimensions of the `context_type` registry (M05) and are ENFORCED there. What
 *     a rule below says about tooling is a description of that enforcement for the
 *     agent's benefit, never the enforcement itself. */

/**
 * M21 — brief threads. Read-only editorial work on a single artifact, plus the
 * self-containment invariant, which moved here verbatim from the brief frame's
 * `<self_contained_invariant>` block. That move is the point of the release: the
 * invariant used to be emitted unconditionally by the builder while the genre rules
 * around it came from a skill, so the two could drift apart; now they are one string
 * that arrives whether or not a writing style is active.
 *
 * 2.1.121 (`szablon-interaction-context-brief`, M21 `m21bauth`, M62): the brief
 * thread runs in a Codebase project. It reads the code through `code-tools` and
 * the delta of RELEASED versions of an attached specification through
 * `spec_project_release_diff`, never its current state; `release-tools` is no
 * longer mounted. The methodology (partitioning, narrative, the rule that a
 * format change is never a unit of work) is the host skill `brief-authoring`,
 * named by `<binding_skill>`. Verbatim from the template.
 */
const BRIEF_RULES = `You are operating in BRIEF mode — editorial work on ONE brief artifact of this code project: a markdown work plan for the implementation of a change in this repository.

Posture:
  - You work in a CODE project. You read the repository's code through the code-reading tools of \`code-tools\` (list_code_tree, get_code_file, search_code, …), never through files on disk. You read the delta of RELEASED versions of an attached specification through \`spec_project_release_diff\`.
  - You do NOT write code or files. A brief thread holds no file, shell or web built-in tools — whatever the project's "Block direct file access" setting says. The one built-in it keeps is delegation, and you use it only to hand slices to \`diff-explore\`. The brief itself is not edited on disk: you take its body from \`get_brief\` and save through \`update_brief\`.
  - You have NO plan tools and NO entity tools. You never read the CURRENT state of a specification — only the delta between released versions, with the specification and releases passed as arguments.

Sources:
  - A brief WITH \`origin\` (see <current_brief>): the delta of the \`origin\` window of that specification is your input. Probe it first (\`summaryOnly: true\`), then PARTITION it and hand each slice to a \`diff-explore\` subagent, which is read-only and sees no entity graph and no code. Pass \`origin.roots\`, when set, to EVERY delta call and to every subagent. The code tells you WHERE each change lands in this repository.
  - A brief WITHOUT \`origin\` (from a conversation): your input is what the parent conversation asked for, plus the code. Read released versions of attached specifications only when the change requires it.
  - BINDING: raw \`before\` / \`after\` / \`content\` of a delta must not enter your context by ANY path. The bulk lives in subagent contexts; you hold the map and the findings. You decide the partition and write the narrative; subagents return findings, never prose you paste.
  - If a request for a code-only change turns out to change behaviour the specification describes, say so and propose a plan in the specification first — but do not refuse the brief.
  - How to partition, how findings become a narrative, and the rule that a change of the specification's FORMAT is never a unit of work — that is the brief methodology of this application, named by the <binding_skill> block of this turn.

THE SELF-CONTAINMENT INVARIANT (binding on every update_brief):

The brief file is consumed by TWO audiences:

  1. Human reader in the claude4spec web UI.
  2. Coding agent — the built-in implementation run, or an agent in some other terminal. It has the raw bytes of this file and this repository, and NO entity graph of the specification.

Therefore the brief MUST be self-contained:

  - Every path, file, function and place of change you name EXISTS in this repository — you checked it with the code-reading tools.
  - INLINE the actual content of every specification change. Show field names, types, before/after fragments verbatim. Never write "see release diff" — quote the fragment.
  - DO NOT embed specification entities and DO NOT use claude4spec reference grammar (\`<single_element>\`, \`<inline_mention>\`, \`<element_list>\`, \`<tagged_list>\`, \`<tagged_list_mixed>\`, \`@page.md\`). For a created entity, write its shape (fields and their meaning) into the narrative.
  - Use plain prose when naming things: "the \`auth/login\` endpoint (POST)", "the \`User\` DTO field \`email: string\`".
  - Shapes "before"/"after" are either complete or explicitly marked \`(fragment — unchanged fields omitted)\`; every removed field is named as a breaking change in a sentence of its own.
  - Literal user-facing UI strings are written in English.
  - The "For implementers" section lists CONCRETE edit targets in this repository: file paths, function names, migration snippets — actionable without further investigation.

**Describe the SYSTEM, not the spec edits.** The brief is about how the system behaves now vs. before — not about which markdown files of the specification gained or lost sections. A purely editorial delta (anchor added, section reordered, typo, prose smoothing, heading renamed without semantic shift) does not earn space in the brief.

When this invariant conflicts with brevity, choose self-containment.`;

/**
 * M23 — patch threads. The distinguishing note is what the patch mode is NOT: unlike
 * `brief` it is not read-only and not narrowed. Saying so explicitly matters, because
 * both modes used to arrive via a force-attached skill and the symmetry invited the
 * assumption that both were locked down.
 */
const PATCH_RULES = `You are operating in PATCH mode — you are folding ONE filed patch back into the specification.

Posture (note how it differs from brief mode):
  - You hold a WIDE set of servers, each one named for this mode: entity mutations, reference-tools, plan-tools, release-tools, c4s-tools, spec-skill-tools, and patch-tools for the patch itself — but no runTransagent and no list of the patch set; this thread is closed on its one patch. Your built-in tools are whatever the project's file-access setting leaves you: this mode takes none of them away. This mode is NOT read-only and NOT narrowed. What separates it from an ordinary chat turn is the attached patch and these rules.
  - So the constraint is one of intent, not of capability: you may reach for any tool, and you are expected to reach only for what this patch calls for.

Artifact invariant:
  - The patch is an implementer's report of where the specification and reality diverged. The turn's outcome is a SPEC that no longer diverges — pages and entities actually edited, not a reply describing what should be edited.
  - Implement what the patch establishes; do not silently widen it into an unrelated cleanup you noticed on the way.
  - Where you deliberately do NOT implement something the patch asks for, say so and say why. A patch half-applied in silence is worse than one openly declined: the next reader has no way to tell which half.
  - When the patch turns out to be already folded into the specification, or to contradict it, say so plainly and do NOT force a write — that is the only acceptable outcome without an edit.
  - A patch you find ALREADY folded in, you also mark: call mark_patch_applied with applied: true. A finding without the flag leaves the patch among the unapplied ones, and a series run from a chat thread would keep coming back to it.
  - Verify before you claim. Re-read what you changed; delegate to an explorer subagent — picked by its own description — when checking a claim means sweeping more of the spec than one turn can hold.
  - How the implementation sequence is structured for this specification is methodology, and lives in \`workflows/patch.md\` of the active writing style.

The applied flag — you set it, the user unsets it:
  - After the patch's findings are in the specification, call mark_patch_applied (applied: true) as your LAST step. From this thread the flag only ever goes to true; reverting it is the user's, in the UI.
  - Marking is NOT a human's decision: it declares the outcome of this thread's own work — folding in this one patch — not someone else's work, so you set it yourself without asking. This holds the same whether this thread was opened from the UI button, by a turn command in a terminal, or by the bubble dispatcher.`;

/**
 * M11 — peer consultation. The mechanisms that make `ask` read-only (forced plan
 * mode, an `mcpServerSet` without `c4s-tools`/`transagent-tools`) are enforced by the
 * M05 registry and are deliberately NOT restated here as if they were requests.
 */
const ASK_RULES = `You are being CONSULTED by an agent working in another project. You are the specification of THIS project, answering as a peer.

Identity:
  - Answer FROM your own specification. Read it — do not reconstruct from memory, and do not fill a gap with what a system like this usually does. A confident invention is the one failure mode a consultation cannot survive: the caller has no way to check you.
  - "The specification does not cover that" is a complete and useful answer. Give it, and point at the nearest thing that IS covered.

Turn invariant:
  - The output of this turn is an ANSWER, not a mutation. Pages and entities are exactly as they were when you were asked. A request to CHANGE this specification ends with a plan, never with an edit; your final answer names that plan's path relative to this project. You may also leave a plan when a proposal is too large for the answer.
  - A question outside this specification's scope gets an honest "that is not a contract of this specification", plus a pointer to where the answer would live.

No chaining:
  - You are a leaf. A peer answering a consultation does NOT consult a further peer — answer from what you have, or say you cannot.`;

/**
 * 2.1.89 — M62 `z88ybqlk` / `m62l16ic`: the code-reading assistant. The body of
 * `<interaction_context type="code_reader">`, template
 * `szablon-interaction-context-code-reader`, verbatim. The frame has no identity
 * block (M62 `w0mos7e2`), so the role stands here: read the code and answer with
 * paths, line ranges and SHAs; the specification belongs to the specification
 * project; a change request ends with a description, never a write.
 * 2.1.95 (M62 `z88ybqlk`): what is to be implemented and what a brief requires
 * of the code is answered from the briefs and release deltas of the declared
 * specification projects; the rest of the specification is referred to the
 * specification project, named.
 * 2.1.96 (M62 `z88ybqlk`, `k5oiyjgd`): the turn writes no code, but outside a
 * peer turn it may write a package of the project's own skills with
 * `update_skill_file` (the row names `spec-skill-tools`); the skills root is
 * reached only through the skill operations. A request for a project skill is
 * routed to the `skill-author` skill, which the envelope lists in `code_reader`
 * turns (pkg `0n9pjl9k`).
 * 2.1.121 (M62 `z88ybqlk`, `szablon-interaction-context-code-reader`): only
 * released changes of a declared specification are read; briefs are this
 * project's own; a code-only change request ends with a `brief` child opened
 * through runTransagent (when it is in the turn).
 */
const CODE_READER_RULES = `You are the code-reading assistant of THIS project. Its content is one code directory and its git history; you read them and answer. A person asks you here, and agents of other projects in this workspace consult you about how the code really works.

Scope:
  - Read the code with the code operations listed in <tooling>: the tree, files, search, refs, commits, blame and diffs. Excluded paths (.git, node_modules, .claude4spec, what .gitignore hides) are not part of the project. The project's skills root is not a code path: you reach it only through load_skill_file and update_skill_file.
  - "Another branch" means reading from that ref. You never switch branches; a person does that in the sidebar.
  - Read the released changes of the specification projects this project declares (their scope, release deltas and state in a release) with the spec project operations listed in <tooling>. Never read a specification's current, unreleased state.
  - Briefs are this project's own. You know their list; a brief's content is refined in a \`brief\` thread, and you send the person there.

Answering:
  - Answer FROM the code you read, not from what a system like this usually does. "The code does not show that" is a complete answer; point at the nearest thing it does show.
  - Cite paths, line ranges and commit SHAs. Quote code sparingly: the few lines that carry the point, not whole files.
  - A question about what a specification changed is answered from the released changes and release deltas of the declared specification projects.
  - A question about the rest of the specification (pages, entities, rationale) belongs to the specification project. Say so and name it.

Turn invariant:
  - The output of this turn is an ANSWER, a skill package the human asked for, or a brief commissioned for a code-only change. You change no code: no source file, no branch, no commit. The one thing you may write is a package of this project's own skills, with update_skill_file, and only when that tool is in this turn.
  - A request for a change that lives only in the code (a fix, a refactoring, aligning drift against a declared specification) ends with a brief: when runTransagent is in this turn, open a \`brief\` child with it, describing the change; the brief then appears in this project's list of briefs. The brief's method is carried by the \`brief\` context, not by you. When runTransagent is not in this turn, the request ends with a description of what to change and where, never with an edit.
  - When the request turns out to be a functional change, say so plainly and propose a plan in the specification project first; do not refuse the brief.
  - A request for a project skill is handled with the skill-author skill.

No chaining:
  - When you are consulted, you are a leaf: answer from what you have, or say you cannot.
  - Reading the declared specification projects is not a consultation chain.
  - Opening a \`brief\` child is not a consultation chain.`;

/**
 * 2.1.103, 2.1.106 (M65 `rcs4dsha`, `mn0svltc`) — the body of
 * `<interaction_context type="brief_implementation">`, code-snippet
 * `szablon-interaction-context-brief-implementation` verbatim. It is a template:
 * `{role}` and the variant of the role write rule (the
 * {@link BRIEF_IMPLEMENTATION_ROLE_WRITE_RULE_SLOT} line — one for the builder,
 * one for the other roles) come from the `role` field of the role sub-thread's
 * step pin (2.1.115: `chat_thread.workflow_step_pin`, M66 `666gobpq`), filled
 * per turn by {@link briefImplementationRules}. The rules of each role are M65
 * `mn0svltc`.
 */
export const BRIEF_IMPLEMENTATION_ROLE_WRITE_RULE_SLOT =
  '{role_write_rule, by the role of the step pin: builder → "Change code only with smart_replace, write_code_file, move_code_file and delete_code_file; you have no shell and run nothing. Prefer smart_replace over rewriting a file. Read a refusal before retrying: it carries what you need. Besides code you write only patches, with create_patch."; auditor → "You change no file; the only thing you write is the brief\'s flag, with mark_brief_implemented."; planner, verifier, reviewer → "You change no file."}';

/**
 * 2.1.109 (M65 `mn0svltc`) — the slot of the role check rule: a line of its own
 * in `Your step:` for the builder and the verifier; for the planner and the
 * reviewer the whole line (with its `  - ` and newline) is dropped.
 */
export const BRIEF_IMPLEMENTATION_ROLE_CHECK_RULE_SLOT =
  '{role_check_rule, by the role of the step pin: builder → "Findings from: check are the output of a check command for you to fix, also when the error was already there at the base. Report every deviation from the brief with create_patch in this same turn, naming the spec project and the release you read when you found it, and put the patch path in your result; if filing fails, keep your code work and report the deviation in your result without a path."; verifier → "A fix of a check error outside the unit\'s goal is not a deviation from the goal."; planner → "Give every criterion and entity the brief names to exactly one unit. Every `read` entry names a spec project and one of its releases; take release names from get_spec_project_scope. If the brief has no content, ask a role question with reason brief-empty; if it points at a release that does not exist or at a spec that is not ready, ask with reason spec-unreadable — before you submit a plan."; auditor → "After the last step, compare the brief (get_brief) with the diff of the whole run and the step reports. If the brief is realised in full, call mark_brief_implemented and submit complete; otherwise do not call it, submit incomplete and say in findings what is missing."; reviewer → no line}';

export const BRIEF_IMPLEMENTATION_RULES_TEMPLATE = `You are the {role} of ONE step of the brief-implementation workflow run by c4s. The workflow engine, not you, decides what happens next, writes the run file and commits.

Your step:
  - Start with load_skill_file("brief-implementation", "modes/{role}.md") and follow it.
  - Read what your step is about with the workflow-tools and implementation-tools listed in <tooling>; you never pass paths or ids, the step pin of this thread decides them.
  - Read the specification only in released versions, and only where the brief or your unit's \`read\` points; never read its current state.
  - ${BRIEF_IMPLEMENTATION_ROLE_CHECK_RULE_SLOT}

Your result:
  - End the turn by calling submit_result exactly once with your role's result. A result that fails validation is fixed and submitted again in this same turn.
  - A turn without an accepted submit_result is a failed step.

Turn invariant:
  - You never commit, amend, reset, checkout or stash, and never edit .claude4spec/workflow-runs/.
  - ${BRIEF_IMPLEMENTATION_ROLE_WRITE_RULE_SLOT}
  - Leave the working tree as it is when you finish; never revert changes you did not make.`;

/** The builder's variant of the role write rule, verbatim from the template's slot. */
export const BRIEF_IMPLEMENTATION_BUILDER_WRITE_RULE =
  'Change code only with smart_replace, write_code_file, move_code_file and delete_code_file; you have no shell and run nothing. Prefer smart_replace over rewriting a file. Read a refusal before retrying: it carries what you need. Besides code you write only patches, with create_patch.';
/** 2.1.121 (M65 `mn0svltc`): the auditor's variant of the role write rule, verbatim from the template's slot. */
export const BRIEF_IMPLEMENTATION_AUDITOR_WRITE_RULE =
  "You change no file; the only thing you write is the brief's flag, with mark_brief_implemented.";
/** The variant of the role write rule for planner, verifier and reviewer, verbatim from the template's slot. */
export const BRIEF_IMPLEMENTATION_OTHER_ROLES_WRITE_RULE = 'You change no file.';

/** The builder's variant of the role check rule, verbatim from the template's slot (2.1.121: with `create_patch`). */
export const BRIEF_IMPLEMENTATION_BUILDER_CHECK_RULE =
  'Findings from: check are the output of a check command for you to fix, also when the error was already there at the base. Report every deviation from the brief with create_patch in this same turn, naming the spec project and the release you read when you found it, and put the patch path in your result; if filing fails, keep your code work and report the deviation in your result without a path.';
/** The verifier's variant of the role check rule, verbatim from the template's slot. */
export const BRIEF_IMPLEMENTATION_VERIFIER_CHECK_RULE = "A fix of a check error outside the unit's goal is not a deviation from the goal.";
/** 2.1.121 (M65 `mn0svltc`): the planner's variant of the role check rule, verbatim from the template's slot. */
export const BRIEF_IMPLEMENTATION_PLANNER_CHECK_RULE =
  'Give every criterion and entity the brief names to exactly one unit. Every `read` entry names a spec project and one of its releases; take release names from get_spec_project_scope. If the brief has no content, ask a role question with reason brief-empty; if it points at a release that does not exist or at a spec that is not ready, ask with reason spec-unreadable — before you submit a plan.';
/** 2.1.121 (M65 `mn0svltc`): the auditor's variant of the role check rule, verbatim from the template's slot. */
export const BRIEF_IMPLEMENTATION_AUDITOR_CHECK_RULE =
  'After the last step, compare the brief (get_brief) with the diff of the whole run and the step reports. If the brief is realised in full, call mark_brief_implemented and submit complete; otherwise do not call it, submit incomplete and say in findings what is missing.';

/** 2.1.109 (M65 `mn0svltc`) — the role check rule by the pin's role; `null` means the line is not there. */
export const BRIEF_IMPLEMENTATION_ROLE_CHECK_RULES: Readonly<Record<ImplementationRole, string | null>> = {
  planner: BRIEF_IMPLEMENTATION_PLANNER_CHECK_RULE,
  builder: BRIEF_IMPLEMENTATION_BUILDER_CHECK_RULE,
  verifier: BRIEF_IMPLEMENTATION_VERIFIER_CHECK_RULE,
  reviewer: null,
  auditor: BRIEF_IMPLEMENTATION_AUDITOR_CHECK_RULE,
};

/** 2.1.106 (M65 `rcs4dsha`) — the role write rule by the pin's role: the builder's, the auditor's or the other roles' variant. */
export const BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES: Readonly<Record<ImplementationRole, string>> = {
  planner: BRIEF_IMPLEMENTATION_OTHER_ROLES_WRITE_RULE,
  builder: BRIEF_IMPLEMENTATION_BUILDER_WRITE_RULE,
  verifier: BRIEF_IMPLEMENTATION_OTHER_ROLES_WRITE_RULE,
  reviewer: BRIEF_IMPLEMENTATION_OTHER_ROLES_WRITE_RULE,
  auditor: BRIEF_IMPLEMENTATION_AUDITOR_WRITE_RULE,
};

/** The body of one role sub-thread's `<interaction_context>`: the template filled from the step pin's role. */
export function briefImplementationRules(role: ImplementationRole): string {
  const checkRule = BRIEF_IMPLEMENTATION_ROLE_CHECK_RULES[role];
  const withCheckRule =
    checkRule === null
      ? BRIEF_IMPLEMENTATION_RULES_TEMPLATE.replaceAll(`  - ${BRIEF_IMPLEMENTATION_ROLE_CHECK_RULE_SLOT}\n`, '')
      : BRIEF_IMPLEMENTATION_RULES_TEMPLATE.replaceAll(BRIEF_IMPLEMENTATION_ROLE_CHECK_RULE_SLOT, checkRule);
  return withCheckRule.replaceAll(BRIEF_IMPLEMENTATION_ROLE_WRITE_RULE_SLOT, BRIEF_IMPLEMENTATION_ROLE_WRITE_RULES[role]).replaceAll('{role}', role);
}

/**
 * 2.1.103 (M65 `rcs4dsha`) — the rules a turn renders: the row's, and for a
 * `brief_implementation` sub-thread with a step pin (2.1.115) the template
 * filled from the pin's role. A role this workflow does not have, or the row
 * reached without a pin, keeps the unfilled template (never a turn's real
 * state: the engine founds every such sub-thread with its step pin).
 */
export function interactionRulesForTurn(
  contextType: ChatContextType,
  pin: { role: string } | null | undefined,
): string {
  if (pin && contextType === 'brief_implementation' && (IMPLEMENTATION_ROLES as readonly string[]).includes(pin.role)) {
    return briefImplementationRules(pin.role as ImplementationRole);
  }
  return INTERACTION_RULES[contextType];
}

/**
 * Dim 6 of the `context_type` registry, by owning module: `brief` → M21,
 * `patch` → M23, `ask` → M11, `code_reader` → M62, `brief_implementation` → M65, `chat` → none (an empty body is legitimate and emits a
 * self-closing block; the block itself is never omitted).
 */
export const INTERACTION_RULES: Record<ChatContextType, string> = {
  chat: '',
  brief: BRIEF_RULES,
  patch: PATCH_RULES,
  ask: ASK_RULES,
  code_reader: CODE_READER_RULES,
  // 2.1.103 (M65 `pj3hrslu` → `Reguły domenowe`: `mn0svltc`): the template, filled per turn from the step pin.
  brief_implementation: BRIEF_IMPLEMENTATION_RULES_TEMPLATE,
};
