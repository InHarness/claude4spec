import { Router } from 'express';
import { listWorkflowNodeTypes } from '../workflows/node-types-projection.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.149 (M66 `zr4pu38c`, endpoint `get-api-workflow-node-types`) —
 * `/api/workflow-node-types`, a workspace route: no project prefix and no gate
 * of the `workflow` capability, mounted once per process, because the
 * registry of node types is constant for the process and does not depend on
 * the project.
 *
 * `GET /` is the `rest` rendering of `list_workflow_node_types`:
 * `200 WorkflowNodeTypesResponse` — `defs` and one row per registry entry in
 * the order of the index of types. No parameters, no refusal; the route adds
 * nothing to the operation and writes nothing.
 */
export function workflowNodeTypesRouter(): Router {
  const router = Router();

  router.get('/', (_req, res, next) => {
    try {
      res.json(listWorkflowNodeTypes());
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
