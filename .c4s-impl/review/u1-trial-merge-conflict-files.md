# u1 review — non-blocking findings
- rev-0001 `src/server/services/git.ts:2152` — showFile(sha) without path passed `sha` unchecked to `git cat-file blob`. **Fixed by the orchestrator**: early `null` unless `OBJECT_ID.test(sha)`.
