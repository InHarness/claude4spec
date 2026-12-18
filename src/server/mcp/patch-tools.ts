import { z } from 'zod';
import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolFailure, toolSuccess } from '../operations/envelope.js';
import type { PatchService } from '../services/patch.js';
import type { ArtifactReadArgs } from '../services/artifact-read.js';
import { addressingParam, artifactAddressingShape } from '../operations/addressing.js';

/**
 * M23 `patch-tools` — the patch thread's own artifact server (2.1.4).
 *
 * Mounted ONLY for threads with `context_type='patch'`, in process and outside
 * the sandbox like `plan-tools` / `brief-tools`. The patches directory stays in
 * the agent's implicit filesystem deny-set, so `get_patch` is the one read path
 * to the patch's content — the system prompt carries its address and
 * frontmatter, never its body or hash.
 *
 * The patch is addressed by `chat_thread.patch_path`, closed over here. The
 * SHAPE of `path` is not decided here: M43's `explicit-addressing` rule renders
 * it (2.1.13). 2.1.193 (M23 `m23mcp01`): M23 declares thread isolation for
 * patches, so in this `internal` rendering `path` is ABSENT — no patch tool can
 * point at a patch other than the one pinned to the thread.
 *
 * Invariant (catalog): every patch operation with `internal = direct` has a tool
 * here, and nothing else does — today `get_patch` and `mark_patch_applied`.
 * `create_patch` is NOT one of them: a patch is filed by the implementing agent
 * in its terminal (`cli`), over REST, or (2.1.121) by the builder of a brief
 * implementation through `implementation-tools`; the patch thread applies a
 * patch, it does not file one.
 */
export interface PatchThreadToolsContext {
  threadId: string;
  patchPath: string;
  patchService: PatchService;
}

/** Tool names this server mounts — read by the catalog invariant test. */
export const PATCH_THREAD_TOOL_NAMES = ['get_patch', 'mark_patch_applied'] as const;

/** `{}` under the isolation exception — the shape stays the rule's decision. */
const PATH_ARG = addressingParam(
  'path',
  artifactAddressingShape('patch', 'internal'),
  z.string().describe('Patch path relative to the patches directory.'),
);

/**
 * 2.2.10 (mcp-tool `patch-tools-get-patch`, M36 `9ughe5kw`) — the seven
 * parameters of the artifact read contract, each with the record's description
 * verbatim: `range` (one window `{ start, end, offset? }` or a list of them),
 * `stat`, `query`, `regex`, `limit`, `offset`, `hash`. A patch never enters
 * `section_index` (M23 `m23mcp01`), so the contract is the only way to read the
 * rest of a long patch.
 *
 * The bounds are NOT in the schema: a bad window, an empty or too long list, a
 * bad `offset` and `stat` together with a pattern are the contract's
 * `INVALID_ARGUMENT` (`readArtifact`), not the transport's input-validation
 * error.
 */
const PATCH_READ_WINDOW = z.object({ start: z.number(), end: z.number(), offset: z.number().optional() });

const PATCH_READ_ARGS = {
  range: z
    .union([PATCH_READ_WINDOW, z.array(PATCH_READ_WINDOW)])
    .optional()
    .describe(
      'Scope: one window { start, end, offset? } or a list of windows, 1-based and inclusive, counted over the whole file including frontmatter. It narrows every view — content, outline and hits. Overlapping windows are merged. Take `offset` only from `truncationHint`. A start past the end of the file is refused with the file size.',
    ),
  stat: z
    .boolean()
    .optional()
    .describe('Return the outline of the scope instead of its content. Not together with `query` or `regex`.'),
  query: z.string().optional().describe('Case-insensitive phrase; returns hits instead of content.'),
  regex: z
    .string()
    .optional()
    .describe(
      'Regular expression matched per line, case-insensitively; returns hits instead of content. A pattern that can only match across lines is refused.',
    ),
  limit: z.number().optional().describe('Page size of the hit list.'),
  offset: z.number().optional().describe('Position in the hit list; take the next one from `truncationHint`.'),
  hash: z
    .string()
    .optional()
    .describe(
      '`hash` from an earlier response. If the patch changed since, the call is refused with CONTENT_CHANGED carrying the current hash.',
    ),
};

