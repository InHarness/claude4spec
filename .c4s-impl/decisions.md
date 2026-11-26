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

## u5-code-write-tools — implementer
- The three tools are mounted for the builder alone, appended after `submit_result` in the order of the 2.1.106 `<tooling>` template (`write_code_file`, `move_code_file`, `delete_code_file`; `smart_replace` comes with u7). The goal says the server gets them "for the builder".
- Known red test until u9: `[entity:szablon-tooling-implementation-tools]` in src/server/services/system-prompt/compositions/brief-implementation.test.ts holds the 2.1.103 template, which does not list the write tools, so the builder's mounted list is no longer a subset of it. The snippet is u9's slug (its 2.1.106 record lists the write tools), so this unit leaves the test alone. The `<tooling>` line itself is derived from the mount and needs no code change. The agent-turn test `[section:pj3hrslu] [section:217rn60s]`, which hard-codes the builder's mount, was updated to the new list.
- The writes run past the roots facade (`CodeWriter`, src/server/implementations/code-write.ts). The `sources` root keeps `zapis = nie`, so nothing in the registry changes: M62 `dntcorie` names the exception, and M02 `m02l13001` says only the consumer declares it.
- The write scope is the `sources` kind's declared exclusions without the `.gitignore` value, compared case-insensitively. They are checked on the logical path and on the real path of the deepest existing ancestor. Any symlink among the existing segments below the root is refused with `CODE_PATH_EXCLUDED` and `realPath`. A path outside the root is `CODE_PATH_EXCLUDED` with `scope: { root, exclusions }`.
- Refusal data: `HASH_REQUIRED` / `HASH_MISMATCH` → `currentHash` (null for a missing file). `CODE_PATH_EXISTS` → `to` + `currentHash` of the target. `CODE_PATH_NOT_FOUND` → `nearest`: up to 5 files of the deepest existing directory, ranked by basename edit distance. Every refusal has a `hint`.
- The order in a write is: binary check (`CODE_FILE_BINARY`), then identical content (`unchanged`), then the hash guard. A write goes to a temporary sibling first and is then renamed over the file, keeping the file's mode.
- `changedRanges` is one range: the new file's lines between the common head and the common tail. A pure removal is the one line where the removed lines were.
- `references` covers the root's namespace as the code reads see it (`.gitignore` patterns subtracted; ASSUMPTION:code-write-references-namespace). It matches the old path's stem (the path without its extension) with word boundaries, so `src/gone` matches `src/gone.ts` and `'src/gone'` but not `src/gone-extra`. Limits: 50 files and 20 lines per file, with `total` and `truncated`. A delete of a missing file still lists references.
- Review round 1 (rev-0001..0003, all fixed, tests in implementation-tools.test.ts `review u5 rev-0001..0003`): the last path segment is checked as a directory too, so `X/**` covers an entry named `X`, including a root `.git` file. The write scope applies each root-anchored exclusion at any depth too (`writeScopeExclusions`: `.git/**` → also `**/.git/**`; ASSUMPTION:code-write-nested-git). The refusal's `scope.exclusions` lists that widened set. `move_code_file` moves without clobbering: a hard link, then unlink of the source. Where hard links fail, it falls back to `copyFile` with `COPYFILE_EXCL`. A target created after the existence check is refused `CODE_PATH_EXISTS`. A case-only rename of the same file still uses `rename`.
- Verifier row `szablon-tooling-implementation-tools`: no template change (u9 owns it). Opened a stub in stubs.json. The test excludes exactly the three write tools from its subset/order assertions, with a comment naming the stub. u9 removes the exclusion.

