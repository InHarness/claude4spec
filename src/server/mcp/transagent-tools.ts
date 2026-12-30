/**
 * 0.1.69 Transagents — `transagent-tools` MCP server.
 *
 * Single tool `runTransagent`: delegate a unit of work to a hidden CHILD thread
 * ("banka") of the SAME spec, running in a chosen `contextType`. The child runs
 * a full turn (side-effecting artifacts, live stream into the parent panel) and
 * returns ONLY a `summary` to the parent LLM's context — keeping the parent's
 * context budget free of the child's full transcript.
 *
 * 2.1.18 (M46 `9w7zk9as`): one banka in flight at a time, not one per parent
 * turn — further calls in the same turn go through once the previous one has
 * returned (the dispatcher serializes them). A series of bubbles is composed by
 * the orchestrator from the lists below and this blocking call; there is no
 * `run_series` tool.
 *
 * Per-request instance (like `plan-tools` / `brief-tools`): `parentThreadId` and
 * the `dispatcher` are captured from the parent turn. 2.2.8 (M46 `exchr4q9`,
 * M44 `7q3ny9bb`): `runTransagent` is in a turn whose row has the cell
 * `threads:dispatch` (`chat`; no value of a Codebase project has it), and the
 * delegated-thread, workflow sub-thread and consultation-turn modifiers
 * subtract it — the depth guard (recursion depth 1) enforced at turn assembly.
 * The lists are companions of `spawn_child_turn`; the server mounts when a
 * tool of it is left.
 *
 * 2.1.18 (M44 `3f5ej79s`, M23 `m23mcp01`) — the same server also carries the
 * orchestrator's list of the patch set, `list_patches` (owned by M23, grouped
 * here only because the top-level chat thread is its sole consumer: it builds a
 * series queue from it — 2.2.47 (M46 `9w7zk9as`): the `pending` patches — and
 * re-lists them after every banka to read each patch's state). The
 * patch thread, closed on one `patch_path`, never sees it — it has no
 * `transagent-tools` at all.
 *
 * 2.1.18 (M10 `m10mcp00`, M44 `3f5ej79s`) — and `list_plans`, owned by M10: the
 * set of plans the orchestrator picks a `planPath` for a banka from. `plan-tools`
 * still carries no list on a thread — the agent editing a plan sees only its own.
 *
 * 2.1.151 (M21 `01ytpznn`) — `list_briefs` is no longer a position of this
 * server: it moved to `brief-tools`, mounted on every `codebase_chat` thread.
 *
 * Read-only cross-spec counterpart: `c4s-tools` (consults a DIFFERENT spec).
 */

import { createMcpServer, mcpTool, type CapturedMcpServer, type McpToolDefinition } from '../plugin-runtime/index.js';
import { z } from 'zod';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { DEFAULT_LIMITS, paginate } from '../discovery/pagination.js';
import { toIso } from '../services/artifact-content.js';
import type { PatchService } from '../services/patch.js';
import type { PlanService } from '../services/plan.js';
import {
  ResumeConfigLockedError,
  TRANSAGENT_CONTEXT_TYPES,
  TransagentTurnFailedError,
  type TransagentContextType,
  type TransagentDispatcher,
} from '../services/transagent-dispatcher.js';
import { ProjectAddressingError } from '../workspace/project-addressing.js';
import { AccessDeniedError } from '../access/access-denied.js';
import { DomainError } from '../services/tags.js';
import { AgentTurnError } from '../../shared/agent-turn.js';
import { REASONING_LEVELS, type ReasoningLevel } from '../../core/agent/models.js';
import { PATCH_STATES, type PatchState } from '../../shared/root-kinds.js';

/**
 * 2.1.199 (M46, rule `plan-mode-delegation`) — the `planMode` parameter text of
 * `runTransagent`, verbatim from the specification.
 */
