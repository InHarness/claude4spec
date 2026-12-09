/**
 * 2.1.113 — M66 (Workflow Runs) — the declaration of one workflow as the
 * engine reads it: the slice schema of L22 (`nproes48`) put into code. A
 * workflow module fills its `## Workflow (L22)` section with every field below,
 * in this order, and adds one entry to the engine's registry
 * (`./registry.ts`, M66 `j50xaclv`). The declaration is the ONLY place the
 * engine learns anything about a workflow (L22 `9prt2t68`, M66 `3azq033q`):
 * no role, template, result schema or step rule lives in the engine.
 *
 * The Polish field labels of L22 are kept in the comments; the values are
 * English identifiers:
 *  - `Repozytorium commitów`: `specyfikacja` → `spec`, `kod` → `code`;
 *  - `Rodzaj` of a role: `planująca` → `planning`, `pisząca` → `writing`,
 *    `oceniająca kroku` → `step-assessing`, `oceniająca całości` → `whole-assessing`;
 *  - verdict transitions: `dalej` → `next`, `runda` → `round`;
 *  - `Poziomy`: `grupa` → `group`, `krok` → `step`, `część` → `part`;
 *  - `Brudny zakres przy starcie`: `odmowa` → `refuse`, `commit bazowy` → `base-commit`
 *    (2.1.121: optional and read by no part of the engine — every new start makes
 *    the start commit of the whole project, M66 `g7e2ozoz`);
 *  - akcja przed commitem kroku, skutek porażki: `krok się zatwierdza, akcja
 *    ponawiana przy wznowieniu` → `commit-and-retry`, `waiting: unclear-state` → `unclear-state`;
 *  - akcje zamknięcia: `ponawiana` → `retried`, `jednorazowa` → `once`.
 */
import type { RegistryRoot, RootRegistry } from '../roots/registry.js';
import type { WorkflowGroup, WorkflowRunFile, WorkflowRunInput, WorkflowStep, WorkflowStepNode } from '../../shared/workflow-runs.js';
import type { WorkflowDescription, WorkflowSettingDeclaration } from './description.js';

/**
 * 2.1.129 — a key the run's `settings` may carry outside the template's `settings`, with the
 * value a run whose `settings` lack it takes. Structural on purpose: the engine imports no
 * settings-module type (M66 no longer requires M26).
 */
export interface WorkflowSettingsField {
  readonly key: string;
  readonly default?: unknown;
}

/**
 * `Repozytorium commitów`. 2.1.115 (M66 `vhzwphy5`, `g7e2ozoz`): with `code`
 * (`kod`) the run belongs to the Codebase project it starts in — its run file
 * lies in that project's `workflow-runs` root, its workflow thread and role
 * sub-threads in that project's database, and the loop lock and every commit
 * of the run concern the code repository, never the repository of the input's
 * project. An input from another project carries that project's id in
 * `input.projectId`.
 */
export type WorkflowCommitRepository = 'spec' | 'code';

/** `Rodzaj` of a role. */
export const WORKFLOW_ROLE_KINDS = ['planning', 'writing', 'step-assessing', 'whole-assessing'] as const;
export type WorkflowRoleKind = (typeof WORKFLOW_ROLE_KINDS)[number];

/** `Poziomy` — a subset of `grupa → krok → część` in which `krok` is mandatory. */
export const WORKFLOW_LEVELS = ['group', 'step', 'part'] as const;
export type WorkflowLevel = (typeof WORKFLOW_LEVELS)[number];

/** `Werdykty → przejście` of an assessing role. */
export type WorkflowVerdictTransition = 'next' | 'round';

