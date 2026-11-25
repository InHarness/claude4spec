# Decisions

## setup — entity types
- `ac` criteria (v3), `module-dependency` context (v1): reused from 2-1-101-to-2-1-102. The catalog payload versions are unchanged.
- `database-table` (v3), `endpoint` (v3), `mcp-tool` (v1) and `ui-view` (v4) are `built`, reused. Their inCode/verify are re-pointed at this window: the `chat-thread` pin column, the new `routes/implementations.ts`, the new `mcp/implementation-tools.ts`, and the new implementations screens.
- `cli-command` (v1, new in these loops) is `built`. A record is the `cli` channel contract of one leaf `c4s` command, and its counterpart is `src/bin/c4s/commands/<name>.ts` plus a registry entry.
- `code-snippet` (v1, new in these loops) is `built`. Each snippet is the canonical form of something the code produces: the implementation file, the `codebase` prompt description, and the prompt template blocks. Its test asserts that the produced form matches.

## setup — entity parts
- `moduly-feature` (spreadsheet, `per-entity`): one `context` part, row M65. It is the specification's own module index, and nothing in the code repo mirrors it.

## setup — user jobs
- At 2.1.103 the specification has no user-jobs table. The brief names `pages/modules/m65-brief-implementation.md` section 1 (`g9lvs7pk`) as the system goal, so no unit owns a job. The system verifier checks the goal and runs the full suite.

## setup — gates
- `build.gates = []`: the user's standing choice is to run to the end and to fix non-blocking review findings without asking. The always-on stops still apply.

## setup — tests
- Tests never run locally. Unit verifiers verify statically: they run `npm run typecheck`, read `npm run typecheck:test` as a diff against the base, and read the test bodies. The full `npm test` + `npm run test:e2e` runs once, through env-runner, at system verification.

## setup — isolation
- The worktree is at the monorepo root, `.worktrees/2-1-102-to-2-1-103`, branch `impl/2-1-102-to-2-1-103` from local main `73cd7be37`, and `.c4s-impl/` is in the app directory. This matches the earlier loops.

## loop — baseline
- `startMode: resume` would run the full suite before the first unit, but tests never run locally (the user's standing rule). As in 2-1-101-to-2-1-102, there is no local baseline. The baseline is the env-runner result of the previous window (2.1.102, PR #69: unit green apart from known env flakes, e2e no new red). The system verification compares against it ("no new red vs 2.1.102").

## implementation-data — build
- `implementation.maxRounds` is an integer key. The field registry's closed `FieldType` set gets `'integer'`, checked with `Number.isInteger`, and the 1..10 range is the field rule. This is the only change to the M26 runtime.
- The role-thread pin is read through `ChatService.getImplementationPin(threadId)`, next to `isConsultationThread`. It is not a field of the `ChatThread` DTO, because the DTO record does not list it. `createThread` keeps the L1 invariant `context_type = 'brief_implementation' ⇔ pin` with the string constant from `src/shared/implementations.ts`. The value's registry row comes with role-context. A continuation row copies the pin with `context_type`.
- `code-write` is declared (owner M65, depends on `code-root`) and carried by the Codebase type, and `MODULE_REQUIREMENTS.M65 = ['code-write']`. Nothing is mounted on it yet: the context-type value, `implementation-tools`, the routes, the CLI, the views and the card are deferred to their units.
- Review round 1 (implementation-data): rev-0001 — `normalizeImplementationConfig` falls back to the default `maxRounds` when the file holds an integer outside 1..10 (`readConfig` still accepts the file, as for other field rules). rev-0002 — `implementationAbsPath` / `implementationRelPath` refuse an id outside `^[A-Za-z0-9._-]+$` or containing `..` with `ImplementationIdError` (`IMPLEMENTATION_ID_INVALID`); reads and writes go through it. rev-0003 — `DURABLE_UNIT_STATUSES` is dropped, not used: `durableLayer` keeps only `committed` units as they are and resets `pending` ones too (round, findings, portions), so a "keep every durable status" check would change its behaviour.
