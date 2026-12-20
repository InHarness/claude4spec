import type { ExternalSkillContext } from './types.js';
import {
  codebaseIdentity,
  SERVER_REQUIRED_BLOCK,
  skillIdentity,
  staleAddressBlock,
  WORKSPACE_NOT_REGISTERED_STOP,
} from './server-required.js';

export const REFACTOR_FRONTMATTER = `---
name: c4s-refactor
description: Detect drift between a claude4spec specification and the code in your repository for a given topic, classify it, and route the fix — a spec update to a plan in the spec project, or a code change to a brief in the code project. Use when you suspect the spec and the implementation have diverged and you need to decide which side to fix. Analysis and routing only — it never edits the spec or the code.
---
`;

/**
 * 2.1.77 (M22 `8tvwx2ry`): the frontmatter of a project without `briefs` — no
 * Path 2, so no `c4s create-brief` in the description either. 2.1.121: chosen
 * by the absence of `codebase` in the context.
 */
export const REFACTOR_FRONTMATTER_NO_BRIEFS = `---
name: c4s-refactor
description: Detect drift between a claude4spec specification and the code in your repository for a given topic, classify it, and route the fix — a spec update to a plan in the spec project, or a code change to a report a human acts on. Use when you suspect the spec and the implementation have diverged and you need to decide which side to fix. Analysis and routing only — it never edits the spec or the code.
---
`;

export function refactorFrontmatter(ctx: ExternalSkillContext): string {
  return ctx.codebase !== undefined ? REFACTOR_FRONTMATTER : REFACTOR_FRONTMATTER_NO_BRIEFS;
}

/**
 * 2.1.77 (M22 `8tvwx2ry`) — the text follows two conditions:
 *  - `codebase` in the context (2.1.121: `briefs` of the CURRENT project, no
 *    longer of the source): Path 2 (code-fix → `c4s create-brief --body-file`
 *    with `--project <codebase>`, a brief with no specification origin, the
 *    `briefPath` for `c4s-brief-implementer`). Without it `code-fix` goes to
 *    Report + STOP as a description for a human (what the spec says, what the
 *    code does, what to change) — nothing saved, no `briefPath`.
 *    2.1.151 (`2a8tgd5w`, `z2pc6w74`): three buckets named like the code
 *    conversation's triage — `spec-fix` / `code-fix` / `in-sync`, no `both`. A
 *    divergence where spec and code are each partly wrong is `spec-fix` and
 *    runs Path 1 only — the code brief comes later, generated from the release
 *    that carries the spec change — and the report says so. With `codebase`,
 *    Path 2 first checks that the change is not already on its way (`r428qll1`
 *    step 0): the `origin` windows of the pending briefs of this specification
 *    and the tail from the newest `origin.to` to `current`, each a
 *    `release-diff --summary-only` narrowed to the place of the divergence; a
 *    hit ends in the report (the pending brief's path, or "release it and run
 *    Generate brief"), no second brief; with no brief carrying `origin` the
 *    report says the tail could not be checked.
 *    ASSUMPTION:refactor-names-brief-implementer (dev-0006) — the text names
 *    `c4s-brief-implementer` as the brief's consumer, as M22 at 2.1.103 says,
 *    also in a copy saved into a `code-write` project, where the local save
 *    skips that skill and the built-in process (M65) implements the brief.
 *  - `entities`: the entity read commands (`list-tags`, `list-entities`,
 *    `single_element`, `tagged_list`) beside `catalog` and `resolve`, and slugs
 *    of AC and entities in the brief body. Without it the spec is read through
 *    `catalog`, page and section navigation and `resolve`, and a drift
 *    description cites pages and section anchors instead of slugs.
 * With both (a Specification) the text is the full one, unchanged.
 */
