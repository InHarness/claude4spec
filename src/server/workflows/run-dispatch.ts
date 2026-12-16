/**
 * 2.1.193 — M66 "Zleceniodawca przebiegu" (`ave6h23p`, `1o5r047d`, `0inanmbo`,
 * `zy9c8p6x`, `drq85i8v`; DB `666gobpq`, database-table `workflow-run-dispatch`;
 * L10 `stke4n4t`).
 *
 * A run dispatched through the agent's channel (`dispatch-tools ·
 * run_workflow`) has a dispatcher in the sense of M05 (`jv2cc0n7`): every
 * `waiting` and every end of the run comes back to the dispatcher's thread as
 * a dispatch message (M05 `7eom6hnt`). A run started from the window, the CLI
 * or REST has no dispatcher and wakes nobody. The dispatcher and the progress
 * of the deliveries live in the dispatch index `workflow_run_dispatch` of the
 * workspace DB — never in the run file.
 *
 *  - Record and start number (`1o5r047d`): a new run dispatched through the
 *    agent's channel writes a row with `start_seq` 1, open, together with the
 *    admission of the start, before the loop moves its first node. Every
 *    resume of a run with a row — from any channel — increments `start_seq` and
 *    opens the row. No resume, answer or stop changes the dispatcher; no row is
 *    ever created at a resume.
 *  - Delivery at the transition from `running` (`0inanmbo`): after the commit,
 *    the settle of the workflow thread and the release of the loop lock, the
 *    delivery of the dispatch message with the event key
 *    `local:<project>:<run id>:<start_seq>:<state>`. `turn`, `queued`, `held`,
 *    `duplicate` or `thread-gone` close the row; `not-ready` leaves it open and
 *    hands the run to the retry queue, which retries every 60 s while any
 *    delivery waits.
 *  - Review after a restart (`zy9c8p6x`): at the server's start, before
 *    listen, the open rows are read and each run's state derived — after a
 *    restart no loop runs, so a run neither `waiting` nor `done` is
 *    `interrupted` — and delivered with the key of a transition. A run whose
 *    project has no ready context yet goes to the retry queue. A row whose run
 *    file is gone, or of a `done` run whose row is closed, is deleted.
 *  - The agent's channel (`drq85i8v`): resume, answer and stop only runs whose
 *    dispatcher is of the turn's project; the same condition holds for a read
 *    of a run of a project other than the turn's. Otherwise
 *    `WORKFLOW_RUN_NOT_DISPATCHED` ({@link assertDispatchedFrom}).
 *
 * Two places hold the delivery's state on purpose: the row here (the source
 * side's progress) and M05's journal of deliveries (which refuses duplicates).
 * A failure between the two writes ends in a retry that M05 answers
 * `duplicate`, and `duplicate` closes the row.
 */
import type Database from 'better-sqlite3';
import type { WorkflowRunState } from '../../shared/workflow-runs.js';
import type { DispatchDeliveryResult, Dispatcher } from '../services/dispatch-delivery.js';
import type { DispatchMessageContent } from '../services/dispatch-message.js';
import { DomainError } from '../services/tags.js';

/** M66 L10 `stke4n4t`: the retry interval of the delivery queue — a constant of the module. */
export const DISPATCH_RETRY_INTERVAL_MS = 60_000;

/** M66 `drq85i8v`: the refusal of the agent's channel for a run not dispatched from the turn's project. */
export const WORKFLOW_RUN_NOT_DISPATCHED = 'WORKFLOW_RUN_NOT_DISPATCHED';

/** One row of `workflow_run_dispatch`. */
export interface WorkflowRunDispatchRow {
  runProjectId: string;
  runId: string;
  dispatcherProjectId: string;
  dispatcherThreadId: string;
  startSeq: number;
  createdAt: string;
  updatedAt: string;
  /** `null` — open: the delivery for the current start has not happened yet. */
  closedAt: string | null;
}

