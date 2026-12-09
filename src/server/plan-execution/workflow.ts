/**
 * 2.1.113 — M63 (Plan Execution) — `## Workflow (L22)` (`9kptocpv`) put into
 * code: the declaration of the workflow `plan-execution`, executed by the M66
 * engine and registered in its registry (`../workflows/registry.ts`).
 *
 *  - **Workflow** (`bvz0j1vx`): input — artifact kind `plan`, the current
 *    project, the plan's file named by its path relative to the plans
 *    directory (2.1.116, `PLAN_INPUT_FILE`); commits
 *    in the specification repository; the run id is the plan's file name
 *    without its extension (the engine adds `-2`, `-3` for a further run).
 *  - **Start refusals** (`exxy64z6`): `404 PLAN_NOT_FOUND`, `409 PLAN_ALREADY_APPLIED`
 *    (a new run only — a resume never gets it).
 *  - **Roles** (`2yo19q7x`): `planner` (planning), `executor` (writing),
 *    `reviewer` (whole-assessing), all in `chat` threads pinned to the input
 *    plan (`plan_path`) with `plan_mode` = `false`, instructed by the message
 *    templates of `./templates.ts`, results checked by `./results.ts`.
 *  - **Step model** (`uhnmlduz`): one level (`krok` = stage) with `title`,
 *    `goal`, `sections[]`; the stage validator.
 *  - **Step run** (`ixyl2v2i`): no checks, no step assessments, the reviewer as
 *    the whole assessment switched by `review`, rounds from `maxRounds`, no
 *    gates. 2.1.129 (M63 `kxc054ww`, `bvz0j1vx`): `review` and `maxRounds` are
 *    the settings of the template `./plan-execution.json`, chosen at start — not
 *    project settings; the module requires no capability (`cgkfbaha`).
 *  - **Commit scope** (`6pm8gnla`): subject = the stage's title, `Plan review
 *    fixes <n>` for a step of fixes after the review. 2.1.121 (M63 `6pm8gnla`,
 *    `tghf9720`): no `Ścieżki` and no `Brudny zakres przy starcie` — the
 *    engine's start commit takes the project's uncommitted plan and pages
 *    (M66 `g7e2ozoz`), and a stage commits the files it changed.
 *  - **Posture** (`vzw3zun8`), **waiting** (`fio4nsfk`), **closing**
 *    (`hx4nlv5i`), **report** (`ik7aq89c`).
 *
 * 2.1.115 — `Granice zapisu wykonawcy` (`f7y5kxam`): locally the posture
 * enforces only two of the executor's write boundaries (a write in a root of
 * the kind `releases`, a change of the input plan's `applied`); the others
 * (`.gitignore`, `config.json`, removing or moving the input plan, any write
 * in another project) are a commitment of the executor's template and nothing
 * enforces them locally; since 2.1.122 (`2yo19q7x`) the executor and the step
 * of fixes hand such a point back in `outOfScope[]` instead of doing it. 2.1.121 (`f7y5kxam`): in a Run the gate of the
 * shadow's acceptance enforces only the write in a `releases` root (M56
 * `n8q4uesw`); the others the human sees in the shadow preview grouped by
 * project and decides by accepting or rejecting. `Cel` (`l4yoyjfp`): the plan is marked applied
 * after a finish with no `outOfScope` point, not after a clean review.
 */
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { workflowStepsInOrder, type WorkflowRunFile, type WorkflowRunInput } from '../../shared/workflow-runs.js';
import { rootDirAbs } from '../roots/registry.js';
import { spliceFrontmatter } from '../services/file-serializer.js';
import type {
  WorkflowCloseAction,
  WorkflowDeclaration,
  WorkflowPostureRule,
  WorkflowRole,
  WorkflowStartContext,
  WorkflowStartRefusal,
  WorkflowWaitingReason,
} from '../workflows/declaration.js';
import { changedPaths, fileAtHead, repoRelative } from '../workflows/run-git.js';
import {
  PLAN_INPUT_FILE,
  PLAN_INPUT_KIND,
  appliedOf,
  isPlanInputKind,
  inputPlanAbs,
  inputPlanRepoPath,
  readInputPlan,
} from './input-plan.js';
import {
  EXECUTOR_RESULT_SNIPPET,
  PLANNER_RESULT_SNIPPET,
  REVIEWER_RESULT_SNIPPET,
  STAGE_VALIDATOR_RULES,
  outOfScopeEmpty,
  plannerSkeleton,
  reportDecisions,
  reportOutOfScope,
  validateExecutorResult,
  validatePlannerResult,
  validateReviewerResult,
  validateStages,
} from './results.js';
import type { WorkflowDescription } from '../workflows/description.js';
import PLAN_EXECUTION_TEMPLATE_FILE from './plan-execution.json' with { type: 'json' };
import {
  EXECUTOR_TEMPLATE,
  EXECUTOR_TEMPLATE_SNIPPET,
  PLANNER_TEMPLATE,
  PLANNER_TEMPLATE_SNIPPET,
  REVIEWER_TEMPLATE,
  REVIEWER_TEMPLATE_SNIPPET,
  renderExecutorMessage,
  renderPlannerMessage,
  renderReviewerMessage,
} from './templates.js';

