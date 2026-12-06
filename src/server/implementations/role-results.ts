/**
 * 2.1.115 — M65 (Brief Implementation): the `Schemat wyniku` of the roles of
 * the workflow `brief-implementation` (M65 `y25ecgwj`), as the engine checks
 * them (`./workflow.ts`), and the builder's deviations read out of an accepted
 * result. 2.1.121: the auditor's `{ verdict: complete|incomplete, findings[] }`;
 * a builder's deviation carries the spec project, the release it read and the
 * path of the patch it filed with `create_patch` (none when filing failed).
 *
 * Removed at 2.1.115 (read from the release delta 2.1.114 → 2.1.115): the
 * module's own `submit_result` — its validation with the plan's reads, the
 * pending result held for the module's loop, the tree snapshot behind its
 * `NO_CHANGES` refusal. Handing a result over, its `NO_CHANGES` refusal and
 * the nudges are the engine's (`workflow-tools`, `../workflows/role-results.ts`).
 */
import {
  IMPLEMENTATION_DEVIATION_KINDS,
  type ImplementationDeviationKind,
  type ImplementationRole,
} from '../../shared/implementations.js';
import { asObject, checkPlanDraftShape, nonEmptyString, unknownKeys, type PlanProblem } from './plan-validator.js';

export const BUILDER_STATUSES = ['finished', 'stopped-early'] as const;
export const VERIFIER_VERDICTS = ['covered', 'gaps'] as const;
export const REVIEWER_VERDICTS = ['approve', 'changes'] as const;
/** 2.1.121 (M65 `y25ecgwj`): the auditor's verdicts — both lead on (`dalej`). */
export const AUDITOR_VERDICTS = ['complete', 'incomplete'] as const;

/**
 * A deviation from the brief, as the builder reports it: 2.1.121 — filed in its
 * own turn with `create_patch` against `release` of `specProject`; `patchPath`
 * absent when filing failed.
 */
export interface RoleDeviation {
  kind: ImplementationDeviationKind;
  description: string;
  specProject: string;
  release: string;
  patchPath?: string;
}

/** The verdicts of an assessing role. */
const VERDICTS_OF = {
  verifier: VERIFIER_VERDICTS,
  reviewer: REVIEWER_VERDICTS,
  auditor: AUDITOR_VERDICTS,
} as const;

/**
 * Checks the builder's, verifier's or reviewer's result in `r`, reporting
 * every problem through `add`.
 */
function checkNonPlannerResult(
  role: Exclude<ImplementationRole, 'planner'>,
  r: Record<string, unknown>,
  add: (path: string, message: string) => void,
): void {
  if (role === 'builder') {
    unknownKeys(r, ['status', 'confirmNoChanges', 'deviations'], 'result', add);
    if (r.confirmNoChanges !== undefined && typeof r.confirmNoChanges !== 'boolean') {
      add('result.confirmNoChanges', 'expected a boolean');
    }
    oneOf(r.status, BUILDER_STATUSES, 'result.status', add);
    // ASSUMPTION:implementation-result-empty-lists — `deviations` (builder) and
    // `findings` (verifier, reviewer) may be omitted, meaning none.
    if (r.deviations !== undefined) {
      if (!Array.isArray(r.deviations)) add('result.deviations', 'expected an array of deviations');
      else r.deviations.forEach((x, i) => {
        const p = `result.deviations[${i}]`;
        const d = asObject(x, p, add);
        if (!d) return;
        unknownKeys(d, ['kind', 'description', 'specProject', 'release', 'patchPath'], p, add);
        oneOf(d.kind, IMPLEMENTATION_DEVIATION_KINDS, `${p}.kind`, add);
        nonEmptyString(d.description, `${p}.description`, add);
        nonEmptyString(d.specProject, `${p}.specProject`, add);
        nonEmptyString(d.release, `${p}.release`, add);
        if (d.patchPath !== undefined) nonEmptyString(d.patchPath, `${p}.patchPath`, add);
      });
    }
    return;
  }

  unknownKeys(r, ['verdict', 'findings'], 'result', add);
  oneOf(r.verdict, VERDICTS_OF[role] as readonly string[], 'result.verdict', add);
  if (r.findings !== undefined) {
    if (!Array.isArray(r.findings)) add('result.findings', 'expected an array of findings');
    else r.findings.forEach((x, i) => {
      const p = `result.findings[${i}]`;
      const f = asObject(x, p, add);
      if (!f) return;
      unknownKeys(f, ['file', 'line', 'text'], p, add);
      nonEmptyString(f.file, `${p}.file`, add);
      if (!Number.isInteger(f.line) || (f.line as number) < 0) add(`${p}.line`, 'expected a non-negative integer');
      nonEmptyString(f.text, `${p}.text`, add);
    });
  }
}