interface RawRow {
  run_project_id: string;
  run_id: string;
  dispatcher_project_id: string;
  dispatcher_thread_id: string;
  start_seq: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

function rowOf(r: RawRow): WorkflowRunDispatchRow {
  return {
    runProjectId: r.run_project_id,
    runId: r.run_id,
    dispatcherProjectId: r.dispatcher_project_id,
    dispatcherThreadId: r.dispatcher_thread_id,
    startSeq: r.start_seq,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    closedAt: r.closed_at,
  };
}

/**
 * The dispatch index — the write API of `workflow_run_dispatch` (class
 * AUTHORED, workspace DB). The handle is asked for at every call: the
 * workspace DB opens on its first request and lives until the process closes.
 */
export class WorkflowRunDispatchIndex {
  constructor(
    private readonly db: () => Database.Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private stamp(): string {
    return this.now().toISOString();
  }

  get(runProjectId: string, runId: string): WorkflowRunDispatchRow | null {
    const r = this.db()
      .prepare('SELECT * FROM workflow_run_dispatch WHERE run_project_id = ? AND run_id = ?')
      .get(runProjectId, runId) as RawRow | undefined;
    return r ? rowOf(r) : null;
  }

  /**
   * `1o5r047d`: the row of a NEW run dispatched through the agent's channel —
   * `start_seq` 1, open. A row left from an earlier run of the same id (its
   * file deleted before the review could drop the row) is replaced: a new run
   * is a new identity.
   */
  recordDispatch(runProjectId: string, runId: string, dispatcher: Dispatcher): WorkflowRunDispatchRow {
    const at = this.stamp();
    this.db()
      .prepare(
        `INSERT INTO workflow_run_dispatch
           (run_project_id, run_id, dispatcher_project_id, dispatcher_thread_id, start_seq, created_at, updated_at, closed_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, NULL)
         ON CONFLICT (run_project_id, run_id) DO UPDATE SET
           dispatcher_project_id = excluded.dispatcher_project_id,
           dispatcher_thread_id  = excluded.dispatcher_thread_id,
           start_seq  = 1,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           closed_at  = NULL`,
      )
      .run(runProjectId, runId, dispatcher.project, dispatcher.threadId, at, at);
    return this.get(runProjectId, runId)!;
  }

  /**
   * `1o5r047d`: a resume of a run with a row — from any channel — increments
   * `start_seq` and opens the row. No row, nothing happens: a row is never
   * created at a resume. Returns the row after the change, or `null`.
   */
  noteResume(runProjectId: string, runId: string): WorkflowRunDispatchRow | null {
    this.db()
      .prepare(
        `UPDATE workflow_run_dispatch
            SET start_seq = start_seq + 1, closed_at = NULL, updated_at = ?
          WHERE run_project_id = ? AND run_id = ?`,
      )
      .run(this.stamp(), runProjectId, runId);
    return this.get(runProjectId, runId);
  }

  /** Closes the row after the delivery for start `startSeq`; a row resumed meanwhile (another `start_seq`) stays open. */
  close(runProjectId: string, runId: string, startSeq: number): void {
    const at = this.stamp();
    this.db()
      .prepare(
        `UPDATE workflow_run_dispatch SET closed_at = ?, updated_at = ?
          WHERE run_project_id = ? AND run_id = ? AND start_seq = ? AND closed_at IS NULL`,
      )
      .run(at, at, runProjectId, runId, startSeq);
  }

  delete(runProjectId: string, runId: string): void {
    this.db().prepare('DELETE FROM workflow_run_dispatch WHERE run_project_id = ? AND run_id = ?').run(runProjectId, runId);
  }

  /** The open rows — through the partial index `idx_workflow_run_dispatch_closed_at`. */
  openRows(): WorkflowRunDispatchRow[] {
    return (this.db().prepare('SELECT * FROM workflow_run_dispatch WHERE closed_at IS NULL').all() as RawRow[]).map(rowOf);
  }

  /** Every row — the review at start reads the closed ones for the retention rule. */
  allRows(): WorkflowRunDispatchRow[] {
    return (this.db().prepare('SELECT * FROM workflow_run_dispatch').all() as RawRow[]).map(rowOf);
  }
}

/**
 * What the run's project answers about the run, read in its context: its file
 * is gone, a loop runs it (no message is due), or its derived state — one the
 * run left `running` for — and the content of a dispatch message for it.
 */
export type WorkflowRunUpdateRead =
  | { kind: 'gone' }
  | { kind: 'running' }
  | { kind: 'state'; state: Exclude<WorkflowRunState, 'running'>; content: DispatchMessageContent };

/** The event key of a delivery (`0inanmbo`). */
export function workflowRunEventKey(runProjectId: string, runId: string, startSeq: number, state: WorkflowRunState): string {
  return `local:${runProjectId}:${runId}:${startSeq}:${state}`;
}

/**
 * `0inanmbo`: the hint of the answer — `run_workflow` with `project` and
 * `runId`, at `waiting` also with `answer`; no hint at `done`.
 */
export function workflowRunAnswerHint(
  runProjectId: string,
  runId: string,
  state: WorkflowRunState,
): DispatchMessageContent['answerHint'] {
  if (state === 'done') return null;
  return {
    tool: 'run_workflow',
    parameters: { project: runProjectId, runId, ...(state === 'waiting' ? { answer: '<your answer>' } : {}) },
  };
}

export interface WorkflowRunDispatchDeps {
  /** The workspace DB, asked for at every call. */
  db: () => Database.Database;
  /**
   * The run's update read in the run's project (its file, its state, the
   * content of the message); `null` when the run cannot be read now (the
   * project has no ready context and no other way to read it) — retried.
   */
  readRunUpdate: (runProjectId: string, runId: string) => Promise<WorkflowRunUpdateRead | null>;
  /** M05 `7eom6hnt`: the delivery to the dispatcher (`deliverToDispatcher`). */
  deliver: (dispatcher: Dispatcher, eventKey: string, content: DispatchMessageContent) => DispatchDeliveryResult;
  log?: (message: string, err?: unknown) => void;
  now?: () => Date;
  /** The retry queue's clock; Node's timers by default. */
  timers?: {
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (handle: unknown) => void;
  };
}

/** What one delivery attempt for a run ended with. */
export type WorkflowRunDeliveryOutcome =
  | 'no-row'
  | 'closed'
  | 'gone'
  | 'running'
  | 'not-ready'
  | Exclude<DispatchDeliveryResult, 'not-ready'>;

const CLOSING: ReadonlySet<DispatchDeliveryResult> = new Set(['turn', 'queued', 'held', 'duplicate', 'thread-gone']);

const keyOf = (runProjectId: string, runId: string): string => `${runProjectId}\0${runId}`;

/**
 * The process-level service of the dispatch index (L10 `stke4n4t`: the review
 * at start — lifetime `proces`, eager before listen; the retry queue —
 * lifetime `proces`, started by the first `not-ready`, released at the
 * process's close). It keeps only the keys of index rows, no project's data.
 */
export class WorkflowRunDispatch {
  readonly index: WorkflowRunDispatchIndex;
  private readonly pending = new Set<string>();
  private timer: unknown = null;
  private retrying = false;

