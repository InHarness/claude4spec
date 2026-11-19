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

## u5a-spec-project-read-ops — build
- The three reads ride on `code-tools` only when the server is built with the M64 sources (`CodeToolsOptions.specProjects`); the project context passes them whenever M64 is mounted. Built without them (rigs, the `code_reader` prompt test) the server keeps the eight code-root reads, so the `<tooling>` line test of `szablon-tooling-code-tools` stays as it is until u5b changes the template and the server's construction.
- The gate reuses `listCodeSpecProjects` (same dedup, current-id skip, status and `confirmed` rule as the card); consents and statuses are read at every call. A spec project's content comes only through `ProjectContextCache.withReleasedContext` (u3), handed to the code project's context as `ProjectContextDeps.withReleasedContext`; a spec project's context exposes `specProjectReads` (its BriefService and release-operation deps) only with `briefs`.
- A group or a refusal after a release that did not hand out a ready context reads the status again; a fresh `ready` (the next build already done) is reported as `building`, because the call itself was not served.
- `get_spec_project_brief` checks the path lexically (`..`, leading `/` or `\`, drive letter → `INVALID_ARGUMENT`) before the project checks, as argument validation; the symlink check (`BRIEF_NOT_FOUND`) needs the spec project's briefs root and runs inside the released context, before the file is opened. `BriefService.rootDir` was added for it.
- `truncationHint`: the core's hint is kept and a sentence naming the tool and `specProject` (and `path`/`range` for the brief, `offset` for the list) is appended — the payload otherwise equals the spec project's own `get_brief` / `release_diff`.
- `powody` of the three records hold `<inline_mention type="spec-operation" slug="…"/>`; the catalog renders each as the operation's canonical name (`list_briefs`, `get_brief`, `release_diff`). No earlier row had a mention in a reason.
- ASSUMPTION:dev-0003 — one `SPEC_PROJECT_NOT_CONFIRMED` hint names both the `#spec-projects` card and the Run (no Run signal reaches the operation).

## u5a-spec-project-read-ops — review
- rev-0001 (non-blocking) fixed by the orchestrator: list_spec_project_briefs turns a status-bearing SpecProjectReadError from the released call into a group with that status, with a test. rev-0002 (duplicate deps of the read gate and the card's router) left open in review/u5a-spec-project-read-ops.md: a refactor with no observable change.

## u5b-code-reader-surface — build
- `code-tools` is built from the catalog: `codeToolsOperations()` takes every row with an `internal` rendering `code-tools.<tool>` (the catalog's form of an mcp-tool slug `code-tools-…`), in catalog order; each tool's schema is the row's `inputSchema`, its description and call come from a per-tool adapter (the mcp-tool record's description is not a catalog field). A row rendered on `code-tools` without an adapter fails the build loudly.
- The catalog rows of `get_code_blame` and `get_code_diff` were swapped so the catalog order is the order of `szablon-tooling-code-tools` (blame before diff); no catalog field changed.
- `CodeToolsOptions.specProjects` is now required (u5a left it optional for rigs): every `code-tools-…` rendering is on the server. The project context builds the factory when both the `sources` root and M64 exist — the same `code-root` capability mounts both. Rigs pass an empty set of spec-project sources.


## system verification round 1 — suite failures fixed by the orchestrator
env-runner impl-2-1-95-suite at 34bbaaa3e: 5 unit failures, all in tests (no behaviour change needed), each diagnosed by the system verifier to a line. Fixed directly as one fix commit, without reopening the four units (the user asked to run the loop to the end without stopping, 2026-11-19): code-spec-projects.test.ts (u3, spies cleared after cache.start), brief-tools.test.ts (u5a, code-tools renderings excluded from "brief operations"), agent-turn.test.ts (u1, 2.1.95 posture wording), catalog.test.ts (u5b, toolExists recognises the ADAPTERS map), code-reader.test.ts (u5b, regex built from a string so the discovery-core guard does not match it). Proven by a second env-runner run.

## system verification round 2 — suite evidence
env-runner impl-2-1-95-suite-r2 at 4bcc1a4a3 (seed demo-c4s, no global git identity): npm test 8916/8916 passed. npm run test:e2e 37 failures in 15 files, the same set as round 1: 13 files as in impl-2-1-91-suite-r2 (plugin types inactive in the seed, no plans seeded), editor-l8-contexts (flaky, also failed in 2.1.77 and 2.1.91), generic-entity-embed (page-editor round trip over a diagram embed; the branch touches no editor, page or plugin code). Outside the window, left for the repo.
