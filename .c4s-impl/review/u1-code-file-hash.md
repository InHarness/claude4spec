# u1-code-file-hash — non-blocking findings

- rev-0002 `src/server/code-root/code-root-reader.ts:409`: a capped read reads the file twice (window, then hash), so the hash can come from different bytes than the window if the file changes in between; the ref path has the same gap if the ref moves. Hashing in one pass, or resolving the ref to an object id once, closes it.
- (round 2) rev-0002 still open: the ref path (line 425) also resolves the ref twice (readFileAtRef + hashFileAtRef).