  constructor(private readonly deps: WorkflowRunDispatchDeps) {
    this.index = new WorkflowRunDispatchIndex(deps.db, deps.now);
  }

  /** `ave6h23p`: the dispatcher of the run, or `null` for a run without a row. */
  dispatcherOf(runProjectId: string, runId: string): Dispatcher | null {
    const row = this.index.get(runProjectId, runId);
    return row ? { project: row.dispatcherProjectId, threadId: row.dispatcherThreadId } : null;
  }

  /**
   * `drq85i8v` — the check of an admitted start, before anything of the run is
   * written (the loop lock is held): a resume through the agent's channel
   * (`dispatcher`) is admitted only for a run dispatched from the
   * dispatcher's project, else `WORKFLOW_RUN_NOT_DISPATCHED`. Writes nothing.
   */
  checkAdmitted(runProjectId: string, runId: string, start: 'new' | string, dispatcher?: Dispatcher): void {
    if (start === 'new' || !dispatcher) return;
    assertDispatchedFrom(this.index.get(runProjectId, runId), dispatcher.project, runProjectId, runId);
  }

  /**
   * `1o5r047d` — the hook of an admitted start once nothing can refuse it any
   * more (the loop lock is held, the run file is on disk, no node moved yet).
   * With `dispatcher` (the agent's channel) a new run writes its row. Every
   * resume of a run with a row — from any channel — increments its
   * `start_seq` and opens the row.
   */
  onAdmitted(runProjectId: string, runId: string, start: 'new' | string, dispatcher?: Dispatcher): void {
    if (start === 'new') {
      if (dispatcher) this.index.recordDispatch(runProjectId, runId, dispatcher);
      return;
    }
    this.index.noteResume(runProjectId, runId);
  }

  /**
   * `0inanmbo` — the run left `running`: deliver its state to its dispatcher.
   * Never rejects; a failure is logged and the run goes to the retry queue.
   */
  async onLeftRunning(runProjectId: string, runId: string): Promise<WorkflowRunDeliveryOutcome> {
    try {
      const outcome = await this.attempt(runProjectId, runId);
      if (outcome === 'not-ready') this.enqueue(runProjectId, runId);
      return outcome;
    } catch (err) {
      this.deps.log?.(`the delivery of workflow run ${runProjectId}/${runId} to its dispatcher failed; it is retried`, err);
      this.enqueue(runProjectId, runId);
      return 'not-ready';
    }
  }

