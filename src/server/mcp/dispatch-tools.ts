/**
 * 2.1.193 — `dispatch-tools` — M66's in-process MCP server: the agent of a
 * turn starts, resumes, answers, stops and reads workflow runs in the projects
 * of the workspace (M66 `vk0kul02`, `8icfbtzp`, `ave6h23p`, `drq85i8v`;
 * mcp-tools `dispatch-tools-run-workflow`, `dispatch-tools-stop-workflow`,
 * `dispatch-tools-get-run-overview`).
 *
 * The three tools are the `internal` channel of the operations `run_workflow`,
 * `stop_workflow` and `get_run_overview`, with an explicit `project` by the
 * dispatch variant of rule `project-addressing` (M43 `cvxpoeqm`, M31
 * `bblc0pf2`): absent or the current project — this project; another — the
 * project must be one of the workspace (`PROJECT_NOT_IN_WORKSPACE`), its build
 * is waited for, it is never activated (`PROJECT_NOT_READY`), and the work runs
 * in its context.
 *
 *  - `run_workflow` returns as soon as the start is accepted, before the loop's
 *    first node: `{ project, runId, threadId?, deferred? }` (2.2.43: at a busy
 *    repository the start is queued, `deferred: { ahead }`). A new run writes its
 *    dispatcher — the turn's project and its top-level thread — to the dispatch
 *    index, so every `waiting` and every end of the run comes back to this
 *    thread as a dispatch message (`0inanmbo`). An answer is written with
 *    `answeredBy: agent`. No `draft`, no `releaseSha`.
 *  - `stop_workflow` — `{ project, runId, state }`.
 *  - `get_run_overview` — the overview with `project` in the envelope.
 *
 * A resume, an answer, a stop — and a read of a run of another project — only
 * of a run dispatched from the turn's project: otherwise
 * `WORKFLOW_RUN_NOT_DISPATCHED` (`drq85i8v`).
 *
 * Mounting (2.2.8, M66 `8icfbtzp`, M44 `7q3ny9bb`): the server mounts when a
 * tool of it is left in the turn. `run_workflow` and `stop_workflow` take the
 * cell `workflow-runs:dispatch`, which the plan-mode, workflow sub-thread and
 * delegated-thread modifiers subtract; `get_run_overview` is a companion of
 * `run_workflow`. 2.2.18 (M05 `iatop5pj`, M77 `v11xnvt3`): the `chat` row
 * has the cell in `others`, so whether a turn has the tools is decided by
 * level 1 — the project type's mode of `workflow-runs:dispatch` toward others
 * (an Agent project: yes, with `project` and `workflowProject` declared; a
 * type whose mode is `none`, e.g. `spec`: no). The relation is never read for
 * presence (M77 `n9aokqj2`).
 *
 * Call checks (2.2.8, M66 `8icfbtzp`, `drq85i8v`, `35o2s4hr`; M77 `n9aokqj2`,
 * `3wkpfj2n`): every call first evaluates its target parameters through the
 * turn's access evaluation ({@link DispatchToolsContext.admitCall}, over
 * `evaluateOperationCall`) — `run_workflow`'s `workflowProject` →
 * `workflow:dispatch` toward the Workflow project, `project` naming another
 * project → `workflow-runs:dispatch` toward it (also for `stop_workflow`), and
 * `get_run_overview`'s foreign `project` → `workflow-run-states:read` (2.2.30,
 * M66 `7w38upm7`: the overview reads a run's state, not project content). The
 * tool is in the turn when `workflow-run-states:read` passes the row's cell
 * filter and the turn modifiers, as a companion of `run_workflow`. The refusal is
 * `ACCESS_DENIED`, before the admissibility step of the target project (M31
 * `bblc0pf2`, `PROJECT_NOT_IN_WORKSPACE` / `PROJECT_NOT_READY`) and before the
 * dispatcher check (`WORKFLOW_RUN_NOT_DISPATCHED`, unchanged).
 */
