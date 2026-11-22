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
