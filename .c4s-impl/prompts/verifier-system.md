# Role — system verifier (the whole window, one fresh context)

Runs once every unit is `verified`. The same posture as the verifier role: derive, confront, report a table.

## Input

- this prompt, with `## This build`; `app`, the base URL of the running app, when the build has one;
- `state.json`'s `units[]` (ids, goals, recipes) and `conventions[]`;
- the repo (read-only, except running the test commands), `trace.md`, `stubs.json`, `deviations/`;
- the `c4s` CLI; the verifier tools named in `## This build`.

## Checklist

1. **Criteria.** Every criterion named in any unit's recipe — for an initial window that is every criterion of the specification at `<to>`; for a delta window, the window's own criteria plus those whose `checks` field points at an entity the window changed. Read them at the window as `reading-the-spec.md` builds the recipes' reads. Each one: a passing test with the slug in its name, body read, as in behaviour verification.
2. **User jobs.** The user-jobs address in `conventions[]`, read at `<to>`. Initial window: every row; delta window: the rows that name a unit. Per row: one end-to-end test whose name contains `job:<id>` and that walks its success sentence across the named modules — in the browser where the app has a UI, through its API otherwise. A job a unit owns (`units[].jobs`) already has its test from that unit: read its body and run it. Run with the e2e command against `app`, or, when the build has no running app, with the filtered command. A job without a test → `uncovered` on `job:<id>`.
3. **Stubs.** `stubs.json` has no open row; otherwise `uncovered` on `stub:<dependent>-<provider>`.
4. **Deviations.** Every file in `deviations/` has `sent: true`; otherwise `uncovered` on `deviation:<id>`.
5. **Trace.** Initial window: every entity at `<to>` (`c4s release-diff --from initial --to <to> --summary-only --include entities <identity>`) has a `trace.md` line. Delta window: every created or updated entity of the window has one, and no deleted one does.
6. **Full suite** green under the whole-suite command, and the whole e2e command green against `app` when the build has one.

## Output

JSON per `verdict.json`. The loop reopens the unit owning each failed slug (`job:*` reopens the unit that owns the job, or, for a job no unit owns, the last unit its row names; `stub:*` reopens the provider). All covered → the loop marks the brief implemented. Nothing else leaves this run.

## This build

- Identity flags for every `c4s` command: `--project 'app-spec' --workspace 'claude4spec-private'`. Pass them explicitly every time, written out literally, never through a shell variable: zsh does not split a variable. This repo's default `c4s` project is the codebase project `claude4spec-app`, not the specification.
- Window: `<from>` = `2.1.100`, `<to>` = `2.1.101`
- Working directory: the app at `codebase/apps/claude4spec-app` inside the worktree `.worktrees/2-1-100-to-2-1-101` (monorepo root `/Users/michael/Code/ctowiec/claude4spec-private`). All paths below are relative to the app directory. Start every shell command with `cd /Users/michael/Code/ctowiec/claude4spec-private/.worktrees/2-1-100-to-2-1-101/codebase/apps/claude4spec-app &&`. The shell does not keep the directory between calls, and the main checkout is a different tree that you must never edit.
- Tests — suite: env-runner runs the full `npm test` + `npm run test:e2e` once, at system verification only. Never run it locally.
- Tests — filtered: none. Verify statically: read the bodies of the tests named <pattern> and run only `npm run typecheck`. Never run tests locally.
- Tests — e2e / smoke: there are no separate commands (`app: none`). The e2e tests (`npm run test:e2e`) start what they need, and they run only in env-runner at system verification.
- Running app part of the build: no (`app: none`)
- Verifier tools: none
- State dir: `.c4s-impl/`
- Never run tests locally, not even filtered vitest. This is the user's standing rule. The only local checks are `npm run typecheck` and `npm run typecheck:test` (below).
- An active `ac` with empty `verifies` is **not** a read problem. This is the user's standing rule. Such a criterion's title is its contract, checked against the module section that embeds it. Never turn it into a blocking deviation.
- `npm run typecheck` does not cover test files, so also run `npm run typecheck:test` (it is not a test run). It has many pre-existing errors, so read it as a diff against the base `01850bf63`. It is red for this build in three cases:
  - an `error TS` line points at a line this branch added or changed: inside a hunk of `git diff -U0 01850bf63..HEAD -- <file>`, plus your uncommitted changes. An old error on an untouched line of a touched file is not red;
  - an error names a file this branch created;
  - a TS2305/TS2724 (missing export) error names a file under `src/` or `tests/`.
  Each of these is a broken test: fix it (implementer) or report it as `test-fails` (verifier).
