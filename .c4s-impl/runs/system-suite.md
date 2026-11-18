# Full suite — env-runner `impl-2-1-93-suite` (thread mkNCEA1WVmdQ), branch impl/2-1-92-to-2-1-93 at 0ec4719e3, seed demo-c4s

Logs: /Users/michael/Code/ctowiec/claude4spec-private/codebase/tools/env-runner/envs/impl-2-1-93-suite.verify/ (test.log, e2e.log, typecheck.log, build.log)

- npm ci, build, typecheck: exit 0
- `npm test`: exit 0. Test Files 745 passed (745), Tests 8842 passed (8842)
- `npm run test:e2e`: exit 1. Test Files 13 failed | 27 passed (40), Tests 35 failed | 176 passed | 17 skipped (228)

The e2e failures are all in the environment, and none touches this branch:
- The same 13 files failed in the 2.1.91 run on pre-branch code (impl-2-1-91-suite-r2/e2e.json). 10 of them have assertion failures (35 tests there and here). In 3 of them, beforeAll fails and the tests are skipped: artifact-threads-panel, plan-footer ("no plan … seed one first") and keyed-collection-routes (POST /spreadsheets 404, the spreadsheet plugin is not mounted).
- The causes: plugin types are not mounted or active in the seed (code-snippet, diagram, design-system, spreadsheet, module-dependency, frontend-mockups), and no plans are seeded.
- No tests/e2e file changed on this branch (git diff 9ba63e08b..HEAD -- tests/e2e is empty). None of the failing files exercises the sidebar OTHERS list, the settings card, /spec-briefs or /code-spec-projects.
