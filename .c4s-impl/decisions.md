# Decisions

## setup — entity types
- `ac` criteria, `spec-operation` built, `module-dependency` context: reused from 2-1-100-to-2-1-101 (the catalog payload versions are unchanged: 3, 2, 1).
- `database-table` (v3), `endpoint` (v3), `mcp-tool` (v1) and `ui-view` (v4) are `built`. They reuse the classification of earlier loops, and inCode/verify are re-pointed at this window's code: the `file_version` migrations and store, `routes/artifacts.ts`, `mcp/{plan,brief,patch}-tools.ts`, and the plan/brief/patch screens.

## setup — entity parts
- No `per-entity` type is read by the recipes, so `entityParts` is empty.

## setup — user jobs
- `pages/SKILL.md` section 12 at 2.1.102 holds the module registry, not a table of user jobs. No unit owns a job, and the system verifier runs the full suite only. This follows the precedent of the earlier loops.

## setup — gates
- `build.gates = []`: the user's standing choice is to run to the end and to fix non-blocking review findings without asking. The always-on stops still apply.

## setup — tests
- Tests never run locally. Unit verifiers verify statically: `npm run typecheck`, `npm run typecheck:test` read as a diff, and the test bodies read. The full `npm test` + `npm run test:e2e` runs once, through env-runner, at system verification.
- loop start: baseline suite not run locally (user's standing rule: tests only through env-runner at system verification); the system verifier compares red tests against the 2.1.101 baseline.

## u1-version-axis — build
- The axis subfield `nagłówek w osi wersji` lives on the markdown entry's change contract (`HeaderContract.inVersionAxis`, omitted = yes), as L13 `l13slice0` places it; `plans`/`briefs`/`patches` set it `false`, `pages` has no header contract and stays on the whole-file axis.
- `FileVersionService` takes a 4th constructor argument, a `(rootId, relPath) → FileMapEntry` resolver; the project context passes `RootRegistry.fileMapEntry`. A bare service (tests) resolves in the code-source registry, an unknown id as kind `pages`.
- `recordVersion` now never returns `null`: a write with no difference on the axis returns the axis's last row (its `version` is the last version number). An `update` landing on a path with no row, or right after a `delete` row, is recorded as `create` (M17 `fpcgjowg`); the existing resurrection test in tests/integration/versioning/no-op-write-dedup.test.ts was changed from `update` to `create` accordingly.
- The snapshot of a file with an unclosed frontmatter block carries `frontmatter: {}` instead of throwing in gray-matter (M17 `zoa27k9r`: such a file is all body); before, the capture failed and recorded nothing.
- Tests that assert a version row for a header-only artifact write (mark applied/implemented, plan flag) belong to u2/u3/u4 and are left to those units.
