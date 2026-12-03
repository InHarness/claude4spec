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
 *  - `Brudny zakres przy starcie`: `odmowa` → `refuse`, `commit bazowy` → `base-commit`;
 *  - akcja przed commitem kroku, skutek porażki: `krok się zatwierdza, akcja
 *    ponawiana przy wznowieniu` → `commit-and-retry`, `waiting: unclear-state` → `unclear-state`;
 *  - akcje zamknięcia: `ponawiana` → `retried`, `jednorazowa` → `once`.
 */
import type { FieldDeclaration } from '../settings/field-registry.js';
import type { RegistryRoot, RootRegistry } from '../roots/registry.js';
import type { WorkflowRunFile, WorkflowRunInput, WorkflowStepNode } from '../../shared/workflow-runs.js';

/** `Repozytorium commitów`. */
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
}

/** `Workflow` — name, input, commit repository and the run id rule. */
export interface WorkflowIdentity {
  /** `Nazwa`: kebab-case, unique in the engine's registry. */
  name: string;
  /** `Wejście`: the artifact kind and the project of the artifact. */
  input: { kind: string; project: string };
  /** `Repozytorium commitów`. */
  commitRepository: WorkflowCommitRepository;
  /**
   * `Identyfikator przebiegu`: the run id derived from the input, unique in the
   * runs root. Whether a run with the derived id is resumed or refused is the
   * start's decision, not this function's.
   */
  runId(input: WorkflowRunInput): string;
}

/** One own refusal of a start (`Odmowy startu`): a code, its HTTP status and its condition. */
export interface WorkflowStartRefusal {
  code: string;
  status: number;
  /** `null` when the start may go on; otherwise the refusal's message. */
  check(ctx: WorkflowStartContext & { resume: boolean }): Promise<string | null> | string | null;
}

/** `Źródło instrukcji` of a role. */
export type WorkflowInstructionSource =
  | { kind: 'template'; snippet: string; template: string }
  | { kind: 'skill'; slug: string; mode: string };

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
  pinnedArtifact: string | null;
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
  validatePlan(steps: WorkflowStepNode[], ctx: WorkflowStartContext): WorkflowResultProblem[];
}

/** A role reference with the L17 key that switches it off. */
export interface WorkflowAssessmentRef {
  role: string;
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
  paths: WorkflowCommitPaths;
  /** `Brudny zakres przy starcie`. */
  dirtyAtStart: 'refuse' | 'base-commit';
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
}

/** One action of `Akcje zamknięcia`. */
export interface WorkflowCloseAction {
  name: string;
  /** `ponawiana` | `jednorazowa`. */
  mode: 'retried' | 'once';
  when(file: WorkflowRunFile): boolean;
  run(ctx: WorkflowStartContext, file: WorkflowRunFile): Promise<{ ok: true } | { ok: false; message: string }>;
}

/** `Zamknięcie`. */
export interface WorkflowClosing {
  /** `done`: when the run is finished. */
  done(file: WorkflowRunFile): boolean;
  /** `Akcje zamknięcia`; `[]` for `brak`. */
  actions: readonly WorkflowCloseAction[];
}

/** `Raport`: `jak Wynik (L21)` or what goes to `decisions` and `conflicts`. Answers of a person go to neither. */
export type WorkflowReport =
  | { kind: 'as-l21' }
  | {
      kind: 'own';
      decisions(file: WorkflowRunFile): string[];
      conflicts(file: WorkflowRunFile): string[];
    };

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
   * The keys of the workflow module's L17 section (`Project Settings`) — the
   * keys the `Przebieg kroku` fields name must be among them (M66 `j50xaclv`).
   */
  settingsFields: readonly FieldDeclaration[];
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
