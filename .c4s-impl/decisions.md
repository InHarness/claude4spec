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

## u3-accept-entry-plan-flag — implementer
- Set B (M56 `n8q4uesw`) drops the roots of kind `plans` inside `acceptanceFlags`, by `kind` only. The entry plan's file is the one exempted path (`entryPlanFlagPaths`), on top of the record-directory exemptions.
- The entry plan of the chain (`chainEntryPlan`) walks the `parentRunId` links read in the shadow tip, as `exemptRecordDirs` does. It does not require the ancestor's record directory to be exempted. An ancestor's plan follows the same `1kvkuthm` rules as the own one (path without `/`, ends in `.md`, project in the workspace). The answer's `plan` field is unchanged: it is still the own record's plan only.
- "Current project" is a new `ShadowDiffScope.projectId`, wired by `ReleaseService.setProjectId(projectId)` in project-context. When it is unwired (`null`), nothing is exempted.
- The header is the leading `---` block, parsed as YAML (gray-matter) and compared with `isDeepStrictEqual`, so key order and quoting do not matter. The body is everything after the closing fence, compared as a string, byte for byte.
- Existing tests changed because plans roots are now outside B. In 2.1.52, `-2` and `ac-nowy-plik-niesledzony-w-korzeniu-plan` had shadows that changed a plan file only by accident; those shadows now touch no plan file. In 2.1.102, the artifact test drops the plans row (a plain shadow changing a plan is now refused) and uses a brief as the body-change control. The plans header-only case now lives in `[ac:ac-cien-ustawiajacy-applied-true-w-plani-6]`, where the entry plan's flag is set by a Run shadow.

## u4-shadow-file-preview — implementer
- `outsideSpecFiles` is computed by one helper, `shadowContentFlags` (release-shadow-diff.ts). The comparison and the file preview both use it, so the preview refuses with `SHADOW_FILE_NOT_FOUND` against the same list, computed at the read. The preview does not run the trial merge: it needs only merge-base..tip.
- The file's change comes from a new git primitive, `GitService.shadowFileChange`: `git diff --name-status -z -M` for the status and the rename pair, and `git diff --numstat --no-renames` for git's own binary verdict.
- Hunks reuse the conflict preview's two-way split (`twoWayRegions`, now exported) and its context rules: 3 lines, and a gap shorter than 6 lines goes into the previous hunk. Context lines are read off the base side. For `added`, `start.base` is `null`. For `deleted`, `start.theirs` is `null`.
- The project of a path is the deepest workspace project directory that holds it. The directories come from the workspace's project records (`ReleaseService.setWorkspaceProjectDirs`, wired in project-context). The name is the project's config.json name, or its id when the name cannot be read.
- Banner text keeps the existing singular/plural ("1 file" / "2 files"); the spec's "file(s)" is read as notation. The Accept hint for outside-spec files is now "The shadow changes files outside the specification:" followed by one path per line. The existing shadow-accept render test was updated to match.
- The catalog gains record 96 (`shadow-file-diff`) in tests/helpers/spec-operation-records.ts.
- u4 review: rev-0001, rev-0003, rev-0004 were non-blocking, but they were fixed in the verifier reopen round (the user's standing rule: fix findings). rev-0002, a refactor, is left for the human.
