import { Router } from 'express';
import type { WorkflowTemplates } from '../workflow-templates/workflow-templates.js';
import { errorHandler } from './errors.js';

/**
 * 2.1.129 (M69 `73k5v6k4`) — the module's own router, mounted at
 * `/api/workflow-templates` (behind the project prefix) in every project.
 *
 * `GET /` (endpoint `get-api-workflow-templates`) is the `rest` rendering of
 * `list_workflow_templates`: no parameters, no paging — `200 { data:
 * WorkflowTemplateRow[] }`; an empty catalog is an empty list.
 *
 * `POST /import` (endpoint `post-api-workflow-templates-import`) is the `rest`
 * rendering of `import_workflow_template`: body `{ template }`, `201 { hash }`;
 * `WORKFLOW_DESCRIPTION_EXISTS` → 409, `WORKFLOW_TEMPLATE_NOT_FOUND` and
 * `WORKFLOW_ROOT_MISSING` → 404, a body without `template` → 400
 * `INVALID_ARGUMENT`. The route adds nothing to the operations.
 */
export function workflowTemplatesRouter(templates: WorkflowTemplates): Router {
  const router = Router();

  router.get('/', (_req, res, next) => {
    try {
      res.json(templates.list());
    } catch (err) {
      next(err);
    }
  });

  router.post('/import', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as { template?: unknown };
      res.status(201).json(await templates.import(body.template));
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
