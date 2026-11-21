# Decisions

## setup — entity parts
- No `per-entity` type is read by the recipes (`ac`, `code-snippet`, `module-dependency`), so `entityParts` is empty.

## setup — user jobs
- `pages/SKILL.md` sections 12–13 at 2.1.96 hold the module registry (`moduly-feature`), not a table of user jobs: no unit owns a job, the system verifier runs the full suite only.

## setup — gates
- `build.gates = []`: the user's standing choice to run the loop to the end without stopping at a wave. The always-on stops (red baseline, stuck, blocked, waiting) still apply.

## setup — tests
- Tests never run locally: unit verifiers verify statically (read the test bodies, `npm run typecheck`); the full `npm test` + `npm run test:e2e` runs once, through env-runner, at system verification.

## loop — baseline
- `baselineGreen = true` without a new suite run: the app code at the branch base (69991071f) is identical to 13044df96 (`src/`, `plugins/`, `tests/` unchanged), whose full `npm test` + `npm run test:e2e` were green in env-runner at the 2.1.93→2.1.95 system verification (PR #62). Since then only spec commits landed.

## u4-codebase-without-writing-style — p1-m01-m15
- The behaviour was already in code since 2.1.89 (M15 `ponc12lm` → `requires: pages` on the `writingStyle` field and element; `mounted('M15')` gates the start check in `buildProjectContext` and `turnMounts('M15')` the style slot in `runAgentTurn`; `writeConfig` copies inactive keys back from the file). It was proven only on a synthetic no-`pages` type; this portion adds the criteria tests on the real Codebase type (`CODEBASE_PROJECT_TYPE`, capabilities `['code-root']`) — no production code changed.
- `m01-requires-m26` is a context entity (module-dependency): read, not built.
