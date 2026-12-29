/**
 * 2.2.43 — M66 "Wyjęcie z kolejki" (`xuqbgqkj`, `cghmo2ps`, `4x1gaif3`;
 * `wkck84tf`, `vig1wpm2`, `0inanmbo`, `1o5r047d`; brief §1.5–§1.7).
 *
 * The dequeue of the head of a repository's start queue. It always begins with
 * the loop lock: no step of a dequeue and no start commit happens before the
 * lock is taken for the head, together with the marker of the head in dequeue
 * (`./run-state.ts`). A head whose project context is not ready holds no lock.
 *
 * Triggers and the way the lock is taken (`cghmo2ps`):
 *  - the loop leaves `running` (`waiting`, `done`, `interrupted`, also after a
 *    stop — step 3 of `vig1wpm2` — and an error): {@link WorkflowRunDequeue.handOver},
 *    the release and the take for the head in one process step;
 *  - a refusal of a start that releases the lock without a loop (e.g. a failed
 *    start commit): the same hand-over;
 *  - a head leaving without start: the move to the next head, again without a
 *    moment the lock is free;
 *  - the head's project context got ready, or the listen after a restart:
 *    {@link WorkflowRunDequeue.tryDequeue}, the check that the lock is free and
 *    its take for the head in one process step; a held lock — nothing happens,
 *    its release triggers the next dequeue.
 *
 * The start of the head runs the admission of `./start.ts` with the lock
 * already held ({@link WorkflowDequeueStart}): the checks, the loop's run with
 * its stop marker and no node yet (step 9), the cancel check and the mark
 * „start decided” in one indivisible step (step 10), then the usual order of a
 * start (step 11) — a new start commits `C4s-Step: start`, then the workflow
 * thread and `entry`; a resume grows `start_seq`, then the thread and the run.
 * The live entry ends after the start commit, after the `start_seq` growth, or
 * as the loop starts (a run without an index row); the marker goes with it. A
 * failure before leaves the entry live; the dequeue then lets it leave without
 * start (`refused`, or `cancelled` after step 10 found the cancel mark) and
 * moves the lock to the next head.
 *
 * The dispatcher's thread is not read here: an entry whose dispatcher's
 * thread was deleted starts as any other (brief §1.7).
 *
 * The head's project context (`vzidc3ls`, L10 `stke4n4t`; brief §1.7):
 *  - `building` (queued, being built, or not taken in by the cache yet): the
 *    head waits and keeps its place — an entry behind it does not start
 *    before it, and its live entry keeps the repository busy, so a foreign
 *    start queues or gets `409 WORKFLOW_RUNNING`. The head holds no lock: the
 *    lock is released plainly, and the repository's key goes to the retry
 *    queue (every 60 s, {@link WorkflowRunDequeue.retryWaiting}). The
 *    readiness of the context ({@link WorkflowRunDequeue.contextChanged})
 *    triggers the take at a free lock; a held lock — nothing happens;
 *  - `needs-activation`, `failed` or `disposed` — also a head whose project
 *    needs activation after a restart: the head leaves without start with
 *    `PROJECT_NOT_READY`, and the lock moves to the next head. The dequeue
 *    never activates, builds or retries a project's context itself.
 *
 * The steps 1–8 of a dequeue (`4x1gaif3`, `vzidc3ls`, `5mi1wft5`), in the
 * context of the head's project and under the lock taken for the head:
 *  1. the head's project is no longer in the workspace → the entry leaves
 *     `refused` with `PROJECT_NOT_IN_WORKSPACE`; its payload is not touched
 *     (the project's slot is gone), the code is derived at the delivery from
 *     the project's absence;
 *     a context in `needs-activation`, `failed` or `disposed` → `PROJECT_NOT_READY`;
 *     a context in `building` → the head waits (the lock is released plainly);
 *  2. no payload → `WORKFLOW_RUN_NOT_FOUND`;
 *  3. the access anew: the dispatcher's `workflow-runs:dispatch` toward the
 *     run's project ({@link WorkflowRunDequeueDeps.admitDispatcher}) and, in the
 *     admission, the run project's `workflow:dispatch` toward the Workflow
 *     project → `ACCESS_DENIED`;
 *  4.–8. the admission of `./start.ts` read NOW: a new start on a release reads
 *     the Workflow project's latest release at this moment (or the explicit
 *     `releaseSha`), a draft start its working tree at this moment and copies
 *     the description into the run file; the payload's settings against that
 *     description, the input (`WORKFLOW_INPUT_NOT_FOUND`), the resume's checks.
 * A refusal at dequeue answers no operation: the entry leaves `refused`, its
 * code and message in the payload (when the project exists), and the lock moves
 * to the next head in the same process step, iteratively; an empty queue
 * releases it. The trace of a new start gives the run the state `not-started`.
 */
