/**
 * 2.1.67 — the catalog of human decisions (M43 `rp99fpc1`, L3 `g8adono9`).
 *
 * A catalog row belongs here when triggering the operation is itself a human's
 * decision, because it meets one of the three premises below. Such a row
 * carries the tag `decyzja-czlowieka` (`HUMAN_DECISION_TAG`); a row that meets
 * none of them does not. Attached by `registerCoreOperations()` like
 * `OPERATION_RULES`.
 *
 * The catalog is an axis apart from the mediation class: a row here may be
 * `direct` with an agentic channel (`release_create`, `accept_shadow`). The
 * tag takes no tool away from an agent — only a profile's operation set does
 * (M43 `l3media0`, point 1) —; it says an agent does not use or approve it
 * without a human.
 *
 * Not in the catalog: `mark_plan_applied` and `mark_brief_implemented` (2.1.101,
 * M43 `rp99fpc1`: the second premise narrowed to a shadow accept) — marking a
 * plan applied or a brief implemented declares the result of the executor's
 * own work, so triggering it is no human's decision. Nor
 * `mark_patch_applied` (2.1.74, M23 `m23pctx1`) — it
 * declares the outcome of the patch thread's own work, the thread whose one task
 * is folding that patch in, not someone else's work; the patch thread's agent
 * sets it whether the thread was opened from the UI button, by a turn command
 * in a terminal or by the bubble dispatcher, and the user still unsets it in
 * the UI. Nor `mark_patch_rejected` (2.2.47, M23 `z0xgexf6`) — for the same
 * reason: it declares the patch thread's own judgement that its patch
 * contradicts the specification and will not be folded in, and the user still
 * reverts a rejection in the UI. Nor deleting a page or an entity — they come back through
 * versions and releases, and the plan ordering them is already a human's
 * decision.
 *
 * 2.1.116: the Run agent definitions that copied it by name (M55, M67 `prompt-execution`)
 * are gone; a Remote Run executes a workflow run. The agent in the container does not read the catalog.
 *
 * 2.1.199 (M43 `rp99fpc1`, M75 `wytv5mty`): the catalog is read by the author of the prompts that
 * list its operations by name — the executor, fixer and closing nodes of `plan-execution` and the
 * `applier` and `fixer` nodes of `patch-application` (`../patch-application/patch-application.json`).
 * Those lists must name exactly the keys of {@link HUMAN_DECISION_OPERATIONS}.
 */

/** The premises of M43 `rp99fpc1`, one of which a tagged row meets. */
export type HumanDecisionPremise =
  /** Freezes or replaces the state of the specification others see (a release, a release restore). */
  | 'freezes-or-replaces-shared-state'
  /** Marks someone else's work as done or accepted (a shadow accept; 2.1.101: no longer a plan or a brief). */
  | 'marks-others-work'
  /** No catalog operation undoes its effect. */
  | 'irreversible';

/** Each tagged row by canonical name, with the premise it meets. */
export const HUMAN_DECISION_OPERATIONS: Readonly<Record<string, HumanDecisionPremise>> = Object.freeze({
  release_create: 'freezes-or-replaces-shared-state',
  release_update: 'freezes-or-replaces-shared-state',
  release_restore: 'freezes-or-replaces-shared-state',
  accept_shadow: 'marks-others-work',
  delete_thread: 'irreversible',
  // 2.1.97 (M56 `9mtcf3y0`): no catalog operation restores a deleted shadow ref.
  reject_shadow: 'irreversible',
});
