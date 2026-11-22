# Decisions

## setup — entity types
- `dto`, `endpoint`, `spec-operation` are `built`: the DTO is the shadow-conflict route's response type, the endpoint an Express route in `src/server/routes/shadow-conflict.ts`, the spec operation a row of the catalog in `src/server/operations/core-operations.ts`; each is proven by an `[entity:<slug>]` test following the existing shadow-diff tests. `module-dependency` is context. `ac` is criteria, per-criterion, all unit-level. Same plan as the previous window (types at the same payloadVersion).

## setup — entity parts
- No `per-entity` type is read by the recipes, so `entityParts` is empty.

## setup — user jobs
- The spec at 2.1.98 has no user-jobs table (the brief says so; `pages/SKILL.md` section 12 is the module table): no unit owns a job, the system verifier runs the full suite only.

## setup — no questions asked
- The user asked to run everything to the end without questions, per the recommendations. All `ask` rows of `defaults.md` were taken from the user's standing choices of the previous brief (2-1-96-to-2-1-97): tests never local (static verification + `npm run typecheck` / `typecheck:test` as a diff; full `npm test` + `npm run test:e2e` once through env-runner at system verification), `app: none`, waiting recipient = the user in this session.
- `build.gates = []`: run to the end without wave stops; non-blocking review findings are fixed (by the implementer or, when trivial, by the orchestrator) as part of the unit. The always-on stops (red baseline, stuck, blocked, waiting) still apply.
- Red baseline: tests do not run locally, so the baseline check is `npm run typecheck` green on 01e4e81bd (the commit PR #64 left on main, whose full suite was green in env-runner: 8988/8988).

## u1-trial-merge-conflict-files/p1 — build
- `GitMergeTreeResult.conflicts` and `GitMergeIntoIndexResult.conflicts` carry `files: GitConflictFile[]` (`{ path, kind, versions }`, `src/shared/git.ts`); the bare `paths` is gone from both. The trial merge runs `merge-tree --write-tree -z` without `--name-only`/`--no-messages` and is parsed by `parseMergeTreeConflicts` (exported from `src/server/services/git.ts`); the real merge's files come from `ls-files -u` (`unmergedIndexFiles`).
- `showFile(sha, absPath?)`: no path → `git cat-file blob <sha>` (a non-blob or unknown SHA → `null`).
- `ACCEPT_CONFLICTS.details` is the files array (both from the trial and the real merge).
- Seams left for other units / outside this window: `GET /api/shadow-diff`'s `conflicts` and `git sync`'s `diverged.paths` stay lists of paths — they map `files` to `path` (their DTOs are not changed by u1's recipe).

## orchestrator — u1 non-blocking review finding
- rev-0001 (showFile by SHA accepts any revision expression) was a one-line fix, made by the orchestrator before the unit commit per the user's standing instruction to fix findings and run to the end: the path-less branch returns `null` unless the value is a bare object id (`OBJECT_ID`). typecheck green after the fix.

## u2-shadow-conflict-preview-api/p1-l3-l19 — build
- `computeShadowConflict` (`src/server/services/release-shadow-conflict.ts`) reuses the comparison's `requireShadowRef` / `gitUnavailable`; refusal order: `VALIDATION` (ref, then path) → `GIT_UNAVAILABLE` → `SHADOW_NOT_FOUND` → trial merge → `SHADOW_CONFLICT_NOT_FOUND` (clean, `unsupported`, or path not among `files`) — all before any blob is read. A trial merge `error` on a supported git is a 500, as in the comparison (dev-4601).
- The split: line matchings base↔ours and base↔theirs (`diff`'s `diffArrays`), a three-way walk; a region is a hunk only when both sides changed it and differently. add/add (no `versions.base`): the regions where ours and theirs differ, `base: []`, `start.base: null`. No region for `kind: 'content'` → one hunk spanning the three whole versions (`3k0yvmrn`). Context per dev-0907.
- `entity`: set D is the registry roots of kind `entities` (from `resolveShadowDiffScope().registryRoots`, by kind), the layout is M29's `EntityStore.parseRelPath` (so `tags.json` and unknown types carry none); gated by `hasEntities` (L19 `heqel0ut`). Read for every kind, not only `content`.
- `ShadowConflictResponse` / `ShadowConflictHunk` live in `src/shared/entities.ts` next to `ShadowDiffResponse` (the client of u3 needs them); `kind` reuses `GitConflictKind`.
- The client side of "master moved between the list and the expansion" is u3's (Not yet); the server half (computed on current SHAs, carries them, a path that left the conflicts gets `SHADOW_CONFLICT_NOT_FOUND`) is built here.

## u3-shadow-conflict-preview-ui/p1-l5-l5 — build
- Each conflict list entry is `ShadowConflictEntry` (`src/client/components/release/ShadowConflictEntry.tsx`): a toggle button (the path; `<type>/<slug>` once loaded, ASSUMPTION:dev-9801) and, expanded, the preview — spinner (`role=status`), error message (`role=alert`) in place of the hunks, a kind label for a hunk-less conflict (`modify/delete`, `rename`, `binary file`, `other`), or the hunks in three columns master (`ours`) / base / shadow (`theirs`), each with `@ line N` (none for a `null` base start) and `contextBefore`/`contextAfter`, colored with the line-diff tokens of the Compare tab (`--c-red-soft` master, `--c-green-soft` shadow).
- Lazy: the query is enabled from the first expansion on (collapsing keeps the cache) and only for a path of the current comparison's `conflicts` (`useShadowConflict` in `src/client/hooks/useReleases.ts`).
- Key `['shadow-conflict', ref, path, tipSha, headSha]` (`shadowConflictKey`, `src/client/lib/release-diff-invalidation.ts`), SHAs from the current `ShadowDiffResponse`. No WS mapping of its own: `git:status-changed` invalidates `['shadow-diff']` only; new SHAs re-key the expanded entry; a path gone from `conflicts` is no longer rendered (completes u2's edge case "master moved").
- `useAcceptShadow` success and every `useRejectShadow` 200 call `qc.removeQueries({ queryKey: ['shadow-conflict'] })`.

## orchestrator — u3 non-blocking review finding
- rev-0001 (no retry of a failed conflict preview) fixed by the orchestrator before the unit commit, per the user's standing instruction: expanding the entry again while its query is in error calls `refetch()`. This adds no observable behaviour the spec forbids (the spec is silent on retry); render test added. typecheck green.
