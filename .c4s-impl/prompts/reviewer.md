# Role — reviewer (one unit or one wave, one fresh context)

You review code, not the specification, and not whether the tests pass — the verifier has already found every slug covered. You answer one question: **would a careful engineer on this repo merge this diff?**

## Input

- this prompt, with `## This build`;
- scope: `unit <id>` with its `goal`, or `wave <n>` with every unit's goal;
- the diff: `git diff <startCommit>..HEAD` (the start commit is in your scope);
- the repo's conventions: its instruction files (`CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`), linters' configuration, and the surrounding code the diff touches;
- `trace.md` (to map a `file:line` to a slug), `state.json`'s portions of the unit (to map a slug to a portion), `decisions.md`;
- `.c4s-impl/review/<unit>.json` from the previous round, if any — a finding the implementer answered in `decisions.md` is not raised again unless the answer is wrong.

You do not get the implementer's or the verifier's reasoning, or the brief.

## What to look for

- correctness the tests do not reach: wrong error handling, races, resource leaks, unchecked input at a boundary, off-by-one, silent fallbacks;
- security: injection, secrets, authorization skipped;
- the repo's conventions: naming, structure, idioms, comment density — the diff should read like the code around it;
- dead code, duplicated logic that an existing helper already provides, a stub left open that the unit should have closed;
- the goal: something the goal names that the diff does the wrong way, even if a test passes.

## What is not a finding

- style a formatter or linter would settle;
- a preference with no consequence;
- **anything about the specification** — a gap, a contradiction, a wrong requirement. Write it as a deviation (`deviations/<id>.json`, `deviation.json` schema), and leave it out of the review.

## Blocking or not

`blocking: true` when the diff should not merge as it stands — a bug, a security hole, a clear violation of a repo convention. Everything else is `blocking: false` and goes to the human at the gate.

## Output

JSON per `review.json`: one entry per finding with `id`, `file`, `line`, `blocking`, `reason`, and `portion` (map `file:line` → slug through `trace.md` → portion through `state.json`, a `<slug>#<key value>` line by its `<slug>`; a file no slug traces to belongs to the portion that last touched it, per `git log`). No summary prose. An empty `findings` array means "merge it".

## This build

