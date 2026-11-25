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

## u2-artifact-header-write — build
- The header splice is `spliceFrontmatter(content, data)` in src/server/services/file-serializer.ts, next to `fileBodyOf`: it replaces the lines up to the block's closer and copies the rest of the file byte for byte (final newline or its absence, CRLF, BOM). Header lines take the replaced block's line ending. Every header-only write of the family goes through it: `BriefService.updateFrontmatter`, `PatchService.writeApplied` (REST frontmatter and `markApplied`), and `PlanService.updateFrontmatter` (REST frontmatter and `setAppliedByThread`).
- The plan-only exception is removed. `PlanService.updateFrontmatter` now writes through `persistRaw`, so it calls `recordVersion` like brief and patch. On the content axis from u1 that call adds no row for a header-only change, and `plan:updated` carries the version that call returns.
- The artifact family has no restore route (FileVersionHistory has no restore button). `ac-artefakt-odtworzony-z-historii-wersji` is tested as a version's bytes, read from `GET …/versions/:version`, written back through the editor save.
- Tests my change breaks that I updated in scope: the `[entity:patch-api-artifacts-kind-path-frontmatter]` test now asserts no row and an identical body for every kind. In the `[section:m23mcp01]` race test, the `mark_patch_applied` row is gone from the expected history.
- Tests left to their own units: `[ac:ac-ustawienie-implemented-true-przez-c4s]` in artifacts.test.ts still expects an `update` row, but it is a deprecated criterion that u4 retires. `[entity:katalog-operacji-m21#mark_brief_implemented]` in src/server/mcp/brief-tools.test.ts (~l.1684, `before + 1`) belongs to u4 (mark operations).

## u2-artifact-header-write — build, round 2
- The route test for `c4s mark-brief-implemented` in artifacts.test.ts no longer carries `[ac:ac-ustawienie-implemented-true-przez-c4s]`, because that criterion is deprecated at 2.1.102. Its version-axis check is inverted: after the flip the history is only the seeding `create`. The file, event and badge checks stay.
- `[entity:mark-brief-implemented]` in brief-tools.test.ts now expects `before` versions after `updateFrontmatter({implemented:true})` and after the repeat, not `before + 1`.
- I grepped the other tests for a version row after a header-only write (patch-tools `mark_patch_applied`, file-version-root-markers, plans `updateFrontmatter` title, api/plans `applied` toggle, PlanPage render). They already match the content axis: either the version count does not change, or it is a first write on a path with no row, which records `create` (u1).

## u5-shadow-accept — build
- The acceptance code needs no behaviour change. Step 6 already runs the in-band chain of every merged path on all registry mounts (`project-context.ts` `setAcceptShadowRuntime`: `runChain`/`pageKeys` over `headChangeMounts`). The `plans`, `briefs` and `patches` kinds select `m17-capture`, so artifacts take the same path chain as pages. Their version is written by `FileVersionService.recordVersion`, which compares on the kind's axis since u1. A header-only shadow change therefore adds no row. The rollback's clean-up keys artifacts through the same `pageKeys`. I changed only the doc comments in `release-accept-shadow.ts`.
- The test harness in `src/server/routes/shadow-accept.test.ts` now has an `artifactChain` switch, off by default so the older scenarios keep their version log. When on, the stand-in chain drives the real `FileVersionCapture` for the artifact roots too (ids = kinds), and `pageKeys` returns their keys. This mirrors the project context's chain. The `[ac:ac-przyjecie-cienia-ktory-w-pliku-artefa]` test turns it on. It checks plans, briefs and patches with a header-only change, plus a control plan whose body changes (one `agent` row). The control shows the chain really ran over the artifact paths.
- `m56-requires-m17` (module-dependency) is context: nothing to build.

## u3-plans — build
- No behaviour change in PlanService was needed: since u1/u2 `persistRaw` → `recordVersion` compares on the content axis and returns the last row on a no-diff write, so `update_plan`, the editor Save and `updateFrontmatter` (mark_plan_applied, the header toggle) add at most one row, and `version` (tool result and `plan:updated`) is `currentVersionFor` = the last version. I changed only the doc comments ("at most one row per call").
- `update_plan`'s description: the thread mount now carries the 2.1.102 record text ("One `changeSummary` per call."); the explicit mount keeps its own record's unchanged text (dev-1021, non-blocking). The shared constant became `updatePlanDescription(versionClause)`.
- Deprecated `ac-update-plan-content-zapisuje-podana-t`: no test carried its slug or asserted a new row for a repeated identical content write. Its inverse is `[ac:ac-powtorzenie-tego-samego-zapisu-calej]`, and the `[entity:plan-tools-update-plan]` test now also asserts that the same body again returns the last version and adds no row.
- PlanPage: the code needs no change (the badge reads the newest file_version row). The render test's fake server now adds a version only when a PUT changes the body, mirroring the content axis. A new `[entity:plan-page]` test checks that a Save changing the content moves `Plan v{N}` and that the `applied` toggle does not.
- `m10-requires-m36` (module-dependency) is context. The removed `m10appl1` M10 rule needs no counterpart removal: since u2 there is no plan-only branch left, and the rule now lives in M36.

