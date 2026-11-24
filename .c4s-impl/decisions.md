# Decisions

## setup — entity types
- `ac` criteria, `spec-operation` built (row of `src/server/operations/core-operations.ts` + `human-decision.ts`, proven by `[entity:<slug>]` in `catalog.test.ts`), `module-dependency` context — reused from 2-1-96-to-2-1-97 (catalog payload versions unchanged: 3, 2, 1); confirmed by the user at this setup.

## setup — entity parts
- No `per-entity` type is read by the recipes (`ac`, `spec-operation`, `module-dependency`), so `entityParts` is empty.

## setup — user jobs
- `pages/SKILL.md` sections 12–13 at 2.1.101 hold the module registry (`moduly-feature`), not a table of user jobs: no unit owns a job, the system verifier runs the full suite only.

## setup — gates
- `build.gates = []`: the user's standing choice (confirmed again at this setup) — run to the end; non-blocking review findings are fixed without asking. Always-on stops still apply.

## setup — tests
- Tests never run locally (confirmed again at this setup): unit verifiers verify statically (`npm run typecheck`, `npm run typecheck:test` read as a diff, test bodies read); full `npm test` + `npm run test:e2e` runs once through env-runner at system verification.
