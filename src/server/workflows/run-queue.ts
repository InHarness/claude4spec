/**
 * 2.2.43 — M66 "Kolejka startów" (`be15nmos`, `m16l0uvt`, `hh5isgym`; DB
 * `666gobpq`, database-tables `workflow-run-queue-entry` and
 * `workflow-run-queue-payload`; L10 `stke4n4t`).
 *
 * The store of the start queue — the write and read API of its two tables:
 *
 *  - `workflow_run_queue_entry` (workspace DB): the register. Ids and markers
 *    only, no project data. `id` (AUTOINCREMENT) is the FIFO order; `exit IS
 *    NULL` marks a live entry, a set `exit` the trace of an exit without start.
 *  - `workflow_run_queue_payload` (slot DB of the run's project): the payload —
 *    the parameters of the queued start or resume and, at an exit refused at
 *    dequeue, the refusal's code and message.
 *
 * Write order (`666gobpq`): at admission the payload is written BEFORE the
 * entry; at removal the entry goes BEFORE the payload. So an entry without a
 * payload does not arise in a regular course; when it does, its read is "none"
 * ({@link WorkflowRunQueue.read} → `null`) and the caller refuses
 * `WORKFLOW_RUN_NOT_FOUND`. An orphaned payload (no entry of its run in its
 * project, live or trace) is deleted by the next admission or dequeue in that
 * project ({@link WorkflowRunQueue.sweepOrphans}).
 *
 * The repository queue (`be15nmos`): its key is the key of the loop lock — the
 * repository root, as {@link lockKey} — derived from the entry's project at
 * every read and stored nowhere. Entries of several projects of one
 * repository share one FIFO queue, without priorities and without a length
 * limit. `ahead` is the number of live entries before an entry in its
 * repository queue (`hh5isgym`).
 */
import type Database from 'better-sqlite3';
import type { WorkflowRunQueueExit, WorkflowRunQueueKind } from '../../shared/workflow-runs.js';
import { DomainError } from '../services/tags.js';
import { lockKey } from './run-state.js';