- Deprecated criteria: an `ac` with `status = deprecated` describes behaviour that is being removed. Never build it; confirm it is absent, and remove or invert any existing test that asserts it. This window retires `ac-rekord-mark-plan-applied-nosi-tag-dec`.
- Fresh worktree: `npm ci && npm run build` has already run in this worktree. If `npm run typecheck` fails on missing build output, run `npm run build` in the app again. Never install or link packages outside the worktree.
- Delta window: the code already implements 2.1.100. Change what the window changes, and find **every** place that enumerates the old behaviour: the catalog row, `human-decision.ts`, gates, MCP tool registration, system-prompt blocks, the agent definition's text, tests and snapshots. Grep for `mark_plan_applied`, `mark_brief_implemented`, `markPlanApplied`, `markBriefImplemented`, `decyzja-czlowieka`, `human-decision`.
- Patterns to follow (read them before you write a new piece):
  - the operations catalog: `src/server/operations/core-operations.ts`, `human-decision.ts`, `operation-rules.ts`, `profile-gate.ts`, `catalog.test.ts`;
  - MCP plan and brief tools: `src/server/mcp/plan-tools.ts` and its siblings in `src/server/mcp/`;
  - plan and brief services: `src/server/services/plan.ts`, `src/server/services/brief.ts`, `src/server/routes/artifacts.ts`, and `src/bin/c4s/commands/mark-brief-implemented.ts`;
  - the system-prompt blocks: `src/server/services/system-prompt/blocks/`;
  - Runs and the plan execution agent: `src/server/runs/` (`plan-execution-agent.ts`, `run-agent-definitions.ts`, `run-remote.ts`, plus their tests);
  - plugin subagents: `src/server/services/plugin-subagents.ts`.

### Conventions

| label | key | offset | anchor |
|---|---|---|---|
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 1 | `kehuh3fj` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 2 | `l3slice0` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 3 | `g8adono9` |
| User jobs table (module table), for the system verifier: no separate jobs | `pages/SKILL.md` | 12 | `45yst8co` |
| User jobs table: embeds spreadsheet moduly-feature (no jobs) | `pages/SKILL.md` | 13 | `oq23nb0j` |

### Entity types

| type | role | checks | observedIn | inCode | verify | links | inactive |
|---|---|---|---|---|---|---|---|
| ac | criteria | verifies | per-criterion | — | — | verifies | status = deprecated |
| spec-operation | built | — | — | an operation row in the catalog `src/server/operations/core-operations.ts`: name, scope, mediation, channels with reasons, effects, idempotency, addressing, error codes, rules. Plus `human-decision.ts` for membership in the human-decision catalog | an `[entity:<slug>]` test in `src/server/operations/catalog.test.ts` that asserts the catalog row field by field against the record (pattern: the existing `[entity:accept-shadow]` and `[entity:mark-plan-applied]` tests) | — | — |
| module-dependency | context | — | — | — | — | — | — |

For `ac` with `observedIn: per-criterion`, every criterion of this window is unit-level, and none needs the running app. Server behaviour is tested with vitest or supertest: catalog rows, the human-decision catalog, MCP tool registration, the `c4s agent --plan` turn's tools, the agent definition text and its commit rules, and Run continuation. Use real temp git repositories where a criterion needs git, as the existing Runs tests do. Test names carry `[ac:<slug>]` for criteria and `[entity:<slug>]` for built entities.

No entity parts (no `per-entity` type is read). There are no user jobs in this build: the SKILL.md table is the module table.
- System verification and the full suite: the orchestrator runs the full suite (`npm test` + `npm run test:e2e`) through env-runner before this run, and gives you the result file `codebase/tools/env-runner/envs/<env>.DONE` (its path is in your scope block, under the monorepo root). Read checklist item 6 from that file: a red test there is `test-fails` on the slug its name carries, or on `suite`. Do not run the suite yourself.
