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
- Window: `<from>` = `2.1.101`, `<to>` = `2.1.102`
- Working directory: the app at `codebase/apps/claude4spec-app` inside the worktree `.worktrees/2-1-101-to-2-1-102` (monorepo root `/Users/michael/Code/ctowiec/claude4spec-private`). All paths below are relative to the app directory. Start every shell command with `cd /Users/michael/Code/ctowiec/claude4spec-private/.worktrees/2-1-101-to-2-1-102/codebase/apps/claude4spec-app &&`. The shell does not keep the directory between calls, and the main checkout is a different tree that you must never edit.
- Tests — suite: env-runner runs the full `npm test` + `npm run test:e2e` once, at system verification only. Never run it locally.
- Tests — filtered: none. Verify statically: read the bodies of the tests named <pattern> and run only `npm run typecheck`. Never run tests locally.
- Tests — e2e / smoke: there are no separate commands (`app: none`). The e2e tests (`npm run test:e2e`) start what they need, and they run only in env-runner at system verification.
- Running app part of the build: no (`app: none`)
- Verifier tools: none
- State dir: `.c4s-impl/`
- Never run tests locally, not even filtered vitest. This is the user's standing rule. The only local checks are `npm run typecheck` and `npm run typecheck:test` (below).
- An active `ac` with empty `verifies` is **not** a read problem. This is the user's standing rule. Such a criterion's title is its contract, checked against the module section that embeds it. Never turn it into a blocking deviation.
- `npm run typecheck` does not cover test files, so also run `npm run typecheck:test` (it is not a test run). It has many pre-existing errors, so read it as a diff against the base `35bca3a0a`. It is red for this build in three cases:
  - an `error TS` line points at a line this branch added or changed: inside a hunk of `git diff -U0 35bca3a0a..HEAD -- <file>`, plus your uncommitted changes. An old error on an untouched line of a touched file is not red;
  - an error names a file this branch created;
  - a TS2305/TS2724 (missing export) error names a file under `src/` or `tests/`.
  Each of these is a broken test: fix it (implementer) or report it as `test-fails` (verifier).
- Deprecated criteria: an `ac` with `status = deprecated` describes behaviour that is being removed. Never build it; confirm it is absent, and remove or invert any existing test that asserts it. This window retires `ac-update-plan-content-zapisuje-podana-t` (u3), `ac-ustawienie-implemented-true-przez-c4s` and `ac-wersjonowanie-briefu-reuse-uje-tabele` (u4).
- Fresh worktree: `npm ci && npm run build` has already run in this worktree. If `npm run typecheck` fails on missing build output, run `npm run build` in the app again. Never install or link packages outside the worktree.
- Delta window: the code already implements 2.1.101. Change what the window changes, and find **every** place that carries the old behaviour: the version write and its callers, the plan-only skip of version capture on the frontmatter route, the frontmatter splice, the shadow accept path, the `db` effect on mark operations in the catalog, MCP tool results, system-prompt blocks, the UI copy, tests and snapshots. Grep for `file_version`, `recordVersion`, `captureFileVersion`, `skipVersion`, `frontmatter`, `markPatchApplied`, `markBriefImplemented`, `mark_patch_applied`, `mark_brief_implemented`.
- Patterns to follow (read them before you write a new piece):
  - the version store and capture: `src/server/services/file-version.ts`, `file-version-capture.ts`, `versions.ts` (+ `versions.test.ts`, `file-version-root-markers.test.ts`), the migrations under `src/server/db/migrations/` (`046_page_version_file_version.sql`);
  - root kinds and their file map (L13): `src/server/roots/registry.ts`, `src/server/fs/reactions.ts`, `src/server/fs/sources.ts`, `src/server/workspace/core-reactions.ts`, `src/server/services/markdown-file-store.ts`, `src/server/services/page-write.ts`;
  - chat artifacts (M36): `src/server/services/artifact-content.ts`, `artifact-registry.ts`, `artifact-read.ts`, `src/server/routes/artifacts.ts` (+ `artifacts.test.ts`);
  - plans, briefs and patches: `src/server/services/plan.ts`, `brief.ts`, `src/server/mcp/plan-tools.ts`, `brief-tools.ts`, `patch-tools.ts` (+ tests), `src/bin/c4s/commands/mark-brief-implemented.ts`, the operations catalog `src/server/operations/core-operations.ts` (+ `catalog.test.ts`);
  - shadows (M56): `src/server/services/release-accept-shadow.ts` (+ `release-accepted-shadow.test.ts`);
  - UI: `src/client/components/PlanPage.tsx` (+ `PlanPage.render.test.ts`), `PatchDetail.tsx`, and the brief screen.

