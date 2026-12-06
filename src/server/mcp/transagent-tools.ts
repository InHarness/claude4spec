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
 * the `dispatcher` are captured from the parent turn. Mounted ONLY for a value
 * whose registry row names `transagent-tools` in its `Serwery` (`chat` and,
 * 2.1.121 M62 `m62ctxreg`, `code_reader`, which orders a brief banka)
 * and only with `parent_thread_id IS NULL` — never inside a child banka
 * (recursion depth 1). 2.1.88 (M46 `exchr4q9`): that second condition stands at
 * this server (`transagentToolsMountCondition` below), not in the row.
 *
 * 2.1.18 (M44 `3f5ej79s`, M23 `m23mcp01`) — the same server also carries the
 * orchestrator's list of the patch set, `list_patches` (owned by M23, grouped
 * here only because the top-level chat thread is its sole consumer: it builds a
 * series queue from it and re-checks the `applied` flag after every banka). The
 * patch thread, closed on one `patch_path`, never sees it — it has no
 * `transagent-tools` at all.
 *
 * 2.1.18 (M10 `m10mcp00`, M44 `3f5ej79s`) — and `list_plans`, owned by M10: the
 * set of plans the orchestrator picks a `planPath` for a banka from. `plan-tools`
 * still carries no list on a thread — the agent editing a plan sees only its own.
 *
 * 2.1.18 (M21 `01ytpznn`, M44 `3f5ej79s`, M05 `iatop5pj`) — and `list_briefs`,
 * owned by M21: the orchestrator turns a brief's name into its path (the
 * `brief` filter of `list_patches`) and orients itself in the set. It is not a
 * banka address — a brief banka always founds a new brief. `brief-tools` stays
 * at its four tools, and a `brief` thread has no `transagent-tools`, so the
 * brief thread's isolation is untouched.
 *
 * Read-only cross-spec counterpart: `c4s-tools` (consults a DIFFERENT spec).
 */

import { createMcpServer, mcpTool, type CapturedMcpServer, type McpToolDefinition } from '../plugin-runtime/index.js';
import { z } from 'zod';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { DEFAULT_LIMITS, paginate } from '../discovery/pagination.js';
import { toIso } from '../services/artifact-content.js';
import type { BriefService } from '../services/brief.js';
import type { PatchService } from '../services/patch.js';
import type { PlanService } from '../services/plan.js';
import { ResumeConfigLockedError, TRANSAGENT_CONTEXT_TYPES, type TransagentContextType, type TransagentDispatcher } from '../services/transagent-dispatcher.js';
import { DomainError } from '../services/tags.js';
import { AgentTurnError } from '../../shared/agent-turn.js';
import { moduleMounted } from '../project-types/module-requirements.js';
import { REASONING_LEVELS, type ReasoningLevel } from '../../core/agent/models.js';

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
   * 2.1.18 — the brief set behind `list_briefs`. Optional only for rigs that
   * exercise `runTransagent` alone; the turn handler always passes it.
   */
  briefs?: Pick<BriefService, 'listBriefs'>;
  /**
   * 2.1.18 — the plan set behind `list_plans`. Optional only for rigs that
   * exercise `runTransagent` alone; the turn handler always passes it.
   */
  plans?: Pick<PlanService, 'listPlans'>;
  /** The project `list_patches` / `list_briefs` / `list_plans` answer for — the response-size ring's key. */
  projectId?: string | null;
  /**
   * 2.1.121 (M46 `qq84x14h`, the one capability read left there: the server's
   * composition) — the project has the capability `briefs`. Without it the
   * server carries no `list_briefs` — even when a rig hands the service in.
   * Absent = yes.
   */
  hasBriefs?: boolean;
  /**
   * 2.1.121 (M46 `qq84x14h`) — the project has the capability `pages`. Without it
   * the server carries neither `list_patches` nor `list_plans`: the `patch` and
   * `chat` branches of the dispatcher do not exist in such a project (Codebase).
   * Absent = yes.
   */
  hasPages?: boolean;
}

