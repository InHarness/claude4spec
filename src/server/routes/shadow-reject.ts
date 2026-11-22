import { Router } from 'express';
import type { ReleaseService } from '../services/release.js';

/**
 * 2.1.97 (M56 `2obw0p2u`, endpoint `post-api-shadow-reject`) — M56's own
 * router `/api/shadow-reject`: rejecting a shadow together with the ancestors
 * of its chain. Its own prefix because a literal under `/api/releases/` would
 * collide with `/api/releases/:name`; singular because it is an action on one
 * shadow.
 *
 * `POST /` with `ShadowRejectRequest` (the shadow id travels in the body — it
 * may contain `/`). The route is the only rendering of the operation
 * `reject_shadow` and adds no semantics of its own: the refusals
 * (`VALIDATION`, `GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`, `REJECT_*`) come from
 * the service and are rendered by the shared error handler. Success → `200`
 * with `ShadowRejectResponse`. `git:status-changed` is emitted by the
 * ref-deletion primitive itself.
 */
export function shadowRejectRouter(releases: Pick<ReleaseService, 'rejectShadow'>): Router {
  const router = Router();

  router.post('/', async (req, res, next) => {
    try {
      res.status(200).json(await releases.rejectShadow(req.body));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
