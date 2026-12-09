/**
 * 2.1.113 — `workflow-tools` — M66's in-process MCP server: the tools of a
 * workflow sub-thread (M66 `vk0kul02`, `4wjznbrz`, `rj12047l`, `8icfbtzp`;
 * mcp-tools `workflow-tools-get-my-step`, `workflow-tools-validate-result`,
 * `workflow-tools-submit-result`, `workflow-tools-get-run-overview`,
 * `workflow-tools-get-run-diff`; 2.1.122, M65 `1zgve19j`: `get_run_input`,
 * the read of the run's input artifact, which replaced `implementation-tools · get_brief`).
 *
 * The thread is pinned (`chat_thread.workflow_step_pin`, M66 `666gobpq`) to
 * `{ runPath, role, stepId?, partId? }`, and the tools know the pin: none takes
 * a run path, a role or a step of its own (`get_run_diff`'s optional `stepId`
 * picks the base of the diff, not the step the thread works on).
 *
 * Mounting (M66 `8icfbtzp`, the only home of the condition): the server is
 * mounted in a turn of a value whose registry row names it in `Serwery`, and
 * only in a thread with `workflow_step_pin` ({@link workflowToolsMountCondition}).
 * 2.1.129 (M66 `8icfbtzp`): a thread pinned to a `context-agent` node
 * (`{ runPath, node, path }`) mounts all six tools ({@link WORKFLOW_TOOLS});
 * the description does not narrow the set. ({@link workflowToolsForRole} is
 * the older per-role-kind set, no longer used for mounting.)
 *
 * The tools are outside the operation catalog and pass the turn's profile gate
 * as tools without a record (M44 `3f5ej79s`). They read the run file from the
 * working tree, from the root of the `workflow-runs` kind resolved from the
 * registry BY KIND (M66 `0funew1v`); none writes it — the loop is its only
 * writer. `submit_result` hands the result to the loop in the server's memory
 * (`../workflows/role-results.ts`, M66 L10 `stke4n4t`).
 */
