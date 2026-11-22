# Decisions

## setup — entity types
- `dto`, `endpoint`, `spec-operation` are `built` (confirmed by the user at setup): a DTO is the route's request/response type, an endpoint is an Express route in `src/server/routes/shadow-*.ts`, a spec operation is a row of the catalog in `src/server/operations/core-operations.ts`; each is proven by an `[entity:<slug>]` test following the existing shadow-accept / accept-shadow tests.
- `code-snippet` `git-service-contract` is the GitService contract in `src/server/services/git.ts` (here `deleteShadowRefs`), not a system-prompt template as in the previous window.

## setup — entity parts
- No `per-entity` type is read by the recipes (`ac`, `code-snippet`, `dto`, `endpoint`, `spec-operation`, `module-dependency`), so `entityParts` is empty.

## setup — user jobs
- `pages/SKILL.md` sections 12–13 at 2.1.97 hold the module registry (`moduly-feature`), not a table of user jobs: no unit owns a job, the system verifier runs the full suite only.

## setup — gates
- `build.gates = []`: the user's standing choice (confirmed again at this setup) to run the loop to the end without stopping at a wave; review findings are fixed without asking. The always-on stops (red baseline, stuck, blocked, waiting) still apply.

## setup — tests
- Tests never run locally (confirmed again at this setup): unit verifiers verify statically (read the test bodies, `npm run typecheck`, `npm run typecheck:test` read as a diff); the full `npm test` + `npm run test:e2e` runs once, through env-runner, at system verification.