### Conventions

| label | key | offset | anchor |
|---|---|---|---|
| L13 (Korzenie i rodzaje korzeni) — implementor M02 | `pages/layers/L13-page-roots.md` | 2 | `l13slice0` |
| User jobs table (module table), for the system verifier: no separate jobs | `pages/SKILL.md` | 12 | `45yst8co` |

### Entity types

| type | role | checks | observedIn | inCode | verify | links | inactive |
|---|---|---|---|---|---|---|---|
| ac | criteria | verifies | per-criterion | — | — | verifies | status = deprecated |
| module-dependency | context | — | — | — | — | — | — |
| spec-operation | built | — | — | an operation row in the catalog src/server/operations/core-operations.ts (name, scope, mediation, channels with reasons, effects, idempotency, addressing, error codes, rules), plus human-decision.ts for membership in the human-decision catalog | an `[entity:<slug>]` test in src/server/operations/catalog.test.ts asserting the catalog row field by field against the record (pattern: existing `[entity:accept-shadow]`, `[entity:mark-plan-applied]` tests) | — | — |
| database-table | built | — | — | the `file_version` table: its DDL in the migrations under src/server/db/migrations (000_baseline.sql, 046_page_version_file_version.sql, plus any new migration) and its row writing/reading in src/server/services/file-version.ts / versions.ts | an `[entity:file-version]` test (src/server/services/versions.test.ts or file-version*.test.ts) asserting the table's columns and that the store writes and reads every column | — | — |
| endpoint | built | — | — | an Express route in src/server/routes/artifacts.ts: method + path as in the record, request/response bodies, error codes | an `[entity:<slug>]` supertest in src/server/routes/artifacts.test.ts hitting method + path and asserting the success status and the response shape | linkedDtos | — |
| mcp-tool | built | — | — | a tool definition in src/server/mcp/{plan,brief,patch}-tools.ts: name, description, params and annotation hints verbatim from the record, and the result it returns | an `[entity:<slug>]` test in the sibling src/server/mcp/<x>-tools.test.ts asserting name, description, input schema params, hints and the result shape | — | — |
| ui-view | built | — | — | the React screen under src/client/ (plan-page: components/PlanPage.tsx; brief-page and patch-page: the brief/patch artifact screens, e.g. components/PatchDetail.tsx and the brief view) rendering the view's elements and states | a render test src/client/**/<View>.render.test.ts(x) (pattern PlanPage.render.test.ts) asserting the view's elements and each of its `states` the window changes | — | — |

For `ac` with `observedIn: per-criterion`, every criterion of this window is unit-level, and none needs the running app. Server behaviour is tested with vitest or supertest: the version store and its axis, the artifact routes, the MCP tools, the shadow accept, and the c4s mark command. Use real temp directories and git repositories where a criterion needs them, as the existing version and shadow tests do. UI criteria are tested with render tests. Test names carry `[ac:<slug>]` for criteria and `[entity:<slug>]` for built entities.

No entity parts (no `per-entity` type is read). There are no user jobs in this build: the SKILL.md table is the module table.
- System verification and the full suite: the orchestrator runs the full suite (`npm test` + `npm run test:e2e`) through env-runner before this run, and gives you the result file `codebase/tools/env-runner/envs/<env>.DONE` (its path is in your scope block, under the monorepo root). Read checklist item 6 from that file: a red test there is `test-fails` on the slug its name carries, or on `suite`. Do not run the suite yourself.