export const PLAN_EXECUTION_WORKFLOW_NAME = 'plan-execution';

/**
 * 2.1.129 (M63 `bvz0j1vx`): the template `plan-execution` — the exact content of the
 * code-snippet `opis-workflow-plan-execution`, the file `./plan-execution.json` the template
 * catalog loads. The declaration reads only its `settings`.
 */
export const PLAN_EXECUTION_TEMPLATE = PLAN_EXECUTION_TEMPLATE_FILE as unknown as Omit<WorkflowDescription, 'name'>;

/** The keys of `Przebieg kroku`: the template's settings (M63 `kxc054ww`, M66 `84y3pgo2`). */
export const PLAN_EXECUTION_REVIEW_KEY = 'review';
export const PLAN_EXECUTION_MAX_ROUNDS_KEY = 'maxRounds';

/** The own refusal codes of a start (`Odmowy startu`). */
export const PLAN_NOT_FOUND = 'PLAN_NOT_FOUND';
export const PLAN_ALREADY_APPLIED = 'PLAN_ALREADY_APPLIED';

/** The own reason of `waiting` (`Powody waiting`). */
export const PLAN_CHANGED = 'plan-changed';

/** The roles, by name. */
export const PLANNER_ROLE = 'planner';
export const EXECUTOR_ROLE = 'executor';
export const REVIEWER_ROLE = 'reviewer';

/** The kind the posture recognizes the releases root by (M63 L13 `en3lclvs`). */
const RELEASES_KIND = 'releases';

/**
 * The prefix of the steps the engine adds after a whole assessment's `changes`
 * (`fix-<n>`, M66 `loop.ts` `FIX_STEP_PREFIX`) — repeated here, not imported,
 * because the engine's loop imports the registry this declaration enters.
 */
const FIX_STEP_PREFIX = 'fix-';

// ── Workflow ──────────────────────────────────────────────────────────────────

/** `Identyfikator przebiegu`: the plan's file name without its extension. */
export function planExecutionRunId(input: WorkflowRunInput): string {
  const base = path.posix.basename(input.path);
  return base.endsWith('.md') ? base.slice(0, -'.md'.length) : base;
}

// ── Zakres commitu ────────────────────────────────────────────────────────────

/** `Temat`: the stage's title; for a step of fixes after the review `Plan review fixes <n>`. */
export function planExecutionSubject(file: WorkflowRunFile, stepId: string): string {
  if (stepId.startsWith(FIX_STEP_PREFIX)) {
    const n = stepId.slice(FIX_STEP_PREFIX.length);
    return `Plan review fixes ${n}`;
  }
  const step = workflowStepsInOrder(file.steps).find((s) => s.id === stepId);
  return step?.title?.trim() || stepId;
}

// ── Odmowy startu ─────────────────────────────────────────────────────────────

const START_REFUSALS: WorkflowStartRefusal[] = [
  {
    code: PLAN_NOT_FOUND,
    status: 404,
    check: (ctx) => {
      // 2.1.129 (M66 `vhzwphy5`): a run file keeps the artifact kind key `plans`; `plan` is the declaration's.
      if (!isPlanInputKind(ctx.input.kind)) return `The input of ${PLAN_EXECUTION_WORKFLOW_NAME} is a plan, not ${JSON.stringify(ctx.input.kind)}.`;
      if (ctx.input.projectId !== ctx.projectId) {
        return `The plan ${JSON.stringify(ctx.input.path)} is not in the current project ${ctx.projectId}.`;
      }
      const abs = inputPlanAbs(ctx);
      if (!abs || !fs.existsSync(abs)) return `The plan ${JSON.stringify(ctx.input.path)} is not in the current project ${ctx.projectId}.`;
      return null;
    },
  },
  {
    code: PLAN_ALREADY_APPLIED,
    status: 409,
    check: (ctx) => {
      if (ctx.resume) return null;
      const plan = readInputPlan(ctx);
      return plan?.applied ? `The plan ${JSON.stringify(ctx.input.path)} is already applied; a new run would execute it again.` : null;
    },
  },
];