/**
 * The code-snippet slugs of the `Schemat wyniku` columns (M65 `y25ecgwj`).
 */
export const ROLE_RESULT_SNIPPETS: Readonly<Record<ImplementationRole, string>> = {
  planner: 'wynik-roli-brief-implementation-planner',
  builder: 'wynik-roli-brief-implementation-builder',
  verifier: 'wynik-roli-brief-implementation-verifier',
  reviewer: 'wynik-roli-brief-implementation-reviewer',
  auditor: 'wynik-roli-brief-implementation-auditor',
};

/**
 * The `Schemat wyniku` check of a role of the workflow `brief-implementation`
 * (M65 `y25ecgwj`), as the engine calls it: synchronous, every problem at
 * once, paths from `result`. The planner's `{ waves[] }` goes through the
 * read-free part of the plan validator ({@link checkPlanDraftShape}); the reads
 * of the brief's project are the declaration's `validatePlan`. The builder's
 * `{ status, confirmNoChanges?, deviations[] }`; the verifier's
 * `{ verdict: covered|gaps, findings[] }`; the reviewer's
 * `{ verdict: approve|changes, findings[] }`; the auditor's
 * `{ verdict: complete|incomplete, findings[] }`, each finding `{ file, line, text }`.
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
  checkNonPlannerResult(role, r, add);
  return problems;
}

/** The builder's deviations out of an accepted result (the engine's `step.result`); `[]` when none. */
export function builderDeviationsOf(result: Record<string, unknown> | null | undefined): RoleDeviation[] {
  if (!result || !Array.isArray(result.deviations)) return [];
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
  return result.deviations.flatMap((d): RoleDeviation[] => {
    if (!d || typeof d !== 'object') return [];
    const o = d as Record<string, unknown>;
    const description = str(o.description);
    if (typeof o.kind !== 'string' || !(IMPLEMENTATION_DEVIATION_KINDS as readonly string[]).includes(o.kind) || description === null) return [];
    const patchPath = str(o.patchPath);
    return [
      {
        kind: o.kind as ImplementationDeviationKind,
        description,
        specProject: str(o.specProject) ?? '',
        release: str(o.release) ?? '',
        ...(patchPath !== null ? { patchPath } : {}),
      },
    ];
  });
}

/** 2.1.121 (M65 `1wchm3xq`): the auditor's verdict and findings out of an accepted result; `null` when none. */
export function auditorVerdictOf(
  result: Record<string, unknown> | null | undefined,
): { verdict: (typeof AUDITOR_VERDICTS)[number]; findings: Array<{ file: string; line: number; text: string }> } | null {
  if (!result || typeof result.verdict !== 'string' || !(AUDITOR_VERDICTS as readonly string[]).includes(result.verdict)) return null;
  const findings = Array.isArray(result.findings)
    ? result.findings.flatMap((f) => {
        if (!f || typeof f !== 'object') return [];
        const o = f as Record<string, unknown>;
        return typeof o.text === 'string' && o.text.trim() !== ''
          ? [{ file: typeof o.file === 'string' ? o.file : '', line: typeof o.line === 'number' ? o.line : 0, text: o.text }]
          : [];
      })
    : [];
  return { verdict: result.verdict as (typeof AUDITOR_VERDICTS)[number], findings };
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
