/**
 * 2.1.115 — M65 (Brief Implementation) — `## Workflow (L22)` (`kr027fcn`) put
 * into code: the declaration of the workflow `brief-implementation`, executed
 * by the M66 engine and registered in its registry (`../workflows/registry.ts`).
 * The loop, the run file, the step commit, the waiting, the report, the lock
 * and the role sub-threads are the engine's; the module brings only what the
 * engine has not: the brief's model, the unit's fields, the plan validator and
 * the roles that file patches and mark the brief (M65 `5zaq4wxl`).
 *
 * 2.1.121 (release delta 2.1.120 → 2.1.121):
 *  - **Workflow** (`zz8f1kjj`): input — a brief (`brief`) of the run's own
 *    project, its file a path in that project's `briefs` root; commits in the
 *    code repository (`kod`); the run id is the brief's file name without its
 *    extension (the engine adds `-2`, `-3` only with `--new`).
 *  - **Start refusals** (`cu4ywshv`): none of its own.
 *  - **Roles** (`y25ecgwj`): `planner` (planning), `builder` (writing, with
 *    `get_run_diff`), `verifier` and `reviewer` (step-assessing) and `auditor`
 *    (whole-assessing, `complete` → dalej, `incomplete` → dalej), with no
 *    pinned artifact — 2.1.122: the reading nodes (planner, verifier,
 *    reviewer) in `code_reader` threads, builder and auditor in
 *    `brief_implementation` threads — instructed by the
 *    first message (`./role-instructions.ts`; 2.1.122: the host skill
 *    `brief-implementation` is gone), results checked by
 *    `./role-results.ts`. The role tools' mount is `implementation-tools`'
 *    (M65 `1zgve19j`): the builder files deviations with `create_patch`, the
 *    auditor marks the brief with `mark_brief_implemented`.
 *  - **Step model** (`yh3s05bw`): `grupa` (wave) → `krok` (unit) → `część`
 *    (portion); a unit's `read` names a declared specification project and
 *    one of its releases; the plan validator of `./plan-validator.ts`.
 *  - **Step run** (`q3lmevyu`): checks `implementation.checks`, step
 *    assessments `verifier` and `reviewer` (off with `implementation.review:
 *    false`), whole assessment `auditor`, rounds `implementation.maxRounds`,
 *    gates `implementation.gates` (`wave` → `grupa`, `unit` → `krok`, `none`).
 *  - **Commit scope** (`r6r3dhno`): subject = the unit's title; no action
 *    before a step commit — a patch the builder filed enters the commit of its
 *    step because the step changed its file. `Ścieżki` and `Brudny zakres przy
 *    starcie` are gone (the engine computes what a run commits).
 *  - **Waiting** (`6kzde6pu`): `brief-empty` and `spec-unreadable`, raised by
 *    the planner with a role question before it hands over a plan.
 *  - **Closing** (`8z4hrk73`): done after the auditor's whole assessment; the
 *    brief's flag the auditor set enters the close commit; no closing action.
 *  - **Report** (`1wchm3xq`): `decisions` — the patches the builder filed in
 *    the units the verifier accepted, and the auditor's verdict; `conflicts` —
 *    at `incomplete`, what the auditor found missing. A person's answers go to
 *    neither.
 */
import path from 'node:path';
import { BRIEF_IMPLEMENTATION_CONTEXT_TYPE, type ImplementationRole } from '../../shared/implementations.js';
import { workflowStepsInOrder, type WorkflowRunFile, type WorkflowRunInput } from '../../shared/workflow-runs.js';
import { MODULE_REQUIREMENTS } from '../project-types/module-requirements.js';
import type {
  WorkflowDeclaration,
  WorkflowLevel,
  WorkflowResultProblem,
  WorkflowRole,
  WorkflowStartContext,
  WorkflowStartRefusal,
  WorkflowWaitingReason,
} from '../workflows/declaration.js';
import { relativeArtifactPath } from '../workflows/declaration.js';
import { briefImplementationSpecFor, type BriefContent, type BriefRef } from './brief-spec.js';
import { IMPLEMENTATION_SETTINGS_FIELDS } from './implementation-settings-fields.js';
import { PLAN_VALIDATOR_RULES, checkPlanDraftShape, checkPlanReads } from './plan-validator.js';
import { ROLE_INSTRUCTIONS, roleInstructionSnippet } from './role-instructions.js';
import { ROLE_RESULT_SNIPPETS, auditorVerdictOf, builderDeviationsOf, roleResultSchemaProblems } from './role-results.js';