// ── Role ──────────────────────────────────────────────────────────────────────

/** `Przypięty artefakt` of every role: `plan_path` = the input plan, `plan_mode` = `false`. */
const PINNED_PLAN = { pin: 'plan_path', value: 'input', planMode: false } as const;

const ROLES: WorkflowRole[] = [
  {
    name: PLANNER_ROLE,
    kind: 'planning',
    contextType: 'chat',
    pinnedArtifact: PINNED_PLAN,
    instructions: {
      kind: 'template',
      snippet: PLANNER_TEMPLATE_SNIPPET,
      template: PLANNER_TEMPLATE,
      render: renderPlannerMessage,
      rendersInstruction: true,
    },
    roleTools: [],
    resultSchema: { snippet: PLANNER_RESULT_SNIPPET, validate: validatePlannerResult },
    verdicts: null,
  },
  {
    name: EXECUTOR_ROLE,
    kind: 'writing',
    contextType: 'chat',
    pinnedArtifact: PINNED_PLAN,
    instructions: { kind: 'template', snippet: EXECUTOR_TEMPLATE_SNIPPET, template: EXECUTOR_TEMPLATE, render: renderExecutorMessage },
    roleTools: [],
    resultSchema: { snippet: EXECUTOR_RESULT_SNIPPET, validate: validateExecutorResult },
    verdicts: null,
  },
  {
    name: REVIEWER_ROLE,
    kind: 'whole-assessing',
    contextType: 'chat',
    pinnedArtifact: PINNED_PLAN,
    instructions: { kind: 'template', snippet: REVIEWER_TEMPLATE_SNIPPET, template: REVIEWER_TEMPLATE, render: renderReviewerMessage },
    roleTools: [],
    resultSchema: { snippet: REVIEWER_RESULT_SNIPPET, validate: validateReviewerResult },
    verdicts: { approve: 'next', changes: 'round' },
  },
];

// ── Postura ───────────────────────────────────────────────────────────────────

/** The roots of the kind `releases`, repository-relative (those outside the repository left out). */
function releasesPaths(ctx: WorkflowStartContext): string[] {
  return ctx.roots
    .byKind(RELEASES_KIND)
    .map((r) => repoRelative(ctx.repoRoot, rootDirAbs(ctx.projectDir, r)))
    .filter((p): p is string => p !== null && p !== '.');
}

/**
 * The only two write boundaries enforced locally (M63 `f7y5kxam`); the rest of
 * the boundaries stay a commitment of `EXECUTOR_TEMPLATE`, with no posture rule.
 */
const POSTURE: WorkflowPostureRule[] = [
  {
    description: 'Zmiana w korzeniu rodzaju `releases` po dowolnej roli daje `unclear-state`.',
    kind: 'condition',
    check: async (ctx) => {
      const paths = releasesPaths(ctx);
      if (paths.length === 0) return null;
      const r = await changedPaths(ctx.repoRoot, paths);
      if (r.status === 'clean') return null;
      if (r.status === 'error') return `The releases root could not be read: ${r.message}.`;
      return `The releases root changed: ${r.paths.join(', ')}.`;
    },
  },
  {
    description: 'Zmiana `applied` planu wejścia po dowolnej roli daje `unclear-state`.',
    kind: 'condition',
    check: async (ctx) => {
      const abs = inputPlanAbs(ctx);
      const rel = inputPlanRepoPath(ctx);
      if (!abs || !rel) return null;
      const atHead = await fileAtHead(ctx.repoRoot, rel);
      if (atHead === null) return null;
      let now: string;
      try {
        now = fs.readFileSync(abs, 'utf-8');
      } catch {
        return null;
      }
      const before = appliedOf(atHead);
      const after = appliedOf(now);
      return before === after ? null : `The applied flag of the input plan ${ctx.input.path} changed from ${before} to ${after}.`;
    },
  },
];

// ── Powody waiting ────────────────────────────────────────────────────────────

