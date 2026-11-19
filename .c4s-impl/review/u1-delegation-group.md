# u1-delegation-group — non-blocking review findings

- rev-0001 `src/server/services/chat-context.ts:354` — stale doc comment ("brief row denies every built-in group"). **Fixed by the orchestrator**: the comment now names the file, shell and web groups and the kept `delegation`.
- rev-0002 `src/server/routes/agent-turn.test.ts:4` — `BRIEF_DENIED_GROUPS` derived from the library (`TOOL_GROUPS` minus delegation). **Fixed by the orchestrator**: a literal `['file-read', 'file-write', 'shell', 'web']`, the redundant in-loop check dropped, the test title at 495 reworded.
