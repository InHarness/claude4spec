# Decisions

- setup — entity part `moduly-feature` (spreadsheet): one `context` part, all rows, key column `#`. Why: the specification's module index; this window adds only the M64 row, which has no counterpart in code — the module itself is built by its units. Same classification as in 2-1-87/2-1-88/2-1-75 briefs.
- setup — user jobs: the jobs table (`pages/SKILL.md` §13) embeds the module index and holds no jobs; no unit owns a job (`jobs: []`).
- setup — `build.gates = []`: the user's standing choice (run to the end without stopping); always-on stops still apply.
