/**
 * 2.1.113 — M66 (Workflow Runs) — a role's result (M66 `4wjznbrz`, `rj12047l`;
 * mcp-tools `workflow-tools-submit-result`, `workflow-tools-validate-result`)
 * and the place where a submitted result waits for the loop (M66 L10
 * `stke4n4t`: "oczekujący wynik roli" — lifetime `tura`, key `threadId`,
 * created on the first request, released implicitly once the loop has taken
 * it).
 *
 *  - A result is validated by the role's schema (`Schemat wyniku`) and, for the
 *    planning role, by the workflow's plan validator (`Walidator planu`) over
 *    the skeleton it carries in `steps`. Every problem is reported at once, in
 *    the same turn (`problems[]`).
 *  - A second valid result in the same turn is `RESULT_ALREADY_SUBMITTED`.
 *  - A writing role's `finished` with no change in the commit scope since the
 *    loop's snapshot from before the thread (the run file left out) is
 *    `NO_CHANGES`, unless it carries `confirmNoChanges: true`.
 *  - `validate_result` runs the same validation without handing the result
 *    over and without the `NO_CHANGES` check.
 *
 * Nothing here writes the run file: only the loop does (`zapis: nie`).
 */
import path from 'node:path';
import { DomainError } from '../services/tags.js';
import {
  WORKFLOW_RUN_SCHEMA_VERSION,
  isWorkflowGroup,
  type WorkflowStep,
  type WorkflowStepNode,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowResultProblem, WorkflowRole, WorkflowStartContext } from './declaration.js';
import { toWorkflowRunFile, WorkflowRunFileError } from './run-file.js';
import { snapshotChanges, type ScopeSnapshot } from './posture.js';

/** The refusal of a second valid result in the same turn (M66 `4wjznbrz`). */
export const RESULT_ALREADY_SUBMITTED = 'RESULT_ALREADY_SUBMITTED';
/** The refusal of a writing role's `finished` that changed nothing in the commit scope (M66 `rj12047l`). */
export const NO_CHANGES = 'NO_CHANGES';

/** The statuses of a writing role's result (`status: finished|stopped-early`). */
export const WRITING_RESULT_STATUSES = ['finished', 'stopped-early'] as const;
export type WritingResultStatus = (typeof WRITING_RESULT_STATUSES)[number];

/** A role's accepted result, as the loop takes it. */
export interface WorkflowRoleResult {
  /** The role of the pin the result was submitted under. */
  role: string;
  /** The result as the role sent it (the workflow's own fields included). */
  result: Record<string, unknown>;
  /** For the planning role: the skeleton, with the engine's envelope added. */
  steps?: WorkflowStepNode[];
  /** For a writing role: `finished` | `stopped-early`. */
  status?: WritingResultStatus;
  /** For an assessing role: the verdict and its findings. */
  verdict?: string;
  findings?: string[];
  confirmNoChanges?: boolean;
}

export type WorkflowResultValidation =
  | { ok: true; accepted: WorkflowRoleResult }
  | { ok: false; problems: WorkflowResultProblem[] };

// ── the skeleton of a planning result ─────────────────────────────────────────

/**
 * The skeleton a planning role sends in `result.steps`, with the engine's
 * envelope added to every step (`status: pending`, `round: 0`, `baseSha: null`,
 * `result: null`, `findings: []`) and every part `pending`. The workflow's own
 * fields are kept. Problems name the offending path.
 */
export function skeletonOfPlanResult(raw: unknown): { steps: WorkflowStepNode[] } | { problems: WorkflowResultProblem[] } {
  if (!Array.isArray(raw)) return { problems: [{ path: 'result.steps', message: 'expected an array of steps' }] };
  const envelope = (s: unknown): unknown => {
    if (s === null || typeof s !== 'object' || Array.isArray(s)) return s;
    const o = s as Record<string, unknown>;
    const parts = Array.isArray(o.parts)
      ? o.parts.map((p) => (p && typeof p === 'object' && !Array.isArray(p) ? { ...(p as object), status: 'pending' } : p))
      : undefined;
    return {
      ...o,
      ...(parts ? { parts } : {}),
      status: 'pending',
      round: 0,
      baseSha: null,
      result: null,
      findings: [],
    };
  };
  const nodes = raw.map((n) => {
    if (n && typeof n === 'object' && !Array.isArray(n) && Array.isArray((n as { steps?: unknown }).steps)) {
      const { status: _status, ...group } = n as Record<string, unknown>;
      return { ...group, steps: ((n as { steps: unknown[] }).steps).map(envelope) };
    }
    return envelope(n);
  });
  try {
    const file = toWorkflowRunFile({
      $schemaVersion: WORKFLOW_RUN_SCHEMA_VERSION,
      id: 'plan',
      workflowProject: 'plan',
      release: '',
      releaseSha: '',
      workflow: 'plan',
      input: { kind: 'plan', projectId: 'plan', path: 'plan' },
      createdAt: '',
      createdBy: '',
      baseSha: '',
      done: false,
      steps: nodes,
    });
    if (file.steps.length === 0) return { problems: [{ path: 'result.steps', message: 'the plan has no step' }] };
    return { steps: file.steps };
  } catch (err) {
    if (err instanceof WorkflowRunFileError) {
      return { problems: [{ path: `result.${err.field}`, message: err.message }] };
    }
    throw err;
  }
}

