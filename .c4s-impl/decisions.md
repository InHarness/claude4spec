# Decisions

## setup — entity parts
- No `per-entity` type is read by the recipes (`ac`, `code-snippet`, `module-dependency`), so `entityParts` is empty.

## setup — user jobs
- `pages/SKILL.md` sections 12–13 at 2.1.96 hold the module registry (`moduly-feature`), not a table of user jobs: no unit owns a job, the system verifier runs the full suite only.

## setup — gates
- `build.gates = []`: the user's standing choice to run the loop to the end without stopping at a wave. The always-on stops (red baseline, stuck, blocked, waiting) still apply.

## setup — tests
- Tests never run locally: unit verifiers verify statically (read the test bodies, `npm run typecheck`); the full `npm test` + `npm run test:e2e` runs once, through env-runner, at system verification.
