/**
 * M66 (Workflow Runs) — the result of a `context-agent` node instance (M66
 * `4wjznbrz`; mcp-tools `workflow-tools-submit-result`,
 * `workflow-tools-validate-result`) and the place where a submitted result
 * waits for the loop (M66 L10 `stke4n4t`: "oczekujący wynik" — lifetime
 * `tura`, key `threadId`, created on the first request, released implicitly
 * once the loop has taken it).
 *
 * 2.1.129 (M66 `4wjznbrz`):
 *  - A result is validated only by the node's JSON Schema composed with the
 *    base field `status` ∈ `finished` | `stopped-early`
 *    ({@link composeWithBaseStatus}). There are no other validators — no plan
 *    validator, no per-kind branches (planning, writing, assessing) and no
 *    `NO_CHANGES` check; what the schema does not express, the agent checks
 *    itself by its prompt. Every problem is reported at once, in the same turn
 *    (`problems[]`).
 *  - A second valid result in the same turn is `RESULT_ALREADY_SUBMITTED`.
 *  - `validate_result` runs the same validation without handing the result over.
 *  - A sub-thread is keyed by its pin `{ runPath, node, path }`.
 *
 * Nothing here writes the run file: only the loop does (`zapis: nie`).
 */
import path from 'node:path';
import { DomainError } from '../services/tags.js';
import type { WorkflowInstancePath, WorkflowStepPin } from '../../shared/workflow-runs.js';
import type { WorkflowResultProblem } from './declaration.js';
import { composeWithBaseStatus, schemaProblems, type WorkflowResultSchema, type WorkflowResultStatus } from './result-schema.js';

export { BASE_RESULT_STATUSES, type WorkflowResultStatus } from './result-schema.js';

/** The refusal of a second valid result in the same turn (M66 `4wjznbrz`). */
export const RESULT_ALREADY_SUBMITTED = 'RESULT_ALREADY_SUBMITTED';

/** A node instance's accepted result, as the loop takes it. */
export interface WorkflowNodeResult {
  /** The `context-agent` node of the pin the result was submitted under. */
  node: string;
  /** The instance path of that pin — where the loop writes the result in the run file. */
  path: WorkflowInstancePath;
  /** The base status: `finished`, or `stopped-early` (the same instance again, in a fresh sub-thread). */
  status: WorkflowResultStatus;
  /** The result as the agent sent it (the node's own fields included). */
  result: Record<string, unknown>;
}

export type WorkflowResultValidation =
  | { ok: true; status: WorkflowResultStatus; result: Record<string, unknown> }
  | { ok: false; problems: WorkflowResultProblem[] };

// ── validation ────────────────────────────────────────────────────────────────

/**
 * Validates `raw` against the node's result `schema` composed with the base
 * `status`. Every problem is reported at once, with a path from `result`.
 */
export function validateWorkflowResult(schema: WorkflowResultSchema, raw: unknown): WorkflowResultValidation {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, problems: [{ path: 'result', message: 'expected an object' }] };
  }
  const result = raw as Record<string, unknown>;
  const problems = schemaProblems(composeWithBaseStatus(schema), result);
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, status: result.status as WorkflowResultStatus, result };
}

// ── the pending result (L10) ──────────────────────────────────────────────────

/** What the loop holds about a sub-thread while it runs: its pin, its project and its node's result schema. */
export interface WorkflowAgentThread {
  /** The sub-thread's pin `{ runPath, node, path }`. */
  pin: WorkflowStepPin;
  /** Absolute directory of the run's project — the role tools look the thread up by it. */
  projectDir: string;
  /** The node's `result` schema from the description (without the base `status`; it is composed at validation). */
  resultSchema: WorkflowResultSchema;
}

/**
 * The results waiting for the loop, keyed by thread id. A result enters on the
 * agent's first valid `submit_result` and leaves when the loop takes it
 * ({@link take}); nothing is persisted, so a server restart drops it — the
 * instance then starts again in a fresh sub-thread (M66 `wkck84tf`).
 *
 * The loop also registers here, per pin key ({@link workflowPinKey}), what a
 * sub-thread needs to validate its result: its pin, its project and the node's
 * result schema. The role tools read it by the thread's `workflow_step_pin`.
 */
export class PendingWorkflowResults {
  private readonly pending = new Map<string, WorkflowNodeResult>();
  private readonly threads = new Map<string, WorkflowAgentThread>();

