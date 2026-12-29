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
import type { WorkflowRunInput, WorkflowRunQueueKind, WorkflowRunState } from '../../shared/workflow-runs.js';
import type { DispatchDeliveryResult, Dispatcher } from '../services/dispatch-delivery.js';
import type { DispatchMessageContent } from '../services/dispatch-message.js';
import { DomainError } from '../services/tags.js';
import { WORKFLOW_RUN_QUEUE_TRACE_RETENTION_MS, type WorkflowRunQueue, type WorkflowRunQueueEntry, type WorkflowRunQueuePayload } from './run-queue.js';
import type { DeferredWorkflowStart } from './start.js';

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

/**
 * 2.2.43 (M66 `zy9c8p6x`, `666gobpq`): the read of a run's update when the
 * run has an entry in the start queue. A run with its file and a resume entry
 * (live or trace) whose transition is still undelivered gets the state of its
 * file, the entry left aside — the agent's channel reports it `running`
 * because of the deferred start, but the transition happened before the entry
 * was admitted. Not while a loop or a dequeue holds the run's lock (or the
 * lock cannot be checked): then its own exit delivers, and the channel's read
 * stands. Any other last entry leaves the channel's read unchanged. A file
 * that cannot be read now falls back to the channel's read.
 */
export function readRunUpdateWithResumeEntry(opts: {
  channelRead: WorkflowRunUpdateRead;
  lastEntryOf: () => Pick<WorkflowRunQueueEntry, 'kind'> | null;
  /** Is the run's loop lock held by the run — `true` also when it cannot be checked. */
  lockHeld: () => boolean;
  readFromFile: () => WorkflowRunUpdateRead | null;
}): WorkflowRunUpdateRead {
  const { channelRead } = opts;
  if (channelRead.kind !== 'running') return channelRead;
  if (opts.lastEntryOf()?.kind !== 'resume') return channelRead;
  if (opts.lockHeld()) return channelRead;
  return opts.readFromFile() ?? channelRead;
}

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

/** 2.2.43 (M66 `5mi1wft5`): the code of an exit whose run's project left the workspace, derived at the delivery. */
export const QUEUE_EXIT_PROJECT_NOT_IN_WORKSPACE = 'PROJECT_NOT_IN_WORKSPACE';

/** 2.2.43 (M66 `5mi1wft5`): the event key of the delivery of an exit without start. */
export function workflowQueueExitEventKey(runProjectId: string, runId: string, entryId: number): string {
  return `local:${runProjectId}:${runId}:q${entryId}:not-started`;
}

/** A refusal's code and message, as the dequeue gives it to the entry's exit. */
export interface WorkflowQueueExitRefusal {
  code: string;
  message: string;
}

function inputOf(value: unknown): WorkflowRunInput | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  return typeof v.path === 'string' && v.path !== '' ? (value as WorkflowRunInput) : null;
}

/**
 * 2.2.43 (M66 `5mi1wft5`, M05 `7eom6hnt`): the content of the `not-started`
 * message of a trace. The project, id, Workflow project and kind come from the
 * queue's register, the input from the payload; the reason is the refusal's
 * code and message, or `cancelled`. A run whose project left the workspace
 * gets the identifiers and the code `PROJECT_NOT_IN_WORKSPACE` only. The hint:
 * `run_workflow` with `workflowProject` and `input` at a new start, with
 * `project` and `runId` at a resume.
 */
