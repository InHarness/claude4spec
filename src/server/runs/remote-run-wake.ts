/**
 * M55 (`unpryb0o`, "Obserwator Remote Runów zleconych z wątku") — the observer
 * that brings a Remote Run ordered from a thread back to that thread as a
 * message once it ends: the dispatcher (M05 `jv2cc0n7`) neither waits for the
 * result nor polls the state. An element of the server process, with no route
 * and no tool (L10 `yopfnuxs`: `proces`, eager before listen, released at
 * the close of the process).
 *
 *  - **Cycle.** Every {@link REMOTE_RUN_WAKE_INTERVAL_MS}, and once right after
 *    the start, it takes the registry rows with `thread_id` that have no wake
 *    row (`1o8ibyv6`).
 *  - **Reading the state.** By the read path of `get_run`, so a final state is
 *    remembered by `1da8v4m7` with no rule of its own; no logs, no stream.
 *  - **Delivery.** At `finished` it calls the delivery of a dispatch message
 *    (M05 `7eom6hnt`) to the pair `thread_project_id` + `thread_id`, with the
 *    event key `remote-run:<runId>:finished`: `outcome`, `handoff.runState`,
 *    the question at `waiting`, the report's summary, and `run_remote` with
 *    `fromRunId` as the hint. A read ending `RUN_UNTRACEABLE` or `RUN_UNKNOWN`
 *    delivers the unknown state under a key of the same shape.
 *  - **Wake row.** After a delivery result other than `not-ready`: `delivered`
 *    after `turn`, `queued`, `held` and `duplicate`; `thread-gone` after
 *    `thread-gone`. Any other state, an unreachable host, any other refusal
 *    and `not-ready` write nothing — the row comes back next cycle.
 *  - **Restart.** No state between cycles: everything lies in the registry and
 *    the wake table. A crash between the delivery and the wake row is closed by
 *    the next cycle, whose retry M05 refuses as `duplicate`.
 */
import type { DispatchDeliveryResult, Dispatcher } from '../services/dispatch-delivery.js';
import type { DispatchMessageContent } from '../services/dispatch-message.js';
import type { RemoteRunRegistry, RemoteRunWakeResult } from './remote-run-registry.js';
import { RunReadError, type GetRunResult } from './run-read.js';

/** `unpryb0o`: the cycle of the observer — a constant of the module. */
export const REMOTE_RUN_WAKE_INTERVAL_MS = 60_000;

/** `unpryb0o`: the event key of the delivery about the end of one Remote Run. */
export const remoteRunWakeEventKey = (runId: string): string => `remote-run:${runId}:finished`;

/** The read codes after which the observer delivers the unknown state. */
const UNKNOWN_STATE_CODES: ReadonlySet<string> = new Set(['RUN_UNTRACEABLE', 'RUN_UNKNOWN']);

export interface RemoteRunWakeDeps {
  /** The Runs registry; `null` when the workspace has none (no home) — nothing is observed. */
  registry(): RemoteRunRegistry | null;
  /** The read path of `get_run` (spec-operation `get-run`). */
  readRun(runId: string): Promise<GetRunResult>;
  /** M05 `7eom6hnt`: the delivery to the dispatcher of any project of the workspace. */
  deliver(dispatcher: Dispatcher, eventKey: string, content: DispatchMessageContent): DispatchDeliveryResult;
  log?(message: string, err?: unknown): void;
  /** For tests: the interval of the cycle. */
  intervalMs?: number;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** The message content of a finished Remote Run, from its `get_run` read. */
export function finishedRunContent(
  runId: string,
  project: string,
  row: { workflow: string | null; artifactPath: string | null } | null,
  view: GetRunResult,
): DispatchMessageContent {
  const runState = text(view.handoff?.runState);
  const summary = text(view.handoff?.summary);
  return {
    sourceKind: 'remote-run',
    project,
    runId,
    workflow: row?.workflow ?? null,
    artifact: row?.artifactPath ?? null,
    state: 'finished',
    outcome: text(view.outcome),
    runState,
    // The question of a run waiting on an answer lies in the summary of its handoff (`odxso9ah`).
    ...(runState === 'waiting' ? { question: summary } : {}),
    reportSummary: runState === 'waiting' ? null : summary,
    answerHint: { tool: 'run_remote', parameters: { fromRunId: runId } },
  };
}

/** The message content of a Remote Run whose state is unknown (`RUN_UNTRACEABLE`, `RUN_UNKNOWN`). */
export function unknownRunContent(
  runId: string,
  project: string,
  row: { workflow: string | null; artifactPath: string | null } | null,
): DispatchMessageContent {
  return {
    sourceKind: 'remote-run',
    project,
    runId,
    workflow: row?.workflow ?? null,
    artifact: row?.artifactPath ?? null,
    state: 'unknown',
    answerHint: null,
  };
}

/** The wake a delivery result writes; `null` for `not-ready` — nothing is written. */
export function wakeResultOf(result: DispatchDeliveryResult): RemoteRunWakeResult | null {
  if (result === 'not-ready') return null;
  if (result === 'thread-gone') return 'thread-gone';
  return 'delivered';
}

export class RemoteRunWakeObserver {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private closed = false;

  constructor(private readonly deps: RemoteRunWakeDeps) {}

  /** Eager before listen: one cycle at once, then one every interval. */
  start(): void {
    if (this.timer !== null || this.closed) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.deps.intervalMs ?? REMOTE_RUN_WAKE_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Released at the close of the process. */
  close(): void {
    this.closed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** One cycle; a cycle still running is not doubled. */
  private tick(): Promise<void> {
    if (this.running || this.closed) return this.running ?? Promise.resolve();
    this.running = this.cycle()
      .catch((err) => this.deps.log?.('the cycle of the Remote Run observer failed', err))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  /** One pass over the registry rows with a thread and without a wake row. */
  async cycle(): Promise<void> {
    const registry = this.deps.registry();
    if (registry === null) return;
    for (const row of registry.listUnwoken()) {
      if (this.closed) return;
      await this.observe(registry, row);
    }
  }

  private async observe(
    registry: RemoteRunRegistry,
    row: { runId: string; threadId: string; threadProjectId: string },
  ): Promise<void> {
    const { runId } = row;
    const full = registry.get(runId);
    const project = full?.projectId ?? row.threadProjectId;
    let content: DispatchMessageContent;
    try {
      const view = await this.deps.readRun(runId);
      // Any state other than `finished` writes nothing: the row comes back next cycle.
      if (view.state !== 'finished') return;
      content = finishedRunContent(runId, project, full, view);
    } catch (err) {
      if (err instanceof RunReadError && UNKNOWN_STATE_CODES.has(err.code)) {
        content = unknownRunContent(runId, project, full);
      } else {
        // An unreachable host and any other refusal: the next cycle asks again.
        return;
      }
    }
    let result: DispatchDeliveryResult;
    try {
      result = this.deps.deliver({ project: row.threadProjectId, threadId: row.threadId }, remoteRunWakeEventKey(runId), content);
    } catch (err) {
      this.deps.log?.(`the delivery of the end of Remote Run ${runId} failed`, err);
      return;
    }
    const wake = wakeResultOf(result);
    if (wake !== null) registry.insertWake(runId, wake);
  }
}
