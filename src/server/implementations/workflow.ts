/**
 * 2.1.115 — M65 (Brief Implementation) — `## Workflow (L22)` (`kr027fcn`) put
 * into code: the declaration of the workflow `brief-implementation`, executed
 * by the M66 engine and registered in its registry (`../workflows/registry.ts`).
 * The loop, the run file, the step commit, the waiting, the report, the lock
 * and the role sub-threads are the engine's; the module brings only what the
 * engine has not: the brief's model, the unit's fields, the plan validator,
 * the deviations and the brief's mark (M65 `5zaq4wxl`).
 *
 *  - **Workflow** (`zz8f1kjj`): input — a brief of a specification project,
 *    named by `projectId` + the brief's path (`--input-project` of
 *    `c4s run-workflow`), its `fromRelease`/`toRelease` read from the brief;
 *    commits in the code repository (`kod`); the run id is the brief's file
 *    name without its extension (the engine adds `-2`, `-3` only with `--new`).
 *  - **Start refusals** (`cu4ywshv`): `422 SPEC_PROJECT_NOT_CONFIRMED`.
 *  - **Roles** (`y25ecgwj`): `planner` (planning), `builder` (writing, with
 *    `get_run_diff`), `verifier` and `reviewer` (step-assessing), all in
 *    `brief_implementation` threads with no pinned artifact, instructed by the
 *    skill `brief-implementation` (`modes/<role>.md`), results checked by
 *    `./role-results.ts`. The role tools' mount is u3t's (M65 `pj3hrslu`).
 *  - **Step model** (`yh3s05bw`): `grupa` (wave) → `krok` (unit) → `część`
 *    (portion); the plan validator of `./plan-validator.ts`.
 *  - **Step run** (`q3lmevyu`): checks `implementation.checks`, step
 *    assessments `verifier` and `reviewer` (off with `implementation.review:
 *    false`), no whole assessment, rounds `implementation.maxRounds`, gates
 *    `implementation.gates` (`wave` → `grupa`, `unit` → `krok`, `none`).
 *  - **Commit scope** (`r6r3dhno`): the whole tree without ignored files,
 *    a dirty scope refuses the start, subject = the unit's title; before a step
 *    commit every deviation of the builder becomes a patch at the brief.
 *  - **Posture** (`w2u5edq5`), **waiting** (`6kzde6pu`): none.
 *  - **Closing** (`8z4hrk73`): done after the last unit's commit;
 *    `mark-brief-implemented` always, retried.
 *  - **Report** (`1wchm3xq`, 2.1.116): `decisions` — the builder's deviations
 *    the verifier accepted (`deviations` of every committed unit); `conflicts`
 *    — empty. A person's answers go to neither.
 */
import path from 'node:path';
import {
  BRIEF_IMPLEMENTATION_CONTEXT_TYPE,
  type ImplementationDeviation,
  type ImplementationRole,
} from '../../shared/implementations.js';
import { workflowStepsInOrder, type WorkflowRunFile, type WorkflowRunInput, type WorkflowStep } from '../../shared/workflow-runs.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';
import { BRIEF_IMPLEMENTATION_SKILL_SLUG } from '../services/system-prompt/compositions/brief-implementation.js';
import type {
  WorkflowCloseAction,
  WorkflowDeclaration,
  WorkflowLevel,
  WorkflowResultProblem,
  WorkflowRole,
  WorkflowStartContext,
  WorkflowStartRefusal,
} from '../workflows/declaration.js';
import { relativeArtifactPath } from '../workflows/declaration.js';
import { briefImplementationSpecFor, type BriefRef } from './brief-spec.js';
import { IMPLEMENTATION_SETTINGS_FIELDS } from './implementation-settings-fields.js';
import { PLAN_VALIDATOR_RULES, checkPlanDraftShape, checkPlanReads } from './plan-validator.js';
import { ROLE_RESULT_SNIPPETS, builderDeviationsOf, roleResultSchemaProblems } from './role-results.js';

export const BRIEF_IMPLEMENTATION_WORKFLOW_NAME = 'brief-implementation';

/** `Wejście`: the artifact kind of the input. */
export const BRIEF_INPUT_KIND = 'brief';

/** The own refusal of a start (`Odmowy startu`). */
export const SPEC_PROJECT_NOT_CONFIRMED = 'SPEC_PROJECT_NOT_CONFIRMED';

