/**
 * 2.1.193 — M66: what the agent's channel (`dispatch-tools`, `../mcp/dispatch-tools.ts`)
 * and the dispatch index (`./run-dispatch.ts`) need of ONE project's workflow
 * runs, read and acted on in that project's context — the run's project, which
 * may be another project than the turn's (`project` of the tools, the dispatch
 * variant of rule `project-addressing`, M31 `bblc0pf2`).
 *
 *  - `start` — `run_workflow` (spec-operation `run-workflow`, "Kanał agenta"):
 *    a new run, its next run (`new`), a resume or an answer, with the
 *    dispatcher written to the dispatch index (`1o5r047d`) and the answer with
 *    `answeredBy: agent` (`2cfcivj6`). A resume or an answer only of a run
 *    dispatched from the turn's project (`drq85i8v`). Returns once the start is
 *    accepted, before the loop's first node.
 *  - `stop` — `stop_workflow` (spec-operation `stop-workflow`): the stop marker
 *    of the run's loop, only for a run dispatched from the turn's project.
 *  - `overview` — `get_run_overview` (spec-operation `get-run-overview`): the
 *    overview of a run; a run of a project other than the turn's only when it
 *    was dispatched from the turn's project. 2.2.43 (M66 `hh5isgym`): the
 *    header carries `queuePosition` or `queueExit` after `state`/`cursor`; a
 *    run without a file (a queued new start or its exit trace) answers the
 *    header alone.
 *  - `readUpdate` — the run's state and the content of its dispatch message
 *    (`0inanmbo`): project, id, Workflow project, input artifact, state, at
 *    `waiting` the reason and the question, the summary of the report, and the
 *    hint of the answer.
 */
import type { WorkflowRunFile, WorkflowRunOverviewResponse, WorkflowRunReportView, WorkflowRunState } from '../../shared/workflow-runs.js';
import { DomainError } from '../services/tags.js';
import type { Dispatcher } from '../services/dispatch-delivery.js';
import type { DispatchMessageContent } from '../services/dispatch-message.js';
import type { WorkflowDescription } from './description.js';
import { resolveResumedRunDescription } from './run-description.js';
import { isValidWorkflowRunId, readWorkflowRunFile, type WorkflowRunsRoot } from './run-file.js';
import { overviewScope, runOverview } from './run-overview.js';
import {
  requestWorkflowRunStop,
  workflowRunStateOrFileOnly,
  workflowRunStopState,
  type RunQueueReader,
  type RunStopQueueStore,
} from './run-state.js';
import type { WorkflowRunQueueEntry } from './run-queue.js';
import { queuedRunOverview, queueFieldsOfEntry, withOverviewQueueFields, type RunQueueFieldsStore } from './run-queue-fields.js';
import { workflowRunReportOf, type StartedWorkflowRun, type WorkflowLoopMemory } from './loop.js';
import { WorkflowStartQueued, type WorkflowStartProject, type WorkflowStartRequest } from './start.js';
import { assertDispatchedFrom, workflowRunAnswerHint, type WorkflowRunDispatch, type WorkflowRunUpdateRead } from './run-dispatch.js';

export const WORKFLOW_RUN_NOT_FOUND = 'WORKFLOW_RUN_NOT_FOUND';

/** The start of the agent's channel: a new run, or a resume (with an answer) of a run of this project. */
export type AgentWorkflowStartRequest =
  | {
      kind: 'new';
      workflowProject: string;
      input: { kind?: string; projectId: string; path: string };
      settings?: Record<string, unknown>;
      forceNew?: boolean;
    }
  | { kind: 'resume'; id: string; answer?: string };

/** What the agent's start returns: the run's thread once a loop runs it, `deferred` once queued. */
export interface AgentWorkflowStartResult {
  id: string;
  threadId?: string;
  deferred?: { ahead: number };
}

/** What the agent's stop returns (`stop_workflow`). */
export interface WorkflowRunsAgentStopResult {
  id: string;
  state: WorkflowRunState;
  cancelled?: true;
  cancelTooLate?: true;
}