export const PLAN_MODE_PARAM_DESCRIPTION =
  'Plan mode of a new delegated thread: its turns run with the plan-mode tool posture and get a plan-mode section in their system prompt; the posture is described in one place, not here. ' +
  "Ignored on continuation, where the thread keeps its own plan mode, and never inherited from this thread: the delegated turn is a separate run, and keeping that boundary is a claude4spec decision, not the adapter library's. " +
  'When this turn runs in plan mode, a new delegated thread requires `planMode: true` (unless the chosen value is pinned to plan mode); ' +
  'otherwise the call is refused with `PLAN_MODE_DELEGATION_DENIED` before anything is created — to consult a project, use `ask`. ' +
  "Honoured when the chosen value's row allows the plan posture; otherwise `planMode: true` is refused with `PLAN_MODE_UNAVAILABLE`.";

/** Tool name as the SDK reports it (`mcp__<server>__<tool>`) — used by the
 *  agent-turn loop to correlate the tool_use event with the dispatcher. */
export const TRANSAGENT_TOOL_FULL_NAME = 'mcp__transagent-tools__runTransagent';

export interface TransagentToolsContext {
  parentThreadId: string;
  dispatcher: TransagentDispatcher;
  /**
   * 2.1.18 — the patch set behind `list_patches`. Optional only for rigs that
   * exercise `runTransagent` alone; the turn handler always passes it.
   */
  patches?: Pick<PatchService, 'listPatches'>;
  /**
   * 2.1.18 — the plan set behind `list_plans`. Optional only for rigs that
   * exercise `runTransagent` alone; the turn handler always passes it.
   */
  plans?: Pick<PlanService, 'listPlans'>;
  /** The project `list_patches` / `list_plans` answer for — the response-size ring's key. */
  projectId?: string | null;
  /**
   * 2.1.121 (M46 `qq84x14h`) — the project has the capability `pages`. Without it
   * the server carries no `list_patches`: the `patch` branch of the dispatcher
   * does not exist in such a project (Codebase). Absent = yes.
   */
  hasPages?: boolean;
  /**
   * 2.1.176 (M10 `sr593wes`) — the project has the capability `plans`: every
   * plan operation, `list_plans` included, follows it, not `pages`. Absent = yes.
   */
  hasPlans?: boolean;
  /**
   * 2.2.8 (M77 `n9aokqj2`, brief §5.4) — `threads:dispatch` toward others passes
   * presence evaluation in this turn: the declaration has the `project`
   * parameter. Absent = no.
   */
  crossProjectTransagent?: boolean;
  /**
   * 2.1.193 (M46 `qq84x14h`) — the values open to delegation in the current
   * project: the `contextType` enum. Absent = the whole closed set.
   */
  contextTypes?: readonly TransagentContextType[];
}

/** Tool names this server can carry, in registration order. */
export const TRANSAGENT_TOOL_NAMES = ['runTransagent', 'list_patches', 'list_plans'] as const;

