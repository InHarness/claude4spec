# u3 review — non-blocking findings
- rev-0001 `ShadowConflictEntry.tsx:46` — no retry after a failed preview. **Fixed by the orchestrator**: expanding again while the query is in error calls `refetch()`; render test added in `ReleasesPage.shadow-conflict.render.test.ts`.
