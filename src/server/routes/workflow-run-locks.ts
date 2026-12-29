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
import {
  lockKey,
  loopLockHolderOf,
  type LoopLockHolder,
  type LoopLockQueueReader,
} from '../workflows/run-state.js';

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
 *    thread. An empty list — no run of the repository holds the loop lock —
 *    is not a refusal.
 *
 * 2.2.43 (M66 `wkck84tf`, `wp4y2d40`): the read rests on holding the loop
 * lock, not on the state `running`. The holder may be the head of the start
 * queue in dequeue, in the state `deferred`; entries that do not hold the lock
 * are never returned.
 *
 * The row of the holder (`wp4y2d40`): `runId` from the lock. With a run file
 * the rest comes from the file and the thread pin; when the lock names the
 * holder's project, only that project's file is the holder's. Without a file
 * (the head of a new start in dequeue) `projectId` and `workflowProject` come
 * from the live `workflow_run_queue_entry` row of the lock's key and `runId`,
 * and `threadId` is absent — there is no thread yet. That row lies in the
 * workspace DB and carries ids only, so the head's project DB is never read.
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
  /**
   * 2.2.43: the start-queue store whose live entry gives the row of a head in
   * dequeue without a run file; absent or `null` — no queue (hand-built rigs):
   * a holder without a run file gives no row.
   */
  queue?: LoopLockQueueReader | null;
}

/** The loop lock's key of a repository root (as `run-state.ts` keys it). */
function repoKey(repoRoot: string): string {
  return lockKey(repoRoot);
}

export function workflowRunLocksRouter(deps: WorkflowRunLocksRouterDeps): Router {
  const router = Router();

  /**
   * The row of the holder from the run file of a project of the repository
   * `key`; `null` when no such file exists. A holder with a known project
   * reads that project's file only.
   */
  const rowOf = (key: string, holder: LoopLockHolder, projects: ReadonlyArray<WorkflowRunLockProject>): WorkflowRunLockRow | null => {
    const { runId } = holder;
    for (const project of projects) {
      if (!project.runsRoot) continue;
      if (holder.projectId !== null && project.projectId !== holder.projectId) continue;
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

  /**
   * 2.2.43 (`wp4y2d40`): the row of a holder without a run file — the head of
   * a new start in dequeue — from its live queue entry in the repository queue
   * of `root`, by `runId` (and the lock's project when known); no `threadId`.
   * `null` when the holder has no live entry there.
   */
  const headRowOf = (root: string, holder: LoopLockHolder): WorkflowRunLockRow | null => {
    const queue = deps.queue ?? null;
    if (!queue) return null;
    const entry = queue
      .repositoryQueue(root)
      .find((e) => e.runId === holder.runId && (holder.projectId === null || e.runProjectId === holder.projectId));
    if (!entry || entry.workflowProjectId === null) return null;
    return { runId: holder.runId, workflowProject: entry.workflowProjectId, projectId: entry.runProjectId };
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
        const holder = loopLockHolderOf(root);
        if (holder === null || !isValidWorkflowRunId(holder.runId)) continue;
        projects ??= deps.projects();
        const row = rowOf(key, holder, projects) ?? headRowOf(root, holder);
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
