/**
 * `implementation-tools` — M65's in-process MCP server: the tools of a role
 * thread of a brief implementation (M65 L3 `g6kq8zug`, `1zgve19j`).
 *
 * The thread is pinned (`chat_thread.implementation_pin`, M65 `aj9u2eyh`) to
 * `{ implementationPath, role, unitId?, portionId? }`, and the tools know the
 * pin: no tool takes a path or an id of the implementation, its unit or its
 * portion. The server is mounted according to the pin's role
 * ({@link IMPLEMENTATION_TOOLS_BY_ROLE}): each role gets only the tools it uses.
 *
 * The module is in the SECOND posture of L3: it owns no catalog operation —
 * these tools work on the implementation file in the code repository, not on
 * the specification's content. Of the specification it only reads (the brief,
 * through the code project's read of its declared, confirmed spec projects,
 * M64), so the value's profile gate admits class `read` alone. Every tool reads
 * the implementation file afresh at its call; none writes it — only the loop
 * does. `submit_result` hands the result to the loop in the server's memory
 * ({@link PendingRoleResults}).
 *
 * 2.1.106 (M65 `qcaf58bk`–`y0vekwau`): the builder's code changes —
 * `write_code_file`, `smart_replace`, `move_code_file`, `delete_code_file` — run in the host
 * process on the code root ({@link CodeWriter}), past the `sources` root's
 * facade (the one exception to its `zapis = nie`, M62 `dntcorie`). They never
 * touch the implementation file (`.claude4spec/` is excluded), commit nothing
 * and leave the git index alone.
 *
 * 2.1.107 (M65 `on2dufms`, `u8q0d4zj`): the implementation file is read from
 * the root of the `implementations` kind, resolved from the registry by kind
 * ({@link ImplementationToolsContext.implementations}); the pin's
 * `implementationPath` is `<id>.json`, relative to that root. No directory
 * literal, no recognition of the root by its id, and no assumption that the
 * file lies under the code root.
 */