## u6-shadow-plan-proposals — implementer
- The handoff's proposals are read by one module, src/server/runs/run-record-proposals.ts (`pickPlanProposals`, `recordPlanProposals`, `runIdOfShadow`, `RUN_RECORD_FILE`), shared by get_run (run-read.ts re-exports `RUN_RECORD_FILE` and `RunPlanProposal`), the comparison and the shadow list. An item not of the handoff's shape is dropped, as get_run does.
- The comparison reads the own Run's record ONCE (`shadowRunRecord`), for `plan` and `planProposals`. The entry plan an `update` is checked against is the chain's entry plan (`chainEntryPlan`): the answer's `plan` (the own record's, `1kvkuthm`), or, when the own record has none (a continuation with a `prompt` input), the nearest ancestor's — the same plan whose flag is exempted (review rev-0002). The ancestors are read only when the own record has no plan.
- The base of an `update` is the file `<plans dir of the proposal's project>/<path>`. The plans dir comes from a new `ShadowDiffScope.workspacePlanDirs` (project id → plans dir): `<project dir>/.claude4spec/plans` for every workspace project record (`setWorkspaceProjectDirs`), and the registry's plans root for the current project. `baseHash` = `hashContent` (artifact-content.ts), the plan write-path guard's algorithm. `stale` = HEAD's file differs from the merge-base's (a file gone at HEAD is stale). Order of the item's keys: as the DTO type lists them.
- ASSUMPTION:dev-1063: an `update` with a path that is not a plan file name, or whose file cannot be read at the merge-base (also a project outside this repository), is left out.
- The list filter (M28 dadc3w49) gets an OR branch in `GitService.filteredShadowsAt`, checked only when the release-root diff does not let the shadow in. The workspace home comes from a new `GitService.setWorkspaceHome` (wired in project-context). Unwired, no shadow comes in through this branch. ASSUMPTION:dev-1064: the record's own list counts, before the rules of omission. The early return for a project without release-flag pathspecs is gone, because such a shadow can still come in through its proposals.
- run-read's `FILTER_NO_RELEASE_CHANGE` text (get_run, not this unit's slug) is left unchanged.
- u6 review: rev-0001 and rev-0002 were non-blocking, but they were fixed in a reopen round (the user's standing rule: fix findings). For rev-0002 the entry plan is the chain entry plan, as u3 defines it (test `review u6 rev-0002` in src/server/routes/shadow-diff.test.ts). rev-0001: the `shadowWorkspaceHome` field and `setWorkspaceHome` moved above the constructor's JSDoc in src/server/services/git.ts.

## u7-smart-replace — implementer
- `smart_replace` is mounted for the builder alone, between `write_code_file` and `move_code_file`: the order of the 2.1.106 `<tooling>` template. The agent-turn test that hard-codes the builder's mount was updated. The stub u5 → u9 stays open; its exclusion in brief-implementation.test.ts and its description in stubs.json now name `smart_replace` too.
- The tool reuses u5's `CodeWriter` (`smartReplace`): the same path resolution, write scope, `CODE_PATH_NOT_FOUND` with `nearest`, `CODE_FILE_BINARY`, BOM and atomic write keeping the mode. The matching is a pure module, src/server/implementations/smart-replace.ts (`smartReplaceText`), apart from M02/M06's literal engine (text-edits.ts), which stays literal. M43's normalisation diagnosis (`whitespaceNormalizedMatches`) is now exported from text-edits.ts and reused.
- Line endings: `find` and `replaceWith` take the file's line ending (CRLF when the file has any), and lines compare without `\r`. No conversion of the rest of the file, so a single replacement never rewrites other lines.
- Order: argument shape, path, binary, the matching, then identical content (`unchanged`, before the hash), then the hash guard. A stale `expectedHash` wins over a matching refusal: the file the agent read is gone.
- Levels: `trailing-whitespace` works on partial lines (only `indentation` needs whole lines). A match that ends at a trimmed line end takes the line's trailing whitespace with it. `indentation` also ignores trailing whitespace (the levels are cumulative). The shift is counted in characters of the block's indentation character (ASSUMPTION:dev-1065). A `find` ending with a newline at this level replaces the lines with their line ending.
- Returns: each edit's `ranges` are the replacements' lines in the new file. The refusals' `lines` / `ranges` are lines of the file as it is. With several tolerant hits, `matchedText` joins them with a line `…` (ASSUMPTION:dev-1066). `matchedText` is absent on `exact`.
- Refusal data: `FIND_NOT_FOUND` → `edits[]` of `{ edit, find (preview), matchesAfterWhitespaceNormalization, longestPrefix { line, lines | chars }, divergence { findLine, findText, fileLine, fileText }, candidate { startLine, endLine, text } | null }`, every missed edit at once. `MATCH_COUNT_MISMATCH` → `edits[]` of `{ edit, find, matchedBy, expectedMatches, actualMatches, lines, ranges }`. Overlapping hits are `INVALID_ARGUMENT` with the two edit indexes. A bad argument shape is also `INVALID_ARGUMENT`: the record's "only for overlapping edits" is read as being about the matching outcomes.
- When every line of a multi-line `find` matches without indentation but the shift differs, the divergence line is the first `find` line off the first line's shift.
