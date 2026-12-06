import { Router } from 'express';
import { parseShadowAcceptRequest } from '../services/release-accept-shadow.js';
import { gitUnavailable } from '../services/release-shadow-diff.js';
import type { ShadowRepoResolver } from './shadow-repo.js';

/**
 * 2.1.47 (M17 `m17api401`, endpoint `post-api-shadow-accept`) — the router
 * `/api/shadow-accept`: accepting a shadow. Its own prefix because a literal
 * under `/api/releases/` would collide with `/api/releases/:name`; singular
 * because it is an action on one shadow.
 *
 * 2.1.121 (M56 `2obw0p2u`, `22u3o5bx`, `aae2vgem`): mounted once per process,
 * OUTSIDE the project prefix — the subject is the repository, named by
 * `repoRoot` in the body; a built project lying in it runs the operation, and
 * the releases land in every project of `releaseProjects`.
 *
 * `POST /` with `ShadowAcceptRequest` (the repository root and the shadow id
 * travel in the body — both may contain `/`). The request is validated before
 * anything touches the repository. The route is the only rendering of the
 * operation `accept_shadow` and adds no semantics of its own: the refusals
 * (`VALIDATION`, the release-name codes, `GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`,
 * `ACCEPT_*`) come from the resolver and the service and are rendered by the
 * shared error handler (`ACCEPT_ABORT_FAILED` with its `recovery`). Success →
 * `201` with `ShadowAcceptResponse`: the releases per project, the ONE merge
 * commit's `gitSync` and the ONE push's `gitPush` — 2.1.91 (M17 w6cocvik, M56
 * nk344dz5): the push runs after the acceptance's sequence, outside the
 * mutexes; a failed push stays `201` with `gitPush.status: 'error'`. Each
 * release is announced (`release:created`) in its project's room before the push.
 */
export function shadowAcceptRouter(resolve: ShadowRepoResolver): Router {
  const router = Router();

  router.post('/', async (req, res, next) => {
    try {
      parseShadowAcceptRequest(req.body);
      const releases = await resolve((req.body ?? {}).repoRoot);
      if (!releases) throw gitUnavailable();
      res.status(201).json(await releases.acceptShadow(req.body));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