export function workflowQueueExitContent(
  entry: Pick<WorkflowRunQueueEntry, 'runProjectId' | 'runId' | 'workflowProjectId' | 'kind' | 'exit'>,
  payload: Pick<WorkflowRunQueuePayload, 'input' | 'refusalCode' | 'refusalMessage'> | null,
  options: { projectInWorkspace: boolean; refusal?: WorkflowQueueExitRefusal | null },
): DispatchMessageContent {
  const base = {
    sourceKind: 'local-run' as const,
    project: entry.runProjectId,
    runId: entry.runId,
    workflow: entry.workflowProjectId,
    state: 'not-started' as const,
    queueKind: entry.kind as WorkflowRunQueueKind,
  };
  if (!options.projectInWorkspace) return { ...base, reason: QUEUE_EXIT_PROJECT_NOT_IN_WORKSPACE };
  let reason: string;
  if (entry.exit === 'cancelled') reason = 'cancelled';
  else {
    const code = payload?.refusalCode ?? options.refusal?.code ?? null;
    const message = payload?.refusalCode ? payload.refusalMessage : (options.refusal?.message ?? null);
    reason = code ? (message ? `${code}: ${message}` : code) : 'refused';
  }
  const input = entry.kind === 'start' ? inputOf(payload?.input) : null;
  const answerHint: DispatchMessageContent['answerHint'] =
    entry.kind === 'start'
      ? {
          tool: 'run_workflow',
          parameters: {
            workflowProject: entry.workflowProjectId ?? '',
            input: input ? { ...(input.kind ? { kind: input.kind } : {}), ...(input.projectId ? { projectId: input.projectId } : {}), path: input.path } : '<input>',
          },
        }
      : { tool: 'run_workflow', parameters: { project: entry.runProjectId, runId: entry.runId } };
  return { ...base, artifact: input?.path ?? null, reason, answerHint };
}

/** What the delivery of an exit without start uses of the start-queue store. */
export type WorkflowQueueExitStore = Pick<WorkflowRunQueue, 'entry' | 'payloadOf' | 'markDelivered' | 'lastEntryOf' | 'openExits'> &
  /** 2.2.43 (M66 `qwnu3zlx`): what the review at the server's start uses of it; absent in older fixtures. */
  Partial<Pick<WorkflowRunQueue, 'liveEntries' | 'markExit' | 'removeAtReview' | 'tracesExitedBefore'>>;

export interface WorkflowRunDispatchDeps {
  /** The workspace DB, asked for at every call. */
  db: () => Database.Database;
  /**
   * 2.2.43 (M66 `5mi1wft5`): the start-queue store, asked for at every call —
   * the register of the traces and the payload of their runs. Its payload read
   * throws while the run's project has no ready context: the delivery is then
   * retried. Absent — exits without start are not delivered (fixtures).
   */
  queue?: () => WorkflowQueueExitStore;
  /** 2.2.43 (M66 `5mi1wft5`): is the project in the workspace now? Absent — always. */
  projectInWorkspace?: (projectId: string) => boolean;
  /**
   * 2.2.43 (M66 `qwnu3zlx`, `zy9c8p6x`): does the run's file exist now? Read
   * from the project's system root of workflow runs, without its context (the
   * review runs before listen). `false` for a project gone from the workspace.
   * Absent — the review cannot tell, and treats a run with a `start` entry as
   * one without a file and keeps every live `start` entry.
   */
  runFileExists?: (runProjectId: string, runId: string) => boolean;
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
/** The retry queue's key of an exit without start: the entry's id (`5mi1wft5`). */
const QUEUE_KEY_PREFIX = 'q\0';
const queueKeyOf = (entryId: number): string => `${QUEUE_KEY_PREFIX}${entryId}`;

/** What one delivery attempt of an exit without start ended with. */
export type WorkflowQueueExitDeliveryOutcome =
  | 'no-entry'
  | 'live'
  | 'delivered'
  | 'no-row'
  | 'not-ready'
  | Exclude<DispatchDeliveryResult, 'not-ready'>;

/**
 * The process-level service of the dispatch index (L10 `stke4n4t`: the review
 * at start — lifetime `proces`, eager before listen; the retry queue —
 * lifetime `proces`, started by the first `not-ready`, released at the
 * process's close). It keeps only the keys of index rows, no project's data.
 */
export class WorkflowRunDispatch {
  readonly index: WorkflowRunDispatchIndex;
  private readonly pending = new Set<string>();
  /** The refusals the dequeue handed with an exit still waiting for its delivery (process only). */
  private readonly exitRefusals = new Map<number, WorkflowQueueExitRefusal>();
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
   * `start_seq` and opens the row. 2.2.43 (M66 `4x1gaif3` step 11): `true`
   * when a resume grew `start_seq` (the run has an index row) — the live entry
   * of a resume from the queue ends then; without a row it ends as the loop starts.
   */
  onAdmitted(runProjectId: string, runId: string, start: 'new' | string, dispatcher?: Dispatcher): boolean {
    if (start === 'new') {
      if (dispatcher) this.index.recordDispatch(runProjectId, runId, dispatcher);
      return false;
    }
    return this.index.noteResume(runProjectId, runId) !== null;
  }