/** What the engine knows when it asks a declaration's function something. */
export interface WorkflowStartContext {
  projectId: string;
  /** Absolute project directory. */
  projectDir: string;
  /** The project's root registry. */
  roots: Pick<RootRegistry, 'byKind' | 'list'>;
  /** Absolute root of the commit repository. */
  repoRoot: string;
  input: WorkflowRunInput;
  /**
   * 2.1.116 (M66 `0funew1v`): the absolute directory of the Remote Run records
   * of the workspace (M31 `t97gncju`, `homeRunsDir`), taken from the description
   * of the home directory; absent or `null` without a home. It lies outside the
   * commit scope and outside the cleanliness check of every workflow, also with
   * `całe drzewo bez ignorowanych`.
   */
  remoteRunRecordsDir?: string | null;
  /**
   * Set only while the planning role re-divides a run after an answer to a
   * reason whose effect is {@link WorkflowWaitingReason.answerEffect} `replan`:
   * the steps already `committed`, which the new division keeps as they are.
   * Absent — the first division of the run.
   */
  replan?: { committed: readonly WorkflowStep[] };
}

/** `Workflow` — name, input, commit repository and the run id rule. */
export interface WorkflowIdentity {
  /** `Nazwa`: kebab-case, unique in the engine's registry. */
  name: string;
  /**
   * `Wejście`: the artifact kind, the project of the artifact and the file of
   * the artifact. The project may be another one than the run's (e.g. a brief
   * of a spec project for a run in a Codebase project); a run's input names it
   * in `projectId`. `project: 'current'` is the project the run starts in; any
   * other value names an artifact of another project, which the order names.
   * 2.1.116 (L22 `nproes48`): `file` is the artifact's file — without it, a
   * relative POSIX markdown path ({@link relativeArtifactPath}).
   * 2.1.122 (M65 `1zgve19j`): `read` is how a role reads the run's input
   * (`workflow-tools · get_run_input`); without it the input has no content
   * the engine can hand a role.
   */
  input: { kind: string; project: string; file?: WorkflowInputFile; read?: WorkflowInputRead };
  /** `Repozytorium commitów`. */
  commitRepository: WorkflowCommitRepository;
  /**
   * `Identyfikator przebiegu`: the run id derived from the input, unique in the
   * runs root. Whether a run with the derived id is resumed or refused is the
   * start's decision, not this function's.
   */
  runId(input: WorkflowRunInput): string;
}

/**
 * 2.1.122 (M65 `1zgve19j`) — the read of a run's input artifact: what
 * `get_run_input` answers. The engine knows no artifact's content, so the
 * declaration reads it; a refusal is thrown as a `DomainError`.
 */
export type WorkflowInputRead = (ctx: Pick<WorkflowStartContext, 'projectId' | 'projectDir' | 'input'>) => Promise<unknown> | unknown;

/**
 * 2.1.116 (L22 `nproes48`, M66 `zayvd1h0`) — `Wejście` → the file of the
 * artifact: what the file is and how the artifact the person names becomes the
 * file's path. Read by the input resolution (`./input-resolution.ts`).
 */
export interface WorkflowInputFile {
  /** The file in one sentence, e.g. the plan's file relative to the plans directory. */
  description: string;
  /** The file's path for the artifact as given; `null` when the artifact cannot name such a file. */
  pathOf(artifact: string): string | null;
}

/**
 * The default rule of an artifact's file: a non-empty relative POSIX path of a
 * markdown file, without `..` or empty segments (a leading `./` is dropped);
 * `null` otherwise.
 */
