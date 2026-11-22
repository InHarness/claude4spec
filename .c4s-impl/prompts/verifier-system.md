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

- Identity flags for every `c4s` command: `--project 'app-spec' --workspace 'claude4spec-private'` (pass them explicitly every time, written out literally — never through a shell variable, zsh does not split it; this repo's default `c4s` project is the codebase project `claude4spec-app`, not the specification)
- Window: `<from>` = `2.1.97`, `<to>` = `2.1.98`
- Working directory: the app at `codebase/apps/claude4spec-app` inside the worktree `.worktrees/2-1-97-to-2-1-98` (monorepo root `/Users/michael/Code/ctowiec/claude4spec-private`). All paths below are relative to the app directory. Start every shell command with `cd /Users/michael/Code/ctowiec/claude4spec-private/.worktrees/2-1-97-to-2-1-98/codebase/apps/claude4spec-app &&` — the shell does not keep the directory between calls, and the main checkout is a different tree you must never edit.
- Tests — suite: env-runner: full `npm test` + `npm run test:e2e` once, at system verification only (never locally)
- Tests — filtered: none — static verification: read the test bodies named <pattern>, run `npm run typecheck` only (never run tests locally)
- Tests — e2e / smoke: none as separate commands (`app: none`); e2e tests (`npm run test:e2e`) start what they need and run only in env-runner at system verification
- Running app part of the build: no (`app: none`)
- Verifier tools: none
- State dir: `.c4s-impl/`
- Never run tests locally (not even filtered vitest) — the user's standing rule; the only local checks are `npm run typecheck` and `npm run typecheck:test` (below).
- Empty `verifies` on an active `ac` is **not** a read problem (the user's standing rule): such a criterion's title is its contract, checked against the module section that embeds it; never turn it into a blocking deviation.
- Test files are not covered by `npm run typecheck`. Also run `npm run typecheck:test` (it is not a test run). It has many pre-existing errors, so read it as a diff: it is red for this build when an `error TS` line points at a line this branch added or changed (inside a hunk of `git diff -U0 01e4e81bd..HEAD -- <file>`, plus your uncommitted changes; an old error on an untouched line of a touched file is not red), when an error names a file this branch created, or when a TS2305/TS2724 (missing export) error names a file under `src/` or `tests/`. Either one is a broken test — fix it (implementer) or report it as `test-fails` (verifier). A changed shape on the `GitService` interface (u1: trial-merge result, file read by object SHA) makes hand-written GitService fakes in tests stale: find them (`grep -rn "GitService" src tests --include='*.test.ts'`) and update them, or check they are built with a partial/cast that tolerates it.
- Removed things: where the window removes a field (u1: the bare list of conflict paths in the trial-merge result and in the accept refusal), confirm its absence in code, types and tests — no consumer (server, client, tests) may still read it.
- Deprecated criteria: an `ac` with `status = deprecated` describes behaviour being removed — never build it; confirm its absence.
- Fresh worktree: `npm install && npm run build` already ran in this worktree. If `npm run typecheck` fails on missing build output of workspace packages, run `npm run build` in the app again — never install or link packages outside the worktree.
- Patterns to follow (read them before writing a new piece): git primitives, trial merge and the repository lock — `src/server/services/git.ts` (`showFile`, `readFileAtRef`, the trial-merge / merge-tree code) + `git.test.ts`, `src/shared/git.ts`; the shadow preview — `src/server/services/release-shadow-diff.ts`, `src/server/routes/shadow-diff.ts` (+ `shadow-diff.test.ts`); the accept refusal — `src/server/services/release-accept-shadow.ts`, `src/server/routes/shadow-accept.ts` (+ tests); the reject route of the previous window — `src/server/services/release-reject-shadow.ts`, `src/server/routes/shadow-reject.ts`; the operations catalog — `src/server/operations/core-operations.ts`, `catalog.test.ts`; entity roots and capabilities (M29 / L13 / L19) — grep `entities` root kind and the project-type capability registry under `src/server/`; the Shadows tab and its conflict list — `src/client/components/ReleasesShadowsTab.tsx`, `release/ShadowCardParts.tsx`, `src/client/lib/releases-api.ts`, `src/client/lib/release-diff-invalidation.ts`, `src/client/hooks/useReleases.ts` (render tests `src/client/components/ReleasesPage.shadow*.render.test.ts`).

### Conventions

| label | key | offset | anchor |
|---|---|---|---|
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 1 | `kehuh3fj` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 2 | `l3slice0` |
| L4 (API) — implementor M49 | `pages/layers/L4-api.md` | 2 | `pondhd6o` |
| L5 (UI) — implementor M50 | `pages/layers/L5-ui.md` | 2 | `tehej2wz` |
| L13 (Korzenie i rodzaje korzeni) — implementor M02 | `pages/layers/L13-page-roots.md` | 2 | `l13slice0` |
| L19 (Project Type Capabilities) — implementor M57 | `pages/layers/L19-project-type-capabilities.md` | 2 | `5r0h4h6i` |
| User jobs table (module table — no user jobs), for the system verifier | `pages/SKILL.md` | 12 | `45yst8co` |

### Entity types

| type | role | checks | observedIn | inCode | verify | links | inactive |
|---|---|---|---|---|---|---|---|
| ac | criteria | verifies | per-criterion | — | — | verifies | status = deprecated |
| dto | built | — | — | the response TypeScript type of the shadow-conflict route (exported next to its service in `src/server/services/release-*.ts` or `src/shared/`, as `shadow-diff-response` is) — field names, types and optionality as in `fields` | an `[entity:shadow-conflict-response]` test in `src/server/routes/shadow-conflict.test.ts` (pattern `shadow-diff.test.ts`) asserting the answered body has exactly the DTO's fields | — | — |
| endpoint | built | — | — | an Express route in `src/server/routes/shadow-conflict.ts` mounted by the server (pattern `routes/shadow-diff.ts`), method + path as in the record, linked DTOs as its response, error DTOs with their status codes | an `[entity:get-api-shadow-conflict]` supertest in `src/server/routes/shadow-conflict.test.ts` hitting method + path and asserting the success status and the response DTO shape | linkedDtos | — |
| spec-operation | built | — | — | an operation row in `src/server/operations/core-operations.ts` (pattern `shadow-diff`) — name, scope, mediation, channels with reasons, effects, idempotency, addressing, error codes, rules | an `[entity:shadow-conflict]` test in `src/server/operations/catalog.test.ts` asserting the row field by field against the record (pattern `[entity:shadow-diff]`) | — | — |
| module-dependency | context | — | — | — | — | — | — |

For `ac` with `observedIn: per-criterion`: every criterion of this window is unit-level and none needs the running app. Server behaviour (trial merge, file read by SHA, accept refusal, the conflict preview operation and route) is tested with vitest/supertest against real temp git repositories, as the existing shadow and git tests do. What the Shadows tab shows (u3: expandable conflict entries, three-column hunks, kind label, entity label, spinner, error message, cache key and invalidation) is tested with a client render test next to the component (pattern `src/client/components/ReleasesPage.shadow*.render.test.ts`). Tests carry `[ac:<slug>]` in their name, and built entities `[entity:<slug>]`.

No entity parts (no `per-entity` type is read). No user jobs in this build (the SKILL.md table is the module table).
