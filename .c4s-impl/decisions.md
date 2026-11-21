# Decisions

## setup — entity parts
- No `per-entity` type is read by the recipes (`ac`, `code-snippet`, `module-dependency`), so `entityParts` is empty.

## setup — user jobs
- `pages/SKILL.md` sections 12–13 at 2.1.96 hold the module registry (`moduly-feature`), not a table of user jobs: no unit owns a job, the system verifier runs the full suite only.

## setup — gates
- `build.gates = []`: the user's standing choice to run the loop to the end without stopping at a wave. The always-on stops (red baseline, stuck, blocked, waiting) still apply.

## setup — tests
- Tests never run locally: unit verifiers verify statically (read the test bodies, `npm run typecheck`); the full `npm test` + `npm run test:e2e` runs once, through env-runner, at system verification.

## loop — baseline
- `baselineGreen = true` without a new suite run: the app code at the branch base (69991071f) is identical to 13044df96 (`src/`, `plugins/`, `tests/` unchanged), whose full `npm test` + `npm run test:e2e` were green in env-runner at the 2.1.93→2.1.95 system verification (PR #62). Since then only spec commits landed.

## u4-codebase-without-writing-style — p1-m01-m15
- The behaviour was already in code since 2.1.89 (M15 `ponc12lm` → `requires: pages` on the `writingStyle` field and element; `mounted('M15')` gates the start check in `buildProjectContext` and `turnMounts('M15')` the style slot in `runAgentTurn`; `writeConfig` copies inactive keys back from the file). It was proven only on a synthetic no-`pages` type; this portion adds the criteria tests on the real Codebase type (`CODEBASE_PROJECT_TYPE`, capabilities `['code-root']`) — no production code changed.
- `m01-requires-m26` is a context entity (module-dependency): read, not built.

## u2-code-reader-skill-writes — p1-m48-m62
- Row `code_reader`: servers `code-tools, spec-skill-tools`, classes `read, write`, posture reason reworded. The peer-turn cut is u1's `turnOperationClasses` (no new code): in a peer turn `update_skill_file` is gated out and `spec-skill-tools`, left with no tool, is not mounted — so the `<tooling>` line and the M52 `<available_skills>` line (both derived from the gated mount) disappear with it.
- M48 inventory item 4: `compositions/code-reader.ts` already derives `<tooling>` from the mount; only its comment named `code-tools` hard-wired, now reworded. No code change needed.
- `PROFILES.code_reader` (the `mcp`-channel table's mirror; not in `MCP_CHANNEL_PROFILES`, not used by the turn) aligned with the row: `read, write`, `specSkillTools: true`, so the two declarations do not disagree.
- `szablon-interaction-context-code-reader`: built without the line `- A request for a project skill is handled with the skill-author skill.` (deferred to u3). The `[entity:…]` test keeps the record verbatim and strips exactly that line; u3 adds the line and drops the strip.
- Sidebar and `#skills` card of a Codebase project: already true in code (the `skills` root is a system root of every type; `Used skill projects` has no capability requirement, `Skill name` requires `skill-exposure`). This portion adds the criteria tests only (client render tests + one server accordion-array test).
- Golden snapshot: it renders no `code_reader` turn and no Codebase description, so it is unchanged.

## u3-skill-author-in-code-reader — p1-m52-skill-author
- Envelope `c4s-plugin-skill-author`: `contextTypes` `['chat', 'patch', 'code_reader']` (contribution + SKILL.md frontmatter) and `hostApiVersion` `^2.3.0` — under `^2.0.0` the loader's declared-version gate (`registry.ts`, M33 `tdap83ol`) would skip the whole entry with a warning. The gate itself already existed (2.1.89, `loader.host-api-2-3-0.test.ts`); no loader change.
- The hard-coded `chat`/`patch` list was only in the envelope (and in its tests/comments); M52 prose has no code counterpart. Removed/widened there.
- Peer turn (pkg `97365qir`): the SKILL.md rule "if `update_skill_file` is not available, say so and stop" now names the consulted-project case and says "you will not write in this turn". The skill still reads neither the project type nor capabilities (M52), so the wording keys on the missing tool, not on "Codebase".
- `szablon-interaction-context-code-reader`: u2's deferred line added; the `[entity:…]` test now compares against the record verbatim (strip removed). Golden snapshot renders no `code_reader` turn — unchanged.
- SKILL.md's guidance for a NEW local skill's header (`contextTypes … subset of chat, brief, patch, ask; omitted = all four`) is left as is: not in this window's change.
- review rev-0001 fixed: SKILL.md header template line for `contextTypes` widened to the project registry (matches `skill-registry.ts`, project-rooted: omitted = every registry value). Agent guidance only; the spec does not quote the line.

## system verification — suite evidence
env-runner impl-2-1-96-suite at b1449da35 (seed demo-c4s, no global git identity): npm test 8933/8935. The two red (`agent-env-auth.test.ts` ENOTEMPTY in the cleanup hook, `page-write.test.ts:2820` 5 vs 4) are in files the branch does not touch and pass 3/3 in isolation in the same container: order/race flakiness, left for the repo. npm run test:e2e 37 failures in 15 files, the same set as impl-2-1-95-suite-r2 (plugin types inactive in the seed, no plans seeded, editor-l8-contexts flaky): outside the window.
