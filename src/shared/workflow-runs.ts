/**
 * M66 (Workflow Runs) — the root kind of the workflow run files (`quedwol5`,
 * `zqxu0hmm`). One hidden root in the spec directory: no facade, outside every
 * release, denied to the agent's direct file access, and written by the
 * workflow loop alone (`zapis = nie`).
 *
 * The run root is recognised by this kind, never by its id; its directory comes
 * from the kind's registry entry, never spelled here (M66 `0funew1v`,
 * no-hardcode assert).
 */

import { systemRootDir, type SystemRootKind } from './root-kinds.js';

/** The root kind M66 declares and alone consumes. */
export const WORKFLOW_RUNS_KIND = 'workflow-runs' as const satisfies SystemRootKind;

/**
 * The directory of workflow run files, relative to the project directory —
 * resolved from the {@link WORKFLOW_RUNS_KIND} kind's declaration.
 */
export const WORKFLOW_RUNS_DIR: string = systemRootDir(WORKFLOW_RUNS_KIND);

/**
 * M66 (`666gobpq`, `4wjznbrz`, database-table `chat-thread`) — the node
 * instance pin (przypięcie instancji węzła): the pin of a workflow sub-thread
 * to one instance of a node of a run. 2.1.122 renames it only; the column and
 * its JSON keep their shape. Column `chat_thread.workflow_step_pin`, JSON
 * `{ runPath, role, stepId?, partId? }`. `runPath` is relative to the root of
 * the {@link WORKFLOW_RUNS_KIND} kind (`<id>.json`, M66 `0funew1v` key shape),
 * `role` the node the instance runs, `stepId`/`partId` the instance's place in
 * the run. Written once, when the workflow loop founds the
 * sub-thread, and never changed. No invariant with the context type: the pin is
 * shared by every value.
 */
export interface WorkflowStepPin {
  runPath: string;
  role: string;
  stepId?: string;
  partId?: string;
}

/**
 * M66 (`666gobpq`, database-table `chat-thread`) — the pin of a workflow thread
 * (`thread_kind = 'workflow'`) to its run: column `chat_thread.workflow_run_pin`,
 * JSON `{ runPath, workflow, input }`. `runPath` is relative to the root of the
 * {@link WORKFLOW_RUNS_KIND} kind, `workflow` the name from the workflow
 * registry, `input` the start input in the shape the workflow declares. Written
 * once, when the workflow loop founds the thread, and never changed. Invariant
 * (application): a pin ⇔ `thread_kind = 'workflow'`. A unique index on
 * `runPath` keeps at most one workflow thread per run.
 */
export interface WorkflowRunPin {
  runPath: string;
  workflow: string;
  input: unknown;
}

/* ------------------------------------------------------------------------ */
/* 2.1.113 — the run file (code-snippet `plik-przebiegu-workflow`, M66       */
/* `vhzwphy5`), the derived run state (diagram                               */
/* `maszyna-stanow-przebiegu-workflow`, M66 `wkck84tf`) and the engine's     */
/* refusal codes (M66 `1rjdg8u6`).                                           */
/*                                                                          */
/* The file carries no thread id and no commit SHA (M66 `h1ln6guh`): a       */
/* commit's SHA is found by its trailers, a role thread by                   */
/* `workflow_step_pin.runPath`.                                              */
/* ------------------------------------------------------------------------ */

/**
 * `$schemaVersion` of the run file. 2.1.129 (M66 `vhzwphy5`): `3` — the file
 * names the Workflow project (`workflowProject`) and the release whose marker
 * holds the description (`release`, `releaseSha`), or carries a draft run's
 * copy of the description (`draft`, `description`). A file of another version
 * is neither resumed nor read: `WORKFLOW_RUN_UNSUPPORTED`.
 */
export const WORKFLOW_RUN_SCHEMA_VERSION = 3 as const;

/** The engine's own reasons of `waiting` (M66 `2cfcivj6`); a workflow adds its own in `Powody waiting`. */
/**
 * 2.1.114: `role-question` — a role asked a question in its turn (the built-in
 * question tool or an MCP elicitation); the loop aborted the turn and waits
 * with the question's text (M66 `4wjznbrz`).
 */
