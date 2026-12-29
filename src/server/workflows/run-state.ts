/**
 * 2.1.113 — M66 (Workflow Runs) — the loop lock and the derived run state
 * (M66 `wkck84tf`, `stke4n4t`; diagram `maszyna-stanow-przebiegu-workflow`).
 *
 * In one repository at most one loop runs: the lock is a process map keyed by
 * the repository root (two projects in one repository share HEAD), whose value
 * is the run id (2.2.43: with the holder's project beside it, when the taker
 * names it, so the run is told by the pair). It is taken at the start and released
 * on every exit of the loop (`done`, `waiting`, an error, an interruption). A
 * server restart does not rebuild it, so a run that was `running` reads as
 * `interrupted` afterwards (ac `przebieg-przerwany-restartem-serwera`).
 *
 * The state is derived, never stored, by rules in this order (2.2.43, M66
 * `wkck84tf`):
 *  1. `done` when the file has `done: true`;
 *  2. `deferred` when the run has a live entry in the start queue (a queued
 *     answer does not change the file; the head in dequeue holds the lock but
 *     does not run yet and may have no file);
 *  3. `waiting` when the file has `waiting`;
 *  4. `running` when the lock of the repository is held for this run;
 *  5. `interrupted` when the file exists;
 *  6. `not-started` when there is no file and the run's last queue entry is
 *     the trace of an exit without start.
 *
 * 2.2.43 (M66 `be15nmos`, `cghmo2ps`): the repository is busy when its loop
 * lock is held OR its start queue has a live entry. The marker of the head in
 * dequeue lives with the lock taken for the head; the hand-over releases the
 * lock and takes it for the head in one process step.
 *
 * Transitions (the diagram): start (lock taken) → `running`; `running` →
 * `waiting` (waiting written) | `interrupted` (restart, or an error without
 * waiting) | `done` (done condition, closing actions, the close commit);
 * `waiting` → `running` (resume with an answer); `interrupted` → `running`
 * (resume). A resume of a `done` run is refused (`WORKFLOW_DONE`).
 */
import path from 'node:path';
import type { WorkflowRunFile, WorkflowRunState } from '../../shared/workflow-runs.js';
import { realPathOf } from './run-git.js';
import type { WorkflowRunQueue, WorkflowRunQueueEntry } from './run-queue.js';

/** Repository root (real path) → the id of the run whose loop holds it. */
const loopLocks = new Map<string, string>();

/**
 * 2.2.43 (M66 `be15nmos`, brief §1.1): repository root (real path) → the
 * project of the run that holds its lock, when the taker named it. A run id is
 * unique within its project only, and two projects may share one repository:
 * the admission tells "this run holds the lock" by the pair (project, run).
 * Process-only, released with the lock.
 */
const loopLockProjects = new Map<string, string>();

/** 2.2.43: the holder of a repository's lock — the run and, when known, its project. */
export interface LoopLockHolder {
  readonly runId: string;
  /** `null` when the lock was taken without naming the project. */
  readonly projectId: string | null;
}

/**
 * The key of the repository's loop lock — its real root path. 2.2.43 (M66
 * `be15nmos`): it is also the key of the repository's start queue, derived
 * from the entry's project at every read and never stored.
 */
export function lockKey(repoRoot: string): string {
  return path.resolve(realPathOf(repoRoot));
}

/** The id of the run whose loop holds the repository's lock; `null` when free. */
export function loopLockHolder(repoRoot: string): string | null {
  return loopLocks.get(lockKey(repoRoot)) ?? null;
}

/** 2.2.43: the holder of the repository's lock with its project; `null` when free. */
export function loopLockHolderOf(repoRoot: string): LoopLockHolder | null {
  const key = lockKey(repoRoot);
  const runId = loopLocks.get(key);
  if (runId === undefined) return null;
  return { runId, projectId: loopLockProjects.get(key) ?? null };
}

/**
 * 2.2.43: does the run `runId` of `projectId` hold the repository's lock? A
 * holder taken without a project matches by the run id alone.
 */
