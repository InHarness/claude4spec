# Review — u4-briefs-patches

- rev-0001 (non-blocking, fixed by the orchestrator under the standing rule): useFileWatcher now queues artifactVersionsKey for patches (file:changed + patches:changed) and for briefs, replacing the stale ['briefs','versions'] key; typecheck is green.