import { z } from 'zod';
import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { DomainError } from '../services/tags.js';
import type { RootRegistry } from '../roots/registry.js';
import {
  isWorkflowGroup,
  workflowStepsInOrder,
  type WorkflowRunFile,
  type WorkflowStep,
  type WorkflowStepNode,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from '../workflows/declaration.js';
import { WORKFLOW_REGISTRY } from '../workflows/registry.js';
import {
  PENDING_WORKFLOW_RESULTS,
  submitWorkflowResult,
  validateWorkflowResultDraft,
  type PendingWorkflowResults,
  type WorkflowRoleThread,
} from '../workflows/role-results.js';
import {
  readWorkflowRunFile,
  workflowRunIdOfPath,
  workflowRunsRoot,
  WorkflowRunFileError,
  WorkflowRunIdError,
  type WorkflowRunsRoot,
} from '../workflows/run-file.js';
import { commitScopePaths } from '../workflows/posture.js';
import { unitDiff } from '../implementations/unit-diff.js';

export const WORKFLOW_TOOLS_SERVER = 'workflow-tools';

// ── the records' text, verbatim ────────────────────────────────────────────────

export const GET_MY_STEP_DESCRIPTION =
  'Read the step this thread is pinned to: its fields from the workflow plan, its status and round, the open findings addressed to it and, for a writing role, the part you work on. Call it first when you need to re-read your assignment.';
export const VALIDATE_RESULT_DESCRIPTION =
  "Check a draft of your role's result before you submit it, against the same schema and validator submit_result uses. Returns every problem at once; an empty list means submit_result will accept it. Calling it never finishes your step.";
export const SUBMIT_RESULT_DESCRIPTION =
  "Hand your role's result for the pinned step to the workflow loop. This is the only way your work is recorded. The result is validated against your role's schema and the workflow's validator; on error you get every problem at once — fix the result and call again in the same turn. A writing role reporting `finished` without having changed anything in the commit scope during this thread is refused: make the changes you meant to make and submit again, or — if the step really needs no change — submit the same result with `confirmNoChanges: true`.";
export const GET_RUN_OVERVIEW_DESCRIPTION =
  'Read the whole run: every step with its status and round, the decisions taken so far and the open findings. Use it as an assessing role to see where the step you judge sits in the run.';
export const GET_RUN_INPUT_DESCRIPTION =
  "Read the artifact this run works on (its input, e.g. the brief it implements): its kind, project and path, and its content as the workflow reads it. The thread's pin decides which run; you pass nothing.";
export const GET_RUN_DIFF_DESCRIPTION =
  'Read the changes made in the commit scope, without the run file itself. Pass `stepId` to see what one step changed since it started; omit it to see everything the run changed since its base commit. Pass `stat: true` first to get only the list of files with line counts. A diff over the response budget ends on a whole file with `truncated: true` and `nextPath`; call again with `fromPath` set to it to read the rest.';

/** The records' hints: the reads and `validate_result` are read-only and idempotent; `submit_result` is not idempotent. */
const READ_HINTS = { readOnlyHint: true, idempotentHint: true } as const;
const SUBMIT_HINTS = { idempotentHint: false } as const;

/** Every tool of the server, in the order of the `<tooling>` line (`szablon-tooling-workflow-tools`). */
export const WORKFLOW_TOOLS = ['get_my_step', 'validate_result', 'submit_result', 'get_run_input', 'get_run_overview', 'get_run_diff'] as const;
export type WorkflowToolName = (typeof WORKFLOW_TOOLS)[number];

/** The tools every role gets (M66 `rj12047l`). */
const EVERY_ROLE: readonly WorkflowToolName[] = ['get_my_step', 'validate_result', 'submit_result'];
/** The tools the assessing roles get on top. */
const ASSESSING_ROLE: readonly WorkflowToolName[] = ['get_run_overview', 'get_run_diff'];

/**
 * The tools a role mounts, in the `<tooling>` order: every role's three, the
 * assessing roles' two, and the role's `Narzędzia roli` (only names of this
 * server count). `null` — a role the server cannot resolve — gets every role's
 * three alone.
 */
export function workflowToolsForRole(role: Pick<WorkflowRole, 'kind' | 'roleTools'> | null): WorkflowToolName[] {
  const want = new Set<string>(EVERY_ROLE);
  if (role) {
    if (role.kind === 'step-assessing' || role.kind === 'whole-assessing') for (const t of ASSESSING_ROLE) want.add(t);
    for (const t of role.roleTools) want.add(t);
  }
  return WORKFLOW_TOOLS.filter((t) => want.has(t));
}

// ── refusals ──────────────────────────────────────────────────────────────────

/** `get_run_diff` with a `stepId` the run does not have (the record's refusal). */
export const STEP_NOT_FOUND = 'STEP_NOT_FOUND';
/**
 * ASSUMPTION:workflow-tools-refusals — the records name only `STEP_NOT_FOUND`,
 * `RESULT_ALREADY_SUBMITTED` and `NO_CHANGES`; a pin whose `runPath` names no
 * run file is `WORKFLOW_RUN_NOT_FOUND` (the engine's code for an unknown run),
 * a diff of a step that has not entered `writing` (no `baseSha`)
 * `STEP_NOT_STARTED`, and a diff or a result outside a loop's step (no loop
 * holds the thread, e.g. after a restart) `NOT_FOUND`.
 */
export const WORKFLOW_RUN_NOT_FOUND = 'WORKFLOW_RUN_NOT_FOUND';
export const STEP_NOT_STARTED = 'STEP_NOT_STARTED';
/**
 * ASSUMPTION:workflow-tools-refusals — `get_run_input` of a run whose
 * workflow declares no read of its input (`Wejście.read`).
 */
export const RUN_INPUT_UNREADABLE = 'RUN_INPUT_UNREADABLE';

// ── the server ────────────────────────────────────────────────────────────────

export interface WorkflowToolsContext {
  /** The sub-thread — the key of its pending result. */
  threadId: string;
  /** The thread's pin, from `chat_thread.workflow_step_pin`. */
  pin: WorkflowStepPin;
  projectId: string | null;
  /** Absolute project directory — the base of the registry's root directories. */
  projectDir: string;
  /** The project's root registry: the runs root is the one of the `workflow-runs` kind. */
  roots: Pick<RootRegistry, 'byKind' | 'list'>;
  /** Where the loop registered the thread and where `submit_result` hands the result; the process's store by default. */
  results?: PendingWorkflowResults;
  /** The workflow registry, for a thread no loop holds; the engine's by default. */
  registry?: ReadonlyMap<string, WorkflowDeclaration>;
  /** `get_run_diff`'s response budget in characters (default: the discovery core's). */
  diffBudgetChars?: number;
}

function runsRootOf(ctx: WorkflowToolsContext): WorkflowRunsRoot {
  const root = workflowRunsRoot(ctx.projectDir, ctx.roots);
  if (!root) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, 'this project has no root of workflow runs');
  return root;
}

function readPinnedRun(ctx: WorkflowToolsContext): WorkflowRunFile {
  const id = workflowRunIdOfPath(ctx.pin.runPath);
  if (id === null) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, `the pin's runPath '${ctx.pin.runPath}' is not a workflow run file`);
  const file = readWorkflowRunFile(runsRootOf(ctx), id);
  if (!file) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, `the workflow run '${ctx.pin.runPath}' does not exist`);
  return file;
}

