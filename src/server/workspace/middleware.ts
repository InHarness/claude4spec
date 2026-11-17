import type { RequestHandler } from 'express';
import { ProjectRemovedError, type ProjectContextCache } from './context-cache.js';
import type { WorkspaceRegistry } from './registry.js';
import type { WorkspaceRecord } from './types.js';

/**
 * 2.1.0: the PROJECT_NOT_IN_WORKSPACE message names the available ids — never
 * directories. Also said when a project NAME is passed where the id belongs.
 */
export function projectNotInWorkspaceMessage(ws: WorkspaceRecord, id: string): string {
  const ids = ws.projects.map((p) => p.id).join(', ') || '(none)';
  return `project '${id}' is not registered in workspace '${ws.name}'; available ids: ${ids}`;
}

/**
 * M31 transport middleware — mounted at `/api/projects/:id`. Resolves the
 * project from the URL prefix, takes its context — ready from the cache, or
 * at the end of its build (preceded by the activation when the project needs
 * one), which the request waits for (M31 `l4txpfx0`, `m31ctx001`) — and
 * dispatches into the per-context router (Express strips the mount path, so
 * ctx routers are mounted `/api`-less).
 *
 * - unknown id → 404 PROJECT_NOT_IN_WORKSPACE, before any handler — and the
 *   same refusal for a request that waited for a project detached meanwhile
 *   (M31 `xocjjal4`). 2.1.90: this envelope is what the health-check of every
 *   `server-delegating` `c4s` command (M11 `euyb84yv`) reads as "the server
 *   does not serve this project in this workspace" — keep its status and code.
 * - failed build → 500 PROJECT_BUILD_FAILED for that project only, the cause
 *   in the envelope's message; the process keeps serving the rest
 */
export function projectDispatchMiddleware(
  registry: WorkspaceRegistry,
  workspace: WorkspaceRecord,
  cache: ProjectContextCache,
): RequestHandler {
  return async (req, res, next) => {
    const id = req.params.id ?? '';
    const notInWorkspace = () =>
      res.status(404).json({
        error: {
          code: 'PROJECT_NOT_IN_WORKSPACE',
          message: projectNotInWorkspaceMessage(registry.getWorkspace(workspace.name) ?? workspace, id),
        },
      });
    const project = registry.getProject(workspace, id);
    if (!project) return notInWorkspace();
    try {
      const ctx = await cache.get(project);
      ctx.router(req, res, next);
    } catch (err) {
      if (err instanceof ProjectRemovedError) return notInWorkspace();
      res.status(500).json({
        error: { code: 'PROJECT_BUILD_FAILED', message: err instanceof Error ? err.message : String(err) },
      });
    }
  };
}
