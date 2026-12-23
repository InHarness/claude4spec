import type Database from 'better-sqlite3';
import { REMOTE_RUN_TASK_VERSION, type RemoteRunTask } from '../../shared/runs.js';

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
 * `thread_project_id`, both set or both NULL). ONE INSERT writes every column;
 * a missing value is NULL, never `''`. Nothing reads the thread pair, so
 * `get` leaves it out. 2.1.193 (M55 `a7zq1uuk`, `unpryb0o`): the pair is read
 * by {@link RemoteRunRegistry.threadOf} (the chain's orderer of a continuation)
 * and by the observer's {@link RemoteRunRegistry.listUnwoken}, beside the wake
 * table `remote_run_wake`.
 *
 * 2.1.116 (database-table `remote-run`): instead of a plan and a brief, a row
 * carries the order's `task` (dto `remote-run-task`): `project_id`,
 * `workflow`, `artifact_kind`, `artifact_project_id`, `artifact_path`,
 * `resume_id` and `task_version`. The columns know no workflow kind and no
 * artifact kind. Each missing field is a NULL column on its own.
 */
export interface RemoteRunRow {
  runId: string;
  hostId: string;
  parentRunId: string | null;
  /** The Remote Run's project: `projectId` of its `task`. */
  projectId: string | null;
  /** `task.workflow`. */
  workflow: string | null;
  /** `task.artifact.kind`: 2.1.129 the artifact-kind key, e.g. `plans` or `briefs`; an older row may carry `plan` or `brief`. */
  artifactKind: string | null;
  /** `task.artifact.projectId` — may differ from `projectId`. */
  artifactProjectId: string | null;
  /** `task.artifact.path`, relative to the root of the artifact kind in `artifactProjectId`. */
  artifactPath: string | null;
  /** `task.resumeId` — the run a continuation resumes; NULL for a Remote Run starting a run. */
  resumeId: string | null;
  /** `task.version` — the version of the task shape the row was filled from. */
  taskVersion: number | null;
  /**
   * 2.2.30 (M55 `ewyyt9a2`, column `progress_requested`): whether the order's
   * argv carries `--progress-file` — 1 when it does, 0 when the host does not
   * announce `run-progress`; NULL in a row from before migration 009 and in a
   * row restored from the Run record (the registry keeps no argv).
   */
  progressRequested: number | null;
  /**
   * The column `created_at`: the moment of the entry (the dispatch, or the
   * restoration from the record). The dispatch moment of dto `remote-run-row`
   * comes from the runId instead (`run-list.ts` `dispatchedAtOf`, M55 `j8svkkoq`).
   */
  createdAt: string;
}

/** A registry row whose input artifact is known (kind, project and path all set). */
export interface RemoteRunArtifactRow extends RemoteRunRow {
  projectId: string;
  artifactKind: string;
  artifactProjectId: string;
  artifactPath: string;
}

/** The task columns of one INSERT; an omitted field is NULL. */
export interface RemoteRunTaskColumns {
  /** The Remote Run's project (`task.projectId`). */
  projectId?: string | null;
  workflow?: string | null;
  artifactKind?: string | null;
  artifactProjectId?: string | null;
  artifactPath?: string | null;
  resumeId?: string | null;
  taskVersion?: number | null;
}

/** Everything one INSERT writes; an omitted field is NULL. */
export interface RemoteRunEntry extends RemoteRunTaskColumns {
  runId: string;
  hostId: string;
  parentRunId?: string | null;
  /** The thread whose turn ordered the Run; NULL in a row restored from a record and in an order from a window. */
  threadId?: string | null;
  /** The `id` of that thread's project (`workspace.json`); NULL exactly when `threadId` is. */
  threadProjectId?: string | null;
  /**
   * 2.2.30: `progress_requested` — 1 or 0, set at dispatch; any other value,
   * and an omitted one (a row restored from the record), is NULL.
   */
  progressRequested?: number | null;
}

export interface RemoteRunRegistry {
  insert(entry: RemoteRunEntry): void;
  delete(runId: string): void;
  /** The `hostId` registered for a runId, `null` when none. */
  hostOf(runId: string): string | null;
  /** The whole row of a runId, `null` when none. */
  get(runId: string): RemoteRunRow | null;
  /**
   * 2.1.116: the rows of the Remote Runs whose project is `projectId` and
   * whose input artifact is known (kind, project and path set), newest first.
   * Read by the workflow-runs list (`get-api-workflow-runs` `runs`) and the
   * badge at a brief; no index — one workspace's registry is small.
   */
  listArtifactRuns(projectId: string): RemoteRunArtifactRow[];
  /**
   * 2.1.124 (spec-operation `list-runs`): one window of the registry over ALL
   * projects of the workspace, ordered by `run_id DESC` — a runId is a ULID
   * carrying the time it was issued, so newest first by the primary key, no
   * index. `before` gives the rows strictly older than that runId
   * (`run_id < ?`), so a Run ordered between two windows never repeats a row;
   * `runId` narrows to that one row (`run_id = ?`). At most `limit` rows.
   */
  listWindow(query: RemoteRunWindowQuery): RemoteRunRow[];
  /** 2.1.124: the number of rows in the registry, over all projects — the list's `total`. */
  count(): number;
  /**
   * 2.1.158 (M55 `1da8v4m7`, `fmkwqu3h`): the remembered final state of a
   * Remote Run (`remote_run_outcome`), raw — the reader decides whether it can
   * read it; `null` when none is stored.
   */
  getOutcome(runId: string): RemoteRunOutcomeRow | null;
  /**
   * 2.1.158 (`mvlrtwrl`): store a final state ONCE — never overwrites an
   * existing row (two concurrent reads give one row), and never writes a row
   * without a registry row. Returns whether a row was written.
   */
  insertOutcome(entry: RemoteRunOutcomeEntry): boolean;
  /** 2.1.158 (`mvlrtwrl`): drop a stored final state the master cannot read. */
  deleteOutcome(runId: string): void;
  /**
   * 2.1.193 (M55 `a7zq1uuk`): the ordering thread of a runId — the chain's
   * orderer a continuation inherits (REST) or checks (agent's channel). `null`
   * without a registry row; a row without a thread gives both fields `null`.
   */
  threadOf(runId: string): { threadId: string | null; threadProjectId: string | null } | null;
  /**
   * 2.1.193 (M55 `unpryb0o`, `1o8ibyv6`): the registry rows with a thread that
   * have no wake row yet — what the observer asks for in one cycle.
   */
  listUnwoken(): Array<{ runId: string; threadId: string; threadProjectId: string }>;
  /**
   * 2.1.193 (`1o8ibyv6`): write the wake of a runId ONCE — never over an
   * existing row and never without a registry row. Returns whether a row was written.
   */
  insertWake(runId: string, result: RemoteRunWakeResult): boolean;
}

/** 2.1.193 (database-table `remote-run-wake`, column `result`). */
export type RemoteRunWakeResult = 'delivered' | 'thread-gone' | 'legacy';

/** One stored final state as `remote_run_outcome` holds it — `handoff` is the report JSON, verbatim. */
export interface RemoteRunOutcomeRow {
  runId: string;
  state: string;
  outcome: string | null;
  reason: string | null;
  stopSignal: string | null;
  handoff: string | null;
  resultSha: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  deadline: string | null;
  source: string;
  createdAt: string;
  /** 2.2.30 (`fmkwqu3h`): the last stages mirror (`run.progress`) as JSON text, verbatim; NULL when none. */
  progress: string | null;
  /** 2.2.30: the moment of that mirror (`run.progressAt`); NULL together with `progress`. */
  progressAt: string | null;
}

/** What one outcome INSERT writes; an omitted or empty value is NULL. */
export interface RemoteRunOutcomeEntry {
  runId: string;
  state: string;
  outcome?: string | null;
  reason?: string | null;
  /** `deadline` or `cancel`; any other value is NULL. */
  stopSignal?: string | null;
  /** The handoff report JSON, verbatim. */
  handoff?: string | null;
  resultSha?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  deadline?: string | null;
  source: 'host' | 'record';
  /**
   * 2.2.30: the stages mirror as JSON text, verbatim, unchecked. NULL when
   * omitted or empty, and always NULL for `source: 'record'`.
   */
  progress?: string | null;
  /** 2.2.30: the mirror's moment; NULL whenever `progress` is NULL. */
  progressAt?: string | null;
}

/** The window of {@link RemoteRunRegistry.listWindow}. */
export interface RemoteRunWindowQuery {
  /** Only rows with `run_id < before`. */
  before?: string | null;
  /** Only the row with this `run_id`. */
  runId?: string | null;
  /** At most this many rows. */
  limit: number;
}

/** NULL for absent and for `''` — the registry never stores an empty string. */
const orNull = (v: string | null | undefined): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** An integer version, else NULL. */
const versionOrNull = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/** The registry's columns of a well-formed task, written at dispatch. */
export function remoteRunTaskColumns(task: RemoteRunTask): Required<RemoteRunTaskColumns> {
  return {
    projectId: orNull(task.projectId),
    workflow: orNull(task.workflow),
    artifactKind: orNull(task.artifact?.kind),
    artifactProjectId: orNull(task.artifact?.projectId),
    artifactPath: orNull(task.artifact?.path),
    resumeId: orNull(task.resumeId),
    taskVersion: versionOrNull(task.version),
  };
}

/** The task columns of a row without a readable task: every one NULL. */
export const EMPTY_REMOTE_RUN_TASK_COLUMNS: Readonly<Required<RemoteRunTaskColumns>> = Object.freeze({
  projectId: null,
  workflow: null,
  artifactKind: null,
  artifactProjectId: null,
  artifactPath: null,
  resumeId: null,
  taskVersion: null,
});

/**
 * 2.1.116 (M55 `j8svkkoq`, dto `remote-run-task`) — THE one rule reading the
 * `task` of a Remote Run record (`c4s-runner` dto `run-record`, field `task`)
 * or of the runner's `run` answer, which echoes it. Everything that needs the
 * workflow or the artifact of a Remote Run from a record reads it here: the
 * registry row restored from the record (`get_run`, `cancel_run`), the plan
 * hint of `get_run`, and — M56 `1kvkuthm`, M28 `88mvpxhp` — the kind and the
 * project of the artifact for the shadow acceptance and the shadow list.
 *
 *  - `null` — the task is UNREADABLE: absent, not an object, or of a `version`
 *    this master does not know. The restored row then has empty workflow and
 *    artifact columns ({@link EMPTY_REMOTE_RUN_TASK_COLUMNS}) and the read
 *    operation refuses `RUN_RECORD_UNREADABLE`. Older record shapes (the
 *    `input` of a Run before 2.1.116) are not read.
 *  - otherwise the task's columns, each field on its own: a missing or wrongly
 *    typed field (an `artifact` that is no object included) is an empty
 *    column, never a refusal and never a default.
 *
 * Never throws.
 */
export function readRemoteRunTask(task: unknown): Required<RemoteRunTaskColumns> | null {
  if (task === null || typeof task !== 'object' || Array.isArray(task)) return null;
  const t = task as Record<string, unknown>;
  if (t.version !== undefined && t.version !== REMOTE_RUN_TASK_VERSION) return null;
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  const artifact =
    t.artifact !== null && typeof t.artifact === 'object' && !Array.isArray(t.artifact) ? (t.artifact as Record<string, unknown>) : {};
  return {
    projectId: str(t.projectId),
    workflow: str(t.workflow),
    artifactKind: str(artifact.kind),
    artifactProjectId: str(artifact.projectId),
    artifactPath: str(artifact.path),
    resumeId: str(t.resumeId),
    taskVersion: t.version === REMOTE_RUN_TASK_VERSION ? REMOTE_RUN_TASK_VERSION : null,
  };
}

const SELECT_COLUMNS =
  'run_id, host_id, parent_run_id, project_id, workflow, artifact_kind, artifact_project_id, artifact_path, resume_id, task_version, progress_requested, created_at';

interface DbRow {
  run_id: string;
  host_id: string;
  parent_run_id: string | null;
  project_id: string | null;
  workflow: string | null;
  artifact_kind: string | null;
  artifact_project_id: string | null;
  artifact_path: string | null;
  resume_id: string | null;
  task_version: number | null;
  progress_requested: number | null;
  created_at: string;
}

interface OutcomeDbRow {
  run_id: string;
  state: string;
  outcome: string | null;
  reason: string | null;
  stop_signal: string | null;
  handoff: string | null;
  result_sha: string | null;
  started_at: string | null;
  finished_at: string | null;
  deadline: string | null;
  source: string;
  created_at: string;
  progress: string | null;
  progress_at: string | null;
}

/** `progress_requested`: 1 or 0, anything else NULL. */
const progressRequestedOrNull = (v: number | null | undefined): number | null => (v === 0 || v === 1 ? v : null);

function rowOf(row: DbRow): RemoteRunRow {
  return {
    runId: row.run_id,
    hostId: row.host_id,
    parentRunId: row.parent_run_id,
    projectId: row.project_id,
    workflow: row.workflow,
    artifactKind: row.artifact_kind,
    artifactProjectId: row.artifact_project_id,
    artifactPath: row.artifact_path,
    resumeId: row.resume_id,
    taskVersion: row.task_version,
    progressRequested: row.progress_requested,
    createdAt: row.created_at,
  };
}

export function remoteRunRegistry(db: () => Database.Database): RemoteRunRegistry {
  return {
    insert(entry) {
      let threadId = orNull(entry.threadId);
      let threadProjectId = orNull(entry.threadProjectId);
      // The thread pair: both set or both NULL.
      if (threadId === null || threadProjectId === null) threadId = threadProjectId = null;
      db()
        .prepare(
          `INSERT INTO remote_run (run_id, host_id, parent_run_id, thread_id, thread_project_id, project_id,
             workflow, artifact_kind, artifact_project_id, artifact_path, resume_id, task_version, progress_requested)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.runId,
          entry.hostId,
          orNull(entry.parentRunId),
          threadId,
          threadProjectId,
          orNull(entry.projectId),
          orNull(entry.workflow),
          orNull(entry.artifactKind),
          orNull(entry.artifactProjectId),
          orNull(entry.artifactPath),
          orNull(entry.resumeId),
          versionOrNull(entry.taskVersion),
          progressRequestedOrNull(entry.progressRequested),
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
      const row = db().prepare(`SELECT ${SELECT_COLUMNS} FROM remote_run WHERE run_id = ?`).get(runId) as DbRow | undefined;
      return row ? rowOf(row) : null;
    },
    listArtifactRuns(projectId) {
      const rows = db()
        .prepare(
          `SELECT ${SELECT_COLUMNS} FROM remote_run
           WHERE project_id = ? AND artifact_kind IS NOT NULL AND artifact_project_id IS NOT NULL AND artifact_path IS NOT NULL
           ORDER BY created_at DESC, run_id DESC`,
        )
        .all(projectId) as DbRow[];
      return rows.map((row) => rowOf(row) as RemoteRunArtifactRow);
    },
    listWindow({ before, runId, limit }) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (typeof before === 'string' && before !== '') {
        where.push('run_id < ?');
        params.push(before);
      }
      if (typeof runId === 'string' && runId !== '') {
        where.push('run_id = ?');
        params.push(runId);
      }
      const n = Number.isInteger(limit) && limit > 0 ? limit : 0;
      if (n === 0) return [];
      const rows = db()
        .prepare(
          `SELECT ${SELECT_COLUMNS} FROM remote_run${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
           ORDER BY run_id DESC LIMIT ?`,
        )
        .all(...params, n) as DbRow[];
      return rows.map(rowOf);
    },
    count() {
      const row = db().prepare('SELECT COUNT(*) AS n FROM remote_run').get() as { n: number };
      return row.n;
    },
    getOutcome(runId) {
      const row = db()
        .prepare(
          `SELECT run_id, state, outcome, reason, stop_signal, handoff, result_sha, started_at, finished_at, deadline, source, created_at,
             progress, progress_at
           FROM remote_run_outcome WHERE run_id = ?`,
        )
        .get(runId) as OutcomeDbRow | undefined;
      if (!row) return null;
      return {
        runId: row.run_id,
        state: row.state,
        outcome: row.outcome,
        reason: row.reason,
        stopSignal: row.stop_signal,
        handoff: row.handoff,
        resultSha: row.result_sha,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
        deadline: row.deadline,
        source: row.source,
        createdAt: row.created_at,
        progress: row.progress,
        progressAt: row.progress_at,
      };
    },
    insertOutcome(entry) {
      const stopSignal = entry.stopSignal === 'deadline' || entry.stopSignal === 'cancel' ? entry.stopSignal : null;
      // The stages mirror: never from a record; its moment only together with it.
      const progress = entry.source === 'record' ? null : orNull(entry.progress);
      const progressAt = progress === null ? null : orNull(entry.progressAt);
      // INSERT only next to a registry row, never over an existing row (`mvlrtwrl`): no UPDATE, no upsert.
      const info = db()
        .prepare(
          `INSERT INTO remote_run_outcome (run_id, state, outcome, reason, stop_signal, handoff, result_sha,
             started_at, finished_at, deadline, source, progress, progress_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM remote_run WHERE run_id = ?)
             AND NOT EXISTS (SELECT 1 FROM remote_run_outcome WHERE run_id = ?)`,
        )
        .run(
          entry.runId,
          entry.state,
          orNull(entry.outcome),
          orNull(entry.reason),
          stopSignal,
          orNull(entry.handoff),
          orNull(entry.resultSha),
          orNull(entry.startedAt),
          orNull(entry.finishedAt),
          orNull(entry.deadline),
          entry.source,
          progress,
          progressAt,
          entry.runId,
          entry.runId,
        );
      return info.changes > 0;
    },
    deleteOutcome(runId) {
      db().prepare('DELETE FROM remote_run_outcome WHERE run_id = ?').run(runId);
    },
    threadOf(runId) {
      const row = db().prepare('SELECT thread_id, thread_project_id FROM remote_run WHERE run_id = ?').get(runId) as
        | { thread_id: string | null; thread_project_id: string | null }
        | undefined;
      if (!row) return null;
      // The thread pair: both set or both NULL.
      if (row.thread_id === null || row.thread_project_id === null) return { threadId: null, threadProjectId: null };
      return { threadId: row.thread_id, threadProjectId: row.thread_project_id };
    },
    listUnwoken() {
      const rows = db()
        .prepare(
          `SELECT r.run_id, r.thread_id, r.thread_project_id FROM remote_run r
           WHERE r.thread_id IS NOT NULL AND r.thread_project_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM remote_run_wake w WHERE w.run_id = r.run_id)
           ORDER BY r.run_id`,
        )
        .all() as Array<{ run_id: string; thread_id: string; thread_project_id: string }>;
      return rows.map((r) => ({ runId: r.run_id, threadId: r.thread_id, threadProjectId: r.thread_project_id }));
    },
    insertWake(runId, result) {
      // INSERT only next to a registry row, never over an existing row: no UPDATE, no upsert.
      const info = db()
        .prepare(
          `INSERT INTO remote_run_wake (run_id, result)
           SELECT ?, ?
           WHERE EXISTS (SELECT 1 FROM remote_run WHERE run_id = ?)
             AND NOT EXISTS (SELECT 1 FROM remote_run_wake WHERE run_id = ?)`,
        )
        .run(runId, result, runId, runId);
      return info.changes > 0;
    },
  };
}
