/**
 * `implementation-tools` — M65's in-process MCP server: the role tools of a
 * sub-thread of the workflow `brief-implementation` (M65 L3 `g6kq8zug`,
 * `1zgve19j`, L15 `pj3hrslu`).
 *
 * 2.1.115 (M65 `u8q0d4zj` "Bez własnego przypięcia"): the module has no pin of
 * its own. A role runs as a sub-thread of a workflow run, pinned by the engine
 * (`chat_thread.workflow_step_pin`, M66 `666gobpq`) to
 * `{ runPath, role, stepId?, partId? }`; the tools know that pin, so none takes
 * a path or an id. The loop's own tools — reading the step, the overview, the
 * run diff, validating and submitting the result — are the engine's
 * (`workflow-tools`, M66 `8icfbtzp`); this server keeps only what the engine
 * has not, mounted per the step pin's role ({@link IMPLEMENTATION_TOOLS_BY_ROLE}):
 *   - the writing role (`builder`): the code changes — `write_code_file`,
 *     `smart_replace`, `move_code_file`, `delete_code_file` (its
 *     `get_run_diff` comes from `workflow-tools` through the declaration's
 *     `Narzędzia roli`);
 *   - the planner and the auditor: `get_brief` (2.1.121: the brief of this
 *     project's `briefs` root);
 *   - the builder alone: `create_patch`; the auditor alone:
 *     `mark_brief_implemented` (2.1.121, M65 `1zgve19j`);
 *   - the rest of the server (`get_dependencies`) — every role that works on a
 *     unit.
 * Removed at 2.1.115 (read from the release delta 2.1.114 → 2.1.115):
 * `get_my_unit`, `get_implementation_overview`, `get_unit_diff`,
 * `submit_result` (with its `NO_CHANGES` refusal and the nudges) and
 * `validate_plan`.
 *
 * The module is in the SECOND posture of L3: it owns no catalog operation.
 * 2.1.121 (M65 `g6kq8zug`, `pj3hrslu`): the value's profile gate admits the
 * classes `read` and `brief` — `create_patch` and `mark_brief_implemented`
 * have operation records, mounted only for the builder and the auditor; the
 * code-write tools pass the gate as tools without a record (M44 `3f5ej79s`). The run file is read from the working tree, from
 * the root of the `workflow-runs` kind resolved from the registry BY KIND;
 * nothing here writes it — the engine is its only writer.
 *
 * The builder's code changes run in the host process on the code root
 * ({@link CodeWriter}, M65 `qcaf58bk`–`y0vekwau`), past the `sources` root's
 * facade (the one exception to its `zapis = nie`, M62 `dntcorie`). They never
 * touch `.claude4spec/`, commit nothing and leave the git index alone.
 */
