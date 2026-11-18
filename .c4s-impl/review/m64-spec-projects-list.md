# m64-spec-projects-list — non-blocking findings

- rev-0001 `src/server/workspace/context-cache.ts:224` — readStates() duplicated the snapshot expression of peekStates(). **Applied by the orchestrator**: readStates() now ends with `return this.peekStates();`.