/** What a project hands the agent's channel about its workflow runs. */
export interface WorkflowRunsAgentChannel {
  /** The run's project. */
  readonly projectId: string;
  /**
   * 2.2.43 (M66 `yevhwzus`, `drq85i8v`): the channel always asks to queue — at a busy repository
   * the start is an entry of the start queue, `deferred: { ahead }`, and `threadId` is absent.
   */
  start(request: AgentWorkflowStartRequest, dispatcher: Dispatcher): Promise<AgentWorkflowStartResult>;
  /**
   * 2.2.43 (M66 `ewp8o2w6`): `cancelled` when this call cancelled the run's queue entry,
   * `cancelTooLate` when the head was past its decided start.
   */
  stop(runId: string, turnProjectId: string): Promise<WorkflowRunsAgentStopResult>;
  overview(
    runId: string,
    opts: { scope?: string | string[]; stat: boolean; budgetChars?: number },
    turnProjectId: string,
  ): Promise<WorkflowRunOverviewResponse>;
  /** The run's update for its dispatcher; `gone` when its file no longer exists. */
  readUpdate(runId: string): Promise<WorkflowRunUpdateRead>;
}

export interface WorkflowRunsAgentChannelDeps {
  projectId: string;
  runsRoot: WorkflowRunsRoot;
  project: Pick<WorkflowStartProject, 'repoRootFor' | 'workflowSource'>;
  /**
   * `startWorkflowRun` bound to this project, with the dispatcher of the
   * agent's channel (written by the dispatch index once the start is admitted).
   */
  start: (request: WorkflowStartRequest, dispatcher: Dispatcher) => Promise<StartedWorkflowRun>;
  /** The workspace's dispatch index. */
  dispatch: Pick<WorkflowRunDispatch, 'index'>;
  /**
   * 2.2.43 (M66 `ewp8o2w6`): the start queue, for `stop` — a live entry whose
   * dequeue has not begun is cancelled, also of a run without a file; a trace
   * is left as it is. `onCancelled` delivers the `not-started` message with
   * the reason `cancelled` to the run's dispatcher. Absent — the stop reads
   * the run file alone.
   */
  queue?: {
    store: AgentChannelQueueStore;
    onCancelled?: (entry: WorkflowRunQueueEntry) => void;
  };
  memory?: WorkflowLoopMemory;
}

/**
 * What the agent's channel reads of the start queue: the stop's needs, and for
 * the overview (2.2.43, M66 `hh5isgym`) the place of a live entry and the
 * payload with the refusal of a trace.
 */
export type AgentChannelQueueStore = RunQueueReader & RunStopQueueStore & RunQueueFieldsStore;

function notFound(runId: string): DomainError {
  return new DomainError(WORKFLOW_RUN_NOT_FOUND, `Workflow run ${runId} not found.`, 'pass the `runId` a dispatch returned, with its `project`');
}

/** The run's description as a resume reads it; `null` when it cannot be read. */
async function describe(deps: WorkflowRunsAgentChannelDeps, file: WorkflowRunFile): Promise<WorkflowDescription | null> {
  try {
    const r = await resolveResumedRunDescription(deps.project.workflowSource, file);
    return r.ok ? r.value.description : null;
  } catch {
    return null;
  }
}

/** The derived state (M66 `wkck84tf`); without a commit repository no loop can hold a lock. */
function stateOf(file: WorkflowRunFile, repoRoot: string | null): WorkflowRunState {
  return workflowRunStateOrFileOnly(file, repoRoot);
}

async function reportView(
  deps: WorkflowRunsAgentChannelDeps,
  description: WorkflowDescription | null,
  file: WorkflowRunFile,
  state: Exclude<WorkflowRunState, 'running'>,
  repoRoot: string | null,
): Promise<WorkflowRunReportView> {
  if (!repoRoot) {
    return {
      outcome: 'failed',
      summary: `Workflow ${JSON.stringify(file.workflowProject)} of run ${file.id}: its description or commit repository cannot be read.`,
      commits: [],
      decisions: [],
      conflicts: [],
      ...(file.done && file.endReason ? { endReason: file.endReason } : {}),
    };
  }
  try {
    const report = await workflowRunReportOf(description, file, state, repoRoot, deps.memory);
    return {
      outcome: report.outcome,
      summary: report.summary,
      commits: report.commits,
      decisions: report.decisions,
      conflicts: report.conflicts,
      ...(report.endReason ? { endReason: report.endReason } : {}),
    };
  } catch (err) {
    return {
      outcome: 'failed',
      summary: `The report of workflow run ${file.id} could not be composed (${err instanceof Error ? err.message : String(err)}).`,
      commits: [],
      decisions: [],
      conflicts: [],
    };
  }
}