  /** Registers the sub-thread the loop is about to open under `key`. */
  register(key: string, thread: WorkflowAgentThread): void {
    this.threads.set(key, thread);
  }

  /** The sub-thread registered under `key`; `undefined` outside a loop's instance. */
  threadOf(key: string): WorkflowAgentThread | undefined {
    return this.threads.get(key);
  }

  /**
   * The sub-thread registered for `pin` in the project at `projectDir`, with
   * its key — the lookup of the role tools, which know the thread's pin and
   * its project but not the commit repository the loop keyed it by.
   * `undefined` outside a loop's instance.
   */
  findByPin(pin: WorkflowStepPin, projectDir: string): { key: string; thread: WorkflowAgentThread } | undefined {
    const dir = path.resolve(projectDir);
    for (const [key, thread] of this.threads) {
      if (path.resolve(thread.projectDir) !== dir) continue;
      const p = thread.pin;
      if (p.runPath === pin.runPath && p.node === pin.node && p.path === pin.path) return { key, thread };
    }
    return undefined;
  }

  /** Drops the registration once the instance's sub-thread is over. */
  unregister(key: string): void {
    this.threads.delete(key);
  }

  /** Hands `result` to the loop. A thread whose result has not been taken yet refuses `RESULT_ALREADY_SUBMITTED`. */
  submit(threadId: string, result: WorkflowNodeResult): void {
    if (this.pending.has(threadId)) {
      throw new DomainError(RESULT_ALREADY_SUBMITTED, 'a valid result was already submitted in this turn', 'your result is recorded — end your turn');
    }
    this.pending.set(threadId, result);
  }

  /** The loop's read: the thread's result, removed from the store; `undefined` when none was submitted. */
  take(threadId: string): WorkflowNodeResult | undefined {
    const r = this.pending.get(threadId);
    this.pending.delete(threadId);
    return r;
  }

  has(threadId: string): boolean {
    return this.pending.has(threadId);
  }

  /** Drops a thread's result without reading it (an instance abandoned by the loop). */
  discard(threadId: string): void {
    this.pending.delete(threadId);
  }
}

/** The process's store — the one the role tools submit to and the loop takes from. */
export const PENDING_WORKFLOW_RESULTS = new PendingWorkflowResults();

/** The key of a sub-thread: its repository, its run, its node and its instance path. */
export function workflowPinKey(repoRoot: string, pin: WorkflowStepPin): string {
  return [repoRoot, pin.runPath, pin.node, pin.path].join('\0');
}

/** The answer of `submit_result`: accepted, or the problems to fix in the same turn. */
export type SubmitWorkflowResultAnswer = { accepted: true } | { accepted: false; problems: WorkflowResultProblem[] };

function noInstance(): DomainError {
  return new DomainError('NOT_FOUND', 'no workflow node instance waits for a result of this thread', 'the instance is over — end your turn');
}

/**
 * `submit_result` of a sub-thread (spec-operation `submit-result`): validates
 * against the node's schema with the base `status` and hands the result to the
 * loop under the thread id. A result against the schema is no refusal — it
 * answers `problems[]`, also after a result was accepted. Refusals are
 * `DomainError`s: `RESULT_ALREADY_SUBMITTED` for a second VALID result in the
 * same turn (the result accepted before stays as it was), `NOT_FOUND` when no
 * loop instance waits for this pin.
 */
export function submitWorkflowResult(
  threadId: string,
  key: string,
  raw: unknown,
  store: PendingWorkflowResults = PENDING_WORKFLOW_RESULTS,
): SubmitWorkflowResultAnswer {
  const thread = store.threadOf(key);
  if (!thread) throw noInstance();
  const v = validateWorkflowResult(thread.resultSchema, raw);
  if (!v.ok) return { accepted: false, problems: v.problems };
  // `store.submit` refuses a second valid result; the pending one is left untouched.
  store.submit(threadId, { node: thread.pin.node, path: thread.pin.path, status: v.status, result: v.result });
  return { accepted: true };
}

/** `validate_result`: the same validation as `submit_result`, without handing the result over. */
export function validateWorkflowResultDraft(
  key: string,
  raw: unknown,
  store: PendingWorkflowResults = PENDING_WORKFLOW_RESULTS,
): WorkflowResultProblem[] {
  const thread = store.threadOf(key);
  if (!thread) throw noInstance();
  const v = validateWorkflowResult(thread.resultSchema, raw);
  return v.ok ? [] : v.problems;
}
