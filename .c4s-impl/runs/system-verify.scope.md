# Scope

- scope: system (every unit verified)
- state dir: `.c4s-impl/` (`state.json` → units, conventions; `trace.md`, `stubs.json`, `deviations/`)
- app: none (no running app in this build)
- Full suite evidence (the whole-suite command runs only in env-runner, never locally): `.c4s-impl/runs/system-suite-1.md` — env `impl-2-1-97-suite`. Run 1 at aa21744ad: npm test had 1 deterministic red (ReleasesPage.shadows.render.test.ts:454, a route-source regex broken by u4's router change); fixed in c0afc6c1e. Run 2 at c0afc6c1e: npm test 8988/8988 green. npm run test:e2e (run 1): 37 failed in 15 files — exactly the same 15 files as the previous window's env impl-2-1-96-suite (the list `wspólne` in the report, nothing new, nothing fixed).
- Previous window's judgement of those 15 e2e files (outside the window: plugin types inactive in the seed, no plans seeded, editor-l8-contexts flaky, generic-entity-embed page-editor timing) — see the previous loop, git `49788b4fc^:codebase/apps/claude4spec-app/.c4s-impl/runs/system-suite-1.md`.
- Judge per your checklist whether each red test belongs to this window's scope or the branch's changes (`git diff 27019977f..HEAD`).