export function isLoopLockHeldBy(repoRoot: string, projectId: string, runId: string): boolean {
  const holder = loopLockHolderOf(repoRoot);
  if (!holder || holder.runId !== runId) return false;
  return holder.projectId === null || holder.projectId === projectId;
}

/**
 * 2.1.121 (M17 `1gm93tt7`): is any repository's loop lock held in this
 * process? A cheap test before a caller resolves its repository root to ask
 * {@link loopLockHolder}.
 */
export function anyLoopLockHeld(): boolean {
  return loopLocks.size > 0;
}

/**
 * Takes the repository's loop lock for `runId`. `false` when another run —
 * or this one — already holds it: the start then refuses `409 WORKFLOW_RUNNING`.
 */
export function tryTakeLoopLock(repoRoot: string, runId: string, projectId?: string): boolean {
  const key = lockKey(repoRoot);
  if (loopLocks.has(key)) return false;
  loopLocks.set(key, runId);
  if (projectId !== undefined) loopLockProjects.set(key, projectId);
  return true;
}

/**
 * Releases the repository's loop lock when `runId` holds it; a no-op otherwise.
 * The loop's run in process, with its stop marker, goes with it.
 */
export function releaseLoopLock(repoRoot: string, runId: string): void {
  const key = lockKey(repoRoot);
  if (loopLocks.get(key) === runId) {
    loopLocks.delete(key);
    loopLockProjects.delete(key);
    // The marker of the head in dequeue never outlives the lock taken for the head.
    headsInDequeue.delete(key);
  }
  if (loopRuns.get(key)?.runId === runId) loopRuns.delete(key);
}

/** Test seam: forget every lock (a process restart). */
export function resetLoopLocksForTests(): void {
  loopLocks.clear();
  loopLockProjects.clear();
  loopRuns.clear();
  headsInDequeue.clear();
}

// ── the busy repository, the head in dequeue and the hand-over ────────────────

/** What the busy test reads from the start-queue store. */
export type RepositoryQueueReader = Pick<WorkflowRunQueue, 'hasLiveEntry'>;

/**
 * 2.2.43 (M66 `be15nmos`, brief §1.1): the repository is busy when its loop
 * lock is held OR its start queue has a live entry — so a new start does not
 * overtake a head that waits for its project context or for the listen after
 * a restart. Without a queue store only the lock is read.
 */
export function isRepositoryBusy(repoRoot: string, queue?: RepositoryQueueReader | null): boolean {
  if (loopLockHolder(repoRoot) !== null) return true;
  return queue ? queue.hasLiveEntry(repoRoot) : false;
}

/**
 * The mark of the head in dequeue (L10 `stke4n4t`): `cancel` — `stop` came
 * before step 10; `start-committed` — step 10 decided the start.
 */
export type HeadInDequeueMark = 'cancel' | 'start-committed';

/**
 * The marker of the head in dequeue: the entry id and at most one mark, no
 * project data. Lifetime `proces`, keyed by the repository root; a restart
 * does not rebuild it.
 */
export interface HeadInDequeue {
  readonly entryId: number;
  mark: HeadInDequeueMark | null;
}

/** Repository root (real path) → the head in dequeue that holds its lock. */
const headsInDequeue = new Map<string, HeadInDequeue>();

/** The head of a repository queue, as the lock is taken for it. */
export interface QueueHead {
  readonly runId: string;
  readonly entryId: number;
  /** 2.2.43: the head's project (the entry's `runProjectId`), held with the lock. */
  readonly projectId?: string;
}

/** Takes the free lock for `head` and sets its marker; one process step. */
function takeForHead(key: string, head: QueueHead): boolean {
  if (loopLocks.has(key)) return false;
  loopLocks.set(key, head.runId);
  if (head.projectId !== undefined) loopLockProjects.set(key, head.projectId);
  headsInDequeue.set(key, { entryId: head.entryId, mark: null });
  return true;
}

/**
 * 2.2.43 (M66 `cghmo2ps`): the take at a free lock — checks the lock is free
 * and takes it for the head in one process step (the head's project context
 * got ready, or the listen after a restart). `false` when the lock is held:
 * its release triggers the next dequeue on its own.
 */