export function buildTransagentToolsServer(ctx: TransagentToolsContext): CapturedMcpServer {
  const offered = ctx.contextTypes && ctx.contextTypes.length > 0 ? ctx.contextTypes : TRANSAGENT_CONTEXT_TYPES;
  const contextTypeEnum = [...offered] as [TransagentContextType, ...TransagentContextType[]];
  const runTransagent = mcpTool(
    'runTransagent',
    [
      'Delegate work to a delegated thread running in a chosen `contextType` — in this project, or, when',
      'the `project` parameter is offered, in another workspace project. The delegated thread is a',
      'regular, visible chat thread of the project it lives in, with its own skill, MCP set and UI binding,',
      'and it produces side-effecting artifacts — a plan, a patch or a brief — or a release of its project.',
      "The delegated thread may release its own project on the human's consent quoted in `message`; that",
      'consent may leave the release name and description to the delegated thread. A workflow node\'s',
      "instruction is not a human's consent and is never quoted as one. The call blocks until the delegated",
      'turn completes and returns its summary; the turn streams live into a panel in this conversation,',
      'and questions the delegated agent asks reach the user there. Only the summary and the path of the',
      "turn's artifact re-enter this conversation — the full transcript stays in the delegated thread.",
      'It delegates work, not questions: to consult a peer project, use `ask`.',
      'The `message` is the instruction for the delegated thread — what it is to do, and what this',
      'conversation has established that it needs to know.',
      'Returns { project, threadId, turnMessageId, summary, artifact } — `artifact` is',
      '{ kind: plan|patch|brief, path } or null, from the thread after the turn, relative to its project.',
      "  - contextType='patch': resolves a patch — REQUIRED payload.patchPath when creating the thread;",
      '    a call without it is refused before anything is created.',
      "  - contextType='chat': optional payload.planPath — an EXISTING plan the thread starts attached to;",
      '    without it the delegated thread creates a new plan file.',
      "  - contextType='codebase_chat': optional payload.briefPath — an EXISTING brief, relative to the code",
      '    project, the new thread starts attached to, as `c4s agent --brief` does; it does not create a brief.',
      '    A brief that does not exist is refused with NOT_FOUND before anything is created. Without it the',
      '    delegated thread has no brief and may found one with its first `update_brief`.',
      '  - contextType omitted: the default value of the project the thread lives in.',
      '  - payload keys other than the chosen value\'s artifact key are refused.',
      'Resumable: pass `threadId` to run the next turn in the same delegated thread; the same id comes',
      'back. Only a thread delegated from this project can be continued (with the same `project` when',
      'it lives elsewhere). `contextType`, `payload` and `planMode` are ignored on a continuation.',
      'When THIS turn runs in plan mode, only a delegated thread in plan mode can be continued.',
      'Depth is capped at one — a delegated thread never receives this tool — and only one delegation is',
      'in flight at a time, because the call blocks; further calls in the same turn are allowed once',
      'the previous one has returned. A series — for example every pending patch of one release — is',
      'that loop on your side: fix the queue once with a list tool (list_patches with `state: pending` /',
      'list_plans, paged to `hasMore: false`), make one call per item, and re-list after each return to',
      'report what was done — the return carries no artifact state. A patch a human moved back from',
      'rejected to pending is queued again by the next series, by design.',
      'A delegation that ends `isError` does not end your turn; you decide whether the series goes on.',
      '`planMode: true` opens a NEW delegated thread in plan mode — a top-level field, NOT a payload key,',
      'never inherited from this thread. When THIS turn runs in plan mode, a new delegated thread requires',
      '`planMode: true` (unless the chosen value is pinned to plan mode) — to consult a project, use `ask`.',
      '`model` (an alias) and `effort` (off | low | medium | high | max) set the model and reasoning',
      "level of a NEW delegated thread. Omit them and it runs on the server's defaults — NOT on your",
      'model or level. On a continuation omit them: a different value is refused with',
      'RESUME_CONFIG_LOCKED. `off` is refused for an adaptive-only model.',
      'On failure the tool_result is `isError` with a flat `{ error, code }`; after the thread was',
      'created it also carries `project`, `threadId` and `turnMessageId`, so the work can be picked up',
      'by continuing that thread. Codes:',
      '  - ABORTED / IDLE_TIMEOUT / TIMEOUT / AGENT_UNAVAILABLE / AGENT_ERROR — the delegated turn ended',
      '    that way; YOUR turn continues.',
      '  - NOT_FOUND — `threadId` names no thread, or the artifact named in payload (or the patch of the',
      '    thread being continued) does not exist.',
      '  - INVALID_ARGS — a contextType not open to delegation, a payload key outside the value\'s',
      "    artifact key, contextType='patch' without payload.patchPath, a `threadId` not delegated from",
      "    this project, a `model` outside the server's selectable list, or `effort: 'off'` for an",
      '    adaptive-only model — refused before anything is created.',
      '  - STREAM_IN_PROGRESS — a turn is already running in that thread; the call is not queued.',
      '  - RESUME_CONFIG_LOCKED — the model, reasoning or filesystem scope differs from the thread\'s',
      '    session; delegate a new thread (omit `threadId`) to work with the current config.',
      '  - PLAN_MODE_UNAVAILABLE — `planMode: true` for a value whose plan posture is unavailable.',
      '  - PLAN_MODE_DELEGATION_DENIED — this turn runs in plan mode and the delegated turn would not:',
      '    a new thread without `planMode: true`, or a `threadId` of a thread not in plan mode; nothing is',
      '    created and no turn runs.',
      '  - ACCESS_DENIED — with `project` (also on a continuation of a thread there), this turn may not',
      '    dispatch a thread to that project (`threads:dispatch`); nothing is created.',
      '  - PROJECT_NOT_IN_WORKSPACE / PROJECT_NOT_READY — `project` cannot receive the turn; nothing is',
      '    created.',
      '  - INTERNAL — this server faulted; not a delegated-turn outcome, and not retryable as-is.',
    ].join('\n'),
    {
      contextType: z
        .enum(contextTypeEnum)
        .optional()
        .describe(
          'Context type of a new delegated thread: one of the values open to delegation; omitted means the default value of the project the thread lives in. ' +
            (ctx.crossProjectTransagent ? 'With `project`, the value must also be open to delegation in the target project. ' : '') +
            'Ignored on continuation.',
        ),
      message: z.string(),
      ...(ctx.crossProjectTransagent
        ? {
            project: z
              .string()
              .optional()
              .describe(
                'Id of another workspace project to run the turn in, as list_projects returns it; omitted or equal to the current project means this project. Continue such a thread by passing its `threadId` with the same `project`.',
              ),
          }
        : {}),
      payload: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          // 2.2.36 (M46 `exchr4q9`, M74 `t6h0l0p3`, brief §2) — the parameter text, verbatim.
          "Binding-specific fields: keys of the chosen value's artifact column, relative to the project the thread lives in. For `chat`: optional `planPath`, the path of an existing plan file; without it the delegated thread creates a new plan file. For `patch`: **required** `patchPath` when creating the thread — a call without it is refused before anything is created. For `codebase_chat`: optional `briefPath`, the path of an existing brief relative to the code project; the new thread starts with that brief attached, as `c4s agent --brief` does. A brief that does not exist is refused with `NOT_FOUND` before anything is created. Without it the delegated thread has no brief and may found one with its first `update_brief`. The parameter itself stays `required: false`, because the requirement depends on `contextType`. Ignored on continuation, where the binding comes from the delegated thread.",
        ),
      planMode: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          // 2.1.199 (M46) — the parameter text, verbatim.
          PLAN_MODE_PARAM_DESCRIPTION,
        ),
      model: z
        .string()
        .optional()
        .describe(
          "Model alias for the delegated turn. For a new thread: this value, or the server's default model when omitted — never this thread's model. " +
            'On a continuation omit it: a value different from the thread\'s is refused with `RESUME_CONFIG_LOCKED`. ' +
            "An alias outside the server's selectable list is refused.",
        ),
      effort: z
        .enum(REASONING_LEVELS)
        .optional()
        .describe(
          "Reasoning level for the delegated turn. For a new thread: this value, or the server's default level when omitted — never this thread's level. " +
            'On a continuation omit it: a value different from the thread\'s is refused with `RESUME_CONFIG_LOCKED`. ' +
            '`off` is an explicit value — a turn without thinking — and is refused for an adaptive-only model.',
        ),
      threadId: z
        .string()
        .optional()
        .describe(
          'Id of a delegated thread to continue, previously delegated from this project' +
            (ctx.crossProjectTransagent ? ' (with the same `project` when it lives elsewhere)' : '') +
            '. The turn runs in that same thread and its id is returned. A thread that was not delegated from this project, or that is busy, is refused. ' +
            'When this turn runs in plan mode, only a delegated thread in plan mode can be continued; any other is refused with `PLAN_MODE_DELEGATION_DENIED`. ' +
            'Omit to create a new delegated thread.',
        ),
    },
    async (input) => {
      try {
        const project = (input as { project?: unknown }).project;
        const result = await ctx.dispatcher.run({
          callerThreadId: ctx.parentThreadId,
          ...(typeof input.contextType === 'string' ? { contextType: input.contextType } : {}),
          message: String(input.message ?? ''),
          ...(typeof project === 'string' && project !== '' ? { project } : {}),
          payload:
            input.payload && typeof input.payload === 'object'
              ? (input.payload as Record<string, unknown>)
              : undefined,
          planMode: input.planMode === true,
          threadId: typeof input.threadId === 'string' ? input.threadId : undefined,
          ...(typeof input.model === 'string' ? { model: input.model } : {}),
          ...(typeof input.effort === 'string' ? { effort: input.effort as ReasoningLevel } : {}),
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        };
      } catch (err) {
        // M46 `oyrhae1t`: every failure collapses upward as the caller's
        // tool_result isError { code, message } — the caller's turn carries on.
        // After the thread was founded it carries `project`, `threadId` and
        // `turnMessageId`, so the work can be picked up by a continuation; a
        // refusal before founding carries no id.
        const failed = err instanceof TransagentTurnFailedError ? err : null;
        const cause = failed ? failed.failure : err;
        const { code, hint, extra } = transagentErrorCode(cause);
        const message = cause instanceof Error ? cause.message : String(cause);
        const ids = failed
          ? { project: failed.project, threadId: failed.threadId, turnMessageId: failed.turnMessageId }
          : {};
        const fields = { ...extra, ...ids };
        return toolError(code, message, hint, Object.keys(fields).length > 0 ? fields : undefined);
      }
    },
  );

  const tools: McpToolDefinition[] = [runTransagent];
  // 2.1.121 (M46 `qq84x14h`): `runTransagent` is always there when the server is
  // mounted; each list follows its own capability — patches `pages`.
  // 2.1.151: the brief list is `brief-tools`'.
  // 2.1.176 (M10 `sr593wes`): `list_plans` is a plan operation — it follows `plans`, not `pages`.
  const hasPages = ctx.hasPages !== false;
  const hasPlans = ctx.hasPlans !== false;
  if (hasPages && ctx.patches) tools.push(buildListPatchesTool(ctx.patches, ctx.projectId ?? null));
  if (hasPlans && ctx.plans) tools.push(buildListPlansTool(ctx.plans, ctx.projectId ?? null));

  return createMcpServer({
    name: 'transagent-tools',
    tools,
  });
}

