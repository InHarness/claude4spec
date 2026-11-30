import { Router } from 'express';
import type { ReleaseService } from '../services/release.js';

/**
 * 2.1.106 (M56 `2obw0p2u`, endpoint `get-api-shadow-file-diff`) — M56's own
 * router, `/api/shadow-file-diff`: the preview of one file outside the
 * specification of one shadow (`ShadowFileDiffResponse`). Its own prefix
 * because a literal under `/api/releases/` would collide with
 * `/api/releases/:name`; singular because it previews one file of one shadow.
 *
 * 2.1.110 (M56 `upfhq49v`): also the preview of a plan file of the shadow —
 * a path of the comparison's `planFiles`.
 *
 * `GET /?ref=<shadow id>&path=<file of outsideSpecFiles or planFiles>` — both travel
 * percent-encoded in the query, never in a path segment, because both may
 * contain `/`. The route is the only channel of the operation
 * `shadow_file_diff` and adds no semantics of its own: refusals
 * (`VALIDATION`, `GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`,
 * `SHADOW_FILE_NOT_FOUND`) come from the service and are rendered by the
 * shared error handler. Read-only, no repository lock.
 */
export function shadowFileDiffRouter(releases: Pick<ReleaseService, 'shadowFileDiff'>): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      res.json(await releases.shadowFileDiff(req.query.ref, req.query.path));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