import { z } from 'zod';
import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { DomainError } from '../services/tags.js';
import {
  type ImplementationBriefRef,
  type ImplementationFile,
  type ImplementationPin,
  type ImplementationRole,
  type ImplementationUnit,
} from '../../shared/implementations.js';
import {
  ImplementationFileError,
  ImplementationIdError,
  isValidImplementationId,
  readImplementationFile,
  type ImplementationsRoot,
} from '../implementations/implementation-file.js';
import { validatePlanDraft, type PlanReadResolver } from '../implementations/plan-validator.js';
import { PENDING_ROLE_RESULTS, roleThreadKey, validateRoleResult, type PendingRoleResults } from '../implementations/role-results.js';
import { unitDiff } from '../implementations/unit-diff.js';
import {
  getSpecProjectBrief,
  specProjectReleaseDiff,
  SpecProjectReadError,
  type SpecProjectReadsDeps,
} from '../code-spec-projects/spec-project-reads.js';
import type { MCPEntityDelta, MCPPageDeltaLight } from './release-tools/types.js';
import { CODE_WRITE_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import { CodeWriteError, CodeWriter } from '../implementations/code-write.js';
import { treeUnchangedSince, unitCommitShas } from '../implementations/code-git.js';

export const IMPLEMENTATION_TOOLS_SERVER = 'implementation-tools';

// ── the records' text, verbatim ────────────────────────────────────────────────

export const GET_BRIEF_DESCRIPTION =
  'Read the brief this implementation turns into a plan, from the specification project that owns it. Takes no arguments.';
export const GET_DEPENDENCIES_DESCRIPTION =
  'List the units your unit depends on, with their title, goal, status and — for a committed unit — the SHA of its commit, so you can build on what they delivered and read their code as of that commit. Takes no arguments.';
export const GET_IMPLEMENTATION_OVERVIEW_DESCRIPTION =
  'Show all waves and units of this implementation with their status, to see where your work sits. Takes no arguments.';
export const GET_MY_UNIT_DESCRIPTION =
  'Read the unit this thread is pinned to: its goal, the spec pages and entities to read, the current round, the scope of your portion when you have one, and the open findings of this round. Takes no arguments: the pin decides the unit.';
export const GET_UNIT_DIFF_DESCRIPTION =
  'Read the changes your unit made to the code since it started (its base commit), tracked and new untracked files alike, without the implementation file itself. Each file has a `status`; a moved file shows as `renamed` with its old path in `from`, also when it is not tracked yet. Pass `stat: true` to get only the list of files with added and removed line counts — cheap, and a good first call before reading the full diff. A diff over the response budget ends on a whole file with `truncated: true` and `nextPath`; call again with `fromPath` set to it to read the rest.';
export const SUBMIT_RESULT_DESCRIPTION =
  "Hand your role's result to the implementation loop. This is the only way your work is recorded. The result is validated against your role's schema; on error, fix it and call again in the same turn. A builder reporting `finished` without having changed any file in this thread is refused: make the changes you meant to make and submit again, or — if your unit really needs no change — submit the same result with `confirmNoChanges: true`.";
export const VALIDATE_PLAN_DESCRIPTION =
  'Check a draft of waves and units against the implementation plan schema before you submit it. Returns every problem at once; an empty list means submit_result will accept it.';

// 2.1.106 (M65 `qcaf58bk`) — the builder's code changes.
export const WRITE_CODE_FILE_DESCRIPTION =
  "Create or overwrite one text file of this project's code. `path` is relative to the code root; an absolute path inside the root works too. Missing directories are created. Overwriting an existing file requires `expectedHash` — the `hash` from get_code_file or from your previous write. A call without it, or with a stale one, is refused together with the file's current hash, so re-read the file and retry. Content identical to the file returns `unchanged`, so repeating a call is safe. Line endings, BOM and the final newline of an existing file are kept. To change part of a file, prefer smart_replace. Nothing is committed. A refusal says what to do next and carries the data you need to retry.";
// 2.1.106 (M65 `eyds5h71`) — the builder's find-and-replace edit.
export const SMART_REPLACE_DESCRIPTION =
  "Change part of one text file of this project's code by literal find-and-replace edits, applied all or none. Each edit's `find` must match `expectedMatches` times (default 1). Matching tries, in order: exact (line endings normalised), ignoring trailing whitespace, ignoring indentation — the first level with a hit decides, and at the indentation level `replaceWith` is re-indented like the matched block. `expectedMatches: \"all\"` replaces exact matches only: if `find` hits only at a tolerant level, the call is refused with the hits and their lines, so state the count instead. Each replacement reports `matchedBy` and its line range; on a tolerant level it also returns `matchedText`, the file lines actually replaced — check it. Use `match: \"literal\"` where whitespace is content (e.g. a Makefile). A miss returns where the match diverged and a near candidate, so fix `find` from that instead of re-reading the whole file. Line endings and BOM are kept. Prefer this over rewriting a file. Nothing is committed.";
export const MOVE_CODE_FILE_DESCRIPTION =
  "Move or rename one file of this project's code, text or binary. Missing target directories are created. The target must not exist, except when only the letter case of the same file changes; an existing target is refused together with its hash, so you can overwrite it deliberately with write_code_file. Moves files only, not directories. Returns `references`: text files that still contain the old path, as candidates to update — a relative import (`../`) may not be listed, so check imports near the moved file yourself. Nothing is committed.";
export const DELETE_CODE_FILE_DESCRIPTION =
  "Delete one file of this project's code, text or binary. Deleting a file that does not exist returns `unchanged`, so repeating a call is safe. Returns `references`: text files that still contain the deleted path, as candidates to update — a relative import (`../`) may not be listed. Nothing is committed.";

/** The records' hints: the reads are read-only and idempotent; `submit_result` is not idempotent. */
const READ_HINTS = { readOnlyHint: true, idempotentHint: true } as const;
const SUBMIT_HINTS = { idempotentHint: false } as const;
/** The write records' hints: not read-only, destructive, closed world; `move_code_file` alone is not idempotent. */
const WRITE_HINTS = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;
const MOVE_HINTS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
/** `smart_replace`'s record: not read-only, destructive, not idempotent (a repeat misses its `find`), closed world. */
const EDIT_HINTS = MOVE_HINTS;

/**
 * The tools each role mounts, in the order of the `<tooling>` line
 * (`szablon-tooling-implementation-tools`), per M65 `1zgve19j` (2.1.106):
 *   - the code changes (`write_code_file`, `smart_replace`, `move_code_file`,
 *     `delete_code_file`) — the builder alone, the one role that changes code;
 *   - `get_unit_diff` — builder, verifier and reviewer (the planner has no unit,
 *     so no diff to read);
 *   - `get_brief` — the planner alone;
 *   - the rest of the server — every role.
 * ASSUMPTION:implementation-tools-by-role — "the rest" is read through the pin:
 * the unit tools (`get_my_unit`, `get_dependencies`) go to the roles that have a
 * unit, `validate_plan` to the planner, the overview and `submit_result` to all.
 */
export const IMPLEMENTATION_TOOLS_BY_ROLE: Readonly<Record<ImplementationRole, readonly string[]>> = Object.freeze({
  planner: ['get_implementation_overview', 'get_brief', 'validate_plan', 'submit_result'],
  builder: [
    'get_my_unit',
    'get_dependencies',
    'get_implementation_overview',
    'get_unit_diff',
    'submit_result',
    'write_code_file',
    'smart_replace',
    'move_code_file',
    'delete_code_file',
  ],
  verifier: ['get_my_unit', 'get_dependencies', 'get_implementation_overview', 'get_unit_diff', 'submit_result'],
  reviewer: ['get_my_unit', 'get_dependencies', 'get_implementation_overview', 'get_unit_diff', 'submit_result'],
});

// ── refusals ──────────────────────────────────────────────────────────────────

/** The thread's pin has no unit (the planner) and the tool needs one. */
export const PIN_MISSING = 'PIN_MISSING';
/**
 * ASSUMPTION:implementation-tools-refusals — the records name only
 * `PIN_MISSING` and `RESULT_ALREADY_SUBMITTED`; a pin naming a file, unit or
 * portion the file does not have is `PIN_INVALID`, a missing file
 * `IMPLEMENTATION_NOT_FOUND`, and a diff of a unit that has not entered
 * `building` (no `baseSha`) `UNIT_NOT_STARTED`.
 */
export const PIN_INVALID = 'PIN_INVALID';
export const IMPLEMENTATION_NOT_FOUND = 'IMPLEMENTATION_NOT_FOUND';
export const UNIT_NOT_STARTED = 'UNIT_NOT_STARTED';
/**
 * 2.1.106 (M65 `1zgve19j`): the builder's `finished` while its thread changed
 * nothing in the tree against the loop's snapshot from before the role thread.
 */
export const NO_CHANGES = 'NO_CHANGES';

// ── what the server reads of the specification ────────────────────────────────

/** The reads of the brief's specification project the tools need. */
export interface ImplementationSpecSources {
  /** The brief's text (`get_brief`). */
  readBrief(ref: ImplementationBriefRef): Promise<{ body: string; truncated?: boolean; truncationHint?: string }>;
  /** What the plan validator checks `read` against, at the brief's `toRelease`. */
  planReads(ref: ImplementationBriefRef): PlanReadResolver;
}

/** Entity reads are paged by this many slugs (the release diff's window). */
const ENTITY_READ_CHUNK = 50;

/**
 * The release delta's answer that a read names nothing of the brief's project:
 * a page key whose root is no page root of the project (`INVALID_PATHS_FILTER`
 * — a well-formed key that is absent is an empty delta, not an error), and an
 * entity type the delta refuses as a filter. Only these become "does not
 * exist"; every other refusal — the spec project's own (`SpecProjectReadError`:
 * not declared, not confirmed, unavailable), an unresolvable `toRelease`
 * (`RELEASE_NOT_FOUND`, `VALIDATION`, `INVALID_DIFF_RANGE`) — propagates as the
 * tool's error, so the planner sees the real refusal instead of every read
 * reported missing.
 */
const UNKNOWN_PAGE_CODES: ReadonlySet<string> = new Set(['INVALID_PATHS_FILTER']);
const UNKNOWN_ENTITY_TYPE_CODES: ReadonlySet<string> = new Set(['INVALID_ENTITY_TYPES_FILTER']);

function isUnknownRead(err: unknown, codes: ReadonlySet<string>): boolean {
  return !(err instanceof SpecProjectReadError) && err instanceof DomainError && codes.has(err.code);
}

/**
 * M65 requires of M64 (`m65-requires-m64`): the brief and the release deltas are
 * read from the specification project confirmed on this machine, the same way
 * the code project's agent reads them (`get_spec_project_brief`,
 * `spec_project_release_diff`) — so without the consent there is no brief.
 */
export function specProjectSources(deps: SpecProjectReadsDeps): ImplementationSpecSources {
  return {
    readBrief: async (ref) => {
      const brief = await getSpecProjectBrief(deps, { specProject: ref.projectId, path: ref.path });
      return {
        body: brief.body,
        ...(brief.truncated ? { truncated: true, truncationHint: brief.truncationHint } : {}),
      };
    },
    planReads: (ref) => ({
      page: async (key) => {
        try {
          const diff = await specProjectReleaseDiff(deps, {
            specProject: ref.projectId,
            fromReleaseName: null,
            toReleaseName: ref.toRelease,
            include: ['pages'],
            paths: [key],
            summaryOnly: true,
          });
          const page = (diff.pages as MCPPageDeltaLight[] | undefined)?.[0];
          if (!page || page.op === 'delete') return null;
          return { sections: (page.sectionMap ?? []).map((s) => ({ anchor: s.anchor, size: s.size })) };
        } catch (err) {
          if (isUnknownRead(err, UNKNOWN_PAGE_CODES)) return null; // a key outside the project's page roots
          throw err;
        }
      },
      entities: async (type, slugs) => {
        const out = new Map<string, number>();
        for (let i = 0; i < slugs.length; i += ENTITY_READ_CHUNK) {
          const chunk = slugs.slice(i, i + ENTITY_READ_CHUNK);
          try {
            const diff = await specProjectReleaseDiff(deps, {
              specProject: ref.projectId,
              fromReleaseName: null,
              toReleaseName: ref.toRelease,
              include: ['entities'],
              entityTypes: [type],
              slugs: chunk,
              limit: chunk.length,
            });
            for (const e of (diff.entities ?? []) as MCPEntityDelta[]) {
              if (e.op === 'delete') continue;
              out.set(e.slug, e.after ? JSON.stringify(e.after).length : 0);
            }
          } catch (err) {
            if (isUnknownRead(err, UNKNOWN_ENTITY_TYPE_CODES)) return out; // a type the delta refuses: none of its slugs exist
            throw err;
          }
        }
        return out;
      },
    }),
  };
}

// ── the server ────────────────────────────────────────────────────────────────

export interface ImplementationToolsContext {
  /** The role thread — the key of its pending result. */
  threadId: string;
  /** The thread's pin, from `chat_thread.implementation_pin`. */
  pin: ImplementationPin;
  /** The code root of the Codebase project — where git runs and the builder's code changes land. */
  codeRoot: string;
  /**
   * 2.1.107 — the root of the `implementations` kind, resolved from the
   * registry by kind (`implementationsRoot`); `pin.implementationPath` is
   * relative to it. Not derived from `codeRoot`.
   */
  implementations: ImplementationsRoot;
  projectId: string | null;
  sources: ImplementationSpecSources;
  /** Where `submit_result` hands the result; the process's store by default. */
  results?: PendingRoleResults;
  /** `get_unit_diff`'s response budget in characters (default: the discovery core's). */
  diffBudgetChars?: number;
}

/**
 * `<id>` of the pin's `implementationPath` — `<id>.json`, relative to the
 * implementations root (M65 `u8q0d4zj`); `null` when the path is not one (a
 * path with a directory, the old code-root-relative form included, names no
 * file of the root).
 */
export function implementationIdFromPath(implementationPath: string): string | null {
  const p = implementationPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (p.includes('/') || !p.endsWith('.json')) return null;
  const id = p.slice(0, -'.json'.length);
  return isValidImplementationId(id) ? id : null;
}

function readPinnedFile(ctx: ImplementationToolsContext): ImplementationFile {
  const id = implementationIdFromPath(ctx.pin.implementationPath);
  if (id === null) {
    throw new DomainError(PIN_INVALID, `the pin's implementationPath '${ctx.pin.implementationPath}' is not an implementation file`);
  }
  const file = readImplementationFile(ctx.implementations, id);
  if (!file) {
    throw new DomainError(IMPLEMENTATION_NOT_FOUND, `the implementation file '${ctx.pin.implementationPath}' does not exist`);
  }
  return file;
}

function pinnedUnit(ctx: ImplementationToolsContext, file: ImplementationFile): ImplementationUnit {
  const unitId = ctx.pin.unitId;
  if (unitId === undefined) {
    throw new DomainError(PIN_MISSING, `this thread is pinned without a unit (role ${ctx.pin.role})`, 'the planner has no unit: read the brief with get_brief and the plan with get_implementation_overview');
  }
  for (const w of file.waves) for (const u of w.units) if (u.id === unitId) return u;
  throw new DomainError(PIN_INVALID, `the pinned unit '${unitId}' is not in the implementation file`);
}

export function buildImplementationToolsServer(ctx: ImplementationToolsContext): CapturedMcpServer {
  const results = ctx.results ?? PENDING_ROLE_RESULTS;
  const ok = (data: unknown, operation: string) => toolSuccess(data, { operation, channel: 'internal', project: ctx.projectId });
  const guarded = (operation: string, run: (args: Record<string, unknown>) => Promise<unknown> | unknown) =>
    async (args: Record<string, unknown>) => {
      try {
        return ok(await run(args), operation);
      } catch (err) {
        if (err instanceof SpecProjectReadError) return toolError(err.code, err.message, err.hint, err.extra);
        if (err instanceof ImplementationFileError || err instanceof ImplementationIdError) {
          return toolError(err.code, err.message);
        }
        if (err instanceof CodeWriteError) return toolError(err.code, err.message, err.hint, err.data);
        return toolFailure(err);
      }
    };

  const writer = new CodeWriter({ codeRoot: ctx.codeRoot });
  const all = {
    get_my_unit: mcpTool(
      'get_my_unit',
      GET_MY_UNIT_DESCRIPTION,
      {},
      guarded('get_my_unit', () => {
        const file = readPinnedFile(ctx);
        const unit = pinnedUnit(ctx, file);
        let portion: { id: string; scope: string } | null = null;
        if (ctx.pin.role === 'builder' && unit.round === 1 && ctx.pin.portionId !== undefined) {
          const p = unit.portions.find((x) => x.id === ctx.pin.portionId);
          if (!p) throw new DomainError(PIN_INVALID, `the pinned portion '${ctx.pin.portionId}' is not in unit '${unit.id}'`);
          portion = { id: p.id, scope: p.scope };
        }
        return {
          id: unit.id,
          title: unit.title,
          goal: unit.goal,
          read: unit.read,
          round: unit.round,
          portion,
          findings: unit.findings.map((f) => ({ from: f.from, file: f.file, line: f.line, text: f.text })),
        };
      }),
      READ_HINTS,
    ),
    get_dependencies: mcpTool(
      'get_dependencies',
      GET_DEPENDENCIES_DESCRIPTION,
      {},
      guarded('get_dependencies', async () => {
        const file = readPinnedFile(ctx);
        const unit = pinnedUnit(ctx, file);
        const byId = new Map(file.waves.flatMap((w) => w.units.map((u) => [u.id, u] as const)));
        const deps = unit.dependsOn.map((id) => byId.get(id)).filter((u): u is ImplementationUnit => u !== undefined);
        // The file holds no sha: a committed unit's commit is found in history by the pair of
        // trailers `C4s-Implementation: <id>` + `C4s-Unit: <unitId>` (unit ids repeat across implementations).
        const shas = deps.some((u) => u.status === 'committed') ? await unitCommitShas(ctx.codeRoot, file.id) : new Map<string, string>();
        const units = deps.map((u) => ({
          id: u.id,
          title: u.title,
          goal: u.goal,
          status: u.status,
          commit: u.status === 'committed' ? (shas.get(u.id) ?? null) : null,
        }));
        return { units };
      }),
      READ_HINTS,
    ),
    get_implementation_overview: mcpTool(
      'get_implementation_overview',
      GET_IMPLEMENTATION_OVERVIEW_DESCRIPTION,
      {},
      guarded('get_implementation_overview', () => {
        const file = readPinnedFile(ctx);
        return {
          waves: file.waves.map((w) => ({
            id: w.id,
            title: w.title,
            units: w.units.map((u) => ({ id: u.id, title: u.title, status: u.status })),
          })),
          waiting: file.waiting ? { reason: file.waiting.reason, question: file.waiting.question } : null,
        };
      }),
      READ_HINTS,
    ),
    get_unit_diff: mcpTool(
      'get_unit_diff',
      GET_UNIT_DIFF_DESCRIPTION,
      {
        path: z
          .string()
          .optional()
          .describe('Limit the diff to one file path relative to the repository root.'),
        stat: z.boolean().optional().default(false).describe('Return only `files[]` with line counts, without the diff text.'),
        fromPath: z
          .string()
          .optional()
          .describe('Continue a truncated diff from this file — the `nextPath` of the previous answer.'),
      },
      guarded('get_unit_diff', async (args) => {
        const file = readPinnedFile(ctx);
        const unit = pinnedUnit(ctx, file);
        if (unit.baseSha === null) {
          throw new DomainError(UNIT_NOT_STARTED, `unit '${unit.id}' has not started: it has no base commit yet`);
        }
        return unitDiff(ctx.codeRoot, ctx.implementations, unit.baseSha, {
          path: args.path as string | undefined,
          stat: args.stat === true,
          fromPath: args.fromPath as string | undefined,
          ...(ctx.diffBudgetChars !== undefined ? { budgetChars: ctx.diffBudgetChars } : {}),
        });
      }),
      READ_HINTS,
    ),
    get_brief: mcpTool(
      'get_brief',
      GET_BRIEF_DESCRIPTION,
      {},
      guarded('get_brief', async () => {
        const file = readPinnedFile(ctx);
        const brief = await ctx.sources.readBrief(file.brief);
        return {
          body: brief.body,
          fromRelease: file.brief.fromRelease,
          toRelease: file.brief.toRelease,
          ...(brief.truncated ? { truncated: true, truncationHint: brief.truncationHint } : {}),
        };
      }),
      READ_HINTS,
    ),
    validate_plan: mcpTool(
      'validate_plan',
      VALIDATE_PLAN_DESCRIPTION,
      {
        waves: z
          .array(z.object({}).passthrough())
          .describe(
            'Draft waves: each with id, title and units; each unit with id, title, goal, dependsOn, read and portions (id, scope).',
          ),
      },
      guarded('validate_plan', async (args) => {
        const file = readPinnedFile(ctx);
        const { problems } = await validatePlanDraft(args.waves, ctx.sources.planReads(file.brief));
        return { problems };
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
            'planner: { waves }. builder: { status: finished|stopped-early, deviations: [{ kind: drift|missing|incorrect|clarification, description }] }. verifier: { verdict: covered|gaps, findings: [{ file, line, text }] }. reviewer: { verdict: approve|changes, findings: [{ file, line, text }] }.',
          ),
        confirmNoChanges: z
          .boolean()
          .optional()
          .default(false)
          .describe('Builder only. Set to true after a refusal for no changes, when your unit really needs no change to the code.'),
      },
      guarded('submit_result', async (args) => {
        const file = readPinnedFile(ctx);
        if (ctx.pin.role !== 'planner') pinnedUnit(ctx, file);
        const checked = await validateRoleResult(ctx.pin.role, args.result, ctx.sources.planReads(file.brief));
        if (!checked.result) return { accepted: false, problems: checked.problems };
        // 2.1.106 (M65 `1zgve19j`): a builder's `finished` with no change of the tree against the
        // loop's snapshot from before this role thread is refused, unless it confirms there is none.
        if (checked.result.role === 'builder' && checked.result.status === 'finished' && args.confirmNoChanges !== true) {
          const snapshot = results.snapshotOf(roleThreadKey(ctx.codeRoot, ctx.pin));
          if (snapshot !== undefined && (await treeUnchangedSince(ctx.codeRoot, ctx.implementations, snapshot))) {
            throw new DomainError(
              NO_CHANGES,
              'you report `finished`, but this thread changed no file of the code',
              'make the changes you meant to make and submit again; if your unit really needs no change, submit the same result with `confirmNoChanges: true`',
            );
          }
        }
        results.submit(ctx.threadId, checked.result);
        return { accepted: true };
      }),
      SUBMIT_HINTS,
    ),
    write_code_file: mcpTool(
      'write_code_file',
      WRITE_CODE_FILE_DESCRIPTION,
      {
        path: z.string().describe('File path relative to the code root, or an absolute path inside it.'),
        content: z.string().describe('The full new text of the file.'),
        expectedHash: z
          .string()
          .optional()
          .describe(
            "The file's `hash` as you last read or wrote it. Required to overwrite an existing file; omit it only when creating a new one.",
          ),
      },
      guarded('write_code_file', (args) =>
        writer.writeFile({ path: args.path, content: args.content, expectedHash: args.expectedHash }),
      ),
      WRITE_HINTS,
    ),
    smart_replace: mcpTool(
      'smart_replace',
      SMART_REPLACE_DESCRIPTION,
      {
        path: z
          .string()
          .describe('File path relative to the code root, or an absolute path inside it. The file must exist.'),
        textEdits: z
          .array(
            z.object({
              find: z.string(),
              replaceWith: z.string(),
              expectedMatches: z.union([z.number().int().min(1), z.literal('all')]).optional(),
            }),
          )
          .describe(
            'Edits as `{ find, replaceWith, expectedMatches? }`. `find` is text copied from the file; `replaceWith` replaces every hit; `expectedMatches` is a number or "all" and defaults to 1. Edits must not overlap.',
          ),
        match: z
          .enum(['smart', 'literal'])
          .default('smart')
          .describe('"smart" tries exact, then trailing-whitespace, then indentation matching; "literal" allows exact matching only.'),
        expectedHash: z
          .string()
          .optional()
          .describe("The file's `hash` as you last read or wrote it. Optional: `find` already checks the content."),
      },
      guarded('smart_replace', (args) =>
        writer.smartReplace({ path: args.path, textEdits: args.textEdits, match: args.match, expectedHash: args.expectedHash }),
      ),
      EDIT_HINTS,
    ),
    move_code_file: mcpTool(
      'move_code_file',
      MOVE_CODE_FILE_DESCRIPTION,
      {
        from: z.string().describe('Current file path relative to the code root, or an absolute path inside it.'),
        to: z.string().describe('New file path relative to the code root, or an absolute path inside it.'),
      },
      guarded('move_code_file', (args) => writer.moveFile({ from: args.from, to: args.to })),
      MOVE_HINTS,
    ),
    delete_code_file: mcpTool(
      'delete_code_file',
      DELETE_CODE_FILE_DESCRIPTION,
      {
        path: z.string().describe('File path relative to the code root, or an absolute path inside it.'),
      },
      guarded('delete_code_file', (args) => writer.deleteFile({ path: args.path })),
      WRITE_HINTS,
    ),
  } as const;

  const tools = IMPLEMENTATION_TOOLS_BY_ROLE[ctx.pin.role].map((name) => all[name as keyof typeof all]);
  return createMcpServer({ name: IMPLEMENTATION_TOOLS_SERVER, tools });
}

/**
 * 2.1.103 (M65 `pj3hrslu`, completes `implementation-data`) — the owner's mount
 * condition: the server exists only with the capability `code-write`, like the
 * value whose row names it. Absent capability set (rigs) = mounted.
 */
export function implementationToolsMountCondition(turn: { capabilities?: ReadonlySet<string> }): boolean {
  return turn.capabilities === undefined || turn.capabilities.has(CODE_WRITE_CAPABILITY_NAME);
}

/** What a project context hands the turn of a role thread: a fresh server per query. */
export interface ImplementationToolsFactory {
  build(input: { threadId: string; pin: ImplementationPin }): CapturedMcpServer;
}
