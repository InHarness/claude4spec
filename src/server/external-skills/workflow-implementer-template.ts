import type { ExternalSkillContext } from './types.js';
import {
  codebaseIdentity,
  SERVER_REQUIRED_BLOCK,
  skillIdentity,
  staleAddressBlock,
  WORKSPACE_NOT_REGISTERED_STOP,
} from './server-required.js';

/**
 * 2.1.99 (M22 `pky5t1o1`, `xu6wkpw8`) — Skill 4 of the set: `c4s-workflow-implementer`.
 *
 * 2.1.121 (M22 `pky5t1o1`, `jegk03ql`): it implements the same brief as
 * `c4s-brief-implementer`, but in waves — the way the built-in
 * `brief-implementation` run does — instead of one pass. A brief is of one
 * kind, so its kind is no entry condition: the skill takes every brief, and the
 * choice between the two implementers is the user's. The 2.1.99 workflow-brief
 * entry condition (and its STOP) is gone.
 *
 * 2.1.122 (M22 `pky5t1o1`, `jegk03ql`): the run `brief-implementation` is a
 * graph of nodes, no longer of roles — the skill works in waves with the work
 * divided among agents, the way the run divides it among its nodes.
 *
 * Two identities (`s5l2ulpz`, `k2neuedv`): the brief commands (`list-briefs`,
 * `get-brief`, `mark-brief-implemented`, `agent --ct brief`) carry
 * `--project <codebase>`, the specification commands (`release-diff`, reads,
 * `ask`, `create-patch --release`) carry `--project <id>`. The skill is in the
 * set only when the context has `codebase` (`8tvwx2ry`), so the renderer asks
 * for the codebase identity unconditionally.
 *
 * Rendered only as far as the M22 page says: the package's own sub-pages and
 * exact steps are still pending on the spec side (the page's `todo` — the
 * content of the package decides them), so the body names the workflow (pick
 * and read the brief, read the releases it names, plan waves, build / verify /
 * review per unit, report deviations, mark it implemented) and the three
 * shared blocks (`k2neuedv`).
 */
export const WORKFLOW_IMPLEMENTER_FRONTMATTER = `---
name: c4s-workflow-implementer
description: Implement a claude4spec brief in a code repository in waves of work units, with the work divided among agents (planner, builder, verifier, reviewer) the way the built-in brief-implementation run divides it among its nodes, instead of in one pass. Any brief is accepted. The brief lives in the code project and is reached via the c4s CLI (c4s list-briefs / get-brief); the specification releases the brief names are read with c4s release-diff, and deviations are reported with c4s create-patch --release. Use when the user asks to implement a brief in waves.
---
`;

export function workflowImplementerBody(ctx: ExternalSkillContext): string {
  // Specification commands: `--server <publicUrl> --project <id>`.
  const identity = skillIdentity(ctx);
  // Brief commands: `--server <publicUrl> --project <codebase>` (2.1.121).
  const codebase = codebaseIdentity(ctx);
  return `# c4s-workflow-implementer

This skill implements a **brief** in **your code repository** (not the spec repo) in **waves of work units, with the work divided among agents**, the way the built-in \`brief-implementation\` run divides it among its nodes. It takes the same brief as \`c4s-brief-implementer\` — the brief is of one kind, and this skill accepts every brief; what differs is the method: \`c4s-brief-implementer\` implements a brief in one pass, this skill splits it into units, orders them in waves and puts every unit through a builder, a verifier and a reviewer. Which of the two to use is the user's choice.

**Two projects.** Briefs live in the code project, reached with \`${codebase}\`. The specification the brief points to — the releases you read, and the project you report deviations to — is reached with \`${identity}\`. Never swap the two.

**CLI-only and portable.** This skill reaches the brief and the specification solely through the \`c4s\` CLI, with both identities baked into every command, so it works from any directory, including a foreign code repo — never from a walk-up of your cwd or a local registry. If \`c4s\` is not installed, **stop** and ask the user to install it — do not read or write the spec repo's files by hand. There is no filesystem fallback, **even when a \`c4s\` command fails**. ${WORKSPACE_NOT_REGISTERED_STOP}

${SERVER_REQUIRED_BLOCK}

${staleAddressBlock(ctx)}

## Workflow

### 1. Pick and read the brief

List the briefs through \`c4s\` and read the one to implement by the \`path\` printed by \`list-briefs\`:

\`\`\`sh
c4s list-briefs --status pending --limit 10 ${codebase}
c4s get-brief <brief-path> ${codebase}
\`\`\`

If the user named a brief, use it. If not — and more than one brief is pending — **ask the user which one**; do not guess.

### 2. Read the specification in the brief's releases

The brief names the releases of the specification it was written against. Read the specification **in those releases, never in its current state**:

\`\`\`sh
c4s release-diff --from <from-release> --to <to-release> --summary-only ${identity}
c4s release-diff --from <from-release> --to <to-release> --paths <page> --section-limit 20 ${identity}
\`\`\`

Start with \`--summary-only\` for the map of the delta, then read it in windows; a cut answer carries a \`truncationHint\` with the command for the next window. A brief written from a conversation names no releases: implement it from its body, and read the specification only where the body points.

### 3. Plan the waves

Split the brief into **work units**: each with a goal, what to read of the specification for it, and the units it depends on. Order the units in **waves** — a unit goes into the first wave after all its dependencies. Write the plan down before you change any code.

### 4. Implement wave by wave

For every unit of a wave, in turn:

1. **Build** — change the code so the unit's goal and its acceptance criteria hold; stay inside the unit.
2. **Verify** — check that the change does what the unit asks: run the project's tests and checks, and compare the code with what you read in the releases.
3. **Review** — read the change as a reviewer: correctness, scope, and whatever the unit breaks elsewhere. A finding sends the unit back to step 1.

Start the next wave only when every unit of the current one has passed its review.

If the brief or the specification is unclear, ask: \`c4s agent "<question>" --ct brief --brief <brief-path> ${codebase}\` (a brief thread in the code project) or \`c4s ask "<question>" ${identity}\` (read-only peer-consult of the specification).

### 5. Report deviations

When what you read in a release disagrees with reality — the code already does something else, a detail is missing, a statement is wrong or ambiguous — report it as a patch pinned to the release you read:

\`\`\`sh
printf '%s\\n' "$PATCH_BODY" | c4s create-patch \\
  --release <release-you-read> --desc "<short-desc>" --kind drift \\
  ${identity}
\`\`\`

Structure the body as \`## What I found\` and \`## Suggestion\`. \`--kind\` is \`drift\` (default), \`missing\`, \`incorrect\` or \`clarification\`.

### 6. Mark the brief implemented

When every wave is done and the implementation is genuinely finished, mark the brief implemented:

\`\`\`sh
c4s mark-brief-implemented <brief-path> ${codebase}
\`\`\`

\`implemented: true\` is a declaration — set it only when the work is really done.

## Notes

This skill is generated by claude4spec **on demand** — from the Settings page or by running \`c4s install-skills\`, which writes it into your code repo's \`.claude/skills/\`. To refresh it against the current spec, regenerate it the same way (overwrites the managed copy).
`;
}
