/**
 * M21 brief-tools MCP server.
 *
 * 2.1.151 (M21 `01ytpznn`) — five tools (list_briefs, get_brief, update_brief,
 * list_brief_versions, get_brief_version) — no `create_brief`/`brief_generate`
 * (the window and terminal surface). `list_briefs` moved here from
 * `transagent-tools`: it is the agent list of briefs of the `codebase_chat`
 * thread, which turns a brief's name into its path. It attaches nothing.
 *
 * ## How the brief gets addressed
 *
 * `briefPath` is captured from `chat_thread.brief_path` at turn start and
 * closed over here; the tools take no brief argument. Mounted for every
 * `codebase_chat` thread, with a brief or without one (M74 `t6h0l0p3`). In a
 * thread without a brief, `get_brief` and the version reads are
 * `BRIEF_NOT_FOUND`, and the first `update_brief` with `title` FOUNDS a brief
 * and pins it to this thread (`BriefService.attachNewBrief`): with the release
 * window given in `origin` (2.2.36, M21 `us8e3fhv` — validated like
 * `createBrief`, before the file and the pin), or without one when `origin` is
 * omitted; from then on the server addresses that brief, and `title` and
 * `origin` are refused. 2.1.14 — that absence is M21's declared thread
 * isolation (`01ytpznn`, `OWNER_THREAD_ISOLATION.brief`): the parameter's shape
 * per channel comes from M43's `explicit-addressing` rule (`addressing.ts`),
 * not from a decision taken here.
 *
 * 2.1.121 (M12 `ecawzsbr`) — the threadless mount (`brief-tools-<tool>-explicit`,
 * seen by a `brief`-profile external connection) is gone together with that
 * profile: briefs live only in a Codebase project, and the external surface
 * requires `pages`. One mount, one set of declarations: `brief-tools-<tool>`.
 */

import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { z } from 'zod';
import { ConflictError, composeBriefBody, type BriefService } from '../services/brief.js';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { DomainError } from '../services/tags.js';
import { applyTextEdits, type MatchPosition, type PositionResolver, type TextEdit } from '../services/text-edits.js';
import { bodyPositionResolver } from '../services/section-text.js';
import type { ArtifactReadArgs } from '../services/artifact-read.js';
import { addressingParam, artifactAddressingShape } from '../operations/addressing.js';
import { DEFAULT_LIMITS, paginate } from '../discovery/pagination.js';
import type { BriefCreateOrigin } from '../../shared/entities.js';

export interface BriefToolsContext {
  threadId: string;
  /** The thread's pinned brief; `null` = a `codebase_chat` thread without a brief. */
  briefPath: string | null;
  briefService: BriefService;
}

/** The schema of the addressing parameter, handed to M43's rule (absent internally). */
const BRIEF_PATH_SCHEMA = z
  .string()
  .describe('Path of the brief relative to the briefs root, e.g. `0-2-12-to-0-2-13.md`.');

/**
 * 2.2.10 (mcp-tool `brief-tools-get-brief`, M36 `9ughe5kw`) — the seven
 * parameters of the artifact read contract, each with the record's description
 * verbatim: `range` (one window `{ start, end, offset? }` or a list of them),
 * `stat`, `query`, `regex`, `limit`, `offset`, `hash`.
 *
 * Unconditionally allowed, with no `sectionIndexed` gate: a brief never enters
 * `section_index`, so `get_page_outline` + `get_sections` is not a second way to
 * resume a large read the way it is for a page. The contract is the only one.
 *
 * The bounds are NOT in the schema (2.1.26): a non-integer window, a start below
 * 1, an end before the start, an empty list or one longer than
 * `MAX_ANCHORS_PER_CALL`, a bad `offset` and `stat` together with a pattern are
 * the contract's `INVALID_ARGUMENT` (`readArtifact`); a schema bound would
 * answer them with the transport's input-validation error instead of the code.
 */
const BRIEF_READ_WINDOW = z.object({ start: z.number(), end: z.number(), offset: z.number().optional() });

const BRIEF_READ_ARGS = {
  range: z
    .union([BRIEF_READ_WINDOW, z.array(BRIEF_READ_WINDOW)])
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
      '`hash` from an earlier response. If the brief changed since, the call is refused with CONTENT_CHANGED carrying the current hash.',
    ),
};