export function tryTakeLoopLockForHead(repoRoot: string, head: QueueHead): boolean {
  return takeForHead(lockKey(repoRoot), head);
}

/**
 * 2.2.43 (M66 `cghmo2ps`, `wkck84tf` step 3): the hand-over — releases the
 * lock `runId` holds and, with a `head`, takes it for the head in the same
 * process step, with no moment the lock is free. Also the move to the next
 * head after a head's exit without start (`runId` is then the leaving head's
 * run). Without a head it is a plain release. `true` when the lock was taken
 * for the head; `false` when no head was given or `runId` did not hold the
 * lock and another run does.
 */
export function handOverLoopLock(repoRoot: string, runId: string, head?: QueueHead | null): boolean {
  releaseLoopLock(repoRoot, runId);
  if (!head) return false;
  return takeForHead(lockKey(repoRoot), head);
}

/**
 * 2.2.43 (M66 `wp4y2d40`, `wkck84tf`, endpoint `get-api-workflow-run-locks`):
 * what the read of the loop lock takes from the start-queue store — the live
 * entries of a repository queue, keyed as the lock is. The entry carries ids
 * only (workspace DB), so the read never opens the head's project DB.
 */
export type LoopLockQueueReader = Pick<WorkflowRunQueue, 'repositoryQueue'>;

/** The marker of the head in dequeue that holds the repository's lock; `null` when none. */
export function headInDequeueOf(repoRoot: string): Readonly<HeadInDequeue> | null {
  return headsInDequeue.get(lockKey(repoRoot)) ?? null;
}

/**
 * Sets `mark` on the marker of the head `entryId`, in one indivisible step
 * with the check: the mark is set only when the marker of that entry exists
 * and bears no mark yet. Returns the mark in effect after the call — `mark`
 * when it was set, the earlier mark when one was already set, `null` when
 * `entryId` is not the head in dequeue.
 */
export function markHeadInDequeue(repoRoot: string, entryId: number, mark: HeadInDequeueMark): HeadInDequeueMark | null {
  const marker = headsInDequeue.get(lockKey(repoRoot));
  if (!marker || marker.entryId !== entryId) return null;
  marker.mark ??= mark;
  return marker.mark;
}

/**
 * Ends the marker of the head `entryId` (the entry left as `cancelled` in
 * step 10, or the live entry ended: the start commit of a new start, the
 * `start_seq` bump of a resume). The lock stays where it is.
 */
export function clearHeadInDequeue(repoRoot: string, entryId: number): void {
  const key = lockKey(repoRoot);
  if (headsInDequeue.get(key)?.entryId === entryId) headsInDequeue.delete(key);
}

// ── the loop's run in process and its stop marker ────────────────────────────

/**
 * 2.1.114 (M66 `stke4n4t`, `wkck84tf`): the loop's run in process, with its
 * stop marker. Lifetime `proces`: it lives while the loop holds the lock and
 * goes with the lock's release — a restart does not rebuild it, so the marker
 * does not survive a restart.
 */
export interface LoopRunHandle {
  readonly runId: string;
  /** Set by `stop_workflow`; the loop exits at its next checkpoint. */
  stopRequested: boolean;
  /** Aborts the turn of the run's sub-thread in progress; set by the loop. */
  abortTurn: (() => void) | null;
  /**
   * 2.1.142 (M66 `1juyomaa`, `vig1wpm2`): interrupts the running node
   * instance through its type's executor (and aborts its stop signal); set by
   * the loop for the time of one instance, `null` otherwise. What the
   * interruption means for an instance of a type is its card's (e.g. a
   * running command of `checks` is aborted, M68 `0gigzc06`).
   */
  interruptInstance?: (() => void) | null;
}

/** Repository root (real path) → the run of the loop that holds its lock. */
const loopRuns = new Map<string, LoopRunHandle>();

/**
 * The run in process of the loop of `runId`, made when first asked for while
 * the loop holds the repository's lock; `null` when it does not hold it.
 */