// ── validation ────────────────────────────────────────────────────────────────

function isAssessing(role: WorkflowRole): boolean {
  return role.kind === 'step-assessing' || role.kind === 'whole-assessing';
}

/**
 * Validates `raw` as the result of `role`: the role's schema, then what the
 * engine reads from it per role kind — the skeleton of a planning role (and
 * the workflow's plan validator over it), the `status` of a writing role, the
 * `verdict` (one of `Werdykty → przejście`) and `findings[]` of an assessing
 * role. Every problem is reported at once.
 *
 * 2.1.115: asynchronous, because a workflow's plan validator may read another
 * project (M65 checks every unit's `read` against the brief's project).
 */
export async function validateWorkflowResult(
  decl: WorkflowDeclaration,
  role: WorkflowRole,
  raw: unknown,
  ctx: WorkflowStartContext,
  opts: { confirmNoChanges?: boolean } = {},
): Promise<WorkflowResultValidation> {
  const problems: WorkflowResultProblem[] = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, problems: [{ path: 'result', message: 'expected an object' }] };
  }
  const result = raw as Record<string, unknown>;
  problems.push(...role.resultSchema.validate(result));

  const accepted: WorkflowRoleResult = { role: role.name, result };
  if (opts.confirmNoChanges === true) accepted.confirmNoChanges = true;

  if (role.kind === 'planning') {
    const rawSteps = decl.stepModel.skeletonOf ? decl.stepModel.skeletonOf(result) : result.steps;
    const sk = skeletonOfPlanResult(rawSteps);
    if ('problems' in sk) problems.push(...sk.problems);
    else {
      problems.push(...skeletonLevelProblems(decl.stepModel.levels, sk.steps));
      for (const p of await decl.stepModel.validatePlan(sk.steps, ctx, result)) {
        problems.push({ path: p.path.startsWith('result') ? p.path : `result.${p.path}`, message: p.message });
      }
      accepted.steps = sk.steps;
    }
  } else if (role.kind === 'writing') {
    const status = result.status;
    if (typeof status !== 'string' || !(WRITING_RESULT_STATUSES as readonly string[]).includes(status)) {
      problems.push({ path: 'result.status', message: `expected one of ${WRITING_RESULT_STATUSES.join(' | ')}, got ${JSON.stringify(status)}` });
    } else {
      accepted.status = status as WritingResultStatus;
    }
  } else if (isAssessing(role)) {
    const verdicts = Object.keys(role.verdicts ?? {});
    const verdict = result.verdict;
    if (typeof verdict !== 'string' || !verdicts.includes(verdict)) {
      problems.push({ path: 'result.verdict', message: `expected one of ${verdicts.join(' | ')}, got ${JSON.stringify(verdict)}` });
    } else {
      accepted.verdict = verdict;
    }
    const findings: string[] = [];
    if (result.findings !== undefined) {
      if (!Array.isArray(result.findings)) problems.push({ path: 'result.findings', message: 'expected an array of findings' });
      else {
        result.findings.forEach((f, i) => {
          const text = findingText(f);
          if (text === null) problems.push({ path: `result.findings[${i}]`, message: 'expected a non-empty string or an object with a non-empty `text`' });
          else findings.push(text);
        });
      }
    }
    accepted.findings = findings;
  }
  return problems.length > 0 ? { ok: false, problems: dedupe(problems) } : { ok: true, accepted };
}

/**
 * 2.1.115 (M66 `vhzwphy5`, `rj12047l`): the skeleton uses only the levels of
 * `Poziomy` — a group needs `grupa`, a step's `parts[]` needs `część`, and a
 * step at the level `część` that carries `parts[]` has at least one part.
 */
