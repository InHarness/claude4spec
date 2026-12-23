import { Router, type Response } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readPeerConfigSummary } from './peer-config.js';
import { forgetDbSlot } from '../db/index.js';
import { workspaceMcpRouter } from '../routes/mcp.js';
import { readPackageVersion } from '../../bin/c4s/package-version.js';
import { ProjectPathModeError, WorkspaceHomeNotProjectError } from './bootstrap.js';
import { ProjectTypeError } from '../project-types/resolve.js';
import {
  canonicalPath,
  isInsideBoundary,
  ProjectPathError,
  workspaceCompositionMessage,
  workspaceFileRepoPath,
  type WorkspaceCompositionAction,
} from './home-workspace.js';
import { projectlessGit } from '../services/git.js';
import type {
  CreateDirectoryResponse,
  DirectoryEntry,
  DirectoryListingResponse,
  WorkspaceFsErrorCode,
} from '../../shared/workspace-fs.js';
import { assertProjectInRepo, ProjectNotInRepoError } from './project-repo.js';
import { httpStatusForCode } from '../operations/error-codes.js';
import type { WorkspaceResponse } from '../../shared/workspace-response.js';
import type { WorkspaceNotReadyError, WorkspaceReadinessResponse } from '../../shared/workspace-readiness.js';
import { workspaceReadiness } from './readiness.js';
import type {
  AddProjectResponse,
  ProjectTypeListResponse,
  RemoveProjectResponse,
  WorkspaceCompositionGitPush,
  WorkspaceCompositionGitSync,
} from '../../shared/project-types.js';
import { hostProjectTypeRegistry, typeItemsOf, type ProjectTypeRegistry } from '../project-types/registry.js';
import { compareProjectNames } from '../../shared/project-order.js';

const pexec = promisify(execFile);
import type { ProjectContextCache } from './context-cache.js';
import { ProjectNestedError, WorkspaceEntryGoneError, type WorkspaceRegistry } from './registry.js';
import type { ProjectRecord, WorkspaceRecord } from './types.js';

export interface WorkspaceRoutesDeps {
  registry: WorkspaceRegistry;
  workspace: WorkspaceRecord;
  cache: ProjectContextCache;
  mode: 'dev' | 'prod';
  /**
   * Registration with activation (`POST /api/workspace/projects`): the M01
   * activation's file steps, the registration and the legacy-db move. The CLI
   * start does not use it — the start registers no project (its `--cwd` names
   * a workspace home); the projects of the workspace are built in the
   * background after listen.
   */
  /** 2.1.77: `projectType` — the type from the new-project path; absent = the existing-directory path. */
  activateProject: (cwd: string, projectType?: string) => Promise<ProjectRecord>;
  /**
   * 2.1.77 (M31 `gofah0an`): the project-type registry the UI listing reads the
   * type's name from. Absent = the host registry.
   */
  types?: ProjectTypeRegistry;
}

/**
 * M31 process-level routes (informal — no spec entities yet, per brief):
 * health, workspace introspection, project registration/removal. Mounted at
 * `/api` BEFORE the `/api/projects/:id` dispatch middleware.
 */
