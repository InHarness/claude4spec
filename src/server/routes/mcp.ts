/**
 * The two MCP mount points.
 *
 * | path | posture | where the project comes from |
 * |---|---|---|
 * | `/api/projects/:id/mcp` | `project-bound` | the `project` argument of each call, defaulting to the URL `:id` |
 * | `/api/workspace/mcp` | `workspace-bound` | the `project` argument of EACH call — no default |
 *
 * 2.1.167 (M12 `np1dkobs`): BOTH mounts render every `project`-scoped tool with
 * the same optional `project` parameter (`bindProjectPerCall`). On the
 * project-bound mount it defaults to the URL `:id`, and naming another project
 * of the workspace reads that project: the call waits for its build and
 * activates it like a request under the project prefix, with no admissibility
 * step (that is channel `internal`'s, M31 `bblc0pf2`) and whatever the pinned
 * project's type — `cross-project-read` or not. Refusals are tool-level and
 * only mapped here (M12 `olc5ibpt`): `PROJECT_NOT_IN_WORKSPACE` (an id outside
 * the workspace, with the list of ids), `PROJECT_BUILD_FAILED`, and `NOT_FOUND`
 * for a tool the target project's surface lacks.
 *
 * On the workspace-bound mount the connection itself carries no project (M12
 * `np1dkobs`, `y23ztuxm`): one session addresses different projects on
 * different calls, every `project`-scoped tool takes a `project` argument
 * (registry `id`), and `workspace`-scoped ones (`list_projects`, `ask`) need
 * none. `?project=` on its URL is a COMPATIBILITY SHIM for configs generated
 * before 2.1.28 — it must name a project of the workspace, and it fills the
 * argument when a call omits it. New configs do not carry it.
 *
 * Both carry the same protocol and the same catalog. The only difference is
 * whether the project parameter has a default, which is exactly how the release
 * describes the pair — so the workspace mount does not offer a narrower surface,
 * it offers the same one with nothing filled in for you.
 *
 * **`project-bound` is a parameter default, not a permission boundary.** A
 * connection pinned to one project can still call `workspace`-scoped operations,
 * `list_projects` first among them. Without that the project-scoped catalog would
 * be unreachable from outside: a caller cannot name a project it cannot list.
 *
 * The project-bound mount lives INSIDE the per-project router deliberately. That
 * puts it behind `projectDispatchMiddleware`, which already answers
 * `404 PROJECT_NOT_IN_WORKSPACE` for an unknown `:id` and
 * `500 PROJECT_BUILD_FAILED` for a project whose build fails — the two codes this
 * release adds to the external catalog — and already resolves the context through
 * the cache on every request: a call during a rebuild waits for the successor,
 * and a call on a project detached meanwhile is refused as one outside the
 * workspace (M31 `xocjjal4`).
 */

import { Router } from 'express';
import type { Request } from 'express';
import type { ChatContextType } from '../../shared/entities.js';
import { mcpRequestHandler, releaseMcpSessionSurfaces } from '../mcp/http-mount.js';
import {
  bindProjectPerCall,
  composeExternalSurface,
  composeWorkspaceScopedSurface,
  type ExternalSurface,
  type ExternalSurfaceDeps,
  type ProjectCallTarget,
} from '../mcp/surface.js';
import { MCP_CHANNEL_PROFILE_NAMES } from '../operations/profiles.js';
import { listProjects } from '../workspace/list-projects.js';
import { moduleMounted } from '../project-types/module-requirements.js';
import { ProjectRemovedError, type ProjectContextCache } from '../workspace/context-cache.js';
import type { WorkspaceRegistry } from '../workspace/registry.js';
import type { ProjectRecord, WorkspaceRecord } from '../workspace/types.js';

/** What a call's target needs of a project's context: its capabilities and its surface. */
export interface McpTargetContext {
  capabilities?: ReadonlySet<string>;
  mcpSurfaceDeps(profile: ChatContextType): ExternalSurfaceDeps;
}

