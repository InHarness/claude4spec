import { Router } from 'express';
import type { CodeSpecProjectsResponse } from '../../shared/code-spec-projects.js';
import { listCodeSpecProjects, type ListCodeSpecProjectsInput } from '../code-spec-projects/list-code-spec-projects.js';
import { errorHandler } from './errors.js';

/** What the route reads at each request — every source as it stands, none waited for. */
export interface CodeSpecProjectsRouteDeps {
  currentProjectId: string;
  /** `code.specProjects` of the current project's config file, read per request (`per-operacja`). */
  readSpecProjects: () => readonly string[];
  /** The workspace's composition, read per request. */
  workspaceProjects: () => ListCodeSpecProjectsInput['workspaceProjects'];
  /**
   * The projects' build states — the read of the workspace's project states
   * (`ProjectContextCache.readStates`, 2.1.95 M64 `nom564wa`): no request to any
   * project, the queue order kept, a failed build past its window put back at
   * the end of the queue.
   */
  states: () => ListCodeSpecProjectsInput['states'];
  readyName: ListCodeSpecProjectsInput['readyName'];
  capabilitiesOfCopy: ListCodeSpecProjectsInput['capabilitiesOfCopy'];
}

/**
 * 2.1.93 (M64 `fvuiw20u`) — the module's own router, mounted at
 * `/api/code-spec-projects` (behind the project prefix) only in a project with
 * the `code-root` capability (M64 `mj4u0rz8`).
 *
 * `GET /` (endpoint `get-api-code-spec-projects`) is the `rest` rendering of
 * `list_code_spec_projects`: `200 { data: CodeSpecProjectsResponse }`, read-only,
 * no error code of its own (`kodyBledow: n/d`); the layer's envelope and codes
 * otherwise (no deviations).
 *
 * 2.1.116: the spec projects work without a confirmation on the machine — the
 * confirmation write (`PUT /confirmation`, 2.1.95) is gone, and a row carries
 * no `confirmed` field.
 */
export function codeSpecProjectsRouter(deps: CodeSpecProjectsRouteDeps): Router {
  const router = Router();

  router.get('/', (_req, res, next) => {
    try {
      const data: CodeSpecProjectsResponse = listCodeSpecProjects({
        currentProjectId: deps.currentProjectId,
        specProjects: deps.readSpecProjects(),
        workspaceProjects: deps.workspaceProjects(),
        states: deps.states(),
        readyName: deps.readyName,
        capabilitiesOfCopy: deps.capabilitiesOfCopy,
      });
      res.json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
