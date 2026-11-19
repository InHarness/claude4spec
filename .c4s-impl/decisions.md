# Decisions

## setup — entity parts
- `moduly-feature` (spreadsheet): one part, role `context`, items all. Why: it is the module registry (M01…M64). The window's only change (row M64, column „Zakres”: the code project's agent reads briefs and the release delta of confirmed spec projects) is built by the u5a/u5b criteria and entities, so the table has no counterpart in code.

## setup — gates
- `build.gates = []`: the user's standing choice to run the loop to the end without stopping at a wave (2.1.67…2.1.90). The always-on stops (red baseline, stuck, blocked, waiting) still apply.

## setup — deferred within one wave
- u2-spec-project-consent defers „kontekst projektu specyfikacji na jedno wywołanie” (`m64-requires-m31`) to u3-context-release, which is in the same wave 1, not a later one. Accepted: the read is a `module-dependency` (role `context`, nothing built), units run one at a time in wave order (u2 before u3), and u3's goal does not depend on u2.

## u1-delegation-group — review fixes by the orchestrator
- rev-0001 and rev-0002 (non-blocking, few lines each) fixed directly before the unit squash, as on earlier briefs: comment in chat-context.ts, literal BRIEF_DENIED_GROUPS in agent-turn.test.ts (no library import). typecheck green; typecheck:test shows only the pre-existing errors (shifted lines).

## u3-context-release — build
- The one-call release is a seam on the M31 cache (`releaseContext`, `withReleasedContext`), not wired into any operation: the agent read operations that consume it are u5a's (deferred „brak aktywacji, brak żądania do projektu”). Why: the packet's Not yet allows only the seam.
- The list of spec projects now reads states through `readStates` (was `peekStates`): M64 `nom564wa` at 2.1.95 takes the status from the read of the workspace's project states, which puts a failed build past its window at the end of the queue. `peekStates` stays for tests/diagnostics. The `[ac:m64-read-keeps-build-queue]` test was rewritten to the new title (the exception for an expired failed build).

## u3-context-release — review fix by the orchestrator
- rev-0001 (non-blocking): `withReleasedContext` passes an `AbortSignal` (second argument of `call`), aborted with the ProjectContextReleasedError when the loan ends, so u5a's read operations can stop work over a released context. Existing callers ignore the extra argument. typecheck and typecheck:test clean for the touched files.

## u4-spec-projects-card — build
- The card save confirms through the element's `afterSave` (`confirmAfterSave`): the PATCH of `code.specProjects` first, then `PUT /api/code-spec-projects/confirmation` with `keep` = confirmed entries still on the list and `confirm` = ids not among the entries read before the save. The element leaves the entries and the draft's list where `afterSave` finds them (per QueryClient, as the spec-skills card does), because `afterSave` gets no draft.
- A failed confirmation write sets `Couldn't confirm spec projects. Try again.` in the element through a small per-QueryClient store (the error arises in `afterSave`, outside the element's render tree) and compensates nothing; the list is re-read either way, so the added row reads back `Unconfirmed` from the server. The frame still toasts the save itself as done: the list was written.
- A `Not in workspace` entry carries the `Unconfirmed` marker too (it is an entry without confirmation, `5ckbmtvt` "Potwierdzenie"), but no `Confirm` action. Candidates carry neither — they are not entries.
- The row of the checklist is now a `div` holding the checkbox's `label` and the `Confirm` button (a button inside a label would toggle the checkbox). The 2.1.93 marker test now uses confirmed entries so its exact row text stays about status markers only. The card render test's harness renders the frame with the config from `['config']`, as `/settings` does, so a saved list stays ticked after the save.

## u4-spec-projects-card — review fixes by the orchestrator
- rev-0001/rev-0002 (non-blocking): the confirmation error is cleared when the "Spec projects" element unmounts (leaving the card); `useSyncExternalStore` uses a module-level subscribe. No change to what the card shows while it is open. typecheck green.