/**
 * Where a mount finds the project a call's `project` names: the workspace's
 * projects (read per call) and that project's context — through the M31 cache,
 * which waits for the build and activates the project, the semantics of a
 * request under the project prefix (M12 `np1dkobs`).
 */
export interface McpProjectTargets {
  workspaceName(): string;
  projects(): readonly ProjectRecord[];
  contextOf(project: ProjectRecord): Promise<McpTargetContext>;
}

/** Ids only, never directories — the same message at handshake and per call. */
function notFoundMessageIn(workspaceName: string, projects: readonly ProjectRecord[], selector: string): string {
  const ids = projects.map((p) => p.id).join(', ') || '(none)';
  return selector === ''
    ? `pass \`project\` (a project id) on this call; available ids in workspace '${workspaceName}': ${ids}`
    : `project '${selector}' is not registered in workspace '${workspaceName}' (pass the project id, not its name); available ids: ${ids}`;
}

/**
 * One call's target, by registry `id` ONLY (M31 `2eyrx9es`). Every failure is
 * TOOL-level — the session stays usable for the next call to a different
 * project. Shared by both mounts.
 */
async function resolveProjectTarget(
  targets: McpProjectTargets,
  id: string,
  profile: ChatContextType,
): Promise<ProjectCallTarget> {
  const notFound = () => notFoundMessageIn(targets.workspaceName(), targets.projects(), id);
  const project = id === '' ? null : (targets.projects().find((p) => p.id === id) ?? null);
  if (!project) return { ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: notFound() };
  try {
    const ctx = await targets.contextOf(project);
    // ASSUMPTION:dev-0895 — a project without M12 answers as one outside the
    // workspace's MCP reach: the same refusal code, its own message.
    if (!externalMcpMounted(ctx)) {
      return {
        ok: false,
        code: 'PROJECT_NOT_IN_WORKSPACE',
        message: `project '${project.id}' has no External MCP: its type lacks the capability 'pages'`,
      };
    }
    return { ok: true, projectId: project.id, surface: composeExternalSurface(ctx.mcpSurfaceDeps(profile)) };
  } catch (err) {
    // Detached while this call waited for its build (M31 `xocjjal4`): the
    // refusal of a project outside the workspace, not a failed build.
    if (err instanceof ProjectRemovedError) {
      return { ok: false, code: 'PROJECT_NOT_IN_WORKSPACE', message: notFound() };
    }
    return { ok: false, code: 'PROJECT_BUILD_FAILED', message: err instanceof Error ? err.message : String(err) };
  }
}

/** The binding a project-bound session is pinned to. */
const projectBinding = (projectId: string) => `project:${projectId}`;

/**
 * The project-bound mount of ONE context. `releaseSurfaces` is called by that
 * context on its release: the sessions still holding the surface composed from
 * it drop it, so an idle connection does not keep the released context
 * reachable (carried U6 rev-0001); the next request re-syncs from the
 * successor. A session that already re-synced to the successor is left alone —
 * a retired context is disposed late, once its last turn ends.
 */
export type ProjectMcpRouter = Router & { releaseSurfaces(): void };

/**
 * `/api/projects/:id/mcp` — mounted on the per-project router.
 *
 * `targets` reaches the OTHER projects of the workspace a call's `project` may
 * name; absent (hand-built rigs) = only this project is reachable, and any
 * other id answers `PROJECT_NOT_IN_WORKSPACE`.
 */