export const WORKFLOW_ENGINE_WAITING_REASONS = ['gate', 'max-rounds', 'unclear-state', 'no-valid-result', 'role-question'] as const;
export type WorkflowEngineWaitingReason = (typeof WORKFLOW_ENGINE_WAITING_REASONS)[number];

/** The statuses of a step's envelope. */
export const WORKFLOW_STEP_STATUSES = ['pending', 'writing', 'assessing', 'committed'] as const;
export type WorkflowStepStatus = (typeof WORKFLOW_STEP_STATUSES)[number];

/** The statuses of a part (level `część`). */
export const WORKFLOW_PART_STATUSES = ['pending', 'done'] as const;
export type WorkflowPartStatus = (typeof WORKFLOW_PART_STATUSES)[number];

/**
 * The derived state of a run (M66 `wkck84tf`): `done` when the file has
 * `done: true`; `waiting` when it has `waiting`; `running` when the loop lock of
 * the repository is held for this run; `interrupted` otherwise.
 */
export const WORKFLOW_RUN_STATES = ['running', 'waiting', 'interrupted', 'done'] as const;
export type WorkflowRunState = (typeof WORKFLOW_RUN_STATES)[number];

/** The trailers of every run commit (M66 `g7e2ozoz`). */
export const TRAILER_WORKFLOW_RUN = 'C4s-Workflow-Run';
export const TRAILER_STEP = 'C4s-Step';
export const TRAILER_DONE = 'C4s-Done';
/**
 * The `C4s-Step` values of the engine's own commits; a step commit carries the step id.
 * `base` is the base commit of runs before 2.1.121; the engine no longer makes it (the
 * start commit replaced it) and only reads it in the history of older runs.
 */
export const STEP_BASE = 'base';
/** 2.1.121 (M66 `g7e2ozoz`): the start commit — the whole project of the run, before the planning role. */
export const STEP_START = 'start';
export const STEP_PLAN = 'plan';
export const STEP_CLOSE = 'close';
/** 2.1.116 (M66 `g7e2ozoz`): the commit of a `waiting` that does not enter a step commit — the run file alone. */
export const STEP_WAITING = 'waiting';
/**
 * 2.1.122 (M65 `zz8f1kjj`, node `auditCommit`): the commit after the whole assessment that led
 * on, when the declaration asks for one ({@link import('../server/workflows/declaration.js').WorkflowStepRun}).
 * The value is the whole assessment's position, an id no step may take.
 */
export const STEP_WHOLE = 'review';
/** 2.1.122 (M66 `st109le9`, `qkwk4tui`): the `endReason` of a run whose gate was rejected. */
export const END_REASON_STOPPED_AT_GATE = 'stopped-at-gate';

/** The engine's refusals of a start or a read (M66 `1rjdg8u6`) with their HTTP status. */
export const WORKFLOW_REFUSALS = {
  WORKFLOW_RUNNING: 409,
  WORKFLOW_DONE: 409,
  WORKFLOW_DIR_IGNORED: 409,
  WORKFLOW_HEAD_MOVED: 409,
  WORKFLOW_NOT_FOUND: 422,
  /** 2.1.129 (M66 `j50xaclv`): the availability conditions of the registry, the same reason as on the list. */
  WORKFLOW_NOT_RELEASED: 422,
  RELEASE_CONTENT_UNAVAILABLE: 409,
  WORKFLOW_DESCRIPTION_INVALID: 422,
  WORKFLOW_UNAVAILABLE: 422,
  /** 2.1.129: a settings key outside the description's `settings`, or a value against its declaration. */
  WORKFLOW_SETTING_INVALID: 422,
  /** 2.1.129: a run file whose `$schemaVersion` is not {@link WORKFLOW_RUN_SCHEMA_VERSION}. */
  WORKFLOW_RUN_UNSUPPORTED: 422,
  WORKFLOW_INPUT_NOT_FOUND: 404,
  ANSWER_REQUIRED: 422,
  ANSWER_NOT_EXPECTED: 422,
  WORKFLOW_RUN_NOT_FOUND: 404,
} as const;
export type WorkflowEngineRefusalCode = keyof typeof WORKFLOW_REFUSALS;