export function createWorkflowRunsAgentChannel(deps: WorkflowRunsAgentChannelDeps): WorkflowRunsAgentChannel {
  const readFile = (runId: string): WorkflowRunFile | null => (isValidWorkflowRunId(runId) ? readWorkflowRunFile(deps.runsRoot, runId) : null);
  const readRun = async (runId: string) => {
    const file = readFile(runId);
    if (!file) return null;
    const description = await describe(deps, file);
    const repoRoot = description ? deps.project.repoRootFor(description.commitRepository) : null;
    return { file, description, repoRoot, state: stateOf(file, repoRoot) };
  };

  return {
    projectId: deps.projectId,

    async start(request, dispatcher) {
      if (request.kind === 'resume') {
        // `drq85i8v`: only a run dispatched from the turn's project; an unknown run first.
        if (!readFile(request.id)) throw notFound(request.id);
        assertDispatchedFrom(deps.dispatch.index.get(deps.projectId, request.id), dispatcher.project, deps.projectId, request.id);
      }
      const engineRequest: WorkflowStartRequest =
        request.kind === 'new'
          ? {
              kind: 'new',
              workflowProject: request.workflowProject,
              input: { kind: request.input.kind ?? '', projectId: request.input.projectId, path: request.input.path },
              ...(request.settings !== undefined ? { settings: request.settings } : {}),
              ...(request.forceNew ? { forceNew: true } : {}),
              // M66 `vhzwphy5`: `agent` — the dispatcher agent.
              createdBy: 'agent',
              // 2.2.43 (M66 `yevhwzus`): the agent's channel always sets `queue`.
              queue: true,
            }
          : {
              kind: 'resume',
              id: request.id,
              ...(request.answer !== undefined ? { answer: request.answer, answeredBy: 'agent' as const } : {}),
              queue: true,
            };
      try {
        const started = await deps.start(engineRequest, dispatcher);
        return { id: started.id, threadId: started.threadId };
      } catch (err) {
        if (err instanceof WorkflowStartQueued) return { id: err.queued.id, deferred: { ahead: err.queued.deferred.ahead } };
        throw err;
      }
    },

    async stop(runId, turnProjectId) {
      const run = await readRun(runId);
      const queue = deps.queue ?? null;
      // 2.2.43 (M66 `ewp8o2w6`): a run without a file is one of the start queue — a live entry or a trace.
      if (!run && !(isValidWorkflowRunId(runId) && queue?.store.lastEntryOf(deps.projectId, runId))) throw notFound(runId);
      // `drq85i8v`: the dispatch index row lives as long as the trace, so a repeated stop of a
      // cancelled new start passes this check and returns the same state.
      assertDispatchedFrom(deps.dispatch.index.get(deps.projectId, runId), turnProjectId, deps.projectId, runId);
      const repoRoot = run ? run.repoRoot : (queue?.store.queueKeyOf(deps.projectId) ?? null);
      const outcome = requestWorkflowRunStop(
        repoRoot,
        runId,
        queue ? { queue: queue.store, projectId: deps.projectId, ...(queue.onCancelled ? { onCancelled: queue.onCancelled } : {}) } : null,
      );
      const queued = queue ? { queue: queue.store, projectId: deps.projectId, runId } : null;
      // Without a file the run was found by its queue entries above, so its state is read from
      // them even with no queue key (no lock to read): a cancel that happened never ends in
      // WORKFLOW_RUN_NOT_FOUND. A cancelled head in dequeue reads as cancelled, not `deferred`.
      const state = workflowRunStopState(run ? run.file : null, repoRoot, queued) ?? (run ? stateOf(run.file, null) : 'not-started');
      return { id: runId, state, ...outcome };
    },

    async overview(runId, opts, turnProjectId) {
      const file = readFile(runId);
      const queue = deps.queue ?? null;
      // 2.2.43 (M66 `hh5isgym`): the run's last start-queue entry — a live one or a trace.
      const last = queue && isValidWorkflowRunId(runId) ? queue.store.lastEntryOf(deps.projectId, runId) : null;
      if (!file && !last) throw notFound(runId);
      // `drq85i8v`: a read of a run of the turn's project needs no dispatch. The dispatch index
      // row of a new start lives as long as its trace (`5mi1wft5`), so the dispatcher of
      // another project reads the trace too; no exception for a queue entry.
      if (turnProjectId !== deps.projectId) {
        assertDispatchedFrom(deps.dispatch.index.get(deps.projectId, runId), turnProjectId, deps.projectId, runId);
      }
      if (!file) {
        // No instance lies in any scope of a run without a file: the refusals of `scope` stay.
        overviewScope({ id: runId, nodes: {} }, opts.scope);
        return queuedRunOverview(runId, last!, queue!.store);
      }
      // The refusals of `scope` come before the state and the report are read.
      overviewScope(file, opts.scope);
      const description = await describe(deps, file);
      const repoRoot = description ? deps.project.repoRootFor(description.commitRepository) : null;
      // 2.2.43 (M66 `wkck84tf`): a run with a file and a live entry (a queued resume) is `deferred`.
      const state = workflowRunStateOrFileOnly(file, repoRoot, queue ? { queue: queue.store, projectId: deps.projectId } : null);
      const report = opts.scope === undefined && state !== 'running' ? await reportView(deps, description, file, state, repoRoot) : undefined;
      const overview = runOverview(file, {
        ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
        stat: opts.stat,
        channel: 'internal',
        state,
        ...(report !== undefined ? { report } : {}),
        ...(opts.budgetChars !== undefined ? { budgetChars: opts.budgetChars } : {}),
        addressArgs: { project: deps.projectId, runId },
      });
      return queue ? withOverviewQueueFields(overview, queueFieldsOfEntry(queue.store, last)) : overview;
    },

    async readUpdate(runId) {
      const run = await readRun(runId);
      if (!run) return { kind: 'gone' };
      const { file, description, repoRoot, state } = run;
      // A loop runs the run: no message is due, its own exit delivers.
      if (state === 'running') return { kind: 'running' };
      // 2.2.43 (M66 `wkck84tf`): a queued run has no message due yet; the delivery of an exit
      // without start comes with the start queue.
      if (state === 'deferred' || state === 'not-started') return { kind: 'running' };
      const report = await reportView(deps, description, file, state, repoRoot);
      const content: DispatchMessageContent = {
        sourceKind: 'local-run',
        project: deps.projectId,
        runId: file.id,
        workflow: file.workflowProject,
        artifact: file.input.path,
        state,
        ...(state === 'waiting' && file.waiting ? { reason: file.waiting.reason, question: file.waiting.question } : {}),
        reportSummary: report.summary,
        answerHint: workflowRunAnswerHint(deps.projectId, file.id, state),
      };
      return { kind: 'state', state, content };
    },
  };
}

