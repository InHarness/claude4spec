import path from 'node:path';
import { Router } from 'express';
import { errorHandler } from './errors.js';
import type { WorkflowRunFile, WorkflowRunLockRow } from '../../shared/workflow-runs.js';
import {
  isValidWorkflowRunId,
  readWorkflowRunFile,
  WorkflowRunFileError,
  WorkflowRunUnsupportedError,
  workflowRunRelPath,
  type WorkflowRunsRoot,
} from '../workflows/run-file.js';
import { realPathOf } from '../workflows/run-git.js';
import { loopLockHolder } from '../workflows/run-state.js';

/**
 * 2.1.139 — M66 (Workflow Runs), API (L4 `zr4pu38c`), `wkck84tf`: the module's
 * own router `własny router: /api/workflow-run-locks` (behind the project
 * prefix), endpoint `get-api-workflow-run-locks`.
 *
 *  - `GET /` — the run that holds the loop lock in the current project's
 *    repository, also a run of a sibling project of that repository, as a list
 *    of zero or one {@link WorkflowRunLockRow}. The key of the read is the key
 *    of the loop lock (the repository root, `stke4n4t`). The lock's value is
 *    the run id alone: `workflowProject` and `projectId` come from the run file
 *    found in the `workflow-runs` root of a project of that repository (the
 *    current project first), `threadId?` from the run pin of its workflow
 *    thread. An empty list — no run is `running` — is not a refusal.
 *
 * Unlike `GET /api/workflow-runs`, which reads one project, this read sees the
 * runs of the whole repository. It guarantees no freshness: an operation that
 * depends on it checks the lock again on its own side (M17 `1gm93tt7`).
 */
export interface WorkflowRunLockProject {
  /** The project's id — the row's `projectId`. */
  projectId: string;
  /** The project's root of the `workflow-runs` kind; `null` when it has none. */
  runsRoot: WorkflowRunsRoot | null;
  /** The repository roots the project's runs commit to; read only while a lock is held. */
  repoRoots: () => ReadonlyArray<string | null>;
  /** The run's workflow thread on this machine, by the run file path; absent — no thread store. */
  workflowThreadOf?: (runPath: string) => string | null;
}

export interface WorkflowRunLocksRouterDeps {
  /** The current project's repository roots (`spec`, `code`); `null` for a missing one. */
  repoRoots: () => ReadonlyArray<string | null>;
  /** The projects whose runs may hold the lock, the current project first. */
  projects: () => ReadonlyArray<WorkflowRunLockProject>;
}

/** The loop lock's key of a repository root (as `run-state.ts` keys it). */
function repoKey(repoRoot: string): string {
  return path.resolve(realPathOf(repoRoot));
}

export function workflowRunLocksRouter(deps: WorkflowRunLocksRouterDeps): Router {
  const router = Router();

  /** The row of `runId` from the run file of a project of the repository `key`; `null` when none holds it. */
  const rowOf = (key: string, runId: string, projects: ReadonlyArray<WorkflowRunLockProject>): WorkflowRunLockRow | null => {
    for (const project of projects) {
      if (!project.runsRoot) continue;
      if (!project.repoRoots().some((r) => r !== null && repoKey(r) === key)) continue;
      let file: WorkflowRunFile | null;
      try {
        file = readWorkflowRunFile(project.runsRoot, runId);
      } catch (err) {
        // A file this read cannot take says nothing about another project's file.
        if (err instanceof WorkflowRunFileError || err instanceof WorkflowRunUnsupportedError || err instanceof SyntaxError) continue;
        throw err;
      }
      if (!file) continue;
      const threadId = project.workflowThreadOf?.(workflowRunRelPath(file.id)) ?? null;
      return {
        runId: file.id,
        workflowProject: file.workflowProject,
        projectId: project.projectId,
        ...(threadId ? { threadId } : {}),
      };
    }
    return null;
  };

  router.get('/', (_req, res, next) => {
    try {
      const seen = new Set<string>();
      let projects: ReadonlyArray<WorkflowRunLockProject> | null = null;
      for (const root of deps.repoRoots()) {
        if (root === null) continue;
        const key = repoKey(root);
        if (seen.has(key)) continue;
        seen.add(key);
        const runId = loopLockHolder(root);
        if (runId === null || !isValidWorkflowRunId(runId)) continue;
        projects ??= deps.projects();
        const row = rowOf(key, runId, projects);
        // In one repository at most one loop runs: the list holds zero or one row.
        if (row) {
          const data: WorkflowRunLockRow[] = [row];
          return res.json({ data });
        }
      }
      const data: WorkflowRunLockRow[] = [];
      res.json({ data });
    } catch (err) {
      next(err);
    }
  });

  router.use(errorHandler);
  return router;
}
