/**
 * 2.1.113 — M66 (Workflow Runs) — the loop lock and the derived run state
 * (M66 `wkck84tf`, `stke4n4t`; diagram `maszyna-stanow-przebiegu-workflow`).
 *
 * In one repository at most one loop runs: the lock is a process map keyed by
 * the repository root (two projects in one repository share HEAD), whose value
 * is the run id alone — no project data. It is taken at the start and released
 * on every exit of the loop (`done`, `waiting`, an error, an interruption). A
 * server restart does not rebuild it, so a run that was `running` reads as
 * `interrupted` afterwards (ac `przebieg-przerwany-restartem-serwera`).
 *
 * The state is derived, never stored:
 *  - `done` when the file has `done: true`;
 *  - `waiting` when it has `waiting`;
 *  - `running` when the lock of the repository is held for this run;
 *  - `interrupted` otherwise.
 *
 * Transitions (the diagram): start (lock taken) → `running`; `running` →
 * `waiting` (waiting written) | `interrupted` (restart, or an error without
 * waiting) | `done` (done condition, closing actions, the close commit);
 * `waiting` → `running` (resume with an answer); `interrupted` → `running`
 * (resume); `done` → `done` (resume with a pending `retried` action: that
 * action only).
 */
import path from 'node:path';
import type { WorkflowRunFile, WorkflowRunState } from '../../shared/workflow-runs.js';
import { realPathOf } from './run-git.js';

/** Repository root (real path) → the id of the run whose loop holds it. */
const loopLocks = new Map<string, string>();

function lockKey(repoRoot: string): string {
  return path.resolve(realPathOf(repoRoot));
}

/** The id of the run whose loop holds the repository's lock; `null` when free. */
export function loopLockHolder(repoRoot: string): string | null {
  return loopLocks.get(lockKey(repoRoot)) ?? null;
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
export function tryTakeLoopLock(repoRoot: string, runId: string): boolean {
  const key = lockKey(repoRoot);
  if (loopLocks.has(key)) return false;
  loopLocks.set(key, runId);
  return true;
}

/**
 * Releases the repository's loop lock when `runId` holds it; a no-op otherwise.
 * The loop's run in process, with its stop marker, goes with it.
 */
export function releaseLoopLock(repoRoot: string, runId: string): void {
  const key = lockKey(repoRoot);
  if (loopLocks.get(key) === runId) loopLocks.delete(key);
  if (loopRuns.get(key)?.runId === runId) loopRuns.delete(key);
}

/** Test seam: forget every lock (a process restart). */
export function resetLoopLocksForTests(): void {
  loopLocks.clear();
  loopRuns.clear();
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
   * 2.1.115 (M66 `wkck84tf`): aborts the run's check in progress; set by the
   * loop for the time of one check, `null` otherwise. 2.1.117 (M66 `vig1wpm2`):
   * what the abort means for the command is the project command executor's
   * (M68 `0gigzc06`).
   */
  abortCheck?: (() => void) | null;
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
    handle.abortCheck?.();
  } catch {
    // The check then ends on its own (or at its time limit); the loop stops at the checkpoint after it.
  }
  return true;
}

/** The derived state of a run (M66 `wkck84tf`). */
export function workflowRunState(file: Pick<WorkflowRunFile, 'id' | 'done' | 'waiting'>, repoRoot: string): WorkflowRunState {
  if (file.done) return 'done';
  if (file.waiting) return 'waiting';
  if (loopLockHolder(repoRoot) === file.id) return 'running';
  return 'interrupted';
}

/** The kind of start the state allows, before any other check. */
export type WorkflowStartKind =
  /** `waiting` → `running`: the answer is required. */
  | 'answer'
  /** `interrupted` → `running`: an answer is not expected. */
  | 'resume'
  /** `done` → `done`: only a pending `retried` closing action runs. */
  | 'retry-close-actions';

/**
 * The transition a resume of a run in `state` takes, or the refusal code.
 * `running` refuses `WORKFLOW_RUNNING`; `waiting` without an answer
 * `ANSWER_REQUIRED`; an answer outside `waiting` `ANSWER_NOT_EXPECTED`;
 * `done` without a pending `retried` action `WORKFLOW_DONE`.
 */
export function resumeTransition(
  state: WorkflowRunState,
  opts: { answer?: string | null; pendingRetriedAction: boolean },
):
  | { ok: true; kind: WorkflowStartKind }
  | { ok: false; code: 'WORKFLOW_RUNNING' | 'ANSWER_REQUIRED' | 'ANSWER_NOT_EXPECTED' | 'WORKFLOW_DONE' } {
  const hasAnswer = typeof opts.answer === 'string' && opts.answer.trim().length > 0;
  switch (state) {
    case 'running':
      return { ok: false, code: 'WORKFLOW_RUNNING' };
    case 'waiting':
      return hasAnswer ? { ok: true, kind: 'answer' } : { ok: false, code: 'ANSWER_REQUIRED' };
    case 'interrupted':
      return hasAnswer ? { ok: false, code: 'ANSWER_NOT_EXPECTED' } : { ok: true, kind: 'resume' };
    case 'done':
      if (hasAnswer) return { ok: false, code: 'ANSWER_NOT_EXPECTED' };
      return opts.pendingRetriedAction ? { ok: true, kind: 'retry-close-actions' } : { ok: false, code: 'WORKFLOW_DONE' };
  }
}