/**
 * `zy9c8p6x`: the update of a run read from its file alone — a project with no
 * ready context after a restart, where no loop runs: a run neither `waiting`
 * nor `done` is `interrupted`. Its description is not read here, so the
 * summary of the report is the one the file alone gives, with the way to the
 * full report (`get_run_overview`).
 */
export function runUpdateFromFile(projectId: string, file: WorkflowRunFile | null): WorkflowRunUpdateRead {
  if (!file) return { kind: 'gone' };
  const state: Exclude<WorkflowRunState, 'running'> = file.done ? 'done' : file.waiting ? 'waiting' : 'interrupted';
  return {
    kind: 'state',
    state,
    content: {
      sourceKind: 'local-run',
      project: projectId,
      runId: file.id,
      workflow: file.workflowProject,
      artifact: file.input.path,
      state,
      ...(state === 'waiting' && file.waiting ? { reason: file.waiting.reason, question: file.waiting.question } : {}),
      reportSummary: fileOnlySummary(projectId, file, state),
      answerHint: workflowRunAnswerHint(projectId, file.id, state),
    },
  };
}

function fileOnlySummary(projectId: string, file: WorkflowRunFile, state: Exclude<WorkflowRunState, 'running'>): string {
  const ended =
    state === 'done'
      ? `ended${file.endReason ? ` (${file.endReason})` : ''}`
      : state === 'waiting'
        ? 'waits for an answer'
        : 'was interrupted by a restart of the server';
  return `Workflow ${JSON.stringify(file.workflowProject)} of run ${file.id} ${ended}; the full report is read with get_run_overview (project ${JSON.stringify(projectId)}, runId ${JSON.stringify(file.id)}).`;
}