/** The role thread the loop registered for this pin; `undefined` when no loop's step holds it. */
function registered(ctx: WorkflowToolsContext): { key: string; thread: WorkflowRoleThread } | undefined {
  return (ctx.results ?? PENDING_WORKFLOW_RESULTS).findByPin(ctx.pin, ctx.projectDir);
}

/**
 * The role of the pin: the one the loop registered, else the declaration's
 * row named by the pin, read through the run file's workflow; `null` when
 * neither resolves.
 */
export function pinnedWorkflowRole(ctx: WorkflowToolsContext): WorkflowRole | null {
  const reg = registered(ctx);
  if (reg) return reg.thread.role;
  try {
    const file = readPinnedRun(ctx);
    const decl = (ctx.registry ?? WORKFLOW_REGISTRY).get(file.workflow);
    return decl?.roles.find((r) => r.name === ctx.pin.role) ?? null;
  } catch {
    return null;
  }
}

/** A step as the role sees it: its id, its own fields, its status, round and open findings. */
function stepView(s: WorkflowStep): Record<string, unknown> {
  return {
    id: s.id,
    ...(s.title !== undefined ? { title: s.title } : {}),
    ...s.fields,
    ...(s.parts ? { parts: s.parts.map((p) => ({ id: p.id, ...p.fields, status: p.status })) } : {}),
    status: s.status,
    round: s.round,
    findings: s.findings.map((f) => ({ from: f.from, text: f.text })),
  };
}

function nodeView(n: WorkflowStepNode): Record<string, unknown> {
  if (isWorkflowGroup(n)) {
    return { id: n.id, ...(n.title !== undefined ? { title: n.title } : {}), ...n.fields, steps: n.steps.map(stepView) };
  }
  return stepView(n);
}

function stepOf(file: WorkflowRunFile, stepId: string): WorkflowStep | undefined {
  return workflowStepsInOrder(file.steps).find((s) => s.id === stepId);
}