/** The keys of `Przebieg kroku` — the module's L17 section (`8chskqxk`). */
export const IMPLEMENTATION_CHECKS_KEY = 'implementation.checks';
export const IMPLEMENTATION_REVIEW_KEY = 'implementation.review';
export const IMPLEMENTATION_MAX_ROUNDS_KEY = 'implementation.maxRounds';
export const IMPLEMENTATION_GATES_KEY = 'implementation.gates';

/** The name of the closing action. */
export const MARK_BRIEF_IMPLEMENTED = 'mark-brief-implemented';

// ── Workflow ──────────────────────────────────────────────────────────────────

/**
 * `Identyfikator przebiegu`: the brief's file name without its extension
 * (`<nazwa>.md` → `<nazwa>`). A further run of the same brief gets `-2`, `-3`
 * from the engine, and only on an explicit request of a new run (`--new`).
 */
export function briefImplementationRunId(input: WorkflowRunInput): string {
  const base = path.posix.basename(input.path.replace(/\\/g, '/'));
  return base.endsWith('.md') ? base.slice(0, -'.md'.length) : base;
}

/** The brief a run implements: the input's project and path. */
export function briefOf(ctx: Pick<WorkflowStartContext, 'input'>): BriefRef {
  return { projectId: ctx.input.projectId, path: ctx.input.path };
}

// ── Odmowy startu ─────────────────────────────────────────────────────────────

/**
 * `422 SPEC_PROJECT_NOT_CONFIRMED` — the brief's specification project is not
 * confirmed on this machine (M64 `2okosg8t`). The brief is read through the
 * consented read, which refuses with that code; every other refusal of the
 * read is not this refusal and propagates.
 */
const START_REFUSALS: WorkflowStartRefusal[] = [
  {
    code: SPEC_PROJECT_NOT_CONFIRMED,
    status: 422,
    check: async (ctx) => {
      try {
        await briefImplementationSpecFor(ctx.projectDir).readBrief(briefOf(ctx));
        return null;
      } catch (err) {
        if (err && typeof err === 'object' && (err as { code?: unknown }).code === SPEC_PROJECT_NOT_CONFIRMED) {
          return err instanceof Error ? err.message : `The specification project ${ctx.input.projectId} is not confirmed on this machine.`;
        }
        throw err;
      }
    },
  },
];

// ── Role ──────────────────────────────────────────────────────────────────────

/** The mode file of a role in the skill `brief-implementation`. */
function modeOf(role: ImplementationRole): string {
  return `modes/${role}.md`;
}

function roleRow(
  name: ImplementationRole,
  kind: WorkflowRole['kind'],
  roleTools: readonly string[],
  verdicts: WorkflowRole['verdicts'],
): WorkflowRole {
  return {
    name,
    kind,
    contextType: BRIEF_IMPLEMENTATION_CONTEXT_TYPE,
    pinnedArtifact: null,
    instructions: { kind: 'skill', slug: BRIEF_IMPLEMENTATION_SKILL_SLUG, mode: modeOf(name) },
    roleTools,
    resultSchema: { snippet: ROLE_RESULT_SNIPPETS[name], validate: (result) => roleResultSchemaProblems(name, result) },
    verdicts,
  };
}

const ROLES: WorkflowRole[] = [
  roleRow('planner', 'planning', [], null),
  roleRow('builder', 'writing', ['get_run_diff'], null),
  roleRow('verifier', 'step-assessing', [], { covered: 'next', gaps: 'round' }),
  roleRow('reviewer', 'step-assessing', [], { approve: 'next', changes: 'round' }),
];

// ── Model kroków ──────────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The skeleton the planner's `{ waves[] }` carries, as the engine's raw step
 * nodes: a wave is a group (`id`, `title`), a unit a step (`id`, `title` and
 * the fields `goal`, `dependsOn[]`, `read[]`, `deviations[]` — empty until the
 * action before the step commit fills it), a portion a part (`id`, `scope`).
 * Anything not of that shape is left as it is, for the engine to report.
 */