/** The input artifact of a run: its kind, its project and its path. */
export interface WorkflowRunInput {
  kind: string;
  projectId: string;
  path: string;
}

/** A place in the skeleton: the step, optionally its part. */
export interface WorkflowPosition {
  step: string;
  part?: string;
}

/** A finding on a step: from an assessing role, `user` or `check`. */
export interface WorkflowFinding {
  from: string;
  text: string;
}

/** A part (level `część`): its id, the workflow's own fields and its status. */
export interface WorkflowPart {
  id: string;
  status: WorkflowPartStatus;
  /** The workflow's own fields of a part (`Pola kroku`). */
  fields: Record<string, unknown>;
}

/**
 * A step (level `krok`): the workflow's own fields, the optional parts and the
 * envelope the engine adds — `id`, `status`, `round`, `baseSha`, `result`,
 * `findings[]` (M66 `vhzwphy5`).
 */
export interface WorkflowStep {
  id: string;
  title?: string;
  /** The workflow's own fields of a step (`Pola kroku`). */
  fields: Record<string, unknown>;
  parts?: WorkflowPart[];
  status: WorkflowStepStatus;
  round: number;
  /** HEAD when the step entered `writing`; `null` before. */
  baseSha: string | null;
  /** The last accepted result of the writing role; `null` before. */
  result: Record<string, unknown> | null;
  findings: WorkflowFinding[];
  /**
   * 2.1.122 (M65 `zz8f1kjj`): `true` when the step is `committed` through its commit node's
   * port `empty` — its turn changed no file, so it has no commit of its own in history.
   * Absent otherwise.
   */
  committedEmpty?: boolean;
}

/** A group (level `grupa`): an id, a title, its own fields and its steps. */
export interface WorkflowGroup {
  id: string;
  title?: string;
  fields: Record<string, unknown>;
  steps: WorkflowStep[];
}

/** A top-level entry of `steps`: a group when the workflow has the level `grupa`, a step otherwise. */
export type WorkflowStepNode = WorkflowGroup | WorkflowStep;

export function isWorkflowGroup(node: WorkflowStepNode): node is WorkflowGroup {
  return Array.isArray((node as WorkflowGroup).steps) && (node as Partial<WorkflowStep>).status === undefined;
}

/** The steps of the skeleton in plan order, groups flattened. */
export function workflowStepsInOrder(nodes: readonly WorkflowStepNode[]): WorkflowStep[] {
  return nodes.flatMap((n) => (isWorkflowGroup(n) ? n.steps : [n]));
}

export interface WorkflowWaiting {
  at: WorkflowPosition;
  since: string;
  /** An engine reason ({@link WORKFLOW_ENGINE_WAITING_REASONS}) or one of the workflow's own. */
  reason: string;
  question: string;
}

/** One answer of a person to a `waiting` (M66 `2cfcivj6`). */
export interface WorkflowDecision {
  at: WorkflowPosition;
  reason?: string;
  question: string;
  answer: string;
  answeredAt: string;
  answeredBy: string;
}

