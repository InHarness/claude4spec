/**
 * 2.1.113 — M63 (Plan Execution) — the result schemas of the roles of the
 * `plan-execution` workflow (code-snippets `wynik-roli-plan-execution-planner`,
 * `wynik-roli-plan-execution-executor`, `wynik-roli-plan-execution-reviewer`)
 * and the stage validator (`Walidator planu`, M63 `uhnmlduz`).
 *
 * Each check returns every problem at once, by path; the engine adds its own
 * (the planner's skeleton, the executor's `status`, the reviewer's `verdict`)
 * and hands them all back to the role in the same turn.
 */
import { workflowStepsInOrder, type WorkflowStepNode } from '../../shared/workflow-runs.js';
import type { WorkflowResultProblem, WorkflowStartContext } from '../workflows/declaration.js';
import { readInputPlan, sectionHolds, type InputPlanSection } from './input-plan.js';

export const PLANNER_RESULT_SNIPPET = 'wynik-roli-plan-execution-planner';
export const EXECUTOR_RESULT_SNIPPET = 'wynik-roli-plan-execution-executor';
export const REVIEWER_RESULT_SNIPPET = 'wynik-roli-plan-execution-reviewer';

/** The axes of a reviewer's finding. */
export const REVIEW_AXES = ['coverage', 'consistency', 'style'] as const;

/** Step ids the engine uses for its own commits and positions; a stage cannot take them. */
const RESERVED_STEP_IDS = new Set(['base', 'plan', 'close', 'review']);
const STEP_ID_RE = /^[A-Za-z0-9._-]+$/;

type Problems = WorkflowResultProblem[];

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function nonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function optionalString(o: Record<string, unknown>, key: string, at: string, out: Problems): void {
  if (o[key] !== undefined && typeof o[key] !== 'string') out.push({ path: `${at}.${key}`, message: 'expected a string' });
}

function requiredString(o: Record<string, unknown>, key: string, at: string, out: Problems): void {
  if (!nonEmpty(o[key])) out.push({ path: `${at}.${key}`, message: 'expected a non-empty string' });
}

function anchorArray(v: unknown, at: string, out: Problems, opts: { nonEmpty: boolean }): string[] {
  if (!Array.isArray(v)) {
    out.push({ path: at, message: 'expected an array of section anchors' });
    return [];
  }
  if (opts.nonEmpty && v.length === 0) out.push({ path: at, message: 'expected at least one section anchor' });
  const anchors: string[] = [];
  v.forEach((a, i) => {
    if (nonEmpty(a)) anchors.push(a);
    else out.push({ path: `${at}[${i}]`, message: 'expected a non-empty section anchor' });
  });
  return anchors;
}

// ── planner ───────────────────────────────────────────────────────────────────

/** `{ stages[], context[] }`: every stage with `title`, `goal` and at least one anchor in `sections`. */
export function validatePlannerResult(result: unknown): Problems {
  const out: Problems = [];
  if (!isObject(result)) return [{ path: 'result', message: 'expected an object' }];
  if (!Array.isArray(result.stages)) {
    out.push({ path: 'result.stages', message: 'expected an array of stages' });
  } else {
    if (result.stages.length === 0) out.push({ path: 'result.stages', message: 'the result has no stage; a plan is divided into at least one stage' });
    const ids = new Set<string>();
    result.stages.forEach((s, i) => {
      const at = `result.stages[${i}]`;
      if (!isObject(s)) {
        out.push({ path: at, message: 'expected a stage object' });
        return;
      }
      if (s.id !== undefined) {
        if (!nonEmpty(s.id) || !STEP_ID_RE.test(s.id)) out.push({ path: `${at}.id`, message: 'expected letters, digits, `.`, `_` or `-`' });
        else if (RESERVED_STEP_IDS.has(s.id) || s.id.startsWith('fix-')) out.push({ path: `${at}.id`, message: `the id ${JSON.stringify(s.id)} is reserved by the workflow engine` });
        else if (ids.has(s.id)) out.push({ path: `${at}.id`, message: `the id ${JSON.stringify(s.id)} is not unique` });
        else ids.add(s.id);
      }
      requiredString(s, 'title', at, out);
      requiredString(s, 'goal', at, out);
      anchorArray(s.sections, `${at}.sections`, out, { nonEmpty: true });
    });
  }
  if (result.context !== undefined) anchorArray(result.context, 'result.context', out, { nonEmpty: false });
  return out;
}