export function briefPlanSkeleton(result: Record<string, unknown>): unknown {
  const waves = result.waves;
  if (!Array.isArray(waves)) return waves;
  return waves.map((w) => {
    if (!isObject(w)) return w;
    const units = Array.isArray(w.units) ? w.units : [];
    return {
      id: w.id,
      ...(typeof w.title === 'string' ? { title: w.title } : {}),
      steps: units.map((u) => {
        if (!isObject(u)) return u;
        const portions = Array.isArray(u.portions) ? u.portions : [];
        return {
          id: u.id,
          ...(typeof u.title === 'string' ? { title: u.title } : {}),
          goal: u.goal,
          dependsOn: u.dependsOn,
          read: u.read,
          deviations: [],
          parts: portions.map((p) => (isObject(p) ? { id: p.id, scope: p.scope } : p)),
        };
      }),
    };
  });
}

/**
 * `Walidator planu` over the planner's result: the read-free rules are the
 * planner's `Schemat wyniku` ({@link roleResultSchemaProblems}); here the brief
 * is read for its `toRelease`, and every page, section and entity of a unit's
 * `read` is looked up by a presence read of the brief's project at that
 * release (its current state when the brief has none), an entity refused by
 * the payload upgrade counting as absent, with the `packetKB` threshold of
 * every portion counted in the presence read's section bytes. A draft that does not fit the schema
 * is not read (its problems are already reported).
 */
export async function validateBriefPlan(ctx: WorkflowStartContext, result: Record<string, unknown>): Promise<WorkflowResultProblem[]> {
  const shape = checkPlanDraftShape(result.waves);
  if (!shape.waves || shape.problems.length > 0) return [];
  const spec = briefImplementationSpecFor(ctx.projectDir);
  const brief = briefOf(ctx);
  const window = await spec.readBrief(brief);
  // 2.1.118: a presence read at the brief's `to_release`; a brief with none
  // (`null`) reads the current state of its project — no release range, so
  // `from_release` alone never makes `INVALID_DIFF_RANGE`.
  const problems = await checkPlanReads(shape.waves, spec.planReads({ ...brief, toRelease: window.toRelease }));
  return problems.map((p) => ({ path: `result.${p.path}`, message: p.message }));
}

// ── Przebieg kroku ────────────────────────────────────────────────────────────

/** `implementation.gates`: `wave` is the level `grupa`, `unit` the level `krok`, `none` no gate. */
export function briefGateLevels(value: unknown): readonly WorkflowLevel[] {
  if (value === 'wave') return ['group'];
  if (value === 'unit') return ['step'];
  return [];
}

// ── Zakres commitu ────────────────────────────────────────────────────────────

/** `Temat`: the unit's title. */
export function briefImplementationSubject(file: WorkflowRunFile, stepId: string): string {
  const step = workflowStepsInOrder(file.steps).find((s) => s.id === stepId);
  return step?.title?.trim() || stepId;
}

/** The patch's `desc`: the first line of the deviation, cut to 80 characters. */
function shortDesc(description: string): string {
  const first = description.split('\n')[0]!.trim();
  return first.length > 80 ? `${first.slice(0, 77)}...` : first || 'deviation';
}

/** The deviations already filed for a unit (`deviations[]` of the step's own fields). */
function filedDeviations(step: WorkflowStep): ImplementationDeviation[] {
  const d = step.fields.deviations;
  return Array.isArray(d) ? (d as ImplementationDeviation[]) : [];
}

/**
 * `Akcja przed commitem kroku`: every deviation of the builder's result in
 * this step becomes a patch at the brief (`create-patch` in the brief's
 * project, M23 `m23fmt01`) — of the deviation's kind, its body carrying the
 * deviation's description — and the patch's path goes into the unit's
 * `deviations[]` (`projectId`, kind, path), so it stands in the unit's commit.
 * The deviations already filed are not filed again (a retry files the rest).
 * A failure leaves the rest unfiled: the step commits, the action is retried at
 * a resume (`commit-and-retry`).
 */
