# Decisions

## setup — entity parts
- `moduly-feature` (spreadsheet): one part, role `context`, items all. Why: it is the module registry (M01…M64). The window's only change (row M64, column „Zakres”: the code project's agent reads briefs and the release delta of confirmed spec projects) is built by the u5a/u5b criteria and entities, so the table has no counterpart in code.

## setup — gates
- `build.gates = []`: the user's standing choice to run the loop to the end without stopping at a wave (2.1.67…2.1.90). The always-on stops (red baseline, stuck, blocked, waiting) still apply.

## setup — deferred within one wave
- u2-spec-project-consent defers „kontekst projektu specyfikacji na jedno wywołanie” (`m64-requires-m31`) to u3-context-release, which is in the same wave 1, not a later one. Accepted: the read is a `module-dependency` (role `context`, nothing built), units run one at a time in wave order (u2 before u3), and u3's goal does not depend on u2.

## u1-delegation-group — review fixes by the orchestrator
- rev-0001 and rev-0002 (non-blocking, few lines each) fixed directly before the unit squash, as on earlier briefs: comment in chat-context.ts, literal BRIEF_DENIED_GROUPS in agent-turn.test.ts (no library import). typecheck green; typecheck:test shows only the pre-existing errors (shifted lines).