export function relativeArtifactPath(artifact: string): string | null {
  if (typeof artifact !== 'string') return null;
  const p = artifact.startsWith('./') ? artifact.slice(2) : artifact;
  if (p.length === 0 || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\')) return null;
  if (p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return null;
  return p.endsWith('.md') ? p : null;
}

/** One own refusal of a start (`Odmowy startu`): a code, its HTTP status and its condition. */
export interface WorkflowStartRefusal {
  code: string;
  status: number;
  /** `null` when the start may go on; otherwise the refusal's message. */
  check(ctx: WorkflowStartContext & { resume: boolean }): Promise<string | null> | string | null;
}

/**
 * What a role's message template is filled from: the run, the step the thread
 * works on (`null` for the planning role and a whole assessment), the part,
 * and the person's answer handed to this thread (`null` when there is none).
 */
export interface WorkflowRoleMessageContext {
  ctx: WorkflowStartContext;
  file: WorkflowRunFile;
  step: WorkflowStep | null;
  partId?: string;
  instruction: string | null;
}

/** `Źródło instrukcji` of a role. */
export type WorkflowInstructionSource =
  | {
      kind: 'template';
      snippet: string;
      template: string;
      /**
       * Fills the template for one thread; absent — the template goes as it is.
       * The workflow names its own variables: the engine knows none of them.
       */
      render?(message: WorkflowRoleMessageContext): string;
      /**
       * `true` when {@link render} puts the person's answer into the message
       * itself; the engine then does not append it again.
       */
      rendersInstruction?: boolean;
    }
  | { kind: 'skill'; slug: string; mode: string };

/**
 * `Przypięty artefakt` of a role: the artifact pin of the `Wątek` column of
 * its `Typ kontekstu` value, filled at founding. The engine knows one pin
 * today — `plan_path` = the run's input plan (the input must be of kind
 * `plan`), with the thread's `plan_mode` set at founding.
 */
export interface WorkflowPinnedArtifact {
  pin: 'plan_path';
  /** What the pin carries: the run's input. */
  value: 'input';
  /** `plan_mode` of the founded thread. */
  planMode: boolean;
}

/** A problem of a role's result, returned to the role in the same turn. */
export interface WorkflowResultProblem {
  path: string;
  message: string;
}

/** One row of `Role`. */
export interface WorkflowRole {
  /** `Rola`. */
  name: string;
  /** `Rodzaj`. */
  kind: WorkflowRoleKind;
  /** `Typ kontekstu`: a value of the L15 registry. */
  contextType: string;
  /** `Przypięty artefakt`: the pin from the `Wątek` column of that value, or `null` for `—`. */
  pinnedArtifact: WorkflowPinnedArtifact | null;
  /** `Źródło instrukcji`. */
  instructions: WorkflowInstructionSource;
  /** `Narzędzia roli`: engine-server tools beyond the role kind's set; `[]` for `—`. */
  roleTools: readonly string[];
  /** `Schemat wyniku`: the code-snippet slug and its check — `[]` when the result fits. */
  resultSchema: { snippet: string; validate(result: unknown): WorkflowResultProblem[] };
  /** `Werdykty → przejście`: for assessing roles each verdict → `next` | `round`; `null` for the others. */
  verdicts: Readonly<Record<string, WorkflowVerdictTransition>> | null;
}

/** `Model kroków`. */
export interface WorkflowStepModel {
  /** `Poziomy`. */
  levels: readonly WorkflowLevel[];
  /** `Pola kroku`: the workflow's own fields (never the engine's envelope). */
  stepFields: readonly string[];
  /** `Walidator planu`: one sentence per rule; the check returns the broken rules' messages. */
  planRules: readonly string[];
  /**
   * The skeleton the planning role's result carries, as raw step nodes the
   * engine adds its envelope to. Absent — the result's own `steps`.
   */
  skeletonOf?(result: Record<string, unknown>): unknown;
  /**
   * `result` is the planning role's whole result (fields beyond the skeleton included).
   * 2.1.115 — may answer asynchronously: a validator that checks the plan
   * against another project (M65: the `read` of every unit against the brief's
   * specification project) reads it here.
   */
  validatePlan(
    steps: WorkflowStepNode[],
    ctx: WorkflowStartContext,
    result: Record<string, unknown>,
  ): WorkflowResultProblem[] | Promise<WorkflowResultProblem[]>;
}

/** A role reference with the L17 key that switches it off. */
export interface WorkflowAssessmentRef {
  role: string;
  /** The boolean L17 key that switches the assessment: `false` turns it off. */
  disabledBy?: string;
}

/** `Przebieg kroku` — every key is an L17 key the workflow's own L17 section declares. */
export interface WorkflowStepRun {
  /** `Checki`: `null` for `brak`, otherwise the settings key with the list of commands. */
  checksKey: string | null;
  /** `Oceny kroku`: ordered `oceniająca kroku` roles; `[]` for `brak`. */
  stepAssessments: readonly WorkflowAssessmentRef[];
  /** `Ocena całości`: the `oceniająca całości` role, or `null` for `brak`. */
  wholeAssessment: WorkflowAssessmentRef | null;
  /** `Rundy poprawek`: the settings key of the limit. */
  maxRoundsKey: string;
  /** `Bramki`: `null` for `brak`, otherwise the settings key with the levels. */
  gatesKey: string | null;
  /**
   * 2.1.115 — the levels a value of the `Bramki` key names, when the key's
   * values are the workflow's own words (M65: `wave` → `grupa`, `unit` →
   * `krok`, `none` → no gate). Absent — the value names the levels itself
   * (`grupa`, `krok`, a list or a comma-separated string of them).
   */
  gateLevels?(value: unknown): readonly WorkflowLevel[];
  /**
   * 2.1.122 (M66 `qkwk4tui`, the `question` of a `wait` node with `gate: true`): the question of
   * the gate after `step` — after its group `group` when the gate stands at the level `grupa`,
   * `null` at the level `krok`. The engine adds the two answers the gate takes (`approve`,
   * `reject`). Absent — the engine's own question.
   */
  gateQuestion?(file: WorkflowRunFile, step: WorkflowStep, group: WorkflowGroup | null): string;
  /**
   * 2.1.122 (M65 `zz8f1kjj`, a `commit` node after the whole assessment): when present, the
   * whole assessment whose verdict led on (`dalej`) ends with its own commit — the run file with
   * the accepted result and the files changed in its turn — under this subject, trailer
   * `C4s-Step: review` ({@link import('../../shared/workflow-runs.js').STEP_WHOLE}). Absent — the
   * whole assessment's turn enters the close commit.
   */
  wholeAssessmentCommit?: { subject(file: WorkflowRunFile): string };
  /**
   * 2.1.122 (M65 `zz8f1kjj`, the port `empty` of a step's `commit` node leading on): when
   * `true`, a step whose turn changed no file passes on without a commit of its own and without
   * `waiting` — it is `committed` with `committedEmpty` in the run file, and the gate after it
   * (if any) still stands. Absent or `false` — such a step goes back to its writing role and the
   * run waits with `unclear-state` (or `max-rounds`).
   */
  emptyStepPassesOn?: boolean;
}

/** `Ścieżki` of `Zakres commitu`. */
export type WorkflowCommitPaths =
  | {
      kind: 'roots';
      /** The label from the workflow module's L13 section. */
      label: string;
      /** The `Root iteration` form: the roots of the set, picked from the registry by kind or flag. */
      select(roots: Pick<RootRegistry, 'byKind' | 'list'>): RegistryRoot[];
    }
  | { kind: 'whole-tree' };

/** `Zakres commitu`. */
export interface WorkflowCommitScope {
  /**
   * `Ścieżki`. 2.1.121 (M66 `0funew1v`, `g7e2ozoz`): optional — what a run
   * commits is the engine's to compute (the start commit of the whole project,
   * then the files changed in each turn), never the declaration's. Absent — the
   * whole tree; present, it narrows only the reading of `get_run_diff`.
   */
  paths?: WorkflowCommitPaths;
  /**
   * `Brudny zakres przy starcie`. 2.1.121: optional and unread — the start
   * checks no cleanliness and refuses for no uncommitted change (M66 `1rjdg8u6`).
   */
  dirtyAtStart?: 'refuse' | 'base-commit';
  /** `Temat`: what the first line of a step commit is made of. */
  subject(file: WorkflowRunFile, stepId: string): string;
  /** `Akcja przed commitem kroku`: `null` for `brak`. */
  beforeStepCommit: {
    description: string;
    onFailure: 'commit-and-retry' | 'unclear-state';
    run(ctx: WorkflowStartContext, file: WorkflowRunFile, stepId: string): Promise<{ ok: true } | { ok: false; message: string }>;
  } | null;
}

/** One condition or exception of `Postura`, in one sentence, with its check. */
export interface WorkflowPostureRule {
  description: string;
  kind: 'condition' | 'exception';
  /**
   * A `condition` returns a message when the state is `unclear-state`; an
   * `exception` returns the repository-relative paths the base comparison
   * leaves out (`[]` when none).
   */
  check(ctx: WorkflowStartContext, file: WorkflowRunFile, changedPaths: readonly string[]): Promise<string | null | string[]> | string | null | string[];
}

/** One own reason of `Powody waiting`. */
export interface WorkflowWaitingReason {
  reason: string;
  question: string;
  /** The effect of the answer, in one sentence (its execution belongs to the loop). */
  effect: string;
  /**
   * When the reason holds before a step enters `writing`: the loop then writes
   * `waiting` with this reason and {@link question} instead of starting it.
   * Absent — the loop never raises the reason by itself.
   */
  holdsBeforeStep?(ctx: WorkflowStartContext, file: WorkflowRunFile, step: WorkflowStep): Promise<boolean> | boolean;
  /**
   * 2.1.121 (M65 `6kzde6pu`): `true` when a role raises the reason itself, with
   * a role question that starts with the reason's name and a colon
   * (`brief-empty: …`); the loop then writes `waiting` with this reason instead
   * of `role-question`, and the answer goes back to the step together with the
   * question.
   */
  raisedByRole?: boolean;
  /**
   * How the loop executes the answer's effect:
   *  - `instruction` (default) — the answer goes to the next role thread of the step;
   *  - `replan` — the planning role runs again with the answer as its instruction and
   *    re-divides the steps that are not `committed`; the committed ones stay as they are.
   */
  answerEffect?: 'instruction' | 'replan';
}

/** One action of `Akcje zamknięcia`. */
export interface WorkflowCloseAction {
  name: string;
  /** `ponawiana` | `jednorazowa`. */
  mode: 'retried' | 'once';
  when(file: WorkflowRunFile): boolean;
  run(ctx: WorkflowStartContext, file: WorkflowRunFile): Promise<{ ok: true } | { ok: false; message: string }>;
}

/**
 * 2.1.122 (M66 `st109le9`, M65 `zz8f1kjj`) — the context agent that closes the work: a role run
 * once at closing, before the close commit, when {@link when} holds (e.g. `finalize` marking the
 * input brief after the verdict `complete`). Its turn's files enter the close commit. When the
 * role did not do its operation ({@link done} is `false` after its turn) the run waits with
 * `no-changes`; the answer runs the role again in a fresh sub-thread with the answer.
 */
export interface WorkflowFinalRole {
  /** The role's name, a role of `Role` (of kind `writing`, never the first one). */
  role: string;
  when(file: WorkflowRunFile): boolean;
  /** Whether the role's operation is done — read from the world, not from the role's result. */
  done(ctx: WorkflowStartContext, file: WorkflowRunFile): Promise<boolean> | boolean;
  /** The question of `waiting: no-changes` when the operation is not done. */
  question(file: WorkflowRunFile): string;
}

/** `Zamknięcie`. */
export interface WorkflowClosing {
  /** `done`: when the run is finished. */
  done(file: WorkflowRunFile): boolean;
  /** `Akcje zamknięcia`; `[]` for `brak`. */
  actions: readonly WorkflowCloseAction[];
  /** 2.1.122: the context agent that closes the work; absent — none. */
  finalRole?: WorkflowFinalRole;
  /**
   * 2.1.122 (M65 `zz8f1kjj`, the subject of the `commit` node before `end`): the first line of
   * the close commit. Absent — `Close of workflow run <id>`.
   */
  subject?(file: WorkflowRunFile): string;
  /**
   * 2.1.122 (M66 `st109le9`): the `endReason` the run is done with, from the `reason` of the
   * `end` node it reaches; `null` — none.
   */
  endReason?(file: WorkflowRunFile): string | null;
}

/**
 * `Raport`: what goes to `decisions` and `conflicts`. Answers of a person go to
 * neither. (2.1.116, L22 `nproes48`: the `jak Wynik (L21)` form is gone with
 * the runnable-process layer; every workflow declares its own content.)
 */
export interface WorkflowReport {
  kind: 'own';
  decisions(file: WorkflowRunFile): string[];
  conflicts(file: WorkflowRunFile): string[];
}

/** A workflow declaration: the L22 slice schema, every field, in its order. */
export interface WorkflowDeclaration {
  /** `### Workflow`. */
  workflow: WorkflowIdentity;
  /** `### Odmowy startu`: own codes beyond the engine's; `[]` for `brak`. */
  startRefusals: readonly WorkflowStartRefusal[];
  /** `### Role`. */
  roles: readonly WorkflowRole[];
  /** `### Model kroków`. */
  stepModel: WorkflowStepModel;
  /** `### Przebieg kroku`. */
  stepRun: WorkflowStepRun;
  /** `### Zakres commitu`. */
  commitScope: WorkflowCommitScope;
  /** `### Postura`: `[]` for `brak`. */
  posture: readonly WorkflowPostureRule[];
  /** `### Powody waiting`: `[]` for `brak`. */
  waitingReasons: readonly WorkflowWaitingReason[];
  /** `### Zamknięcie`. */
  closing: WorkflowClosing;
  /** `### Raport`. */
  report: WorkflowReport;
  /**
   * The keys the `Przebieg kroku` fields name that are not the template's `settings` — the
   * keys must be among them (M66 `j50xaclv`). 2.1.129 (module dependencies: M66 no longer
   * requires M26): the engine knows only a key and its default, never a field-registry row.
   */
  settingsFields: readonly WorkflowSettingsField[];
  /**
   * 2.1.129 (M66 `84y3pgo2`): the `settings` of the template the declaration executes — the
   * keys a run's `settings` carries from the description, their values chosen at start, never
   * project settings. A `Przebieg kroku` key may be one of them instead of an L17 key; a run
   * whose `settings` lack it takes the declaration's `default`. Absent — none; the declaration
   * with a `description` uses that description's `settings`.
   */
  runSettings?: Readonly<Record<string, WorkflowSettingDeclaration>>;
  /**
   * 2.1.113 — the workflow module's `Moduł wymaga` (L19): the capabilities a
   * project must have for the workflow to exist there. A project without one of
   * them does not have the workflow (its start is `422 WORKFLOW_NOT_FOUND`).
   * Absent or `[]`: the workflow exists in every type.
   */
  requires?: readonly string[];
  /**
   * 2.1.122 (M66 `ti8qifpo`, `j50xaclv`): the workflow's description
   * `c4s-workflow/1` (code-snippet `schemat-opisu-workflow`), when the module
   * carries one. The registry checks it with the rules of
   * {@link import('./description.js').workflowDescriptionProblems}: a node id
   * unique across every container, `nodes.<id>` naming a node that precedes the
   * reader on every path of its container or an ancestor's, `all.nodes.<id>`
   * naming a node of any container without precedence, the field of every path
   * to a node a field of its result, `previous.` and `loop.round` only in a
   * `loop` body, and `as`, `$index`, `$isLast`, `$path` only in the body of
   * their `forEach`. Absent — nothing to check.
   */
  description?: WorkflowDescription;
}

/** 2.1.129: the run settings of a declaration — its `runSettings`, else its description's `settings`. */
export function declaredRunSettings(
  decl: Pick<WorkflowDeclaration, 'runSettings' | 'description'>,
): Readonly<Record<string, WorkflowSettingDeclaration>> {
  return decl.runSettings ?? decl.description?.settings ?? {};
}

/** The settings keys the `Przebieg kroku` fields name, in field order, without duplicates. */
export function stepRunSettingKeys(decl: Pick<WorkflowDeclaration, 'stepRun'>): string[] {
  const s = decl.stepRun;
  const keys = [
    s.checksKey,
    ...s.stepAssessments.map((a) => a.disabledBy ?? null),
    s.wholeAssessment?.disabledBy ?? null,
    s.maxRoundsKey,
    s.gatesKey,
  ].filter((k): k is string => typeof k === 'string' && k.length > 0);
  return [...new Set(keys)];
}
