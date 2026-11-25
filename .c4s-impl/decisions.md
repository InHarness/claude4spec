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

## implementation-tools — build
- The server `implementation-tools` lives in `src/server/mcp/implementation-tools.ts` and is built per role thread from `{ threadId, pin, codeRoot, projectId, sources }`. The mount per role is `IMPLEMENTATION_TOOLS_BY_ROLE` (dev-0003). Nothing mounts it yet. The `brief_implementation` row and the `<tooling>` line come with role-context.
- The module owns no catalog operation (L3, second posture), so the tools are plain `mcpTool`s with no `operationClass` and no catalog rows.
- `get_brief` and the plan validator's existence checks go through M64's reads (`getSpecProjectBrief`, `specProjectReleaseDiff`, wrapped by `specProjectSources`), so they pass the same declared + confirmed gate as the code project's agent (`m65-requires-m64`). Page existence and section sizes come from a `summaryOnly` single-path delta from `initial` to the brief's `toRelease`.
- The one plan validator is `src/server/implementations/plan-validator.ts`. The role schemas and the pending result (L10: key `threadId`, taken once by the loop) are in `src/server/implementations/role-results.ts`. The process store is `PENDING_ROLE_RESULTS`, and the loop will `take(threadId)` from it.
- `get_unit_diff` (`src/server/implementations/unit-diff.ts`) builds a throw-away index (`GIT_INDEX_FILE`) from the unit's `baseSha` and runs `add -A` on the code root, excluding `.claude4spec/implementations`. Then it runs `diff --cached --no-renames`. The repository's index and the working tree are not touched. Paths are relative to the repository root, as the record's `path` parameter says.
- `tests/helpers/write-tool-records.ts`: the record `server` union now includes `implementation-tools`.

## external-skills-code-write — build
- The local save reads the CURRENT project's capabilities (`currentCapabilities` in `SaveExternalSkillsLocallyDeps`, from the router's `capabilities`). With `code-write`, `localSaveSlugs` drops `brief-implementer` and `workflow-implementer` from the source set. The GET list, the ZIP and `c4s install-skills` keep the full set: they are the external harness, and `8tvwx2ry` limits the skip to the local save.
- Every saved `SKILL.md` gets `contextTypes: [chat]` (`LOCAL_SKILL_CONTEXT_TYPES`) in `withRegistryHeader`. The old test of `ac-pakiet-zapisany-zapisem-lokalnym-stoi` (listed for `code_reader`) now contradicts the section. It was replaced by a section test (not listed for `code_reader`, listed for `chat`), and dev-0004 reports the stale AC.
- M21 `xqksf67f` / `dcagtfpe` are prose. The only code that named the brief implementer as a consumer was a comment in `BriefService.assertBriefExists`. It now names the external harness and the built-in process.

- external-skills-code-write (round 2, goal row): the local save in a `code-write` project now skips the implementer slugs instead of refusing them (dev-0005 supersedes dev-0004's assumption). GET /api/external-skills and the "Agent skills" element stay unchanged: M22 `8tvwx2ry` row `Zestaw skilli` keeps all four listed when the source has `briefs`. Only the `Zapis lokalny` row drops the implementers. No UI change, so no new render test.

- external-skills-code-write (review round, rev-0001): not changed in code. The refactor template's wording is specified by M22 at 2.1.103: `8tvwx2ry` row `Path 2` ("`briefPath` dla `c4s-brief-implementer`") and the c4s-refactor section ("podnosi `c4s-brief-implementer`", "hand-off … `c4s-brief-implementer`"). Neutral or `code-write`-conditional wording would diverge from that text, so dev-0006 (`incorrect`, non-blocking) reports the conflict with the `code-write` skip. The marker `ASSUMPTION:refactor-names-brief-implementer` is at the template's Path 2 text.
- external-skills-code-write (review round, rev-0002): the `[section:ix972143]` contextTypes test now arranges its own state. `assignSourceProject()` assigns the source project once per suite and is called by each test that needs it. The test itself saves `spec-reader` + `refactor` before it reads `c4s-refactor/SKILL.md`, so it passes when run alone or in another order.
