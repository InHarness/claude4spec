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

- Identity flags for every `c4s` command: `--project 'app-spec' --workspace 'claude4spec-private'`. Pass them explicitly every time, written out literally, never through a shell variable (zsh does not split it). This repo's default `c4s` project is the codebase project `claude4spec-app`, not the specification.
- Window: `<from>` = `2.1.103`, `<to>` = `2.1.106`.
- Working directory: the app at `codebase/apps/claude4spec-app` inside the worktree `/Users/michael/Code/ctowiec/claude4spec-private/.worktrees/2-1-103-to-2-1-106`. All paths below are relative to the app directory. Start every shell command with `cd /Users/michael/Code/ctowiec/claude4spec-private/.worktrees/2-1-103-to-2-1-106/codebase/apps/claude4spec-app &&`: the shell does not keep the directory between calls. The main checkout (`/Users/michael/Code/ctowiec/claude4spec-private/codebase/...`) is a different tree, and you must never edit it. File tools (Read/Edit/Write) take absolute paths under the worktree.
- Shell quirk: zsh's `echo` expands `\n` inside JSON. Pipe `c4s` output straight into `jq`, or save it to a file first, never `echo "$var" | jq`.
- Tests, suite: run through env-runner (full `npm test` + `npm run test:e2e`), once, at system verification only. Never run locally.
- Tests, filtered: none. Verification is static: read the test bodies named `<pattern>` and run `npm run typecheck`. Never run vitest locally, not even filtered.
- Tests, e2e / smoke: no separate commands (`app: none`). End-to-end tests (`npm run test:e2e`) start what they need, and they run only in env-runner at system verification.
- Running app part of the build: no (`app: none`).
- Verifier tools: none.
- State dir: `.c4s-impl/`.
- Never run tests locally (the user's standing rule). The only local checks are `npm run typecheck` and `npm run typecheck:test` (below). Both must not get worse.
- Test files are not covered by `npm run typecheck`, so also run `npm run typecheck:test` (it compiles, it does not run tests). It has many pre-existing errors, so read it as a diff against the base commit `c738ccb24`. It is red for this build in three cases. (1) An `error TS` line points at a line this branch added or changed: inside a hunk of `git diff -U0 c738ccb24 -- <file>`, which includes uncommitted changes. An old error on an untouched line of a touched file does not count. (2) An error names a file this branch created. (3) A TS2305/TS2724 (missing export) error names a file under `src/` or `tests/`. Each of these is a broken test: fix it (implementer) or report it as `test-fails` (verifier). If you add a method to an interface that test fakes implement, find the fakes (`grep -rn "<Interface>" src --include='*.test.ts'`) and extend them.
- An active `ac` with an empty `verifies` is **not** a read problem (the user's standing rule). Such a criterion's title is its contract, checked against the module section that embeds it. Never turn it into a blocking deviation.
- Deprecated criteria: an `ac` with `status = deprecated` describes behaviour being removed. Never build it; confirm it is absent.
- Fresh worktree: `npm install && npm run build` already ran here. If `npm run typecheck` fails on missing build output of workspace packages or plugins, run `npm run build` in the app again. Never install or link packages outside the worktree.
- Patterns to follow. Read them before writing a new piece:
  - code root and its read tools (u1, u5, u7): `src/server/code-root/code-root-reader.ts`, `code-tools-schema.ts`, `src/server/mcp/code-tools.ts` (+ `code-tools.test.ts`).
  - implementation tools and loop (u5, u7, u9): `src/server/mcp/implementation-tools.ts` (+ test), `src/server/implementations/{implementation-loop,unit-diff,code-git,role-results,brief-implementation-skill}.ts`.
  - roles' context type and prompt (u9): `src/server/services/context-types/rows/brief-implementation.ts`, `context-types/registry.ts`, `src/server/services/system-prompt/compositions/brief-implementation.ts`, `src/server/services/interaction-rules.ts`, `src/server/services/agent-execution-scope.ts`, `src/server/implementations/implementation-settings-fields.ts`.
  - Runs and the plan-execution agent (u2): `src/server/runs/{plan-execution-agent,run-agent-definitions,run-remote,run-read,run-read-schema}.ts` (+ tests), `src/server/mcp/run-tools.ts`.
  - shadows (u3, u4, u6, u8): `src/server/services/release-shadow-diff.ts`, `release-accept-shadow.ts`, `release-shadow-conflict.ts`, the routes `src/server/routes/shadow-{diff,accept,conflict,reject}.ts` (+ tests), the Shadows tab `src/client/components/ReleasesShadowsTab.tsx`, `src/client/components/release/ShadowCardParts.tsx`, `src/client/lib/releases-api.ts`, `src/client/hooks/useReleases.ts` (render tests: `src/client/components/ReleasesPage.shadow*.render.test.ts`).
  - plans (u3, u6, u8): `src/server/services/plan.ts`, `plan-write.ts` (+ tests), `src/server/routes/plans.ts`.
  - operations catalog: `src/server/operations/core-operations.ts`, `human-decision.ts`, `catalog.test.ts`.
- Test naming: tests carry `[ac:<slug>]` in their name, and built entities carry `[entity:<slug>]`.

### Conventions

| label | key | offset | anchor |
|---|---|---|---|
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 2 | `l3slice0` |
| L4 (API) — implementor M49 | `pages/layers/L4-api.md` | 2 | `pondhd6o` |
| L5 (UI) — implementor M50 | `pages/layers/L5-ui.md` | 2 | `tehej2wz` |
| L13 (Korzenie i rodzaje korzeni) — implementor M02 | `pages/layers/L13-page-roots.md` | 2 | `l13slice0` |
| L15 (Context Types) — implementor M44 | `pages/layers/L15-context-types.md` | 2 | `6jkqb2h4` |
| L16 (System Prompt Contribution) — implementor M48 | `pages/layers/L16-system-prompt-contribution.md` | 2 | `6g3aicw4` |
| L17 (Project Settings) — implementor M26 | `pages/layers/L17-project-settings.md` | 2 | `ata1r5sz` |
| User jobs table (module table — embeds spreadsheet `moduly-feature`; no separate jobs) | `pages/SKILL.md` | 13 | `oq23nb0j` |

Read a convention with the `context` form and `--section-limit 1`.

### Entity types

| type | role | checks | observedIn | inCode | verify | links | inactive |
|---|---|---|---|---|---|---|---|
| ac | criteria | verifies | per-criterion | — | — | verifies | status = deprecated |
| mcp-tool | built | — | — | the tool definition registered by its MCP server in src/server/mcp/<server>-tools.ts (code-tools.ts, implementation-tools.ts, run-tools.ts; input schemas in src/server/code-root/code-tools-schema.ts where the server keeps them there) — name, description, params with types/optionality/defaults, hints (readOnly/destructive/idempotent/openWorld) and the returns shape verbatim from the record | an `[entity:<slug>]` test in the sibling src/server/mcp/<server>-tools.test.ts that lists the tool (name, description, params, hints as the record) and calls it once asserting the returns shape (pattern: code-tools.test.ts `[entity:code-tools-get-code-file]`, implementation-tools.test.ts `[entity:implementation-tools-get-unit-diff]`, run-tools.test.ts `[entity:run-tools-run-remote]`) | — | — |
| dto | built | — | — | the request/response TypeScript type of the route or operation (exported next to its service in src/server/services/release-*.ts, src/server/code-root/ or src/shared/, as the existing shadow-diff-response / code-file-response are) — field names, types and optionality as in `fields` | an `[entity:<slug>]` test in the route's or tool's test file (src/server/routes/shadow-*.test.ts, src/server/mcp/code-tools.test.ts) asserting the body answered has exactly the DTO's fields | — | — |
| endpoint | built | — | — | an Express route in src/server/routes/shadow-*.ts mounted by the server (pattern: routes/shadow-diff.ts, routes/shadow-accept.ts), method + path as in the record, linked DTOs as its query/body/response, error DTOs with their status codes | an `[entity:<slug>]` supertest in src/server/routes/shadow-*.test.ts hitting method + path and asserting the success status and the response DTO shape (pattern: shadow-accept.test.ts `[entity:post-api-shadow-accept]`) | linkedDtos | — |
| spec-operation | built | — | — | an operation row in the catalog src/server/operations/core-operations.ts (pattern: accept-shadow / shadow-diff / get-code-file / run-remote) — name, scope, mediation, channels with reasons, effects, idempotency, addressing, error codes, rules — plus human-decision.ts when the operation is a human decision | an `[entity:<slug>]` test in src/server/operations/catalog.test.ts asserting the catalog row field by field against the record (pattern: `[entity:accept-shadow]`, `[entity:shadow-diff]`) | — | — |
| code-snippet | built | — | — | the prompt template the snippet is, verbatim: `szablon-interaction-context-brief-implementation` → the interaction-context frame in src/server/services/interaction-rules.ts (with src/server/implementations/brief-implementation-skill.ts); `szablon-tooling-implementation-tools` → the <tooling> line of the implementation-tools server (src/server/mcp/implementation-tools.ts / tool-contract-text.ts, composed by src/server/services/system-prompt/compositions/brief-implementation.ts) | an `[entity:<slug>]` test asserting the composed text equals the snippet's body (pattern: interaction-rules.test.ts `[entity:szablon-interaction-context-ask]`; for the tooling line implementation-tools.test.ts or the system-prompt composition test) | — | — |
| module-dependency | context | — | — | — | — | — | — |

For an `ac` with `observedIn: per-criterion`, the criterion's title decides where it is observed. No running app is part of this build, so:
- Server behaviour (code root, write/move/delete/smart-replace tools, implementation loop, Runs and the plan-execution definition, shadow diff/accept/file-diff, plan proposals) is tested with vitest/supertest against real temp git repositories and the existing fixtures, as the current shadow, code-tools and implementation-tools tests do.
- What a user sees in the Shadows tab (banner, file preview, accept tooltip, proposals section, apply dialog, toasts) is tested with a client render test next to the component (pattern: `src/client/components/ReleasesPage.shadow*.render.test.ts`).
- What a user sees in Settings (the hint on the block toggle) is tested with a render test of its settings field.

No entity parts (no recipe reads a `per-entity` type). No user jobs in this build: the SKILL.md table is the module table.