export function skeletonLevelProblems(levels: readonly string[], steps: readonly WorkflowStepNode[]): WorkflowResultProblem[] {
  const problems: WorkflowResultProblem[] = [];
  const checkStep = (s: WorkflowStep, at: string) => {
    if (s.parts === undefined) return;
    if (!levels.includes('part')) {
      problems.push({ path: `${at}.parts`, message: 'the workflow has no level `część`: a step carries no parts' });
    } else if (s.parts.length === 0) {
      problems.push({ path: `${at}.parts`, message: 'expected at least one part, or no `parts` at all' });
    }
  };
  steps.forEach((n, i) => {
    if (isWorkflowGroup(n)) {
      if (!levels.includes('group')) {
        problems.push({ path: `result.steps[${i}]`, message: 'the workflow has no level `grupa`: the plan carries no groups' });
      }
      n.steps.forEach((s, j) => checkStep(s, `result.steps[${i}].steps[${j}]`));
    } else {
      checkStep(n, `result.steps[${i}]`);
    }
  });
  return problems;
}

/**
 * The text of one finding an assessing role sent: a string, or an object whose
 * `text` is one. Its place — `file`/`line`/`path`/`part`, or the `at` of a
 * plan-execution reviewer — is prefixed, and an `axis` leads in brackets, so
 * the fix step keeps where the finding points.
 */
function findingText(f: unknown): string | null {
  if (typeof f === 'string') return f.trim() ? f : null;
  if (f && typeof f === 'object' && !Array.isArray(f)) {
    const o = f as Record<string, unknown>;
    if (typeof o.text !== 'string' || !o.text.trim()) return null;
    const where = [o.file, o.line, o.path, o.part, o.at]
      .filter((x) => (typeof x === 'string' && x.trim() !== '') || typeof x === 'number')
      .join(':');
    const axis = typeof o.axis === 'string' && o.axis.trim() ? `[${o.axis}] ` : '';
    return `${axis}${where ? `${where} — ` : ''}${o.text}`;
  }
  return null;
}

