# System run 2 (env-runner impl-2-1-90-tests-r2, sha f6a9eac12)

npm ci / build / typecheck: exit 0
--- test exit=exit=0
Test Files  739 passed (739)
Tests  8778 passed (8778)
--- e2e exit=exit=1
Test Files  6 failed | 34 passed (40)
Tests  5 failed | 204 passed | 19 skipped (228)
e2e_rerun (plik: exit 1 2 3):
tests/e2e/artifact-threads-panel.test.ts: 1 1 1 
tests/e2e/entity-version-history.test.ts: 1 1 1 
tests/e2e/envelope-entity-pages.test.ts: 0 0 0 
tests/e2e/generated-projection.test.ts: 1 1 1 
tests/e2e/plan-footer.test.ts: 1 1 1 
tests/e2e/title-and-select.test.ts: 1 1 1 
e2e_base @30057f15a (plik: exit):
tests/e2e/artifact-threads-panel.test.ts: 1
tests/e2e/entity-version-history.test.ts: 1
tests/e2e/generated-projection.test.ts: 1
tests/e2e/plan-footer.test.ts: 1
tests/e2e/title-and-select.test.ts: 1
logs=/Users/michael/Code/ctowiec/claude4spec-private/codebase/tools/env-runner/envs/impl-2-1-90-tests-r2.verify/
(-1 = nie uruchomiono)


Verdict on the suite: npm test green; the 5 e2e files failing 3/3 fail identically on base 30057f15a (pre-existing, not this branch); envelope-entity-pages flaky.