/**
 * 2.1.18 (M23 `m23brsv01` / `m23mcp01`) — `list_patches`, the patch set as the
 * orchestrator reads it. Filters `release` (2.1.121, was `brief`) and — 2.2.47,
 * breaking: `applied: boolean` is gone — `state` (`pending` | `applied` |
 * `rejected`), compared with the RESOLVED state of the kind contract (a patch
 * without `state` is read from its older `applied`, else as pending — a legacy
 * `status: completed` one included); `pending` means only pending, so a
 * rejected patch never re-enters a series queue. A value outside the domain is
 * VALIDATION. The ORDER is `patchService.listPatches`' own (`created_at`
 * ascending, tie by `path`, undated last); the WINDOW follows M39's implicit
 * matrix (`limit` / `offset` with a finite default, `total` before the slice,
 * `hasMore`). `echo-free`: rows carry the address and the resolved state, no
 * content.
 *
 * 2.1.26 — the `internal` rendering of the `list_patches` catalog row (M23's
 * read-family list, `transagent-tools-list-patches`): its input is the row's
 * (`release?`, `state?`, `limit?`, `offset?`); rows are
 * `{ path, title, release, patchKind, state, createdAt }`; default `limit` 50,
 * maximum 1000, default `offset` 0, as the record states; an empty `createdAt`
 * answers `null`.
 */