export function loopRunOf(repoRoot: string, runId: string): LoopRunHandle | null {
  const key = lockKey(repoRoot);
  if (loopLocks.get(key) !== runId) return null;
  let handle = loopRuns.get(key);
  if (!handle || handle.runId !== runId) {
    handle = { runId, stopRequested: false, abortTurn: null };
    loopRuns.set(key, handle);
  }
  return handle;
}

/**
 * 2.1.114 (`stop_workflow`, M66 `wkck84tf`): with the loop of `runId` running
 * in this process, sets its stop marker and aborts the turn of its sub-thread
 * in progress; `true` then. A run without a loop in process (`waiting`,
 * `interrupted`, `done`) is left as it is: `false`. Idempotent.
 */
export function requestLoopRunStop(repoRoot: string, runId: string): boolean {
  const handle = loopRunOf(repoRoot, runId);
  if (!handle) return false;
  handle.stopRequested = true;
  try {
    handle.abortTurn?.();
  } catch {
    // An abort that fails leaves the turn to end on its own; the loop stops at its next checkpoint.
  }
  try {
    handle.interruptInstance?.();
  } catch {
    // The instance then ends on its own (or at its time limit); the loop stops at the checkpoint after it.
  }
  return true;
}

/** 2.2.43: what the stop of a run uses of the start-queue store. */
export type RunStopQueueStore = Pick<WorkflowRunQueue, 'liveEntryOf' | 'markExit' | 'queueKeyOf'>;

/** 2.2.43 (M66 `ewp8o2w6`): the run's place in the start queue, for its stop. */
export interface WorkflowRunStopQueue {
  /** The start-queue store. */
  queue: RunStopQueueStore;
  /** The run's project. */
  projectId: string;
  /**
   * The run's queue entry left as `cancelled` by this stop (a live entry whose
   * dequeue had not begun): the delivery of the `not-started` message with the
   * reason `cancelled` to the dispatcher of a run with a dispatch index row
   * (`WorkflowRunDispatch.onQueueExit`), from every channel.
   */
  onCancelled?: (entry: WorkflowRunQueueEntry) => void;
}

/** 2.2.43 (M66 `ewp8o2w6`, `vig1wpm2`): what a stop did. */
export interface WorkflowRunStopOutcome {
  /** `true` only when this call cancelled the run's live queue entry: the run will not start. */
  cancelled?: true;
  /** The head was past its decided start: the stop marker of its loop was set instead. */
  cancelTooLate?: true;
}

/**
 * 2.2.43 (M66 `ewp8o2w6`, `vig1wpm2`; brief §1.10) — `stop_workflow` with the
 * start queue, in every channel:
 *  - a live entry whose dequeue has not begun leaves as `cancelled` (a trace)
 *    → `cancelled`; the state is then `not-started` (a new start) or the
 *    file's (a resume: nothing is written, so `waiting` or `interrupted`);
 *  - the head in dequeue before its decided start gets the cancel mark →
 *    `cancelled` (step 10 lets it leave as `cancelled`); a head that already
 *    bears the cancel mark returns nothing more (the repeat of the cancel);
 *  - the head after its decided start: no cancel, the stop marker of its loop's
 *    run → `cancelTooLate` (the run starts and stops at its first checkpoint);
 *  - otherwise the stop of a loop running in this process
 *    ({@link requestLoopRunStop}); a trace or a run without a loop is left as
 *    it is.
 * Idempotent: a repeated call finds no live entry and returns nothing more.
 * Runs within one process step (the store is synchronous), so a dequeue never
 * begins between the check and the cancel.
 */