export async function fileBuilderDeviations(
  ctx: WorkflowStartContext,
  file: WorkflowRunFile,
  stepId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const step = workflowStepsInOrder(file.steps).find((s) => s.id === stepId);
  if (!step) return { ok: true };
  const reported = builderDeviationsOf(step.result);
  const filed = filedDeviations(step);
  if (reported.length <= filed.length) return { ok: true };
  const spec = briefImplementationSpecFor(ctx.projectDir);
  const brief = briefOf(ctx);
  const out = [...filed];
  try {
    for (const d of reported.slice(filed.length)) {
      const { path: patchPath } = await spec.createPatch(brief, {
        kind: d.kind,
        desc: shortDesc(d.description),
        body: `## What I found\n\n${d.description}\n\n## Context\n\nWorkflow run \`${file.id}\`, unit \`${step.id}\`${step.title ? ` (${step.title})` : ''}.\n`,
      });
      out.push({ projectId: brief.projectId, kind: d.kind, patchPath });
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  } finally {
    // The paths filed so far stand in the unit, also when a later one failed.
    step.fields.deviations = out;
  }
}

// ── Zamknięcie ────────────────────────────────────────────────────────────────

/** `mark-brief-implemented` on the brief in its project (M21 `mb8v7ra9`): always, retried. */
const MARK_BRIEF: WorkflowCloseAction = {
  name: MARK_BRIEF_IMPLEMENTED,
  mode: 'retried',
  when: () => true,
  run: async (ctx) => {
    try {
      await briefImplementationSpecFor(ctx.projectDir).markBriefImplemented(briefOf(ctx));
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  },
};

// ── Raport ────────────────────────────────────────────────────────────────────

/**
 * `Raport` → `decisions`: the builder's deviations the verifier accepted — the
 * `deviations` of the accepted result of every committed unit (a unit commits
 * only after its assessments let it through), in plan order, one line each:
 * `<unit>: <kind> — <description>`. The person's answers (the file's
 * `decisions[]`) are not read.
 */
export function briefImplementationReportDecisions(file: WorkflowRunFile): string[] {
  return workflowStepsInOrder(file.steps)
    .filter((s) => s.status === 'committed')
    .flatMap((s) => builderDeviationsOf(s.result).map((d) => `${s.id}: ${d.kind} — ${d.description}`));
}

// ── the declaration ───────────────────────────────────────────────────────────

export const BRIEF_IMPLEMENTATION_WORKFLOW: WorkflowDeclaration = {
  workflow: {
    name: BRIEF_IMPLEMENTATION_WORKFLOW_NAME,
    input: {
      kind: BRIEF_INPUT_KIND,
      project: 'spec',
      // 2.1.116 (L22 `nproes48`): the brief's file, relative to the spec project's briefs directory.
      file: { description: "the brief file, as a path relative to the specification project's briefs directory", pathOf: relativeArtifactPath },
    },
    commitRepository: 'code',
    runId: briefImplementationRunId,
  },
  startRefusals: START_REFUSALS,
  roles: ROLES,
  stepModel: {
    levels: ['group', 'step', 'part'],
    stepFields: ['title', 'goal', 'dependsOn', 'read', 'deviations', 'scope'],
    planRules: PLAN_VALIDATOR_RULES,
    skeletonOf: briefPlanSkeleton,
    validatePlan: (_steps, ctx, result) => validateBriefPlan(ctx, result),
  },
  stepRun: {
    checksKey: IMPLEMENTATION_CHECKS_KEY,
    stepAssessments: [{ role: 'verifier' }, { role: 'reviewer', disabledBy: IMPLEMENTATION_REVIEW_KEY }],
    wholeAssessment: null,
    maxRoundsKey: IMPLEMENTATION_MAX_ROUNDS_KEY,
    gatesKey: IMPLEMENTATION_GATES_KEY,
    gateLevels: briefGateLevels,
  },
  commitScope: {
    paths: { kind: 'whole-tree' },
    dirtyAtStart: 'refuse',
    subject: briefImplementationSubject,
    beforeStepCommit: {
      description: 'odchylenia buildera jako patche przy briefie (create-patch)',
      onFailure: 'commit-and-retry',
      run: fileBuilderDeviations,
    },
  },
  posture: [],
  waitingReasons: [],
  closing: {
    done: (file) => {
      const steps = workflowStepsInOrder(file.steps);
      return steps.length > 0 && steps.every((s) => s.status === 'committed');
    },
    actions: [MARK_BRIEF],
  },
  // 2.1.116 (`1wchm3xq`): `decisions` — the accepted deviations; `conflicts` — empty.
  report: {
    kind: 'own',
    decisions: briefImplementationReportDecisions,
    conflicts: () => [],
  },
  settingsFields: IMPLEMENTATION_SETTINGS_FIELDS,
  // M65 `kku0ujzx` (L19 `Moduł wymaga`): the workflow exists only in a project with `code-write`.
  requires: [...MODULE_REQUIREMENTS.M65!],
};