export function workspaceRouter(deps: WorkspaceRoutesDeps): Router {
  const { registry, workspace, cache, mode } = deps;
  const types = deps.types ?? hostProjectTypeRegistry();
  const router = Router();

  /**
   * 0.2.13 `workspace-bound` MCP. Registered FIRST so `/workspace/mcp` is
   * matched before any later `/workspace/...` pattern could shadow it.
   *
   * Same catalog as the project-bound mount; the difference is that the project
   * parameter has no default here — every project-scoped call names its project
   * in its `project` argument (`?project=` survives only as a compat default).
   */
  router.use('/workspace/mcp', workspaceMcpRouter({
    registry,
    workspace,
    cache,
    packageVersion: readPackageVersion(),
  }));

  // UI surface (switcher, /welcome, RemoveProjectResponse): the display name
  // comes from the project's config.json, falling back to the id. `path` stays
  // here deliberately — this is the UI, not an agent channel.
  // 2.1.60 (M31 `m31ctx001`): this is the read of the workspace's project
  // states — not a request to any project. It leaves the build queue's order
  // alone; a project whose failed build is past its window goes back to the
  // end of the queue (`readStates`). ASSUMPTION:dev-0004 — this listing (GET
  // /api/workspace, and the DELETE answer) is that read; `list_projects` is not.
  // 2.1.77 (M31 L4 todo, `gofah0an`): each row carries the type from the copy
  // in the project record (absent = `spec`) and the type's name from the type
  // registry — `null` for a slug the current version does not know, which the
  // Welcome screen shows as an unavailable row (ASSUMPTION:dev-0803).
  const serializeProjects = (ws: WorkspaceRecord) => {
    const states = cache.readStates();
    return ws.projects.map((p) => {
      const projectType = p.projectType ?? 'spec';
      const entry = types.get(projectType);
      return {
        ...p,
        name: readPeerConfigSummary(p.cwd).name ?? p.id,
        live: states.get(p.id) === 'ready',
        projectType,
        projectTypeName: entry?.name ?? null,
        // 2.1.199 (M66 `9n0avtp1`): the type's capability set, so a workspace
        // screen (Remote Runs) can drop a link to a project screen the project
        // has no capability for; `null` for a slug the version does not know.
        // 2.2.8: the type's subjects and switches (`capabilities.subjects` +
        // `capabilities.switches`), as before the reshape of the entry.
        capabilities: entry ? typeItemsOf(entry) : null,
      };
    });
  };

  /**
   * 2.1.199 (M31 `xrgmq6y3`, `xukg6b31`): the commit and push of the
   * composition change a user action in the interface made (add, detach,
   * purge) — called after the registry write, once its file lock is released.
   * Only a workspace whose home lies in a git repository (the workspace
   * repository, M28 `bd8ffw6w`); otherwise both fields are `null`. The commit
   * carries `workspace.json` alone, with the verbatim subject and the
   * `C4s-Workspace` trailer. Best-effort: never throws, never undoes the
   * registry operation — the outcome rides the answer.
   */
  const commitComposition = async (
    action: WorkspaceCompositionAction,
    project: ProjectRecord,
    name: string,
  ): Promise<{ gitSync: WorkspaceCompositionGitSync | null; gitPush: WorkspaceCompositionGitPush | null }> => {
    const home = workspace.home;
    if (home === undefined) return { gitSync: null, gitPush: null };
    try {
      const found = await projectlessGit.repoRoot(home);
      if (found.status === 'not-a-repo') return { gitSync: null, gitPush: null };
      if (found.status === 'error') return { gitSync: { status: 'error', message: found.message }, gitPush: null };
      const file = workspaceFileRepoPath(home, found.root);
      if (file === null) return { gitSync: null, gitPush: null };
      const result = await projectlessGit.commitWorkspaceComposition(found.root, {
        paths: [file],
        ...workspaceCompositionMessage(action, name, project.id),
      });
      const branch = result.gitSync.status === 'committed' ? result.gitSync.branch : undefined;
      return {
        gitSync: result.gitSync,
        gitPush: result.gitPush === null ? null : { ...result.gitPush, ...(branch !== undefined ? { branch } : {}) },
      };
    } catch (err) {
      return { gitSync: { status: 'error', message: err instanceof Error ? err.message : String(err) }, gitPush: null };
    }
  };

  router.get('/health', (_req, res) => {
    res.json({ ok: true, mode, workspace: workspace.name });
  });

  // 2.1.58 (endpoint `get-api-workspace`): `WorkspaceResponse` — name, kind
  // and the last opened project (`null` when it is not in the view any more) —
  // read from the view, nothing written. The remaining fields are the UI's
  // project listing, which has no route of its own yet (M31 L4 todo):
  // ASSUMPTION:dev-0601.
  router.get('/workspace', (_req, res) => {
    const fresh = registry.getWorkspace(workspace.name) ?? workspace;
    const lastOpenedProject =
      fresh.lastOpenedProject !== undefined && fresh.projects.some((p) => p.id === fresh.lastOpenedProject)
        ? fresh.lastOpenedProject
        : null;
    const body: WorkspaceResponse = {
      name: fresh.name,
      kind: fresh.home !== undefined ? 'home' : 'registry',
      lastOpenedProject,
    };
    res.json({
      ...body,
      mode: fresh.mode,
      defaultPort: fresh.defaultPort,
      lastOpened: fresh.lastOpened,
      projects: serializeProjects(fresh),
    });
  });

  // 2.1.116 (endpoint `get-api-workspace-readiness`, M31 `m06sqld7`): the
  // workspace readiness — outside the project prefix, its subject is the whole
  // workspace. Answers once no project of the home's repository is queued or
  // building; a project needing activation is activated (no browser opens).
  // A failed build or a negative overlay verdict → 409 WORKSPACE_NOT_READY
  // with every project and its state.
  router.get('/workspace/readiness', async (_req, res, next) => {
    try {
      const outcome = await workspaceReadiness({ registry, workspace, cache });
      if (outcome.ready) {
        const body: WorkspaceReadinessResponse = { projects: outcome.projects, warnings: outcome.warnings };
        return res.status(200).json(body);
      }
      const notReady = outcome.projects
        .filter((p) => p.state !== 'ready' || p.overlayVerdict === 'negative')
        .map((p) => (p.state === 'ready' ? `${p.projectId} (overlay verdict negative)` : `${p.projectId} (${p.state})`));
      const body: WorkspaceNotReadyError = {
        error: `the workspace is not ready: ${notReady.join(', ')}`,
        code: 'WORKSPACE_NOT_READY',
        projects: outcome.projects,
        warnings: outcome.warnings,
      };
      res.status(httpStatusForCode(body.code)).json(body);
    } catch (err) {
      next(err);
    }
  });

  router.get('/workspaces', (_req, res) => {
    res.json({
      workspaces: registry.listWorkspaces().map((w) => ({
        name: w.name,
        mode: w.mode,
        defaultPort: w.defaultPort,
        lastOpened: w.lastOpened,
        projectCount: w.projects.length,
        current: w.name === workspace.name,
      })),
    });
  });

  // Decision #11 (0.1.57): server-side directory browser (2.1.77: the
  // `DirectoryList` of the create-project page and of `DirectoryPickerModal`). Lists ONLY subdirectories (files skipped) under `path`; absent
  // `path` starts at the workspace's home directory when it has one (2.1.58),
  // otherwise at the process CWD; a leading `~` expands to the user's home.
  // Operates on the host filesystem, hence workspace scope (outside any project
  // prefix). ENOENT/EACCES (or any read error) → 400 shown inline under the
  // list — the server never crashes on a bad path.
  // 2.1.134 (M31 `6zx6i9m4`, DTO `directory-listing-response`): bounded. The
  // boundary is `boundary` (inside the workspace boundary), else the workspace
  // home, else none; all on canonical paths. A `path` or `boundary` outside →
  // 400 FS_PATH_OUTSIDE_BOUNDARY. Hidden entries and entries whose canonical
  // path leaves the boundary are not listed; `parent` is `null` at the boundary.
  router.get('/workspace/fs', (req, res) => {
    const bounded = resolveBoundary(workspace, req.query.boundary);
    if ('refusal' in bounded) return refuseFs(res, bounded.refusal);
    const boundary = bounded.boundary;
    const raw = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const target =
      raw === ''
        ? canonicalPath(bounded.narrowed ? boundary! : (workspace.home ?? process.cwd()))
        : canonicalPath(expandHome(raw));
    if (!isInsideBoundary(target, boundary)) {
      return refuseFs(res, outsideBoundary(target, boundary));
    }
    try {
      const entries: DirectoryEntry[] = [];
      for (const e of fs.readdirSync(target, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        if (!e.isDirectory() && !e.isSymbolicLink()) continue;
        const child = path.join(target, e.name);
        if (e.isSymbolicLink()) {
          // A symlink is listed only when it leads to a directory inside the boundary.
          let real: string;
          try {
            real = fs.realpathSync(child);
            if (!fs.statSync(real).isDirectory()) continue;
          } catch {
            continue;
          }
          if (!isInsideBoundary(real, boundary)) continue;
        }
        entries.push({ name: e.name, path: child });
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      const up = path.dirname(target);
      const parent = up === target || target === boundary ? null : up;
      const body: DirectoryListingResponse = { path: target, boundary, parent, entries };
      res.json(body);
    } catch (err) {
      res.status(400).json({
        error: {
          code: 'VALIDATION',
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  });

  // 2.1.134 (M31 `6zx6i9m4`, endpoint `post-api-workspace-fs`): one directory
  // of a one-segment name in an existing parent, never recursive; the same
  // boundary as the listing. 201 { path } — the new directory's canonical path.
  // Refusals: FS_NAME_INVALID (empty, `.`, `..`, a separator, a leading dot),
  // FS_PATH_OUTSIDE_BOUNDARY (parent or boundary outside), 409 FS_ENTRY_EXISTS,
  // VALIDATION (a malformed body, a parent missing or without permission). It
  // sits on this router next to the listing, behind the same access as the
  // rest of the workspace surface (M31 `m31dec001`).
  router.post('/workspace/fs', (req, res) => {
    const rawPath: unknown = req.body?.path;
    const name: unknown = req.body?.name;
    const rawBoundary: unknown = req.body?.boundary;
    if (typeof rawPath !== 'string' || rawPath.trim() === '' || typeof name !== 'string') {
      return res.status(400).json({
        error: { code: 'VALIDATION', message: 'path must be a non-empty string and name a string' },
      });
    }
    if (rawBoundary !== undefined && rawBoundary !== null && typeof rawBoundary !== 'string') {
      return res.status(400).json({ error: { code: 'VALIDATION', message: 'boundary must be a string' } });
    }
    const nameRefusal = invalidDirectoryName(name);
    if (nameRefusal) return refuseFs(res, { status: 400, code: 'FS_NAME_INVALID', message: nameRefusal });
    const bounded = resolveBoundary(workspace, rawBoundary ?? undefined);
    if ('refusal' in bounded) return refuseFs(res, bounded.refusal);
    const boundary = bounded.boundary;
    const parent = canonicalPath(expandHome(rawPath.trim()));
    if (!isInsideBoundary(parent, boundary)) return refuseFs(res, outsideBoundary(parent, boundary));
    const target = path.join(parent, name);
    if (!isInsideBoundary(target, boundary)) return refuseFs(res, outsideBoundary(target, boundary));
    try {
      if (!fs.statSync(parent).isDirectory()) {
        return res.status(400).json({ error: { code: 'VALIDATION', message: `not a directory: ${parent}` } });
      }
      fs.mkdirSync(target);
      const body: CreateDirectoryResponse = { path: fs.realpathSync(target) };
      res.status(201).json(body);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'EEXIST') {
        return refuseFs(res, { status: 409, code: 'FS_ENTRY_EXISTS', message: `${target} already exists` });
      }
      res.status(400).json({
        error: { code: 'VALIDATION', message: err instanceof Error ? err.message : String(err) },
      });
    }
  });

  // 0.2.106 (M49): `AddProjectResponse` is `{ projectId }` — the UI navigates to
  // `/p/<projectId>/`. The target must already be a readable+writable directory:
  // a missing or unreachable path is the user's typo, answered inline in the
  // modal as `400 VALIDATION`, never created on their behalf and never a 500.
  // So is a workspace home (2.1.58, M01 `7yzhxgmw`): the activation refuses it
  // before anything is written or registered. (No path creates a project
  // directory: the CLI start registers no project at all.) In a workspace with
  // a home (M31 `m31boot01`) a directory outside the home and the home itself
  // are refused before anything is written, as `400` with their own codes
  // (PROJECT_PATH_OUTSIDE_HOME / PROJECT_PATH_IS_HOME) — ASSUMPTION:dev-0602.
  router.post('/workspace/projects', async (req, res, next) => {
    const cwd = req.body?.cwd;
    if (typeof cwd !== 'string' || cwd.trim() === '' || !path.isAbsolute(cwd)) {
      return res.status(400).json({
        error: { code: 'VALIDATION', message: 'cwd must be an absolute path' },
      });
    }
    // 2.1.77 (`add-project-request`): `projectType` present = the new-project
    // path, absent = the existing-directory path. A non-string is a typo.
    const projectType: unknown = req.body?.projectType;
    if (projectType !== undefined && (typeof projectType !== 'string' || projectType.trim() === '')) {
      return res.status(400).json({
        error: { code: 'VALIDATION', message: 'projectType must be a project-type slug' },
      });
    }
    const target = path.resolve(cwd);
    const unusable = unusableDirectoryReason(target);
    if (unusable) {
      return res.status(400).json({ error: { code: 'VALIDATION', message: unusable } });
    }
    try {
      // 2.1.111 (M31 `bzgfftsf`): a directory outside any git repository is
      // refused PROJECT_NOT_IN_REPO on both paths, before the activation writes
      // anything and before the registry is written.
      await assertProjectInRepo(target);
      const project = await deps.activateProject(target, projectType as string | undefined);
      // 2.1.60 (M31 `m31boot01`): the registered project joins the background
      // build queue — it builds without waiting for a request.
      cache.enqueue(project);
      // 2.1.199 (M31 `xrgmq6y3`): the registry write and its lock are done —
      // commit and push `workspace.json`, best-effort. The project's
      // `config.json` written by the activation is not part of this commit.
      const git = await commitComposition('add', project, readPeerConfigSummary(project.cwd).name ?? project.id);
      const body: AddProjectResponse = { projectId: project.id, gitSync: git.gitSync, gitPush: git.gitPush };
      res.status(201).json(body);
    } catch (err) {
      // 2.1.77: every refusal falls before the registry is written.
      if (err instanceof ProjectPathModeError || err instanceof ProjectTypeError) {
        return res.status(400).json({ error: { code: err.code, message: err.message } });
      }
      // 2.1.89 (M31 `bzgfftsf`): inside another project, or around one — on both
      // paths, before the registry is written (ASSUMPTION:dev-0602 — a 400 like
      // the other path refusals).
      // 2.2.30 (M31 `c79b10cv`, dto `add-project-error`): PROJECT_NESTED stays a
      // 400 and carries every collision as `conflicts` ({ projectId, name, path,
      // relation }, `inside` first, then `contains`, each by registry-form path).
      // Envelope decision: the app-wide envelope `{ error: { code, message,
      // hint?, conflicts? } }` is kept, `conflicts` stands next to `code` and
      // `message` (only for PROJECT_NESTED). It differs from the flat released
      // DTO `AddProjectError` (`{ error: string, code, conflicts?, hint? }`) by
      // the envelope only; the refusal codes and their triggers are unchanged.
      if (err instanceof ProjectNestedError) {
        return res.status(400).json({
          error: { code: err.code, message: err.message, conflicts: err.conflicts },
        });
      }
      if (err instanceof ProjectPathError) {
        return res.status(400).json({ error: { code: err.code, message: err.message } });
      }
      // 2.1.112 (M31 `p0iwgg4o`): the hint is the interface's — the caller of
      // this route is the UI (the container creates its repository at start,
      // so it no longer registers through here); the terminal's hint
      // (run `claude4spec` there) belongs to the CLI mapping.
      if (err instanceof ProjectNotInRepoError) {
        return res
          .status(httpStatusForCode(err.code))
          .json({ error: { code: err.code, message: err.message, hint: err.hint } });
      }
      if (err instanceof WorkspaceEntryGoneError) return refuseEntryGone(res, err);
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (err instanceof WorkspaceHomeNotProjectError || (code && FS_VALIDATION_CODES.has(code))) {
        return res.status(400).json({
          error: { code: 'VALIDATION', message: err instanceof Error ? err.message : String(err) },
        });
      }
      next(err);
    }
  });

  // Detach (?purgeData=false, default) keeps the DB slot on disk so re-registering
  // the same cwd restores the index + runtime (chats/plans/releases). Purge
  // (?purgeData=true) additionally rm -rf's the slot dir AFTER the context is
  // disposed — the entity index AND runtime are gone, but nothing in `cwd`
  // (config.json/pages/entities) is ever touched.
  router.delete('/workspace/projects/:id', async (req, res, next) => {
    try {
      const id = req.params.id;
      const purge = req.query.purgeData === 'true';
      const project = registry.getProject(workspace, id);
      if (!project) {
        return res.status(404).json({
          error: { code: 'PROJECT_NOT_IN_WORKSPACE', message: `project '${id}' not in workspace '${workspace.name}'` },
        });
      }
      // Purge is an explicit destructive human action — a silent defer would be
      // misleading, so a busy project is rejected. Detach can defer safely (the
      // context parks in `retired` and disposes once idle).
      if (purge && cache.getLive(id)?.hasInFlightTurn()) {
        return res.status(409).json({
          error: { code: 'PROJECT_BUSY', message: 'project has an in-flight agent turn' },
        });
      }
      // The served name, read before the project leaves the view (its files
      // stay untouched in both modes).
      const name = readPeerConfigSummary(project.cwd).name ?? project.id;
      registry.removeProject(workspace, id);
      // 2.1.199 (M31 `xrgmq6y3`): the registry is written; a failure of the
      // cleanup below must not skip the composition commit, so it is held and
      // rethrown after the commit.
      let cleanupError: unknown = null;
      try {
        if (purge) {
          // Await dispose (releases this context's db reference) before removing
          // the slot dir — a build in progress ends first and its result is
          // disposed then (M31 `7fgfpqzf`, 2.1.60). `retire` no longer guarantees the handle is CLOSED — a
          // retired predecessor may still hold a reference to the same slot — so
          // the map entry is dropped explicitly: without it, re-registering this
          // cwd would reuse a handle onto the deleted file. See `forgetDbSlot`.
          await cache.retire(id);
          const slot = registry.slotDir(workspace, id);
          forgetDbSlot(slot);
          fs.rmSync(slot, { recursive: true, force: true });
        } else {
          // The project leaves the queue and its waiting requests are refused; a
          // ready context is disposed (after its turn, if one is in flight), a
          // build in progress is disposed when it ends. The DB slot stays on disk
          // (re-register = same index).
          cache.remove(id);
        }
      } catch (err) {
        cleanupError = err ?? new Error('project cleanup failed');
      }
      const git = await commitComposition(purge ? 'purge' : 'detach', project, name);
      if (cleanupError !== null) throw cleanupError;
      const fresh = registry.getWorkspace(workspace.name) ?? workspace;
      const projects = serializeProjects(fresh);
      // M31 `h23797ko`: the workspace's last opened project when it is still in
      // the workspace → else the first remaining project alphabetically by the
      // served name (`compareProjectNames`, M31 `so413fxj`; projects of a type
      // this version does not know stay in the pool) → `null` (empty workspace).
      const lastOpened = fresh.lastOpenedProject;
      const redirectProjectId =
        (lastOpened !== undefined && projects.some((p) => p.id === lastOpened) ? lastOpened : undefined) ??
        [...projects].sort((a, b) => compareProjectNames(a, b))[0]?.id ??
        null;
      const body: RemoveProjectResponse = { projects, redirectProjectId, gitSync: git.gitSync, gitPush: git.gitPush };
      res.json(body);
    } catch (err) {
      // rev-0021: the stored entry is gone — refused like the registration,
      // before the context is retired or the slot purged.
      if (err instanceof WorkspaceEntryGoneError) return refuseEntryGone(res, err);
      // Express 4 does not catch a rejected async handler — without this a failed
      // dispose or `rmSync` was an unhandled rejection and a hung request.
      next(err);
    }
  });

  // Reveal a project directory in the OS file manager (Finder/Explorer/xdg).
  // Local-only tool; the path is validated against registered project cwds so
  // an arbitrary directory can't be opened via this endpoint.
  router.post('/workspace/reveal', async (req, res) => {
    const raw = req.body?.cwd;
    if (typeof raw !== 'string' || raw.trim() === '' || !path.isAbsolute(raw)) {
      return res.status(400).json({
        error: { code: 'VALIDATION', message: 'cwd must be an absolute path' },
      });
    }
    const target = path.resolve(raw);
    const allowed = (registry.getWorkspace(workspace.name) ?? workspace).projects.some(
      (p) => path.resolve(p.cwd) === target,
    );
    if (!allowed) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'path is not a registered project directory' },
      });
    }
    if (!fs.existsSync(target)) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'directory does not exist' },
      });
    }
    const cmd =
      process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    try {
      await pexec(cmd, [target]);
      res.json({ ok: true });
    } catch (err) {
      // Windows `explorer` exits non-zero even on success — treat as ok there.
      if (process.platform === 'win32') return res.json({ ok: true });
      res.status(500).json({
        error: {
          code: 'REVEAL_FAILED',
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  });

  return router;
}

/**
 * The workspace this process serves lost its stored entry (detached by another
 * process of this machine): registration and removal both answer it this way,
 * having written nothing. ASSUMPTION:dev-0603.
 */
function refuseEntryGone(res: Response, err: WorkspaceEntryGoneError) {
  return res.status(409).json({ error: { code: err.code, message: err.message } });
}

interface FsRefusal {
  status: number;
  code: WorkspaceFsErrorCode;
  message: string;
}

function refuseFs(res: Response, refusal: FsRefusal) {
  return res.status(refusal.status).json({ error: { code: refusal.code, message: refusal.message } });
}

function outsideBoundary(p: string, boundary: string | null): FsRefusal {
  return {
    status: 400,
    code: 'FS_PATH_OUTSIDE_BOUNDARY',
    message: `${p} lies outside the boundary ${boundary ?? ''}`.trim(),
  };
}

/** A leading `~` expands to the user's home; the result is absolute. */
function expandHome(raw: string): string {
  return path.resolve(raw === '~' || raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(1)) : raw);
}