export function refactorBody(ctx: ExternalSkillContext): string {
  // 2.1.0: `--server <publicUrl> --project <id>` in every specification command.
  const identity = skillIdentity(ctx);
  // 2.1.121 (M22 `s5l2ulpz`): Path 2 follows `codebase`, and `create-brief`
  // carries `--server <publicUrl> --project <codebase>`.
  const briefs = ctx.codebase !== undefined;
  const codebase = briefs ? codebaseIdentity(ctx) : '';
  const entities = ctx.capabilities.has('entities');
  return `# c4s-refactor

A **spec↔code drift router**. For a single topic this skill reads the claude4spec
specification, analyzes the matching code, detects **drift**, classifies it, and
routes the fix to the right place. It performs **no edits itself** — it classifies
and hands off:

1. drift that needs a **specification** change → write a **plan in the spec
   project** (\`c4s create-plan\`),
${
    briefs
      ? `2. drift that needs a **code** change → describe it in a **brief in this code
   project** (\`c4s create-brief\`), unless the change is already on its way.

When the spec and the code are **both** wrong, it is a spec fix: only the spec
plan is opened, and the code brief comes later, from the release that carries
the spec change.

**Scope: analysis + routing + STOP.** This skill never edits the spec and never
edits the code. It produces a drift report and starts at most one follow-up (a
plan it writes itself in the spec project, or a brief it writes itself in this
code project) — then stops and hands off to a human or to the
\`c4s-brief-implementer\` skill.

Execution is downstream: the spec author executes the plan, and the
\`c4s-brief-implementer\` skill implements the brief.`
      : `2. drift that needs a **code** change → describe it in the **report** for a
   human: what the specification says, what the code does, what to change.

When the spec and the code are **both** wrong, it is a spec fix: only the spec
plan is opened, and the code side waits for the release that carries the spec
change.

**Scope: analysis + routing + STOP.** This skill never edits the spec and never
edits the code. It produces a drift report and starts at most one follow-up (a
plan it writes itself in the spec project) — then stops and hands off to a
human.

Execution is downstream: the spec author executes the plan, and a human makes
the code change the report describes.`
  }

**CLI only — never call \`curl\` or the HTTP API directly.**

${
    briefs
      ? `This skill is bound to one specification project and one code project — every
\`c4s\` command below carries an identity: the specification's
(\`${identity}\`) for reading the spec, \`c4s create-plan\`, \`c4s release-list\` and
\`c4s release-diff\`, this code project's (\`${codebase}\`) for
\`c4s list-briefs\` and \`c4s create-brief\` — so it works from any cwd. Do NOT
\`cd\` into the spec repo; the identity is baked in, not derived from cwd.`
      : `This skill is bound to one specification project — every \`c4s\` command below
carries its identity (\`${identity}\`), so it works from any cwd. Do NOT \`cd\`
into the spec repo; the identity is baked in, not derived from cwd.`
  }

## Input — a topic is required

The argument is the **topic/scope** to analyze — a single feature, module,
endpoint, table, or behavior, e.g.:

- module — \`M17 snapshots\`, \`M19 references\`
- layer — \`L5 ui\`, \`L2 domain\`
${
    entities
      ? `- entity / slug — \`endpoint get-api-acs\`, \`dto chat-message\`
- tag — \`entity-ac\`, \`releases\``
      : `- page — \`modules/m17-snapshots.md\``
  }

**Invoked with no topic → ask the user to narrow the scope.** Do **not** scan the
whole spec at once.

## Reading the spec

Read the spec through the \`c4s\` reader — see the \`c4s-spec-reader\` skill for the
full command reference. In short:

${
    entities
      ? `\`\`\`sh
c4s catalog ${identity}                                   # entity types + schemas
c4s list-tags --with-counts ${identity}                   # tags + counts (counts are opt-in)
c4s list-entities --type endpoint ${identity}             # { slug, title } rows for a type
c4s single_element --type endpoint --slug <x> ${identity}
c4s resolve modules/<module>.md ${identity}               # expand a page's tags inline
\`\`\``
      : `\`\`\`sh
c4s catalog ${identity}                                   # page roots
c4s search-pages --query "<phrase>" ${identity}           # hits carry a section anchor
c4s get-page-outline --root-id pages --path modules/<module>.md ${identity}
c4s get-sections --anchors a,b,c ${identity}              # bodies of several sections
c4s resolve modules/<module>.md ${identity}               # expand a page's tags inline
\`\`\``
  }

