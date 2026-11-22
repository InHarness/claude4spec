# Review — u5-runs-after-reject (non-blocking)

- **rev-0001** `src/server/runs/run-read.ts:48` — stale doc comment about ref retention. **Fixed by the orchestrator** before the unit commit (now "automatic retention", human rejection named as outside the rule).
- **rev-0002** `src/server/runs/run-remote.test.ts:1292` — percent-encoded path from `import.meta.url`. **Fixed by the orchestrator** (`fileURLToPath`).
