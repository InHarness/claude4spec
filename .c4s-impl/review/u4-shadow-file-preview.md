# u4-shadow-file-preview — non-blocking findings

- rev-0002 `src/server/services/release-shadow-file-diff.ts:751`: `fileDiffHunks` duplicates the hunk-windowing of `conflictHunks` (release-shadow-conflict.ts); extract a shared helper.