export function requestWorkflowRunStop(
  repoRoot: string | null,
  runId: string,
  queued?: WorkflowRunStopQueue | null,
): WorkflowRunStopOutcome {
  const entry = queued ? queued.queue.liveEntryOf(queued.projectId, runId) : null;
  if (queued && entry) {
    const queueKey = queued.queue.queueKeyOf(queued.projectId) ?? repoRoot;
    const head = queueKey !== null ? headInDequeueOf(queueKey) : null;
    if (queueKey !== null && head?.entryId === entry.id) {
      // A repeated stop on a head already cancelled: the same state, no `cancelled` again.
      if (head.mark === 'cancel') return {};
      if (head.mark === 'start-committed') {
        requestLoopRunStop(queueKey, runId);
        return { cancelTooLate: true };
      }
      const mark = markHeadInDequeue(queueKey, entry.id, 'cancel');
      if (mark === 'cancel') return { cancelled: true };
      if (mark === 'start-committed') {
        requestLoopRunStop(queueKey, runId);
        return { cancelTooLate: true };
      }
    }
    const left = queued.queue.markExit(entry.id, 'cancelled');
    if (left?.exit === 'cancelled') {
      try {
        queued.onCancelled?.(left);
      } catch {
        // The delivery is the dispatch index's; the cancel stands either way.
      }
      return { cancelled: true };
    }
    return {};
  }
  if (repoRoot) requestLoopRunStop(repoRoot, runId);
  return {};
}

/** What the derived state reads from the start-queue store. */
export type RunQueueReader = Pick<WorkflowRunQueue, 'liveEntryOf' | 'lastEntryOf'>;

/** The state a run file alone gives, with no lock to read (rules 1, 3, 5). */
function fileOnlyState(file: Pick<WorkflowRunFile, 'done' | 'waiting'>): WorkflowRunState {
  if (file.done) return 'done';
  if (file.waiting) return 'waiting';
  return 'interrupted';
}

/**
 * 2.2.43 (M66 `ewp8o2w6`): the state the answer of `stop_workflow` carries,
 * after {@link requestWorkflowRunStop}. The derived state of
 * {@link workflowRunState}, except for the head in dequeue that bears the
 * cancel mark: its entry is still live until step 10 lets it leave as
 * `cancelled`, but the run will not start — its state is the one of a
 * cancelled entry, `not-started` (a new start, no file) or the file's (a
 * resume: nothing is written, so `waiting` or `interrupted`), the same in the
 * first answer and in every repeat. `repoRoot` `null` — no lock can be read:
 * a run without a file is told by its queue entries alone. `null` — no such
 * run.
 */
export function workflowRunStopState(
  file: Pick<WorkflowRunFile, 'id' | 'done' | 'waiting'> | null,
  repoRoot: string | null,
  queued?: (WorkflowRunQueueRef & { queue: RunQueueReader & Partial<Pick<WorkflowRunQueue, 'queueKeyOf'>> }) | null,
): WorkflowRunState | null {
  const runId = file?.id ?? queued?.runId ?? null;
  if (file?.done) return 'done';
  const live = queued && runId !== null ? queued.queue.liveEntryOf(queued.projectId, runId) : null;
  if (queued && live) {
    const queueKey = queued.queue.queueKeyOf?.(queued.projectId) ?? repoRoot;
    const head = queueKey !== null ? headInDequeueOf(queueKey) : null;
    if (head?.entryId === live.id && head.mark === 'cancel') return file ? fileOnlyState(file) : 'not-started';
    return 'deferred';
  }
  if (repoRoot !== null) return workflowRunState(file, repoRoot, queued);
  if (file) return fileOnlyState(file);
  if (queued && runId !== null) {
    const last = queued.queue.lastEntryOf(queued.projectId, runId);
    if (last && last.exit !== null) return 'not-started';
  }
  return null;
}

/** The run's place in the start queue, for the queue rules of the state. */
export interface WorkflowRunQueueRef {
  /** The start-queue store. */
  queue: RunQueueReader;
  /** The run's project. */
  projectId: string;
  /** The run's id; defaults to the file's `id` (required without a file). */
  runId?: string;
}

/**
 * The derived state of a run (M66 `wkck84tf`), by the rules in order: `done`
 * → `deferred` (a live queue entry) → `waiting` → `running` (the lock held
 * for the run) → `interrupted` (the file exists) → `not-started` (no file, the
 * last entry is a trace). A run without a file is allowed: `null` when it has
 * neither a live entry, nor the lock, nor a trace — no such run. Without
 * `queued` the queue rules are skipped.
 */