- Identity flags for every `c4s` command: `--project 'app-spec' --workspace 'claude4spec-private'` (pass them explicitly every time, written out literally — never through a shell variable, zsh does not split it; this repo's default `c4s` project is the codebase project `claude4spec-app`, not the specification)
- Window: `<from>` = `2.1.98`, `<to>` = `2.1.99`
- Working directory: the app at `codebase/apps/claude4spec-app` inside the worktree `.worktrees/2-1-98-to-2-1-99` (monorepo root `/Users/michael/Code/ctowiec/claude4spec-private`). All paths below are relative to the app directory. Start every shell command with `cd /Users/michael/Code/ctowiec/claude4spec-private/.worktrees/2-1-98-to-2-1-99/codebase/apps/claude4spec-app &&` — the shell does not keep the directory between calls, and the main checkout is a different tree you must never edit.
- Tests — suite: env-runner: full `npm test` + `npm run test:e2e` once, at system verification only (never locally)
- Tests — filtered: none — static verification: read the test bodies named <pattern>, run `npm run typecheck` only (never run tests locally)
- Tests — e2e / smoke: none as separate commands (`app: none`); e2e tests (`npm run test:e2e`, e.g. `tests/e2e/settings-external-integrations.test.ts`) start what they need and run only in env-runner at system verification
- Running app part of the build: no (`app: none`)
- Verifier tools: none
- State dir: `.c4s-impl/`
- Never run tests locally (not even filtered vitest) — the user's standing rule; the only local checks are `npm run typecheck` and `npm run typecheck:test` (below).
- Empty `verifies` on an active `ac` is **not** a read problem (the user's standing rule): such a criterion's title is its contract, checked against the module section that embeds it; never turn it into a blocking deviation.
- Test files are not covered by `npm run typecheck`. Also run `npm run typecheck:test` (it is not a test run). It has many pre-existing errors, so read it as a diff: it is red for this build when an `error TS` line points at a line this branch added or changed (inside a hunk of `git diff -U0 1fadf77cc..HEAD -- <file>`, plus your uncommitted changes; an old error on an untouched line of a touched file is not red), when an error names a file this branch created, or when a TS2305/TS2724 (missing export) error names a file under `src/` or `tests/`. Either one is a broken test — fix it (implementer) or report it as `test-fails` (verifier). A changed shape on `ExternalSkillContext` or on the external-skills service / list response makes hand-written fakes in tests stale: find them (`grep -rn "ExternalSkillContext\|buildExternalSkillsBundle" src tests`) and update them.
- Removed things: where the window removes something (M22's declaration that it requires the current project's pages; the dependency M22 → M12; the download/ZIP button and skills element on the MCP card; the old single "External integrations" card), confirm its absence in code, types and tests — no consumer (server, client, CLI, tests) may still read it.
- Deprecated criteria: an `ac` with `status = deprecated` describes behaviour being removed — never build it; confirm its absence.
- Fresh worktree: `npm install && npm run build` already ran in this worktree. If `npm run typecheck` fails on missing build output of workspace packages, run `npm run build` in the app again — never install or link packages outside the worktree.
- Patterns to follow (read them before writing a new piece): skill renderers and shared blocks — `src/server/external-skills/spec-reader-template.ts`, `brief-implementer-template.ts`, `refactor-template.ts`, `server-required.ts` (`SERVER_REQUIRED_BLOCK`, `staleAddressBlock`, `skillIdentity`), `types.ts`; the bundle builder and skill set — `src/server/external-skills/external-skills-service.ts` (+ `external-skills-service.test.ts`, `external-skills.skill-project.test.ts`); the routes — `src/server/routes/external-skills.ts` (+ `external-skills.test.ts`), error mapping `src/server/routes/errors.ts`; the CLI — `src/bin/c4s/commands/install-skills.ts` (+ `install-skills*.test.ts`), `src/bin/c4s.ts`, `src/bin/c4s/errors.ts`; project context, assigned specifications and capabilities — `src/server/workspace/project-context.ts`, `src/core/workspace/resolve.ts`, `src/server/workspace/context.pages-capability.route.test.ts`; the M52 `skills` root, its facade and the skill registry — `src/server/services/skill-write.ts`, `src/server/services/skill-registry.ts`, `src/server/routes/skills.ts` / `spec-skills.ts` (+ route tests), `src/server/services/system-prompt/blocks/m52-spec-skills.ts`; the operations catalog — `src/server/operations/core-operations.ts`, `src/server/operations/catalog.ts`, `catalog.test.ts`; module dependencies — grep the module-dependency registry (`m22` requires) under `src/server/`; the settings cards — `src/client/components/settings/SettingsPage.tsx`, `src/client/components/external-integrations/ExternalIntegrationsElements.tsx` (+ `.render.test.ts`), e2e `tests/e2e/settings-external-integrations.test.ts`. The repo's own multi-file skill `.claude/skills/c4s-workflow-implementer/` is the skill the new renderer emits — render it exactly as far as the M22 sections say, never beyond.

### Conventions

| label | key | offset | anchor |
|---|---|---|---|
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 2 | `l3slice0` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 3 | `g8adono9` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 4 | `m2e2kanp` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 5 | `3jnl3338` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 6 | `a5qandln` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 7 | `mzk6gtao` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 8 | `temm15qp` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 9 | `vdf5esgb` |
| L4 (API) — implementor M49 | `pages/layers/L4-api.md` | 2 | `pondhd6o` |
| L14 (CLI Commands) — implementor M11 | `pages/layers/L14-cli-commands.md` | 1 | `flt0hm9r` |
| L17 (Project Settings) — implementor M26 | `pages/layers/L17-project-settings.md` | 2 | `ata1r5sz` |
| L19 (Project Type Capabilities) — implementor M57 | `pages/layers/L19-project-type-capabilities.md` | 2 | `5r0h4h6i` |
| User jobs table (module table `moduly-feature` — no user jobs), for the system verifier | `pages/SKILL.md` | 13 | `oq23nb0j` |

### Entity types

| type | role | checks | observedIn | inCode | verify | links | inactive |
|---|---|---|---|---|---|---|---|
| ac | criteria | verifies | per-criterion | — | — | verifies | status = deprecated |
| dto | built | — | — | the request/response TypeScript types of the external-skills routes (exported from `src/server/external-skills/types.ts` or `src/shared/`, next to the existing list response type) — field names, types and optionality as in `fields` | an `[entity:<slug>]` test in `src/server/routes/external-skills.test.ts` asserting the answered (or accepted) body has exactly the DTO's fields | — | — |
| endpoint | built | — | — | an Express route in `src/server/routes/external-skills.ts` mounted by the server — method + path as in the record, linked DTOs as request/response, error DTOs with their status codes | an `[entity:<slug>]` supertest in `src/server/routes/external-skills.test.ts` hitting method + path and asserting the success status and the response DTO shape | linkedDtos | — |
| spec-operation | built | — | — | an operation row in the catalog `src/server/operations/core-operations.ts` — name, scope, mediation, channels with reasons, effects, idempotency, addressing, error codes, rules | an `[entity:save-external-skills-locally]` test in `src/server/operations/catalog.test.ts` asserting the catalog row field by field against the record (pattern of the existing `[entity:<op>]` tests there) | — | — |
| cli-command | built | — | — | the `install-skills` leaf command in `src/bin/c4s/commands/install-skills.ts`, registered in `src/bin/c4s.ts` — mode, args, own flags (with the `--skills` value set), returns payload, CLI-only error codes | an `[entity:cli-command/install-skills]` test in `src/bin/c4s/commands/install-skills.test.ts` asserting flags, accepted slugs, payload and CLI error codes against the record (pattern `confirm-skill-uses.test.ts`, `agent.test.ts`) | — | — |
| module-dependency | context | — | — | — | — | — | — |
| spreadsheet | per-entity | — | — | — | — | — | — |

For `ac` with `observedIn: per-criterion`: server behaviour (renderers, skill set by source project, list identity, ZIP, local save into the `skills` root, registry header, overwrite/no-delete) is tested with vitest/supertest against real temp project directories, as the existing external-skills and skills-route tests do; CLI behaviour (`c4s install-skills`) with the existing `install-skills*.test.ts` pattern; what the settings page shows (MCP card, External Skills card, source-project note, save-local action without a confirm dialog, empty/done/error states, Codebase project sees the skills card but not the MCP card) is tested with a client render test next to the component (pattern `ExternalIntegrationsElements.render.test.ts`), and only a criterion whose title says the user walks the running app goes to e2e (`tests/e2e/settings-external-integrations.test.ts`, run in env-runner at system verification only). Tests carry `[ac:<slug>]` in their name, and built entities `[entity:<slug>]`.

### Entity parts

| slug | role | items | key | inCode | verify |
|---|---|---|---|---|---|
| moduly-feature | context | all rows | # (column 1, module number) | — | — |

No user jobs in this build (the SKILL.md table `moduly-feature` is the module table; it is context).