const WAITING_REASONS: WorkflowWaitingReason[] = [
  {
    reason: PLAN_CHANGED,
    question: 'Sekcje etapu zniknęły z planu; podzielić resztę od nowa?',
    effect: 'Planer dzieli od nowa sekcje etapów, które nie są `committed`, z odpowiedzią jako instrukcją.',
    answerEffect: 'replan',
    holdsBeforeStep: (ctx, _file, step) => {
      const wanted = Array.isArray(step.fields.sections) ? step.fields.sections.filter((a): a is string => typeof a === 'string') : [];
      if (wanted.length === 0) return false;
      const plan = readInputPlan(ctx);
      const present = new Set(plan?.sections.map((s) => s.anchor) ?? []);
      return wanted.some((a) => !present.has(a));
    },
  },
];

// ── Zamknięcie ────────────────────────────────────────────────────────────────

/**
 * `mark-plan-applied` on the input plan, by the loop, once the run is done with
 * every stage's `outOfScope` empty (not on the review's verdict alone: a run with
 * `review: false` gets it too, a run with points out of scope does
 * not, whatever the review said). The header's `applied`
 * goes to `true`, nothing else of the file changes (no new version, like the
 * operation). A plan already applied is left as it is.
 */
export async function markInputPlanApplied(ctx: WorkflowStartContext): Promise<{ ok: true } | { ok: false; message: string }> {
  const abs = inputPlanAbs(ctx);
  if (!abs) return { ok: false, message: `the input plan ${JSON.stringify(ctx.input.path)} has no path in the plans root` };
  let raw: string;
  try {
    raw = fs.readFileSync(abs, 'utf-8');
  } catch {
    return { ok: false, message: `the input plan ${ctx.input.path} is not in the plans root` };
  }
  if (appliedOf(raw)) return { ok: true };
  const data = { ...(matter(raw).data as Record<string, unknown>), applied: true };
  fs.writeFileSync(abs, spliceFrontmatter(raw, data), 'utf-8');
  return { ok: true };
}

const MARK_PLAN_APPLIED: WorkflowCloseAction = {
  name: 'mark-plan-applied',
  mode: 'once',
  when: (file) => outOfScopeEmpty(file.steps),
  run: (ctx) => markInputPlanApplied(ctx),
};

// ── the declaration ───────────────────────────────────────────────────────────

export const PLAN_EXECUTION_WORKFLOW: WorkflowDeclaration = {
  workflow: {
    name: PLAN_EXECUTION_WORKFLOW_NAME,
    input: { kind: PLAN_INPUT_KIND, project: 'current', file: PLAN_INPUT_FILE },
    commitRepository: 'spec',
    runId: planExecutionRunId,
  },
  startRefusals: START_REFUSALS,
  roles: ROLES,
  stepModel: {
    levels: ['step'],
    stepFields: ['title', 'goal', 'sections'],
    planRules: [...STAGE_VALIDATOR_RULES],
    skeletonOf: plannerSkeleton,
    validatePlan: (steps, ctx, result) => validateStages(steps, ctx, result),
  },
  stepRun: {
    checksKey: null,
    stepAssessments: [],
    wholeAssessment: { role: REVIEWER_ROLE, disabledBy: PLAN_EXECUTION_REVIEW_KEY },
    maxRoundsKey: PLAN_EXECUTION_MAX_ROUNDS_KEY,
    gatesKey: null,
  },
  commitScope: {
    subject: planExecutionSubject,
    beforeStepCommit: null,
  },
  posture: POSTURE,
  waitingReasons: WAITING_REASONS,
  closing: {
    // `done`: after the reviewer's `approve` (the engine reaches closing only then) or, with
    // `review: false`, after the last stage — every step is committed either way.
    done: (file) => {
      const steps = workflowStepsInOrder(file.steps);
      return steps.length > 0 && steps.every((s) => s.status === 'committed');
    },
    actions: [MARK_PLAN_APPLIED],
  },
  // `Raport` (M63 `ik7aq89c`, 2.1.116): the executors' `decisions[]` of every stage go to `decisions`,
  // their `outOfScope[]` to `conflicts`; the person's answers go to neither.
  report: {
    kind: 'own',
    decisions: (file) => reportDecisions(file.steps),
    conflicts: (file) => reportOutOfScope(file.steps),
  },
  // 2.1.129 (M63 `kxc054ww`): no project settings — the settings are the template's.
  settingsFields: [],
  runSettings: PLAN_EXECUTION_TEMPLATE.settings ?? {},
  // 2.1.129 (M63 `cgkfbaha`): the module requires no capability.
};