/** One row of `workflow_run_queue_entry`. */
export interface WorkflowRunQueueEntry {
  id: number;
  runProjectId: string;
  runId: string;
  /** The Workflow project of a new start; `null` at a resume (the run file carries it). */
  workflowProjectId: string | null;
  kind: WorkflowRunQueueKind;
  /** `null` — a live entry; set — the trace of an exit without start. */
  exit: WorkflowRunQueueExit | null;
  exitedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The payload of an entry, as written at admission. */
export interface WorkflowRunQueuePayloadInput {
  /** The start's input (JSON-serialisable); absent at a resume. */
  input?: unknown;
  /** The settings (JSON-serialisable), validated at dequeue. */
  settings?: unknown;
  /** A draft start (the description is read at dequeue). */
  draft?: boolean;
  /** An explicit release marker SHA; absent = the newest release at dequeue. */
  releaseSha?: string | null;
  /** The answer to `waiting` of a queued resume. */
  answer?: string | null;
  answeredBy?: string | null;
  /** Who admitted the entry. */
  createdBy: string;
}

/** One row of `workflow_run_queue_payload`. */
export interface WorkflowRunQueuePayload {
  runId: string;
  input: unknown;
  settings: unknown;
  draft: boolean;
  releaseSha: string | null;
  answer: string | null;
  answeredBy: string | null;
  createdBy: string;
  refusalCode: string | null;
  refusalMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunQueueAdmission {
  runProjectId: string;
  runId: string;
  kind: WorkflowRunQueueKind;
  /** Required for `start`; ignored (stored `NULL`) for `resume`. */
  workflowProjectId?: string | null;
  payload: WorkflowRunQueuePayloadInput;
}

export interface WorkflowRunQueueDeps {
  /** The workspace DB, asked for at every call. */
  workspaceDb: () => Database.Database;
  /** The slot DB of a project, asked for at every call. */
  projectDb: (projectId: string) => Database.Database;
  /**
   * The repository root of a project, or `null` when it has none now (an
   * unknown or removed project): its entries then belong to no repository
   * queue.
   */
  repoRootOf: (projectId: string) => string | null;
  now?: () => Date;
}

interface RawEntry {
  id: number;
  run_project_id: string;
  run_id: string;
  workflow_project_id: string | null;
  kind: string;
  exit: string | null;
  exited_at: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawPayload {
  run_id: string;
  input: string | null;
  settings: string | null;
  draft: number;
  release_sha: string | null;
  answer: string | null;
  answered_by: string | null;
  created_by: string;
  refusal_code: string | null;
  refusal_message: string | null;
  created_at: string;
  updated_at: string;
}

function entryOf(r: RawEntry): WorkflowRunQueueEntry {
  return {
    id: r.id,
    runProjectId: r.run_project_id,
    runId: r.run_id,
    workflowProjectId: r.workflow_project_id,
    kind: r.kind as WorkflowRunQueueKind,
    exit: r.exit as WorkflowRunQueueExit | null,
    exitedAt: r.exited_at,
    deliveredAt: r.delivered_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function payloadOf(r: RawPayload): WorkflowRunQueuePayload {
  return {
    runId: r.run_id,
    input: parseJson(r.input),
    settings: parseJson(r.settings),
    draft: r.draft === 1,
    releaseSha: r.release_sha,
    answer: r.answer,
    answeredBy: r.answered_by,
    createdBy: r.created_by,
    refusalCode: r.refusal_code,
    refusalMessage: r.refusal_message,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const json = (value: unknown): string | null => (value === undefined || value === null ? null : JSON.stringify(value));

/** The refusal of a second admission for a run with a live entry (M66 `be15nmos`). */
export const WORKFLOW_RUN_DEFERRED = 'WORKFLOW_RUN_DEFERRED';

/**
 * 2.2.43 (M66 `5mi1wft5`, `qwnu3zlx`): the retention of a trace — the review
 * at the server's start deletes a trace whose `exited_at` is older, also with
 * its delivery still open. A constant of the module.
 */
export const WORKFLOW_RUN_QUEUE_TRACE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The start-queue store. Every handle is asked for at every call; the store
 * keeps no state between calls.
 */
export class WorkflowRunQueue {
  /**
   * 2.2.43 (M66 `4x1gaif3` step 1): the last queue key seen of each project in
   * this process. A project removed from the workspace has no root any more,
   * but its live entries stay in the queue of the repository they were
   * admitted to, so the dequeue meets them as heads and lets them leave with
   * `PROJECT_NOT_IN_WORKSPACE` rather than dropping out of every queue.
   * Process-only (a restart reads the root anew).
   */
  private readonly lastQueueKeys = new Map<string, string>();

  constructor(private readonly deps: WorkflowRunQueueDeps) {}

  private stamp(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  private ws(): Database.Database {
    return this.deps.workspaceDb();
  }

  // ── writes ─────────────────────────────────────────────────────────────────

  /**
   * Admits an entry. Sweeps the project's orphaned payloads, replaces the
   * run's earlier traces (entry first, then payload), writes the payload and
   * only then the entry. A run with a live entry refuses
   * `WORKFLOW_RUN_DEFERRED` and writes nothing.
   */
  admit(admission: WorkflowRunQueueAdmission): WorkflowRunQueueEntry {
    const { runProjectId, runId, kind, payload } = admission;
    if (this.liveEntryOf(runProjectId, runId)) {
      throw new DomainError(
        WORKFLOW_RUN_DEFERRED,
        `Workflow run ${runId} of project ${runProjectId} is already queued.`,
        'wait until the queued start of this run starts or leaves the queue',
      );
    }
    this.sweepOrphans(runProjectId);
    // A new admission replaces the run's traces: the entries go, then their payload.
    const ws = this.ws();
    const traces = ws
      .prepare('SELECT id FROM workflow_run_queue_entry WHERE run_project_id = ? AND run_id = ? AND exit IS NOT NULL')
      .all(runProjectId, runId) as Array<{ id: number }>;
    if (traces.length > 0) {
      ws.prepare('DELETE FROM workflow_run_queue_entry WHERE run_project_id = ? AND run_id = ? AND exit IS NOT NULL').run(
        runProjectId,
        runId,
      );
    }

    const at = this.stamp();
    // 1. The payload, BEFORE the entry.
    this.deps
      .projectDb(runProjectId)
      .prepare(
        `INSERT INTO workflow_run_queue_payload
           (run_id, input, settings, draft, release_sha, answer, answered_by, created_by,
            refusal_code, refusal_message, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
         ON CONFLICT (run_id) DO UPDATE SET
           input = excluded.input,
           settings = excluded.settings,
           draft = excluded.draft,
           release_sha = excluded.release_sha,
           answer = excluded.answer,
           answered_by = excluded.answered_by,
           created_by = excluded.created_by,
           refusal_code = NULL,
           refusal_message = NULL,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        runId,
        json(payload.input),
        json(payload.settings),
        payload.draft ? 1 : 0,
        payload.releaseSha ?? null,
        payload.answer ?? null,
        payload.answeredBy ?? null,
        payload.createdBy,
        at,
        at,
      );
    // 2. The entry.
    const info = ws
      .prepare(
        `INSERT INTO workflow_run_queue_entry
           (run_project_id, run_id, workflow_project_id, kind, exit, exited_at, delivered_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(runProjectId, runId, kind === 'start' ? (admission.workflowProjectId ?? null) : null, kind, at, at);
    return this.entry(Number(info.lastInsertRowid))!;
  }

  /**
   * Removes an entry (live or trace): the entry goes BEFORE its payload. The
   * payload goes only when no other entry of the run remains in its project.
   */
  remove(entryId: number): void {
    const entry = this.entry(entryId);
    if (!entry) return;
    this.ws().prepare('DELETE FROM workflow_run_queue_entry WHERE id = ?').run(entryId);
    if (this.hasAnyEntry(entry.runProjectId, entry.runId)) return;
    this.deps.projectDb(entry.runProjectId).prepare('DELETE FROM workflow_run_queue_payload WHERE run_id = ?').run(entry.runId);
  }

  /**
   * 2.2.43 (M66 `qwnu3zlx`, `zy9c8p6x`): removes an entry (live or trace) in
   * the review at the server's start, before listen. The entry goes BEFORE its
   * payload, as in {@link remove}; but the payload lives in the slot of the
   * run's project, reached only through its READY context, and before listen no
   * context is built. A payload that cannot be reached now stays as an orphan,
   * which the next admission or dequeue in that project sweeps
   * ({@link sweepOrphans}). Returns `false` when there was no such entry.
   */
  removeAtReview(entryId: number): boolean {
    const entry = this.entry(entryId);
    if (!entry) return false;
    this.ws().prepare('DELETE FROM workflow_run_queue_entry WHERE id = ?').run(entryId);
    if (this.hasAnyEntry(entry.runProjectId, entry.runId)) return true;
    let pdb: Database.Database;
    try {
      pdb = this.deps.projectDb(entry.runProjectId);
    } catch {
      // No ready context of the run's project now: the orphaned payload is swept later.
      return true;
    }
    pdb.prepare('DELETE FROM workflow_run_queue_payload WHERE run_id = ?').run(entry.runId);
    return true;
  }

  /**
   * 2.2.43 (M66 `pr0fkjmd`, `5mi1wft5`): removes the run's traces (exits
   * without start) — a trace reserves no id, so a new start of the same run
   * replaces it. The entries go BEFORE the payload; the payload goes only when
   * no entry of the run remains in its project. The live entry is untouched.
   * Returns the number of traces removed.
   */
  removeTraces(runProjectId: string, runId: string): number {
    const info = this.ws()
      .prepare('DELETE FROM workflow_run_queue_entry WHERE run_project_id = ? AND run_id = ? AND exit IS NOT NULL')
      .run(runProjectId, runId);
    if (info.changes === 0) return 0;
    if (!this.hasAnyEntry(runProjectId, runId)) {
      this.deps.projectDb(runProjectId).prepare('DELETE FROM workflow_run_queue_payload WHERE run_id = ?').run(runId);
    }
    return info.changes;
  }

  /**
   * The live entry leaves the queue without starting: it becomes a trace
   * (`exit`, `exited_at`). A refusal's code and message go to the payload,
   * which the trace keeps. A no-op for an entry that is not live.
   */
  markExit(entryId: number, exit: WorkflowRunQueueExit, refusal?: { code: string; message: string }): WorkflowRunQueueEntry | null {
    const entry = this.entry(entryId);
    if (!entry || entry.exit !== null) return entry;
    const at = this.stamp();
    if (exit === 'refused' && refusal) {
      this.deps
        .projectDb(entry.runProjectId)
        .prepare('UPDATE workflow_run_queue_payload SET refusal_code = ?, refusal_message = ?, updated_at = ? WHERE run_id = ?')
        .run(refusal.code, refusal.message, at, entry.runId);
    }
    this.ws()
      .prepare('UPDATE workflow_run_queue_entry SET exit = ?, exited_at = ?, updated_at = ? WHERE id = ? AND exit IS NULL')
      .run(exit, at, at, entryId);
    return this.entry(entryId);
  }

  /** Closes the delivery of the `not-started` message of a trace. */
  markDelivered(entryId: number): void {
    const at = this.stamp();
    this.ws()
      .prepare('UPDATE workflow_run_queue_entry SET delivered_at = ?, updated_at = ? WHERE id = ? AND delivered_at IS NULL')
      .run(at, at, entryId);
  }

  /**
   * Deletes the project's orphaned payloads — those whose run has no entry of
   * this project, live or trace. Called by every admission and every dequeue
   * in the project. Returns the run ids swept.
   */
  sweepOrphans(projectId: string): string[] {
    const pdb = this.deps.projectDb(projectId);
    const payloadIds = (pdb.prepare('SELECT run_id FROM workflow_run_queue_payload').all() as Array<{ run_id: string }>).map(
      (r) => r.run_id,
    );
    if (payloadIds.length === 0) return [];
    const withEntry = new Set(
      (
        this.ws().prepare('SELECT DISTINCT run_id FROM workflow_run_queue_entry WHERE run_project_id = ?').all(projectId) as Array<{
          run_id: string;
        }>
      ).map((r) => r.run_id),
    );
    const orphans = payloadIds.filter((id) => !withEntry.has(id));
    const del = pdb.prepare('DELETE FROM workflow_run_queue_payload WHERE run_id = ?');
    for (const id of orphans) del.run(id);
    return orphans;
  }

  // ── reads ──────────────────────────────────────────────────────────────────

  entry(entryId: number): WorkflowRunQueueEntry | null {
    const r = this.ws().prepare('SELECT * FROM workflow_run_queue_entry WHERE id = ?').get(entryId) as RawEntry | undefined;
    return r ? entryOf(r) : null;
  }

  /** Every live entry (`exit IS NULL`), in admission order (`id`). */
  liveEntries(): WorkflowRunQueueEntry[] {
    return (this.ws().prepare('SELECT * FROM workflow_run_queue_entry WHERE exit IS NULL ORDER BY id').all() as RawEntry[]).map(entryOf);
  }

  /** The run's live entry, or `null`. */
  liveEntryOf(runProjectId: string, runId: string): WorkflowRunQueueEntry | null {
    const r = this.ws()
      .prepare('SELECT * FROM workflow_run_queue_entry WHERE run_project_id = ? AND run_id = ? AND exit IS NULL')
      .get(runProjectId, runId) as RawEntry | undefined;
    return r ? entryOf(r) : null;
  }

  /** The run's last entry — the live one or the latest trace — or `null`. */
  lastEntryOf(runProjectId: string, runId: string): WorkflowRunQueueEntry | null {
    const r = this.ws()
      .prepare('SELECT * FROM workflow_run_queue_entry WHERE run_project_id = ? AND run_id = ? ORDER BY id DESC LIMIT 1')
      .get(runProjectId, runId) as RawEntry | undefined;
    return r ? entryOf(r) : null;
  }

  /**
   * 2.2.43 (M66 `hh5isgym`, endpoints `get-api-workflow-runs`,
   * `get-api-workspace-workflow-runs`): the last entry of every run of the
   * project — its live entry or its latest trace — in admission order (`id`).
   * The read of the run lists: a run without a file is a row by its last entry.
   */
  lastEntriesOfProject(runProjectId: string): WorkflowRunQueueEntry[] {
    return (
      this.ws()
        .prepare(
          `SELECT * FROM workflow_run_queue_entry WHERE id IN (
             SELECT MAX(id) FROM workflow_run_queue_entry WHERE run_project_id = ? GROUP BY run_id
           ) ORDER BY id`,
        )
        .all(runProjectId) as RawEntry[]
    ).map(entryOf);
  }

  /**
   * 2.2.43 (M66 `5mi1wft5`): the traces whose `not-started` delivery is still
   * open (`exit IS NOT NULL AND delivered_at IS NULL`), in id order — the
   * review at the server's start delivers them again.
   */
  openExits(): WorkflowRunQueueEntry[] {
    return (
      this.ws()
        .prepare('SELECT * FROM workflow_run_queue_entry WHERE exit IS NOT NULL AND delivered_at IS NULL ORDER BY id')
        .all() as RawEntry[]
    ).map(entryOf);
  }

  /**
   * 2.2.43 (M66 `5mi1wft5`, `qwnu3zlx` step 4): the traces whose `exited_at`
   * is older than `cutoff` (an ISO stamp), delivered or not, in id order.
   */
  tracesExitedBefore(cutoff: string): WorkflowRunQueueEntry[] {
    return (
      this.ws()
        .prepare('SELECT * FROM workflow_run_queue_entry WHERE exit IS NOT NULL AND exited_at IS NOT NULL AND exited_at < ? ORDER BY id')
        .all(cutoff) as RawEntry[]
    ).map(entryOf);
  }

  /** The run ids reserved by the project's live entries. */
  reservedRunIds(runProjectId: string): Set<string> {
    return new Set(
      (
        this.ws().prepare('SELECT run_id FROM workflow_run_queue_entry WHERE run_project_id = ? AND exit IS NULL').all(runProjectId) as Array<{
          run_id: string;
        }>
      ).map((r) => r.run_id),
    );
  }

  /** The payload of the run in its project, or `null`. */
  payloadOf(runProjectId: string, runId: string): WorkflowRunQueuePayload | null {
    const r = this.deps
      .projectDb(runProjectId)
      .prepare('SELECT * FROM workflow_run_queue_payload WHERE run_id = ?')
      .get(runId) as RawPayload | undefined;
    return r ? payloadOf(r) : null;
  }

  /**
   * The entry with its payload. An entry without a payload reads as "none"
   * (`null`): the caller refuses `WORKFLOW_RUN_NOT_FOUND`.
   */
  read(entry: WorkflowRunQueueEntry): { entry: WorkflowRunQueueEntry; payload: WorkflowRunQueuePayload } | null {
    const payload = this.payloadOf(entry.runProjectId, entry.runId);
    return payload ? { entry, payload } : null;
  }

  /**
   * The key of the project's repository queue — the loop lock's key of its
   * repository root — derived now; for a project without a root now, the last
   * key seen of it in this process (a project removed from the workspace), else
   * `null`.
   */
  queueKeyOf(projectId: string): string | null {
    const root = this.deps.repoRootOf(projectId);
    if (root === null) return this.lastQueueKeys.get(projectId) ?? null;
    const key = lockKey(root);
    this.lastQueueKeys.set(projectId, key);
    return key;
  }

  /** The live entries of the repository of `repoRoot`, in FIFO order — across its projects. */
  repositoryQueue(repoRoot: string): WorkflowRunQueueEntry[] {
    return this.queueByKey(lockKey(repoRoot));
  }

  /** The head of the repository's queue, or `null` when it is empty. */
  headOf(repoRoot: string): WorkflowRunQueueEntry | null {
    return this.repositoryQueue(repoRoot)[0] ?? null;
  }

  /** Does the repository's queue have a live entry (one half of "the repository is busy")? */
  hasLiveEntry(repoRoot: string): boolean {
    return this.headOf(repoRoot) !== null;
  }

  /**
   * `hh5isgym`: the number of live entries before the live entry in its
   * repository queue, neighbouring projects' included; `null` for an entry
   * that is not live or whose project has no root.
   */
  aheadOf(entry: Pick<WorkflowRunQueueEntry, 'id' | 'runProjectId'>): number | null {
    const key = this.queueKeyOf(entry.runProjectId);
    if (key === null) return null;
    const queue = this.queueByKey(key);
    const at = queue.findIndex((e) => e.id === entry.id);
    return at < 0 ? null : at;
  }

  private queueByKey(key: string): WorkflowRunQueueEntry[] {
    const keys = new Map<string, string | null>();
    return this.liveEntries().filter((e) => {
      if (!keys.has(e.runProjectId)) keys.set(e.runProjectId, this.queueKeyOf(e.runProjectId));
      return keys.get(e.runProjectId) === key;
    });
  }

  private hasAnyEntry(runProjectId: string, runId: string): boolean {
    return (
      this.ws().prepare('SELECT 1 FROM workflow_run_queue_entry WHERE run_project_id = ? AND run_id = ? LIMIT 1').get(runProjectId, runId) !==
      undefined
    );
  }
}
