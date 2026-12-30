import type { ExternalSkillContext } from './types.js';
import {
  codebaseIdentity,
  SERVER_REQUIRED_BLOCK,
  skillIdentity,
  staleAddressBlock,
  WORKSPACE_NOT_REGISTERED_STOP,
} from './server-required.js';

/**
 * Skill 2 of the set: `c4s-brief-implementer` (M22 `m22dimpl`, page
 * `c4s-brief-implementer.md`).
 *
 * 2.1.121 (M22 `m22dimpl`, `s5l2ulpz`, `k2neuedv`): the skill knows two
 * projects. Briefs live in the codebase project, so the brief commands
 * (`list-briefs`, `get-brief`, `mark-brief-implemented`, `agent --brief`)
 * carry `--project <codebase>`; the specification the brief points at is read
 * in the releases the brief names (`release-diff`) and deviations go to it as
 * patches pinned to the release read (`create-patch --release`), so those
 * commands — and `ask` — carry `--project <id>`. The "do not read the main
 * specification" rule and the self-contained brief are gone. The skill is in
 * the set only when the context has `codebase` (`8tvwx2ry`), so the renderer
 * asks for the codebase identity unconditionally.
 *
 * 2.1.151 (M22 `kfzc9s5p`): the preferred escalation is `c4s agent "…" --brief
 * <brief-path>` without `--ct brief` — a `codebase_chat` thread with the brief
 * attached, not a `brief` thread.
 *
 * The 2.1.99 "workflow brief is the exception" paragraph is gone too: a brief
 * is of one kind, and the choice between this skill and
 * `c4s-workflow-implementer` is the user's (`jegk03ql`).
 */
export const BRIEF_IMPLEMENTER_FRONTMATTER = `---
name: c4s-brief-implementer
description: Implement features described in claude4spec briefs. Briefs are markdown files that live in this code project on the claude4spec server and point at the specification releases they implement; you reach both through the c4s CLI (c4s list-briefs / get-brief in the code project, c4s release-diff in the specification, with --server and --project baked in). If the specification release you implement turns out to be wrong — silent on something the code needs, assuming what does not exist, contradictory, ambiguous or infeasible — file a patch via c4s create-patch against the specification release you read, as feedback for the specification author. Use when implementing a claude4spec brief in a code repository.
---
`;

