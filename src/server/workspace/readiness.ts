import { overlayLoadVerdict } from '../core/plugin-host/base-packages.js';
import type { WorkspaceReadinessProject } from '../../shared/workspace-readiness.js';
import type { ProjectContextCache } from './context-cache.js';
import { toProjectPath } from './home-workspace.js';
import { gitToplevelSync } from './project-repo.js';
import type { WorkspaceRegistry } from './registry.js';
import type { ProjectRecord, WorkspaceRecord } from './types.js';

export interface WorkspaceReadinessDeps {
  registry: Pick<WorkspaceRegistry, 'getWorkspace' | 'getProjectTrust'>;
  workspace: WorkspaceRecord;
  cache: ProjectContextCache;
  /** The root of the git work tree a directory lies in (`null` outside any) — injectable for tests. */
  repoRoot?: (dir: string) => string | null;
}

export interface WorkspaceReadinessOutcome {
  /** `false` when a project ended in a failed build or with a negative overlay verdict. */
  ready: boolean;
  projects: WorkspaceReadinessProject[];
  warnings: string[];
}

/**
 * 2.1.116 (M31 `m06sqld7`): the workspace readiness — one call that brings the
 * projects of the home's repository to the ready state and says whether it
 * worked. It runs in the server process and is not an operation on the
 * specification (no record in the operation catalog).
 *
 * - **Scope.** The projects whose directory lies in the git repository of the
 *   workspace's home. A project outside it is skipped with a warning.
 *   ASSUMPTION — a registry workspace (no home) has no home repository: every
 *   project of its composition is in scope, and its `path` is its directory.
 * - **Waiting.** It waits until every project in scope has left the states
 *   «queued» and «building» (M31 `m31ctx001`). It first reads the workspace's
 *   project states (`readStates`), so a failed build past its window goes back
 *   to the queue and is tried again, as for any read of those states.
 * - **Activation.** A project in «needs activation» is activated and built —
 *   the third path to the activation (M01 `dsh8ezbz`). The wait goes through
 *   the cache's request (`get`), which activates a project in that state;
 *   nothing here opens a browser (M01 `rrtctg82`).
 * - **Plugins.** For a project with trust in its plugins, the overlay load
 *   verdict (M33 `854vqiup`) is read off its ready context's overlay records.
 * - **Outcome.** A failed build or a negative overlay verdict makes the
 *   outcome not ready; the list of projects and their states comes either way.
 */
export async function workspaceReadiness(deps: WorkspaceReadinessDeps): Promise<WorkspaceReadinessOutcome> {
  const { registry, cache } = deps;
  const repoRoot = deps.repoRoot ?? gitToplevelSync;
  const view = registry.getWorkspace(deps.workspace.name) ?? deps.workspace;
  const home = view.home;
  const warnings: string[] = [];

  const inScope: Array<{ project: ProjectRecord; path: string }> = [];
  const homeRepo = home !== undefined ? repoRoot(home) : null;
  for (const project of view.projects) {
    if (home === undefined) {
      inScope.push({ project, path: project.cwd });
      continue;
    }
    const projectPath = relativePath(home, project.cwd);
    const projectRepo = repoRoot(project.cwd);
    if (homeRepo === null || projectRepo === null || projectRepo !== homeRepo) {
      warnings.push(
        `project '${project.id}' (${projectPath}) does not lie in the git repository of the workspace's home; readiness skipped it`,
      );
      continue;
    }
    inScope.push({ project, path: projectPath });
  }

  // The read of the workspace's project states: a failed build past its window goes back to the queue.
  cache.readStates();

  const settled = await Promise.all(inScope.map(async (item) => ({ ...item, ...(await settle(cache, item.project)) })));

  const projects: WorkspaceReadinessProject[] = [];
  let ready = true;
  for (const { project, path, state, reason } of settled) {
    if (state === undefined) {
      // The project left the workspace while readiness waited for it.
      warnings.push(`project '${project.id}' (${path}) left the workspace while readiness waited for it`);
      continue;
    }
    const row: WorkspaceReadinessProject = { projectId: project.id, path, state };
    if (state === 'failed' && reason !== undefined) row.reason = reason;
    if (state !== 'ready') ready = false;
    if (state === 'ready' && registry.getProjectTrust(view, project.id) === true) {
      const ctx = cache.getLive(project.id);
      if (ctx) {
        // An overlay record without `layer` is still an overlay package (the
        // route adds the layer the same way, `pluginHostRouter`).
        const records = (ctx.overlayRecords ?? []).map((r) => ({ ...r, layer: r.layer ?? ('overlay' as const) }));
        row.overlayVerdict = overlayLoadVerdict(records) ? 'positive' : 'negative';
        if (row.overlayVerdict === 'negative') ready = false;
      }
    }
    projects.push(row);
  }
  return { ready, projects, warnings };
}

/**
 * Wait for one project to leave «queued» and «building»: the cache's request
 * waits for the build in progress, activates a project in «needs activation»
 * and answers a failed build (in its window) with its cause. A project that
 * is still (or again — an invalidation) queued or building is waited for
 * again. `state: undefined` — the project left the cache (detached, or the
 * process shuts down).
 */
async function settle(
  cache: ProjectContextCache,
  project: ProjectRecord,
): Promise<{ state: WorkspaceReadinessProject['state'] | undefined; reason?: string }> {
  for (;;) {
    let reason: string | undefined;
    try {
      await cache.get(project);
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    const state = cache.peekStates().get(project.id);
    if (state !== 'queued' && state !== 'building') return { state, reason };
  }
}

/** The project's relative path from `workspace.json`; the directory itself when it is not inside the home. */
function relativePath(home: string, cwd: string): string {
  try {
    return toProjectPath(home, cwd);
  } catch {
    return cwd;
  }
}