export const BRIEF_IMPLEMENTATION_WORKFLOW_NAME = 'brief-implementation';

/** `Wejście`: the artifact kind of the input. */
export const BRIEF_INPUT_KIND = 'brief';

/** The keys of `Przebieg kroku` — the module's L17 section (`8chskqxk`). */
export const IMPLEMENTATION_CHECKS_KEY = 'implementation.checks';
export const IMPLEMENTATION_REVIEW_KEY = 'implementation.review';
export const IMPLEMENTATION_MAX_ROUNDS_KEY = 'implementation.maxRounds';
export const IMPLEMENTATION_GATES_KEY = 'implementation.gates';

/** 2.1.121 (M65 `y25ecgwj`): the role assessing the whole run. */
export const AUDITOR_ROLE = 'auditor';

/** 2.1.121 (M65 `6kzde6pu`): the workflow's own reasons of `waiting`. */
export const BRIEF_EMPTY = 'brief-empty';
export const SPEC_UNREADABLE = 'spec-unreadable';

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

/** The brief a run implements: the input's project (the run's own) and path. */
export function briefOf(ctx: Pick<WorkflowStartContext, 'input'>): BriefRef {
  return { projectId: ctx.input.projectId, path: ctx.input.path };
}

/**
 * 2.1.122 (M65 `1zgve19j`) — `Wejście.read`: the input brief as `get_run_input`
 * hands it to the planner and the auditor (body, origin, implemented), read
 * through the project's port; it refuses as `get-brief` does.
 */
export async function readBriefInput(ctx: Pick<WorkflowStartContext, 'projectDir' | 'input'>): Promise<BriefContent> {
  return briefImplementationSpecFor(ctx.projectDir).readBrief(briefOf(ctx));
}

// ── Odmowy startu ─────────────────────────────────────────────────────────────

/** M65 `cu4ywshv`: the workflow has no start refusal of its own. */
const START_REFUSALS: WorkflowStartRefusal[] = [];

// ── Role ──────────────────────────────────────────────────────────────────────

/**
 * 2.1.122 (M65 `1zgve19j`, M62): the context type a node runs in. A node that only reads (planner,
 * verifier, reviewer) is a `code_reader` thread — code-tools and, with its step pin, workflow-tools,
 * but no `implementation-tools`. A node that writes is a `brief_implementation` thread with the whole
 * set: the builder, and — until the node graph (u4) moves the brief's flag to a `finalize` node — the
 * auditor, whose `mark_brief_implemented` lives on that server, so until u4 it also holds the
 * code-write tools and `create_patch`, which its instructions forbid it to use. The auditor is
 * not yet a `code_reader` node, against M65 `1zgve19j` and M62: the brief's flag is declared as
 * `implementation-tools.mark_brief_implemented` (M21 catalog rendering) and has no other mount
 * until u4. This gap is a `missing` deviation in the `deviations` of u3's builder result; the
 * node graph of u4 closes it by moving the flag to `finalize`.
 */
export const CODE_READER_CONTEXT_TYPE = 'code_reader';

function roleRow(
  name: ImplementationRole,
  kind: WorkflowRole['kind'],
  contextType: string,
  roleTools: readonly string[],
  verdicts: WorkflowRole['verdicts'],
): WorkflowRole {
  return {
    name,
    kind,
    contextType,
    pinnedArtifact: null,
    // 2.1.122 (M65 `rcs4dsha`; M37): the host skill `brief-implementation` is gone and the rules
    // block is one body for every node, so the first message carries what the role does.
    instructions: { kind: 'template', snippet: roleInstructionSnippet(name), template: ROLE_INSTRUCTIONS[name] },
    roleTools,
    resultSchema: { snippet: ROLE_RESULT_SNIPPETS[name], validate: (result) => roleResultSchemaProblems(name, result) },
    verdicts,
  };
}

