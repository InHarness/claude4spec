# System run 1 (env-runner impl-2-1-90-tests, sha cff66d8b7, partial — DONE pending)

npm ci / build / typecheck: exit 0
npm test: exit 1 — Test Files 1 failed | 738 passed (739); Tests 1 failed | 8777 passed (8778)
- src/server/routes/config.route.test.ts — 3/3 fail:
  `[entity:patch-api-config] [entity:app-config-response] PATCH /config in a Codebase project answers 200 ...`
  AssertionError at :1183 `expect('language' in onDisk).toBe(false)` — after PATCH in a Codebase project `language` is still written to config.json.
npm run test:e2e: exit 1 — 6 files failed (artifact-threads-panel, entity-version-history 3/3; envelope-entity-pages flaky; generated-projection, plan-footer, title-and-select pending); comparison on 30057f15a pending.

## DONE (2026-11-17 19:42, destroy=0)
e2e reruns 3/3 fail: artifact-threads-panel, entity-version-history, generated-projection, plan-footer, title-and-select — **all five also fail on base 30057f15a** → pre-existing, not this branch. envelope-entity-pages: flaky (0 0 0 on rerun).
config.route.test.ts passes on 30057f15a (the failing test is new in this branch) → branch's own failure, reopened in u1-m26.
