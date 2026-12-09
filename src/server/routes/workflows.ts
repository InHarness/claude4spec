import { Router } from 'express';
import { listWorkflows, type WorkflowRegistryDeps } from '../workflows/workflow-list.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.129 (M66 `j50xaclv`, endpoint `get-api-workflows`) — `/api/workflows`
 * (behind the project prefix), mounted in every project: each Workflow project
 * of the workspace is a candidate everywhere.
 *
 * `GET /?kind=<artifact kind key>` is the `rest` rendering of
 * `list_workflows`: `200 { workflows: WorkflowListRow[] }`, every call reading
 * the latest release of every Workflow project (no cache); `kind` missing or
 * outside the artifact-kind registry → `400 INVALID_ARGS`. The route adds
 * nothing to the operation and writes nothing.
 */
export function workflowsRouter(deps: WorkflowRegistryDeps): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      res.json(await listWorkflows(deps, req.query.kind));
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