/** Tool names this server can carry, in registration order. */
export const TRANSAGENT_TOOL_NAMES = ['runTransagent', 'list_patches', 'list_briefs', 'list_plans'] as const;

export function buildTransagentToolsServer(ctx: TransagentToolsContext): CapturedMcpServer {
  const runTransagent = mcpTool(
    'runTransagent',
    [
      'Delegate a unit of work to a hidden CHILD thread ("banka") of THIS project.',
      'The child runs a full turn in the chosen `contextType` (brief | chat | patch), may produce',
      'side-effecting artifacts, streams live into your panel, and returns ONLY a concise `summary`',
      'to your context — its full transcript stays hidden, keeping your context budget small.',
      'Use it to hand off self-contained work: "turn this analysis into a brief", "split this plan",',
      '"draft the patch for X". Returns { threadId, summary }.',
      "  - contextType='brief': creates a brief from a conversation — a brief file with no `origin`",
      '    (no release window of any specification) — grounded in the `message` you pass (your',
      '    analysis), then runs a brief-editorial child.',
      '    Optional payload: { content? (initial body of the brief file, passed straight through when',
      '    the file is created — without it the file starts with only its heading), suffix? (appended',
      '    to the generated brief file slug) }.',
      "  - contextType='patch': resolves a patch — REQUIRED payload.patchPath; a call without it is",
      '    refused before any child thread is created. `payload` itself stays optional, because the',
      '    requirement is conditional on `contextType`.',
      "  - contextType='chat': a plain child chat turn.",
      '    Optional payload: { planPath? } — the path of an EXISTING plan file the child starts',
      '    attached to, so it continues that plan instead of starting one. Omit it and the child',
      '    is unattached and creates its own plan on its first `update_plan`. A planPath naming no',
      '    existing plan is INVALID_ARGS and NO child is created.',
      'Resumable: pass `threadId` to resume the session of an existing banka. Every call, spawn or',
      'continuation, creates a new child thread of the current thread and returns its id. A',
      "continuation inherits the referenced banka's binding and resumes its session, leaving the",
      'referenced thread untouched. To keep working with a banka, pass the `threadId` returned most',
      'recently.',
      '    `payload` and `planMode` are IGNORED on that path — the binding (planPath, patchPath, the',
      '    brief window), plan mode and locked session config come from the referenced banka.',
      'Only one banka is in flight at a time, because the call blocks until the child finishes;',
      'further calls in the same turn are allowed once the previous one has returned. A series —',
      'for example every unapplied patch of one release — is that loop on your side, not a separate',
      'tool: fix the queue once with a list tool (list_patches / list_plans, paged to',
      '`hasMore: false`), make one call per item, each with the artifact address in `payload`',
      '(patchPath / planPath), and re-list after each return to report what was done — the call',
      'returns only { threadId, summary }. A banka that ends `isError` does not end your turn; you',
      'decide whether the series goes on.',
      '`planMode: true` opens a freshly spawned child in plan mode (read-only builtins) — a top-level',
      'field, NOT a payload key. It is NOT inherited: omit it and the child runs unrestricted even if',
      'YOU are in plan mode.',
      '`model` (an alias) and `effort` (off | low | medium | high | max) set the model and reasoning',
      "level of a freshly spawned child. Omit them and the child runs on the server's defaults — NOT",
      'on your model or level. On a continuation omit them: the banka keeps its own, and a different',
      'value is refused with RESUME_CONFIG_LOCKED. `off` is refused for an adaptive-only model.',
      'On failure the tool_result is `isError` with a flat `{ error, code }`. Codes:',
      '  - ABORTED / IDLE_TIMEOUT / TIMEOUT / AGENT_UNAVAILABLE / AGENT_ERROR — the CHILD turn ended',
      '    that way. ABORTED means a human stopped it; IDLE_TIMEOUT means the child went silent past',
      '    its own idle clock and was stopped — YOUR turn continues; AGENT_UNAVAILABLE',
      '    means it never started (retryable).',
      "  - NOT_FOUND — `threadId` names no thread, or the banka's brief / patch file no longer exists.",
      '  - INVALID_ARGS — the arguments do not describe a runnable child: contextType=\'patch\'',
      "    without payload.patchPath (when spawning), a contextType='chat' payload.planPath that names",
      '    no existing plan (or is not a string), a `threadId` of a top-level thread or of a workflow',
      '    sub-thread (not a banka), or',
      "    a contextType that differs from the banka's, or a contextType this project's context type",
      '    registry does not have (brief without briefs; chat / patch without pages), a `model` outside',
      "    the server's selectable list, or `effort: 'off'` for an adaptive-only model — refused before",
      '    anything is created.',
      '  - STREAM_IN_PROGRESS — a turn is already resuming that banka\'s session; the call is not',
      '    queued. Retry once it has finished.',
      '  - RESUME_CONFIG_LOCKED — the model, reasoning or filesystem scope differs from the banka\'s',
      '    session; spawn a fresh banka (omit `threadId`) to work with the current config.',
      '  - PLAN_MODE_UNAVAILABLE — `planMode: true` for a context type whose plan posture is unavailable;',
      '    nothing is created.',
      '  - INTERNAL — this server faulted; not a child-turn outcome, and not retryable as-is.',
      'A failed child stays resumable: continue its session with runTransagent({ threadId }) using',
      'the `threadId` you passed (or were last returned) — a failure returns no new id.',
    ].join('\n'),
    {
      contextType: z
        .enum(TRANSAGENT_CONTEXT_TYPES)
        .describe("For a continuation it must equal the referenced banka's context type."),
      message: z.string(),
      payload: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          "Per-contextType binding; patchPath is required for contextType='patch' when spawning. Ignored on continuation, where the binding comes from the referenced banka.",
        ),
      planMode: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          'Ignored on continuation, where the new child takes plan mode from the referenced banka, and never inherited from the parent thread. ' +
            'For a context type whose plan posture is unavailable, `planMode: true` is refused with `PLAN_MODE_UNAVAILABLE`.',
        ),
      model: z
        .string()
        .optional()
        .describe(
          "Model alias for the child's turn. On a fresh banka: this value, or the server's default model when omitted — never the parent thread's model. " +
            "On a continuation the model comes from the referenced banka; omit it there, because a value different from the banka's is refused with `RESUME_CONFIG_LOCKED`. " +
            "An alias outside the server's selectable list is refused.",
        ),
      effort: z
        .enum(REASONING_LEVELS)
        .optional()
        .describe(
          "Reasoning level for the child's turn. On a fresh banka: this value, or the server's default level when omitted — never the parent thread's level. " +
            "On a continuation the level comes from the referenced banka; omit it there, because a value different from the banka's is refused with `RESUME_CONFIG_LOCKED`. " +
            '`off` is an explicit value — a turn without thinking — and is refused for an adaptive-only model.',
        ),
      threadId: z
        .string()
        .optional()
        .describe(
          "Id of an existing banka whose session to resume. The call creates a new child thread of the current thread, which inherits the banka's binding: context type, artifact path, plan mode and locked session config. The referenced thread is not modified. Omit to spawn a fresh banka.",
        ),
    },
    async (input) => {
      try {
        const result = await ctx.dispatcher.run({
          parentThreadId: ctx.parentThreadId,
          contextType: input.contextType as TransagentContextType,
          message: String(input.message ?? ''),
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
        // Every child failure collapses upward as the parent's tool_result
        // isError { code, message } — including a child stopped by its own idle
        // clock (IDLE_TIMEOUT); the caller's turn carries on. The collapse
        // returns no id of the row the failed turn founded — the session is
        // picked up again by continuing the `threadId` the caller passed.
        const { code, hint, violations } = transagentErrorCode(err);
        const message = err instanceof Error ? err.message : String(err);
        return toolError(code, message, hint, violations ? { violations } : undefined);
      }
    },
  );

  const tools: McpToolDefinition[] = [runTransagent];
  // 2.1.121 (M46 `qq84x14h`): `runTransagent` is always there when the server is
  // mounted; each list follows the capability of its dispatcher branch —
  // patches and plans `pages`, briefs `briefs`.
  const hasBriefs = ctx.hasBriefs !== false;
  const hasPages = ctx.hasPages !== false;
  if (hasPages && ctx.patches) tools.push(buildListPatchesTool(ctx.patches, ctx.projectId ?? null));
  if (hasBriefs && ctx.briefs) tools.push(buildListBriefsTool(ctx.briefs, ctx.projectId ?? null));
  if (hasPages && ctx.plans) tools.push(buildListPlansTool(ctx.plans, ctx.projectId ?? null));

  return createMcpServer({
    name: 'transagent-tools',
    tools,
  });
}

