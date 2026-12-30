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
import { commandsNeedParamsVersion } from './project-commands.js';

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
 * to one instance of a node of a run. Column `chat_thread.workflow_step_pin`,
 * JSON `{ runPath, node, path }` (2.1.129; no migration — an older
 * `{ runPath, role, … }` value reads as no pin). `runPath` is relative to the
 * root of the {@link WORKFLOW_RUNS_KIND} kind (`<id>.json`, M66 `0funew1v` key
 * shape), `node` the id of the `context-agent` node of the description, `path`
 * the instance's path through the containers. All three non-empty. Written
 * once, when the workflow loop founds the sub-thread, and never changed. No
 * invariant with the context type: the pin is shared by every value.
 *
 * 2.2.18 (M72 `0n2vkgtm`, M44 `sf7rtxwi`): the node's turn-dispatch setting —
 * `enableTransagent: false` when the `context-agent` node forbids the
 * sub-thread to dispatch turns; absent otherwise (field absent or `true` in the
 * node). The workflow sub-thread modifier reads it.
 */
export interface WorkflowStepPin {
  runPath: string;
  node: string;
  path: WorkflowInstancePath;
  enableTransagent?: false;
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
 *
 * 2.2.47 (M66 `vhzwphy5`): the base version, written whenever the run's
 * command set carries no `params`.
 */
export const WORKFLOW_RUN_SCHEMA_VERSION = 3 as const;

/**
 * 2.2.47 (M66 `vhzwphy5`, coupling M66 → M26): the version written iff the
 * command set frozen in `settings.commands` carries `params` — a reader that
 * knows only `3` would ignore them and run the command with literal markers.
 */
export const WORKFLOW_RUN_SCHEMA_VERSION_PARAMS = 4 as const;

/** 2.2.47 (M66 `vhzwphy5`, `35o2s4hr`): the versions the reader accepts; any other gives `WORKFLOW_RUN_UNSUPPORTED`. */
export const WORKFLOW_RUN_SCHEMA_VERSIONS = [WORKFLOW_RUN_SCHEMA_VERSION, WORKFLOW_RUN_SCHEMA_VERSION_PARAMS] as const;
export type WorkflowRunSchemaVersion = (typeof WORKFLOW_RUN_SCHEMA_VERSIONS)[number];

/** True when `v` is a run file version the reader accepts. */
export function isSupportedWorkflowRunSchemaVersion(v: unknown): v is WorkflowRunSchemaVersion {
  return (WORKFLOW_RUN_SCHEMA_VERSIONS as readonly unknown[]).includes(v);
}

/**
 * 2.2.47 (M66 `vhzwphy5`, the content-derived version rule of M26 `hozcm4w5`):
 * the version a run file is written in — `4` iff some entry of
 * `settings.commands` has a non-empty `params`, otherwise `3`.
 */
export function workflowRunSchemaVersionFor(settings: unknown): WorkflowRunSchemaVersion {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return WORKFLOW_RUN_SCHEMA_VERSION;
  // The same content test as the config file's version 7 (M68 `v38b9gxj`): some entry has non-empty `params`.
  return commandsNeedParamsVersion((settings as Record<string, unknown>).commands)
    ? WORKFLOW_RUN_SCHEMA_VERSION_PARAMS
    : WORKFLOW_RUN_SCHEMA_VERSION;
}

/**
 * The engine's own reasons of `waiting` (M66 `2cfcivj6`, code-snippet
 * `plik-przebiegu-workflow`); a `wait` node of the description adds its own
 * `reason`. 2.1.129: a gate is no engine reason any more — it is a `wait` node
 * with its own reason; `no-changes` and `checks-failed` join the list.
 * `role-question` — a role asked a question in its turn (the built-in question
 * tool or an MCP elicitation); the loop aborted the turn and waits with the
 * question's text (M66 `4wjznbrz`).
 */
export const WORKFLOW_ENGINE_WAITING_REASONS = [
  'max-rounds',
  'unclear-state',
  // 2.1.193 (M66 `2cfcivj6`): a run condition of the instance's type is unmet in the project it executes in.
  'node-unrunnable',
  'no-valid-result',
  'role-question',
  'no-changes',
  'checks-failed',
] as const;
export type WorkflowEngineWaitingReason = (typeof WORKFLOW_ENGINE_WAITING_REASONS)[number];

/**
 * 2.1.129 (M66 `vhzwphy5`): the statuses of a node instance in `nodes`. An
 * instance is `pending` before it starts (a `loop` before its first round),
 * `running` while it runs or waits, `done` when it ended.
 */
export const WORKFLOW_NODE_INSTANCE_STATUSES = ['pending', 'running', 'done'] as const;
export type WorkflowNodeInstanceStatus = (typeof WORKFLOW_NODE_INSTANCE_STATUSES)[number];

/**
 * The derived state of a run (M66 `wkck84tf`), in this order: `done` when the
 * file has `done: true`; 2.2.43 `deferred` when the run has a live entry in the
 * start queue (`be15nmos`); `waiting` when the file has `waiting`; `running`
 * when the loop lock of the repository is held for this run; `interrupted`
 * when the file exists; 2.2.43 `not-started` when there is no file and the
 * run's last queue entry is the trace of an exit without start.
 */
export const WORKFLOW_RUN_STATES = ['running', 'waiting', 'interrupted', 'done', 'deferred', 'not-started'] as const;
export type WorkflowRunState = (typeof WORKFLOW_RUN_STATES)[number];

/** 2.2.43 (M66 `be15nmos`, database-table `workflow-run-queue-entry`): the kind of a start-queue entry. */
export const WORKFLOW_RUN_QUEUE_KINDS = ['start', 'resume'] as const;
export type WorkflowRunQueueKind = (typeof WORKFLOW_RUN_QUEUE_KINDS)[number];

/** 2.2.43 (M66 `5mi1wft5`): how an entry left the queue without starting. */
export const WORKFLOW_RUN_QUEUE_EXITS = ['refused', 'cancelled'] as const;
export type WorkflowRunQueueExit = (typeof WORKFLOW_RUN_QUEUE_EXITS)[number];

/**
 * 2.2.43 (M66 `hh5isgym`): the position of a run with a live start-queue
 * entry — how many entries stand ahead of it and the entry's kind. No ids of
 * the entries ahead.
 */
export interface WorkflowRunQueuePosition {
  ahead: number;
  kind: WorkflowRunQueueKind;
}

/**
 * 2.2.43 (M66 `5mi1wft5`): the trace of an exit without start — refused at
 * dequeue (with the refusal's code and message) or cancelled.
 */
export interface WorkflowRunQueueExitTrace {
  exit: WorkflowRunQueueExit;
  code?: string;
  message?: string;
}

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
export const STEP_CLOSE = 'close';
/**
 * 2.1.116 (M66 `g7e2ozoz`): the commit of a `waiting` that did not enter a step commit — the run file alone.
 * 2.1.176: the engine no longer makes it (the stop commit, {@link TRAILER_STOP}, replaced it) and only
 * reads it in the history of older runs.
 */
export const STEP_WAITING = 'waiting';
/**
 * 2.1.176 (M66 `g7e2ozoz`): the trailer of the stop commit — `waiting` or `interrupted`; its
 * `C4s-Step` is the instance path `at` (at a `waiting`) or `cursor` (at an interruption).
 */
export const TRAILER_STOP = 'C4s-Stop';
export const STOP_WAITING = 'waiting';
export const STOP_INTERRUPTED = 'interrupted';
export type WorkflowStopKind = typeof STOP_WAITING | typeof STOP_INTERRUPTED;
/** 2.1.122 (M66 `st109le9`, `qkwk4tui`): the `endReason` of a run whose gate was rejected. */
export const END_REASON_STOPPED_AT_GATE = 'stopped-at-gate';

/** The engine's refusals of a start or a read (M66 `1rjdg8u6`) with their HTTP status. */
export const WORKFLOW_REFUSALS = {
  WORKFLOW_RUNNING: 409,
  /** 2.2.43 (M66 `be15nmos`): a second admission for a run that already has a live start-queue entry. */
  WORKFLOW_RUN_DEFERRED: 409,
  WORKFLOW_DONE: 409,
  WORKFLOW_DIR_IGNORED: 409,
  WORKFLOW_HEAD_MOVED: 409,
  WORKFLOW_NOT_FOUND: 422,
  /** 2.1.129 (M66 `j50xaclv`): the availability conditions of the registry, the same reason as on the list. */
  WORKFLOW_NOT_RELEASED: 422,
  RELEASE_CONTENT_UNAVAILABLE: 409,
  WORKFLOW_DESCRIPTION_INVALID: 422,
  /** 2.1.129: a settings key outside the description's `settings`, or a value against its declaration. */
  WORKFLOW_SETTING_INVALID: 422,
  /** 2.1.129: a run file whose `$schemaVersion` is outside {@link WORKFLOW_RUN_SCHEMA_VERSIONS} (2.2.47: `3`, `4`). */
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

/**
 * 2.1.129 (M66 `vhzwphy5`): the path of a node instance — the key of `nodes`,
 * the `cursor`, `waiting.at` and `decisions[].at`. Node ids joined by `/`; an
 * iteration of a container carries its index in brackets (`stages[1]/executor`).
 */
export type WorkflowInstancePath = string;

/**
 * A finding: from an assessing role, `user` or `check`. A finding of a
 * `checks` instance names the command (`id`) and its exit code (`exit`).
 */
export interface WorkflowFinding {
  from: string;
  text: string;
  id?: string;
  exit?: number;
}

/**
 * 2.1.129 (M66 `vhzwphy5`, code-snippet `plik-przebiegu-workflow`): the state
 * of one node instance in `nodes`. Every instance has `status` and, once a
 * role or the engine gave one, `result`; a `forEach` instance carries its
 * frozen list `items`, a `loop` instance its `round` and its count of
 * `repeats`, a `checks` instance its `findings[]`, a `context-agent` instance
 * the `attempt` of its sub-thread.
 */
export interface WorkflowNodeInstanceState {
  status: WorkflowNodeInstanceStatus;
  result?: Record<string, unknown> | null;
  items?: unknown[];
  round?: number;
  repeats?: number;
  findings?: WorkflowFinding[];
  attempt?: number;
}

export interface WorkflowWaiting {
  /** 2.1.129: the path of the instance that waits. */
  at: WorkflowInstancePath;
  since: string;
  /** An engine reason ({@link WORKFLOW_ENGINE_WAITING_REASONS}) or one of the workflow's own. */
  reason: string;
  question: string;
}

/** One answer of a person to a `waiting` (M66 `2cfcivj6`). */
export interface WorkflowDecision {
  /** 2.1.129: the path of the instance whose `waiting` was answered. */
  at: WorkflowInstancePath;
  reason?: string;
  question: string;
  answer: string;
  answeredAt: string;
  answeredBy: string;
}

/** The run file `<id>.json` (code-snippet `plik-przebiegu-workflow`). */
export interface WorkflowRunFile {
  /** 2.2.47: `4` iff `settings.commands` carries `params`, otherwise `3` ({@link workflowRunSchemaVersionFor}). */
  $schemaVersion: WorkflowRunSchemaVersion;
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
  input: WorkflowRunInput;
  createdAt: string;
  createdBy: string;
  /**
   * HEAD before the first commit of the run's change — 2.1.121 (M66 `g7e2ozoz`): HEAD after
   * the start commit, which is the run's base and not part of its change.
   */
  baseSha: string;
  /**
   * The value of every key of the description's `settings` declaration, chosen
   * at start or its `default`, and the run's command set under `commands`.
   */
  settings: Record<string, unknown>;
  /**
   * 2.1.129 (M66 `vhzwphy5`): the path of the instance that runs or waits;
   * `null` before the first node and after the end.
   */
  cursor: WorkflowInstancePath | null;
  /** 2.1.129: the node instances — instance path → its state. */
  nodes: Record<WorkflowInstancePath, WorkflowNodeInstanceState>;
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
   * 2.1.129 (M66 `vhzwphy5`, `surkms5e`): the second snapshot of the working
   * layer — the tree before the current `context-agent` instance `at`, in the
   * shape of {@link treeSnapshot}. A resume on the same machine compares the
   * tree with it, after a restart of the server too. Never in the durable
   * layer. Absent or `null` — no instance snapshot.
   */
  instanceSnapshot?: { at: WorkflowInstancePath; files: Record<string, string> } | null;
  /**
   * 2.1.122 (M66 `st109le9`): why a `done` run ended — the `reason` of the `end` node it reached
   * (`stopped-at-gate` after a rejected gate, the workflow's own reason at closing). Absent — the
   * run ended without a reason.
   */
  endReason?: string | null;
  waiting: WorkflowWaiting | null;
  decisions: WorkflowDecision[];
  done: boolean;
  /**
   * 2.2.8 (M66 `vhzwphy5`, `st109le9`): the moment the run was closed (ISO),
   * written only together with `done: true`, at the closing. A stop,
   * `waiting` and `interrupted` never write it. Absent — in a file from before
   * the field or in any other state — means an unknown end; it is no read
   * error and `$schemaVersion` stays `3`.
   */
  finishedAt?: string;
}

/* ------------------------------------------------------------------------ */
/* 2.1.113 — the REST surface (M66 `zr4pu38c`; endpoints                     */
/* `get-api-workflow-runs`, `get-api-workflow-runs-id`,                      */
/* `post-api-workflow-runs`).                                                */
/*                                                                          */
/* ASSUMPTION:workflow-runs-api-shapes — the records name the content, not  */
/* the field names (no linked DTO): `commitCount` in a row, `commitSha` per  */
/* commit instance in the detail, `{ id, state }` in the `202`.              */
/* ------------------------------------------------------------------------ */

/**
 * One row of `GET /api/workflow-runs` (2.1.129, endpoint
 * `get-api-workflow-runs`): no workflow name and no step counts — the run
 * names its Workflow project, and its progress is the number of `commit`
 * node instances that ended with a commit.
 */
export interface WorkflowRunListRow {
  id: string;
  /** 2.1.129 (`get-api-workflow-runs`): the Workflow project of the run. */
  workflowProject: string;
  /** 2.1.129: present (`true`) for a draft run. */
  draft?: true;
  input: WorkflowRunInput;
  /**
   * 2.1.167 (`get-api-workflow-runs`): the moment the run started, from its run
   * file (`createdAt`); the list goes newest first by it, a tie broken by `id`.
   */
  createdAt: string;
  state: WorkflowRunState;
  /** 2.1.129: the reason a `done` run ended with, when it has one; absent otherwise. */
  endReason?: string;
  /**
   * 2.1.129: the number of `commit` node instances of the run that ended with a
   * commit — the instances whose path is the `C4s-Step` trailer of a commit of
   * the run (`C4s-Workflow-Run`) in its commit repository.
   */
  commitCount: number;
  /**
   * 2.1.114 (`get-api-workflow-runs`): the run's workflow thread on this
   * machine, found by `workflow_run_pin.runPath`; absent when there is none
   * (a run from another machine, from a Run after its result was accepted, or
   * with its thread deleted).
   */
  threadId?: string;
  /** 2.2.43 (M66 `hh5isgym`): present for a run with a live start-queue entry. */
  queuePosition?: WorkflowRunQueuePosition;
  /** 2.2.43 (M66 `5mi1wft5`): present for a run whose last entry is the trace of an exit without start. */
  queueExit?: WorkflowRunQueueExitTrace;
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
  // 2.1.167 (`get-api-workflow-runs`): no time field of its own — the `runId` encodes the moment the Run was ordered.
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
      /** 2.2.43 (M66 `be15nmos`): queue the start when the repository is busy. */
      queue?: boolean;
    }
  | { id: string; queue?: boolean }
  | { id: string; answer: string; answeredBy?: string; queue?: boolean };

/** The report of a run that is not running, in the runner's handoff shape plus its outcome (M66 `6eai970x`). */
export interface WorkflowRunReportView {
  outcome: 'done' | 'partial' | 'failed';
  summary: string;
  commits: string[];
  decisions: string[];
  conflicts: string[];
  /** 2.1.129 (M66 `6eai970x`): the `reason` of the `end` node a `done` run reached; absent — none. */
  endReason?: string;
}

/**
 * A workflow sub-thread of a run (endpoint `get-api-workflow-runs-id`): a chat
 * thread whose `workflow_step_pin.runPath` is this run's file. The run file
 * carries no thread id (M66 `h1ln6guh`); the threads are found by their pin,
 * and `node` / `path` are the pin's — the `context-agent` node and its instance.
 */
export interface WorkflowRunThread {
  threadId: string;
  title: string | null;
  node: string;
  path: WorkflowInstancePath;
  createdAt: string;
}

/**
 * A node instance of the detail: its state from the run file, plus — for a
 * `commit` node instance that ended with a commit — the SHA of that commit,
 * found by the trailers `C4s-Workflow-Run` + `C4s-Step` (the file holds no SHA).
 */
export interface WorkflowRunDetailInstance extends WorkflowNodeInstanceState {
  commitSha?: string;
}

/**
 * The body's `data` of `GET /api/workflow-runs/:id` (2.1.129): the run file
 * without `settings`, every node instance with its commit SHA where it has one.
 */
export interface WorkflowRunDetail extends Omit<WorkflowRunFile, 'settings' | 'nodes'> {
  nodes: Record<WorkflowInstancePath, WorkflowRunDetailInstance>;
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
  threads: WorkflowRunThread[];
  /** Present when `state` is not `running`. */
  report?: WorkflowRunReportView;
  /** 2.2.43 (M66 `hh5isgym`): present for a run with a live start-queue entry. */
  queuePosition?: WorkflowRunQueuePosition;
  /** 2.2.43 (M66 `5mi1wft5`): present for a run whose last entry is the trace of an exit without start. */
  queueExit?: WorkflowRunQueueExitTrace;
}

/**
 * 2.2.43 (endpoint `get-api-workflow-runs-id`, default view; M66 `hh5isgym`):
 * the body's `data` for a run WITHOUT a file — a queued new start
 * (`deferred`) or the trace of its exit without start (`not-started`). Only
 * the header and the one queue field: no file content, no report, no threads.
 * `createdAt` is the moment the entry was admitted; `input` comes from the
 * entry's payload.
 */
export interface WorkflowRunQueuedDetail {
  id: string;
  workflowProject: string;
  input: WorkflowRunInput;
  createdAt: string;
  state: Extract<WorkflowRunState, 'deferred' | 'not-started'>;
  /** Present with `state: 'deferred'`. */
  queuePosition?: WorkflowRunQueuePosition;
  /** Present with `state: 'not-started'`. */
  queueExit?: WorkflowRunQueueExitTrace;
}

/** One changed file of {@link WorkflowRunDiffResponse}; `from` only for a `renamed` one. */
export interface WorkflowRunDiffFile {
  /** Path relative to the commit repository's root. */
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  from?: string;
  additions: number;
  deletions: number;
}

/**
 * 2.1.129 (dto `workflow-run-diff-response`): the body's `data` of `GET
 * /api/workflow-runs/:id/diff` — the diff of a run or of one of its
 * instances, without the run file and the `workflow-runs` roots.
 */
export interface WorkflowRunDiffResponse {
  /** Unified diff text; absent with `stat=true`. */
  diff?: string;
  files: WorkflowRunDiffFile[];
  /** `true` when an answer over the budget ends on a whole file. */
  truncated: boolean;
  /** The file to continue from with `fromPath`; only with `truncated: true`. */
  nextPath?: string;
}

/**
 * 2.1.134 (dto `workflow-run-overview-response`): one node instance of the
 * overview — its row (`path`, `status`, counters, `size`: characters of its
 * own serialized content, without its children) and, unless `stat`, its
 * content. `items` only with `scope` equal to the container's path;
 * `truncated: true` on an instance that came back without its content.
 */
export interface WorkflowRunOverviewInstance {
  path: WorkflowInstancePath;
  status: WorkflowNodeInstanceStatus;
  attempt?: number;
  round?: number;
  repeats?: number;
  size: number;
  truncated?: boolean;
  result?: Record<string, unknown> | null;
  findings?: WorkflowFinding[];
  items?: unknown[];
}

/**
 * 2.1.134 (dto `workflow-run-overview-response`, spec-operation
 * `get-run-overview`): the projection of a run file. Without `scope` it also
 * carries every other top-level field of the run file but `nodes`,
 * `settings`, `description` and the tree snapshots; with `scope` the header
 * is only `id`, `state` and `cursor`.
 */
export interface WorkflowRunOverviewResponse
  extends Partial<Omit<WorkflowRunFile, 'id' | 'cursor' | 'nodes' | 'settings' | 'description' | 'treeSnapshot' | 'instanceSnapshot'>> {
  id: string;
  /** Derived at the moment of the answer. */
  state: WorkflowRunState;
  /** 2.2.43: optional — absent for a run without a file (a queued new start or an exit trace). */
  cursor?: WorkflowInstancePath | null;
  /** The run's report at a state other than `running`; only without `scope`, only for a run with a file. */
  report?: WorkflowRunReportView;
  /** 2.2.43 (M66 `hh5isgym`): present for a run with a live start-queue entry. */
  queuePosition?: WorkflowRunQueuePosition;
  /** 2.2.43 (M66 `5mi1wft5`): present for a run whose last entry is the trace of an exit without start. */
  queueExit?: WorkflowRunQueueExitTrace;
  /** The instances in scope, in execution order. */
  nodes: WorkflowRunOverviewInstance[];
  /** `true` when something was left out and can be read on. */
  truncated: boolean;
  /** How to read on; only with `truncated: true`. */
  truncationHint?: string;
}

/**
 * 2.2.30 (M66 `r3tnjzdv`): one row of the stage tree built from a run file or
 * from an externally supplied overview projection, in execution order.
 *  - `status`: the instance status verbatim (unknown values included), but a
 *    `running` instance at a run state other than `running` is `interrupted`;
 *  - `label`: from the Presentation of the node type in the description at
 *    `releaseSha`, or the node id when the description cannot be read or the
 *    type is unknown;
 *  - `data`: the instance data the Presentation names; absent when `omitted`
 *    or when there is none;
 *  - `container`: the node is a container;
 *  - `omitted`: the instance was cut by the projection's size budget.
 */
export interface WorkflowStageRow {
  path: WorkflowInstancePath;
  status: string;
  label: string;
  data?: Record<string, unknown>;
  container: boolean;
  omitted: boolean;
}

/**
 * The body's `data` of the `202` of `POST /api/workflow-runs` (dto
 * `workflow-run-started-response`): it comes back before the loop's first
 * step, with the run's workflow thread already made sure of by the start.
 */
export interface WorkflowRunStartResponse {
  /** The run's id: the run file's name without `.json`; for a queued start, the reserved id. */
  id: string;
  /**
   * 2.1.114: the run's workflow thread on this machine — founded at a new run,
   * at a resume found by the run pin or founded anew. 2.2.43: optional — absent
   * for a queued new start.
   */
  threadId?: string;
  /** The state at the moment of the order (the loop already holds the lock, or `deferred`). */
  state: WorkflowRunState;
  /** 2.2.43 (M66 `be15nmos`): present when the start was admitted to the queue — entries ahead of it. */
  deferred?: { ahead: number };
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
  /** 2.2.43 (M66 `ewp8o2w6`): `true` only when this call cancelled the run's queue entry and the run will not start. */
  cancelled?: boolean;
  /** 2.2.43: the entry was already being dequeued, too late to cancel; excludes {@link cancelled}. */
  cancelTooLate?: boolean;
}

/**
 * 2.1.139 (dto `workflow-run-lock-row`, endpoint `get-api-workflow-run-locks`,
 * M66 `wkck84tf`): a row of the read of the run that holds the loop lock in the
 * current project's repository — also a run of a sibling project of that
 * repository. The lock's value is the run id alone; the rest comes from the
 * run file and the run's workflow thread pin. The route's `data` is a list of
 * zero or one row: an empty list means no run is `running`, never a refusal.
 */
export interface WorkflowRunLockRow {
  /** The id of the run that holds the loop lock. */
  runId: string;
  /** The Workflow project whose description the run executes. */
  workflowProject: string;
  /** The project the run runs in — the current one or a sibling of the same repository. */
  projectId: string;
  /** The run's workflow thread on this machine; absent when there is none. */
  threadId?: string;
}
