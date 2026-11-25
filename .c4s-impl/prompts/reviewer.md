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

- Identity flags for every `c4s` command: `--project 'app-spec' --workspace 'claude4spec-private'`. Pass them explicitly every time, written out literally, never through a shell variable: zsh does not split a variable. This repo's default `c4s` project is the codebase project `claude4spec-app`, not the specification.
- Window: `<from>` = `2.1.102`, `<to>` = `2.1.103`
- Working directory: the app at `codebase/apps/claude4spec-app` inside the worktree `.worktrees/2-1-102-to-2-1-103` (monorepo root `/Users/michael/Code/ctowiec/claude4spec-private`). All paths below are relative to the app directory. Start every shell command with `cd /Users/michael/Code/ctowiec/claude4spec-private/.worktrees/2-1-102-to-2-1-103/codebase/apps/claude4spec-app &&`. The shell does not keep the directory between calls, and the main checkout is a different tree that you must never edit.
- Tests — suite: env-runner runs the full `npm test` + `npm run test:e2e` once, at system verification only. Never run it locally.
- Tests — filtered: none. Verify statically: read the bodies of the tests named <pattern> and run only `npm run typecheck`. Never run tests locally.
- Tests — e2e / smoke: there are no separate commands (`app: none`). The e2e tests (`npm run test:e2e`) start what they need, and they run only in env-runner at system verification.
- Running app part of the build: no (`app: none`)
- Verifier tools: none
- State dir: `.c4s-impl/`
- Never run tests locally, not even filtered vitest. This is the user's standing rule. The only local checks are `npm run typecheck` and `npm run typecheck:test` (below).
- An active `ac` with empty `verifies` is **not** a read problem. This is the user's standing rule. Such a criterion's title is its contract, checked against the module section that embeds it. Never turn it into a blocking deviation.
- `npm run typecheck` does not cover test files, so also run `npm run typecheck:test` (it is not a test run). It has many pre-existing errors, so read it as a diff against the base `73cd7be37`. It is red for this build in three cases:
  - an `error TS` line points at a line this branch added or changed: inside a hunk of `git diff -U0 73cd7be37..HEAD -- <file>`, plus your uncommitted changes. An old error on an untouched line of a touched file is not red;
  - an error names a file this branch created;
  - a TS2305/TS2724 (missing export) error names a file under `src/` or `tests/`.
  Each of these is a broken test: fix it (implementer) or report it as `test-fails` (verifier).
- Deprecated criteria: an `ac` with `status = deprecated` describes behaviour that is being removed. Never build it; confirm it is absent, and remove or invert any existing test that asserts it.
- Fresh worktree: `npm ci && npm run build` has already run in this worktree. If `npm run typecheck` fails on missing build output, run `npm run build` in the app again. Never install or link packages outside the worktree.
- Delta window: the code already implements 2.1.102. This window adds a new module, M65 (built-in brief implementation), and touches M61, M22, M21, M05, M44, M37 and M11. Build M65 new, in the house style, next to its neighbours. In touched modules, change what the window changes and find **every** place that carries the old behaviour: the `codebase` capability list and description, the external-skills local save and its templates (`brief-implementer-template.ts`, `workflow-implementer-template.ts`), the brief's consumers text, the context-type rows, the system-prompt compositions, the skill registry sources, MCP surface mounting, tests and snapshots. Grep for `code-root`, `codebase`, `contextTypes`, `c4s-workflow-implementer`, `c4s-brief-implementer`, `interaction_context`, `<tooling>`, `chat_thread`, `markBriefImplemented`.
- Patterns to follow (read them before you write a new piece):
  - project type and capabilities (M57/M61): `src/server/project-types/{registry,entries,capabilities,module-requirements,project-type-settings-fields}.ts` (+ `codebase-type.test.ts`, `capabilities.test.ts`), the code root: `src/server/code-root/`;
  - settings (M26, L17): `src/server/settings/field-registry.ts`, `inactive-config-keys.ts`, `src/server/config.ts`; UI cards in `src/client/components/settings/` (`registry.ts`, `cards/`);
  - DB (L1): migrations under `src/server/db/migrations/` (latest `064_chat_thread_context_type_no_default.sql`; the next one is `065_…`), the chat thread store `src/server/services/chat.ts`, `chat-context.ts`;
  - MCP (M64 tools): `src/server/mcp/plan-tools.ts`, `brief-tools.ts`, `code-tools.ts`, `surface.ts`, `mcp-config.ts`, `http-mount.ts` (+ tests);
  - context types and prompt (M44, M48): `src/server/services/context-types/row.ts` and `rows/*.ts` (`code-reader.ts` is the nearest neighbour), `src/server/services/system-prompt/compositions/*.ts`, `blocks/`, `interaction-rules.ts`;
  - skills registry (M37): `src/server/workspace/project-skills.ts`, `src/server/services/artifact-registry.ts`; external skills (M22): `src/server/external-skills/`;
  - agent runtime (M05): `src/core/agent/run-agent.ts`, `src/server/routes/agent-turn.ts`, `src/server/services/transagent-dispatcher.ts`; runs: `src/server/runs/`;
  - briefs (M21): `src/core/briefs/read-brief.ts`, `src/core/agent/mark-brief-implemented.ts`, `src/server/services/brief.ts`, `src/server/operations/core-operations.ts` (+ `catalog.test.ts`), `create-patch` in `src/bin/c4s/commands/create-patch.ts`;
  - API (L4): routers under `src/server/routes/` (e.g. `artifacts.ts` + `artifacts.test.ts`), mounted in `src/server/index.ts`;
  - CLI (L14, M11): `src/bin/c4s/registry.ts`, `src/bin/c4s/commands/*.ts` (e.g. `mark-brief-implemented.ts`, `list-briefs.ts`, with tests like `brief-patch-commands.test.ts`);
  - UI (L5): `src/client/components/BriefsList.tsx`, `BriefDetail.tsx` (+ `*.render.test.ts`), `src/client/router.tsx`, `src/client/components/PlanPage.tsx` (+ `PlanPage.render.test.ts`).

