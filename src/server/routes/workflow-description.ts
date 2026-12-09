import { Router } from 'express';
import type { WorkflowDescriptionReader } from '../workflow-description/workflow-description.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.129 (M70 `3qm86zd4`) — the module's own router, mounted at
 * `/api/workflow-description` (behind the project prefix) only when the
 * project has the `workflow` capability, i.e. when the registry has a root of
 * kind `workflow`. Without it the route does not exist.
 *
 * `GET /` (endpoint `get-api-workflow-description`) is the `rest` rendering of
 * the `get_workflow_description` operation: no parameters — the project has
 * one description. The answer is DTO `workflow-description-response`; a
 * project without a description file is `200` with `content: null`, not `404`.
 * The route adds nothing to the operation and writes nothing.
 */
export function workflowDescriptionRouter(reader: WorkflowDescriptionReader): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      res.json(await reader.read());
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
