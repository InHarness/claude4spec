import { Router } from 'express';
import type { ListProjectsResponse } from '../../shared/list-projects-response.js';
import { listProjects } from '../workspace/list-projects.js';
import type { WorkspaceRecord } from '../workspace/types.js';
import { errorHandler } from './errors.js';

export interface WorkspaceProjectsRouteDeps {
  /**
   * The workspace registry entry of THIS server process, re-read per request
   * (a project registered while the process runs shows up on the next call).
   */
  workspace: () => WorkspaceRecord;
}

/**
 * 2.2.18 (M31 L4 `m31l4001`, endpoint `get-api-workspace-projects`): the `rest`
 * channel of `list_projects` — `GET /api/workspace/projects`, mounted outside
 * the project prefix: its subject is the workspace registry, not a project.
 *
 * No parameters, no pagination: the list is one answer. The core is the one
 * `workspace-tools · list_projects` renders (`listProjects`), so both channels
 * answer the same `{ workspace, projects: [{ id, name?, description? }] }`; a
 * project whose `config.json` cannot be read is an entry without `name` and
 * `description`, never an error. Reads the registry only — it activates no
 * project and builds no `ProjectContext`. No directory, no type: this is the
 * operation's route, not the UI's registry listing (`GET /api/workspace`).
 *
 * Only `GET /` lives here; `POST /api/workspace/projects` (registration) and
 * `DELETE /api/workspace/projects/:id` stay on the workspace router.
 */
export function workspaceProjectsRouter(deps: WorkspaceProjectsRouteDeps): Router {
  const router = Router();

  router.get('/', (_req, res, next) => {
    try {
      const { workspace, projects } = listProjects(deps.workspace());
      const data: ListProjectsResponse = {
        workspace,
        projects: projects.map((p) => ({
          id: p.id,
          ...(p.name !== undefined ? { name: p.name } : {}),
          ...(p.description !== undefined ? { description: p.description } : {}),
        })),
      };
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
