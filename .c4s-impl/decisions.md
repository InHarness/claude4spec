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
