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
