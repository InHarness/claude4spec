import { unwrap } from './api-core.js';
import type { ListProjectsResponse } from '../../shared/list-projects-response.js';

/**
 * 2.2.18 (M76 L5 `84ym0bfl`) — client for `GET /api/workspace/projects`
 * (endpoint `get-api-workspace-projects`, operation `list_projects`): the
 * projects of the workspace, `{ data: { workspace, projects } }`. A workspace
 * route, outside the project prefix — plain `fetch`, not `apiFetch`.
 */
export const workspaceProjectsApi = {
  async list(): Promise<ListProjectsResponse> {
    return unwrap<ListProjectsResponse>(await fetch('/api/workspace/projects'));
  },
};

/**
 * M76 L5 `Stan > Zapytania`: `['workspace-projects']` — the projects of the
 * workspace for the `#connected-projects` card.
 */
export const WORKSPACE_PROJECTS_QUERY_KEY = ['workspace-projects'] as const;
