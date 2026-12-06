import { Router } from 'express';
import { gitUnavailable, requireShadowRef } from '../services/release-shadow-diff.js';
import type { ShadowRepoResolver } from './shadow-repo.js';

/**
 * 2.1.46 (M17 `m17api401`, endpoint `get-api-shadow-diff`) — M56's own
 * router, `/api/shadow-diff`: the comparison of a shadow with the master
 * (`ShadowDiffResponse`). Its own prefix because a literal under `/api/releases/`
 * would collide with `/api/releases/:name`; singular because it is one computed
 * delta of one shadow.
 *
 * 2.1.121 (M56 `2obw0p2u`, `22u3o5bx`): mounted once per process, OUTSIDE the
 * project prefix — the subject is the repository, not a project.
 * `GET /?repoRoot=<abs>&ref=<shadow id>` — the repository root and the id (ref
 * name without `refs/runs/`, e.g. `<runId>/work`) travel percent-encoded in the
 * query, never in a path segment, because both contain `/`. The route is the
 * only rendering of the operation `shadow_diff` and adds no semantics of its
 * own: refusals (`VALIDATION`, `GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`) come from
 * the resolver and the service and are rendered by the shared error handler.
 * Read-only, no repository lock.
 */
export function shadowDiffRouter(resolve: ShadowRepoResolver): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const releases = await resolve(req.query.repoRoot);
      if (!releases) {
        requireShadowRef(req.query.ref);
        throw gitUnavailable();
      }
      res.json(await releases.shadowDiff(req.query.ref));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