/** The stage id the skeleton gets: the planner's own, else `s<n>` by position. */
function stageId(s: Record<string, unknown>, i: number): string {
  return nonEmpty(s.id) ? s.id : `s${i + 1}`;
}

/**
 * The skeleton of the planner's result: one step per stage, with the stage's
 * `title` and the workflow's own fields `goal` and `sections` (`Pola kroku`).
 * `undefined` when `stages` is not an array — the engine then reports it.
 */
export function plannerSkeleton(result: Record<string, unknown>): unknown {
  const stages = result.stages;
  if (!Array.isArray(stages)) return undefined;
  return stages.map((s, i) =>
    isObject(s) ? { id: stageId(s, i), title: s.title, goal: s.goal, sections: s.sections } : s,
  );
}

// ── the stage validator (`Walidator planu`) ──────────────────────────────────

/** The rules of `Walidator planu`, one sentence each (M63 `uhnmlduz`). */
export const STAGE_VALIDATOR_RULES = [
  'Każda kotwica z `sections[]` i `context[]` istnieje w planie wejścia.',
  'Poddrzewa sekcji różnych etapów są rozłączne.',
  'Każda sekcja planu jest w dokładnie jednym etapie albo w `context[]`.',
  'Wynik ma co najmniej jeden etap.',
] as const;

const CONTEXT_OWNER = 'context[]';

interface Listing {
  owner: string;
  anchor: string;
  path: string;
}

/**
 * The stage validator over the skeleton and the planner's `context[]`, against
 * the input plan in the working tree:
 *  - an anchor of `sections[]` or `context[]` the plan does not have;
 *  - a section (with its subtree) in two different stages, or in a stage and in `context[]`;
 *  - a section of the plan in no stage and not in `context[]` (a heading whose
 *    every subsection is placed counts as placed);
 *  - no stage at all.
 *
 * In a re-division after `plan-changed` (`ctx.replan`) the stages already
 * `committed` stay: their sections count as placed, a new stage may not
 * overlap them, and their anchors the plan no longer has are not reported.
 */
export function validateStages(
  steps: readonly WorkflowStepNode[],
  ctx: Pick<WorkflowStartContext, 'projectDir' | 'roots' | 'input' | 'replan'>,
  result: Record<string, unknown>,
): Problems {
  const out: Problems = [];
  const stages = workflowStepsInOrder([...steps]);
  if (stages.length === 0) out.push({ path: 'result.stages', message: STAGE_VALIDATOR_RULES[3] });

  const plan = readInputPlan(ctx);
  if (!plan) return [...out, { path: 'result', message: `the input plan ${JSON.stringify(ctx.input.path)} cannot be read` }];
  const byAnchor = new Map(plan.sections.map((s) => [s.anchor, s]));

  // The committed stages a re-division keeps: placed already, never reported themselves.
  const kept: Array<Listing & { section: InputPlanSection }> = [];
  for (const stage of ctx.replan?.committed ?? []) {
    const raw = stage.fields.sections;
    if (!Array.isArray(raw)) continue;
    for (const a of raw) {
      const section = typeof a === 'string' ? byAnchor.get(a) : undefined;
      if (section) kept.push({ owner: `committed stage ${stage.id}`, anchor: section.anchor, path: 'result.stages', section });
    }
  }

  const listings: Listing[] = [];
  stages.forEach((stage, i) => {
    const raw = stage.fields.sections;
    if (!Array.isArray(raw)) return;
    raw.forEach((a, j) => {
      if (typeof a === 'string' && a) listings.push({ owner: `stage ${stage.id}`, anchor: a, path: `result.stages[${i}].sections[${j}]` });
    });
  });
  if (Array.isArray(result.context)) {
    result.context.forEach((a, j) => {
      if (typeof a === 'string' && a) listings.push({ owner: CONTEXT_OWNER, anchor: a, path: `result.context[${j}]` });
    });
  }

  // Rule 1: every anchor exists in the input plan.
  const known: Array<Listing & { section: InputPlanSection }> = [];
  for (const l of listings) {
    const section = byAnchor.get(l.anchor);
    if (!section) out.push({ path: l.path, message: `the anchor ${JSON.stringify(l.anchor)} is not a section of the input plan ${plan.path}` });
    else known.push({ ...l, section });
  }

  // A new stage or context[] never takes a section of a committed stage.
  for (const y of known) {
    for (const x of kept) {
      if (!sectionHolds(x.section, y.section) && !sectionHolds(y.section, x.section)) continue;
      out.push({
        path: y.path,
        message: `the section ${JSON.stringify(y.anchor)} of ${y.owner} overlaps the section ${JSON.stringify(x.anchor)} of the ${x.owner}; divide only the sections of the stages that are not committed`,
      });
    }
  }

  // Rules 2–3: different owners never share a section or a subtree.
  for (let a = 0; a < known.length; a++) {
    for (let b = a + 1; b < known.length; b++) {
      const x = known[a]!;
      const y = known[b]!;
      if (x.owner === y.owner) continue;
      if (!sectionHolds(x.section, y.section) && !sectionHolds(y.section, x.section)) continue;
      const bothStages = x.owner !== CONTEXT_OWNER && y.owner !== CONTEXT_OWNER;
      out.push({
        path: y.path,
        message: bothStages
          ? `the section ${JSON.stringify(y.anchor)} of ${y.owner} overlaps the section ${JSON.stringify(x.anchor)} of ${x.owner}; subtrees of different stages must be disjoint`
          : `the section ${JSON.stringify(y.anchor)} of ${y.owner} overlaps the section ${JSON.stringify(x.anchor)} of ${x.owner}; a section belongs to exactly one stage or to context[]`,
      });
    }
  }

  // Rule 3: every section of the plan is placed.
  for (const anchor of unplacedSections(plan.sections, new Set([...known, ...kept].map((k) => k.anchor)))) {
    out.push({ path: 'result.stages', message: `the section ${JSON.stringify(anchor)} of the input plan is in no stage and not in context[]` });
  }
  return out;
}

