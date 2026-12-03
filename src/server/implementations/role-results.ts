/**
 * 2.1.103 — M65 (Brief Implementation): a role's result — its schema per role
 * (mcp-tool `implementation-tools-submit-result`, M65 `1zgve19j`, `mn0svltc`)
 * and the place where a submitted result waits for the loop (M65 L10
 * `iyzsanl9`: "oczekujący wynik roli" — lifetime `tura`, key `threadId`, created
 * on the first request, released implicitly once the loop has taken it).
 *
 * The result is handed to the loop in the server's memory; nothing here writes
 * the implementation file — only the loop does.
 */
import path from 'node:path';
import {
  IMPLEMENTATION_DEVIATION_KINDS,
  type ImplementationDeviationKind,
  type ImplementationPin,
  type ImplementationRole,
} from '../../shared/implementations.js';
import type { TreeFingerprint } from './code-git.js';
import { DomainError } from '../services/tags.js';
import {
  asObject,
  checkPlanDraftShape,
  nonEmptyString,
  unknownKeys,
  validatePlanDraft,
  type PlanDraftWave,
  type PlanProblem,
  type PlanReadResolver,
} from './plan-validator.js';

export const BUILDER_STATUSES = ['finished', 'stopped-early'] as const;
export const VERIFIER_VERDICTS = ['covered', 'gaps'] as const;
export const REVIEWER_VERDICTS = ['approve', 'changes'] as const;

/** A finding of the verifier or the reviewer, as the role submits it (`from` is the role's). */
export interface RoleFinding {
  file: string;
  line: number;
  text: string;
}

/** A deviation from the brief, as the builder reports it; the loop turns it into a patch. */
export interface RoleDeviation {
  kind: ImplementationDeviationKind;
  description: string;
}

export type RoleResult =
  | { role: 'planner'; waves: PlanDraftWave[] }
  | { role: 'builder'; status: (typeof BUILDER_STATUSES)[number]; deviations: RoleDeviation[] }
  | { role: 'verifier'; verdict: (typeof VERIFIER_VERDICTS)[number]; findings: RoleFinding[] }
  | { role: 'reviewer'; verdict: (typeof REVIEWER_VERDICTS)[number]; findings: RoleFinding[] };

export type RoleResultValidation = { result: RoleResult; problems: [] } | { result?: undefined; problems: PlanProblem[] };

/**
 * Validates `raw` against the schema of `role`. The planner's `waves` go
 * through the one plan validator ({@link validatePlanDraft}); the other roles'
 * schemas are checked here. Every problem is reported at once, with its path
 * in the result (`result.findings[0].line`).
 */
export async function validateRoleResult(
  role: ImplementationRole,
  raw: unknown,
  resolver: PlanReadResolver,
): Promise<RoleResultValidation> {
  const problems: PlanProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });
  const r = asObject(raw, 'result', add);
  if (!r) return { problems };

  if (role === 'planner') {
    unknownKeys(r, ['waves'], 'result', add);
    const plan = await validatePlanDraft(r.waves, resolver);
    for (const p of plan.problems) add(`result.${p.path}`, p.message);
    return problems.length === 0 && plan.waves ? { result: { role, waves: plan.waves }, problems: [] } : { problems };
  }
  const result = nonPlannerResult(role, r, add, ['status', 'deviations']);
  return problems.length === 0 && result ? { result, problems: [] } : { problems };
}

/**
 * The builder's, verifier's or reviewer's result out of `r`, reporting every
 * problem through `add`; `null` when it does not fit. `builderKeys` are the
 * keys a builder's result may carry.
 */
