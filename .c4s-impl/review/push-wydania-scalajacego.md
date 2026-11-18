## push-wydania-scalajacego — non-blocking findings

- **rev-0001** `src/server/services/release.ts:779`: the push now runs inside `ReleaseService.acceptShadow`, so the shadow-accept route broadcasts `release:created` only after `git push` has finished. A slow or hanging remote delays other tabs learning about a release that already exists. `POST /api/releases` broadcasts before the push. Fix: broadcast before the push, or let the channel call the push after the broadcast.

  - Fixed in unit `przyjecie-cienia-z-pushem`: `release:created` is now broadcast before the push (test `[entity:post-api-shadow-accept] the acceptance announces release:created before the push`).
