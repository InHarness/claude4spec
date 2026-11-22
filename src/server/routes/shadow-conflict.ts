import { Router } from 'express';
import type { ReleaseService } from '../services/release.js';

/**
 * 2.1.98 (M56 `2obw0p2u`, endpoint `get-api-shadow-conflict`) — M56's own
 * router, `/api/shadow-conflict`: the conflict preview of one file of one
 * shadow (`ShadowConflictResponse`). Its own prefix because a literal under
 * `/api/releases/` would collide with `/api/releases/:name`; singular because
 * it previews the conflict of one file of one shadow.
 *
 * `GET /?ref=<shadow id>&path=<conflicted file>` — both travel percent-encoded
 * in the query, never in a path segment, because both may contain `/`. The
 * route is the only rendering of the operation `shadow_conflict` and adds no
 * semantics of its own: refusals (`VALIDATION`, `GIT_UNAVAILABLE`,
 * `SHADOW_NOT_FOUND`, `SHADOW_CONFLICT_NOT_FOUND`) come from the service and
 * are rendered by the shared error handler. Read-only, no repository lock.
 */
export function shadowConflictRouter(releases: Pick<ReleaseService, 'shadowConflict'>): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      res.json(await releases.shadowConflict(req.query.ref, req.query.path));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
