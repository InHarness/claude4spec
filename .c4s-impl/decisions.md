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

## u3-reject-shadow-api — implementation choices
- The rejection lives in `src/server/services/release-reject-shadow.ts` (`rejectShadow(deps, body)`), wired through `ReleaseService.rejectShadow` like the acceptance; the route `src/server/routes/shadow-reject.ts` adds no semantics. No release mutex, no agent-turn check, no Runs registry read.
- Guard order under the lock (taxonomy `e1z9y2lb`): `probeRepo` (else `GIT_UNAVAILABLE`) → `resolveShadow(ref, repo, { supersession, rejectSet })` (else `SHADOW_NOT_FOUND`) → `mergePrimitiveRoot` (`no-branch` → `REJECT_NO_BRANCH`, `skipped` → `GIT_UNAVAILABLE`) → `supersededBy` (`REJECT_SUPERSEDED`, ids in `details`) → tip (`REJECT_STALE`) → set (`REJECT_STALE`). Addressing comes before the branch check, so a detached HEAD with an existing shadow answers `REJECT_NO_BRANCH`, and with a missing one `SHADOW_NOT_FOUND`.
- Set equality: the same (id, tipSha) pairs in any order (SHA compared lower-cased); duplicates make the sets differ. The pairs passed to `deleteShadowRefs` are the request's (the previewed ones), never the current ref values.
- `VALIDATION`: `ref` and `expectedTipSha` non-empty strings; `expectedRejectSet` an array of `{ id, tipSha }` with non-empty strings. An empty array is well-shaped and ends as `REJECT_STALE` (the current set always holds the shadow).
- `REJECT_FAILED`'s message: "The shadow was not rejected — local shadows were not changed: <primitive message>" (the timeout text of u1 rides along).
- The catalog row is tagged `decyzja-czlowieka` with the premise `irreversible` (M56 `9mtcf3y0`: no catalog operation restores a deleted ref). This makes `plan-execution-agent.test.ts` `[ac:ac-tresc-definicji-plan-execution-wymien]` red until u5 raises the M63 definition to v6 with `reject_shadow` — recorded as a stub closed by u5 (wave 3).
- `module-dependency` `m56-requires-m28` is context: its new need (removing shadow refs) is met by u1's `deleteShadowRefs`, which this unit calls; nothing is built for it.

## u4-reject-shadow-ui — implementation choices
- The rejection mutation `useRejectShadow` (key `['shadow-reject']`, `src/client/hooks/useReleases.ts`) invalidates `['git-shadows']` and `['shadow-diff']` on every 200 answer, whatever the outcome; it takes no own-git-operation mark (the rejection moves no HEAD, its event carries `headChanged: false`).
- `ReleasesPage` locks the tab switcher while either the acceptance or the rejection mutation is in flight (`shadow-accepting` / `shadow-rejecting`); the tab shows its own spinner „Rejecting the shadow…” (`data-shadow-state="rejecting"`).
- Dropping `ref` after `deleted` / `local-only`: the route (`router.tsx` `ReleasesIndexRoute`) replaces the entry with `/releases?tab=shadow` through `ReleasesPage`'s `onClearShadowRef`; the tab itself also lets go at once (clears its pick and ignores the rejected ids — the request's `ref`, the answer's `rejected` and the `expectedRejectSet` — as preset and as the first-listed fallback until the next visit), so the picker never re-selects a rejected shadow while the list refetches.
- The `shadow-reject` window payload `rejectSet` falls back to `[{ id, tipSha }]` of the compared shadow when the preview answer carries no `rejectSet` (an older server); Reject is inactive only with `supersededBy`, independent of Accept's other blockers.
- `REJECT_FAILED` toast: the fixed text followed by the answer's `message`; an unknown code falls back to an `error` toast with the message.
- rev-0001 (round 2): the route's answer to `onClearShadowRef` (the entry replaced without `ref`, which also brings a new `visit`) is the rejection's own echo, not a new visit. The tab marks it (`releasingRef`, set just before `onRejected`) and, on that one ref/visit change to no `ref`, keeps `dropped` while `['git-shadows']` refetches; any other ref or visit change still resets it. Regression test: `ReleasesPage.shadow-reject.render.test.ts` re-renders the screen without `shadowRef` from `onClearShadowRef` while the list refetch hangs.

## u5-runs-after-reject — implementation choices
- The Runs module needed no code change: a parent rejected by a human is a missing local (and remote) ref, which `run_remote` already answers with `RUN_PARENT_WITHOUT_RESULT` (M55 `zozdbd1a`: the master does not tell it from a ref deleted outside the app). The new tests in `src/server/runs/run-remote.test.ts` reject the parent through the real `rejectShadow` over the real `deleteShadowRefs`, then order the continuation.
- The child in progress ending `failed` / `parent-not-found` is the runner's result (`c4s-runner` M07); the master side of it is only that the rejection does not consult the Runs registry and goes through — tested with a running child's row in the registry (`[section:3k0yvmrn]`).
- `28fe18e4` / `1la4achf` (the automatic retention, the module not rejecting) are statements of absence: tested statically — no non-test source of `src/server/runs/` calls `deleteShadowRefs` / `rejectShadow` or deletes a ref.
- M63 `qmdm7jz1`: `PLAN_EXECUTION_AGENT.version` 5 → 6, `reject_shadow` added to `PLAN_EXECUTION_HUMAN_DECISION_OPERATIONS` after `accept_shadow` (the spec's order); the content's rule and both forms of the turn's instruction carry it through `FORBIDDEN`. This closes the u3 stub (`[ac:ac-tresc-definicji-plan-execution-wymien]` agrees with the catalog again).

## orchestrator — u5 non-blocking review findings
- Both u5 review findings (stale comment in run-read.ts, fileURLToPath in run-remote.test.ts) were trivial and fixed by the orchestrator before the unit commit, per the user's standing instruction to fix findings and run to the end. typecheck green after the fix.
