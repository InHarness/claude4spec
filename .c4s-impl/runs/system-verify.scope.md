# Scope

- scope: system (every unit verified)
- state dir: `.c4s-impl/` (`state.json` → units, conventions; `trace.md`, `stubs.json`, `deviations/`)
- app: none (no running app in this build)
- Full suite evidence (the whole-suite command runs only in env-runner, never locally): `.c4s-impl/runs/system-suite-1.md`, the env-runner report for `impl/2-1-95-to-2-1-96@b1449da35` (env `impl-2-1-96-suite`).
- Previous green reference for the same environment: 2.1.93→2.1.95 system verification, env `impl-2-1-95-suite-r2` at 4bcc1a4a3: npm test 8916/8916; npm run test:e2e 37 failures in 15 files, judged outside that window (plugin types inactive in the seed, no plans seeded, `editor-l8-contexts` flaky, `generic-entity-embed` page-editor timing). See git `13044df96` → `.c4s-impl/decisions.md` (`git show 13044df96:codebase/apps/claude4spec-app/.c4s-impl/decisions.md`).
- Judge per your checklist whether each red test belongs to this window's scope or the branch's changes (`git diff 69991071f..HEAD`).