import { z } from 'zod';
import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolFailure, toolSuccess } from '../operations/envelope.js';
import { DomainError } from '../services/tags.js';
import type { DispatchTarget } from '../workspace/project-addressing.js';
import type { AgentWorkflowStartRequest, WorkflowRunsAgentChannel } from '../workflows/run-agent-channel.js';

export const DISPATCH_TOOLS_SERVER = 'dispatch-tools';

/** Every tool of the server, in the order of the `<tooling>` line (`szablon-tooling-dispatch-tools`). */
export const DISPATCH_TOOLS = ['run_workflow', 'stop_workflow', 'get_run_overview'] as const;

// ── the records' text, verbatim ────────────────────────────────────────────────

export const DISPATCH_RUN_WORKFLOW_DESCRIPTION =
  "Starts a workflow run in a project of this workspace, resumes one, or answers the question it is waiting on. The run executes locally, on this machine, in the version of the Workflow project's latest release. When the repository is busy, the run is queued and starts by itself when it frees up; the call returns `deferred` with the number of runs ahead. Every outcome still comes back to this thread as a message — including a run that could not start from the queue. Do not wait and do not poll: every `waiting` and the end of the run come back the same way. To start, pass `workflowProject` and `input`; to resume or answer, pass `runId`, and `answer` when the run is waiting on a question. You can resume, answer or stop only runs dispatched from this project. A project that needs activation is refused with PROJECT_NOT_READY: tell the user, you do not activate another project.";
export const DISPATCH_STOP_WORKFLOW_DESCRIPTION =
  "Stops a workflow run dispatched from this project at the next checkpoint of its loop, or removes it from the queue when it has not started yet. A stopped run becomes interrupted and can be resumed with run_workflow and its `runId`; a run that is neither running nor waiting in the queue is returned unchanged with its state. If the response has `cancelTooLate` instead of `cancelled`, the run has already started and will be interrupted; its Run update arrives as `interrupted`. Stop a run only when the user asks for it or when the run's result is no longer needed.";
export const DISPATCH_GET_RUN_OVERVIEW_DESCRIPTION =
  'Read a workflow run by its id — a run this project dispatched, or any run of this project: its state, the question it is waiting on, its report, and its node instances. Start with `stat: true`: every node instance in execution order with its `path`, `status` and `size`, without results. Then read what you need with `scope` — one instance path or a list of them. Instances past the response budget come back without content, marked `truncated: true`, and `truncationHint` gives the ready `scope` list to read them next. You do not need it to learn that a run you dispatched is waiting or finished: that comes to this thread as a message.';

const PROJECT_DESCRIPTION = 'Id of the workspace project the run belongs to. Defaults to the current project.';

/** The records' hints: `run_workflow` none; `stop_workflow` idempotent; `get_run_overview` read-only and idempotent. */
const STOP_HINTS = { idempotentHint: true } as const;
const READ_HINTS = { readOnlyHint: true, idempotentHint: true } as const;

/** The refusal of a malformed call — the tool's own arguments. */
export const INVALID_ARGS = 'INVALID_ARGS';

export interface DispatchToolsContext {
  /** The turn's project — the dispatcher's project. */
  projectId: string;
  /** The turn's top-level thread — the dispatcher's thread. */
  threadId: string;
  /** The dispatch variant of the project-addressing executor (`CrossProjectReader.dispatch`). */
  dispatchIn: <T>(project: string | undefined, call: (target: DispatchTarget) => Promise<T>) => Promise<T>;
  /** The workflow runs of the current project; `null` when it has no root of the `workflow-runs` kind. */
  ownRuns: WorkflowRunsAgentChannel | null;
  /** `get_run_overview`'s response budget in characters (default: the discovery core's). */
  overviewBudgetChars?: number;
  /**
   * 2.1.199 (M05 `snotvxlk`): the EFFECTIVE plan mode of the turn the server is
   * built for, fixed once at the turn's start by the turn handler. Absent
   * (rigs) = `false`.
   *
   * 2.2.18 (M44 `sf7rtxwi`): `run_workflow` makes no decision by the turn's
   * plan mode any more — the plan-mode modifier removes the tool from a turn
   * in plan mode, so no handler here reads this field. It stays only as a
   * fact of the turn handed on to the server.
   */
  turnPlanMode?: boolean;
  /**
   * 2.2.8 (M66 `drq85i8v`, M77 `n9aokqj2`): the turn's call check of an
   * operation's target parameters (levels 1–5, with the turn's row and
   * modifiers); throws `ACCESS_DENIED` (`AccessDeniedError`). Called before
   * the project addressing and the dispatcher check. Absent (rigs) = nothing
   * is evaluated here.
   */
  admitCall?: (operation: DispatchToolName, args: Readonly<Record<string, unknown>>) => void;
}

