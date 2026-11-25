# Decisions

## setup — entity types
- `dto`, `endpoint`, `spec-operation` are `built`, the same as in the previous loops. A DTO is the route's or tool's request/response type. An endpoint is an Express route in `src/server/routes/shadow-*.ts`. A spec operation is a row of the catalog in `src/server/operations/core-operations.ts`.
- `mcp-tool` is `built`: the tool definition in `src/server/mcp/<server>-tools.ts`, proven by an `[entity:<slug>]` test in the sibling test file.
- `code-snippet` is `built`. Here both snippets (`szablon-interaction-context-brief-implementation`, `szablon-tooling-implementation-tools`) are prompt templates, kept verbatim in code.
- `module-dependency` is `context`.

## setup — entity parts
- No recipe reads a `per-entity` type, so `entityParts` is empty.

## setup — user jobs
- `pages/SKILL.md` section 13 (`oq23nb0j`) at 2.1.106 embeds the module registry (`moduly-feature`), not a table of user jobs. The brief says so too ("osobnej kolumny zadań użytkownika nie ma"). No unit owns a job, and the system verifier runs only the full suite.

## setup — gates
- `build.gates = []`: the user's choice at this setup ("wykonaj wszystko do końca bez pytania"). The always-on stops still apply.

## setup — tests
- Tests never run locally, confirmed at this setup. Unit verifiers verify statically: they read the test bodies, run `npm run typecheck`, and read `npm run typecheck:test` as a diff. The full `npm test` + `npm run test:e2e` runs once, through env-runner, at system verification.
- Baseline (startMode resume): locally only `npm run typecheck` (green = baseline). The `npm run typecheck:test` error count is recorded as the pre-existing noise.

## setup — briefs
- After this brief is marked implemented, `2-1-103-to-2-1-105.md` is marked implemented too, because window 2.1.103→2.1.106 covers it (the user's decision at setup).
- Baseline at c738ccb24: `npm run typecheck` green; `npm run typecheck:test` 446 pre-existing `error TS` lines.

## u2-run-write-scope — implementer
- `plan-execution` goes 7 → 9 directly, as M63 `qmdm7jz1` at 2.1.106 states; no v8 existed in code.
- `get_run` passes `planProposals` of the handoff (`c4s-runner` dto `run-handoff`) item by item in the DTO's shape; an empty list is left out (the DTO: same as no field), a malformed item is dropped. Read from both the host answer and the Run record.
- The turn's instruction (plan form) names "ask" without backticks: the definition's command sits inside a backtick span, and existing tests read it as `split('`')[1]`.