/** `patch-tools-get-patch`'s description, verbatim (2.2.10 — the artifact read contract). */
const GET_PATCH_DESCRIPTION =
  "Read the patch this thread is anchored in. This is the ONLY way to the patch's content: the system prompt carries the patch's path and frontmatter, never its body. There is no `path` parameter: the tool is scoped to the patch of this thread and cannot reach another one. Work in this order: call it with no parameters first — a short patch comes back whole. When the response is truncated it also carries `outline` (headings with line ranges and sizes, one entry per finding): read only the sections you need by passing their ranges in `range`, several windows in one call. Use `stat: true` for the outline alone, and `regex` (or `query`) to find where something is — every hit carries the `section` range to read next. On truncation, call again with the arguments `truncationHint` gives.";

export function buildPatchToolsServer(
  ctx: PatchThreadToolsContext,
  projectId: string | null = null,
): CapturedMcpServer {
  const { patchService } = ctx;
  const ok = (data: unknown, operation: string) =>
    toolSuccess(data, { operation, channel: 'mcp', project: projectId });
  const fail = toolFailure;

  /**
   * The address is the thread's own patch. Under isolation the schema carries
   * no `path`, and an undeclared key is never honoured here either.
   */
  const resolvePath = (): string => ctx.patchPath;

  const getPatch = mcpTool(
    'get_patch',
    GET_PATCH_DESCRIPTION,
    { ...PATH_ARG, ...PATCH_READ_ARGS },
    async (args) => {
      try {
        // 2.2.10 (spec-operation `get-patch`) — the answer is the service's
        // payload of the artifact read contract as is: the header (`path`,
        // `hash`, `frontmatter` with `patch_kind` / `applied` / `brief`, `lines`,
        // `chars`), one view and `truncated` — no `body`, no `content`.
        // 2.2.10 (mcp-tool `patch-tools-get-patch`) — the seven contract
        // parameters go to the service as given, with the `tool` channel, so
        // every hint is spelled as this tool's arguments.
        const readArgs: ArtifactReadArgs = {};
        if (args.range !== undefined) readArgs.range = args.range as ArtifactReadArgs['range'];
        if (typeof args.stat === 'boolean') readArgs.stat = args.stat;
        if (typeof args.query === 'string') readArgs.query = args.query;
        if (typeof args.regex === 'string') readArgs.regex = args.regex;
        if (typeof args.limit === 'number') readArgs.limit = args.limit;
        if (typeof args.offset === 'number') readArgs.offset = args.offset;
        if (typeof args.hash === 'string') readArgs.hash = args.hash;
        const patch = await patchService.getPatch(resolvePath(), { ...readArgs, channel: 'tool' });
        return ok(patch, 'get_patch');
      } catch (err) {
        return fail(err);
      }
    },
    { readOnlyHint: true },
  );

  const markPatchApplied = mcpTool(
    'mark_patch_applied',
    'Mark this thread\'s patch as applied to the specification. Call it as the LAST step, after the patch\'s findings are in the spec — it declares "what this patch reported is now folded into the spec". It is a declaration, not a computed fact: nothing verifies it against the pages or the version history. There is no `path` parameter: the tool is scoped to the patch of this thread and cannot reach another one. Reverting the flag is a user action in the UI; from here the value is always true.',
    {
      applied: z
        .boolean()
        .describe('Only `true` is accepted from the agent channel. Passing `false` is refused — unset the flag in the UI instead.'),
      ...PATH_ARG,
    },
    async (args) => {
      try {
        return ok(await patchService.markApplied({ path: resolvePath(), applied: args.applied }), 'mark_patch_applied');
      } catch (err) {
        return fail(err);
      }
    },
  );

  return createMcpServer({ name: 'patch-tools', tools: [getPatch, markPatchApplied] });
}