const ROLES: WorkflowRole[] = [
  // 2.1.122 (M65 `1zgve19j`): the input brief is read with the engine's `get_run_input`
  // (`Wejście.read` below), now that `get_brief` left `implementation-tools`.
  roleRow('planner', 'planning', CODE_READER_CONTEXT_TYPE, ['get_run_input', 'get_run_overview'], null),
  roleRow('builder', 'writing', BRIEF_IMPLEMENTATION_CONTEXT_TYPE, ['get_run_diff'], null),
  roleRow('verifier', 'step-assessing', CODE_READER_CONTEXT_TYPE, [], { covered: 'next', gaps: 'round' }),
  roleRow('reviewer', 'step-assessing', CODE_READER_CONTEXT_TYPE, [], { approve: 'next', changes: 'round' }),
  // 2.1.121 (M65 `y25ecgwj`): both verdicts lead on — `incomplete` leaves the brief pending.
  roleRow('auditor', 'whole-assessing', BRIEF_IMPLEMENTATION_CONTEXT_TYPE, ['get_run_input'], { complete: 'next', incomplete: 'next' }),
];

// ── Model kroków ──────────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The skeleton the planner's `{ waves[] }` carries, as the engine's raw step
 * nodes: a wave is a group (`id`, `title`), a unit a step (`id`, `title` and
 * the fields `goal`, `dependsOn[]`, `read[]`), a portion a part (`id`, `scope`).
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
          parts: portions.map((p) => (isObject(p) ? { id: p.id, scope: p.scope } : p)),
        };
      }),
    };
  });
}

/**
 * `Walidator planu` over the planner's result: the read-free rules are the
 * planner's `Schemat wyniku` ({@link roleResultSchemaProblems}); here every
 * entry of a unit's `read` is checked against the declared specification
 * project and the release it names (2.1.121): the release exists, and every
 * page, section and entity it names exists there (a presence read, an entity
 * refused by the payload upgrade counting as absent), with the `packetKB`
 * threshold of every portion counted in the presence read's section bytes. A
 * draft that does not fit the schema is not read (its problems are already
 * reported).
 */