import { z } from 'zod';
import { createMcpServer, mcpTool, type CapturedMcpServer } from '../plugin-runtime/index.js';
import { toolError, toolFailure, toolSuccess } from '../operations/envelope.js';
import { DomainError } from '../services/tags.js';
import type { RootRegistry } from '../roots/registry.js';
import { type ImplementationRole, IMPLEMENTATION_ROLES } from '../../shared/implementations.js';
import {
  STEP_BASE,
  STEP_CLOSE,
  STEP_PLAN,
  STEP_START,
  STEP_WAITING,
  workflowStepsInOrder,
  type WorkflowRunFile,
  type WorkflowStep,
  type WorkflowStepPin,
} from '../../shared/workflow-runs.js';
import {
  readWorkflowRunFile,
  workflowRunIdOfPath,
  workflowRunsRoot,
  WorkflowRunFileError,
  WorkflowRunIdError,
} from '../workflows/run-file.js';
import { runCommits } from '../workflows/run-git.js';
import { specProjectWrite, SpecProjectReadError, type SpecProjectReadsDeps } from '../code-spec-projects/spec-project-reads.js';
import type { Brief } from '../../shared/entities.js';
import { PATCH_KINDS } from '../../core/briefs/types.js';
import { CODE_WRITE_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import { CodeWriteError, CodeWriter } from '../implementations/code-write.js';

export const IMPLEMENTATION_TOOLS_SERVER = 'implementation-tools';

// ── the records' text, verbatim ────────────────────────────────────────────────

// 2.1.121 (mcp-tool `implementation-tools-get-brief`): the brief of this project's briefs.
export const GET_BRIEF_DESCRIPTION =
  "Read the brief this implementation turns into a plan, from this project's briefs. Takes no arguments.";
export const GET_DEPENDENCIES_DESCRIPTION =
  'List the units your unit depends on, with their title, goal, status and — for a committed unit — the SHA of its commit, so you can build on what they delivered and read their code as of that commit. Takes no arguments.';

// 2.1.106 (M65 `qcaf58bk`) — the builder's code changes.
export const WRITE_CODE_FILE_DESCRIPTION =
  "Create or overwrite one text file of this project's code. `path` is relative to the code root; an absolute path inside the root works too. Missing directories are created. Overwriting an existing file requires `expectedHash` — the `hash` from get_code_file or from your previous write. A call without it, or with a stale one, is refused together with the file's current hash, so re-read the file and retry. Content identical to the file returns `unchanged`, so repeating a call is safe. Line endings, BOM and the final newline of an existing file are kept. To change part of a file, prefer smart_replace. Nothing is committed. A refusal says what to do next and carries the data you need to retry.";
// 2.1.106 (M65 `eyds5h71`) — the builder's find-and-replace edit.
export const SMART_REPLACE_DESCRIPTION =
  "Change part of one text file of this project's code by literal find-and-replace edits, applied all or none. Each edit's `find` must match `expectedMatches` times (default 1). Matching tries, in order: exact (line endings normalised), ignoring trailing whitespace, ignoring indentation — the first level with a hit decides, and at the indentation level `replaceWith` is re-indented like the matched block. `expectedMatches: \"all\"` replaces exact matches only: if `find` hits only at a tolerant level, the call is refused with the hits and their lines, so state the count instead. Each replacement reports `matchedBy` and its line range; on a tolerant level it also returns `matchedText`, the file lines actually replaced — check it. Use `match: \"literal\"` where whitespace is content (e.g. a Makefile). A miss returns where the match diverged and a near candidate, so fix `find` from that instead of re-reading the whole file. Line endings and BOM are kept. Prefer this over rewriting a file. Nothing is committed.";
export const MOVE_CODE_FILE_DESCRIPTION =
  "Move or rename one file of this project's code, text or binary. Missing target directories are created. The target must not exist, except when only the letter case of the same file changes; an existing target is refused together with its hash, so you can overwrite it deliberately with write_code_file. Moves files only, not directories. Returns `references`: text files that still contain the old path, as candidates to update — a relative import (`../`) may not be listed, so check imports near the moved file yourself. Nothing is committed.";
// 2.1.121 (M21 `mb8v7ra9`, mcp-tool `implementation-tools-mark-brief-implemented`).
export const MARK_BRIEF_IMPLEMENTED_DESCRIPTION =
  'Mark the brief of this codebase as implemented once the whole brief is realised; the flag lands in the run commit that closes your turn. Call it only after you have checked that every change the brief asks for is in place — a brief realised in part stays pending, and your step report says why.';
// 2.1.121 (M23 `m23mcp01`, mcp-tool `implementation-tools-create-patch`) — the builder's deviation, filed to a declared spec project.
export const CREATE_PATCH_DESCRIPTION =
  'File a deviation you found while implementing against a release of a declared spec project: the code had to differ from what that release specifies, or the release is missing, wrong or unclear about something. One patch per call; it lands in the spec project for its author to apply. Name the spec project and the release you read, describe the deviation in one line, and put the details in the body.';
export const DELETE_CODE_FILE_DESCRIPTION =
  "Delete one file of this project's code, text or binary. Deleting a file that does not exist returns `unchanged`, so repeating a call is safe. Returns `references`: text files that still contain the deleted path, as candidates to update — a relative import (`../`) may not be listed. Nothing is committed.";

/** The records' hints: the reads are read-only and idempotent. */
const READ_HINTS = { readOnlyHint: true, idempotentHint: true } as const;
/** The write records' hints: not read-only, destructive, closed world; `move_code_file` alone is not idempotent. */
const WRITE_HINTS = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;
const MOVE_HINTS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
/** `smart_replace`'s record: not read-only, destructive, not idempotent (a repeat misses its `find`), closed world. */
const EDIT_HINTS = MOVE_HINTS;

/** Every tool of the server, in the order of the `<tooling>` line (`szablon-tooling-implementation-tools`). */
export const IMPLEMENTATION_TOOLS = [
  'get_dependencies',
  'get_brief',
  'write_code_file',
  'smart_replace',
  'move_code_file',
  'delete_code_file',
  'create_patch',
  'mark_brief_implemented',
] as const;
export type ImplementationToolName = (typeof IMPLEMENTATION_TOOLS)[number];

/**
 * The tools each role of the step pin mounts, in the `<tooling>` order, per
 * M65 `1zgve19j` (2.1.115, 2.1.121):
 *   - the code changes — the builder alone, the one role that changes code;
 *   - `create_patch` — the builder alone, the one role that files deviations;
 *   - `get_brief` — the planner, which cuts the brief into a plan, and the
 *     auditor, which compares the run's outcome with it;
 *   - `mark_brief_implemented` — the auditor alone, the one role that rules on
 *     the whole;
 *   - the rest of the server (`get_dependencies`) — every role.
 * ASSUMPTION:implementation-tools-by-role — "every role" is read through the
 * step pin: `get_dependencies` reads the unit of the pinned step, so it goes to
 * the roles pinned to a unit (builder, verifier, reviewer); the planner and the
 * auditor (the whole assessment) have no step. The verifier and the reviewer
 * thus mount none of the role-specific tools (M65 `y25ecgwj`: `Narzędzia roli` empty).
 */
export const IMPLEMENTATION_TOOLS_BY_ROLE: Readonly<Record<ImplementationRole, readonly ImplementationToolName[]>> = Object.freeze({
  planner: ['get_brief'],
  builder: ['get_dependencies', 'write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file', 'create_patch'],
  verifier: ['get_dependencies'],
  reviewer: ['get_dependencies'],
  auditor: ['get_brief', 'mark_brief_implemented'],
});

/** The tools of the step pin's role; a role this workflow does not have mounts none. */
export function implementationToolsForRole(role: string): readonly ImplementationToolName[] {
  return (IMPLEMENTATION_ROLES as readonly string[]).includes(role) ? IMPLEMENTATION_TOOLS_BY_ROLE[role as ImplementationRole] : [];
}

// ── refusals ──────────────────────────────────────────────────────────────────

/** The step pin has no step (the planner) and the tool needs one. */
export const PIN_MISSING = 'PIN_MISSING';
/**
 * ASSUMPTION:implementation-tools-refusals — the record of `get_dependencies`
 * names no refusal; a step pin naming a step the run file does not have is
 * `PIN_INVALID`, and a pin naming no run file `WORKFLOW_RUN_NOT_FOUND` (the
 * engine's code for an unknown run).
 */
export const PIN_INVALID = 'PIN_INVALID';
export const WORKFLOW_RUN_NOT_FOUND = 'WORKFLOW_RUN_NOT_FOUND';

// ── what the server reads of the specification ────────────────────────────────

/** The brief of the run — its input: a path in this project's `briefs` root. */
export interface ImplementationBriefInput {
  projectId: string;
  path: string;
}

/** What the tools read and write outside the code root. */
export interface ImplementationSpecSources {
  /**
   * The brief's text and optional origin (`get_brief`, operation `get-brief`):
   * 2.1.121 — from the `briefs` root of this project.
   */
  readBrief(ref: ImplementationBriefInput): Promise<{
    body: string;
    origin: { spec: string; from: string | null; to: string; roots?: string[] } | null;
    truncated?: boolean;
    truncationHint?: string;
  }>;
  /**
   * 2.1.121 (M23 `m23mcp01`) — `create_patch` in a declared spec project, through
   * M64's gate (`SPEC_PROJECT_NOT_DECLARED`, `SPEC_PROJECT_UNAVAILABLE`); the
   * patch lands in that project's `patches` root, never in the code project.
   * Absent: the tool refuses with `SPEC_PROJECT_UNAVAILABLE`.
   */
  createPatch?(input: {
    specProject: string;
    release: string;
    desc: string;
    patchKind: string;
    body: string;
    createdBy: string;
  }): Promise<{ path: string }>;
}

/** `createdBy` of a patch the builder files: the identity of the calling channel — the run role (M23 `m23fmt01`). */
export const CREATE_PATCH_CREATED_BY = 'brief-implementation-builder';

/**
 * 2.1.121 (M65 `spivppxm`, `g6kq8zug`): the brief is read from this project's
 * `briefs` root (`get-brief`, the project's `BriefService`), and a deviation
 * patch goes to a declared specification project through M64's gate
 * (`m65-requires-m23`, `m65-requires-m64`). Without the M64 reads
 * `create_patch` refuses with `SPEC_PROJECT_UNAVAILABLE`.
 */
export function implementationSources(deps: {
  briefs: { getBrief(path: string): Promise<Brief> };
  specProjects?: SpecProjectReadsDeps;
}): ImplementationSpecSources {
  const specProjects = deps.specProjects;
  const sources: ImplementationSpecSources = {
    readBrief: async (ref) => {
      const brief = await deps.briefs.getBrief(ref.path);
      return {
        body: brief.body,
        // 2.1.121 (M21 `evyvs198`): the brief's optional origin — a note, not a condition.
        origin: brief.frontmatter?.origin ?? null,
        ...(brief.truncated ? { truncated: true, truncationHint: brief.truncationHint } : {}),
      };
    },
  };
  if (specProjects) {
    sources.createPatch = ({ specProject, ...input }) => specProjectWrite(specProjects, specProject, (w) => w.createPatch(input));
  }
  return sources;
}

// ── the server ────────────────────────────────────────────────────────────────

export interface ImplementationToolsContext {
  /** The role sub-thread. */
  threadId: string;
  /** The sub-thread's step pin, from `chat_thread.workflow_step_pin`. */
  pin: WorkflowStepPin;
  /** The code root of the Codebase project — where git runs and the builder's code changes land. */
  codeRoot: string;
  /** Absolute project directory — the base of the registry's root directories. */
  projectDir: string;
  /** The project's root registry: the run file is read from the root of the `workflow-runs` kind. */
  roots: Pick<RootRegistry, 'byKind' | 'list'>;
  projectId: string | null;
  sources: ImplementationSpecSources;
  /**
   * 2.1.121 (M21 `mb8v7ra9`) — the briefs of this Codebase project, where
   * `mark_brief_implemented` sets the flag. Absent: the tool refuses with
   * `BRIEF_NOT_FOUND`.
   */
  briefs?: { updateFrontmatter(opts: { path: string; patch: { implemented?: boolean }; changedBy: 'agent' }): Promise<unknown> };
}

function readPinnedRun(ctx: ImplementationToolsContext): WorkflowRunFile {
  const id = workflowRunIdOfPath(ctx.pin.runPath);
  if (id === null) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, `the step pin's runPath '${ctx.pin.runPath}' is not a workflow run file`);
  const root = workflowRunsRoot(ctx.projectDir, ctx.roots);
  if (!root) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, 'this project has no root of workflow runs');
  const file = readWorkflowRunFile(root, id);
  if (!file) throw new DomainError(WORKFLOW_RUN_NOT_FOUND, `the workflow run '${ctx.pin.runPath}' does not exist`);
  return file;
}

