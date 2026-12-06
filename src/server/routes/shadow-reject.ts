import { Router } from 'express';
import { parseShadowRejectRequest, rejectGitUnavailable } from '../services/release-reject-shadow.js';
import type { ShadowRepoResolver } from './shadow-repo.js';

/**
 * 2.1.97 (M56 `2obw0p2u`, endpoint `post-api-shadow-reject`) — M56's own
 * router `/api/shadow-reject`: rejecting a shadow together with the ancestors
 * of its chain. Its own prefix because a literal under `/api/releases/` would
 * collide with `/api/releases/:name`; singular because it is an action on one
 * shadow.
 *
 * 2.1.121 (M56 `2obw0p2u`, `22u3o5bx`): mounted once per process, OUTSIDE the
 * project prefix — the subject is the repository, named by `repoRoot` in the
 * body.
 *
 * `POST /` with `ShadowRejectRequest` (the repository root and the shadow id
 * travel in the body — both contain `/`). The request is validated before
 * anything touches the repository. The route is the only rendering of the
 * operation `reject_shadow` and adds no semantics of its own: the refusals
 * (`VALIDATION`, `GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`, `REJECT_*`) come from
 * the resolver and the service and are rendered by the shared error handler.
 * Success → `200` with `ShadowRejectResponse`. `git:status-changed` is emitted
 * by the ref-deletion primitive itself.
 */
export function shadowRejectRouter(resolve: ShadowRepoResolver): Router {
  const router = Router();

  router.post('/', async (req, res, next) => {
    try {
      const request = parseShadowRejectRequest(req.body);
      const releases = await resolve(request.repoRoot);
      if (!releases) throw rejectGitUnavailable();
      res.status(200).json(await releases.rejectShadow(req.body));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
