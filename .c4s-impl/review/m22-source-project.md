# Review — m22-source-project (round 1, non-blocking)

- rev-0001 `install-skills.ts:96` — an empty set (the `--project` is not a specification), with no `--skills`, gave a silent `{ written: [] }`, exit 0. **Fixed by the orchestrator**: one hint line on stderr. The stdout payload, the exit code and the no-write behaviour are unchanged.