function pinnedStep(ctx: ImplementationToolsContext, file: WorkflowRunFile): WorkflowStep {
  const stepId = ctx.pin.stepId;
  if (stepId === undefined) {
    throw new DomainError(PIN_MISSING, `this sub-thread is pinned without a unit (role ${ctx.pin.role})`, 'the planner has no unit: read the brief with get_brief');
  }
  const step = workflowStepsInOrder(file.steps).find((s) => s.id === stepId);
  if (!step) throw new DomainError(PIN_INVALID, `the pinned unit '${stepId}' is not in the workflow run`);
  return step;
}

const asString = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export function buildImplementationToolsServer(ctx: ImplementationToolsContext): CapturedMcpServer {
  const ok = (data: unknown, operation: string) => toolSuccess(data, { operation, channel: 'internal', project: ctx.projectId });
  const guarded = (operation: string, run: (args: Record<string, unknown>) => Promise<unknown> | unknown) =>
    async (args: Record<string, unknown>) => {
      try {
        return ok(await run(args), operation);
      } catch (err) {
        if (err instanceof SpecProjectReadError) return toolError(err.code, err.message, err.hint, err.extra);
        if (err instanceof WorkflowRunFileError || err instanceof WorkflowRunIdError) return toolError(err.code, err.message);
        if (err instanceof CodeWriteError) return toolError(err.code, err.message, err.hint, err.data);
        return toolFailure(err);
      }
    };

  const writer = new CodeWriter({ codeRoot: ctx.codeRoot });
  const all: Record<ImplementationToolName, ReturnType<typeof mcpTool>> = {
    get_dependencies: mcpTool(
      'get_dependencies',
      GET_DEPENDENCIES_DESCRIPTION,
      {},
      guarded('get_dependencies', async () => {
        const file = readPinnedRun(ctx);
        const step = pinnedStep(ctx, file);
        const byId = new Map(workflowStepsInOrder(file.steps).map((s) => [s.id, s] as const));
        const dependsOn = Array.isArray(step.fields.dependsOn) ? step.fields.dependsOn.filter((d): d is string => typeof d === 'string') : [];
        const deps = dependsOn.map((id) => byId.get(id)).filter((s): s is WorkflowStep => s !== undefined);
        // The run file holds no SHA: a committed unit's commit is found in history by the pair of
        // trailers `C4s-Workflow-Run: <run id>` + `C4s-Step: <unit id>` (unit ids repeat across runs).
        const shas = new Map<string, string>();
        if (deps.some((s) => s.status === 'committed')) {
          for (const c of await runCommits(ctx.codeRoot, file.id)) {
            if (c.step === null || c.step === STEP_START || c.step === STEP_BASE || c.step === STEP_PLAN || c.step === STEP_WAITING || c.step === STEP_CLOSE) continue;
            // Newest first: the first commit of a step is its step commit.
            if (!shas.has(c.step)) shas.set(c.step, c.sha);
          }
        }
        const units = deps.map((s) => ({
          id: s.id,
          title: s.title ?? null,
          goal: asString(s.fields.goal),
          status: s.status,
          commit: s.status === 'committed' ? (shas.get(s.id) ?? null) : null,
        }));
        return { units };
      }),
      READ_HINTS,
    ),
    get_brief: mcpTool(
      'get_brief',
      GET_BRIEF_DESCRIPTION,
      {},
      guarded('get_brief', async () => {
        const file = readPinnedRun(ctx);
        const brief = await ctx.sources.readBrief({ projectId: file.input.projectId, path: file.input.path });
        return {
          body: brief.body,
          origin: brief.origin,
          ...(brief.truncated ? { truncated: true, truncationHint: brief.truncationHint } : {}),
        };
      }),
      READ_HINTS,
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
    // 2.1.121 (mcp-tool `implementation-tools-create-patch`, M23 `m23mcp01`): files
    // a deviation as a patch in the named declared spec project, pinned to the
    // named release (`create_patch` of that project: `RELEASE_NOT_FOUND`,
    // `VALIDATION`, `PATCH_WRITE_FAILED`). Answers `{ path }` only.
    create_patch: mcpTool(
      'create_patch',
      CREATE_PATCH_DESCRIPTION,
      {
        specProject: z.string().describe('The `id` of a spec project declared by this codebase.'),
        release: z.string().describe('Name of the release of that spec project you read while implementing.'),
        desc: z.string().describe('One-line description of the deviation; it also shapes the file name.'),
        patchKind: z
          .enum(PATCH_KINDS)
          .default('drift')
          .describe(
            'Kind of deviation: drift (code differs from the spec), missing (spec lacks it), incorrect (spec is wrong), clarification (spec is ambiguous).',
          ),
        body: z.string().describe('Markdown body of the patch: what the spec says, what the code does and why.'),
      },
      guarded('create_patch', async (args) => {
        const specProject = typeof args.specProject === 'string' ? args.specProject : '';
        if (!ctx.sources.createPatch) {
          throw new SpecProjectReadError('SPEC_PROJECT_UNAVAILABLE', `spec project '${specProject}' takes no patches from here`, undefined);
        }
        const { path } = await ctx.sources.createPatch({
          specProject,
          release: typeof args.release === 'string' ? args.release : '',
          desc: typeof args.desc === 'string' ? args.desc : '',
          patchKind: typeof args.patchKind === 'string' ? args.patchKind : 'drift',
          body: typeof args.body === 'string' ? args.body : '',
          createdBy: CREATE_PATCH_CREATED_BY,
        });
        return { path };
      }),
      { readOnlyHint: false, idempotentHint: false },
    ),
    // 2.1.121 (mcp-tool `implementation-tools-mark-brief-implemented`): sets
    // `implemented: true` in a brief of this Codebase project; a repeat is a
    // no-op (`BriefService.updateFrontmatter`). The answer echoes no brief.
    mark_brief_implemented: mcpTool(
      'mark_brief_implemented',
      MARK_BRIEF_IMPLEMENTED_DESCRIPTION,
      {
        path: z.string().describe("Path of the brief within this codebase's briefs root, as the run was started with."),
      },
      guarded('mark_brief_implemented', async (args) => {
        const briefPath = typeof args.path === 'string' ? args.path : '';
        if (!ctx.briefs) throw new DomainError('BRIEF_NOT_FOUND', `brief '${briefPath}' not found: this project has no briefs`);
        await ctx.briefs.updateFrontmatter({ path: briefPath, patch: { implemented: true }, changedBy: 'agent' });
        return { path: briefPath, implemented: true };
      }),
    ),
  };

  const tools = implementationToolsForRole(ctx.pin.role).map((name) => all[name]);
  return createMcpServer({ name: IMPLEMENTATION_TOOLS_SERVER, tools });
}

/**
 * 2.1.103 (M65 `pj3hrslu`, completes `implementation-data`) — the owner's mount
 * condition: the server exists only with the capability `code-write`, like the
 * value whose row names it. Absent capability set (rigs) = mounted. The turn
 * builds it only on a sub-thread with a step pin (`agent-turn.ts`).
 */
export function implementationToolsMountCondition(turn: { capabilities?: ReadonlySet<string> }): boolean {
  return turn.capabilities === undefined || turn.capabilities.has(CODE_WRITE_CAPABILITY_NAME);
}

/** What a project context hands the turn of a role sub-thread: a fresh server per query, from its step pin. */
export interface ImplementationToolsFactory {
  build(input: { threadId: string; pin: WorkflowStepPin }): CapturedMcpServer;
}