export function briefImplementerBody(ctx: ExternalSkillContext): string {
  // Specification commands: `--server <publicUrl> --project <id>`.
  const identity = skillIdentity(ctx);
  // Brief commands: `--server <publicUrl> --project <codebase>` (2.1.121).
  const codebase = codebaseIdentity(ctx);
  return `# c4s-brief-implementer

This skill describes how to implement a brief in **your code repository** (not the spec repo). A brief is a markdown file that captures the change you need to ship: the narrative of what changes, acceptance criteria, and the specification releases it implements. Briefs live in this code project on the claude4spec server (project \`${ctx.codebase}\`); the specification is a separate project (\`${ctx.id}\`). You never touch either project's files directly — the \`c4s\` CLI reaches everything for you.

**Reaching the briefs and the specification.** This skill is **CLI-only**: it reaches the briefs, reads the specification and writes patches solely through the \`c4s\` CLI, with the server address and both project ids baked into this skill — \`${codebase}\` for brief commands (\`c4s list-briefs\` / \`c4s get-brief\` / \`c4s mark-brief-implemented\` / \`c4s agent --brief\`) and \`${identity}\` for specification commands (\`c4s release-diff\` / \`c4s ask\` / \`c4s create-patch\`). These commands work from any directory, and each of them delegates to the server (see below). If \`c4s\` is not installed, **stop** and ask the user to install it — do not read or write the projects' files by hand. There is no fallback **even when a \`c4s\` command fails**: a failed command ends the work and asks the user to intervene; it is never a reason to go read the specification's files instead. ${WORKSPACE_NOT_REGISTERED_STOP}

${SERVER_REQUIRED_BLOCK}

${staleAddressBlock(ctx)}

**The brief points at the specification.** The brief names the specification releases it implements. Read the specification **as of those releases** — \`c4s release-diff --from … --to …\` and the specification read commands in project \`${ctx.id}\` — never as its current state, which may already be ahead of the brief. If something the brief relies on cannot be found in it or in those releases, treat that as a deviation and file a patch (step 4 below).

## Workflow

### 1. Discover

List the briefs through \`c4s\` (paginated — briefs accumulate over time, so filter and page rather than dumping everything):

\`\`\`sh
c4s list-briefs --status pending --limit 10 ${codebase}
\`\`\`

\`--status pending\` hides briefs already marked \`implemented: true\`; drop it to see all. Use \`--offset\` to page. Output lists each brief's \`path\` (which you pass to \`get-brief\`) and whether it is already implemented.

**Which brief do I implement?** If the user named a brief, use it. If not — and \`list-briefs\` returns more than one pending brief — **ask the user which one**; do NOT guess. Picking the wrong brief wastes an implementation pass. Only proceed automatically when there is exactly one obvious candidate (a single pending brief, or the user pointed at one).

### 2. Read the brief and its releases

Read the full brief by the \`path\` printed by \`list-briefs\`:

\`\`\`sh
c4s get-brief <brief-path> ${codebase}
\`\`\`

The body describes what changes — the narrative, acceptance criteria — and names the specification releases it implements. Read those releases in the specification project, lightweight first, then in windows:

\`\`\`sh
c4s release-diff --from <from-release> --to <to-release> --summary-only ${identity}
c4s release-diff --from <from-release> --to <to-release> --paths <page> ${identity}
\`\`\`

When the output is cut, it carries \`truncated\` and a \`truncationHint\` — a ready command for the next window. A changed entity arrives as changed lines (\`hunks\`, each with a \`path\` to the field it starts in), not as two full states. For the full state before and after of one entity in those releases add \`--entity-types <type> --slugs <slug> --entity-view full\` — not \`get-entities\`, which reads the current state. Remember the release you were reading: a patch is pinned to it (step 4). Read the specification as of those releases, never its current state.

If the brief is unclear — a missing detail, an ambiguous wording, a decision you'd otherwise have to guess — you have two paths.

**Ask (the normal path).** Ask an agent in the same terminal and continue once you have an answer. Two distinct commands, by what context you need.

Preferred — a thread in the code project with THIS brief attached as its context:

\`\`\`bash
c4s agent "Brief nie precyzuje X — czy chodzi o A czy B?" --brief <brief-path> ${codebase}
\`\`\`

Alternative — read-only peer-consult of the CURRENT specification state (may be ahead of the releases of the brief you are implementing); no brief context, no \`--ct\`/\`--brief\`:

\`\`\`bash
c4s ask "Jak dziala Y w aktualnej specce?" ${identity}
\`\`\`

Continue the brief thread with \`c4s agent "..." --thread <threadId> ${codebase}\` (the \`threadId\` is printed with the answer).

**Asynchronous.** If the agent cannot answer — an \`AGENT_UNAVAILABLE\`, or a question the spec genuinely does not settle — proceed with your best judgement and file a patch afterwards (step 4) so the spec-author can fold the clarification into the specification. This is not the fallback for a server that is down: with no server you never read the brief in the first place, so there is nothing to proceed with. Stop and ask for the server instead.

### 3. Implement

Standard code flow in your target repository: read existing code, plan, edit, test. Stay focused on what the brief specifies.

**Literal UI strings ship in English**, even when the brief quotes them in another language (labels, empty states, toasts, error messages). Translate them as you implement, and file a patch (step 4, \`--kind clarification\`) listing each string you translated, so the spec-author can fix the source.

### 4. Feedback loop (patches)

File a patch only when the specification is **wrong**: silent on something the code needs, assuming an API or behaviour that does not exist, contradicting the code or itself, ambiguous, or infeasible. Ask yourself: after this patch is applied, should the specification say something different? If the specification should stay and the code should catch up, it is not a patch. Use \`c4s create-patch\`, which records the patch in the specification project for you, pinned to the specification release you were reading when you found the problem:

\`\`\`sh
printf '%s\\n' "$PATCH_BODY" | c4s create-patch \\
  --release <release-you-read> --desc "<short-desc>" --kind drift \\
  ${identity}
\`\`\`

A patch is **not** for work outside the scope you were given, lack of time, unfinished work, or a design you prefer over a specification that is consistent. Unfinished work stays unfinished and is reported as such, never filed against the specification.
- A patch: "session from the removed \`remote_session\` table does not carry over into the \`remoteSession\` record — the spec is silent" (\`missing\`).
- Not a patch: "instance fields in the run file are read from a list, not from the type card — it was out of scope for this portion" (unfinished code).

The body (from stdin, or \`--body-file <f>\`) goes below an auto-generated \`# Patch — <short-desc>\` heading. Structure the body as two sections: a \`## What I found\` section (the drift / missing detail / incorrect assumption) and a \`## Suggestion\` section (what the spec-author should consider in the specification). \`c4s create-patch\` records all the metadata for you (the release it is pinned to, the kind from \`--kind\`, defaulting to \`drift\`) — you only write the markdown body. A \`RELEASE_NOT_FOUND\` error means the release name is wrong — check it against the brief; do not guess another one.

\`--kind\` values:

- \`drift\` — the specification describes X; the code does Y, and Y should stay: the code already worked that way, or X is infeasible or contradicts the rest of the specification.
- \`missing\` — the brief and the specification are silent on a detail the code needs; you decided it yourself.
- \`incorrect\` — the specification states something untrue about existing code, e.g. an API that does not exist.
- \`clarification\` — the specification is ambiguous; you chose one reading and it should be made explicit.

### 5. Mark brief as implemented

When the implementation is genuinely finished — code committed, tests green, merged to main / accepted by the user — mark the brief as implemented (\`implemented: true\`):

\`\`\`sh
c4s mark-brief-implemented <brief-path> ${codebase}
\`\`\`

Like every other command in this skill, this one goes through the server — see "Server required" above. There is no by-hand file edit: this skill is CLI-only.

\`implemented: true\` is a **declaration**, not a computed fact derived from git. A revert on main does NOT roll the flag back. Set it ONLY when implementation is realistically done — never proactively or "just in case".

This skill never touches a patch: a patch's **state** is set by the agent of the patch thread after implementing or rejecting the patch, or by a human in the UI.

### 6. Hand-off

The spec-author sees your patches in the specification project, grouped under the release you pinned them to, and folds each deviation back into the specification. That lifecycle lives entirely on the specification side; you only write the raw markdown patch body via \`c4s create-patch\`.

## Notes

This is a **base skill** generated by claude4spec **on demand** — you got it either by downloading the ZIP from the Settings page or by running \`c4s install-skills\`, which writes it into your code repo's \`.claude/skills/\`. It already covers what you need to read briefs and ask the c4s agent questions. Feel free to **adapt it to your own workflow** (e.g. add a git/PR flow) or use it as-is. To refresh it against the current spec, re-download the ZIP or re-run \`c4s install-skills\` (overwrites the managed copy).
`;
}
