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
 * Takes the repository's loop lock for `runId`. `false` when another run —
 * or this one — already holds it: the start then refuses `409 WORKFLOW_RUNNING`.
 */
export function tryTakeLoopLock(repoRoot: string, runId: string): boolean {
  const key = lockKey(repoRoot);
  if (loopLocks.has(key)) return false;
  loopLocks.set(key, runId);
  return true;
}

/** Releases the repository's loop lock when `runId` holds it; a no-op otherwise. */
export function releaseLoopLock(repoRoot: string, runId: string): void {
  const key = lockKey(repoRoot);
  if (loopLocks.get(key) === runId) loopLocks.delete(key);
}

/** Test seam: forget every lock (a process restart). */
export function resetLoopLocksForTests(): void {
  loopLocks.clear();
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