import type { WorkflowRunInput } from '../../shared/workflow-runs.js';
import { DomainError } from '../services/tags.js';
import { startWorkflowRun, type StartedWorkflowRun, type WorkflowLoopDeps } from './loop.js';
import type { WorkflowRunQueue, WorkflowRunQueueEntry, WorkflowRunQueuePayload } from './run-queue.js';
import { clearHeadInDequeue, handOverLoopLock, lockKey, releaseLoopLock, tryTakeLoopLockForHead, type QueueHead } from './run-state.js';
import {
  WorkflowDequeueCancelled,
  WorkflowStartRefusalError,
  type WorkflowAnsweredBy,
  type WorkflowStartProject,
  type WorkflowStartRequest,
} from './start.js';

/** The code of the exit of a head whose start failed for a reason that is no engine refusal. */
export const DEQUEUE_START_FAILED = 'WORKFLOW_START_FAILED';

/** The head's project context, ready to start the head in. */
export interface WorkflowDequeueContext {
  /** The project the head's run starts in. */
  project: WorkflowStartProject;
  /**
   * The loop's deps of a start of that project. The dequeue sets
   * `handOverLock` and `dequeue` itself; whatever the deps carry of them is
   * replaced.
   */
  loopDeps: WorkflowLoopDeps;
}

/**
 * 2.2.43 (M66 `4x1gaif3` step 1, `vzidc3ls`): the head's project cannot give a
 * context to start in, and the head leaves without start:
 * `not-in-workspace` — the project is no longer in the workspace
 * (`PROJECT_NOT_IN_WORKSPACE`); `not-ready` — its context is in
 * `needs-activation`, `failed` or `disposed` (`PROJECT_NOT_READY`).
 */
export type WorkflowDequeueUnavailable =
  | { unavailable: 'not-in-workspace' }
  | { unavailable: 'not-ready'; message?: string };

/** The code of the exit of a head whose project left the workspace (step 1). */
export const DEQUEUE_PROJECT_NOT_IN_WORKSPACE = 'PROJECT_NOT_IN_WORKSPACE';
/** The code of the exit of a head whose project context cannot become ready on its own (`vzidc3ls`). */
export const DEQUEUE_PROJECT_NOT_READY = 'PROJECT_NOT_READY';

/**
 * The interval of the retry queue of the repositories whose head waits for its
 * project context — the 60 s of the delivery retry queue (L10 `stke4n4t`).
 */
export const DEQUEUE_RETRY_INTERVAL_MS = 60_000;

function isUnavailable(c: WorkflowDequeueContext | WorkflowDequeueUnavailable): c is WorkflowDequeueUnavailable {
  return 'unavailable' in c;
}

/** The code and message of a refusal thrown by a step of a dequeue. */
function refusalOf(err: unknown): { code: string; message: string } {
  if (err instanceof WorkflowStartRefusalError || err instanceof DomainError) return { code: err.code, message: err.message };
  return { code: DEQUEUE_START_FAILED, message: err instanceof Error ? err.message : String(err) };
}

/** What the dequeue uses of the start-queue store. */
export type WorkflowDequeueStore = Pick<WorkflowRunQueue, 'headOf' | 'read' | 'entry' | 'markExit' | 'remove'>;

