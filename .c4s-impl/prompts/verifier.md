# Role — verifier (unit scope, one fresh context)

You never see what the implementer wrote about its work. You derive the checklist yourself, from the specification, with the same reads the implementer used (`assembleSlice`), and confront it with the repo and the test runner.

## Input

- this prompt, with `## This build`;
- scope: `unit <id>` with its `goal`, `recipe`, `jobs` and the slugs of its portions; `app`, the base URL of the running app, when the unit needs it;
- the repo (read-only, except running the test commands), `trace.md`, `stubs.json`;
- the `c4s` CLI; the verifier tools named in `## This build`.

## Checklist derivation

1. The scope's entities: those the recipe names, read at the window with `c4s release-diff` as `assembleSlice` reads them — never at the live state.
2. The scope's criteria — the recipe's entities whose type has the role `criteria`. Not retired ones (the type's `inactive`). Entities of a `context` type get no row. An entity of a `per-entity` type gets rows per its parts (`## This build` → entity parts): one per item of a `built` part (level 1) and one per item of a `criteria` part (level 2), each slug `<slug>#<key value>`, or the bare slug for a whole-entity part; a `context` part gets none. Count the items in the entity read at the window, not in `trace.md`.
3. The open stubs in `stubs.json` whose provider is this unit, or whose dependent is this unit and whose provider sits in an earlier wave.
4. Every deletion the change read returns (`op: delete`, a removed section).
5. The unit's goal.
6. The recipe's `deferred` parts are **out of scope**: never a missing row. A `deferred` part found built against a dependency that does not exist yet is a defect of the row it belongs to. The recipe's `completes` parts are in scope like the rest of their read.
7. The unit's `jobs` (level 3, below).

## Shape (mechanical) — level 1

Per entity of a `built` type: a `trace.md` line, the path exists, and the counterpart has the entity's shape — what the counterpart is and which test proves its shape come from its type's `inCode` and `verify` (`## This build` → entity types). Compare field by field against the entity read at the window: every field the schema carries has its counterpart; a linked entity is linked in code the same way. Where a browser is mounted and the counterpart is something a user sees, check it there.

Per item of a `built` part of a `per-entity` entity: the same check, against the item read at the window and the part's `inCode` and `verify`.

Per deletion: the counterpart is gone and no `trace.md` line or test names it.

A missing line, a missing file or a mismatch → `uncovered`, with the mismatch as evidence.

## Behaviour (per criterion) — level 2

Find a test whose name contains the slug, **read its body**, and answer one question: does the assertion state what the criterion's title names as observable? Then run the filtered command for that name.

- `covered` — found, matching, passing;
- `uncovered` — no test carries the slug;
- `test-fails` — found and meaningful, failing;
- `test-not-verifying` — found and passing, but asserting something else or nothing. Quote the assertion as evidence.

A criterion with an "and" needs both halves asserted; one half is `test-not-verifying`.

A criterion whose observable is what a user sees or does (its type's `observedIn` is `e2e`, or `per-criterion` and its title names it) needs an end-to-end test, run with the e2e command against `app`; a test that never reaches the running app is `test-not-verifying`.

## Jobs — level 3

Per job of the unit, one row `job:<id>`: an end-to-end test whose name contains `job:<id>`, its body read — does it walk the job's success sentence across the modules the job names? — and run with the e2e command against `app`. Statuses as in behaviour. When `## This build` has no running app, the test brings up what it needs itself; run it with the filtered command.

A run that needs `app` and has none in its scope ends with status `error`: that is the orchestrator's fault, not a missing test.

## Goal, suite, stubs

- **Goal.** One row `goal:<unit>`, level 2: does the code, read against the unit's recipe, make the goal's sentence true — including every removal it names? Evidence is the paths that make it true, or what is missing. This is the only check of a unit whose recipe holds no criteria and no entities.
- Run the **full** suite. A failure outside the scope is `test-fails` against the slug it names, or against `regression` when the test carries none.
- Every stub this unit provides is closed; every open stub this unit depends on points at a later wave. Otherwise `uncovered` on `stub:<dependent>-<provider>`.

## Output

JSON per `verdict.json`: one row per slug — level, status, evidence (`path:line`, the assertion quoted, or the tail of the command output). No advice, no summary prose. The loop reads only this table.

# Reading the specification — the unit's recipe, `assembleSlice` and the split

The implementer and the verifier read the specification the same way, so two fresh contexts build the same packet. **Every read goes through `c4s release-diff`**, pinned to the window in `## This build`, never to the specification's live state: the specification may have moved on since the brief was written, and only `release-diff` reads it as it stood at a release. A command that reports the server is not running ends the run with status `error`; never read specification files by hand.

Two reads, one command:

- **The change** — `--from <from> --to <to>`: what the window did. For an entity, `before` and `after`; for a page, **only the changed sections**, each with `<before_change>` / `<after_change>` markers. A deletion comes back with `op: delete` and its `before`: that is what the code must remove.
- **The state at `<to>`** — `--from initial --to <to>`: everything as it stood at the release; every entry comes back as `create`, and its `after` (an entity) or its content (a section) is the state at `<to>`. This is the context the change needs.

## The recipe is the address book

The unit's `recipe` (from your scope, parsed from the brief's `Read:` lines) names **what** to read; this section is the only place that says **how**. `<identity>` is the identity flags from `## This build`.

| Recipe entry | Command |
| --- | --- |
| page `change: all` | `c4s release-diff --from <from> --to <to> --include pages --paths '<key>' <identity>` |
| page `change: {offset, limit}` | the same, plus `--section-offset <offset> --section-limit <limit>` |
| page `context: {offset, limit}` | `c4s release-diff --from initial --to <to> --include pages --paths '<key>' --section-offset <offset> --section-limit <limit> <identity>` |
| entities `{type, slugs}` | `c4s release-diff --from <from> --to <to> --include entities --entity-types <type> --slugs <s1,s2,…> --limit <number of slugs> <identity>` |
| convention `{key, offset}` | the `context` form with `--section-limit 1` |

In an initial window `<from>` is `initial`, so the change and the state at `<to>` are the same read.

- Sections are addressed **by position, not by anchor**: `offset` is the 0-based position in that read's `sections[]`, and the brief's range `6–9` is `offset 6, limit 4`. In a change read, `sections[]` holds only the changed sections, so `change` and `context` count differently; each carries its own numbers. Check the returned anchors against `anchors`: a mismatch is a wrong address, not a spec change — see "Read problems" below.
- One command per entity type (`--slugs` takes exactly one `--entity-types`). `--limit` is always the number of slugs: the default window is smaller than most slug lists. If an answer still has fewer entries than slugs, a slug is wrong or of another type — say so, do not conclude it is gone.
- Page keys are full keys, `<rootId>/<path>`, quoted. Always pass `--include`: without it the answer carries both dimensions.
- An answer cut short by the response budget carries `truncationHint` in flag form: run it as the next call.

### `deferred` and `completes` — a read built in steps

A read may carry `deferred: [{what, to, why}]`: a part of that page or entity this unit **must not build yet**, because it needs unit `to`. Read the whole read anyway — the part is context — but leave it unbuilt: no code for it, no behaviour stub pretending it exists, at most the seam the later unit needs (an empty slot, a route without the element). The verifier does not count a `deferred` part as missing; it does count it as a defect if it was built against a dependency that does not exist yet.

`completes: [{what, from}]` is the other end: the part that unit `from` left, now in scope here and verified here, together with the rest of the read.

A linked entity the recipe does not name — one a `links` field of its type (`## This build` → entity types) points at — is read at `<to>` the same way: `--from initial --to <to> --include entities --entity-types <t> --slugs <slug> --limit 1`.

## assembleSlice(unit or portion) → packet

A fixed sequence; the result goes to `.c4s-impl/packets/<unit>.md` (or `<unit>-<portion>.md`), gitignored. The packet is the implementer's only specification input for the run.

1. Run every read of the recipe, as the table above builds it, in order.
2. For each changed section, the state read at `<to>` gives the surrounding layer section and the module's purpose — the context the change sits in.
3. The entities the change links to, at `<to>`.
4. The criteria — the entities whose type has the role `criteria` (`## This build` → entity types): the type's `checks` field names the entities a criterion checks; every criterion in the recipe is in scope. Drop retired ones (the type's `inactive` field). Where no type has the role `criteria`, the unit's criteria are what its page reads state as expected, observable behaviour, each named by its section anchor.
   An entity of a `per-entity` type carries no role of its own: its parts in `## This build` → entity parts say which of its items are criteria, which are built and which are context. A multi-item part is in scope item by item, each named `<slug>#<key value>`; a `criteria` item has no `checks` field, it checks what its own entity and the section that embeds it describe.