export async function validateBriefPlan(ctx: WorkflowStartContext, result: Record<string, unknown>): Promise<WorkflowResultProblem[]> {
  const shape = checkPlanDraftShape(result.waves);
  if (!shape.waves || shape.problems.length > 0) return [];
  const spec = briefImplementationSpecFor(ctx.projectDir);
  const problems = await checkPlanReads(shape.waves, spec.planReads());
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

// ── Powody waiting ────────────────────────────────────────────────────────────

/**
 * 2.1.121 (M65 `6kzde6pu`): both reasons are raised by the planner with a role
 * question (starting with the reason's name and a colon), before it hands over
 * a plan, so no unit starts. The answer goes back to the planner together with
 * its question: the planning starts again, or the person ends the run without
 * units (`c4s stop-workflow`).
 */
const WAITING_REASONS: WorkflowWaitingReason[] = [
  {
    reason: BRIEF_EMPTY,
    question: 'Brief jest pusty — uzupełnij go albo zakończ',
    effect: 'zakończenie przebiegu bez unitów, z briefem w stanie „oczekuje”, albo wznowienie planowania od nowa',
    raisedByRole: true,
  },
  {
    reason: SPEC_UNREADABLE,
    question: 'Brief wskazuje release, którego nie ma, albo specyfikację, która nie jest gotowa — pytanie nazywa specyfikację, release i jej status',
    effect: 'zakończenie przebiegu bez unitów albo wznowienie planowania od nowa',
    raisedByRole: true,
  },
];

// ── Raport ────────────────────────────────────────────────────────────────────

/**
 * `Raport` → `decisions` (M65 `1wchm3xq`, 2.1.121): the patches the builder
 * filed in the units the verifier accepted — the `deviations` of the accepted
 * result of every committed unit (a unit commits only after its assessments
 * let it through), in plan order, one line each:
 * `<unit>: <kind> — <description> (patch <path> at <spec>@<release>)`, or
 * `(not filed)` when filing failed — and then the auditor's verdict. The
 * person's answers (the file's `decisions[]`) are not read.
 */
export function briefImplementationReportDecisions(file: WorkflowRunFile): string[] {
  const patches = workflowStepsInOrder(file.steps)
    .filter((s) => s.status === 'committed')
    .flatMap((s) =>
      builderDeviationsOf(s.result).map((d) => {
        const where = d.specProject && d.release ? ` at ${d.specProject}@${d.release}` : '';
        return `${s.id}: ${d.kind} — ${d.description} (${d.patchPath ? `patch ${d.patchPath}${where}` : `not filed${where}`})`;
      }),
    );
  const audit = auditorVerdictOf(file.wholeResult);
  return audit ? [...patches, `${AUDITOR_ROLE}: ${audit.verdict}`] : patches;
}

/**
 * `Raport` → `conflicts` (M65 `1wchm3xq`, 2.1.121): at the auditor's
 * `incomplete`, what it found missing (its `findings[]`), because the brief
 * stays pending and the report says why; empty otherwise.
 */
export function briefImplementationReportConflicts(file: WorkflowRunFile): string[] {
  const audit = auditorVerdictOf(file.wholeResult);
  if (!audit || audit.verdict !== 'incomplete') return [];
  const lines = audit.findings.map((f) => (f.file ? `${f.file}${f.line > 0 ? `:${f.line}` : ''}: ${f.text}` : f.text));
  return lines.length > 0 ? lines : [`${AUDITOR_ROLE}: the brief is not realised in full`];
}

// ── the declaration ───────────────────────────────────────────────────────────

export const BRIEF_IMPLEMENTATION_WORKFLOW: WorkflowDeclaration = {
  workflow: {
    name: BRIEF_IMPLEMENTATION_WORKFLOW_NAME,
    // 2.1.121 (M65 `zz8f1kjj`): the brief of the run's own project, in its `briefs` root.
    input: {
      kind: BRIEF_INPUT_KIND,
      project: 'current',
      file: { description: "the brief file, as a path relative to this project's briefs directory", pathOf: relativeArtifactPath },
      // 2.1.122 (M65 `1zgve19j`): what `get_run_input` answers — the brief read in the run's own project.
      read: readBriefInput,
    },
    commitRepository: 'code',
    runId: briefImplementationRunId,
  },
  startRefusals: START_REFUSALS,
  roles: ROLES,
  stepModel: {
    levels: ['group', 'step', 'part'],
    stepFields: ['title', 'goal', 'dependsOn', 'read', 'scope'],
    planRules: PLAN_VALIDATOR_RULES,
    skeletonOf: briefPlanSkeleton,
    validatePlan: (_steps, ctx, result) => validateBriefPlan(ctx, result),
  },
  stepRun: {
    checksKey: IMPLEMENTATION_CHECKS_KEY,
    stepAssessments: [{ role: 'verifier' }, { role: 'reviewer', disabledBy: IMPLEMENTATION_REVIEW_KEY }],
    wholeAssessment: { role: AUDITOR_ROLE },
    maxRoundsKey: IMPLEMENTATION_MAX_ROUNDS_KEY,
    gatesKey: IMPLEMENTATION_GATES_KEY,
    gateLevels: briefGateLevels,
  },
  // 2.1.121 (M65 `r6r3dhno`): no action before a step commit.
  commitScope: {
    subject: briefImplementationSubject,
    beforeStepCommit: null,
  },
  posture: [],
  waitingReasons: WAITING_REASONS,
  closing: {
    // `done`: after the auditor's whole assessment (the engine reaches closing only then).
    done: (file) => {
      const steps = workflowStepsInOrder(file.steps);
      return steps.length > 0 && steps.every((s) => s.status === 'committed');
    },
    actions: [],
  },
  report: {
    kind: 'own',
    decisions: briefImplementationReportDecisions,
    conflicts: briefImplementationReportConflicts,
  },
  settingsFields: IMPLEMENTATION_SETTINGS_FIELDS,
  // M65 `kku0ujzx` (L19 `Moduł wymaga`): the workflow exists only in a project with `code-write`.
  requires: [...MODULE_REQUIREMENTS.M65!],
};