export function projectMcpRouter(
  packageVersion: string,
  projectId: string,
  surfaceDeps: (profile: ChatContextType) => ExternalSurfaceDeps,
  targets?: McpProjectTargets,
): ProjectMcpRouter {
  const router = Router();
  /**
   * A call's target: its own `project`, else the URL `:id` (the parameter's
   * default on this mount). This project resolves to its own surface without a
   * round trip through the cache — the dispatch middleware already did that
   * for this request.
   */
  const resolveTarget = async (selector: string | undefined, profile: ChatContextType): Promise<ProjectCallTarget> => {
    const id = selector ?? projectId;
    if (id === projectId) return { ok: true, projectId, surface: composeExternalSurface(surfaceDeps(profile)) };
    if (!targets) {
      return {
        ok: false,
        code: 'PROJECT_NOT_IN_WORKSPACE',
        message: `project '${id}' is not reachable from this connection; available ids: ${projectId}`,
      };
    }
    return resolveProjectTarget(targets, id, profile);
  };
  // One token per context (this router is built once per build): what a session
  // remembers about the surface it holds, without holding the context.
  const owner = Symbol(`mcp-surface:${projectId}`);
  const handler = mcpRequestHandler({
    packageVersion,
    owner,
    // The project is already resolved — this router only exists inside a built
    // context. Re-reading it per request is the middleware's job, and it has
    // done it before this line runs.
    // The project's own surface, re-rendered with the per-call `project`
    // (2.1.167, M12 `np1dkobs`) — defaulting to this project.
    surface: async (_req, profile) =>
      bindProjectPerCall(composeExternalSurface(surfaceDeps(profile)), (selector) => resolveTarget(selector, profile)),
    /**
     * The PROJECT ID, not a constant.
     *
     * This originally returned the literal `'project-bound'`, reasoning that a
     * router instance belongs to one project so every request through it is
     * bound to the same thing. That is true of the router and false of the
     * check: `SESSIONS` is module-global and keyed only by session id, so a
     * session opened on project A's router could be replayed against project
     * B's — a DIFFERENT router instance, whose constant compared equal. The
     * whole pin was a no-op on this mount, which is the one most clients use.
     */
    binding: () => projectBinding(projectId),
  });
  router.post('/', handler);
  router.get('/', handler);
  router.delete('/', handler);
  return Object.assign(router, {
    releaseSurfaces: () => releaseMcpSessionSurfaces(projectBinding(projectId), owner),
  });
}

export interface WorkspaceMcpDeps {
  registry: WorkspaceRegistry;
  workspace: WorkspaceRecord;
  cache: ProjectContextCache;
  packageVersion: string;
}

function freshWorkspace(deps: WorkspaceMcpDeps): WorkspaceRecord {
  return deps.registry.getWorkspace(deps.workspace.name) ?? deps.workspace;
}

/**
 * Resolve a project selector against the workspace — by registry `id` ONLY
 * (2.1.0). The id is the value `list_projects` and `<workspace_projects>` hand
 * out; a display name is never a selector, so passing one is refused with the
 * list of available ids.
 */
function findProject(deps: WorkspaceMcpDeps, selector: string) {
  return freshWorkspace(deps).projects.find((p) => p.id === selector) ?? null;
}

/** Ids only, never directories — the same message at handshake and per call. */
function notFoundMessage(deps: WorkspaceMcpDeps, selector: string): string {
  const fresh = freshWorkspace(deps);
  return notFoundMessageIn(fresh.name, fresh.projects, selector);
}

/**
 * 2.1.89 (M12 `umup8tps`): M12 exists only in a project whose type has `pages`.
 * The workspace mount does not reach a project without it — neither as a call's
 * target nor as the catalog it advertises. Absent set (rigs) = mounted.
 */
function externalMcpMounted(ctx: { capabilities?: ReadonlySet<string> }): boolean {
  return ctx.capabilities === undefined || moduleMounted(ctx.capabilities, 'M12');
}

/** The `?project=` compat default, trimmed; `''` when absent. */
function urlDefault(req: Request): string {
  const raw = req.query.project;
  return typeof raw === 'string' ? raw.trim() : '';
}