**CLI-only — no filesystem fallback.** If \`c4s\` isn't installed, STOP and ask
the user to install it; never read the spec repo's pages directly.

## Process

### 1. Establish the topic

${
    entities
      ? `Confirm the scope and gather vocabulary (\`c4s list-entities\`, \`c4s list-tags\`,
\`c4s catalog\`). If no topic was given, ask the user to narrow it first.`
      : `Confirm the scope and gather vocabulary (\`c4s catalog\`, \`c4s search-pages\`,
\`c4s get-page-outline\`). If no topic was given, ask the user to narrow it first.`
  }

### 2. Read the spec

Read the spec for the topic — what the spec **says** is the contract side of the
comparison.

### 3. Analyze the code

Read the matching code (routes/endpoints, DTOs, domain services, UI). Establish
what the code **actually does** — the implementation side of the comparison.

### 4. Detect & classify drift

Compare the spec (contract) against the code (behavior) and put each finding in
exactly one of three buckets:

- **spec-fix** — the spec is stale or wrong: the code is the intended/current
  behavior, and the spec is missing it or describes it incorrectly → **Path 1**.
  This includes a divergence where spec and code are each partly wrong: run
  **Path 1 only**, for the spec side, and do not route the code side now. The
  code brief is generated later from the release that carries the spec change
  ("Generate brief" in the code project); a brief written before that release
  would implement a state the spec does not have yet.
${
    briefs
      ? `- **code-fix** — the spec is the intended contract; the code doesn't meet it →
  **Path 2**, which first checks that the change is not already on its way.`
      : `- **code-fix** — the spec is the intended contract; the code doesn't meet it →
  **Report + STOP**, described for a human (step 6).`
  }
- **in-sync** — spec and code agree → report "in sync" and **STOP**. Do not
  invent work.

### 5. Path 1 — spec → plan (\`c4s create-plan\`)

When the fix belongs to the **spec**, **you write the plan** and save it in the
specification project with one command. You are the one holding the context —
you have just read both the spec and the code — so do not hand that context to
another agent to reconstruct.

