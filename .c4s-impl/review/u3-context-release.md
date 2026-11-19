# u3-context-release — non-blocking review findings

- rev-0001 `src/server/workspace/context-cache.ts:298` — the call over a lent context was never told it was released. **Fixed by the orchestrator**: `withReleasedContext(projectId, call)` now passes `call(ctx, signal)`, and the signal is aborted with the same `ProjectContextReleasedError` at the moment of release. The `[ac:ac-kontekst-zwolniony-w-trakcie-wywolani]` test asserts the signal is aborted with that error.
