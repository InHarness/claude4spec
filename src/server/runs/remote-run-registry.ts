import type Database from 'better-sqlite3';

/**
 * M55 `gsw1z1h3` — the write-API of the Runs registry (`remote_run`, workspace
 * DB): INSERT at dispatch (or when a row is restored from the Run record) and
 * DELETE on a host's `4xx` refusal, never UPDATE (the "Append-only log"
 * exception of L1). The handle comes from `openWorkspaceDb` — the L1
 * implementor's element (M41 `ay8og61p`).
 *
 * 2.1.68: a row also carries `parent_run_id` — the parent of a continuation
 * Run (`null` for a Run without one); a row restored from a record takes it
 * from the record's `parentRunId`.
 *
 * 2.1.73: a row also carries the ordering thread (`thread_id` +
 * `thread_project_id`, both set or both NULL) and the plan the Run started
 * with (`project_id` + `plan_path`). ONE INSERT writes every column; a missing
 * value is NULL, never `''`. Nothing reads the new columns in this release, so
 * `get` / `hostOf` leave them out.
 *
 * 2.1.109: a row also carries the brief of a Run dispatched with a `brief`
 * input (`brief_project_id` + `brief_path`, both set or both NULL). Such a
 * dispatch comes from a window without a thread, so a row with a brief keeps
 * the thread pair and `plan_path` NULL — the registry enforces it. `get`
 * returns the brief pair.
 */
export interface RemoteRunRow {
  runId: string;
  hostId: string;
  parentRunId: string | null;
  /** The spec project of the input brief; NULL exactly when `briefPath` is. */
  briefProjectId: string | null;
  /** The input brief's path in `briefProjectId`; NULL for a Run without a brief. */
  briefPath: string | null;
  createdAt: string;
}

/** Everything one INSERT writes; an omitted field is NULL. */
export interface RemoteRunEntry {
  runId: string;
  hostId: string;
  parentRunId?: string | null;
  /** The thread whose turn ordered the Run; NULL in a row restored from a record. */
  threadId?: string | null;
  /** The `id` of that thread's project (`workspace.json`); NULL exactly when `threadId` is. */
  threadProjectId?: string | null;
  /** The Run's `projectId` from its input. */
  projectId?: string | null;
  /** The input's plan path, relative to the plans directory of `projectId`; NULL for a prompt. */
  planPath?: string | null;
  /** The `id` of the spec project holding the input brief (`workspace.json`); set only for a `brief` input. */
  briefProjectId?: string | null;
  /** The input brief's path in `briefProjectId`; NULL exactly when `briefProjectId` is. */
  briefPath?: string | null;
}

export interface RemoteRunRegistry {
  insert(entry: RemoteRunEntry): void;
  delete(runId: string): void;
  /** The `hostId` registered for a runId, `null` when none. */
  hostOf(runId: string): string | null;
  /** The whole row of a runId, `null` when none. */
  get(runId: string): RemoteRunRow | null;
  /**
   * 2.1.109 (M65 `4e4yjrq8`, endpoint `get-api-implementations`): the rows of
   * the Runs implementing a brief (the brief pair set) whose project is
   * `projectId`, newest first. 2.1.115 (M55 `x3t8r0bg`): also read by the
   * workflow-runs list (`get-api-workflow-runs` `runs`), where the badge at a
   * brief takes the state of its Run.
   */
  listBriefRuns(projectId: string): RemoteRunRow[];
  /**
   * 2.1.113 (endpoint `get-api-workflow-runs`): the rows of the Runs ordered
   * with a `plan` input (`plan_path` set) whose project is `projectId` — the
   * Runs whose input is a workflow input of that project — newest first.
   */
  listPlanRuns(projectId: string): RemoteRunPlanRow[];
}

/** 2.1.113: a registry row of a Run with a `plan` input. */
export interface RemoteRunPlanRow {
  runId: string;
  hostId: string;
  parentRunId: string | null;
  /** The Run's project (`workspace.json` `id`). */
  projectId: string;
  /** The input plan's path, relative to the plans directory of `projectId`. */
  planPath: string;
  createdAt: string;
}

/** NULL for absent and for `''` — the registry never stores an empty string. */
const orNull = (v: string | null | undefined): string | null => (typeof v === 'string' && v !== '' ? v : null);