export function workflowRunState(
  file: Pick<WorkflowRunFile, 'id' | 'done' | 'waiting'>,
  repoRoot: string,
  queued?: WorkflowRunQueueRef | null,
): WorkflowRunState;
export function workflowRunState(
  file: Pick<WorkflowRunFile, 'id' | 'done' | 'waiting'> | null,
  repoRoot: string,
  queued?: WorkflowRunQueueRef | null,
): WorkflowRunState | null;
export function workflowRunState(
  file: Pick<WorkflowRunFile, 'id' | 'done' | 'waiting'> | null,
  repoRoot: string,
  queued?: WorkflowRunQueueRef | null,
): WorkflowRunState | null {
  const runId = file?.id ?? queued?.runId ?? null;
  if (file?.done) return 'done';
  if (queued && runId !== null && queued.queue.liveEntryOf(queued.projectId, runId)) return 'deferred';
  if (file?.waiting) return 'waiting';
  if (runId !== null && loopLockHolder(repoRoot) === runId) return 'running';
  if (file) return 'interrupted';
  if (queued && runId !== null) {
    const last = queued.queue.lastEntryOf(queued.projectId, runId);
    if (last && last.exit !== null) return 'not-started';
  }
  return null;
}

/**
 * The derived state of a run WITH a file (M66 `wkck84tf`) where a commit
 * repository may be missing: with `repoRoot`, {@link workflowRunState};
 * without it no loop can hold a lock, so the rules read `done` → `deferred`
 * (a live queue entry, only with `queued`) → the file's own state.
 */
export function workflowRunStateOrFileOnly(
  file: Pick<WorkflowRunFile, 'id' | 'done' | 'waiting'>,
  repoRoot: string | null,
  queued?: WorkflowRunQueueRef | null,
): WorkflowRunState {
  if (repoRoot) return workflowRunState(file, repoRoot, queued);
  if (file.done) return 'done';
  if (queued && queued.queue.liveEntryOf(queued.projectId, queued.runId ?? file.id)) return 'deferred';
  return fileOnlyState(file);
}

/** The kind of start the state allows, before any other check. */
export type WorkflowStartKind =
  /** `waiting` → `running`: the answer is required. */
  | 'answer'
  /** `interrupted` → `running`: an answer is not expected. */
  | 'resume';

/**
 * The transition a resume of a run in `state` takes, or the refusal code.
 * `running` refuses `WORKFLOW_RUNNING`; `waiting` without an answer
 * `ANSWER_REQUIRED`; an answer outside `waiting` `ANSWER_NOT_EXPECTED`;
 * `done` `WORKFLOW_DONE`. 2.2.43 (M66 `yevhwzus`, `5mi1wft5`): `deferred`
 * refuses `WORKFLOW_RUN_DEFERRED` in every channel, with or without an
 * answer — while the live entry lasts the run is a queue entry to the caller;
 * `not-started` has no file to resume, `WORKFLOW_RUN_NOT_FOUND` (a start
 * without `new` of its input replaces the trace as a new start with the same
 * id instead).
 */
export function resumeTransition(
  state: WorkflowRunState,
  opts: { answer?: string | null } = {},
):
  | { ok: true; kind: WorkflowStartKind }
  | {
      ok: false;
      code: 'WORKFLOW_RUNNING' | 'ANSWER_REQUIRED' | 'ANSWER_NOT_EXPECTED' | 'WORKFLOW_DONE' | 'WORKFLOW_RUN_DEFERRED' | 'WORKFLOW_RUN_NOT_FOUND';
    } {
  const hasAnswer = typeof opts.answer === 'string' && opts.answer.trim().length > 0;
  switch (state) {
    case 'running':
      return { ok: false, code: 'WORKFLOW_RUNNING' };
    case 'waiting':
      return hasAnswer ? { ok: true, kind: 'answer' } : { ok: false, code: 'ANSWER_REQUIRED' };
    case 'interrupted':
      return hasAnswer ? { ok: false, code: 'ANSWER_NOT_EXPECTED' } : { ok: true, kind: 'resume' };
    case 'done':
      return { ok: false, code: 'WORKFLOW_DONE' };
    case 'deferred':
      return { ok: false, code: 'WORKFLOW_RUN_DEFERRED' };
    case 'not-started':
      return { ok: false, code: 'WORKFLOW_RUN_NOT_FOUND' };
  }
}