export interface WorkflowRunDequeueDeps {
  store: WorkflowDequeueStore;
  /**
   * The project context of a head's project, when it is ready now; `null`
   * when the head waits (a context in `building`) — the lock is then released
   * plainly and the head keeps its place (its readiness triggers
   * {@link WorkflowRunDequeue.tryDequeue}). {@link WorkflowDequeueUnavailable}
   * when the head cannot start at all: it leaves without start.
   */
  contextOf: (projectId: string) => WorkflowDequeueContext | WorkflowDequeueUnavailable | null;
  /**
   * 2.2.43 (M66 `4x1gaif3` step 3): the access check of the dispatcher anew —
   * for an entry with a dispatch index row, the dispatcher project's
   * `workflow-runs:dispatch` toward the run's project when it is another
   * project. Throws the refusal (`ACCESS_DENIED`). The workspace's check is
   * `workflowRunDispatcherAdmission` of `./run-dequeue-checks.ts`. Absent —
   * nothing checked (fixtures).
   */
  admitDispatcher?: (entry: WorkflowRunQueueEntry) => void;
  log?: (message: string, err?: unknown) => void;
  /** Called once a head's loop is going (the run's handle, as a start answers it). */
  onStarted?: (started: StartedWorkflowRun, entry: WorkflowRunQueueEntry) => void;
  /**
   * Called once a head left the queue without start, with the refusal it left
   * with (absent at `cancelled` and at a project gone from the workspace) —
   * 2.2.43 (M66 `5mi1wft5`): the delivery of the `not-started` message
   * (`WorkflowRunDispatch.onQueueExit`).
   */
  onExited?: (entry: WorkflowRunQueueEntry, refusal?: { code: string; message: string }) => void;
  /** The retry queue's clock; Node's timers (unref'd) by default. */
  timers?: {
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (handle: unknown) => void;
  };
  /** The retry interval; {@link DEQUEUE_RETRY_INTERVAL_MS} by default. */
  retryIntervalMs?: number;
}

/** The start request of a head, from its entry and payload. */
export function dequeuedStartRequest(entry: WorkflowRunQueueEntry, payload: WorkflowRunQueuePayload): WorkflowStartRequest {
  if (entry.kind === 'start') {
    return {
      kind: 'new',
      workflowProject: entry.workflowProjectId ?? '',
      input: (payload.input ?? {}) as WorkflowRunInput,
      ...(payload.settings !== null && typeof payload.settings === 'object'
        ? { settings: payload.settings as Record<string, unknown> }
        : {}),
      ...(payload.draft ? { draft: true } : {}),
      ...(payload.releaseSha ? { releaseSha: payload.releaseSha } : {}),
      createdBy: payload.createdBy,
    };
  }
  return {
    kind: 'resume',
    id: entry.runId,
    ...(payload.answer !== null ? { answer: payload.answer } : {}),
    ...(payload.answer !== null && payload.answeredBy !== null ? { answeredBy: payload.answeredBy as WorkflowAnsweredBy } : {}),
  };
}

/**
 * The dequeue of the repositories' start queues (lifetime `proces`). The queue
 * is in the store, the lock and the marker of the head in dequeue in
 * `./run-state.ts`; the dequeue itself keeps only the keys of the repositories
 * whose head waits for its project context (the retry queue, L10 `stke4n4t`),
 * no project's data.
 */
export class WorkflowRunDequeue {
  /** Lock key → the repository root of a queue whose head waits for its project context. */
  private readonly waiting = new Map<string, string>();
  private timer: unknown = null;

  constructor(private readonly deps: WorkflowRunDequeueDeps) {}

  /**
   * The readiness trigger (`cghmo2ps`, `vzidc3ls`): a project context left
   * `building` (ready, or a state it cannot leave on its own). Every waiting
   * repository tries the take at a free lock for its head; a held lock —
   * nothing happens. `projectId` narrows nothing: the head is read anew.
   */
  contextChanged(_projectId?: string): void {
    this.retryWaiting();
  }

  /**
   * One round of the retry queue: every repository whose head waits for its
   * project context tries the take at a free lock. A repository whose head no
   * longer waits leaves the queue; an empty queue stops the timer. Exposed for
   * the timer and for tests.
   */
  retryWaiting(): void {
    for (const repoRoot of [...this.waiting.values()]) {
      try {
        this.tryDequeue(repoRoot);
      } catch (err) {
        this.deps.log?.(`the retried dequeue of ${repoRoot} failed`, err);
      }
    }
    if (this.waiting.size === 0) this.stopTimer();
  }

  /** The repositories in the retry queue (keys only). */
  waitingCount(): number {
    return this.waiting.size;
  }

  /** Is the head of the repository's queue waiting for its project context? */
  isWaiting(repoRoot: string): boolean {
    return this.waiting.has(lockKey(repoRoot));
  }

  /** Stops the retry queue — the process's close. */
  close(): void {
    this.stopTimer();
    this.waiting.clear();
  }

