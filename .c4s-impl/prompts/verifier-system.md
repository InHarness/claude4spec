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

- Identity flags for every `c4s` command: `--project 'app-spec' --workspace 'claude4spec-private'` (pass them explicitly every time; this repo's default `c4s` project is the codebase project `claude4spec-app`, not the specification)
- Window: `<from>` = `2.1.93`, `<to>` = `2.1.95`
- Working directory: the app at `codebase/apps/claude4spec-app` inside the worktree `.worktrees/2-1-93-to-2-1-95` (monorepo root). All paths below are relative to the app directory.
- Tests — suite: env-runner: full `npm test` + `npm run test:e2e` once, at system verification only (never locally)
- Tests — filtered: none — static verification: read the test bodies named <pattern>, run `npm run typecheck` only (never run tests locally)
- Tests — e2e / smoke: none as separate commands (`app: none`); e2e tests (`npm run test:e2e`) start what they need and run only in env-runner at system verification
- Running app part of the build: no (`app: none`)
- Verifier tools: none
- State dir: `.c4s-impl/`
- Never run tests locally (not even filtered vitest) — the user's standing rule; the only local checks are `npm run typecheck` and `npm run typecheck:test` (below).
- Empty `verifies` on an active `ac` is **not** a read problem (the user's standing rule): such a criterion's title is its contract, checked against the module section that embeds it; never turn it into a blocking deviation.
- Test files are not covered by `npm run typecheck`. Also run `npm run typecheck:test` (it is not a test run). It has many pre-existing errors, so read it as a diff: it is red for this build when an `error TS` line points at a line this branch added or changed (inside a hunk of `git diff -U0 f31f1b4a3..HEAD -- <file>`, plus your uncommitted changes; an old error on an untouched line of a touched file is not red), when an error names a file this branch created, or when a TS2305/TS2724 (missing export) error names a file under `src/` or `tests/`. Either one is a broken test — fix it (implementer) or report it as `test-fails` (verifier).
- Deprecated criteria: an `ac` with `status = deprecated` describes behaviour being removed — never build it; confirm its absence.
- Fresh worktree: `npm ci && npm run build` already ran in this worktree. If `npm run typecheck` fails on missing build output of workspace packages, run `npm run build` in the app again — never install or link packages outside the worktree.
- A system-prompt text change (a `code-snippet` template) also changes the golden prompt: update `src/server/services/__snapshots__/system-prompt.golden.test.ts.snap` by hand so it matches what the block now renders (it is checked in env-runner, never regenerated locally).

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
| L4 (API) — module slice schema | `pages/layers/L4-api.md` | 2 | `pondhd6o` |
| L5 (UI) — module slice schema | `pages/layers/L5-ui.md` | 2 | `tehej2wz` |
| L10 (Project Scoping) — implementor M31 | `pages/layers/L10-project-scoping.md` | 2 | `l10slice0` |
| L15 (Context Types) — implementor M44 | `pages/layers/L15-context-types.md` | 2 | `6jkqb2h4` |
| L16 (System Prompt Contribution) — implementor M48 | `pages/layers/L16-system-prompt-contribution.md` | 2 | `6g3aicw4` |
| L17 (Project Settings) — implementor named in section 1 | `pages/layers/L17-project-settings.md` | 1 | `mj2r93no` |
| L17 (Project Settings) — module slice schema | `pages/layers/L17-project-settings.md` | 2 | `ata1r5sz` |
| User jobs table (module table), for the system verifier — no separate jobs | `pages/SKILL.md` | 12 | `45yst8co` |
| User jobs table — embeds spreadsheet moduly-feature (no jobs) | `pages/SKILL.md` | 13 | `oq23nb0j` |

### Entity types

| type | role | checks | observedIn | inCode | verify | links | inactive |
|---|---|---|---|---|---|---|---|
| ac | criteria | verifies | per-criterion | — | — | verifies | status = deprecated |
| endpoint | built | — | — | an Express route handler under src/server/routes/ (project-scoped) with the endpoint's method, path, status codes and linked request/response/error DTOs | a supertest test (src/server/routes/<name>.test.ts) hitting method+path and asserting the status codes and response shape named by the endpoint | linkedDtos | — |
| dto | built | — | — | a TypeScript type in src/shared/ (shape shared by server and client) plus the route's input validation for request DTOs | the route supertest or service test asserts the body/return value has the DTO's fields (required present, nullable ones null when named) | — | — |
| spec-operation | built | — | — | an entry in the operations catalog src/server/operations/core-operations.ts whose fields (zachowanie, efekty, idempotencja, kodyBledow, reguly, rest/mcp/cli/internal surfaces) match the entity | src/server/operations/catalog.test.ts asserts the entry's fields against the entity | — | — |
| module-dependency | context | — | — | — | — | — | — |
| code-snippet | built | — | — | the template text a system-prompt block or composition renders (src/server/services/system-prompt/blocks/*.ts, compositions/*.ts, the `<tooling>` line of the code-tools server, the Codebase type description in src/server/project-types/) — verbatim, placeholders filled at render time | an `[entity:<slug>]` test that renders the block through buildSystemPrompt / the composition and asserts the template text verbatim (pattern: src/server/services/system-prompt/blocks/prompt-block-templates.test.ts — `<!-- … -->` notes dropped, `{…}` filled); the golden prompt snapshot updated to match | — | — |
| mcp-tool | built | — | — | a tool definition registered on the `code-tools` MCP server (src/server/mcp/code-tools.ts, schemas in src/server/code-root/code-tools-schema.ts): name, description, params (name/type/required/default/description) and annotation hints verbatim from the record; an empty hint means the server declares nothing | an `[entity:<slug>]` test in src/server/mcp/code-tools.test.ts that lists the server's tools and asserts the tool's name, description, input-schema params and annotation hints against the record | — | — |
| spreadsheet | per-entity | — | — | — | — | — | — |

For `ac` with `observedIn: per-criterion`: every criterion of this window is unit-level and none needs the running app. Server behaviour is tested with vitest/supertest (route + service, git and the filesystem faked or in a temp dir). What the `#spec-projects` settings card and the Spec briefs view do (u4) is tested with a client render test next to the component (pattern: `src/client/**/*.render.test.ts(x)`). Tests carry `[ac:<slug>]` in their name, and built entities `[entity:<slug>]`.

### Entity parts

| slug | role | items | key | inCode | verify |
|---|---|---|---|---|---|
| moduly-feature | context | all | — | — | — |

`moduly-feature` (spreadsheet, the module registry M01…M64): read, never built. The window's only change, row M64 column „Zakres” (the code project's agent reads briefs and the release delta of confirmed spec projects), is built by the u5a/u5b criteria and entities.

No user jobs in this build (the SKILL.md table is the module table).