function buildListPatchesTool(patches: Pick<PatchService, 'listPatches'>, projectId: string | null) {
  return mcpTool(
    'list_patches',
    [
      'List the patches of this specification — the set a patch series is planned from.',
      'Ordered by `created_at` ascending (ties by `path`; a patch without `created_at` comes last).',
      'Filter with `release` (a release name of this specification — only the patches filed against it)',
      'and `state` (`pending` = waiting to be applied — the queue of a series; `applied`; `rejected`).',
      'A patch with no `state` field is read from its older `applied` field, else as pending.',
      'Each row: { path, title, release, patchKind, state, createdAt }; `release` is null for a patch',
      'whose release is unknown. `path` is what',
      "runTransagent({ contextType: 'patch', payload: { patchPath } }) takes. Paged: `limit` / `offset`,",
      'answered with `total` and `hasMore`. Re-list with `state: pending` after each banka — a patch the',
      'banka applied, found already applied or rejected drops out of that list. A patch a human moved',
      'back from rejected to pending is in the queue again, by design.',
    ].join('\n'),
    {
      release: z
        .string()
        .optional()
        .describe('Release name of this specification. Omit for every release; a name with no release returns an empty list.'),
      state: z.string().optional().describe('Narrow to one state: `pending`, `applied` or `rejected`. Omit for all.'),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
    },
    async (args) => {
      // 2.2.47 (spec-operation `list-patches`): a state outside the domain is VALIDATION.
      const state = args.state === undefined ? undefined : String(args.state);
      if (state !== undefined && !(PATCH_STATES as readonly string[]).includes(state)) {
        return toolError(
          'VALIDATION',
          `state must be one of ${PATCH_STATES.join(', ')}; got '${state}'`,
          'pass `pending`, `applied` or `rejected`, or omit `state` for all',
        );
      }
      try {
        const rows = patches
          .listPatches({
            ...(typeof args.release === 'string' ? { release: args.release } : {}),
            ...(state !== undefined ? { state: state as PatchState } : {}),
          })
          .map((p) => ({
            path: p.path,
            title: p.title,
            release: p.release,
            patchKind: p.patchKind,
            state: p.state,
            createdAt: p.createdAt === '' ? null : p.createdAt,
          }));
        const page = paginate(
          rows,
          {
            limit: typeof args.limit === 'number' ? args.limit : undefined,
            offset: typeof args.offset === 'number' ? args.offset : undefined,
          },
          DEFAULT_LIMITS.listPatches,
        );
        return toolSuccess(
          {
            patches: page.items,
            total: page.total,
            hasMore: page.hasMore,
            ...(page.truncated ? { truncated: true } : {}),
          },
          { operation: 'list_patches', channel: 'internal', project: projectId },
        );
      } catch (err) {
        return toolFailure(err);
      }
    },
    { readOnlyHint: true },
  );
}