**Step 1 — write the plan body to a local file** (e.g.
\`/tmp/spec-drift-<topic>.md\`). It must be **self-contained**: whoever executes
it starts with none of your findings. Cover four things:

1. **What the spec says** — ${entities ? 'the pages and section anchors, and the AC slugs and\n   entity slugs that are stale or wrong' : 'the pages and section anchors that are stale or\n   wrong'}.
2. **What the code does** — files with line numbers, and the behaviour the spec
   should describe.
3. **What must change in the spec** — the concrete edit, per ${entities ? 'page or entity' : 'page'}.
4. **When the code is wrong too** — a note that the code side waits for the
   release that carries this change.

**Step 2 — save it.** One command, no agent turn:

\`\`\`sh
c4s create-plan --title "Spec drift: <topic>" --body-file /tmp/spec-drift-<topic>.md ${identity}
\`\`\`

This creates a plan in the **specification project** (\`${ctx.id}\`), together
with the thread that carries it; it starts no turn and changes no page or
entity. The plan's slug is derived from \`--title\` and never changes:
\`PLAN_ALREADY_EXISTS\` means a plan with that title exists — choose a more
specific title, never reuse the existing plan. Pass the body **as a file**,
never inline in the argument.

The command prints \`planPath\`. **Record it.** The spec author executes the
plan later; this skill does **not** apply it. Do not route a spec-fix through
\`c4s ask\`: it only answers questions and leaves no plan behind.

${
    briefs
      ? `### 6. Path 2 — code → brief (\`c4s create-brief\`)

Route a code fix into a **brief in this code project** that the
\`c4s-brief-implementer\` skill implements later. You write the body yourself;
no agent turn is involved at any point. This path is for **code-fix** only — a
**spec-fix**, even one where the code is wrong too, never reaches it.

**Step 0 — check that the change is not already on its way.** The code may lag
the spec only because a brief carrying the change has not been implemented yet,
or because the change was released and no brief was generated for it. Such a
change gets no second brief. Run every check lightweight (\`--summary-only\`),
narrowed to the place of the divergence — ${entities ? 'one page with `--paths <page>`, or one\nentity with `--entity-types <type> --slugs <slug>`' : 'one page with `--paths <page>`'}:

- **Pending briefs.** List the briefs not implemented yet; each brief generated
  from the spec carries \`origin\` — the specification and the release window it
  implements:

  \`\`\`sh
  c4s list-briefs --status pending ${codebase}
  \`\`\`

  For each one whose \`origin.spec\` is \`${ctx.id}\`, check its window
  (\`origin.from\` = \`null\` means "from the beginning" — pass \`null\`):

  \`\`\`sh
  c4s release-diff --from <origin.from> --to <origin.to> --summary-only --paths <page> ${identity}
  \`\`\`

  A hit → do **not** write a brief: the report names that brief's path, to be
  implemented by \`c4s-brief-implementer\`.
- **The tail.** Take the newest \`origin.to\` among all briefs of \`${ctx.id}\`
  (\`c4s list-briefs\` without \`--status\`). Release names do not sort by
  themselves: \`c4s release-list ${identity}\` lists them newest first. Check from
  there to the current state — you read the spec in its current state, so the
  tail covers unreleased changes too:

  \`\`\`sh
  ${entities ? `c4s release-diff --from <newest-origin-to> --to current --summary-only --entity-types <type> --slugs <slug> ${identity}` : `c4s release-diff --from <newest-origin-to> --to current --summary-only --paths <page> ${identity}`}
  \`\`\`

  A hit → do **not** write a brief: the report says the change is already in the
  spec and advises releasing it, if it is not released yet, and running
  "Generate brief" in the code project for that window.
- Briefs without \`origin\` do not move the tail. With no brief of \`${ctx.id}\`
  carrying \`origin\`, the tail cannot be checked: say so in the report and go
  on.

No hit → continue with step 1.

**Step 1 — write the body to a file.** The implementer starts in a fresh
terminal with none of your findings, so the body must be **self-contained**.
Four parts, in this order:

1. **What the specification says** — the quote, plus ${entities ? 'the slugs of the acceptance\n   criteria and entities that carry the intent' : 'the pages and section\n   anchors that carry the intent'}.
2. **What the code does** — files with line numbers, and the behaviour that
   diverges.
3. **What the implementer must change** — the concrete edit, file by file.
4. **How to verify it** — the tests or commands that must pass.

**Step 2 — save the brief.** One call, no turn:

\`\`\`sh
c4s create-brief --body-file /tmp/drift-<topic>.md ${codebase}
\`\`\`

It prints \`briefPath\` (and the brief's \`hash\`). This writes the brief in
**this code project**, where briefs live — a brief with no specification
origin, the same kind as one written from a conversation. \`--suffix <slug>\`
disambiguates the filename. Do not pass \`--spec\`, \`--from\`, \`--to\` or
\`--roots\`: they describe a brief generated from specification releases, and
this one is not.

Hard rules for this path:

- **\`--body-file\`, never an inline body.** Multi-line markdown full of
  backticks does not survive a shell.
- **Path 2 calls \`c4s agent\` in no mode** — not create, not attach. An agent
  turn in the code project does not see what you read in the specification,
  so it may legitimately refuse to write anything,
  and the caller is handed exit 0 and a brief containing only a heading. Feeding
  it the context you already hold does not improve the result, it only adds a
  point of failure. \`c4s create-patch\` is the precedent for the shape: it, too,
  takes the caller's intent rather than a turn's output.
- **\`VALIDATION\` from \`c4s create-brief\` means the body file:** it was
  empty, or whitespace only — the server refuses to create a brief with no
  content, so no half-written artifact is left behind.
- **A change already on its way gets no second brief.** Run step 0 before every
  \`c4s create-brief\`; a hit ends in the report, not in a write.

`
      : ''
  }${
    briefs
      ? `### 7. Report + STOP

Print and **finish** (no execution):

- the topic and, per finding, its bucket (spec-fix / code-fix / in-sync),
- for each **spec-fix**: the \`planPath\` printed by \`c4s create-plan\` (Path 1);
  when the code is wrong too, a note that the code brief comes later, generated
  from the release that carries the spec change,
- for each **code-fix**: the \`briefPath\` returned by \`c4s create-brief\`
  (Path 2), plus a note to hand it to \`c4s-brief-implementer\` — or, when the
  change is already on its way, the path of the pending brief that carries it,
  or the advice to release the change and run "Generate brief" in the code
  project; and, when the tail could not be checked (no brief of \`${ctx.id}\`
  carries \`origin\`), a note saying so,
- "in sync" when nothing diverged,
- next step: the spec author executes the plan;
  \`c4s-brief-implementer\` implements the brief.`
      : `### 6. Report + STOP

Print and **finish** (no execution, nothing saved):

- the topic and, per finding, its bucket (spec-fix / code-fix / in-sync),
- for each **spec-fix**: the \`planPath\` printed by \`c4s create-plan\` (Path 1);
  when the code is wrong too, a note that the code side waits for the release
  that carries the spec change,
- for **code-fix** — the drift described for a
  human: what the specification says (${entities ? 'the quote and the slugs that carry it' : 'the quote, the page and the section anchor'}), what
  the code does (files with line numbers), and what to change, file by file,
- "in sync" when nothing diverged,
- next step: the spec author executes the plan, and a human makes the code
  change.`
  }