/**
 * 2.1.134 (M31 `6zx6i9m4`): the boundary in force — the caller's `boundary`
 * when given (canonical, inside the workspace boundary), else the workspace
 * home (canonical), else `null` (a registry workspace).
 */
function resolveBoundary(
  workspace: WorkspaceRecord,
  raw: unknown,
): { boundary: string | null; narrowed: boolean } | { refusal: FsRefusal } {
  const workspaceBoundary = workspace.home !== undefined ? canonicalPath(workspace.home) : null;
  const given = typeof raw === 'string' ? raw.trim() : '';
  if (given === '') return { boundary: workspaceBoundary, narrowed: false };
  const narrowed = canonicalPath(expandHome(given));
  if (!isInsideBoundary(narrowed, workspaceBoundary)) {
    return { refusal: outsideBoundary(narrowed, workspaceBoundary) };
  }
  return { boundary: narrowed, narrowed: true };
}

/** Why `name` cannot name a new directory, or `null` when it can. */
function invalidDirectoryName(name: string): string | null {
  if (name === '' || name === '.' || name === '..') return `invalid directory name: '${name}'`;
  if (/[\\/\0]/.test(name)) return `a directory name is one segment, without a separator: '${name}'`;
  if (name.startsWith('.')) return `a directory name must not start with a dot: '${name}'`;
  return null;
}

/** Filesystem refusals that are the caller's path, not the server's fault. */
const FS_VALIDATION_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EROFS']);

/** Why `dir` cannot become a project, or `null` when it can. */
function unusableDirectoryReason(dir: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dir);
  } catch {
    return `directory does not exist: ${dir}`;
  }
  if (!stat.isDirectory()) return `not a directory: ${dir}`;
  try {
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
  } catch {
    return `no read/write permission for directory: ${dir}`;
  }
  return null;
}

/**
 * 2.1.77 (M57 L4, endpoint `get-api-workspace-project-types`): the project-type
 * registry for the create-project page — slug, name and user description of
 * every type, in registry order (DTO `project-type-list-response`). 2.1.150:
 * each type also carries its icon and rail label, and the list feeds the type
 * rail too (icons, labels and button order). Own router,
 * mounted at `/api/workspace/project-types` OUTSIDE the project prefix: the
 * create-project page has no project yet, and the type registry belongs to none
 * (deviation from `Prefiks projektu`, precedent M31). Takes no parameters.
 */
export function projectTypesRouter(deps: { types: ProjectTypeRegistry }): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    const body: ProjectTypeListResponse = { types: deps.types.cards() };
    res.status(200).json(body);
  });
  return router;
}