/**
 * The innermost sections no listing places: a section is placed when it or an
 * ancestor is listed, or when it has subsections and every one of them is placed.
 */
export function unplacedSections(sections: readonly InputPlanSection[], listed: ReadonlySet<string>): string[] {
  const parentOf = new Map<InputPlanSection, InputPlanSection | null>();
  for (const s of sections) {
    let parent: InputPlanSection | null = null;
    for (const p of sections) {
      if (p === s || !sectionHolds(p, s) || (p.lineStart === s.lineStart && p.lineEnd === s.lineEnd)) continue;
      if (!parent || sectionHolds(parent, p)) parent = p;
    }
    parentOf.set(s, parent);
  }
  const children = new Map<InputPlanSection, InputPlanSection[]>();
  for (const s of sections) {
    const p = parentOf.get(s);
    if (p) children.set(p, [...(children.get(p) ?? []), s]);
  }
  const listedSelfOrAncestor = (s: InputPlanSection): boolean => {
    for (let cur: InputPlanSection | null | undefined = s; cur; cur = parentOf.get(cur)) if (listed.has(cur.anchor)) return true;
    return false;
  };
  const memo = new Map<InputPlanSection, boolean>();
  const placed = (s: InputPlanSection): boolean => {
    const known = memo.get(s);
    if (known !== undefined) return known;
    const kids = children.get(s) ?? [];
    const v = listedSelfOrAncestor(s) || (kids.length > 0 && kids.every(placed));
    memo.set(s, v);
    return v;
  };
  return sections.filter((s) => !placed(s) && (children.get(s) ?? []).every(placed)).map((s) => s.anchor);
}

// ── executor ──────────────────────────────────────────────────────────────────