/** `/api/workspace/mcp` — mounted on the workspace router. */
export function workspaceMcpRouter(deps: WorkspaceMcpDeps): Router {
  const router = Router();

  const targets: McpProjectTargets = {
    workspaceName: () => freshWorkspace(deps).name,
    projects: () => freshWorkspace(deps).projects,
    contextOf: (project) => deps.cache.get(project),
  };

  /**
   * One call's target: the call's own `project`, else the URL compat default.
   * Every failure is TOOL-level — the session stays usable for the next call
   * to a different project.
   */
  const resolveTarget = async (
    selector: string | undefined,
    fallback: string,
    profile: ChatContextType,
  ): Promise<ProjectCallTarget> => resolveProjectTarget(targets, selector ?? fallback, profile);

  const handler = mcpRequestHandler({
    packageVersion: deps.packageVersion,
    surface: async (req: Request, profile, previous) => {
      const fallback = urlDefault(req);
      // The compat default must still name a project of this workspace — an
      // old config pointing at a migrated id fails loudly at the handshake
      // rather than on every call.
      if (fallback !== '' && !findProject(deps, fallback)) return null;
      const workspaceScoped = composeWorkspaceScopedSurface({
        profile,
        listProjects: () => listProjects(freshWorkspace(deps)),
        workspaceName: deps.workspace.name,
      });
      const bind = (surface: ExternalSurface) =>
        bindProjectPerCall(surface, (selector) => resolveTarget(selector, fallback, profile), workspaceScoped);

      /**
       * What the session ADVERTISES: the catalog of a template project — the
       * compat default if there is one, else the workspace's first project.
       * Host-owned tools are the same in every project; a plugin active only in
       * another project is not advertised, and a call naming a project that
       * lacks an advertised tool answers NOT_FOUND.
       *
       * ASSUMPTION:dev-0805 — the profile gate (M12 `ikg2bklu`) is decided for
       * the WORKSPACE, not for whichever project happens to be the template: a
       * template whose registry does not hold the session's profile (`brief`/
       * `patch` in a project without `briefs`) is passed over for the next
       * project, in workspace order, that does. When no project of the
       * workspace holds it, the surface carries the union of the projects'
       * profiles, so the mount refuses the handshake at set-up. A call that
       * targets a project without `briefs` then answers NOT_FOUND, the same as
       * any tool that project's catalog lacks.
       *
       * A template that fails to build does not break the session: an
       * established one keeps what it advertises (its handlers resolve per call
       * and report PROJECT_BUILD_FAILED there, where it belongs); a handshake
       * degrades to the workspace-scoped tools.
       */
      const fresh = freshWorkspace(deps);
      const preferred = findProject(deps, fallback);
      const candidates = preferred ? [preferred, ...fresh.projects.filter((p) => p !== preferred)] : fresh.projects;
      const known = new Set<string>();
      let built = false;
      for (const project of candidates) {
        let surface: ExternalSurface;
        try {
          const ctx = await deps.cache.get(project);
          if (!externalMcpMounted(ctx)) continue;
          surface = composeExternalSurface(ctx.mcpSurfaceDeps(profile));
        } catch {
          continue;
        }
        built = true;
        if (!surface.profiles || (surface.profiles as readonly string[]).includes(profile)) return bind(surface);
        for (const p of surface.profiles) known.add(p);
      }
      if (built) {
        // No project of the workspace holds this profile: refused at set-up.
        return { ...workspaceScoped, profiles: MCP_CHANNEL_PROFILE_NAMES.filter((p) => known.has(p)) };
      }
      if (candidates.length > 0 && previous && previous.tools.length > 0) return previous;
      return workspaceScoped;
    },
    /**
     * The WORKSPACE, namespaced so it can never equal the project mount's
     * `project:<id>` — the two mounts share one process-wide session registry.
     * The compat default is part of it: a session opened with one default must
     * not have it swapped by a later request's query string.
     */
    binding: (req) => `workspace:${deps.workspace.name}#default:${urlDefault(req)}`,
    notFoundMessage: (req) => notFoundMessage(deps, urlDefault(req)),
  });
  router.post('/', handler);
  router.get('/', handler);
  router.delete('/', handler);
  return router;
}