  private stopTimer(): void {
    if (this.timer !== null) (this.deps.timers?.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)))(this.timer);
    this.timer = null;
  }

  /** The head of `repoRoot` waits for its project context: its key goes to the retry queue. */
  private wait(repoRoot: string): void {
    this.waiting.set(lockKey(repoRoot), repoRoot);
    if (this.timer !== null) return;
    const set =
      this.deps.timers?.setInterval ??
      ((fn: () => void, ms: number) => {
        const handle = setInterval(fn, ms);
        handle.unref?.();
        return handle;
      });
    this.timer = set(() => this.retryWaiting(), this.deps.retryIntervalMs ?? DEQUEUE_RETRY_INTERVAL_MS);
  }

  private unwait(repoRoot: string): void {
    this.waiting.delete(lockKey(repoRoot));
  }

  /**
   * The hand-over (`cghmo2ps`, `wkck84tf` step 3): releases the lock `runId`
   * holds and, when the head of the repository queue can start (its project
   * context is ready), takes it for the head in the same process step and
   * starts the dequeue. An empty queue, or a head that cannot start, gets a
   * plain release. `true` when the lock went to a head.
   */
  handOver(repoRoot: string, runId: string): boolean {
    const next = this.readyHead(repoRoot);
    if (!handOverLoopLock(repoRoot, runId, next?.head ?? null) || !next) return false;
    this.begin(repoRoot, next.entry, next.context);
    return true;
  }

  /**
   * The take at a free lock (`cghmo2ps`): the head's project context got
   * ready, or the listen after a restart. Checks the lock is free and takes it
   * for the head in one process step; a held lock — nothing happens. `true`
   * when the lock went to the head.
   */
  tryDequeue(repoRoot: string): boolean {
    const next = this.readyHead(repoRoot);
    if (!next || !tryTakeLoopLockForHead(repoRoot, next.head)) return false;
    this.begin(repoRoot, next.entry, next.context);
    return true;
  }

  /**
   * 2.2.43 (M66 `qwnu3zlx`, `cghmo2ps`): the listen after a restart. No loop
   * runs and every lock is free; the marker of the head in dequeue lived in the
   * old process only and is not restored, so no head is in dequeue. Each
   * repository queue (one per lock key, whatever project of it named the
   * root) takes the free lock for its head and only then dequeues it — the
   * head holds the lock before its start commit and starts without a new call.
   * A head whose project context is still in build waits without the lock (its
   * readiness triggers the take). Returns the number of heads that took the lock.
   */
  dequeueAfterListen(repoRoots: Iterable<string>): number {
    const seen = new Set<string>();
    let taken = 0;
    for (const repoRoot of repoRoots) {
      const key = lockKey(repoRoot);
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (this.tryDequeue(repoRoot)) taken += 1;
      } catch (err) {
        this.deps.log?.(`the dequeue of ${repoRoot} after listen failed`, err);
      }
    }
    return taken;
  }

  /** The head of the repository queue with its ready project context, or `null`. */
  private readyHead(
    repoRoot: string,
  ): { entry: WorkflowRunQueueEntry; head: QueueHead; context: WorkflowDequeueContext | WorkflowDequeueUnavailable } | null {
    let entry: WorkflowRunQueueEntry | null;
    try {
      entry = this.deps.store.headOf(repoRoot);
    } catch (err) {
      this.deps.log?.(`reading the start queue of ${repoRoot} failed`, err);
      return null;
    }
    if (!entry) {
      this.unwait(repoRoot);
      return null;
    }
    let context: WorkflowDequeueContext | WorkflowDequeueUnavailable | null;
    try {
      context = this.deps.contextOf(entry.runProjectId);
    } catch (err) {
      // A failing context read is a head that cannot start now: a plain release, retried.
      this.deps.log?.(`reading the project context of ${entry.runProjectId} failed`, err);
      context = null;
    }
    if (!context) {
      // `vzidc3ls`: the head waits for its project context, holding no lock; the order stays.
      this.wait(repoRoot);
      return null;
    }
    this.unwait(repoRoot);
    return { entry, head: { runId: entry.runId, entryId: entry.id, projectId: entry.runProjectId }, context };
  }

  /** Starts the dequeue of a head that holds the lock; never rejects. */
  private begin(repoRoot: string, entry: WorkflowRunQueueEntry, context: WorkflowDequeueContext | WorkflowDequeueUnavailable): void {
    if (isUnavailable(context)) {
      // Step 1 (`vzidc3ls`): the head leaves at once; the lock moves to the next head in this step.
      if (context.unavailable === 'not-in-workspace') {
        // The project's slot is gone: nothing goes to the payload, the code is derived at delivery.
        this.leave(repoRoot, entry, 'refused');
      } else {
        this.leave(repoRoot, entry, 'refused', {
          code: DEQUEUE_PROJECT_NOT_READY,
          message: context.message ?? `The project ${entry.runProjectId} of workflow run ${entry.runId} is not ready.`,
        });
      }
      return;
    }
    void this.dequeue(repoRoot, entry, context).catch((err: unknown) => {
      this.deps.log?.(`the dequeue of workflow run ${entry.runProjectId}/${entry.runId} failed`, err);
    });
  }

  /**
   * Is the entry still live (not ended by a start, not left without start)?
   * A failing read counts as an entry no longer live, so the lock is handed
   * over (or released) rather than kept.
   */
  private isLive(entryId: number): boolean {
    try {
      return this.deps.store.entry(entryId)?.exit === null;
    } catch (err) {
      this.deps.log?.(`reading the start-queue entry ${entryId} failed`, err);
      return false;
    }
  }

  private async dequeue(repoRoot: string, entry: WorkflowRunQueueEntry, context: WorkflowDequeueContext): Promise<void> {
    // Step 2: an entry without a payload.
    let read: ReturnType<WorkflowDequeueStore['read']>;
    try {
      read = this.deps.store.read(entry);
    } catch (err) {
      this.deps.log?.(`reading the payload of workflow run ${entry.runProjectId}/${entry.runId} failed`, err);
      read = null;
    }
    if (!read) {
      this.leave(repoRoot, entry, 'refused', {
        code: 'WORKFLOW_RUN_NOT_FOUND',
        message: `The queued start of workflow run ${entry.runId} has no payload.`,
      });
      return;
    }
    // Step 3: the dispatcher's access anew (the run project's `workflow:dispatch` is the admission's).
    try {
      this.deps.admitDispatcher?.(entry);
    } catch (err) {
      this.leave(repoRoot, entry, 'refused', refusalOf(err));
      return;
    }
    const loopDeps: WorkflowLoopDeps = {
      ...context.loopDeps,
      dequeue: {
        entryId: entry.id,
        runId: entry.runId,
        // Step 11: the live entry ends, and the marker of the head in dequeue with it.
        endEntry: () => {
          this.deps.store.remove(entry.id);
          clearHeadInDequeue(repoRoot, entry.id);
        },
      },
      // While the entry is live the dequeue itself lets it leave and moves the lock on; once it
      // ended (the start decided and done) every release of the lock is the usual hand-over.
      handOverLock: (root, runId) => {
        if (this.isLive(entry.id)) return;
        this.handOver(root, runId);
      },
    };
    let started: StartedWorkflowRun;
    try {
      started = await startWorkflowRun(context.project, dequeuedStartRequest(entry, read.payload), loopDeps);
    } catch (err) {
      if (!this.isLive(entry.id)) {
        // The entry ended before the failure: the lock was handed over on the way out.
        this.deps.log?.(`workflow run ${entry.runProjectId}/${entry.runId} failed after its start from the queue`, err);
        return;
      }
      if (err instanceof WorkflowDequeueCancelled) {
        this.leave(repoRoot, entry, 'cancelled');
        return;
      }
      this.leave(repoRoot, entry, 'refused', refusalOf(err));
      return;
    }
    this.deps.onStarted?.(started, entry);
  }

  /**
   * The head leaves without start: its entry becomes a trace, its marker ends,
   * and the lock moves to the next head in the same process step (an empty
   * queue releases it).
   */
  private leave(
    repoRoot: string,
    entry: WorkflowRunQueueEntry,
    exit: 'refused' | 'cancelled',
    refusal?: { code: string; message: string },
  ): void {
    let left: WorkflowRunQueueEntry | null = null;
    try {
      left = this.deps.store.markExit(entry.id, exit, refusal);
    } catch (err) {
      this.deps.log?.(`marking the exit of workflow run ${entry.runProjectId}/${entry.runId} failed`, err);
      if (refusal) {
        // The payload lives in the slot of the run's project, which a project without a
        // ready context (e.g. `PROJECT_NOT_READY`) may not offer: the entry still leaves,
        // as a trace without the refusal in its payload, so the lock moves on.
        try {
          left = this.deps.store.markExit(entry.id, exit);
        } catch (again) {
          this.deps.log?.(`marking the exit of workflow run ${entry.runProjectId}/${entry.runId} failed`, again);
        }
      }
    }
    clearHeadInDequeue(repoRoot, entry.id);
    if (left?.exit) {
      this.handOver(repoRoot, entry.runId);
      this.deps.onExited?.(left, refusal);
    } else {
      // The entry could not leave: a plain release, so the same head is not taken again at once.
      releaseLoopLock(repoRoot, entry.runId);
    }
  }
}