/**
 * 2.1.18 (M23 `m23brsv01` / `m23mcp01`) — `list_patches`, the patch set as the
 * orchestrator reads it. Filters `release` (2.1.121, was `brief`) and `applied` (a patch without the
 * `applied` key — a legacy `status: completed` one included — counts as
 * `false`); the ORDER is `patchService.listPatches`' own (`created_at`
 * ascending, tie by `path`, undated last); the WINDOW follows M39's implicit
 * matrix (`limit` / `offset` with a finite default, `total` before the slice,
 * `hasMore`). `echo-free`: rows carry the address and the flag, no content.
 *
 * 2.1.26 — the `internal` rendering of the `list_patches` catalog row (M23's
 * read-family list, `transagent-tools-list-patches`): its input is the row's
 * (`release?`, `applied?`, `limit?`, `offset?`); default `limit` 50, maximum
 * 1000, default `offset` 0, as the record states; an empty `createdAt`
 * answers `null`.
 */
function buildListPatchesTool(patches: Pick<PatchService, 'listPatches'>, projectId: string | null) {
  return mcpTool(
    'list_patches',
    [
      'List the patches of this specification — the set a patch series is planned from.',
      'Ordered by `created_at` ascending (ties by `path`; a patch without `created_at` comes last).',
      'Filter with `release` (a release name of this specification — only the patches filed against it)',
      'and `applied` (`false` = not yet applied; a patch with no `applied` field counts as false).',
      'Each row: { path, title, release, patchKind, applied, createdAt }; `release` is null for a patch',
      'whose release is unknown. `path` is what',
      "runTransagent({ contextType: 'patch', payload: { patchPath } }) takes. Paged: `limit` / `offset`,",
      'answered with `total` and `hasMore`. Re-list with `applied: false` after each banka — a patch the',
      'banka found already applied is flagged by it and drops out of that list.',
    ].join('\n'),
    {
      release: z
        .string()
        .optional()
        .describe('Release name of this specification. Omit for every release; a name with no release returns an empty list.'),
      applied: z.boolean().optional().describe('Narrow to applied (true) or not yet applied (false). Omit for all.'),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
    },
    async (args) => {
      try {
        const rows = patches
          .listPatches({
            ...(typeof args.release === 'string' ? { release: args.release } : {}),
            ...(typeof args.applied === 'boolean' ? { applied: args.applied } : {}),
          })
          .map((p) => ({
            path: p.path,
            title: p.title,
            release: p.release,
            patchKind: p.patchKind,
            applied: p.applied,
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
 * 2.1.18 (M21 `01ytpznn`, M44 `3f5ej79s`) — `list_briefs`, the `internal`
 * rendering of the catalog row `list_briefs` (`internal: direct`), mounted only
 * where `transagent-tools` is: a top-level `chat` thread. Its input is the row's
 * (`implemented?`, `limit?`, `offset?`). The ORDER is the operation's own, that
 * of `briefService.listBriefs` (M21 `0kz2u8g7`, 2.1.121: `generated_at`
 * descending, ties by `path` in numeric segments), computed before the `implemented` filter's
 * survivors are windowed; the WINDOW follows M39's implicit matrix (`total`
 * counted after the filter and before the slice, `hasMore`). `echo-free`: rows
 * carry the address, the window and the flag, never the brief's content.
 *
 * ASSUMPTION:dev-0007 — the default page size (50) is ours (M39 names none for
 * this list), and so is the row shape; the catalog class is `read`, not `brief`.
 */
function buildListBriefsTool(briefs: Pick<BriefService, 'listBriefs'>, projectId: string | null) {
  return mcpTool(
    'list_briefs',
    [
      'List the briefs of this codebase project — use it to turn a brief\'s name into its `path`',
      'and to orient yourself in the set. It is not an address for a banka:',
      "runTransagent({ contextType: 'brief' }) always founds a new brief.",
      'Ordered by `generatedAt`, newest first; equal timestamps by `path`, compared numerically by segment.',
      'Filter with `implemented` (`false` = not yet implemented).',
      'Each row: { path, title, origin?, implemented, generatedAt } — no brief content. `origin` is',
      '{ spec, from, to, roots? } for a brief generated from a release window; a brief written from a',
      'conversation has none.',
      'Paged: `limit` / `offset`, answered with `total` (counted after the filter) and `hasMore`.',
    ].join('\n'),
    {
      implemented: z.boolean().optional().describe('Narrow to implemented (true) or pending (false). Omit for all.'),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
    },
    async (args) => {
      try {
        const rows = briefs
          .listBriefs(typeof args.implemented === 'boolean' ? { implemented: args.implemented } : {})
          .map((b) => ({
            path: b.path,
            title: b.title,
            ...(b.origin !== null ? { origin: b.origin } : {}),
            implemented: b.implemented,
            generatedAt: b.generatedAt === '' ? null : b.generatedAt,
          }));
        const page = paginate(
          rows,
          {
            limit: typeof args.limit === 'number' ? args.limit : undefined,
            offset: typeof args.offset === 'number' ? args.offset : undefined,
          },
          DEFAULT_LIMITS.listBriefs,
        );
        return toolSuccess(
          {
            briefs: page.items,
            total: page.total,
            hasMore: page.hasMore,
            ...(page.truncated ? { truncated: true } : {}),
          },
          { operation: 'list_briefs', channel: 'internal', project: projectId },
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
              applied: p.frontmatter.applied === true,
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
 * `contextType` outside `brief|chat|patch` deliberately stays a zod rejection
 * rather than `INVALID_ARGS`: the schema is a `z.enum`, and loosening it to
 * `z.string()` so this function could reject it by hand would trade a
 * protocol-level guarantee for a spelling.
 */
function transagentErrorCode(err: unknown): { code: string; hint?: string; violations?: unknown[] } {
  if (err instanceof AgentTurnError) return { code: err.code };
  if (err instanceof DomainError) {
    return {
      code: err.code === 'VALIDATION' ? 'INVALID_ARGS' : err.code,
      hint: err.hint,
      // `RESUME_CONFIG_LOCKED` carries its `[{ path, reason }]` list as the remedy.
      ...(err instanceof ResumeConfigLockedError ? { violations: err.violations } : {}),
    };
  }
  // Default stays `AGENT_ERROR` rather than `INTERNAL`: a child turn that
  // failed is not this server faulting.
  return { code: 'AGENT_ERROR' };
}

/** The server name `transagent-tools` mounts under. */
export const TRANSAGENT_TOOLS_SERVER = 'transagent-tools';

/**
 * 2.1.88 (M46 `exchr4q9`) — the mount condition of `transagent-tools`, held by its
 * owner: a value whose row names the server gets it, and only in a top-level
 * thread (`parent_thread_id IS NULL`). This is the depth guard (`mt47zj15`)
 * enforced at turn assembly; a child thread never gets it, whatever its row says.
 */
export function transagentToolsMountCondition(turn: {
  parentThreadId: string | null;
  capabilities?: ReadonlySet<string>;
}): boolean {
  // 2.1.121 (M46 `tu1lzvra` removed, `qq84x14h`): M46 requires no capability, so
  // the condition reads none — `moduleMounted` stays the gate should a
  // requirement ever return.
  if (turn.capabilities && !moduleMounted(turn.capabilities, 'M46')) return false;
  return turn.parentThreadId == null;
}
