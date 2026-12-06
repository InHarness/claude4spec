import { Router } from 'express';
import { requireConflictPath } from '../services/release-shadow-conflict.js';
import { gitUnavailable, requireShadowRef } from '../services/release-shadow-diff.js';
import type { ShadowRepoResolver } from './shadow-repo.js';

/**
 * 2.1.98 (M56 `2obw0p2u`, endpoint `get-api-shadow-conflict`) — M56's own
 * router, `/api/shadow-conflict`: the conflict preview of one file of one
 * shadow (`ShadowConflictResponse`). Its own prefix because a literal under
 * `/api/releases/` would collide with `/api/releases/:name`; singular because
 * it previews the conflict of one file of one shadow.
 *
 * 2.1.121 (M56 `2obw0p2u`, `22u3o5bx`): mounted once per process, OUTSIDE the
 * project prefix — the subject is the repository.
 * `GET /?repoRoot=<abs>&ref=<shadow id>&path=<conflicted file>` — all travel
 * percent-encoded in the query, never in a path segment, because all may
 * contain `/`. The route is the only rendering of the operation
 * `shadow_conflict` and adds no semantics of its own: refusals (`VALIDATION`,
 * `GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`, `SHADOW_CONFLICT_NOT_FOUND`) come
 * from the resolver and the service and are rendered by the shared error
 * handler. Read-only, no repository lock.
 */
export function shadowConflictRouter(resolve: ShadowRepoResolver): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const releases = await resolve(req.query.repoRoot);
      if (!releases) {
        requireShadowRef(req.query.ref);
        requireConflictPath(req.query.path);
        throw gitUnavailable();
      }
      res.json(await releases.shadowConflict(req.query.ref, req.query.path));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
