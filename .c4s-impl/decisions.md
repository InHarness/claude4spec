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