/**
 * 2.1.18 (M10 `ww4lujgo` / `m10mcp00`) — `list_plans`, the plan set as the
 * orchestrator of a top-level chat thread reads it to pick a `planPath` for a
 * banka. Filters `applied` (a plan without the key counts as `false`); the
 * ORDER is `planService.listPlans({ order: 'created' })` — `created_at`
 * ascending, tie by `path` — not the `/plans` page's most-recently-changed
 * order; the WINDOW follows M39's implicit matrix (`limit` / `offset` with a
 * finite default, `total` before the slice, `hasMore`). A row carries no plan
 * content: only `get_plan` reads that, and only for the thread's own plan.
 *
 * No `search` parameter (`search_plans` is `n/a`).
 *
 * 2.1.26 — the `internal` rendering of the `list_plans` catalog row (M10's
 * eighth plan operation, `transagent-tools-list-plans`): default `limit` 50,
 * maximum 1000, default `offset` 0, as the record states; empty dates answer
 * `null`.
 */
function buildListPlansTool(plans: Pick<PlanService, 'listPlans'>, projectId: string | null) {
  return mcpTool(
    'list_plans',
    [
      'List the plans of this specification — the set you pick a plan from for a banka.',
      'Ordered by `created_at` ascending (ties by `path`; a plan without `created_at` comes last).',
      'Filter with `applied` (`false` = not yet applied to the spec; a plan with no `applied` field counts as false).',
      "Each row: { path, title, applied, createdAt, updatedAt } — no plan content; `path` is what",
      "runTransagent({ payload: { planPath } }) takes. Paged: `limit` / `offset`, answered with `total` and `hasMore`.",
    ].join('\n'),
    {
      applied: z.boolean().optional().describe('Narrow to applied (true) or not yet applied (false). Omit for all.'),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
    },
    async (args) => {
      try {
        const rows = plans
          .listPlans({
            order: 'created',
            ...(typeof args.applied === 'boolean' ? { applied: args.applied } : {}),
          })
          .map((p) => {
            const createdAt = toIso(p.frontmatter.created_at);
            return {
              path: p.path,
              title: p.title,
              applied: p.applied,
              createdAt: createdAt === '' ? null : createdAt,
              updatedAt: p.updatedAt === '' ? null : p.updatedAt,
            };
          });
        const page = paginate(
          rows,
          {
            limit: typeof args.limit === 'number' ? args.limit : undefined,
            offset: typeof args.offset === 'number' ? args.offset : undefined,
          },
          DEFAULT_LIMITS.listPlans,
        );
        return toolSuccess(
          {
            plans: page.items,
            total: page.total,
            hasMore: page.hasMore,
            ...(page.truncated ? { truncated: true } : {}),
          },
          { operation: 'list_plans', channel: 'internal', project: projectId },
        );
      } catch (err) {
        return toolFailure(err);
      }
    },
    { readOnlyHint: true },
  );
}