export type DispatchToolName = (typeof DISPATCH_TOOLS)[number];

/** The workflow runs of the target project, or the refusal for a project that has none. */
function runsOf(ctx: DispatchToolsContext, target: DispatchTarget): WorkflowRunsAgentChannel {
  const runs = target.foreign ? (target.context.workflowRunsAgentChannel ?? null) : ctx.ownRuns;
  if (!runs) {
    throw new DomainError(
      'WORKFLOW_NOT_FOUND',
      `project '${target.projectId}' has no workflow runs: workflow runs start only in a project with a root of workflow runs`,
      'pass `project` of a project where workflow runs start',
    );
  }
  return runs;
}

const projectArg = (args: Record<string, unknown>): string | undefined =>
  typeof args.project === 'string' && args.project !== '' ? args.project : undefined;

/** `run_workflow`'s arguments → the start, or the refusal of a malformed combination. */
export function runWorkflowRequest(args: Record<string, unknown>): AgentWorkflowStartRequest {
  const has = (k: string) => args[k] !== undefined;
  if (has('draft') || has('releaseSha')) {
    throw new DomainError(INVALID_ARGS, 'run_workflow takes no `draft` and no `releaseSha`: the run executes the latest release of the Workflow project.');
  }
  if (has('runId')) {
    for (const k of ['workflowProject', 'input', 'settings', 'new']) {
      if (has(k)) throw new DomainError(INVALID_ARGS, `\`${k}\` goes with a new run, not with \`runId\`.`, 'pass `runId` (and `answer`) to resume, or `workflowProject` and `input` to start');
    }
    if (typeof args.runId !== 'string' || args.runId === '') throw new DomainError(INVALID_ARGS, '`runId` must be a non-empty string.');
    if (has('answer') && (typeof args.answer !== 'string' || args.answer.trim() === '')) {
      throw new DomainError(INVALID_ARGS, '`answer` must be a non-empty string.');
    }
    return { kind: 'resume', id: args.runId, ...(typeof args.answer === 'string' ? { answer: args.answer } : {}) };
  }
  if (has('answer')) throw new DomainError(INVALID_ARGS, '`answer` goes only with `runId`.', 'pass the `runId` of the waiting run');
  if (typeof args.workflowProject !== 'string' || args.workflowProject === '') {
    throw new DomainError(INVALID_ARGS, 'give `workflowProject` and `input` to start a run, or `runId` to resume one.');
  }
  const input = args.input as Record<string, unknown> | undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.path !== 'string' || input.path === '') {
    throw new DomainError(INVALID_ARGS, '`input` must be an object with the artifact\'s `path`, e.g. { "kind": "plans", "path": "<plan file>" }.');
  }
  if (input.kind !== undefined && (typeof input.kind !== 'string' || input.kind === '')) {
    throw new DomainError(INVALID_ARGS, '`input.kind` must be a non-empty string.');
  }
  if (input.projectId !== undefined && (typeof input.projectId !== 'string' || input.projectId === '')) {
    throw new DomainError(INVALID_ARGS, '`input.projectId` must be a non-empty string.');
  }
  const settings = args.settings;
  if (settings !== undefined && (!settings || typeof settings !== 'object' || Array.isArray(settings))) {
    throw new DomainError(INVALID_ARGS, '`settings` must be an object of setting key to value.');
  }
  return {
    kind: 'new',
    workflowProject: args.workflowProject,
    input: {
      ...(typeof input.kind === 'string' ? { kind: input.kind } : {}),
      // The artifact's project: given, else the run's project (filled by the caller).
      projectId: typeof input.projectId === 'string' ? input.projectId : '',
      path: input.path,
    },
    ...(settings !== undefined ? { settings: { ...(settings as Record<string, unknown>) } } : {}),
    ...(args.new === true ? { forceNew: true } : {}),
  };
}

