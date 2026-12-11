import { Router } from 'express';
import { gitUnavailable, requireShadowRef } from '../services/release-shadow-diff.js';
import { requireOutsideSpecPath } from '../services/release-shadow-file-diff.js';
import type { ShadowRepoResolver } from './shadow-repo.js';

/**
 * 2.1.106 (M56 `2obw0p2u`, endpoint `get-api-shadow-file-diff`) — M56's own
 * router, `/api/shadow-file-diff`: the preview of one file of one shadow
 * (`ShadowFileDiffResponse`). Its own prefix because a literal under
 * `/api/releases/` would collide with `/api/releases/:name`; singular because
 * it previews one file of one shadow.
 *
 * 2.1.110 (M56 `upfhq49v`): also the preview of a plan file of the shadow —
 * a path of the comparison's `planFiles`.
 *
 * 2.1.121 (M56 `2obw0p2u`, `22u3o5bx`): mounted once per process, OUTSIDE the
 * project prefix — the subject is the repository.
 * `GET /?repoRoot=<abs>&ref=<shadow id>&path=<file of outsideProjectFiles, planFiles, artifactFiles or a code group's projects[].files>`
 * (2.1.139, M56 `upfhq49v`: the code groups too; 2.1.149: the patch and brief
 * files of `artifactFiles` too)
 * — all travel percent-encoded in the query, never in a path segment, because
 * all may contain `/`. The route is the only channel of the operation
 * `shadow_file_diff` and adds no semantics of its own: refusals
 * (`VALIDATION`, `GIT_UNAVAILABLE`, `SHADOW_NOT_FOUND`,
 * `SHADOW_FILE_NOT_FOUND`) come from the resolver and the service and are
 * rendered by the shared error handler. Read-only, no repository lock.
 */
export function shadowFileDiffRouter(resolve: ShadowRepoResolver): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const releases = await resolve(req.query.repoRoot);
      if (!releases) {
        requireShadowRef(req.query.ref);
        requireOutsideSpecPath(req.query.path);
        throw gitUnavailable();
      }
      res.json(await releases.shadowFileDiff(req.query.ref, req.query.path));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