function nonPlannerResult(
  role: Exclude<ImplementationRole, 'planner'>,
  r: Record<string, unknown>,
  add: (path: string, message: string) => void,
  builderKeys: readonly string[],
): RoleResult | null {
  let problems = 0;
  const count = (path: string, message: string) => {
    problems++;
    add(path, message);
  };
  if (role === 'builder') {
    unknownKeys(r, builderKeys, 'result', count);
    if (r.confirmNoChanges !== undefined && typeof r.confirmNoChanges !== 'boolean') {
      count('result.confirmNoChanges', 'expected a boolean');
    }
    const status = oneOf(r.status, BUILDER_STATUSES, 'result.status', count);
    const deviations: RoleDeviation[] = [];
    // ASSUMPTION:implementation-result-empty-lists — `deviations` (builder) and
    // `findings` (verifier, reviewer) may be omitted, meaning none.
    if (r.deviations !== undefined) {
      if (!Array.isArray(r.deviations)) count('result.deviations', 'expected an array of deviations');
      else r.deviations.forEach((x, i) => {
        const p = `result.deviations[${i}]`;
        const d = asObject(x, p, count);
        if (!d) return;
        unknownKeys(d, ['kind', 'description'], p, count);
        const kind = oneOf(d.kind, IMPLEMENTATION_DEVIATION_KINDS, `${p}.kind`, count);
        const description = nonEmptyString(d.description, `${p}.description`, count);
        if (kind && description !== null) deviations.push({ kind, description });
      });
    }
    return problems === 0 && status ? { role, status, deviations } : null;
  }

  unknownKeys(r, ['verdict', 'findings'], 'result', count);
  const verdicts = role === 'verifier' ? VERIFIER_VERDICTS : REVIEWER_VERDICTS;
  const verdict = oneOf(r.verdict, verdicts, 'result.verdict', count);
  const findings: RoleFinding[] = [];
  if (r.findings !== undefined) {
    if (!Array.isArray(r.findings)) count('result.findings', 'expected an array of findings');
    else r.findings.forEach((x, i) => {
      const p = `result.findings[${i}]`;
      const f = asObject(x, p, count);
      if (!f) return;
      unknownKeys(f, ['file', 'line', 'text'], p, count);
      const file = nonEmptyString(f.file, `${p}.file`, count);
      const line = f.line;
      if (!Number.isInteger(line) || (line as number) < 0) count(`${p}.line`, 'expected a non-negative integer');
      const text = nonEmptyString(f.text, `${p}.text`, count);
      if (file !== null && text !== null && Number.isInteger(line) && (line as number) >= 0) {
        findings.push({ file, line: line as number, text });
      }
    });
  }
  if (problems > 0 || !verdict) return null;
  return role === 'verifier'
    ? { role, verdict: verdict as (typeof VERIFIER_VERDICTS)[number], findings }
    : { role: 'reviewer', verdict: verdict as (typeof REVIEWER_VERDICTS)[number], findings };
}

// ── 2.1.115: the role result schemas of the workflow `brief-implementation` ────

/**
 * The code-snippet slugs of the four `Schemat wyniku` columns (M65 `y25ecgwj`).
 */
export const ROLE_RESULT_SNIPPETS: Readonly<Record<ImplementationRole, string>> = {
  planner: 'wynik-roli-brief-implementation-planner',
  builder: 'wynik-roli-brief-implementation-builder',
  verifier: 'wynik-roli-brief-implementation-verifier',
  reviewer: 'wynik-roli-brief-implementation-reviewer',
};

/**
 * The `Schemat wyniku` check of a role of the workflow `brief-implementation`
 * (M65 `y25ecgwj`), as the engine calls it: synchronous, every problem at
 * once, paths from `result`. The planner's `{ waves[] }` goes through the
 * read-free part of the plan validator ({@link checkPlanDraftShape}); the reads
 * of the brief's project are the declaration's `validatePlan`. The builder's
 * `{ status, confirmNoChanges?, deviations[] }`; the verifier's
 * `{ verdict: covered|gaps, findings[] }`; the reviewer's
 * `{ verdict: approve|changes, findings[] }`, each finding `{ file, line, text }`.
 */
export function roleResultSchemaProblems(role: ImplementationRole, raw: unknown): PlanProblem[] {
  const problems: PlanProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });
  const r = asObject(raw, 'result', add);
  if (!r) return problems;
  if (role === 'planner') {
    unknownKeys(r, ['waves'], 'result', add);
    for (const p of checkPlanDraftShape(r.waves).problems) add(`result.${p.path}`, p.message);
    return problems;
  }
  nonPlannerResult(role, r, add, ['status', 'confirmNoChanges', 'deviations']);
  return problems;
}