/** `{ status, confirmNoChanges?, summary?, decisions[], outOfScope[] }` (the engine checks `status`). */
export function validateExecutorResult(result: unknown): Problems {
  const out: Problems = [];
  if (!isObject(result)) return [{ path: 'result', message: 'expected an object' }];
  if (result.confirmNoChanges !== undefined && typeof result.confirmNoChanges !== 'boolean') {
    out.push({ path: 'result.confirmNoChanges', message: 'expected a boolean' });
  }
  optionalString(result, 'summary', 'result', out);
  if (!Array.isArray(result.decisions)) out.push({ path: 'result.decisions', message: 'expected an array of decisions ([] when there are none)' });
  else {
    result.decisions.forEach((d, i) => {
      const at = `result.decisions[${i}]`;
      if (!isObject(d)) return out.push({ path: at, message: 'expected { at, decision, why }' });
      requiredString(d, 'at', at, out);
      requiredString(d, 'decision', at, out);
      optionalString(d, 'why', at, out);
    });
  }
  if (!Array.isArray(result.outOfScope)) out.push({ path: 'result.outOfScope', message: 'expected an array of points out of scope ([] when there are none)' });
  else {
    result.outOfScope.forEach((p, i) => {
      const at = `result.outOfScope[${i}]`;
      if (!isObject(p)) return out.push({ path: at, message: 'expected { at, needs, project?, detail }' });
      requiredString(p, 'at', at, out);
      requiredString(p, 'needs', at, out);
      optionalString(p, 'project', at, out);
      optionalString(p, 'detail', at, out);
    });
  }
  return out;
}

// ── reviewer ──────────────────────────────────────────────────────────────────

/** `{ verdict: approve|changes, findings[] }` (the engine checks `verdict`). */
export function validateReviewerResult(result: unknown): Problems {
  const out: Problems = [];
  if (!isObject(result)) return [{ path: 'result', message: 'expected an object' }];
  if (!Array.isArray(result.findings)) {
    out.push({ path: 'result.findings', message: 'expected an array of findings ([] when there are none)' });
    return out;
  }
  result.findings.forEach((f, i) => {
    const at = `result.findings[${i}]`;
    if (!isObject(f)) return out.push({ path: at, message: 'expected { axis, at, text }' });
    if (f.axis !== undefined && !(REVIEW_AXES as readonly unknown[]).includes(f.axis)) {
      out.push({ path: `${at}.axis`, message: `expected one of ${REVIEW_AXES.join(' | ')}` });
    }
    optionalString(f, 'at', at, out);
    requiredString(f, 'text', at, out);
  });
  if (result.verdict === 'changes' && result.findings.length === 0) {
    out.push({ path: 'result.findings', message: 'a `changes` verdict names at least one finding' });
  }
  return out;
}

// ── report (M63 `ik7aq89c`: `decisions` and `conflicts` of the stages) ───────────

function stepResults(steps: readonly WorkflowStepNode[]): Array<Record<string, unknown>> {
  return workflowStepsInOrder([...steps]).flatMap((s) => (s.result ? [s.result] : []));
}

/** The executors' decisions, one line each: `<at>: <decision> — <why>`. */
export function reportDecisions(steps: readonly WorkflowStepNode[]): string[] {
  return stepResults(steps).flatMap((r) =>
    (Array.isArray(r.decisions) ? r.decisions : []).flatMap((d): string[] => {
      if (typeof d === 'string') return d.trim() ? [d] : [];
      if (!isObject(d) || !nonEmpty(d.decision)) return [];
      return [`${nonEmpty(d.at) ? `${d.at}: ` : ''}${d.decision}${nonEmpty(d.why) ? ` — ${d.why}` : ''}`];
    }),
  );
}

/** The executors' points out of scope, one line each: `<at>: <needs> (project <p>) — <detail>`. */
export function reportOutOfScope(steps: readonly WorkflowStepNode[]): string[] {
  return stepResults(steps).flatMap((r) =>
    (Array.isArray(r.outOfScope) ? r.outOfScope : []).flatMap((p): string[] => {
      if (typeof p === 'string') return p.trim() ? [p] : [];
      if (!isObject(p)) return [];
      const head = [nonEmpty(p.at) ? `${p.at}:` : '', nonEmpty(p.needs) ? p.needs : 'out of scope'].filter(Boolean).join(' ');
      return [`${head}${nonEmpty(p.project) ? ` (project ${p.project})` : ''}${nonEmpty(p.detail) ? ` — ${p.detail}` : ''}`];
    }),
  );
}

/** `true` when no step's result carries a point out of scope. */
export function outOfScopeEmpty(steps: readonly WorkflowStepNode[]): boolean {
  return stepResults(steps).every((r) => !Array.isArray(r.outOfScope) || r.outOfScope.length === 0);
}