/**
 * 2.1.14 — the thread-mount descriptions are the `brief-tools-*` entities',
 * verbatim. Each says there is no `path`: M21 declares thread isolation
 * (`01ytpznn`), so the internal schema carries no address at all.
 */
/** `brief-tools-list-briefs`' description, verbatim. */
const LIST_BRIEFS_DESCRIPTION = [
  "List the briefs of this codebase project — use it to turn a brief's name into its `path`",
  'and to orient yourself in the set. It does not attach a brief to this thread: the brief of this',
  'thread is the one it was opened on, or the one your first `update_brief` with a `title` founds.',
  'Ordered by `generatedAt`, newest first; equal timestamps by `path`, compared numerically by segment.',
  'Filter with `implemented` (`false` = not yet implemented).',
  'Each row: { path, title, origin?, implemented, generatedAt } — no brief content. `origin` is',
  '{ spec, from, to, roots? } for a brief generated from a release window; a brief written from a',
  'conversation has none.',
  'Paged: `limit` / `offset`, answered with `total` (counted after the filter) and `hasMore`.',
].join('\n');

/** `brief-tools-get-brief`'s description, verbatim (2.2.10 — the artifact read contract). */
const THREAD_GET_BRIEF_DESCRIPTION =
  "Read the brief this thread is anchored in. This is the ONLY way to the brief's content: the system prompt carries the brief's path and frontmatter, never its body and never its hash. There is no `path` parameter: the tool is scoped to the brief of this thread and cannot reach another one. Work in this order: call it with no parameters first — a short brief comes back whole. When the response is truncated it also carries `outline` (headings with line ranges and sizes): read only the sections you need by passing their ranges in `range`, several windows in one call. Use `stat: true` for the outline alone, and `regex` (or `query`) to find where something is — every hit carries the `section` range to read next. On truncation, call again with the arguments `truncationHint` gives. The returned `hash` arms `expectedHash` on the next `update_brief`; pass it as `hash` while reading in parts, and on CONTENT_CHANGED start again with `stat`. Call it before editing, and again after a system reminder says the file changed underneath you.";

/** `brief-tools-update-brief`'s description, verbatim (2.2.36 — the founding call with an optional `origin`). */
const THREAD_UPDATE_BRIEF_DESCRIPTION = [
  'Edit the brief of this thread — no `path` parameter, no way to reach another brief.',
  '',
  'FOUNDING: in a thread with no brief yet, the first call founds one. It REQUIRES `title` (the brief\'s heading) and `action` + `content`; pass `origin` to found a brief from a release window, omit it for a brief without one. A window that does not validate (undeclared or not-ready spec, unknown release, reversed or equal ends) is refused and nothing is created — do NOT retry without `origin`. The brief is attached to THIS thread. No `title` → MISSING_TITLE, nothing created. No `expectedHash` needed for it. Once the thread has a brief, `title` and `origin` are refused.',
  '',
  'TWO INPUT SHAPES, EXACTLY ONE PER CALL:',
  '- `action` + `content`: `replace` swaps the brief body, `append` adds at the end, `insert_after_section` places content after a section addressed by `anchor` or `heading`.',
  '- `textEdits`: literal substitutions over the whole brief, without resending untouched text. Use it for a few sentences; use `action` + `content` to write or rewrite.',
  '',
  '`find` matches BYTE FOR BYTE. `expectedMatches` OMITTED MEANS EXACTLY ONE; pass a number or `"all"`. Patterns are counted on the brief BEFORE the write.',
  '',
  '`expectedHash` is MANDATORY on every edit of an existing brief: pass the hash from `get_brief`. The brief is edited in parallel by this thread, a human in the UI and an implementer in the terminal.',
  '',
  'An `anchor` that no longer resolves appends at the end with a warning. A heading inside a code block is never a target; a `heading` matching several lands after the first, with a warning.',
  '',
  'Frontmatter is not editable here; only `implemented` is mutable, through its own route.',
].join('\n');

/** `brief-tools-list-brief-versions`' description, verbatim (thread mount). */
const THREAD_LIST_BRIEF_VERSIONS_DESCRIPTION =
  'List the version history of the brief — metadata only, never content. Use it to see what changed and when before pulling a specific snapshot with `get_brief_version`. There is no `path` parameter: the tool addresses the brief of this thread only.';

