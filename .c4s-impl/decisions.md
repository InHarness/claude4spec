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

## u1-git-delete-shadow-refs — implementation choices
- `deleteShadowRefs` emits `git:status-changed { headChanged: false }` itself (like `fetch()`), after `deleted`, `local-only` and `remote-only` — never after `stale`, `error`, `skipped`, `no-branch`.
- A `held` whose lock is not this repository's live lock → `error` (the snippet has no `busy` and no own-lock variant); checked after the gate and `no-branch`.
- `ids`: all pairs for `deleted` / `local-only` / `remote-only`; only the stale pairs for `stale`.
- Remote read is `ls-remote <upstream remote> refs/runs/*` filtered by exact ref name; push is `push --atomic --force-with-lease=<ref>:<sha>… <remote> :<ref>…`, only for refs present on the remote (none present → no push). Pre-push hooks are respected (no `--no-verify`).
- Local deletion: one `update-ref --stdin` transaction (`start` / `delete <ref> <expected sha>` / `prepare` / `commit`) over the pairs whose local ref exists; none present locally counts as success.
- Timeout of the push: the message gets "The state of the shadow refs on the remote is unknown." (`gitNetwork` now marks a timeout with `timedOut: true`).

## orchestrator — review portion
- u1 review findings came back without `portion`; the unit has one portion, so the orchestrator filled it (`u1-git-delete-shadow-refs/p1-domain-l4`) before validating.

## u2-shadow-diff-reject-set — implementation choices
- The reject set is computed in `GitService.resolveShadow` behind a new option `rejectSet: true` (implies the supersession), read off the same supersession map over the same set (the project's list at one HEAD, plus the shadow itself when the list leaves it out) — no new GitService method (M28 `ng0h4t5o`: "bez nowej metody kontraktu gita"), no extra git call. u3 can call the same option under the lock to recompute the set.
- Order of `rejectSet`: the compared shadow first, then the other members in list (refname) order.
- An ancestor qualifies when its `supersededBy` is exactly `[K]`; a twin of K (same tip) is not superseded, so it is not in K's set, and it makes K's ancestors have two ends, so they stay out.
- The `shadow_diff` catalog row has no field that changed in 2.1.97 (only `zachowanie`), so the row and its `[entity:shadow-diff]` catalog test stay as they are; the new behaviour is tested by `[entity:shadow-diff]` route tests in `shadow-diff.test.ts`.
