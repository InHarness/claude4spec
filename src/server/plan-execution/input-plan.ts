/**
 * 2.1.113 — M63 (Plan Execution) — the input plan of a `plan-execution` run,
 * as the workflow's declaration reads it: the file in the root of the `plans`
 * kind (taken from the registry BY KIND, M63 `en3lclvs` no-hardcode assert),
 * its `applied` flag and its anchored sections with their subtrees.
 *
 * Read only. Plans are absent from `section_index`, so the sections come from
 * the file itself through the shared section walk (M06, `section-text.ts`).
 */
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { rootDirAbs } from '../roots/registry.js';
import { sectionRanges } from '../services/section-text.js';
import type { WorkflowInputFile, WorkflowStartContext } from '../workflows/declaration.js';
import { repoRelative } from '../workflows/run-git.js';

/** The kind of the root plans live in. */
export const PLANS_ROOT_KIND = 'plans' as const;
/** The artifact kind of the workflow's input (`Wejście`). */
export const PLAN_INPUT_KIND = 'plan';

/**
 * 2.1.129 (M66 `vhzwphy5`): the input kind of a plan run — the artifact kind
 * key a v3 run file keeps (the `plans` root kind) or the declaration's `plan`
 * of an older file.
 */
export function isPlanInputKind(kind: string): boolean {
  return kind === PLAN_INPUT_KIND || kind === PLANS_ROOT_KIND;
}

/** One anchored section of the plan: lines of the body (1-based), its subtree end and its level. */
export interface InputPlanSection {
  anchor: string;
  lineStart: number;
  lineEnd: number;
  level: number;
}

export interface InputPlan {
  /** The plan's path relative to the `plans` root (the run's `input.path`). */
  path: string;
  /** Absolute path of the file. */
  abs: string;
  raw: string;
  applied: boolean;
  sections: InputPlanSection[];
}

type PlanCtx = Pick<WorkflowStartContext, 'projectDir' | 'roots' | 'input'>;

/** The absolute directory of the `plans` root; `null` when the project has none. */
export function plansRootDir(ctx: Pick<WorkflowStartContext, 'projectDir' | 'roots'>): string | null {
  const root = ctx.roots.byKind(PLANS_ROOT_KIND)[0];
  return root ? rootDirAbs(ctx.projectDir, root) : null;
}

/** A plan path the `plans` root may hold: relative, POSIX, inside the root, a markdown file. */
export function isPlanPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (path.isAbsolute(p) || p.includes('\\') || p.split('/').some((seg) => seg === '..' || seg === '')) return false;
  return p.endsWith('.md');
}

/**
 * 2.1.116 (M63 `bvz0j1vx`) — `Wejście` → the file of the artifact: the plan's
 * file of the current project, named by its path relative to the plans
 * directory (a leading `./` is dropped). The engine's input resolution
 * (M66 `zayvd1h0`) refuses any other artifact.
 */
export const PLAN_INPUT_FILE: WorkflowInputFile = {
  description: 'the plan file of the current project, as a path relative to the plans directory',
  pathOf: (artifact) => {
    const p = artifact.startsWith('./') ? artifact.slice(2) : artifact;
    return isPlanPath(p) ? p : null;
  },
};

/** The absolute path of the input plan; `null` when the input is not a plan path or there is no `plans` root. */
export function inputPlanAbs(ctx: PlanCtx): string | null {
  if (!isPlanPath(ctx.input.path)) return null;
  const dir = plansRootDir(ctx);
  return dir ? path.join(dir, ctx.input.path) : null;
}

/** The input plan's path relative to the commit repository; `null` outside it. */
export function inputPlanRepoPath(ctx: PlanCtx & Pick<WorkflowStartContext, 'repoRoot'>): string | null {
  const abs = inputPlanAbs(ctx);
  return abs ? repoRelative(ctx.repoRoot, abs) : null;
}

/** `applied` of a plan's text: `true` only for the literal `true` in the header. */
export function appliedOf(raw: string): boolean {
  try {
    return (matter(raw).data as Record<string, unknown>).applied === true;
  } catch {
    return false;
  }
}

/** The anchored sections of a plan's text, in document order, with their subtree ends. */
export function planSectionsOf(raw: string): InputPlanSection[] {
  let body: string;
  try {
    body = matter(raw).content;
  } catch {
    body = raw;
  }
  return sectionRanges(body.split('\n')).map((s) => ({ anchor: s.anchor, lineStart: s.lineStart, lineEnd: s.lineEnd, level: s.level }));
}

/** The input plan from the working tree; `null` when it is not there. */
export function readInputPlan(ctx: PlanCtx): InputPlan | null {
  const abs = inputPlanAbs(ctx);
  if (!abs) return null;
  let raw: string;
  try {
    raw = fs.readFileSync(abs, 'utf-8');
  } catch {
    return null;
  }
  return { path: ctx.input.path, abs, raw, applied: appliedOf(raw), sections: planSectionsOf(raw) };
}

/** `true` when section `outer`'s subtree holds section `inner` (a section holds itself). */
export function sectionHolds(outer: InputPlanSection, inner: InputPlanSection): boolean {
  return outer.lineStart <= inner.lineStart && inner.lineEnd <= outer.lineEnd;
}