${SERVER_REQUIRED_BLOCK}

${staleAddressBlock(ctx)}

${WORKSPACE_NOT_REGISTERED_STOP}

${
    entities
      ? 'Reading the spec and analyzing the code are not an exception to it: \`resolve\`, the \`list-*\` readers and \`single_element\` delegate to the server exactly as \`c4s create-plan\` does.'
      : 'Reading the spec and analyzing the code are not an exception to it: \`resolve\` and the page and section readers delegate to the server exactly as \`c4s create-plan\` does.'
  } With the server down this skill cannot detect drift, let alone route it.

## Hard dependency & gotchas

${
    briefs
      ? `- **The identity is baked in — never \`cd\`.** \`${identity}\` is injected into
  every spec read, \`c4s create-plan\`, \`c4s release-list\` and \`c4s release-diff\`,
  \`${codebase}\` into \`c4s list-briefs\` and \`c4s create-brief\` — ids,
  not filesystem paths; \`cd\`-ing into the spec repo is unnecessary and, if it's
  reached through a symlink, can even break resolution.`
      : `- **The identity is baked in — never \`cd\`.** \`${identity}\` is injected into every
  command above; \`cd\`-ing into the spec repo is unnecessary and, if it's reached
  through a symlink, can even break resolution.`
  }
- **Path 1 writes a plan, nothing else.** \`c4s create-plan\` adds a plan to the
  spec project and touches no page or entity; executing the plan is the spec
  author's job. \`c4s ask\` is a question only and leaves no plan, so it is not a
  route for a spec-fix.
${
    briefs
      ? `- **Path 2 mints the brief itself; it starts no turn.** \`c4s create-brief\`
  writes the body you hand it and nothing else. The older route, which minted
  the file and then asked an agent turn to fill it, is not an alternative
  here: such a turn does not see what you read in the spec, so it can
  legitimately decline and leave you a heading.
- **A change already on its way gets no second brief.** Before every
  \`c4s create-brief\`, run step 0 of Path 2 — the pending briefs' windows and
  the tail; a hit ends in the report, not in a write.`
      : '- **A code-side drift is reported, never saved.** This project has no briefs, so\n  the report is the whole hand-off.'
  }
- **A spec-fix routes the spec side only.** Never write a code brief for a
  spec-fix, even when the code is wrong too: it waits for the release that
  carries the spec change.

## Notes

This is a **base skill** generated by claude4spec, delivered on demand via
\`c4s install-skills\` or the Settings page's "External Skills" ZIP download —
nothing regenerates it automatically once it lands in your project's
\`.claude/skills/\`. Edits you make here are yours to keep.
`;
}