## u4-briefs-patches — build
- Catalog: both mark rows drop `db` from `sideEffects` (`file`, `ui-notify`), as their 2.1.102 records' `efekty` say. `mark_patch_applied`'s `rest` was already `direct` in code (no `update_artifact_frontmatter` via existed). The catalog test now asserts `rest: direct` and no `via` in any channel. The record copies in tests/helpers/spec-operation-records.ts lost `db` as well, and so did the `[entity:…]` tests in catalog/brief-tools/patch-tools.
- Behaviour needed no change: since u1/u2 the header-only writes (`BriefService.updateFrontmatter`, `PatchService.writeApplied`) still call `recordVersion`, but on the content axis that call adds no row. A first write on a path with no row at all still records its `create` (u1, M17 `fpcgjowg`). So the "does not add an entry" tests seed a history row first. The old patch-tools test that said "records a version" was retitled for that first-write case.
- `c4s mark-brief-implemented` is tested end to end in src/server/routes/artifacts.test.ts: the command's library (`markBriefImplemented`) runs against a real workspace registry (C4S_HOME), and a fetch shim routes it to the real artifacts router. The badge criterion asserts the list row as the client maps it (`toBriefListItemView(...).implemented`), because that value is what `ImplementedBadge` renders on /briefs.
- Deprecated `ac-wersjonowanie-briefu-reuse-uje-tabele`: its test in briefs-patches-roots.test.ts was removed and replaced by the disk criterion and the agent criterion (both through the real `m17-capture` / `update_brief`). The disk criterion also has a control: a header-only disk edit adds no row. The UI criterion is tested through PUT …/content in artifacts.test.ts. Deprecated `ac-ustawienie-implemented-true-przez-c4s`: u2 already removed its tag and inverted it; no test asserts it.
- `<current_brief>` no longer carries `implemented` (ASSUMPTION:dev-1022). The criterion `ac-prompt-watku-context-type-brief-nie-z` and the unit goal take precedence over the unchanged template `szablon-current-brief` and M21 `s0i0ew6u`. The golden snapshot (9 lines) and the `ac-snapshot-artefaktu-w-prompcie-niesie` expectation were updated by hand. Tests are not run locally.
- patch-page: the view has had a "Historia wersji" panel since before this window, but PatchDetail had no History tab (old ASSUMPTION:dev-0004, "no version endpoint", which is stale: the generic `/versions` route serves patches). The window changes exactly that panel, so it is now built: a History tab with the shared `FileVersionHistory`, plus a versions invalidation on body save, as on briefs.
- The ui-view criterion that history shows only content changes is tested in a new render test, src/client/components/ArtifactDetail.history.render.test.ts. It renders the real `FileVersionHistory` against the real router, with fetch bridged through supertest. The flag flip goes through the popover's client call (`briefsApi`/`patchesApi.updateFrontmatter`). Restoring from history has no UI (the panel is read-only). The test checks that the entry of the last content change keeps the flag as it was at that write. u2's route test covers the restore itself.

## system verification — round 1 (env-runner impl-2-1-102-suite, 00:37)
- e2e: the same 6 red files as the 2.1.101 baseline; nothing new, nothing fixed.
- unit: 7 red in 3 files. Fixed by the orchestrator (test bugs, the code is right):
  - `src/server/routes/artifacts.test.ts` (u2): `${kind}s` built 'patchs' and not 'patches', so systemRootId found nothing; the kind is now mapped explicitly (5 tests);
  - `src/server/fs/multi-file-operation.test.ts:142` (u1): the restore of b.md after its `delete` row is now `create` (M17 fpcgjowg); the expectation is updated;
  - `src/server/services/page-write.test.ts:3275`: a flake, green 3/3 in isolation; not touched.

## System verification round 2 (a066257d8) — verdict: all covered
- unit: 9132/9142; 10 red, none in code touched by this brief:
  - 9× EACCES writing `.resolve-probe-*.mts` / `.runtime-probe-*.mts` into the app root (base-entry-resolver, plugin-runtime-resolver.subprocess): the round-2 copy ran `tar -x` as root and only chowned `src/` and `.c4s-impl/`, so the app root became unwritable for uid 1000. This is an env artifact; the same files were green in round 1.
  - chat.live-join: flake, 3/3 green in isolation.
- artifacts.test.ts 80/80 and multi-file-operation.test.ts 5/5, each green 3× in isolation (the round-1 fixes hold).
- e2e: unchanged from round 1 (same 6 red files as the 2.1.101 baseline).