export function remoteRunRegistry(db: () => Database.Database): RemoteRunRegistry {
  return {
    insert(entry) {
      let threadId = orNull(entry.threadId);
      let threadProjectId = orNull(entry.threadProjectId);
      // The thread pair: both set or both NULL.
      if (threadId === null || threadProjectId === null) threadId = threadProjectId = null;
      let briefProjectId = orNull(entry.briefProjectId);
      let briefPath = orNull(entry.briefPath);
      // The brief pair: both set or both NULL.
      if (briefProjectId === null || briefPath === null) briefProjectId = briefPath = null;
      let planPath = orNull(entry.planPath);
      // A Run with a brief has no ordering thread and no plan.
      if (briefProjectId !== null) threadId = threadProjectId = planPath = null;
      db()
        .prepare(
          `INSERT INTO remote_run (run_id, host_id, parent_run_id, thread_id, thread_project_id, project_id, plan_path, brief_project_id, brief_path)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.runId,
          entry.hostId,
          orNull(entry.parentRunId),
          threadId,
          threadProjectId,
          orNull(entry.projectId),
          planPath,
          briefProjectId,
          briefPath,
        );
    },
    delete(runId) {
      db().prepare('DELETE FROM remote_run WHERE run_id = ?').run(runId);
    },
    hostOf(runId) {
      const row = db().prepare('SELECT host_id FROM remote_run WHERE run_id = ?').get(runId) as
        | { host_id: string }
        | undefined;
      return row?.host_id ?? null;
    },
    get(runId) {
      const row = db()
        .prepare('SELECT run_id, host_id, parent_run_id, brief_project_id, brief_path, created_at FROM remote_run WHERE run_id = ?')
        .get(runId) as
        | {
            run_id: string;
            host_id: string;
            parent_run_id: string | null;
            brief_project_id: string | null;
            brief_path: string | null;
            created_at: string;
          }
        | undefined;
      return row
        ? {
            runId: row.run_id,
            hostId: row.host_id,
            parentRunId: row.parent_run_id,
            briefProjectId: row.brief_project_id,
            briefPath: row.brief_path,
            createdAt: row.created_at,
          }
        : null;
    },
    listBriefRuns(projectId) {
      const rows = db()
        .prepare(
          `SELECT run_id, host_id, parent_run_id, brief_project_id, brief_path, created_at FROM remote_run
           WHERE project_id = ? AND brief_project_id IS NOT NULL AND brief_path IS NOT NULL
           ORDER BY created_at DESC, run_id DESC`,
        )
        .all(projectId) as {
        run_id: string;
        host_id: string;
        parent_run_id: string | null;
        brief_project_id: string;
        brief_path: string;
        created_at: string;
      }[];
      return rows.map((row) => ({
        runId: row.run_id,
        hostId: row.host_id,
        parentRunId: row.parent_run_id,
        briefProjectId: row.brief_project_id,
        briefPath: row.brief_path,
        createdAt: row.created_at,
      }));
    },
    listPlanRuns(projectId) {
      const rows = db()
        .prepare(
          `SELECT run_id, host_id, parent_run_id, project_id, plan_path, created_at FROM remote_run
           WHERE project_id = ? AND plan_path IS NOT NULL
           ORDER BY created_at DESC, run_id DESC`,
        )
        .all(projectId) as {
        run_id: string;
        host_id: string;
        parent_run_id: string | null;
        project_id: string;
        plan_path: string;
        created_at: string;
      }[];
      return rows.map((row) => ({
        runId: row.run_id,
        hostId: row.host_id,
        parentRunId: row.parent_run_id,
        projectId: row.project_id,
        planPath: row.plan_path,
        createdAt: row.created_at,
      }));
    },
  };
}

/**
 * 2.1.73 (`g9939pj0` restoration, `gsw1z1h3`): the Run's project and plan path
 * from the `input` of its OWN record — tolerant, since the runner does not
 * guarantee the input of a record pushed from outside. `c4s-runner` dto
 * `run-record`: kind `plan` → `{ projectId, path }`, kind `prompt` →
 * `{ projectId? }`. An unknown kind gives neither; a missing or wrongly typed
 * field is NULL. Never throws, never substitutes a default project.
 * 2.1.75: a plan path without a readable projectId does not point at a plan,
 * so kind `plan` without a readable projectId gives an empty plan as well.
 * 2.1.77: the project comes from `input.projectId` ONLY for kind `plan` or
 * `prompt` — an unknown kind (a missing or non-string `kind` included) or a
 * missing `input` gives an empty project and an empty plan even when the input
 * carries a readable `projectId`, and never refuses the restoration.
 */
export function runInputLocator(input: unknown): { projectId: string | null; planPath: string | null } {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { projectId: null, planPath: null };
  const { kind, projectId, path } = input as { kind?: unknown; projectId?: unknown; path?: unknown };
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  if (kind === 'plan') {
    const project = str(projectId);
    return { projectId: project, planPath: project !== null ? str(path) : null };
  }
  if (kind === 'prompt') return { projectId: str(projectId), planPath: null };
  return { projectId: null, planPath: null };
}