function dedupe(problems: WorkflowResultProblem[]): WorkflowResultProblem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const k = `${p.path}\0${p.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ── the pending result (L10) ──────────────────────────────────────────────────

/** What the loop holds about a role thread while it runs: its role, its pin and — for a writing role — its snapshot. */
export interface WorkflowRoleThread {
  decl: WorkflowDeclaration;
  role: WorkflowRole;
  ctx: WorkflowStartContext;
  pin: WorkflowStepPin;
  /** The snapshot of the commit scope before the thread (the run file left out); writing roles only. */
  snapshot: ScopeSnapshot | null;
  /** Takes the commit scope's snapshot now, for the `NO_CHANGES` comparison. */
  takeSnapshot: (() => Promise<ScopeSnapshot>) | null;
}

/**
 * The role results waiting for the loop, keyed by thread id. A result enters
 * on the role's first valid `submit_result` and leaves when the loop takes it
 * ({@link take}); nothing is persisted, so a server restart drops it — the step
 * then starts again in a fresh thread (M66 `wkck84tf`).
 *
 * The loop also registers here, per pin key ({@link workflowPinKey}), what a
 * role thread needs to validate its result: the declaration, the role, the
 * start context and, for a writing role, the snapshot. The role tools read it
 * by the thread's `workflow_step_pin`.
 */
export class PendingWorkflowResults {
  private readonly pending = new Map<string, WorkflowRoleResult>();
  private readonly threads = new Map<string, WorkflowRoleThread>();

  /** Registers the role thread the loop is about to open under `key`. */
  register(key: string, thread: WorkflowRoleThread): void {
    this.threads.set(key, thread);
  }

  /** The role thread registered under `key`; `undefined` outside a loop's step. */
  threadOf(key: string): WorkflowRoleThread | undefined {
    return this.threads.get(key);
  }

  /**
   * The role thread registered for `pin` in the project at `projectDir`, with
   * its key — the lookup of the role tools, which know the thread's pin and
   * its project but not the commit repository the loop keyed it by.
   * `undefined` outside a loop's step.
   */
  findByPin(pin: WorkflowStepPin, projectDir: string): { key: string; thread: WorkflowRoleThread } | undefined {
    const dir = path.resolve(projectDir);
    for (const [key, thread] of this.threads) {
      if (path.resolve(thread.ctx.projectDir) !== dir) continue;
      const p = thread.pin;
      if (
        p.runPath === pin.runPath &&
        p.role === pin.role &&
        (p.stepId ?? '') === (pin.stepId ?? '') &&
        (p.partId ?? '') === (pin.partId ?? '')
      ) {
        return { key, thread };
      }
    }
    return undefined;
  }

  /** Drops the registration once the role's step is over. */
  unregister(key: string): void {
    this.threads.delete(key);
  }

  /** Hands `result` to the loop. A thread whose result has not been taken yet refuses `RESULT_ALREADY_SUBMITTED`. */
  submit(threadId: string, result: WorkflowRoleResult): void {
    if (this.pending.has(threadId)) {
      throw new DomainError(RESULT_ALREADY_SUBMITTED, 'a valid result was already submitted in this turn', 'your result is recorded — end your turn');
    }
    this.pending.set(threadId, result);
  }

  /** The loop's read: the thread's result, removed from the store; `undefined` when none was submitted. */
  take(threadId: string): WorkflowRoleResult | undefined {
    const r = this.pending.get(threadId);
    this.pending.delete(threadId);
    return r;
  }

  has(threadId: string): boolean {
    return this.pending.has(threadId);
  }

  /** Drops a thread's result without reading it (a step abandoned by the loop). */
  discard(threadId: string): void {
    this.pending.delete(threadId);
  }
}

/** The process's store — the one the role tools submit to and the loop takes from. */
export const PENDING_WORKFLOW_RESULTS = new PendingWorkflowResults();

/** The key of a role thread: its repository, its run, its role, its step and its part. */
export function workflowPinKey(repoRoot: string, pin: WorkflowStepPin): string {
  return [repoRoot, pin.runPath, pin.role, pin.stepId ?? '', pin.partId ?? ''].join('\0');
}

/** The answer of `submit_result`: accepted, or the problems to fix in the same turn. */
export type SubmitWorkflowResultAnswer = { accepted: true } | { accepted: false; problems: WorkflowResultProblem[] };

/**
 * `submit_result` of a role thread: validates, refuses `NO_CHANGES` for a
 * writing role's `finished` that changed nothing (unless `confirmNoChanges`),
 * and hands the result to the loop under the thread id. Refusals other than
 * `problems[]` are `DomainError`s (`RESULT_ALREADY_SUBMITTED`, `NO_CHANGES`,
 * `NOT_FOUND` when no loop step waits for this pin).
 */
export async function submitWorkflowResult(
  threadId: string,
  key: string,
  raw: unknown,
  opts: { confirmNoChanges?: boolean } = {},
  store: PendingWorkflowResults = PENDING_WORKFLOW_RESULTS,
): Promise<SubmitWorkflowResultAnswer> {
  const thread = store.threadOf(key);
  if (!thread) {
    throw new DomainError('NOT_FOUND', 'no workflow step waits for a result of this thread', 'the step is over — end your turn');
  }
  if (store.has(threadId)) {
    throw new DomainError(RESULT_ALREADY_SUBMITTED, 'a valid result was already submitted in this turn', 'your result is recorded — end your turn');
  }
  const v = await validateWorkflowResult(thread.decl, thread.role, raw, thread.ctx, opts);
  if (!v.ok) return { accepted: false, problems: v.problems };
  if (thread.role.kind === 'writing' && v.accepted.status === 'finished' && opts.confirmNoChanges !== true) {
    if (thread.snapshot && thread.takeSnapshot) {
      const now = await thread.takeSnapshot();
      const changed = now.head !== thread.snapshot.head || snapshotChanges(thread.snapshot, now).length > 0;
      if (!changed) {
        throw new DomainError(
          NO_CHANGES,
          'your result is `finished`, but no file in the tree changed during this thread',
          'make the changes you meant to make and submit again, or — if the step really needs no change — submit the same result with confirmNoChanges: true',
        );
      }
    }
  }
  store.submit(threadId, v.accepted);
  return { accepted: true };
}

/** `validate_result`: the same validation as `submit_result`, without handing the result over and without `NO_CHANGES`. */
export async function validateWorkflowResultDraft(
  key: string,
  raw: unknown,
  store: PendingWorkflowResults = PENDING_WORKFLOW_RESULTS,
): Promise<WorkflowResultProblem[]> {
  const thread = store.threadOf(key);
  if (!thread) throw new DomainError('NOT_FOUND', 'no workflow step waits for a result of this thread');
  const v = await validateWorkflowResult(thread.decl, thread.role, raw, thread.ctx);
  return v.ok ? [] : v.problems;
}