export function buildDispatchToolsServer(ctx: DispatchToolsContext): CapturedMcpServer {
  const guarded = (operation: string, run: (args: Record<string, unknown>) => Promise<{ project: string; data: unknown }>) =>
    async (args: Record<string, unknown>) => {
      try {
        const { project, data } = await run(args);
        return toolSuccess(data, { operation, channel: 'internal', project });
      } catch (err) {
        return toolFailure(err);
      }
    };

  const runWorkflowTool = mcpTool(
    'run_workflow',
    DISPATCH_RUN_WORKFLOW_DESCRIPTION,
    // A loose object: `draft` or `releaseSha` given by the agent is refused, not stripped.
    z
      .object({
        project: z.string().optional().describe(PROJECT_DESCRIPTION),
        workflowProject: z
          .string()
          .optional()
          .describe('Id of the Workflow project whose workflow to run, from the workflow registry. Required without `runId`; not together with it.'),
        input: z
          .object({})
          .passthrough()
          .optional()
          .describe(
            'Input of the workflow, in the shape its input declaration expects, e.g. { "kind": "plans", "path": "<plan file>" }. Required without `runId`; not together with it.',
          ),
        settings: z
          .object({})
          .passthrough()
          .optional()
          .describe(
            "Values of the workflow's declared settings, as an object of setting key to value. Pass only values the user asks for; an omitted key takes the workflow's default. Not together with `runId`.",
          ),
        new: z.boolean().optional().describe('Start another run for this input instead of the one already recorded for it. Not together with `runId`.'),
        runId: z
          .string()
          .optional()
          .describe('Id of a run dispatched from this project, to resume it. Not together with `workflowProject`, `input`, `settings` or `new`.'),
        answer: z
          .string()
          .optional()
          .describe('Your answer to the question the run is waiting on. Only with `runId`, and only when the run is waiting.'),
      })
      .loose() as unknown as Record<string, unknown>,
    guarded('run_workflow', async (args) => {
      // 2.2.18 (M44 `sf7rtxwi`): no plan-mode step — the plan-mode turn
      // modifier takes `workflow-runs:dispatch` off a turn in effective plan
      // mode, so the tool is not declared there and has no plan-mode refusal.
      const request = runWorkflowRequest(args);
      // 2.2.8 (M66 `8icfbtzp`, `drq85i8v`, `35o2s4hr`): `workflowProject` →
      // `workflow:dispatch`, a foreign `project` → `workflow-runs:dispatch`;
      // `ACCESS_DENIED` before the admissibility step and the dispatcher check.
      ctx.admitCall?.('run_workflow', args);
      return ctx.dispatchIn(projectArg(args), async (target) => {
        const runs = runsOf(ctx, target);
        // The input artifact's project defaults to the run's project.
        const req: AgentWorkflowStartRequest =
          request.kind === 'new' && request.input.projectId === ''
            ? { ...request, input: { ...request.input, projectId: target.projectId } }
            : request;
        const started = await runs.start(req, { project: ctx.projectId, threadId: ctx.threadId });
        // 2.2.43 (M66 `yevhwzus`): the channel always queues at a busy repository — then
        // `deferred: { ahead }` and no `threadId` until the run leaves the queue.
        return {
          project: target.projectId,
          data: {
            project: target.projectId,
            runId: started.id,
            ...(started.threadId !== undefined ? { threadId: started.threadId } : {}),
            ...(started.deferred !== undefined ? { deferred: { ahead: started.deferred.ahead } } : {}),
          },
        };
      });
    }),
    {},
  );

  const stopWorkflowTool = mcpTool(
    'stop_workflow',
    DISPATCH_STOP_WORKFLOW_DESCRIPTION,
    {
      project: z.string().optional().describe(PROJECT_DESCRIPTION),
      runId: z.string().describe('Id of a run dispatched from this project.'),
    },
    guarded('stop_workflow', async (args) => {
      // 2.2.8 (M66 `drq85i8v`): a foreign `project` → `workflow-runs:dispatch` first.
      ctx.admitCall?.('stop_workflow', args);
      return ctx.dispatchIn(projectArg(args), async (target) => {
        const stopped = await runsOf(ctx, target).stop(String(args.runId), ctx.projectId);
        return {
          project: target.projectId,
          data: {
            project: target.projectId,
            runId: stopped.id,
            state: stopped.state,
            // 2.2.43 (M66 `ewp8o2w6`): the cancel of a queue entry, or too late to cancel.
            ...(stopped.cancelled ? { cancelled: true } : {}),
            ...(stopped.cancelTooLate ? { cancelTooLate: true } : {}),
          },
        };
      });
    }),
    STOP_HINTS,
  );

  const getRunOverviewTool = mcpTool(
    'get_run_overview',
    DISPATCH_GET_RUN_OVERVIEW_DESCRIPTION,
    {
      project: z.string().optional().describe(PROJECT_DESCRIPTION),
      runId: z.string().describe('Id of the run.'),
      scope: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe(
          'Instance path prefix, or a list of them, e.g. `stages[1]/executor`. An instance is in scope when its path equals the prefix or continues it with `/` or `[`. Returns the instances in scope of any prefix, with the run header cut down to `id`, `state` and `cursor`. Omit for the whole run.',
        ),
      stat: z
        .boolean()
        .optional()
        .default(false)
        .describe('Return only the instance rows (`path`, `status`, `size`, counters) without their content.'),
    },
    guarded('get_run_overview', async (args) => {
      // 2.2.30 (M66 `drq85i8v`, `7w38upm7`): reading the overview of a run of a
      // foreign `project` → `workflow-run-states:read` first (`ACCESS_DENIED`),
      // then the admissibility step, then the dispatcher check.
      ctx.admitCall?.('get_run_overview', args);
      return ctx.dispatchIn(projectArg(args), async (target) => {
        const scope = typeof args.scope === 'string' || Array.isArray(args.scope) ? (args.scope as string | string[]) : undefined;
        const overview = await runsOf(ctx, target).overview(
          String(args.runId),
          {
            ...(scope !== undefined ? { scope } : {}),
            stat: args.stat === true,
            ...(ctx.overviewBudgetChars !== undefined ? { budgetChars: ctx.overviewBudgetChars } : {}),
          },
          ctx.projectId,
        );
        // mcp-tool `dispatch-tools-get-run-overview`: `project` in the envelope.
        return { project: target.projectId, data: { project: target.projectId, ...overview } };
      });
    }),
    READ_HINTS,
  );

  return createMcpServer({ name: DISPATCH_TOOLS_SERVER, tools: [runWorkflowTool, stopWorkflowTool, getRunOverviewTool] });
}

/** What a project context hands the turn: a fresh `dispatch-tools` server for one top-level thread. */
export interface DispatchToolsFactory {
  /**
   * `turnPlanMode` — the turn's effective plan mode, fixed at the turn's start
   * (M05 `snotvxlk`), handed on to {@link DispatchToolsContext.turnPlanMode}.
   * Since 2.2.18 (M44 `sf7rtxwi`) `run_workflow` decides nothing by it (the
   * plan-mode modifier removes the tool); it is passed on only as a fact of
   * the turn.
   */
  build(threadId: string, turnPlanMode: boolean, turn?: DispatchToolsTurn): CapturedMcpServer;
}

/** 2.2.8: what the turn hands the server it builds — the call check bound to the turn. */
export interface DispatchToolsTurn {
  admitCall?: (operation: DispatchToolName, args: Readonly<Record<string, unknown>>) => void;
}