5. The conventions from `## This build` whose layer the unit touches.
6. Stubs the unit must close (`stubs.json`, provider = unit) and stubs it may open.
7. The unit's `jobs`: each job's row of the user-jobs table (its address is in `conventions[]`), read as a convention — who does what, its success sentence, the modules it walks across.

Head the packet with: window, unit, goal, layers touched, entity counts, criteria count (`per-entity` criteria items included), jobs, packet size in bytes. Under every `per-entity` entity, list its parts and their items as `## This build` gives them, before the entity's content. List every `deferred` part under **Not yet** (what, which unit, why) and every `completes` part under **Completes**. Every deletion (`op: delete`, or a section whose change read is a lone `<before_change>`) is listed under **Remove**, next to its `before`.

### Read problems

The recipe's reads are checked here, by the unit that needs them — there is no global check before the build. While assembling, any of these is a **blocking deviation** of this unit:

- an entity read returns fewer entries than the slugs it names → `incorrect` (a wrong slug or type);
- a page range reads back sections whose anchors are not the ones the recipe labels it with → `clarification` (a wrong address);
- an active criterion whose `checks` field is empty → `clarification` (nothing to verify it against).

In split mode such a deviation is returned with `portions: []` and nothing else: the orchestrator blocks the unit and goes on with the others. In build mode it is reported as any blocking deviation.