/**
 * The tool's error taxonomy, and the reason it is not just `err.code`.
 *
 * Three kinds of failure arrive here and they used to collapse into one. A
 * CHILD TURN that was aborted or timed out throws `AgentTurnError`, which is
 * not a `DomainError` — so `ABORTED` and `TIMEOUT` both reached the parent as
 * a flat `AGENT_ERROR`, and a parent agent could not tell "the user stopped
 * it" from "the child genuinely failed". Those codes pass through verbatim
 * now, `AGENT_UNAVAILABLE` included: a child that never started is a fourth
 * outcome, and folding it into `AGENT_ERROR` would lose the one that is worth
 * retrying. `ask` already exposes it for the same reason.
 *
 * The dispatcher's own `VALIDATION` is renamed to `INVALID_ARGS` at this
 * boundary rather than at the source. `VALIDATION` is the repo-wide service
 * code for a bad argument (tags, entities, everything); `INVALID_ARGS` is
 * what THIS tool's contract documents. Renaming it in the service would
 * change a vocabulary shared by callers that have nothing to do with bankas.
 *
 * `contextType` outside `chat|patch` deliberately stays a zod rejection
 * rather than `INVALID_ARGS`: the schema is a `z.enum`, and loosening it to
 * `z.string()` so this function could reject it by hand would trade a
 * protocol-level guarantee for a spelling.
 */
function transagentErrorCode(err: unknown): { code: string; hint?: string; extra?: Record<string, unknown> } {
  if (err instanceof AgentTurnError) return { code: err.code };
  if (err instanceof DomainError) {
    return {
      code: err.code === 'VALIDATION' ? 'INVALID_ARGS' : err.code,
      hint: err.hint,
      // `RESUME_CONFIG_LOCKED` carries its `[{ path, reason }]` list as the remedy.
      ...(err instanceof ResumeConfigLockedError ? { extra: { violations: err.violations } } : {}),
      // 2.1.193: the target's release refusal carries its state as the remedy.
      ...(err instanceof ProjectAddressingError && err.extra ? { extra: { ...err.extra } } : {}),
      // 2.2.8 (M77 `3wkpfj2n`): `ACCESS_DENIED` carries `{ level, cell, target, hint }`.
      ...(err instanceof AccessDeniedError ? { extra: { details: err.details } } : {}),
    };
  }
  // Default stays `AGENT_ERROR` rather than `INTERNAL`: a child turn that
  // failed is not this server faulting.
  return { code: 'AGENT_ERROR' };
}

/** The server name `transagent-tools` mounts under. */
export const TRANSAGENT_TOOLS_SERVER = 'transagent-tools';

