# Scope of this run

- role: `verifier-system` — every unit of `state.json` is `verified`
- state dir: `.c4s-impl/` (read `state.json` → `units[]` (ids, goals, recipes) and `conventions[]`, `trace.md`, `stubs.json`, `deviations/`)
- window: delta `2.1.88` → `2.1.89`
- app: none (`app: none`) — jobs, if any, run under the filtered command