### Conventions

| label | key | offset | anchor |
|---|---|---|---|
| L1 (DB) — implementor M41 | `pages/layers/L1-db.md` | 3 | `l1schema` |
| L3 (Spec Operations) — implementor M43 | `pages/layers/L3-spec-operations.md` | 2 | `l3slice0` |
| L4 (API) — implementor M49 | `pages/layers/L4-api.md` | 2 | `pondhd6o` |
| L5 (UI) — implementor M50 | `pages/layers/L5-ui.md` | 2 | `tehej2wz` |
| L14 (CLI Commands) — implementor M11 | `pages/layers/L14-cli-commands.md` | 1 | `flt0hm9r` |
| L15 (Context Types) — implementor M44 | `pages/layers/L15-context-types.md` | 2 | `6jkqb2h4` |
| L16 (System Prompt Contribution) — implementor M48 | `pages/layers/L16-system-prompt-contribution.md` | 2 | `6g3aicw4` |
| L17 (Project Settings) — implementor M26 | `pages/layers/L17-project-settings.md` | 2 | `ata1r5sz` |
| L19 (Project Type Capabilities) — implementor M57 | `pages/layers/L19-project-type-capabilities.md` | 2 | `5r0h4h6i` |
| L20 (Project Type) — implementor M57 | `pages/layers/L20-project-type.md` | 2 | `0ws3sjd4` |
| System goal for the system verifier (no user-jobs table at 2.1.103) | `pages/modules/m65-brief-implementation.md` | 1 | `g9lvs7pk` |

### Entity types

| type | role | checks | observedIn | inCode | verify | links | inactive |
|---|---|---|---|---|---|---|---|
| ac | criteria | verifies | per-criterion | — | — | verifies | status = deprecated |
| module-dependency | context | — | — | — | — | — | — |
| database-table | built | — | — | the table's DDL in a new migration under src/server/db/migrations (for `chat-thread`: the implementation-role pin column) and its reads/writes in the thread store (src/server/services / db layer that owns chat threads) | an `[entity:<slug>]` test next to the store asserting the table's columns (incl. the new one) and that the store writes and reads it | — | — |
| mcp-tool | built | — | — | a tool definition in the new src/server/mcp/implementation-tools.ts (pattern: plan-tools.ts / brief-tools.ts): name, description, params and annotation hints verbatim from the record, and the result it returns | an `[entity:<slug>]` test in src/server/mcp/implementation-tools.test.ts asserting name, description, input schema params, hints and the result shape | — | — |
| endpoint | built | — | — | an Express route in the new router src/server/routes/implementations.ts mounted at /api/implementations: method + path as in the record, request/response bodies, error codes | an `[entity:<slug>]` supertest in src/server/routes/implementations.test.ts hitting method + path and asserting the success status and the response shape (and the refusal codes the record lists) | linkedDtos | — |
| ui-view | built | — | — | a React screen under src/client/ (implementations list and implementation page, routed like the other artifact screens) rendering the view's elements and states | a render test src/client/**/<View>.render.test.tsx (pattern PlanPage.render.test.ts) asserting the view's elements and each of its `states` | — | — |
| cli-command | built | — | — | a leaf command of the `c4s` binary: src/bin/c4s/commands/<name>.ts plus its entry in src/bin/c4s/registry.ts — argv flags, input source, output shape and CLI-only error codes as in the record | an `[entity:<slug>]` test in src/bin/c4s/commands/<name>.test.ts asserting the flags it accepts/refuses, the HTTP request it makes and the output/exit code | — | — |
| code-snippet | built | — | — | the canonical form the snippet shows, produced by code: the implementation-file schema + serializer/parser (plik-implementacji-briefu), the `codebase` project type description text (opis-typu-codebase-do-promptu), the prompt template blocks of the `brief_implementation` context type (szablon-*) | an `[entity:<slug>]` test next to the producing code asserting the produced text/structure matches the snippet (fields, order, literal template lines) | — | — |
| spreadsheet | per-entity | — | — | — | — | — | — |

### Entity parts

| slug | role | items | key | inCode | verify |
|---|---|---|---|---|---|
| moduly-feature | context | row M65 (column `#` = M65) | # | — | — |

`moduly-feature` is context. Nothing in this repo is built or verified for it, so the implementer of `implementation-ui` leaves it alone.

For `ac` with `observedIn: per-criterion`, every criterion of this window is unit-level, and none needs the running app. Test server behaviour with vitest or supertest: the implementation file, the loop's state machine, its commits and trailers, waiting and decisions, resume and drift detection, the router, and the CLI command. Use real temp directories and git repositories where a criterion needs them, as the existing version and shadow tests do. Stub the role turns (the runtime's "open thread and run turn" function) with a fake that submits results, and never call a real model. Test UI criteria with render tests. Test names carry `[ac:<slug>]` for criteria and `[entity:<slug>]` for built entities.

There are no user jobs in this build. The system goal is M65 section 1 (`g9lvs7pk`) at 2.1.103.