export function buildWorkflowToolsServer(ctx: WorkflowToolsContext): CapturedMcpServer {
  const results = ctx.results ?? PENDING_WORKFLOW_RESULTS;
  const ok = (data: unknown, operation: string) => toolSuccess(data, { operation, channel: 'internal', project: ctx.projectId });
  const guarded = (operation: string, run: (args: Record<string, unknown>) => Promise<unknown> | unknown) =>
    async (args: Record<string, unknown>) => {
      try {
        return ok(await run(args), operation);
      } catch (err) {
        if (err instanceof WorkflowRunFileError || err instanceof WorkflowRunIdError) return toolError(err.code, err.message);
        return toolFailure(err);
      }
    };
  const noLoop = () =>
    new DomainError('NOT_FOUND', 'no workflow step waits for a result of this thread', 'the step is over — end your turn');

  const all: Record<WorkflowToolName, ReturnType<typeof mcpTool>> = {
    get_my_step: mcpTool(
      'get_my_step',
      GET_MY_STEP_DESCRIPTION,
      {},
      guarded('get_my_step', () => {
        const file = readPinnedRun(ctx);
        // The planning role has no step yet: the skeleton does not exist.
        if (ctx.pin.stepId === undefined) return null;
        const step = stepOf(file, ctx.pin.stepId);
        if (!step) throw new DomainError(STEP_NOT_FOUND, `the pinned step '${ctx.pin.stepId}' is not in the workflow run`);
        const view = stepView(step);
        if (ctx.pin.partId !== undefined) {
          const part = step.parts?.find((p) => p.id === ctx.pin.partId);
          if (!part) throw new DomainError(STEP_NOT_FOUND, `the pinned part '${ctx.pin.partId}' is not in step '${step.id}'`);
          view.part = { id: part.id, ...part.fields, status: part.status };
        }
        return view;
      }),
      READ_HINTS,
    ),
    validate_result: mcpTool(
      'validate_result',
      VALIDATE_RESULT_DESCRIPTION,
      {
        result: z
          .object({})
          .passthrough()
          .describe('Draft result, in the same shape you would pass to submit_result.'),
      },
      guarded('validate_result', async (args) => {
        const reg = registered(ctx);
        if (!reg) throw noLoop();
        return { problems: await validateWorkflowResultDraft(reg.key, args.result, results) };
      }),
      READ_HINTS,
    ),
    submit_result: mcpTool(
      'submit_result',
      SUBMIT_RESULT_DESCRIPTION,
      {
        result: z
          .object({})
          .passthrough()
          .describe(
            "Your role's result, in the shape given by your role's result schema in the first message of this turn. A writing role sends `status: finished|stopped-early` plus the workflow's own fields; an assessing role sends `verdict` and `findings[]`.",
          ),
        confirmNoChanges: z
          .boolean()
          .optional()
          .default(false)
          .describe('Writing role only. Set to true after a refusal for no changes, when the step really needs no change.'),
      },
      guarded('submit_result', async (args) => {
        const reg = registered(ctx);
        if (!reg) throw noLoop();
        const answer = await submitWorkflowResult(
          ctx.threadId,
          reg.key,
          args.result,
          { confirmNoChanges: args.confirmNoChanges === true },
          results,
        );
        return answer.accepted ? { accepted: true } : { accepted: false, problems: answer.problems };
      }),
      SUBMIT_HINTS,
    ),
    get_run_input: mcpTool(
      'get_run_input',
      GET_RUN_INPUT_DESCRIPTION,
      {},
      guarded('get_run_input', async () => {
        const file = readPinnedRun(ctx);
        const reg = registered(ctx);
        const decl = reg ? reg.thread.decl : (ctx.registry ?? WORKFLOW_REGISTRY).get(file.workflow);
        const read = decl?.workflow?.input?.read;
        if (!read) {
          throw new DomainError(RUN_INPUT_UNREADABLE, `workflow '${file.workflow}' declares no read of its input`);
        }
        const input = { ...file.input };
        const projectDir = reg ? reg.thread.ctx.projectDir : ctx.projectDir;
        const projectId = reg ? reg.thread.ctx.projectId : (ctx.projectId ?? input.projectId);
        return { input, content: await read({ projectId, projectDir, input }) };
      }),
      READ_HINTS,
    ),
    get_run_overview: mcpTool(
      'get_run_overview',
      GET_RUN_OVERVIEW_DESCRIPTION,
      {},
      guarded('get_run_overview', () => {
        const file = readPinnedRun(ctx);
        // The run without `settings` (the record's returns).
        return {
          workflow: file.workflow,
          input: { ...file.input },
          reviewRound: file.reviewRound,
          steps: file.steps.map(nodeView),
          waiting: file.waiting ? { at: file.waiting.at, reason: file.waiting.reason, question: file.waiting.question } : null,
          decisions: file.decisions.map((d) => ({
            at: d.at,
            ...(d.reason !== undefined ? { reason: d.reason } : {}),
            question: d.question,
            answer: d.answer,
            answeredBy: d.answeredBy,
          })),
          done: file.done,
        };
      }),
      READ_HINTS,
    ),
    get_run_diff: mcpTool(
      'get_run_diff',
      GET_RUN_DIFF_DESCRIPTION,
      {
        stepId: z
          .string()
          .optional()
          .describe("Limit the diff to one step, counted from that step's base commit. Omit for the whole run."),
        stat: z.boolean().optional().default(false).describe('Return only `files[]` with line counts, without the diff text.'),
        fromPath: z
          .string()
          .optional()
          .describe('Continue a truncated diff from this file — the `nextPath` of the previous answer.'),
      },
      guarded('get_run_diff', async (args) => {
        const file = readPinnedRun(ctx);
        let base = file.baseSha;
        if (typeof args.stepId === 'string') {
          const step = stepOf(file, args.stepId);
          if (!step) throw new DomainError(STEP_NOT_FOUND, `step '${args.stepId}' is not in the workflow run`, 'pick a step id from get_run_overview, or omit stepId');
          if (step.baseSha === null) throw new DomainError(STEP_NOT_STARTED, `step '${step.id}' has not started: it has no base commit yet`);
          base = step.baseSha;
        }
        // The commit repository and the scope come from the loop holding the thread.
        const reg = registered(ctx);
        if (!reg) throw noLoop();
        const { decl, ctx: wctx } = reg.thread;
        const scope = commitScopePaths(decl, wctx, file.id);
        // The runs root's directory is left out wherever it lies (the run file is never in the diff).
        return unitDiff(wctx.repoRoot, runsRootOf(ctx), base, {
          include: scope.paths,
          stat: args.stat === true,
          fromPath: args.fromPath as string | undefined,
          ...(ctx.diffBudgetChars !== undefined ? { budgetChars: ctx.diffBudgetChars } : {}),
        });
      }),
      READ_HINTS,
    ),
  };

  // M66 `8icfbtzp` (2.1.129): every `context-agent` node gets the same six tools — the description does not narrow
  // them, and the pin `{ runPath, node, path }` names no role whose kind could.
  const tools = WORKFLOW_TOOLS.map((name) => all[name]);
  return createMcpServer({ name: WORKFLOW_TOOLS_SERVER, tools });
}

/**
 * M66 (`8icfbtzp`) — the owner's mount condition, held here alone: the server
 * is mounted only in a thread with `workflow_step_pin`. Absent flag = no pin.
 */
export function workflowToolsMountCondition(turn: { workflowStep?: boolean }): boolean {
  return turn.workflowStep === true;
}

/** What a project context hands the turn of a workflow sub-thread: a fresh server per query. */
export interface WorkflowToolsFactory {
  build(input: { threadId: string; pin: WorkflowStepPin }): CapturedMcpServer;
}