  /**
   * 2.2.43 (M66 `yevhwzus`, brief §1.13) — the hook of a start admitted to the
   * start queue, in the admission's process step after the entry: a new start
   * through the agent's channel (`dispatcher`) writes its row (`start_seq` 1,
   * open), so the dispatcher hears of the run also when it leaves the queue
   * without starting. A queued resume writes nothing: its `start_seq` grows and
   * its row opens at dequeue. Takes the admission's {@link DeferredWorkflowStart}
   * as given to `WorkflowStartQueueDeps.onQueued`.
   */
  onQueued(runProjectId: string, queued: Pick<DeferredWorkflowStart, 'id' | 'start'>, dispatcher?: Dispatcher): void {
    if (queued.start === 'new' && dispatcher) this.index.recordDispatch(runProjectId, queued.id, dispatcher);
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
   * 2.2.43 (M66 `5mi1wft5`) — a start-queue entry left without starting: when
   * its run has a dispatch index row, the dispatcher gets the `not-started`
   * message with the key `local:<project>:<run id>:q<entry id>:not-started`.
   * `refusal` is the dequeue's own (kept for a payload it could not write).
   * `not-ready` leaves the delivery open and the entry's id goes to the retry
   * queue; `turn`, `queued`, `held`, `duplicate` and `thread-gone` close it
   * (`delivered_at`) and close the row of a new start, which stays as long as
   * the trace. Never rejects.
   */
  async onQueueExit(entry: Pick<WorkflowRunQueueEntry, 'id'>, refusal?: WorkflowQueueExitRefusal): Promise<WorkflowQueueExitDeliveryOutcome> {
    if (refusal) this.exitRefusals.set(entry.id, refusal);
    try {
      const outcome = await this.attemptQueueExit(entry.id);
      if (outcome === 'not-ready') this.enqueueKey(queueKeyOf(entry.id));
      else this.exitRefusals.delete(entry.id);
      return outcome;
    } catch (err) {
      this.deps.log?.(`the delivery of the exit without start of queue entry ${entry.id} failed; it is retried`, err);
      this.enqueueKey(queueKeyOf(entry.id));
      return 'not-ready';
    }
  }

  /**
   * `zy9c8p6x` — the review at the server's start, before listen. FIRST the
   * start queue is put in order ({@link reviewQueue}, `qwnu3zlx`), THEN the
   * rows of the index are processed:
   *
   *  - a run with its file is handled as before, also with a live resume entry
   *    or its trace: the state delivered is the file's (`waiting`, `done` or
   *    `interrupted`), and the event key carries the row's current
   *    `start_seq`;
   *  - a run without its file with a `start` entry (live or trace) is skipped:
   *    the new start has no file yet, its exit delivers;
   *  - a closed row is deleted on either of two independent conditions: the
   *    run is `done`, whatever its entries; or the run file is gone and the
   *    run has no entry in the queue, neither live nor trace (a run without
   *    its file with an entry keeps its row as long as the entry, M66
   *    `666gobpq`);
   *  - every other open row is delivered with the key of a transition; a run
   *    that cannot be read now, or whose dispatcher's project is not ready,
   *    goes to the retry queue.
   */
  async review(): Promise<void> {
    await this.reviewQueue();
    let rows: WorkflowRunDispatchRow[];
    try {
      rows = this.index.allRows();
    } catch (err) {
      this.deps.log?.('the review of the workflow dispatch index failed', err);
      return;
    }
    const store = this.deps.queue?.();
    for (const row of rows) {
      try {
        const entry = store ? store.lastEntryOf(row.runProjectId, row.runId) : null;
        const hasFile = this.deps.runFileExists?.(row.runProjectId, row.runId) ?? false;
        // A new start still in the queue or left without starting, and no run file: its exit delivers.
        if (entry?.kind === 'start' && !hasFile) continue;
        if (row.closedAt !== null) {
          // Without its file, a run with an entry in the queue, live or trace, keeps its row as long as the entry.
          if (entry && !hasFile) continue;
          // A `done` run's closed row is deleted, whatever its entries.
          const read = await this.deps.readRunUpdate(row.runProjectId, row.runId);
          const done = read?.kind === 'state' && read.state === 'done';
          const gone = read?.kind === 'gone' && !entry;
          if (done || gone) this.index.delete(row.runProjectId, row.runId);
          continue;
        }
        await this.onLeftRunning(row.runProjectId, row.runId);
      } catch (err) {
        this.deps.log?.(`the review of workflow run ${row.runProjectId}/${row.runId} failed`, err);
      }
    }
  }

  /**
   * 2.2.43 (M66 `qwnu3zlx`, `5mi1wft5`) — the start queue put in order at the
   * server's start, before listen, in this order:
   *  1. a live `start` entry whose run file exists stops being live — the
   *     start happened, so the entry is removed and does not start again;
   *  2. the live entries of projects outside the workspace leave `refused`
   *     (the code `PROJECT_NOT_IN_WORKSPACE` is derived at the delivery; the
   *     payload of a gone project is not touched);
   *  3. the overdue exits without start are delivered (the retry queue lives
   *     only in the process); `not-ready` puts them back on the 60 s queue. A
   *     refusal the payload could not keep was only in the process: such a
   *     message falls back to `refused`;
   *  4. the traces older than {@link WORKFLOW_RUN_QUEUE_TRACE_RETENTION_MS}
   *     are deleted, also with their delivery open, with their payload and
   *     the index row of a new start.
   * The marker of the head in dequeue lives in the process only and is not
   * restored: after a restart no head is in dequeue. Never rejects.
   */
  async reviewQueue(): Promise<void> {
    const store = this.deps.queue?.();
    if (!store) return;
    const runFileExists = this.deps.runFileExists;
    // 1. and 2. — the live entries.
    if (store.liveEntries) {
      let live: WorkflowRunQueueEntry[] = [];
      try {
        live = store.liveEntries();
      } catch (err) {
        this.deps.log?.('the review of the live start-queue entries failed', err);
      }
      for (const entry of live) {
        try {
          if (entry.kind === 'start' && runFileExists?.(entry.runProjectId, entry.runId)) {
            store.removeAtReview?.(entry.id);
          }
        } catch (err) {
          this.deps.log?.(`the review of start-queue entry ${entry.id} failed`, err);
        }
      }
      if (this.deps.projectInWorkspace && store.markExit) {
        for (const entry of live) {
          try {
            if (this.deps.projectInWorkspace(entry.runProjectId)) continue;
            // Not live any more after step 1? markExit is then a no-op on a gone entry.
            if (store.entry(entry.id)?.exit !== null) continue;
            store.markExit(entry.id, 'refused');
          } catch (err) {
            this.deps.log?.(`the exit of start-queue entry ${entry.id} of a project outside the workspace failed`, err);
          }
        }
      }
    }
    // 3. — the overdue exits without start.
    let exits: WorkflowRunQueueEntry[] = [];
    try {
      exits = store.openExits();
    } catch (err) {
      this.deps.log?.('the review of the open exits without start failed', err);
    }
    for (const exit of exits) await this.onQueueExit(exit);
    // 4. — the traces past their retention.
    if (!store.tracesExitedBefore || !store.removeAtReview) return;
    let old: WorkflowRunQueueEntry[] = [];
    try {
      const cutoff = new Date((this.deps.now?.() ?? new Date()).getTime() - WORKFLOW_RUN_QUEUE_TRACE_RETENTION_MS).toISOString();
      old = store.tracesExitedBefore(cutoff);
    } catch (err) {
      this.deps.log?.('the review of the old start-queue traces failed', err);
    }
    for (const trace of old) {
      try {
        store.removeAtReview(trace.id);
        this.pending.delete(queueKeyOf(trace.id));
        this.exitRefusals.delete(trace.id);
        // The index row of a new start lives as long as its trace; a run that has a file keeps it.
        if (
          trace.kind === 'start' &&
          !store.lastEntryOf(trace.runProjectId, trace.runId) &&
          !(runFileExists?.(trace.runProjectId, trace.runId) ?? false)
        ) {
          this.index.delete(trace.runProjectId, trace.runId);
        }
      } catch (err) {
        this.deps.log?.(`the deletion of the old start-queue trace ${trace.id} failed`, err);
      }
    }
    if (this.pending.size === 0) this.close();
  }

  /** Stops the retry queue — the process's close. */
  close(): void {
    if (this.timer !== null) (this.deps.timers?.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)))(this.timer);
    this.timer = null;
    this.pending.clear();
    this.exitRefusals.clear();
  }