/** `brief-tools-get-brief-version`'s description, verbatim (thread mount). */
const THREAD_GET_BRIEF_VERSION_DESCRIPTION =
  'Read one historical snapshot of the brief, addressed by version number from `list_brief_versions`. Use it to see what the brief said before an edit — it does not restore anything and does not touch the live file. There is no `path` parameter: the tool addresses the brief of this thread only.';

const AGENT_ACTIONS = z.enum(['replace', 'append', 'insert_after_section']);

export function buildBriefToolsServer(
  ctx: BriefToolsContext,
  projectId: string | null = null,
): CapturedMcpServer {
  const { briefService, threadId } = ctx;
  /**
   * 2.1.151 — the thread's brief, `null` until one is pinned. Mutable: the
   * founding `update_brief` pins a brief mid-turn, and the next call of this
   * turn must address it rather than found a second one.
   */
  let threadBriefPath: string | null = ctx.briefPath;
  /**
   * 2.1.14 — the brief's addressing parameter, shaped by M43's
   * `explicit-addressing` rule and NOT decided here. The mount is `internal`,
   * where M21 declares thread isolation (`OWNER_THREAD_ISOLATION.brief`):
   * `path` is ABSENT, not optional.
   */
  const pathParam = addressingParam('path', artifactAddressingShape('brief', 'internal'), BRIEF_PATH_SCHEMA);

  /**
   * The shared envelope — see `operations/envelope.ts`. The local pair this
   * replaces dropped `hint` and `ConflictError.currentHash`, which on a brief
   * write is the same remedy it is on a page write.
   */
  const ok = (data: unknown, operation: string) =>
    toolSuccess(data, { operation, channel: 'mcp', project: projectId });
  /**
   * 2.1.26 — `update_brief`'s record: a stale hash is `BRIEF_CONFLICT` "with the
   * current hash AND content". The shared envelope forwards `currentHash` only,
   * so the conflict's `currentContent` — what the caller diffs against before it
   * retries, the field the REST rendering already returns — is added here.
   */
  const fail = (err: unknown) =>
    err instanceof ConflictError && err.currentContent !== undefined
      ? toolError(err.code, err.message, undefined, { currentHash: err.currentHash, currentContent: err.currentContent })
      : toolFailure(err);

  /**
   * The thread's brief — the only one this mount can reach. A thread without a
   * brief has none to read: `BRIEF_NOT_FOUND` (M21 `01ytpznn`).
   */
  const resolveBrief = (_args: Record<string, unknown>): string => {
    if (threadBriefPath === null) {
      throw new DomainError(
        'BRIEF_NOT_FOUND',
        'this thread has no brief yet',
        'found one with update_brief({ title, action, content }); list_briefs shows the briefs of this project',
      );
    }
    return threadBriefPath;
  };

  /**
   * 2.1.151 (M21 `01ytpznn`) — `brief-tools-list-briefs`, the `internal`
   * rendering of the catalog row `list_briefs` (moved from `transagent-tools`).
   * Its input is the row's (`implemented?`, `limit?`, `offset?`). The ORDER is
   * the operation's own, that of `briefService.listBriefs` (M21 `0kz2u8g7`); the
   * WINDOW follows M39's implicit matrix (`total` counted after the filter and
   * before the slice, `hasMore`). `echo-free`: rows carry the address, the
   * origin and the flag, never the brief's content. It attaches nothing.
   */
  const listBriefs = mcpTool(
    'list_briefs',
    LIST_BRIEFS_DESCRIPTION,
    {
      implemented: z.boolean().optional().describe('Narrow to implemented (true) or pending (false). Omit for all.'),
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
    },
    async (args) => {
      try {
        const rows = briefService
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

  /**
   * 2.1.13 — `brief-tools-get-brief`: `range` + the budget contract (a brief over
   * the budget read without `range` is `truncated: true` with a `truncationHint`
   * pointing at `range` — `BriefService.getBrief`), `readOnlyHint`, and the
   * row's two codes: an unknown path is `BRIEF_NOT_FOUND`, a window starting past
   * the end (or a malformed one) `INVALID_ARGUMENT`.
   *
   * 2.2.10 (spec-operation `get-brief`) — the answer is the service's payload of
   * the artifact read contract as is: the header (`path`, `hash`, `frontmatter`,
   * `lines`, `chars`), one view and `truncated` — no `body`, no `content`.
   *
   * 2.2.10 (mcp-tool `brief-tools-get-brief`) — the seven contract parameters
   * go to the service as given, with the `tool` channel, so every hint is
   * spelled as this tool's arguments.
   */
  const getBrief = mcpTool(
    'get_brief',
    THREAD_GET_BRIEF_DESCRIPTION,
    { ...pathParam, ...BRIEF_READ_ARGS },
    async (args) => {
      try {
        const readArgs: ArtifactReadArgs = {};
        if (args.range !== undefined) readArgs.range = args.range as ArtifactReadArgs['range'];
        if (typeof args.stat === 'boolean') readArgs.stat = args.stat;
        if (typeof args.query === 'string') readArgs.query = args.query;
        if (typeof args.regex === 'string') readArgs.regex = args.regex;
        if (typeof args.limit === 'number') readArgs.limit = args.limit;
        if (typeof args.offset === 'number') readArgs.offset = args.offset;
        if (typeof args.hash === 'string') readArgs.hash = args.hash;
        const brief = await briefService.getBrief(resolveBrief(args), { ...readArgs, channel: 'tool' });
        return ok(brief, 'get_brief');
      } catch (err) {
        return fail(err);
      }
    },
    { readOnlyHint: true },
  );

  /**
   * 0.2.86 (M43 `diff-field-names`) — the differential payload, described in the
   * SAME words as `update_plan`'s and the page tools'. One edit grammar across
   * every content write; the engine is `services/text-edits.ts`.
   */
  const textEditsParam = z
    .array(
      z.object({
        find: z
          .string()
          .describe(
            'Searched LITERALLY, byte for byte — no regex, no whitespace normalization. ' +
              'Copy it out of what you just read. Zero hits → FIND_NOT_FOUND, whose envelope tells you ' +
              'whether the pattern would have matched with whitespace collapsed.',
          ),
        replaceWith: z.string().describe('Inserted in place of every hit. "" deletes the matched text.'),
        expectedMatches: z
          .union([z.number().int().min(1), z.literal('all')])
          .optional()
          .describe(
            'How many hits you expect. OMITTING IT MEANS EXACTLY 1 — not "any number". ' +
              'Pass "all" to substitute every occurrence without committing to a count. ' +
              'Anything else → MATCH_COUNT_MISMATCH, which answers with the real count and each hit as anchor + line.',
          ),
      }),
    )
    .min(1);

  /**
   * 2.1.14 — `brief-tools-update-brief`: the entity's parameters (`action`,
   * `content`, `textEdits`, `anchor`, `heading`, `expectedHash`,
   * `changeSummary`) with its descriptions, and `path` only where the rule puts
   * it (nowhere on this mount). Exactly one input shape per call — `action` +
   * `content`, or `textEdits` — refused as `VALIDATION` before the file is read.
   */
  const updateBrief = mcpTool(
    'update_brief',
    THREAD_UPDATE_BRIEF_DESCRIPTION,
    {
      ...pathParam,
      title: z
        .string()
        .optional()
        .describe(
          'FOUNDING ONLY: the heading of the brief this call founds, in a thread that has no brief yet. Required then; refused once the thread has a brief.',
        ),
      /*
       * 2.2.36 (mcp-tool `brief-tools-update-brief`, M21 `us8e3fhv`) — the
       * founding call's release window, in the frontmatter's shape. The bounds
       * (empty names, equal or reversed ends, unknown releases, an unready
       * spec) are NOT in the schema: `createBrief` refuses them with their own
       * codes, before any file or pin.
       */
      origin: z
        .object({
          spec: z.string(),
          from: z.string().nullable(),
          to: z.string(),
          roots: z.array(z.string()).optional(),
        })
        .optional()
        .describe(
          'FOUNDING ONLY: `{ spec, from, to, roots? }` — the release window of a declared specification this brief is generated from; `to` required, `from: null` = from the beginning. Refused once the thread has a brief.',
        ),
      action: AGENT_ACTIONS.optional().describe(
        'ACTION SHAPE: what to do with `content` — swap the addressed range, add at the end, or insert after an addressed section. Required together with `content`; forbidden with `textEdits`.',
      ),
      content: z
        .string()
        .optional()
        .describe(
          'ACTION SHAPE: full text this edit contributes — write the range out. Required together with `action`; forbidden with `textEdits`.',
        ),
      textEdits: textEditsParam
        .optional()
        .describe(
          'DIFFERENTIAL SHAPE: `[{ find, replaceWith, expectedMatches? }]` applied to the whole brief. `find` is literal, byte for byte; `expectedMatches` omitted means exactly one hit, a number means exactly that many, `"all"` means every occurrence. Mutually exclusive with `action` and `content`.',
        ),
      anchor: z
        .string()
        .optional()
        .describe('Section anchor to address for `insert_after_section`. Unknown anchor degrades to append-at-end with a warning.'),
      heading: z
        .string()
        .optional()
        .describe('Heading text to address for `insert_after_section`, as an alternative to `anchor`.'),
      expectedHash: z
        .string()
        .optional()
        .describe(
          'sha256 of the brief as you last read it. Required on every edit of an existing brief; not needed for the founding call. Missing → VALIDATION; mismatch → BRIEF_CONFLICT carrying the current hash.',
        ),
      changeSummary: z
        .string()
        .optional()
        .describe('One-line description of what this edit changes, recorded with the version.'),
    },
    async (args) => {
      try {
        if (threadBriefPath === null) return await foundBrief(args);
        /*
         * 2.1.151 — `title` founds a brief and only in a thread without one; with
         * a pinned brief it is `VALIDATION`, and the pinned brief is not touched.
         * 2.2.36 (M21 `us8e3fhv`) — so is `origin`: the window is set when the
         * brief is founded and is immutable afterwards.
         */
        if (args.title !== undefined) {
          throw new DomainError(
            'VALIDATION',
            '`title` founds a brief, and this thread already has one',
            'drop `title` to edit the brief of this thread',
          );
        }
        if (args.origin !== undefined) {
          throw new DomainError(
            'VALIDATION',
            '`origin` is given when a brief is founded, and this thread already has one — its origin is immutable',
            'drop `origin` to edit the brief of this thread',
          );
        }
        const briefPath = resolveBrief(args);
        /**
         * The guard is the operation's, not the caller's discipline.
         *
         * This used to read `args.expectedHash ?? current.hash` — a fallback that
         * substituted the hash read moments earlier, so the comparison in
         * `BriefService.updateContent` could never fail and `BRIEF_CONFLICT` was
         * unreachable through this tool. A guard you cannot fail is not a guard;
         * two threads editing one brief overwrote each other in silence.
         *
         * Briefs are deliberately stricter than pages here: `update_page` treats a
         * missing hash as a deliberate overwrite (the editor never sends one),
         * while a brief write has no such legacy caller and must name what it
         * expected to be overwriting.
         */
        const expectedHash = typeof args.expectedHash === 'string' ? args.expectedHash.trim() : '';
        if (expectedHash === '') {
          throw new DomainError(
            'VALIDATION',
            'expectedHash is required: read the brief first and pass back the hash you read',
            'call get_brief and send its `hash` as `expectedHash`',
          );
        }
        /*
         * 2.1.14 — the input shape is settled on entry, before the file is read:
         * EXACTLY ONE of `action` + `content` (literal) or `textEdits`
         * (differential). Both, neither, or half of the action shape is
         * `VALIDATION` — the row's code for a malformed call (M21 `01ytpznn`).
         */
        const hasTextEdits = args.textEdits !== undefined;
        const hasAction = args.action !== undefined || args.content !== undefined;
        if (hasTextEdits === hasAction) {
          throw new DomainError(
            'VALIDATION',
            hasTextEdits
              ? 'pass either `textEdits` or `action` + `content`, not both'
              : 'nothing to write: pass `textEdits`, or `action` + `content`',
            'textEdits for a punctual change; action/content for a rewrite, append or section insert',
          );
        }
        /*
         * `anchor`/`heading` address `insert_after_section`'s insertion point and
         * nothing else. Sent with `textEdits` they used to be dropped in silence,
         * which reads to the caller as "my substitutions were scoped to that
         * section" — they never are; a `find` is matched over the whole body.
         * `update_page` refuses the analogous combination for the same reason.
         */
        if (hasTextEdits && (args.anchor !== undefined || args.heading !== undefined)) {
          throw new DomainError(
            'VALIDATION',
            '`anchor`/`heading` do not scope `textEdits`: every `find` is matched over the whole body',
            'drop them, or make the `find` itself unambiguous',
          );
        }
        if (hasAction && (args.action === undefined || typeof args.content !== 'string')) {
          throw new DomainError(
            'VALIDATION',
            '`action` and `content` go together',
            'pass both — or use `textEdits` for literal substitutions',
          );
        }
        const current = await briefService.getBrief(briefPath, { full: true });
        /*
         * The guard runs BEFORE the edits, as it does in `update_page`
         * (`page-write.ts`) and `update_plan` (`plan.ts`) — `updateContent`
         * re-checks it under the write lock and that is what actually protects
         * the file, but reaching it only after `applyTextEdits` means a stale
         * caller is answered by the DIFF: `FIND_NOT_FOUND` against a body it
         * never read, telling it to copy the fragment more carefully. The thing
         * it needs to hear is `BRIEF_CONFLICT` — someone else wrote, re-read.
         */
        if (expectedHash !== current.hash) {
          throw new ConflictError(
            'BRIEF_CONFLICT',
            'brief changed since last read',
            current.hash,
            current.content,
          );
        }
        let newBody: string;
        let replacements: number | undefined;
        let warning: string | undefined;
        if (hasTextEdits) {
          const applied = applyTextEdits(current.body, args.textEdits as TextEdit[], briefPositionResolver(current.content, current.body));
          newBody = applied.text;
          replacements = applied.replacements;
        } else {
          const composed = composeBriefBody(
            current.body,
            args.action as 'replace' | 'append' | 'insert_after_section',
            args.content as string,
            typeof args.anchor === 'string' ? args.anchor : undefined,
            typeof args.heading === 'string' ? args.heading : undefined,
          );
          newBody = composed.body;
          warning = composed.warning;
        }
        // Reconstruct full content with original frontmatter (immutable for agent).
        const matter = await import('gray-matter');
        const newContent = matter.default.stringify(newBody, current.frontmatter as Record<string, unknown>);
        const result = await briefService.updateContent({
          path: briefPath,
          content: newContent,
          expectedHash,
          changedBy: 'agent',
          changeSummary: typeof args.changeSummary === 'string' ? args.changeSummary : undefined,
        });
        /**
         * echo-free: the timeline, plus what the caller could not predict — the
         * count, and (2.0.0) where an `insert_after_section` did NOT land as asked.
         */
        return ok(
          {
            newHash: result.newHash,
            ...(replacements !== undefined ? { replacements } : {}),
            ...(warning !== undefined ? { warning } : {}),
          },
          'update_brief',
        );
      } catch (err) {
        return fail(err);
      }
    },
    // The entity's hints: a write (`readOnlyHint: 0`), not idempotent
    // (`idempotentHint: 0` — `append`, `insert_after_section`, `textEdits`).
    { readOnlyHint: false, idempotentHint: false },
  );

  /**
   * 2.1.151 (M21 `01ytpznn`, `m21srvct` `attachNewBrief`) — the founding call of
   * `update_brief` in a thread without a brief. `title` is checked first
   * (`MISSING_TITLE`), then the shape: only `action` + `content` founds —
   * `textEdits` has nothing to substitute in (`VALIDATION`). Every refusal falls
   * before the file is written, so it leaves neither a file nor a pin.
   *
   * 2.2.36 (M21 `us8e3fhv`, `teov6qxc`) — an `origin` is mapped to the
   * service's create shape (`spec→specProjectId`, `from→fromReleaseName`,
   * `to→toReleaseName`, `roots`) and validated by `createBrief` like on the
   * other founding routes; its refusal also leaves neither a file nor a pin.
   */
  async function foundBrief(args: Record<string, unknown>) {
    if (typeof args.title !== 'string' || args.title.trim() === '') {
      throw new DomainError(
        'MISSING_TITLE',
        'this thread has no brief yet: the first update_brief founds one and requires `title`',
        'pass `title` (the heading of the brief) together with `action` + `content`',
      );
    }
    if (args.textEdits !== undefined) {
      throw new DomainError(
        'VALIDATION',
        'a brief is founded with `action` + `content`, not `textEdits` — there is no body to substitute in yet',
        'pass `title` with `action` + `content`',
      );
    }
    if (args.action === undefined || typeof args.content !== 'string') {
      throw new DomainError(
        'VALIDATION',
        '`action` and `content` go together, and the founding call needs both',
        'pass `title` with `action` + `content`',
      );
    }
    const origin = toCreateOrigin(args.origin);
    const founded = await briefService.attachNewBrief({
      threadId,
      title: args.title,
      action: args.action as 'replace' | 'append' | 'insert_after_section',
      content: args.content,
      anchor: typeof args.anchor === 'string' ? args.anchor : undefined,
      heading: typeof args.heading === 'string' ? args.heading : undefined,
      ...(origin !== undefined ? { origin } : {}),
    });
    threadBriefPath = founded.briefPath;
    return ok(
      {
        newHash: founded.hash,
        briefPath: founded.briefPath,
        ...(founded.warning !== undefined ? { warning: founded.warning } : {}),
      },
      'update_brief',
    );
  }

  const listBriefVersions = mcpTool(
    'list_brief_versions',
    THREAD_LIST_BRIEF_VERSIONS_DESCRIPTION,
    {
      ...pathParam,
      // The row's history window (`limit` / `offset`, `katalog-operacji-m21`
      // row 6) — the catalog's paging, rendered in every channel.
      limit: z.number().int().positive().optional(),
      offset: z.number().int().nonnegative().optional(),
    },
    async (args) => {
      try {
        const briefPath = resolveBrief(args);
        // Existence first (inside the service), so an unknown path is
        // BRIEF_NOT_FOUND with alternatives, not an empty list.
        const all = [...(await briefService.listVersionsAddressed(briefPath))].reverse();
        const offset = typeof args.offset === 'number' ? args.offset : 0;
        const limit = typeof args.limit === 'number' ? args.limit : all.length;
        return ok({ versions: all.slice(offset, offset + limit), total: all.length }, 'list_brief_versions');
      } catch (err) {
        return fail(err);
      }
    },
    { readOnlyHint: true },
  );

  const getBriefVersion = mcpTool(
    'get_brief_version',
    THREAD_GET_BRIEF_VERSION_DESCRIPTION,
    {
      ...pathParam,
      // 2.1.26 — `integer`, with no lower bound in the schema: a number off the
      // history (0 included) is the record's `INVALID_ARGUMENT` stating 1..N.
      version: z.number().int().describe('Version number, from list_brief_versions.'),
    },
    async (args) => {
      try {
        const briefPath = resolveBrief(args);
        // Existence first (inside the service), for the same reason as
        // `list_brief_versions`: a near-miss filename must be answered with the
        // real paths (BRIEF_NOT_FOUND), not with "that version is missing" —
        // which sends the caller looking for a version. A version off the
        // history is INVALID_ARGUMENT stating 1..N (ASSUMPTION:dev-0003).
        const v = await briefService.getVersionAddressed(briefPath, Number(args.version));
        return ok(v, 'get_brief_version');
      } catch (err) {
        return fail(err);
      }
    },
    { readOnlyHint: true },
  );

  return createMcpServer({
    name: 'brief-tools',
    tools: [listBriefs, getBrief, updateBrief, listBriefVersions, getBriefVersion],
  });
}

/**
 * 2.2.36 (M21 `us8e3fhv`) — the tool's `origin` `{ spec, from, to, roots? }`
 * as the service's `BriefCreateOrigin`. The schema has already shaped it;
 * `createBrief` normalizes `roots` (omitted or `[]` = all roots, not written).
 */
function toCreateOrigin(raw: unknown): BriefCreateOrigin | undefined {
  if (raw === undefined || raw === null) return undefined;
  const o = raw as { spec: string; from: string | null; to: string; roots?: string[] };
  return {
    specProjectId: o.spec,
    fromReleaseName: o.from,
    toReleaseName: o.to,
    ...(o.roots !== undefined ? { roots: o.roots } : {}),
  };
}

/**
 * Mismatch positions as anchor + line (M43 `match-count-declared`), never a
 * byte offset. The section walk itself is `bodyPositionResolver` — shared with
 * the page and plan writers, because a second copy of the innermost-section
 * rule is a second thing to get wrong, and this file carried one.
 *
 * What is brief-specific is only the frame: the engine matches over the body
 * alone, but the reported line is a WHOLE-FILE line — the frame `get_brief`'s
 * `range` counts in, so a caller can re-read the hit with it (same rule as
 * `pagePositionResolver`).
 */
function briefPositionResolver(fullText: string, body: string): PositionResolver {
  const bodyFirstLine = Math.max(0, fullText.split('\n').length - body.split('\n').length);
  const inBody = bodyPositionResolver(body);
  return (offset, sourceText): MatchPosition => {
    const pos = inBody(offset, sourceText);
    return { anchor: pos.anchor, line: pos.line + bodyFirstLine };
  };
}
