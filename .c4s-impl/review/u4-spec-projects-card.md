# u4-spec-projects-card — non-blocking review findings

- rev-0001 `codeSpecProjectsSettings.tsx:182` — the confirmation error outlived the element. **Fixed by the orchestrator**: `useConfirmError` clears it when the element unmounts.
- rev-0002 `codeSpecProjectsSettings.tsx:191` — inline `subscribe` resubscribed every render. **Fixed by the orchestrator**: module-level `subscribeConfirmError`.
