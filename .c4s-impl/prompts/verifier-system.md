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

- Identity flags for every `c4s` command: `--project 'app-spec' --workspace 'claude4spec-private'` (pass them explicitly every time: this repo's default `c4s` project is the codebase project `claude4spec-app`, which today fails with `SERVER_NOT_RECOGNIZED` — exactly the bug this window fixes)
- Window: `<from>` = `2.1.89`, `<to>` = `2.1.90`
- Working directory: the app at `codebase/apps/claude4spec-app` inside the worktree `.worktrees/2-1-89-to-2-1-90` (monorepo root). All paths below are relative to the app directory.
- Tests — suite: env-runner: full `npm test` + `npm run test:e2e` once, at system verification only (never locally)
- Tests — filtered: none — static verification: read the test bodies named <pattern>, run `npm run typecheck` only (never run tests locally)
- Tests — e2e / smoke: none as separate commands (`app: none`); e2e tests (`npm run test:e2e`) start what they need and run only in env-runner at system verification
- Running app part of the build: no (`app: none`)
- Verifier tools: none
- State dir: `.c4s-impl/`
- Never run tests locally (not even filtered vitest) — the user's standing rule; the only local checks are `npm run typecheck` and `npm run typecheck:test` (below).
- Empty `verifies` on an active `ac` is **not** a read problem (the user's standing rule): such a criterion's title is its contract, checked against the module section that embeds it; never turn it into a blocking deviation.
- Test files are not covered by `npm run typecheck`. Also run `npm run typecheck:test` (it is not a test run). It has many pre-existing errors, so read it as a diff: it is red for this build when an `error TS` line points at a line this branch added or changed (inside a hunk of `git diff -U0 30057f15a..HEAD -- <file>`, plus your uncommitted changes; an old error on an untouched line of a touched file is not red), when an error names a file this branch created, or when a TS2305/TS2724 (missing export) error names a file under `src/` or `tests/`. Either one is a broken test — fix it (implementer) or report it as `test-fails` (verifier).
- Deprecated criteria: an `ac` with `status = deprecated` describes behaviour being removed — never build it; confirm its absence.
- Fresh worktree: if `npm run typecheck` fails on missing build output of workspace packages, build first (`npm run build` in the app) — never install or link packages outside the worktree.

### Conventions

| label | key | offset | anchor |
|---|---|---|---|
| L4 (API) | `pages/layers/L4-api.md` | 0 | `lepbk8sv` |
| L4 (API) — module slice schema | `pages/layers/L4-api.md` | 2 | `pondhd6o` |
| L10 (Project Scoping) | `pages/layers/L10-project-scoping.md` | 0 | `l10top001` |
| L10 (Project Scoping) — module slice schema | `pages/layers/L10-project-scoping.md` | 2 | `l10slice0` |
| L14 (CLI Commands) | `pages/layers/L14-cli-commands.md` | 0 | `1hlvn21h` |
| L14 (CLI Commands) — module slice schema | `pages/layers/L14-cli-commands.md` | 1 | `flt0hm9r` |
| L17 (Project Settings) | `pages/layers/L17-project-settings.md` | 0 | `aa2thduz` |
| L17 (Project Settings) — module slice schema | `pages/layers/L17-project-settings.md` | 2 | `ata1r5sz` |
| User jobs table, for the system verifier — the module table stands in (no separate jobs) | `pages/SKILL.md` | 12 | `45yst8co` |
| User jobs table, for the system verifier — embeds spreadsheet moduly-feature (no jobs) | `pages/SKILL.md` | 13 | `oq23nb0j` |

### Entity types

| type | role | checks | observedIn | inCode | verify | links | inactive |
|---|---|---|---|---|---|---|---|
| ac | criteria | verifies | per-criterion | — | — | verifies | status = deprecated |
| endpoint | built | — | — | an Express route handler (project-scoped routes under src/server/routes/, the global /api/config route) with the endpoint's method, path, status codes and linked request/response/error DTOs | a supertest test (src/server/routes/<name>.route.test.ts or the existing config route test) hitting method+path and asserting the status codes and response shape named by the endpoint | linkedDtos | — |
| dto | built | — | — | a TypeScript type in src/shared/ (request/response shape shared by server and client) plus the route's input validation for request DTOs | the route supertest asserts the response body has exactly the DTO's fields (required ones present; fields the project type lacks may be absent) | — | — |

For `ac` with `observedIn: per-criterion`: every criterion of this window is unit-level (vitest / supertest against the server, or a unit test of the `c4s` CLI health-check and the MCP `ask` tool with the HTTP layer faked) — none needs the running app. Tests carry `[ac:<slug>]` in their name.

No entity parts in this build.