/** The run file `<id>.json` (code-snippet `plik-przebiegu-workflow`). */
export interface WorkflowRunFile {
  $schemaVersion: typeof WORKFLOW_RUN_SCHEMA_VERSION;
  id: string;
  /** 2.1.129 (M66 `vhzwphy5`): the id of the Workflow project whose description the run executes. */
  workflowProject: string;
  /**
   * 2.1.129: the name of the Workflow project's release and the SHA of its
   * marker commit; the start and every resume read the description from that
   * commit's tree. Absent in a draft run.
   */
  release?: string;
  releaseSha?: string;
  /** 2.1.129: a draft run — the description was read from the Workflow project's working tree. */
  draft?: true;
  /** 2.1.129: the draft run's copy of the description, frozen at start. Absent in a run on a release. */
  description?: Record<string, unknown>;
  /**
   * The engine declaration that executes the description (the loop is still
   * declaration-driven): matched at start by the description's input kind and
   * commit repository.
   */
  workflow: string;
  input: WorkflowRunInput;
  createdAt: string;
  createdBy: string;
  /**
   * HEAD before the first commit of the run's change — 2.1.121 (M66 `g7e2ozoz`): HEAD after
   * the start commit, which is the run's base and not part of its change.
   */
  baseSha: string;
  /** The values of the keys named in `Przebieg kroku`, copied at start. */
  settings: Record<string, unknown>;
  done: boolean;
  reviewRound: number;
  /**
   * 2.1.121 (M66 `vhzwphy5`): the snapshot of the tree before the turn that
   * ends with a commit — repository-relative path changed against HEAD or
   * untracked (not ignored) → fingerprint of its content. WORKING layer only:
   * the loop writes it before the sub-thread and clears it at the commit that
   * closes the turn, so it never enters the durable layer. Absent or `null` —
   * no snapshot.
   */
  treeSnapshot?: Record<string, string> | null;
  /**
   * 2.1.121 (M65 `1wchm3xq`): the accepted result of the whole assessment whose
   * verdict led on (`dalej`) — written before the close commit, so the report
   * can name the verdict and its findings. Absent — no whole assessment ran.
   */
  wholeResult?: Record<string, unknown> | null;
  /**
   * 2.1.122 (M66 `st109le9`): why a `done` run ended — the `reason` of the `end` node it reached
   * (`stopped-at-gate` after a rejected gate, the workflow's own reason at closing). Absent — the
   * run ended without a reason.
   */
  endReason?: string | null;
  steps: WorkflowStepNode[];
  waiting: WorkflowWaiting | null;
  decisions: WorkflowDecision[];
}

/* ------------------------------------------------------------------------ */
/* 2.1.113 — the REST surface (M66 `zr4pu38c`; endpoints                     */
/* `get-api-workflow-runs`, `get-api-workflow-runs-id`,                      */
/* `post-api-workflow-runs`).                                                */
/*                                                                          */
/* ASSUMPTION:workflow-runs-api-shapes — the records name the content, not  */
/* the field names (no linked DTO): `committedSteps` / `totalSteps` in a     */
/* row, `commitSha` per step in the detail, `{ id, state }` in the `202`.    */
/* ------------------------------------------------------------------------ */

/** One row of `GET /api/workflow-runs`. */
export interface WorkflowRunListRow {
  id: string;
  /** 2.1.129 (`get-api-workflow-runs`): the Workflow project of the run. */
  workflowProject: string;
  /** 2.1.129: present (`true`) for a draft run. */
  draft?: true;
  /** 2.1.129: the reason a `done` run ended with, when it has one. */
  endReason?: string;
  workflow: string;
  input: WorkflowRunInput;
  state: WorkflowRunState;
  committedSteps: number;
  totalSteps: number;
  /**
   * 2.1.114 (`get-api-workflow-runs`): the run's workflow thread on this
   * machine, found by `workflow_run_pin.runPath`; absent when there is none
   * (a run from another machine, from a Run after its result was accepted, or
   * with its thread deleted).
   */
  threadId?: string;
}

/** 2.1.113: the state of a Run whose host did not answer (`get-api-workflow-runs`) — not a refusal of the list. */
export const WORKFLOW_INPUT_RUN_STATE_UNKNOWN = 'unknown';

/**
 * 2.1.113 (endpoint `get-api-workflow-runs`): a Run whose input is a workflow
 * input of this project, from the Runs registry read in process; its state from
 * the in-process read of the Run (`get_run`, no REST channel). 2.1.115 (M55
 * `x3t8r0bg`): a Run implementing a brief of this Codebase project is one of
 * them, with the input `{ kind: 'brief', projectId: <spec project>, path:
 * <brief> }`; the badge at a brief reads its state here. 2.1.116: a Remote Run
 * whose artifact from `task` (kind, project, path) is the input of a workflow
 * this project has; the input is that artifact.
 * ASSUMPTION:workflow-input-run-row — the record names the content (`runId`,
 * the input, the host, the state), not the field names; they follow the Runs
 * of the implementation list.
 */
export interface WorkflowInputRunRow {
  runId: string;
  input: WorkflowRunInput;
  /** The registry's `hostId` and, when a host record has it, its local id and name. */
  host: { hostId: string; id: string | null; name: string | null };
  /** The runner's state, verbatim; {@link WORKFLOW_INPUT_RUN_STATE_UNKNOWN} when the host did not answer. */
  state: string;
  outcome?: string;
  createdAt: string;
}