  /**
   * `zy9c8p6x` — the review at the server's start: deletes the rows whose run
   * file is gone or whose run is `done` with the row closed, and delivers
   * every open row with the key of a transition. A run that cannot be read
   * now, or whose dispatcher's project is not ready, goes to the retry queue.
   */
  async review(): Promise<void> {
    let rows: WorkflowRunDispatchRow[];
    try {
      rows = this.index.allRows();
    } catch (err) {
      this.deps.log?.('the review of the workflow dispatch index failed', err);
      return;
    }
    for (const row of rows) {
      try {
        if (row.closedAt !== null) {
          const read = await this.deps.readRunUpdate(row.runProjectId, row.runId);
          if (read?.kind === 'gone' || (read?.kind === 'state' && read.state === 'done')) this.index.delete(row.runProjectId, row.runId);
          continue;
        }
        await this.onLeftRunning(row.runProjectId, row.runId);
      } catch (err) {
        this.deps.log?.(`the review of workflow run ${row.runProjectId}/${row.runId} failed`, err);
      }
    }
  }

  /** Stops the retry queue — the process's close. */
  close(): void {
    if (this.timer !== null) (this.deps.timers?.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)))(this.timer);
    this.timer = null;
    this.pending.clear();
  }

  /** The runs waiting in the retry queue (keys only). */
  pendingCount(): number {
    return this.pending.size;
  }

  /** One retry round of the queue; exposed for the timer and for tests. */
  async retryPending(): Promise<void> {
    if (this.retrying) return;
    this.retrying = true;
    try {
      for (const key of [...this.pending]) {
        const [runProjectId, runId] = key.split('\0') as [string, string];
        let outcome: WorkflowRunDeliveryOutcome;
        try {
          outcome = await this.attempt(runProjectId, runId);
        } catch (err) {
          this.deps.log?.(`the retried delivery of workflow run ${runProjectId}/${runId} failed`, err);
          continue;
        }
        if (outcome !== 'not-ready') this.pending.delete(key);
      }
    } finally {
      this.retrying = false;
      if (this.pending.size === 0) this.close();
    }
  }

  private enqueue(runProjectId: string, runId: string): void {
    this.pending.add(keyOf(runProjectId, runId));
    if (this.timer !== null) return;
    const set = this.deps.timers?.setInterval ?? ((fn: () => void, ms: number) => {
      const handle = setInterval(fn, ms);
      handle.unref?.();
      return handle;
    });
    this.timer = set(() => {
      void this.retryPending();
    }, DISPATCH_RETRY_INTERVAL_MS);
  }

  /** One delivery attempt for the current start of the run. */
  private async attempt(runProjectId: string, runId: string): Promise<WorkflowRunDeliveryOutcome> {
    const row = this.index.get(runProjectId, runId);
    if (!row) return 'no-row';
    if (row.closedAt !== null) return 'closed';
    const read = await this.deps.readRunUpdate(runProjectId, runId);
    if (read === null) return 'not-ready';
    if (read.kind === 'gone') {
      this.index.delete(runProjectId, runId);
      return 'gone';
    }
    // A loop runs again (a resume raced this attempt): its own exit delivers.
    if (read.kind === 'running') return 'running';
    // The row may have been resumed while the run was read; deliver for the start read now.
    const current = this.index.get(runProjectId, runId);
    if (!current || current.closedAt !== null) return current ? 'closed' : 'no-row';
    const result = this.deps.deliver(
      { project: current.dispatcherProjectId, threadId: current.dispatcherThreadId },
      workflowRunEventKey(runProjectId, runId, current.startSeq, read.state),
      read.content,
    );
    if (CLOSING.has(result)) this.index.close(runProjectId, runId, current.startSeq);
    return result;
  }
}

/**
 * `drq85i8v`: the agent's channel resumes, answers, stops — and reads a run of
 * a project other than the turn's — only runs whose dispatcher is of the
 * turn's project. A run without a row, or with another dispatcher project,
 * refuses `WORKFLOW_RUN_NOT_DISPATCHED`.
 */
export function assertDispatchedFrom(
  row: Pick<WorkflowRunDispatchRow, 'dispatcherProjectId'> | null,
  turnProjectId: string,
  runProjectId: string,
  runId: string,
): void {
  if (row && row.dispatcherProjectId === turnProjectId) return;
  throw new DomainError(
    WORKFLOW_RUN_NOT_DISPATCHED,
    `Workflow run ${runId} of project ${runProjectId} was not dispatched from project ${turnProjectId}.`,
    'you resume, answer, stop and read across projects only runs dispatched from this project; ask the user to handle this run',
  );
}