/** The builder's deviations out of an accepted result (the engine's `step.result`); `[]` when none. */
export function builderDeviationsOf(result: Record<string, unknown> | null | undefined): RoleDeviation[] {
  if (!result || !Array.isArray(result.deviations)) return [];
  return result.deviations.flatMap((d): RoleDeviation[] => {
    if (!d || typeof d !== 'object') return [];
    const o = d as Record<string, unknown>;
    return typeof o.kind === 'string' &&
      (IMPLEMENTATION_DEVIATION_KINDS as readonly string[]).includes(o.kind) &&
      typeof o.description === 'string' &&
      o.description.trim() !== ''
      ? [{ kind: o.kind as ImplementationDeviationKind, description: o.description }]
      : [];
  });
}

function oneOf<T extends string>(
  v: unknown,
  values: readonly T[],
  p: string,
  add: (path: string, message: string) => void,
): T | null {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) {
    add(p, `expected one of ${values.join(' | ')}, got ${JSON.stringify(v)}`);
    return null;
  }
  return v as T;
}

// ── the pending result (L10) ──────────────────────────────────────────────────

/** The refusal of a second valid result in the same turn. */
export const RESULT_ALREADY_SUBMITTED = 'RESULT_ALREADY_SUBMITTED';

/**
 * The role results waiting for the loop, keyed by thread id. A result enters
 * on the role's first valid `submit_result` and leaves when the loop takes it
 * ({@link take}); nothing is persisted, so a server restart drops it — the
 * step then starts again in a fresh thread (M65 `1zgve19j`).
 */
export class PendingRoleResults {
  private readonly pending = new Map<string, RoleResult>();
  private readonly snapshots = new Map<string, TreeFingerprint>();

  /**
   * 2.1.106 (M65 `1zgve19j`) — the loop's snapshot of the tree from before a
   * role thread (without the implementation file), held while the thread runs,
   * so `submit_result` can tell a builder's `finished` that changed nothing.
   * Keyed by the role thread's pin in its code root ({@link roleThreadKey}):
   * the loop takes it before the thread exists, and one loop runs per tree.
   */
  setSnapshot(key: string, snapshot: TreeFingerprint): void {
    this.snapshots.set(key, snapshot);
  }

  /** The snapshot of the role thread pinned as `key`; `undefined` outside a loop's step. */
  snapshotOf(key: string): TreeFingerprint | undefined {
    return this.snapshots.get(key);
  }

  /** Drops the snapshot once the role thread's step is over. */
  clearSnapshot(key: string): void {
    this.snapshots.delete(key);
  }

  /** Hands `result` to the loop. A thread whose result has not been taken yet refuses `RESULT_ALREADY_SUBMITTED`. */
  submit(threadId: string, result: RoleResult): void {
    if (this.pending.has(threadId)) {
      throw new DomainError(
        RESULT_ALREADY_SUBMITTED,
        'a valid result was already submitted in this turn',
        'your result is recorded — end your turn',
      );
    }
    this.pending.set(threadId, result);
  }

  /** The loop's read: the thread's result, removed from the store; `undefined` when none was submitted. */
  take(threadId: string): RoleResult | undefined {
    const result = this.pending.get(threadId);
    this.pending.delete(threadId);
    return result;
  }

  /** `true` while the thread has a result the loop has not taken. */
  has(threadId: string): boolean {
    return this.pending.has(threadId);
  }

  /** Drops a thread's result without reading it (a step abandoned by the loop). */
  discard(threadId: string): void {
    this.pending.delete(threadId);
  }
}

/** The process's store — the one the role tools submit to and the loop takes from. */
export const PENDING_ROLE_RESULTS = new PendingRoleResults();

/** The key of a role thread's snapshot: its code root and its pin. */
export function roleThreadKey(codeRoot: string, pin: ImplementationPin): string {
  return [path.resolve(codeRoot), pin.implementationPath, pin.role, pin.unitId ?? '', pin.portionId ?? ''].join('\0');
}