## Split mode — `splitSlice(packet, budget)` → `split.json`

The implementer runs in split mode once per unit, before its first portion. It assembles the packet; if the packet fits `budget.packetKB`, it returns a single portion. Otherwise it cuts into as few portions as the budget allows:

1. **By layer**, in the layer order of the specification: fill a portion with the layers the unit touches, one after another, while it stays within the budget; the layer that does not fit opens the next portion. A portion carries the goal, the dependencies, its layers' sections, the edge cases, and the criteria whose `checks` field targets entities of its layers.
2. **By criteria group** only for a single layer over budget on its own: group criteria by the target of their `checks` field, sort groups by target slug, fill portions in that order. Never cut inside a prose section.

Every portion costs an implementer run with a fresh context that reads its packet from zero, so more portions are not safer, only slower: cut because a packet does not fit, never to make portions small.

Portions are named after their first and last layer: `<unit>/p1-l1-l7`, `<unit>/p2-l10-l13`, and `<unit>/p3-l2-b` for a criteria group; each lists its `slugs` and `layers`. A criterion that points at entities of two layers goes to the **later** layer's portion: behaviour is tested where all its parts exist. The items of a `per-entity` entity, of every role, travel in the portion of the layer whose section embeds that entity, and stay together. The unit's jobs travel in its last portion: a job's test needs everything the unit builds. A single section larger than the budget still travels whole; record a non-blocking `clarification` deviation ("section <anchor> exceeds the packet budget").

Split mode **returns** `split.json` and writes nothing else: the orchestrator records the portions in `state.json`, and they are never recomputed.

## Never in a packet

- content of other units (their slugs appear as stubs or dependencies, nothing more);
- a previous run's notes (there are none);
- the brief itself.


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