/** The body of `GET /api/workflow-runs`. */
export interface WorkflowRunsListResponse {
  data: WorkflowRunListRow[];
  total: number;
  /** 2.1.113: the Runs ordered with a workflow input of this project (2.1.115: a plan or a brief), newest first; empty without a Runs registry. */
  runs: WorkflowInputRunRow[];
  /**
   * 2.1.113 (ui-view `workflow-runs-list`, state `dir-ignored`): git ignores the
   * runs root's directory, so no run can start (`409 WORKFLOW_DIR_IGNORED`).
   */
  dirIgnored: boolean;
  /** The exception line to add to `.gitignore` when {@link dirIgnored}. */
  unignoreLine: string;
}

/** The `.gitignore` exception line of the runs root's directory. */
export const WORKFLOW_RUNS_DIR_UNIGNORE_LINE = `!${WORKFLOW_RUNS_DIR}/`;

/** The body of `POST /api/workflow-runs`: a new run, a resume, or a resume with the answer to `waiting`. */
export type WorkflowRunStartRequest =
  | {
      workflowProject: string;
      input: WorkflowRunInput;
      settings?: Record<string, unknown>;
      draft?: boolean;
      releaseSha?: string;
      new?: boolean;
    }
  | { id: string }
  | { id: string; answer: string };

/** The report of a run that is not running, in the runner's handoff shape plus its outcome (M66 `6eai970x`). */
export interface WorkflowRunReportView {
  outcome: 'done' | 'partial' | 'failed';
  summary: string;
  commits: string[];
  decisions: string[];
  conflicts: string[];
}

/** A step of the detail: the file's step plus the SHA of its commit, found by the trailers (`null` until `committed`). */
export type WorkflowRunDetailStep = WorkflowStep & { commitSha: string | null };
export type WorkflowRunDetailGroup = Omit<WorkflowGroup, 'steps'> & { steps: WorkflowRunDetailStep[] };

/**
 * A role thread of a run (ui-view `workflow-run-page`): a chat thread whose
 * `workflow_step_pin.runPath` is this run's file. The run file carries no
 * thread id (M66 `h1ln6guh`); the threads are found by their pin.
 */
export interface WorkflowRunRoleThread {
  threadId: string;
  title: string | null;
  role: string;
  stepId?: string;
  partId?: string;
  createdAt: string;
}

/** The body's `data` of `GET /api/workflow-runs/:id`. */
export interface WorkflowRunDetail extends Omit<WorkflowRunFile, 'steps'> {
  steps: Array<WorkflowRunDetailGroup | WorkflowRunDetailStep>;
  state: WorkflowRunState;
  /**
   * 2.1.114 (`get-api-workflow-runs-id`): the run's workflow thread on this
   * machine, found by `workflow_run_pin.runPath` as in the list row; absent
   * when there is none.
   */
  threadId?: string;
  /**
   * The run's workflow sub-threads on this machine (found by
   * `workflow_step_pin.runPath`), oldest first; empty where the server has no
   * thread store.
   */
  threads: WorkflowRunRoleThread[];
  /** Present when `state` is not `running`. */
  report?: WorkflowRunReportView;
}

/**
 * The body's `data` of the `202` of `POST /api/workflow-runs` (dto
 * `workflow-run-started-response`): it comes back before the loop's first
 * step, with the run's workflow thread already made sure of by the start.
 */
export interface WorkflowRunStartResponse {
  /** The run's id: the run file's name without `.json`. */
  id: string;
  /**
   * 2.1.114: the run's workflow thread on this machine — founded at a new run,
   * at a resume found by the run pin or founded anew.
   */
  threadId: string;
  /** The state at the moment of the order (the loop already holds the lock). */
  state: WorkflowRunState;
}

/**
 * 2.1.114: the body's `data` of the `200` of `POST /api/workflow-runs/:id/stop`
 * (dto `workflow-run-stop-response`): the run's state derived at the moment of
 * the answer, as in the list. A run without a loop in process comes back
 * unchanged, so a repeated call gives the same result.
 */
export interface WorkflowRunStopResponse {
  /** The run's id. */
  id: string;
  /** The run's state at the moment of the answer. */
  state: WorkflowRunState;
}
