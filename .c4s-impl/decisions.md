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

## loop — baseline
- No red-baseline suite run before u1: tests never run locally (standing rule); the full suite runs once in env-runner at system verification. The worktree built cleanly (`npm ci && npm run build`, exit 0).

## u1-m43-katalog-decyzji-czlowieka / p1-l3-l3 — implementer
- `mark_plan_applied` and `mark_brief_implemented` removed from `HUMAN_DECISION_OPERATIONS` (`src/server/operations/human-decision.ts`); the row tag follows from it in `registerRow()`. No profile gate or system-prompt block reads the tag, so there is nothing else to strip in L3.
- Retired `ac-rekord-mark-plan-applied-nosi-tag-dec`: its test in `catalog.test.ts` removed and replaced by the two inverted criteria (`[ac:ac-rekord-mark-plan-applied-nie-nosi-tag]`, `[ac:ac-rekord-mark-brief-implemented-nie-nos]`); the tagged-set table and the `marks-others-work` premise check narrowed to `accept_shadow`.
- Left for u4 (it depends on u1 for exactly this): `PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS` (v6 snapshot) in `src/server/runs/plan-execution-agent.ts` still lists both operations, so `[ac:ac-tresc-definicji-plan-execution-wymien]` (snapshot == tagged catalog) in `plan-execution-agent.test.ts` is red until u4 raises the definition to v7. Not touched here: outside this portion's slugs.

## u1 — cross-unit snapshot test
- The u1 unit verifier flagged `plan-execution-agent.test.ts:110` (catalog vs the plan-execution snapshot) as red: u1 narrows the catalog, and the v6 snapshot still lists both operations. That snapshot change belongs to u4 ("Snapshot katalogu decyzji człowieka traci oba oznaczenia"), so the row is not reopened against u1. It is recorded as an open stub u1 → u4 that closes in wave 2. Tests run only at system verification, so nothing runs red in between.