  /** The runs and queue entries waiting in the retry queue (keys only). */
  pendingCount(): number {
    return this.pending.size;
  }

  /** One retry round of the queue; exposed for the timer and for tests. */
  async retryPending(): Promise<void> {
    if (this.retrying) return;
    this.retrying = true;
    try {
      for (const key of [...this.pending]) {
        if (key.startsWith(QUEUE_KEY_PREFIX)) {
          const entryId = Number(key.slice(QUEUE_KEY_PREFIX.length));
          let outcome: WorkflowQueueExitDeliveryOutcome;
          try {
            outcome = await this.attemptQueueExit(entryId);
          } catch (err) {
            this.deps.log?.(`the retried delivery of the exit without start of queue entry ${entryId} failed`, err);
            continue;
          }
          if (outcome !== 'not-ready') {
            this.pending.delete(key);
            this.exitRefusals.delete(entryId);
          }
          continue;
        }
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
    this.enqueueKey(keyOf(runProjectId, runId));
  }

  private enqueueKey(key: string): void {
    this.pending.add(key);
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

  /**
   * One delivery attempt of the exit without start of entry `entryId`
   * (`5mi1wft5`). An entry gone (its trace replaced), still live, already
   * delivered, or of a run without a dispatch index row needs no delivery.
   */
  private async attemptQueueExit(entryId: number): Promise<WorkflowQueueExitDeliveryOutcome> {
    const store = this.deps.queue?.();
    if (!store) return 'no-entry';
    const entry = store.entry(entryId);
    if (!entry) return 'no-entry';
    if (entry.exit === null) return 'live';
    if (entry.deliveredAt !== null) return 'delivered';
    const row = this.index.get(entry.runProjectId, entry.runId);
    if (!row) return 'no-row';
    const projectInWorkspace = this.deps.projectInWorkspace?.(entry.runProjectId) ?? true;
    let payload: WorkflowRunQueuePayload | null = null;
    if (projectInWorkspace) {
      try {
        payload = store.payloadOf(entry.runProjectId, entry.runId);
      } catch (err) {
        // The payload lives in the slot of the run's project, readable only through its ready context.
        this.deps.log?.(`the payload of workflow run ${entry.runProjectId}/${entry.runId} cannot be read now; its exit is retried`, err);
        return 'not-ready';
      }
    }
    const content = workflowQueueExitContent(entry, payload, { projectInWorkspace, refusal: this.exitRefusals.get(entryId) ?? null });
    const result = this.deps.deliver(
      { project: row.dispatcherProjectId, threadId: row.dispatcherThreadId },
      workflowQueueExitEventKey(entry.runProjectId, entry.runId, entry.id),
      content,
    );
    if (!CLOSING.has(result)) return 'not-ready';
    store.markDelivered(entry.id);
    // The row of a new start is closed, not deleted: it lives as long as the trace.
    if (entry.kind === 'start') this.index.close(entry.runProjectId, entry.runId, row.startSeq);
    return result as Exclude<DispatchDeliveryResult, 'not-ready'>;
  }

  /** One delivery attempt for the current start of the run. */
  private async attempt(runProjectId: string, runId: string): Promise<WorkflowRunDeliveryOutcome> {
    const row = this.index.get(runProjectId, runId);
    if (!row) return 'no-row';
    if (row.closedAt !== null) return 'closed';
    const read = await this.deps.readRunUpdate(runProjectId, runId);
    if (read === null) return 'not-ready';
    if (read.kind === 'gone') {
      // A row of a run with a start-queue entry (live or trace) lives as long as the entry (`5mi1wft5`).
      if (!this.deps.queue?.().lastEntryOf(runProjectId, runId)) this.index.delete(runProjectId, runId);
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
